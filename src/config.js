const env = process.env
export const isProd = env.NODE_ENV === 'production'
const trim = (s) => (s || '').replace(/\/+$/, '')

export const config = {
  port: Number(env.PORT) || 4000,
  apiUrl: trim(env.API_URL || env.RENDER_EXTERNAL_URL) || `http://localhost:${Number(env.PORT) || 4000}`,
  clientUrls: (env.CLIENT_URL || 'http://localhost:5173').split(',').map((s) => trim(s.trim())).filter(Boolean),
  mongoUri: env.MONGODB_URI,
  jwtSecret: env.JWT_SECRET,
  brevoKey: env.BREVO_API_KEY,
  mailFrom: { email: env.MAIL_FROM_EMAIL, name: env.MAIL_FROM_NAME || 'LookBuy' },
  superAdminEmail: (env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase(),
  otpEcho: env.OTP_DEV_ECHO === 'true',
  trustProxy: Number(env.TRUST_PROXY ?? 1),
  r2: { account: env.R2_ACCOUNT_ID, key: env.R2_ACCESS_KEY_ID, secret: env.R2_SECRET_ACCESS_KEY, bucket: env.R2_BUCKET, publicUrl: trim(env.R2_PUBLIC_URL) },
  razorpay: { key: env.RAZORPAY_KEY_ID, secret: env.RAZORPAY_KEY_SECRET, webhook: env.RAZORPAY_WEBHOOK_SECRET, topups: env.WALLET_TOPUPS === 'true' },
  get hasPay() { return !!(this.razorpay.key && this.razorpay.secret) },
  // Play money made with test keys never mixes with real money.
  get payMode() { return this.razorpay.key?.startsWith('rzp_test_') ? 'test' : 'live' },
  // The email and R2 values can be replaced while running (see lib/services.js), so this is worked out each time.
  get hasR2() { return Object.values(this.r2).every(Boolean) },
}

/** Stops a badly configured server at start-up instead of letting it run insecurely. */
export function checkConfig() {
  const bad = []
  if (!config.mongoUri) bad.push('MONGODB_URI is missing.')
  if (!config.jwtSecret || config.jwtSecret.length < 32) bad.push('JWT_SECRET must be at least 32 characters.')
  if (config.brevoKey && !config.mailFrom.email) bad.push('MAIL_FROM_EMAIL is missing.')
  if (!config.hasR2 && Object.values(config.r2).some(Boolean)) bad.push('Some R2_ values are set but not all of them.')
  if (isProd) {
    if (config.otpEcho) bad.push('OTP_DEV_ECHO must not be on in production.')
    if (!env.CLIENT_URL) bad.push('CLIENT_URL is missing.')
  }
  if (bad.length) throw new Error(`Configuration problem:\n- ${bad.join('\n- ')}`)
}
