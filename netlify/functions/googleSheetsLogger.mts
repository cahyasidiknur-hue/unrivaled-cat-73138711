import type { Config } from '@netlify/functions'
import { verifyRequestOrigin } from '@netlify/identity'
import { sendToGoogleSheet } from '../../src/lib/google-sheet.js'
import { errorResponse, json, readJson, requireUser } from './banking-api.mjs'

export default async (req: Request) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'Method not allowed.' }, 405)

  try {
    verifyRequestOrigin(req)
    const user = await requireUser()
    const payload = await readJson(req)

    await sendToGoogleSheet({
      ...payload,
      identityUserId: user.id,
      loggedAt: new Date().toISOString(),
    })

    return json({ ok: true })
  } catch (error) {
    return errorResponse(error)
  }
}

export const config: Config = {
  method: 'POST',
}
