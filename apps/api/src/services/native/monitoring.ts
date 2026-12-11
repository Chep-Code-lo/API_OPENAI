// Provider reset headers are observations, not an estimate of subscription quota.
export function providerResetAt(headers: Headers, now = Date.now()): Date | null {
  const dates: number[] = [];
  const retry = headers.get('retry-after');
  if (retry) {
    const date = /^\d+(?:\.\d+)?$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry);
    if (Number.isFinite(date) && date >= now) dates.push(date);
  }
  for (const name of ['x-ratelimit-reset-requests', 'x-ratelimit-reset-tokens']) {
    const value = headers.get(name);
    if (!value || !/^(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+$/.test(value)) continue;
    let delay = 0;
    const units: Record<string, number> = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };
    for (const part of value.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)) delay += Number(part[1]) * units[part[2]!]!;
    if (Number.isFinite(delay) && delay <= 30 * 86400000) dates.push(now + delay);
  }
  return dates.length ? new Date(Math.max(...dates)) : null;
}
