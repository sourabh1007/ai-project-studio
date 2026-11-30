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
