CREATE TABLE "RecoveryCheckpoint" (
 "id" UUID PRIMARY KEY, "keyId" UUID NOT NULL REFERENCES "ApiKey"("id") ON DELETE CASCADE,
 "ownerId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
 "session" TEXT NOT NULL, "responseRef" TEXT, "version" INTEGER NOT NULL, "request" TEXT NOT NULL,
 "accountId" UUID, "model" TEXT, "routing" TEXT NOT NULL, "transport" TEXT,
 "status" TEXT NOT NULL, "payload" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "RecoveryCheckpoint_keyId_session_request_key" ON "RecoveryCheckpoint"("keyId","session","request");
CREATE INDEX "RecoveryCheckpoint_ownerId_createdAt_idx" ON "RecoveryCheckpoint"("ownerId","createdAt");
CREATE INDEX "RecoveryCheckpoint_keyId_session_version_idx" ON "RecoveryCheckpoint"("keyId","session","version");
CREATE INDEX "RecoveryCheckpoint_expiresAt_idx" ON "RecoveryCheckpoint"("expiresAt");
CREATE INDEX "RecoveryCheckpoint_keyId_responseRef_idx" ON "RecoveryCheckpoint"("keyId","responseRef");
