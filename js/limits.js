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

/**
 * How long an abandoned host keeps their room before it is deleted.
 * Set this to 0 to delete rooms as soon as the host is known to be gone.
 */
export const HOST_GRACE_MS = 45_000;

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
