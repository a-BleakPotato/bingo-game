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
  isGameComplete,
  isValidCard,
  isValidPattern,
  namesMatch,
  normalizeMode,
  normalizeName,
  normalizePattern,
  numberToLetter,
  validateClaim,
} from '../game-logic.js';
import { EMULATOR_PORT, USE_EMULATOR, firebaseConfig } from './firebase-config.js';
import { getClaimKey } from './claim-key.js';

const HOST_TIMEOUT_MS = 45_000;
const ALL_NUMBERS = 75;

function clampInterval(value) {
  return Math.min(15, Math.max(10, Math.round(Number(value) || 12)));
}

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
          mode: current.mode,
          pattern: current.pattern,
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
            wasAutoRunning: current.autoRunning === true,
          },
          status: 'roundOver',
          autoRunning: false,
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

        const seconds = clampInterval(intervalSec);
        const nextDrawn = [...drawn, number];
        const autoRunning =
          current.drawMode === 'auto' &&
          current.autoRunning === true &&
          nextDrawn.length < ALL_NUMBERS;
        return {
          ...current,
          drawn: nextDrawn,
          current: { letter: numberToLetter(number), number },
          autoRunning,
          timer: {
            ...(current.timer ?? {}),
            intervalSec: seconds,
            nextDrawAt: autoRunning ? serverNow() + seconds * 1000 : null,
            pausedRemainingMs: 0,
          },
        };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true };
    return { ok: false, error: failure ?? 'failed' };
  }

  async function startAutoDraw(roomCode, number, intervalSec) {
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
        if (current.drawMode !== 'auto') {
          failure = 'not-auto';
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

        const seconds = clampInterval(intervalSec);
        const nextDrawn = [...drawn, number];
        const autoRunning = nextDrawn.length < ALL_NUMBERS;
        return {
          ...current,
          drawn: nextDrawn,
          current: { letter: numberToLetter(number), number },
          autoRunning,
          timer: {
            ...(current.timer ?? {}),
            intervalSec: seconds,
            nextDrawAt: autoRunning ? serverNow() + seconds * 1000 : null,
            pausedRemainingMs: 0,
          },
        };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true };
    return { ok: false, error: failure ?? 'failed' };
  }

  async function setDrawMode(roomCode, drawMode) {
    let failure = null;
    const mode = drawMode === 'manual' ? 'manual' : 'auto';
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }
        return {
          ...current,
          drawMode: mode,
          autoRunning: false,
          timer: {
            ...(current.timer ?? {}),
            nextDrawAt: null,
            pausedRemainingMs: 0,
          },
        };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true, drawMode: mode };
    return { ok: false, error: failure ?? 'failed' };
  }

  async function startGame(roomCode, mode, pattern) {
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

        const normalizedMode = normalizeMode(mode);
        const normalizedPattern = normalizePattern(pattern);
        if (normalizedMode === 'pattern' && !isValidPattern(normalizedPattern)) {
          failure = 'pattern';
          return;
        }

        return {
          ...current,
          status: 'playing',
          round: 1,
          mode: normalizedMode,
          pattern: normalizedMode === 'pattern' ? normalizedPattern : null,
          claim: null,
          autoRunning: false,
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

  async function startNextRound(roomCode, number, intervalSec) {
    let failure = null;
    let nextRound = null;
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }
        if (normalizeMode(current.mode) !== 'classic') {
          failure = 'not-ready';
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

        const seconds = clampInterval(intervalSec ?? current.timer?.intervalSec);
        const drawn = Array.isArray(current.drawn) ? current.drawn : [];
        const isAuto = current.drawMode === 'auto';
        let nextDrawn = drawn;
        let currentBall = current.current ?? null;

        if (
          isAuto &&
          Number.isInteger(number) &&
          number >= 1 &&
          number <= ALL_NUMBERS &&
          !drawn.includes(number)
        ) {
          nextDrawn = [...drawn, number];
          currentBall = { letter: numberToLetter(number), number };
        }

        const autoRunning = isAuto && nextDrawn.length < ALL_NUMBERS;
        nextRound = Number(current.round) + 1;
        return {
          ...current,
          drawn: nextDrawn,
          current: currentBall,
          round: nextRound,
          status: 'playing',
          claim: null,
          autoRunning,
          timer: {
            ...(current.timer ?? {}),
            intervalSec: seconds,
            pausedRemainingMs: 0,
            nextDrawAt: autoRunning ? serverNow() + seconds * 1000 : null,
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
          const autoRunning = current.drawMode === 'auto' && current.autoRunning === true;
          const nextDrawAt = Number(current.timer?.nextDrawAt);
          const remaining =
            autoRunning && Number.isFinite(nextDrawAt) && nextDrawAt > 0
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
        const autoRunning = current.drawMode === 'auto' && current.autoRunning === true;
        const remaining = Number(current.timer?.pausedRemainingMs);
        const seconds = clampInterval(current.timer?.intervalSec);
        const resumeAt = autoRunning
          ? serverNow() +
            (Number.isFinite(remaining) && remaining > 0 ? remaining : seconds * 1000)
          : null;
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
        const seconds = clampInterval(intervalSec);
        const autoRunning = current.drawMode === 'auto' && current.autoRunning === true;
        const timer = {
          ...(current.timer ?? {}),
          intervalSec: seconds,
        };
        if (
          current.status === 'playing' &&
          autoRunning &&
          Number.isFinite(Number(timer.nextDrawAt))
        ) {
          timer.nextDrawAt = serverNow() + seconds * 1000;
        }
        if (
          current.status === 'paused' &&
          autoRunning &&
          Number.isFinite(Number(timer.pausedRemainingMs))
        ) {
          timer.pausedRemainingMs = Math.min(Number(timer.pausedRemainingMs), seconds * 1000);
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
          mode: current.mode,
          pattern: current.pattern,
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
        const finished = isGameComplete({ mode: current.mode, round });

        return {
          ...current,
          roundWinners: {
            ...(current.roundWinners ?? {}),
            [String(round)]: winner,
          },
          status: finished ? 'finished' : 'roundOver',
          autoRunning: false,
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

        const seconds = clampInterval(intervalSec);
        const autoRunning =
          current.drawMode === 'auto' && current.claim.wasAutoRunning === true;
        return {
          ...current,
          claim: null,
          status: 'playing',
          autoRunning,
          timer: {
            ...(current.timer ?? {}),
            nextDrawAt: autoRunning ? serverNow() + seconds * 1000 : null,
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
    startAutoDraw,
    setDrawMode,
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
