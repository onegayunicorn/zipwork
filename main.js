import { initPublish } from './publish.js';

document.addEventListener('DOMContentLoaded', async () => {
  let fallbackCatalog = {};
  if (!window.miniappI18n?.t) {
    try {
      const response = await fetch(new URL('locales/en.json', window.location.href));
      if (response.ok) fallbackCatalog = await response.json();
    } catch (_) { /* Static-host translation fallback is optional. */ }
  }
  const t = (key, values) => {
    if (window.miniappI18n?.t) return window.miniappI18n.t(key, values);
    const message = key.split('.').reduce((catalog, part) => catalog?.[part], fallbackCatalog);
    return typeof message === 'string'
      ? message.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? `{${name}}`))
      : key;
  };
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => Array.from(document.querySelectorAll(selector));
  const state = { zipId: '', filename: '', extracted: false, files: [], repo: '', branch: 'main', repackedUrl: '', busy: false };
  const storage = window.miniappsAI?.storage;
  let apiBase = (window.VITE_API_URL || window.__VITE_API_URL__ || '').trim().replace(/\/$/, '');

  const notify = (message, type = 'success') => {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    const mark = document.createElement('span');
    mark.className = 'toast-mark';
    mark.textContent = type === 'error' ? '!' : '✓';
    const text = document.createElement('span');
    text.textContent = message;
    toast.append(mark, text);
    $('#toastRegion').append(toast);
    window.setTimeout(() => toast.remove(), 4500);
  };

  const setBusy = (active, message = t('busy.working')) => {
    state.busy = active;
    $('#busyText').textContent = message;
    $('#busyOverlay').hidden = !active;
    document.body.setAttribute('aria-busy', String(active));
  };

  const applyGlow = (enabled) => {
    document.documentElement.dataset.glow = enabled ? 'on' : 'off';
    const button = $('#glowToggle');
    button.setAttribute('aria-pressed', String(enabled));
    button.setAttribute('aria-label', t(enabled ? 'glow.turnOff' : 'glow.turnOn'));
    $('#glowState').textContent = t(enabled ? 'glow.on' : 'glow.off');
  };
  applyGlow(true);

  const apiUrl = (path) => `${apiBase}${path}`;
  const apiFetch = async (path, options = {}) => {
    let response;
    try {
      response = await fetch(apiUrl(path), options);
    } catch (_) {
      throw new Error(t('errors.network'));
    }
    if (!response.ok) {
      let detail = '';
      try {
        const data = await response.json();
        detail = typeof data.message === 'string' ? data.message : '';
      } catch (_) { /* Use the friendly fallback for non-JSON errors. */ }
      throw new Error(detail || `${t('errors.request')} (${response.status})`);
    }
    return response;
  };

  const saveState = async () => {
    if (!storage?.setItem) return;
    try {
      await storage.setItem('zipwork.project', JSON.stringify({ zipId: state.zipId, filename: state.filename, extracted: state.extracted, repo: state.repo, branch: state.branch }));
    } catch (_) {
      notify(t('errors.saveState'), 'error');
    }
  };

  const updateProjectUI = () => {
    const hasProject = Boolean(state.zipId);
    $('#connectionLabel').textContent = hasProject ? state.filename : t('nav.noArchive');
    $('.connection-dot').classList.toggle('connected', hasProject);
    $('#crumbName').textContent = hasProject ? state.filename : t('header.newProject');
    $('#projectName').textContent = hasProject ? state.filename : t('heading.noProject');
    $('#statArchive').textContent = hasProject ? state.filename : '—';
    $('#statArchiveHint').textContent = hasProject ? t('stats.uploaded') : t('stats.waiting');
    $('#statFiles').textContent = state.extracted ? String(state.files.length) : '—';
    $('#statRepo').textContent = state.repo || t('stats.notConnected');
    $('#statBranch').textContent = state.repo ? `${t('stats.branch')} ${state.branch || 'main'}` : '—';
    $('#treeRootName').textContent = hasProject ? state.filename : t('files.projectRoot');
    $('#archiveSummary').hidden = !hasProject;
    if (hasProject) {
      $('#summaryName').textContent = state.filename;
      $('#summaryId').textContent = `${t('upload.archiveId')} ${state.zipId}`;
      $('#extractButton').textContent = state.extracted ? t('upload.extracted') : t('upload.extract');
      $('#extractButton').disabled = state.extracted;
    }
    $('#originalStatus').textContent = hasProject ? t('download.ready') : t('download.waiting');
    $('#originalStatus').classList.toggle('muted-status', !hasProject);
    $('#repackButton').disabled = !state.extracted;
    if (state.repo) {
      $('#repoUrl').value = state.repo;
      $('#branch').value = state.branch || 'main';
    }
    renderTree(state.files);
  };

  const switchView = (view) => {
    const valid = ['upload', 'files', 'git', 'download', 'publish'].includes(view) ? view : 'upload';
    $$('[data-panel]').forEach((panel) => { panel.hidden = panel.dataset.panel !== valid; });
    $$('.tab-button').forEach((tab) => {
      const active = tab.dataset.view === valid;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    $$('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.view === valid));
  };

  const normalizeEntry = (item) => {
    const rawPath = item?._path_ ?? item?._path ?? item?.path ?? item?._name ?? item?.name ?? '';
    const path = String(rawPath).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').split('/').filter((part) => part && part !== '.' && part !== '..').join('/');
    if (!path) return null;
    const explicitType = String(item?._type ?? item?.type ?? '').toLowerCase();
    return { path, type: explicitType.includes('folder') || explicitType.includes('dir') ? 'folder' : 'file' };
  };

  const buildTree = (entries) => {
    const root = { name: '', path: '', type: 'folder', children: new Map() };
    entries.forEach((entry) => {
      const parts = entry.path.split('/');
      let cursor = root;
      parts.forEach((part, index) => {
        const currentPath = parts.slice(0, index + 1).join('/');
        let child = cursor.children.get(part);
        const isLast = index === parts.length - 1;
        if (!child) {
          child = { name: part, path: currentPath, type: isLast ? entry.type : 'folder', children: new Map() };
          cursor.children.set(part, child);
        } else if (isLast && entry.type === 'folder') child.type = 'folder';
        cursor = child;
      });
    });
    const sortNodes = (node) => Array.from(node.children.values()).sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'folder' ? -1 : 1));
    return { root, sortNodes };
  };

  const renderTree = (entries) => {
    const container = $('#fileTree');
    container.replaceChildren();
    const validEntries = entries.map(normalizeEntry).filter(Boolean);
    $('#fileCount').textContent = t('files.itemCount', { count: validEntries.length });
    $('#treeEmpty').hidden = validEntries.length > 0;
    if (!validEntries.length) return;
    const { root, sortNodes } = buildTree(validEntries);
    const renderNodes = (parent, host) => {
      sortNodes(parent).forEach((node) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'tree-node';
        row.setAttribute('role', 'treeitem');
        row.dataset.path = node.path;
        const folder = node.type === 'folder';
        row.setAttribute('aria-expanded', folder ? 'true' : 'false');
        const caret = document.createElement('span');
        caret.className = 'tree-caret';
        caret.textContent = folder ? '⌄' : '';
        const icon = document.createElement('span');
        icon.className = 'tree-icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.textContent = folder ? '▰' : '▤';
        const name = document.createElement('span');
        name.className = 'tree-name';
        name.textContent = node.name;
        const kind = document.createElement('span');
        kind.className = 'tree-type';
        kind.textContent = folder ? t('files.folder') : t('files.file');
        row.append(caret, icon, name, kind);
        host.append(row);
        if (folder && node.children.size) {
          const children = document.createElement('div');
          children.className = 'tree-children';
          children.setAttribute('role', 'group');
          host.append(children);
          row.addEventListener('click', () => {
            const expanded = row.getAttribute('aria-expanded') === 'true';
            row.setAttribute('aria-expanded', String(!expanded));
            caret.textContent = expanded ? '›' : '⌄';
            children.hidden = expanded;
          });
          renderNodes(node, children);
        } else if (!folder) {
          row.setAttribute('aria-expanded', 'false');
          row.addEventListener('click', () => {
            $$('.tree-node.selected').forEach((selected) => selected.classList.remove('selected'));
            row.classList.add('selected');
            $('#selectedFile').hidden = false;
            $('#selectedPath').textContent = node.path;
          });
        }
      });
    };
    renderNodes(root, container);
  };

  const loadFiles = async (quiet = false) => {
    if (!state.zipId) {
      if (!quiet) notify(t('errors.uploadFirst'), 'error');
      return false;
    }
    try {
      const response = await apiFetch(`/api/files/list/${encodeURIComponent(state.zipId)}`);
      const data = await response.json();
      if (!Array.isArray(data.files)) throw new Error(t('errors.badFileList'));
      state.files = data.files;
      state.extracted = true;
      await saveState();
      updateProjectUI();
      return true;
    } catch (error) {
      if (!quiet) notify(error.message || t('errors.fileList'), 'error');
      return false;
    }
  };

  const uploadFile = (file) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.zip')) {
      notify(t('errors.zipOnly'), 'error');
      return;
    }
    const form = new FormData();
    form.append('file', file);
    $('#uploadProgress').hidden = false;
    $('#uploadFileName').textContent = file.name;
    $('#uploadPercent').textContent = '0%';
    $('#progressBar').style.width = '0%';
    $('#browseButton').disabled = true;
    const request = new XMLHttpRequest();
    request.open('POST', apiUrl('/api/files/upload'));
    request.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.round((event.loaded / event.total) * 100);
      $('#uploadPercent').textContent = `${percent}%`;
      $('#progressBar').style.width = `${percent}%`;
    });
    request.addEventListener('load', async () => {
      $('#browseButton').disabled = false;
      try {
        if (request.status < 200 || request.status >= 300) {
          let message = '';
          try { message = JSON.parse(request.responseText).message || ''; } catch (_) { /* Ignore non-JSON error bodies. */ }
          throw new Error(message || `${t('errors.uploadFailed')} (${request.status})`);
        }
        const data = JSON.parse(request.responseText);
        if (!data.id) throw new Error(t('errors.badUpload'));
        state.zipId = String(data.id);
        state.filename = String(data.filename || file.name);
        state.extracted = false;
        state.files = [];
        state.repo = '';
        state.branch = 'main';
        state.repackedUrl = '';
        $('#token').value = '';
        $('#branch').value = 'main';
        $('#selectedFile').hidden = true;
        await saveState();
        updateProjectUI();
        notify(t('success.uploaded'));
      } catch (error) { notify(error.message || t('errors.uploadFailed'), 'error'); }
      finally { window.setTimeout(() => { $('#uploadProgress').hidden = true; }, 700); }
    });
    request.addEventListener('error', () => {
      $('#browseButton').disabled = false;
      $('#uploadProgress').hidden = true;
      notify(t('errors.network'), 'error');
    });
    request.send(form);
  };

  const extractArchive = async () => {
    if (!state.zipId) return notify(t('errors.uploadFirst'), 'error');
    if (state.extracted) return;
    setBusy(true, t('busy.extracting'));
    try {
      await apiFetch(`/api/files/extract/${encodeURIComponent(state.zipId)}`, { method: 'POST' });
      const loaded = await loadFiles(true);
      if (!loaded) throw new Error(t('errors.extractList'));
      notify(t('success.extracted'));
      switchView('files');
    } catch (error) { notify(error.message || t('errors.extractFailed'), 'error'); }
    finally { setBusy(false); }
  };

  const downloadBlob = async (path, fallbackName) => {
    const response = await apiFetch(path);
    const blob = await response.blob();
    const disposition = response.headers.get('content-disposition') || '';
    const match = disposition.match(/filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i);
    const name = match ? decodeURIComponent(match[1] || match[2]) : fallbackName;
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  };

  const downloadOriginal = async () => {
    if (!state.zipId) return notify(t('errors.uploadFirst'), 'error');
    try {
      await downloadBlob(`/api/files/download/${encodeURIComponent(state.zipId)}`, state.filename || 'archive.zip');
      notify(t('success.downloaded'));
    } catch (error) { notify(error.message || t('errors.downloadFailed'), 'error'); }
  };

  const repackArchive = async () => {
    if (!state.zipId || !state.extracted) return notify(t('errors.extractFirst'), 'error');
    $('#repackButton').disabled = true;
    setBusy(true, t('busy.repacking'));
    try {
      const response = await apiFetch(`/api/files/rezip/${encodeURIComponent(state.zipId)}`, { method: 'POST' });
      const data = await response.json();
      const url = data.downloadUrl || data.url;
      if (url) {
        state.repackedUrl = url;
        const link = $('#downloadRepacked');
        link.href = url;
        link.hidden = false;
        $('#repackStatus').textContent = t('download.created');
        $('#repackStatus').classList.remove('muted-status');
        notify(t('success.repacked'));
      } else {
        $('#repackStatus').textContent = t('download.created');
        $('#repackStatus').classList.remove('muted-status');
        notify(t('success.repackNeedsUrl'), 'info');
      }
    } catch (error) { notify(error.message || t('errors.repackFailed'), 'error'); }
    finally { $('#repackButton').disabled = !state.extracted; setBusy(false); }
  };

  const pushToGit = async (event) => {
    event.preventDefault();
    const repoUrl = $('#repoUrl').value.trim();
    const token = $('#token').value.trim();
    const branch = $('#branch').value.trim() || 'main';
    if (!state.zipId || !state.extracted) return notify(t('errors.extractFirst'), 'error');
    let parsed;
    try { parsed = new URL(repoUrl); } catch (_) { return notify(t('errors.invalidRepo'), 'error'); }
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com' || !/^\/[\w.-]+\/[\w.-]+(?:\.git)?\/?$/.test(parsed.pathname)) return notify(t('errors.invalidRepo'), 'error');
    if (!token) return notify(t('errors.tokenRequired'), 'error');
    $('#pushButton').disabled = true;
    $('#gitStatus').textContent = t('git.pushing');
    setBusy(true, t('busy.pushing'));
    try {
      await apiFetch('/api/git/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folderId: state.zipId, repoUrl, token, branch }) });
      state.repo = repoUrl.replace(/\.git\/?$/, '').replace(/\/$/, '');
      state.branch = branch;
      $('#token').value = '';
      $('#gitStatus').textContent = t('git.pushComplete');
      await saveState();
      updateProjectUI();
      notify(t('success.pushed'));
    } catch (error) {
      $('#gitStatus').textContent = t('git.pushError');
      notify(error.message || t('errors.pushFailed'), 'error');
    } finally { $('#pushButton').disabled = false; setBusy(false); }
  };

  const openSettings = (open) => {
    $('#apiSettings').hidden = !open;
    if (open) {
      $('#apiBase').value = apiBase;
      $('#apiBase').focus();
    } else $('#apiSettingsButton').focus();
  };

  $$('.tab-button, .nav-item, [data-view="upload"]:not(.nav-item):not(.tab-button)').forEach((button) => {
    if (button.matches('.tab-button, .nav-item, .text-action')) button.addEventListener('click', () => switchView(button.dataset.view));
  });
  $('#dropZone').addEventListener('click', (event) => { if (!event.target.closest('#browseButton')) $('#zipInput').click(); });
  $('#dropZone').addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); $('#zipInput').click(); } });
  $('#browseButton').addEventListener('click', (event) => { event.stopPropagation(); $('#zipInput').click(); });
  $('#zipInput').addEventListener('change', (event) => { uploadFile(event.target.files?.[0]); event.target.value = ''; });
  ['dragenter', 'dragover'].forEach((name) => $('#dropZone').addEventListener(name, (event) => { event.preventDefault(); $('#dropZone').classList.add('dragging'); }));
  ['dragleave', 'drop'].forEach((name) => $('#dropZone').addEventListener(name, (event) => { event.preventDefault(); $('#dropZone').classList.remove('dragging'); }));
  $('#dropZone').addEventListener('drop', (event) => uploadFile(event.dataTransfer?.files?.[0]));
  $('#extractButton').addEventListener('click', extractArchive);
  $('#refreshFiles').addEventListener('click', async () => { if (await loadFiles()) notify(t('success.refreshed')); });
  $('#gitForm').addEventListener('submit', pushToGit);
  $('#downloadOriginal').addEventListener('click', downloadOriginal);
  $('#repackButton').addEventListener('click', repackArchive);
  $('#revealToken').addEventListener('click', () => {
    const input = $('#token');
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    $('#revealToken').textContent = reveal ? t('git.hide') : t('git.show');
    $('#revealToken').setAttribute('aria-label', reveal ? t('git.hide') : t('git.reveal'));
  });
  $('#apiSettingsButton').addEventListener('click', () => openSettings(true));
  $('#closeSettings').addEventListener('click', () => openSettings(false));
  $('#glowToggle').addEventListener('click', async () => {
    const enabled = document.documentElement.dataset.glow !== 'on';
    applyGlow(enabled);
    if (storage?.setItem) {
      try { await storage.setItem('zipwork.glow', enabled ? 'on' : 'off'); }
      catch (_) { notify(t('errors.saveState'), 'error'); }
    }
  });
  $('#saveApi').addEventListener('click', async () => {
    const value = $('#apiBase').value.trim().replace(/\/$/, '');
    if (value) {
      try { const parsed = new URL(value); if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(); }
      catch (_) { return notify(t('errors.invalidApi'), 'error'); }
    }
    apiBase = value;
    if (storage?.setItem) {
      try { await storage.setItem('zipwork.apiBase', apiBase); }
      catch (_) { notify(t('errors.saveState'), 'error'); }
    }
    $('#apiSettingsButton .api-indicator').classList.toggle('connected', Boolean(apiBase));
    openSettings(false);
    notify(t('success.apiSaved'));
  });
  $('#themeToggle').addEventListener('click', async () => {
    const dark = document.documentElement.dataset.theme !== 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    $('#themeToggle .theme-glyph').textContent = dark ? '☼' : '◐';
    if (storage?.setItem) {
      try { await storage.setItem('zipwork.theme', dark ? 'dark' : 'light'); }
      catch (_) { notify(t('errors.saveState'), 'error'); }
    }
  });

  const hydrate = async () => {
    if (!storage?.getItem) { updateProjectUI(); return; }
    try {
      const [rawProject, savedApi, savedTheme, savedGlow] = await Promise.all([storage.getItem('zipwork.project'), storage.getItem('zipwork.apiBase'), storage.getItem('zipwork.theme'), storage.getItem('zipwork.glow')]);
      if (savedTheme === 'dark') { document.documentElement.dataset.theme = 'dark'; $('#themeToggle .theme-glyph').textContent = '☼'; }
      if (savedGlow === 'on' || savedGlow === 'off') applyGlow(savedGlow === 'on');
      if (!apiBase && typeof savedApi === 'string') apiBase = savedApi.replace(/\/$/, '');
      if (rawProject) {
        const saved = JSON.parse(rawProject);
        state.zipId = typeof saved.zipId === 'string' ? saved.zipId : '';
        state.filename = typeof saved.filename === 'string' ? saved.filename : '';
        state.extracted = Boolean(saved.extracted);
        state.repo = typeof saved.repo === 'string' ? saved.repo : '';
        state.branch = typeof saved.branch === 'string' ? saved.branch : 'main';
        if (state.zipId && state.extracted) await loadFiles(true);
      }
    } catch (_) { notify(t('errors.restoreState'), 'error'); }
    $('#apiSettingsButton .api-indicator').classList.toggle('connected', Boolean(apiBase));
    updateProjectUI();
  };

  let installPrompt = null;
  const installButton = $('#installApp');
  const isIOSInstall = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOSInstall && !window.matchMedia('(display-mode: standalone)').matches && !navigator.standalone) installButton.hidden = false;
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event;
    installButton.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    installButton.hidden = true;
    notify(t('pwa.installed'), 'success');
  });
  installButton.addEventListener('click', async () => {
    if (!installPrompt) {
      if (isIOSInstall) notify(t('pwa.iosInstructions'), 'info');
      return;
    }
    installButton.disabled = true;
    try {
      const promptEvent = installPrompt;
      await promptEvent.prompt();
      await promptEvent.userChoice;
      installPrompt = null;
      installButton.hidden = true;
    } catch (_) {
      notify(t('pwa.installError'), 'error');
    } finally { installButton.disabled = false; }
  });
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register(new URL('sw.js', location.href)).catch(() => { /* Offline caching is an optional enhancement. */ });
  }

  initPublish({ $, t, setBusy, notify });
  hydrate();
});
