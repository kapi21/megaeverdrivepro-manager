import {
  FA_READ, FA_WRITE_NEW, assertCommand, childPath, decodeName, encodeName, fatWhen,
  formatSize, fsError, isSystemPath, modeLabel, parseSysInfo, parseVoltages, u16, u32,
} from './protocol.js';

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

const THEMES_DIR = 'MEGA/themes';
const ACTIVE_THEME = 'MEGA/sys/theme.bgr';
const FACTORY_THEME_SIZE = 48384;
const PREVIEW_EXT = /\.(png|jpe?g|webp)$/i;

const $ = (id) => document.getElementById(id);
const connectBtn = $('connect');
const statusEl = $('status');
const rowsEl = $('rows');
const crumbsEl = $('crumbs');
const confirmDlg = $('confirm');
const themeListEl = $('theme-list');
const themePreviewImg = $('theme-preview-img');
const themePreviewHint = $('theme-preview-hint');
const themePreviewMeta = $('theme-preview-meta');

let link = null;
let directory = '';
let entries = [];
let chain = Promise.resolve();
let themeEntries = [];
let selectedTheme = null;
let previewObjectUrl = null;

function exclusive(task) {
  const run = chain.then(task, task);
  chain = run.then(() => {}, () => {});
  return run;
}

function setStatus(text, isError) {
  statusEl.textContent = text;
  statusEl.classList.toggle('is-error', Boolean(isError));
}

function setProgress(done, total) {
  const box = $('progress');
  const bar = $('progress-bar');
  if (!total || total <= 0) {
    box.hidden = true;
    bar.style.width = '0%';
    return;
  }
  box.hidden = false;
  bar.style.width = `${Math.min(100, Math.round((done / total) * 100))}%`;
}

function emptyRow(title, detail) {
  const row = document.createElement('tr');
  row.className = 'placeholder';
  row.innerHTML = `<td colspan="4"><div class="empty"><strong>${title}</strong><span>${detail}</span></div></td>`;
  return row;
}

function setBusy(busy) {
  const on = Boolean(link) && !busy;
  $('refresh').disabled = !on;
  $('upload').disabled = !on;
  $('folder-name').disabled = !on;
  $('mkdir-btn').disabled = !on;
  $('theme-files').disabled = !on;
  $('theme-refresh').disabled = !on;
  $('theme-restore').disabled = !on;
  $('theme-apply').disabled = !on || !selectedTheme;
  connectBtn.disabled = busy;
  connectBtn.textContent = link ? 'Disconnect' : 'Connect';
  if (!busy) setProgress(0, 0);
}

function revokePreviewUrl() {
  if (previewObjectUrl) {
    URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = null;
  }
}

function clearThemeSelection() {
  selectedTheme = null;
  revokePreviewUrl();
  themePreviewImg.hidden = true;
  themePreviewImg.removeAttribute('src');
  themePreviewHint.hidden = false;
  themePreviewHint.textContent = link
    ? 'Select a theme to preview.'
    : 'Connect the cart to list themes on the SD card.';
  themePreviewMeta.textContent = '';
  $('theme-apply').disabled = true;
  themeListEl.querySelectorAll('.theme-item.is-selected').forEach((el) => {
    el.classList.remove('is-selected');
  });
}

function paintThemeList() {
  themeListEl.replaceChildren();
  if (!link) {
    const empty = document.createElement('p');
    empty.className = 'theme-empty';
    empty.textContent = 'Connect the cart to list themes on the SD card.';
    themeListEl.append(empty);
    return;
  }
  if (!themeEntries.length) {
    const empty = document.createElement('p');
    empty.className = 'theme-empty';
    empty.textContent = 'No .bgr themes in MEGA/themes. Add one from your PC.';
    themeListEl.append(empty);
    return;
  }
  for (const entry of themeEntries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'theme-item';
    button.setAttribute('role', 'option');
    button.dataset.name = entry.name;
    if (selectedTheme?.name === entry.name && selectedTheme?.source === 'sd') {
      button.classList.add('is-selected');
    }
    const name = document.createElement('span');
    name.className = 'theme-item-name';
    name.textContent = entry.name;
    const meta = document.createElement('span');
    meta.className = 'theme-item-meta';
    meta.textContent = entry.previewName ? `${formatSize(entry.size)} · preview` : formatSize(entry.size);
    button.append(name, meta);
    button.addEventListener('click', () => selectSdTheme(entry));
    themeListEl.append(button);
  }
}

function showPreview(url, hint) {
  revokePreviewUrl();
  if (url) {
    previewObjectUrl = url.startsWith('blob:') ? url : null;
    themePreviewImg.src = url;
    themePreviewImg.hidden = false;
    themePreviewHint.hidden = true;
  } else {
    themePreviewImg.hidden = true;
    themePreviewImg.removeAttribute('src');
    themePreviewHint.hidden = false;
    themePreviewHint.textContent = hint || 'No preview image for this theme.';
  }
}

async function loadSdThemePreview(entry) {
  selectedTheme = {
    source: 'sd',
    name: entry.name,
    size: entry.size,
    previewName: entry.previewName || null,
  };
  paintThemeList();
  themePreviewMeta.textContent = `${entry.name} · ${formatSize(entry.size)} · on SD`;
  $('theme-apply').disabled = !link;
  if (!entry.previewName) {
    showPreview(null, 'No preview image next to this .bgr on the card.');
    return;
  }
  showPreview(null, 'Loading preview…');
  const bytes = await readFileBytes(childPath(THEMES_DIR, entry.previewName), entry.previewSize || 0);
  const url = URL.createObjectURL(new Blob([bytes]));
  if (selectedTheme?.name !== entry.name || selectedTheme?.source !== 'sd') {
    URL.revokeObjectURL(url);
    return;
  }
  showPreview(url);
}

function selectSdTheme(entry) {
  return exclusive(async () => {
    if (!link) return;
    setBusy(true);
    try {
      await loadSdThemePreview(entry);
      setStatus(`Selected ${entry.name}`);
    } catch (error) {
      showPreview(null, `Preview failed: ${error.message}`);
      setStatus(error.message, true);
      await dropLink();
    } finally {
      setBusy(false);
    }
  });
}

function baseName(fileName) {
  return String(fileName || '').replace(/\.[^.]+$/, '');
}

function pickThemeBundle(fileList) {
  const files = [...fileList];
  const bgr = files.find((file) => /\.bgr$/i.test(file.name));
  if (!bgr) throw new Error('Pick a .bgr theme file (you can also include a PNG for preview).');
  const stem = baseName(bgr.name).toLowerCase();
  const preview = files.find((file) => {
    if (!PREVIEW_EXT.test(file.name)) return false;
    const name = file.name.toLowerCase();
    return baseName(name) === stem || name.startsWith('tileset');
  }) || files.find((file) => PREVIEW_EXT.test(file.name));
  return { bgr, preview: preview || null };
}

class CartLink {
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

function be16(value) {
  return Uint8Array.of((value >> 8) & 0xff, value & 0xff);
}

function be32(value) {
  return Uint8Array.of((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

async function tx(bytes) {
  await link.write(bytes);
}

async function txCmd(code) {
  assertCommand(code);
  await tx(Uint8Array.of(0x2b, 0xd4, code, code ^ 0xff));
}

async function txString(text) {
  const raw = encodeName(text);
  await tx(be16(raw.length));
  if (raw.length) await tx(raw);
}

async function txData(bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    let block = Math.min(bytes.length - offset, 4096);
    if (block === 512) block = 256;
    await tx(bytes.subarray(offset, offset + block));
    offset += block;
  }
}

async function opStatus() {
  await txCmd(CMD.status);
  const key = (await link.readExact(1))[0];
  if (key === 0xa5) return (await link.readExact(1))[0];
  if (key === 0x5a) return (await link.readExact(3))[2];
  throw new Error('Unexpected response from the cart.');
}

async function check() {
  const code = await opStatus();
  if (code !== 0) throw new Error(fsError(code));
}

async function identify() {
  await tx(new Uint8Array(66));
  await new Promise((resolve) => setTimeout(resolve, 80));
  link.discard();
  await txCmd(CMD.status2);
  await txCmd(CMD.status);
  const id = await link.readExact(4);
  if (id[1] === 0x05 || id[1] === 0x06) await link.readExact(2);
  if (id[0] !== 0x5a || id[1] !== 0x05 || id[2] !== 0x18) {
    throw new Error('This port is not a Mega EverDrive PRO.');
  }
}

async function readFacts() {
  await txCmd(CMD.mode);
  const mode = (await link.readExact(1))[0];
  await txCmd(CMD.info);
  const info = parseSysInfo(await link.readExact(64));
  if (info.device !== 0x18) throw new Error('Device info is not a Mega EverDrive PRO.');
  await txCmd(CMD.vdc);
  const rails = parseVoltages(await link.readExact(8));
  return { mode, info, rails };
}

async function listDir(path) {
  await txCmd(CMD.dirLoad);
  await tx(Uint8Array.of(1));
  await txString(path);
  await check();
  await txCmd(CMD.dirSize);
  const count = u16(await link.readExact(2), 0);
  const found = [];
  for (let first = 0; first < count; first += 32) {
    const take = Math.min(32, count - first);
    await txCmd(CMD.dirGet);
    await tx(be16(first));
    await tx(be16(take));
    await tx(be16(255));
    for (let i = 0; i < take; i += 1) {
      const mark = (await link.readExact(1))[0];
      if (mark !== 0) throw new Error(fsError(mark));
      const head = await link.readExact(9);
      const nameLen = u16(await link.readExact(2), 0);
      if (nameLen > 512) throw new Error('File name is too long.');
      const name = decodeName(await link.readExact(nameLen));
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

async function fileOpen(path, mode) {
  if (mode !== FA_READ && mode !== FA_WRITE_NEW) throw new Error('File mode not allowed.');
  await txCmd(CMD.open);
  await tx(Uint8Array.of(mode));
  await txString(path);
  await check();
}

async function fileClose() {
  await txCmd(CMD.close);
  await check();
}

async function fileRead(size, onChunk) {
  await txCmd(CMD.read);
  await tx(be32(size));
  let left = size;
  while (left > 0) {
    const mark = (await link.readExact(1))[0];
    if (mark !== 0) throw new Error(fsError(mark));
    const block = Math.min(4096, left);
    const data = await link.readExact(block);
    await onChunk(data);
    left -= block;
  }
}

async function fileWrite(file, label = 'Uploading') {
  await txCmd(CMD.write);
  await tx(be32(file.size));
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
      const mark = (await link.readExact(1))[0];
      if (mark !== 0) throw new Error(fsError(mark));
      const block = Math.min(1024, file.size - sent);
      await txData(await take(block));
      sent += block;
      setProgress(sent, file.size);
      setStatus(`${label} ${formatSize(sent)} of ${formatSize(file.size)}`);
    }
  } finally {
    reader.releaseLock();
  }
  await check();
}

async function ensureDir(path) {
  await txCmd(CMD.mkdir);
  await txString(path);
  const code = await opStatus();
  if (code !== 0 && code !== 8) throw new Error(fsError(code));
}

async function ensureThemesFolder() {
  await ensureDir('MEGA');
  await ensureDir(THEMES_DIR);
}

async function putBlob(path, blob, label) {
  await fileOpen(path, FA_WRITE_NEW);
  try {
    await fileWrite(blob, label);
  } finally {
    await fileClose();
  }
}

async function readFileBytes(path, size) {
  const chunks = [];
  let received = 0;
  await fileOpen(path, FA_READ);
  try {
    await fileRead(size, async (data) => {
      chunks.push(data);
      received += data.length;
      setProgress(received, size);
    });
  } finally {
    await fileClose();
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function matchPreview(themeName, files) {
  const stem = baseName(themeName).toLowerCase();
  return files.find((entry) => !entry.dir && PREVIEW_EXT.test(entry.name)
    && baseName(entry.name).toLowerCase() === stem) || null;
}

async function refreshThemes() {
  return exclusive(async () => {
    if (!link) return;
    setBusy(true);
    setStatus('Reading themes…');
    try {
      await ensureThemesFolder();
      const listed = await listDir(THEMES_DIR);
      const images = listed.filter((entry) => !entry.dir && PREVIEW_EXT.test(entry.name));
      themeEntries = listed
        .filter((entry) => !entry.dir && /\.bgr$/i.test(entry.name))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
        .map((entry) => {
          const preview = matchPreview(entry.name, images);
          return {
            name: entry.name,
            size: entry.size,
            previewName: preview?.name || null,
            previewSize: preview?.size || 0,
          };
        });
      if (selectedTheme?.source === 'sd' && !themeEntries.some((entry) => entry.name === selectedTheme.name)) {
        clearThemeSelection();
      }
      paintThemeList();
      setStatus(themeEntries.length
        ? `${themeEntries.length} theme${themeEntries.length === 1 ? '' : 's'} in MEGA/themes`
        : 'No themes in MEGA/themes yet.');
    } catch (error) {
      setStatus(error.message, true);
      await dropLink();
    } finally {
      setBusy(false);
    }
  });
}

async function uploadThemeFiles(fileList) {
  let bundle;
  try {
    bundle = pickThemeBundle(fileList);
  } catch (error) {
    setStatus(error.message, true);
    return;
  }
  const { bgr, preview } = bundle;
  const previewName = preview
    ? `${baseName(bgr.name)}${preview.name.slice(preview.name.lastIndexOf('.'))}`
    : null;
  return exclusive(async () => {
    if (!link) return;
    setBusy(true);
    try {
      await ensureThemesFolder();
      const listed = await listDir(THEMES_DIR);
      if (listed.some((entry) => entry.name === bgr.name && !entry.dir)) {
        const ok = window.confirm(`${bgr.name} already exists in MEGA/themes. Replace it?`);
        if (!ok) {
          setBusy(false);
          return;
        }
      }
      setStatus(`Installing ${bgr.name}…`);
      await putBlob(childPath(THEMES_DIR, bgr.name), bgr, 'Uploading');
      if (preview && previewName) {
        await putBlob(childPath(THEMES_DIR, previewName), preview, 'Uploading preview');
      }
      const listedAfter = await listDir(THEMES_DIR);
      const images = listedAfter.filter((entry) => !entry.dir && PREVIEW_EXT.test(entry.name));
      themeEntries = listedAfter
        .filter((entry) => !entry.dir && /\.bgr$/i.test(entry.name))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
        .map((entry) => {
          const image = matchPreview(entry.name, images);
          return {
            name: entry.name,
            size: entry.size,
            previewName: image?.name || null,
            previewSize: image?.size || 0,
          };
        });
      paintThemeList();
      const installed = themeEntries.find((entry) => entry.name === bgr.name);
      if (installed) await loadSdThemePreview(installed);
      else if (preview) {
        selectedTheme = { source: 'pc', name: bgr.name, size: bgr.size, file: bgr };
        showPreview(URL.createObjectURL(preview));
        themePreviewMeta.textContent = `${bgr.name} · ${formatSize(bgr.size)} · from PC`;
        $('theme-apply').disabled = false;
      }
      setStatus(preview
        ? `Installed ${bgr.name} with preview image.`
        : `Installed ${bgr.name}. No preview image was provided.`);
    } catch (error) {
      setStatus(error.message, true);
      await dropLink();
    } finally {
      setBusy(false);
    }
  });
}

async function applySelectedTheme() {
  if (!selectedTheme || !link) return;
  const ok = window.confirm(
    `Apply ${selectedTheme.name} as the cart menu theme?\nThis overwrites MEGA/sys/theme.bgr.`,
  );
  if (!ok) return;
  return exclusive(async () => {
    if (!link || !selectedTheme) return;
    setBusy(true);
    try {
      await ensureDir('MEGA');
      await ensureDir('MEGA/sys');
      let blob;
      if (selectedTheme.source === 'pc' && selectedTheme.file) {
        blob = selectedTheme.file;
      } else {
        setStatus(`Reading ${selectedTheme.name}…`);
        const bytes = await readFileBytes(
          childPath(THEMES_DIR, selectedTheme.name),
          selectedTheme.size,
        );
        blob = new Blob([bytes]);
      }
      setStatus(`Applying ${selectedTheme.name}…`);
      await putBlob(ACTIVE_THEME, blob, 'Applying');
      setStatus(`Applied ${selectedTheme.name}. Reboot the console menu to see it.`);
    } catch (error) {
      setStatus(error.message, true);
      await dropLink();
    } finally {
      setBusy(false);
    }
  });
}

async function restoreFactoryTheme() {
  if (!link) return;
  const ok = window.confirm(
    'Restore the factory Mega EverDrive menu theme?\nThis overwrites MEGA/sys/theme.bgr with the stock file.',
  );
  if (!ok) return;
  return exclusive(async () => {
    if (!link) return;
    setBusy(true);
    try {
      await ensureDir('MEGA');
      await ensureDir('MEGA/sys');
      const blob = new Blob([new Uint8Array(FACTORY_THEME_SIZE)]);
      setStatus('Restoring factory theme…');
      await putBlob(ACTIVE_THEME, blob, 'Restoring');
      setStatus('Factory theme restored. Reboot the console menu to see it.');
    } catch (error) {
      setStatus(error.message, true);
      await dropLink();
    } finally {
      setBusy(false);
    }
  });
}

function paintFacts(facts) {
  $('serial').textContent = facts.info.serial;
  $('mcu').textContent = facts.info.mcu;
  $('mode').textContent = modeLabel(facts.mode);
  $('battery').textContent = facts.rails.battery;
  $('v50').textContent = facts.rails.v50;
  $('v25').textContent = facts.rails.v25;
  $('v12').textContent = facts.rails.v12;
  $('boots').textContent = facts.info.boots.toLocaleString('en-US');
  $('games').textContent = facts.info.games.toLocaleString('en-US');
  $('where').textContent = 'Connected';
  $('where').classList.add('is-on');
}

function paintCrumbs() {
  const parts = directory ? directory.split('/') : [];
  crumbsEl.replaceChildren();
  const root = document.createElement('button');
  root.type = 'button';
  root.className = 'banner-btn' + (parts.length ? '' : ' is-current');
  root.textContent = 'Root';
  root.disabled = !link || directory === '';
  root.addEventListener('click', () => openDir(''));
  crumbsEl.append(root);
  let walked = '';
  parts.forEach((part, index) => {
    walked = walked ? `${walked}/${part}` : part;
    const target = walked;
    const mark = document.createElement('span');
    mark.textContent = '/';
    const button = document.createElement('button');
    button.type = 'button';
    const current = index === parts.length - 1;
    button.className = 'banner-btn' + (current ? ' is-current' : '');
    button.textContent = part;
    button.disabled = !link || current;
    button.addEventListener('click', () => openDir(target));
    crumbsEl.append(mark, button);
  });
}

function paintGuard() {
  const guard = $('guard');
  guard.textContent = isSystemPath(directory)
    ? 'MEGA is a system folder. Nothing can be deleted here.'
    : '';
}

function paintRows() {
  paintGuard();
  rowsEl.replaceChildren();
  if (!entries.length) {
    rowsEl.append(emptyRow('Empty folder', 'Upload a file or create a folder here.'));
    return;
  }
  for (const entry of entries) {
    const path = childPath(directory, entry.name);
    const locked = isSystemPath(path);
    const row = document.createElement('tr');
    if (locked) row.className = 'system';
    const name = document.createElement('td');
    const label = document.createElement('div');
    label.className = 'cell';
    if (entry.dir) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'name';
      button.textContent = entry.name;
      button.addEventListener('click', () => openDir(path));
      label.append(button);
    } else {
      label.textContent = entry.name;
    }
    if (locked) {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = 'System';
      label.append(tag);
    }
    name.append(label);
    const size = document.createElement('td');
    size.className = 'num';
    size.textContent = entry.dir ? '' : formatSize(entry.size);
    const when = document.createElement('td');
    when.className = 'col-date';
    when.textContent = entry.when;
    const actions = document.createElement('td');
    actions.className = 'num';
    const box = document.createElement('div');
    box.className = 'row-actions';
    if (!entry.dir) {
      const down = document.createElement('button');
      down.type = 'button';
      down.textContent = 'Download';
      down.addEventListener('click', () => download(entry));
      box.append(down);
    }
    if (!locked) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Delete';
      remove.addEventListener('click', () => removeEntry(entry));
      box.append(remove);
    }
    actions.append(box);
    row.append(name, size, when, actions);
    rowsEl.append(row);
  }
}

function clearFacts() {
  for (const id of ['serial', 'mcu', 'mode', 'battery', 'v50', 'v25', 'v12', 'boots', 'games']) {
    $(id).textContent = 'n/a';
  }
  $('where').textContent = 'Disconnected';
  $('where').classList.remove('is-on');
  $('guard').textContent = '';
  setProgress(0, 0);
  directory = '';
  entries = [];
  themeEntries = [];
  clearThemeSelection();
  paintThemeList();
  paintCrumbs();
  rowsEl.replaceChildren();
  rowsEl.append(emptyRow('No folder open', 'Connect the Mega EverDrive PRO to browse the card.'));
}

async function openDir(path) {
  return exclusive(async () => {
    if (!link) return;
    setBusy(true);
    setStatus('Reading folder…');
    try {
      directory = path;
      entries = await listDir(path);
      paintCrumbs();
      paintRows();
      setStatus(entries.length ? `${entries.length} items` : 'This folder is empty.');
    } catch (error) {
      setStatus(error.message, true);
      await dropLink();
    } finally {
      setBusy(false);
    }
  });
}

async function dropLink() {
  const current = link;
  link = null;
  if (current) await current.close();
  clearFacts();
  setBusy(false);
}

async function connect() {
  if (!('serial' in navigator)) {
    setStatus('This browser cannot open serial ports. Use Chrome or Edge.', true);
    return;
  }
  connectBtn.disabled = true;
  if (link) {
    await dropLink();
    setStatus('Disconnected.');
    return;
  }
  let port;
  try {
    port = await navigator.serial.requestPort({ filters: [{ usbVendorId: 0x38df }] });
  } catch (error) {
    if (error.name !== 'NotFoundError') setStatus(error.message, true);
    setBusy(false);
    return;
  }
  link = new CartLink(port);
  setBusy(true);
  setStatus('Connecting…');
  try {
    await link.open();
    await identify();
    paintFacts(await readFacts());
    directory = '';
    entries = await listDir('');
    paintCrumbs();
    paintRows();
    try {
      await ensureThemesFolder();
      const listed = await listDir(THEMES_DIR);
      const images = listed.filter((entry) => !entry.dir && PREVIEW_EXT.test(entry.name));
      themeEntries = listed
        .filter((entry) => !entry.dir && /\.bgr$/i.test(entry.name))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
        .map((entry) => {
          const preview = matchPreview(entry.name, images);
          return {
            name: entry.name,
            size: entry.size,
            previewName: preview?.name || null,
            previewSize: preview?.size || 0,
          };
        });
    } catch {
      themeEntries = [];
    }
    clearThemeSelection();
    paintThemeList();
    setStatus(entries.length ? `${entries.length} items in root` : 'Root is empty.');
  } catch (error) {
    await dropLink();
    setStatus(error.message, true);
  } finally {
    setBusy(false);
  }
}

async function download(entry) {
  const path = childPath(directory, entry.name);
  let writable = null;
  let handle = null;
  if (window.showSaveFilePicker) {
    try {
      handle = await window.showSaveFilePicker({ suggestedName: entry.name });
      writable = await handle.createWritable();
    } catch (error) {
      if (error.name === 'AbortError') return;
      setStatus(error.message, true);
      return;
    }
  }
  return exclusive(async () => {
    if (!link) return;
    setBusy(true);
    const chunks = [];
    let received = 0;
    try {
      await fileOpen(path, FA_READ);
      try {
        await fileRead(entry.size, async (data) => {
          if (writable) await writable.write(data);
          else chunks.push(data);
          received += data.length;
          setProgress(received, entry.size);
          setStatus(`Downloading ${formatSize(received)} of ${formatSize(entry.size)}`);
        });
      } finally {
        await fileClose();
      }
      if (writable) {
        await writable.close();
        writable = null;
      } else {
        const blob = new Blob(chunks);
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = entry.name;
        anchor.click();
        URL.revokeObjectURL(url);
      }
      setStatus(`Downloaded ${entry.name}`);
    } catch (error) {
      if (writable) {
        try { await writable.abort(); } catch { /* el archivo local queda sin cerrar */ }
      }
      setStatus(error.message, true);
      await dropLink();
    } finally {
      setBusy(false);
    }
  });
}

async function upload(file) {
  if (!file || !link) return;
  let path;
  try {
    path = childPath(directory, file.name);
  } catch (error) {
    setStatus(error.message, true);
    return;
  }
  if (entries.some((entry) => entry.name === file.name && !entry.dir)) {
    const ok = window.confirm(`${file.name} already exists. Replace it on the card?`);
    if (!ok) return;
  }
  return exclusive(async () => {
    if (!link) return;
    setBusy(true);
    try {
      await fileOpen(path, FA_WRITE_NEW);
      try {
        await fileWrite(file);
      } finally {
        await fileClose();
      }
      entries = await listDir(directory);
      paintRows();
      setStatus(`Uploaded ${file.name}`);
    } catch (error) {
      setStatus(error.message, true);
      await dropLink();
    } finally {
      setBusy(false);
    }
  });
}

async function makeDir(name) {
  let path;
  try {
    path = childPath(directory, name.trim());
  } catch (error) {
    setStatus(error.message, true);
    return;
  }
  return exclusive(async () => {
    if (!link) return;
    setBusy(true);
    try {
      await txCmd(CMD.mkdir);
      await txString(path);
      const code = await opStatus();
      if (code !== 0 && code !== 8) throw new Error(fsError(code));
      entries = await listDir(directory);
      paintRows();
      $('folder-name').value = '';
      setStatus(code === 8 ? 'Folder already exists.' : `Created ${name.trim()}`);
    } catch (error) {
      setStatus(error.message, true);
      await dropLink();
    } finally {
      setBusy(false);
    }
  });
}

let pendingDelete = null;

function removeEntry(entry) {
  const path = childPath(directory, entry.name);
  if (isSystemPath(path)) {
    setStatus('MEGA is the cart system folder. It cannot be deleted.', true);
    return;
  }
  pendingDelete = { path, name: entry.name };
  $('confirm-text').textContent = entry.dir
    ? `You are about to delete folder ${entry.name}.`
    : `You are about to delete ${entry.name}.`;
  $('confirm-name').value = '';
  $('confirm-ok').disabled = true;
  confirmDlg.showModal();
  $('confirm-name').focus();
}

async function commitDelete() {
  const pending = pendingDelete;
  pendingDelete = null;
  if (!pending || isSystemPath(pending.path)) return;
  await exclusive(async () => {
    if (!link) return;
    setBusy(true);
    try {
      if (isSystemPath(pending.path)) throw new Error('MEGA is the cart system folder. It cannot be deleted.');
      await txCmd(CMD.del);
      await txString(pending.path);
      await check();
      entries = await listDir(directory);
      paintRows();
      setStatus(`Deleted ${pending.name}`);
    } catch (error) {
      setStatus(error.message, true);
      await dropLink();
    } finally {
      setBusy(false);
    }
  });
}

$('confirm-name').addEventListener('input', () => {
  $('confirm-ok').disabled = !pendingDelete || $('confirm-name').value !== pendingDelete.name;
});
confirmDlg.addEventListener('close', () => {
  const typed = $('confirm-name').value;
  const pending = pendingDelete;
  if (confirmDlg.returnValue !== 'ok' || !pending || typed !== pending.name) {
    pendingDelete = null;
    return;
  }
  commitDelete();
});

connectBtn.addEventListener('click', () => { connect(); });
$('refresh').addEventListener('click', () => { openDir(directory); });
$('upload').addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (file) upload(file);
});
$('mkdir').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = $('folder-name').value;
  if (name.trim()) makeDir(name);
});
$('theme-refresh').addEventListener('click', () => { refreshThemes(); });
$('theme-restore').addEventListener('click', () => { restoreFactoryTheme(); });
$('theme-apply').addEventListener('click', () => { applySelectedTheme(); });
$('theme-files').addEventListener('change', (event) => {
  const files = event.target.files;
  event.target.value = '';
  if (files?.length) uploadThemeFiles(files);
});

paintThemeList();

if (!('serial' in navigator)) {
  setStatus('This browser cannot open serial ports. Open it in Chrome or Edge.', true);
  connectBtn.disabled = true;
}
