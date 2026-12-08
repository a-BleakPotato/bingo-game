import {
  INACTIVITY_PROMPT_MS,
  INACTIVITY_REMOVE_MS,
  PLAYER_GHOST_GRACE_MS,
  PLAYER_STALE_MS,
} from './limits.js';

export const IDLE_STATUS_MS = 60_000;

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function presenceTimestamps(entry = {}) {
  return {
    connected: entry?.connected === true,
    disconnectedAt: num(entry?.disconnectedAt),
    lastSeenAt: num(entry?.lastSeenAt),
    lastActiveAt: num(entry?.lastActiveAt),
  };
}

export function isPlayerIdle(entry, now = Date.now(), idleMs = IDLE_STATUS_MS) {
  const { lastActiveAt, lastSeenAt } = presenceTimestamps(entry);
  const anchor = lastActiveAt ?? lastSeenAt;
  if (anchor == null) return false;
  return now - anchor >= idleMs;
}

export function getPresenceStatus(entry, { now = Date.now(), hostResumedAt = 0, idleMs = IDLE_STATUS_MS } = {}) {
  const ts = presenceTimestamps(entry);
  const anchorDisconnected = Math.max(ts.disconnectedAt ?? 0, Number(hostResumedAt) || 0);
  if (ts.connected === false) {
    const deadline = anchorDisconnected ? anchorDisconnected + PLAYER_GHOST_GRACE_MS : null;
    return {
      state: 'offline',
      ...ts,
      deadline,
      removingInMs: deadline == null ? null : Math.max(0, deadline - now),
    };
  }
  const idle = isPlayerIdle(entry, now, idleMs);
  return {
    state: idle ? 'idle' : 'active',
    ...ts,
    deadline: null,
    removingInMs: null,
  };
}

export function ghostReasonForEntry(entry, { now = Date.now(), hostResumedAt = 0, claimHolderId = null, playerId = null } = {}) {
  if (playerId && claimHolderId && playerId === claimHolderId) return null;
  const ts = presenceTimestamps(entry);
  const anchorDisconnected = Math.max(ts.disconnectedAt ?? 0, Number(hostResumedAt) || 0);

  // 1) Disconnected too long.
  if (ts.connected === false) {
    if (anchorDisconnected && now - anchorDisconnected > PLAYER_GHOST_GRACE_MS) {
      return { reason: 'ghost', rule: 'disconnected', disconnectedAt: ts.disconnectedAt, lastSeenAt: ts.lastSeenAt };
    }
    return null;
  }

  // 2) Stale heartbeat (even if no disconnect recorded).
  if (ts.lastSeenAt != null && now - ts.lastSeenAt > PLAYER_STALE_MS) {
    return { reason: 'ghost', rule: 'stale-heartbeat', disconnectedAt: ts.disconnectedAt, lastSeenAt: ts.lastSeenAt };
  }

  // 3) Idle backstop (client modal should have handled it).
  const idleBackstopMs = INACTIVITY_PROMPT_MS + INACTIVITY_REMOVE_MS + 60_000;
  if (ts.lastActiveAt != null && now - ts.lastActiveAt > idleBackstopMs) {
    return { reason: 'ghost', rule: 'idle-backstop', disconnectedAt: ts.disconnectedAt, lastSeenAt: ts.lastSeenAt, lastActiveAt: ts.lastActiveAt };
  }

  return null;
}

/**
 * Pure decision: returns ghost candidates. Caller performs atomic/race-guarded removal.
 */
export function findGhostPlayers(players = {}, waitlist = {}, opts = {}) {
  const out = [];
  for (const [playerId, entry] of Object.entries(players ?? {})) {
    if (!entry || typeof entry !== 'object') continue;
    const ghost = ghostReasonForEntry(entry, { ...opts, playerId });
    if (ghost) out.push({ playerId, source: 'players', ...ghost });
  }
  for (const [playerId, entry] of Object.entries(waitlist ?? {})) {
    if (!entry || typeof entry !== 'object') continue;
    const ghost = ghostReasonForEntry(entry, { ...opts, playerId });
    if (ghost) out.push({ playerId, source: 'waitlist', ...ghost });
  }
  return out;
}

export function shouldPauseSweep(room, { hostDisconnected = false } = {}) {
  if (hostDisconnected) return true;
  if (!room || typeof room !== 'object') return true;
  // Pause while winner overlay is up in a finished game.
  if (room.status === 'finished') return true;
  return false;
}

export function formatCountdownMs(ms) {
  const total = Math.max(0, Math.ceil(Number(ms) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
