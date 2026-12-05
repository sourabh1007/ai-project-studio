import { describe, expect, it } from 'vitest';
import { consoleLinkAt, findConsoleLinks } from './console-links.js';

describe('console links', () => {
  it('finds web links and trims trailing punctuation', () => {
    expect(findConsoleLinks('See https://dev.azure.com/org/_git/repo/pullrequest/12). Done')).toEqual([
      { kind: 'url', target: 'https://dev.azure.com/org/_git/repo/pullrequest/12', start: 4, end: 54 },
    ]);
    expect(consoleLinkAt('mail mailto:a@b.com now', 8)).toMatchObject({ kind: 'url', target: 'mailto:a@b.com' });
  });

  it('finds Windows, UNC, POSIX and relative file paths with line numbers', () => {
    const text = 'Wrote C:\\Users\\me\\.copilot\\session-state\\1\\files\\deck.html and "src/app.ts:42:7", ./notes.md; \\\\srv\\share\\r.docx /home/me/a.txt';
    const links = findConsoleLinks(text);
    expect(links.map((link) => link.kind === 'file' ? [link.target, link.line] : link.target)).toEqual([
      ['C:\\Users\\me\\.copilot\\session-state\\1\\files\\deck.html', null],
      ['src/app.ts', 42],
      ['./notes.md', null],
      ['\\\\srv\\share\\r.docx', null],
      ['/home/me/a.txt', null],
    ]);
    expect(consoleLinkAt(text, text.indexOf('deck.html'))).toMatchObject({ kind: 'file', target: links[0]!.target });
    expect(consoleLinkAt(text, 2)).toBeNull();
  });

  it('ignores paths inside URLs and e-mail addresses, and words without extensions', () => {
    expect(findConsoleLinks('open https://x.dev/a/b.html now')).toHaveLength(1);
    expect(findConsoleLinks('ping me@corp.com about version 1.2 and README')).toEqual([]);
    expect(findConsoleLinks('(deck.html)')).toEqual([{ kind: 'file', target: 'deck.html', line: null, start: 1, end: 10 }]);
  });
});
