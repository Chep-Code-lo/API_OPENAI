import { BlockList, isIP } from "node:net";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { AppConfig } from "@nexus/config";
import type { PrismaClient } from "@nexus/database";
import { ErrorCode, GatewayError } from "@nexus/shared";
import type { SafeUser } from "./app-auth.js";

export function configuredNetworks(value: string): BlockList {
  const list = new BlockList();
  for (const entry of value
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)) {
    const [address, prefix] = entry.split("/");
    const family = isIP(address!);
    if (!family) throw new Error("Invalid configured network address.");
    if (prefix === undefined)
      list.addAddress(address!, family === 4 ? "ipv4" : "ipv6");
    else
      list.addSubnet(address!, Number(prefix), family === 4 ? "ipv4" : "ipv6");
  }
  return list;
}

export function networkContains(list: BlockList, address: string): boolean {
  const normalized = address.startsWith("::ffff:") ? address.slice(7) : address;
  const family = isIP(normalized);
  return Boolean(
    family && list.check(normalized, family === 4 ? "ipv4" : "ipv6"),
  );
}

// The verifier is constructed once. jose caches signing keys and single-flights JWKS refresh.
export function createManagementAuthenticator(
  config: AppConfig,
  db: PrismaClient,
) {
  const jwks =
    config.MANAGEMENT_AUTH_MODE === "cloudflare" &&
    config.CF_ACCESS_ISSUER &&
    config.CF_ACCESS_AUD
      ? createRemoteJWKSet(
          new URL("/cdn-cgi/access/certs", config.CF_ACCESS_ISSUER),
          {
            timeoutDuration: 5000,
            cacheMaxAge: 600000,
            cooldownDuration: 30000,
          },
        )
      : null;
  const permittedEmails = new Set(
    config.MANAGEMENT_ALLOWED_EMAILS.split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  );
  const denied = () =>
    new GatewayError({
      code: ErrorCode.UNAUTHORIZED,
      statusCode: 401,
      message:
        "Dashboard access requires verified Cloudflare Access. Local development accepts direct localhost connections only.",
      suggestedAction:
        "Configure CF_ACCESS_ISSUER, CF_ACCESS_AUD and the existing Owner identity, then use the protected management address.",
    });
  return async (request: {
    ip: string;
    peerAddress: string;
    headers: Record<string, unknown>;
    cookies?: Record<string, string | undefined>;
  }): Promise<SafeUser> => {
    let email: string | undefined;
    if (config.MANAGEMENT_AUTH_MODE === "cloudflare" && jwks) {
      const header = request.headers["cf-access-jwt-assertion"];
      const token =
        typeof header === "string" ? header : request.cookies?.CF_Authorization;
      if (!token) throw denied();
      try {
        const { payload } = await jwtVerify(token, jwks, {
          issuer: config.CF_ACCESS_ISSUER,
          audience: config.CF_ACCESS_AUD,
          algorithms: ["RS256"],
          requiredClaims: ["exp", "iat", "sub", "email"],
        });
        email =
          typeof payload.email === "string"
            ? payload.email.toLowerCase()
            : undefined;
        if (!email) throw denied();
        if (permittedEmails.size && !permittedEmails.has(email)) throw denied();
      } catch {
        throw denied();
      }
    } else if (
      config.MANAGEMENT_AUTH_MODE === "local" &&
      config.NODE_ENV !== "production"
    ) {
      // Check the actual TCP peer; X-Forwarded-For cannot grant local access.
      if (
        !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.peerAddress)
      )
        throw denied();
    } else throw denied();

    // Resolve only an existing active Owner after external authentication succeeded.
    const owners = await db.user.findMany({
      where: {
        isActive: true,
        role: "OWNER",
        ...(config.MANAGEMENT_OWNER_ID
          ? { id: config.MANAGEMENT_OWNER_ID }
          : {}),
        ...(email && !permittedEmails.size
          ? { email: { equals: email, mode: "insensitive" } }
          : {}),
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        createdAt: true,
      },
      take: 2,
    });
    if (owners.length !== 1)
      throw new GatewayError({
        code: ErrorCode.PERMISSION_DENIED,
        statusCode: 403,
        message:
          "A unique existing Owner must be configured for the verified management identity.",
      });
    return owners[0]!;
  };
}
