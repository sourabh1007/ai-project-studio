import { describe, expect, it } from 'vitest';
import { parseVtt, talkStats } from './vtt-talk-stats.js';

const me = { id: 'u1', displayName: 'Sourabh Jain', mail: null, upn: null };
const VTT = [
  'WEBVTT', '',
  '00:00:05.000 --> 00:00:25.000', '<v Alex Kim>Welcome everyone, let us start.</v>', '',
  '00:00:25.000 --> 00:00:35.500', '<v Jain, Sourabh>I finished the retry work.</v>', '',
  '00:00:35.500 --> 00:00:40.000', '<v Sourabh Jain>Tests are green.</v>', '',
  'NOTE comment', '',
  '01:00.000 --> 01:10.000', '<v.loud Alex Kim>Great, any blockers?', 'Second line</v>', '',
  '00:01:10,000 --> 00:01:15,000', '<v Sourabh Jain>None.</v>', '',
  '00:01:20.000 --> 00:01:19.000', 'Unattributed reversed cue', '',
].join('\r\n');

describe('transcript talk stats', () => {
  it('parses cues, speakers, multi-line payloads and odd timings', () => {
    const cues = parseVtt(VTT);
    expect(cues).toHaveLength(6);
    expect(cues[0]).toEqual({ start: 5, end: 25, speaker: 'Alex Kim', text: 'Welcome everyone, let us start.' });
    expect(cues[3]).toEqual({ start: 60, end: 70, speaker: 'Alex Kim', text: 'Great, any blockers? Second line' });
    expect(cues[4]!.start).toBe(70);
    expect(cues[5]).toEqual({ start: 80, end: 80, speaker: null, text: 'Unattributed reversed cue' });
  });

  it('measures my seconds, turns and a bounded excerpt with preceding context', () => {
    const facts = talkStats(parseVtt(VTT), me, 10_000);
    expect(facts).toMatchObject({ cues: 6, speakers: 3, totalSpeechSeconds: 50, identified: true, mySeconds: 20, myTurns: 2 });
    expect(facts.excerpt).toEqual([
      { me: false, text: 'Welcome everyone, let us start.' },
      { me: true, text: 'I finished the retry work. Tests are green.' },
      { me: false, text: 'Great, any blockers? Second line' },
      { me: true, text: 'None.' },
    ]);
    expect(talkStats(parseVtt(VTT), me, 40).excerpt).toEqual([
      { me: false, text: 'Welcome everyone, let us start.' },
      { me: true, text: 'I finishe' },
    ]);
  });

  it('reports an unidentified speaker instead of guessing zero talk time', () => {
    const facts = talkStats(parseVtt(VTT), { ...me, displayName: 'Somebody Else' }, 1000);
    expect(facts).toMatchObject({ identified: false, mySeconds: null, myTurns: null, excerpt: [] });
    const opening = talkStats(parseVtt('00:00:00.000 --> 00:00:02.000\n<v Sourabh Jain>Hi\n\n00:00:02.000 --> 00:00:03.000\n<v Sourabh Jain></v>'), me, 1000);
    expect(opening).toMatchObject({ mySeconds: 3, myTurns: 1, excerpt: [{ me: true, text: 'Hi' }] });
    expect(talkStats([], me, 1000)).toMatchObject({ cues: 0, speakers: 0, totalSpeechSeconds: 0, identified: false });
  });
});
