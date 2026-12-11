CREATE TABLE "NativeProvider" (
 "id" UUID NOT NULL, "accountId" UUID NOT NULL, "name" TEXT NOT NULL,
 "baseUrl" TEXT NOT NULL, "encryptedApiKey" TEXT NOT NULL,
 "disabled" BOOLEAN NOT NULL DEFAULT false, "health" JSONB,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "NativeProvider_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "NativeProvider_accountId_key" ON "NativeProvider"("accountId");
ALTER TABLE "NativeProvider" ADD CONSTRAINT "NativeProvider_accountId_fkey"
 FOREIGN KEY ("accountId") REFERENCES "CodexAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TABLE "NativeSession" (
 "id" UUID NOT NULL, "keyId" UUID NOT NULL, "accountId" UUID NOT NULL,
 "bindingHash" TEXT NOT NULL, "kind" TEXT NOT NULL,
 "expiresAt" TIMESTAMP(3) NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "NativeSession_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "NativeSession_keyId_bindingHash_key" ON "NativeSession"("keyId", "bindingHash");
CREATE INDEX "NativeSession_expiresAt_idx" ON "NativeSession"("expiresAt");
