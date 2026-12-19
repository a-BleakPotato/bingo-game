/**
 * Firebase-only configuration.
 *
 * Imported by js/backend/firebase.js, which is itself loaded with a dynamic
 * import. The default local backend never reads or downloads this file.
 *
 * Production project: bingo-night-52aaf
 *
 * The project defaults below match bingo-night-52aaf. During a Vite build,
 * matching VITE_FIREBASE_* environment variables override them, so a local
 * `.env` or Vercel environment can supply the web-app keys without editing
 * this file. Fill in the three remaining placeholders when no env provides
 * them. `USE_EMULATOR` is false for the deployed app; set it to true only
 * while running the local Realtime Database emulator.
 */
import { getApps, initializeApp } from 'firebase/app';
import { getDatabase } from 'firebase/database';

export const USE_EMULATOR = false;
export const EMULATOR_PORT = 9000;

const env = import.meta.env ?? {};
const pick = (name, fallback) => {
  const value = env[name];
  return typeof value === 'string' && value.trim() ? value : fallback;
};

export const firebaseConfig = {
  apiKey: pick('VITE_FIREBASE_API_KEY', 'REPLACE_WITH_FIREBASE_WEB_API_KEY'),
  authDomain: pick('VITE_FIREBASE_AUTH_DOMAIN', 'bingo-night-52aaf.firebaseapp.com'),
  databaseURL: pick(
    'VITE_FIREBASE_DATABASE_URL',
    'https://bingo-night-52aaf-default-rtdb.asia-southeast1.firebasedatabase.app',
  ),
  projectId: pick('VITE_FIREBASE_PROJECT_ID', 'bingo-night-52aaf'),
  storageBucket: pick('VITE_FIREBASE_STORAGE_BUCKET', 'bingo-night-52aaf.firebasestorage.app'),
  messagingSenderId: pick('VITE_FIREBASE_MESSAGING_SENDER_ID', 'REPLACE_WITH_MESSAGING_SENDER_ID'),
  appId: pick('VITE_FIREBASE_APP_ID', 'REPLACE_WITH_FIREBASE_APP_ID'),
  measurementId: pick('VITE_FIREBASE_MEASUREMENT_ID', undefined),
};

export const app =
  getApps().find((item) => item.name === '[DEFAULT]') ?? initializeApp(firebaseConfig);
export const db = getDatabase(app);

// The player page uses a separate named Firebase app. Auth state is namespaced
// by app name, so host and player tabs in the same browser no longer share one
// anonymous uid. Without this, a player leaving deletes the shared account and
// invalidates the host (RTDB permission_denied on every room write).
const PLAYER_APP_NAME = 'player';
export const playerApp =
  getApps().find((item) => item.name === PLAYER_APP_NAME) ??
  initializeApp(firebaseConfig, PLAYER_APP_NAME);
export const playerDb = getDatabase(playerApp);
