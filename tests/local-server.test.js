import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

import { WebSocket } from 'ws';

import { LINES, generateCard } from '../js/game-logic.js';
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
    timer: { intervalSec: 12, nextDrawAt: null, pausedRemainingMs: 0 },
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

test('local joinRoom enforces lobby-only, the 20-player cap, and unique names', () => {
  const store = createStore();
  store.createRoom('CAP20', lobbyRoom());

  const names = Array.from({ length: 20 }, (_, index) => `Player${index + 1}`);
  names.forEach((name, index) => {
    const result = store.joinRoom(
      'CAP20',
      `player-${index}`,
      name,
      generateCard(seededRng(1000 + index)),
    );
    assert.equal(result.ok, true, `player ${index + 1} should join`);
  });

  assert.equal(store.read('rooms/CAP20/playerCount'), 20);

  const overflow = store.joinRoom(
    'CAP20',
    'player-21',
    'Player21',
    generateCard(seededRng(21)),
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

test('local claimRound validates the card and accepts only the first caller', () => {
  const store = createStore();
  addClaimReadyRoom(store, 'CLAIM');

  const alice = store.claimRound('CLAIM', 'alice', 1);
  const bob = store.claimRound('CLAIM', 'bob', 1);

  assert.equal(alice.ok, true);
  assert.equal(bob.ok, false);
  assert.equal(bob.error, 'taken');

  const room = store.read('rooms/CLAIM');
  assert.equal(room.status, 'roundOver');
  assert.equal(room.claim.playerId, 'alice');
  assert.equal(room.timer.nextDrawAt, null);

  const finalized = store.finalizeClaim(
    'CLAIM',
    `${room.claim.playerId}|${room.claim.claimedAt}|${room.claim.round}`,
  );
  assert.equal(finalized.ok, true);
  assert.equal(finalized.winner.name, 'Alice');
  assert.equal(store.read('rooms/CLAIM/roundWinners/1/name'), 'Alice');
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

test('two WebSocket clients claiming at the same time produce exactly one winner', async () => {
  const store = createStore();
  addClaimReadyRoom(store, 'RACE1');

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

    assert.equal(results.filter((result) => result.ok).length, 1);
    assert.equal(results.filter((result) => !result.ok).length, 1);
    assert.equal(store.read('rooms/RACE1/claim.playerId') === undefined, false);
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
