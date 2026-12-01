/** A folder or file in a pull request file tree. */
export type FileTreeNode<T> =
  | { kind: 'folder'; name: string; path: string; children: FileTreeNode<T>[] }
  | { kind: 'file'; name: string; path: string; item: T };

interface MutableFolder<T> {
  folders: Map<string, MutableFolder<T>>;
  files: { name: string; path: string; item: T }[];
}

/**
 * Groups files by folder, like a pull request's Files view: folders first, then
 * files, each sorted by name. A folder whose only child is another folder is
 * merged into one row (`Core/Diagnostics`) so deep paths stay compact.
 */
export function buildFileTree<T>(items: readonly T[], pathOf: (item: T) => string): FileTreeNode<T>[] {
  const root: MutableFolder<T> = { folders: new Map(), files: [] };
  for (const item of items) {
    const parts = pathOf(item).split('/').filter(Boolean);
    let folder = root;
    for (const part of parts.slice(0, -1)) {
      let next = folder.folders.get(part);
      if (!next) {
        next = { folders: new Map(), files: [] };
        folder.folders.set(part, next);
      }
      folder = next;
    }
    folder.files.push({ name: parts[parts.length - 1] ?? '', path: pathOf(item), item });
  }
  return toNodes(root, '');
}

function toNodes<T>(folder: MutableFolder<T>, prefix: string): FileTreeNode<T>[] {
  const byName = (left: { name: string }, right: { name: string }) => left.name.localeCompare(right.name);
  const folders = [...folder.folders].map(([name, child]) => {
    let label = name;
    let current = child;
    // Merge chains of folders that contain exactly one folder and no files.
    while (current.files.length === 0 && current.folders.size === 1) {
      const [[nextName, next]] = [...current.folders];
      label = `${label}/${nextName}`;
      current = next;
    }
    const path = prefix ? `${prefix}/${label}` : label;
    return { kind: 'folder' as const, name: label, path, children: toNodes(current, path) };
  }).sort(byName);
  const files = folder.files.map((file) => ({ kind: 'file' as const, ...file })).sort(byName);
  return [...folders, ...files];
}

const FILE_BADGES: Record<string, string> = {
  cs: 'C#', ts: 'TS', tsx: 'TS', js: 'JS', jsx: 'JS', mjs: 'JS', cjs: 'JS', py: 'PY', go: 'GO', rs: 'RS',
  java: 'JV', kt: 'KT', cpp: 'C++', cc: 'C++', h: 'H', hpp: 'H', c: 'C', json: '{}', md: 'MD', yml: 'YML', yaml: 'YML',
  xml: '<>', config: '<>', csproj: '<>', props: '<>', targets: '<>', html: '<>', css: 'CSS', scss: 'CSS',
  sql: 'SQL', ps1: 'PS', sh: 'SH', bicep: 'BI', txt: 'TXT',
};

/** A short type badge for a file name (`C#`, `TS`, `{}`), or null for unknown types. */
export function fileBadge(name: string): string | null {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? FILE_BADGES[name.slice(dot + 1).toLowerCase()] ?? null : null;
}
