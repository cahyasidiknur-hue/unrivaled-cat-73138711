import type { Config } from '@netlify/functions'
import { verifyRequestOrigin } from '@netlify/identity'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '../../db/index.js'
import { auditLogs, bankAccounts, fraudAlerts, transactions } from '../../db/schema.js'
import { sendToGoogleSheet } from '../../src/lib/google-sheet.js'
import {
  ApiError,
  errorResponse,
  getOrCreateBankAccount,
  json,
  readJson,
  requireUser,
} from './banking-api.mjs'

type TransferType = 'internal' | 'interbank'
type TransferMethod = 'bifast' | 'rtol'

export default async (req: Request) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'Method not allowed.' }, 405)

  try {
    verifyRequestOrigin(req)
    const user = await requireUser()
    const payload = await readJson(req)
    const toAccountNumber = requiredString(payload.toAccountNumber, 'Destination account number')
    const amount = positiveNumber(payload.amount, 'Amount')
    const description = optionalString(payload.description)
    const transferType = transferTypeValue(payload.transferType)
    const method = transferMethodValue(payload.method)
    const bankCode = optionalString(payload.bankCode)
    const fromAccount = await getOrCreateBankAccount(user)

    let toAccount: typeof bankAccounts.$inferSelect | null = null
    if (transferType === 'internal') {
      const [found] = await db
        .select()
        .from(bankAccounts)
        .where(eq(bankAccounts.accountNumber, toAccountNumber))
        .limit(1)

      if (!found) throw new ApiError('Destination account was not found.', 404)
      if (found.id === fromAccount.id) throw new ApiError('Cannot transfer to the same account.')
      toAccount = found
    } else if (!bankCode) {
      throw new ApiError('Bank code is required for interbank transfers.')
    }

    const fee = transferType === 'internal' ? 0 : method === 'bifast' ? 2500 : 6500
    const totalDeduction = amount + fee
    if (totalDeduction > fromAccount.balance) throw new ApiError('Insufficient balance.')

    const fraud = detectFraud(amount, fromAccount.balance)
    const [transaction] = await db
      .insert(transactions)
      .values({
        referenceId: `TRX-${randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()}`,
        fromAccountId: fromAccount.id,
        toAccountId: toAccount?.id ?? null,
        type: 'transfer',
        status: fraud?.severity === 'high' ? 'flagged' : 'success',
        amount,
        description,
        fee,
        transferType,
        bankCode: transferType === 'interbank' ? bankCode : '',
        method: transferType === 'interbank' ? method : 'bifast',
      })
      .returning()

    if (transaction.status === 'success') {
      await db
        .update(bankAccounts)
        .set({ balance: fromAccount.balance - totalDeduction, updatedAt: new Date() })
        .where(eq(bankAccounts.id, fromAccount.id))

      if (toAccount) {
        await db
          .update(bankAccounts)
          .set({ balance: toAccount.balance + amount, updatedAt: new Date() })
          .where(eq(bankAccounts.id, toAccount.id))
      }
    }

    await db.insert(auditLogs).values({
      accountId: fromAccount.id,
      action: 'transfer',
      detail: `Transfer ${amount} to ${toAccountNumber} (${transferType}) - ${transaction.status}`,
    })

    if (fraud) {
      await db.insert(fraudAlerts).values({
        transactionId: transaction.id,
        accountId: fromAccount.id,
        severity: fraud.severity,
        reason: fraud.reason,
      })
    }

    try {
      await sendToGoogleSheet({
        referenceId: transaction.referenceId,
        status: transaction.status,
        amount: transaction.amount,
        fee: transaction.fee,
        description: transaction.description,
        transferType: transaction.transferType,
        bankCode: transaction.bankCode,
        method: transaction.method,
        fromAccountNumber: fromAccount.accountNumber,
        toAccountNumber,
        fraudSeverity: fraud?.severity ?? null,
        createdAt: transaction.createdAt,
      })
    } catch (error) {
      console.error('Google Sheets logging failed:', error)
    }

    return json({
      ok: true,
      transaction,
      destination: toAccount
        ? { fullName: toAccount.fullName, accountNumber: toAccount.accountNumber }
        : { fullName: toAccountNumber, accountNumber: toAccountNumber },
      fraud,
    })
  } catch (error) {
    return errorResponse(error)
  }
}

export const config: Config = {
  method: 'POST',
}

function requiredString(value: unknown, label: string): string {
  const result = typeof value === 'string' ? value.trim() : ''
  if (!result) throw new ApiError(`${label} is required.`)
  return result
}

function optionalString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function positiveNumber(value: unknown, label: string): number {
  const result = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(result) || result <= 0 || !Number.isSafeInteger(result)) {
    throw new ApiError(`${label} must be a positive whole number.`)
  }
  return result
}

function transferTypeValue(value: unknown): TransferType {
  if (value === undefined || value === 'internal') return 'internal'
  if (value === 'interbank') return 'interbank'
  throw new ApiError('Transfer type must be internal or interbank.')
}

function transferMethodValue(value: unknown): TransferMethod {
  if (value === undefined || value === 'bifast') return 'bifast'
  if (value === 'rtol') return 'rtol'
  throw new ApiError('Transfer method must be bifast or rtol.')
}

function detectFraud(amount: number, balance: number) {
  if (amount > balance * 0.9) {
    return { reason: 'Transfer exceeds 90% of the available balance.', severity: 'high' as const }
  }
  if (amount > 10000000) {
    return { reason: 'Transfer exceeds the normal Rp 10 million threshold.', severity: 'medium' as const }
  }
  if (amount > 5000000) {
    return { reason: 'Large transfer is being monitored.', severity: 'low' as const }
  }
  return null
}
