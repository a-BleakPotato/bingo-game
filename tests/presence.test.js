import test from 'node:test';
import assert from 'node:assert/strict';

import { findGhostPlayers, ghostReasonForEntry, getPresenceStatus, formatCountdownMs } from '../js/presence.js';
import { createStore } from '../server/store.js';
import { HOST_GRACE_MS } from '../js/limits.js';

function roomBase() {
  return {
    hostId: 'host-1', status: 'playing', round: 1, playerCount: 1, drawn: [], current: null,
    timer: { intervalSec: 8, nextDrawAt: null, pausedRemainingMs: 0 },
    claim: null, roundWinners: {}, hostDisconnectedAt: null, gameNumber: 1, mode: 'classic', pattern: [], drawMode: 'manual', autoRunning: false,
  };
}

test('findGhostPlayers marks disconnected player after grace', () => {
  const now = 1_000_000;
  const players = { p1: { name: 'A', connected: false, disconnectedAt: now - 121_000, lastSeenAt: now - 121_000, lastActiveAt: now - 200_000 } };
  const ghosts = findGhostPlayers(players, {}, { now, hostResumedAt: 0, claimHolderId: null });
  assert.equal(ghosts.length, 1);
  assert.equal(ghosts[0].playerId, 'p1');
  assert.equal(ghosts[0].reason, 'ghost');
});

test('findGhostPlayers does not remove recently disconnected player (grace)', () => {
  const now = 1_000_000;
  const players = { p1: { name: 'A', connected: false, disconnectedAt: now - 30_000, lastSeenAt: now - 30_000, lastActiveAt: now - 30_000 } };
  const ghosts = findGhostPlayers(players, {}, { now, hostResumedAt: 0, claimHolderId: null });
  assert.deepEqual(ghosts, []);
});

test('host resume resets disconnect grace window', () => {
  const now = 1_000_000;
  const players = { p1: { name: 'A', connected: false, disconnectedAt: now - 300_000, lastSeenAt: now - 300_000, lastActiveAt: now - 300_000 } };
  // host resumed 10s ago => effective disconnect anchor is hostResumedAt
  const ghosts = findGhostPlayers(players, {}, { now, hostResumedAt: now - 10_000, claimHolderId: null });
  assert.deepEqual(ghosts, []);
});

test('findGhostPlayers removes stale heartbeat even when connected flag is true', () => {
  const now = 1_000_000;
  const players = { p1: { name: 'A', connected: true, disconnectedAt: null, lastSeenAt: now - 400_000, lastActiveAt: now - 10_000 } };
  const ghosts = findGhostPlayers(players, {}, { now, hostResumedAt: 0, claimHolderId: null });
  assert.equal(ghosts.length, 1);
  assert.equal(ghosts[0].rule, 'stale-heartbeat');
});

test('findGhostPlayers idle backstop applies for connected but very idle player', () => {
  const now = 10_000_000;
  const players = { p1: { name: 'A', connected: true, disconnectedAt: null, lastSeenAt: now - 1000, lastActiveAt: now - (180000 + 60000 + 61000) } };
  const ghosts = findGhostPlayers(players, {}, { now, hostResumedAt: 0, claimHolderId: null });
  assert.equal(ghosts.length, 1);
  assert.equal(ghosts[0].rule, 'idle-backstop');
});

test('claim holder is never a ghost', () => {
  const now = 10_000_000;
  const players = { p1: { name: 'A', connected: false, disconnectedAt: now - 999999, lastSeenAt: now - 999999, lastActiveAt: now - 999999 } };
  const ghosts = findGhostPlayers(players, {}, { now, hostResumedAt: 0, claimHolderId: 'p1' });
  assert.deepEqual(ghosts, []);
});

test('waitlisted ghost is detected', () => {
  const now = 1_000_000;
  const waitlist = { w1: { name: 'W', connected: false, disconnectedAt: now - 500_000, lastSeenAt: now - 500_000, lastActiveAt: now - 500_000 } };
  const ghosts = findGhostPlayers({}, waitlist, { now, hostResumedAt: 0, claimHolderId: null });
  assert.equal(ghosts.length, 1);
  assert.equal(ghosts[0].source, 'waitlist');
});

test('getPresenceStatus reports offline/idle/active', () => {
  const now = 1_000_000;
  assert.equal(getPresenceStatus({ connected: false, disconnectedAt: now - 1000, lastSeenAt: now-1000, lastActiveAt: now-1000 }, { now, hostResumedAt: 0 }).state, 'offline');
  assert.equal(getPresenceStatus({ connected: true, lastSeenAt: now-1000, lastActiveAt: now - 120000 }, { now, hostResumedAt: 0 }).state, 'idle');
  assert.equal(getPresenceStatus({ connected: true, lastSeenAt: now-1000, lastActiveAt: now - 1000 }, { now, hostResumedAt: 0 }).state, 'active');
});

test('formatCountdownMs formats mm:ss', () => {
  assert.equal(formatCountdownMs(61000), '1:01');
  assert.equal(formatCountdownMs(0), '0:00');
});

test('store removePlayer writes tombstone and frees seat; refuses pending claim; idempotent for missing room', () => {
  const store = createStore({ hostGraceMs: HOST_GRACE_MS });
  store.createRoom('ROOM1', roomBase());
  store.merge('rooms/ROOM1', { players: { p1: { name: 'A', joinedAt: 1, card: [1,2,3,4,5,6,7,8,9,10,11,12,0,13,14,15,16,17,18,19,20,21,22,23,24], marks: {0:true}, connected:true, lastSeenAt: Date.now(), lastActiveAt: Date.now() } }, playerCount: 1 });
  const res = store.removePlayer('ROOM1', 'p1', 'left');
  assert.equal(res.ok, true);
  const room = store.read('rooms/ROOM1');
  assert.ok(!room.players?.p1);
  assert.equal(room.playerCount, 0);
  assert.equal(room.removedPlayers?.p1?.reason, 'left');
  // missing room is success
  const res2 = store.removePlayer('NOPE', 'p1', 'left');
  assert.equal(res2.ok, true);
});

test('store removePlayer refuses to remove pending claim holder', () => {
  const store = createStore({ hostGraceMs: HOST_GRACE_MS });
  store.createRoom('ROOM2', roomBase());
  store.merge('rooms/ROOM2', { players: { p1: { name: 'A', joinedAt: 1, card: [1,2,3,4,5,6,7,8,9,10,11,12,0,13,14,15,16,17,18,19,20,21,22,23,24], marks: {0:true} } }, playerCount: 1, claim: { playerId: 'p1', name: 'A', round: 1 } });
  const res = store.removePlayer('ROOM2', 'p1', 'inactive');
  assert.equal(res.ok, false);
  assert.equal(res.error, 'pending-claim');
  assert.ok(store.read('rooms/ROOM2').players.p1);
});
