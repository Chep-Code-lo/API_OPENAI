const SECRET_PATTERNS: RegExp[] = [
  /sk-nexus-[0-9a-f]{64}/gi,
  /mcp-nexus-[0-9a-f]{64}/gi,
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /sk-[A-Za-z0-9]{16,}/g,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /(access_token|refresh_token|id_token|client_secret|password|session_token)["']?\s*[:=]\s*["']?[^\s"',}]+/gi,
];

export function redactSecrets(input: string): string {
  let output = input;
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, (match) => {
      const prefix = match.slice(0, Math.min(8, match.indexOf('=') + 1 || match.indexOf(':') + 1 || 6));
      return `${prefix}[REDACTED]`;
    });
  }
  return output;
}

export function redactObject<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSecrets(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactObject(item)) as T;
  }
  if (value !== null && typeof value === 'object') {
    const sensitiveKeys = new Set([
      'accesstoken',
      'refreshtoken',
      'idtoken',
      'password',
      'passwordhash',
      'secret',
      'encryptedaccesstoken',
      'encryptedrefreshtoken',
      'authorization',
      'cookie',
      'apikey',
      'keyhash',
    ]);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (sensitiveKeys.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactObject(v);
      }
    }
    return out as T;
  }
  return value;
}

export function maskEmail(email: string | null | undefined): string {
  if (!email || !email.includes('@')) return 'unknown';
  const [local, domain] = email.split('@');
  if (!local || !domain) return 'unknown';
  if (local.length <= 2) {
    return `${local[0] ?? '*'}***@${domain}`;
  }
  return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
}
