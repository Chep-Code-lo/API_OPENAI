ALTER TABLE "NativeSession" ADD CONSTRAINT "NativeSession_keyId_fkey" FOREIGN KEY ("keyId") REFERENCES "ApiKey"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "NativeSession" ADD CONSTRAINT "NativeSession_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CodexAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
