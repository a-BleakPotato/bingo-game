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

const backendPromises = new Map();

export function getBackendName() {
  return backendName;
}

/**
 * Game code passes 'player' from player.html so Firebase uses a separate named
 * app (and therefore a separate anonymous Auth identity) from the host. Local
 * mode ignores the role.
 */
export function getBackend(role = 'host') {
  const key = backendName === 'firebase' ? role : 'local';
  if (!backendPromises.has(key)) {
    backendPromises.set(
      key,
      backendName === 'firebase'
        ? import('./firebase.js').then((module) => module.createFirebaseBackend(role))
        : import('./local.js').then((module) => module.createLocalBackend()),
    );
  }
  return backendPromises.get(key);
}
