/** A guidance skill as it is sent to the model. */
export interface PromptSkill {
  id: string;
  name: string;
  source: string;
  content: string;
}

export interface FittedReviewContext {
  evidence: string;
  skills: PromptSkill[];
  /** Plain statements of what was left out, for the model and the activity log. */
  omissions: string[];
}

/** Share of the budget guidance skills may use; the rest is for code evidence. */
const SKILL_SHARE = 0.25;

interface EvidenceLine {
  raw: string;
  record: Record<string, unknown> | null;
}

function parse(line: string): EvidenceLine {
  try {
    const value: unknown = JSON.parse(line);
    return { raw: line, record: typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null };
  } catch {
    return { raw: line, record: null };
  }
}

function total(lines: readonly string[]): number {
  return lines.reduce((sum, line) => sum + line.length + 1, 0);
}

function fitEvidence(evidence: string, budget: number, omissions: string[]): string {
  if (evidence.length <= budget) return evidence;
  const lines = evidence.split('\n').filter((line) => line.length > 0).map(parse);
  // 1. Full file sources are the bulk; the diffs carry the change itself.
  const withoutSources = lines.map((line) => {
    if (!line.record || line.record.source === undefined || line.record.source === null) return line.raw;
    const { source: _source, ...rest } = line.record;
    return JSON.stringify(rest);
  });
  const sourcesDropped = withoutSources.some((line, index) => line !== lines[index]!.raw);
  if (sourcesDropped) omissions.push('Full contents of changed files were left out to fit the model\'s context; their diffs are included.');
  if (total(withoutSources) <= budget) return `${withoutSources.join('\n')}\n`;
  // 2. Keep diffs in order while they fit; list the rest by name and summary only.
  const kept: string[] = [];
  let used = 0;
  let summarized = 0;
  let dropped = 0;
  for (const [index, line] of withoutSources.entries()) {
    const record = lines[index]!.record;
    if (used + line.length + 1 <= budget) {
      kept.push(line);
      used += line.length + 1;
      continue;
    }
    const summary = record ? JSON.stringify({ path: record.path, changeKind: record.changeKind, whatChanged: record.whatChanged,
      diffOmitted: true }) : null;
    if (summary && used + summary.length + 1 <= budget) {
      kept.push(summary);
      used += summary.length + 1;
      summarized += 1;
    } else {
      dropped += 1;
    }
  }
  if (summarized > 0) omissions.push(`${summarized} changed file(s) are listed without their diff to fit the model's context.`);
  if (dropped > 0) omissions.push(`${dropped} changed file(s) were left out entirely to fit the model's context.`);
  return `${kept.join('\n')}\n`;
}

function fitSkills(skills: readonly PromptSkill[], budget: number, omissions: string[]): PromptSkill[] {
  const fitted: PromptSkill[] = [];
  let used = 0;
  const listed: string[] = [];
  for (const skill of skills) {
    const size = skill.content.length + skill.name.length + skill.source.length + skill.id.length;
    if (used + size <= budget) {
      fitted.push(skill);
      used += size;
    } else {
      listed.push(skill.name || skill.id);
      fitted.push({ ...skill, content: '' });
    }
  }
  if (listed.length > 0) {
    omissions.push(`${listed.length} guidance skill(s) are named without their content to fit the model's context: ${listed.slice(0, 20).join(', ')}${listed.length > 20 ? ', …' : ''}.`);
  }
  return fitted;
}

/**
 * Fits the captured review context into one prompt's budget. Under budget it
 * is returned unchanged. Over budget, guidance skills keep a quarter of the
 * budget, full file sources are dropped before diffs, then files beyond the
 * budget are listed by name, and every cut is described in `omissions`.
 */
export function fitReviewContext(evidence: string, skills: readonly PromptSkill[], budget: number): FittedReviewContext {
  const skillChars = skills.reduce((sum, skill) => sum + skill.content.length + skill.name.length + skill.source.length + skill.id.length, 0);
  if (evidence.length + skillChars <= budget) return { evidence, skills: [...skills], omissions: [] };
  const omissions: string[] = [];
  const skillBudget = Math.min(skillChars, Math.floor(budget * SKILL_SHARE));
  const fittedSkills = fitSkills(skills, skillBudget, omissions);
  return { evidence: fitEvidence(evidence, budget - skillBudget, omissions), skills: fittedSkills, omissions };
}

/** Re-fitting attempts before accepting the closest result. */
const MAX_FIT_ATTEMPTS = 6;

/**
 * Fits the context so its SERIALIZED form (JSON escaping plus everything that
 * travels with it) stays within `budget`. Escaping quotes, backslashes and
 * newlines in source code can nearly double raw evidence, so measuring the raw
 * evidence alone let prompts reach twice the configured limit.
 */
export function fitSerializedReviewContext(
  evidence: string,
  skills: readonly PromptSkill[],
  budget: number,
  serialize: (fitted: FittedReviewContext) => string,
): { fitted: FittedReviewContext; serialized: string } {
  let target = budget;
  let fitted = fitReviewContext(evidence, skills, target);
  let serialized = serialize(fitted);
  for (let attempt = 0; attempt < MAX_FIT_ATTEMPTS && serialized.length > budget && target > 1; attempt += 1) {
    target = Math.max(1, Math.floor(target * (budget / serialized.length) * 0.95));
    fitted = fitReviewContext(evidence, skills, target);
    serialized = serialize(fitted);
  }
  if (serialized.length > budget) {
    fitted = { ...fitted, omissions: [...fitted.omissions,
      'Requirements, resources and warnings alone exceed the context budget; code evidence is minimal.'] };
  }
  return { fitted, serialized };
}
