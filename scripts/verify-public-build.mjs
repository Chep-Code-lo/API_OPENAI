import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const expected = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';
const privateValues = ['ENCRYPTION_MASTER_KEY', 'SESSION_SECRET', 'POSTGRES_PASSWORD', 'REDIS_PASSWORD']
  .map(name => process.env[name]).filter(value => value && value.length >= 16);
let apiBaseUrlVerified = false, privateValueFound = false, checkedChunks = 0;
function scan(path) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) scan(file);
    else if (entry.name.endsWith('.js')) {
      const source = readFileSync(file, 'utf8'); checkedChunks++;
      apiBaseUrlVerified ||= source.includes(expected);
      privateValueFound ||= privateValues.some(value => source.includes(value));
    }
  }
}
scan('apps/web/.next/static');
console.log(JSON.stringify({ apiBaseUrlVerified, privateValueFound, checkedChunks }));
if (!apiBaseUrlVerified || privateValueFound) process.exitCode = 1;
