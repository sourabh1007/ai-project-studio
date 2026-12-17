/**
 * Finds the CLI's input line among the visible console rows, so the console's
 * own controls (clear input) can sit inside that line, like a text field's
 * clear button. Copilot/Agency draw `❯ `; Claude draws `> ` inside a box rule.
 * Searches upward from the bottom, where the input sits, and returns the row
 * index or null when no input line is visible.
 */
const PROMPT_LINE = /^\s*(?:[│┃|]\s*)?[❯>](?:\s|$)/;

export function findPromptRow(rows: readonly string[]): number | null {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (PROMPT_LINE.test(rows[index])) return index;
  }
  return null;
}

const RULE_LINE = /^[\s─━═-]*$/;
const PROMPT_PREFIX = /^\s*(?:[│┃|]\s*)?[❯>]\s?/;
const BOX_EDGE = /^\s*[│┃|]\s?|\s*[│┃|]\s*$/g;

/**
 * Best-effort read of the draft the user has typed into the CLI's input line:
 * the prompt row plus its wrapped continuation rows, up to the next rule or
 * blank line. The CLI owns this text, so callers must let the user confirm or
 * edit the result. Rows that filled the width are joined as wrapped text;
 * shorter rows are treated as explicit line breaks.
 */
export function readPromptDraft(rows: readonly string[], cols: number): string {
  const start = findPromptRow(rows);
  if (start === null) return '';
  const lines = [rows[start]!.replace(PROMPT_PREFIX, '').replace(BOX_EDGE, '')];
  const wrapped = [rows[start]!.trimEnd().length >= cols - 2];
  for (let row = start + 1; row < rows.length && row < start + 40; row += 1) {
    const raw = rows[row]!;
    if (!raw.trim() || RULE_LINE.test(raw) || /^\s*[╰└]/.test(raw)) break;
    lines.push(raw.replace(BOX_EDGE, '').replace(/^\s+/, ''));
    wrapped.push(raw.trimEnd().length >= cols - 2);
  }
  return lines.reduce((text, line, index) =>
    index === 0 ? line.trimEnd() : `${text}${wrapped[index - 1] ? '' : '\n'}${line.trimEnd()}`, '').trim();
}

/**
 * The row for the clear-input control: the input line, unless typed text or the
 * caret reaches the columns the control covers. Then it moves to the rule line
 * just above (or below), and returns null (hide) when neither is free, so the
 * control never hides what the user is typing.
 */
export function clearControlRow(
  rows: readonly string[],
  cols: number,
  coveredCols: number,
  cursor: { x: number; y: number },
): number | null {
  const prompt = findPromptRow(rows) ?? rows.length - 1;
  const firstCovered = cols - coveredCols;
  const free = (row: number) => row >= 0 && row < rows.length
    && rows[row].trimEnd().length <= firstCovered
    && !(cursor.y === row && cursor.x >= firstCovered);
  if (free(prompt)) return prompt;
  for (const row of [prompt - 1, prompt + 1]) {
    if (row >= 0 && row < rows.length && RULE_LINE.test(rows[row]) && !(cursor.y === row && cursor.x >= firstCovered)) return row;
  }
  return null;
}
