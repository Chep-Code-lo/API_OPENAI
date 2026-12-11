import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  generateCodeChallenge,
  generateCodeVerifier,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  maskEmail,
  redactObject,
  redactSecrets,
  verifyPassword,
} from '../../packages/security/src/index.js';

describe('Security primitives', () => {
  const testKey = 'a'.repeat(64);

  it('encrypts and decrypts secrets with AES-256-GCM', () => {
    const plaintext = 'oauth_access_token_secret_value_12345';
    const encrypted = encryptSecret(plaintext, testKey);
    expect(encrypted).not.toContain(plaintext);
    expect(encrypted.split('.')).toHaveLength(3);
    const decrypted = decryptSecret(encrypted, testKey);
    expect(decrypted).toBe(plaintext);
  });

  it('rejects tampered ciphertext', () => {
    const encrypted = encryptSecret('secret', testKey);
    const tampered = encrypted.slice(0, -2) + 'xx';
    expect(() => decryptSecret(tampered, testKey)).toThrow();
  });

  it('hashes and verifies passwords with scrypt', async () => {
    const hash = await hashPassword('StrongPassphrase!2026');
    expect(hash.startsWith('scrypt:')).toBe(true);
    expect(await verifyPassword('StrongPassphrase!2026', hash)).toBe(true);
    expect(await verifyPassword('WrongPassphrase', hash)).toBe(false);
  });

  it('generates PKCE verifier and S256 challenge', () => {
    const verifier = generateCodeVerifier();
    const challenge = generateCodeChallenge(verifier);
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(challenge).not.toBe(verifier);
  });

  it('redacts Bearer tokens, JWTs, and sensitive object keys', () => {
    const input = 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature';
    const redacted = redactSecrets(input);
    expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(redacted).toContain('[REDACTED]');

    const obj = redactObject({
      label: 'Test',
      accessToken: 'secret-token',
      nested: { refreshToken: 'secret-refresh' },
    });
    expect(obj.accessToken).toBe('[REDACTED]');
    expect(obj.nested.refreshToken).toBe('[REDACTED]');
    expect(obj.label).toBe('Test');
  });

  it('masks email addresses safely', () => {
    expect(maskEmail('developer@example.com')).toBe('de***r@example.com');
    expect(maskEmail(null)).toBe('unknown');
  });

  it('redacts gateway API keys and their stored hashes', () => {
    const key = 'sk-nexus-' + 'a'.repeat(64);
    expect(redactSecrets(`key=${key}`)).not.toContain(key);
    const mcp = 'mcp-nexus-' + 'b'.repeat(64);
    expect(redactSecrets(`token=${mcp}`)).not.toContain(mcp);
    expect(redactObject({ apiKey: key, keyHash: 'stored-hash' })).toEqual({ apiKey: '[REDACTED]', keyHash: '[REDACTED]' });
  });

  it('hashes session tokens deterministically', () => {
    const raw = generateSessionToken();
    const h1 = hashSessionToken(raw);
    const h2 = hashSessionToken(raw);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(raw);
  });
});
