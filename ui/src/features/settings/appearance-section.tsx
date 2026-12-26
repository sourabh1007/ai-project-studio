import { useEffect, useRef, type ReactNode } from 'react';
import { Card, Button, ErrorText } from '../../components/ui.js';
import { RichSelect } from '../../components/rich-select.js';
import { ConfigIcon, FilesIcon, FontIcon, PaletteIcon, PlannerIcon, PreviewIcon, SessionIcon, SettingsIcon, SkillsIcon } from '../../components/icons.js';
import { useAppearanceSaveError } from '../../hooks/appearance-storage.js';
import { useTheme } from '../../hooks/use-theme.js';
import { useUiPreferences } from '../../hooks/use-ui-preferences.js';
import { themeModeLabel, type ResolvedTheme, type ThemeMode } from '../../lib/theme.js';
import {
  resolveTerminalScheme,
  terminalSchemeLabel,
  terminalTheme,
} from '../../lib/terminal-schemes.js';
import {
  ACCENT_KEYS,
  APPEARANCES,
  DENSITIES,
  FONT_GROUPS,
  FONT_WEIGHTS,
  IDE_PALETTES,
  MOTIONS,
  TOAST_PLACEMENTS,
  RADII,
  TEXT_SIZES,
  TERMINAL_FONT_GROUPS,
  TERMINAL_LINE_HEIGHTS,
  TERMINAL_SCHEMES,
  TERMINAL_TEXT_SIZES,
  UI_FONT_WEIGHTS,
  UI_ZOOM_STEPS,
  accentColor,
  accentSwatch,
  accentWasAdjusted,
  fontStack,
  isAccentKey,
  isHexColor,
  monoFontStack,
  optionLabel,
  parseAccentValue,
  terminalAppearance,
  type AccentKey,
  type FontChoice,
  type IdePalette,
  type TerminalFont,
  type TerminalScheme,
  type UiPreferences,
  type UiZoom,
} from '../../lib/ui-preferences.js';
import { desktopBridge } from '../../lib/desktop-bridge.js';

const THEME_MODES: ThemeMode[] = ['system', 'light', 'dark'];

/** Fallback swatch shown in the terminal colour picker while on the scheme default. */
const TERMINAL_DEFAULT_SWATCH = '#d7e2f7';

const paletteLabel = (palette: IdePalette) => palette === 'default' ? 'Studio default' : optionLabel(palette);
const fontLabel = (font: FontChoice) => font === 'system' ? 'Segoe UI (system)' : optionLabel(font);

/** A compact labelled control in the settings grid. */
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <div className="appearance-field">
    <span className="appearance-field-label">{label}</span>
    {children}
    {hint && <span className="appearance-field-hint">{hint}</span>}
  </div>;
}

function Choice<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
}) {
  return <select className="input appearance-select" aria-label={label} value={value}
    onChange={(event) => onChange(event.target.value as T)}>
    {options.map((option) => <option key={option} value={option}>{optionLabel(option)}</option>)}
  </select>;
}

function Group({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return <section className="appearance-group" aria-label={title}>
    <div className="appearance-group-heading">{icon}<span>{title}</span></div>
    <div className="appearance-grid">{children}</div>
  </section>;
}

function FontOption({ label, stack, sample }: { label: string; stack: string; sample: string }) {
  return <span className="font-option">
    <span className="font-option-label">{label}</span>
    <span className="font-option-sample" style={{ fontFamily: stack }}>{sample}</span>
  </span>;
}

function SwatchOption({ label, colors }: { label: string; colors: string[] }) {
  return <span className="swatch-option">
    <span className="swatch-option-chips" aria-hidden="true">
      {colors.map((color, index) => <i key={index} style={{ background: color }} />)}
    </span>
    <span>{label}</span>
  </span>;
}

/** Reads the scheme's own tokens through data attributes, so swatches never drift. */
function PaletteOption({ palette, theme }: { palette: IdePalette; theme: ResolvedTheme }) {
  return <span className="swatch-option">
    <span className="swatch-option-chips palette-chips" data-palette={palette} data-theme={theme} aria-hidden="true">
      <i className="is-bg" /><i className="is-panel" /><i className="is-accent" /><i className="is-status" />
    </span>
    <span>{paletteLabel(palette)}</span>
  </span>;
}

function schemeColors(scheme: TerminalScheme, palette: IdePalette, theme: ResolvedTheme): string[] {
  const colors = terminalTheme(resolveTerminalScheme(scheme, palette, theme));
  return [colors.background!, colors.foreground!, colors.green!, colors.blue!, colors.magenta!, colors.yellow!];
}

/** Live preview of the IDE chrome and console with the current preferences. */
function AppearancePreview({ prefs, theme }: { prefs: UiPreferences; theme: ResolvedTheme }) {
  const terminal = terminalAppearance(prefs);
  const colors = terminalTheme(resolveTerminalScheme(prefs.terminalScheme, prefs.palette, theme), terminal.foreground);
  const ansi = [colors.black, colors.red, colors.green, colors.yellow, colors.blue, colors.magenta, colors.cyan, colors.white,
    colors.brightBlack, colors.brightRed, colors.brightGreen, colors.brightYellow, colors.brightBlue,
    colors.brightMagenta, colors.brightCyan, colors.brightWhite];
  return <section className="appearance-preview" aria-label="Live preview">
    <div className="appearance-group-heading"><PreviewIcon size={15} /><span>Live preview</span>
      <span className="appearance-preview-note">Preview only. Change the options above to update it.</span></div>
    <div className="appearance-preview-grid">
      <figure className="preview-ide" aria-label="IDE preview">
        <div className="preview-ide-title"><i /><i /><i /> AI Project Studio</div>
        <div className="preview-ide-body">
          <div className="preview-ide-dock" aria-hidden="true">
            <span className="is-active"><FilesIcon size={13} /></span>
            <span><PlannerIcon size={13} /></span>
            <span><SkillsIcon size={13} /></span>
            <span><SettingsIcon size={13} /></span>
          </div>
          <div className="preview-ide-side">
            <span className="preview-ide-heading">Explorer</span>
            <span>▾ ai-project-studio</span>
            <span className="is-selected">▸ Faster navigation</span>
            <span>▸ Appearance polish</span>
            <span className="is-muted">▸ Review board</span>
          </div>
          <div className="preview-ide-main">
            <div className="preview-ide-tabs"><span className="is-active">appearance.tsx</span><span>terminal.ts</span></div>
            <pre className="preview-ide-code"><span className="tok-key">export function</span> <span className="tok-fn">preview</span>() {'{'}{'\n'}{'  '}<span className="tok-key">return</span> <span className="tok-str">{"'Aa 0O1lI {} =>'"}</span>;{'\n'}{'}'}</pre>
            <p className="preview-ide-text">Interface text in your font. <span className="preview-ide-muted">Muted details</span></p>
            <div className="preview-ide-actions">
              <span className="preview-btn is-primary">Start session</span>
              <span className="preview-btn">Cancel</span>
              <span className="preview-pill is-success">Passed</span>
              <span className="preview-pill is-warning">Pending</span>
              <span className="preview-pill is-danger">Failed</span>
            </div>
          </div>
        </div>
        <div className="preview-ide-status">Workspace · main · 3 sessions</div>
      </figure>
      <figure className="preview-console" aria-label="Console preview" style={{
        background: colors.background, color: colors.foreground, fontFamily: terminal.fontFamily,
        fontSize: terminal.fontSize, fontWeight: terminal.fontWeight, lineHeight: terminal.lineHeight,
      }}>
        <div><span style={{ color: colors.blue }}>PS C:\repo&gt;</span> npm test</div>
        <div><span style={{ color: colors.green, fontWeight: terminal.fontWeightBold }}>✓</span> 42 tests passed</div>
        <div><span style={{ color: colors.yellow }}>!</span> 1 warning <span style={{ color: colors.brightBlack }}>(deprecated API)</span></div>
        <div><span style={{ color: colors.red }}>✗</span> 0 failed</div>
        <div><span style={{ color: colors.magenta }}>●</span> <span style={{ color: colors.cyan }}>Working</span> · esc to interrupt</div>
        <div><span style={{ color: colors.green }}>❯</span> git push<span className="preview-console-caret" style={{ background: colors.cursor }} /></div>
        <div className="preview-console-ansi" aria-hidden="true">
          {ansi.map((color, index) => <i key={index} style={{ background: color }} />)}
        </div>
      </figure>
    </div>
  </section>;
}

/**
 * "Appearance" settings: a compact form of every visual preference with a live
 * IDE and console preview beneath it. Changes apply instantly (CSS custom
 * properties on `<html>`) and persist across restarts.
 */
export function AppearanceSection({ embedded }: { embedded?: boolean } = {}) {
  const { mode, theme, setMode } = useTheme();
  const { prefs, setPrefs, reset } = useUiPreferences();
  const saveError = useAppearanceSaveError();
  const canZoom = typeof desktopBridge()?.setZoomFactor === 'function';
  const embeddedHeadingRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!embedded) return;
    const host = embeddedHeadingRef.current?.closest('.settings-collapsible-body');
    if (!host || host.querySelector('[data-embedded-heading="appearance"]')) return;
    const heading = document.createElement('h2');
    heading.className = 'sr-only';
    heading.dataset.embeddedHeading = 'appearance';
    heading.textContent = 'Appearance';
    host.prepend(heading);
    return () => heading.remove();
  }, [embedded]);

  const fontGroups = FONT_GROUPS.map((group) => ({ label: group.label, options: group.fonts }));
  const monoGroups = TERMINAL_FONT_GROUPS.map((group) => ({ label: group.label, options: group.fonts }));
  const monoOption = (sample: string) => (font: TerminalFont) =>
    <FontOption label={optionLabel(font)} stack={monoFontStack(font)} sample={sample} />;

  const body = (
    <>
      <ErrorText error={saveError ? `Appearance changes could not be saved: ${saveError}` : null} />
      {embedded && <span ref={embeddedHeadingRef} hidden />}
      {embedded && (
        <div className="appearance-embedded-actions">
          <p className="settings-section-sub">
            Changes apply instantly, appear in the live preview below and are remembered across restarts.
          </p>
          <Button variant="ghost" onClick={reset}>Reset to defaults</Button>
        </div>
      )}

      <Group icon={<PaletteIcon size={15} />} title="Look & colors">
        <Field label="Theme">
          <div className="segmented" role="radiogroup" aria-label="Theme">
            {THEME_MODES.map((option) => <button key={option} type="button" role="radio" aria-checked={mode === option}
              className={`segmented-item${mode === option ? ' is-active' : ''}`} onClick={() => setMode(option)}>
              {themeModeLabel(option)}
            </button>)}
          </div>
        </Field>
        <Field label="Surface style" hint="Clarity adds contrast; Futuristic adds depth">
          <Choice label="Surface style" value={prefs.appearance} options={APPEARANCES} onChange={(appearance) => setPrefs({ appearance })} />
        </Field>
        <Field label="IDE color scheme">
          <RichSelect<IdePalette> label="IDE color scheme" value={prefs.palette} groups={[{ options: IDE_PALETTES }]}
            onChange={(palette) => setPrefs({ palette })} optionLabel={paletteLabel}
            renderOption={(palette) => <PaletteOption palette={palette} theme={theme} />} />
        </Field>
        <Field label="Accent color" hint={accentWasAdjusted(prefs.accent, theme)
          ? `Lightened for contrast in the ${theme} theme; your hue is preserved.` : undefined}>
          <div className="accent-picker">
            <div className="accent-swatches" role="radiogroup" aria-label="Accent color">
              {ACCENT_KEYS.map((accent: AccentKey) => (
                <button key={accent} type="button" role="radio" aria-checked={prefs.accent === accent}
                  aria-label={optionLabel(accent)} title={optionLabel(accent)}
                  className={`accent-swatch${prefs.accent === accent ? ' is-active' : ''}`}
                  style={{ background: accentColor(accent, theme) }} onClick={() => setPrefs({ accent })} />
              ))}
              <label className={`accent-swatch accent-swatch-custom${isAccentKey(prefs.accent) ? '' : ' is-active'}`}
                title="Custom color" style={isAccentKey(prefs.accent) ? undefined : { background: accentSwatch(prefs.accent, theme) }}>
                <span className="sr-only">Custom accent color</span>
                <input type="color" className="accent-color-input" aria-label="Custom accent color"
                  value={accentSwatch(prefs.accent, theme)} onChange={(event) => setPrefs({ accent: event.target.value })} />
              </label>
            </div>
            <div className="accent-hex">
              <span className="accent-hex-prefix" aria-hidden="true">#</span>
              <input type="text" className="accent-hex-input" aria-label="Accent color hex value" spellCheck={false}
                maxLength={6} value={accentSwatch(prefs.accent, theme).slice(1)}
                onChange={(event) => {
                  const parsed = parseAccentValue(`#${event.target.value}`);
                  if (parsed) setPrefs({ accent: parsed });
                }} />
            </div>
          </div>
        </Field>
      </Group>

      <Group icon={<FontIcon size={15} />} title="Typography">
        <Field label="Interface font" hint="Bundled; renders the same offline">
          <RichSelect<FontChoice> label="Interface font" value={prefs.font} groups={fontGroups}
            onChange={(font) => setPrefs({ font })} optionLabel={fontLabel}
            renderOption={(font) => <FontOption label={fontLabel(font)} stack={fontStack(font)} sample="Aa Build 42" />} />
        </Field>
        <Field label="Interface weight">
          <Choice label="Interface weight" value={prefs.fontWeight} options={UI_FONT_WEIGHTS} onChange={(fontWeight) => setPrefs({ fontWeight })} />
        </Field>
        <Field label="Text size">
          <Choice label="Text size" value={prefs.textSize} options={TEXT_SIZES} onChange={(textSize) => setPrefs({ textSize })} />
        </Field>
        <Field label="UI zoom" hint={canZoom ? 'Scales the whole app; Ctrl/Cmd + = / - / 0' : 'Use your browser zoom outside the desktop app'}>
          <select className="input appearance-select" aria-label="UI zoom" value={prefs.uiZoom} disabled={!canZoom}
            onChange={(event) => setPrefs({ uiZoom: Number(event.target.value) as UiZoom })}>
            {UI_ZOOM_STEPS.map((step) => <option key={step} value={step}>{step}%</option>)}
          </select>
        </Field>
        <Field label="Code font" hint="Code blocks, diffs, paths and inline code">
          <RichSelect<TerminalFont> label="Code font" value={prefs.codeFont} groups={monoGroups}
            onChange={(codeFont) => setPrefs({ codeFont })} optionLabel={optionLabel} renderOption={monoOption('{ 0O1lI } =>')} />
        </Field>
      </Group>

      <Group icon={<ConfigIcon size={15} />} title="Layout & motion">
        <Field label="Density">
          <Choice label="Density" value={prefs.density} options={DENSITIES} onChange={(density) => setPrefs({ density })} />
        </Field>
        <Field label="Corner radius">
          <Choice label="Corner radius" value={prefs.radius} options={RADII} onChange={(radius) => setPrefs({ radius })} />
        </Field>
        <Field label="Motion" hint="Loaders keep a calm rotation unless Off">
          <Choice label="Motion" value={prefs.motion} options={MOTIONS} onChange={(motion) => setPrefs({ motion })} />
        </Field>
        <Field label="Notifications" hint="Where messages appear; they fade out on their own">
          <Choice label="Notifications" value={prefs.toastPlacement} options={TOAST_PLACEMENTS} onChange={(toastPlacement) => setPrefs({ toastPlacement })} />
        </Field>
      </Group>

      <Group icon={<SessionIcon size={15} />} title="Console">
        <Field label="Console color scheme" hint="Match IDE follows the IDE scheme and theme">
          <RichSelect<TerminalScheme> label="Console color scheme" value={prefs.terminalScheme} groups={[{ options: TERMINAL_SCHEMES }]}
            onChange={(terminalScheme) => setPrefs({ terminalScheme })} optionLabel={terminalSchemeLabel}
            renderOption={(scheme) => <SwatchOption label={terminalSchemeLabel(scheme)} colors={schemeColors(scheme, prefs.palette, theme)} />} />
        </Field>
        <Field label="Terminal font">
          <RichSelect<TerminalFont> label="Terminal font" value={prefs.terminalFont} groups={monoGroups}
            onChange={(terminalFont) => setPrefs({ terminalFont })} optionLabel={optionLabel} renderOption={monoOption('$ git push')} />
        </Field>
        <Field label="Terminal weight">
          <Choice label="Terminal weight" value={prefs.terminalFontWeight} options={FONT_WEIGHTS}
            onChange={(terminalFontWeight) => setPrefs({ terminalFontWeight })} />
        </Field>
        <Field label="Terminal text size">
          <Choice label="Terminal text size" value={prefs.terminalTextSize} options={TERMINAL_TEXT_SIZES}
            onChange={(terminalTextSize) => setPrefs({ terminalTextSize })} />
        </Field>
        <Field label="Line spacing">
          <Choice label="Terminal line spacing" value={prefs.terminalLineHeight} options={TERMINAL_LINE_HEIGHTS}
            onChange={(terminalLineHeight) => setPrefs({ terminalLineHeight })} />
        </Field>
        <Field label="Text color" hint="Recolors uncolored output; ANSI colors are kept">
          <div className="accent-swatches" role="radiogroup" aria-label="Terminal text color">
            <button type="button" role="radio" aria-checked={prefs.terminalTextColor === 'theme'}
              className={`segmented-item${prefs.terminalTextColor === 'theme' ? ' is-active' : ''}`}
              onClick={() => setPrefs({ terminalTextColor: 'theme' })}>Scheme default</button>
            <label className={`accent-swatch accent-swatch-custom${isHexColor(prefs.terminalTextColor) ? ' is-active' : ''}`}
              title="Custom terminal text color"
              style={isHexColor(prefs.terminalTextColor) ? { background: prefs.terminalTextColor } : undefined}>
              <span className="sr-only">Custom terminal text color</span>
              <input type="color" className="accent-color-input" aria-label="Custom terminal text color"
                value={isHexColor(prefs.terminalTextColor) ? prefs.terminalTextColor : TERMINAL_DEFAULT_SWATCH}
                onChange={(event) => setPrefs({ terminalTextColor: event.target.value })} />
            </label>
          </div>
        </Field>
      </Group>

      <Group icon={<PlannerIcon size={15} />} title="Task Tracker quick-add">
        {([
          ['plannerAutocorrect', 'Autocorrect', 'Fix common typos and acronyms as you type'],
          ['plannerAutosuggest', 'Suggestions', 'Suggest previously used task titles'],
          ['plannerAutoformat', 'Auto-format on add', 'Trim, collapse spaces and capitalize'],
        ] as const).map(([key, label, hint]) => (
          <label key={key} className="appearance-check">
            <input type="checkbox" checked={prefs[key]} aria-label={label}
              onChange={(event) => setPrefs({ [key]: event.target.checked })} />
            <span>{label}<small>{hint}</small></span>
          </label>
        ))}
      </Group>

      <AppearancePreview prefs={prefs} theme={theme} />
    </>
  );

  if (embedded) {
    return body;
  }

  return (
    <div className="settings-panel">
      <Card>
        <div className="page-header">
          <div className="page-header-main">
            <h2 className="settings-section-title">Appearance</h2>
            <p className="settings-section-sub">
              Changes apply instantly, appear in the live preview below and are remembered across restarts.
            </p>
          </div>
          <Button variant="ghost" onClick={reset}>Reset to defaults</Button>
        </div>
        {body}
      </Card>
    </div>
  );
}
