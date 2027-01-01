/**
 * Quick PDF Converter Complete PDF Tools Engine
 * Powers 18 tools across Organize, Optimize, Edit & Intelligence:
 *   Organize:     merge-pdf, split-pdf, remove-pages, extract-pages, organize-pdf, scan-to-pdf
 *   Optimize:     compress-pdf, repair-pdf, ocr-pdf
 *   Edit:         rotate-pdf, add-page-numbers, add-watermark, crop-pdf, edit-pdf, pdf-forms
 *   Intelligence: ai-summarizer, translate-pdf, pdf-to-markdown
 *
 * Uses lazy-loaded pdf-lib (vector PDF editing), PDF.js (rendering & text extraction),
 * Tesseract.js (client-side OCR), plus pure-JS RC4-128/MD5 PDF encryption and PageLoomEngine.
 */
(function (global) {
  'use strict';

  const enc = new TextEncoder();

  /* ==========================================================================
     Shared UI & Format Helpers
     ========================================================================== */
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const baseName = (n, fb) => String(n || '').replace(/\.[^.]+$/, '').trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/\s+/g, '-') || fb;
  const fmtBytes = (b) => { if (!b) return '0 B'; const u = ['B', 'KB', 'MB', 'GB']; const i = Math.min(3, Math.floor(Math.log(b) / Math.log(1024))); return (b / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1) + ' ' + u[i]; };

  function toast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg; el.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('show'), 3200);
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function setStatus(html, variant) {
    const el = document.getElementById('statusBanner');
    if (!el) return;
    if (!html) { el.className = 'status-banner'; el.innerHTML = ''; return; }
    el.className = 'status-banner active' + (variant ? ' ' + variant : '');
    el.innerHTML = html;
  }

  function showProgress(pct, label) {
    setStatus(`<strong>Processing privately in your browser...</strong>
      <div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, Math.max(0, pct))}%"></div></div>
      <div class="page-dims">${esc(label)}</div>`);
  }

  function showSuccess(title, meta, blob, filename) {
    downloadBlob(blob, filename);
    setStatus(`<div class="result-icon"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg></div>
      <h3 class="result-title">${esc(title)}</h3><p class="result-meta">${esc(meta)}</p>
      <div class="result-actions"><button type="button" class="btn btn-primary" id="dlAgainBtn">Download Again</button><button type="button" class="btn btn-secondary" onclick="location.reload()">Process Another</button></div>`, 'success');
    document.getElementById('dlAgainBtn')?.addEventListener('click', () => downloadBlob(blob, filename));
    document.getElementById('statusBanner')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function showError(msg) {
    setStatus(`<h3 class="result-title">Could not complete task</h3><p class="result-meta">${esc(msg)}</p>`, 'error');
  }

  function showWorkspace() {
    const dz = document.getElementById('dropzone');
    const ws = document.getElementById('convWorkspace');
    if (dz) dz.style.display = 'none';
    if (ws) ws.classList.add('active');
  }

  function parseRanges(input, max) {
    const raw = String(input || '').trim().toLowerCase();
    if (!raw || raw === 'all') return Array.from({ length: max }, (_, i) => i + 1);
    const s = new Set();
    raw.split(',').forEach((part) => {
      const m = part.trim().match(/^(\d+)\s*(?:-\s*(\d+))?$/);
      if (!m) return;
      let a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a;
      if (a > b) [a, b] = [b, a];
      for (let i = Math.max(1, a); i <= Math.min(max, b); i++) s.add(i);
    });
    return s.size ? Array.from(s).sort((x, y) => x - y) : [];
  }

  function bindDrop(onFiles, multi) {
    const input = document.getElementById('fileInput');
    const dz = document.getElementById('dropzone');
    document.getElementById('selectFilesBtn')?.addEventListener('click', (e) => { e.stopPropagation(); input?.click(); });
    dz?.addEventListener('click', () => input?.click());
    dz?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input?.click(); } });
    input?.addEventListener('change', (e) => {
      if (e.target.files?.length) onFiles(multi ? Array.from(e.target.files) : e.target.files[0]);
      e.target.value = '';
    });
    ['dragenter', 'dragover'].forEach((ev) => dz?.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag-over'); }));
    ['dragleave', 'drop'].forEach((ev) => dz?.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag-over'); }));
    dz?.addEventListener('drop', (e) => {
      if (e.dataTransfer?.files?.length) onFiles(multi ? Array.from(e.dataTransfer.files) : e.dataTransfer.files[0]);
    });
  }

  /* ==========================================================================
     Lazy Script Loaders (pdf-lib, PDF.js, Tesseract.js)
     ========================================================================== */
  const loaded = {};
  function loadScript(key, src, check) {
    if (check()) return Promise.resolve();
    if (loaded[key]) return loaded[key];
    loaded[key] = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src; s.async = true;
      s.onload = () => res();
      s.onerror = () => { delete loaded[key]; rej(new Error(`Failed to load ${key} library. Please check your internet connection.`)); };
      document.head.appendChild(s);
    });
    return loaded[key];
  }

  async function ensurePdfLib() {
    await loadScript('pdf-lib', 'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js', () => !!global.PDFLib);
    return global.PDFLib;
  }

  async function ensurePdfJs() {
    await loadScript('pdf.js', 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', () => !!global.pdfjsLib);
    global.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    return global.pdfjsLib;
  }

  async function ensureTesseract() {
    await loadScript('Tesseract.js', 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js', () => !!global.Tesseract);
    return global.Tesseract;
  }

  async function renderPageCanvas(pdfDoc, num, scale) {
    const page = await pdfDoc.getPage(num);
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return { canvas, page, width: canvas.width, height: canvas.height };
  }

  const canvasToJpg = (canvas, q = 0.85) => new Promise((res, rej) => {
    canvas.toBlob(async (b) => b ? res({ blob: b, bytes: new Uint8Array(await b.arrayBuffer()) }) : rej(new Error('Canvas export failed.')), 'image/jpeg', q);
  });

  /* ==========================================================================
     Pure-JS MD5 & RC4-128 (for real PDF 1.4 Standard Security Encryption)
     ========================================================================== */
  function md5(input) {
    const bytes = input instanceof Uint8Array ? input : enc.encode(input);
    const n = bytes.length;
    const bitLen = n * 8;
    const padLen = ((n + 8) % 64 === 0) ? 0 : 64 - ((n + 8) % 64);
    const buf = new Uint8Array(n + 1 + padLen + 8);
    buf.set(bytes); buf[n] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(buf.length - 8, bitLen >>> 0, true);
    dv.setUint32(buf.length - 4, Math.floor(bitLen / 0x100000000), true);
    const s = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
    const K = new Uint32Array(64);
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (let o = 0; o < buf.length; o += 64) {
      const M = new Uint32Array(16);
      for (let j = 0; j < 16; j++) M[j] = dv.getUint32(o + j * 4, true);
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        F = (F + A + K[i] + M[g]) >>> 0;
        A = D; D = C; C = B;
        B = (B + ((F << s[i]) | (F >>> (32 - s[i])))) >>> 0;
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
    }
    const out = new Uint8Array(16), odv = new DataView(out.buffer);
    odv.setUint32(0, a0, true); odv.setUint32(4, b0, true); odv.setUint32(8, c0, true); odv.setUint32(12, d0, true);
    return out;
  }

  function rc4(key, data) {
    const S = new Uint8Array(256);
    for (let i = 0; i < 256; i++) S[i] = i;
    let j = 0;
    for (let i = 0; i < 256; i++) {
      j = (j + S[i] + key[i % key.length]) & 255;
      const t = S[i]; S[i] = S[j]; S[j] = t;
    }
    const out = new Uint8Array(data.length);
    let i = 0; j = 0;
    for (let k = 0; k < data.length; k++) {
      i = (i + 1) & 255;
      j = (j + S[i]) & 255;
      const t = S[i]; S[i] = S[j]; S[j] = t;
      out[k] = data[k] ^ S[(S[i] + S[j]) & 255];
    }
    return out;
  }

  const PDF_PAD = new Uint8Array([0x28,0xBF,0x4E,0x5E,0x4E,0x75,0x8A,0x41,0x64,0x00,0x4E,0x56,0xFF,0xFA,0x01,0x08,0x2E,0x2E,0x00,0xB6,0xD0,0x68,0x3E,0x80,0x2F,0x0C,0xA9,0xFE,0x64,0x53,0x69,0x7A]);
  function padPwd(str) {
    const raw = enc.encode(str || '');
    const out = new Uint8Array(32);
    out.set(raw.subarray(0, 32));
    if (raw.length < 32) out.set(PDF_PAD.subarray(0, 32 - raw.length), raw.length);
    return out;
  }
  const toHex = (u8) => Array.from(u8).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();

  function buildEncryptedPdfFromImages(pageImgs, userPwd, ownerPwd, perms) {
    const id = new Uint8Array(16); crypto.getRandomValues(id);
    const P = perms >>> 0;
    const uPad = padPwd(userPwd), oPad = padPwd(ownerPwd || userPwd);

    // Owner hash (Rev 3, 128-bit)
    let oHash = md5(oPad);
    for (let i = 0; i < 50; i++) oHash = md5(oHash);
    let O = rc4(oHash.subarray(0, 16), uPad);
    for (let i = 1; i <= 19; i++) {
      const k = oHash.subarray(0, 16).map((b) => b ^ i);
      O = rc4(k, O);
    }

    // Encryption key (Rev 3, 128-bit)
    const pBytes = new Uint8Array(4); new DataView(pBytes.buffer).setUint32(0, P, true);
    const keySeed = new Uint8Array(32 + 32 + 4 + 16);
    keySeed.set(uPad, 0); keySeed.set(O, 32); keySeed.set(pBytes, 64); keySeed.set(id, 68);
    let encKey = md5(keySeed);
    for (let i = 0; i < 50; i++) encKey = md5(encKey.subarray(0, 16));
    encKey = encKey.subarray(0, 16);

    // User hash U (Rev 3)
    const uSeed = new Uint8Array(32 + 16); uSeed.set(PDF_PAD, 0); uSeed.set(id, 32);
    let U16 = rc4(encKey, md5(uSeed));
    for (let i = 1; i <= 19; i++) U16 = rc4(encKey.map((b) => b ^ i), U16);
    const U = new Uint8Array(32); U.set(U16, 0);

    function cryptObj(objId, data) {
      const kIn = new Uint8Array(encKey.length + 5);
      kIn.set(encKey);
      kIn[encKey.length] = objId & 0xff;
      kIn[encKey.length + 1] = (objId >> 8) & 0xff;
      kIn[encKey.length + 2] = (objId >> 16) & 0xff;
      kIn[encKey.length + 3] = 0; kIn[encKey.length + 4] = 0;
      const objKey = md5(kIn).subarray(0, Math.min(16, encKey.length + 5));
      return rc4(objKey, data);
    }

    const chunks = [], offsets = [0]; let pos = 0;
    const push = (u8) => { chunks.push(u8); pos += u8.length; };
    const pushS = (s) => push(enc.encode(s));
    const startObj = (n) => { offsets[n] = pos; pushS(`${n} 0 obj\n`); };
    const endObj = () => pushS('\nendobj\n');

    const n = pageImgs.length;
    const pageIds = pageImgs.map((_, i) => 6 + i * 3);
    push(new Uint8Array([0x25,0x50,0x44,0x46,0x2d,0x31,0x2e,0x34,0x0a,0x25,0xe2,0xe3,0xcf,0xd3,0x0a]));
    startObj(1); pushS('<< /Type /Catalog /Pages 2 0 R >>'); endObj();
    startObj(2); pushS(`<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(' ')}] /Count ${n} >>`); endObj();
    startObj(3);
    const pSigned = P | 0; // signed 32-bit representation
    pushS(`<< /Filter /Standard /V 2 /R 3 /Length 128 /P ${pSigned} /O <${toHex(O)}> /U <${toHex(U)}> >>`);
    endObj();

    pageImgs.forEach((im, i) => {
      const imgId = 4 + i * 3, cId = 5 + i * 3, pId = 6 + i * 3;
      const encImg = cryptObj(imgId, im.bytes);
      startObj(imgId);
      pushS(`<< /Type /XObject /Subtype /Image /Width ${im.width} /Height ${im.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${encImg.length} >>\nstream\n`);
      push(encImg); pushS('\nendstream'); endObj();

      const encContent = cryptObj(cId, enc.encode(`q\n${im.pageW.toFixed(2)} 0 0 ${im.pageH.toFixed(2)} 0 0 cm\n/Im${i} Do\nQ`));
      startObj(cId);
      pushS(`<< /Length ${encContent.length} >>\nstream\n`);
      push(encContent); pushS('\nendstream'); endObj();

      startObj(pId);
      pushS(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${im.pageW.toFixed(2)} ${im.pageH.toFixed(2)}] /Resources << /XObject << /Im${i} ${imgId} 0 R >> >> /Contents ${cId} 0 R >>`);
      endObj();
    });

    const total = 3 + n * 3, xref = pos;
    pushS(`xref\n0 ${total + 1}\n0000000000 65535 f \n`);
    for (let k = 1; k <= total; k++) pushS(`${String(offsets[k] || 0).padStart(10, '0')} 00000 n \n`);
    pushS(`trailer\n<< /Size ${total + 1} /Root 1 0 R /Encrypt 3 0 R /ID [<${toHex(id)}><${toHex(id)}>] >>\nstartxref\n${xref}\n%%EOF`);
    return new Blob(chunks, { type: 'application/pdf' });
  }

  /* ==========================================================================
     1. ORGANIZE PDF
     ========================================================================== */
  function initMergePdf() {
    let files = [];
    const renderList = () => {
      const list = document.getElementById('fileList');
      list.innerHTML = files.map((f, i) => `
        <div class="file-queue-row">
          <div class="file-queue-info"><strong>${i + 1}. ${esc(f.name)}</strong><span>${fmtBytes(f.size)}</span></div>
          <div class="admin-row-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-move="${i}:-1" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="btn btn-secondary btn-sm" data-move="${i}:1" ${i === files.length - 1 ? 'disabled' : ''}>↓</button>
            <button type="button" class="btn btn-danger-ghost btn-sm" data-del="${i}">Remove</button>
          </div>
        </div>`).join('');
      document.getElementById('fileMeta').textContent = `${files.length} PDF file(s)`;
    };
    bindDrop((list) => {
      files.push(...list.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name)));
      if (!files.length) return toast('Please choose valid PDF files.');
      showWorkspace(); renderList();
    }, true);
    document.getElementById('addMoreBtn')?.addEventListener('click', () => document.getElementById('fileInput').click());
    document.getElementById('fileList')?.addEventListener('click', (e) => {
      const mv = e.target.closest('[data-move]'); const dl = e.target.closest('[data-del]');
      if (mv) { const [i, d] = mv.dataset.move.split(':').map(Number); const j = i + d; if (j >= 0 && j < files.length) [files[i], files[j]] = [files[j], files[i]]; renderList(); }
      if (dl) { files.splice(Number(dl.dataset.del), 1); renderList(); }
    });
    document.getElementById('convertBtn')?.addEventListener('click', async () => {
      if (files.length < 2) return toast('Add at least 2 PDF files to merge.');
      try {
        const { PDFDocument } = await ensurePdfLib();
        const merged = await PDFDocument.create();
        for (let i = 0; i < files.length; i++) {
          showProgress((i / files.length) * 90, `Merging ${files[i].name}...`);
          const src = await PDFDocument.load(await files[i].arrayBuffer(), { ignoreEncryption: true });
          const copied = await merged.copyPages(src, src.getPageIndices());
          copied.forEach((p) => merged.addPage(p));
        }
        const bytes = await merged.save();
        const name = baseName(document.getElementById('filenameInput').value, 'merged-pdf');
        showSuccess('PDFs Merged Successfully', `${name}.pdf · ${merged.getPageCount()} pages · ${fmtBytes(bytes.length)}`, new Blob([bytes], { type: 'application/pdf' }), `${name}.pdf`);
      } catch (err) { showError(err.message); }
    });
  }

  function initPageSelectionTool(mode) {
    let rawBytes = null, pdfJsDoc = null, nameBase = 'document', pageState = [];
    const grid = document.getElementById('pdfPageGrid');

    const renderGrid = () => {
      grid.innerHTML = pageState.map((ps, i) => `
        <div class="pdf-page-tile ${ps.selected ? 'selected' : ''}" data-idx="${i}">
          <div class="pdf-page-tile-img" id="tileCanvas${i}"></div>
          <div class="pdf-page-tile-foot">
            <span>Page ${ps.num}${ps.rot ? ` · ${ps.rot}°` : ''}</span>
            <div style="display:flex;gap:4px">
              ${mode === 'organize' ? `<button type="button" class="card-icon-btn" data-act="rot" title="Rotate">↻</button><button type="button" class="card-icon-btn" data-act="left" ${i === 0 ? 'disabled' : ''}>‹</button><button type="button" class="card-icon-btn" data-act="right" ${i === pageState.length - 1 ? 'disabled' : ''}>›</button>` : ''}
              <input type="checkbox" ${ps.selected ? 'checked' : ''} data-act="toggle" aria-label="Select page ${ps.num}">
            </div>
          </div>
        </div>`).join('');
      pageState.forEach((ps, i) => {
        const slot = document.getElementById(`tileCanvas${i}`);
        if (slot && ps.canvas) { ps.canvas.style.transform = `rotate(${ps.rot}deg)`; slot.appendChild(ps.canvas); }
      });
      const selCount = pageState.filter((p) => p.selected).length;
      const meta = document.getElementById('fileMeta');
      if (meta) meta.textContent = mode === 'remove' ? `${selCount} marked for removal (${pageState.length - selCount} kept)` : `${selCount} of ${pageState.length} pages selected`;
    };

    bindDrop(async (file) => {
      try {
        showProgress(20, 'Loading PDF pages...');
        const pdfjs = await ensurePdfJs();
        rawBytes = new Uint8Array(await file.arrayBuffer());
        nameBase = baseName(file.name, 'document');
        pdfJsDoc = await pdfjs.getDocument({ data: rawBytes.slice() }).promise;
        pageState = [];
        for (let p = 1; p <= pdfJsDoc.numPages; p++) {
          let canvas = null;
          if (p <= 48) { canvas = (await renderPageCanvas(pdfJsDoc, p, 0.32)).canvas; }
          pageState.push({ num: p, rot: 0, selected: mode === 'remove' ? false : true, canvas });
        }
        const fn = document.getElementById('filenameInput'); if (fn) fn.value = `${nameBase}-${mode}`;
        const rng = document.getElementById('pageRangeInput'); if (rng) rng.value = mode === 'remove' ? '' : `1-${pdfJsDoc.numPages}`;
        setStatus(''); showWorkspace(); renderGrid();
      } catch (err) { showError(err.message); }
    });

    grid?.addEventListener('click', (e) => {
      const tile = e.target.closest('.pdf-page-tile'); if (!tile) return;
      const i = Number(tile.dataset.idx);
      const act = e.target.dataset.act;
      if (act === 'rot') { pageState[i].rot = (pageState[i].rot + 90) % 360; renderGrid(); }
      else if (act === 'left' && i > 0) { [pageState[i - 1], pageState[i]] = [pageState[i], pageState[i - 1]]; renderGrid(); }
      else if (act === 'right' && i < pageState.length - 1) { [pageState[i + 1], pageState[i]] = [pageState[i], pageState[i + 1]]; renderGrid(); }
      else if (act === 'toggle' || !e.target.closest('button')) {
        if (act !== 'toggle') pageState[i].selected = !pageState[i].selected;
        else pageState[i].selected = e.target.checked;
        renderGrid();
        const rng = document.getElementById('pageRangeInput');
        if (rng) rng.value = pageState.filter((p) => p.selected).map((p) => p.num).join(', ');
      }
    });

    document.getElementById('pageRangeInput')?.addEventListener('input', (e) => {
      const set = new Set(parseRanges(e.target.value, pageState.length));
      pageState.forEach((p) => { p.selected = set.has(p.num); });
      renderGrid();
    });

    document.getElementById('convertBtn')?.addEventListener('click', async () => {
      if (!rawBytes) return;
      try {
        const { PDFDocument, degrees } = await ensurePdfLib();
        const src = await PDFDocument.load(rawBytes.slice(), { ignoreEncryption: true });
        const outName = baseName(document.getElementById('filenameInput')?.value, `${nameBase}-${mode}`);

        if (mode === 'split') {
          const splitMode = document.getElementById('splitModeSelect')?.value || 'each';
          const entries = [];
          if (splitMode === 'each') {
            const chosen = pageState.filter((p) => p.selected).map((p) => p.num);
            if (!chosen.length) return toast('Select at least one page.');
            for (let i = 0; i < chosen.length; i++) {
              showProgress((i / chosen.length) * 90, `Splitting page ${chosen[i]}...`);
              const d = await PDFDocument.create();
              const [pg] = await d.copyPages(src, [chosen[i] - 1]); d.addPage(pg);
              entries.push({ name: `${outName}-p${String(chosen[i]).padStart(2, '0')}.pdf`, data: await d.save() });
            }
          } else {
            const every = Math.max(1, Number(document.getElementById('splitEveryInput')?.value || 2));
            for (let start = 0; start < src.getPageCount(); start += every) {
              const idxs = [];
              for (let j = start; j < Math.min(start + every, src.getPageCount()); j++) idxs.push(j);
              const d = await PDFDocument.create();
              (await d.copyPages(src, idxs)).forEach((pg) => d.addPage(pg));
              entries.push({ name: `${outName}-part-${Math.floor(start / every) + 1}.pdf`, data: await d.save() });
            }
          }
          const zip = global.PageLoomEngine.buildZip(entries);
          return showSuccess('PDF Split Complete', `${outName}.zip · ${entries.length} PDF files · ${fmtBytes(zip.size)}`, zip, `${outName}.zip`);
        }

        const out = await PDFDocument.create();
        const keep = mode === 'remove' ? pageState.filter((p) => !p.selected) : pageState.filter((p) => p.selected);
        if (!keep.length) return toast('At least one page must remain in the output PDF.');
        const copied = await out.copyPages(src, keep.map((p) => p.num - 1));
        copied.forEach((pg, idx) => {
          if (keep[idx].rot) pg.setRotation(degrees((pg.getRotation().angle + keep[idx].rot) % 360));
          out.addPage(pg);
        });
        const bytes = await out.save();
        showSuccess('PDF Ready', `${outName}.pdf · ${keep.length} pages · ${fmtBytes(bytes.length)}`, new Blob([bytes], { type: 'application/pdf' }), `${outName}.pdf`);
      } catch (err) { showError(err.message); }
    });
  }

  function initScanToPdf() {
    let scans = [], stream = null;
    const video = document.getElementById('scannerVideo');
    const startBtn = document.getElementById('startCamBtn');
    const snapBtn = document.getElementById('captureBtn');
    const grid = document.getElementById('scanGrid');

    const renderScans = () => {
      grid.innerHTML = scans.map((s, i) => `
        <div class="slide-card selected">
          <div class="page-card-head" style="margin:0"><span class="page-num">Scan ${i + 1}</span><button type="button" class="card-icon-btn danger" data-del="${i}">×</button></div>
          <div class="slide-thumb" style="aspect-ratio:3/4"><img src="${s.url}" alt="Scan ${i + 1}"></div>
        </div>`).join('');
      document.getElementById('fileMeta').textContent = `${scans.length} scanned page(s)`;
    };

    const applyFilter = (imgOrVideo, w, h) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      const filter = document.getElementById('scanFilterSelect').value;
      ctx.filter = filter === 'bw' ? 'grayscale(1) contrast(2.2) brightness(1.08)'
        : filter === 'gray' ? 'grayscale(1) contrast(1.25)'
        : filter === 'magic' ? 'contrast(1.35) saturate(1.15) brightness(1.06)' : 'none';
      ctx.drawImage(imgOrVideo, 0, 0, w, h);
      return c;
    };

    startBtn?.addEventListener('click', async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        video.srcObject = stream; video.style.display = 'block'; snapBtn.disabled = false;
        showWorkspace();
      } catch (err) { toast('Camera unavailable — upload document photos instead.'); }
    });

    snapBtn?.addEventListener('click', async () => {
      if (!video.videoWidth) return;
      const c = applyFilter(video, video.videoWidth, video.videoHeight);
      const { blob } = await canvasToJpg(c, 0.92);
      scans.push({ blob, url: URL.createObjectURL(blob) }); renderScans();
    });

    bindDrop(async (files) => {
      for (const f of files) {
        const url = URL.createObjectURL(f);
        const img = await new Promise((res, rej) => { const el = new Image(); el.onload = () => res(el); el.onerror = rej; el.src = url; });
        const c = applyFilter(img, img.naturalWidth, img.naturalHeight);
        URL.revokeObjectURL(url);
        const { blob } = await canvasToJpg(c, 0.92);
        scans.push({ blob, url: URL.createObjectURL(blob) });
      }
      showWorkspace(); renderScans();
    }, true);

    grid?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-del]');
      if (btn) { const [r] = scans.splice(Number(btn.dataset.del), 1); URL.revokeObjectURL(r.url); renderScans(); }
    });

    document.getElementById('convertBtn')?.addEventListener('click', async () => {
      if (!scans.length) return toast('Capture or upload at least one scan.');
      const items = scans.map((s, i) => ({ file: new File([s.blob], `scan-${i + 1}.jpg`, { type: 'image/jpeg' }), name: `scan-${i + 1}.jpg`, previewUrl: s.url, rotation: 0 }));
      const name = baseName(document.getElementById('filenameInput').value, 'scanned-document');
      const blob = await global.PageLoomEngine.buildPdf(items, { pageSize: 'a4', orientation: 'auto', margin: 'small', quality: 'original', title: name });
      showSuccess('Scanned PDF Created', `${name}.pdf · ${scans.length} page(s) · ${fmtBytes(blob.size)}`, blob, `${name}.pdf`);
    });
  }

  /* ==========================================================================
     2. OPTIMIZE PDF (Compress, Repair, OCR)
     ========================================================================== */
  function initCompressPdf() {
    let rawBytes = null, base = 'compressed';
    bindDrop((file) => {
      file.arrayBuffer().then((b) => {
        rawBytes = new Uint8Array(b); base = baseName(file.name, 'compressed');
        document.getElementById('fileMeta').textContent = `${file.name} · Original: ${fmtBytes(rawBytes.length)}`;
        document.getElementById('filenameInput').value = `${base}-compressed`;
        showWorkspace();
      });
    });
    document.getElementById('convertBtn')?.addEventListener('click', async () => {
      if (!rawBytes) return;
      try {
        const level = document.getElementById('levelSelect').value;
        const cfg = level === 'extreme' ? { dpi: 96, q: 0.45 } : level === 'recommended' ? { dpi: 130, q: 0.68 } : { dpi: 170, q: 0.82 };
        const pdfjs = await ensurePdfJs();
        const doc = await pdfjs.getDocument({ data: rawBytes.slice() }).promise;
        const items = [];
        for (let p = 1; p <= doc.numPages; p++) {
          showProgress((p / doc.numPages) * 90, `Compressing page ${p} of ${doc.numPages}...`);
          const { canvas } = await renderPageCanvas(doc, p, cfg.dpi / 72);
          const { blob } = await canvasToJpg(canvas, cfg.q);
          items.push({ file: new File([blob], `p-${p}.jpg`, { type: 'image/jpeg' }), name: `p-${p}.jpg`, previewUrl: URL.createObjectURL(blob), rotation: 0 });
          canvas.width = 0; canvas.height = 0;
        }
        const name = baseName(document.getElementById('filenameInput').value, `${base}-compressed`);
        const out = await global.PageLoomEngine.buildPdf(items, { pageSize: 'fit', margin: 'none', quality: 'original', title: name });
        items.forEach((it) => URL.revokeObjectURL(it.previewUrl));
        const pct = Math.max(0, Math.round((1 - out.size / rawBytes.length) * 100));
        showSuccess('PDF Compressed', `${fmtBytes(rawBytes.length)} → ${fmtBytes(out.size)} (${pct}% smaller)`, out, `${name}.pdf`);
      } catch (err) { showError(err.message); }
    });
  }

  function initRepairPdf() {
    let rawBytes = null, base = 'repaired';
    bindDrop((file) => {
      file.arrayBuffer().then((b) => {
        rawBytes = new Uint8Array(b); base = baseName(file.name, 'repaired');
        document.getElementById('fileMeta').textContent = `${file.name} · ${fmtBytes(rawBytes.length)}`;
        document.getElementById('filenameInput').value = `${base}-repaired`;
        showWorkspace();
      });
    });
    document.getElementById('convertBtn')?.addEventListener('click', async () => {
      if (!rawBytes) return;
      try {
        showProgress(35, 'Rebuilding PDF structure & xref table...');
        const { PDFDocument } = await ensurePdfLib();
        const doc = await PDFDocument.load(rawBytes.slice(), { ignoreEncryption: true, throwOnInvalidObject: false });
        const fresh = await PDFDocument.create();
        const copied = await fresh.copyPages(doc, doc.getPageIndices());
        copied.forEach((p) => fresh.addPage(p));
        const bytes = await fresh.save({ useObjectStreams: false });
        const name = baseName(document.getElementById('filenameInput').value, `${base}-repaired`);
        showSuccess('PDF Structure Rebuilt', `${name}.pdf · ${fresh.getPageCount()} pages recovered · ${fmtBytes(bytes.length)}`, new Blob([bytes], { type: 'application/pdf' }), `${name}.pdf`);
      } catch (_) {
        // Fallback: visual recovery via PDF.js
        try {
          const pdfjs = await ensurePdfJs();
          const pdoc = await pdfjs.getDocument({ data: rawBytes.slice() }).promise;
          const items = [];
          for (let p = 1; p <= pdoc.numPages; p++) {
            showProgress((p / pdoc.numPages) * 90, `Recovering page ${p}...`);
            const { canvas } = await renderPageCanvas(pdoc, p, 150 / 72);
            const { blob } = await canvasToJpg(canvas, 0.9);
            items.push({ file: new File([blob], `p-${p}.jpg`, { type: 'image/jpeg' }), name: `p-${p}.jpg`, previewUrl: URL.createObjectURL(blob), rotation: 0 });
          }
          const name = baseName(document.getElementById('filenameInput').value, `${base}-repaired`);
          const out = await global.PageLoomEngine.buildPdf(items, { pageSize: 'fit', margin: 'none', quality: 'original', title: name });
          items.forEach((it) => URL.revokeObjectURL(it.previewUrl));
          showSuccess('PDF Visually Recovered', `${name}.pdf · ${items.length} pages rebuilt · ${fmtBytes(out.size)}`, out, `${name}.pdf`);
        } catch (err2) { showError(err2.message); }
      }
    });
  }

  function initOcrPdf() {
    let rawBytes = null, base = 'ocr-result', fileType = 'pdf';
    bindDrop((file) => {
      file.arrayBuffer().then((b) => {
        rawBytes = new Uint8Array(b); base = baseName(file.name, 'ocr-result');
        fileType = /\.pdf$/i.test(file.name) ? 'pdf' : 'img';
        document.getElementById('fileMeta').textContent = `${file.name} · Ready for OCR`;
        showWorkspace();
      });
    });
    document.getElementById('convertBtn')?.addEventListener('click', async () => {
      if (!rawBytes) return;
      try {
        showProgress(10, 'Loading Tesseract.js OCR engine...');
        const Tesseract = await ensureTesseract();
        const lang = document.getElementById('langSelect').value || 'eng';
        const images = [];
        if (fileType === 'pdf') {
          const pdfjs = await ensurePdfJs();
          const doc = await pdfjs.getDocument({ data: rawBytes.slice() }).promise;
          for (let p = 1; p <= Math.min(doc.numPages, 25); p++) {
            showProgress(15, `Rendering page ${p} for OCR...`);
            images.push((await renderPageCanvas(doc, p, 2)).canvas);
          }
        } else {
          images.push(new Blob([rawBytes]));
        }
        let fullText = '';
        for (let i = 0; i < images.length; i++) {
          showProgress(20 + (i / images.length) * 75, `Running OCR on page ${i + 1} of ${images.length}...`);
          const res = await Tesseract.recognize(images[i], lang);
          fullText += (i > 0 ? `\n\n--- Page ${i + 1} ---\n\n` : '') + (res.data.text || '');
        }
        document.getElementById('ocrOutput').value = fullText.trim();
        setStatus(''); toast('OCR complete! You can copy or download the text.');
      } catch (err) { showError(err.message); }
    });
    document.getElementById('downloadTxtBtn')?.addEventListener('click', () => {
      downloadBlob(new Blob([document.getElementById('ocrOutput').value], { type: 'text/plain;charset=utf-8' }), `${base}.txt`);
    });
  }

  /* ==========================================================================
     3. EDIT PDF (Rotate, Page Numbers, Watermark, Crop, Edit/Annotate, Forms)
     ========================================================================== */
  function initSimplePdfLibTool(mode) {
    let rawBytes = null, base = 'edited';
    bindDrop((file) => {
      file.arrayBuffer().then(async (b) => {
        rawBytes = new Uint8Array(b); base = baseName(file.name, 'edited');
        document.getElementById('fileMeta').textContent = `${file.name} · ${fmtBytes(rawBytes.length)}`;
        const fn = document.getElementById('filenameInput'); if (fn) fn.value = `${base}-${mode}`;
        showWorkspace();
        if (mode === 'forms') {
          try {
            const { PDFDocument } = await ensurePdfLib();
            const doc = await PDFDocument.load(rawBytes.slice(), { ignoreEncryption: true });
            const fields = doc.getForm().getFields();
            const wrap = document.getElementById('formFieldsContainer');
            if (!fields.length) {
              wrap.innerHTML = '<p class="notice-bar">No interactive AcroForm fields were detected in this PDF. Try <strong>Edit PDF</strong> or <strong>Sign PDF</strong> to place text overlays directly on pages.</p>';
            } else {
              wrap.innerHTML = fields.map((f, i) => {
                const nm = f.getName();
                const type = f.constructor.name;
                if (type.includes('CheckBox')) {
                  return `<label class="toggle-row"><span><strong>${esc(nm)}</strong></span><input type="checkbox" data-field="${esc(nm)}" ${f.isChecked() ? 'checked' : ''}></label>`;
                }
                let val = ''; try { val = f.getText ? (f.getText() || '') : ''; } catch (_) {}
                return `<div class="acro-field-row"><label class="field-label">${esc(nm)}</label><input type="text" class="text-input" data-field="${esc(nm)}" value="${esc(val)}"></div>`;
              }).join('');
            }
          } catch (err) { showError(err.message); }
        }
      });
    });

    document.getElementById('convertBtn')?.addEventListener('click', async () => {
      if (!rawBytes) return;
      try {
        showProgress(40, 'Applying changes to PDF...');
        const { PDFDocument, StandardFonts, rgb, degrees } = await ensurePdfLib();
        const doc = await PDFDocument.load(rawBytes.slice(), { ignoreEncryption: true });
        const pages = doc.getPages();
        const outName = baseName(document.getElementById('filenameInput')?.value, `${base}-${mode}`);

        if (mode === 'rotate') {
          const deg = Number(document.getElementById('angleSelect').value);
          const idxs = parseRanges(document.getElementById('pageRangeInput').value, pages.length);
          idxs.forEach((p) => { const pg = pages[p - 1]; pg.setRotation(degrees((pg.getRotation().angle + deg) % 360)); });
        } else if (mode === 'pagenumbers') {
          const font = await doc.embedFont(StandardFonts.Helvetica);
          const pos = document.getElementById('positionSelect').value;
          const size = Number(document.getElementById('sizeInput').value || 11);
          const fmt = document.getElementById('formatSelect').value;
          const startNum = Number(document.getElementById('startNumInput').value || 1);
          pages.forEach((pg, i) => {
            const { width, height } = pg.getSize();
            const n = i + startNum, tot = pages.length + startNum - 1;
            const text = fmt === 'of' ? `Page ${n} of ${tot}` : fmt === 'slash' ? `${n} / ${tot}` : `${n}`;
            const tw = font.widthOfTextAtSize(text, size);
            const x = pos.includes('left') ? 32 : pos.includes('right') ? width - tw - 32 : (width - tw) / 2;
            const y = pos.includes('top') ? height - 28 : 22;
            pg.drawText(text, { x, y, size, font, color: rgb(0.18, 0.24, 0.22) });
          });
        } else if (mode === 'watermark') {
          const font = await doc.embedFont(StandardFonts.HelveticaBold);
          const text = document.getElementById('watermarkText').value || 'CONFIDENTIAL';
          const size = Number(document.getElementById('wmSize').value || 48);
          const opacity = Number(document.getElementById('wmOpacity').value || 25) / 100;
          const angle = Number(document.getElementById('wmAngle').value || 35);
          pages.forEach((pg) => {
            const { width, height } = pg.getSize();
            const tw = font.widthOfTextAtSize(text, size);
            pg.drawText(text, { x: (width - tw * 0.7) / 2, y: height / 2 - size / 2, size, font, rotate: degrees(angle), opacity, color: rgb(0.75, 0.25, 0.2) });
          });
        } else if (mode === 'crop') {
          const t = Number(document.getElementById('cropTop').value || 0);
          const r = Number(document.getElementById('cropRight').value || 0);
          const b = Number(document.getElementById('cropBottom').value || 0);
          const l = Number(document.getElementById('cropLeft').value || 0);
          pages.forEach((pg) => {
            const { width, height } = pg.getSize();
            const nw = Math.max(40, width - l - r), nh = Math.max(40, height - t - b);
            pg.setCropBox(l, b, nw, nh);
            pg.setMediaBox(l, b, nw, nh);
          });
        } else if (mode === 'forms') {
          const form = doc.getForm();
          document.querySelectorAll('[data-field]').forEach((el) => {
            try {
              const f = form.getField(el.dataset.field);
              if (el.type === 'checkbox' && f.check) { el.checked ? f.check() : f.uncheck(); }
              else if (f.setText) f.setText(el.value);
            } catch (_) {}
          });
          if (document.getElementById('flattenToggle')?.checked) form.flatten();
        }

        const bytes = await doc.save();
        showSuccess('PDF Updated', `${outName}.pdf · ${pages.length} page(s) · ${fmtBytes(bytes.length)}`, new Blob([bytes], { type: 'application/pdf' }), `${outName}.pdf`);
      } catch (err) { showError(err.message); }
    });
  }

  /* Interactive Canvas Overlay Tools: Edit PDF, Sign PDF, Redact PDF */
  function initCanvasOverlayTool(mode) {
    let rawBytes = null, pdfDoc = null, base = 'edited', curPage = 1;
    let overlayCanvas, bgCanvas, ctx;
    const pageOverlays = new Map(); // pageNum -> dataURL of drawings
    let drawing = false, startX = 0, startY = 0, snapBefore = null;
    let activeSigData = null;

    const canvas = document.getElementById('annotCanvas');
    const getPos = (e) => {
      const r = canvas.getBoundingClientRect();
      const pt = e.touches ? e.touches[0] : e;
      return { x: (pt.clientX - r.left) * (canvas.width / r.width), y: (pt.clientY - r.top) * (canvas.height / r.height) };
    };

    const loadPage = async (p) => {
      curPage = p;
      const rendered = await renderPageCanvas(pdfDoc, p, 1.4);
      bgCanvas = rendered.canvas;
      canvas.width = bgCanvas.width; canvas.height = bgCanvas.height;
      ctx = canvas.getContext('2d');
      ctx.drawImage(bgCanvas, 0, 0);
      if (pageOverlays.has(p)) {
        const img = new Image(); img.onload = () => ctx.drawImage(img, 0, 0); img.src = pageOverlays.get(p);
      } else {
        overlayCanvas = document.createElement('canvas');
        overlayCanvas.width = canvas.width; overlayCanvas.height = canvas.height;
      }
      document.getElementById('pageIndicator').textContent = `Page ${curPage} / ${pdfDoc.numPages}`;
    };

    const saveCurOverlay = () => {
      pageOverlays.set(curPage, canvas.toDataURL('image/png'));
    };

    if (canvas) {
      canvas.addEventListener('pointerdown', (e) => {
        if (!pdfDoc) return;
        const tool = mode === 'redact' ? 'redact' : mode === 'sign' ? 'sign' : (document.getElementById('drawToolSelect')?.value || 'pen');
        const p = getPos(e);
        if (tool === 'text') {
          const txt = document.getElementById('annotText')?.value || 'Note';
          ctx.fillStyle = document.getElementById('drawColor')?.value || '#1B5E4B';
          ctx.font = 'bold 26px sans-serif';
          ctx.fillText(txt, p.x, p.y);
          saveCurOverlay(); return;
        }
        if (tool === 'sign') {
          if (!activeSigData) return toast('Create a signature first in the right panel.');
          const img = new Image();
          img.onload = () => {
            const w = Number(document.getElementById('sigSize')?.value || 220);
            const h = (img.naturalHeight / Math.max(1, img.naturalWidth)) * w;
            ctx.drawImage(img, p.x - w / 2, p.y - h / 2, w, h);
            saveCurOverlay();
          };
          img.src = activeSigData; return;
        }
        drawing = true; startX = p.x; startY = p.y;
        snapBefore = ctx.getImageData(0, 0, canvas.width, canvas.height);
        if (tool === 'pen' || tool === 'highlight') {
          ctx.beginPath(); ctx.moveTo(p.x, p.y);
        }
      });

      canvas.addEventListener('pointermove', (e) => {
        if (!drawing) return;
        const p = getPos(e);
        const tool = mode === 'redact' ? 'redact' : (document.getElementById('drawToolSelect')?.value || 'pen');
        if (tool === 'redact') {
          ctx.putImageData(snapBefore, 0, 0);
          ctx.fillStyle = '#000000';
          ctx.fillRect(Math.min(startX, p.x), Math.min(startY, p.y), Math.abs(p.x - startX), Math.abs(p.y - startY));
        } else if (tool === 'rect') {
          ctx.putImageData(snapBefore, 0, 0);
          ctx.strokeStyle = document.getElementById('drawColor')?.value || '#C86D3B';
          ctx.lineWidth = 4;
          ctx.strokeRect(startX, startY, p.x - startX, p.y - startY);
        } else {
          ctx.strokeStyle = tool === 'highlight' ? 'rgba(255, 224, 102, 0.38)' : (document.getElementById('drawColor')?.value || '#1B5E4B');
          ctx.lineWidth = tool === 'highlight' ? 26 : 3.5;
          ctx.lineCap = 'round';
          ctx.lineTo(p.x, p.y); ctx.stroke();
        }
      });

      window.addEventListener('pointerup', () => {
        if (!drawing) return;
        drawing = false; saveCurOverlay();
      });
    }

    // Signature pad helper
    if (mode === 'sign') {
      const pad = document.getElementById('sigPad');
      const pctx = pad?.getContext('2d');
      let pd = false;
      pad?.addEventListener('pointerdown', (e) => {
        pd = true; const r = pad.getBoundingClientRect();
        pctx.strokeStyle = '#14241E'; pctx.lineWidth = 3; pctx.lineCap = 'round';
        pctx.beginPath(); pctx.moveTo((e.clientX - r.left) * (pad.width / r.width), (e.clientY - r.top) * (pad.height / r.height));
      });
      pad?.addEventListener('pointermove', (e) => {
        if (!pd) return; const r = pad.getBoundingClientRect();
        pctx.lineTo((e.clientX - r.left) * (pad.width / r.width), (e.clientY - r.top) * (pad.height / r.height)); pctx.stroke();
      });
      window.addEventListener('pointerup', () => { if (pd) { pd = false; activeSigData = pad.toDataURL('image/png'); } });
      document.getElementById('clearSigBtn')?.addEventListener('click', () => { pctx.clearRect(0, 0, pad.width, pad.height); activeSigData = null; });
      document.getElementById('applyTypedSigBtn')?.addEventListener('click', () => {
        const txt = document.getElementById('typedSigInput').value.trim();
        if (!txt) return;
        pctx.clearRect(0, 0, pad.width, pad.height);
        pctx.fillStyle = '#14241E'; pctx.font = 'italic 46px Georgia, serif'; pctx.textAlign = 'center';
        pctx.fillText(txt, pad.width / 2, pad.height / 2 + 16);
        activeSigData = pad.toDataURL('image/png'); toast('Signature ready — click anywhere on the PDF to place it!');
      });
      document.getElementById('sigUploadInput')?.addEventListener('change', (e) => {
        const f = e.target.files?.[0]; if (!f) return;
        const r = new FileReader(); r.onload = () => { activeSigData = r.result; toast('Signature image loaded — click on the PDF to place!'); }; r.readAsDataURL(f);
      });
    }

    document.getElementById('clearPageBtn')?.addEventListener('click', () => { pageOverlays.delete(curPage); loadPage(curPage); });
    document.getElementById('prevPageBtn')?.addEventListener('click', () => { if (pdfDoc && curPage > 1) loadPage(curPage - 1); });
    document.getElementById('nextPageBtn')?.addEventListener('click', () => { if (pdfDoc && curPage < pdfDoc.numPages) loadPage(curPage + 1); });

    bindDrop(async (file) => {
      try {
        showProgress(25, 'Opening PDF...');
        const pdfjs = await ensurePdfJs();
        rawBytes = new Uint8Array(await file.arrayBuffer());
        base = baseName(file.name, mode);
        pdfDoc = await pdfjs.getDocument({ data: rawBytes.slice() }).promise;
        document.getElementById('filenameInput').value = `${base}-${mode}`;
        setStatus(''); showWorkspace(); await loadPage(1);
      } catch (err) { showError(err.message); }
    });

    document.getElementById('convertBtn')?.addEventListener('click', async () => {
      if (!pdfDoc) return;
      const items = [];
      for (let p = 1; p <= pdfDoc.numPages; p++) {
        showProgress((p / pdfDoc.numPages) * 90, `Baking page ${p} of ${pdfDoc.numPages}...`);
        let srcCanvas;
        if (pageOverlays.has(p)) {
          const { canvas: bg } = await renderPageCanvas(pdfDoc, p, 1.4);
          const ov = await new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.src = pageOverlays.get(p); });
          bg.getContext('2d').drawImage(ov, 0, 0, bg.width, bg.height);
          srcCanvas = bg;
        } else {
          srcCanvas = (await renderPageCanvas(pdfDoc, p, 1.5)).canvas;
        }
        const { blob } = await canvasToJpg(srcCanvas, 0.92);
        items.push({ file: new File([blob], `p-${p}.jpg`, { type: 'image/jpeg' }), name: `p-${p}.jpg`, previewUrl: URL.createObjectURL(blob), rotation: 0 });
      }
      const name = baseName(document.getElementById('filenameInput').value, `${base}-${mode}`);
      const out = await global.PageLoomEngine.buildPdf(items, { pageSize: 'fit', margin: 'none', quality: 'original', title: name });
      items.forEach((it) => URL.revokeObjectURL(it.previewUrl));
      showSuccess(mode === 'redact' ? 'Redacted PDF Ready (Permanently Burned)' : 'Signed / Edited PDF Ready', `${name}.pdf · ${items.length} page(s) · ${fmtBytes(out.size)}`, out, `${name}.pdf`);
    });
  }

  /* ==========================================================================
     4. PDF SECURITY (Unlock, Protect, Compare)
     ========================================================================== */
  function initUnlockPdf() {
    let rawBytes = null, base = 'unlocked';
    bindDrop((file) => {
      file.arrayBuffer().then((b) => {
        rawBytes = new Uint8Array(b); base = baseName(file.name, 'unlocked');
        document.getElementById('fileMeta').textContent = `${file.name} · Enter password to unlock`;
        document.getElementById('filenameInput').value = `${base}-unlocked`;
        showWorkspace();
      });
    });
    document.getElementById('convertBtn')?.addEventListener('click', async () => {
      if (!rawBytes) return;
      const password = document.getElementById('passwordInput').value;
      try {
        showProgress(25, 'Decrypting PDF locally...');
        const pdfjs = await ensurePdfJs();
        const doc = await pdfjs.getDocument({ data: rawBytes.slice(), password }).promise;
        const items = [];
        for (let p = 1; p <= doc.numPages; p++) {
          showProgress((p / doc.numPages) * 90, `Rebuilding unlocked page ${p} of ${doc.numPages}...`);
          const { canvas } = await renderPageCanvas(doc, p, 150 / 72);
          const { blob } = await canvasToJpg(canvas, 0.92);
          items.push({ file: new File([blob], `p-${p}.jpg`, { type: 'image/jpeg' }), name: `p-${p}.jpg`, previewUrl: URL.createObjectURL(blob), rotation: 0 });
        }
        const name = baseName(document.getElementById('filenameInput').value, `${base}-unlocked`);
        const out = await global.PageLoomEngine.buildPdf(items, { pageSize: 'fit', margin: 'none', quality: 'original', title: name });
        items.forEach((it) => URL.revokeObjectURL(it.previewUrl));
        showSuccess('PDF Unlocked', `${name}.pdf · Password removed · ${fmtBytes(out.size)}`, out, `${name}.pdf`);
      } catch (err) { showError(err.message.includes('password') ? 'Incorrect password. Please double-check and try again.' : err.message); }
    });
  }

  function initProtectPdf() {
    let rawBytes = null, base = 'protected';
    bindDrop((file) => {
      file.arrayBuffer().then((b) => {
        rawBytes = new Uint8Array(b); base = baseName(file.name, 'protected');
        document.getElementById('fileMeta').textContent = `${file.name} · Ready to encrypt`;
        document.getElementById('filenameInput').value = `${base}-protected`;
        showWorkspace();
      });
    });
    document.getElementById('convertBtn')?.addEventListener('click', async () => {
      if (!rawBytes) return;
      const pwd = document.getElementById('passwordInput').value;
      const confirmPwd = document.getElementById('confirmPasswordInput').value;
      if (!pwd) return toast('Enter a password to protect your PDF.');
      if (pwd !== confirmPwd) return toast('Passwords do not match.');
      try {
        const pdfjs = await ensurePdfJs();
        const doc = await pdfjs.getDocument({ data: rawBytes.slice() }).promise;
        const pageImgs = [];
        for (let p = 1; p <= doc.numPages; p++) {
          showProgress((p / doc.numPages) * 88, `Encrypting page ${p} of ${doc.numPages}...`);
          const { canvas, width, height, page } = await renderPageCanvas(doc, p, 150 / 72);
          const vp1 = page.getViewport({ scale: 1 });
          const { bytes } = await canvasToJpg(canvas, 0.9);
          pageImgs.push({ bytes, width, height, pageW: vp1.width, pageH: vp1.height });
        }
        const allowPrint = document.getElementById('allowPrintToggle')?.checked;
        const perms = 0xFFFFF0C0 | (allowPrint ? 4 : 0);
        const blob = buildEncryptedPdfFromImages(pageImgs, pwd, pwd + '-owner', perms);
        const name = baseName(document.getElementById('filenameInput').value, `${base}-protected`);
        showSuccess('PDF Password-Protected (RC4 128-bit)', `${name}.pdf · ${pageImgs.length} page(s) · ${fmtBytes(blob.size)}`, blob, `${name}.pdf`);
      } catch (err) { showError(err.message); }
    });
  }

  function initComparePdf() {
    let docA = null, docB = null;
    const loadOne = async (file, which) => {
      const pdfjs = await ensurePdfJs();
      const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
      if (which === 'A') docA = doc; else docB = doc;
      document.getElementById(`label${which}`).textContent = `${file.name} (${doc.numPages} p.)`;
      if (docA && docB) {
        showWorkspace();
        await renderDiff(1);
      }
    };
    const renderDiff = async (p) => {
      const cA = document.getElementById('canvasA');
      const cB = document.getElementById('canvasB');
      const rA = await renderPageCanvas(docA, Math.min(p, docA.numPages), 0.9);
      const rB = await renderPageCanvas(docB, Math.min(p, docB.numPages), 0.9);
      cA.width = rA.width; cA.height = rA.height; cA.getContext('2d').drawImage(rA.canvas, 0, 0);
      cB.width = rB.width; cB.height = rB.height; cB.getContext('2d').drawImage(rB.canvas, 0, 0);

      const tA = (await rA.page.getTextContent()).items.map((i) => i.str).join(' ');
      const tB = (await rB.page.getTextContent()).items.map((i) => i.str).join(' ');
      const wA = new Set(tA.split(/\s+/).filter(Boolean));
      const wB = new Set(tB.split(/\s+/).filter(Boolean));
      const added = [...wB].filter((w) => !wA.has(w)).slice(0, 40);
      const removed = [...wA].filter((w) => !wB.has(w)).slice(0, 40);
      document.getElementById('diffSummary').innerHTML = (!added.length && !removed.length)
        ? '<strong>No text differences detected on this page.</strong>'
        : `<p><strong>Added in B:</strong> ${added.map((w) => `<span class="diff-added">${esc(w)}</span>`).join(' ') || 'None'}</p><p><strong>Removed from A:</strong> ${removed.map((w) => `<span class="diff-removed">${esc(w)}</span>`).join(' ') || 'None'}</p>`;
    };
    document.getElementById('fileA')?.addEventListener('change', (e) => e.target.files[0] && loadOne(e.target.files[0], 'A'));
    document.getElementById('fileB')?.addEventListener('change', (e) => e.target.files[0] && loadOne(e.target.files[0], 'B'));
    document.getElementById('comparePageInput')?.addEventListener('change', (e) => docA && docB && renderDiff(Math.max(1, Number(e.target.value || 1))));
  }

  /* ==========================================================================
     5. PDF INTELLIGENCE (AI Summarizer, Translate PDF, PDF to Markdown)
     ========================================================================== */
  async function extractAllText(file) {
    const pdfjs = await ensurePdfJs();
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const pages = [];
    for (let p = 1; p <= doc.numPages; p++) {
      showProgress((p / doc.numPages) * 85, `Reading page ${p} of ${doc.numPages}...`);
      const pg = await doc.getPage(p);
      const tc = await pg.getTextContent();
      pages.push({ page: p, items: tc.items, text: tc.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim() });
    }
    return { numPages: doc.numPages, pages };
  }

  function initSummarizer() {
    let rawText = '', base = 'summary';
    const STOP = new Set('the,a,an,and,or,but,in,on,at,to,for,of,with,by,from,as,is,was,are,were,be,been,being,that,this,these,those,it,its,they,them,their,we,our,you,your,he,she,his,her,not,no,so,if,then,than,also,can,will,would,should,could,have,has,had,do,does,did,into,about,over,after,more,most,such,all,any,some'.split(','));

    const runSummary = () => {
      const n = Number(document.getElementById('bulletCount')?.value || 6);
      const sentences = rawText.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+/g) || [rawText];
      const freq = new Map();
      rawText.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).forEach((w) => {
        if (w.length > 3 && !STOP.has(w)) freq.set(w, (freq.get(w) || 0) + 1);
      });
      const scored = sentences.map((s, idx) => {
        const ws = s.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/);
        let score = 0; ws.forEach((w) => { score += freq.get(w) || 0; });
        return { s: s.trim(), idx, score: score / Math.max(4, ws.length) };
      });
      const top = scored.sort((a, b) => b.score - a.score).slice(0, n).sort((a, b) => a.idx - b.idx);
      const keywords = Array.from(freq.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8).map((x) => x[0]);
      document.getElementById('summaryOutput').innerHTML = `<h3>Key Takeaways</h3><ul>${top.map((t) => `<li>${esc(t.s)}</li>`).join('')}</ul><p style="margin-top:16px"><strong>Top Keywords:</strong> ${keywords.map((k) => `<span class="stat-badge" style="margin:2px">${esc(k)}</span>`).join(' ')}</p>`;
    };

    bindDrop(async (file) => {
      try {
        base = baseName(file.name, 'summary');
        const data = await extractAllText(file);
        rawText = data.pages.map((p) => p.text).join(' ');
        const words = rawText.split(/\s+/).filter(Boolean).length;
        document.getElementById('kpiPages').textContent = data.numPages;
        document.getElementById('kpiWords').textContent = words;
        document.getElementById('kpiRead').textContent = `${Math.max(1, Math.round(words / 220))} min`;
        runSummary(); setStatus(''); showWorkspace();
      } catch (err) { showError(err.message); }
    });
    document.getElementById('bulletCount')?.addEventListener('change', () => rawText && runSummary());
    document.getElementById('copyBtn')?.addEventListener('click', () => { navigator.clipboard.writeText(document.getElementById('summaryOutput').innerText); toast('Summary copied!'); });
  }

  function initTranslatePdf() {
    let base = 'translation';
    bindDrop(async (file) => {
      try {
        base = baseName(file.name, 'translation');
        const data = await extractAllText(file);
        document.getElementById('sourceText').value = data.pages.map((p) => `--- Page ${p.page} ---\n${p.text}`).join('\n\n');
        setStatus(''); showWorkspace();
      } catch (err) { showError(err.message); }
    });
    document.getElementById('googleTransBtn')?.addEventListener('click', () => {
      const lang = document.getElementById('targetLang').value;
      const chunk = encodeURIComponent(document.getElementById('sourceText').value.slice(0, 4500));
      window.open(`https://translate.google.com/?sl=auto&tl=${lang}&text=${chunk}&op=translate`, '_blank', 'noopener');
    });
    document.getElementById('deeplBtn')?.addEventListener('click', () => {
      const lang = document.getElementById('targetLang').value;
      const chunk = encodeURIComponent(document.getElementById('sourceText').value.slice(0, 4500));
      window.open(`https://www.deepl.com/translator#auto/${lang}/${chunk}`, '_blank', 'noopener');
    });
    document.getElementById('copyBtn')?.addEventListener('click', () => { navigator.clipboard.writeText(document.getElementById('sourceText').value); toast('Text copied!'); });
  }

  function initPdfToMarkdown() {
    let base = 'document';
    bindDrop(async (file) => {
      try {
        base = baseName(file.name, 'document');
        const data = await extractAllText(file);
        const md = [];
        data.pages.forEach((pg, pi) => {
          if (pi > 0) md.push('\n---\n');
          const rows = [];
          pg.items.forEach((it) => {
            if (!it.str || !it.str.trim()) return;
            const y = it.transform[5], h = Math.abs(it.height || it.transform[0] || 10);
            let r = rows.find((x) => Math.abs(x.y - y) < Math.max(4, h * 0.45));
            if (!r) { r = { y, maxH: h, str: [] }; rows.push(r); }
            r.str.push(it.str); r.maxH = Math.max(r.maxH, h);
          });
          rows.sort((a, b) => b.y - a.y).forEach((r) => {
            const line = r.str.join(' ').replace(/\s+/g, ' ').trim();
            if (!line) return;
            if (r.maxH >= 18) md.push(`# ${line}\n`);
            else if (r.maxH >= 14) md.push(`## ${line}\n`);
            else if (/^[•\-*]\s+/.test(line)) md.push(`- ${line.replace(/^[•\-*]\s+/, '')}`);
            else md.push(`${line}\n`);
          });
        });
        document.getElementById('mdOutput').value = md.join('\n').replace(/\n{3,}/g, '\n\n').trim();
        document.getElementById('filenameInput').value = base;
        setStatus(''); showWorkspace();
      } catch (err) { showError(err.message); }
    });
    document.getElementById('copyBtn')?.addEventListener('click', () => { navigator.clipboard.writeText(document.getElementById('mdOutput').value); toast('Markdown copied!'); });
    document.getElementById('convertBtn')?.addEventListener('click', () => {
      const name = baseName(document.getElementById('filenameInput').value, base);
      downloadBlob(new Blob([document.getElementById('mdOutput').value], { type: 'text/markdown;charset=utf-8' }), `${name}.md`);
      toast(`Downloaded ${name}.md`);
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    const root = document.getElementById('toolRoot');
    if (!root) return;
    const t = root.dataset.tool;
    const map = {
      'merge-pdf': initMergePdf,
      'split-pdf': () => initPageSelectionTool('split'),
      'remove-pages': () => initPageSelectionTool('remove'),
      'extract-pages': () => initPageSelectionTool('extract'),
      'organize-pdf': () => initPageSelectionTool('organize'),
      'scan-to-pdf': initScanToPdf,
      'compress-pdf': initCompressPdf,
      'repair-pdf': initRepairPdf,
      'ocr-pdf': initOcrPdf,
      'rotate-pdf': () => initSimplePdfLibTool('rotate'),
      'add-page-numbers': () => initSimplePdfLibTool('pagenumbers'),
      'add-watermark': () => initSimplePdfLibTool('watermark'),
      'crop-pdf': () => initSimplePdfLibTool('crop'),
      'edit-pdf': () => initCanvasOverlayTool('edit'),
      'pdf-forms': () => initSimplePdfLibTool('forms'),
      'ai-summarizer': initSummarizer,
      'translate-pdf': initTranslatePdf,
      'pdf-to-markdown': initPdfToMarkdown
    };
    if (map[t]) map[t]();
  });
})(window);
