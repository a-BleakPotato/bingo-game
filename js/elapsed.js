/**
 * Pure elapsed-time helpers.
 *
 * A room stores three timestamps so every client can derive the same elapsed
 * clock without trusting its own wall clock:
 *
 *   startedAt     when the first round began
 *   pausedAt      when the current pause started (null while running)
 *   pausedTotalMs total time spent paused before the current pause
 *   finishedAt    when the final winner was confirmed (null before that)
 *
 * Time spent in the lobby does not count. Classic rounds keep the same clock,
 * so DOUBLE and BLACKOUT continue from LINE rather than restarting.
 */

function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Milliseconds of counted play time for a room at the supplied server time. */
export function getElapsedMs(room, now) {
  if (!room) return 0;

  const startedAt = finiteNumber(room.startedAt);
  if (startedAt === null) return 0;

  const finishedAt = finiteNumber(room.finishedAt);
  const pausedAt = finiteNumber(room.pausedAt);
  const pausedTotalMs = Math.max(0, finiteNumber(room.pausedTotalMs) ?? 0);
  const end = finishedAt ?? pausedAt ?? finiteNumber(now) ?? startedAt;

  return Math.max(0, end - startedAt - pausedTotalMs);
}

/** Format milliseconds as m:ss, or h:mm:ss once the game passes an hour. */
export function formatElapsed(ms) {
  const totalSeconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const paddedSeconds = String(seconds).padStart(2, '0');

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${paddedSeconds}`;
  }
  return `${minutes}:${paddedSeconds}`;
}
