import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { cpSync, mkdirSync } from 'node:fs';

const source = createRequire(resolve(process.argv[2]));
const target = createRequire(resolve(process.argv[3]));

const sourceClient = createRequire(
  source.resolve('@prisma/client/package.json')
);

const targetDatabase = createRequire(
  target.resolve('@nexus/database/package.json')
);

const sourcePath = dirname(
  sourceClient.resolve('.prisma/client/default')
);

const targetClient = dirname(
  targetDatabase.resolve('@prisma/client/package.json')
);

const targetPath = resolve(
  targetClient,
  '..',
  '..',
  '.prisma',
  'client'
);

mkdirSync(targetPath, { recursive: true });

cpSync(sourcePath, targetPath, {
  recursive: true,
  force: true,
  dereference: true
});

console.log('Prisma source:', sourcePath);
console.log('Prisma target:', targetPath);

const { PrismaClient } = targetDatabase('@prisma/client');
const prisma = new PrismaClient();

await prisma.$disconnect();

console.log('Prisma Client initialized successfully.');
