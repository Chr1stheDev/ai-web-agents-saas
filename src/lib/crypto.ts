import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** AES-256-GCM. Output: base64(iv | auth tag | ciphertext). Tampering makes decrypt throw. */
export function encryptJson(value: unknown, key: Buffer): string {
  if (key.length !== 32) throw new Error('Encryption key must be 32 bytes');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

export function decryptJson<T>(payload: string, key: Buffer): T {
  if (key.length !== 32) throw new Error('Encryption key must be 32 bytes');
  const raw = Buffer.from(payload, 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const out = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
  return JSON.parse(out.toString('utf8')) as T;
}

export function stateKeyFromEnv(): Buffer {
  const raw = process.env.SESSION_STATE_KEY;
  if (!raw) throw new Error('SESSION_STATE_KEY is not set (32 random bytes, base64)');
  return Buffer.from(raw, 'base64');
}
