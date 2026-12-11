ALTER TABLE "UsageSnapshot" ADD COLUMN "cachedInputTokens" INTEGER,
ADD COLUMN "reasoningTokens" INTEGER, ADD COLUMN "totalTokens" INTEGER,
ADD COLUMN "modelId" TEXT, ADD COLUMN "transport" TEXT;
CREATE INDEX "UsageSnapshot_periodLabel_capturedAt_idx" ON "UsageSnapshot"("periodLabel", "capturedAt");
