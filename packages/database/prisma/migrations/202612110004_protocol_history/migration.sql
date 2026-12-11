CREATE TABLE "NativeProtocolHistory" (
  "ref" TEXT PRIMARY KEY,
  "keyId" UUID NOT NULL REFERENCES "ApiKey"("id") ON DELETE CASCADE,
  "payload" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "NativeProtocolHistory_expiresAt_idx" ON "NativeProtocolHistory"("expiresAt");
