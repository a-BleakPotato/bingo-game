const fs=require('fs');
const p='server/index.js';
let t=fs.readFileSync(p,'utf8');
const n=t.replace(/\r\n/g,'\n');
let out=n;
if(!out.includes("case 'setRoomAnnouncer'")){
  const old = "          case 'setInterval': {\n            sendResult(\n              ws,\n              id,\n              store.setIntervalSec(message.roomCode, message.intervalSec),\n            );\n            break;\n          }";
  if(!out.includes(old)){ console.error('NOT FOUND setInterval'); process.exit(2); }
  out = out.replace(old, old + "\n\n          case 'setRoomAnnouncer': {\n            sendResult(ws, id, store.setRoomAnnouncer(message.roomCode, message.announcer));\n            break;\n          }\n\n          case 'registerPlayerPresence': {\n            const roomCode = normalizeRoomCode(message.roomCode);\n            const playerId = typeof message.playerId === 'string' ? message.playerId.trim() : '';\n            if (roomCode && playerId) ws.playerPresence = { roomCode, playerId };\n            sendResult(ws, id, store.registerPlayerPresence(roomCode, playerId));\n            break;\n          }\n\n          case 'heartbeatPlayerPresence': {\n            sendResult(ws, id, store.heartbeatPlayer(message.roomCode, message.playerId));\n            break;\n          }\n\n          case 'touchPlayerActivity': {\n            sendResult(ws, id, store.touchPlayerActivity(message.roomCode, message.playerId, Number(message.at) || Date.now()));\n            break;\n          }");
}
if(!out.includes('notePlayerDisconnect')){
  const old = "    ws.on('close', () => {\n      removeHostPresence(ws);\n      clearSubscriptions(ws);\n    });";
  if(!out.includes(old)){ console.error('NOT FOUND close'); process.exit(3); }
  out = out.replace(old, "    ws.on('close', () => {\n      removeHostPresence(ws);\n      if (ws.playerPresence?.roomCode && ws.playerPresence?.playerId) {\n        try { store.notePlayerDisconnect(ws.playerPresence.roomCode, ws.playerPresence.playerId); } catch {}\n      }\n      clearSubscriptions(ws);\n    });");
}
fs.writeFileSync(p, out.replace(/\n/g,'\r\n'));
console.log('ok');
