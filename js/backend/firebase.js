import { initializeApp } from 'firebase/app';
import {
  connectDatabaseEmulator,
  get,
  getDatabase,
  onDisconnect,
  onValue,
  ref,
  remove as removeAt,
  runTransaction,
  serverTimestamp,
  set as setAt,
  update as updateAt,
} from 'firebase/database';
import {
  MAX_PLAYERS,
  ROUNDS,
  isValidCard,
  namesMatch,
  normalizeName,
  numberToLetter,
  validateClaim,
} from '../game-logic.js';
import { EMULATOR_PORT, USE_EMULATOR, firebaseConfig } from './firebase-config.js';
import { getClaimKey } from './claim-key.js';

const HOST_TIMEOUT_MS = 45_000;
const ALL_NUMBERS = 75;

/**
 * Firebase Realtime Database backend. Loaded only when VITE_BACKEND=firebase.
 * Everything below mirrors js/backend/local.js operation-for-operation.
 */
export function createFirebaseBackend() {
  const app = initializeApp(firebaseConfig);
  const db = getDatabase(app);

  if (USE_EMULATOR) {
    const emulatorHost = window.location.hostname.replace(/^\[|\]$/g, '');
    connectDatabaseEmulator(db, emulatorHost, EMULATOR_PORT);
  }

  let clockOffset = 0;
  onValue(
    ref(db, '.info/serverTimeOffset'),
    (snapshot) => {
      clockOffset = Number(snapshot.val()) || 0;
    },
    () => {},
  );

  let presence = null;

  function serverNow() {
    return Date.now() + clockOffset;
  }

  function roomRef(roomCode) {
    return ref(db, `rooms/${roomCode}`);
  }

  async function getPath(path) {
    const snapshot = await get(ref(db, path));
    return snapshot.val() ?? null;
  }

  async function joinRoom(roomCode, playerId, name, card) {
    if (!isValidCard(card)) return { ok: false, error: 'card' };

    let failure = null;
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }
        if (current.players?.[playerId]) {
          failure = 'already';
          return;
        }
        if (current.status !== 'lobby') {
          failure = 'started';
          return;
        }

        const players = current.players ?? {};
        const count = Number(current.playerCount ?? Object.keys(players).length);
        if (count >= MAX_PLAYERS) {
          failure = 'full';
          return;
        }
        if (Object.values(players).some((player) => namesMatch(player.name, name))) {
          failure = 'duplicate';
          return;
        }

        return {
          ...current,
          playerCount: count + 1,
          players: {
            ...players,
            [playerId]: {
              name: normalizeName(name),
              joinedAt: serverNow(),
              card,
              marks: { 0: true },
            },
          },
        };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true };
    return { ok: false, error: failure ?? 'failed' };
  }

  async function claimRound(roomCode, playerId, round) {
    let failure = null;
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }
        if (current.claim) {
          failure = 'taken';
          return;
        }
        if (current.status !== 'playing') {
          failure = 'not-playing';
          return;
        }
        if (Number(current.round) !== Number(round)) {
          failure = 'round';
          return;
        }

        const player = current.players?.[playerId];
        if (!player) {
          failure = 'player';
          return;
        }

        const validation = validateClaim({
          card: player.card,
          marks: player.marks,
          drawn: current.drawn,
          round: current.round,
        });
        if (!validation.valid) {
          failure = validation.reason || 'invalid';
          return;
        }

        return {
          ...current,
          claim: {
            playerId,
            name: normalizeName(player.name),
            round: Number(current.round),
            claimedAt: serverNow(),
          },
          status: 'roundOver',
          timer: {
            ...(current.timer ?? {}),
            nextDrawAt: null,
            pausedRemainingMs: 0,
          },
        };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true };
    return { ok: false, error: failure ?? 'failed' };
  }

  async function createRoom(roomCode, room) {
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (current !== null) return;
        return room;
      },
      { applyLocally: false },
    );

    return result.committed ? { ok: true } : { ok: false, error: 'taken' };
  }

  async function drawBall(roomCode, number, intervalSec) {
    let failure = null;
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }
        if (current.status !== 'playing') {
          failure = 'not-playing';
          return;
        }
        if (current.claim) {
          failure = 'claimed';
          return;
        }
        if (!Number.isInteger(number) || number < 1 || number > ALL_NUMBERS) {
          failure = 'number';
          return;
        }

        const drawn = Array.isArray(current.drawn) ? current.drawn : [];
        if (drawn.includes(number)) {
          failure = 'drawn';
          return;
        }

        const nextDrawn = [...drawn, number];
        return {
          ...current,
          drawn: nextDrawn,
          current: { letter: numberToLetter(number), number },
          timer: {
            ...(current.timer ?? {}),
            intervalSec,
            nextDrawAt:
              nextDrawn.length >= ALL_NUMBERS ? null : serverNow() + intervalSec * 1000,
            pausedRemainingMs: 0,
          },
        };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true };
    return { ok: false, error: failure ?? 'failed' };
  }

  async function startGame(roomCode) {
    let failure = null;
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }
        if (current.status !== 'lobby') {
          failure = 'not-lobby';
          return;
        }

        return {
          ...current,
          status: 'playing',
          round: 1,
          claim: null,
          timer: {
            ...(current.timer ?? {}),
            nextDrawAt: null,
            pausedRemainingMs: 0,
          },
        };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true };
    return { ok: false, error: failure ?? 'failed' };
  }

  async function startNextRound(roomCode) {
    let failure = null;
    let nextRound = null;
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }
        if (current.status !== 'roundOver' || Number(current.round) >= ROUNDS.length) {
          failure = 'not-ready';
          return;
        }
        if (!current.roundWinners?.[current.round]) {
          failure = 'winner';
          return;
        }

        const intervalSec = Number(current.timer?.intervalSec) || 12;
        const drawn = new Set(Array.isArray(current.drawn) ? current.drawn : []);
        const hasBallsLeft = Array.from({ length: ALL_NUMBERS }, (_, i) => i + 1).some(
          (number) => !drawn.has(number),
        );

        nextRound = Number(current.round) + 1;
        return {
          ...current,
          round: nextRound,
          status: 'playing',
          claim: null,
          timer: {
            ...(current.timer ?? {}),
            intervalSec,
            pausedRemainingMs: 0,
            nextDrawAt: hasBallsLeft ? serverNow() + intervalSec * 1000 : null,
          },
        };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true, round: nextRound };
    return { ok: false, error: failure ?? 'failed' };
  }

  async function setPaused(roomCode, paused) {
    let failure = null;
    let nextStatus = null;
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }

        if (paused) {
          if (current.status !== 'playing') {
            failure = 'not-playing';
            return;
          }
          const nextDrawAt = Number(current.timer?.nextDrawAt);
          const remaining =
            Number.isFinite(nextDrawAt) && nextDrawAt > 0
              ? Math.max(1, nextDrawAt - serverNow())
              : 0;
          nextStatus = 'paused';
          return {
            ...current,
            status: 'paused',
            timer: {
              ...(current.timer ?? {}),
              nextDrawAt: null,
              pausedRemainingMs: remaining,
            },
          };
        }

        if (current.status !== 'paused') {
          failure = 'not-paused';
          return;
        }
        const remaining = Number(current.timer?.pausedRemainingMs);
        const resumeAt =
          Number.isFinite(remaining) && remaining > 0 ? serverNow() + remaining : null;
        nextStatus = 'playing';
        return {
          ...current,
          status: 'playing',
          timer: {
            ...(current.timer ?? {}),
            nextDrawAt: resumeAt,
            pausedRemainingMs: 0,
          },
        };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true, status: nextStatus };
    return { ok: false, error: failure ?? 'failed' };
  }

  async function setIntervalSetting(roomCode, intervalSec) {
    let failure = null;
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }
        const timer = {
          ...(current.timer ?? {}),
          intervalSec,
        };
        if (current.status === 'playing' && Number.isFinite(Number(timer.nextDrawAt))) {
          timer.nextDrawAt = serverNow() + intervalSec * 1000;
        }
        if (current.status === 'paused' && Number.isFinite(Number(timer.pausedRemainingMs))) {
          timer.pausedRemainingMs = Math.min(Number(timer.pausedRemainingMs), intervalSec * 1000);
        }
        return { ...current, timer };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true };
    return { ok: false, error: failure ?? 'failed' };
  }

  async function finalizeClaim(roomCode, claimKey) {
    let failure = null;
    let winner = null;
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }
        const claim = current.claim;
        if (!claim || getClaimKey(claim) !== claimKey) {
          failure = 'claim';
          return;
        }

        const round = Number(current.round);
        if (current.roundWinners?.[round]) {
          failure = 'already';
          return;
        }

        const player = current.players?.[claim.playerId];
        if (!player) {
          failure = 'player';
          return;
        }

        const validation = validateClaim({
          card: player.card,
          marks: player.marks,
          drawn: current.drawn,
          round,
        });
        if (!validation.valid) {
          failure = validation.reason || 'invalid';
          return;
        }

        winner = {
          playerId: claim.playerId,
          name: normalizeName(player.name) || normalizeName(claim.name) || 'Player',
          round,
          claimedAt: claim.claimedAt,
        };
        const finished = round === ROUNDS.length;

        return {
          ...current,
          roundWinners: {
            ...(current.roundWinners ?? {}),
            [String(round)]: winner,
          },
          status: finished ? 'finished' : 'roundOver',
          timer: {
            ...(current.timer ?? {}),
            nextDrawAt: null,
            pausedRemainingMs: 0,
          },
        };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true, winner };
    return { ok: false, error: failure ?? 'failed' };
  }

  async function rejectClaim(roomCode, claimKey, intervalSec) {
    let failure = null;
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }
        if (!current.claim || getClaimKey(current.claim) !== claimKey) {
          failure = 'claim';
          return;
        }

        return {
          ...current,
          claim: null,
          status: 'playing',
          timer: {
            ...(current.timer ?? {}),
            nextDrawAt: serverNow() + intervalSec * 1000,
            pausedRemainingMs: 0,
          },
        };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true };
    return { ok: false, error: failure ?? 'failed' };
  }

  async function clearClaim(roomCode, claimKey) {
    let failure = null;
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }
        if (!current.claim || getClaimKey(current.claim) !== claimKey) {
          failure = 'claim';
          return;
        }
        return { ...current, claim: null };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true };
    return { ok: false, error: failure ?? 'failed' };
  }

  function registerHostPresence(roomCode) {
    unregisterHostPresence();

    const presenceRef = ref(db, `rooms/${roomCode}/hostDisconnectedAt`);
    const unsubscribe = onValue(
      ref(db, '.info/connected'),
      (snapshot) => {
        if (snapshot.val() !== true) return;
        void (async () => {
          try {
            await onDisconnect(presenceRef).set(serverTimestamp());
            const current = await get(ref(db, `rooms/${roomCode}`));
            const room = current.val();
            if (room && room.hostDisconnectedAt !== null && room.hostDisconnectedAt !== undefined) {
              await setAt(presenceRef, null);
            }
          } catch {
            // .info/connected fires again after a network blip.
          }
        })();
      },
      () => {},
    );

    presence = { roomCode, presenceRef, unsubscribe };
  }

  function unregisterHostPresence() {
    if (!presence) return;
    presence.unsubscribe();
    void onDisconnect(presence.presenceRef).cancel().catch(() => {});
    presence = null;
  }

  async function closeRoom(roomCode) {
    unregisterHostPresence();
    await removeAt(roomRef(roomCode));
    return { ok: true };
  }

  async function cleanupAbandonedRoom(roomCode) {
    let failure = null;
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }
        const disconnectedAt = Number(current.hostDisconnectedAt);
        if (!current.hostDisconnectedAt || !Number.isFinite(disconnectedAt)) {
          failure = 'connected';
          return;
        }
        if (serverNow() - disconnectedAt < HOST_TIMEOUT_MS) {
          failure = 'grace';
          return;
        }
        return null;
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true };
    return { ok: false, error: failure ?? 'failed' };
  }

  function onStatus(callback) {
    return onValue(
      ref(db, '.info/connected'),
      (snapshot) => callback(snapshot.val() === true),
      () => callback(false),
    );
  }

  return {
    name: 'firebase',
    get: getPath,
    set: async (path, value) => setAt(ref(db, path), value),
    update: async (path, value) => updateAt(ref(db, path), value),
    remove: async (path) => removeAt(ref(db, path)),
    subscribe(path, callback) {
      return onValue(
        ref(db, path),
        (snapshot) => callback(snapshot.val() ?? null),
        () => {},
      );
    },
    serverTime: async () => serverNow(),
    onStatus,
    registerHostPresence,
    createRoom,
    joinRoom,
    claimRound,
    drawBall,
    startGame,
    startNextRound,
    setPaused,
    setInterval: setIntervalSetting,
    finalizeClaim,
    rejectClaim,
    clearClaim,
    closeRoom,
    cleanupAbandonedRoom,
    claimKey: getClaimKey,
  };
}
