#!/usr/bin/env node
// Fails when the built UI bundle grows past its budgets. Run after `vite build`.
//
// The build keeps previous hashed chunks in dist/assets (emptyOutDir: false, so
// open desktop windows can still load them), so sizes are measured only for
// assets reachable from dist/index.html, never by globbing the directory.
//
// Budgets are raw (uncompressed) bytes, about 10% above the sizes measured
// when they were set (noted per budget). Raise one only deliberately.
// Mermaid is lazily imported for diagrams and has its own budget: its chunks
// are everything that is reachable only through the mermaid core chunk.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIB = 1024;
export const BUDGETS = {
  /** The entry script plus the chunks index.html preloads with it (measured 633.5 KiB). */
  initialJs: 700 * KIB,
  /** Every non-mermaid JS chunk reachable from the entry, lazy chunks included (2,327.7 KiB). */
  totalJs: 2_560 * KIB,
  /** All stylesheets reachable from the entry (568.3 KiB). */
  css: 625 * KIB,
  /** The largest single lazily loaded, non-mermaid JS chunk (xterm, 386.3 KiB). */
  lazyChunk: 425 * KIB,
  /** All chunks reachable only through the lazily loaded mermaid core (3,292.2 KiB). */
  mermaid: 3_620 * KIB,
};

const ASSET_REFERENCE = /[\w.-]+\.(?:js|css)\b/g;

function referencedAssets(text, known) {
  const found = new Set();
  for (const match of text.matchAll(ASSET_REFERENCE)) {
    if (known.has(match[0])) found.add(match[0]);
  }
  return found;
}

export function analyzeBundle(dist) {
  const assetsDir = join(dist, 'assets');
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const known = new Set(readdirSync(assetsDir));
  const size = (name) => statSync(join(assetsDir, name)).size;
  const refs = new Map();
  const edges = (name) => {
    if (!refs.has(name)) {
      refs.set(name, name.endsWith('.js')
        ? [...referencedAssets(readFileSync(join(assetsDir, name), 'utf8'), known)].filter((ref) => ref !== name)
        : []);
    }
    return refs.get(name);
  };
  const walk = (roots, skip = () => false) => {
    const seen = new Set();
    const queue = [...roots];
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name) || skip(name)) continue;
      seen.add(name);
      queue.push(...edges(name));
    }
    return seen;
  };

  const initial = [...referencedAssets(html, known)];
  const entry = initial.find((name) => /^index-.*\.js$/.test(name));
  if (!entry) throw new Error('dist/index.html does not reference an index-*.js entry; run `vite build` first.');
  const mermaidCore = (name) => /^mermaid\.core-.*\.js$/.test(name);
  const reachable = walk(initial);
  const withoutMermaid = walk(initial, mermaidCore);
  const mermaid = [...reachable].filter((name) => !withoutMermaid.has(name));
  const js = [...withoutMermaid].filter((name) => name.endsWith('.js'));
  const initialJs = initial.filter((name) => name.endsWith('.js'));
  const lazy = js.filter((name) => !initialJs.includes(name));
  const largestLazy = lazy.reduce((best, name) => (size(name) > (best ? size(best) : -1) ? name : best), null);
  const sum = (names) => names.reduce((total, name) => total + size(name), 0);
  return {
    entry,
    measurements: {
      initialJs: { bytes: sum(initialJs), detail: initialJs.join(', ') },
      totalJs: { bytes: sum(js), detail: `${js.length} chunks` },
      css: { bytes: sum([...reachable].filter((name) => name.endsWith('.css'))), detail: 'stylesheets' },
      lazyChunk: { bytes: largestLazy ? size(largestLazy) : 0, detail: largestLazy ?? 'none' },
      mermaid: { bytes: sum(mermaid), detail: `${mermaid.length} chunks` },
    },
  };
}

function format(bytes) {
  return `${(bytes / KIB).toFixed(1)} KiB`;
}

function main() {
  const dist = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
  if (!existsSync(join(dist, 'index.html'))) {
    console.error(`No build found at ${dist}. Run \`npm run build --workspace ui\` first.`);
    process.exit(1);
  }
  const { measurements } = analyzeBundle(dist);
  let failed = false;
  for (const [name, budget] of Object.entries(BUDGETS)) {
    const { bytes, detail } = measurements[name];
    const over = bytes > budget;
    failed ||= over;
    console.log(`${over ? 'FAIL' : 'ok  '} ${name.padEnd(10)} ${format(bytes).padStart(12)} / ${format(budget).padStart(12)}  (${detail})`);
  }
  if (failed) {
    console.error('UI bundle budget exceeded. Split the new code into a lazy chunk or raise the budget deliberately.');
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
