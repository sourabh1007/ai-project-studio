/**
 * Thin process entry for `npm run eval` (deterministic replay). All logic lives
 * in eval-commands.ts and is unit-tested; this file only binds process IO.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runReplayCommand } from './eval-commands.js';

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

process.exitCode = await runReplayCommand(process.argv.slice(2), {
  datasetsDir: resolve(backendRoot, 'evals', 'datasets'),
  reportsDir: resolve(backendRoot, 'evals', 'reports'),
  print: (text) => process.stdout.write(text),
});
