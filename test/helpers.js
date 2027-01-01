import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { MongoMemoryServer } from 'mongodb-memory-server-core';

Object.assign(process.env, {
  NODE_ENV: 'test',
  MONGODB_URI: 'set-below',
  JWT_SECRET: randomBytes(32).toString('hex'),
  ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  CLIENT_URL: 'http://localhost:5173',
});
export const providers = await import('./mock-providers.js');
const { app } = await import('../src/app.js');
export const models = await import('../src/models/index.js');
export const { hashPassword } = await import('../src/lib/auth.js');
export const dates = await import('../src/lib/dates.js');
const { saveIntegration } = await import('../src/services/integrations.js');

export async function start() {
  const db = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  await mongoose.connect(db.getUri('test'));
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  await saveIntegration('brevo', { enabled: true, secret: 'test-brevo-key', settings: { senderEmail: 'noreply@example.com', senderName: 'PingPharma' } });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  const base = `http://localhost:${server.address().port}/api`;

  /** A tiny browser: keeps its own cookies. */
  const client = () => {
    const jar = new Map();
    return async (method, path, body, headers = {}) => {
      const isForm = body instanceof FormData;
      const res = await fetch(base + path, {
        method,
        headers: { ...(body && !isForm && { 'content-type': 'application/json' }), cookie: [...jar].map((pair) => pair.join('=')).join('; '), ...headers },
        body: isForm ? body : body && JSON.stringify(body),
      });
      for (const cookie of res.headers.getSetCookie()) {
        const [name, value] = cookie.split(';')[0].split('=');
        jar.set(name, value);
      }
      const type = res.headers.get('content-type') ?? '';
      return { status: res.status, body: type.includes('json') ? await res.json() : await res.arrayBuffer() };
    };
  };
  const signUp = async (email) => {
    const call = client();
    await call('POST', '/auth/register', { name: 'Asha', email, password: 'correct-horse', timezone: 'Asia/Kolkata' });
    const otp = providers.calls.brevo.at(-1).subject.slice(0, 6);
    const { body } = await call('POST', '/auth/verify-otp', { email, code: otp });
    return { call, user: body.user };
  };
  const signInAdmin = async (role) => {
    const email = `${role}@example.com`;
    await models.Admin.create({ name: role, email, role, passwordHash: await hashPassword('admin-password') });
    const call = client();
    await call('POST', '/admin/login', { email, password: 'admin-password' });
    return call;
  };
  const stop = async () => {
    server.closeAllConnections();
    server.close();
    await mongoose.disconnect();
    await db.stop();
  };
  return { client, signUp, signInAdmin, stop };
}

export async function photoForm(count = 1) {
  const buffer = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#c8ccd0' } }).jpeg().toBuffer();
  const form = new FormData();
  for (let i = 0; i < count; i += 1) form.append('photos', new Blob([buffer], { type: 'image/jpeg' }), `${i}.jpg`);
  return form;
}
