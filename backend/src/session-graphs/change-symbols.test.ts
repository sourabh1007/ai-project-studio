import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorkingGitAdapter } from '../working-changes/working-changes-fs-adapter.js';
import { changedSymbols, symbolLabel } from './change-symbols.js';
import { createUsageFinder } from './usage-finder.js';

const source = [
  'namespace Cosmos.Core',                         // 1
  '{',                                             // 2
  '    public sealed class WidgetFactory',         // 3
  '    {',                                         // 4
  '        private readonly int count;',           // 5
  '        public WidgetFactory(int count)',       // 6
  '        {',                                     // 7
  '            this.count = count;',               // 8
  '        }',                                     // 9
  '        public Widget Create(string name)',     // 10
  '        {',                                     // 11
  '            var widget = new Widget(name);',    // 12
  '            return widget;',                    // 13
  '        }',                                     // 14
  '        private void Log()',                    // 15
  '        {',                                     // 16
  '            Trace(count);',                     // 17
  '        }',                                     // 18
  '        public int Size { get; set; }',         // 19
  '    }',                                         // 20
  '    public interface IShape',                   // 21
  '    {',                                         // 22
  '        double Area();',                        // 23
  '    }',                                         // 24
  '}',                                             // 25
].join('\r\n');

const labels = (entries: Array<{ path: string; patch: string; text: string | null }>, max = 20) =>
  changedSymbols(entries, max).map(symbolLabel);

describe('changedSymbols', () => {
  it('reports only the members whose body or declaration changed, with their type', () => {
    expect(labels([{ path: 'src/Core/WidgetFactory.cs', text: source, patch: [
      '@@ -12,1 +12,1 @@ public sealed class WidgetFactory',
      '-            var widget = new Widget();',
      '+            var widget = new Widget(name);',
      ' ',
      '@@ -17 +17 @@',
      '-            Debug(count);',
      '+            Trace(count);',
      '@@ -19 +19 @@',
      '+        public int Size { get; set; }',
      '@@ -8 +8 @@',
      '+            this.count = count;',
      '@@ -23 +23 @@',
      '+        double Area();',
      '@@ -5 +5 @@',
      '+        private readonly int count;',
    ].join('\n') }])).toEqual(['WidgetFactory.Create', 'WidgetFactory.Size', 'WidgetFactory', 'IShape.Area']);
  });

  it('reports types declared on changed lines and deleted public members by file name', () => {
    expect(labels([
      { path: 'src/Core/Program.cs', text: null, patch: '@@ -1,2 +0,0 @@\n-internal record struct Point(int X);\n-public static void Main(string[] args)' },
      { path: 'src/Old/Legacy.cs', text: null, patch: '--- a/x\n+++ b/x\n@@ -3 +0,0 @@\n-    public void Run()\n-    private void Hidden()\n context' },
      { path: 'docs/Widget.md', text: null, patch: '+public class Ignored' },
      { path: 'src/Fs/Ab.cs', text: null, patch: '+public void X()' },
      { path: 'src/Program.cs', text: null, patch: '+public void Go()' },
      { path: 'test/Core.Tests/WidgetTests.cs', text: null, patch: '+public void ItWorks()' },
    ])).toEqual(['Point', 'Main', 'Legacy.Run', 'Ab.X']);
    expect(labels([{ path: 'a/Long.cs', text: null, patch: '+public class Alpha\n+public class Beta' }], 1)).toEqual(['Alpha']);
  });

  it('records the declaring namespace from the file or the patch', () => {
    expect(changedSymbols([{ path: 'src/Core/WidgetFactory.cs', text: source, patch: '@@ -19 +19 @@\n+        public int Size { get; set; }' }], 5))
      .toEqual([{ type: 'WidgetFactory', member: 'Size', namespace: 'Cosmos.Core' }]);
    expect(changedSymbols([{ path: 'a/Gone.cs', text: null, patch: '-namespace Old.Stuff;\n-public class Gone' }], 5))
      .toEqual([{ type: 'Gone', member: null, namespace: 'Old.Stuff' }]);
  });

  it('ignores calls, assignments and keywords that look like declarations', () => {
    const text = ['public class Box', '{', '    void Fill()', '    {', '        if (ready)', '        return Make(x);', '    }', '}'].join('\n');
    expect(labels([{ path: 'Box.cs', text, patch: '@@ -5,2 +5,2 @@\n+        if (ready)\n+        return Make(x);' }])).toEqual([]);
    expect(labels([{ path: 'Box.cs', text: 'x', patch: '@@ -1 +1 @@\n+x' }])).toEqual([]);
  });
});

describe('usage finder (real git)', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it('finds files using a changed member with its type and namespace, or a changed type', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uf-'));
    roots.push(root);
    execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'Api.cs'), 'using Cosmos.Core;\nWidgetFactory f; f.Create("a");\n');
    writeFileSync(join(root, 'src', 'Elsewhere.cs'), 'using Other.Lib;\nWidgetFactory f; f.Create("a");\n');
    writeFileSync(join(root, 'src', 'Other.cs'), 'other.Create("b");\n');
    writeFileSync(join(root, 'src', 'Shapes.cs'), 'IShape s;\n');
    writeFileSync(join(root, 'src', 'notes.md'), 'WidgetFactory Create\n');
    execFileSync('git', ['-C', root, 'add', 'src/Api.cs']);
    const find = createUsageFinder(createWorkingGitAdapter(), 30_000);
    expect(await find(root, [])).toEqual([]);
    expect(await find(root, [{ type: 'WidgetFactory', member: 'Create', namespace: 'Cosmos.Core' }, { type: 'IShape', member: null, namespace: null }, { type: null, member: 'Nowhere', namespace: null }])).toEqual([
      { path: 'src/Api.cs', symbol: 'WidgetFactory.Create' },
      { path: 'src/Shapes.cs', symbol: 'IShape' },
    ]);
    const plain = mkdtempSync(join(tmpdir(), 'uf-plain-'));
    roots.push(plain);
    await expect(find(plain, [{ type: 'X', member: null, namespace: null }])).rejects.toThrow(/Finding uses of the changed code failed/);
    const silent = createUsageFinder({ run: async () => ({ code: 2, stdout: Buffer.alloc(0), stderr: '' }) } as never, 1000);
    await expect(silent(root, [{ type: 'X', member: null, namespace: null }])).rejects.toThrow('Finding uses of the changed code failed: git reported an error');
  });
});