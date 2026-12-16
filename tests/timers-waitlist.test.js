import test from 'node:test';
import assert from 'node:assert/strict';

import { LINES, generateCard } from '../js/game-logic.js';
import {
  DEFAULT_INTERVAL_SEC,
  MAX_INTERVAL_SEC,
  MAX_PLAYERS,
  MIN_INTERVAL_SEC,
} from '../js/limits.js';
import { createStore } from '../server/store.js';

function seededRng(seed = 1) {
  let value = seed >>> 0;
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 0x100000000;
  };
}

function baseRoom(overrides = {}) {
  return {
    createdAt: 1,
    hostId: 'host-1',
    status: 'playing',
    mode: 'classic',
    pattern: [],
    gameNumber: 1,
    round: 1,
    playerCount: 0,
    drawn: [],
    current: null,
    drawMode: 'auto',
    autoRunning: false,
    timer: { intervalSec: DEFAULT_INTERVAL_SEC, lastDrawAt: null, nextDrawAt: null, pausedRemainingMs: 0 },
    claim: null,
    roundWinners: {},
    waitlist: {},
    startedAt: null,
    pausedAt: null,
    pausedTotalMs: 0,
    finishedAt: null,
    hostDisconnectedAt: null,
    ...overrides,
  };
}

function marksForLine(card, lineIndex = 0) {
  return Object.fromEntries(
    LINES[lineIndex]
      .map((index) => card[index])
      .filter(Boolean)
      .map((number) => [number, true]),
  );
}

test('the backend clamps every interval write to 5-10 seconds', () => {
  let clock = 10_000;
  const store = createStore({ now: () => clock });
  store.createRoom(
    'CLAMP',
    baseRoom({
      autoRunning: true,
      timer: { intervalSec: 8, lastDrawAt: 5_000, nextDrawAt: null, pausedRemainingMs: 0 },
    }),
  );

  assert.deepEqual(store.setInterval('CLAMP', 2), {
    ok: true,
    intervalSec: MIN_INTERVAL_SEC,
  });
  assert.equal(store.read('rooms/CLAMP/timer/intervalSec'), MIN_INTERVAL_SEC);

  assert.deepEqual(store.setInterval('CLAMP', 99), {
    ok: true,
    intervalSec: MAX_INTERVAL_SEC,
  });
  assert.equal(store.read('rooms/CLAMP/timer/intervalSec'), MAX_INTERVAL_SEC);

  assert.deepEqual(store.setInterval('CLAMP', 'not-a-number'), {
    ok: true,
    intervalSec: DEFAULT_INTERVAL_SEC,
  });
  assert.equal(store.read('rooms/CLAMP/timer/intervalSec'), DEFAULT_INTERVAL_SEC);

  clock = 20_000;
  const draw = store.drawBall('CLAMP', 7, 500);
  assert.equal(draw.ok, true);
  assert.equal(store.read('rooms/CLAMP/timer/intervalSec'), MAX_INTERVAL_SEC);
  assert.equal(store.read('rooms/CLAMP/timer/nextDrawAt'), 20_000 + MAX_INTERVAL_SEC * 1000);
});

test('changing the interval live re-anchors the next draw and draws immediately when past', () => {
  let clock = 10_000;
  const store = createStore({ now: () => clock });
  store.createRoom(
    'LIVE',
    baseRoom({
      autoRunning: true,
      timer: { intervalSec: 8, lastDrawAt: 5_000, nextDrawAt: 13_000, pausedRemainingMs: 0 },
    }),
  );

  store.setInterval('LIVE', 10);
  assert.equal(store.read('rooms/LIVE/timer/nextDrawAt'), 15_000);

  // The 5 second interval has already elapsed since the last draw, so the next
  // draw is scheduled for now rather than another full interval later.
  store.setInterval('LIVE', 5);
  assert.equal(store.read('rooms/LIVE/timer/nextDrawAt'), 10_000);
});

test('interval changes made while paused apply to the resumed countdown', () => {
  let clock = 10_000;
  const store = createStore({ now: () => clock });
  store.createRoom(
    'PAUSE',
    baseRoom({
      autoRunning: true,
      timer: { intervalSec: 8, lastDrawAt: 5_000, nextDrawAt: 15_000, pausedRemainingMs: 0 },
      startedAt: 4_000,
    }),
  );

  assert.equal(store.setPaused('PAUSE', true).ok, true);
  assert.equal(store.read('rooms/PAUSE/timer/pausedRemainingMs'), 5_000);
  assert.equal(store.read('rooms/PAUSE/pausedAt'), 10_000);

  store.setInterval('PAUSE', 10);
  assert.equal(store.read('rooms/PAUSE/timer/pausedRemainingMs'), 10_000);
  assert.equal(store.read('rooms/PAUSE/timer/nextDrawAt'), null);

  clock = 20_000;
  assert.equal(store.setPaused('PAUSE', false).ok, true);
  assert.equal(store.read('rooms/PAUSE/timer/nextDrawAt'), 30_000);
  assert.equal(store.read('rooms/PAUSE/pausedTotalMs'), 10_000);
  assert.equal(store.read('rooms/PAUSE/startedAt'), 4_000);
});

test('joinWaitlist assigns positions, rejects duplicate names, and uses remaining-seat capacity', () => {
  let clock = 1_000;
  const store = createStore({ now: () => clock });
  const card = generateCard(seededRng(201));
  // 20 players in room => only 30 waitlist seats remain.
  const players = { ana: { name: 'Ana', joinedAt: 1, card, marks: { 0: true } } };
  for (let i = 1; i < 20; i += 1) {
    players[`p${i}`] = { name: `Player ${i}`, joinedAt: i + 1, card, marks: { 0: true } };
  }
  store.createRoom('WAIT1', baseRoom({ status: 'playing', playerCount: 20, players }));

  assert.equal(store.joinWaitlist('WAIT1', 'w1', 'Bob').position, 1);
  clock = 2_000;
  assert.equal(store.joinWaitlist('WAIT1', 'w2', 'Cara').position, 2);
  assert.deepEqual(store.joinWaitlist('WAIT1', 'w1', 'Bob'), { ok: true, position: 1 });
  assert.deepEqual(store.joinWaitlist('WAIT1', 'w3', ' bOb '), { ok: false, error: 'duplicate' });
  assert.deepEqual(store.joinWaitlist('WAIT1', 'w4', 'ana'), { ok: false, error: 'duplicate' });

  assert.equal(store.leaveWaitlist('WAIT1', 'w1').ok, true);
  assert.equal(store.joinWaitlist('WAIT1', 'w2', 'Cara').position, 1);

  // Fill remaining waitlist seats (20 players + 30 waitlist = 50 total).
  const full = {};
  for (let index = 0; index < 30; index += 1) {
    full[`fill-${index}`] = { name: `Fill ${index}`, joinedAt: 10 + index };
  }
  store.merge('rooms/WAIT1', { waitlist: full });
  assert.deepEqual(store.joinWaitlist('WAIT1', 'late', 'Late'), { ok: false, error: 'full' });
});

test('joinRoom and joinWaitlist enforce total capacity at the boundary', () => {
  const store = createStore({ now: () => 1_000 });
  const card = generateCard(seededRng(301));
  // 49 players + 1 waitlisted = full (50 total). No more lobby joins or waitlist entries.
  const players = {};
  for (let i = 0; i < 49; i += 1) {
    players[`p${i}`] = { name: `P${i}`, joinedAt: i + 1, card, marks: { 0: true } };
  }
  store.createRoom('CAP1', baseRoom({
    status: 'lobby',
    playerCount: 49,
    players,
    waitlist: { w1: { name: 'Waiting', joinedAt: 100 } },
  }));

  assert.deepEqual(store.joinRoom('CAP1', 'late', 'Late', generateCard(seededRng(302))), { ok: false, error: 'full' });
  assert.deepEqual(store.joinWaitlist('CAP1', 'late2', 'Late2'), { ok: false, error: 'full' });

  // Free one waitlist seat => one waitlist entry can join, but not a direct lobby join that would exceed total.
  store.leaveWaitlist('CAP1', 'w1');
  assert.deepEqual(store.joinWaitlist('CAP1', 'late2', 'Late2'), { ok: true, position: 1 });
  assert.deepEqual(store.joinRoom('CAP1', 'late', 'Late', generateCard(seededRng(303))), { ok: false, error: 'full' });
});

test('restart promotes every waitlisted player when total never exceeds 50', () => {
  const store = createStore({ now: () => 50_000 });
  // 48 players + 2 waitlisted (total 50) => after restart all 50 become players, waitlist empty.
  const players = {};
  for (let index = 0; index < 48; index += 1) {
    players[`p${index}`] = { name: `Player ${index}`, joinedAt: index + 1, card: generateCard(seededRng(index + 10)), marks: { 0: true } };
  }
  store.createRoom('REST2', baseRoom({
    status: 'finished',
    gameNumber: 1,
    playerCount: 48,
    players,
    waitlist: {
      second: { name: 'Second', joinedAt: 200 },
      first: { name: 'First', joinedAt: 100 },
    },
  }));

  const result = store.restartGame('REST2');
  assert.deepEqual(result, { ok: true, gameNumber: 2 });
  assert.equal(store.read('rooms/REST2/playerCount'), 50);
  assert.equal(store.read('rooms/REST2/players/first/name'), 'First');
  assert.equal(store.read('rooms/REST2/players/second/name'), 'Second');
  const waitlist = store.read('rooms/REST2/waitlist');
  assert.ok(waitlist == null || (typeof waitlist === 'object' && Object.keys(waitlist).length === 0));
  // promoted players got fresh cards/marks
  assert.deepEqual(store.read('rooms/REST2/players/first/marks'), { 0: true });
  assert.equal(Array.isArray(store.read('rooms/REST2/players/first/card')), true);
});

test('restartGame resets the room atomically, re-cards players, and promotes the waitlist', () => {
  const store = createStore({ now: () => 50_000 });
  const players = {};
  for (let index = 0; index < MAX_PLAYERS - 1; index += 1) {
    players[`p${index}`] = { name: `Player ${index}`, joinedAt: index + 1 };
  }

  store.createRoom(
    'REST1',
    baseRoom({
      status: 'finished',
      mode: 'pattern',
      pattern: [0, 4, 20, 24],
      gameNumber: 3,
      round: 3,
      playerCount: MAX_PLAYERS - 1,
      drawn: [7, 14, 21],
      current: { letter: 'B', number: 7 },
      claim: null,
      claimWindow: null,
      roundLateClaims: {},
      roundWinners: { 3: { p0: { playerId: 'p0', name: 'Player 0', round: 3, claimedAt: 1 } } },
      startedAt: 10_000,
      pausedAt: 20_000,
      pausedTotalMs: 2_000,
      finishedAt: 30_000,
      players,
      waitlist: {
        first: { name: 'First', joinedAt: 100 },
        second: { name: 'Second', joinedAt: 200 },
      },
    }),
  );

  const result = store.restartGame('REST1');
  assert.deepEqual(result, { ok: true, gameNumber: 4 });
  assert.equal(store.read('rooms/REST1/status'), 'lobby');
  assert.equal(store.read('rooms/REST1/round'), 1);
  assert.equal(store.read('rooms/REST1/mode'), 'pattern');
  assert.deepEqual(store.read('rooms/REST1/pattern'), [0, 4, 20, 24]);
  assert.deepEqual(store.read('rooms/REST1/drawn'), []);
  assert.equal(store.read('rooms/REST1/current'), null);
  assert.equal(store.read('rooms/REST1/claim'), null);
  assert.equal(store.read('rooms/REST1/claimWindow'), null);
  assert.deepEqual(store.read('rooms/REST1/roundWinners'), {});
  assert.equal(store.read('rooms/REST1/autoRunning'), false);
  assert.equal(store.read('rooms/REST1/startedAt'), null);
  assert.equal(store.read('rooms/REST1/pausedAt'), null);
  assert.equal(store.read('rooms/REST1/pausedTotalMs'), 0);
  assert.equal(store.read('rooms/REST1/finishedAt'), null);
  assert.equal(store.read('rooms/REST1/timer/nextDrawAt'), null);

  assert.equal(store.read('rooms/REST1/playerCount'), MAX_PLAYERS);
  assert.equal(store.read('rooms/REST1/players/first/name'), 'First');
  assert.deepEqual(store.read('rooms/REST1/players/first/marks'), { 0: true });
  assert.equal(store.read('rooms/REST1/waitlist/second/name'), 'Second');
  assert.equal(store.read('rooms/REST1/waitlist/first'), null);

  // Every existing player also received a fresh card and clean marks.
  const firstCard = store.read('rooms/REST1/players/p0/card');
  assert.equal(Array.isArray(firstCard), true);
  assert.equal(firstCard.length, 25);
  assert.deepEqual(store.read('rooms/REST1/players/p0/marks'), { 0: true });
});

test('the interval survives a round change and a host reconnect', () => {
  let clock = 1_000;
  const store = createStore({ now: () => clock });
  store.createRoom(
    'ROUND1',
    baseRoom({
      status: 'roundOver',
      round: 1,
      drawMode: 'auto',
      playerCount: 1,
      roundWinners: { 1: { p1: { playerId: 'p1', name: 'Ana', round: 1, claimedAt: 900 } } },
      players: { p1: { name: 'Ana', joinedAt: 1, card: [], marks: {} } },
    }),
  );

  assert.deepEqual(store.setInterval('ROUND1', 6), { ok: true, intervalSec: 6 });
  store.registerHost('ROUND1', 'socket-1');
  store.unregisterHost('ROUND1', 'socket-1');
  store.registerHost('ROUND1', 'socket-2');

  clock = 5_000;
  // Omitting the interval keeps the host's chosen cadence for the new round.
  assert.deepEqual(store.startNextRound('ROUND1', 12), { ok: true, round: 2 });
  assert.equal(store.read('rooms/ROUND1/timer/intervalSec'), 6);
  assert.equal(store.read('rooms/ROUND1/timer/nextDrawAt'), 5_000 + 6_000);
});

test('an explicit close deletes immediately while a dropped socket waits for grace', () => {
  let clock = 1_000;
  const store = createStore({ now: () => clock });
  store.createRoom('CLOSE1', baseRoom());

  store.registerHost('CLOSE1', 'socket-1');
  store.unregisterHost('CLOSE1', 'socket-1');
  assert.equal(store.read('rooms/CLOSE1/hostDisconnectedAt'), 1_000);
  assert.ok(store.read('rooms/CLOSE1'));

  assert.deepEqual(store.closeRoom('CLOSE1', 'not-the-host'), {
    ok: false,
    error: 'host',
  });
  assert.ok(store.read('rooms/CLOSE1'));

  assert.deepEqual(store.closeRoom('CLOSE1', 'host-1'), { ok: true });
  assert.equal(store.read('rooms/CLOSE1'), null);

  // Without an explicit close the same disconnect only becomes removable after
  // the shared grace period, so a reload can reclaim the room.
  store.createRoom('CLOSE2', baseRoom());
  store.registerHost('CLOSE2', 'socket-2');
  store.unregisterHost('CLOSE2', 'socket-2');
  clock += 44_000;
  assert.deepEqual(store.cleanupAbandonedRoom('CLOSE2'), {
    ok: false,
    error: 'grace',
  });
  assert.ok(store.read('rooms/CLOSE2'));
});

test('leaving the waitlist is idempotent and a missing room reports an error', () => {
  const store = createStore();
  store.createRoom('WAIT2', baseRoom({ status: 'lobby' }));
  store.joinWaitlist('WAIT2', 'p1', 'Bob');

  assert.deepEqual(store.leaveWaitlist('WAIT2', 'p1'), { ok: true });
  assert.deepEqual(store.leaveWaitlist('WAIT2', 'p1'), { ok: true });
  assert.equal(store.read('rooms/WAIT2/waitlist/p1'), null);

  assert.deepEqual(store.joinWaitlist('NOPE1', 'p1', 'Bob'), {
    ok: false,
    error: 'missing',
  });
  assert.deepEqual(store.leaveWaitlist('NOPE1', 'p1'), {
    ok: false,
    error: 'missing',
  });
});
