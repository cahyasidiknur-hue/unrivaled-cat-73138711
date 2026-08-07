import type { Config } from '@netlify/functions'
import { desc, eq, or } from 'drizzle-orm'
import { db } from '../../db/index.js'
import { transactions } from '../../db/schema.js'
import {
  errorResponse,
  getOrCreateBankAccount,
  json,
  requireUser,
} from './banking-api.mjs'

export default async (req: Request) => {
  if (req.method !== 'GET') return json({ ok: false, error: 'Method not allowed.' }, 405)

  try {
    const user = await requireUser()
    const account = await getOrCreateBankAccount(user)
    const rows = await db
      .select()
      .from(transactions)
      .where(or(eq(transactions.fromAccountId, account.id), eq(transactions.toAccountId, account.id)))
      .orderBy(desc(transactions.createdAt))
      .limit(50)

    return json({
      ok: true,
      transactions: rows.map((transaction) => ({
        ...transaction,
        direction: transaction.fromAccountId === account.id ? 'out' : 'in',
      })),
    })
  } catch (error) {
    return errorResponse(error)
  }
}

export const config: Config = {
  method: 'GET',
}
