import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { contrastRatio, type ResolvedTheme } from './theme.js';
import {
  ACCENT_KEYS,
  APPEARANCES,
  DEFAULT_UI_PREFERENCES,
  DENSITIES,
  FONTS,
  FONT_GROUPS,
  FONT_WEIGHTS,
  MOTIONS,
  RADII,
  TEXT_SIZES,
  TERMINAL_FONTS,
  TERMINAL_FONT_GROUPS,
  TERMINAL_TEXT_SIZES,
  UI_FONT_WEIGHTS,
  UI_ZOOM_STEPS,
  isUiZoom,
  stepUiZoom,
  accentColor,
  deriveCssVariables,
  fontStack,
  isHexColor,
  monoFontStack,
  normalizeUiPreferences,
  optionLabel,
  primaryFontFamily,
  terminalAppearance,
} from './ui-preferences.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_CSS = readFileSync(join(HERE, '..', 'styles', 'app.css'), 'utf8');
const DESIGN_TOKENS_CSS = readFileSync(
  join(HERE, '..', 'styles', 'design-tokens.css'),
  'utf8',
);

function cssBlock(css: string, marker: string): string {
  const start = css.indexOf(marker);
  if (start < 0) {
    throw new Error(`Missing CSS marker: ${marker}`);
  }
  const blockStart = css.indexOf('{', start);
  if (blockStart < 0) {
    throw new Error(`Missing opening brace for: ${marker}`);
  }
  let depth = 1;
  let index = blockStart + 1;
  while (depth > 0 && index < css.length) {
    const char = css[index];
    if (char === '{') depth += 1;
    if (char === '}') depth -= 1;
    index += 1;
  }
  if (depth !== 0) {
    throw new Error(`Unbalanced CSS block for: ${marker}`);
  }
  return css.slice(blockStart + 1, index - 1);
}

function themeBlock(theme: ResolvedTheme): string {
  const pattern =
    theme === 'light'
      ? /:root,\s*\[data-theme='light'\]\s*\{([\s\S]*?)\n\}/
      : /\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/;
  const match = DESIGN_TOKENS_CSS.match(pattern);
  if (!match) {
    throw new Error(`Could not find ${theme} theme block`);
  }
  return match[1];
}

function themeToken(theme: ResolvedTheme, token: string): string {
  const match = themeBlock(theme).match(
    new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})`),
  );
  if (!match) {
    throw new Error(`Could not find ${token} for ${theme}`);
  }
  return match[1];
}

function brightnessFactor(cssBlockText: string): number {
  const match = cssBlockText.match(/filter:\s*brightness\(([\d.]+)\)/);
  return match ? Number(match[1]) : 1;
}

function parseHexColor(color: string): [number, number, number] {
  const normalized = color.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(normalized)) {
    return [
      Number.parseInt(normalized[1] + normalized[1], 16),
      Number.parseInt(normalized[2] + normalized[2], 16),
      Number.parseInt(normalized[3] + normalized[3], 16),
    ];
  }
  if (/^#[0-9a-f]{6}$/.test(normalized)) {
    return [
      Number.parseInt(normalized.slice(1, 3), 16),
      Number.parseInt(normalized.slice(3, 5), 16),
      Number.parseInt(normalized.slice(5, 7), 16),
    ];
  }
  throw new Error(`Unsupported hex color: ${color}`);
}

function linearizeSrgb(channel: number): number {
  const normalized = channel / 255;
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
}

function applyBrightness(color: string, factor: number): [number, number, number] {
  return parseHexColor(color).map((channel) => Math.min(255, channel * factor)) as [
    number,
    number,
    number,
  ];
}

function contrastAfterBrightness(
  foreground: string,
  background: string,
  factor: number,
): number {
  const luminance = ([r, g, b]: [number, number, number]) =>
    0.2126 * linearizeSrgb(r) +
    0.7152 * linearizeSrgb(g) +
    0.0722 * linearizeSrgb(b);
  const fg = luminance(applyBrightness(foreground, factor));
  const bg = luminance(applyBrightness(background, factor));
  const lighter = Math.max(fg, bg);
  const darker = Math.min(fg, bg);
  return (lighter + 0.05) / (darker + 0.05);
}

const BUTTON_HOVER_BLOCK = cssBlock(APP_CSS, '.btn-primary:hover');
const BUTTON_ACTIVE_BLOCK = cssBlock(APP_CSS, '.btn:active');

describe('normalizeUiPreferences', () => {
  it('returns defaults for missing/invalid input', () => {
    expect(normalizeUiPreferences(undefined)).toEqual(DEFAULT_UI_PREFERENCES);
    expect(normalizeUiPreferences(null)).toEqual(DEFAULT_UI_PREFERENCES);
    expect(normalizeUiPreferences('nope')).toEqual(DEFAULT_UI_PREFERENCES);
    expect(
      normalizeUiPreferences({ accent: 'bogus', textSize: 42, density: 'x' }),
    ).toEqual(DEFAULT_UI_PREFERENCES);
  });

  it('migrates density/radius saved before layout revision 2 to the new defaults', () => {
    expect(normalizeUiPreferences({ density: 'compact', radius: 'sharp' })).toMatchObject({
      density: 'comfortable', radius: 'soft', layoutVersion: 2,
    });
    expect(normalizeUiPreferences({ density: 'cozy', layoutVersion: 2 }).density).toBe('comfortable');
    expect(normalizeUiPreferences({ density: 'cozy' }).density).toBe('comfortable');
    expect(normalizeUiPreferences({ density: 'compact', radius: 'sharp', layoutVersion: 2 })).toMatchObject({
      density: 'compact', radius: 'sharp',
    });
  });

  it('keeps explicit pre-revision-2 density/radius choices that were not the old defaults', () => {
    expect(normalizeUiPreferences({ density: 'comfortable', radius: 'round' })).toMatchObject({
      density: 'comfortable', radius: 'round', layoutVersion: 2,
    });
    expect(normalizeUiPreferences({ radius: 'soft' }).radius).toBe('soft');
  });

  it('keeps valid values and fills the rest with defaults', () => {
    const p = normalizeUiPreferences({ accent: 'teal', motion: 'off' });
    expect(p.accent).toBe('teal');
    expect(p.motion).toBe('off');
    expect(p.density).toBe(DEFAULT_UI_PREFERENCES.density);
  });

  it('normalizes the planner quick-add toggles', () => {
    expect(DEFAULT_UI_PREFERENCES.plannerAutocorrect).toBe(true);
    expect(DEFAULT_UI_PREFERENCES.plannerAutosuggest).toBe(true);
    expect(DEFAULT_UI_PREFERENCES.plannerAutoformat).toBe(true);
    const p = normalizeUiPreferences({
      plannerAutocorrect: false,
      plannerAutosuggest: 'nope',
    });
    expect(p.plannerAutocorrect).toBe(false);
    // Non-boolean falls back to the default.
    expect(p.plannerAutosuggest).toBe(true);
    expect(p.plannerAutoformat).toBe(true);
  });

  it('keeps a valid appearance and falls back for an invalid one', () => {
    expect(APPEARANCES).toContain('desktop');
    expect(APPEARANCES).toContain('clarity');
    expect(normalizeUiPreferences({ appearance: 'clarity' }).appearance).toBe('clarity');
    expect(APPEARANCES).toContain('futuristic');
    expect(DEFAULT_UI_PREFERENCES.appearance).toBe('desktop');
    expect(normalizeUiPreferences({ appearance: 'futuristic' }).appearance).toBe(
      'futuristic',
    );
    expect(normalizeUiPreferences({ appearance: 'nope' }).appearance).toBe(
      'desktop',
    );
  });
});

describe('deriveCssVariables', () => {
  it('uses comfortable defaults (13px body, 32px controls, 6/8/12 radii) without overriding explicit choices', () => {
    const defaults = deriveCssVariables(DEFAULT_UI_PREFERENCES, 'light');
    expect(DEFAULT_UI_PREFERENCES.accent).toBe('blue');
    expect(defaults['--fs-body']).toBe('13px');
    expect(defaults['--lh-body']).toBe('18px');
    expect(defaults['--radius-sm']).toBe('6px');
    expect(defaults['--radius-md']).toBe('8px');
    expect(defaults['--radius-lg']).toBe('12px');
    expect(defaults['--control-height']).toBe('32px');
    expect(defaults['--accent-text']).toBe('#1d4ed8');
    expect(normalizeUiPreferences({ accent: 'indigo', radius: 'round', textSize: 'large', layoutVersion: 2 }))
      .toMatchObject({ accent: 'indigo', radius: 'round', textSize: 'large' });
  });
  it('applies the accent + readable contrast per theme', () => {
    const light = deriveCssVariables(
      { ...DEFAULT_UI_PREFERENCES, accent: 'rose' },
      'light',
    );
    const dark = deriveCssVariables(
      { ...DEFAULT_UI_PREFERENCES, accent: 'rose' },
      'dark',
    );
    expect(light['--accent']).toBe('#e11d48');
    expect(light['--accent-contrast']).toBe('#ffffff');
    expect(dark['--accent']).toBe('#fb7185');
    expect(dark['--accent']).not.toBe(light['--accent']);
  });

  it('scales the type ramp by text size', () => {
    const small = deriveCssVariables(
      { ...DEFAULT_UI_PREFERENCES, textSize: 'small' },
      'light',
    );
    const xl = deriveCssVariables(
      { ...DEFAULT_UI_PREFERENCES, textSize: 'x-large' },
      'light',
    );
    // Readable text keeps a 12px floor (micro-labels 11px); headings still shrink.
    expect(small['--fs-body']).toBe('12px');
    expect(small['--fs-meta']).toBe('12px');
    expect(small['--fs-micro']).toBe('11px');
    expect(small['--fs-page-title']).toBe('18px');
    expect(xl['--fs-body']).toBe('16px');
    expect(xl['--fs-micro']).toBe('13px');
    // Every size is a whole pixel.
    for (const value of [...Object.values(small), ...Object.values(xl)].filter((v) => /^[\d.]+px$/.test(v))) {
      expect(value).toMatch(/^\d+px$/);
    }
  });

  it('validates and steps the app-wide UI zoom within its supported range', () => {
    expect(DEFAULT_UI_PREFERENCES.uiZoom).toBe(100);
    expect(UI_ZOOM_STEPS[0]).toBe(90);
    expect(UI_ZOOM_STEPS.at(-1)).toBe(150);
    expect(normalizeUiPreferences({ uiZoom: 125 }).uiZoom).toBe(100);
    expect(normalizeUiPreferences({ uiZoom: '110' }).uiZoom).toBe(100);
    expect(normalizeUiPreferences({ uiZoom: 130 }).uiZoom).toBe(130);
    expect(isUiZoom(140)).toBe(true);
    expect(isUiZoom(Number.NaN)).toBe(false);
    expect(stepUiZoom(100, 'in')).toBe(110);
    expect(stepUiZoom(100, 'out')).toBe(90);
    expect(stepUiZoom(150, 'in')).toBe(150);
    expect(stepUiZoom(90, 'out')).toBe(90);
    expect(stepUiZoom(140, 'reset')).toBe(100);
  });

  it('scales spacing + control height by density', () => {
    const compact = deriveCssVariables(
      { ...DEFAULT_UI_PREFERENCES, density: 'compact' },
      'light',
    );
    const roomy = deriveCssVariables(
      { ...DEFAULT_UI_PREFERENCES, density: 'comfortable' },
      'light',
    );
    expect(DENSITIES).toEqual(['comfortable', 'compact']);
    expect(compact['--control-height']).toBe('28px');
    expect(roomy['--control-height']).toBe('32px');
    expect(roomy['--space-4']).toBe('16px');
    expect(compact['--space-4']).toBe('12px');
    // Integer scale only: no fractional spacing in either density.
    for (const v of [compact, roomy]) {
      for (let step = 1; step <= 7; step++) expect([4, 8, 12, 16, 24, 32, 48]).toContain(Number.parseInt(v[`--space-${step}`]!, 10));
    }
  });

  it('maps radius, font and motion tokens', () => {
    const sharp = deriveCssVariables(
      { ...DEFAULT_UI_PREFERENCES, radius: 'sharp', font: 'reading', motion: 'off' },
      'light',
    );
    expect(sharp['--radius-md']).toBe('4px');
    expect(sharp['--font-sans']).toContain('Georgia');
    expect(sharp['--transition-fast']).toBe('1ms linear');
    expect(sharp['--ease-out']).toBe('linear');
  });

  it('produces a value for every option across all enums', () => {
    for (const accent of ACCENT_KEYS)
      for (const textSize of TEXT_SIZES)
        for (const density of DENSITIES)
          for (const radius of RADII)
            for (const motion of MOTIONS)
              for (const font of FONTS) {
                const v = deriveCssVariables(
                  {
                    ...DEFAULT_UI_PREFERENCES,
                    accent,
                    textSize,
                    density,
                    radius,
                    motion,
                    font,
                  },
                  'dark',
                );
                expect(v['--accent']).toMatch(/^#/);
                expect(v['--font-sans'].length).toBeGreaterThan(0);
              }
  });

  it.each(['light', 'dark'] as const)(
    'keeps primary button text readable for every %s accent',
    (theme) => {
      for (const accent of ACCENT_KEYS) {
        const vars = deriveCssVariables(
          { ...DEFAULT_UI_PREFERENCES, accent },
          theme,
        );
        expect(
          contrastRatio(vars['--accent-contrast'], vars['--accent']),
          `${theme} ${accent} button contrast`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it.each([
    { theme: 'light' as const, state: 'hover', factor: brightnessFactor(BUTTON_HOVER_BLOCK) },
    { theme: 'dark' as const, state: 'hover', factor: brightnessFactor(BUTTON_HOVER_BLOCK) },
    { theme: 'light' as const, state: 'active', factor: brightnessFactor(BUTTON_ACTIVE_BLOCK) },
    { theme: 'dark' as const, state: 'active', factor: brightnessFactor(BUTTON_ACTIVE_BLOCK) },
  ])(
    'keeps primary button text readable for every $theme accent in the $state state after visual effects',
    ({ theme, factor, state }) => {
      expect(BUTTON_HOVER_BLOCK).not.toMatch(/\b(background|color)\s*:/);
      expect(BUTTON_ACTIVE_BLOCK).not.toMatch(/\b(filter|background|color)\s*:/);
      for (const accent of ACCENT_KEYS) {
        const vars = deriveCssVariables(
          { ...DEFAULT_UI_PREFERENCES, accent },
          theme,
        );
        expect(
          contrastAfterBrightness(
            vars['--accent-contrast'],
            vars['--accent'],
            factor,
          ),
          `${theme} ${accent} ${state} button contrast`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it.each(['light', 'dark'] as const)(
    'keeps accent text readable on the %s panel surface for links and inline actions',
    (theme) => {
      const panel = themeToken(theme, '--panel');
      for (const accent of ACCENT_KEYS) {
        const vars = deriveCssVariables(
          { ...DEFAULT_UI_PREFERENCES, accent },
          theme,
        );
        expect(
          contrastRatio(vars['--accent'], panel),
          `${theme} ${accent} link contrast`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});

describe('futuristic appearance tokens', () => {
  function appearanceBlock(theme: ResolvedTheme): string {
    const pattern = new RegExp(
      `\\[data-appearance='futuristic'\\]\\[data-theme='${theme}'\\]\\s*\\{([\\s\\S]*?)\\n\\}`,
    );
    const match = DESIGN_TOKENS_CSS.match(pattern);
    if (!match) {
      throw new Error(`Could not find futuristic ${theme} block`);
    }
    return match[1];
  }

  it.each(['light', 'dark'] as const)(
    'defines layered surface + depth tokens for the %s futuristic appearance',
    (theme) => {
      const block = appearanceBlock(theme);
      for (const token of [
        '--bg',
        '--panel',
        '--panel-editor',
        '--border',
        '--text',
        '--shadow-soft',
        '--shadow-dialog',
        '--surface-overlay',
      ]) {
        expect(block, `${theme} ${token}`).toContain(`${token}:`);
      }
      // The editor/terminal surface stays opaque (a solid hex, never rgba).
      expect(block).toMatch(/--panel-editor:\s*#[0-9a-fA-F]{6}/);
    },
  );

  it('reserves translucency for floating palette + dialog surfaces only', () => {
    expect(DESIGN_TOKENS_CSS).toContain(
      "[data-appearance='futuristic'] .cmdk-panel",
    );
    expect(DESIGN_TOKENS_CSS).toContain(
      "[data-appearance='futuristic'] .modal",
    );
    expect(DESIGN_TOKENS_CSS).not.toContain('fut-tab-in');
    expect(DESIGN_TOKENS_CSS).not.toContain(".tab-active::after");
  });
});

describe('clarity appearance', () => {
  it('preserves every typography, spacing and terminal preference', () => {
    const original = normalizeUiPreferences({
      textSize: 'large', font: 'reading', density: 'comfortable',
      terminalFont: 'cascadia', terminalTextSize: 'small',
    });
    const clarity = normalizeUiPreferences({ ...original, appearance: 'clarity' });
    expect(deriveCssVariables(clarity, 'light')).toEqual(deriveCssVariables(original, 'light'));
    expect(deriveCssVariables(clarity, 'dark')).toEqual(deriveCssVariables(original, 'dark'));
    expect(terminalAppearance(clarity)).toEqual(terminalAppearance(original));
    expect(optionLabel('clarity')).toBe('Clarity');
  });

  it.each(['light', 'dark'] as const)('meets AA text contrast on clarity %s surfaces', (theme) => {
    const block = cssBlock(DESIGN_TOKENS_CSS, `[data-appearance='clarity'][data-theme='${theme}']`);
    const token = (name: string) => {
      const match = block.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
      if (!match) throw new Error(`Missing clarity token ${name}`);
      return match[1];
    };
    for (const fg of ['--text', '--text-muted', '--text-faint']) {
      for (const bg of ['--bg', '--surface', '--surface-strong', '--panel-titlebar', '--item-active']) {
        expect(contrastRatio(token(fg), token(bg)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const accent of ACCENT_KEYS) {
      expect(contrastRatio(accentColor(accent, theme), token('--surface'))).toBeGreaterThanOrEqual(4.5);
    }
    expect(block).not.toMatch(/--(?:fs-|lh-|font-|space-)/);
  });
});

describe('accentColor + optionLabel', () => {
  it('returns the themed swatch', () => {
    expect(accentColor('emerald', 'light')).toBe('#047857');
    expect(accentColor('emerald', 'dark')).toBe('#34d399');
  });

  it('formats option labels, including special cases', () => {
    expect(optionLabel('x-large')).toBe('Extra large');
    expect(optionLabel('mono-ui')).toBe('Cascadia (mono)');
    expect(optionLabel('desktop')).toBe('Compact desktop');
    expect(optionLabel('futuristic')).toBe('Futuristic');
    expect(optionLabel('compact')).toBe('Compact');
    expect(optionLabel('cozy')).toBe('Cozy');
    expect(optionLabel('jetbrains')).toBe('JetBrains Mono');
    expect(optionLabel('fira-code')).toBe('Fira Code');
    expect(optionLabel('ubuntu-mono')).toBe('Ubuntu Mono');
  });
});

describe('terminal preferences', () => {
  it('validates hex colors', () => {
    expect(isHexColor('#a1b2c3')).toBe(true);
    expect(isHexColor('#ABCDEF')).toBe(true);
    expect(isHexColor('#abc')).toBe(false);
    expect(isHexColor('theme')).toBe(false);
    expect(isHexColor(42)).toBe(false);
  });

  it('keeps valid terminal values and normalizes the color', () => {
    const p = normalizeUiPreferences({
      terminalFont: 'cascadia',
      terminalTextSize: 'large',
      terminalTextColor: '#AABBCC',
    });
    expect(p.terminalFont).toBe('cascadia');
    expect(p.terminalTextSize).toBe('large');
    expect(p.terminalTextColor).toBe('#aabbcc');
  });

  it('falls back to defaults for invalid terminal values', () => {
    const p = normalizeUiPreferences({
      terminalFont: 'nope',
      terminalTextSize: 99,
      terminalTextColor: 'rgb(1,2,3)',
    });
    expect(p.terminalFont).toBe(DEFAULT_UI_PREFERENCES.terminalFont);
    expect(p.terminalTextSize).toBe(DEFAULT_UI_PREFERENCES.terminalTextSize);
    expect(p.terminalTextColor).toBe('theme');
  });

  it('derives font stack, size and a null theme foreground by default', () => {
    const a = terminalAppearance(DEFAULT_UI_PREFERENCES);
    expect(a.fontFamily).toContain('Consolas');
    expect(a.fontSize).toBe(13);
    expect(a.foreground).toBeNull();
  });

  it('derives a custom foreground and resolves every font/size', () => {
    const custom = terminalAppearance({
      ...DEFAULT_UI_PREFERENCES,
      terminalTextColor: '#ff8800',
      terminalTextSize: 'x-large',
    });
    expect(custom.foreground).toBe('#ff8800');
    expect(custom.fontSize).toBe(17);
    for (const terminalFont of TERMINAL_FONTS)
      for (const terminalTextSize of TERMINAL_TEXT_SIZES) {
        const a = terminalAppearance({
          ...DEFAULT_UI_PREFERENCES,
          terminalFont,
          terminalTextSize,
        });
        expect(a.fontFamily.length).toBeGreaterThan(0);
        expect(a.fontSize).toBeGreaterThan(0);
      }
  });

  it('keeps new appearance fields and falls back for invalid ones', () => {
    const valid = normalizeUiPreferences({
      palette: 'tokyo-night', codeFont: 'victor-mono', terminalLineHeight: 'relaxed', terminalScheme: 'amber-crt',
    });
    expect(valid).toMatchObject({
      palette: 'tokyo-night', codeFont: 'victor-mono', terminalLineHeight: 'relaxed', terminalScheme: 'amber-crt',
    });
    const invalid = normalizeUiPreferences({ palette: 'neon', codeFont: 1, terminalLineHeight: 'huge', terminalScheme: 'x' });
    expect(invalid).toMatchObject({
      palette: 'default', codeFont: 'cascadia', terminalLineHeight: 'default', terminalScheme: 'auto',
    });
  });

  it('scales pixel fonts, applies line spacing and passes scheme/palette through', () => {
    const vt = terminalAppearance({ ...DEFAULT_UI_PREFERENCES, terminalFont: 'vt323', terminalLineHeight: 'tight' });
    expect(vt.fontSize).toBe(17);
    expect(vt.lineHeight).toBe(1);
    const arcade = terminalAppearance({ ...DEFAULT_UI_PREFERENCES, terminalFont: 'press-start', palette: 'matrix', terminalScheme: 'matrix' });
    expect(arcade.fontSize).toBe(10);
    expect(arcade.lineHeight).toBe(1.2);
    expect(arcade).toMatchObject({ palette: 'matrix', scheme: 'matrix' });
    expect(terminalAppearance({ ...DEFAULT_UI_PREFERENCES, terminalLineHeight: 'relaxed' }).lineHeight).toBe(1.4);
  });

  it('applies the code font to --font-mono and exposes preview stacks', () => {
    for (const codeFont of TERMINAL_FONTS) {
      const vars = deriveCssVariables({ ...DEFAULT_UI_PREFERENCES, codeFont }, 'dark');
      expect(vars['--font-mono']).toBe(monoFontStack(codeFont));
    }
    for (const font of FONTS) expect(fontStack(font).length).toBeGreaterThan(0);
    expect(primaryFontFamily(monoFontStack('jetbrains'))).toBe('JetBrains Mono Variable');
    expect(primaryFontFamily(fontStack('system'))).toBe('Segoe UI');
  });

  it('applies interface and terminal weights and groups every offered font exactly once', () => {
    const light = deriveCssVariables({ ...DEFAULT_UI_PREFERENCES, fontWeight: 'light' }, 'dark');
    expect([light['--weight-regular'], light['--weight-medium'], light['--weight-semibold']]).toEqual(['300', '500', '600']);
    const medium = deriveCssVariables({ ...DEFAULT_UI_PREFERENCES, fontWeight: 'medium' }, 'dark');
    expect(medium['--weight-regular']).toBe('500');
    expect(deriveCssVariables(DEFAULT_UI_PREFERENCES, 'light')['--weight-regular']).toBe('400');
    expect(normalizeUiPreferences({ fontWeight: 'bold', terminalFontWeight: 'bold' }))
      .toMatchObject({ fontWeight: 'regular', terminalFontWeight: 'bold' });
    expect(normalizeUiPreferences({ fontWeight: 'light', terminalFontWeight: 'heavy' }))
      .toMatchObject({ fontWeight: 'light', terminalFontWeight: 'regular' });
    expect(UI_FONT_WEIGHTS).not.toContain('bold');
    for (const [weight, normal, bold] of [['light', 300, 600], ['regular', 400, 700], ['medium', 500, 700], ['bold', 700, 800]] as const) {
      expect(terminalAppearance({ ...DEFAULT_UI_PREFERENCES, terminalFontWeight: weight }))
        .toMatchObject({ fontWeight: normal, fontWeightBold: bold });
    }
    expect(FONT_WEIGHTS).toEqual(['light', 'regular', 'medium', 'bold']);
    expect(new Set(FONTS).size).toBe(FONTS.length);
    expect(new Set(TERMINAL_FONTS).size).toBe(TERMINAL_FONTS.length);
    expect(FONT_GROUPS.flatMap((group) => group.fonts)).toEqual(FONTS);
    expect(TERMINAL_FONT_GROUPS.flatMap((group) => group.fonts)).toEqual(TERMINAL_FONTS);
    for (const font of [...FONTS, ...TERMINAL_FONTS]) expect(optionLabel(font)).not.toBe(font);
  });

  it('declares a bundled face for every bundled font family it offers', () => {
    const fontsCss = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'styles', 'fonts.css'), 'utf8');
    const bundled: Record<string, string> = {
      'Inter Variable': 'inter', 'Space Grotesk Variable': 'space-grotesk', 'Chakra Petch': 'chakra-petch',
      'JetBrains Mono Variable': 'jetbrains-mono', 'Fira Code Variable': 'fira-code',
      'Source Code Pro Variable': 'source-code-pro', 'IBM Plex Mono': 'ibm-plex-mono', 'Ubuntu Mono': 'ubuntu-mono',
      'Victor Mono Variable': 'victor-mono', 'Space Mono': 'space-mono', 'Share Tech Mono': 'share-tech-mono',
      VT323: 'vt323', 'Press Start 2P': 'press-start-2p',
      'IBM Plex Sans Variable': 'ibm-plex-sans', 'Geist Variable': 'geist', 'Manrope Variable': 'manrope',
      'Outfit Variable': 'outfit', 'Lexend Variable': 'lexend', 'Exo 2 Variable': 'exo-2',
      'Orbitron Variable': 'orbitron', 'Atkinson Hyperlegible': 'atkinson-hyperlegible', Rajdhani: 'rajdhani',
      'Geist Mono Variable': 'geist-mono', 'Red Hat Mono Variable': 'red-hat-mono',
      'Martian Mono Variable': 'martian-mono', 'Azeret Mono Variable': 'azeret-mono',
      'Noto Sans Mono Variable': 'noto-sans-mono', 'Atkinson Hyperlegible Mono Variable': 'atkinson-hyperlegible-mono',
      'Courier Prime': 'courier-prime', Silkscreen: 'silkscreen', 'Major Mono Display': 'major-mono-display',
    };
    const offered = [...FONTS.map(fontStack), ...TERMINAL_FONTS.map(monoFontStack)].map(primaryFontFamily);
    for (const family of offered.filter((name) => name in bundled)) {
      expect(fontsCss, family).toContain(`/${bundled[family]}/`);
    }
    expect(Object.keys(bundled).every((family) => offered.includes(family))).toBe(true);
  });
});
