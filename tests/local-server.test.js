import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

import { WebSocket } from 'ws';

import {
  FREE_INDEX,
  LINES,
  PATTERN_PRESETS,
  generateCard,
  normalizePattern,
} from '../js/game-logic.js';
import { HOST_GRACE_MS, MAX_PLAYERS, MAX_ROOMS } from '../js/limits.js';
import { getClaimKey } from '../js/backend/claim-key.js';
import { createGameServer } from '../server/index.js';
import { createStore } from '../server/store.js';

function seededRng(seed = 1) {
  let value = seed >>> 0;
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 0x100000000;
  };
}

function lobbyRoom() {
  return {
    createdAt: 1,
    hostId: 'host-1',
    status: 'lobby',
    round: 1,
    playerCount: 0,
    drawn: [],
    current: null,
    timer: { intervalSec: 8, nextDrawAt: null, pausedRemainingMs: 0 },
    claim: null,
    roundWinners: {},
    hostDisconnectedAt: null,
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

function marksForNumbers(numbers) {
  return Object.fromEntries(numbers.map((number) => [number, true]));
}

function liveRoom(overrides = {}) {
  return {
    ...lobbyRoom(),
    status: 'playing',
    mode: 'classic',
    pattern: [],
    gameNumber: 1,
    drawMode: 'auto',
    autoRunning: false,
    ...overrides,
  };
}

function addClaimReadyRoom(store, code) {
  const room = {
    ...lobbyRoom(),
    status: 'playing',
    playerCount: 2,
  };
  store.createRoom(code, room);

  const aliceCard = generateCard(seededRng(101));
  const bobCard = generateCard(seededRng(202));
  const aliceNumbers = LINES[0].map((index) => aliceCard[index]).filter(Boolean);
  const bobNumbers = LINES[0].map((index) => bobCard[index]).filter(Boolean);

  store.merge(`rooms/${code}`, {
    drawn: [...new Set([...aliceNumbers, ...bobNumbers])],
    'players/alice': {
      name: 'Alice',
      joinedAt: 2,
      card: aliceCard,
      marks: marksForLine(aliceCard),
    },
    'players/bob': {
      name: 'Bob',
      joinedAt: 3,
      card: bobCard,
      marks: marksForLine(bobCard),
    },
  });

  return { aliceCard, bobCard };
}

test(`local joinRoom enforces lobby-only, the ${MAX_PLAYERS}-player cap, and unique names`, () => {
  const store = createStore();
  store.createRoom('CAP50', lobbyRoom());

  const names = Array.from({ length: MAX_PLAYERS }, (_, index) => `Player${index + 1}`);
  names.forEach((name, index) => {
    const result = store.joinRoom(
      'CAP50',
      `player-${index}`,
      name,
      generateCard(seededRng(1000 + index)),
    );
    assert.equal(result.ok, true, `player ${index + 1} should join`);
  });

  assert.equal(store.read('rooms/CAP50/playerCount'), MAX_PLAYERS);

  const overflow = store.joinRoom(
    'CAP50',
    `player-${MAX_PLAYERS + 1}`,
    `Player${MAX_PLAYERS + 1}`,
    generateCard(seededRng(MAX_PLAYERS + 1)),
  );
  assert.deepEqual(overflow, { ok: false, error: 'full' });

  store.createRoom('NAMES', lobbyRoom());
  const first = store.joinRoom(
    'NAMES',
    'one',
    'Maria',
    generateCard(seededRng(1)),
  );
  assert.equal(first.ok, true);

  const duplicate = store.joinRoom(
    'NAMES',
    'two',
    '  mArIa ',
    generateCard(seededRng(2)),
  );
  assert.deepEqual(duplicate, { ok: false, error: 'duplicate' });

  store.merge('rooms/NAMES', { status: 'playing' });
  const started = store.joinRoom(
    'NAMES',
    'three',
    'Late',
    generateCard(seededRng(3)),
  );
  assert.deepEqual(started, { ok: false, error: 'started' });

  const missing = store.joinRoom(
    'NOPE1',
    'four',
    'Ghost',
    generateCard(seededRng(4)),
  );
  assert.deepEqual(missing, { ok: false, error: 'missing' });
});

test('local claimRound opens a 10s claim window and accepts multiple unique winners (non-classic)', () => {
  const store = createStore();
  addClaimReadyRoom(store, 'CLAIM');
  store.merge('rooms/CLAIM', { mode: 'normal', pattern: null, multipleWinners: true });

  const alice = store.claimRound('CLAIM', 'alice', 1);
  const bob = store.claimRound('CLAIM', 'bob', 1);

  assert.equal(alice.ok, true);
  assert.equal(bob.ok, true);

  assert.ok(alice.claimWindow, 'first claim opens a window');
  assert.ok(bob.claimWindow, 'second claim joins same window');
  assert.equal(alice.claimWindow.closesAt, bob.claimWindow.closesAt);

  const room = store.read('rooms/CLAIM');
  assert.equal(room.status, 'playing', 'status stays playing while window open');
  assert.ok(room.claimWindow, 'claimWindow is set');
  assert.equal(room.claimWindow.status, 'open');
  assert.equal(room.claimWindow.round, 1);
  assert.equal(room.claimWindow.round, 1);

  // Both winners are accepted into roundWinners as a per-player map.
  const winners = store.read('rooms/CLAIM/roundWinners/1');
  assert.ok(winners.alice);
  assert.ok(winners.bob);
  assert.equal(winners.alice.name, 'Alice');
  assert.equal(winners.bob.name, 'Bob');
  assert.equal(room.claim, null, 'legacy claim field stays null');

  // A duplicate claim by the same player is rejected.
  const again = store.claimRound('CLAIM', 'alice', 1);
  assert.equal(again.ok, false);
  assert.equal(again.error, 'already-won');

  // Close the window: both winners are locked in.
  const closed = store.closeClaimWindow('CLAIM');
  assert.equal(closed.ok, true);
  assert.equal(closed.finalized, true);
  assert.equal(closed.winners.length, 2);

  const finalRoom = store.read('rooms/CLAIM');
  // Normal mode is single-round, so enough winners finalize the game.
  assert.equal(finalRoom.status, 'finished');
  assert.equal(finalRoom.claimWindow, null);
  assert.equal(finalRoom.claim, null);
});

test('local claimRound allows a missed valid claim after the window closes and opens a new window', () => {
  let clock = 1_000;
  const store = createStore({ now: () => clock });
  addClaimReadyRoom(store, 'LATE');
  store.merge('rooms/LATE', { mode: 'normal', pattern: null, drawMode: 'auto', autoRunning: true, multipleWinners: true });

  const alice = store.claimRound('LATE', 'alice', 1);
  assert.equal(alice.ok, true);

  // Carol reuses Alice's card and marks (a winning line) but misses the window.
  const aliceState = store.read('rooms/LATE/players/alice');
  store.merge('rooms/LATE', {
    'players/carol': {
      name: 'Carol',
      joinedAt: 4,
      card: aliceState.card,
      marks: aliceState.marks,
    },
  });

  // Close the window with too few winners: play resumes.
  clock = 11_000;
  const closed = store.closeClaimWindow('LATE');
  assert.equal(closed.ok, true);
  assert.equal(closed.finalized, false);
  assert.equal(store.read('rooms/LATE/status'), 'playing');

  // Carol can still claim after missing the previous window; a new window opens.
  clock = 12_000;
  const late = store.claimRound('LATE', 'carol', 1);
  assert.equal(late.ok, true);
  assert.ok(late.claimWindow);

  const room = store.read('rooms/LATE');
  assert.equal(room.status, 'playing');
  assert.equal(room.claimWindow.status, 'open');
  assert.ok(room.roundWinners?.[1]?.alice);
  assert.ok(room.roundWinners?.[1]?.carol);
  assert.equal(room.claim, null);
});


test('non-classic multipleWinners off finalizes when the claim window closes (last call)', () => {
  let clock = 1_000;
  const store = createStore({ now: () => clock });
  addClaimReadyRoom(store, 'LAST');
  store.merge('rooms/LAST', { mode: 'normal', pattern: null, drawMode: 'auto', autoRunning: true, multipleWinners: false });

  const alice = store.claimRound('LAST', 'alice', 1);
  assert.equal(alice.ok, true);
  assert.ok(alice.claimWindow);
  assert.equal(store.read('rooms/LAST/status'), 'playing');

  clock = 11_000;
  const closed = store.closeClaimWindow('LAST');
  assert.equal(closed.ok, true);
  assert.equal(closed.finalized, true);
  const room = store.read('rooms/LAST');
  assert.equal(room.status, 'finished');
  assert.equal(room.claimWindow, null);
  assert.ok(room.roundWinners?.[1]?.alice);
  assert.equal(room.autoRunning, false);
});

test('non-classic multipleWinners defaults to on when missing', () => {
  let clock = 1_000;
  const store = createStore({ now: () => clock });
  addClaimReadyRoom(store, 'DEF1');
  store.merge('rooms/DEF1', { mode: 'normal', pattern: null, drawMode: 'auto', autoRunning: true });
  store.remove('rooms/DEF1/multipleWinners');

  store.claimRound('DEF1', 'alice', 1);
  clock = 11_000;
  const closed = store.closeClaimWindow('DEF1');
  assert.equal(closed.finalized, false);
  assert.equal(store.read('rooms/DEF1/status'), 'playing');
});
test('classic claimRound keeps immediate single-winner behavior', () => {
  const store = createStore();
  addClaimReadyRoom(store, 'CLASS', 1); // classic

  const alice = store.claimRound('CLASS', 'alice', 1);
  assert.equal(alice.ok, true);
  assert.equal(alice.finalized, true);

  const room = store.read('rooms/CLASS');
  assert.equal(room.status, 'roundOver');
  assert.equal(room.claimWindow, null);
  assert.ok(room.claim?.playerId === 'alice');

  const bob = store.claimRound('CLASS', 'bob', 1);
  assert.equal(bob.ok, false);
  assert.equal(bob.error, 'not-playing');
});

test('local claimRound rejects undrawn marks instead of trusting the client', () => {
  const store = createStore();
  store.createRoom('CHEAT', lobbyRoom());

  const card = generateCard(seededRng(77));
  const lineNumbers = LINES[0].map((index) => card[index]).filter(Boolean);

  store.merge('rooms/CHEAT', {
    status: 'playing',
    playerCount: 1,
    drawn: lineNumbers.slice(0, 4),
    'players/cheater': {
      name: 'Cheater',
      joinedAt: 2,
      card,
      marks: marksForLine(card),
    },
  });

  const result = store.claimRound('CHEAT', 'cheater', 1);
  assert.equal(result.ok, false);
  assert.match(result.error, /not been drawn/);
  assert.equal(store.read('rooms/CHEAT/claim'), null);
  assert.equal(store.read('rooms/CHEAT/status'), 'playing');
});

test('two WebSocket clients claiming at the same time both win in the claim window (non-classic)', async () => {
  const store = createStore();
  addClaimReadyRoom(store, 'RACE1');
  store.merge('rooms/RACE1', { mode: 'normal', pattern: null });

  const server = createGameServer({ host: '127.0.0.1', port: 0, store });
  await once(server.wss, 'listening');
  const { port } = server.wss.address();

  const connect = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    await once(socket, 'open');
    return socket;
  };

  const ask = (socket, id, playerId) =>
    new Promise((resolve) => {
      const onMessage = (raw) => {
        const message = JSON.parse(raw.toString());
        if (message.type !== 'result' || message.id !== id) return;
        socket.off('message', onMessage);
        resolve(message.value);
      };
      socket.on('message', onMessage);
      socket.send(
        JSON.stringify({ type: 'claimRound', id, roomCode: 'RACE1', playerId, round: 1 }),
      );
    });

  const aliceSocket = await connect();
  const bobSocket = await connect();

  try {
    const results = await Promise.all([
      ask(aliceSocket, 1, 'alice'),
      ask(bobSocket, 2, 'bob'),
    ]);

    // Both unique valid claims are accepted into the same claim window.
    assert.equal(results.filter((result) => result.ok).length, 2);

    const room = store.read('rooms/RACE1');
    assert.ok(room.claimWindow);
    const winners = store.read('rooms/RACE1/roundWinners/1');
    assert.ok(winners.alice);
    assert.ok(winners.bob);
  } finally {
    aliceSocket.close();
    bobSocket.close();
    await server.close();
  }
});

test('host presence clears on reconnect and deletes the room after the grace period', () => {
  let clock = 10_000;
  const store = createStore({ now: () => clock });
  store.createRoom('HOST1', lobbyRoom());

  store.registerHost('HOST1', 'socket-1');
  store.unregisterHost('HOST1', 'socket-1');
  assert.equal(store.read('rooms/HOST1/hostDisconnectedAt'), 10_000);

  store.registerHost('HOST1', 'socket-2');
  assert.equal(store.read('rooms/HOST1/hostDisconnectedAt'), null);

  store.unregisterHost('HOST1', 'socket-2');
  clock += 44_000;
  const early = store.cleanupAbandonedRoom('HOST1');
  assert.equal(early.ok, false);
  assert.equal(early.error, 'grace');

  clock += 2_000;
  const removed = store.cleanupAbandonedRoom('HOST1');
  assert.equal(removed.ok, true);
  assert.equal(store.read('rooms/HOST1'), null);
});

test('the store automatically deletes an abandoned room and notifies subscribers', async () => {
  let clock = 5_000;
  const store = createStore({ now: () => clock, hostGraceMs: 40 });
  store.createRoom('AUTO1', lobbyRoom());

  let latest = undefined;
  store.subscribe('rooms/AUTO1', (room) => {
    latest = room;
  });

  store.registerHost('AUTO1', 'socket-1');
  store.unregisterHost('AUTO1', 'socket-1');
  assert.equal(store.read('rooms/AUTO1/hostDisconnectedAt'), 5_000);

  clock += 1_000;
  await new Promise((resolve) => setTimeout(resolve, 240));

  assert.equal(store.read('rooms/AUTO1'), null);
  assert.equal(latest, null);
});

test('local startGame stores the chosen mode and pattern', () => {
  const store = createStore();
  store.createRoom('MODE1', lobbyRoom());
  store.createRoom('MODE2', lobbyRoom());

  const invalid = store.startGame('MODE1', 'pattern', [FREE_INDEX]);
  assert.deepEqual(invalid, { ok: false, error: 'pattern' });
  assert.equal(store.read('rooms/MODE1/status'), 'lobby');

  const started = store.startGame('MODE1', 'pattern', [24, 0, 20, 4, 4]);
  assert.equal(started.ok, true);
  assert.equal(store.read('rooms/MODE1/status'), 'playing');
  assert.equal(store.read('rooms/MODE1/mode'), 'pattern');
  assert.deepEqual(store.read('rooms/MODE1/pattern'), [0, 4, 20, 24]);

  const blackout = store.startGame('MODE2', 'blackout', [0, 4]);
  assert.equal(blackout.ok, true);
  assert.equal(store.read('rooms/MODE2/mode'), 'blackout');
  assert.equal(store.read('rooms/MODE2/pattern'), null);
});

test('local draw mode controls the auto-draw timer', () => {
  let clock = 1_000;
  const store = createStore({ now: () => clock });
  store.createRoom('DRAW1', liveRoom({ drawMode: 'manual', drawn: [] }));

  const notAuto = store.startAutoDraw('DRAW1', 7, 8);
  assert.deepEqual(notAuto, { ok: false, error: 'not-auto' });

  store.setDrawMode('DRAW1', 'auto');
  assert.equal(store.read('rooms/DRAW1/drawMode'), 'auto');

  clock = 2_000;
  const started = store.startAutoDraw('DRAW1', 7, 8);
  assert.equal(started.ok, true);
  assert.deepEqual(store.read('rooms/DRAW1/drawn'), [7]);
  assert.equal(store.read('rooms/DRAW1/autoRunning'), true);
  assert.equal(store.read('rooms/DRAW1/timer/nextDrawAt'), 2_000 + 8_000);

  clock = 3_000;
  const next = store.drawBall('DRAW1', 8, 8);
  assert.equal(next.ok, true);
  assert.deepEqual(store.read('rooms/DRAW1/drawn'), [7, 8]);
  assert.equal(store.read('rooms/DRAW1/autoRunning'), true);
  assert.equal(store.read('rooms/DRAW1/timer/nextDrawAt'), 3_000 + 8_000);

  store.setDrawMode('DRAW1', 'manual');
  assert.equal(store.read('rooms/DRAW1/drawMode'), 'manual');
  assert.equal(store.read('rooms/DRAW1/autoRunning'), false);
  assert.equal(store.read('rooms/DRAW1/timer/nextDrawAt'), null);

  clock = 4_000;
  const manual = store.drawBall('DRAW1', 9, 8);
  assert.equal(manual.ok, true);
  assert.deepEqual(store.read('rooms/DRAW1/drawn'), [7, 8, 9]);
  assert.equal(store.read('rooms/DRAW1/autoRunning'), false);
  assert.equal(store.read('rooms/DRAW1/timer/nextDrawAt'), null);
});

test('local startNextRound waits in manual mode and draws in auto mode', () => {
  let clock = 5_000;
  const store = createStore({ now: () => clock });
  const base = {
    status: 'roundOver',
    round: 1,
    drawn: [5],
    current: { letter: 'B', number: 5 },
    playerCount: 2,
    roundWinners: {
      1: {
        ana: { playerId: 'ana', name: 'Ana', round: 1, claimedAt: 1 },
        bob: { playerId: 'bob', name: 'Bob', round: 1, claimedAt: 2 },
      },
    },
    players: {
      ana: { name: 'Ana', joinedAt: 2, card: [], marks: {} },
      bob: { name: 'Bob', joinedAt: 3, card: [], marks: {} },
    },
  };

  store.createRoom('NEXTM', liveRoom({ ...base, drawMode: 'manual' }));
  const manual = store.startNextRound('NEXTM', 11, 8);
  assert.deepEqual(manual, { ok: true, round: 2 });
  assert.equal(store.read('rooms/NEXTM/status'), 'playing');
  assert.equal(store.read('rooms/NEXTM/round'), 2);
  assert.deepEqual(store.read('rooms/NEXTM/drawn'), [5]);
  assert.deepEqual(store.read('rooms/NEXTM/current'), { letter: 'B', number: 5 });
  assert.equal(store.read('rooms/NEXTM/autoRunning'), false);
  assert.equal(store.read('rooms/NEXTM/timer/nextDrawAt'), null);

  store.createRoom('NEXTA', liveRoom({ ...base, drawMode: 'auto' }));
  clock = 6_000;
  const auto = store.startNextRound('NEXTA', 11, 8);
  assert.deepEqual(auto, { ok: true, round: 2 });
  assert.deepEqual(store.read('rooms/NEXTA/drawn'), [5, 11]);
  assert.deepEqual(store.read('rooms/NEXTA/current'), { letter: 'B', number: 11 });
  assert.equal(store.read('rooms/NEXTA/autoRunning'), true);
  assert.equal(store.read('rooms/NEXTA/timer/nextDrawAt'), 6_000 + 8_000);
});

test('local startNextRound rejects single-round modes', () => {
  const store = createStore();
  const base = {
    status: 'roundOver',
    round: 1,
    roundWinners: { 1: { playerId: 'ana', name: 'Ana', round: 1, claimedAt: 1 } },
  };

  store.createRoom('ONEB', liveRoom({ ...base, mode: 'blackout', pattern: null }));
  assert.deepEqual(store.startNextRound('ONEB', 11, 12), { ok: false, error: 'not-ready' });
  assert.equal(store.read('rooms/ONEB/status'), 'roundOver');
  assert.equal(store.read('rooms/ONEB/round'), 1);

  store.createRoom('ONEP', liveRoom({ ...base, mode: 'pattern', pattern: [0, 4] }));
  assert.deepEqual(store.startNextRound('ONEP', 11, 12), { ok: false, error: 'not-ready' });
  assert.equal(store.read('rooms/ONEP/round'), 1);
});

test('local claimRound honors pattern mode and opens a claim window', () => {
  const store = createStore();
  const corners = PATTERN_PRESETS.find((preset) => preset.id === 'corners').cells;

  const card = generateCard(seededRng(61));
  const numbers = corners.map((index) => card[index]).filter(Boolean);
  store.createRoom(
    'PAT1',
    liveRoom({
      mode: 'pattern',
      pattern: normalizePattern(corners),
      autoRunning: true,
      drawn: numbers,
    }),
  );
  store.merge('rooms/PAT1', {
    playerCount: 1,
    'players/pat': { name: 'Pat', joinedAt: 2, card, marks: marksForNumbers(numbers) },
  });

  const claim = store.claimRound('PAT1', 'pat', 1);
  assert.equal(claim.ok, true);
  assert.ok(claim.winner, 'winner returned');
  assert.ok(claim.claimWindow, 'claim window opened');
  assert.equal(store.read('rooms/PAT1/status'), 'playing');
  assert.equal(store.read('rooms/PAT1/autoRunning'), false);

  const closed = store.closeClaimWindow('PAT1');
  assert.equal(closed.ok, true);
  assert.equal(closed.finalized, true);
  assert.equal(closed.winners[0].name, 'Pat');
  assert.equal(store.read('rooms/PAT1/status'), 'finished');
  assert.equal(store.read('rooms/PAT1/roundWinners/1/pat/name'), 'Pat');

  // A near-miss pattern is rejected even when every marked cell was drawn.
  const card2 = generateCard(seededRng(62));
  const numbers2 = corners.map((index) => card2[index]).filter(Boolean);
  store.createRoom(
    'PAT2',
    liveRoom({ mode: 'pattern', pattern: normalizePattern(corners), drawn: numbers2 }),
  );
  store.merge('rooms/PAT2', {
    playerCount: 1,
    'players/pat': {
      name: 'Pat',
      joinedAt: 2,
      card: card2,
      marks: marksForNumbers(numbers2.slice(0, 3)),
    },
  });

  const rejected = store.claimRound('PAT2', 'pat', 1);
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /pattern/);
  assert.equal(store.read('rooms/PAT2/status'), 'playing');
});

test('local claimRound requires a full card in blackout-only mode', () => {
  const store = createStore();
  const card = generateCard(seededRng(63));
  const allNumbers = card.filter((number) => number !== 0);

  store.createRoom(
    'BLK1',
    liveRoom({ mode: 'blackout', pattern: null, drawn: allNumbers }),
  );
  store.merge('rooms/BLK1', {
    playerCount: 1,
    'players/bea': { name: 'Bea', joinedAt: 2, card, marks: marksForLine(card, 0) },
  });

  const partial = store.claimRound('BLK1', 'bea', 1);
  assert.equal(partial.ok, false);
  assert.match(partial.error, /BLACKOUT/);
  assert.equal(store.read('rooms/BLK1/status'), 'playing');

  store.merge('rooms/BLK1', { 'players/bea/marks': marksForNumbers(allNumbers) });
  const full = store.claimRound('BLK1', 'bea', 1);
  assert.equal(full.ok, true);
  assert.ok(full.claimWindow, 'claim window opened');
  assert.equal(store.read('rooms/BLK1/status'), 'playing');

  const closed = store.closeClaimWindow('BLK1');
  assert.equal(closed.ok, true);
  assert.equal(closed.finalized, true);
  assert.equal(store.read('rooms/BLK1/status'), 'finished');
});

test('local rejectClaim is a legacy no-op; closeClaimWindow finalizes (non-classic)', () => {
  let clock = 8_000;
  const store = createStore({ now: () => clock });
  const card = generateCard(seededRng(64));
  const lineNumbers = LINES[0].map((index) => card[index]).filter(Boolean);

  store.createRoom('AUTO3', liveRoom({ mode: 'normal', drawMode: 'auto', autoRunning: true, drawn: lineNumbers }));
  store.merge('rooms/AUTO3', {
    playerCount: 1,
    'players/ana': { name: 'Ana', joinedAt: 2, card, marks: marksForLine(card, 0) },
  });

  clock = 9_000;
  const claim = store.claimRound('AUTO3', 'ana', 1);
  assert.equal(claim.ok, true);
  assert.ok(claim.claimWindow, 'claim window opened');
  assert.equal(store.read('rooms/AUTO3/autoRunning'), false);

  // Legacy rejectClaim is a no-op; the window stays open until closed.
  const rejected = store.rejectClaim('AUTO3', 'any-key', 8);
  assert.equal(rejected.ok, true);
  assert.equal(rejected.noop, true);
  assert.equal(store.read('rooms/AUTO3/claimWindow').status, 'open');

  const closed = store.closeClaimWindow('AUTO3');
  assert.equal(closed.ok, true);
  assert.equal(closed.finalized, true);
  // Normal mode is single-round, so finalization ends the game.
  assert.equal(store.read('rooms/AUTO3/status'), 'finished');
  assert.equal(store.read('rooms/AUTO3/autoRunning'), false);
  assert.equal(store.read('rooms/AUTO3/claimWindow'), null);
  assert.equal(store.read('rooms/AUTO3/timer/nextDrawAt'), null);
});

test('closeClaimWindow resumes auto draw immediately when the window has too few winners', () => {
  let clock = 10_000;
  const store = createStore({ now: () => clock });
  const card = generateCard(seededRng(88));
  const lineNumbers = LINES[0].map((index) => card[index]).filter(Boolean);

  store.createRoom('RESUME', liveRoom({
    mode: 'normal',
    drawMode: 'auto',
    autoRunning: true,
    drawn: [...lineNumbers],
    timer: { intervalSec: 8, lastDrawAt: 4_000, nextDrawAt: 12_000, pausedRemainingMs: 0 },
  }));
  store.merge('rooms/RESUME', {
    playerCount: 2,
    'players/win': { name: 'Win', joinedAt: 2, card, marks: marksForLine(card) },
    'players/lose': {
      name: 'Lose',
      joinedAt: 3,
      card: generateCard(seededRng(89)),
      marks: {},
    },
  });

  clock = 11_000;
  const claim = store.claimRound('RESUME', 'win', 1);
  assert.equal(claim.ok, true);
  assert.equal(store.read('rooms/RESUME/autoRunning'), false);

  clock = 21_000;
  const closed = store.closeClaimWindow('RESUME');
  assert.equal(closed.ok, true);
  assert.equal(closed.finalized, false);
  assert.equal(store.read('rooms/RESUME/status'), 'playing');
  assert.equal(store.read('rooms/RESUME/autoRunning'), true);
  // The 10s window was the wait; the next ball is due immediately, not after
  // another full interval.
  assert.equal(store.read('rooms/RESUME/timer/lastDrawAt'), 21_000);
  assert.equal(store.read('rooms/RESUME/timer/nextDrawAt'), 21_000);
});

test('a restart-shaped update resets a game but keeps players, mode, and pattern', () => {
  const store = createStore();
  const oldCard = generateCard(seededRng(71));
  const newCard = generateCard(seededRng(72));

  store.createRoom(
    'AGAIN',
    liveRoom({
      status: 'finished',
      mode: 'pattern',
      pattern: [0, 4, 20, 24],
      gameNumber: 1,
      drawn: [5, 17],
      current: { letter: 'B', number: 5 },
      roundWinners: { 1: { playerId: 'ana', name: 'Ana', round: 1, claimedAt: 1 } },
    }),
  );
  store.merge('rooms/AGAIN', {
    playerCount: 1,
    'players/ana': { name: 'Ana', joinedAt: 2, card: oldCard, marks: { [oldCard[0]]: true } },
  });

  store.merge('rooms/AGAIN', {
    gameNumber: 2,
    status: 'lobby',
    round: 1,
    drawn: null,
    current: null,
    claim: null,
    roundWinners: null,
    autoRunning: false,
    'timer/nextDrawAt': null,
    'timer/pausedRemainingMs': 0,
    'players/ana/card': newCard,
    'players/ana/marks': null,
  });

  const room = store.read('rooms/AGAIN');
  assert.equal(room.gameNumber, 2);
  assert.equal(room.status, 'lobby');
  assert.equal(room.round, 1);
  assert.equal(room.drawn, null);
  assert.equal(room.current, null);
  assert.equal(room.claim, null);
  assert.equal(room.roundWinners, null);
  assert.equal(room.autoRunning, false);
  assert.equal(room.mode, 'pattern');
  assert.deepEqual(room.pattern, [0, 4, 20, 24]);
  assert.equal(room.playerCount, 1);
  assert.equal(room.players.ana.name, 'Ana');
  assert.deepEqual(room.players.ana.card, newCard);
  assert.equal(room.players.ana.marks, null);

  const joined = store.joinRoom('AGAIN', 'bea', 'Bea', generateCard(seededRng(73)));
  assert.equal(joined.ok, true);
  assert.equal(store.read('rooms/AGAIN/playerCount'), 2);

  const duplicate = store.joinRoom('AGAIN', 'bea2', 'ana', generateCard(seededRng(74)));
  assert.deepEqual(duplicate, { ok: false, error: 'duplicate' });
});

function createFakeTimers(start = 1_000) {
  let clock = start;
  let counter = 0;
  const timers = new Map();

  return {
    now: () => clock,
    setTimer(callback, delay) {
      const id = ++counter;
      timers.set(id, { callback, at: clock + Math.max(0, Number(delay) || 0) });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    advance(ms) {
      clock += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= clock) {
          timers.delete(id);
          timer.callback();
        }
      }
    },
    pending: () => timers.size,
  };
}

async function openSocket(port) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  await once(socket, 'open');
  return socket;
}

function askSocket(socket, id, message) {
  return new Promise((resolve) => {
    const onMessage = (raw) => {
      const reply = JSON.parse(raw.toString());
      if (reply.type !== 'result' || reply.id !== id) return;
      socket.off('message', onMessage);
      resolve(reply.value);
    };
    socket.on('message', onMessage);
    socket.send(JSON.stringify({ id, ...message }));
  });
}

test(`only ${MAX_ROOMS} rooms may exist at once, and closing one frees a slot`, () => {
  const store = createStore();

  for (let index = 1; index <= MAX_ROOMS; index += 1) {
    const result = store.createRoom(`ROOM${index}`, `host-${index}`, lobbyRoom());
    assert.equal(result.ok, true, `room ${index} should be created`);
  }

  const overflow = store.createRoom('ROOM6', 'host-6', lobbyRoom());
  assert.deepEqual(overflow, { ok: false, error: 'rooms_full' });
  assert.equal(store.read('rooms/ROOM6'), null);
  assert.equal(store.read('activeRooms/ROOM6'), null);

  assert.deepEqual(store.createRoom('ROOM1', 'someone-else', lobbyRoom()), {
    ok: false,
    error: 'code_taken',
  });

  // Players subscribe to the room path, so a deletion must publish null.
  let closedEvent = 'not-called';
  store.subscribe('rooms/ROOM3', (room) => {
    closedEvent = room;
  });
  assert.deepEqual(store.closeRoom('ROOM3', 'not-the-host'), {
    ok: false,
    error: 'host',
  });
  assert.notEqual(store.read('rooms/ROOM3'), null);

  const closed = store.closeRoom('ROOM3', 'host-3');
  assert.equal(closed.ok, true);
  assert.equal(store.read('rooms/ROOM3'), null);
  assert.equal(store.read('activeRooms/ROOM3'), null);
  assert.equal(closedEvent, null);

  const reused = store.createRoom('ROOM6', 'host-6', lobbyRoom());
  assert.equal(reused.ok, true);
  assert.equal(store.read('rooms/ROOM6/hostId'), 'host-6');
});

test('simultaneous room creation never exceeds the shared cap', async () => {
  const store = createStore();
  const server = createGameServer({ host: '127.0.0.1', port: 0, store });
  await once(server.wss, 'listening');
  const { port } = server.wss.address();

  const sockets = await Promise.all(
    Array.from({ length: MAX_ROOMS + 4 }, () => openSocket(port)),
  );

  try {
    const results = await Promise.all(
      sockets.map((socket, index) =>
        askSocket(socket, index + 1, {
          type: 'createRoom',
          roomCode: `RACE${index + 1}`,
          hostId: `host-${index + 1}`,
          room: lobbyRoom(),
        }),
      ),
    );

    assert.equal(results.filter((result) => result.ok).length, MAX_ROOMS);
    assert.equal(
      results.filter((result) => result.error === 'rooms_full').length,
      sockets.length - MAX_ROOMS,
    );

    const active = Object.values(store.read('activeRooms') ?? {}).filter(Boolean);
    assert.equal(active.length, MAX_ROOMS);
  } finally {
    for (const socket of sockets) socket.close();
    await server.close();
  }
});

test('a room abandoned past the grace period is swept before the cap check', () => {
  const timers = createFakeTimers();
  const store = createStore({
    now: timers.now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    hostGraceMs: 5_000,
  });

  for (let index = 1; index <= MAX_ROOMS; index += 1) {
    assert.equal(store.createRoom(`SWEEP${index}`, `host-${index}`, lobbyRoom()).ok, true);
  }

  store.registerHost('SWEEP2', 'socket-2');
  store.unregisterHost('SWEEP2', 'socket-2');
  assert.equal(store.read('rooms/SWEEP2/hostDisconnectedAt'), 1_000);

  // Move past the grace period without running the scheduled cleanup timer.
  timers.advance(HOST_GRACE_MS + 1_000);

  const created = store.createRoom('SWEEP6', 'host-6', lobbyRoom());
  assert.equal(created.ok, true);
  assert.equal(store.read('rooms/SWEEP2'), null);
  assert.equal(store.read('activeRooms/SWEEP2'), null);
  assert.equal(store.read('rooms/SWEEP6/hostId'), 'host-6');
});

test('a socket drop deletes the room after the grace period, but a reconnect keeps it', async () => {
  const timers = createFakeTimers();
  const store = createStore({
    now: timers.now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    hostGraceMs: 5_000,
  });
  store.createRoom('DROP1', 'host-1', lobbyRoom());

  const server = createGameServer({ host: '127.0.0.1', port: 0, store });
  await once(server.wss, 'listening');
  const { port } = server.wss.address();

  let latest = undefined;
  store.subscribe('rooms/DROP1', (room) => {
    latest = room;
  });

  let first;
  let second;
  try {
    first = await openSocket(port);
    await askSocket(first, 1, { type: 'registerHostPresence', roomCode: 'DROP1' });

    // Wait for the server-side close handler, not just the browser close event.
    const serverFirst = [...server.wss.clients][0];
    const firstClosed = once(serverFirst, 'close');
    first.close();
    await firstClosed;
    assert.equal(store.read('rooms/DROP1/hostDisconnectedAt'), timers.now());

    // Reconnect inside the grace window: the room and its slot survive.
    second = await openSocket(port);
    await askSocket(second, 2, { type: 'registerHostPresence', roomCode: 'DROP1' });
    assert.equal(store.read('rooms/DROP1/hostDisconnectedAt'), null);
    timers.advance(4_000);
    assert.notEqual(store.read('rooms/DROP1'), null);

    const serverSecond = [...server.wss.clients][0];
    const secondClosed = once(serverSecond, 'close');
    second.close();
    await secondClosed;
    timers.advance(5_100);

    assert.equal(store.read('rooms/DROP1'), null);
    assert.equal(store.read('activeRooms/DROP1'), null);
    assert.equal(latest, null);
  } finally {
    first?.terminate();
    second?.terminate();
    await server.close();
  }
});

test('simultaneous joins stop at exactly the shared player cap', async () => {
  const store = createStore();
  store.createRoom('JOIN1', 'host-1', lobbyRoom());

  for (let index = 0; index < MAX_PLAYERS - 1; index += 1) {
    const joined = store.joinRoom(
      'JOIN1',
      `seed-${index}`,
      `Seed${index}`,
      generateCard(seededRng(20_000 + index)),
    );
    assert.equal(joined.ok, true);
  }
  assert.equal(store.read('rooms/JOIN1/playerCount'), MAX_PLAYERS - 1);

  const server = createGameServer({ host: '127.0.0.1', port: 0, store });
  await once(server.wss, 'listening');
  const { port } = server.wss.address();
  const alice = await openSocket(port);
  const bob = await openSocket(port);

  try {
    const [first, second] = await Promise.all([
      askSocket(alice, 1, {
        type: 'joinRoom',
        roomCode: 'JOIN1',
        playerId: 'final-a',
        name: 'FinalA',
        card: generateCard(seededRng(30_001)),
      }),
      askSocket(bob, 2, {
        type: 'joinRoom',
        roomCode: 'JOIN1',
        playerId: 'final-b',
        name: 'FinalB',
        card: generateCard(seededRng(30_002)),
      }),
    ]);

    assert.equal([first, second].filter((result) => result.ok).length, 1);
    assert.equal(store.read('rooms/JOIN1/playerCount'), MAX_PLAYERS);
  } finally {
    alice.close();
    bob.close();
    await server.close();
  }
});


test('rerollPlayerCard resets the card and marks only in the lobby', () => {
  const store = createStore();
  store.createRoom('RERL1', lobbyRoom());
  const card = [1, 16, 31, 46, 61, 2, 17, 32, 47, 62, 3, 18, 0, 48, 63, 4, 19, 34, 49, 64, 5, 20, 35, 50, 65];
  const joined = store.joinRoom('RERL1', 'player-1', 'Mina', card);
  assert.equal(joined.ok, true);
  store.merge('rooms/RERL1', { 'players/player-1/marks': { 0: true, 1: true, 2: true } });

  const before = store.read('rooms/RERL1/players/player-1');
  assert.deepEqual(before.marks, { 0: true, 1: true, 2: true });

  const rerolled = store.rerollPlayerCard('RERL1', 'player-1');
  assert.deepEqual(rerolled, { ok: true });
  const after = store.read('rooms/RERL1/players/player-1');
  assert.notDeepEqual(after.card, card);
  assert.equal(after.card[12], 0);
  assert.deepEqual(after.marks, { 0: true });

  store.startGame('RERL1');
  assert.deepEqual(store.rerollPlayerCard('RERL1', 'player-1'), { ok: false, error: 'started' });
  assert.deepEqual(store.rerollPlayerCard('NOPE1', 'player-1'), { ok: false, error: 'missing' });
});

test('removePlayer removes a joined player, frees capacity, and is idempotent', () => {
  const store = createStore();
  store.createRoom('KICK1', lobbyRoom());

  for (let index = 0; index < MAX_PLAYERS; index += 1) {
    const result = store.joinRoom(
      'KICK1',
      `player-${index}`,
      `Player${index + 1}`,
      generateCard(seededRng(5000 + index)),
    );
    assert.equal(result.ok, true);
  }
  assert.equal(store.read('rooms/KICK1/playerCount'), MAX_PLAYERS);
  assert.deepEqual(
    store.joinRoom('KICK1', 'late', 'Late', generateCard(seededRng(9999))),
    { ok: false, error: 'full' },
  );

  assert.deepEqual(store.removePlayer('KICK1', 'player-0', 'host'), { ok: true, removed: true });
  assert.equal(store.read('rooms/KICK1/players/player-0'), null);
  assert.equal(store.read('rooms/KICK1/playerCount'), MAX_PLAYERS - 1);

  const rejoin = store.joinRoom('KICK1', 'late', 'Late', generateCard(seededRng(9999)));
  assert.equal(rejoin.ok, true);
  assert.equal(store.read('rooms/KICK1/playerCount'), MAX_PLAYERS);

  assert.deepEqual(store.removePlayer('KICK1', 'player-0', 'host'), { ok: true, removed: false });
  assert.deepEqual(store.removePlayer('NOPE1', 'player-0', 'host'), { ok: true, removed: false, reason: 'missing-room' });
});

test('server rerollPlayerCard action rerolls only in lobby', async () => {
  const store = createStore();
  const server = createGameServer({ host: '127.0.0.1', port: 0, store });
  await once(server.wss, 'listening');
  const { port } = server.wss.address();

  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  await once(socket, 'open');

  const ask = (id, type, payload) =>
    new Promise((resolve) => {
      const onMessage = (raw) => {
        const message = JSON.parse(raw.toString());
        if (message.type !== 'result' || message.id !== id) return;
        socket.off('message', onMessage);
        resolve(message.value);
      };
      socket.on('message', onMessage);
      socket.send(JSON.stringify({ type, id, ...payload }));
    });

  try {
    store.createRoom('RERL2', lobbyRoom());
    const card = [1, 16, 31, 46, 61, 2, 17, 32, 47, 62, 3, 18, 0, 48, 63, 4, 19, 34, 49, 64, 5, 20, 35, 50, 65];
    const joined = store.joinRoom('RERL2', 'p1', 'Mina', card);
    assert.equal(joined.ok, true);
    store.merge('rooms/RERL2', { 'players/p1/marks': { 0: true, 1: true } });

    const rerolled = await ask(1, 'rerollPlayerCard', { roomCode: 'RERL2', playerId: 'p1' });
    assert.deepEqual(rerolled, { ok: true });

    const room = store.read('rooms/RERL2');
    assert.notDeepEqual(room.players.p1.card, card);
    assert.deepEqual(room.players.p1.marks, { 0: true });

    store.startGame('RERL2');
    assert.deepEqual(await ask(2, 'rerollPlayerCard', { roomCode: 'RERL2', playerId: 'p1' }), { ok: false, error: 'started' });
  } finally {
    socket.close();
    await server.close();
  }
});

test('removePlayer refuses to remove the player who holds the pending BINGO claim', () => {
  const store = createStore();
  addClaimReadyRoom(store, 'KICK2');
  store.merge('rooms/KICK2', {
    claim: { playerId: 'alice', name: 'Alice', round: 1, claimedAt: 123 },
  });

  assert.deepEqual(store.removePlayer('KICK2', 'alice', 'host'), { ok: false, error: 'pending-claim' });
  assert.deepEqual(store.read('rooms/KICK2/players/alice')?.name, 'Alice');
  assert.deepEqual(store.read('rooms/KICK2/claim')?.playerId, 'alice');
  assert.equal(store.read('rooms/KICK2/playerCount'), 2);
});

test('removePlayer can remove a waitlisted entry without touching players', () => {
  const store = createStore();
  store.createRoom('KICK3', lobbyRoom());
  store.joinRoom('KICK3', 'p1', 'Hosty', generateCard(seededRng(1)));
  store.merge('rooms/KICK3', {
    waitlist: { w1: { name: 'Waiting', joinedAt: 10 } },
  });

  assert.deepEqual(store.removePlayer('KICK3', 'w1', 'host'), { ok: true, removed: true });
  assert.equal(store.read('rooms/KICK3/waitlist/w1'), null);
  assert.equal(store.read('rooms/KICK3/removedPlayers/w1'), null);
  assert.equal(store.read('rooms/KICK3/playerCount'), 1);
  assert.equal(store.read('rooms/KICK3/players/p1/name'), 'Hosty');
});
