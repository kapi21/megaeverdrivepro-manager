import {
  FA_READ, FA_WRITE_NEW, assertCommand, decodeName, encodeName, fatWhen,
  formatSize, fsError, isSystemPath, modeLabel, parseSysInfo, parseVoltages, u16, u32,
} from '../protocol.js';

const CMD = {
  status: 0x10,
  mode: 0x11,
  vdc: 0x13,
  info: 0x26,
  status2: 0x40,
  dirLoad: 0xc5,
  dirSize: 0xc6,
  dirGet: 0xc8,
  open: 0xc9,
  read: 0xca,
  write: 0xcc,
  close: 0xce,
  mkdir: 0xd2,
  del: 0xd3,
};

function be16(value) {
  return Uint8Array.of((value >> 8) & 0xff, value & 0xff);
}

function be32(value) {
  return Uint8Array.of((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

export class MegaAdapter {
  constructor(link, hooks = {}) {
    this.kind = 'mega';
    this.label = 'Mega EverDrive PRO';
    this.supportsThemes = true;
    this.supportsBoot = false;
    this.supportsControl = false;
    this.link = link;
    this.onProgress = hooks.onProgress || (() => {});
    this.onStatus = hooks.onStatus || (() => {});
  }

  isProtectedPath(path) {
    return isSystemPath(path);
  }

  async tx(bytes) {
    await this.link.write(bytes);
  }

  async txCmd(code) {
    assertCommand(code);
    await this.tx(Uint8Array.of(0x2b, 0xd4, code, code ^ 0xff));
  }

  async txString(text) {
    const raw = encodeName(text);
    await this.tx(be16(raw.length));
    if (raw.length) await this.tx(raw);
  }

  async txData(bytes) {
    let offset = 0;
    while (offset < bytes.length) {
      let block = Math.min(bytes.length - offset, 4096);
      if (block === 512) block = 256;
      await this.tx(bytes.subarray(offset, offset + block));
      offset += block;
    }
  }

  async opStatus() {
    await this.txCmd(CMD.status);
    const key = (await this.link.readExact(1))[0];
    if (key === 0xa5) return (await this.link.readExact(1))[0];
    if (key === 0x5a) return (await this.link.readExact(3))[2];
    throw new Error('Unexpected response from the cart.');
  }

  async check() {
    const code = await this.opStatus();
    if (code !== 0) throw new Error(fsError(code));
  }

  async identify() {
    await this.tx(new Uint8Array(66));
    await new Promise((resolve) => setTimeout(resolve, 80));
    this.link.discard();
    await this.txCmd(CMD.status2);
    await this.txCmd(CMD.status);
    const id = await this.link.readExact(4);
    if (id[1] === 0x05 || id[1] === 0x06) await this.link.readExact(2);
    if (id[0] !== 0x5a || id[1] !== 0x05 || id[2] !== 0x18) {
      throw new Error('This port is not a Mega EverDrive PRO.');
    }
  }

  async getFacts() {
    await this.txCmd(CMD.mode);
    const mode = (await this.link.readExact(1))[0];
    await this.txCmd(CMD.info);
    const info = parseSysInfo(await this.link.readExact(64));
    if (info.device !== 0x18) throw new Error('Device info is not a Mega EverDrive PRO.');
    await this.txCmd(CMD.vdc);
    const rails = parseVoltages(await this.link.readExact(8));
    return {
      kind: 'mega',
      mode,
      modeText: modeLabel(mode),
      info,
      rails,
    };
  }

  async list(path) {
    await this.txCmd(CMD.dirLoad);
    await this.tx(Uint8Array.of(1));
    await this.txString(path);
    await this.check();
    await this.txCmd(CMD.dirSize);
    const count = u16(await this.link.readExact(2), 0);
    const found = [];
    for (let first = 0; first < count; first += 32) {
      const take = Math.min(32, count - first);
      await this.txCmd(CMD.dirGet);
      await this.tx(be16(first));
      await this.tx(be16(take));
      await this.tx(be16(255));
      for (let i = 0; i < take; i += 1) {
        const mark = (await this.link.readExact(1))[0];
        if (mark !== 0) throw new Error(fsError(mark));
        const head = await this.link.readExact(9);
        const nameLen = u16(await this.link.readExact(2), 0);
        if (nameLen > 512) throw new Error('File name is too long.');
        const name = decodeName(await this.link.readExact(nameLen));
        found.push({
          name,
          dir: Boolean(head[8] & 0x10),
          size: u32(head, 0),
          when: fatWhen(u16(head, 4), u16(head, 6)),
        });
      }
    }
    return found;
  }

  async fileOpen(path, mode) {
    if (mode !== FA_READ && mode !== FA_WRITE_NEW) throw new Error('File mode not allowed.');
    await this.txCmd(CMD.open);
    await this.tx(Uint8Array.of(mode));
    await this.txString(path);
    await this.check();
  }

  async fileClose() {
    await this.txCmd(CMD.close);
    await this.check();
  }

  async readFile(path, size, onChunk) {
    await this.fileOpen(path, FA_READ);
    try {
      await this.txCmd(CMD.read);
      await this.tx(be32(size));
      let left = size;
      let received = 0;
      while (left > 0) {
        const mark = (await this.link.readExact(1))[0];
        if (mark !== 0) throw new Error(fsError(mark));
        const block = Math.min(4096, left);
        const data = await this.link.readExact(block);
        await onChunk(data);
        left -= block;
        received += block;
        this.onProgress(received, size);
      }
    } finally {
      await this.fileClose();
    }
  }

  async writeFile(path, file, label = 'Uploading') {
    await this.fileOpen(path, FA_WRITE_NEW);
    try {
      await this.txCmd(CMD.write);
      await this.tx(be32(file.size));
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
        const out = new Uint8Array(Math.min(need, pendingLen));
        let filled = 0;
        while (filled < out.length) {
          const chunk = pending[0];
          const copy = Math.min(chunk.length, out.length - filled);
          out.set(chunk.subarray(0, copy), filled);
          filled += copy;
          if (copy === chunk.length) pending.shift();
          else pending[0] = chunk.subarray(copy);
        }
        pendingLen -= out.length;
        return out;
      };
      try {
        while (sent < file.size) {
          const mark = (await this.link.readExact(1))[0];
          if (mark !== 0) throw new Error(fsError(mark));
          const block = Math.min(1024, file.size - sent);
          await this.txData(await take(block));
          sent += block;
          this.onProgress(sent, file.size);
          this.onStatus(`${label} ${formatSize(sent)} of ${formatSize(file.size)}`);
        }
      } finally {
        reader.releaseLock();
      }
      await this.check();
    } finally {
      await this.fileClose();
    }
  }

  async mkdir(path) {
    await this.txCmd(CMD.mkdir);
    await this.txString(path);
    const code = await this.opStatus();
    if (code !== 0 && code !== 8) throw new Error(fsError(code));
    return code;
  }

  async ensureDir(path) {
    return this.mkdir(path);
  }

  async remove(path) {
    await this.txCmd(CMD.del);
    await this.txString(path);
    await this.check();
  }

  async boot() {
    throw new Error('Boot is not supported on Mega EverDrive PRO in this manager.');
  }
}
