import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SHORTCUT_ACTIONS,
  isEditableTarget,
  shouldHandleShortcut,
} from '../js/shortcuts.js';

const playingManual = {
  status: 'playing',
  drawMode: 'manual',
  autoRunning: false,
  manualDrawEnabled: true,
  autoStartEnabled: false,
  pauseEnabled: true,
  overlayOpen: false,
};

function key(overrides = {}) {
  return {
    key: ' ',
    code: 'Space',
    repeat: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    target: null,
    ...overrides,
  };
}

test('manual Space draws when the Draw button is enabled', () => {
  assert.equal(shouldHandleShortcut(key(), playingManual), SHORTCUT_ACTIONS.DRAW);
});

test('manual Space is ignored when drawing is unavailable', () => {
  assert.equal(
    shouldHandleShortcut(key(), { ...playingManual, manualDrawEnabled: false }),
    null,
  );
  assert.equal(shouldHandleShortcut(key(), { ...playingManual, status: 'lobby' }), null);
  assert.equal(shouldHandleShortcut(key(), { ...playingManual, status: 'paused' }), null);
  assert.equal(shouldHandleShortcut(key(), { ...playingManual, status: 'roundOver' }), null);
  assert.equal(shouldHandleShortcut(key(), { ...playingManual, status: 'finished' }), null);
});

test('auto Space starts auto draw only while it is not running', () => {
  const auto = {
    ...playingManual,
    drawMode: 'auto',
    manualDrawEnabled: false,
    autoStartEnabled: true,
  };

  assert.equal(shouldHandleShortcut(key(), auto), SHORTCUT_ACTIONS.AUTO_START);
  assert.equal(
    shouldHandleShortcut(key(), { ...auto, autoRunning: true }),
    null,
  );
  assert.equal(
    shouldHandleShortcut(key(), { ...auto, autoStartEnabled: false }),
    null,
  );
});

test('P pauses and resumes only while the pause button is enabled', () => {
  const pause = key({ key: 'p', code: 'KeyP' });
  assert.equal(shouldHandleShortcut(pause, playingManual), SHORTCUT_ACTIONS.PAUSE);
  assert.equal(
    shouldHandleShortcut(pause, { ...playingManual, status: 'paused' }),
    SHORTCUT_ACTIONS.PAUSE,
  );
  assert.equal(shouldHandleShortcut(pause, { ...playingManual, status: 'lobby' }), null);
  assert.equal(shouldHandleShortcut(pause, { ...playingManual, status: 'roundOver' }), null);
  assert.equal(shouldHandleShortcut(pause, { ...playingManual, status: 'finished' }), null);
  assert.equal(shouldHandleShortcut(pause, { ...playingManual, pauseEnabled: false }), null);
});

test('uppercase P and code-only events are recognised', () => {
  assert.equal(
    shouldHandleShortcut(key({ key: 'P', code: 'KeyP' }), playingManual),
    SHORTCUT_ACTIONS.PAUSE,
  );
  assert.equal(
    shouldHandleShortcut(key({ key: 'Unidentified', code: 'KeyP' }), playingManual),
    SHORTCUT_ACTIONS.PAUSE,
  );
  assert.equal(
    shouldHandleShortcut(key({ key: 'Unidentified', code: 'Space' }), playingManual),
    SHORTCUT_ACTIONS.DRAW,
  );
});

test('an open overlay blocks every shortcut', () => {
  const overlay = { ...playingManual, overlayOpen: true };
  assert.equal(shouldHandleShortcut(key(), overlay), null);
  assert.equal(shouldHandleShortcut(key({ key: 'p', code: 'KeyP' }), overlay), null);
});

test('form controls, editable regions, repeats, and modifiers are ignored', () => {
  for (const target of [
    { tagName: 'INPUT' },
    { tagName: 'TEXTAREA' },
    { tagName: 'SELECT' },
    { tagName: 'OPTION' },
    { tagName: 'DIV', isContentEditable: true },
  ]) {
    assert.equal(isEditableTarget(target), true);
    assert.equal(shouldHandleShortcut(key({ target }), playingManual), null);
  }

  assert.equal(isEditableTarget({ tagName: 'BUTTON' }), false);
  assert.equal(shouldHandleShortcut(key({ repeat: true }), playingManual), null);
  assert.equal(shouldHandleShortcut(key({ ctrlKey: true }), playingManual), null);
  assert.equal(shouldHandleShortcut(key({ altKey: true }), playingManual), null);
  assert.equal(shouldHandleShortcut(key({ metaKey: true }), playingManual), null);
});

test('unrelated keys and missing events do nothing', () => {
  assert.equal(
    shouldHandleShortcut(key({ key: 'x', code: 'KeyX' }), playingManual),
    null,
  );
  assert.equal(shouldHandleShortcut(null, playingManual), null);
});
