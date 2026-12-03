export const MEGA_VID = 0x38df;
export const FXPAK_VID = 0x1209;
export const FXPAK_PID = 0x5a22;

/** Clasifica un puerto Web Serial por VID/PID. FXPAK = sd2snes / 1209:* */
export function detectKind(port) {
  const info = port.getInfo?.() || {};
  return kindFromUsb(info.usbVendorId, info.usbProductId);
}

export function kindFromUsb(vid, pid) {
  if (vid === FXPAK_VID) return 'fxpak';
  if (vid === MEGA_VID) return 'mega';
  throw new Error(`Unknown USB cart (VID 0x${(vid ?? 0).toString(16)} PID 0x${(pid ?? 0).toString(16)}).`);
}

export function tryDetectKind(port) {
  try {
    return detectKind(port);
  } catch {
    return null;
  }
}

/** Ambos carts; FXPAK solo por VID para no excluir variantes de PID. */
export const SERIAL_FILTERS = [
  { usbVendorId: MEGA_VID },
  { usbVendorId: FXPAK_VID },
];

/**
 * Puertos ya autorizados en el navegador que son Mega o FXPAK/sd2snes.
 * Si solo hay uno, Connect puede usarlo sin diálogo (el banner Mega
 * desconectado no obliga a protocolo Mega).
 */
export async function listKnownCartPorts() {
  if (!navigator.serial?.getPorts) return [];
  const ports = await navigator.serial.getPorts();
  const known = [];
  for (const port of ports) {
    const kind = tryDetectKind(port);
    if (kind) known.push({ port, kind });
  }
  return known;
}

/** Elige un puerto: 1 conocido → ese; varios → null (pedir picker); 0 → null. */
export function pickSoleCart(known) {
  if (!known?.length) return null;
  if (known.length === 1) return known[0];
  return null;
}

export class CartLink {
  constructor(port) {
    this.port = port;
    this.reader = null;
    this.writer = null;
    this.buf = new Uint8Array(0);
    this.waiters = [];
    this.ended = null;
    this.pumping = null;
  }

  async open() {
    await this.port.open({ baudRate: 921600, bufferSize: 65536 });
    try {
      await this.port.setSignals({ dataTerminalReady: true, requestToSend: true });
    } catch {
      /* el navegador ya activa las líneas al abrir */
    }
    this.reader = this.port.readable.getReader();
    this.writer = this.port.writable.getWriter();
    this.pumping = this.pump();
  }

  async pump() {
    try {
      while (true) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value?.length) {
          const next = new Uint8Array(this.buf.length + value.length);
          next.set(this.buf);
          next.set(value, this.buf.length);
          this.buf = next;
          this.waiters.splice(0).forEach((wake) => wake());
        }
      }
    } catch (error) {
      this.ended = error;
      this.waiters.splice(0).forEach((wake) => wake());
    }
  }

  async write(bytes) {
    if (this.ended) throw this.ended;
    await this.writer.write(bytes);
  }

  async readExact(count, timeout = 4000) {
    while (this.buf.length < count) {
      if (this.ended) throw this.ended;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.waiters = this.waiters.filter((item) => item !== wake);
          reject(new Error('The cart did not respond. Check the USB cable.'));
        }, timeout);
        const wake = () => {
          clearTimeout(timer);
          if (this.ended) reject(this.ended);
          else resolve();
        };
        this.waiters.push(wake);
        if (this.buf.length >= count || this.ended) wake();
      });
    }
    const out = this.buf.slice(0, count);
    this.buf = this.buf.slice(count);
    return out;
  }

  discard() {
    this.buf = new Uint8Array(0);
  }

  async close() {
    try { await this.reader?.cancel(); } catch { /* ya cerrado */ }
    try { this.reader?.releaseLock(); } catch { /* ya cerrado */ }
    try { this.writer?.releaseLock(); } catch { /* ya cerrado */ }
    try { await this.port.close(); } catch { /* ya cerrado */ }
  }
}
