/**
 * Backend selector.
 *
 * Game code imports this module only. The concrete backend is loaded lazily so
 * the default local mode never evaluates the Firebase module or its config.
 *
 *   VITE_BACKEND=local     (default) WebSocket server in server/index.js
 *   VITE_BACKEND=firebase  Firebase Realtime Database (emulator or production)
 */
const requested = String(import.meta.env?.VITE_BACKEND ?? 'local').toLowerCase();
const backendName = requested === 'firebase' ? 'firebase' : 'local';

let backendPromise = null;

export function getBackendName() {
  return backendName;
}

export function getBackend() {
  if (!backendPromise) {
    backendPromise =
      backendName === 'firebase'
        ? import('./firebase.js').then((module) => module.createFirebaseBackend())
        : import('./local.js').then((module) => module.createLocalBackend());
  }
  return backendPromise;
}
