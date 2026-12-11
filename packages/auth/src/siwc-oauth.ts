import { createRemoteJWKSet, jwtVerify } from "jose";
import type { AppConfig } from "@nexus/config";
import {
  generateCodeChallenge,
  generateCodeVerifier,
  generateNonce,
  generateState,
} from "@nexus/security";
import { ErrorCode, GatewayError } from "@nexus/shared";

const signingKeys = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export interface SiwcAuthRequest {
  authorizeUrl: string;
  state: string;
  nonce: string;
  codeVerifier: string;
}

export interface SiwcTokenResponse {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  expiresIn?: number;
  scope?: string;
  subject: string;
  email?: string;
  displayName?: string;
}

export function isLiveSiwcEnabled(config: AppConfig): boolean {
  return (
    config.ENABLE_LIVE_SIWC &&
    config.SIWC_CLIENT_ID.trim().length > 0 &&
    !config.SIWC_CLIENT_ID.startsWith("replace_with_")
  );
}

export function buildSiwcAuthorizeUrl(config: AppConfig): SiwcAuthRequest {
  if (!isLiveSiwcEnabled(config)) {
    throw new GatewayError({
      code: ErrorCode.SIWC_NOT_CONFIGURED,
      message:
        "Sign in with ChatGPT (SIWC) live OAuth is not configured. Register an OAuth client with OpenAI and set ENABLE_LIVE_SIWC=true and SIWC_CLIENT_ID.",
      statusCode: 503,
      retryable: false,
      suggestedAction:
        "Configure SIWC_CLIENT_ID and ENABLE_LIVE_SIWC=true in environment settings, or use dev_mock in development mode.",
    });
  }

  const state = generateState();
  const nonce = generateNonce();
  const codeVerifier = generateCodeVerifier();
  const codeChallenge = generateCodeChallenge(codeVerifier);

  const url = new URL(config.SIWC_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.SIWC_CLIENT_ID);
  url.searchParams.set("redirect_uri", config.SIWC_REDIRECT_URI);
  url.searchParams.set("scope", config.SIWC_SCOPES);
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (config.SIWC_RESOURCE) {
    url.searchParams.set("resource", config.SIWC_RESOURCE);
  }
  if (config.EXT_AGENT_HOST_ID) {
    url.searchParams.set("ext_agent_host_id", config.EXT_AGENT_HOST_ID);
  }

  return {
    authorizeUrl: url.toString(),
    state,
    nonce,
    codeVerifier,
  };
}

async function verifyIdTokenClaims(
  config: AppConfig,
  idToken: string,
  expectedNonce?: string,
): Promise<{ sub: string; email?: string; name?: string }> {
  let jwks = signingKeys.get(config.SIWC_JWKS_URL);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(config.SIWC_JWKS_URL), {
      timeoutDuration: 5000,
    });
    signingKeys.set(config.SIWC_JWKS_URL, jwks);
    if (signingKeys.size > 8)
      signingKeys.delete(signingKeys.keys().next().value!);
  }
  const { payload } = await jwtVerify(idToken, jwks, {
    issuer: config.SIWC_ISSUER,
    audience: config.SIWC_CLIENT_ID,
  });

  if (expectedNonce && payload.nonce !== expectedNonce) {
    throw new GatewayError({
      code: ErrorCode.INVALID_OAUTH_AUTH,
      message: "OIDC nonce validation failed.",
      statusCode: 400,
      retryable: false,
      suggestedAction: "Restart the Sign in with ChatGPT authorization flow.",
    });
  }

  if (typeof payload.sub !== "string" || !payload.sub) {
    throw new GatewayError({
      code: ErrorCode.INVALID_OAUTH_AUTH,
      message: "OIDC ID token missing subject claim.",
      statusCode: 400,
      retryable: false,
      suggestedAction: "Restart the Sign in with ChatGPT authorization flow.",
    });
  }

  return {
    sub: payload.sub,
    email: typeof payload.email === "string" ? payload.email : undefined,
    name: typeof payload.name === "string" ? payload.name : undefined,
  };
}

export async function exchangeSiwcCode(
  config: AppConfig,
  params: { code: string; codeVerifier: string; expectedNonce?: string },
): Promise<SiwcTokenResponse> {
  if (!isLiveSiwcEnabled(config)) {
    throw new GatewayError({
      code: ErrorCode.SIWC_NOT_CONFIGURED,
      message: "Live SIWC OAuth is not enabled.",
      statusCode: 503,
      retryable: false,
      suggestedAction: "Enable SIWC OAuth in server configuration.",
    });
  }

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: config.SIWC_CLIENT_ID,
    code: params.code,
    redirect_uri: config.SIWC_REDIRECT_URI,
    code_verifier: params.codeVerifier,
  });

  const response = await fetch(config.SIWC_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(30_000),
  });

  if (!response.ok) {
    throw new GatewayError({
      code: ErrorCode.INVALID_OAUTH_AUTH,
      message: `OAuth token exchange failed with status ${response.status}.`,
      statusCode: 401,
      retryable: false,
      suggestedAction: "Re-authenticate with ChatGPT.",
    });
  }

  const data = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
    expires_in?: number;
    scope?: string;
  };

  if (!data.access_token) {
    throw new GatewayError({
      code: ErrorCode.INVALID_OAUTH_AUTH,
      message: "OAuth token response did not include an access token.",
      statusCode: 401,
      retryable: false,
      suggestedAction: "Re-authenticate with ChatGPT.",
    });
  }

  let subject = "unknown";
  let email: string | undefined;
  let displayName: string | undefined;

  if (data.id_token) {
    const claims = await verifyIdTokenClaims(
      config,
      data.id_token,
      params.expectedNonce,
    );
    subject = claims.sub;
    email = claims.email;
    displayName = claims.name;
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    idToken: data.id_token,
    expiresIn: data.expires_in,
    scope: data.scope,
    subject,
    email,
    displayName,
  };
}

export async function refreshSiwcToken(
  config: AppConfig,
  refreshToken: string,
): Promise<Omit<SiwcTokenResponse, "subject"> & { subject?: string }> {
  if (!isLiveSiwcEnabled(config)) {
    throw new GatewayError({
      code: ErrorCode.SIWC_NOT_CONFIGURED,
      message: "Live SIWC OAuth is not enabled.",
      statusCode: 503,
      retryable: false,
      suggestedAction: "Enable SIWC OAuth in server configuration.",
    });
  }

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: config.SIWC_CLIENT_ID,
    refresh_token: refreshToken,
  });

  const response = await fetch(config.SIWC_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(30_000),
  });

  if (!response.ok) {
    throw new GatewayError({
      code: ErrorCode.EXPIRED_OAUTH_AUTH,
      message: `OAuth token refresh failed with status ${response.status}.`,
      statusCode: 401,
      retryable: false,
      suggestedAction: "Re-authenticate the ChatGPT account.",
    });
  }

  const data = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
    expires_in?: number;
    scope?: string;
  };

  if (!data.access_token) {
    throw new GatewayError({
      code: ErrorCode.EXPIRED_OAUTH_AUTH,
      message: "Refresh response did not include an access token.",
      statusCode: 401,
      retryable: false,
      suggestedAction: "Re-authenticate the ChatGPT account.",
    });
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    idToken: data.id_token,
    expiresIn: data.expires_in,
    scope: data.scope,
  };
}
