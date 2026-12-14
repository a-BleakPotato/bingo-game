import os from 'node:os';

// Virtual adapters (Radmin VPN, Tailscale, Hamachi, VM networking, ...) are
// always "up" but are not reachable from phones on the same Wi-Fi/hotspot.
const VIRTUAL_INTERFACE_HINT =
  /radmin|vpn|tailscale|zerotier|wireguard|hamachi|virtualbox|vmware|hyper-v|loopback|tap|tun/i;

function isPrivateIPv4(address) {
  const parts = String(address ?? '').split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [first, second] = parts;
  if (first === 10) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  if (first === 192 && second === 168) return true;
  return false;
}

function rank(address) {
  const [first, second] = String(address).split('.').map(Number);
  if (first === 192 && second === 168) return 0;
  if (first === 10) return 1;
  if (first === 172) return 2;
  return 3;
}

/**
 * Return IPv4 addresses that phones on the same local network can actually
 * reach, best first. Loopback, link-local (169.254.x), CGNAT/VPN ranges such as
 * Radmin's 26.x, and every public address are excluded.
 */
export function collectLanAddresses(networkInterfaces = os.networkInterfaces()) {
  const found = [];

  for (const [name, entries] of Object.entries(networkInterfaces)) {
    if (VIRTUAL_INTERFACE_HINT.test(name)) continue;
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' && entry.family !== 4) continue;
      if (entry.internal) continue;
      const address = String(entry.address ?? '');
      if (!isPrivateIPv4(address)) continue;
      if (!found.some((item) => item.address === address)) {
        found.push({ address, interface: name });
      }
    }
  }

  return found.sort(
    (a, b) => rank(a.address) - rank(b.address) || a.interface.localeCompare(b.interface),
  );
}

export function pickLanAddress(networkInterfaces) {
  return collectLanAddresses(networkInterfaces)[0]?.address ?? null;
}
