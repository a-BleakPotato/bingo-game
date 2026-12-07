import test from 'node:test';
import assert from 'node:assert/strict';

import { formatElapsed, getElapsedMs } from '../js/elapsed.js';

test('elapsed time counts only live play from startedAt', () => {
  assert.equal(getElapsedMs(null, 10_000), 0);
  assert.equal(getElapsedMs({ startedAt: null }, 10_000), 0);
  assert.equal(getElapsedMs({ startedAt: 1_000 }, 10_000), 9_000);
});

test('elapsed time freezes while paused and subtracts earlier pauses', () => {
  const room = {
    startedAt: 1_000,
    pausedAt: 5_000,
    pausedTotalMs: 1_000,
  };
  assert.equal(getElapsedMs(room, 20_000), 3_000);

  assert.equal(
    getElapsedMs({ startedAt: 1_000, pausedAt: null, pausedTotalMs: 2_000 }, 9_000),
    6_000,
  );
});

test('elapsed time stops at the final finish and survives round changes', () => {
  const finished = {
    startedAt: 1_000,
    pausedAt: null,
    pausedTotalMs: 2_000,
    finishedAt: 11_000,
  };
  assert.equal(getElapsedMs(finished, 99_000), 8_000);

  // Classic rounds keep the same startedAt, so DOUBLE/BLACKOUT continue the
  // clock instead of restarting it.
  const double = { ...finished, finishedAt: null, round: 2 };
  assert.equal(getElapsedMs(double, 11_000), 8_000);
});

test('formatElapsed renders m:ss and h:mm:ss safely', () => {
  assert.equal(formatElapsed(0), '0:00');
  assert.equal(formatElapsed(9_900), '0:09');
  assert.equal(formatElapsed(65_000), '1:05');
  assert.equal(formatElapsed(3_600_000), '1:00:00');
  assert.equal(formatElapsed(3_725_000), '1:02:05');
  assert.equal(formatElapsed(-50), '0:00');
  assert.equal(formatElapsed(Number.NaN), '0:00');
});
