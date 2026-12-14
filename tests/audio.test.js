import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createAudioManager,
  MUSIC_MUTED_KEY,
  SOUNDS_MUTED_KEY,
} from '../js/audio.js';

function useStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
  return store;
}

test('player sounds and music start muted by default', () => {
  useStorage();
  const audio = createAudioManager();
  assert.equal(audio.isSoundsMuted(), true);
  assert.equal(audio.isMusicMuted(), true);
});

test('saved mute preferences override the default', () => {
  useStorage({ [SOUNDS_MUTED_KEY]: '0', [MUSIC_MUTED_KEY]: '0' });
  const audio = createAudioManager();
  assert.equal(audio.isSoundsMuted(), false);
  assert.equal(audio.isMusicMuted(), false);
});

test('toggling mute persists for the next visit', () => {
  const store = useStorage();
  const audio = createAudioManager();

  audio.setSoundsMuted(false);
  assert.equal(audio.isSoundsMuted(), false);
  assert.equal(store.get(SOUNDS_MUTED_KEY), '0');

  audio.setMusicMuted(false);
  assert.equal(audio.isMusicMuted(), false);
  assert.equal(store.get(MUSIC_MUTED_KEY), '0');

  audio.setSoundsMuted(true);
  assert.equal(audio.isSoundsMuted(), true);
  assert.equal(store.get(SOUNDS_MUTED_KEY), '1');
});
