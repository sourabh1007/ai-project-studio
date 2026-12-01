import { createHash } from 'node:crypto';
import { utf8 } from '../working-changes/diff-parse.js';
import type { WorkingGitPort } from '../working-changes/working-changes-contract.js';

/**
 * Lists a repository's tracked MSBuild project files. The signature is a hash
 * of `git ls-files -s` (paths plus blob ids), so it changes exactly when a
 * project file is added, removed or edited and a scan can be reused until then.
 */
export function createProjectLister(git: WorkingGitPort, timeoutMs: number) {
  return async function listProjects(root: string): Promise<{ signature: string; paths: string[] }> {
    const result = await git.run(root, ['-c', 'core.quotepath=false', 'ls-files', '-s', '-z', '--', '*.csproj', '*.fsproj', '*.vbproj'], { timeoutMs });
    if (result.code !== 0) throw new Error(`Listing the repository's projects failed: ${result.stderr.trim() || 'git reported an error'}`);
    const records = result.stdout.toString('latin1').split('\0').filter(Boolean);
    return {
      signature: createHash('sha256').update(result.stdout).digest('hex').slice(0, 24),
      paths: records.map((record) => utf8(record.slice(record.indexOf('\t') + 1))),
    };
  };
}
