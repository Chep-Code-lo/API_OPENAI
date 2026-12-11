import { createHash, randomBytes } from 'node:crypto';

export function generateCodeVerifier(byteLength = 48): string {
  return randomBytes(byteLength).toString('base64url');
}

export function generateCodeChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

export function generateState(): string {
  return randomBytes(24).toString('base64url');
}

export function generateNonce(): string {
  return randomBytes(24).toString('base64url');
}
