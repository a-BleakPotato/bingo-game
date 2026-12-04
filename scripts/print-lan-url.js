#!/usr/bin/env node
import os from 'node:os';

const PORT = 5173;

function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];

  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        addresses.push(entry.address);
      }
    }
  }

  return [...new Set(addresses)];
}

const addresses = getLanAddresses();
const lines = [];
lines.push('');
lines.push('  ┌──────────────────────────────────────────────────────────┐');
lines.push('  │  BINGO NIGHT — open the host screen on this LAN address  │');
lines.push('  ├──────────────────────────────────────────────────────────┤');

if (addresses.length === 0) {
  lines.push('  │  No LAN IPv4 address found. Check your Wi-Fi connection.  │');
} else {
  addresses.forEach((address, index) => {
    const label = index === 0 ? 'HOST URL' : 'also    ';
    const url = `http://${address}:${PORT}`;
    lines.push(`  │  ${label}  ${url.padEnd(48)}│`);
  });
}

lines.push('  ├──────────────────────────────────────────────────────────┤');
lines.push('  │  Players: same Wi-Fi → scan the QR on the host screen.   │');
lines.push('  └──────────────────────────────────────────────────────────┘');
lines.push('');

// Wait for the other concurrently-started processes to settle into place so
// this block lands next to Vite's own "Network" line.
setTimeout(() => {
  console.log(lines.join('\n'));
}, 1200);
