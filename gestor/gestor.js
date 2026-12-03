import { childPath, formatSize } from './protocol.js';
import { CartLink, SERIAL_FILTERS, detectKind, listKnownCartPorts, pickSoleCart } from './cart.js';
import { MegaAdapter } from './adapters/mega.js';
import { FxpakAdapter } from './adapters/fxpak.js';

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
const themesSection = $('themes');
const factsMega = $('facts-mega');
const fxpakPanel = $('fxpak-panel');
const brandMark = $('brand-mark');
const brandTitle = $('brand-title');
const brandLede = $('brand-lede');
const deskFoot = $('desk-foot');
const bootUpload = $('boot-upload');

const BRAND = {
  mega: {
    mark: '../images/MegaEverdrive-PageHeader-logo-mod.png',
    markAlt: 'Mega Everdrive',
    titleHtml: 'PRO <span>by Krikzz</span>',
    lede: 'SD file manager. Firmware untouched.',
    foot: 'For Mega Drive · SD management only',
  },
  fxpak: {
    mark: '../images/FXPAK.jpg',
    markAlt: 'FXPAK PRO',
    titleHtml: 'FXPAK <span>PRO</span>',
    lede: 'SD + Boot over USB. Firmware untouched.',
    foot: 'For SNES · SD management + Boot',
  },
};

let link = null;
let adapter = null;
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

function hooks() {
  return { onProgress: setProgress, onStatus: setStatus };
}

function setBusy(busy) {
  const on = Boolean(link) && !busy;
  $('refresh').disabled = !on;
  $('upload').disabled = !on;
  $('folder-name').disabled = !on;
  $('mkdir-btn').disabled = !on;
  if (bootUpload) bootUpload.disabled = !on || !adapter?.supportsBoot;
  $('theme-files').disabled = !on || !adapter?.supportsThemes;
  $('theme-refresh').disabled = !on || !adapter?.supportsThemes;
  $('theme-restore').disabled = !on || !adapter?.supportsThemes;
  $('theme-apply').disabled = !on || !adapter?.supportsThemes || !selectedTheme;
  const ctrl = Boolean(on && adapter?.supportsControl);
  $('fx-menu').disabled = !ctrl;
  $('fx-reset').disabled = !ctrl;
  $('fx-info').disabled = !ctrl;
  connectBtn.disabled = busy;
  connectBtn.textContent = link ? 'Disconnect' : 'Connect';
  if (!busy) setProgress(0, 0);
}

function applyBrand(kind) {
  const brand = BRAND[kind] || BRAND.mega;
  brandMark.src = brand.mark;
  brandMark.alt = brand.markAlt;
  brandTitle.innerHTML = brand.titleHtml;
  brandLede.textContent = brand.lede;
  deskFoot.textContent = brand.foot;
  document.title = kind === 'fxpak' ? 'FXPAK PRO Manager' : 'Mega EverDrive PRO';
}

function showFactsPanel(kind) {
  factsMega.hidden = kind !== 'mega';
  fxpakPanel.hidden = kind !== 'fxpak';
  // Themes solo Mega ED; con FXPAK PRO la sección no existe en pantalla.
  themesSection.hidden = kind !== 'mega';
  themesSection.setAttribute('aria-hidden', kind !== 'mega' ? 'true' : 'false');
  $('boot-upload-wrap').hidden = kind !== 'fxpak';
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
  if (!link || !adapter?.supportsThemes) {
    const empty = document.createElement('p');
    empty.className = 'theme-empty';
    empty.textContent = 'Connect the Mega EverDrive PRO to list themes on the SD card.';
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

async function readFileBytes(path, size) {
  const chunks = [];
  let received = 0;
  await adapter.readFile(path, size, async (data) => {
    chunks.push(data);
    received += data.length;
  });
  const out = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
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

function matchPreview(themeName, files) {
  const stem = baseName(themeName).toLowerCase();
  return files.find((entry) => !entry.dir && PREVIEW_EXT.test(entry.name)
    && baseName(entry.name).toLowerCase() === stem) || null;
}

async function ensureThemesFolder() {
  await adapter.ensureDir('MEGA');
  await adapter.ensureDir(THEMES_DIR);
}

async function putBlob(path, blob, label) {
  await adapter.writeFile(path, blob, label);
}

async function refreshThemes() {
  return exclusive(async () => {
    if (!link || !adapter?.supportsThemes) return;
    setBusy(true);
    setStatus('Reading themes…');
    try {
      await ensureThemesFolder();
      const listed = await adapter.list(THEMES_DIR);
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
    if (!link || !adapter?.supportsThemes) return;
    setBusy(true);
    try {
      await ensureThemesFolder();
      const listed = await adapter.list(THEMES_DIR);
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
      const listedAfter = await adapter.list(THEMES_DIR);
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
  if (!selectedTheme || !link || !adapter?.supportsThemes) return;
  const ok = window.confirm(
    `Apply ${selectedTheme.name} as the cart menu theme?\nThis overwrites MEGA/sys/theme.bgr.`,
  );
  if (!ok) return;
  return exclusive(async () => {
    if (!link || !selectedTheme) return;
    setBusy(true);
    try {
      await adapter.ensureDir('MEGA');
      await adapter.ensureDir('MEGA/sys');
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
  if (!link || !adapter?.supportsThemes) return;
  const ok = window.confirm(
    'Restore the factory Mega EverDrive menu theme?\nThis overwrites MEGA/sys/theme.bgr with the stock file.',
  );
  if (!ok) return;
  return exclusive(async () => {
    if (!link) return;
    setBusy(true);
    try {
      await adapter.ensureDir('MEGA');
      await adapter.ensureDir('MEGA/sys');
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
  if (facts.kind === 'fxpak') {
    $('fx-device').textContent = facts.device;
    $('fx-version').textContent = facts.version;
    $('fx-rom').textContent = facts.rom;
    $('fx-features').textContent = facts.featuresText || 'none';
    $('fx-features').title = facts.featuresText || '';
    $('fx-cfg').textContent = facts.cfgText || 'none';
    $('fx-cfg').title = facts.cfgText || '';
  } else {
    $('serial').textContent = facts.info.serial;
    $('mcu').textContent = facts.info.mcu;
    $('mode').textContent = facts.modeText;
    $('battery').textContent = facts.rails.battery;
    $('v50').textContent = facts.rails.v50;
    $('v25').textContent = facts.rails.v25;
    $('v12').textContent = facts.rails.v12;
    $('boots').textContent = facts.info.boots.toLocaleString('en-US');
    $('games').textContent = facts.info.games.toLocaleString('en-US');
  }
  $('where').textContent = `Connected · ${adapter.label}`;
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
  if (!adapter) {
    guard.textContent = '';
    return;
  }
  guard.textContent = adapter.isProtectedPath(directory)
    ? (adapter.kind === 'fxpak'
      ? 'sd2snes is a system folder. Nothing can be deleted here.'
      : 'MEGA is a system folder. Nothing can be deleted here.')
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
    const locked = adapter?.isProtectedPath(path);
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
    size.textContent = entry.dir ? '' : (entry.size ? formatSize(entry.size) : (adapter?.kind === 'fxpak' ? '—' : formatSize(0)));
    const when = document.createElement('td');
    when.className = 'col-date';
    when.textContent = entry.when || '';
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
      if (adapter?.supportsBoot) {
        const boot = document.createElement('button');
        boot.type = 'button';
        boot.textContent = 'Boot';
        boot.addEventListener('click', () => bootEntry(entry));
        box.append(boot);
      }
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
  for (const id of ['serial', 'mcu', 'mode', 'battery', 'v50', 'v25', 'v12', 'boots', 'games', 'fx-device', 'fx-version', 'fx-rom', 'fx-features', 'fx-cfg']) {
    const el = $(id);
    if (el) el.textContent = 'n/a';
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
  applyBrand('mega');
  showFactsPanel('mega');
  rowsEl.replaceChildren();
  rowsEl.append(emptyRow('No folder open', 'Connect a Mega EverDrive PRO or FXPAK PRO to browse the card.'));
}

async function openDir(path) {
  return exclusive(async () => {
    if (!link || !adapter) return;
    setBusy(true);
    setStatus('Reading folder…');
    try {
      directory = path;
      entries = await adapter.list(path);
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
  adapter = null;
  if (current) await current.close();
  clearFacts();
  setBusy(false);
}

function createAdapter(kind, cart) {
  if (kind === 'fxpak') return new FxpakAdapter(cart, hooks());
  return new MegaAdapter(cart, hooks());
}

async function resolvePort() {
  const known = await listKnownCartPorts();
  const sole = pickSoleCart(known);
  if (sole) return sole;

  const port = await navigator.serial.requestPort({ filters: SERIAL_FILTERS });
  return { port, kind: detectKind(port) };
}

/** Con VID conocido no cruces protocolos (Mega en COM sd2snes desincroniza USBA). */
async function identifyWithFallback(cart, preferredKind) {
  const order = preferredKind === 'fxpak' || preferredKind === 'mega'
    ? [preferredKind]
    : ['fxpak', 'mega'];
  let lastError = null;
  for (const kind of order) {
    const candidate = createAdapter(kind, cart);
    try {
      cart.discard();
      await candidate.identify();
      return { adapter: candidate, kind };
    } catch (error) {
      lastError = error;
      cart.discard();
    }
  }
  throw lastError || new Error('Could not identify the cart.');
}

async function finishConnectSession() {
  paintFacts(await adapter.getFacts());
  directory = '';
  try {
    entries = await adapter.list('');
  } catch (error) {
    entries = [];
    paintCrumbs();
    paintRows();
    clearThemeSelection();
    paintThemeList();
    setStatus(`Connected, but folder list failed: ${error.message}`, true);
    return;
  }
  paintCrumbs();
  paintRows();
  if (adapter.supportsThemes) {
    try {
      await ensureThemesFolder();
      const listed = await adapter.list(THEMES_DIR);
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
  } else {
    themeEntries = [];
  }
  clearThemeSelection();
  paintThemeList();
  setStatus(entries.length ? `${entries.length} items in root` : 'Root is empty.');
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

  let picked;
  try {
    setStatus('Looking for Mega EverDrive PRO or FXPAK / sd2snes…');
    picked = await resolvePort();
  } catch (error) {
    if (error.name !== 'NotFoundError') setStatus(error.message, true);
    else setStatus('No port selected.');
    setBusy(false);
    return;
  }

  // El banner puede seguir en Mega (estado idle); el kind lo marca el COM real.
  applyBrand(picked.kind);
  showFactsPanel(picked.kind);
  setBusy(true);
  setStatus(
    picked.kind === 'fxpak'
      ? 'Connecting to FXPAK PRO (sd2snes)…'
      : 'Connecting to Mega EverDrive PRO…',
  );

  link = new CartLink(picked.port);
  try {
    await link.open();
    const identified = await identifyWithFallback(link, picked.kind);
    adapter = identified.adapter;
    applyBrand(identified.kind);
    showFactsPanel(identified.kind);
    setStatus(`Connected · ${adapter.label}`);
    await finishConnectSession();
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
  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: entry.name });
      writable = await handle.createWritable();
    } catch (error) {
      if (error.name === 'AbortError') return;
      setStatus(error.message, true);
      return;
    }
  }
  return exclusive(async () => {
    if (!link || !adapter) return;
    setBusy(true);
    const chunks = [];
    try {
      await adapter.readFile(path, entry.size, async (data) => {
        if (writable) await writable.write(data);
        else chunks.push(data);
      });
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

async function bootEntry(entry) {
  if (!adapter?.supportsBoot || entry.dir) return;
  const path = childPath(directory, entry.name);
  return exclusive(async () => {
    if (!link || !adapter) return;
    setBusy(true);
    try {
      setStatus(`Booting ${entry.name}…`);
      await adapter.boot(path);
      setStatus(`Boot OK · ${entry.name}`);
      try {
        paintFacts(await adapter.getFacts());
      } catch {
        /* tras Boot el enlace puede quedar ocupado; no desconectar aún */
      }
    } catch (error) {
      setStatus(error.message, true);
      await dropLink();
    } finally {
      setBusy(false);
    }
  });
}

async function upload(file, andBoot = false) {
  if (!file || !link || !adapter) return;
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
    if (!link || !adapter) return;
    setBusy(true);
    try {
      await adapter.writeFile(path, file);
      if (andBoot && adapter.supportsBoot) {
        setStatus(`Booting ${file.name}…`);
        await adapter.boot(path);
        setStatus(`Uploaded and booted ${file.name}`);
      } else {
        setStatus(`Uploaded ${file.name}`);
      }
      entries = await adapter.list(directory);
      paintRows();
      if (adapter.kind === 'fxpak') {
        try { paintFacts(await adapter.getFacts()); } catch { /* ignore */ }
      }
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
    if (!link || !adapter) return;
    setBusy(true);
    try {
      const code = await adapter.mkdir(path);
      entries = await adapter.list(directory);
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
  if (adapter?.isProtectedPath(path)) {
    setStatus(
      adapter.kind === 'fxpak'
        ? 'sd2snes is the cart system folder. It cannot be deleted.'
        : 'MEGA is the cart system folder. It cannot be deleted.',
      true,
    );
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
  if (!pending || adapter?.isProtectedPath(pending.path)) return;
  await exclusive(async () => {
    if (!link || !adapter) return;
    setBusy(true);
    try {
      if (adapter.isProtectedPath(pending.path)) {
        throw new Error('System folder cannot be deleted.');
      }
      await adapter.remove(pending.path);
      entries = await adapter.list(directory);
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

async function refreshFxpakInfo() {
  return exclusive(async () => {
    if (!link || !adapter?.supportsControl) return;
    setBusy(true);
    try {
      paintFacts(await adapter.getFacts());
      setStatus('FXPAK info refreshed.');
    } catch (error) {
      setStatus(error.message, true);
      await dropLink();
    } finally {
      setBusy(false);
    }
  });
}

async function fxpakControl(action) {
  return exclusive(async () => {
    if (!link || !adapter?.supportsControl) return;
    setBusy(true);
    try {
      if (action === 'menu') {
        setStatus('Returning to FXPAK menu…');
        await adapter.menu();
      } else if (action === 'reset') {
        setStatus('Resetting game…');
        await adapter.reset();
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
      try {
        paintFacts(await adapter.getFacts());
      } catch {
        /* tras Menu/Reset el enlace a veces tarda; no desconectar aún */
      }
      setStatus(action === 'menu' ? 'Menu OK' : 'Reset OK');
    } catch (error) {
      setStatus(error.message, true);
      await dropLink();
    } finally {
      setBusy(false);
    }
  });
}

connectBtn.addEventListener('click', () => { connect(); });
$('refresh').addEventListener('click', () => { openDir(directory); });
$('upload').addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (file) upload(file, false);
});
bootUpload?.addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (file) upload(file, true);
});
$('mkdir').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = $('folder-name').value;
  if (name.trim()) makeDir(name);
});
$('fx-menu').addEventListener('click', () => { fxpakControl('menu'); });
$('fx-reset').addEventListener('click', () => { fxpakControl('reset'); });
$('fx-info').addEventListener('click', () => { refreshFxpakInfo(); });
$('theme-refresh').addEventListener('click', () => { refreshThemes(); });
$('theme-restore').addEventListener('click', () => { restoreFactoryTheme(); });
$('theme-apply').addEventListener('click', () => { applySelectedTheme(); });
$('theme-files').addEventListener('change', (event) => {
  const files = event.target.files;
  event.target.value = '';
  if (files?.length) uploadThemeFiles(files);
});

applyBrand('mega');
showFactsPanel('mega');
paintThemeList();

if (!('serial' in navigator)) {
  setStatus('This browser cannot open serial ports. Open it in Chrome or Edge.', true);
  connectBtn.disabled = true;
}
