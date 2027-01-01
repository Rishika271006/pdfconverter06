/**
 * Quick PDF Converter Interactive Converter Controller
 * Handles theme toggle, mobile nav, drag-and-drop, clipboard paste,
 * live page-frame previews, reordering, rotation, sorting, and PDF/ZIP export.
 */
(function () {
  'use strict';

  /* ==========================================================================
     Theme & Global Navigation (runs on every page)
     ========================================================================== */
  const THEME_KEY = 'pageloom-theme';

  function applyTheme(theme) {
    if (theme === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    const btn = document.getElementById('themeToggle');
    if (btn) {
      btn.setAttribute('aria-label', theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
      btn.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
    }
  }

  const savedTheme = localStorage.getItem(THEME_KEY);
  const initialTheme = savedTheme || 'light';
  applyTheme(initialTheme);

  const themeToggle = document.getElementById('themeToggle');
  if (themeToggle) {
    themeToggle.addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      localStorage.setItem(THEME_KEY, next);
      applyTheme(next);
    });
  }

  const menuToggle = document.getElementById('menuToggle');
  const mobileNav = document.getElementById('mobileNav');
  if (menuToggle && mobileNav) {
    menuToggle.addEventListener('click', () => {
      const isOpen = mobileNav.classList.toggle('open');
      menuToggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
  }

  // Desktop Mega-Dropdowns ("Convert PDF ▾" and "All PDF Tools ▾")
  const dropdownPairs = [
    ['convertDropdownBtn', 'convertMegaMenu'],
    ['allToolsDropdownBtn', 'allToolsMegaMenu']
  ].map(([bId, mId]) => ({ btn: document.getElementById(bId), menu: document.getElementById(mId) }))
   .filter((p) => p.btn && p.menu);

  if (dropdownPairs.length) {
    const closeAll = (except) => {
      dropdownPairs.forEach((p) => {
        if (p === except) return;
        p.menu.classList.remove('open');
        p.btn.setAttribute('aria-expanded', 'false');
      });
    };
    dropdownPairs.forEach((p) => {
      p.btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = !p.menu.classList.contains('open');
        closeAll(p);
        p.menu.classList.toggle('open', willOpen);
        p.btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      });
    });
    document.addEventListener('click', (e) => {
      const inside = dropdownPairs.some((p) => p.menu.contains(e.target) || e.target === p.btn);
      if (!inside) closeAll();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const openPair = dropdownPairs.find((p) => p.menu.classList.contains('open'));
        if (openPair) { closeAll(); openPair.btn.focus(); }
      }
    });
  }

  // Update footer copyright year if element exists
  const yearEl = document.getElementById('currentYear');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  /* ==========================================================================
     Converter Logic (only runs on pages with #converterStudio)
     ========================================================================== */
  const studio = document.getElementById('converterStudio');
  if (!studio || !window.PageLoomEngine) return;

  const Engine = window.PageLoomEngine;

  const state = {
    items: [], // { id, file, name, size, width, height, lastModified, previewUrl, rotation }
    nextId: 1,
    orientation: 'auto',   // 'auto' | 'portrait' | 'landscape'
    pageSize: 'a4',        // 'a4' | 'letter' | 'legal' | 'a3' | 'a5' | 'fit'
    margin: 'small',       // 'none' | 'small' | 'medium' | 'large'
    fitMode: 'contain',    // 'contain' | 'cover'
    quality: 'original',   // 'original' | 'high' | 'balanced' | 'compact'
    bgColor: '#FFFFFF',
    merge: true,
    pageNumbers: false,
    filename: '',
    docTitle: '',
    docAuthor: '',
    draggedId: null,
    lastResultUrl: null,
    lastResultName: ''
  };

  // DOM References
  const fileInput = document.getElementById('fileInput');
  const dropzone = document.getElementById('dropzone');
  const selectFilesBtn = document.getElementById('selectFilesBtn');
  const workspace = document.getElementById('workspace');
  const imageGrid = document.getElementById('imageGrid');
  const fileCountEl = document.getElementById('fileCount');
  const totalSizeEl = document.getElementById('totalSize');
  const sortSelect = document.getElementById('sortSelect');
  const rotateAllBtn = document.getElementById('rotateAllBtn');
  const clearAllBtn = document.getElementById('clearAllBtn');
  const pageSizeSelect = document.getElementById('pageSizeSelect');
  const qualitySelect = document.getElementById('qualitySelect');
  const mergeToggle = document.getElementById('mergeToggle');
  const pageNumbersToggle = document.getElementById('pageNumbersToggle');
  const filenameInput = document.getElementById('filenameInput');
  const docTitleInput = document.getElementById('docTitleInput');
  const docAuthorInput = document.getElementById('docAuthorInput');
  const convertBtn = document.getElementById('convertBtn');
  const mobileConvertBtn = document.getElementById('mobileConvertBtn');
  const mobileStickyBar = document.getElementById('mobileStickyBar');
  const mobileFileCount = document.getElementById('mobileFileCount');
  const statusBanner = document.getElementById('statusBanner');
  const toastEl = document.getElementById('toast');
  const previewModal = document.getElementById('previewModal');
  const modalTitle = document.getElementById('modalTitle');
  const modalImage = document.getElementById('modalImage');
  const modalCloseBtn = document.getElementById('modalCloseBtn');

  const defaultBaseName = studio.dataset.defaultFilename || 'pageloom-document';
  if (filenameInput && !filenameInput.value) {
    filenameInput.placeholder = defaultBaseName;
  }

  let toastTimer = null;
  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3200);
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return (bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
  }

  function sanitizeFilename(raw, fallback) {
    const cleaned = String(raw || '')
      .trim()
      .replace(/\.pdf$/i, '')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
    return cleaned || fallback;
  }

  function stripExt(name) {
    return name.replace(/\.[^.]+$/, '');
  }

  function isSupportedImage(file) {
    if (file.type && file.type.startsWith('image/')) return true;
    return /\.(jpe?g|png|webp|gif|bmp|avif|svg)$/i.test(file.name);
  }

  function readImageDimensions(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth || 1, height: img.naturalHeight || 1 });
      img.onerror = () => resolve({ width: 1, height: 1 });
      img.src = url;
    });
  }

  async function addFiles(fileList) {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;

    const valid = incoming.filter(isSupportedImage);
    const skipped = incoming.length - valid.length;

    if (!valid.length) {
      showToast('Please select valid image files (JPG, PNG, WebP, GIF, BMP).');
      return;
    }

    hideStatusBanner();

    const newItems = [];
    for (const file of valid) {
      const previewUrl = URL.createObjectURL(file);
      const dims = await readImageDimensions(previewUrl);
      newItems.push({
        id: state.nextId++,
        file,
        name: file.name || `image-${state.nextId}.jpg`,
        size: file.size || 0,
        width: dims.width,
        height: dims.height,
        lastModified: file.lastModified || Date.now(),
        previewUrl,
        rotation: 0
      });
    }

    state.items.push(...newItems);
    render();
    showToast(
      skipped > 0
        ? `Added ${newItems.length} image${newItems.length > 1 ? 's' : ''} (${skipped} unsupported skipped).`
        : `Added ${newItems.length} image${newItems.length > 1 ? 's' : ''}.`
    );
  }

  function revokeResultUrl() {
    if (state.lastResultUrl) {
      URL.revokeObjectURL(state.lastResultUrl);
      state.lastResultUrl = null;
      state.lastResultName = '';
    }
  }

  function hideStatusBanner() {
    if (!statusBanner) return;
    statusBanner.className = 'status-banner';
    statusBanner.innerHTML = '';
  }

  function removeItem(id) {
    const idx = state.items.findIndex((x) => x.id === id);
    if (idx === -1) return;
    const [removed] = state.items.splice(idx, 1);
    if (removed.previewUrl) {
      const stillUsed = state.items.some((x) => x.previewUrl === removed.previewUrl);
      if (!stillUsed) URL.revokeObjectURL(removed.previewUrl);
    }
    render();
  }

  function duplicateItem(id) {
    const idx = state.items.findIndex((x) => x.id === id);
    if (idx === -1) return;
    const orig = state.items[idx];
    const copy = { ...orig, id: state.nextId++ };
    state.items.splice(idx + 1, 0, copy);
    render();
    showToast(`Duplicated "${orig.name}"`);
  }

  function rotateItem(id, delta) {
    const item = state.items.find((x) => x.id === id);
    if (!item) return;
    item.rotation = (item.rotation + delta + 360) % 360;
    render();
  }

  function moveItem(index, targetIndex) {
    if (targetIndex < 0 || targetIndex >= state.items.length || index === targetIndex) return;
    const [moved] = state.items.splice(index, 1);
    state.items.splice(targetIndex, 0, moved);
    render();
  }

  function clearAll() {
    const uniqueUrls = new Set(state.items.map((x) => x.previewUrl));
    uniqueUrls.forEach((url) => URL.revokeObjectURL(url));
    state.items = [];
    hideStatusBanner();
    revokeResultUrl();
    render();
    showToast('Workspace cleared.');
  }

  function computePreviewSheetStyle(item) {
    const rotated = item.rotation === 90 || item.rotation === 270;
    const effW = rotated ? item.height : item.width;
    const effH = rotated ? item.width : item.height;

    let ratioW = effW;
    let ratioH = effH;

    if (state.pageSize !== 'fit' && Engine.PAGE_SIZES_PT[state.pageSize]) {
      const base = Engine.PAGE_SIZES_PT[state.pageSize];
      let landscape = false;
      if (state.orientation === 'landscape') landscape = true;
      else if (state.orientation === 'portrait') landscape = false;
      else landscape = effW > effH;

      ratioW = landscape ? Math.max(base.width, base.height) : Math.min(base.width, base.height);
      ratioH = landscape ? Math.min(base.width, base.height) : Math.max(base.width, base.height);
    }

    const padMap = { none: '0px', small: '6px', medium: '12px', large: '18px' };
    const padding = padMap[state.margin] || '6px';
    const isWide = ratioW >= ratioH;

    return {
      aspectRatio: `${ratioW} / ${ratioH}`,
      ratioW,
      ratioH,
      width: isWide ? '100%' : 'auto',
      height: isWide ? 'auto' : '100%',
      padding,
      backgroundColor: state.bgColor
    };
  }

  function createIconSvg(pathD, size = 15) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${pathD}</svg>`;
  }

  const ICONS = {
    rotate: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
    copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>',
    left: '<path d="M15 18l-6-6 6-6"/>',
    right: '<path d="M9 18l6-6-6-6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>'
  };

  function updateConvertLabels() {
    const count = state.items.length;
    const label = state.merge
      ? `Convert ${count} Image${count === 1 ? '' : 's'} to PDF`
      : `Export ${count} PDF${count === 1 ? '' : 's'} (.zip)`;

    if (convertBtn) {
      convertBtn.innerHTML = `${createIconSvg(ICONS.download, 18)}<span>${label}</span>`;
      convertBtn.disabled = count === 0;
    }
    if (mobileConvertBtn) {
      mobileConvertBtn.textContent = state.merge ? 'Convert to PDF' : 'Export ZIP';
      mobileConvertBtn.disabled = count === 0;
    }
    if (mobileFileCount) {
      mobileFileCount.textContent = `${count} image${count === 1 ? '' : 's'}`;
    }
  }

  function render() {
    const count = state.items.length;
    const hasItems = count > 0;

    dropzone.style.display = hasItems ? 'none' : 'block';
    workspace.classList.toggle('active', hasItems);

    if (mobileStickyBar) {
      mobileStickyBar.classList.toggle('visible', hasItems);
      document.body.classList.toggle('has-sticky-bar', hasItems);
    }

    if (!hasItems) {
      updateConvertLabels();
      return;
    }

    const totalBytes = state.items.reduce((s, x) => s + x.size, 0);
    fileCountEl.textContent = `${count} page${count === 1 ? '' : 's'}`;
    totalSizeEl.textContent = formatBytes(totalBytes);
    updateConvertLabels();

    imageGrid.innerHTML = '';

    state.items.forEach((item, index) => {
      const card = document.createElement('article');
      card.className = 'page-card';
      card.draggable = true;
      card.dataset.id = String(item.id);
      card.setAttribute('aria-label', `Page ${index + 1}: ${item.name}`);

      // Drag-and-drop reorder events
      card.addEventListener('dragstart', (e) => {
        state.draggedId = item.id;
        card.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(item.id));
      });
      card.addEventListener('dragend', () => {
        state.draggedId = null;
        card.classList.remove('dragging');
        document.querySelectorAll('.page-card.drag-target').forEach((el) => el.classList.remove('drag-target'));
      });
      card.addEventListener('dragover', (e) => {
        if (state.draggedId === null || state.draggedId === item.id) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        card.classList.add('drag-target');
      });
      card.addEventListener('dragleave', () => {
        card.classList.remove('drag-target');
      });
      card.addEventListener('drop', (e) => {
        if (state.draggedId === null || state.draggedId === item.id) return;
        e.preventDefault();
        e.stopPropagation();
        card.classList.remove('drag-target');
        const fromIdx = state.items.findIndex((x) => x.id === state.draggedId);
        const toIdx = state.items.findIndex((x) => x.id === item.id);
        if (fromIdx !== -1 && toIdx !== -1) moveItem(fromIdx, toIdx);
      });

      const sheetStyle = computePreviewSheetStyle(item);
      const rotated = item.rotation === 90 || item.rotation === 270;
      const dispW = rotated ? item.height : item.width;
      const dispH = rotated ? item.width : item.height;

      const head = document.createElement('div');
      head.className = 'page-card-head';
      head.innerHTML = `
        <span class="page-num">${index + 1}</span>
        <div class="card-quick-actions">
          <button type="button" class="card-icon-btn" data-action="rotate" title="Rotate 90° clockwise" aria-label="Rotate ${escapeHtml(item.name)}">${createIconSvg(ICONS.rotate, 13)}</button>
          <button type="button" class="card-icon-btn" data-action="duplicate" title="Duplicate page" aria-label="Duplicate ${escapeHtml(item.name)}">${createIconSvg(ICONS.copy, 13)}</button>
          <button type="button" class="card-icon-btn danger" data-action="remove" title="Remove image" aria-label="Remove ${escapeHtml(item.name)}">${createIconSvg(ICONS.trash, 13)}</button>
        </div>
      `;

      const stage = document.createElement('div');
      stage.className = 'page-stage';
      stage.title = 'Click to zoom preview';
      const sheet = document.createElement('div');
      sheet.className = 'paper-sheet';
      sheet.style.aspectRatio = sheetStyle.aspectRatio;
      sheet.style.width = sheetStyle.width;
      sheet.style.height = sheetStyle.height;
      sheet.style.padding = sheetStyle.padding;
      sheet.style.backgroundColor = sheetStyle.backgroundColor;

      // Exact inner preview frame so rotated images match the exported PDF layout accurately
      const innerFrame = document.createElement('div');
      innerFrame.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;';

      const img = document.createElement('img');
      img.src = item.previewUrl;
      img.alt = item.name;
      img.loading = 'lazy';

      const rw = sheetStyle.ratioW;
      const rh = sheetStyle.ratioH;
      const iw = item.width || 1;
      const ih = item.height || 1;
      const effW = rotated ? ih : iw;
      const effH = rotated ? iw : ih;
      const useCover = state.fitMode === 'cover' && state.pageSize !== 'fit';
      const scale = useCover
        ? Math.max(rw / effW, rh / effH)
        : Math.min(rw / effW, rh / effH);
      const visW = effW * scale;
      const visH = effH * scale;
      const boxW = rotated ? visH : visW;
      const boxH = rotated ? visW : visH;

      img.style.position = 'absolute';
      img.style.left = '50%';
      img.style.top = '50%';
      img.style.maxWidth = 'none';
      img.style.maxHeight = 'none';
      img.style.width = `${(boxW / rw) * 100}%`;
      img.style.height = `${(boxH / rh) * 100}%`;
      img.style.objectFit = useCover ? 'cover' : 'contain';
      img.style.transform = `translate(-50%, -50%) rotate(${item.rotation}deg)`;

      innerFrame.appendChild(img);
      sheet.appendChild(innerFrame);

      if (state.pageNumbers && state.merge) {
        const pn = document.createElement('span');
        pn.className = 'paper-page-num-preview';
        pn.textContent = `${index + 1}/${count}`;
        if (state.bgColor === '#141A18') pn.style.color = '#CBD5D0';
        sheet.appendChild(pn);
      }

      stage.appendChild(sheet);
      stage.addEventListener('click', () => openPreviewModal(item));

      const meta = document.createElement('div');
      meta.className = 'page-card-meta';
      meta.innerHTML = `
        <span class="page-filename" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
        <span class="page-dims">${dispW}×${dispH}px · ${formatBytes(item.size)}</span>
      `;

      const reorderRow = document.createElement('div');
      reorderRow.className = 'page-reorder-row';
      reorderRow.innerHTML = `
        <button type="button" class="card-icon-btn" data-action="prev" ${index === 0 ? 'disabled' : ''} aria-label="Move page ${index + 1} earlier" title="Move earlier">${createIconSvg(ICONS.left, 14)}</button>
        <span class="page-dims">${item.rotation}°</span>
        <button type="button" class="card-icon-btn" data-action="next" ${index === count - 1 ? 'disabled' : ''} aria-label="Move page ${index + 1} later" title="Move later">${createIconSvg(ICONS.right, 14)}</button>
      `;

      card.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        e.stopPropagation();
        const act = btn.dataset.action;
        if (act === 'rotate') rotateItem(item.id, 90);
        else if (act === 'duplicate') duplicateItem(item.id);
        else if (act === 'remove') removeItem(item.id);
        else if (act === 'prev') moveItem(index, index - 1);
        else if (act === 'next') moveItem(index, index + 1);
      });

      card.append(head, stage, meta, reorderRow);
      imageGrid.appendChild(card);
    });

    // "Add more images" card
    const addCard = document.createElement('button');
    addCard.type = 'button';
    addCard.className = 'add-more-card';
    addCard.innerHTML = `
      <span class="add-more-plus">${createIconSvg(ICONS.plus, 22)}</span>
      <span>Add More Images</span>
    `;
    addCard.addEventListener('click', () => fileInput.click());
    imageGrid.appendChild(addCard);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function openPreviewModal(item) {
    if (!previewModal) return;
    modalTitle.textContent = `${item.name} (${item.width}×${item.height}px)`;
    modalImage.src = item.previewUrl;
    modalImage.alt = item.name;
    modalImage.style.transform = `rotate(${item.rotation}deg)`;
    previewModal.classList.add('open');
    previewModal.setAttribute('aria-hidden', 'false');
    modalCloseBtn?.focus();
  }

  function closePreviewModal() {
    if (!previewModal) return;
    previewModal.classList.remove('open');
    previewModal.setAttribute('aria-hidden', 'true');
  }

  if (modalCloseBtn) modalCloseBtn.addEventListener('click', closePreviewModal);
  if (previewModal) {
    previewModal.addEventListener('click', (e) => {
      if (e.target === previewModal) closePreviewModal();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && previewModal?.classList.contains('open')) {
      closePreviewModal();
    }
  });

  /* ==========================================================================
     Conversion Execution
     ========================================================================== */
  function triggerDownload(url, name) {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function handleConvert() {
    if (!state.items.length) return;

    convertBtn.disabled = true;
    if (mobileConvertBtn) mobileConvertBtn.disabled = true;
    revokeResultUrl();

    statusBanner.className = 'status-banner active';
    statusBanner.innerHTML = `
      <strong>Preparing your PDF privately in your browser...</strong>
      <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
        <div class="progress-fill" id="progressFill"></div>
      </div>
      <div class="page-dims" id="progressText">Starting conversion...</div>
    `;
    statusBanner.scrollIntoView({ behavior: 'smooth', block: 'center' });

    const progressFill = document.getElementById('progressFill');
    const progressText = document.getElementById('progressText');
    const bar = statusBanner.querySelector('[role="progressbar"]');

    const options = {
      orientation: state.orientation,
      pageSize: state.pageSize,
      margin: state.margin,
      fitMode: state.fitMode,
      quality: state.quality,
      bgColor: state.bgColor,
      pageNumbers: state.merge && state.pageNumbers,
      title: state.docTitle || sanitizeFilename(state.filename, defaultBaseName),
      author: state.docAuthor || 'Quick PDF Converter'
    };

    try {
      const startTime = performance.now();
      let blob;
      let outputName;
      const baseName = sanitizeFilename(state.filename, defaultBaseName);

      if (state.merge || state.items.length === 1) {
        blob = await Engine.buildPdf(state.items, options, (done, total, label) => {
          const pct = Math.round((done / Math.max(1, total)) * 100);
          if (progressFill) progressFill.style.width = `${pct}%`;
          if (bar) bar.setAttribute('aria-valuenow', String(pct));
          if (progressText) progressText.textContent = `Processing ${Math.min(done + 1, total)} of ${total}: ${label}`;
        });
        outputName = `${baseName}.pdf`;
      } else {
        const zipEntries = [];
        const usedNames = new Map();
        for (let i = 0; i < state.items.length; i++) {
          const item = state.items[i];
          const pct = Math.round((i / state.items.length) * 100);
          if (progressFill) progressFill.style.width = `${pct}%`;
          if (bar) bar.setAttribute('aria-valuenow', String(pct));
          if (progressText) progressText.textContent = `Creating PDF ${i + 1} of ${state.items.length}: ${item.name}`;

          const singleBlob = await Engine.buildPdf([item], { ...options, title: stripExt(item.name) });
          const bytes = new Uint8Array(await singleBlob.arrayBuffer());
          const raw = sanitizeFilename(stripExt(item.name), `page-${i + 1}`);
          const count = usedNames.get(raw) || 0;
          usedNames.set(raw, count + 1);
          const uniqueName = count === 0 ? `${raw}.pdf` : `${raw}-${count + 1}.pdf`;
          zipEntries.push({ name: uniqueName, data: bytes });
        }
        blob = Engine.buildZip(zipEntries);
        outputName = `${baseName}-pdfs.zip`;
      }

      const elapsed = ((performance.now() - startTime) / 1000).toFixed(2);
      state.lastResultUrl = URL.createObjectURL(blob);
      state.lastResultName = outputName;

      triggerDownload(state.lastResultUrl, outputName);

      statusBanner.className = 'status-banner active success';
      statusBanner.innerHTML = `
        <div class="result-icon">${createIconSvg(ICONS.check, 26)}</div>
        <h3 class="result-title">Your ${state.merge || state.items.length === 1 ? 'PDF' : 'ZIP Archive'} Is Ready</h3>
        <p class="result-meta">${escapeHtml(outputName)} · ${formatBytes(blob.size)} · ${state.items.length} page${state.items.length === 1 ? '' : 's'} · ${elapsed}s (0 bytes uploaded)</p>
        <div class="result-actions">
          <button type="button" class="btn btn-primary" id="downloadAgainBtn">${createIconSvg(ICONS.download, 16)} Download Again</button>
          <button type="button" class="btn btn-secondary" id="startOverBtn">Convert New Images</button>
        </div>
      `;

      document.getElementById('downloadAgainBtn')?.addEventListener('click', () => {
        if (state.lastResultUrl) triggerDownload(state.lastResultUrl, state.lastResultName);
      });
      document.getElementById('startOverBtn')?.addEventListener('click', clearAll);
    } catch (err) {
      console.error(err);
      statusBanner.className = 'status-banner active error';
      statusBanner.innerHTML = `
        <h3 class="result-title">Something went wrong</h3>
        <p class="result-meta">${escapeHtml(err.message || 'Unable to generate PDF from these images.')}</p>
        <button type="button" class="btn btn-secondary" id="dismissErrBtn">Dismiss</button>
      `;
      document.getElementById('dismissErrBtn')?.addEventListener('click', hideStatusBanner);
    } finally {
      updateConvertLabels();
    }
  }

  /* ==========================================================================
     Event Listeners
     ========================================================================== */
  selectFilesBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    fileInput.click();
  });

  dropzone?.addEventListener('click', () => fileInput.click());
  dropzone?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  fileInput?.addEventListener('change', (e) => {
    addFiles(e.target.files);
    e.target.value = '';
  });

  // File drag & drop on dropzone
  ['dragenter', 'dragover'].forEach((ev) => {
    dropzone?.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.add('drag-over');
    });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    dropzone?.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.remove('drag-over');
    });
  });
  dropzone?.addEventListener('drop', (e) => {
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });

  // Also accept external files dropped onto the active grid
  imageGrid?.addEventListener('dragover', (e) => {
    if (state.draggedId === null && e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
      imageGrid.classList.add('drag-active-zone');
    }
  });
  imageGrid?.addEventListener('dragleave', (e) => {
    if (e.target === imageGrid) imageGrid.classList.remove('drag-active-zone');
  });
  imageGrid?.addEventListener('drop', (e) => {
    imageGrid.classList.remove('drag-active-zone');
    if (state.draggedId === null && e.dataTransfer?.files?.length) {
      e.preventDefault();
      addFiles(e.dataTransfer.files);
    }
  });

  // Paste images directly from clipboard (Ctrl+V / Cmd+V)
  document.addEventListener('paste', (e) => {
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const files = [];
    const items = e.clipboardData?.items || [];
    for (const it of items) {
      if (it.kind === 'file' && it.type.startsWith('image/')) {
        const f = it.getAsFile();
        if (f) {
          const ext = f.type.split('/')[1] || 'png';
          const named = new File([f], `pasted-image-${Date.now()}.${ext}`, { type: f.type });
          files.push(named);
        }
      }
    }
    if (files.length) addFiles(files);
  });

  // Sorting
  sortSelect?.addEventListener('change', (e) => {
    const mode = e.target.value;
    if (mode === 'name-asc') state.items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    else if (mode === 'name-desc') state.items.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
    else if (mode === 'size-desc') state.items.sort((a, b) => b.size - a.size);
    else if (mode === 'size-asc') state.items.sort((a, b) => a.size - b.size);
    else if (mode === 'date-desc') state.items.sort((a, b) => b.lastModified - a.lastModified);
    else if (mode === 'reverse') state.items.reverse();
    e.target.value = '';
    render();
  });

  rotateAllBtn?.addEventListener('click', () => {
    state.items.forEach((it) => { it.rotation = (it.rotation + 90) % 360; });
    render();
    showToast('Rotated all images 90° clockwise.');
  });

  clearAllBtn?.addEventListener('click', clearAll);

  // Segmented option buttons (orientation, margin, fitMode, bgColor)
  function bindSegmented(groupId, stateKey) {
    const group = document.getElementById(groupId);
    if (!group) return;
    group.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-value]');
      if (!btn) return;
      state[stateKey] = btn.dataset.value;
      group.querySelectorAll('[data-value]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      render();
    });
  }

  bindSegmented('orientationGroup', 'orientation');
  bindSegmented('marginGroup', 'margin');
  bindSegmented('fitModeGroup', 'fitMode');
  bindSegmented('bgColorGroup', 'bgColor');

  pageSizeSelect?.addEventListener('change', (e) => {
    state.pageSize = e.target.value;
    render();
  });

  qualitySelect?.addEventListener('change', (e) => {
    state.quality = e.target.value;
  });

  mergeToggle?.addEventListener('change', (e) => {
    state.merge = e.target.checked;
    if (pageNumbersToggle) pageNumbersToggle.disabled = !state.merge;
    render();
  });

  pageNumbersToggle?.addEventListener('change', (e) => {
    state.pageNumbers = e.target.checked;
    render();
  });

  filenameInput?.addEventListener('input', (e) => { state.filename = e.target.value; });
  docTitleInput?.addEventListener('input', (e) => { state.docTitle = e.target.value; });
  docAuthorInput?.addEventListener('input', (e) => { state.docAuthor = e.target.value; });

  convertBtn?.addEventListener('click', handleConvert);
  mobileConvertBtn?.addEventListener('click', handleConvert);
})();
