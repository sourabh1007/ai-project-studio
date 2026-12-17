/**
 * Fill `{{key}}` placeholders in a prompt template in a single pass.
 *
 * Values are inserted literally: they are never re-scanned for placeholders
 * (so user text containing `{{plan}}` cannot pull another value in) and `$`
 * sequences such as `$&` or `$'` are not treated as replacement patterns.
 * Placeholders without a value are left untouched so a partially-filled
 * template still renders.
 */
export function fillPromptTemplate(
  template: string,
  vars: Readonly<Record<string, string>>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (match, key: string) =>
    Object.hasOwn(vars, key) ? vars[key]! : match);
}
