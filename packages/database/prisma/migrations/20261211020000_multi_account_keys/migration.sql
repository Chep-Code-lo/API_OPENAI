CREATE TABLE "ApiKeyAccount" (
    "apiKeyId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    CONSTRAINT "ApiKeyAccount_pkey" PRIMARY KEY ("apiKeyId", "accountId")
);
CREATE INDEX "ApiKeyAccount_accountId_idx" ON "ApiKeyAccount"("accountId");
ALTER TABLE "ApiKeyAccount" ADD CONSTRAINT "ApiKeyAccount_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "ApiKey"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ApiKeyAccount" ADD CONSTRAINT "ApiKeyAccount_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CodexAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
INSERT INTO "ApiKeyAccount" ("apiKeyId", "accountId") SELECT "id", "accountId" FROM "ApiKey";
