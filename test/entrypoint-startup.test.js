'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { generateKeyPairSync } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('main Telegram entrypoint binds an HTTP port with minimal valid configuration', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'oxiw-bot-startup-'));
  const keyFile = path.join(tempDir, 'service-account.json');
  const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ type: 'pkcs8', format: 'pem' });
  await fs.writeFile(keyFile, JSON.stringify({
    type: 'service_account',
    project_id: 'oxiw-startup-test',
    private_key_id: 'startup-test',
    private_key: privateKey,
    client_email: 'startup-test@oxiw-startup-test.iam.gserviceaccount.com',
    client_id: '1234567890',
    token_uri: 'https://oauth2.googleapis.com/token'
  }));

  const child = spawn(process.execPath, ['index.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: '0',
      TELEGRAM_WEBHOOK_SECRET: 'startup-test-secret-0123456789',
      TELEGRAM_BOT_TOKEN: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      GOOGLE_APPLICATION_CREDENTIALS: keyFile,
      PAYMENT_FIRESTORE_PROJECT_ID: 'oxiw-startup-test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let output = '';
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Startup timed out. Output: ${output}`)), 8000);
      child.stdout.on('data', (chunk) => {
        output += chunk.toString();
        if (output.includes('OXIW Telegram Bot running on port')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.stderr.on('data', (chunk) => {
        output += chunk.toString();
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        reject(new Error(`Entrypoint exited before listening (code=${code}, signal=${signal}). Output: ${output}`));
      });
    });
    assert.match(output, /OXIW Telegram Bot running on port/);
  } finally {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
    await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 2000);
    });
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
