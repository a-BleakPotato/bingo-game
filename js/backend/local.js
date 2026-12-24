import { getClaimKey } from './claim-key.js';

const SERVER_PORT = 3001;
const RECONNECT_MS = 1500;
const REQUEST_TIMEOUT_MS = 12_000;

function makeError(message) {
  return new Error(message || 'The local game server rejected the request.');
}

/**
 * WebSocket client for the local Node server. The rest of the app only sees the
 * backend interface, so it never touches WebSocket APIs directly.
 */
export function createLocalBackend() {
  const pageProtocol = window.location.protocol === 'https:' ? 'https:' : 'http:';
  const protocol = pageProtocol === 'https:' ? 'wss:' : 'ws:';
  const hostname = window.location.hostname || 'localhost';
  const url = `${protocol}//${hostname}:${SERVER_PORT}`;

  let socket = null;
  let connected = false;
  let reconnectTimer = null;
  let openWaiters = [];
  let requestCounter = 0;
  const pending = new Map();
  const subscriptions = new Map();
  const statusListeners = new Set();
  let subscriptionCounter = 0;
    let clockOffset = 0;
  let hostPresenceRoom = null;

  function emitStatus() {
    for (const listener of statusListeners) {
      try {
        listener(connected);
      } catch {
        // A UI listener must never break the connection.
      }
    }
  }

  function sendNow(message) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  function settleOpenWaiters(error) {
    const waiters = openWaiters;
    openWaiters = [];
    for (const waiter of waiters) {
      if (error) waiter.reject(error);
      else waiter.resolve();
    }
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, RECONNECT_MS);
  }

  function handleMessage(event) {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }

    if (message.type === 'result') {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      window.clearTimeout(entry.timer);
      if (message.ok) entry.resolve(message.value ?? null);
      else entry.reject(makeError(message.error));
      return;
    }

    if (message.type === 'value') {
      const subscription = subscriptions.get(message.subId);
      if (!subscription) return;
      subscription.lastValue = message.value ?? null;
      try {
        subscription.callback(subscription.lastValue);
      } catch {
        // Keep one bad render from killing the socket.
      }
    }
  }

  function connect() {
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      return;
    }

    if (reconnectTimer) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      scheduleReconnect();
      return;
    }

    socket = ws;

    ws.addEventListener('open', () => {
      if (socket !== ws) return;
      connected = true;
      emitStatus();
      settleOpenWaiters();

      // Re-subscribe every active path after a drop.
      for (const [subId, subscription] of subscriptions) {
        sendNow({ type: 'subscribe', subId, path: subscription.path });
      }
      if (hostPresenceRoom) {
        sendNow({ type: 'registerHostPresence', roomCode: hostPresenceRoom });
      }
      void syncClock();
    });

    ws.addEventListener('message', handleMessage);

    ws.addEventListener('close', () => {
      if (socket === ws) socket = null;
      connected = false;
      emitStatus();
      settleOpenWaiters(makeError('The local game server disconnected.'));

      for (const [id, entry] of pending) {
        window.clearTimeout(entry.timer);
        entry.reject(makeError('The local game server disconnected.'));
        pending.delete(id);
      }

      // A fresh connection immediately re-registers host presence, which is how
      // the server learns the host came back inside the 45-second grace window.
      scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      // The close handler owns reconnection.
    });
  }

  function waitForOpen(timeoutMs = REQUEST_TIMEOUT_MS) {
    if (connected && socket?.readyState === WebSocket.OPEN) return Promise.resolve();
    if (!socket || socket.readyState === WebSocket.CLOSED) connect();

    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        openWaiters = openWaiters.filter((waiter) => waiter.resolve !== wrappedResolve);
        reject(makeError('Could not reach the local game server. Is `npm run dev` running?'));
      }, timeoutMs);

      const wrappedResolve = () => {
        window.clearTimeout(timer);
        resolve();
      };

      openWaiters.push({
        resolve: wrappedResolve,
        reject: (error) => {
          window.clearTimeout(timer);
          reject(error);
        },
      });
    });
  }

  async function request(type, payload = {}) {
    await waitForOpen();
    return new Promise((resolve, reject) => {
      const id = ++requestCounter;
      const timer = window.setTimeout(() => {
        pending.delete(id);
        reject(makeError('The local game server did not respond in time.'));
      }, REQUEST_TIMEOUT_MS);

      pending.set(id, { resolve, reject, timer });

      if (!sendNow({ type, id, ...payload })) {
        pending.delete(id);
        window.clearTimeout(timer);
        reject(makeError('The local game server is not connected.'));
      }
    });
  }

  async function syncClock() {
    const sentAt = Date.now();
    try {
      const serverNow = await request('time');
      const receivedAt = Date.now();
      clockOffset = Number(serverNow) + Math.round((receivedAt - sentAt) / 2) - receivedAt;
    } catch {
      // Keep the previous offset. Countdowns still work with the local clock.
    }
  }

  async function serverTime() {
    if (!connected) {
      try {
        await waitForOpen(3000);
      } catch {
        return Date.now() + clockOffset;
      }
    }
    await syncClock();
    return Date.now() + clockOffset;
  }

  function subscribe(path, callback) {
    const subId = `sub-${++subscriptionCounter}`;
    subscriptions.set(subId, { path, callback, lastValue: null });
    if (connected) sendNow({ type: 'subscribe', subId, path });
    else connect();

    return () => {
      subscriptions.delete(subId);
      if (connected) sendNow({ type: 'unsubscribe', subId });
    };
  }

  function onStatus(callback) {
    statusListeners.add(callback);
    try {
      callback(connected);
    } catch {
      // Ignore a broken listener.
    }
    return () => statusListeners.delete(callback);
  }

  function registerHostPresence(roomCode) {
    if (connected) sendNow({ type: 'registerHostPresence', roomCode });
    else connect();
  }

  function heartbeatHost(roomCode, hostId = null) {
    if (connected) return request('heartbeatHost', { roomCode, hostId });
    return Promise.resolve({ ok: false, error: 'offline' });
  }

  /**
   * Ask the local server which of its addresses phones can reach. This is
   * independent of how the host page was opened, so localhost or a VPN address
   * in the browser never leaks into the QR code or join link.
   */
  async function getLanAddress() {
    const httpUrl = `${pageProtocol}//${hostname}:${SERVER_PORT}/lan-address`;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? window.setTimeout(() => controller.abort(), 3000) : null;
    try {
      const response = await fetch(httpUrl, controller ? { signal: controller.signal } : undefined);
      if (!response.ok) return null;
      const data = await response.json();
      const address = typeof data?.address === 'string' && data.address ? data.address : null;
      const addresses = Array.isArray(data?.addresses)
        ? data.addresses.filter((item) => typeof item === 'string' && item)
        : [];
      return { address, addresses };
    } catch {
      return null;
    } finally {
      if (timer) window.clearTimeout(timer);
    }
  }

  function claimKey(claim) {
    return getClaimKey(claim);
  }

  connect();

  return {
    name: 'local',
    userId: null,
    get: (path) => request('get', { path }),
    set: (path, value) => request('set', { path, value }),
    update: (path, value) => request('update', { path, value }),
    remove: (path) => request('remove', { path }),
    subscribe,
    serverTime,
    onStatus,
    registerHostPresence,
    heartbeatHost,
    getLanAddress,
      createRoom: (roomCode, hostId, room) =>
      request('createRoom', { roomCode, hostId, room }),
    joinRoom: (roomCode, playerId, name, card) =>
      request('joinRoom', { roomCode, playerId, name, card }),
    joinWaitlist: (roomCode, playerId, name) =>
      request('joinWaitlist', { roomCode, playerId, name }),
    leaveWaitlist: (roomCode, playerId) =>
      request('leaveWaitlist', { roomCode, playerId }),
    rerollPlayerCard: (roomCode, playerId) =>
      request('rerollPlayerCard', { roomCode, playerId }),
    removePlayer: async (roomCode, playerId, reason = 'host') => {
      // Prefer the server action (atomic + tombstone + claim guard). Fallback for
      // older local servers keeps behavior best-effort.
      try {
        return await request('removePlayer', { roomCode, playerId, reason });
      } catch {
        const room = await request('get', { path: `rooms/${roomCode}` });
        if (!room) return { ok: true, removed: false, reason: 'missing-room' };
        const wasPlayer = Boolean(room.players?.[playerId]);
        const wasWaitlisted = Boolean(room.waitlist?.[playerId]);
        if (!wasPlayer && !wasWaitlisted) return { ok: true, removed: false };
        const windowOpen = Boolean(room.claimWindow && room.claimWindow.status !== 'closed');
        if (
            wasPlayer &&
            (room.claim?.playerId === playerId ||
                room.claimRequests?.[playerId] ||
                (windowOpen && Number(room.claimWindow?.round) === Number(room.round) &&
                    Object.values(room.roundWinners?.[room.round] ?? {}).some(
                        (winner) => winner?.playerId === playerId,
                    )))
        ) {
            return { ok: false, error: windowOpen ? 'accepted-winner' : 'pending-claim' };
        }
        const patch = {};
        if (wasPlayer) {
          patch[`players/${playerId}`] = null;
          const remaining = Object.keys(room.players ?? {}).filter((id) => id !== playerId).length;
          patch.playerCount = remaining;
        }
        if (wasWaitlisted) patch[`waitlist/${playerId}`] = null;
        patch[`removedPlayers/${playerId}`] = { reason, at: Date.now() };
        await request('update', { path: `rooms/${roomCode}`, value: patch });
        return { ok: true, removed: true };
      }
    },
    claimRound: (roomCode, playerId, round) =>
      request('claimRound', { roomCode, playerId, round }),
    drawBall: (roomCode, number, intervalSec) =>
      request('drawBall', { roomCode, number, intervalSec }),
    startAutoDraw: (roomCode, number, intervalSec) =>
      request('startAutoDraw', { roomCode, number, intervalSec }),
    setDrawMode: (roomCode, drawMode) => request('setDrawMode', { roomCode, drawMode }),
    startGame: (roomCode, mode, pattern, multipleWinners) =>
      request('startGame', { roomCode, mode, pattern, multipleWinners }),
    startNextRound: (roomCode, number, intervalSec) =>
      request('startNextRound', { roomCode, number, intervalSec }),
    restartGame: (roomCode) => request('restartGame', { roomCode }),
    setPaused: (roomCode, paused) => request('setPaused', { roomCode, paused }),
    setInterval: (roomCode, intervalSec) => request('setInterval', { roomCode, intervalSec }),
    setRoomAnnouncer: (roomCode, announcer) => request('setRoomAnnouncer', { roomCode, announcer }),
    finalizeClaim: (roomCode, key) => request('finalizeClaim', { roomCode, claimKey: key }),
    rejectClaim: (roomCode, key, intervalSec) =>
      request('rejectClaim', { roomCode, claimKey: key, intervalSec }),
    clearClaim: (roomCode, key) => request('clearClaim', { roomCode, claimKey: key }),
    // The local server validates and accepts claims atomically, so these
    // Firebase-only request operations are explicit no-ops here.
    acceptClaimRequest: async () => ({ ok: true, noop: true }),
    rejectClaimRequest: async () => ({ ok: true, noop: true }),
    closeClaimWindow: (roomCode) => request('closeClaimWindow', { roomCode }),
    closeRoom: async (roomCode, hostId = null) => {
      try {
        return await request('closeRoom', { roomCode, hostId });
      } finally {
      
      }
    },
    cleanupAbandonedRoom: (roomCode) => request('cleanupAbandonedRoom', { roomCode }),
    claimKey,
  };
}
