import { posix } from 'node:path';
import { classifyCategory } from '../pr-review/pr-review-parser.js';

/** A piece of code the change touches that other code can use: a type, or a member of one. */
export interface ChangedSymbol {
  type: string | null;
  member: string | null;
  /** The declaring file's namespace; a user must mention it (`using` or qualified name). */
  namespace: string | null;
}

/** How a symbol is shown and reported: `Type.Member`, `Type` or `Member`. */
export function symbolLabel(symbol: ChangedSymbol): string {
  return [symbol.type, symbol.member].filter(Boolean).join('.');
}

const CODE_FILE = /\.(cs|fs|vb)$/i;
const MODIFIERS = 'public|private|protected|internal|static|virtual|override|abstract|sealed|async|partial|readonly|extern|unsafe|new|required|const|file';
const TYPE = new RegExp(`^\\s*(?:\\[[^\\]]*\\]\\s*)*((?:(?:${MODIFIERS})\\s+)*)(class|interface|struct|enum|record(?:\\s+(?:class|struct))?)\\s+([A-Za-z_]\\w*)`);
const METHOD = new RegExp(`^\\s*((?:(?:${MODIFIERS})\\s+)*)([\\w<>\\[\\],.?]+(?:\\s*<[^()]*>)?\\s+)?([A-Za-z_]\\w*)\\s*(?:<[^()]*>)?\\s*\\(`);
const PROPERTY = new RegExp(`^\\s*((?:(?:${MODIFIERS})\\s+)+)([\\w<>\\[\\],.?]+)\\s+([A-Za-z_]\\w*)\\s*(\\{|=>|=|;)`);
const NOT_A_DECLARATION = /\b(?:return|await|new|throw|yield|else|case|if|for|foreach|while|switch|using|catch|lock|var|nameof|typeof|is|as|in|out|ref)\b|=|\./;
const GENERIC = new Set([
  'program', 'startup', 'constants', 'extensions', 'helpers', 'helper', 'utils', 'utilities',
  'assemblyinfo', 'globalsuppressions', 'globalusings', 'resources', 'settings', 'strings',
]);

interface Declaration {
  kind: 'type' | 'member';
  name: string;
  /** For types: class, interface…; for members: whether code outside the type can call it. */
  typeKind?: string;
  modifiers: string;
}

/** The declaration a line starts, if it starts one. */
function declarationOn(line: string): Declaration | null {
  const type = TYPE.exec(line);
  if (type) return { kind: 'type', name: type[3], typeKind: type[2].split(/\s+/)[0], modifiers: type[1] };
  const property = PROPERTY.exec(line);
  if (property && !NOT_A_DECLARATION.test(property[2])) return { kind: 'member', name: property[3], modifiers: property[1] };
  const method = METHOD.exec(line);
  if (method && (method[1] || method[2]) && !NOT_A_DECLARATION.test(`${method[1]}${method[2] ?? ''}`) && !NOT_A_DECLARATION.test(method[3])) {
    return { kind: 'member', name: method[3], modifiers: method[1] };
  }
  return null;
}

// Also matches a diff line (a leading +, - or space).
const NAMESPACE = /^[-+ ]?\s*namespace\s+([\w.]+)/m;

const indentOf = (line: string) => line.length - line.trimStart().length;

/** The nearest declarations enclosing line `index`: the member (if any) and its type. */
function enclosing(lines: readonly string[], index: number): { member: Declaration | null; type: Declaration | null } {
  let limit = lines[index]?.trim() ? indentOf(lines[index]) : Number.POSITIVE_INFINITY;
  let member: Declaration | null = null;
  for (let at = index - 1; at >= 0; at -= 1) {
    const line = lines[at];
    if (!line.trim() || indentOf(line) >= limit) continue;
    const found = declarationOn(line);
    if (!found) continue;
    if (found.kind === 'type') return { member, type: found };
    if (!member) member = found;
    limit = indentOf(line);
  }
  return { member, type: null };
}

/** Whether code in other projects could use a member (public, protected or internal, or any interface member). */
function visible(member: Declaration, type: Declaration | null): boolean {
  if (/\b(?:public|protected|internal)\b/.test(member.modifiers)) return true;
  return !/\bprivate\b/.test(member.modifiers) && type?.typeKind === 'interface';
}

/** Changed lines of a unified diff: their text, sign and 0-based position on the new side. */
function changedLines(patch: string): Array<{ text: string; index: number }> {
  const result: Array<{ text: string; index: number }> = [];
  let next = 0;
  for (const line of patch.split('\n')) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
    if (header) {
      next = Number(header[1]) - 1;
      continue;
    }
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) result.push({ text: line.slice(1), index: next++ });
    else if (line.startsWith('-')) result.push({ text: line.slice(1), index: next });
    else if (line.startsWith(' ')) next += 1;
  }
  return result;
}

/**
 * What a change actually touches that other code could use: types declared or
 * edited on changed lines, and the non-private members (methods, properties,
 * fields) whose declaration or body changed, each with its type. Edits inside
 * private members stay inside their type, so they are left out, and so is test
 * code, which no other project uses. `text` is the
 * file's current content (null when deleted); without it only declarations on
 * the changed lines are found.
 */
export function changedSymbols(
  entries: ReadonlyArray<{ path: string; patch: string; text: string | null }>,
  max: number,
): ChangedSymbol[] {
  const found = new Map<string, ChangedSymbol>();
  const add = (symbol: ChangedSymbol) => {
    if (symbol.type && GENERIC.has(symbol.type.toLowerCase())) symbol = { ...symbol, type: null };
    const label = symbolLabel(symbol);
    if (label.length >= 3 && !found.has(label)) found.set(label, symbol);
  };
  for (const entry of entries) {
    if (!CODE_FILE.test(entry.path) || classifyCategory(entry.path) === 'test') continue;
    const lines = entry.text?.split(/\r?\n/) ?? [];
    const namespace = NAMESPACE.exec(entry.text ?? entry.patch)?.[1] ?? null;
    const fallbackType = posix.basename(entry.path).split('.')[0];
    for (const change of changedLines(entry.patch)) {
      const own = declarationOn(change.text);
      const around = enclosing(lines, Math.min(change.index, lines.length));
      const typeName = around.type?.name ?? (lines.length === 0 ? fallbackType : null);
      if (own?.kind === 'type') {
        add({ type: own.name, member: null, namespace });
        continue;
      }
      const member = own ?? around.member;
      if (!member) continue;
      if (!visible(member, around.type)) continue;
      // A constructor is used as `new Type(…)`.
      add(member.name === typeName ? { type: typeName, member: null, namespace } : { type: typeName, member: member.name, namespace });
    }
  }
  return [...found.values()].slice(0, max);
}