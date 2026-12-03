import assert from 'node:assert/strict';
import test from 'node:test';
import { FXPAK_VID, MEGA_VID, kindFromUsb, pickSoleCart, tryDetectKind } from './cart.js';

test('VID 1209 es FXPAK/sd2snes aunque el banner idle sea Mega', () => {
  assert.equal(kindFromUsb(FXPAK_VID, 0x5a22), 'fxpak');
  assert.equal(kindFromUsb(FXPAK_VID, 0x0001), 'fxpak');
  assert.equal(kindFromUsb(MEGA_VID, 0), 'mega');
  assert.throws(() => kindFromUsb(0x1234, 0));
});

test('tryDetectKind no lanza en puerto desconocido', () => {
  assert.equal(tryDetectKind({ getInfo: () => ({ usbVendorId: 0x9999 }) }), null);
  assert.equal(tryDetectKind({ getInfo: () => ({ usbVendorId: FXPAK_VID }) }), 'fxpak');
});

test('pickSoleCart usa el único COM conocido (p.ej. solo sd2snes)', () => {
  assert.equal(pickSoleCart([]), null);
  assert.equal(pickSoleCart(null), null);
  const one = [{ port: { id: 1 }, kind: 'fxpak' }];
  assert.deepEqual(pickSoleCart(one), one[0]);
  assert.equal(pickSoleCart([
    { port: { id: 1 }, kind: 'fxpak' },
    { port: { id: 2 }, kind: 'mega' },
  ]), null);
});
