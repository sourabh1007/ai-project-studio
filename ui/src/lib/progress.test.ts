import { expect, it } from 'vitest';
import { progressFill } from './progress.js';

it('scales fills with transform, clamping out-of-range and non-finite values', () => {
  expect(progressFill(25)).toEqual({ transform: 'scaleX(0.25)' });
  expect(progressFill(33.333)).toEqual({ transform: 'scaleX(0.333)' });
  expect(progressFill(140)).toEqual({ transform: 'scaleX(1)' });
  expect(progressFill(-5)).toEqual({ transform: 'scaleX(0)' });
  expect(progressFill(Number.NaN)).toEqual({ transform: 'scaleX(0)' });
});
