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
  validateClaim,
} from '../js/game-logic.js';
import {
  HOST_GRACE_MS,
  MAX_PLAYERS,
  MAX_ROOMS,
  clampIntervalSec,
  isRoomStale,
} from '../js/limits.js';
import { getClaimKey } from '../js/backend/claim-key.js';

export const CLAIM_WINDOW_MS = 10_000;
export const MIN_WINNERS_PER_ROUND = 3;

function normalizePath(path) {
  if (path === null || path === undefined) return '';
  return String(path)
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
    .join('/');
}

function clone(value) {
  if (value === null || value === undefined) return null;
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function related(a, b) {
  if (a === b || a === '' || b === '') return true;
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 1-based queue position for a waitlisted player, by join order. */
function waitlistPosition(waitlist, playerId) {
  const entries = Object.entries(waitlist ?? {})
    .filter(([, entry]) => isPlainObject(entry))
    .sort(
      ([aId, a], [bId, b]) =>
        Number(a.joinedAt ?? 0) - Number(b.joinedAt ?? 0) || String(aId).localeCompare(String(bId)),
    );
  const index = entries.findIndex(([id]) => id === playerId);
  return index < 0 ? null : index + 1;
}

/**
 * The entire local database plus all server-side game rules. Node is
 * single-threaded, so every method here runs to completion before another
 * client message is processed. That makes joinRoom and claimRound atomic even
 * when two requests arrive in the same millisecond.
 */
export function createStore({
  now = () => Date.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  hostGraceMs = HOST_GRACE_MS,
} = {}) {
  let data = {};
  const subscribers = new Set();
  const hostTokens = new Map();
  const cleanupTimers = new Map();
  const claimWindowTimers = new Map();


  function activePlayerEntries(room) {
    return Object.entries(room?.players ?? {}).filter(([, player]) => isPlainObject(player));
  }

  function roundWinnerMap(room, round = room?.round) {
    const winners = room?.roundWinners?.[round];
    return isPlainObject(winners) ? winners : {};
  }

  function roundWinnerEntries(room, round = room?.round) {
    return Object.entries(roundWinnerMap(room, round)).filter(([, winner]) => isPlainObject(winner));
  }

  function acceptedWinnerCount(room, round = room?.round) {
    return roundWinnerEntries(room, round).length;
  }

  function hasAcceptedWinner(room, playerId, round = room?.round) {
    return Boolean(roundWinnerMap(room, round)?.[playerId]);
  }

  function requiredWinners(room) {
    const active = activePlayerEntries(room).length;
    if (active <= 0) return 1;
    return Math.max(1, Math.min(MIN_WINNERS_PER_ROUND, active));
  }

  function claimWindowOpen(room) {
    const win = room?.claimWindow;
    if (!isPlainObject(win)) return false;
    const closesAt = Number(win.closesAt);
    return Number.isFinite(closesAt) && closesAt > now() && win.status !== 'closed';
  }

  function activeClaimWindow(room) {
    return claimWindowOpen(room) ? room.claimWindow : null;
  }

  function claimWindowPending(room) {
    const win = room?.claimWindow;
    return isPlainObject(win) && win.status !== 'closed';
  }

  function isLateClaimant(room, playerId, round = room?.round) {
    return Boolean(room?.roundLateClaims?.[round]?.[playerId]);
  }

  function normalizeWinner(playerId, player, round, claimedAt) {
    return {
      playerId,
      name: normalizeName(player?.name) || 'Player',
      round: Number(round),
      claimedAt: Number(claimedAt) || now(),
    };
  }

  function winnerSummary(room, round = room?.round) {
    return roundWinnerEntries(room, round)
      .map(([playerId, winner]) => normalizeWinner(playerId, winner, round, winner.claimedAt))
      .sort((a, b) => (a.claimedAt - b.claimedAt) || a.name.localeCompare(b.name) || a.playerId.localeCompare(b.playerId));
  }

  /**
   * Players who already had a winning card when the window closed but did not
   * call it forfeit that card. They can keep playing, but a claim submitted
   * after the close is rejected instead of opening a second window for the
   * same completed card.
   */
  function lateClaimUpdates(room, round, timestamp) {
    const updates = {};
    for (const [playerId, player] of activePlayerEntries(room)) {
      if (hasAcceptedWinner(room, playerId, round)) continue;
      const validation = validateClaim({
        card: player.card,
        marks: player.marks,
        drawn: room.drawn,
        round,
        mode: room.mode,
        pattern: room.pattern,
      });
      if (validation.valid) {
        updates[`roundLateClaims/${round}/${playerId}`] = { at: timestamp };
      }
    }
    return updates;
  }

  function clearClaimWindowTimer(roomCode) {
    const timer = claimWindowTimers.get(roomCode);
    if (timer) clearTimer(timer);
    claimWindowTimers.delete(roomCode);
  }

  function scheduleClaimWindowClose(roomCode, closesAt) {
    clearClaimWindowTimer(roomCode);
    const delay = Math.max(0, Number(closesAt) - now());
    const timer = setTimer(() => {
      claimWindowTimers.delete(roomCode);
      closeClaimWindow(roomCode);
    }, delay);
    if (typeof timer?.unref === 'function') timer.unref();
    claimWindowTimers.set(roomCode, timer);
  }

  function readRaw(path) {
    const parts = normalizePath(path).split('/').filter(Boolean);
    let node = data;
    for (const part of parts) {
      if (!isPlainObject(node) || !(part in node)) return null;
      node = node[part];
    }
    return node === undefined ? null : node;
  }

  function read(path) {
    return clone(readRaw(path));
  }

  function applySet(path, value) {
    const normalized = normalizePath(path);
    const remove = value === null || value === undefined;

    if (!normalized) {
      data = remove ? {} : clone(value);
      return [''];
    }

    const parts = normalized.split('/');
    let node = data;

    for (let index = 0; index < parts.length - 1; index += 1) {
      const key = parts[index];
      if (!isPlainObject(node[key])) node[key] = {};
      node = node[key];
    }

    const last = parts[parts.length - 1];
    if (remove) {
      // Keep an explicit null so subscribers see the same shape Firebase returns
      // for a deleted value (missing leaf reads as null).
      node[last] = null;
    } else {
      node[last] = clone(value);
    }

    return [normalized];
  }

  function applyMerge(path, partial) {
    const base = normalizePath(path);
    const changed = [];

    for (const [key, value] of Object.entries(partial ?? {})) {
      const target = normalizePath(base ? `${base}/${key}` : key);
      if (!target) continue;
      changed.push(...applySet(target, value));
    }

    return changed;
  }

  function publish(changedPaths) {
    if (changedPaths.length === 0) return;
    // If a specific nested path changed (e.g. players/<id> removed), subscribers
    // listening to an ancestor (e.g. rooms/<code>) must also be notified.
    const expanded = new Set(changedPaths);
    for (const changed of changedPaths) {
      const parts = normalizePath(changed).split('/').filter(Boolean);
      for (let i = 0; i < parts.length; i += 1) {
        expanded.add(parts.slice(0, i).join('/'));
      }
    }
    const effective = [...expanded];
    const affected = [];

    for (const subscription of subscribers) {
      if (!subscription.active) continue;
      if (effective.some((changed) => related(changed, subscription.path))) {
        affected.push(subscription);
      }
    }

    for (const subscription of affected) {
      try {
        subscription.callback(read(subscription.path));
      } catch {
        // A bad subscriber must not break the store.
      }
    }
  }

  function activeRoomCodes() {
    const index = readRaw('activeRooms');
    if (!isPlainObject(index)) return [];
    return Object.keys(index).filter((code) => Boolean(index[code]));
  }

  function removeRoomAndIndex(roomCode) {
    hostTokens.delete(roomCode);
    clearCleanup(roomCode);
    clearClaimWindowTimer(roomCode);
    const changed = [
      ...applySet(`rooms/${roomCode}`, null),
      ...applySet(`activeRooms/${roomCode}`, null),
    ];
    reconcileRoomTracking();
    publish(changed);
    return { ok: true };
  }

  function staleRoomCodes() {
    const stale = [];
    for (const code of activeRoomCodes()) {
      const room = readRaw(`rooms/${code}`);
      if (!room) {
        stale.push(code);
        continue;
      }
      if (isRoomStale(room, now(), hostGraceMs)) stale.push(code);
    }
    return stale;
  }

  /**
   * Drop rooms whose host is gone before a new room is created. Even though
   * Node processes one message at a time, doing this inside the same call keeps
   * "check the cap" and "free stale slots" a single atomic step.
   */
  function sweepStaleRooms() {
    for (const code of staleRoomCodes()) {
      removeRoomAndIndex(code);
    }
  }

  function reconcileRoomTracking() {
    for (const code of [...hostTokens.keys()]) {
      if (!readRaw(`rooms/${code}`)) hostTokens.delete(code);
    }
    for (const code of [...cleanupTimers.keys()]) {
      if (!readRaw(`rooms/${code}`)) clearCleanup(code);
    }
    for (const code of [...claimWindowTimers.keys()]) {
      if (!readRaw(`rooms/${code}`)) clearClaimWindowTimer(code);
    }
  }

  function clearCleanup(roomCode) {
    const timer = cleanupTimers.get(roomCode);
    if (timer) clearTimer(timer);
    cleanupTimers.delete(roomCode);
  }

  function scheduleCleanup(roomCode) {
    clearCleanup(roomCode);
    const timer = setTimer(() => {
      cleanupTimers.delete(roomCode);
      const room = readRaw(`rooms/${roomCode}`);
      if (!room) return;
      if (!isRoomStale(room, now(), hostGraceMs)) {
        scheduleCleanup(roomCode);
        return;
      }

      removeRoomAndIndex(roomCode);
    }, hostGraceMs + 75);

    if (typeof timer?.unref === 'function') timer.unref();
    cleanupTimers.set(roomCode, timer);
  }

  function write(path, value) {
    const changed = applySet(path, value);
    reconcileRoomTracking();
    publish(changed);
    return null;
  }

  function merge(path, partial) {
    const changed = applyMerge(path, partial);
    reconcileRoomTracking();
    publish(changed);
    return null;
  }

  function remove(path) {
    return write(path, null);
  }

  function subscribe(path, callback) {
    const subscription = {
      path: normalizePath(path),
      callback,
      active: true,
    };
    subscribers.add(subscription);

    // Match Firebase onValue: fire once with the current value immediately.
    callback(read(subscription.path));

    return () => {
      subscription.active = false;
      subscribers.delete(subscription);
    };
  }

  function createRoom(roomCode, hostId, initialState) {
    // Accept both createRoom(code, hostId, room) and the older
    // createRoom(code, room) form used by a few internal callers/tests.
    let host = hostId;
    let initial = initialState;
    if (initial === undefined && hostId && typeof hostId === 'object') {
      initial = hostId;
      host = hostId.hostId ?? null;
    }

    sweepStaleRooms();

    const existing = readRaw(`rooms/${roomCode}`);
    if (existing && !isRoomStale(existing, now(), hostGraceMs)) {
      return { ok: false, error: 'code_taken' };
    }
    if (existing) removeRoomAndIndex(roomCode);

    if (readRaw(`activeRooms/${roomCode}`)) {
      if (!readRaw(`rooms/${roomCode}`)) {
        publish(applySet(`activeRooms/${roomCode}`, null));
      }
      if (readRaw(`activeRooms/${roomCode}`)) {
        return { ok: false, error: 'code_taken' };
      }
    }

    if (activeRoomCodes().length >= MAX_ROOMS) {
      return { ok: false, error: 'rooms_full' };
    }

    const timestamp = now();
    const room = {
      ...(clone(initial) ?? {}),
      hostId: host,
      hostDisconnectedAt: null,
      hostLastSeenAt: timestamp,
    };

    // Both writes are applied before publish(), so subscribers never observe a
    // room without its index entry (or an index entry without a room).
    const changed = [
      ...applySet(`activeRooms/${roomCode}`, true),
      ...applySet(`rooms/${roomCode}`, room),
    ];
    reconcileRoomTracking();
    publish(changed);
    return { ok: true };
  }

  function joinRoom(roomCode, playerId, name, card) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (room.players?.[playerId]) return { ok: false, error: 'already' };
    if (room.status !== 'lobby') return { ok: false, error: 'started' };

    const players = room.players ?? {};
    const waitlist = room.waitlist ?? {};
    const count = Number(room.playerCount ?? Object.keys(players).length);
    const waitlistCount = Object.values(waitlist).filter((entry) => isPlainObject(entry)).length;
    // A room can only hold 50 people total across players + waitlist.
    if (count + waitlistCount >= MAX_PLAYERS) return { ok: false, error: 'full' };
    if (Object.values(players).some((player) => isPlainObject(player) && namesMatch(player.name, name))) {
      return { ok: false, error: 'duplicate' };
    }
    if (
      Object.entries(waitlist).some(
        ([id, entry]) => id !== playerId && isPlainObject(entry) && namesMatch(entry.name, name),
      )
    ) {
      return { ok: false, error: 'duplicate' };
    }
    if (!isValidPlayerName(name)) return { ok: false, error: 'name' };
    if (!isValidCard(card)) return { ok: false, error: 'card' };

    const changed = applyMerge(`rooms/${roomCode}`, {
      playerCount: count + 1,
      [`players/${playerId}`]: {
        name: normalizeName(name),
        joinedAt: now(),
        card,
        marks: { 0: true },
      },
      [`waitlist/${playerId}`]: null,
    });

    publish(changed);
    return { ok: true, playerId };
  }

  function joinWaitlist(roomCode, playerId, name) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (room.players?.[playerId]) return { ok: false, error: 'already' };
    if (!isValidPlayerName(name)) return { ok: false, error: 'name' };

    const players = room.players ?? {};
    const waitlist = room.waitlist ?? {};

    if (isPlainObject(waitlist[playerId])) {
      return { ok: true, position: waitlistPosition(waitlist, playerId) };
    }

    if (Object.values(players).some((player) => namesMatch(player.name, name))) {
      return { ok: false, error: 'duplicate' };
    }
    if (
      Object.entries(waitlist).some(
        ([id, entry]) => id !== playerId && isPlainObject(entry) && namesMatch(entry.name, name),
      )
    ) {
      return { ok: false, error: 'duplicate' };
    }

    const playerCount = Number(room.playerCount ?? Object.keys(players).length);
    const waitlistCount = Object.keys(waitlist).filter((id) => isPlainObject(waitlist[id])).length;
    // Waitlist capacity is the remaining open seats: players + waitlist <= MAX_PLAYERS.
    if (playerCount + waitlistCount >= MAX_PLAYERS) {
      return { ok: false, error: 'full' };
    }

    publish(
      applyMerge(`rooms/${roomCode}`, {
        [`waitlist/${playerId}`]: { name: normalizeName(name), joinedAt: now() },
      }),
    );

    const nextWaitlist = readRaw(`rooms/${roomCode}`)?.waitlist ?? {};
    return { ok: true, position: waitlistPosition(nextWaitlist, playerId) };
  }

  function leaveWaitlist(roomCode, playerId) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (!isPlainObject(room.waitlist?.[playerId])) return { ok: true };

    publish(applySet(`rooms/${roomCode}/waitlist/${playerId}`, null));
    return { ok: true };
  }


  function rerollPlayerCard(roomCode, playerId) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (room.status !== 'lobby') return { ok: false, error: 'started' };
    if (!isPlainObject(room.players?.[playerId])) return { ok: false, error: 'player' };
    const card = generateCard();
    publish(applyMerge(`rooms/${roomCode}`, {
      [`players/${playerId}/card`]: card,
      [`players/${playerId}/marks`]: { 0: true },
    }));
    return { ok: true };
  }
  function removePlayer(roomCode, playerId, reason = 'host') {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: true, removed: false, reason: 'missing-room' };
    const wasPlayer = isPlainObject(room.players?.[playerId]);
    const wasWaitlisted = isPlainObject(room.waitlist?.[playerId]);
    if (!wasPlayer && !wasWaitlisted) return { ok: true, removed: false };

    // Refuse to remove the player who holds the pending BINGO claim.
    if (wasPlayer && room.claim?.playerId === playerId) {
      return { ok: false, error: 'pending-claim' };
    }
    if (wasPlayer && claimWindowPending(room) && hasAcceptedWinner(room, playerId)) {
      return { ok: false, error: 'accepted-winner' };
    }

    const safeReason = ['left', 'inactive', 'host'].includes(reason) ? reason : 'host';
    const updates = {};
    if (wasPlayer) {
      const remaining = Object.entries(room.players ?? {}).filter(
        ([id, player]) => id !== playerId && isPlainObject(player),
      ).length;
      updates.playerCount = remaining;
      updates[`players/${playerId}`] = null;
    }
    if (wasWaitlisted) {
      updates[`waitlist/${playerId}`] = null;
    }

    // Apply first so the publish path computes changed paths correctly
    // (nested player/waitlist removals can be missed as "affected" otherwise).
    publish(applyMerge(`rooms/${roomCode}`, updates));
    return { ok: true, removed: true };
  }

  /**
   * Move waiting players into open seats in joinedAt order. Returns a merge
   * payload (or null when nothing can be promoted) so callers can apply it in
   * the same atomic write as their own reset.
   */
  function promotionUpdates(room) {
    const players = room.players ?? {};
    const waitlist = room.waitlist ?? {};
    const capacity = MAX_PLAYERS - Object.keys(players).length;
    if (capacity <= 0) return null;

    const promoted = Object.entries(waitlist)
      .filter(([, entry]) => isPlainObject(entry))
      .sort(
        ([aId, a], [bId, b]) =>
          Number(a.joinedAt ?? 0) - Number(b.joinedAt ?? 0) ||
          String(aId).localeCompare(String(bId)),
      )
      .slice(0, capacity);
    if (promoted.length === 0) return null;

    const updates = {};
    let count = Object.keys(players).length;
    promoted.forEach(([id, entry]) => {
      updates[`players/${id}`] = {
        name: normalizeName(entry.name),
        joinedAt: Number(entry.joinedAt) || now(),
        card: generateCard(),
        marks: { 0: true },
      };
      updates[`waitlist/${id}`] = null;
      count += 1;
    });
    updates.playerCount = count;
    return updates;
  }

  function claimRound(roomCode, playerId, round) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    const roundNum = Number(room.round);
    if (Number(round) !== roundNum) return { ok: false, error: 'round' };
    const mode = normalizeMode(room.mode);
    const multiWinnerMode = mode !== 'classic';
    const window = activeClaimWindow(room);
    if (window && Number(window.round) !== roundNum) return { ok: false, error: 'window-round' };
    if (
      claimWindowPending(room) &&
      !window &&
      Number(room.claimWindow?.round) === roundNum
    ) {
      return { ok: false, error: 'late' };
    }
    if (room.status !== 'playing' && !window) return { ok: false, error: 'not-playing' };
    if (room.status === 'paused') return { ok: false, error: 'paused' };
    if (hasAcceptedWinner(room, playerId, roundNum)) return { ok: false, error: 'already-won' };
    if (isLateClaimant(room, playerId, roundNum)) return { ok: false, error: 'late' };

    const player = room.players?.[playerId];
    if (!player) return { ok: false, error: 'player' };

    // The local server is the claim authority. Recompute the win from the saved
    // card, marks, mode and pattern before accepting the claim.
    const validation = validateClaim({
      card: player.card,
      marks: player.marks,
      drawn: room.drawn,
      round: roundNum,
      mode: room.mode,
      pattern: room.pattern,
    });
    if (!validation.valid) {
      return { ok: false, error: validation.reason || 'invalid' };
    }

    const claimedAt = now();
    const winner = normalizeWinner(playerId, player, roundNum, claimedAt);

    // Classic keeps old behavior for now: first valid claim wins immediately.
    if (!multiWinnerMode) {
      if (room.claim || acceptedWinnerCount(room, roundNum) > 0) {
        return { ok: false, error: 'taken' };
      }
      clearClaimWindowTimer(roomCode);
      const finished = isGameComplete({ mode, round: roundNum });
      const updates = {
        autoRunning: false,
        'timer/nextDrawAt': null,
        'timer/pausedRemainingMs': 0,
        claim: winner,
        claimWindow: null,
        claimRequests: null,
        roundWinners: { ...(room.roundWinners ?? {}), [roundNum]: { ...(room.roundWinners?.[roundNum] ?? {}), [playerId]: winner } },
        status: finished ? 'finished' : 'roundOver',
        finishedAt: finished ? claimedAt : (room.finishedAt ?? null),
      };
      publish(applyMerge(`rooms/${roomCode}`, updates));
      return { ok: true, winner, finalized: true };
    }

    const existingWindow = window;
    const opensAt = existingWindow?.openedAt ?? claimedAt;
    const closesAt = existingWindow?.closesAt ?? (claimedAt + CLAIM_WINDOW_MS);
    const wasAutoRunning = existingWindow
      ? existingWindow.wasAutoRunning === true
      : room.autoRunning === true;

    const updates = {
      autoRunning: false,
      'timer/nextDrawAt': null,
      'timer/pausedRemainingMs': 0,
      claimWindow: {
        round: roundNum,
        openedAt: opensAt,
        closesAt,
        status: 'open',
        wasAutoRunning,
      },
      [`roundWinners/${roundNum}/${playerId}`]: winner,
      // Legacy single-claim field is no longer authoritative; keep null.
      claim: null,
    };

    publish(applyMerge(`rooms/${roomCode}`, updates));
    if (!existingWindow) scheduleClaimWindowClose(roomCode, closesAt);
    return { ok: true, winner, claimWindow: { round: roundNum, closesAt } };
  }

  function drawBall(roomCode, number, intervalSec) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (room.status !== 'playing') return { ok: false, error: 'not-playing' };
    if (claimWindowPending(room)) return { ok: false, error: 'claim-window' };
    if (normalizeMode(room.mode) === 'classic' && room.claim) return { ok: false, error: 'claimed' };
    if (!Number.isInteger(number) || number < 1 || number > 75) {
      return { ok: false, error: 'number' };
    }

    const drawn = Array.isArray(room.drawn) ? room.drawn : [];
    if (drawn.includes(number)) return { ok: false, error: 'drawn' };

    const seconds = clampIntervalSec(intervalSec);
    const timestamp = now();
    const nextDrawn = [...drawn, number];
    const autoRunning =
      room.drawMode === 'auto' && room.autoRunning === true && nextDrawn.length < 75;

    publish(
      applyMerge(`rooms/${roomCode}`, {
        drawn: nextDrawn,
        current: { letter: numberLetter(number), number },
        autoRunning,
        ...(room.startedAt == null ? { startedAt: timestamp } : {}),
        'timer/intervalSec': seconds,
        'timer/lastDrawAt': timestamp,
        'timer/nextDrawAt': autoRunning ? timestamp + seconds * 1000 : null,
        'timer/pausedRemainingMs': 0,
      }),
    );

    return { ok: true };
  }

  function startAutoDraw(roomCode, number, intervalSec) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (room.status !== 'playing') return { ok: false, error: 'not-playing' };
    if (claimWindowPending(room)) return { ok: false, error: 'claim-window' };
    if (room.drawMode !== 'auto') return { ok: false, error: 'not-auto' };
    if (normalizeMode(room.mode) === 'classic' && room.claim) return { ok: false, error: 'claimed' };
    if (!Number.isInteger(number) || number < 1 || number > 75) {
      return { ok: false, error: 'number' };
    }

    const drawn = Array.isArray(room.drawn) ? room.drawn : [];
    if (drawn.includes(number)) return { ok: false, error: 'drawn' };

    const seconds = clampIntervalSec(intervalSec);
    const timestamp = now();
    const nextDrawn = [...drawn, number];
    const autoRunning = nextDrawn.length < 75;

    publish(
      applyMerge(`rooms/${roomCode}`, {
        drawn: nextDrawn,
        current: { letter: numberLetter(number), number },
        autoRunning,
        ...(room.startedAt == null ? { startedAt: timestamp } : {}),
        'timer/intervalSec': seconds,
        'timer/lastDrawAt': timestamp,
        'timer/nextDrawAt': autoRunning ? timestamp + seconds * 1000 : null,
        'timer/pausedRemainingMs': 0,
      }),
    );

    return { ok: true };
  }

  function setDrawMode(roomCode, drawMode) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };

    const mode = drawMode === 'manual' ? 'manual' : 'auto';
    publish(
      applyMerge(`rooms/${roomCode}`, {
        drawMode: mode,
        autoRunning: false,
        'timer/nextDrawAt': null,
        'timer/pausedRemainingMs': 0,
      }),
    );

    return { ok: true, drawMode: mode };
  }

  function startGame(roomCode, mode, pattern) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (room.status !== 'lobby') return { ok: false, error: 'not-lobby' };

    const normalizedMode = normalizeMode(mode);
    const normalizedPattern = normalizePattern(pattern);

    if (normalizedMode === 'pattern' && !isValidPattern(normalizedPattern)) {
      return { ok: false, error: 'pattern' };
    }

    clearClaimWindowTimer(roomCode);
    publish(
      applyMerge(`rooms/${roomCode}`, {
        status: 'playing',
        round: 1,
        mode: normalizedMode,
        pattern: normalizedMode === 'pattern' ? normalizedPattern : null,
        claim: null,
        claimWindow: null,
        roundWinners: {},
        roundLateClaims: {},
        autoRunning: false,
        startedAt: null,
        pausedAt: null,
        pausedTotalMs: 0,
        finishedAt: null,
        'timer/lastDrawAt': null,
        'timer/nextDrawAt': null,
        'timer/pausedRemainingMs': 0,
      }),
    );

    return { ok: true };
  }


  function restartGame(roomCode) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };

    clearClaimWindowTimer(roomCode);
    const nextGameNumber = Number(room.gameNumber ?? 1) + 1;
    const updates = {
      gameNumber: nextGameNumber,
      status: 'lobby',
      round: 1,
      drawn: [],
      current: null,
      claim: null,
      claimWindow: null,
      roundWinners: {},
      roundLateClaims: {},
      removedPlayers: null,
      autoRunning: false,
      startedAt: null,
      pausedAt: null,
      pausedTotalMs: 0,
      finishedAt: null,
      'timer/lastDrawAt': null,
      'timer/nextDrawAt': null,
      'timer/pausedRemainingMs': 0,
    };

    // Keep the room code, mode, and pattern; every current player gets a fresh
    // card and a clean mark set in the same atomic merge.
    Object.keys(room.players ?? {}).forEach((playerId) => {
      updates[`players/${playerId}/card`] = generateCard();
      updates[`players/${playerId}/marks`] = { 0: true };
    });

    const promotion = promotionUpdates(room);
    if (promotion) {
      Object.assign(updates, promotion);
      // Remove promoted entries from waitlist; clear the whole node when empty.
      const remainingWaitlist = Object.entries(room.waitlist ?? {}).filter(
        ([id, entry]) => isPlainObject(entry) && !promotion[`players/${id}`],
      );
      if (remainingWaitlist.length === 0) {
        updates.waitlist = null;
      }
    } else {
      updates.playerCount = Object.keys(room.players ?? {}).length;
      // No promotions happened; keep waitlist as-is.
    }

    publish(applyMerge(`rooms/${roomCode}`, updates));
    return { ok: true, gameNumber: nextGameNumber };
  }

  function startNextRound(roomCode, number, intervalSec) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (normalizeMode(room.mode) !== 'classic') {
      return { ok: false, error: 'not-ready' };
    }
    if (room.status !== 'roundOver' || Number(room.round) >= ROUNDS.length) {
      return { ok: false, error: 'not-ready' };
    }
    if (claimWindowPending(room)) return { ok: false, error: 'claim-window' };
    // Classic keeps single-winner rounds; non-classic modes don't use startNextRound.
    if (acceptedWinnerCount(room, room.round) < 1) {
      return { ok: false, error: 'winner' };
    }

    clearClaimWindowTimer(roomCode);
    const seconds = clampIntervalSec(intervalSec ?? room.timer?.intervalSec);
    const drawn = Array.isArray(room.drawn) ? room.drawn : [];
    const nextRound = Number(room.round) + 1;
    const isAuto = room.drawMode === 'auto';
    let nextDrawn = drawn;
    let current = room.current ?? null;
    let firstDrawAt = null;

    if (isAuto && Number.isInteger(number) && number >= 1 && number <= 75 && !drawn.includes(number)) {
      nextDrawn = [...drawn, number];
      current = { letter: numberLetter(number), number };
      firstDrawAt = now();
    }

    const autoRunning = isAuto && nextDrawn.length < 75;
    const timestamp = firstDrawAt ?? now();

    publish(
      applyMerge(`rooms/${roomCode}`, {
        drawn: nextDrawn,
        current,
        round: nextRound,
        status: 'playing',
        claim: null,
        claimWindow: null,
        autoRunning,
        ...(room.startedAt == null && firstDrawAt ? { startedAt: firstDrawAt } : {}),
        'timer/intervalSec': seconds,
        'timer/lastDrawAt': nextDrawn.length > drawn.length ? timestamp : room.timer?.lastDrawAt ?? null,
        'timer/pausedRemainingMs': 0,
        'timer/nextDrawAt': autoRunning ? timestamp + seconds * 1000 : null,
      }),
    );

    return { ok: true, round: nextRound };
  }

  function setPaused(roomCode, paused) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (claimWindowPending(room)) return { ok: false, error: 'claim-window' };

    if (paused) {
      if (room.status !== 'playing') return { ok: false, error: 'not-playing' };
      const autoRunning = room.drawMode === 'auto' && room.autoRunning === true;
      const nextDrawAt = Number(room.timer?.nextDrawAt);
      const remaining =
        autoRunning && Number.isFinite(nextDrawAt) && nextDrawAt > 0
          ? Math.max(1, nextDrawAt - now())
          : 0;

      publish(
        applyMerge(`rooms/${roomCode}`, {
          status: 'paused',
          pausedAt: now(),
          'timer/nextDrawAt': null,
          'timer/pausedRemainingMs': remaining,
        }),
      );
      return { ok: true, status: 'paused' };
    }

    if (room.status !== 'paused') return { ok: false, error: 'not-paused' };
    const autoRunning = room.drawMode === 'auto' && room.autoRunning === true;
    const remaining = Number(room.timer?.pausedRemainingMs);
    const seconds = clampIntervalSec(room.timer?.intervalSec);
    const resumeAt = autoRunning
      ? now() + (Number.isFinite(remaining) && remaining > 0 ? remaining : seconds * 1000)
      : null;
    const pausedAt = Number(room.pausedAt);
    const pausedFor = Number.isFinite(pausedAt) ? Math.max(0, now() - pausedAt) : 0;

    publish(
      applyMerge(`rooms/${roomCode}`, {
        status: 'playing',
        pausedAt: null,
        pausedTotalMs: Math.max(0, Number(room.pausedTotalMs) || 0) + pausedFor,
        'timer/nextDrawAt': resumeAt,
        'timer/pausedRemainingMs': 0,
      }),
    );
    return { ok: true, status: 'playing' };
  }



  function setRoomAnnouncer(roomCode, announcer) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    const safe = announcer && typeof announcer === 'object' ? announcer : {};
    publish(applyMerge(`rooms/${roomCode}`, {
      announcer: {
        voiceURI: typeof safe.voiceURI === 'string' ? safe.voiceURI : '',
        voiceName: typeof safe.voiceName === 'string' ? safe.voiceName : '',
        lang: typeof safe.lang === 'string' ? safe.lang : '',
        rate: Math.min(1.4, Math.max(0.6, Number(safe.rate) || 0.9)),
      },
    }));
    return { ok: true };
  }
  function setIntervalSetting(roomCode, intervalSec) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };

    const seconds = clampIntervalSec(intervalSec);
    const autoRunning = room.drawMode === 'auto' && room.autoRunning === true;
    const updates = {
      'timer/intervalSec': seconds,
    };

    if (room.status === 'playing' && autoRunning) {
      // Keep the cadence anchored to the last actual draw. If the new interval
      // has already elapsed, schedule the next draw immediately (within 1s).
      const lastDrawAt = Number(room.timer?.lastDrawAt);
      const anchor =
        Number.isFinite(lastDrawAt) && lastDrawAt > 0 ? lastDrawAt : now();
      updates['timer/nextDrawAt'] = Math.max(anchor + seconds * 1000, now());
    }
    if (room.status === 'paused' && autoRunning) {
      // A paused change takes effect on resume: the next countdown uses the new
      // full interval instead of the old remaining slice.
      updates['timer/pausedRemainingMs'] = seconds * 1000;
    }

    publish(applyMerge(`rooms/${roomCode}`, updates));
    return { ok: true, intervalSec: seconds };
  }

  function finalizeClaim(roomCode) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    // Legacy single-claim finalization is intentionally a no-op. Winners are
    // accepted by claimRound/claimRequests and finalized by closeClaimWindow.
    return { ok: true, noop: true };
  }

  function rejectClaim(roomCode) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    // Legacy single-claim rejection is intentionally a no-op. Invalid claims
    // are rejected before they enter the accepted roundWinners map.
    return { ok: true, noop: true };
  }

  function clearClaim(roomCode) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    // Legacy single-claim cleanup is intentionally a no-op.
    return { ok: true, noop: true };
  }

  function closeClaimWindow(roomCode) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    const win = room.claimWindow;
    if (!isPlainObject(win) || win.status === 'closed') {
      return { ok: false, error: 'no-window' };
    }
    const round = Number(win.round ?? room.round);
    const winners = winnerSummary(room, round);
    const need = Math.min(requiredWinners(room), Math.max(1, activePlayerEntries(room).length));
    const enough = winners.length >= need;
    const allEligibleWon = winners.length >= activePlayerEntries(room).length;
    const finished = enough && isGameComplete({ mode: room.mode, round });
    const timestamp = now();
    clearClaimWindowTimer(roomCode);

    const updates = {
      claimWindow: null,
      claim: null,
      status: enough ? (finished ? 'finished' : 'roundOver') : 'playing',
      autoRunning: false,
      finishedAt: enough && finished ? timestamp : (room.finishedAt ?? null),
      pausedAt: null,
      'timer/nextDrawAt': null,
      'timer/pausedRemainingMs': 0,
      ...lateClaimUpdates(room, round, timestamp),
    };

    if (!enough) {
      const autoRunning = win.wasAutoRunning === true && room.drawMode === 'auto';
      updates.autoRunning = autoRunning;
      if (autoRunning) {
        const seconds = clampIntervalSec(room.timer?.intervalSec);
        updates['timer/lastDrawAt'] = timestamp;
        updates['timer/nextDrawAt'] = timestamp + seconds * 1000;
        updates['timer/pausedRemainingMs'] = 0;
      }
      // Keep roundWinners on the room so accepted winners remain visible.
      if (allEligibleWon && !finished) {
        updates.status = 'roundOver';
        updates.autoRunning = false;
      }
    }

    publish(applyMerge(`rooms/${roomCode}`, updates));
    return {
      ok: true,
      finalized: enough || (allEligibleWon && !finished),
      winners,
      required: need,
      status: updates.status,
    };
  }

  function registerHost(roomCode, token) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return;

    hostTokens.set(roomCode, token);
    clearCleanup(roomCode);

    if (readRaw(`activeRooms/${roomCode}`) !== true) {
      publish(applySet(`activeRooms/${roomCode}`, true));
    }

    publish(
      applyMerge(`rooms/${roomCode}`, {
        hostDisconnectedAt: null,
        hostLastSeenAt: now(),
      }),
    );
  }

  function heartbeatHost(roomCode, hostId = null) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (hostId && room.hostId && room.hostId !== hostId) {
      return { ok: false, error: 'host' };
    }

    clearCleanup(roomCode);
    const changed = applyMerge(`rooms/${roomCode}`, {
      hostDisconnectedAt: null,
      hostLastSeenAt: now(),
    });
    if (readRaw(`activeRooms/${roomCode}`) !== true) {
      changed.push(...applySet(`activeRooms/${roomCode}`, true));
    }
    publish(changed);
    return { ok: true };
  }

  function unregisterHost(roomCode, token) {
    if (hostTokens.get(roomCode) !== token) return;
    hostTokens.delete(roomCode);

    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return;

    publish(applyMerge(`rooms/${roomCode}`, { hostDisconnectedAt: now() }));
    scheduleCleanup(roomCode);
  }

  function closeRoom(roomCode, hostId = null) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return removeRoomAndIndex(roomCode);
    if (hostId && room.hostId && room.hostId !== hostId) {
      return { ok: false, error: 'host' };
    }
    return removeRoomAndIndex(roomCode);
  }

  function cleanupAbandonedRoom(roomCode) {
    const room = readRaw(`rooms/${roomCode}`);
    if (!room) return { ok: false, error: 'missing' };
    if (!isRoomStale(room, now(), hostGraceMs)) {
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

    return closeRoom(roomCode);
  }

  return {
    read,
    write,
    merge,
    remove,
    subscribe,
    createRoom,
    joinRoom,
    joinWaitlist,
    leaveWaitlist,
    removePlayer,
    rerollPlayerCard,
    setRoomAnnouncer,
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
    closeClaimWindow,
    registerHost,
    heartbeatHost,
    unregisterHost,
    closeRoom,
    cleanupAbandonedRoom,
    sweepStaleRooms,
    hostGraceMs,
  };
}

function numberLetter(number) {
  return 'BINGO'[Math.floor((number - 1) / 15)] ?? '';
}
