/**
 * Audio helpers for player/host pages.
 * - Sounds = speech announcer mute state (player page).
 * - Music = background music (looped). Browsers require a user gesture before
 *   audio can play, so playback is "armed" and started on unlock/gesture.
 *
 * Player defaults: sounds muted, music muted (players are usually near host).
 * Host defaults: music enabled at 40% volume (host controls the room vibe).
 */
export const SOUNDS_MUTED_KEY = 'bingoNight.soundsMuted';
export const MUSIC_MUTED_KEY = 'bingoNight.musicMuted';
export const HOST_MUSIC_ENABLED_KEY = 'bingoNight.host.musicEnabled';
export const HOST_MUSIC_VOLUME_KEY = 'bingoNight.host.musicVolume';
export const BGM_SRC = '/audio/bgm/elevator-music.mp3';
export const DEFAULT_HOST_MUSIC_VOLUME = 0.4;
export const DEFAULT_PLAYER_MUSIC_VOLUME = 0.2;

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
function readNumber(key, defaultValue) {
  try {
    const v = localStorage.getItem(key);
    if (v == null || v === '') return defaultValue;
    const n = Number(v);
    return Number.isFinite(n) ? n : defaultValue;
  } catch {
    return defaultValue;
  }
}
function writeNumber(key, value) {
  try { localStorage.setItem(key, String(value)); } catch {}
}
function clamp01(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v));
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
      emit();
      return musicMuted;
    },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

function safePlay(audio) {
  if (!audio) return;
  try {
    const p = audio.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    // Autoplay blocked or unsupported; a later unlock/gesture can retry.
  }
}

function safePause(audio) {
  if (!audio) return;
  try { audio.pause(); } catch {}
}

/**
 * Background music controller.
 * role: 'host' | 'player'
 * - host: enabled + volume persisted, exposes anchor for room sync.
 * - player: enabled persisted (musicMuted key, default muted/off), fixed low volume,
 *           can sync to host anchor.
 */
export function createBgmController({ role = 'player' } = {}) {
  const isHost = role === 'host';
  let enabled = isHost
    ? readBool(HOST_MUSIC_ENABLED_KEY, true)
    : !readBool(MUSIC_MUTED_KEY, true);
  let volume = isHost
    ? clamp01(readNumber(HOST_MUSIC_VOLUME_KEY, DEFAULT_HOST_MUSIC_VOLUME))
    : DEFAULT_PLAYER_MUSIC_VOLUME;
  let audio = null;
  let unlocked = false;
  let pendingSync = null; // { positionSec, updatedAt, enabled } for player
  const listeners = new Set();

  function getState() {
    return {
      enabled,
      volume,
      unlocked,
      ready: Boolean(audio),
      playing: Boolean(audio && !audio.paused),
      currentTime: audio?.currentTime ?? 0,
      duration: Number.isFinite(audio?.duration) ? audio.duration : 0,
    };
  }
  function emit() {
    const snapshot = getState();
    for (const fn of listeners) { try { fn(snapshot); } catch {} }
  }

  function ensureAudio() {
    if (audio || typeof Audio === 'undefined') return audio;
    audio = new Audio(BGM_SRC);
    audio.loop = true;
    audio.preload = 'auto';
    audio.volume = volume;
    audio.addEventListener('play', emit);
    audio.addEventListener('pause', emit);
    audio.addEventListener('volumechange', emit);
    audio.addEventListener('loadedmetadata', () => {
      // If we were waiting to sync until metadata (duration) was known, apply it.
      if (pendingSync) applySync(pendingSync);
      emit();
    });
    return audio;
  }

  function desiredPosition(positionSec, updatedAt, serverNowMs) {
    const base = Number(positionSec);
    if (!Number.isFinite(base) || base < 0) return 0;
    const now = Number(serverNowMs);
    const at = Number(updatedAt);
    const elapsedSec = Number.isFinite(now) && Number.isFinite(at) ? Math.max(0, (now - at) / 1000) : 0;
    let target = base + elapsedSec;
    const dur = audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    if (dur > 0) target = ((target % dur) + dur) % dur;
    return target;
  }

  function applySync(anchor) {
    if (!anchor || typeof anchor !== 'object') return;
    pendingSync = anchor;
    const a = ensureAudio();
    if (!a) return;
    const hostEnabled = anchor.enabled !== false;
    if (!hostEnabled) {
      safePause(a);
      emit();
      return;
    }
    // Only the player follows host anchors; host is the authority.
    if (isHost) return;
    if (!enabled) return;
    const target = desiredPosition(anchor.positionSec, anchor.updatedAt, anchor.serverNowMs);
    const dur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : 0;
    // Seek if we don't know duration yet (wait for metadata) or if drift is noticeable.
    if (dur <= 0) {
      // metadata not ready; set initial time best-effort and retry on loadedmetadata
      try { if (Number.isFinite(target)) a.currentTime = target; } catch {}
      return;
    }
    const drift = Math.abs((a.currentTime || 0) - target);
    // Avoid tiny seeks that cause audible glitches; re-sync on larger drift or when paused.
    if (a.paused || drift > 1.5) {
      try { a.currentTime = target; } catch {}
    }
    if (unlocked) safePlay(a);
    emit();
  }

  function syncTo(anchor, serverNowMs) {
    if (!anchor || typeof anchor !== 'object') {
      pendingSync = null;
      return;
    }
    applySync({
      enabled: anchor.enabled !== false,
      positionSec: Number(anchor.positionSec) || 0,
      updatedAt: Number(anchor.updatedAt) || 0,
      serverNowMs,
    });
  }

  function getAnchor(serverNowMs) {
    const a = ensureAudio();
    return {
      enabled: Boolean(enabled),
      positionSec: Number(a?.currentTime) || 0,
      updatedAt: Number(serverNowMs) || Date.now(),
    };
  }

  function applyPlayback() {
    const a = ensureAudio();
    if (!a) return;
    a.volume = clamp01(volume);
    if (enabled && unlocked) {
      // If player has a pending host sync, apply before playing.
      if (!isHost && pendingSync) applySync(pendingSync);
      safePlay(a);
    } else {
      safePause(a);
    }
    emit();
  }

  function unlock() {
    ensureAudio();
    if (unlocked) {
      applyPlayback();
      return;
    }
    unlocked = true;
    applyPlayback();
  }

  function setEnabled(next) {
    enabled = Boolean(next);
    if (isHost) writeBool(HOST_MUSIC_ENABLED_KEY, enabled);
    else writeBool(MUSIC_MUTED_KEY, !enabled); // player stores "muted"
    applyPlayback();
    emit();
    return enabled;
  }

  function setVolume(next) {
    volume = clamp01(next);
    if (isHost) writeNumber(HOST_MUSIC_VOLUME_KEY, volume);
    if (audio) audio.volume = volume;
    emit();
    return volume;
  }

  function setVolumePercent(percent) {
    const n = Number(percent);
    return setVolume(Number.isFinite(n) ? n / 100 : volume);
  }

  return {
    getState,
    isEnabled: () => enabled,
    getVolume: () => volume,
    unlock,
    play: () => { unlocked = true; applyPlayback(); },
    pause: () => { if (audio) safePause(audio); emit(); },
    setEnabled,
    toggle: () => setEnabled(!enabled),
    setVolume,
    setVolumePercent,
    syncTo,
    getAnchor,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
