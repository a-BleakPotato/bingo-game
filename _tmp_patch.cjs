const fs = require('fs');
const p = 'server/index.js';
let t = fs.readFileSync(p, 'utf8');
if (!t.includes("case 'setRoomAnnouncer'")) {
  const old = "          case 'setInterval': {\n            sendResult(\n              ws,\n              id,\n              store.setIntervalSec(message.roomCode, message.intervalSec),\n            );\n            break;\n          }";
  if (!t.includes(old)) { console.error('NOT FOUND setInterval'); process.exit(2); }
  const neu = old + "\n\n          case 'setRoomAnnouncer': {\n            sendResult(ws, id, store.setRoomAnnouncer(message.roomCode, message.announcer));\n            break;\n          }\n\n          case 'registerPlayerPresence': {\n            const roomCode = normalizeRoomCode(message.roomCode);\n            const playerId = typeof message.playerId === 'string' ? message.playerId.trim() : '';\n            if (roomCode && playerId) ws.playerPresence = { roomCode, playerId };\n            sendResult(ws, id, store.registerPlayerPresence(roomCode, playerId));\n            break;\n          }\n\n          case 'heartbeatPlayerPresence': {\n            sendResult(ws, id, store.heartbeatPlayer(message.roomCode, message.playerId));\n            break;\n          }\n\n          case 'touchPlayerActivity': {\n            sendResult(ws, id, store.touchPlayerActivity(message.roomCode, message.playerId, Number(message.at) || Date.now()));\n            break;\n          }";
  t = t.replace(old, neu);
}

// on close: mark player disconnected
if (!t.includes('notePlayerDisconnect')) {
  const old = "    ws.on('close', () => {\n      removeHostPresence(ws);\n      clearSubscriptions(ws);\n    });";
  if (!t.includes(old)) { console.error('NOT FOUND close'); process.exit(3); }
  const neu = "    ws.on('close', () => {\n      removeHostPresence(ws);\n      if (ws.playerPresence?.roomCode && ws.playerPresence?.playerId) {\n        try { store.notePlayerDisconnect(ws.playerPresence.roomCode, ws.playerPresence.playerId); } catch {}\n      }\n      clearSubscriptions(ws);\n    });";
  t = t.replace(old, neu);
}

fs.writeFileSync(p, t);
console.log('ok');
