import { describe, expect, it } from 'vitest';
import { providerResetAt } from '../../apps/api/src/services/native/monitoring.js';
describe('native provider reset observations', () => {
  it('uses the latest observed retry/reset window, including compound duration units', () => {
    const now = Date.UTC(2026, 11, 11);
    expect(providerResetAt(new Headers({ 'retry-after': '2', 'x-ratelimit-reset-tokens': '1m2.5s', 'x-ratelimit-reset-requests': '1500ms' }), now)?.getTime()).toBe(now + 62500);
  });
  it('accepts Retry-After HTTP dates and leaves absent or malformed provider limits unknown', () => {
    const now = Date.UTC(2026,11,11);
    expect(providerResetAt(new Headers({ 'retry-after': new Date(now + 60000).toUTCString() }), now)?.getTime()).toBe(now+60000);
    expect(providerResetAt(new Headers(), now)).toBeNull();
    expect(providerResetAt(new Headers({ 'x-ratelimit-reset-tokens':'unknown', 'retry-after':'invalid' }), now)).toBeNull();
  });
});
