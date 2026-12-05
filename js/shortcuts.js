/**
 * Host-screen keyboard shortcuts.
 *
 * The decision function is deliberately pure: it only reads properties off the
 * event and the supplied state snapshot. That keeps it easy to unit test and
 * makes the host's key handling and button handling agree on the same rules.
 */

export const SHORTCUT_ACTIONS = Object.freeze({
  DRAW: 'draw',
  AUTO_START: 'auto-start',
  PAUSE: 'pause',
});

const SPACE_KEYS = new Set([' ', 'spacebar']);
const PAUSE_KEYS = new Set(['p']);

/** True when an event target is a form field or editable region. */
export function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.isContentEditable === true) return true;

  const tag = String(target.tagName ?? '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'option';
}

function readKey(event) {
  const key = typeof event.key === 'string' ? event.key.toLowerCase() : '';
  if (SPACE_KEYS.has(key)) return 'space';
  if (PAUSE_KEYS.has(key)) return 'pause';
  if (event.code === 'Space') return 'space';
  if (event.code === 'KeyP') return 'pause';
  return null;
}

/**
 * Decide what a host keypress should do.
 *
 * @param {KeyboardEvent|object} event
 * @param {object} state
 * @param {string} state.status - lobby | playing | paused | roundOver | finished
 * @param {"manual"|"auto"} [state.drawMode]
 * @param {boolean} [state.autoRunning]
 * @param {boolean} [state.manualDrawEnabled]
 * @param {boolean} [state.autoStartEnabled]
 * @param {boolean} [state.pauseEnabled]
 * @param {boolean} [state.overlayOpen]
 * @returns {"draw"|"auto-start"|"pause"|null}
 */
export function shouldHandleShortcut(event, state = {}) {
  if (!event) return null;
  if (event.repeat) return null;
  if (event.ctrlKey || event.altKey || event.metaKey) return null;
  if (state.overlayOpen) return null;
  if (isEditableTarget(event.target)) return null;

  const key = readKey(event);
  if (!key) return null;

  const status = state.status;
  if (key === 'pause') {
    if (status !== 'playing' && status !== 'paused') return null;
    return state.pauseEnabled ? SHORTCUT_ACTIONS.PAUSE : null;
  }

  if (status !== 'playing') return null;

  const drawMode = state.drawMode === 'manual' ? 'manual' : 'auto';
  if (drawMode === 'manual') {
    return state.manualDrawEnabled ? SHORTCUT_ACTIONS.DRAW : null;
  }

  if (state.autoRunning) return null;
  return state.autoStartEnabled ? SHORTCUT_ACTIONS.AUTO_START : null;
}
