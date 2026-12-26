import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_UI_PREFERENCES } from '../../lib/ui-preferences.js';
import { AppearanceSection } from './appearance-section.js';
import { writeAppearance } from '../../hooks/appearance-storage.js';

const hooks = vi.hoisted(() => ({
  modeCalls: [] as string[],
  prefsCalls: [] as Array<Record<string, unknown>>,
  resetCalls: [] as boolean[],
  theme: { mode: 'system' as const, theme: 'dark' as const },
  prefs: {
    appearance: 'desktop',
    accent: 'indigo',
    textSize: 'default',
    density: 'cozy',
    radius: 'soft',
    motion: 'full',
    font: 'system',
  } as Record<string, string>,
}));

vi.mock('../../hooks/use-theme.js', () => ({
  useTheme: () => ({
    mode: hooks.theme.mode,
    theme: hooks.theme.theme,
    setMode: (mode: string) => hooks.modeCalls.push(mode),
  }),
}));

vi.mock('../../hooks/use-ui-preferences.js', () => ({
  useUiPreferences: () => ({
    prefs: { ...DEFAULT_UI_PREFERENCES, ...hooks.prefs },
    setPrefs: (next: Record<string, unknown>) => hooks.prefsCalls.push(next),
    reset: () => hooks.resetCalls.push(true),
  }),
}));

afterEach(() => {
  cleanup();
  hooks.modeCalls = [];
  hooks.prefsCalls = [];
  hooks.resetCalls = [];
  hooks.theme = { mode: 'system', theme: 'dark' };
  hooks.prefs = {
    appearance: 'desktop',
    accent: 'indigo',
    textSize: 'default',
    density: 'cozy',
    radius: 'soft',
    motion: 'full',
    font: 'system',
  };
});

it('renders the appearance heading by default and applies control changes', () => {
  render(<AppearanceSection />);
  expect(screen.getByRole('heading', { name: 'Appearance' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('radio', { name: 'Light' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Surface style' }), { target: { value: 'futuristic' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Surface style' }), { target: { value: 'clarity' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Blue' }));
  fireEvent.change(screen.getByLabelText('Accent color hex value'), { target: { value: '123456' } });
  fireEvent.change(screen.getByLabelText('Accent color hex value'), { target: { value: 'nope' } });
  fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
  expect(hooks.modeCalls).toContain('light');
  expect(hooks.prefsCalls).toContainEqual({ accent: 'blue' });
  expect(hooks.prefsCalls).toContainEqual({ appearance: 'futuristic' });
  expect(hooks.prefsCalls).toContainEqual({ appearance: 'clarity' });
  expect(hooks.prefsCalls).not.toContainEqual(expect.objectContaining({ font: expect.anything() }));
  expect(hooks.prefsCalls).toContainEqual({ accent: '#123456' });
  expect(hooks.resetCalls).toHaveLength(1);
});

it('offers the app-wide UI zoom only where native zoom exists', () => {
  render(<AppearanceSection />);
  const browserZoom = screen.getByRole('combobox', { name: 'UI zoom' });
  expect(browserZoom).toBeDisabled();
  expect(screen.getByText('Use your browser zoom outside the desktop app')).toBeInTheDocument();
  cleanup();
  (globalThis as { desktop?: unknown }).desktop = { setZoomFactor: vi.fn() };
  try {
    render(<AppearanceSection />);
    const zoom = screen.getByRole('combobox', { name: 'UI zoom' });
    expect(zoom).toBeEnabled();
    expect(within(zoom).getAllByRole('option').map((option) => option.textContent))
      .toEqual(['90%', '100%', '110%', '120%', '130%', '140%', '150%']);
    fireEvent.change(zoom, { target: { value: '130' } });
    expect(hooks.prefsCalls).toContainEqual({ uiZoom: 130 });
  } finally {
    delete (globalThis as { desktop?: unknown }).desktop;
  }
});
it('renders appearance controls without the heading when embedded', () => {
  hooks.prefs = { ...hooks.prefs, appearance: 'futuristic', accent: '#111111' };
  render(<AppearanceSection embedded />);
  expect(screen.queryByRole('heading', { name: 'Appearance' })).toBeNull();
  expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeInTheDocument();
  expect(screen.getByText(/appear in the live preview below/)).toBeInTheDocument();
  expect(screen.getByLabelText('Custom accent color')).toBeInTheDocument();
});

it('uses compact grouped controls, previewing dropdowns and simple selects', () => {
  render(<AppearanceSection />);
  for (const group of ['Look & colors', 'Typography', 'Layout & motion', 'Console', 'Task Tracker quick-add', 'Live preview']) {
    expect(screen.getByRole('region', { name: group })).toBeInTheDocument();
  }
  const pick = (dropdown: string, option: string) => {
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${dropdown}: `) }));
    fireEvent.click(within(screen.getByRole('listbox', { name: dropdown })).getByRole('option', { name: option }));
  };
  expect(screen.getByRole('button', { name: 'IDE color scheme: Studio default' })).toBeInTheDocument();
  pick('IDE color scheme', 'Dracula');
  pick('Interface font', 'Orbitron (display)');
  pick('Code font', 'Geist Mono');
  pick('Console color scheme', 'Matrix');
  pick('Terminal font', 'Silkscreen (pixel)');
  for (const [label, value] of [['Interface weight', 'light'], ['Text size', 'large'], ['Density', 'compact'],
    ['Corner radius', 'round'], ['Motion', 'reduced'], ['Terminal weight', 'bold'], ['Terminal text size', 'small'],
    ['Terminal line spacing', 'relaxed']] as const) {
    fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value } });
  }
  fireEvent.click(screen.getByRole('radio', { name: 'Scheme default' }));
  fireEvent.change(screen.getByLabelText('Custom terminal text color'), { target: { value: '#ff8800' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Suggestions' }));
  expect(hooks.prefsCalls).toEqual([
    { palette: 'dracula' }, { font: 'orbitron' }, { codeFont: 'geist-mono' }, { terminalScheme: 'matrix' },
    { terminalFont: 'silkscreen' }, { fontWeight: 'light' }, { textSize: 'large' }, { density: 'compact' },
    { radius: 'round' }, { motion: 'reduced' }, { terminalFontWeight: 'bold' }, { terminalTextSize: 'small' },
    { terminalLineHeight: 'relaxed' }, { terminalTextColor: 'theme' }, { terminalTextColor: '#ff8800' },
    { plannerAutosuggest: false },
  ]);
  expect(screen.getByRole('combobox', { name: 'Interface weight' }).querySelectorAll('option')).toHaveLength(3);
});

it('previews the IDE with live tokens and the console with the resolved scheme and font', () => {
  hooks.prefs = { ...hooks.prefs, terminalScheme: 'dracula', terminalFont: 'vt323', terminalLineHeight: 'relaxed',
    terminalFontWeight: 'medium', terminalTextColor: '#ff8800' };
  render(<AppearanceSection />);
  const preview = screen.getByRole('region', { name: 'Live preview' });
  expect(within(preview).getByRole('figure', { name: 'IDE preview' })).toHaveTextContent('Start session');
  expect(preview.querySelectorAll('input, button, [role="checkbox"]')).toHaveLength(0);
  expect(preview.querySelectorAll('.preview-ide-dock svg')).toHaveLength(4);
  expect(within(preview).getByText(/Preview only/)).toBeInTheDocument();
  const console = within(preview).getByRole('figure', { name: 'Console preview' });
  expect(console).toHaveStyle({ background: '#282a36', color: '#ff8800', fontWeight: '500', lineHeight: '1.4' });
  expect(console.style.fontFamily).toContain('VT323');
  expect(console.querySelectorAll('.preview-console-ansi i')).toHaveLength(16);
  fireEvent.click(screen.getByRole('button', { name: /^IDE color scheme: / }));
  const nord = within(screen.getByRole('listbox', { name: 'IDE color scheme' })).getByRole('option', { name: 'Nord' });
  expect(nord.querySelector('[data-palette="nord"]')).toHaveAttribute('data-theme', 'dark');
});
it('reports appearance save failures until a later save succeeds', () => {
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Disk full'); });
  try {
    writeAppearance('cw-test-appearance', 'x');
  } finally {
    write.mockRestore();
  }
  render(<AppearanceSection />);
  expect(screen.getByText('Appearance changes could not be saved: Disk full')).toBeInTheDocument();
  act(() => writeAppearance('cw-test-appearance', 'y'));
  expect(screen.queryByText(/could not be saved/)).toBeNull();
});

it('applies custom accent colors and notification placement', () => {
  render(<AppearanceSection />);
  fireEvent.change(screen.getByLabelText('Custom accent color'), { target: { value: '#00ff88' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Notifications' }), { target: { value: 'top-right' } });
  expect(hooks.prefsCalls).toEqual([{ accent: '#00ff88' }, { toastPlacement: 'top-right' }]);
});

it('adds one screen-reader heading to a collapsible host and removes it on unmount', () => {
  const host = document.createElement('div');
  host.className = 'settings-collapsible-body';
  document.body.append(host);
  try {
    const first = render(<AppearanceSection embedded />, { container: host.appendChild(document.createElement('div')) });
    const second = render(<AppearanceSection embedded />, { container: host.appendChild(document.createElement('div')) });
    expect(host.querySelectorAll('[data-embedded-heading="appearance"]')).toHaveLength(1);
    expect(host.firstElementChild).toHaveTextContent('Appearance');
    second.unmount();
    first.unmount();
    expect(host.querySelector('[data-embedded-heading="appearance"]')).toBeNull();
  } finally {
    host.remove();
  }
});