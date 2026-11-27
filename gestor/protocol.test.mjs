import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertCommand, childPath, fatWhen, formatSize, isSystemPath, mcuVersion, modeLabel, parseSysInfo, parseVoltages, voltage,
} from './protocol.js';

const sys = Uint8Array.from([
  0xdc, 0x68, 0xb0, 0x57, 0x63, 0x20, 0x59, 0x33, 0x0f, 0x00, 0x52, 0x00, 0x15, 0x50, 0x48, 0x47,
  0x4d, 0x39, 0x35, 0x20, 0x00, 0x01, 0x94, 0x19, 0x00, 0x00, 0x00, 0xc9, 0x00, 0x00, 0x00, 0x99,
  0x00, 0x00, 0x01, 0x53, 0x50, 0xe2, 0x84, 0xae, 0x5d, 0x38, 0x68, 0x45, 0x01, 0x13, 0x00, 0x01,
  0x01, 0x01, 0x18, 0x00, 0x02, 0x00, 0x00, 0x00, 0x01, 0x01, 0x14, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

test('la ficha leída del cartucho se interpreta igual que edlink', () => {
  const info = parseSysInfo(sys);
  assert.equal(info.serial, '00019419.000000C9');
  assert.equal(info.boots, 153);
  assert.equal(info.games, 339);
  assert.equal(info.mcu, '26.0924');
  assert.equal(info.device, 0x18);
  assert.equal(mcuVersion(0x5d38), '26.0924');
});

test('las tensiones usan el formato de edlink', () => {
  const rails = parseVoltages(Uint8Array.from([0x04, 0x89, 0x02, 0x50, 0x01, 0x20, 0x03, 0x06]));
  assert.deepEqual(rails, { v50: '04.89', v25: '02.50', v12: '01.20', battery: '03.06' });
  assert.equal(voltage(0x0489), '04.89');
});

test('el gestor rechaza flash, reset y actualización', () => {
  for (const code of [0x12, 0x16, 0x17, 0x18, 0x1a, 0x1e, 0x1f, 0x20, 0x25, 0x28, 0x29, 0xf0, 0xf1]) {
    assert.throws(() => assertCommand(code));
  }
  assert.doesNotThrow(() => assertCommand(0xc5));
});

test('la carpeta de sistema MEGA no se puede borrar', () => {
  assert.equal(isSystemPath('MEGA'), true);
  assert.equal(isSystemPath('mega/bios'), true);
  assert.equal(isSystemPath('MEGA/cheats/archivo.txt'), true);
  assert.equal(isSystemPath(''), false);
  assert.equal(isSystemPath('01 - Mega Drive (USA)'), false);
  assert.equal(isSystemPath('usb-games'), false);
});

test('una ruta no puede salirse de la carpeta', () => {
  assert.equal(childPath('MEGA', 'bios'), 'MEGA/bios');
  assert.equal(childPath('', 'MEGA'), 'MEGA');
  assert.throws(() => childPath('MEGA', '../firmware'));
  assert.throws(() => childPath('', '..'));
});

test('fecha FAT y tamaño', () => {
  assert.match(fatWhen(0x5d77, 0x5848), /2026/);
  assert.equal(formatSize(0), '0\u00a0B');
  assert.equal(formatSize(786432), '768\u00a0KB');
  assert.equal(modeLabel(0xa2), 'A2');
  assert.equal(modeLabel(0xa1), 'service');
});
