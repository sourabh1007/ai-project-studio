/** How a changed file can be rendered in the PR preview, by file type. */
export type PreviewKind = 'markdown' | 'html' | 'svg' | 'image';

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon',
};

function extensionOf(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** The rendered preview a file supports, or null when only its diff makes sense. */
export function previewKind(path: string): PreviewKind | null {
  const ext = extensionOf(path);
  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') return 'markdown';
  if (ext === 'html' || ext === 'htm') return 'html';
  if (ext === 'svg') return 'svg';
  return IMAGE_MIME[ext] ? 'image' : null;
}

/** A data URL for an SVG (text) or image (base64) preview. */
export function previewDataUrl(path: string, content: string): string {
  const ext = extensionOf(path);
  if (ext === 'svg') return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content)}`;
  return `data:${IMAGE_MIME[ext] ?? 'application/octet-stream'};base64,${content}`;
}

/** Text size of the rendered preview, in percent. */
export const PREVIEW_SCALE = { min: 60, max: 240, step: 10, default: 100 } as const;

/** Steps the preview text size by `direction` steps, clamped to the allowed range. */
export function stepPreviewScale(scale: number, direction: number): number {
  const next = Math.round(scale / PREVIEW_SCALE.step) * PREVIEW_SCALE.step + direction * PREVIEW_SCALE.step;
  return Math.min(PREVIEW_SCALE.max, Math.max(PREVIEW_SCALE.min, next));
}

/**
 * The HTML shown in the sandboxed preview frame, scaled to the chosen text
 * size. The frame runs no scripts; the size is applied with a leading style.
 */
export function scaledHtml(html: string, scale: number): string {
  return `<style>:root{zoom:${scale / 100}}</style>${html}`;
}

/** True when two reads of a file show the same thing, so a live refresh can keep the current view. */
export function sameContent(
  a: { exists: boolean; tooLarge: boolean; encoding: string; content: string },
  b: { exists: boolean; tooLarge: boolean; encoding: string; content: string },
): boolean {
  return a.exists === b.exists && a.tooLarge === b.tooLarge && a.encoding === b.encoding && a.content === b.content;
}