import { describe, expect, it } from 'vitest';
import { PREVIEW_SCALE, previewDataUrl, previewKind, sameContent, scaledHtml, stepPreviewScale } from './file-preview.js';

describe('file preview helpers', () => {
  it('compares file reads and reads Windows paths', () => {
    const read = { exists: true, tooLarge: false, encoding: 'utf8', content: '<h1>' };
    expect(sameContent(read, { ...read })).toBe(true);
    expect(sameContent(read, { ...read, content: '<h2>' })).toBe(false);
    expect(previewKind('C:\\Users\\me.v2\\deck.html')).toBe('html');
    expect(previewKind('C:\\Users\\me.v2\\README')).toBeNull();
  });
  it('picks a rendered preview by file type', () => {
    expect(previewKind('docs/Design.MD')).toBe('markdown');
    expect(previewKind('a.markdown')).toBe('markdown');
    expect(previewKind('a.mdx')).toBe('markdown');
    expect(previewKind('site/index.html')).toBe('html');
    expect(previewKind('a.htm')).toBe('html');
    expect(previewKind('icon.svg')).toBe('svg');
    expect(previewKind('photo.JPG')).toBe('image');
    expect(previewKind('src/app.ts')).toBeNull();
    expect(previewKind('Makefile')).toBeNull();
    expect(previewKind('.md')).toBeNull();
  });

  it('builds data URLs for SVG text and base64 images', () => {
    expect(previewDataUrl('a.svg', '<svg/>')).toBe('data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E');
    expect(previewDataUrl('a.png', 'AAA=')).toBe('data:image/png;base64,AAA=');
    expect(previewDataUrl('a.bin', 'AAA=')).toBe('data:application/octet-stream;base64,AAA=');
  });

  it('steps and clamps the text size', () => {
    expect(stepPreviewScale(100, 1)).toBe(110);
    expect(stepPreviewScale(104, -1)).toBe(90);
    expect(stepPreviewScale(PREVIEW_SCALE.max, 1)).toBe(PREVIEW_SCALE.max);
    expect(stepPreviewScale(PREVIEW_SCALE.min, -1)).toBe(PREVIEW_SCALE.min);
  });

  it('scales sandboxed HTML with a leading style', () => {
    expect(scaledHtml('<p>x</p>', 150)).toBe('<style>:root{zoom:1.5}</style><p>x</p>');
  });
});