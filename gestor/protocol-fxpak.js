// Protocolo USB nativo USBA del FXPAK Pro / sd2snes (firmware v1.11.0+).
// Bloques de 512 bytes. Referencia: sd2snes usbinterface.c + send_fxpak.py.

export const BLOCK = 512;
export const VID = 0x1209;
export const PID = 0x5a22;

export const OP = {
  GET: 0,
  PUT: 1,
  LS: 4,
  MKDIR: 5,
  RM: 6,
  RESET: 8,
  BOOT: 9,
  // POWER_CYCLE = 10 — no expuesto: reinicio agresivo del cartucho
  INFO: 11,
  MENU_RESET: 12,
  RESPONSE: 15,
};

/** Bits de current_features (INFO bytes 6–9, little-endian). Ver sd2snes address.v / QUsb2snes. */
export const FEAT_BITS = [
  { bit: 0, name: 'DSPX' },
  { bit: 1, name: 'ST0010' },
  { bit: 2, name: 'SRTC' },
  { bit: 3, name: 'MSU1' },
  { bit: 4, name: '213F' },
  { bit: 5, name: 'CMD_UNLOCK' },
  { bit: 6, name: '2100' },
  { bit: 7, name: 'USB1' },
  { bit: 11, name: 'DMA1' },
];

export const CFG_BITS = [
  { bit: 0, name: 'INGAME_HOOK' },
  { bit: 1, name: 'SAVESTATES' },
];

export function featureNames(features) {
  return FEAT_BITS.filter(({ bit }) => (features >>> bit) & 1).map(({ name }) => name);
}

export function cfgNames(cfg) {
  return CFG_BITS.filter(({ bit }) => (cfg >>> bit) & 1).map(({ name }) => name);
}

export const SPACE_FILE = 0;

/** Extended LS: size + date + time + attribute (cmd byte 7). */
export const LS_FI_FLAGS = 0x0f; // FILESIZE|FILEDATE|FILETIME|ATTRIBUTE

export function encodeAscii(text) {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code > 127) throw new Error('FXPAK paths must be ASCII.');
    bytes[i] = code;
  }
  return bytes;
}

export function normalizeFxpakPath(path) {
  let text = String(path || '').replace(/\\/g, '/');
  if (!text || text === '/') return '/';
  if (!text.startsWith('/')) text = `/${text}`;
  if (text.length > 1 && text.endsWith('/')) text = text.slice(0, -1);
  return text;
}

export function isFxpakSystemPath(path) {
  const norm = String(path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!norm) return false;
  return norm.split('/')[0].toLowerCase() === 'sd2snes';
}

export function makeCmd(opcode, { path = '', size = 0, flags = 0, fiFlags = 0 } = {}) {
  const pkt = new Uint8Array(BLOCK);
  pkt[0] = 0x55; // U
  pkt[1] = 0x53; // S
  pkt[2] = 0x42; // B
  pkt[3] = 0x41; // A
  pkt[4] = opcode & 0xff;
  pkt[5] = SPACE_FILE;
  pkt[6] = flags & 0xff;
  pkt[7] = fiFlags & 0xff;
  if (size) {
    pkt[252] = (size >>> 24) & 0xff;
    pkt[253] = (size >>> 16) & 0xff;
    pkt[254] = (size >>> 8) & 0xff;
    pkt[255] = size & 0xff;
  }
  if (path) {
    const raw = encodeAscii(path);
    if (raw.length >= 256) throw new Error('Path too long for FXPAK (>=256).');
    pkt.set(raw, 256);
  }
  return pkt;
}

export function u32be(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

export function u32le(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

export function u16le(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

export function checkResponse(pkt, what = 'FXPAK') {
  if (!pkt || pkt.length !== BLOCK) throw new Error(`${what}: expected a 512-byte response.`);
  if (pkt[0] !== 0x55 || pkt[1] !== 0x53 || pkt[2] !== 0x42 || pkt[3] !== 0x41) {
    throw new Error(`${what}: response missing USBA header.`);
  }
  if (pkt[4] !== OP.RESPONSE) {
    throw new Error(`${what}: unexpected opcode 0x${pkt[4].toString(16)}.`);
  }
  if (pkt[5] !== 0) {
    throw new Error(`${what}: device error code ${pkt[5]}.`);
  }
  return u32be(pkt, 252);
}

function cString(bytes, offset, max = 240) {
  let end = offset;
  const limit = Math.min(bytes.length, offset + max);
  while (end < limit && bytes[end] !== 0) end += 1;
  let text = '';
  for (let i = offset; i < end; i += 1) text += String.fromCharCode(bytes[i]);
  return text;
}

export function parseInfo(pkt) {
  checkResponse(pkt, 'INFO');
  const features = u32le(pkt, 6);
  const cfg = u16le(pkt, 10);
  return {
    rom: cString(pkt, 16, 240),
    version: cString(pkt, 260, 64),
    device: cString(pkt, 324, 64),
    features,
    cfg,
    featureList: featureNames(features),
    cfgList: cfgNames(cfg),
  };
}

function fatWhen(date, time) {
  const month = (date >> 5) & 15;
  const day = date & 31;
  if (!month || !day) return '';
  const stamp = new Date(1980 + (date >> 9), month - 1, day, (time >> 11) & 31, (time >> 5) & 63, (time & 31) * 2);
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(stamp);
}

/**
 * LS simple (fiFlags=0) — formato real del FXPAK/sd2snes 1.11.x:
 * type (0=dir, 1=file, 2=cont, 0xFF=end) + name\\0. Sin size/fecha.
 */
export function parseLsSimple(data) {
  const found = [];
  let i = 0;
  let complete = false;
  while (i < data.length) {
    const type = data[i];
    i += 1;
    if (type === 0xff) {
      complete = true;
      break;
    }
    if (type === 2) continue;
    if (type !== 0 && type !== 1) {
      throw new Error(`FXPAK LS: unknown entry type ${type}.`);
    }
    const start = i;
    while (i < data.length && data[i] !== 0) i += 1;
    if (i >= data.length) throw new Error('FXPAK LS: truncated name.');
    const name = cString(data, start, i - start + 1);
    i += 1;
    if (!name || name === '.' || name === '..') continue;
    found.push({
      name,
      dir: type === 0,
      size: 0,
      when: '',
    });
  }
  if (!complete) throw new Error('FXPAK LS: listing incomplete.');
  return found;
}

/**
 * LS extendido (fiFlags = LS_FI_FLAGS). Muchos firmwares lo ignoran y
 * siguen enviando formato simple — preferir parseLsSimple en producción.
 */
export function parseLsExtended(data) {
  const found = [];
  let i = 0;
  let complete = false;
  while (i < data.length) {
    const type = data[i];
    i += 1;
    if (type === 0xff) {
      complete = true;
      break;
    }
    if (type === 2) continue;
    if (type !== 0 && type !== 1) {
      throw new Error(`FXPAK LS: unknown entry type ${type}.`);
    }
    if (i + 9 > data.length) throw new Error('FXPAK LS: truncated entry header.');
    const size = u32le(data, i); i += 4;
    const date = u16le(data, i); i += 2;
    const time = u16le(data, i); i += 2;
    i += 1; // attrib
    const start = i;
    while (i < data.length && data[i] !== 0) i += 1;
    if (i >= data.length) throw new Error('FXPAK LS: truncated name.');
    const name = cString(data, start, i - start + 1);
    i += 1; // NUL
    if (!name || name === '.' || name === '..') continue;
    found.push({
      name,
      dir: type === 0,
      size: type === 0 ? 0 : size,
      when: fatWhen(date, time),
    });
  }
  if (!complete) throw new Error('FXPAK LS: listing incomplete.');
  return found;
}

export function paddedSize(size) {
  const rem = size % BLOCK;
  return rem ? size + (BLOCK - rem) : size;
}

export function dataBlocksFor(size) {
  return Math.ceil(Math.max(size, 1) / BLOCK) || 1;
}
