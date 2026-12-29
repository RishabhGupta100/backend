Object.assign(process.env, { NODE_ENV: 'test', MONGODB_URI: 'unused', JWT_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: 'ab'.repeat(32) });
