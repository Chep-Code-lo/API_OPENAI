import type { AppConfig } from '@nexus/config';
import { decryptSecret } from '@nexus/security';
import { ErrorCode, GatewayError } from '@nexus/shared';

export function approvedBaseUrl(value: string, config: AppConfig): URL {
  const url = new URL(value);
  const allowed = config.NATIVE_ALLOWED_ORIGINS.split(',').map(item => item.trim());
  const testLocal = config.NODE_ENV === 'test' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || !allowed.includes(url.origin) || (url.protocol !== 'https:' && !testLocal)) {
    throw new GatewayError({ code: ErrorCode.PERMISSION_DENIED, message: 'Native provider URL is not in the administrator HTTPS origin allowlist.', statusCode: 403 });
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/';
  return url;
}

export function upstreamHeaders(incoming: Record<string, unknown>, encryptedKey: string, config: AppConfig): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming)) {
    // Protocol/session extensions are preserved. Client credentials and proxy controls are not.
    if (typeof value === 'string' && (/^(openai-|x-openai-|x-codex-)/i.test(name) || ['session-id', 'thread-id', 'x-client-request-id', 'originator', 'version', 'user-agent', 'accept', 'content-type', 'if-none-match'].includes(name))) headers.set(name, value);
  }
  headers.set('authorization', `Bearer ${decryptSecret(encryptedKey, config.ENCRYPTION_MASTER_KEY)}`);
  headers.set('accept-encoding', 'identity');
  return headers;
}
