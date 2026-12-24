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
import { deleteUser, getAuth, signInAnonymously } from 'firebase/auth';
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
import {
  EMULATOR_PORT,
  USE_EMULATOR,
  app,
  db as defaultDb,
  playerApp,
  playerDb,
} from './firebase-config.js';
import { getClaimKey } from './claim-key.js';

const ALL_NUMBERS = 75;
export const CLAIM_WINDOW_MS = 10_000;
export const MIN_WINNERS_PER_ROUND = 3;

/**
 * Firebase Realtime Database backend. Loaded only when VITE_BACKEND=firebase.
 * Everything below mirrors js/backend/local.js operation-for-operation.
 */
export async function createFirebaseBackend(role = 'host') {
  // The player uses a second Firebase app so its anonymous Auth session is
  // stored under a different namespace than the host's. All helpers below are
  // nested in this factory, so the local `db` binding selects the right DB.
  const isPlayer = role === 'player';
  const activeApp = isPlayer ? playerApp : app;
  const db = isPlayer ? playerDb : defaultDb;

  if (USE_EMULATOR) {
    const emulatorHost = window.location.hostname.replace(/^\[|\]$/g, '');
    connectDatabaseEmulator(db, emulatorHost, EMULATOR_PORT);
  }

  // The Realtime Database rules require an authenticated user. Sign in before
  // returning the backend so no read or write can race ahead of auth.
  const auth = getAuth(activeApp);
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
      if (await isSupported()) getAnalytics(activeApp);
    } catch {
      // Analytics is best-effort only.
    }
  })();

  // Best-effort stale-room cleanup (legacy/orphan rooms). Runs on startup and
  // periodically; deletions are still enforced by RTDB rules.
  void sweepStaleRooms().catch(() => {});
  setInterval(() => {
    void sweepStaleRooms().catch(() => {});
  }, 60_000).unref?.();

  let clockOffset = 0;
  let clockOffsetReady = false;
  let resolveClockOffsetReady;
  const clockOffsetReadyPromise = new Promise((resolve) => {
    resolveClockOffsetReady = resolve;
  });
  const markClockOffsetReady = () => {
    if (clockOffsetReady) return;
    clockOffsetReady = true;
    resolveClockOffsetReady();
  };
  onValue(
    ref(db, '.info/serverTimeOffset'),
    (snapshot) => {
      clockOffset = Number(snapshot.val()) || 0;
      markClockOffsetReady();
    },
    () => {
      markClockOffsetReady();
    },
  );

  let presence = null;

  function serverNow() {
    return Date.now() + clockOffset;
  }

  async function serverTime() {
    if (!clockOffsetReady) {
      await Promise.race([
        clockOffsetReadyPromise,
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);
    }
    return serverNow();
  }

  function winnersArray(room, round = room?.round) {
    const winners = room?.roundWinners?.[round] ?? room?.roundWinners?.[String(round)];
    if (Array.isArray(winners)) return winners.filter(Boolean);
    if (winners && typeof winners === 'object') return Object.values(winners).filter(Boolean);
    return [];
  }

  function hasWinner(room, playerId, round = room?.round) {
    return winnersArray(room, round).some((winner) => winner?.playerId === playerId);
  }

  function claimWindowOpen(room) {
    const win = room?.claimWindow;
    if (!win || typeof win !== 'object') return false;
    const closesAt = Number(win.closesAt);
    return Number.isFinite(closesAt) && closesAt > serverNow() && win.status !== 'closed';
  }

  function claimWindowExpired(room) {
    const win = room?.claimWindow;
    if (!win || typeof win !== 'object' || win.status === 'closed') return false;
    const closesAt = Number(win.closesAt);
    return Number.isFinite(closesAt) && closesAt <= serverNow();
  }



  function activePlayerCount(room) {
    return Object.values(room?.players ?? {}).filter((p) => p && typeof p === 'object').length;
  }

  function isMultipleWinnersEnabled(room) {
    return room?.multipleWinners !== false;
  }

  function requiredWinners(room) {
    const active = activePlayerCount(room);
    if (active <= 0) return 1;
    if (normalizeMode(room?.mode) !== 'classic' && !isMultipleWinnersEnabled(room)) {
      return 1;
    }
    return Math.max(1, Math.min(MIN_WINNERS_PER_ROUND, active));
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
    const nowMs = serverNow();
    const [index, rooms] = await Promise.all([
      getPath('activeRooms').catch(() => null),
      getPath('rooms').catch(() => null),
    ]);

    const indexEntries = index && typeof index === 'object' ? Object.entries(index) : [];
    const roomEntries = rooms && typeof rooms === 'object' ? Object.entries(rooms) : [];
    const codes = new Set([...indexEntries.map(([code]) => code), ...roomEntries.map(([code]) => code)]);

    for (const roomCode of codes) {
      const indexValue = index && typeof index === 'object' ? index[roomCode] : null;
      const room = rooms && typeof rooms === 'object' ? rooms[roomCode] : await getPath(`rooms/${roomCode}`).catch(() => null);

      if (indexValue && !room) {
        // Orphaned active index entry.
        await removeAt(ref(db, `activeRooms/${roomCode}`)).catch(() => {});
        continue;
      }

      if (!room) {
        if (indexValue !== undefined) {
          await removeAt(ref(db, `activeRooms/${roomCode}`)).catch(() => {});
        }
        continue;
      }

      if (isRoomStale(room, nowMs, HOST_GRACE_MS)) {
        // Stale/legacy rooms are cleaned up automatically after the grace window.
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
    const safeReason = ['left', 'inactive', 'host'].includes(reason) ? reason : 'host';
    const isSelf = Boolean(playerId && userId && playerId === userId);

    // Self-removal must use per-path writes allowed by RTDB rules (players
    // cannot transact the whole room). Host/kick removal uses a room transaction.
    if (isSelf && safeReason !== 'host') {
      const room = await getPath(`rooms/${roomCode}`);
      if (!room) return { ok: true, removed: false, reason: 'missing-room' };
      const wasPlayer = Boolean(room.players?.[playerId]);
      const wasWaitlisted = Boolean(room.waitlist?.[playerId]);
      if (!wasPlayer && !wasWaitlisted) return { ok: true, removed: false };

      if (wasPlayer && (room.claim?.playerId === playerId || room.claimRequests?.[playerId])) {
        return { ok: false, error: 'pending-claim', removed: false };
      }
      if (
        wasPlayer &&
        claimWindowOpen(room) &&
        Number(room.claimWindow?.round) === Number(room.round) &&
        hasWinner(room, playerId, room.round)
      ) {
        return { ok: false, error: 'accepted-winner', removed: false };
      }

      if (wasPlayer) {
        await removeAt(ref(db, `rooms/${roomCode}/players/${playerId}`));
        // Keep playerCount in sync (playerCount is writable by any auth user).
        await runTransaction(ref(db, `rooms/${roomCode}/playerCount`), (current) => {
          const next = Number(current ?? 0) - 1;
          return Number.isFinite(next) ? Math.max(0, next) : 0;
        }).catch(() => {});
      }
      if (wasWaitlisted) {
        await removeAt(ref(db, `rooms/${roomCode}/waitlist/${playerId}`)).catch(() => {});
      }
      return { ok: true, removed: true };
    }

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
      // Refuse to remove a player with a pending request or an accepted win
      // while the claim window is open.
      const windowOpen = claimWindowOpen(current);
      if (wasPlayer && (current.claim?.playerId === playerId || current.claimRequests?.[playerId])) {
        result.ok = false;
        result.error = 'pending-claim';
        result.removed = false;
        return; // abort
      }
      if (
        wasPlayer &&
        windowOpen &&
        Number(current.claimWindow?.round) === Number(current.round) &&
        hasWinner(current, playerId, current.round)
      ) {
        result.ok = false;
        result.error = 'accepted-winner';
        result.removed = false;
        return; // abort
      }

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
  async function claimRound(roomCode, playerId, round) {
    const roomCodeNorm = roomCode;
    let room = await getPath(`rooms/${roomCodeNorm}`);
    if (!room) return { ok: false, error: 'missing' };
    const roundNum = Number(room.round);
    if (Number(round) !== roundNum) return { ok: false, error: 'round' };
    const mode = normalizeMode(room.mode);
    const multiWinnerMode = mode !== 'classic';

    // If the previous window expired but hasn't been finalized yet, close it
    // now so a valid late click can open a fresh window when play resumes.
    if (claimWindowExpired(room) && Number(room.claimWindow?.round) === roundNum) {
      await closeClaimWindow(roomCodeNorm);
      room = await getPath(`rooms/${roomCodeNorm}`);
      if (!room) return { ok: false, error: 'missing' };
    }

    if (room.status !== 'playing' && !claimWindowOpen(room)) return { ok: false, error: 'not-playing' };
    if (room.status === 'paused') return { ok: false, error: 'paused' };
    if (hasWinner(room, playerId, roundNum)) return { ok: false, error: 'already-won' };

    const player = room.players?.[playerId];
    if (!player) return { ok: false, error: 'player' };

    const validation = validateClaim({
      card: player.card,
      marks: player.marks,
      drawn: room.drawn,
      round: roundNum,
      mode: room.mode,
      pattern: room.pattern,
    });
    if (!validation.valid) return { ok: false, error: validation.reason || 'invalid' };

    // Classic keeps old behavior for now: first valid claim wins immediately.
    if (!multiWinnerMode) {
      if (room.claim || winnersArray(room, roundNum).length > 0) {
        return { ok: false, error: 'taken' };
      }
      const claimedAt = serverNow();
      const winner = {
        playerId,
        name: normalizeName(player.name) || 'Player',
        round: roundNum,
        claimedAt,
      };
      const finished = isGameComplete({ mode, round: roundNum });
      await updateAt(ref(db, `rooms/${roomCodeNorm}`), {
        autoRunning: false,
        claim: winner,
        claimWindow: null,
        claimRequests: null,
        [`roundWinners/${roundNum}/${playerId}`]: winner,
        status: finished ? 'finished' : 'roundOver',
        finishedAt: finished ? claimedAt : (room.finishedAt ?? null),
        pausedAt: null,
        'timer/nextDrawAt': null,
        'timer/pausedRemainingMs': 0,
      });
      return { ok: true, winner, finalized: true };
    }

    const request = {
      playerId,
      name: normalizeName(player.name),
      round: roundNum,
      requestedAt: serverNow(),
      wasAutoRunning: room.autoRunning === true,
    };
    await setAt(ref(db, `rooms/${roomCodeNorm}/claimRequests/${playerId}`), request);
    return { ok: true, request };
  }

  async function acceptClaimRequest(roomCode, playerId) {
    const roomCodeNorm = roomCode;
    const room = await getPath(`rooms/${roomCodeNorm}`);
    if (!room) return { ok: false, error: 'missing' };
    if (normalizeMode(room.mode) === 'classic') return { ok: false, error: 'classic-mode' };
    const request = room.claimRequests?.[playerId];
    if (!request) return { ok: false, error: 'request' };
    const roundNum = Number(room.round);
    if (Number(request.round) !== roundNum) return { ok: false, error: 'round' };
    if (hasWinner(room, playerId, roundNum)) return { ok: false, error: 'already-won' };
    if (claimWindowExpired(room) && Number(room.claimWindow?.round) === roundNum) {
      // Finalize the expired window first; if play resumes, accept below by
      // opening a fresh window (the host will re-process this request).
      await closeClaimWindow(roomCodeNorm);
      const after = await getPath(`rooms/${roomCodeNorm}`);
      if (!after || after.status !== 'playing') {
        await removeAt(ref(db, `rooms/${roomCodeNorm}/claimRequests/${playerId}`)).catch(() => {});
        return { ok: false, error: 'not-playing' };
      }
      // fall through to accept on the resumed round
      Object.assign(room, after);
    }
    const player = room.players?.[playerId];
    if (!player) return { ok: false, error: 'player' };

    const validation = validateClaim({
      card: player.card,
      marks: player.marks,
      drawn: room.drawn,
      round: roundNum,
      mode: room.mode,
      pattern: room.pattern,
    });
    if (!validation.valid) return { ok: false, error: validation.reason || 'invalid' };

    const existing = claimWindowOpen(room) ? room.claimWindow : null;
    const nowMs = serverNow();
    const claimWindow = {
      round: roundNum,
      openedAt: existing?.openedAt ?? nowMs,
      closesAt: existing?.closesAt ?? (nowMs + CLAIM_WINDOW_MS),
      status: 'open',
      wasAutoRunning: existing
        ? existing.wasAutoRunning === true
        : request.wasAutoRunning === true,
    };
    const winner = {
      playerId,
      name: normalizeName(player.name) || normalizeName(request.name) || 'Player',
      round: roundNum,
      claimedAt: nowMs,
    };
    await updateAt(ref(db, `rooms/${roomCodeNorm}`), {
      autoRunning: false,
      claim: null,
      claimWindow,
      [`claimRequests/${playerId}`]: null,
      [`roundWinners/${roundNum}/${playerId}`]: winner,
      'timer/nextDrawAt': null,
      'timer/pausedRemainingMs': 0,
    });
    return { ok: true, winner, claimWindow };
  }

  async function rejectClaimRequest(roomCode, playerId) {
    await removeAt(ref(db, `rooms/${roomCode}/claimRequests/${playerId}`));
    return { ok: true };
  }

  async function closeClaimWindow(roomCode) {
    const room = await getPath(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (normalizeMode(room.mode) === 'classic') {
      // Classic has no multi-winner claim window.
      if (room.claimWindow || room.claimRequests) {
        await updateAt(ref(db, `rooms/${roomCode}`), { claimWindow: null, claimRequests: null }).catch(() => {});
      }
      return { ok: false, error: 'classic-mode' };
    }
    const win = room.claimWindow;
    if (!win || typeof win !== 'object' || win.status === 'closed') {
      return { ok: false, error: 'no-window' };
    }
    const roundNum = Number(win.round ?? room.round);
    const winners = winnersArray(room, roundNum);
    const need = requiredWinners(room);
    const enough = winners.length >= need;
    const allEligibleWon = winners.length >= activePlayerCount(room);
    const finished = enough && isGameComplete({ mode: room.mode, round: roundNum });
    const nowMs = serverNow();
    const patch = {
      claimWindow: null,
      claim: null,
      claimRequests: null,
      status: enough ? (finished ? 'finished' : 'roundOver') : 'playing',
      autoRunning: false,
      finishedAt: enough && finished ? nowMs : (room.finishedAt ?? null),
      pausedAt: null,
      'timer/nextDrawAt': null,
      'timer/pausedRemainingMs': 0,
    };
    if (!enough) {
      const autoRunning = win.wasAutoRunning === true && room.drawMode === 'auto';
      patch.autoRunning = autoRunning;
      if (autoRunning) {
        // The 10s claim window already served as the wait: draw the next ball
        // as soon as the window closes, then use the normal interval again.
        patch['timer/lastDrawAt'] = nowMs;
        patch['timer/nextDrawAt'] = nowMs;
      }
      if (allEligibleWon && !finished) {
        patch.status = 'roundOver';
        patch.autoRunning = false;
      }
    }
    await updateAt(ref(db, `rooms/${roomCode}`), patch);
    return { ok: true, finalized: enough || (allEligibleWon && !finished), winners, required: need, status: patch.status };
  }

  async function createRoom(roomCode, hostId, initialState) {
    const authHostId = auth.currentUser?.uid ?? userId;
    if (!authHostId) return { ok: false, error: 'auth' };
    hostId = authHostId;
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
      hostAuthUid: authHostId,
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
        if (claimWindowOpen(current) || claimWindowExpired(current)) {
          failure = 'claim-window';
          return;
        }
        if (normalizeMode(current.mode) === 'classic' && current.claim) {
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
          ...(current.startedAt == null ? { startedAt: timestamp } : {}),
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
        if (claimWindowOpen(current) || claimWindowExpired(current)) {
          failure = 'claim-window';
          return;
        }
        if (normalizeMode(current.mode) === 'classic' && current.claim) {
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
          ...(current.startedAt == null ? { startedAt: timestamp } : {}),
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

  async function startGame(roomCode, mode, pattern, multipleWinners) {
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
          multipleWinners: multipleWinners !== false,
          claim: null,
          claimWindow: null,
          claimRequests: null,
          roundWinners: {},
          autoRunning: false,
          startedAt: null,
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
        if (claimWindowOpen(current)) {
          failure = 'claim-window';
          return;
        }
        if (winnersArray(current, current.round).length < requiredWinners(current)) {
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
        const firstDraw = nextDrawn.length > drawn.length;
        nextRound = Number(current.round) + 1;
        return {
          ...current,
          drawn: nextDrawn,
          current: currentBall,
          round: nextRound,
          status: 'playing',
          claim: null,
          claimWindow: null,
          claimRequests: null,
          startedAt: current.startedAt == null && firstDraw ? timestamp : current.startedAt ?? null,
          autoRunning,
          timer: {
            ...(current.timer ?? {}),
            intervalSec: seconds,
            lastDrawAt: firstDraw ? timestamp : current.timer?.lastDrawAt ?? null,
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
    const before = await getPath(`rooms/${roomCode}`);
    if (claimWindowOpen(before)) return { ok: false, error: 'claim-window' };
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

  async function finalizeClaim(roomCode) {
    const room = await getPath(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    return { ok: true, noop: true };
  }

  async function rejectClaim(roomCode) {
    const room = await getPath(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    return { ok: true, noop: true };
  }

  async function clearClaim(roomCode) {
    const room = await getPath(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    return { ok: true, noop: true };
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
          claimWindow: null,
          claimRequests: null,
          roundWinners: {},
          autoRunning: false,
          startedAt: null,
          pausedAt: null,
          pausedTotalMs: 0,
          finishedAt: null,
          multipleWinners: current.multipleWinners !== false,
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
        if (!presence || presence.roomCode !== roomCode || presence.closing) return;
        void (async () => {
          try {
            if (!presence || presence.roomCode !== roomCode || presence.closing) return;
            // If the host vanishes without closing the room, mark when that
            // happened. Rooms with an old marker are swept after the shared
            // grace period. The activeRooms index is removed by that sweep (or
            // immediately by closeRoom), so a reconnect inside the grace
            // period keeps the room and its slot.
            await onDisconnect(disconnectedRef).set(serverTimestamp());
            if (!presence || presence.roomCode !== roomCode || presence.closing) {
              await onDisconnect(disconnectedRef).cancel().catch(() => {});
              return;
            }

            const current = await get(ref(db, `rooms/${roomCode}`));
            const room = current.val();
            if (!room) return;
            if (!presence || presence.roomCode !== roomCode || presence.closing) return;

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

    presence = { roomCode, disconnectedRef, heartbeatRef, unsubscribe, closing: false };
  }

  function unregisterHostPresence() {
    if (!presence) return;
    presence.closing = true;
    presence.unsubscribe();
    void onDisconnect(presence.disconnectedRef).cancel().catch(() => {});
    presence = null;
  }

  async function heartbeatHost(roomCode, hostId = null) {
    const snapshot = await get(roomRef(roomCode)).catch(() => null);
    const room = snapshot?.val();
    if (!room) return { ok: false, error: 'missing' };
    const ownerUid = room.hostAuthUid || room.hostId || null;
    if (ownerUid && ownerUid !== userId) {
      return { ok: false, error: 'host' };
    }

    const updates = {
      hostDisconnectedAt: null,
      hostLastSeenAt: serverNow(),
    };
    // Backfill hostAuthUid for rooms created before the field existed.
    if (!room.hostAuthUid && room.hostId === userId) {
      updates.hostAuthUid = userId;
    }

    await updateAt(roomRef(roomCode), updates);
    const indexSnapshot = await get(ref(db, `activeRooms/${roomCode}`));
    if (indexSnapshot.val() !== true) {
      await setAt(ref(db, `activeRooms/${roomCode}`), true);
    }
    return { ok: true };
  }

  async function closeRoom(roomCode) {
    const disconnectedRef = ref(db, `rooms/${roomCode}/hostDisconnectedAt`);

    // Stop local presence handlers first so they can't write after close.
    unregisterHostPresence();

    // Cancel server-side onDisconnect BEFORE deleting the room. Otherwise a
    // page navigation/disconnect can fire the pending onDisconnect and recreate
    // rooms/<code> (leaving an orphan room with activeRooms already removed).
    try {
      await onDisconnect(disconnectedRef).cancel();
    } catch (error) {
      console.warn('[firebase] closeRoom: onDisconnect cancel failed', error);
    }

    const removeRoomOnce = async () => {
      await removeAt(roomRef(roomCode));
    };
    const removeIndexOnce = async () => {
      await removeAt(ref(db, `activeRooms/${roomCode}`));
    };

    const existing = await get(roomRef(roomCode)).catch(() => null);
    const room = existing?.val?.() ?? null;
    if (!room) {
      await removeIndexOnce().catch(() => {});
      return { ok: true, removed: false, reason: 'missing-room' };
    }

    const ownerUid = room?.hostAuthUid || room?.hostId || null;
    const ownsRoom = !ownerUid || ownerUid === userId;

    let roomDeleted = false;
    let roomDeleteError = null;
    try {
      await removeRoomOnce();
      roomDeleted = true;
    } catch (error) {
      roomDeleteError = error;
      console.warn('[firebase] closeRoom: room delete failed', error);
    }

    if (roomDeleted) {
      try {
        await removeIndexOnce();
      } catch (error) {
        console.warn('[firebase] closeRoom: activeRooms delete failed', error);
      }
    }

    // Defensive cleanup: an in-flight presence/heartbeat may have recreated
    // records during the close window. Cancel onDisconnect again, then delete
    // the room again. Only remove activeRooms when the room is actually gone.
    try { await onDisconnect(disconnectedRef).cancel(); } catch {}
    if (!roomDeleted) {
      try {
        await removeRoomOnce();
        roomDeleted = true;
        roomDeleteError = null;
      } catch (error) {
        roomDeleteError = error;
        console.warn('[firebase] closeRoom: room cleanup delete failed', error);
      }
    } else {
      // Room was deleted once; make sure it did not come back.
      try { await removeRoomOnce(); } catch {}
    }
    if (roomDeleted) {
      try { await removeIndexOnce(); } catch (error) {
        console.warn('[firebase] closeRoom: activeRooms cleanup delete failed', error);
      }
    }

    if (!roomDeleted) {
      const code = String(roomDeleteError?.code || roomDeleteError?.message || '').toUpperCase();
      const permissionDenied = code.includes('PERMISSION_DENIED') || code.includes('PERMISSION DENIED');
      if (permissionDenied) {
        // Legacy/unowned room: if it's already stale, the normal stale-delete
        // rule/sweep can remove it. Try stale cleanup once (best effort).
        try {
          const staleCleanup = await cleanupAbandonedRoom(roomCode);
          if (staleCleanup?.ok) {
            return { ok: true, removed: true, staleCleanup: true };
          }
        } catch {}

        // Do NOT remove activeRooms here; that would orphan the room record.
        return {
          ok: false,
          error: 'permission-denied',
          ownsRoom,
          ownerUid: ownerUid ?? null,
          currentUid: userId ?? null,
        };
      }

      // Last resort for non-permission failures: mark closed so stale sweep can
      // remove it later. (Permission-denied would fail this too.)
      try {
        await updateAt(roomRef(roomCode), {
          status: 'closed',
          closedAt: serverNow(),
          hostDisconnectedAt: serverNow(),
        });
      } catch {}
      return { ok: false, error: 'room-delete-failed' };
    }

    return { ok: true };
  }

  async function deleteSelfUser() {
    // Best-effort: remove the anonymous Auth account on explicit leave/close so
    // Auth doesn't accumulate throwaway users. RTDB room data is deleted by the
    // room/leave logic; deleting the Auth user is a separate operation and can
    // fail (e.g. requires-recent-login) which we intentionally ignore.
    const current = auth.currentUser;
    if (!current || !current.isAnonymous) return { ok: false, skipped: true };
    try {
      await deleteUser(current);
      userId = null;
      return { ok: true };
    } catch {
      return { ok: false };
    }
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


  return {
    name: 'firebase',
    get userId() { return userId; },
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
    serverTime,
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
    acceptClaimRequest,
    rejectClaimRequest,
    closeClaimWindow,
    closeRoom,
    cleanupAbandonedRoom,
    deleteSelfUser,
    claimKey: getClaimKey,
  };
}
