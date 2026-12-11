ALTER TABLE "CodexAccount" ADD COLUMN "cooldownUntil" TIMESTAMP(3), ADD COLUMN "quotaCheckedAt" TIMESTAMP(3), ADD COLUMN "quotaSnapshot" JSONB;
ALTER TABLE "ApiKey" ADD COLUMN "routingMode" TEXT NOT NULL DEFAULT 'manual';
CREATE TABLE "ApiKeySecret" (
  "apiKeyId" UUID PRIMARY KEY,
  "encryptedValue" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ApiKeySecret_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "ApiKey"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "McpToken" (
  "id" UUID PRIMARY KEY,
  "ownerId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "prefix" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "scopes" TEXT[] NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "lastUsedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "McpToken_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "McpToken_tokenHash_key" ON "McpToken"("tokenHash");
CREATE INDEX "McpToken_ownerId_idx" ON "McpToken"("ownerId");
