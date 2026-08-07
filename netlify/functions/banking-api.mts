import { getUser, type User } from '@netlify/identity'
import { eq } from 'drizzle-orm'
import { db } from '../../db/index.js'
import { bankAccounts } from '../../db/schema.js'

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: {
      'Cache-Control': 'no-store',
    },
  })
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    return (await req.json()) as Record<string, unknown>
  } catch {
    throw new ApiError('Request body must be valid JSON.')
  }
}

export async function requireUser(): Promise<User> {
  const user = await getUser()
  if (!user) throw new ApiError('Authentication required.', 401)
  return user
}

export async function getOrCreateBankAccount(user: User) {
  if (!user.email) throw new ApiError('The authenticated user does not have an email address.', 422)

  const [existing] = await db
    .select()
    .from(bankAccounts)
    .where(eq(bankAccounts.identityUserId, user.id))
    .limit(1)

  if (existing) return existing

  const [account] = await db
    .insert(bankAccounts)
    .values({
      identityUserId: user.id,
      accountNumber: generateAccountNumber(),
      fullName: user.name || user.email.split('@')[0],
      email: user.email,
      balance: 50000000,
    })
    .returning()

  return account
}

export function errorResponse(error: unknown): Response {
  if (error instanceof ApiError) {
    return json({ ok: false, error: error.message }, error.status)
  }

  console.error('Banking function failed:', error)
  return json({ ok: false, error: 'Banking request failed.' }, 500)
}

function generateAccountNumber(): string {
  return `8${Math.floor(Math.random() * 9000000000 + 1000000000)}`
}
