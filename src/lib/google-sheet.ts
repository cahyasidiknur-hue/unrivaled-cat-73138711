export async function sendToGoogleSheet(payload: any) {
  const url = process.env.GOOGLE_SCRIPT_URL

  if (!url) {
    console.warn('GOOGLE_SCRIPT_URL is not configured')
    return
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  })

  if (!response.ok) {
    const body = await response.text()
    throw new Error(`Google Apps Script returned ${response.status}: ${body}`)
  }
}
