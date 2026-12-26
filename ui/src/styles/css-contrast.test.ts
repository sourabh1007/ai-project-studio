import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ACCENT_KEYS, resolveAccent } from '../lib/accent.js';
import { IDE_PALETTES } from '../lib/terminal-schemes.js';

/*
 * Composed contrast for default palettes only: foregrounds are resolved the
 * way the CSS does (sRGB color-mix / alpha tint over the real surface). User
 * accents are deliberately out of scope (see lib/accent.test.ts).
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const tokens = `\n${read(join(here, 'design-tokens.css'))}`;

type Rgb = [number, number, number];
const hex = (value: string): Rgb => {
  const h = value.replace('#', '');
  return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16)) as Rgb;
};
const lum = (rgb: Rgb): number => {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: Rgb, b: Rgb): number => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
const blend = (fg: Rgb, bg: Rgb, alpha: number): Rgb =>
  fg.map((v, i) => v * alpha + bg[i]! * (1 - alpha)) as Rgb;

function block(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`missing block ${selector}`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) out[m[1]!] = m[2]!;
  return out;
}

const root = block(tokens, ':root');
const light = { ...root, ...block(tokens, ":root,\n[data-theme='light']") };
const dark = { ...root, ...block(tokens, "[data-theme='dark']") };
const VARIANTS: Record<string, { dark: boolean; t: Record<string, string> }> = {
  light: { dark: false, t: light },
  dark: { dark: true, t: dark },
  'clarity-light': { dark: false, t: { ...light, ...block(tokens, "[data-appearance='clarity'][data-theme='light']") } },
  'clarity-dark': { dark: true, t: { ...dark, ...block(tokens, "[data-appearance='clarity'][data-theme='dark']") } },
  'futuristic-light': { dark: false, t: { ...light, ...block(tokens, "[data-appearance='futuristic'][data-theme='light']") } },
  'futuristic-dark': { dark: true, t: { ...dark, ...block(tokens, "[data-appearance='futuristic'][data-theme='dark']") } },
};
const PALETTE_VARIANTS = IDE_PALETTES.filter((palette) => palette !== 'default').flatMap((palette) =>
  (['light', 'dark'] as const).map((theme) => {
    const t = { ...(theme === 'dark' ? dark : light), ...block(tokens, `[data-palette='${palette}'][data-theme='${theme}']`) };
    VARIANTS[`${palette}-${theme}`] = { dark: theme === 'dark', t };
    return { palette, theme, t };
  }));
const SURFACES = ['--surface', '--surface-strong', '--panel', '--panel-sidebar', '--panel-inset', '--panel-editor'];
// Appearances and IDE schemes derive these from their own AA-checked colours
// (design-tokens.css "Derived readable tokens"); defaults carry hand-tuned hex.
// Schemes mix the hue 70% toward --text; appearances only swap the border.
const DERIVED: Record<string, string> = {
  '--success-text': '--success', '--warning-text': '--warning', '--danger-text': '--danger', '--border-control': '--border-strong',
};
const isDefault = (variant: string) => variant === 'light' || variant === 'dark';
const isAppearance = (variant: string) => /^(clarity|futuristic)-/.test(variant);
const toHex = (rgb: Rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const resolveToken = (t: Record<string, string>, variant: string, name: string): string => {
  if (isDefault(variant) || !DERIVED[name]) return t[name]!;
  if (isAppearance(variant)) return name === '--border-control' ? t['--border-strong']! : t[name]!;
  return toHex(blend(hex(t[DERIVED[name]!]!), hex(t['--text']!), 0.7));
};

interface Row { label: string; variant: string; value: number; min: number }
const rows: Row[] = [];

function record(label: string, variant: string, fg: Rgb, bg: Rgb, min: number): void {
  rows.push({ label, variant, value: Math.round(ratio(fg, bg) * 100) / 100, min });
}

type Fg = (t: Record<string, string>, dark: boolean, variant: string) => Rgb;
/** Text (or, with `min`, a UI boundary) over an optional alpha tint of a token, over each surface. */
function onSurfaces(label: string, fg: Fg, tint?: { token: string; alpha: number }, min = 4.5,
  surfaces: readonly string[] = SURFACES): void {
  for (const [variant, { dark: isDark, t }] of Object.entries(VARIANTS)) {
    for (const surface of surfaces) {
      const base = hex(t[surface]!);
      const bg = tint ? blend(hex(resolveToken(t, variant, tint.token)), base, tint.alpha) : base;
      record(`${label} on ${surface}`, variant, fg(t, isDark, variant), bg, min);
    }
  }
}
const token = (name: string): Fg => (t, _dark, variant) => hex(resolveToken(t, variant, name));
const tokenMix = (name: string, pct: number): Fg => (t, _dark, variant) =>
  blend(hex(resolveToken(t, variant, name)), hex(t['--text']!), pct);

// Status bar: neutral background; every label uses the bar's foreground and
// errors use --danger-text (non-text error dot --danger at 3:1).
for (const [variant, { t }] of Object.entries(VARIANTS)) {
  const bar = hex(t['--statusbar-bg']!);
  record('statusbar label (statusbar-fg)', variant, hex(t['--statusbar-fg']!), bar, 4.5);
  if (isDefault(variant) || variant.startsWith('clarity') || variant.startsWith('futuristic')) {
    record('statusbar error label (danger-text)', variant, hex(resolveToken(t, variant, '--danger-text')), bar, 4.5);
    record('statusbar error dot (non-text)', variant, hex(t['--danger']!), bar, 3);
  }
}

// Task Tracker kinds: fills carry --on-fill; -text variants sit on 14% tints.
for (const kind of ['review', 'agent', 'session']) {
  for (const [variant, { t }] of Object.entries(VARIANTS)) {
    record(`planner ${kind} on-fill text on fill`, variant, hex(t['--on-fill']!), hex(t[`--kind-${kind}`]!), 4.5);
  }
  onSurfaces(`planner ${kind} chip text`, token(`--kind-${kind}-text`), { token: `--kind-${kind}`, alpha: 0.14 });
}
onSurfaces('planner summary date (agent)', token('--kind-agent-text'), { token: '--kind-agent', alpha: 0.12 });

// Accent-hued text on accent tints (buttons, chips, selected rows).
// Runtime accents (every preset) resolve --accent/--accent-text in lib/accent.ts.
for (const accent of ACCENT_KEYS) {
  for (const [variant, { dark: isDark, t }] of Object.entries(VARIANTS)) {
    const resolved = resolveAccent(accent, isDark ? 'dark' : 'light');
    for (const surface of SURFACES) {
      record(`accent ${accent} accent-text on 14% tint on ${surface}`, variant, hex(resolved.text),
        blend(hex(resolved.color), hex(t[surface]!), 0.14), 4.5);
    }
  }
}
// Semantic status text on surfaces and on 14% tints of its own hue.
for (const [name, hue] of [['--success-text', '--success'], ['--warning-text', '--warning'], ['--danger-text', '--danger']]) {
  onSurfaces(`${name}`, token(name!));
  onSurfaces(`${name} on 14% tint`, token(name!), { token: hue!, alpha: 0.14 });
}
for (const [variant, { t }] of Object.entries(VARIANTS)) {
  record('on-danger text on danger fill', variant, hex(t['--on-danger']!), hex(t['--danger']!), 4.5);
}
// Control boundaries (inputs, selects, secondary buttons) need 3:1.
onSurfaces('border-control boundary', token('--border-control'), undefined, 3,
  ['--surface', '--panel', '--panel-sidebar', '--bg', '--panel-editor']);
// Charts and graphs: each categorical colour is a 3:1 graphic on the canvas.
for (let index = 1; index <= 6; index++) {
  onSurfaces(`chart-${index} graphic`, token(`--chart-${index}`), undefined, 3, ['--surface', '--panel-editor', '--bg']);
}
// Disabled text is exempt from WCAG; keep it at least 3:1 so it stays legible.
onSurfaces('text-disabled (exempt, >=3)', token('--text-disabled'), undefined, 3,
  ['--surface', '--surface-strong', '--panel']);
// Chart-hued text in Monitors, Review Board and graphs (mixed toward --text).
onSurfaces('automation mode long', tokenMix('--chart-5', 0.45), { token: '--chart-5', alpha: 0.14 });
onSurfaces('automation mode short', tokenMix('--chart-4', 0.5), { token: '--chart-4', alpha: 0.14 });
onSurfaces('rb-fs problem', tokenMix('--chart-2', 0.45), { token: '--chart-2', alpha: 0.1 });
onSurfaces('rb-fs recommendation', tokenMix('--success', 0.45), { token: '--success', alpha: 0.1 });
onSurfaces('rb-fs risk', tokenMix('--chart-1', 0.45), { token: '--chart-1', alpha: 0.1 });
onSurfaces('metamodel low', token('--success-text'), { token: '--success', alpha: 0.16 });
onSurfaces('metamodel medium', token('--warning-text'), { token: '--warning', alpha: 0.18 });
onSurfaces('metamodel high/warn', token('--danger-text'), { token: '--danger', alpha: 0.16 });
onSurfaces('provider badge copilot / diff hunk', tokenMix('--chart-4', 0.65));
onSurfaces('provider badge agency', tokenMix('--chart-5', 0.55));
onSurfaces('status text warning', token('--warning'));
onSurfaces('status text danger', token('--danger'));
onSurfaces('status text success', token('--success'));
for (const { palette, theme, t } of PALETTE_VARIANTS) {
  const variant = `${palette}-${theme}`;
  for (const surface of [...SURFACES, '--panel-titlebar', '--item-hover', '--item-active']) {
    for (const fg of ['--text', '--text-muted', '--text-faint']) {
      record(`${fg} on ${surface}`, variant, hex(t[fg]!), hex(t[surface]!), 4.5);
    }
  }
  record('activity icon on activity bar', variant, hex(t['--activity-fg']!), hex(t['--panel-activitybar']!), 4.5);
  for (const accent of ACCENT_KEYS) {
    record(`accent ${accent} link on --panel`, variant, hex(resolveAccent(accent, theme).color), hex(t['--panel']!), 4.5);
  }
}

describe('composed contrast of default palettes', () => {
  it('covers every default theme, appearance and IDE color scheme variant', () => {
    expect(new Set(rows.map((r) => r.variant)).size).toBe(6 + PALETTE_VARIANTS.length);
    expect(PALETTE_VARIANTS).toHaveLength((IDE_PALETTES.length - 1) * 2);
    if (process.env.CSS_RATIOS) console.table(rows.filter((r) => r.value < r.min + 0.6));
    if (process.env.CSS_RATIOS_OUT) {
      writeFileSync(process.env.CSS_RATIOS_OUT, ['variant\tpair\tratio\tmin',
        ...rows.map((r) => `${r.variant}\t${r.label}\t${r.value}\t${r.min}`)].join('\n'));
    }
  });

  it('keeps every measured pair at its required ratio', () => {
    const failures = rows.filter((r) => r.value < r.min)
      .map((r) => `${r.variant}: ${r.label} = ${r.value} (<${r.min})`);
    expect(failures).toEqual([]);
  });
});
