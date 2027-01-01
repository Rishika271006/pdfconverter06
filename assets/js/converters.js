/**
 * Quick PDF Converter Universal Document & PDF Converters Engine
 * Powers all 9 additional converters alongside JPG/PNG/WebP to PDF:
 *   - Convert TO PDF:   word-to-pdf, powerpoint-to-pdf, excel-to-pdf, html-to-pdf
 *   - Convert FROM PDF: pdf-to-jpg, pdf-to-word, pdf-to-powerpoint, pdf-to-excel
 *
 * Uses native browser APIs (DecompressionStream, DOMParser, Canvas, Blob) +
 * PageLoomEngine.buildPdf / buildZip + lazy-loaded PDF.js only for PDF-reading tools.
 */
(function (global) {
  'use strict';

  const enc = new TextEncoder();
  const dec = new TextDecoder('utf-8');

  const SIZES = {
    a4:     { w: 595.28, h: 841.89 },
    letter: { w: 612.0,  h: 792.0  },
    legal:  { w: 612.0,  h: 1008.0 },
    a3:     { w: 841.89, h: 1190.55 }
  };

  /* ==========================================================================
     General Utilities
     ========================================================================== */
  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function escapeXml(s) {
    return String(s ?? '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }

  function pdfSafeText(s) {
    return String(s ?? '')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2013\u2014]/g, '-')
      .replace(/\u2026/g, '...')
      .replace(/\u2022/g, '*')
      .replace(/\u00A0/g, ' ')
      .replace(/[^\x20-\x7E]/g, ' ')
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
  }

  function sanitizeBase(name, fallback) {
    return String(name || '')
      .replace(/\.[^.]+$/, '')
      .trim()
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || fallback;
  }

  function formatBytes(b) {
    if (!b) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(u.length - 1, Math.floor(Math.log(b) / Math.log(1024)));
    return (b / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1) + ' ' + u[i];
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return url;
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove('show'), 3200);
  }

  function setStatus(html, variant) {
    const el = document.getElementById('statusBanner');
    if (!el) return;
    if (!html) { el.className = 'status-banner'; el.innerHTML = ''; return; }
    el.className = 'status-banner active' + (variant ? ' ' + variant : '');
    el.innerHTML = html;
  }

  function renderProgress(pct, label) {
    setStatus(`
      <strong>Working privately in your browser...</strong>
      <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
        <div class="progress-fill" style="width:${pct}%"></div>
      </div>
      <div class="page-dims">${escapeHtml(label)}</div>
    `);
  }

  function renderSuccess(title, meta, blob, filename) {
    downloadBlob(blob, filename);
    setStatus(`
      <div class="result-icon">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>
      </div>
      <h3 class="result-title">${escapeHtml(title)}</h3>
      <p class="result-meta">${escapeHtml(meta)}</p>
      <div class="result-actions">
        <button type="button" class="btn btn-primary" id="dlAgainBtn">Download Again</button>
        <button type="button" class="btn btn-secondary" id="resetToolBtn">Convert Another File</button>
      </div>
    `, 'success');
    document.getElementById('dlAgainBtn')?.addEventListener('click', () => downloadBlob(blob, filename));
    document.getElementById('resetToolBtn')?.addEventListener('click', () => location.reload());
    document.getElementById('statusBanner')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function parsePageRange(input, maxPages) {
    const raw = String(input || '').trim().toLowerCase();
    if (!raw || raw === 'all') return Array.from({ length: maxPages }, (_, i) => i + 1);
    const set = new Set();
    raw.split(',').forEach((part) => {
      const m = part.trim().match(/^(\d+)\s*(?:-\s*(\d+))?$/);
      if (!m) return;
      let a = parseInt(m[1], 10);
      let b = m[2] ? parseInt(m[2], 10) : a;
      if (a > b) [a, b] = [b, a];
      for (let i = Math.max(1, a); i <= Math.min(maxPages, b); i++) set.add(i);
    });
    return set.size ? Array.from(set).sort((x, y) => x - y) : Array.from({ length: maxPages }, (_, i) => i + 1);
  }

  /* ==========================================================================
     Pure-JS ZIP Reader (uses native DecompressionStream('deflate-raw'))
     ========================================================================== */
  async function inflateRaw(bytes) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('Your browser does not support native ZIP decompression. Please update Chrome, Edge, Firefox, or Safari.');
    }
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }

  async function unzipFiles(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);

    // Find End of Central Directory (EOCD) signature 0x06054b50
    let eocd = -1;
    const minPos = Math.max(0, bytes.length - 65558);
    for (let i = bytes.length - 22; i >= minPos; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd === -1) throw new Error('Invalid or corrupted Office file (ZIP header not found).');

    const totalEntries = view.getUint16(eocd + 10, true);
    let cdOffset = view.getUint32(eocd + 16, true);
    const entries = new Map();

    for (let i = 0; i < totalEntries; i++) {
      if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
      const method = view.getUint16(cdOffset + 10, true);
      const compSize = view.getUint32(cdOffset + 20, true);
      const nameLen = view.getUint16(cdOffset + 28, true);
      const extraLen = view.getUint16(cdOffset + 30, true);
      const commentLen = view.getUint16(cdOffset + 32, true);
      const localOff = view.getUint32(cdOffset + 42, true);
      const name = dec.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
      cdOffset += 46 + nameLen + extraLen + commentLen;

      if (name.endsWith('/')) continue;
      const lhNameLen = view.getUint16(localOff + 26, true);
      const lhExtraLen = view.getUint16(localOff + 28, true);
      const dataStart = localOff + 30 + lhNameLen + lhExtraLen;
      const compData = bytes.subarray(dataStart, dataStart + compSize);

      entries.set(name, { method, compData });
    }

    return {
      names: () => Array.from(entries.keys()),
      has: (name) => entries.has(name),
      async getBytes(name) {
        const entry = entries.get(name);
        if (!entry) return null;
        if (entry.method === 0) return entry.compData;
        if (entry.method === 8) return inflateRaw(entry.compData);
        throw new Error(`Unsupported ZIP compression method (${entry.method}) for ${name}`);
      },
      async getText(name) {
        const b = await this.getBytes(name);
        return b ? dec.decode(b) : null;
      }
    };
  }

  function parseXml(xmlText) {
    return new DOMParser().parseFromString(xmlText, 'application/xml');
  }

  function byLocal(root, tag) {
    return Array.from(root.getElementsByTagName('*')).filter((el) => el.localName === tag);
  }

  function childLocal(el, tag) {
    return Array.from(el.children).filter((c) => c.localName === tag);
  }

  /* ==========================================================================
     Pure-JS Selectable-Text Vector PDF 1.4 Generator
     Supports headings, paragraphs, bullets, tables, word wrap, page numbers
     ========================================================================== */
  function wrapText(text, fontSize, maxWidth) {
    const avgCharW = fontSize * 0.51;
    const maxChars = Math.max(8, Math.floor(maxWidth / avgCharW));
    const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ');
    if (!words.length || (words.length === 1 && !words[0])) return [''];
    const lines = [];
    let cur = '';
    for (const w of words) {
      if (!cur) {
        if (w.length > maxChars) {
          for (let i = 0; i < w.length; i += maxChars) lines.push(w.slice(i, i + maxChars));
        } else {
          cur = w;
        }
      } else if (cur.length + 1 + w.length <= maxChars) {
        cur += ' ' + w;
      } else {
        lines.push(cur);
        cur = w;
      }
    }
    if (cur) lines.push(cur);
    return lines;
  }

  function buildVectorPdf(blocks, options = {}) {
    const sz = SIZES[options.pageSize] || SIZES.a4;
    const landscape = options.orientation === 'landscape';
    const pageW = landscape ? Math.max(sz.w, sz.h) : Math.min(sz.w, sz.h);
    const pageH = landscape ? Math.min(sz.w, sz.h) : Math.max(sz.w, sz.h);
    const margin = options.margin ?? 46;
    const usableW = pageW - margin * 2;
    const topY = pageH - margin;
    const botY = margin + (options.pageNumbers ? 16 : 0);

    const pages = [];
    let curOps = [];
    let y = topY;

    function newPage() {
      if (curOps.length) pages.push(curOps);
      curOps = [];
      y = topY;
    }

    function ensureSpace(h) {
      if (y - h < botY && y < topY - 10) newPage();
    }

    function drawTextLine(text, x, baselineY, fontKey, size, rgb = '0.08 0.14 0.12') {
      const safe = pdfSafeText(text);
      curOps.push(`${rgb} rg BT /${fontKey} ${size.toFixed(1)} Tf ${x.toFixed(2)} ${baselineY.toFixed(2)} Td (${safe}) Tj ET`);
    }

    function drawRect(x, ry, w, h, strokeRgb, fillRgb) {
      if (fillRgb) {
        curOps.push(`${fillRgb} rg ${x.toFixed(2)} ${ry.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
      }
      if (strokeRgb) {
        curOps.push(`0.45 w ${strokeRgb} RG ${x.toFixed(2)} ${ry.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
      }
    }

    for (const blk of blocks) {
      if (blk.type === 'pagebreak') { newPage(); continue; }

      if (blk.type === 'h1' || blk.type === 'h2' || blk.type === 'h3') {
        const size = blk.type === 'h1' ? 19 : blk.type === 'h2' ? 14.5 : 12;
        const lh = size * 1.32;
        const lines = wrapText(blk.text, size, usableW);
        ensureSpace(lines.length * lh + 12);
        if (y < topY - 4) y -= blk.type === 'h1' ? 10 : 8;
        for (const ln of lines) {
          drawTextLine(ln, margin, y - size, 'F2', size, blk.type === 'h1' ? '0.11 0.37 0.29' : '0.08 0.14 0.12');
          y -= lh;
        }
        y -= 4;
        continue;
      }

      if (blk.type === 'li') {
        const size = options.fontSize || 10.5;
        const lh = size * 1.45;
        const lines = wrapText(blk.text, size, usableW - 16);
        for (let i = 0; i < lines.length; i++) {
          ensureSpace(lh);
          if (i === 0) drawTextLine('-', margin + 4, y - size, 'F2', size, '0.11 0.37 0.29');
          drawTextLine(lines[i], margin + 15, y - size, 'F1', size);
          y -= lh;
        }
        y -= 2;
        continue;
      }

      if (blk.type === 'table' && blk.rows && blk.rows.length) {
        const rows = blk.rows;
        const cols = Math.max(...rows.map((r) => r.length), 1);
        const colW = usableW / cols;
        const fontSize = Math.max(6.2, Math.min(options.tableFontSize || 8.5, (colW / 5.5)));
        const lh = fontSize * 1.3;
        const padX = 4;
        const padY = 4;
        const showGrid = options.gridlines !== false;
        const repeatHeader = options.repeatHeader !== false;

        const drawRow = (row, isHeader, rowIndex) => {
          const wrappedCells = [];
          let maxLines = 1;
          for (let c = 0; c < cols; c++) {
            const lines = wrapText(row[c] ?? '', fontSize, Math.max(12, colW - padX * 2)).slice(0, 6);
            wrappedCells.push(lines);
            maxLines = Math.max(maxLines, lines.length);
          }
          const rowH = maxLines * lh + padY * 2;
          if (y - rowH < botY && y < topY - 10) {
            newPage();
            if (repeatHeader && !isHeader && rows[0]) {
              drawRow(rows[0], true, 0);
            }
          }
          const ry = y - rowH;
          const fill = isHeader ? '0.90 0.94 0.93' : (rowIndex % 2 === 0 ? '0.98 0.97 0.95' : null);
          const stroke = showGrid ? '0.78 0.75 0.70' : null;
          for (let c = 0; c < cols; c++) {
            const cx = margin + c * colW;
            if (fill || stroke) drawRect(cx, ry, colW, rowH, stroke, fill);
            const lines = wrappedCells[c];
            for (let li = 0; li < lines.length; li++) {
              drawTextLine(lines[li], cx + padX, y - padY - fontSize - li * lh + 1, isHeader ? 'F2' : 'F1', fontSize);
            }
          }
          y -= rowH;
        };

        ensureSpace(28);
        rows.forEach((r, idx) => drawRow(r, idx === 0 && options.firstRowHeader !== false, idx));
        y -= 10;
        continue;
      }

      // Default paragraph
      const size = options.fontSize || 10.5;
      const lh = size * 1.48;
      const text = String(blk.text || '');
      if (!text.trim()) { y -= lh * 0.5; continue; }
      const lines = wrapText(text, size, usableW);
      for (const ln of lines) {
        ensureSpace(lh);
        drawTextLine(ln, margin, y - size, blk.bold ? 'F2' : (blk.italic ? 'F3' : 'F1'), size);
        y -= lh;
      }
      y -= 5;
    }

    if (curOps.length || !pages.length) pages.push(curOps);

    // Optional page numbers
    if (options.pageNumbers) {
      pages.forEach((ops, i) => {
        const lbl = `${i + 1} / ${pages.length}`;
        const tw = lbl.length * 4.5;
        ops.push(`0.40 0.46 0.43 rg BT /F1 8.5 Tf ${(pageW - tw) / 2} ${(margin * 0.55).toFixed(2)} Td (${lbl}) Tj ET`);
      });
    }

    // Assemble PDF 1.4 binary
    const chunks = [];
    const offsets = [0];
    let pos = 0;
    const push = (u8) => { chunks.push(u8); pos += u8.length; };
    const pushS = (s) => push(enc.encode(s));
    const startObj = (id) => { offsets[id] = pos; pushS(`${id} 0 obj\n`); };
    const endObj = () => pushS('\nendobj\n');

    // Objects: 1 Catalog, 2 Pages, 3 F1, 4 F2, 5 F3, 6 Info, then per page: content + page
    const pageIds = pages.map((_, i) => 8 + i * 2);

    push(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
    startObj(1); pushS('<< /Type /Catalog /Pages 2 0 R >>'); endObj();
    startObj(2); pushS(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`); endObj();
    startObj(3); pushS('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'); endObj();
    startObj(4); pushS('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>'); endObj();
    startObj(5); pushS('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique >>'); endObj();
    const title = pdfSafeText(options.title || 'Quick PDF Converter Document');
    const author = pdfSafeText(options.author || 'Quick PDF Converter');
    startObj(6); pushS(`<< /Title (${title}) /Author (${author}) /Creator (Quick PDF Converter) /Producer (Quick PDF Converter Vector PDF Engine) >>`); endObj();

    pages.forEach((ops, i) => {
      const cId = 7 + i * 2;
      const pId = 8 + i * 2;
      const streamBytes = enc.encode(ops.join('\n'));
      startObj(cId);
      pushS(`<< /Length ${streamBytes.length} >>\nstream\n`);
      push(streamBytes);
      pushS('\nendstream');
      endObj();
      startObj(pId);
      pushS(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${cId} 0 R >>`);
      endObj();
    });

    const total = 6 + pages.length * 2;
    const xref = pos;
    pushS(`xref\n0 ${total + 1}\n0000000000 65535 f \n`);
    for (let id = 1; id <= total; id++) pushS(`${String(offsets[id] || 0).padStart(10, '0')} 00000 n \n`);
    pushS(`trailer\n<< /Size ${total + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF`);
    return new Blob(chunks, { type: 'application/pdf' });
  }

  /* ==========================================================================
     Pure-JS PDF/A-2b / PDF/A-1b Archival Wrapper (XMP + OutputIntent)
     ========================================================================== */
  function buildPdfA(pageImages, options = {}) {
    const part = options.pdfaVersion === '1b' ? '1' : '2';
    const title = escapeXml(options.title || 'Archived Document');
    const author = escapeXml(options.author || 'Quick PDF Converter');
    const isoDate = new Date().toISOString();

    const xmp = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
      <pdfaid:part>${part}</pdfaid:part>
      <pdfaid:conformance>B</pdfaid:conformance>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${title}</rdf:li></rdf:Alt></dc:title>
      <dc:creator><rdf:Seq><rdf:li>${author}</rdf:li></rdf:Seq></dc:creator>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">
      <xmp:CreateDate>${isoDate}</xmp:CreateDate>
      <xmp:ModifyDate>${isoDate}</xmp:ModifyDate>
      <xmp:CreatorTool>Quick PDF Converter PDF/A Converter</xmp:CreatorTool>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
      <pdf:Producer>Quick PDF Converter Archival Engine</pdf:Producer>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;

    const xmpBytes = enc.encode(xmp);
    const chunks = [];
    const offsets = [0];
    let pos = 0;
    const push = (u8) => { chunks.push(u8); pos += u8.length; };
    const pushS = (s) => push(enc.encode(s));
    const startObj = (id) => { offsets[id] = pos; pushS(`${id} 0 obj\n`); };
    const endObj = () => pushS('\nendobj\n');

    // Objects: 1 Catalog, 2 Pages, 3 Metadata(XMP), 4 OutputIntent, 5 Info, then per page: Img, Content, Page
    const n = pageImages.length;
    const pageIds = pageImages.map((_, i) => 8 + i * 3);
    const pdfVer = part === '1' ? '1.4' : '1.7';

    pushS(`%PDF-${pdfVer}\n`);
    push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    startObj(1);
    pushS('<< /Type /Catalog /Pages 2 0 R /Metadata 3 0 R /OutputIntents [4 0 R] /MarkInfo << /Marked true >> >>');
    endObj();

    startObj(2);
    pushS(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${n} >>`);
    endObj();

    startObj(3);
    pushS(`<< /Type /Metadata /Subtype /XML /Length ${xmpBytes.length} >>\nstream\n`);
    push(xmpBytes);
    pushS('\nendstream');
    endObj();

    startObj(4);
    pushS('<< /Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (sRGB IEC61966-2.1) /RegistryName (http://www.color.org) /Info (sRGB IEC61966-2.1) >>');
    endObj();

    startObj(5);
    pushS(`<< /Title (${pdfSafeText(options.title || 'Archived Document')}) /Author (${pdfSafeText(options.author || 'Quick PDF Converter')}) /Creator (Quick PDF Converter PDF/A Converter) /Producer (Quick PDF Converter Archival Engine) >>`);
    endObj();

    pageImages.forEach((im, i) => {
      const imgId = 6 + i * 3;
      const cId = 7 + i * 3;
      const pId = 8 + i * 3;

      startObj(imgId);
      pushS(`<< /Type /XObject /Subtype /Image /Width ${im.width} /Height ${im.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.bytes.length} >>\nstream\n`);
      push(im.bytes);
      pushS('\nendstream');
      endObj();

      const content = enc.encode(`q\n${im.pageW.toFixed(2)} 0 0 ${im.pageH.toFixed(2)} 0 0 cm\n/Im${i} Do\nQ`);
      startObj(cId);
      pushS(`<< /Length ${content.length} >>\nstream\n`);
      push(content);
      pushS('\nendstream');
      endObj();

      startObj(pId);
      pushS(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${im.pageW.toFixed(2)} ${im.pageH.toFixed(2)}] /Resources << /XObject << /Im${i} ${imgId} 0 R >> >> /Contents ${cId} 0 R >>`);
      endObj();
    });

    const total = 5 + n * 3;
    const xref = pos;
    pushS(`xref\n0 ${total + 1}\n0000000000 65535 f \n`);
    for (let id = 1; id <= total; id++) pushS(`${String(offsets[id] || 0).padStart(10, '0')} 00000 n \n`);
    const hexId = Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('').toUpperCase();
    pushS(`trailer\n<< /Size ${total + 1} /Root 1 0 R /Info 5 0 R /ID [<${hexId}><${hexId}>] >>\nstartxref\n${xref}\n%%EOF`);
    return new Blob(chunks, { type: 'application/pdf' });
  }

  /* ==========================================================================
     OOXML Writers (Real .docx, .xlsx, .pptx files built with buildZip)
     ========================================================================== */
  function zipStringsAndBins(entries) {
    return global.PageLoomEngine.buildZip(
      entries.map((e) => ({ name: e.name, data: typeof e.data === 'string' ? enc.encode(e.data) : e.data }))
    );
  }

  function buildDocx(paragraphs, title) {
    const bodyXml = paragraphs.map((p) => {
      if (p.type === 'pagebreak') {
        return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
      }
      if (p.type === 'h1' || p.type === 'h2') {
        const sz = p.type === 'h1' ? 32 : 24;
        return `<w:p><w:pPr><w:spacing w:before="200" w:after="80"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="1B5E4B"/><w:sz w:val="${sz}"/></w:rPr><w:t xml:space="preserve">${escapeXml(p.text)}</w:t></w:r></w:p>`;
      }
      return `<w:p><w:pPr><w:spacing w:after="100"/></w:pPr><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${escapeXml(p.text)}</w:t></w:r></w:p>`;
    }).join('');

    return zipStringsAndBins([
      {
        name: '[Content_Types].xml',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`
      },
      {
        name: '_rels/.rels',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`
      },
      {
        name: 'docProps/core.xml',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>${escapeXml(title || 'Converted Document')}</dc:title>
  <dc:creator>Quick PDF Converter</dc:creator>
</cp:coreProperties>`
      },
      {
        name: 'word/document.xml',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyXml}
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr>
  </w:body>
</w:document>`
      }
    ]);
  }

  function colLetter(n) {
    let s = '';
    n++;
    while (n > 0) {
      const m = (n - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      n = Math.floor((n - m) / 26);
    }
    return s;
  }

  function buildXlsx(sheets) {
    const entries = [];
    const sheetOverrides = sheets.map((_, i) =>
      `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    ).join('');

    entries.push({
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheetOverrides}
</Types>`
    });
    entries.push({
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`
    });

    const wbSheets = sheets.map((sh, i) =>
      `<sheet name="${escapeXml(sh.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
    ).join('');
    entries.push({
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${wbSheets}</sheets>
</workbook>`
    });

    const wbRels = sheets.map((_, i) =>
      `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    ).join('');
    entries.push({
      name: 'xl/_rels/workbook.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRels}
  <Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
    });

    entries.push({
      name: 'xl/styles.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF14241E"/><name val="Calibri"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE5F0EC"/></patternFill></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>
</styleSheet>`
    });

    sheets.forEach((sh, i) => {
      const rowsXml = sh.rows.map((r, rIdx) => {
        const cells = r.map((val, cIdx) => {
          const ref = `${colLetter(cIdx)}${rIdx + 1}`;
          const styleAttr = rIdx === 0 ? ' s="1"' : '';
          const trimmed = String(val ?? '').trim();
          const num = /^-?\d+(?:\.\d+)?$/.test(trimmed) ? Number(trimmed) : NaN;
          if (!Number.isNaN(num) && rIdx > 0 && trimmed !== '') {
            return `<c r="${ref}"${styleAttr}><v>${num}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${escapeXml(val ?? '')}</t></is></c>`;
        }).join('');
        return `<row r="${rIdx + 1}">${cells}</row>`;
      }).join('');
      entries.push({
        name: `xl/worksheets/sheet${i + 1}.xml`,
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`
      });
    });

    return zipStringsAndBins(entries);
  }

  function buildPptx(slides) {
    // 16:9 widescreen slide in EMUs (1 inch = 914400 EMU)
    const sw = 12192000;
    const sh = 6858000;
    const entries = [];

    const slideOverrides = slides.map((_, i) =>
      `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    ).join('');

    entries.push({
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  ${slideOverrides}
</Types>`
    });

    entries.push({
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`
    });

    const sldIdLst = slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('');
    entries.push({
      name: 'ppt/presentation.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${sldIdLst}</p:sldIdLst>
  <p:sldSz cx="${sw}" cy="${sh}"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`
    });

    const presRels = slides.map((_, i) =>
      `<Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`
    ).join('');
    entries.push({
      name: 'ppt/_rels/presentation.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  ${presRels}
  <Relationship Id="rId${slides.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
</Relationships>`
    });

    entries.push({
      name: 'ppt/theme/theme1.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Quick PDF Converter"><a:themeElements><a:clrScheme name="Quick PDF Converter"><a:dk1><a:srgbClr val="14241E"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1B5E4B"/></a:dk2><a:lt2><a:srgbClr val="FAF8F4"/></a:lt2><a:accent1><a:srgbClr val="1B5E4B"/></a:accent1><a:accent2><a:srgbClr val="C86D3B"/></a:accent2><a:accent3><a:srgbClr val="2D5EA8"/></a:accent3><a:accent4><a:srgbClr val="1F7249"/></a:accent4><a:accent5><a:srgbClr val="6A63B5"/></a:accent5><a:accent6><a:srgbClr val="B8741F"/></a:accent6><a:hlink><a:srgbClr val="1B5E4B"/></a:hlink><a:folHlink><a:srgbClr val="65766E"/></a:folHlink></a:clrScheme><a:fontScheme name="Quick PDF Converter"><a:majorFont><a:latin typeface="Calibri"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme><a:fmtScheme name="Quick PDF Converter"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`
    });

    entries.push({
      name: 'ppt/slideMasters/slideMaster1.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`
    });
    entries.push({
      name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`
    });
    entries.push({
      name: 'ppt/slideLayouts/slideLayout1.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">
  <p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`
    });
    entries.push({
      name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`
    });

    slides.forEach((s, i) => {
      const idx = i + 1;
      const ratio = s.width / Math.max(1, s.height);
      const slideRatio = sw / sh;
      let cx, cy, x, y;
      if (ratio > slideRatio) {
        cx = sw; cy = Math.round(sw / ratio); x = 0; y = Math.round((sh - cy) / 2);
      } else {
        cy = sh; cx = Math.round(sh * ratio); y = 0; x = Math.round((sw - cx) / 2);
      }
      entries.push({ name: `ppt/media/image${idx}.jpg`, data: s.jpgBytes });
      entries.push({
        name: `ppt/slides/slide${idx}.xml`,
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:bgPr></p:bg><p:spTree>
    <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
    <p:pic>
      <p:nvPicPr><p:cNvPr id="2" name="Slide ${idx}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
      <p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
    </p:pic>
  </p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`
      });
      entries.push({
        name: `ppt/slides/_rels/slide${idx}.xml.rels`,
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${idx}.jpg"/>
</Relationships>`
      });
    });

    return zipStringsAndBins(entries);
  }

  /* ==========================================================================
     OOXML Parsers (.docx, .xlsx, .csv, .pptx)
     ========================================================================== */
  async function parseDocx(arrayBuffer) {
    const zip = await unzipFiles(arrayBuffer);
    const docXml = await zip.getText('word/document.xml');
    if (!docXml) throw new Error('Could not find word/document.xml in this DOCX file.');
    const doc = parseXml(docXml);
    const body = byLocal(doc, 'body')[0];
    if (!body) throw new Error('Invalid DOCX document structure.');

    const blocks = [];
    for (const node of Array.from(body.children)) {
      if (node.localName === 'p') {
        const pStyle = byLocal(node, 'pStyle')[0]?.getAttribute('w:val') || '';
        const isNum = byLocal(node, 'numPr').length > 0;
        const text = byLocal(node, 't').map((t) => t.textContent).join('');
        const hasBold = byLocal(node, 'b').length > 0;
        const hasItalic = byLocal(node, 'i').length > 0;
        if (!text.trim()) continue;
        if (/heading\s*1|title/i.test(pStyle)) blocks.push({ type: 'h1', text });
        else if (/heading\s*2|subtitle/i.test(pStyle)) blocks.push({ type: 'h2', text });
        else if (/heading\s*[3-6]/i.test(pStyle)) blocks.push({ type: 'h3', text });
        else if (isNum) blocks.push({ type: 'li', text });
        else blocks.push({ type: 'p', text, bold: hasBold && text.length < 120, italic: hasItalic && !hasBold });
      } else if (node.localName === 'tbl') {
        const rows = childLocal(node, 'tr').map((tr) =>
          childLocal(tr, 'tc').map((tc) =>
            byLocal(tc, 'p').map((p) => byLocal(p, 't').map((t) => t.textContent).join('')).join(' ').trim()
          )
        );
        if (rows.length) blocks.push({ type: 'table', rows });
      }
    }
    return blocks;
  }

  function parseCsvText(text, delim) {
    const d = delim || (text.split('\n')[0]?.includes('\t') ? '\t' : ',');
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') inQuotes = false;
        else cell += ch;
      } else {
        if (ch === '"') inQuotes = true;
        else if (ch === d) { row.push(cell); cell = ''; }
        else if (ch === '\r') continue;
        else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
        else cell += ch;
      }
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim() !== ''));
  }

  function colRefToIndex(ref) {
    const letters = String(ref || '').replace(/\d+/g, '').toUpperCase();
    let idx = 0;
    for (let i = 0; i < letters.length; i++) idx = idx * 26 + (letters.charCodeAt(i) - 64);
    return Math.max(0, idx - 1);
  }

  async function parseXlsx(arrayBuffer) {
    const zip = await unzipFiles(arrayBuffer);
    const shared = [];
    const ssXml = await zip.getText('xl/sharedStrings.xml');
    if (ssXml) {
      const sdoc = parseXml(ssXml);
      byLocal(sdoc, 'si').forEach((si) => {
        shared.push(byLocal(si, 't').map((t) => t.textContent).join(''));
      });
    }

    const wbXml = await zip.getText('xl/workbook.xml');
    const relsXml = await zip.getText('xl/_rels/workbook.xml.rels');
    const sheets = [];

    if (wbXml && relsXml) {
      const wbDoc = parseXml(wbXml);
      const relDoc = parseXml(relsXml);
      const relMap = new Map();
      byLocal(relDoc, 'Relationship').forEach((r) => {
        relMap.set(r.getAttribute('Id'), r.getAttribute('Target'));
      });
      const sheetNodes = byLocal(wbDoc, 'sheet');
      for (const sn of sheetNodes) {
        const name = sn.getAttribute('name') || 'Sheet';
        const rId = sn.getAttribute('r:id') || sn.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
        let target = relMap.get(rId) || '';
        target = target.replace(/^\//, '');
        if (!target.startsWith('xl/')) target = 'xl/' + target;
        const xml = await zip.getText(target);
        if (!xml) continue;
        const sdoc = parseXml(xml);
        const rows = [];
        let maxCol = 0;
        byLocal(sdoc, 'row').forEach((rowEl) => {
          const rArr = [];
          byLocal(rowEl, 'c').forEach((c) => {
            const cIdx = colRefToIndex(c.getAttribute('r'));
            const t = c.getAttribute('t');
            let val = '';
            if (t === 's') {
              const v = byLocal(c, 'v')[0]?.textContent;
              val = v !== undefined ? (shared[parseInt(v, 10)] ?? '') : '';
            } else if (t === 'inlineStr') {
              val = byLocal(c, 't').map((el) => el.textContent).join('');
            } else if (t === 'b') {
              val = byLocal(c, 'v')[0]?.textContent === '1' ? 'TRUE' : 'FALSE';
            } else {
              val = byLocal(c, 'v')[0]?.textContent ?? '';
            }
            rArr[cIdx] = val;
            maxCol = Math.max(maxCol, cIdx + 1);
          });
          rows.push(rArr);
        });
        const normRows = rows.map((r) => Array.from({ length: maxCol }, (_, i) => r[i] ?? ''));
        if (normRows.length) sheets.push({ name, rows: normRows });
      }
    }
    if (!sheets.length) throw new Error('No worksheets found in this Excel file.');
    return sheets;
  }

  async function parsePptx(arrayBuffer) {
    const zip = await unzipFiles(arrayBuffer);
    const slideFiles = zip.names()
      .filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
      .sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));
    if (!slideFiles.length) throw new Error('No slides found in this PowerPoint (.pptx) file.');

    const slides = [];
    for (let i = 0; i < slideFiles.length; i++) {
      const path = slideFiles[i];
      const xml = await zip.getText(path);
      const doc = parseXml(xml);
      const shapes = byLocal(doc, 'sp');
      const paras = [];
      shapes.forEach((sp) => {
        byLocal(sp, 'p').forEach((p) => {
          const text = byLocal(p, 't').map((t) => t.textContent).join('').trim();
          if (text) paras.push(text);
        });
      });

      // Extract first embedded image if present
      let imageDataUrl = null;
      const relPath = path.replace('ppt/slides/', 'ppt/slides/_rels/') + '.rels';
      const relXml = await zip.getText(relPath);
      if (relXml) {
        const rdoc = parseXml(relXml);
        const imgRel = byLocal(rdoc, 'Relationship').find((r) => /\/image$/i.test(r.getAttribute('Type') || ''));
        if (imgRel) {
          let target = (imgRel.getAttribute('Target') || '').replace(/^\.\.\//, 'ppt/').replace(/^\//, '');
          const imgBytes = await zip.getBytes(target);
          if (imgBytes) {
            const ext = (target.split('.').pop() || 'png').toLowerCase();
            const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
            imageDataUrl = URL.createObjectURL(new Blob([imgBytes], { type: mime }));
          }
        }
      }

      slides.push({
        number: i + 1,
        title: paras[0] || `Slide ${i + 1}`,
        bullets: paras.slice(1),
        imageUrl: imageDataUrl,
        included: true
      });
    }
    return slides;
  }

  function htmlToBlocks(htmlString) {
    const doc = new DOMParser().parseFromString(htmlString, 'text/html');
    doc.querySelectorAll('script,style,noscript,svg').forEach((el) => el.remove());
    const blocks = [];
    function walk(node) {
      for (const el of Array.from(node.children)) {
        const tag = el.tagName.toLowerCase();
        if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
          const t = el.textContent.trim();
          if (t) blocks.push({ type: tag, text: t });
        } else if (tag === 'p' || tag === 'blockquote') {
          const t = el.textContent.trim();
          if (t) blocks.push({ type: 'p', text: t });
        } else if (tag === 'li') {
          const t = el.textContent.trim();
          if (t) blocks.push({ type: 'li', text: t });
        } else if (tag === 'table') {
          const rows = Array.from(el.querySelectorAll('tr')).map((tr) =>
            Array.from(tr.querySelectorAll('th,td')).map((td) => td.textContent.trim())
          ).filter((r) => r.length);
          if (rows.length) blocks.push({ type: 'table', rows });
        } else if (tag === 'hr') {
          blocks.push({ type: 'p', text: '________________________________________' });
        } else {
          if (el.children.length) walk(el);
          else {
            const t = el.textContent.trim();
            if (t) blocks.push({ type: 'p', text: t });
          }
        }
      }
    }
    walk(doc.body);
    return blocks.length ? blocks : [{ type: 'p', text: doc.body.textContent.trim() || '(Empty HTML document)' }];
  }

  /* ==========================================================================
     Lazy PDF.js Loader (for PDF -> JPG / Word / PPT / Excel / PDF/A)
     ========================================================================== */
  let pdfJsPromise = null;
  function loadPdfJs() {
    if (global.pdfjsLib) return Promise.resolve(global.pdfjsLib);
    if (pdfJsPromise) return pdfJsPromise;
    pdfJsPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
      s.async = true;
      s.onload = () => {
        if (global.pdfjsLib) {
          global.pdfjsLib.GlobalWorkerOptions.workerSrc =
            'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
          resolve(global.pdfjsLib);
        } else {
          reject(new Error('PDF rendering library failed to initialize.'));
        }
      };
      s.onerror = () => {
        pdfJsPromise = null;
        reject(new Error('Could not load PDF.js from CDN. Please check your internet connection and reload the page.'));
      };
      document.head.appendChild(s);
    });
    return pdfJsPromise;
  }

  async function renderPdfPageToCanvas(pdfDoc, pageNum, scale) {
    const page = await pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    return { canvas, width: canvas.width, height: canvas.height, page };
  }

  function canvasToBytes(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(async (blob) => {
        if (!blob) return reject(new Error('Image export failed.'));
        resolve({ blob, bytes: new Uint8Array(await blob.arrayBuffer()) });
      }, mime, quality);
    });
  }

  function extractStructuredLines(textContent) {
    const items = (textContent.items || []).filter((it) => it.str && it.str.trim() !== '');
    if (!items.length) return [];
    // Sort top-to-bottom (descending Y), then left-to-right (ascending X)
    const rows = [];
    for (const it of items) {
      const x = it.transform[4];
      const y = it.transform[5];
      const h = Math.abs(it.height || it.transform[0] || 10);
      let row = rows.find((r) => Math.abs(r.y - y) < Math.max(4, h * 0.45));
      if (!row) { row = { y, maxH: h, items: [] }; rows.push(row); }
      row.items.push({ x, w: it.width || 0, h, str: it.str });
      row.maxH = Math.max(row.maxH, h);
    }
    rows.sort((a, b) => b.y - a.y);
    rows.forEach((r) => r.items.sort((a, b) => a.x - b.x));
    return rows;
  }

  function rowsToTableGrid(lineRows) {
    // Detect column X boundaries across all rows
    const xs = [];
    lineRows.forEach((r) => r.items.forEach((it) => xs.push(it.x)));
    if (!xs.length) return [['']];
    xs.sort((a, b) => a - b);
    const colStarts = [xs[0]];
    for (let i = 1; i < xs.length; i++) {
      if (xs[i] - colStarts[colStarts.length - 1] > 28) colStarts.push(xs[i]);
    }
    // Cap absurd column counts gracefully
    if (colStarts.length > 16) {
      return lineRows.map((r) => r.items.map((it) => it.str.trim()).filter(Boolean));
    }
    return lineRows.map((r) => {
      const cells = Array(colStarts.length).fill('');
      r.items.forEach((it) => {
        let best = 0;
        let bestDist = Infinity;
        for (let c = 0; c < colStarts.length; c++) {
          const d = Math.abs(it.x - colStarts[c]);
          if (d < bestDist) { bestDist = d; best = c; }
        }
        cells[best] = cells[best] ? cells[best] + ' ' + it.str.trim() : it.str.trim();
      });
      return cells;
    });
  }

  /* Helper to bind dropzone + file input uniformly */
  function bindFileDrop(onFile) {
    const fileInput = document.getElementById('fileInput');
    const dropzone = document.getElementById('dropzone');
    const btn = document.getElementById('selectFilesBtn');
    btn?.addEventListener('click', (e) => { e.stopPropagation(); fileInput?.click(); });
    dropzone?.addEventListener('click', () => fileInput?.click());
    dropzone?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput?.click(); } });
    fileInput?.addEventListener('change', (e) => {
      if (e.target.files?.length) onFile(e.target.files[0]);
      e.target.value = '';
    });
    ['dragenter', 'dragover'].forEach((ev) => dropzone?.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add('drag-over'); }));
    ['dragleave', 'drop'].forEach((ev) => dropzone?.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove('drag-over'); }));
    dropzone?.addEventListener('drop', (e) => {
      if (e.dataTransfer?.files?.length) onFile(e.dataTransfer.files[0]);
    });
  }

  function showWorkspace() {
    const dz = document.getElementById('dropzone');
    const ws = document.getElementById('convWorkspace');
    if (dz) dz.style.display = 'none';
    if (ws) ws.classList.add('active');
  }

  /* ==========================================================================
     Tool Initializers
     ========================================================================== */
  function initWordToPdf() {
    let blocks = [];
    let baseName = 'word-document';

    bindFileDrop(async (file) => {
      try {
        renderProgress(30, `Reading ${file.name}...`);
        baseName = sanitizeBase(file.name, 'word-document');
        if (/\.docx$/i.test(file.name)) {
          blocks = await parseDocx(await file.arrayBuffer());
        } else if (/\.(html?|htm)$/i.test(file.name)) {
          blocks = htmlToBlocks(await file.text());
        } else if (/\.(txt|md)$/i.test(file.name)) {
          const text = await file.text();
          blocks = text.split(/\r?\n/).map((ln) => {
            if (/^#\s+/.test(ln)) return { type: 'h1', text: ln.replace(/^#\s+/, '') };
            if (/^##\s+/.test(ln)) return { type: 'h2', text: ln.replace(/^##\s+/, '') };
            if (/^[-*]\s+/.test(ln)) return { type: 'li', text: ln.replace(/^[-*]\s+/, '') };
            return { type: 'p', text: ln };
          });
        } else {
          throw new Error('Legacy .doc files are binary. Please re-save as .docx (Word) or .txt and try again.');
        }

        const preview = document.getElementById('docPreview');
        preview.innerHTML = blocks.map((b) => {
          if (b.type === 'h1' || b.type === 'h2' || b.type === 'h3') return `<${b.type}>${escapeHtml(b.text)}</${b.type}>`;
          if (b.type === 'li') return `<ul><li>${escapeHtml(b.text)}</li></ul>`;
          if (b.type === 'table') {
            return '<table>' + b.rows.map((r, i) => '<tr>' + r.map((c) => `<${i === 0 ? 'th' : 'td'}>${escapeHtml(c)}</${i === 0 ? 'th' : 'td'}>`).join('') + '</tr>').join('') + '</table>';
          }
          return `<p>${escapeHtml(b.text)}</p>`;
        }).join('');

        document.getElementById('fileMeta').textContent = `${file.name} · ${blocks.length} blocks`;
        document.getElementById('filenameInput').value = baseName;
        setStatus('');
        showWorkspace();
      } catch (err) {
        setStatus(`<h3 class="result-title">Could not read file</h3><p class="result-meta">${escapeHtml(err.message)}</p>`, 'error');
      }
    });

    document.getElementById('convertBtn')?.addEventListener('click', () => {
      const name = sanitizeBase(document.getElementById('filenameInput').value, baseName);
      const blob = buildVectorPdf(blocks, {
        pageSize: document.getElementById('pageSizeSelect').value,
        orientation: document.getElementById('orientationSelect').value,
        margin: Number(document.getElementById('marginSelect').value),
        fontSize: Number(document.getElementById('fontSizeSelect').value),
        pageNumbers: document.getElementById('pageNumbersToggle').checked,
        title: name
      });
      renderSuccess('Word Document Converted to PDF', `${name}.pdf · ${formatBytes(blob.size)} · Selectable vector text`, blob, `${name}.pdf`);
    });
    document.getElementById('printBtn')?.addEventListener('click', () => window.print());
  }

  function initExcelToPdf() {
    let sheets = [];
    let activeIdx = 0;
    let baseName = 'spreadsheet';

    function renderSheet(idx) {
      activeIdx = idx;
      const sh = sheets[idx];
      if (!sh) return;
      const tabs = document.getElementById('sheetTabs');
      tabs.innerHTML = sheets.map((s, i) =>
        `<button type="button" class="tab-btn ${i === idx ? 'active' : ''}" data-idx="${i}">${escapeHtml(s.name)}</button>`
      ).join('');
      const thead = sh.rows[0] ? '<thead><tr>' + sh.rows[0].map((c) => `<th>${escapeHtml(c)}</th>`).join('') + '</tr></thead>' : '';
      const tbody = '<tbody>' + sh.rows.slice(1, 200).map((r) => '<tr>' + r.map((c) => `<td>${escapeHtml(c)}</td>`).join('') + '</tr>').join('') + '</tbody>';
      document.getElementById('sheetTable').innerHTML = thead + tbody;
      document.getElementById('fileMeta').textContent = `${sh.name} · ${sh.rows.length} rows × ${(sh.rows[0] || []).length} cols`;
    }

    document.getElementById('sheetTabs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-idx]');
      if (btn) renderSheet(Number(btn.dataset.idx));
    });

    bindFileDrop(async (file) => {
      try {
        renderProgress(30, `Parsing ${file.name}...`);
        baseName = sanitizeBase(file.name, 'spreadsheet');
        if (/\.xlsx$/i.test(file.name)) {
          sheets = await parseXlsx(await file.arrayBuffer());
        } else if (/\.(csv|tsv)$/i.test(file.name)) {
          const text = await file.text();
          sheets = [{ name: baseName, rows: parseCsvText(text, /\.tsv$/i.test(file.name) ? '\t' : ',') }];
        } else {
          throw new Error('Please upload an .xlsx, .csv, or .tsv file (legacy .xls can be saved as .xlsx in Excel/Sheets).');
        }
        document.getElementById('filenameInput').value = baseName;
        renderSheet(0);
        setStatus('');
        showWorkspace();
      } catch (err) {
        setStatus(`<h3 class="result-title">Could not read spreadsheet</h3><p class="result-meta">${escapeHtml(err.message)}</p>`, 'error');
      }
    });

    document.getElementById('convertBtn')?.addEventListener('click', () => {
      const exportAll = document.getElementById('allSheetsToggle').checked;
      const targetSheets = exportAll ? sheets : [sheets[activeIdx]];
      const blocks = [];
      targetSheets.forEach((sh, i) => {
        if (i > 0) blocks.push({ type: 'pagebreak' });
        blocks.push({ type: 'h2', text: sh.name });
        blocks.push({ type: 'table', rows: sh.rows });
      });
      const name = sanitizeBase(document.getElementById('filenameInput').value, baseName);
      const blob = buildVectorPdf(blocks, {
        pageSize: document.getElementById('pageSizeSelect').value,
        orientation: document.getElementById('orientationSelect').value,
        margin: 30,
        gridlines: document.getElementById('gridlinesToggle').checked,
        repeatHeader: document.getElementById('repeatHeaderToggle').checked,
        pageNumbers: document.getElementById('pageNumbersToggle').checked,
        title: name
      });
      renderSuccess('Spreadsheet Converted to PDF', `${name}.pdf · ${formatBytes(blob.size)} · ${targetSheets.length} sheet(s)`, blob, `${name}.pdf`);
    });
    document.getElementById('printBtn')?.addEventListener('click', () => window.print());
  }

  function initPowerPointToPdf() {
    let slides = [];
    let baseName = 'presentation';

    function renderSlides() {
      const grid = document.getElementById('slideGrid');
      grid.innerHTML = slides.map((s, i) => `
        <div class="slide-card ${s.included ? 'selected' : ''}" data-idx="${i}">
          <div class="page-card-head" style="margin:0">
            <span class="page-num">Slide ${s.number}</span>
            <label style="font-size:0.78rem;display:flex;align-items:center;gap:4px;cursor:pointer">
              <input type="checkbox" ${s.included ? 'checked' : ''} data-toggle="${i}"> Include
            </label>
          </div>
          <div class="slide-thumb">
            ${s.imageUrl ? `<img src="${s.imageUrl}" alt="Slide ${s.number} image">` : `<h4>${escapeHtml(s.title)}</h4><p>${escapeHtml(s.bullets.slice(0, 4).join(' • '))}</p>`}
          </div>
          <span class="page-filename" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</span>
        </div>
      `).join('');
      const includedCount = slides.filter((s) => s.included).length;
      document.getElementById('fileMeta').textContent = `${includedCount} of ${slides.length} slides selected`;
    }

    document.getElementById('slideGrid')?.addEventListener('change', (e) => {
      if (e.target.dataset.toggle !== undefined) {
        slides[Number(e.target.dataset.toggle)].included = e.target.checked;
        renderSlides();
      }
    });

    bindFileDrop(async (file) => {
      try {
        renderProgress(35, `Extracting slides from ${file.name}...`);
        if (!/\.pptx$/i.test(file.name)) {
          throw new Error('Please upload a .pptx PowerPoint file (legacy .ppt can be saved as .pptx).');
        }
        baseName = sanitizeBase(file.name, 'presentation');
        slides = await parsePptx(await file.arrayBuffer());
        document.getElementById('filenameInput').value = baseName;
        renderSlides();
        setStatus('');
        showWorkspace();
      } catch (err) {
        setStatus(`<h3 class="result-title">Could not read presentation</h3><p class="result-meta">${escapeHtml(err.message)}</p>`, 'error');
      }
    });

    async function drawSlideCanvas(slide) {
      const w = 1600, h = 900;
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      // Top accent rule
      ctx.fillStyle = '#1B5E4B';
      ctx.fillRect(0, 0, w, 16);

      if (slide.imageUrl) {
        const img = await new Promise((res, rej) => {
          const el = new Image();
          el.onload = () => res(el);
          el.onerror = rej;
          el.src = slide.imageUrl;
        });
        const pad = slide.bullets.length ? 48 : 30;
        const maxW = w - pad * 2;
        const maxH = h - 180;
        const r = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight);
        const dw = img.naturalWidth * r;
        const dh = img.naturalHeight * r;
        ctx.drawImage(img, (w - dw) / 2, 110 + (maxH - dh) / 2, dw, dh);
      }

      ctx.fillStyle = '#1B5E4B';
      ctx.font = 'bold 48px Georgia, serif';
      ctx.fillText(slide.title.slice(0, 70), 80, slide.imageUrl ? 84 : 180);

      if (!slide.imageUrl && slide.bullets.length) {
        ctx.fillStyle = '#2A3A34';
        ctx.font = '32px Arial, sans-serif';
        let y = 260;
        for (const b of slide.bullets) {
          const words = b.split(' ');
          let line = '• ';
          for (const word of words) {
            if (ctx.measureText(line + word).width > w - 180) {
              ctx.fillText(line, 100, y);
              y += 46; line = '  ';
              if (y > h - 90) break;
            }
            line += word + ' ';
          }
          if (y <= h - 90) { ctx.fillText(line, 100, y); y += 54; }
        }
      }
      ctx.fillStyle = '#8FA399';
      ctx.font = '22px monospace';
      ctx.fillText(`Slide ${slide.number}`, w - 160, h - 36);
      return canvas;
    }

    document.getElementById('convertBtn')?.addEventListener('click', async () => {
      const selected = slides.filter((s) => s.included);
      if (!selected.length) return showToast('Select at least one slide.');
      const items = [];
      for (let i = 0; i < selected.length; i++) {
        renderProgress(Math.round((i / selected.length) * 90), `Rendering slide ${i + 1} of ${selected.length}...`);
        const canvas = await drawSlideCanvas(selected[i]);
        const { blob } = await canvasToBytes(canvas, 'image/jpeg', 0.92);
        const url = URL.createObjectURL(blob);
        items.push({ file: new File([blob], `slide-${i + 1}.jpg`, { type: 'image/jpeg' }), name: `slide-${i + 1}.jpg`, previewUrl: url, rotation: 0 });
      }
      const name = sanitizeBase(document.getElementById('filenameInput').value, baseName);
      const pdfBlob = await global.PageLoomEngine.buildPdf(items, {
        pageSize: 'a4',
        orientation: 'landscape',
        margin: document.getElementById('marginSelect').value,
        quality: 'original',
        title: name
      });
      items.forEach((it) => URL.revokeObjectURL(it.previewUrl));
      renderSuccess('Presentation Converted to PDF', `${name}.pdf · ${selected.length} slides · ${formatBytes(pdfBlob.size)}`, pdfBlob, `${name}.pdf`);
    });
  }

  function initHtmlToPdf() {
    const editor = document.getElementById('htmlInput');
    const frame = document.getElementById('htmlPreview');
    const fileInput = document.getElementById('htmlFileInput');

    const updatePreview = () => {
      if (frame && editor) frame.srcdoc = editor.value;
    };
    editor?.addEventListener('input', updatePreview);
    updatePreview();

    fileInput?.addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      editor.value = await f.text();
      document.getElementById('filenameInput').value = sanitizeBase(f.name, 'webpage');
      updatePreview();
      showToast(`Loaded ${f.name}`);
      e.target.value = '';
    });

    document.getElementById('convertBtn')?.addEventListener('click', () => {
      const name = sanitizeBase(document.getElementById('filenameInput').value, 'html-document');
      const blocks = htmlToBlocks(editor.value);
      const blob = buildVectorPdf(blocks, {
        pageSize: document.getElementById('pageSizeSelect').value,
        orientation: document.getElementById('orientationSelect').value,
        margin: Number(document.getElementById('marginSelect').value),
        pageNumbers: document.getElementById('pageNumbersToggle').checked,
        title: name
      });
      renderSuccess('HTML Converted to PDF', `${name}.pdf · ${formatBytes(blob.size)} · Selectable vector text`, blob, `${name}.pdf`);
    });

    document.getElementById('printFrameBtn')?.addEventListener('click', () => {
      try {
        frame.contentWindow.focus();
        frame.contentWindow.print();
      } catch (_) {
        showToast('Use your browser Print menu (Ctrl+P) and select Save as PDF.');
      }
    });
  }

  function initPdfToJpg() {
    let pdfDoc = null;
    let baseName = 'pdf-pages';
    let selected = new Set();

    bindFileDrop(async (file) => {
      try {
        renderProgress(20, 'Loading PDF renderer...');
        const pdfjs = await loadPdfJs();
        const bytes = new Uint8Array(await file.arrayBuffer());
        renderProgress(45, `Reading ${file.name}...`);
        pdfDoc = await pdfjs.getDocument({ data: bytes }).promise;
        baseName = sanitizeBase(file.name, 'pdf-pages');
        selected = new Set(Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1));

        const grid = document.getElementById('pdfPageGrid');
        grid.innerHTML = '';
        for (let p = 1; p <= Math.min(pdfDoc.numPages, 60); p++) {
          const { canvas } = await renderPdfPageToCanvas(pdfDoc, p, 0.35);
          const tile = document.createElement('label');
          tile.className = 'pdf-page-tile selected';
          tile.innerHTML = `<div class="pdf-page-tile-img"></div><div class="pdf-page-tile-foot"><span>Page ${p}</span><input type="checkbox" checked data-page="${p}"></div>`;
          tile.querySelector('.pdf-page-tile-img').appendChild(canvas);
          grid.appendChild(tile);
        }
        document.getElementById('fileMeta').textContent = `${file.name} · ${pdfDoc.numPages} page(s)`;
        document.getElementById('pageRangeInput').value = `1-${pdfDoc.numPages}`;
        document.getElementById('filenameInput').value = baseName;
        setStatus('');
        showWorkspace();
      } catch (err) {
        setStatus(`<h3 class="result-title">Unable to open PDF</h3><p class="result-meta">${escapeHtml(err.message)}</p>`, 'error');
      }
    });

    document.getElementById('pdfPageGrid')?.addEventListener('change', (e) => {
      const p = Number(e.target.dataset.page);
      if (!p) return;
      if (e.target.checked) selected.add(p); else selected.delete(p);
      e.target.closest('.pdf-page-tile')?.classList.toggle('selected', e.target.checked);
      document.getElementById('pageRangeInput').value = Array.from(selected).sort((a, b) => a - b).join(', ');
    });

    document.getElementById('convertBtn')?.addEventListener('click', async () => {
      if (!pdfDoc) return;
      const pages = parsePageRange(document.getElementById('pageRangeInput').value, pdfDoc.numPages);
      const dpi = Number(document.getElementById('dpiSelect').value);
      const format = document.getElementById('formatSelect').value;
      const quality = Number(document.getElementById('qualityRange').value) / 100;
      const scale = dpi / 72;
      const mime = format === 'png' ? 'image/png' : format === 'webp' ? 'image/webp' : 'image/jpeg';
      const name = sanitizeBase(document.getElementById('filenameInput').value, baseName);

      const files = [];
      let singleBlob = null;
      for (let i = 0; i < pages.length; i++) {
        renderProgress(Math.round((i / pages.length) * 95), `Rendering page ${pages[i]} (${i + 1} of ${pages.length})...`);
        const { canvas } = await renderPdfPageToCanvas(pdfDoc, pages[i], scale);
        const { blob, bytes } = await canvasToBytes(canvas, mime, quality);
        singleBlob = blob;
        files.push({ name: `${name}-page-${String(pages[i]).padStart(2, '0')}.${format}`, data: bytes });
        canvas.width = 0; canvas.height = 0;
      }

      if (files.length === 1) {
        renderSuccess('Page Exported Successfully', `${files[0].name} · ${formatBytes(singleBlob.size)}`, singleBlob, files[0].name);
      } else {
        const zipBlob = global.PageLoomEngine.buildZip(files);
        renderSuccess(`Exported ${files.length} Images`, `${name}-images.zip · ${dpi} DPI · ${formatBytes(zipBlob.size)}`, zipBlob, `${name}-images.zip`);
      }
    });
  }

  function initPdfToWord() {
    let pageParagraphs = [];
    let baseName = 'converted-word';

    bindFileDrop(async (file) => {
      try {
        renderProgress(20, 'Loading PDF text extractor...');
        const pdfjs = await loadPdfJs();
        const pdfDoc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
        baseName = sanitizeBase(file.name, 'converted-word');
        pageParagraphs = [];
        const linesOut = [];

        for (let p = 1; p <= pdfDoc.numPages; p++) {
          renderProgress(Math.round((p / pdfDoc.numPages) * 90), `Extracting text from page ${p} of ${pdfDoc.numPages}...`);
          const page = await pdfDoc.getPage(p);
          const tc = await page.getTextContent();
          const rows = extractStructuredLines(tc);
          if (p > 1) {
            pageParagraphs.push({ type: 'pagebreak' });
            linesOut.push(`\n--- Page ${p} ---\n`);
          }
          rows.forEach((r) => {
            const text = r.items.map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim();
            if (!text) return;
            const type = r.maxH >= 17 ? 'h1' : r.maxH >= 13.5 ? 'h2' : 'p';
            pageParagraphs.push({ type, text });
            linesOut.push(text);
          });
        }

        document.getElementById('extractedText').value = linesOut.join('\n');
        document.getElementById('fileMeta').textContent = `${file.name} · ${pdfDoc.numPages} page(s) · Editable preview`;
        document.getElementById('filenameInput').value = baseName;
        setStatus('');
        showWorkspace();
      } catch (err) {
        setStatus(`<h3 class="result-title">Unable to read PDF</h3><p class="result-meta">${escapeHtml(err.message)}</p>`, 'error');
      }
    });

    document.getElementById('convertBtn')?.addEventListener('click', () => {
      const edited = document.getElementById('extractedText').value;
      const paras = edited.split(/\n/).map((ln) => {
        if (/^---\s*Page\s+\d+\s*---$/.test(ln.trim())) return { type: 'pagebreak' };
        return { type: 'p', text: ln };
      });
      const name = sanitizeBase(document.getElementById('filenameInput').value, baseName);
      const blob = buildDocx(paras, name);
      renderSuccess('Word (.docx) File Ready', `${name}.docx · ${formatBytes(blob.size)} · Opens in Word & Google Docs`, blob, `${name}.docx`);
    });

    document.getElementById('downloadTxtBtn')?.addEventListener('click', () => {
      const name = sanitizeBase(document.getElementById('filenameInput').value, baseName);
      downloadBlob(new Blob([document.getElementById('extractedText').value], { type: 'text/plain;charset=utf-8' }), `${name}.txt`);
    });
  }

  function initPdfToPowerPoint() {
    let pdfDoc = null;
    let baseName = 'converted-slides';

    bindFileDrop(async (file) => {
      try {
        renderProgress(25, 'Loading PDF renderer...');
        const pdfjs = await loadPdfJs();
        pdfDoc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
        baseName = sanitizeBase(file.name, 'converted-slides');

        const grid = document.getElementById('pdfPageGrid');
        grid.innerHTML = '';
        for (let p = 1; p <= Math.min(pdfDoc.numPages, 40); p++) {
          const { canvas } = await renderPdfPageToCanvas(pdfDoc, p, 0.35);
          const tile = document.createElement('label');
          tile.className = 'pdf-page-tile selected';
          tile.innerHTML = `<div class="pdf-page-tile-img"></div><div class="pdf-page-tile-foot"><span>Slide ${p}</span><input type="checkbox" checked data-page="${p}"></div>`;
          tile.querySelector('.pdf-page-tile-img').appendChild(canvas);
          grid.appendChild(tile);
        }
        document.getElementById('fileMeta').textContent = `${file.name} · ${pdfDoc.numPages} slide(s)`;
        document.getElementById('filenameInput').value = baseName;
        setStatus('');
        showWorkspace();
      } catch (err) {
        setStatus(`<h3 class="result-title">Unable to read PDF</h3><p class="result-meta">${escapeHtml(err.message)}</p>`, 'error');
      }
    });

    document.getElementById('convertBtn')?.addEventListener('click', async () => {
      if (!pdfDoc) return;
      const checked = Array.from(document.querySelectorAll('#pdfPageGrid input:checked')).map((el) => Number(el.dataset.page));
      const pages = checked.length ? checked : Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1);
      const scale = Number(document.getElementById('qualitySelect').value);
      const slides = [];
      for (let i = 0; i < pages.length; i++) {
        renderProgress(Math.round((i / pages.length) * 95), `Building slide ${i + 1} of ${pages.length}...`);
        const { canvas, width, height } = await renderPdfPageToCanvas(pdfDoc, pages[i], scale);
        const { bytes } = await canvasToBytes(canvas, 'image/jpeg', 0.9);
        slides.push({ jpgBytes: bytes, width, height });
        canvas.width = 0; canvas.height = 0;
      }
      const name = sanitizeBase(document.getElementById('filenameInput').value, baseName);
      const blob = buildPptx(slides);
      renderSuccess('PowerPoint (.pptx) Ready', `${name}.pptx · ${slides.length} slides · ${formatBytes(blob.size)}`, blob, `${name}.pptx`);
    });
  }

  function initPdfToExcel() {
    let sheets = [];
    let baseName = 'extracted-tables';

    bindFileDrop(async (file) => {
      try {
        renderProgress(20, 'Analyzing PDF tables...');
        const pdfjs = await loadPdfJs();
        const pdfDoc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
        baseName = sanitizeBase(file.name, 'extracted-tables');
        sheets = [];

        for (let p = 1; p <= pdfDoc.numPages; p++) {
          renderProgress(Math.round((p / pdfDoc.numPages) * 90), `Detecting rows & columns on page ${p}...`);
          const page = await pdfDoc.getPage(p);
          const tc = await page.getTextContent();
          const lines = extractStructuredLines(tc);
          const grid = rowsToTableGrid(lines);
          sheets.push({ name: `Page ${p}`, rows: grid });
        }

        const first = sheets[0]?.rows || [];
        const thead = first[0] ? '<thead><tr>' + first[0].map((c) => `<th>${escapeHtml(c)}</th>`).join('') + '</tr></thead>' : '';
        const tbody = '<tbody>' + first.slice(1, 150).map((r) => '<tr>' + r.map((c) => `<td>${escapeHtml(c)}</td>`).join('') + '</tr>').join('') + '</tbody>';
        document.getElementById('sheetTable').innerHTML = thead + tbody;
        document.getElementById('fileMeta').textContent = `${file.name} · ${sheets.length} sheet(s) extracted`;
        document.getElementById('filenameInput').value = baseName;
        setStatus('');
        showWorkspace();
      } catch (err) {
        setStatus(`<h3 class="result-title">Unable to extract tables</h3><p class="result-meta">${escapeHtml(err.message)}</p>`, 'error');
      }
    });

    document.getElementById('convertBtn')?.addEventListener('click', () => {
      const combine = document.getElementById('combineSheetsToggle').checked;
      const outSheets = combine
        ? [{ name: 'All Pages', rows: sheets.flatMap((s) => s.rows) }]
        : sheets;
      const name = sanitizeBase(document.getElementById('filenameInput').value, baseName);
      const blob = buildXlsx(outSheets);
      renderSuccess('Excel (.xlsx) Workbook Ready', `${name}.xlsx · ${outSheets.length} sheet(s) · ${formatBytes(blob.size)}`, blob, `${name}.xlsx`);
    });

    document.getElementById('downloadCsvBtn')?.addEventListener('click', () => {
      const allRows = sheets.flatMap((s) => s.rows);
      const csv = allRows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
      const name = sanitizeBase(document.getElementById('filenameInput').value, baseName);
      downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${name}.csv`);
    });
  }

  function initPdfToPdfA() {
    let pdfDoc = null;
    let baseName = 'archived-document';

    bindFileDrop(async (file) => {
      try {
        renderProgress(25, 'Inspecting PDF for archival conversion...');
        const pdfjs = await loadPdfJs();
        pdfDoc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
        baseName = sanitizeBase(file.name, 'archived-document');
        document.getElementById('fileMeta').textContent = `${file.name} · ${pdfDoc.numPages} page(s) · Ready for PDF/A`;
        document.getElementById('filenameInput').value = `${baseName}-pdfa`;
        document.getElementById('titleInput').value = baseName;
        setStatus('');
        showWorkspace();
      } catch (err) {
        setStatus(`<h3 class="result-title">Unable to open PDF</h3><p class="result-meta">${escapeHtml(err.message)}</p>`, 'error');
      }
    });

    document.getElementById('convertBtn')?.addEventListener('click', async () => {
      if (!pdfDoc) return;
      const dpi = Number(document.getElementById('dpiSelect').value);
      const scale = dpi / 72;
      const pdfaVersion = document.getElementById('versionSelect').value;
      const title = document.getElementById('titleInput').value || baseName;
      const author = document.getElementById('authorInput').value || 'Quick PDF Converter';
      const imgs = [];

      for (let p = 1; p <= pdfDoc.numPages; p++) {
        renderProgress(Math.round((p / pdfDoc.numPages) * 92), `Flattening & embedding page ${p} of ${pdfDoc.numPages}...`);
        const { canvas, width, height, page } = await renderPdfPageToCanvas(pdfDoc, p, scale);
        const vp1 = page.getViewport({ scale: 1 });
        const { bytes } = await canvasToBytes(canvas, 'image/jpeg', 0.94);
        imgs.push({ bytes, width, height, pageW: vp1.width, pageH: vp1.height });
        canvas.width = 0; canvas.height = 0;
      }

      const name = sanitizeBase(document.getElementById('filenameInput').value, `${baseName}-pdfa`);
      const blob = buildPdfA(imgs, { pdfaVersion, title, author });
      renderSuccess(`PDF/A-${pdfaVersion.toUpperCase()} Archive Ready`, `${name}.pdf · ${pdfDoc.numPages} page(s) · ${formatBytes(blob.size)} · XMP & sRGB OutputIntent included`, blob, `${name}.pdf`);
    });
  }

  /* Auto-initialize based on data-converter attribute */
  document.addEventListener('DOMContentLoaded', () => {
    const root = document.getElementById('converterRoot');
    if (!root) return;
    const mode = root.dataset.converter;
    const map = {
      'word-to-pdf': initWordToPdf,
      'excel-to-pdf': initExcelToPdf,
      'powerpoint-to-pdf': initPowerPointToPdf,
      'html-to-pdf': initHtmlToPdf,
      'pdf-to-jpg': initPdfToJpg,
      'pdf-to-word': initPdfToWord,
      'pdf-to-powerpoint': initPdfToPowerPoint,
      'pdf-to-excel': initPdfToExcel
    };
    if (map[mode]) map[mode]();
  });
})(window);
