/**
 * Shared capacity, timing, and copy limits.
 *
 * Imported by the browser app, the local WebSocket server, and the tests so
 * there is exactly one source of truth for these numbers.
 */

/** Maximum number of rooms that may exist at the same time. */
export const MAX_ROOMS = 5;

/** Maximum number of players in a single room. */
export const MAX_PLAYERS = 50;


/** Auto-draw interval bounds, in whole seconds. */
export const MIN_INTERVAL_SEC = 5;
export const MAX_INTERVAL_SEC = 10;
export const DEFAULT_INTERVAL_SEC = 8;

/**
 * Clamp any host/backend supplied interval to the supported range. Both the
 * browser and the authoritative backend call this so a stale client cannot
 * push a value outside 5–10 seconds into the room.
 */
export function clampIntervalSec(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return DEFAULT_INTERVAL_SEC;
  return Math.min(MAX_INTERVAL_SEC, Math.max(MIN_INTERVAL_SEC, Math.round(seconds)));
}

/**
 * How long an abandoned host keeps their room before it is deleted.
 * Set this to 0 to delete rooms as soon as the host is known to be gone.
 */
export const HOST_GRACE_MS = 45_000;

function readEnvMs(name, fallback, min = 0) {
  const raw = typeof import.meta !== 'undefined' ? import.meta.env?.[name] : undefined;
  if (raw == null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.round(value));
}

/** Inactivity prompt/remove (player page only). */
export const INACTIVITY_PROMPT_MS = readEnvMs('VITE_INACTIVITY_PROMPT_MS', 180_000, 1_000);
export const INACTIVITY_REMOVE_MS = readEnvMs('VITE_INACTIVITY_REMOVE_MS', 60_000, 1_000);

/** Presence / ghost cleanup. */
export const PLAYER_GHOST_GRACE_MS = readEnvMs('VITE_PLAYER_GHOST_GRACE_MS', 120_000, 1_000);
export const PLAYER_STALE_MS = readEnvMs('VITE_PLAYER_STALE_MS', 300_000, 1_000);
export const PRESENCE_HEARTBEAT_MS = readEnvMs('VITE_PRESENCE_HEARTBEAT_MS', 30_000, 1_000);
export const SWEEP_INTERVAL_MS = readEnvMs('VITE_SWEEP_INTERVAL_MS', 15_000, 1_000);
export const IDLE_STATUS_MS = 60_000;

/** Exact message shown when every room slot is taken. */
export const ROOMS_FULL_MESSAGE = `All ${MAX_ROOMS} rooms are in use. Try again when a host closes their room.`;

/**
 * A room is stale when either:
 *   - the host has been disconnected for at least HOST_GRACE_MS, or
 *   - no host heartbeat has arrived for 2 × HOST_GRACE_MS.
 *
 * A zero grace period disables the heartbeat branch (disconnects are immediate)
 * so the setting stays easy to use in local testing.
 */
export function isRoomStale(room, now, graceMs = HOST_GRACE_MS) {
  if (!room) return false;

  const grace = Math.max(0, Number(graceMs) || 0);
  const disconnectedAt = Number(room.hostDisconnectedAt);
  if (
    room.hostDisconnectedAt !== null &&
    room.hostDisconnectedAt !== undefined &&
    Number.isFinite(disconnectedAt) &&
    now - disconnectedAt >= grace
  ) {
    return true;
  }

  if (grace <= 0) return false;

  const heartbeatAt = Number(room.hostLastSeenAt);
  if (Number.isFinite(heartbeatAt) && now - heartbeatAt > grace * 2) {
    return true;
  }

  return false;
}
