import { describe, expect, it } from 'vitest';
import {
  assertAccountOwnership,
  assertMinimumRole,
  buildSiwcAuthorizeUrl,
  hasMinimumRole,
} from '../../packages/auth/src/index.js';
import { loadConfig } from '../../packages/config/src/index.js';
import { UserRole } from '../../packages/shared/src/index.js';

describe('RBAC and SIWC OAuth', () => {
  it('enforces role hierarchy OWNER > ADMIN > MEMBER > VIEWER', () => {
    expect(hasMinimumRole(UserRole.OWNER, UserRole.ADMIN)).toBe(true);
    expect(hasMinimumRole(UserRole.ADMIN, UserRole.MEMBER)).toBe(true);
    expect(hasMinimumRole(UserRole.VIEWER, UserRole.MEMBER)).toBe(false);
    expect(() => assertMinimumRole(UserRole.VIEWER, UserRole.ADMIN)).toThrow();
  });

  it('enforces cross-account ownership isolation', () => {
    expect(() => assertAccountOwnership('user-a', 'user-b', UserRole.MEMBER, false)).toThrow();
    expect(() => assertAccountOwnership('user-a', 'user-a', UserRole.MEMBER, false)).not.toThrow();
    expect(() => assertAccountOwnership('user-a', 'admin-1', UserRole.ADMIN, true)).not.toThrow();
  });

  it('blocks SIWC authorize URL when ENABLE_LIVE_SIWC is false', () => {
    const cfg = loadConfig({ NODE_ENV: 'test', ENABLE_LIVE_SIWC: 'false' });
    expect(() => buildSiwcAuthorizeUrl(cfg)).toThrow(/not configured/i);
  });

  it('builds PKCE S256 SIWC authorize URL when configured', () => {
    const cfg = loadConfig({
      NODE_ENV: 'test',
      ENABLE_LIVE_SIWC: 'true',
      SIWC_CLIENT_ID: 'oaiapp_test_client_123',
    });
    const req = buildSiwcAuthorizeUrl(cfg);
    const url = new URL(req.authorizeUrl);
    expect(url.origin).toBe('https://auth.openai.com');
    expect(url.searchParams.get('client_id')).toBe('oaiapp_test_client_123');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe(req.state);
  });
});
