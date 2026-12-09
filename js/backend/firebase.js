import {
  connectDatabaseEmulator,
  get,
  onDisconnect,
  onValue,
  ref,
  remove as removeAt,
  runTransaction,
  serverTimestamp,
  set as setAt,
  update as updateAt,
} from 'firebase/database';
import { getAuth, signInAnonymously } from 'firebase/auth';
import {
  ROUNDS,
  generateCard,
  isGameComplete,
  isValidCard,
  isValidPattern,
  isValidPlayerName,
  namesMatch,
  normalizeMode,
  normalizeName,
  normalizePattern,
  numberToLetter,
  validateClaim,
} from '../game-logic.js';
import {
  HOST_GRACE_MS,
  MAX_PLAYERS,
  MAX_ROOMS,
  clampIntervalSec,
  isRoomStale,
} from '../limits.js';
import { EMULATOR_PORT, USE_EMULATOR, app, db } from './firebase-config.js';
import { getClaimKey } from './claim-key.js';

const ALL_NUMBERS = 75;

/**
 * Firebase Realtime Database backend. Loaded only when VITE_BACKEND=firebase.
 * Everything below mirrors js/backend/local.js operation-for-operation.
 */
export async function createFirebaseBackend() {
  if (USE_EMULATOR) {
    const emulatorHost = window.location.hostname.replace(/^\[|\]$/g, '');
    connectDatabaseEmulator(db, emulatorHost, EMULATOR_PORT);
  }

  // The Realtime Database rules require an authenticated user. Sign in before
  // returning the backend so no read or write can race ahead of auth.
  const auth = getAuth(app);
  let userId = auth.currentUser?.uid ?? null;
  if (!userId) {
    try {
      const credential = await signInAnonymously(auth);
      userId = credential.user.uid;
    } catch (error) {
      throw new Error(
        'Firebase sign-in failed. Enable Anonymous authentication in Firebase Console → Authentication → Sign-in method.',
        { cause: error },
      );
    }
  }

  // Analytics is optional and never required for gameplay. Load it lazily and
  // ignore every failure (unsupported browser, missing measurementId, or CORS).
  void (async () => {
    try {
      const { getAnalytics, isSupported } = await import('firebase/analytics');
      if (await isSupported()) getAnalytics(app);
    } catch {
      // Analytics is best-effort only.
    }
  })();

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

  /**
   * Remove rooms whose host has been gone long enough. This is best-effort:
   * the RTDB rules allow a stale room to be deleted, but the activeRooms
   * transaction below remains the real guard against exceeding the cap.
   */
  async function sweepStaleRooms() {
    let index;
    try {
      index = await getPath('activeRooms');
    } catch {
      return;
    }
    if (!index || typeof index !== 'object') return;

    for (const [roomCode, present] of Object.entries(index)) {
      if (!present) {
        await removeAt(ref(db, `activeRooms/${roomCode}`)).catch(() => {});
        continue;
      }
      const room = await getPath(`rooms/${roomCode}`).catch(() => null);
      if (!room || isRoomStale(room, serverNow(), HOST_GRACE_MS)) {
        await removeAt(roomRef(roomCode)).catch(() => {});
        await removeAt(ref(db, `activeRooms/${roomCode}`)).catch(() => {});
      }
    }
  }

  async function joinRoom(roomCode, playerId, name, card) {
    if (!isValidPlayerName(name)) return { ok: false, error: 'name' };
    if (!isValidCard(card)) return { ok: false, error: 'card' };

    const room = await getPath(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (room.players?.[playerId]) return { ok: false, error: 'already' };
    if (room.status !== 'lobby') return { ok: false, error: 'started' };

    const players = room.players ?? {};
    const waitlist = room.waitlist ?? {};
    const startingCount = Number(room.playerCount ?? Object.keys(players).length);
    const waitlistCount = Object.values(waitlist).filter((entry) => entry && typeof entry === 'object').length;
    // A room can only hold 50 people total across players + waitlist.
    if (startingCount + waitlistCount >= MAX_PLAYERS) return { ok: false, error: 'full' };
    if (Object.values(players).some((player) => namesMatch(player.name, name))) {
      return { ok: false, error: 'duplicate' };
    }
    if (
      Object.entries(waitlist).some(
        ([id, entry]) => id !== playerId && entry && typeof entry === 'object' && namesMatch(entry.name, name),
      )
    ) {
      return { ok: false, error: 'duplicate' };
    }

    // The room-level transaction is host-only under the RTDB rules. Players may
    // claim a slot by transacting on playerCount and then writing only their own
    // player record; the host remains the sole authority for the rest of room.
    let failure = null;
    const countRef = ref(db, `rooms/${roomCode}/playerCount`);
    const result = await runTransaction(
      countRef,
      (current) => {
        const count = Number(current ?? startingCount);
        if (!Number.isFinite(count)) return startingCount + 1;
        if (count >= MAX_PLAYERS) {
          failure = 'full';
          return;
        }
        return count + 1;
      },
      { applyLocally: false },
    );

    if (!result.committed) return { ok: false, error: failure ?? 'full' };

    try {
      // Re-check total capacity after reserving the seat. This closes the race
      // where a waitlist entry landed between our snapshot and the playerCount tx.
      const latest = await getPath(`rooms/${roomCode}`);
      const latestWaitlistCount = Object.values(latest?.waitlist ?? {}).filter((entry) => entry && typeof entry === 'object').length;
      const latestCount = Number(latest?.playerCount ?? startingCount + 1);
      if (latestCount + latestWaitlistCount > MAX_PLAYERS) {
        await runTransaction(
          countRef,
          (current) => Math.max(0, Number(current ?? 1) - 1),
          { applyLocally: false },
        ).catch(() => {});
        return { ok: false, error: 'full' };
      }

      await setAt(ref(db, `rooms/${roomCode}/players/${playerId}`), {
        name: normalizeName(name),
        joinedAt: serverNow(),
        card,
        marks: { 0: true },
      });
      await removeAt(ref(db, `rooms/${roomCode}/waitlist/${playerId}`)).catch(() => {});
    } catch (error) {
      await runTransaction(
        countRef,
        (current) => Math.max(0, Number(current ?? 1) - 1),
        { applyLocally: false },
      ).catch(() => {});
      throw error;
    }

    return { ok: true };
  }

  function waitlistPosition(waitlist, playerId) {
    const entries = Object.entries(waitlist ?? {})
      .filter(([, entry]) => entry && typeof entry === 'object')
      .sort(
        ([aId, a], [bId, b]) =>
          Number(a.joinedAt ?? 0) - Number(b.joinedAt ?? 0) ||
          String(aId).localeCompare(String(bId)),
      );
    const index = entries.findIndex(([id]) => id === playerId);
    return index < 0 ? null : index + 1;
  }

  async function joinWaitlist(roomCode, playerId, name) {
    const room = await getPath(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (room.players?.[playerId]) return { ok: false, error: 'already' };
    if (!isValidPlayerName(name)) return { ok: false, error: 'name' };

    const existing = room.waitlist?.[playerId];
    if (existing && typeof existing === 'object') {
      return { ok: true, position: waitlistPosition(room.waitlist, playerId) };
    }
    if (Object.values(room.players ?? {}).some((player) => namesMatch(player.name, name))) {
      return { ok: false, error: 'duplicate' };
    }

    let failure = null;
    let position = null;
    const result = await runTransaction(
      ref(db, `rooms/${roomCode}/waitlist`),
      (current) => {
        const raw = current && typeof current === 'object' ? current : {};
        if (raw[playerId] && typeof raw[playerId] === 'object') {
          position = waitlistPosition(raw, playerId);
          return raw;
        }

        const entries = Object.entries(raw).filter(
          ([, entry]) => entry && typeof entry === 'object',
        );
        const playerCount = Number(room.playerCount ?? Object.keys(room.players ?? {}).length);
        // Waitlist capacity is the remaining open seats: players + waitlist <= MAX_PLAYERS.
        if (playerCount + entries.length >= MAX_PLAYERS) {
          failure = 'full';
          return;
        }
        if (
          entries.some(([id, entry]) => id !== playerId && namesMatch(entry.name, name))
        ) {
          failure = 'duplicate';
          return;
        }

        const next = {
          ...raw,
          [playerId]: { name: normalizeName(name), joinedAt: serverNow() },
        };
        position = waitlistPosition(next, playerId);
        return next;
      },
      { applyLocally: false },
    );

    if (!result.committed) return { ok: false, error: failure ?? 'failed' };

    // Close the race where a player joined between our read and the waitlist tx.
    const latest = await getPath(`rooms/${roomCode}`);
    const latestPlayerCount = Number(latest?.playerCount ?? Object.keys(latest?.players ?? {}).length);
    const latestWaitlist = latest?.waitlist ?? {};
    const latestWaitlistCount = Object.values(latestWaitlist).filter((entry) => entry && typeof entry === 'object').length;
    if (latestPlayerCount + latestWaitlistCount > MAX_PLAYERS) {
      await removeAt(ref(db, `rooms/${roomCode}/waitlist/${playerId}`)).catch(() => {});
      return { ok: false, error: 'full' };
    }

    if (position === null) {
      position = waitlistPosition(result.snapshot?.val() ?? latestWaitlist, playerId);
    }
    return { ok: true, position };
  }

  async function leaveWaitlist(roomCode, playerId) {
    await removeAt(ref(db, `rooms/${roomCode}/waitlist/${playerId}`)).catch(() => {});
    return { ok: true };
  }

  async function rerollPlayerCard(roomCode, playerId) {
    const room = await getPath(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (room.status !== 'lobby') return { ok: false, error: 'started' };
    if (!room.players?.[playerId]) return { ok: false, error: 'player' };
    try {
      await updateAt(ref(db, `rooms/${roomCode}/players/${playerId}`), {
        card: generateCard(),
        marks: { 0: true },
      });
      return { ok: true };
    } catch {
      return { ok: false, error: 'denied' };
    }
  }

  async function removePlayer(roomCode, playerId, reason = 'host') {
    const result = { ok: true, removed: false };
    await runTransaction(roomRef(roomCode), (current) => {
      if (!current) {
        result.reason = 'missing-room';
        return current;
      }
      const wasPlayer = Boolean(current.players?.[playerId]);
      const wasWaitlisted = Boolean(current.waitlist?.[playerId]);
      if (!wasPlayer && !wasWaitlisted) {
        result.removed = false;
        return current;
      }
      // Refuse to remove the player who holds the pending BINGO claim.
      if (wasPlayer && current.claim?.playerId === playerId) {
        result.ok = false;
        result.error = 'pending-claim';
        result.removed = false;
        return; // abort
      }

      const safeReason = ['left', 'inactive', 'ghost', 'host'].includes(reason) ? reason : 'host';
      const room = { ...current };
      if (wasPlayer) {
        const players = { ...(current.players ?? {}) };
        delete players[playerId];
        room.players = players;
        room.playerCount = Object.keys(players).length;
      }
      if (wasWaitlisted) {
        const waitlist = { ...(current.waitlist ?? {}) };
        delete waitlist[playerId];
        room.waitlist = waitlist;
      }
      room.removedPlayers = {
        ...(current.removedPlayers ?? {}),
        [playerId]: { reason: safeReason, at: serverNow() },
      };
      result.removed = true;
      return room;
    });
    return result;
  }


  async function setRoomAnnouncer(roomCode, announcer) {
    const roomCodeNorm = normalizeRoomCode(roomCode);
    if (!roomCodeNorm) return { ok: false, error: 'missing-room' };
    const safe = announcer && typeof announcer === 'object' ? announcer : {};
    await updateAt(ref(db, `rooms/${roomCodeNorm}`), {
      announcer: {
        voiceURI: typeof safe.voiceURI === 'string' ? safe.voiceURI : '',
        voiceName: typeof safe.voiceName === 'string' ? safe.voiceName : '',
        lang: typeof safe.lang === 'string' ? safe.lang : '',
        rate: Math.min(1.4, Math.max(0.6, Number(safe.rate) || 0.9)),
      },
    });
    return { ok: true };
  }

  async function notePlayerActivity(roomCode, playerId, at = Date.now()) {
    return touchPlayerActivity(roomCode, playerId, at);
  }
  async function claimRound(roomCode, playerId, round) {
    // Players cannot write room status/timer under the rules. They only post a
    // claim; the host validates it and owns the status transition. Full
    // cheat-proofing of that validation needs a Cloud Function.
    const room = await getPath(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (room.claim) return { ok: false, error: 'taken' };
    if (room.status !== 'playing') return { ok: false, error: 'not-playing' };
    if (Number(room.round) !== Number(round)) return { ok: false, error: 'round' };

    const player = room.players?.[playerId];
    if (!player) return { ok: false, error: 'player' };

    const validation = validateClaim({
      card: player.card,
      marks: player.marks,
      drawn: room.drawn,
      round: room.round,
      mode: room.mode,
      pattern: room.pattern,
    });
    if (!validation.valid) {
      return { ok: false, error: validation.reason || 'invalid' };
    }

    const claim = {
      playerId,
      name: normalizeName(player.name),
      round: Number(room.round),
      claimedAt: serverNow(),
      wasAutoRunning: room.autoRunning === true,
    };

    let failure = null;
    const result = await runTransaction(
      ref(db, `rooms/${roomCode}/claim`),
      (current) => {
        if (current) {
          failure = 'taken';
          return;
        }
        return claim;
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true, claim };
    return { ok: false, error: failure ?? 'failed' };
  }

  async function createRoom(roomCode, hostId, initialState) {
    await sweepStaleRooms();

    const existingRoom = await getPath(`rooms/${roomCode}`).catch(() => null);
    if (existingRoom && !isRoomStale(existingRoom, serverNow(), HOST_GRACE_MS)) {
      return { ok: false, error: 'code_taken' };
    }
    if (existingRoom) {
      await removeAt(roomRef(roomCode)).catch(() => {});
      await removeAt(ref(db, `activeRooms/${roomCode}`)).catch(() => {});
    }

    let failure = null;
    const indexResult = await runTransaction(
      ref(db, 'activeRooms'),
      (current) => {
        const raw = current && typeof current === 'object' ? current : {};
        // Ignore leftover null markers so the count reflects real rooms.
        const index = Object.fromEntries(
          Object.entries(raw).filter(([, present]) => Boolean(present)),
        );
        if (index[roomCode]) {
          failure = 'code_taken';
          return;
        }
        if (Object.keys(index).length >= MAX_ROOMS) {
          failure = 'rooms_full';
          return;
        }
        return { ...index, [roomCode]: true };
      },
      { applyLocally: false },
    );

    if (!indexResult.committed) {
      return { ok: false, error: failure ?? 'rooms_full' };
    }

    const room = {
      ...(initialState ?? {}),
      hostId,
      hostDisconnectedAt: null,
      hostLastSeenAt: serverNow(),
    };

    try {
      await setAt(roomRef(roomCode), room);
    } catch (error) {
      // Never leave a reserved slot behind if the room write failed.
      await removeAt(ref(db, `activeRooms/${roomCode}`)).catch(() => {});
      throw error;
    }

    return { ok: true };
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

        const seconds = clampIntervalSec(intervalSec);
        const timestamp = serverNow();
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
            lastDrawAt: timestamp,
            nextDrawAt: autoRunning ? timestamp + seconds * 1000 : null,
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

        const seconds = clampIntervalSec(intervalSec);
        const timestamp = serverNow();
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
            lastDrawAt: timestamp,
            nextDrawAt: autoRunning ? timestamp + seconds * 1000 : null,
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
          startedAt: serverNow(),
          pausedAt: null,
          pausedTotalMs: 0,
          finishedAt: null,
          timer: {
            ...(current.timer ?? {}),
            lastDrawAt: null,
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

        const seconds = clampIntervalSec(intervalSec ?? current.timer?.intervalSec);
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
        const timestamp = serverNow();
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
            lastDrawAt:
              nextDrawn.length > drawn.length ? timestamp : current.timer?.lastDrawAt ?? null,
            pausedRemainingMs: 0,
            nextDrawAt: autoRunning ? timestamp + seconds * 1000 : null,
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
            pausedAt: serverNow(),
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
        const seconds = clampIntervalSec(current.timer?.intervalSec);
        const resumeAt = autoRunning
          ? serverNow() +
            (Number.isFinite(remaining) && remaining > 0 ? remaining : seconds * 1000)
          : null;
        const pausedAt = Number(current.pausedAt);
        const pausedFor = Number.isFinite(pausedAt) ? Math.max(0, serverNow() - pausedAt) : 0;
        nextStatus = 'playing';
        return {
          ...current,
          status: 'playing',
          pausedAt: null,
          pausedTotalMs: Math.max(0, Number(current.pausedTotalMs) || 0) + pausedFor,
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
    const seconds = clampIntervalSec(intervalSec);
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }
        const autoRunning = current.drawMode === 'auto' && current.autoRunning === true;
        const timer = {
          ...(current.timer ?? {}),
          intervalSec: seconds,
        };
        if (current.status === 'playing' && autoRunning) {
          const lastDrawAt = Number(timer.lastDrawAt);
          const anchor =
            Number.isFinite(lastDrawAt) && lastDrawAt > 0 ? lastDrawAt : serverNow();
          timer.nextDrawAt = Math.max(anchor + seconds * 1000, serverNow());
        }
        if (current.status === 'paused' && autoRunning) {
          timer.pausedRemainingMs = seconds * 1000;
        }
        return { ...current, timer };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true, intervalSec: seconds };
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
          finishedAt: finished ? serverNow() : null,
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

        const seconds = clampIntervalSec(intervalSec);
        const autoRunning =
          current.drawMode === 'auto' && current.claim.wasAutoRunning === true;
        const timestamp = serverNow();
        return {
          ...current,
          claim: null,
          status: 'playing',
          autoRunning,
          timer: {
            ...(current.timer ?? {}),
            intervalSec: seconds,
            lastDrawAt: timestamp,
            nextDrawAt: autoRunning ? timestamp + seconds * 1000 : null,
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

  async function restartGame(roomCode) {
    let failure = null;
    let nextGameNumber = null;
    const result = await runTransaction(
      roomRef(roomCode),
      (current) => {
        if (!current) {
          failure = 'missing';
          return;
        }

        const timestamp = serverNow();
        const players = { ...(current.players ?? {}) };
        Object.keys(players).forEach((playerId) => {
          players[playerId] = {
            ...players[playerId],
            card: generateCard(),
            marks: { 0: true },
          };
        });

        const waitlist = { ...(current.waitlist ?? {}) };
        const capacity = MAX_PLAYERS - Object.keys(players).length;
        const promoted = Object.entries(waitlist)
          .filter(([, entry]) => entry && typeof entry === 'object')
          .sort(
            ([aId, a], [bId, b]) =>
              Number(a.joinedAt ?? 0) - Number(b.joinedAt ?? 0) ||
              String(aId).localeCompare(String(bId)),
          )
          .slice(0, Math.max(0, capacity));

        promoted.forEach(([playerId, entry]) => {
          players[playerId] = {
            name: normalizeName(entry.name),
            joinedAt: Number(entry.joinedAt) || timestamp,
            card: generateCard(),
            marks: { 0: true },
          };
          delete waitlist[playerId];
        });

        nextGameNumber = Number(current.gameNumber ?? 1) + 1;
        return {
          ...current,
          gameNumber: nextGameNumber,
          status: 'lobby',
          round: 1,
          drawn: [],
          current: null,
          claim: null,
          roundWinners: null,
          autoRunning: false,
          startedAt: null,
          pausedAt: null,
          pausedTotalMs: 0,
          finishedAt: null,
          playerCount: Object.keys(players).length,
          players,
          waitlist: Object.keys(waitlist).length > 0 ? waitlist : null,
          timer: {
            ...(current.timer ?? {}),
            lastDrawAt: null,
            nextDrawAt: null,
            pausedRemainingMs: 0,
          },
        };
      },
      { applyLocally: false },
    );

    if (result.committed) return { ok: true, gameNumber: nextGameNumber };
    return { ok: false, error: failure ?? 'failed' };
  }

  function registerHostPresence(roomCode) {
    unregisterHostPresence();

    const disconnectedRef = ref(db, `rooms/${roomCode}/hostDisconnectedAt`);
    const heartbeatRef = ref(db, `rooms/${roomCode}/hostLastSeenAt`);

    const unsubscribe = onValue(
      ref(db, '.info/connected'),
      (snapshot) => {
        if (snapshot.val() !== true) return;
        void (async () => {
          try {
            // If the host vanishes without closing the room, mark when that
            // happened. Rooms with an old marker are swept after the shared
            // grace period. The activeRooms index is removed by that sweep (or
            // immediately by closeRoom), so a reconnect inside the grace
            // period keeps the room and its slot.
            await onDisconnect(disconnectedRef).set(serverTimestamp());

            const current = await get(ref(db, `rooms/${roomCode}`));
            const room = current.val();
            if (!room) return;

            const updates = { hostLastSeenAt: serverTimestamp() };
            if (
              room.hostDisconnectedAt !== null &&
              room.hostDisconnectedAt !== undefined
            ) {
              updates.hostDisconnectedAt = null;
            }
            const indexSnapshot = await get(ref(db, `activeRooms/${roomCode}`));
            if (indexSnapshot.val() !== true) {
              await setAt(ref(db, `activeRooms/${roomCode}`), true);
            }
            await updateAt(ref(db, `rooms/${roomCode}`), updates);
          } catch {
            // .info/connected fires again after a network blip.
          }
        })();
      },
      () => {},
    );

    presence = { roomCode, disconnectedRef, heartbeatRef, unsubscribe };
  }

  function unregisterHostPresence() {
    if (!presence) return;
    presence.unsubscribe();
    void onDisconnect(presence.disconnectedRef).cancel().catch(() => {});
    presence = null;
  }

  async function heartbeatHost(roomCode, hostId = null) {
    const snapshot = await get(roomRef(roomCode)).catch(() => null);
    const room = snapshot?.val();
    if (!room) return { ok: false, error: 'missing' };
    if (hostId && room.hostId && room.hostId !== hostId) {
      return { ok: false, error: 'host' };
    }

    await updateAt(roomRef(roomCode), {
      hostDisconnectedAt: null,
      hostLastSeenAt: serverNow(),
    });
    const indexSnapshot = await get(ref(db, `activeRooms/${roomCode}`));
    if (indexSnapshot.val() !== true) {
      await setAt(ref(db, `activeRooms/${roomCode}`), true);
    }
    return { ok: true };
  }

  async function closeRoom(roomCode) {
    unregisterHostPresence();
    await removeAt(roomRef(roomCode));
    await removeAt(ref(db, `activeRooms/${roomCode}`)).catch(() => {});
    return { ok: true };
  }

  async function cleanupAbandonedRoom(roomCode) {
    const snapshot = await get(roomRef(roomCode));
    const room = snapshot.val();
    if (!room) return { ok: false, error: 'missing' };
    if (!isRoomStale(room, serverNow(), HOST_GRACE_MS)) {
      const disconnectedAt = Number(room.hostDisconnectedAt);
      if (
        room.hostDisconnectedAt === null ||
        room.hostDisconnectedAt === undefined ||
        !Number.isFinite(disconnectedAt)
      ) {
        return { ok: false, error: 'connected' };
      }
      return { ok: false, error: 'grace' };
    }

    await removeAt(roomRef(roomCode)).catch(() => {});
    await removeAt(ref(db, `activeRooms/${roomCode}`)).catch(() => {});
    return { ok: true };
  }

  function onStatus(callback) {
    return onValue(
      ref(db, '.info/connected'),
      (snapshot) => callback(snapshot.val() === true),
      () => callback(false),
    );
  }


  async function registerPlayerPresence(roomCode, playerId) {
    const roomCodeNorm = normalizeRoomCode(roomCode);
    const pid = typeof playerId === 'string' ? playerId.trim() : '';
    if (!roomCodeNorm || !pid) return () => {};
    const roomSnap = await get(ref(db, `rooms/${roomCodeNorm}`));
    if (!roomSnap.exists()) return () => {};
    const room = roomSnap.val() ?? {};
    const inPlayers = Boolean(room.players?.[pid]);
    const inWaitlist = Boolean(room.waitlist?.[pid]);
    if (!inPlayers && !inWaitlist) return () => {};
    const base = inPlayers ? `rooms/${roomCodeNorm}/players/${pid}` : `rooms/${roomCodeNorm}/waitlist/${pid}`;
    const nodeRef = ref(db, base);
    const connectedRef = ref(db, '.info/connected');

    const applyConnected = async (isConnected) => {
      if (!isConnected) return;
      try {
        await onDisconnect(ref(db, `${base}/connected`)).set(false);
        await onDisconnect(ref(db, `${base}/disconnectedAt`)).set(serverTimestamp());
        await updateAt(nodeRef, {
          connected: true,
          disconnectedAt: null,
          lastSeenAt: serverTimestamp(),
        });
      } catch {
        // Presence is best-effort.
      }
    };

    const unsub = onValue(connectedRef, (snap) => { void applyConnected(snap.val() === true); });
    // also mark now
    void applyConnected(true);

    return () => {
      try { unsub(); } catch {}
      // Best-effort mark disconnected; do NOT remove player.
      void updateAt(nodeRef, { connected: false, disconnectedAt: serverTimestamp() }).catch(() => {});
    };
  }

  async function heartbeatPlayerPresence(roomCode, playerId) {
    const roomCodeNorm = normalizeRoomCode(roomCode);
    const pid = typeof playerId === 'string' ? playerId.trim() : '';
    if (!roomCodeNorm || !pid) return { ok: false };
    const roomSnap = await get(ref(db, `rooms/${roomCodeNorm}`));
    if (!roomSnap.exists()) return { ok: false };
    const room = roomSnap.val() ?? {};
    const base = room.players?.[pid] ? `rooms/${roomCodeNorm}/players/${pid}` : room.waitlist?.[pid] ? `rooms/${roomCodeNorm}/waitlist/${pid}` : null;
    if (!base) return { ok: false };
    await updateAt(ref(db, base), { connected: true, disconnectedAt: null, lastSeenAt: serverTimestamp() });
    return { ok: true };
  }

  async function touchPlayerActivity(roomCode, playerId, at = Date.now()) {
    const roomCodeNorm = normalizeRoomCode(roomCode);
    const pid = typeof playerId === 'string' ? playerId.trim() : '';
    if (!roomCodeNorm || !pid) return { ok: false };
    const roomSnap = await get(ref(db, `rooms/${roomCodeNorm}`));
    if (!roomSnap.exists()) return { ok: false };
    const room = roomSnap.val() ?? {};
    const base = room.players?.[pid] ? `rooms/${roomCodeNorm}/players/${pid}` : room.waitlist?.[pid] ? `rooms/${roomCodeNorm}/waitlist/${pid}` : null;
    if (!base) return { ok: false };
    await updateAt(ref(db, base), { connected: true, disconnectedAt: null, lastSeenAt: serverTimestamp(), lastActiveAt: serverTimestamp() });
    return { ok: true };
  }
  return {
    name: 'firebase',
    userId,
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
    heartbeatHost,
    sweepStaleRooms,
    createRoom,
    joinRoom,
    joinWaitlist,
    leaveWaitlist,
    removePlayer,
    setRoomAnnouncer,
    notePlayerActivity,
    rerollPlayerCard,
    claimRound,
    drawBall,
    startAutoDraw,
    setDrawMode,
    startGame,
    startNextRound,
    restartGame,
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
