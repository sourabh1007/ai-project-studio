import { describe, expect, it } from 'vitest';
import { formatMinutes, formatTalk, measureTitle, meetingTime, meetingWindow } from './meetings.js';

describe('meeting period helpers', () => {
  it('builds Monday-based weeks, calendar months and years around today', () => {
    expect(meetingWindow('week', 0, '2026-12-23')).toEqual({ from: '2026-12-21', to: '2026-12-28', granularity: 'day', label: 'Dec 21 – Dec 27, 2026' });
    expect(meetingWindow('week', -1, '2026-12-27')).toMatchObject({ from: '2026-12-14', to: '2026-12-21' });
    expect(meetingWindow('month', 0, '2026-12-23')).toEqual({ from: '2026-12-01', to: '2027-01-01', granularity: 'day', label: 'December 2026' });
    expect(meetingWindow('month', -12, '2026-12-23')).toMatchObject({ from: '2025-12-01', to: '2026-01-01' });
    expect(meetingWindow('year', -1, '2026-12-23')).toEqual({ from: '2025-01-01', to: '2026-01-01', granularity: 'month', label: '2025' });
  });

  it('formats durations and talk time compactly', () => {
    expect(formatMinutes(0)).toBe('0 m');
    expect(formatMinutes(45.4)).toBe('45 m');
    expect(formatMinutes(120)).toBe('2 h');
    expect(formatMinutes(135)).toBe('2 h 15 m');
    expect(formatTalk(42)).toBe('42 s');
    expect(formatTalk(150)).toBe('2.5 min');
    expect(formatTalk(3900)).toBe('1 h 5 m');
  });

  it('describes where a number came from', () => {
    expect(measureTitle({ value: 1, confidence: 'measured', source: 'attendance-report' })).toBe('Measured from Teams attendance report');
    expect(measureTitle({ value: 1, confidence: 'estimated', source: 'calendar', note: 'scheduled length' }))
      .toBe('Estimated from Calendar (scheduled length)');
    expect(measureTitle({ value: 1, confidence: 'estimated', source: 'workiq' })).toBe('Estimated from M365 Copilot (WorkIQ)');
    expect(meetingTime('2026-12-18T09:30:00Z')).toMatch(/\d{1,2}:\d{2}/);
  });
});
