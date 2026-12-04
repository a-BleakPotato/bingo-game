/**
 * Firebase-only configuration.
 *
 * This file is imported by js/backend/firebase.js, which is itself loaded with a
 * dynamic import. The default local backend never reads or downloads it.
 *
 * PHASE 2 / REAL FIREBASE PROJECT
 * -------------------------------
 * To run against Firebase:
 *   1. Set VITE_BACKEND=firebase when starting Vite.
 *   2. Set USE_EMULATOR to false for a real project.
 *   3. Replace the demo values below with your Firebase Console web config.
 *   4. Replace database.rules.json with authenticated, room-scoped rules.
 */
export const USE_EMULATOR = true;

export const firebaseConfig = {
  apiKey: 'demo-api-key',
  authDomain: 'demo-bingo.firebaseapp.com',
  databaseURL: 'https://demo-bingo-default-rtdb.firebaseio.com',
  projectId: 'demo-bingo',
  storageBucket: 'demo-bingo.appspot.com',
  messagingSenderId: '000000000000',
  appId: '1:000000000000:web:demo-bingo',
};

export const EMULATOR_PORT = 9000;
