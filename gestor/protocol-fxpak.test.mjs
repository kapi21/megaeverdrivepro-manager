import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BLOCK, LS_FI_FLAGS, OP, checkResponse, featureNames, isFxpakSystemPath, makeCmd, normalizeFxpakPath,
  parseInfo, parseLsExtended, parseLsSimple, paddedSize, u32be, u32le,
} from './protocol-fxpak.js';

test('normalizeFxpakPath añade barra inicial', () => {
  assert.equal(normalizeFxpakPath(''), '/');
  assert.equal(normalizeFxpakPath('games'), '/games');
  assert.equal(normalizeFxpakPath('/games/'), '/games');
  assert.equal(normalizeFxpakPath('/'), '/');
});

test('sd2snes es carpeta de sistema en FXPAK', () => {
  assert.equal(isFxpakSystemPath('sd2snes'), true);
  assert.equal(isFxpakSystemPath('/sd2snes/menu.bin'), true);
  assert.equal(isFxpakSystemPath('games'), false);
  assert.equal(isFxpakSystemPath(''), false);
});

test('makeCmd escribe cabecera USBA, opcode, size BE y path', () => {
  const pkt = makeCmd(OP.PUT, { path: '/demo.sfc', size: 0x12345, fiFlags: LS_FI_FLAGS });
  assert.equal(pkt.length, BLOCK);
  assert.deepEqual([...pkt.slice(0, 4)], [0x55, 0x53, 0x42, 0x41]);
  assert.equal(pkt[4], OP.PUT);
  assert.equal(pkt[5], 0);
  assert.equal(pkt[7], LS_FI_FLAGS);
  assert.equal(u32be(pkt, 252), 0x12345);
  assert.equal(String.fromCharCode(...pkt.slice(256, 265)), '/demo.sfc');
  assert.equal(pkt[265], 0);
});

test('checkResponse y parseInfo leen firmware/device/ROM/features', () => {
  const pkt = new Uint8Array(BLOCK);
  pkt[0] = 0x55; pkt[1] = 0x53; pkt[2] = 0x42; pkt[3] = 0x41;
  pkt[4] = OP.RESPONSE;
  pkt[5] = 0;
  // features: SRTC(2) + MSU1(3) + DMA1(11) = bits
  const features = (1 << 2) | (1 << 3) | (1 << 11);
  pkt[6] = features & 0xff;
  pkt[7] = (features >> 8) & 0xff;
  pkt[8] = (features >> 16) & 0xff;
  pkt[9] = (features >> 24) & 0xff;
  pkt[10] = 0x03; // INGAME_HOOK | SAVESTATES
  pkt[11] = 0x00;
  const rom = '/xolan_demo.sfc';
  for (let i = 0; i < rom.length; i += 1) pkt[16 + i] = rom.charCodeAt(i);
  const ver = 'v1.11.2';
  for (let i = 0; i < ver.length; i += 1) pkt[260 + i] = ver.charCodeAt(i);
  const device = 'FXPAK PRO STM32';
  for (let i = 0; i < device.length; i += 1) pkt[324 + i] = device.charCodeAt(i);
  assert.equal(checkResponse(pkt), 0);
  const info = parseInfo(pkt);
  assert.equal(info.rom, '/xolan_demo.sfc');
  assert.equal(info.version, 'v1.11.2');
  assert.equal(info.device, 'FXPAK PRO STM32');
  assert.equal(info.features, features);
  assert.deepEqual(info.featureList, ['SRTC', 'MSU1', 'DMA1']);
  assert.deepEqual(info.cfgList, ['INGAME_HOOK', 'SAVESTATES']);
  assert.deepEqual(featureNames(0x08), ['MSU1']);
  assert.ok(OP.RESET === 8 && OP.MENU_RESET === 12);
});

test('parseLsSimple lee type+name hasta 0xFF (formato real 1.11.x)', () => {
  const buf = new Uint8Array(64);
  let o = 0;
  buf[o++] = 0;
  for (const ch of 'games') buf[o++] = ch.charCodeAt(0);
  buf[o++] = 0;
  buf[o++] = 1;
  for (const ch of 'xolan_demo.sfc') buf[o++] = ch.charCodeAt(0);
  buf[o++] = 0;
  buf[o++] = 0xff;
  const list = parseLsSimple(buf);
  assert.equal(list.length, 2);
  assert.equal(list[0].name, 'games');
  assert.equal(list[0].dir, true);
  assert.equal(list[1].name, 'xolan_demo.sfc');
  assert.equal(list[1].dir, false);
  assert.equal(list[1].size, 0);
});

test('parseLsExtended lee type/size/date/time/attrib/name hasta 0xFF', () => {
  const buf = new Uint8Array(64);
  let o = 0;
  // dir games
  buf[o++] = 0;
  buf[o++] = 0; buf[o++] = 0; buf[o++] = 0; buf[o++] = 0; // size
  buf[o++] = 0x77; buf[o++] = 0x5d; // date LE = 0x5d77
  buf[o++] = 0x48; buf[o++] = 0x58; // time LE
  buf[o++] = 0x10; // attrib DIR
  for (const ch of 'games') buf[o++] = ch.charCodeAt(0);
  buf[o++] = 0;
  // file rom.sfc size 512
  buf[o++] = 1;
  const size = 512;
  buf[o++] = size & 0xff;
  buf[o++] = (size >> 8) & 0xff;
  buf[o++] = (size >> 16) & 0xff;
  buf[o++] = (size >> 24) & 0xff;
  assert.equal(u32le(buf, o - 4), 512);
  buf[o++] = 0x77; buf[o++] = 0x5d;
  buf[o++] = 0x48; buf[o++] = 0x58;
  buf[o++] = 0x20;
  for (const ch of 'rom.sfc') buf[o++] = ch.charCodeAt(0);
  buf[o++] = 0;
  buf[o++] = 0xff;

  const list = parseLsExtended(buf);
  assert.equal(list.length, 2);
  assert.equal(list[0].name, 'games');
  assert.equal(list[0].dir, true);
  assert.equal(list[1].name, 'rom.sfc');
  assert.equal(list[1].dir, false);
  assert.equal(list[1].size, 512);
  assert.match(list[1].when, /2026/);
});

test('parseLsSimple parsea un bloque real capturado del FXPAK', async () => {
  const fs = await import('node:fs');
  const path = 'C:/Users/jaime/AppData/Local/Temp/fxpak_ls.bin';
  if (!fs.existsSync(path)) return;
  const data = new Uint8Array(fs.readFileSync(path));
  const list = parseLsSimple(data);
  assert.ok(list.some((e) => e.name === 'sd2snes' && e.dir));
  assert.ok(list.some((e) => e.name === 'xolan_demo.sfc' && !e.dir));
});

test('paddedSize alinea a 512', () => {
  assert.equal(paddedSize(0), 0);
  assert.equal(paddedSize(1), 512);
  assert.equal(paddedSize(512), 512);
  assert.equal(paddedSize(513), 1024);
});
