import {
  BLOCK, OP, checkResponse, isFxpakSystemPath, makeCmd,
  normalizeFxpakPath, paddedSize, parseInfo, parseLsSimple,
} from '../protocol-fxpak.js';
import { formatSize } from '../protocol.js';

export class FxpakAdapter {
  constructor(link, hooks = {}) {
    this.kind = 'fxpak';
    this.label = 'FXPAK PRO';
    this.supportsThemes = false;
    this.supportsBoot = true;
    this.supportsControl = true; // Reset / Menu — sin POWER_CYCLE ni flash
    this.link = link;
    this.onProgress = hooks.onProgress || (() => {});
    this.onStatus = hooks.onStatus || (() => {});
  }

  isProtectedPath(path) {
    return isFxpakSystemPath(path);
  }

  toDevicePath(uiPath) {
    return normalizeFxpakPath(uiPath);
  }

  async cmd(opcode, opts = {}) {
    await this.link.write(makeCmd(opcode, opts));
    const rsp = await this.link.readExact(BLOCK, 15000);
    return { size: checkResponse(rsp, this.label), pkt: rsp };
  }

  async identify() {
    try {
      const info = await this.getFacts();
      if (!info.version && !info.device) {
        throw new Error('Empty FXPAK info.');
      }
      return info;
    } catch (error) {
      const detail = error?.message ? ` (${error.message})` : '';
      throw new Error(
        `FXPAK did not respond. Power on the SNES and use the data micro-USB.${detail}`,
      );
    }
  }

  async getFacts() {
    await this.link.write(makeCmd(OP.INFO));
    const rsp = await this.link.readExact(BLOCK, 15000);
    const info = parseInfo(rsp);
    const rom = info.rom || '(menu)';
    const inMenu = !rom || /menu\.bin$/i.test(rom) || rom === '(menu)';
    return {
      kind: 'fxpak',
      version: info.version || 'n/a',
      device: info.device || 'n/a',
      rom: inMenu ? '(menu)' : rom,
      features: info.features,
      cfg: info.cfg,
      featureList: info.featureList,
      cfgList: info.cfgList,
      featuresText: info.featureList.length ? info.featureList.join(', ') : 'none',
      cfgText: info.cfgList.length ? info.cfgList.join(', ') : 'none',
    };
  }

  async list(uiPath) {
    const path = this.toDevicePath(uiPath);
    // Firmware 1.11.x ignores extended fiFlags and returns type+name\\0.
    await this.cmd(OP.LS, { path, fiFlags: 0 });
    const chunks = [];
    while (chunks.length < 256) {
      chunks.push(await this.link.readExact(BLOCK, 15000));
      try {
        return parseLsSimple(concat(chunks)).sort(sortEntries);
      } catch (error) {
        if (!String(error.message).includes('incomplete') && !String(error.message).includes('truncated')) {
          throw error;
        }
      }
    }
    throw new Error('FXPAK LS: listing too large.');
  }

  async readFile(uiPath, size, onChunk) {
    const path = this.toDevicePath(uiPath);
    const { size: remoteSize } = await this.cmd(OP.GET, { path });
    const total = size || remoteSize;
    const padded = paddedSize(total);
    let received = 0;
    let emitted = 0;
    while (received < padded) {
      const block = await this.link.readExact(BLOCK, 15000);
      received += block.length;
      const useful = Math.min(BLOCK, total - emitted);
      if (useful > 0) {
        const slice = useful === BLOCK ? block : block.subarray(0, useful);
        await onChunk(slice);
        emitted += useful;
        this.onProgress(emitted, total);
        this.onStatus(`Downloading ${formatSize(emitted)} of ${formatSize(total)}`);
      }
    }
  }

  async writeFile(uiPath, file, label = 'Uploading') {
    const path = this.toDevicePath(uiPath);
    const size = file.size;
    await this.cmd(OP.PUT, { path, size });
    const reader = file.stream().getReader();
    const pending = [];
    let pendingLen = 0;
    let sent = 0;
    const take = async (need) => {
      while (pendingLen < need) {
        const { value, done } = await reader.read();
        if (done) break;
        pending.push(value);
        pendingLen += value.length;
      }
      const out = new Uint8Array(need);
      let filled = 0;
      while (filled < need && pendingLen > 0) {
        const chunk = pending[0];
        const copy = Math.min(chunk.length, need - filled);
        out.set(chunk.subarray(0, copy), filled);
        filled += copy;
        if (copy === chunk.length) pending.shift();
        else pending[0] = chunk.subarray(copy);
        pendingLen -= copy;
      }
      return out;
    };
    try {
      const padded = paddedSize(size);
      while (sent < padded) {
        const block = await take(BLOCK);
        await this.link.write(block);
        sent += BLOCK;
        const shown = Math.min(sent, size);
        this.onProgress(shown, size);
        this.onStatus(`${label} ${formatSize(shown)} of ${formatSize(size)}`);
      }
    } finally {
      reader.releaseLock();
    }
    // Resync like send_fxpak.py after PutFile.
    await this.getFacts();
  }

  async mkdir(uiPath) {
    await this.cmd(OP.MKDIR, { path: this.toDevicePath(uiPath) });
    return 0;
  }

  async remove(uiPath) {
    await this.cmd(OP.RM, { path: this.toDevicePath(uiPath) });
  }

  async boot(uiPath) {
    await this.cmd(OP.BOOT, { path: this.toDevicePath(uiPath) });
  }

  /** Soft-reset del juego en curso (no toca firmware ni SD). */
  async reset() {
    await this.cmd(OP.RESET);
  }

  /** Vuelve al menú del cartucho (no toca firmware). */
  async menu() {
    await this.cmd(OP.MENU_RESET);
  }
}

function concat(chunks) {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function sortEntries(a, b) {
  if (a.dir !== b.dir) return a.dir ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
}
