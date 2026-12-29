import { config } from '../config.js';
import { loadIntegration } from './integrations.js';

const escape = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

const layout = (title, body) => `<!doctype html><html><body style="margin:0;background:#f3f5f4;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#15211f">
<div style="max-width:560px;margin:0 auto;padding:32px 20px">
<p style="margin:0 0 20px;font-weight:700;font-size:17px;color:#0e4f55">MedShelf</p>
<div style="background:#fff;border:1px solid #dde3e1;border-radius:12px;padding:28px">
<h1 style="margin:0 0 12px;font-size:21px;line-height:1.3">${escape(title)}</h1>${body}</div>
<p style="margin:20px 0 0;font-size:13px;color:#5c6b68">Change when you get reminders in <a style="color:#0e4f55" href="${config.clientUrl}/app/settings">Settings</a>.</p>
</div></body></html>`;

export const emailIsReady = async () => Boolean(await loadIntegration('brevo'));

/** Returns false when email has not been set up, and throws when Brevo refuses the message. */
export async function sendEmail({ to, subject, title, html, text }) {
  const brevo = await loadIntegration('brevo');
  if (!brevo) return false;
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': brevo.secret, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { email: brevo.settings.senderEmail, name: brevo.settings.senderName },
      to: [{ email: to.email, name: to.name }],
      subject,
      htmlContent: layout(title, html),
      textContent: text,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Brevo returned status ${res.status}`);
  return true;
}

export function sendCode(user, code, purpose) {
  const reset = purpose === 'reset';
  const title = reset ? 'Reset your password' : 'Confirm your email';
  const why = reset ? 'Enter this code to choose a new password.' : 'Enter this code so we can send you expiry reminders.';
  return sendEmail({
    to: user,
    subject: `${code} is your MedShelf code`,
    title,
    html: `<p style="margin:0 0 16px;line-height:1.5">${why} It works for 15 minutes.</p>
<p style="margin:0 0 16px;font-size:30px;font-weight:700;letter-spacing:6px">${code}</p>
<p style="margin:0;color:#5c6b68;font-size:14px">If you did not ask for this, you can ignore this email.</p>`,
    text: `${why} Code: ${code}. It works for 15 minutes.`,
  });
}

const formatDate = (iso) =>
  new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

export const daysLeftText = (days) => {
  if (days < 0) return `Expired ${-days} day${days === -1 ? '' : 's'} ago`;
  if (days === 0) return 'Expires today';
  return `${days} day${days === 1 ? '' : 's'} left`;
};

export function sendDigest(user, items) {
  const expired = items.filter((item) => item.daysLeft < 0).length;
  const expiring = items.length - expired;
  const count = (n) => `${n} medicine${n === 1 ? '' : 's'}`;
  const title = expiring
    ? `${count(expiring)} expiring soon${expired ? `, ${expired} expired` : ''}`
    : `${count(expired)} expired`;
  const rows = items
    .map(
      (item) => `<tr><td style="padding:12px 0;border-top:1px solid #e6ebe9"><strong>${escape(item.name)}</strong><br>
<span style="color:#5c6b68;font-size:14px">${escape([item.batchNo && `Batch ${item.batchNo}`, `${item.quantity} ${item.unit}`, item.location].filter(Boolean).join(' · '))}</span></td>
<td style="padding:12px 0 12px 12px;border-top:1px solid #e6ebe9;text-align:right;white-space:nowrap">${formatDate(item.expiryDate)}<br>
<span style="color:${item.daysLeft < 0 ? '#b3312a' : '#5c6b68'};font-size:14px">${daysLeftText(item.daysLeft)}</span></td></tr>`,
    )
    .join('');
  return sendEmail({
    to: user,
    subject: title,
    title,
    html: `<table style="width:100%;border-collapse:collapse;margin:8px 0 24px;font-size:15px;line-height:1.5">${rows}</table>
<a href="${config.clientUrl}/app" style="display:inline-block;background:#0e4f55;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600">Open my shelf</a>`,
    text: items.map((item) => `${item.name}: ${formatDate(item.expiryDate)} (${daysLeftText(item.daysLeft)})`).join('\n'),
  });
}
