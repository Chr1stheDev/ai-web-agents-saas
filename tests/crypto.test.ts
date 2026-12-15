import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptJson, encryptJson } from '../src/lib/crypto';

describe('session encryption', () => {
  const key = randomBytes(32);

  it('round-trips and never stores the plain value', () => {
    const state = { cookies: [{ name: 'sid', value: 'secret-token' }] };
    const sealed = encryptJson(state, key);
    expect(sealed).not.toContain('secret-token');
    expect(decryptJson(sealed, key)).toEqual(state);
  });

  it('refuses tampered data and the wrong key', () => {
    const sealed = Buffer.from(encryptJson({ a: 1 }, key), 'base64');
    sealed.writeUInt8(sealed.readUInt8(sealed.length - 1) ^ 1, sealed.length - 1);
    expect(() => decryptJson(sealed.toString('base64'), key)).toThrow();
    expect(() => decryptJson(encryptJson({ a: 1 }, key), randomBytes(32))).toThrow();
  });
});
