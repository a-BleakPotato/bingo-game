/**
 * Tiny audio manager for player page.
 * - Sounds = speech announcer (handled elsewhere) mute state.
 * - Music = reserved for future; no music is played.
 *
 * Both default to muted because players usually sit close to the host, so the
 * host's announcer is already audible. Players can opt in from Settings.
 */
export const SOUNDS_MUTED_KEY = 'bingoNight.soundsMuted';
export const MUSIC_MUTED_KEY = 'bingoNight.musicMuted';

function readBool(key, defaultValue = false) {
  try {
    const v = localStorage.getItem(key);
    if (v == null) return defaultValue;
    return v === '1' || v === 'true';
  } catch {
    return defaultValue;
  }
}
function writeBool(key, value) {
  try { localStorage.setItem(key, value ? '1' : '0'); } catch {}
}

export function createAudioManager() {
  let soundsMuted = readBool(SOUNDS_MUTED_KEY, true);
  let musicMuted = readBool(MUSIC_MUTED_KEY, true);
  const listeners = new Set();
  const emit = () => { for (const fn of listeners) { try { fn(getState()); } catch {} } };
  function getState() { return { soundsMuted, musicMuted }; }
  return {
    getState,
    isSoundsMuted() { return soundsMuted; },
    isMusicMuted() { return musicMuted; },
    setSoundsMuted(muted) {
      soundsMuted = Boolean(muted);
      writeBool(SOUNDS_MUTED_KEY, soundsMuted);
      if (soundsMuted) {
        try { window.speechSynthesis?.cancel?.(); } catch {}
      }
      emit();
      return soundsMuted;
    },
    setMusicMuted(muted) {
      musicMuted = Boolean(muted);
      writeBool(MUSIC_MUTED_KEY, musicMuted);
      // No-op music stub: reserved for future playback.
      emit();
      return musicMuted;
    },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
