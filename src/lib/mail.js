import { config } from '../config.js'
import { HttpError } from './http.js'

const TEXT = {
  verify: ['Your LookBuy code', 'Use this code to verify your email:'],
  reset: ['Reset your LookBuy password', 'Use this code to set a new password:'],
}

export async function sendCode(email, code, purpose) {
  if (!config.brevoKey) return // local work: the code is echoed instead (see otp.js)
  const [subject, line] = TEXT[purpose]
  const foot = "It works for 5 minutes. If you didn't ask for it, ignore this email. Never share the code with anyone."
  await send(email, subject, `${line}\n\n${code}\n\n${foot}`,
    `<div style="font-family:Arial,sans-serif;max-width:420px;padding:24px;color:#1b1b18"><p style="font-size:16px">${line}</p><p style="font-size:32px;font-weight:bold;letter-spacing:6px;background:#ffd02b;border-radius:12px;padding:16px;text-align:center">${code}</p><p style="font-size:14px;color:#5d5d56">${foot}</p></div>`)
}

/** `using` tries out settings that aren't saved yet. */
export async function send(email, subject, textContent, htmlContent, using = { key: config.brevoKey, from: config.mailFrom }) {
  let res
  try {
    res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': using.key, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: using.from,
        to: [{ email }],
        subject,
        textContent,
        ...(htmlContent && { htmlContent }),
      }),
      signal: AbortSignal.timeout(10000),
    })
  } catch (e) {
    console.error('Brevo unreachable:', e.message)
  }
  if (!res?.ok) {
    if (res) console.error('Brevo refused the email:', res.status, (await res.text()).slice(0, 300))
    throw new HttpError(502, "We couldn't send the email. Try again in a minute.")
  }
}
