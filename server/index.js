import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { createStore } from './store.js';

const PORT = Number(process.env.PORT) || 3001;
const HOST = process.env.HOST || '0.0.0.0';

function sendResult(ws, id, value = null, error = null) {
  if (id === null || id === undefined || ws.readyState !== 1) return;
  ws.send(
    JSON.stringify({
      type: 'result',
      id,
      ok: error === null,
      value: error === null ? value : null,
      error,
    }),
  );
}

/**
 * Start the local game server. The store owns the whole in-memory database and
 * every atomic rule; this layer only translates WebSocket messages.
 */
export function createGameServer({
  port = PORT,
  host = HOST,
  store = createStore(),
} = {}) {
  const wss = new WebSocketServer({ host, port });

  wss.on('connection', (ws) => {
    const subscriptions = new Map();
    ws.hostRoom = null;

    ws.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }

      const { type, id } = message;
      if (!type) return;

      try {
        switch (type) {
          case 'get': {
            sendResult(ws, id, store.read(message.path));
            break;
          }
          case 'set': {
            store.write(message.path, message.value);
            sendResult(ws, id);
            break;
          }
          case 'update': {
            store.merge(message.path, message.value);
            sendResult(ws, id);
            break;
          }
          case 'remove': {
            store.remove(message.path);
            sendResult(ws, id);
            break;
          }
          case 'subscribe': {
            const subId = message.subId;
            if (typeof subId !== 'string') throw new Error('Missing subscription id.');
            const previous = subscriptions.get(subId);
            if (previous) previous();

            const unsubscribe = store.subscribe(message.path, (value) => {
              if (ws.readyState !== 1) return;
              ws.send(JSON.stringify({ type: 'value', subId, value }));
            });
            subscriptions.set(subId, unsubscribe);
            sendResult(ws, id);
            break;
          }
          case 'unsubscribe': {
            const unsubscribe = subscriptions.get(message.subId);
            if (unsubscribe) unsubscribe();
            subscriptions.delete(message.subId);
            sendResult(ws, id);
            break;
          }
          case 'time': {
            sendResult(ws, id, Date.now());
            break;
          }
          case 'registerHostPresence': {
            if (typeof message.roomCode !== 'string') {
              throw new Error('Missing room code.');
            }
            if (ws.hostRoom && ws.hostRoom !== message.roomCode) {
              store.unregisterHost(ws.hostRoom, ws);
            }
            ws.hostRoom = message.roomCode;
            store.registerHost(message.roomCode, ws);
            sendResult(ws, id);
            break;
          }
          case 'createRoom': {
            sendResult(ws, id, store.createRoom(message.roomCode, message.room));
            break;
          }
          case 'joinRoom': {
            sendResult(
              ws,
              id,
              store.joinRoom(message.roomCode, message.playerId, message.name, message.card),
            );
            break;
          }
          case 'claimRound': {
            sendResult(
              ws,
              id,
              store.claimRound(message.roomCode, message.playerId, message.round),
            );
            break;
          }
          case 'drawBall': {
            sendResult(
              ws,
              id,
              store.drawBall(message.roomCode, message.number, message.intervalSec),
            );
            break;
          }
          case 'startAutoDraw': {
            sendResult(
              ws,
              id,
              store.startAutoDraw(message.roomCode, message.number, message.intervalSec),
            );
            break;
          }
          case 'setDrawMode': {
            sendResult(ws, id, store.setDrawMode(message.roomCode, message.drawMode));
            break;
          }
          case 'startGame': {
            sendResult(
              ws,
              id,
              store.startGame(message.roomCode, message.mode, message.pattern),
            );
            break;
          }
          case 'startNextRound': {
            sendResult(
              ws,
              id,
              store.startNextRound(message.roomCode, message.number, message.intervalSec),
            );
            break;
          }
          case 'setPaused': {
            sendResult(ws, id, store.setPaused(message.roomCode, message.paused === true));
            break;
          }
          case 'setInterval': {
            sendResult(ws, id, store.setInterval(message.roomCode, message.intervalSec));
            break;
          }
          case 'finalizeClaim': {
            sendResult(ws, id, store.finalizeClaim(message.roomCode, message.claimKey));
            break;
          }
          case 'rejectClaim': {
            sendResult(
              ws,
              id,
              store.rejectClaim(message.roomCode, message.claimKey, message.intervalSec),
            );
            break;
          }
          case 'clearClaim': {
            sendResult(ws, id, store.clearClaim(message.roomCode, message.claimKey));
            break;
          }
          case 'closeRoom': {
            const result = store.closeRoom(message.roomCode);
            if (ws.hostRoom === message.roomCode) ws.hostRoom = null;
            sendResult(ws, id, result);
            break;
          }
          case 'cleanupAbandonedRoom': {
            sendResult(ws, id, store.cleanupAbandonedRoom(message.roomCode));
            break;
          }
          default: {
            throw new Error(`Unknown request type: ${type}`);
          }
        }
      } catch (error) {
        sendResult(ws, id, null, error?.message || 'Server error');
      }
    });

    ws.on('close', () => {
      for (const unsubscribe of subscriptions.values()) unsubscribe();
      subscriptions.clear();
      if (ws.hostRoom) {
        store.unregisterHost(ws.hostRoom, ws);
        ws.hostRoom = null;
      }
    });

    ws.on('error', () => {
      // The close handler performs the cleanup.
    });
  });

  return {
    wss,
    store,
    close() {
      return new Promise((resolve) => {
        for (const client of wss.clients) client.terminate();
        wss.close(() => resolve());
      });
    },
  };
}

const isMain =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const server = createGameServer();
  server.wss.on('listening', () => {
    console.log(`Bingo local server listening on ws://${HOST}:${PORT}`);
  });
  server.wss.on('error', (error) => {
    if (error?.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Stop the other server or set PORT.`);
    } else {
      console.error('Bingo local server error:', error);
    }
    process.exitCode = 1;
  });

  const shutdown = () => {
    server.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
