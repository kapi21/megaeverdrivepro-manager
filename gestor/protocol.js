// Protocolo USB del Mega EverDrive PRO, leído de edlink (Krikzz, MIT).
// Solo gestión de la SD y lecturas de estado. Cualquier otro código se rechaza.

const ALLOWED = new Set([
  0x10, // estado
  0x11, // modo
  0x13, // tensiones
  0x26, // ficha del sistema
  0x40, // estado extendido, solo al identificar
  0xc5, // abrir directorio
  0xc6, // número de entradas
  0xc8, // leer entradas
  0xc9, // abrir archivo
  0xca, // leer archivo
  0xcc, // escribir archivo en la SD
  0xce, // cerrar archivo
  0xd0, // información de archivo
  0xd2, // crear carpeta
  0xd3, // borrar en la SD
]);

export const FA_READ = 0x01;
export const FA_WRITE_NEW = 0x0a; // escribir y crear, sin crear carpetas intermedias

const FS_ERROR = {
  1: 'disk error',
  2: 'internal error',
  3: 'drive not ready',
  4: 'not found',
  5: 'path not found',
  6: 'invalid name',
  7: 'access denied',
  8: 'already exists',
  9: 'invalid object',
  10: 'card is write-protected',
  13: 'card has no file system',
  16: 'file is in use',
};

export function assertCommand(code) {
  if (!ALLOWED.has(code)) {
    throw new Error('Command not allowed in this manager.');
  }
}

export function fsError(code) {
  const text = FS_ERROR[code];
  return text ? `${text} (0x${code.toString(16)})` : `error 0x${code.toString(16)}`;
}

export function encodeName(text) {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code > 255) throw new Error('Name has an unsupported character.');
    bytes[i] = code;
  }
  return bytes;
}

export function decodeName(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 1) text += String.fromCharCode(bytes[i]);
  return text;
}

export function isSystemPath(path) {
  const norm = String(path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!norm) return false;
  return norm.split('/')[0].toLowerCase() === 'mega';
}

export function childPath(dir, name) {
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name) || name.length > 240) {
    throw new Error('Invalid name.');
  }
  return dir ? `${dir}/${name}` : name;
}

export function u16(bytes, offset) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, false);
}

export function u32(bytes, offset) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, false);
}

function byteToBcd(value) {
  const val = Math.min(value & 0xff, 99);
  return ((Math.floor(val / 10) << 4) | (val % 10)) >>> 0;
}

// Misma conversión que Tools.TsToVersion de edlink: la fecha del núcleo sale como 26.0924.
export function mcuVersion(swDate) {
  const date = swDate & 0xffff;
  let ver = byteToBcd((date >> 9) - 20) << 8;
  ver <<= 8;
  ver |= byteToBcd((date >> 5) & 15) << 8;
  ver |= byteToBcd(date & 31);
  const hi = ((ver >> 16) & 0xff).toString(16).padStart(2, '0');
  const lo = (ver & 0xffff).toString(16).padStart(4, '0');
  return `${hi}.${lo}`;
}

export function hex8(value) {
  return (value >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

// edlink imprime cada tensión como dos bytes en hexadecimal: 04.89, 02.50, 01.20, 03.06.
export function voltage(value) {
  const hi = ((value >> 8) & 0xff).toString(16).padStart(2, '0');
  const lo = (value & 0xff).toString(16).padStart(2, '0');
  return `${hi}.${lo}`;
}

export function fatWhen(date, time) {
  const month = (date >> 5) & 15;
  const day = date & 31;
  if (!month || !day) return '';
  const stamp = new Date(1980 + (date >> 9), month - 1, day, (time >> 11) & 31, (time >> 5) & 63, (time & 31) * 2);
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(stamp);
}

export function formatSize(size) {
  const n = Number(size);
  if (n < 1024) return `${n}\u00a0B`;
  if (n < 1048576) {
    const text = (n / 1024).toLocaleString('en-US', { maximumFractionDigits: 1 });
    return `${text}\u00a0KB`;
  }
  const text = (n / 1048576).toLocaleString('en-US', { maximumFractionDigits: 1 });
  return `${text}\u00a0MB`;
}

export function modeLabel(mode) {
  if (mode === 0xa1) return 'service';
  if (mode === 0xa0) return 'internal app';
  if (mode === 0xa3) return 'update';
  return `A${(mode & 0xf).toString(16)}`;
}

export function parseSysInfo(bytes) {
  if (bytes.length < 64) throw new Error('System info is incomplete.');
  return {
    serial: `${hex8(u32(bytes, 20))}.${hex8(u32(bytes, 24))}`,
    boots: u32(bytes, 28),
    games: u32(bytes, 32),
    mcu: mcuVersion(u16(bytes, 40)),
    device: bytes[50],
  };
}

export function parseVoltages(bytes) {
  if (bytes.length < 8) throw new Error('Voltage reading is incomplete.');
  return {
    v50: voltage(u16(bytes, 0)),
    v25: voltage(u16(bytes, 2)),
    v12: voltage(u16(bytes, 4)),
    battery: voltage(u16(bytes, 6)),
  };
}
