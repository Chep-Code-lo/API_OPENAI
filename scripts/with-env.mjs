import { loadEnvFile } from 'node:process';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));

// Reuse the pnpm CLI that launched this package script, including on Windows.
if (!process.env.npm_execpath) {
  throw new Error('Run this script through pnpm.');
}
const cli = process.env.npm_execpath;
const nativeCli = /\.(exe|com)$/i.test(cli);
const child = spawn(nativeCli ? cli : process.execPath,
  nativeCli ? process.argv.slice(2) : [cli, ...process.argv.slice(2)], {
  cwd: root,
  env: { ...process.env, ...(process.argv.slice(2).includes('build') ? { NODE_ENV: 'production' } : {}) },
  stdio: 'inherit',
});
child.on('error', (error) => {
  console.error(error);
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
