import { describe, expect, it } from 'vitest';
import { buildFileTree, fileBadge, type FileTreeNode } from './file-tree.js';

const outline = (nodes: FileTreeNode<string>[], depth = 0): string[] => nodes.flatMap((node) => (node.kind === 'folder'
  ? [`${'  '.repeat(depth)}${node.name}/ (${node.path})`, ...outline(node.children, depth + 1)]
  : [`${'  '.repeat(depth)}${node.name}`]));

describe('buildFileTree', () => {
  it('nests by folder, folders before files, and merges single-folder chains', () => {
    const tree = buildFileTree([
      'Product/Cosmos/Compute/Core/Diagnostics/IEventSource.cs',
      'Product/Cosmos/Compute/Host.Test.Unit/WarmpathTests.cs',
      'Product/Cosmos/Compute/Host/Diagnostics/ComputeEventSource.cs',
      'README.md',
      'Product/Cosmos/Compute/Settings.xml',
    ], (path) => path);
    expect(outline(tree)).toEqual([
      'Product/Cosmos/Compute/ (Product/Cosmos/Compute)',
      '  Core/Diagnostics/ (Product/Cosmos/Compute/Core/Diagnostics)',
      '    IEventSource.cs',
      '  Host.Test.Unit/ (Product/Cosmos/Compute/Host.Test.Unit)',
      '    WarmpathTests.cs',
      '  Host/Diagnostics/ (Product/Cosmos/Compute/Host/Diagnostics)',
      '    ComputeEventSource.cs',
      '  Settings.xml',
      'README.md',
    ]);
    expect(tree[1]).toMatchObject({ kind: 'file', path: 'README.md', item: 'README.md' });
  });

  it('handles an empty list and leading slashes', () => {
    expect(buildFileTree([], (path: string) => path)).toEqual([]);
    expect(outline(buildFileTree(['/a.ts', ''], (path) => path))).toEqual(['', 'a.ts']);
  });
});

describe('fileBadge', () => {
  it('labels known file types and ignores unknown or extension-less names', () => {
    expect(fileBadge('Compute.CS')).toBe('C#');
    expect(fileBadge('app.json')).toBe('{}');
    expect(fileBadge('image.png')).toBeNull();
    expect(fileBadge('Makefile')).toBeNull();
    expect(fileBadge('.gitignore')).toBeNull();
  });
});
