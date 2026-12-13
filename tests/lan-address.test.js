import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

import { collectLanAddresses, pickLanAddress } from '../server/lan-address.js';
import { createGameServer } from '../server/index.js';

function interfaces() {
  return {
    'Radmin VPN': [{ address: '26.110.57.98', family: 'IPv4', internal: false }],
    'Local Area Connection* 1': [{ address: '169.254.157.28', family: 'IPv4', internal: false }],
    Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    Ethernet: [{ address: '10.0.0.5', family: 'IPv4', internal: false }],
    'Wi-Fi': [{ address: '192.168.43.17', family: 'IPv4', internal: false }],
  };
}

test('LAN addresses exclude VPN, loopback and link-local interfaces', () => {
  const addresses = collectLanAddresses(interfaces()).map((entry) => entry.address);
  assert.deepEqual(addresses, ['192.168.43.17', '10.0.0.5']);
});

test('LAN address picker returns null when only virtual adapters exist', () => {
  const onlyVpn = {
    'Radmin VPN': [{ address: '26.110.57.98', family: 'IPv4', internal: false }],
    Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
  };
  assert.equal(pickLanAddress(onlyVpn), null);
});

test('local server exposes the phone-reachable address over HTTP', async () => {
  const server = createGameServer({ port: 0 });
  await once(server.httpServer, 'listening');
  try {
    const response = await fetch(`http://127.0.0.1:${server.port()}/lan-address`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(Array.isArray(body.addresses));
    assert.ok(body.addresses.every((address) => typeof address === 'string'));
    assert.ok(!body.addresses.includes('26.110.57.98'));
    assert.ok(body.address === null || body.addresses.includes(body.address));
  } finally {
    await server.close();
  }
});
