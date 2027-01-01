import dns from 'node:dns/promises';
import { config } from '../config.js';
import { loadIntegration } from './integrations.js';

const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const BREVO_ACCOUNT_URL = 'https://api.brevo.com/v3/account';

const BLOCKED_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'test.com',
  'tempmail.com',
  '10minutemail.com',
  'mailinator.com',
  'guerrillamail.com',
  'sharklasers.com',
  'throwawaymail.com',
  'yopmail.com',
  'trashmail.com',
]);

const escape = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

const layout = (title, body) => `<!doctype html><html><body style="margin:0;background:#f6fbf9;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#11221c">
<div style="max-width:520px;margin:0 auto;padding:28px 16px">
<div style="background:#fff;border:1px solid #d8eae3;border-radius:16px;overflow:hidden">
<div style="background:#047857;padding:22px 24px;border-bottom:4px solid #065f46;text-align:center">
<p style="margin:0;font-weight:800;font-size:20px;letter-spacing:0.3px;color:#fff">PingPharma</p>
<p style="margin:4px 0 0;font-size:13px;color:#d1fae5;font-weight:600">${escape(title)}</p>
</div>
<div style="padding:26px 24px">${body}</div>
<div style="background:#f6fbf9;border-top:1px solid #d8eae3;padding:14px 20px;text-align:center;font-size:13px;color:#4b635b">
Change when you get reminders in <a style="color:#047857;font-weight:600;text-decoration:none" href="${config.clientUrl}/settings">Settings</a>.
</div>
</div>
</div></body></html>`;

/** Reads Brevo credentials strictly from MongoDB (encrypted via Admin > Integrations — never .env). */
export const getBrevoConfig = () => loadIntegration('brevo');

export const emailIsReady = async () => Boolean(await getBrevoConfig());

/** Checks email syntax, blocks disposable domains, and verifies domain DNS MX/A records (skipped in tests). */
export async function isValidEmailAddress(rawEmail) {
  if (!rawEmail || typeof rawEmail !== 'string') return false;
  const normalized = rawEmail.trim().toLowerCase();
  if (!/^[a-z0-9._%+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(normalized)) return false;
  if (config.isTest) return true;
  const domain = normalized.split('@')[1];
  if (!domain || BLOCKED_DOMAINS.has(domain) || domain.endsWith('.invalid')) return false;
  try {
    const mx = await dns.resolveMx(domain);
    if (Array.isArray(mx) && mx.length > 0) return true;
  } catch {
    // Fall back to A/AAAA record check.
  }
  try {
    const addresses = await dns.resolve(domain);
    return Array.isArray(addresses) && addresses.length > 0;
  } catch {
    return false;
  }
}

export async function testEmailConnection() {
  const brevo = await getBrevoConfig();
  if (!brevo) return { ok: false, provider: 'none', message: 'Brevo email service is not configured.' };
  try {
    const res = await fetch(BREVO_ACCOUNT_URL, {
      headers: { 'api-key': brevo.secret, accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return { ok: false, provider: 'brevo-api', message: data.message || `Brevo returned status ${res.status}.` };
    }
    const data = await res.json().catch(() => ({}));
    return {
      ok: true,
      provider: 'brevo-api',
      source: 'admin',
      senderEmail: brevo.settings.senderEmail,
      senderName: brevo.settings.senderName,
      accountEmail: data.email || null,
    };
  } catch (error) {
    return { ok: false, provider: 'brevo-api', message: error.message };
  }
}

/** Returns false when email has not been set up, and throws when Brevo refuses the message. */
export async function sendEmail({ to, copies = [], subject, title, html, text }) {
  const brevo = await getBrevoConfig();
  if (!brevo) return false;
  const payload = {
    sender: { email: brevo.settings.senderEmail, name: brevo.settings.senderName },
    to: [{ email: to.email, name: to.name }, ...copies.filter((email) => email !== to.email).map((email) => ({ email }))],
    subject,
    htmlContent: layout(title, html),
    textContent: text,
  };
  if (brevo.settings.replyTo) {
    payload.replyTo = { email: brevo.settings.replyTo, name: brevo.settings.senderName };
  }
  const res = await fetch(BREVO_API_URL, {
    method: 'POST',
    headers: { 'api-key': brevo.secret, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(`Brevo returned status ${res.status}${errBody.message ? `: ${errBody.message}` : ''}`);
  }
  return true;
}

export async function sendTestEmail(toEmail, toName = 'Admin') {
  const sent = await sendEmail({
    to: { email: toEmail, name: toName },
    subject: 'PingPharma test email',
    title: 'Email is working',
    html: `<p style="margin:0 0 12px;font-size:15px;line-height:1.5;color:#11221c">Hello <strong>${escape(toName)}</strong>,</p>
<p style="margin:0;font-size:14px;line-height:1.6;color:#4b635b">Your Brevo email configuration saved in <strong>Admin &gt; Integrations</strong> is working properly. You can ignore this email.</p>`,
    text: 'Your Brevo email configuration saved in Admin > Integrations is working properly. You can ignore this email.',
  });
  if (!sent) throw new Error('Brevo is not configured or is turned off.');
  return true;
}

const CODE_EMAILS = {
  verify: {
    title: 'Email Verification OTP',
    subject: 'verification code',
    intro: 'Welcome to PingPharma! Use the one-time code below to verify your email address and activate your account:',
  },
  reset: {
    title: 'Password Reset Verification',
    subject: 'password reset code',
    intro: 'We received a request to reset your PingPharma password. Use the one-time code below to choose a new password:',
  },
  change_password: {
    title: 'Confirm Your New Password',
    subject: 'password change code',
    intro: 'We received a request to change your PingPharma password. Enter the one-time code below to confirm:',
  },
  change_email: {
    title: 'Confirm Your New Email',
    subject: 'email change code',
    intro: 'Enter the one-time code below to verify this new email address and switch your PingPharma account to it:',
  },
  reminder_email: {
    title: 'Get Medicine Reminders',
    subject: 'reminder email code',
    intro: 'Someone wants to send medicine expiry reminders from their PingPharma account to this address. If you agree, give them this one-time code:',
  },
  delete: {
    title: 'Delete Account Verification',
    subject: 'account deletion code',
    intro: 'We received a request to permanently delete your PingPharma account and all saved medicines, photos, and reminders. Enter the one-time code below to confirm:',
  },
};

export function sendCode(user, code, purpose) {
  const isDelete = purpose === 'delete';
  const { title, subject, intro } = CODE_EMAILS[purpose];
  const accent = isDelete ? '#c81e3f' : '#047857';
  const accentDeep = isDelete ? '#9f1239' : '#065f46';
  const accentSoft = isDelete ? '#fdecef' : '#e6f6f0';
  const accentBorder = isDelete ? '#fda4af' : '#6ee7b7';
  const safeName = escape(user.name || 'there');
  return sendEmail({
    to: user,
    subject: `${code} is your PingPharma ${subject}`,
    title,
    html: `<p style="margin:0 0 10px;font-size:15px;line-height:1.5;color:#11221c">Hello <strong>${safeName}</strong>,</p>
<p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#4b635b">${intro}</p>
<div style="background:${accentSoft};border:1.5px solid ${accentBorder};border-radius:12px;padding:18px 12px;text-align:center;margin:0 0 20px">
<div style="font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:${accent};margin-bottom:6px">One-Time Password</div>
<div style="font-size:30px;font-weight:800;letter-spacing:7px;color:${accentDeep};font-family:'Courier New',Courier,monospace;padding-left:7px">${escape(code)}</div>
</div>
<div style="background:#f6fbf9;border-left:4px solid ${accent};border-radius:0 8px 8px 0;padding:10px 12px;font-size:13px;line-height:1.5;color:#4b635b;margin:0 0 14px">
This code expires in <strong style="color:${accentDeep}">10 minutes</strong>. ${purpose === 'reminder_email' ? 'Share it only if you know who asked.' : 'Never share this code with anyone.'}
</div>
<p style="margin:0;color:#4b635b;font-size:13px">If you did not request this, you can safely ignore this email.</p>`,
    text: `Hello ${user.name || 'there'},\n\n${intro}\n\nCode: ${code}\n\nThis code is valid for 10 minutes. ${purpose === 'reminder_email' ? 'Share it only if you know who asked.' : 'Never share this code with anyone.'}`,
  });
}

const formatDate = (iso) =>
  new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

export const daysLeftText = (days) => {
  if (days < 0) return `Expired ${-days} day${days === -1 ? '' : 's'} ago`;
  if (days === 0) return 'Expires today';
  return `${days} day${days === 1 ? '' : 's'} left`;
};

export function sendDigest(user, items, copies = []) {
  const expired = items.filter((item) => item.daysLeft < 0).length;
  const expiring = items.length - expired;
  const count = (n) => `${n} medicine${n === 1 ? '' : 's'}`;
  const title = expiring
    ? `${count(expiring)} expiring soon${expired ? `, ${expired} expired` : ''}`
    : `${count(expired)} expired`;
  const rows = items
    .map(
      (item) => `<tr><td style="padding:12px 0;border-top:1px solid #d8eae3"><strong>${escape(item.name)}</strong><br>
<span style="color:#4b635b;font-size:14px">${escape([item.batchNo && `Batch ${item.batchNo}`, `${item.quantity} ${item.unit}`, item.location].filter(Boolean).join(' · '))}</span></td>
<td style="padding:12px 0 12px 12px;border-top:1px solid #d8eae3;text-align:right;white-space:nowrap">${formatDate(item.expiryDate)}<br>
<span style="color:${item.daysLeft < 0 ? '#c81e3f' : '#4b635b'};font-size:14px">${daysLeftText(item.daysLeft)}</span></td></tr>`,
    )
    .join('');
  return sendEmail({
    to: user,
    copies,
    subject: title,
    title,
    html: `<table style="width:100%;border-collapse:collapse;margin:8px 0 24px;font-size:15px;line-height:1.5">${rows}</table>
<a href="${config.clientUrl}/shelf" style="display:inline-block;background:#047857;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600">Open my shelf</a>`,
    text: items.map((item) => `${item.name}: ${formatDate(item.expiryDate)} (${daysLeftText(item.daysLeft)})`).join('\n'),
  });
}
