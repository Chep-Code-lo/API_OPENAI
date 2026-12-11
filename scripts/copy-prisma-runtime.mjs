import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { cpSync } from 'node:fs';
const source = createRequire(resolve(process.argv[2]));
const target = createRequire(resolve(process.argv[3]));
const sourceClient = createRequire(source.resolve('@prisma/client/package.json'));
const targetDatabase = createRequire(target.resolve('@nexus/database/package.json'));
const targetClient = dirname(targetDatabase.resolve('@prisma/client/package.json'));
cpSync(dirname(sourceClient.resolve('.prisma/client/default')), join(dirname(targetClient), '.prisma/client'), { recursive: true });
