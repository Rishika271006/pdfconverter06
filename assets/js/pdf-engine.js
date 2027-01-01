/**
 * Quick PDF Converter PDF & ZIP Engine
 * 100% client-side, zero external dependencies.
 *
 * - Embeds standard unrotated JPEGs (with EXIF orientation = 1) directly via /DCTDecode (lossless).
 * - Converts PNG/WebP/GIF/BMP, rotated photos, EXIF-rotated phone images, and compressed outputs
 *   via Canvas into crisp JPEG bytes.
 * - Supports A4, US Letter, Legal, A3, A5, Fit-to-Image, Portrait/Landscape/Auto orientation,
 *   margins, cover/contain fit, background fill color, page numbers, PDF metadata.
 * - Builds valid uncompressed ZIP archives with CRC-32 for batch "Separate PDFs" downloads.
 */
(function (global) {
  'use strict';

  // Dimensions in PDF points (1 inch = 72 pt)
  const PAGE_SIZES_PT = {
    a4:     { width: 595.28, height: 841.89, label: 'A4 (210 × 297 mm)' },
    letter: { width: 612.0,  height: 792.0,  label: 'US Letter (8.5 × 11 in)' },
    legal:  { width: 612.0,  height: 1008.0, label: 'Legal (8.5 × 14 in)' },
    a3:     { width: 841.89, height: 1190.55, label: 'A3 (297 × 420 mm)' },
    a5:     { width: 419.53, height: 595.28, label: 'A5 (148 × 210 mm)' },
    fit:    null
  };

  const MARGINS_PT = {
    none: 0,
    small: 20,
    medium: 36,
    large: 56
  };

  const QUALITY_MAP = {
    original: 1.0,
    high: 0.92,
    balanced: 0.82,
    compact: 0.68
  };

  const encoder = new TextEncoder();

  function strToBytes(str) {
    return encoder.encode(str);
  }

  function escapePdfString(str) {
    return String(str || '')
      .replace(/[^\x20-\x7E]/g, '')
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
  }

  function formatPdfDate(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return (
      'D:' +
      date.getUTCFullYear() +
      pad(date.getUTCMonth() + 1) +
      pad(date.getUTCDate()) +
      pad(date.getUTCHours()) +
      pad(date.getUTCMinutes()) +
      pad(date.getUTCSeconds()) +
      'Z'
    );
  }

  function hexToRgbUnit(hex) {
    const clean = (hex || '#FFFFFF').replace('#', '');
    if (clean.length !== 6) return [1, 1, 1];
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    return [r, g, b];
  }

  function contrastTextRgb(hex) {
    const [r, g, b] = hexToRgbUnit(hex);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return lum < 0.45 ? '0.88 0.88 0.88' : '0.35 0.40 0.38';
  }

  /**
   * Read JPEG EXIF orientation tag (returns 1..8, or 1 if not found).
   */
  function getJpegExifOrientation(bytes) {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
    let offset = 2;
    while (offset + 3 < bytes.length) {
      if (bytes[offset] !== 0xff) break;
      const marker = bytes[offset + 1];
      offset += 2;
      if (marker === 0xda || marker === 0xd9) break;
      const segLen = (bytes[offset] << 8) | bytes[offset + 1];
      if (segLen < 2 || offset + segLen > bytes.length) break;

      if (marker === 0xe1 && segLen >= 10) {
        // Check "Exif\0\0"
        if (
          bytes[offset + 2] === 0x45 &&
          bytes[offset + 3] === 0x78 &&
          bytes[offset + 4] === 0x69 &&
          bytes[offset + 5] === 0x66 &&
          bytes[offset + 6] === 0x00 &&
          bytes[offset + 7] === 0x00
        ) {
          const tiff = offset + 8;
          const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
          const u16 = (pos) =>
            little
              ? bytes[pos] | (bytes[pos + 1] << 8)
              : (bytes[pos] << 8) | bytes[pos + 1];
          const u32 = (pos) =>
            little
              ? (bytes[pos] |
                  (bytes[pos + 1] << 8) |
                  (bytes[pos + 2] << 16) |
                  (bytes[pos + 3] << 24)) >>> 0
              : ((bytes[pos] << 24) |
                  (bytes[pos + 1] << 16) |
                  (bytes[pos + 2] << 8) |
                  bytes[pos + 3]) >>> 0;

          const ifdOffset = u32(tiff + 4);
          const dirStart = tiff + ifdOffset;
          if (dirStart + 2 <= bytes.length) {
            const entries = u16(dirStart);
            for (let i = 0; i < entries; i++) {
              const entry = dirStart + 2 + i * 12;
              if (entry + 12 > bytes.length) break;
              if (u16(entry) === 0x0112) {
                const orient = u16(entry + 8);
                return orient >= 1 && orient <= 8 ? orient : 1;
              }
            }
          }
        }
      }
      offset += segLen;
    }
    return 1;
  }

  /**
   * Parse SOF marker from JPEG bytes to get pixel dimensions & color components.
   */
  function getJpegInfo(bytes) {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    let offset = 2;
    while (offset + 3 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = bytes[offset + 1];
      // Skip fill bytes
      if (marker === 0xff) {
        offset++;
        continue;
      }
      offset += 2;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (marker === 0xda || marker === 0xd9) break;
      if (offset + 2 > bytes.length) break;
      const len = (bytes[offset] << 8) | bytes[offset + 1];
      if (len < 2 || offset + len > bytes.length) break;

      // Baseline, extended, progressive SOF markers
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const precision = bytes[offset + 2];
        const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
        const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
        const components = bytes[offset + 7];
        // Note: Progressive JPEGs (0xc2) are widely supported by modern PDF viewers,
        // while CMYK JPEGs (components === 4) or 12-bit precision benefit from canvas normalization.
        if (precision === 8 && (components === 1 || components === 3)) {
          return { width, height, components, progressive: marker === 0xc2 };
        }
        return null;
      }
      offset += len;
    }
    return null;
  }

  function loadImageElement(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not decode image.'));
      img.src = src;
    });
  }

  function canvasToJpegBytes(canvas, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        async (blob) => {
          if (!blob) return reject(new Error('Canvas JPEG export failed.'));
          const buf = await blob.arrayBuffer();
          resolve(new Uint8Array(buf));
        },
        'image/jpeg',
        quality
      );
    });
  }

  /**
   * Prepare an image item into embeddable JPEG bytes + final pixel dimensions.
   */
  async function prepareJpegData(item, qualityKey, bgColor) {
    const file = item.file;
    const rotation = ((item.rotation % 360) + 360) % 360;
    const isJpegMime = file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name);
    const quality = QUALITY_MAP[qualityKey] ?? 0.92;

    // Fast lossless path for unrotated standard RGB/Grayscale JPEGs with EXIF orientation 1
    if (isJpegMime && rotation === 0 && qualityKey === 'original') {
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      const exifOrient = getJpegExifOrientation(rawBytes);
      const info = getJpegInfo(rawBytes);
      if (exifOrient === 1 && info && info.width > 0 && info.height > 0 && !info.progressive) {
        return {
          bytes: rawBytes,
          width: info.width,
          height: info.height,
          components: info.components
        };
      }
    }

    // Canvas normalization path (respects EXIF orientation automatically in modern browsers)
    let bitmap = null;
    let imgEl = null;
    let srcW = 0;
    let srcH = 0;

    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
        srcW = bitmap.width;
        srcH = bitmap.height;
      } catch (_) {
        bitmap = null;
      }
    }
    if (!bitmap) {
      imgEl = await loadImageElement(item.previewUrl);
      srcW = imgEl.naturalWidth;
      srcH = imgEl.naturalHeight;
    }

    // Gently downscale massive images only for "compact" mode so PDFs stay snappy & lightweight
    let targetW = srcW;
    let targetH = srcH;
    const maxDim = qualityKey === 'compact' ? 1800 : qualityKey === 'balanced' ? 2600 : 4096;
    if (qualityKey !== 'original' && Math.max(targetW, targetH) > maxDim) {
      const scale = maxDim / Math.max(targetW, targetH);
      targetW = Math.round(targetW * scale);
      targetH = Math.round(targetH * scale);
    }

    const swap = rotation === 90 || rotation === 270;
    const canvas = document.createElement('canvas');
    canvas.width = swap ? targetH : targetW;
    canvas.height = swap ? targetW : targetH;

    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = bgColor || '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.drawImage(bitmap || imgEl, -targetW / 2, -targetH / 2, targetW, targetH);
    ctx.restore();

    if (bitmap && typeof bitmap.close === 'function') {
      bitmap.close();
    }

    const outQuality = qualityKey === 'original' ? 0.96 : quality;
    const bytes = await canvasToJpegBytes(canvas, outQuality);

    // Free canvas memory
    canvas.width = 0;
    canvas.height = 0;

    return {
      bytes,
      width: swap ? targetH : targetW,
      height: swap ? targetW : targetH,
      components: 3
    };
  }

  /**
   * Compute PDF page size and image placement box in points.
   */
  function computePageLayout(imgW, imgH, options) {
    const sizeKey = options.pageSize || 'a4';
    const orient = options.orientation || 'auto';
    const marginKey = options.margin || 'small';
    const fitMode = options.fitMode || 'contain';

    let margin = MARGINS_PT[marginKey] ?? 20;
    let pageW;
    let pageH;

    if (sizeKey === 'fit' || !PAGE_SIZES_PT[sizeKey]) {
      // Map image pixels at 96 DPI (0.75 pt per px) clamped to sensible PDF range
      const pxToPt = 0.75;
      pageW = imgW * pxToPt + margin * 2;
      pageH = imgH * pxToPt + margin * 2;
      // Keep within PDF 1.4 safe coordinate limit (max 14400 pt)
      const maxPt = 3200;
      if (Math.max(pageW, pageH) > maxPt) {
        const s = maxPt / Math.max(pageW, pageH);
        pageW *= s;
        pageH *= s;
        margin *= s;
      }
      return {
        pageW,
        pageH,
        drawX: margin,
        drawY: margin,
        drawW: pageW - margin * 2,
        drawH: pageH - margin * 2,
        clipped: false
      };
    }

    const base = PAGE_SIZES_PT[sizeKey];
    const isLandscapeImg = imgW > imgH;
    let useLandscape = false;
    if (orient === 'landscape') useLandscape = true;
    else if (orient === 'portrait') useLandscape = false;
    else useLandscape = isLandscapeImg;

    pageW = useLandscape ? Math.max(base.width, base.height) : Math.min(base.width, base.height);
    pageH = useLandscape ? Math.min(base.width, base.height) : Math.max(base.width, base.height);

    const innerW = Math.max(10, pageW - margin * 2);
    const innerH = Math.max(10, pageH - margin * 2);
    const imgRatio = imgW / imgH;
    const boxRatio = innerW / innerH;

    let drawW;
    let drawH;
    let clipped = false;

    if (fitMode === 'cover') {
      if (imgRatio > boxRatio) {
        drawH = innerH;
        drawW = innerH * imgRatio;
      } else {
        drawW = innerW;
        drawH = innerW / imgRatio;
      }
      clipped = true;
    } else {
      if (imgRatio > boxRatio) {
        drawW = innerW;
        drawH = innerW / imgRatio;
      } else {
        drawH = innerH;
        drawW = innerH * imgRatio;
      }
    }

    const drawX = margin + (innerW - drawW) / 2;
    const drawY = margin + (innerH - drawH) / 2;

    return { pageW, pageH, drawX, drawY, drawW, drawH, innerX: margin, innerY: margin, innerW, innerH, clipped };
  }

  /**
   * Build a valid PDF 1.4 Blob from prepared image items.
   */
  async function buildPdf(items, options, onProgress) {
    const chunks = [];
    const offsets = [0]; // Object 0 is free
    let bytePos = 0;

    function pushBytes(arr) {
      chunks.push(arr);
      bytePos += arr.length;
    }
    function pushStr(s) {
      pushBytes(strToBytes(s));
    }

    // Reserve object numbers:
    // 1: Catalog
    // 2: Pages
    // 3: Font (Helvetica, for optional page numbers)
    // 4: Info
    // For each page i (0..n-1):
    //   imgObj = 5 + i * 3
    //   contentObj = 6 + i * 3
    //   pageObj = 7 + i * 3
    const n = items.length;
    const pageObjIds = [];
    for (let i = 0; i < n; i++) pageObjIds.push(7 + i * 3);

    function startObj(id) {
      offsets[id] = bytePos;
      pushStr(`${id} 0 obj\n`);
    }
    function endObj() {
      pushStr('\nendobj\n');
    }

    // Header (with binary comment marker for PDF compliance)
    pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    // 1: Catalog
    startObj(1);
    pushStr('<< /Type /Catalog /Pages 2 0 R >>');
    endObj();

    // 2: Pages
    startObj(2);
    pushStr(`<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${n} >>`);
    endObj();

    // 3: Built-in Type1 Font
    startObj(3);
    pushStr('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    endObj();

    // 4: Info Metadata
    const title = escapePdfString(options.title || 'Converted Images');
    const author = escapePdfString(options.author || 'Quick PDF Converter');
    const pdfDate = formatPdfDate(new Date());
    startObj(4);
    pushStr(
      `<< /Title (${title}) /Author (${author}) /Creator (Quick PDF Converter JPG to PDF Converter) /Producer (Quick PDF Converter Client-Side PDF Engine) /CreationDate (${pdfDate}) /ModDate (${pdfDate}) >>`
    );
    endObj();

    const bgRgb = hexToRgbUnit(options.bgColor || '#FFFFFF');
    const isNonWhiteBg = !(bgRgb[0] > 0.99 && bgRgb[1] > 0.99 && bgRgb[2] > 0.99);
    const numColor = contrastTextRgb(options.bgColor || '#FFFFFF');

    for (let i = 0; i < n; i++) {
      if (typeof onProgress === 'function') {
        onProgress(i, n, items[i].name);
      }

      const prepared = await prepareJpegData(items[i], options.quality || 'original', options.bgColor || '#FFFFFF');
      const layout = computePageLayout(prepared.width, prepared.height, options);

      const imgObjId = 5 + i * 3;
      const contentObjId = 6 + i * 3;
      const pageObjId = 7 + i * 3;
      const colorSpace = prepared.components === 1 ? '/DeviceGray' : '/DeviceRGB';

      // Image XObject
      startObj(imgObjId);
      pushStr(
        `<< /Type /XObject /Subtype /Image /Width ${prepared.width} /Height ${prepared.height} /ColorSpace ${colorSpace} /BitsPerComponent 8 /Filter /DCTDecode /Length ${prepared.bytes.length} >>\nstream\n`
      );
      pushBytes(prepared.bytes);
      pushStr('\nendstream');
      endObj();

      // Page Content Stream
      const ops = [];
      if (isNonWhiteBg) {
        ops.push(
          `${bgRgb[0].toFixed(3)} ${bgRgb[1].toFixed(3)} ${bgRgb[2].toFixed(3)} rg`,
          `0 0 ${layout.pageW.toFixed(2)} ${layout.pageH.toFixed(2)} re f`
        );
      }

      ops.push('q');
      if (layout.clipped) {
        ops.push(
          `${layout.innerX.toFixed(2)} ${layout.innerY.toFixed(2)} ${layout.innerW.toFixed(2)} ${layout.innerH.toFixed(2)} re W n`
        );
      }
      ops.push(
        `${layout.drawW.toFixed(2)} 0 0 ${layout.drawH.toFixed(2)} ${layout.drawX.toFixed(2)} ${layout.drawY.toFixed(2)} cm`,
        `/Im${i} Do`,
        'Q'
      );

      if (options.pageNumbers && n > 0) {
        const label = `${i + 1} / ${n}`;
        const fontSize = Math.max(8, Math.min(11, layout.pageW * 0.017));
        const approxWidth = label.length * fontSize * 0.5;
        const textX = Math.max(8, (layout.pageW - approxWidth) / 2);
        const textY = options.margin === 'none' ? 10 : Math.max(8, (MARGINS_PT[options.margin] || 20) * 0.42);
        ops.push(
          'q',
          `${numColor} rg`,
          `BT /F1 ${fontSize.toFixed(1)} Tf ${textX.toFixed(2)} ${textY.toFixed(2)} Td (${label}) Tj ET`,
          'Q'
        );
      }

      const contentBytes = strToBytes(ops.join('\n'));
      startObj(contentObjId);
      pushStr(`<< /Length ${contentBytes.length} >>\nstream\n`);
      pushBytes(contentBytes);
      pushStr('\nendstream');
      endObj();

      // Page Dictionary
      startObj(pageObjId);
      pushStr(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${layout.pageW.toFixed(2)} ${layout.pageH.toFixed(2)}] /Resources << /XObject << /Im${i} ${imgObjId} 0 R >> /Font << /F1 3 0 R >> >> /Contents ${contentObjId} 0 R >>`
      );
      endObj();

      // Yield briefly to keep mobile UI smooth on large batches
      await new Promise((r) => setTimeout(r, 0));
    }

    if (typeof onProgress === 'function') {
      onProgress(n, n, 'Finalizing PDF...');
    }

    const totalObjs = 4 + n * 3;
    const xrefOffset = bytePos;
    pushStr(`xref\n0 ${totalObjs + 1}\n`);
    pushStr('0000000000 65535 f \n');
    for (let id = 1; id <= totalObjs; id++) {
      const off = String(offsets[id] || 0).padStart(10, '0');
      pushStr(`${off} 00000 n \n`);
    }

    pushStr(
      `trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`
    );

    return new Blob(chunks, { type: 'application/pdf' });
  }

  /* ==========================================================================
     Minimal Pure-JS Uncompressed ZIP Builder (Store method 0) with CRC-32
     ========================================================================== */
  const crcTable = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function writeU16(view, off, val) { view.setUint16(off, val, true); }
  function writeU32(view, off, val) { view.setUint32(off, val >>> 0, true); }

  /**
   * Create a .zip Blob from array of { name: string, data: Uint8Array }.
   */
  function buildZip(files) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const f of files) {
      const nameBytes = strToBytes(f.name);
      const data = f.data;
      const crc = crc32(data);
      const size = data.length;

      // Local file header (30 bytes + name)
      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(localHeader.buffer);
      writeU32(lv, 0, 0x04034b50);
      writeU16(lv, 4, 20);
      writeU16(lv, 6, 0x0800); // UTF-8
      writeU16(lv, 8, 0);      // STORE (no recompression needed for PDFs)
      writeU16(lv, 10, 0);
      writeU16(lv, 12, 0x5421);
      writeU32(lv, 14, crc);
      writeU32(lv, 18, size);
      writeU32(lv, 22, size);
      writeU16(lv, 26, nameBytes.length);
      writeU16(lv, 28, 0);
      localHeader.set(nameBytes, 30);

      localParts.push(localHeader, data);

      // Central directory header (46 bytes + name)
      const cdHeader = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(cdHeader.buffer);
      writeU32(cv, 0, 0x02014b50);
      writeU16(cv, 4, 20);
      writeU16(cv, 6, 20);
      writeU16(cv, 8, 0x0800);
      writeU16(cv, 10, 0);
      writeU16(cv, 12, 0);
      writeU16(cv, 14, 0x5421);
      writeU32(cv, 16, crc);
      writeU32(cv, 20, size);
      writeU32(cv, 24, size);
      writeU16(cv, 28, nameBytes.length);
      writeU16(cv, 30, 0);
      writeU16(cv, 32, 0);
      writeU16(cv, 34, 0);
      writeU16(cv, 36, 0);
      writeU32(cv, 38, 0);
      writeU32(cv, 42, offset);
      cdHeader.set(nameBytes, 46);

      centralParts.push(cdHeader);
      offset += localHeader.length + data.length;
    }

    const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    writeU32(ev, 0, 0x06054b50);
    writeU16(ev, 4, 0);
    writeU16(ev, 6, 0);
    writeU16(ev, 8, files.length);
    writeU16(ev, 10, files.length);
    writeU32(ev, 12, centralSize);
    writeU32(ev, 16, offset);
    writeU16(ev, 20, 0);

    return new Blob([...localParts, ...centralParts, eocd], { type: 'application/zip' });
  }

  global.PageLoomEngine = {
    PAGE_SIZES_PT,
    MARGINS_PT,
    buildPdf,
    buildZip
  };
})(window);
