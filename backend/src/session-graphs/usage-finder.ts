import type { WorkingGitPort } from '../working-changes/working-changes-contract.js';
import { utf8 } from '../working-changes/diff-parse.js';
import { symbolLabel, type ChangedSymbol } from './change-symbols.js';

/** A code file that uses one piece of the changed code. */
export interface SymbolUsage {
  path: string;
  /** The changed symbol's label (`Type.Member`). */
  symbol: string;
}

/** `git grep` searches run at once; the rest wait for a free slot. */
const PARALLEL_SEARCHES = 4;

/**
 * Finds the C#, F# and VB files that use the changed code: files that mention
 * a changed member together with its type, or a changed type, and the
 * namespace it is declared in (so common names alone do not count). Runs `git grep` (separate processes, so the
 * API stays responsive), one search per symbol.
 */
export function createUsageFinder(git: WorkingGitPort, timeoutMs: number) {
  async function search(root: string, symbol: ChangedSymbol): Promise<SymbolUsage[]> {
    const args = ['-c', 'core.quotepath=false', 'grep', '-I', '-w', '-F', '-l', '-z', '--untracked', '--all-match'];
    for (const term of [symbol.namespace, symbol.type, symbol.member]) if (term) args.push('-e', term);
    args.push('--', '*.cs', '*.fs', '*.vb');
    const result = await git.run(root, args, { timeoutMs });
    if (result.code === 1) return [];
    if (result.code !== 0) throw new Error(`Finding uses of the changed code failed: ${result.stderr.trim() || 'git reported an error'}`);
    const label = symbolLabel(symbol);
    return result.stdout.toString('latin1').split('\0').filter(Boolean).map((path) => ({ path: utf8(path), symbol: label }));
  }

  return async function findUsages(root: string, symbols: readonly ChangedSymbol[]): Promise<SymbolUsage[]> {
    const results: SymbolUsage[][] = [];
    let next = 0;
    const worker = async () => {
      while (next < symbols.length) {
        const index = next++;
        results[index] = await search(root, symbols[index]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_SEARCHES, symbols.length) }, worker));
    return results.flat();
  };
}