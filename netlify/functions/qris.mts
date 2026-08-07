import type { Config } from '@netlify/functions'
import { verifyRequestOrigin } from '@netlify/identity'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '../../db/index.js'
import { auditLogs, bankAccounts, transactions } from '../../db/schema.js'
import {
  ApiError,
  errorResponse,
  getOrCreateBankAccount,
  json,
  readJson,
  requireUser,
} from './banking-api.mjs'

export default async (req: Request) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'Method not allowed.' }, 405)

  try {
    verifyRequestOrigin(req)
    const user = await requireUser()
    const payload = await readJson(req)
    const merchantName = requiredString(payload.merchantName, 'Merchant name')
    const qrisCode = requiredString(payload.qrisCode, 'QRIS code')
    const amount = positiveNumber(payload.amount)
    const account = await getOrCreateBankAccount(user)

    if (amount > account.balance) throw new ApiError('Insufficient balance.')

    const [transaction] = await db
      .insert(transactions)
      .values({
        referenceId: `QR-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
        fromAccountId: account.id,
        type: 'qris',
        status: 'success',
        amount,
        merchantName,
        qrisCode,
        fee: 0,
      })
      .returning()

    await db
      .update(bankAccounts)
      .set({ balance: account.balance - amount, updatedAt: new Date() })
      .where(eq(bankAccounts.id, account.id))

    await db.insert(auditLogs).values({
      accountId: account.id,
      action: 'qris_payment',
      detail: `QRIS ${amount} to ${merchantName}`,
    })

    return json({ ok: true, transaction })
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

function positiveNumber(value: unknown): number {
  const result = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(result) || result <= 0 || !Number.isSafeInteger(result)) {
    throw new ApiError('Amount must be a positive whole number.')
  }
  return result
}
