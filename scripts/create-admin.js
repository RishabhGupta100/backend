// Creates the first admin:  npm run admin:create -- you@example.com "Your Name"
// Asks for a password. ADMIN_PASSWORD can supply it when there is no terminal to type in.
import dns from 'node:dns';
import { createInterface } from 'node:readline/promises';
import mongoose from 'mongoose';
import { config } from '../src/config.js';
import { Admin } from '../src/models/index.js';
import { hashPassword } from '../src/lib/auth.js';

if (config.mongoUri.startsWith('mongodb+srv://')) dns.setServers(['8.8.8.8', '1.1.1.1']);

const [email, name = 'Admin'] = process.argv.slice(2);
if (!email?.includes('@')) {
  console.error('Usage: npm run admin:create -- you@example.com "Your Name"');
  process.exit(1);
}
let password = process.env.ADMIN_PASSWORD;
if (!password) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  password = await rl.question('Choose a password (at least 10 characters): ');
  rl.close();
}
if (password.length < 10) {
  console.error('The password needs at least 10 characters.');
  process.exit(1);
}
await mongoose.connect(config.mongoUri);
await Admin.init();
const normalized = email.trim().toLowerCase();
if (await Admin.exists({ email: normalized })) {
  console.error('An admin with that email already exists.');
  process.exitCode = 1;
} else {
  await Admin.create({ email: normalized, name, role: 'admin', passwordHash: await hashPassword(password) });
  console.log(`Admin ${normalized} created. Sign in at ${config.clientUrl}/admin`);
}
await mongoose.disconnect();
