import type { ExcerptLine, MeetingIdentity, TranscriptFacts } from './meetings-contract.js';
import { isMe } from './meeting-support.js';

export interface Cue { start: number; end: number; speaker: string | null; text: string }

const TIMING = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})/;

function seconds(stamp: string): number {
  const [clock, fraction] = stamp.split(/[.,]/);
  const parts = clock!.split(':').map(Number);
  while (parts.length < 3) parts.unshift(0);
  return parts[0]! * 3600 + parts[1]! * 60 + parts[2]! + Number(`0.${fraction}`);
}

/** WebVTT cues with `<v Speaker>` voice tags; a linear scan over already size-bounded content. */
export function parseVtt(content: string): Cue[] {
  const cues: Cue[] = [];
  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const timing = TIMING.exec(lines[index]!.trim());
    if (!timing) continue;
    const payload: string[] = [];
    while (index + 1 < lines.length && lines[index + 1]!.trim() !== '') payload.push(lines[++index]!);
    const body = payload.join(' ');
    const voice = /<v(?:\.[^\s>]*)?\s+([^>]+)>/.exec(body);
    const text = body.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    const start = seconds(timing[1]!);
    cues.push({ start, end: Math.max(start, seconds(timing[2]!)), speaker: voice ? voice[1]!.trim() : null, text });
  }
  return cues;
}

/**
 * Per-speaker talk time from cue durations. The user's share/turns are only
 * reported when a speaker matched their identity; otherwise they stay unknown.
 */
export function talkStats(cues: Cue[], identity: MeetingIdentity, excerptChars: number): TranscriptFacts {
  const speakers = new Set<string>();
  let total = 0;
  let mine = 0;
  let turns = 0;
  let identified = false;
  let previousMine = false;
  const excerpt: ExcerptLine[] = [];
  let budget = excerptChars;
  const push = (line: ExcerptLine) => {
    if (budget <= 0 || !line.text) return;
    const text = line.text.slice(0, budget);
    budget -= text.length;
    const last = excerpt.at(-1);
    if (last && last.me === line.me) last.text = `${last.text} ${text}`;
    else excerpt.push({ me: line.me, text });
  };
  cues.forEach((cue, index) => {
    const duration = cue.end - cue.start;
    total += duration;
    if (cue.speaker) speakers.add(cue.speaker.toLowerCase());
    const me = isMe(identity, cue.speaker);
    if (me) {
      identified = true;
      mine += duration;
      if (!previousMine) {
        turns++;
        const before = cues[index - 1];
        if (before) push({ me: false, text: before.text.slice(0, 400) });
      }
      push({ me: true, text: cue.text });
    }
    previousMine = me;
  });
  return {
    cues: cues.length, speakers: speakers.size, totalSpeechSeconds: Math.round(total),
    identified, mySeconds: identified ? Math.round(mine) : null, myTurns: identified ? turns : null,
    excerpt: identified ? excerpt : [],
  };
}
