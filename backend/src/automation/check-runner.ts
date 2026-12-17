import type {
  CheckResult,
  CheckRunner,
  CheckSpec,
  RunContext,
} from './automation-contract.js';
import type {
  AiInvoker,
  CiPipelineProbe,
  HttpProbe,
  ShellExecutor,
} from './automation-ports.js';

export interface CheckRunnerDeps {
  shell: ShellExecutor;
  http: HttpProbe;
  ai: AiInvoker;
  ci: CiPipelineProbe;
  timeoutMs: number;
}

/** Usage-attribution partition for an AI check/action of an automation. */
export function attributionFeatureId(ctx: RunContext): string {
  return ctx.origin.featureId ?? `automation:${ctx.automationId}`;
}

/**
 * True when free-form AI text reads as an affirmative verdict. An explicit
 * yes/no (or true/false) leading the first non-empty line — the format the
 * check prompt asks for — wins, so "No, the build is not complete" is a no.
 * Otherwise affirmative words anywhere in the reply count as yes.
 */
export function isAffirmative(text: string): boolean {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim().length > 0) ?? '';
  const explicit = /^[\s"'`*_>#-]*(yes|true|no|false)\b/i.exec(firstLine);
  if (explicit) return /^(yes|true)$/i.test(explicit[1]);
  return /\byes\b|\btrue\b|\bdone\b|\bcomplete/i.test(text);
}

/**
 * Runs a monitor's {@link CheckSpec} and normalizes it into a
 * {@link CheckResult}. Dispatches to the injected IO ports; all mapping logic is
 * pure and branch-tested.
 */
export function createCheckRunner(deps: CheckRunnerDeps): CheckRunner {
  const runShell = async (
    command: string,
    cwd: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<CheckResult> => {
    const { code, stdout, stderr } = await deps.shell.exec(command, cwd, signal);
    const text = `${stdout}${stderr}`.trim();
    return {
      code,
      status: String(code),
      conclusion: null,
      text,
      occurrenceKey: null,
    };
  };

  const runHttp = async (
    url: string,
    method: 'GET' | 'POST',
    signal: AbortSignal | undefined,
  ): Promise<CheckResult> => {
    const { status, body } = await deps.http.fetch(url, method, signal);
    return {
      code: status,
      status: String(status),
      conclusion: null,
      text: body.trim(),
      occurrenceKey: null,
    };
  };

  const runAi = async (
    prompt: string,
    cwd: string | undefined,
    ctx: RunContext,
  ): Promise<CheckResult> => {
    const { text } = await deps.ai.run({
      automationId: ctx.automationId,
      originSessionId: ctx.origin.sessionId,
      featureId: attributionFeatureId(ctx),
      prompt: `${prompt}\n\nAnswer strictly with "yes" or "no" on the first line.`,
      cwd,
      noTools: true,
      // The prompt is self-contained, so tools are a nicety we don't need —
      // not a requirement. Marked optional so the turn can run on a warm
      // session (which cannot switch tools off) instead of cold-spawning.
      toolsOptional: true,
      timeoutMs: deps.timeoutMs,
      scope: 'internal',
      label: 'Automation check',
      signal: ctx.signal,
    });
    const verdict = isAffirmative(text) ? 1 : 0;
    return {
      code: verdict,
      status: verdict === 1 ? 'yes' : 'no',
      conclusion: null,
      text: text.trim(),
      occurrenceKey: null,
    };
  };

  const runCi = async (spec: CheckSpec & { type: 'ci-pipeline' }): Promise<CheckResult> => {
    const run = await deps.ci.latestRun(spec);
    if (!run) {
      return {
        code: null,
        status: 'none',
        conclusion: null,
        text: 'No pipeline run found',
        occurrenceKey: null,
      };
    }
    return {
      code: null,
      status: run.status,
      conclusion: run.conclusion,
      text: `${run.status}${run.conclusion ? `/${run.conclusion}` : ''}`,
      occurrenceKey: run.id,
    };
  };

  return {
    run(spec, ctx) {
      switch (spec.type) {
        case 'shell':
          return runShell(spec.command, spec.cwd, ctx.signal);
        case 'http':
          return runHttp(spec.url, spec.method ?? 'GET', ctx.signal);
        case 'ai':
          return runAi(spec.prompt, spec.cwd, ctx);
        case 'ci-pipeline':
          return runCi(spec);
      }
    },
  };
}
