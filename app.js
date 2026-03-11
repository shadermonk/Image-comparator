/* ═══════════════════════════════════════════════════════════════
   Image Comparator — app.js
   All processing runs client-side. No images leave the browser.
   ═══════════════════════════════════════════════════════════════ */

(() => {
  "use strict";

  // ── State ──
  const state = { local: null, cloud: null };
  // Each entry: { file: File|null, name, url (objectURL), arrayBuffer, img (HTMLImageElement), meta: {} }

  // ── DOM refs ──
  const $ = (s) => document.querySelector(s);
  const localDrop       = $("#local-drop");
  const localFileInput   = $("#local-file");
  const localPreviewC    = $("#local-preview-container");
  const localPreview     = $("#local-preview");
  const localFilename    = $("#local-filename");
  const localRemove      = $("#local-remove");

  const cloudDrop        = $("#cloud-drop");
  const cloudFileInput   = $("#cloud-file");
  const cloudUrlInput    = $("#cloud-url");
  const cloudFetchBtn    = $("#cloud-fetch");
  const cloudPreviewC    = $("#cloud-preview-container");
  const cloudPreview     = $("#cloud-preview");
  const cloudFilename    = $("#cloud-filename");
  const cloudRemove      = $("#cloud-remove");

  const btnCompare       = $("#btn-compare");
  const resultsSection   = $("#results-section");
  const summaryBanner    = $("#summary-banner");
  const comparisonTbody  = $("#comparison-tbody");
  const exifDetails      = $("#exif-details");
  const exifGrid         = $("#exif-grid");

  // ── File loading helpers ──

  function readFileAsArrayBuffer(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.readAsArrayBuffer(file);
    });
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Failed to load image"));
      img.crossOrigin = "anonymous";
      img.src = src;
    });
  }

  async function processFile(file) {
    const arrayBuffer = await readFileAsArrayBuffer(file);
    const blob = new Blob([arrayBuffer], { type: file.type });
    const url = URL.createObjectURL(blob);
    const img = await loadImage(url);
    const meta = extractMetadata(arrayBuffer, file, img);
    return { file, name: file.name, url, arrayBuffer, img, meta };
  }

  async function processUrl(urlStr) {
    const resp = await fetch(urlStr);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const arrayBuffer = await resp.arrayBuffer();
    const contentType = resp.headers.get("Content-Type") || "image/unknown";
    const blob = new Blob([arrayBuffer], { type: contentType });
    const file = new File([blob], filenameFromUrl(urlStr), { type: contentType });
    const url = URL.createObjectURL(blob);
    const img = await loadImage(url);
    const meta = extractMetadata(arrayBuffer, file, img);
    return { file, name: file.name, url, arrayBuffer, img, meta };
  }

  function filenameFromUrl(u) {
    try {
      const pathname = new URL(u).pathname;
      const parts = pathname.split("/");
      return decodeURIComponent(parts[parts.length - 1]) || "cloud-image";
    } catch {
      return "cloud-image";
    }
  }

  // ── Metadata Extraction ──

  function extractMetadata(arrayBuffer, file, img) {
    const bytes = new Uint8Array(arrayBuffer);
    const meta = {};

    // Basic info
    meta.fileName  = file.name;
    meta.fileSize  = file.size;
    meta.mimeType  = file.type || guessMime(bytes);
    meta.format    = formatFromMime(meta.mimeType);
    meta.width     = img.naturalWidth;
    meta.height    = img.naturalHeight;
    meta.pixels    = img.naturalWidth * img.naturalHeight;
    meta.aspectRatio = gcd(meta.width, meta.height);
    meta.aspectStr = `${meta.width / meta.aspectRatio}:${meta.height / meta.aspectRatio}`;

    // Bit depth / color type (from format-specific headers)
    const formatInfo = parseFormatHeader(bytes, meta.format);
    Object.assign(meta, formatInfo);

    // DPI
    const dpiInfo = extractDPI(bytes, meta.format);
    Object.assign(meta, dpiInfo);

    // EXIF
    meta.exif = extractEXIF(bytes);

    // Compression estimate
    const uncompressedSize = meta.width * meta.height * (meta.bitDepth || 24) / 8;
    meta.compressionRatio = uncompressedSize > 0 ? (file.size / uncompressedSize) : null;

    return meta;
  }

  function guessMime(bytes) {
    if (bytes[0] === 0xFF && bytes[1] === 0xD8) return "image/jpeg";
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
    if (bytes[0] === 0x47 && bytes[1] === 0x49) return "image/gif";
    if (bytes[0] === 0x42 && bytes[1] === 0x4D) return "image/bmp";
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) return "image/webp";
    if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x00 &&
        (bytes[4] === 0x66 || bytes[4] === 0x68)) return "image/avif";
    return "image/unknown";
  }

  function formatFromMime(mime) {
    const map = {
      "image/jpeg": "JPEG", "image/png": "PNG", "image/gif": "GIF",
      "image/bmp": "BMP", "image/webp": "WebP", "image/avif": "AVIF",
      "image/tiff": "TIFF", "image/svg+xml": "SVG",
    };
    return map[mime] || mime.replace("image/", "").toUpperCase();
  }

  function parseFormatHeader(bytes, format) {
    const info = {};
    if (format === "PNG" && bytes.length > 29) {
      // IHDR chunk starts at offset 8 (4 len + 4 type + data)
      // data: width(4) height(4) bitDepth(1) colorType(1) ...
      info.bitDepth = bytes[24];
      const ct = bytes[25];
      info.colorType = ["Grayscale", "", "RGB", "Indexed", "Grayscale+Alpha", "", "RGBA"][ct] || `Type ${ct}`;
      info.channels = [1, 0, 3, 1, 2, 0, 4][ct] || 0;
      info.bitsPerPixel = info.bitDepth * (info.channels || 1);
      info.interlaced = bytes[28] === 1;
    } else if (format === "JPEG") {
      info.bitDepth = 8;
      info.colorType = "YCbCr (typical)";
      // Scan for SOF marker to get component count
      for (let i = 0; i < bytes.length - 10; i++) {
        if (bytes[i] === 0xFF && (bytes[i + 1] >= 0xC0 && bytes[i + 1] <= 0xC3) && bytes[i + 1] !== 0xC1) {
          info.bitDepth = bytes[i + 4];
          const numComp = bytes[i + 9];
          info.channels = numComp;
          info.colorType = numComp === 3 ? "YCbCr" : numComp === 1 ? "Grayscale" : `${numComp} channels`;
          info.bitsPerPixel = info.bitDepth * numComp;
          break;
        }
      }
    } else if (format === "BMP" && bytes.length > 28) {
      info.bitsPerPixel = bytes[28] | (bytes[29] << 8);
      info.bitDepth = info.bitsPerPixel;
    } else if (format === "WebP") {
      info.bitDepth = 8;
      info.colorType = "YUV / RGBA";
    }

    if (!info.bitDepth) info.bitDepth = null;
    if (!info.bitsPerPixel && info.bitDepth) info.bitsPerPixel = info.bitDepth;
    return info;
  }

  // ── DPI Extraction ──

  function extractDPI(bytes, format) {
    if (format === "JPEG") return extractJpegDPI(bytes);
    if (format === "PNG")  return extractPngDPI(bytes);
    if (format === "BMP")  return extractBmpDPI(bytes);
    return { dpiX: null, dpiY: null };
  }

  function extractJpegDPI(bytes) {
    // Check JFIF APP0 marker
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF && bytes[3] === 0xE0) {
      const units = bytes[11];
      const xDen = (bytes[12] << 8) | bytes[13];
      const yDen = (bytes[14] << 8) | bytes[15];
      if (units === 1) return { dpiX: xDen, dpiY: yDen };
      if (units === 2) return { dpiX: Math.round(xDen * 2.54), dpiY: Math.round(yDen * 2.54) };
    }
    // Try EXIF for DPI
    const exif = extractEXIF(bytes);
    if (exif.XResolution) {
      const x = parseRational(exif.XResolution);
      const y = parseRational(exif.YResolution) || x;
      if (x) return { dpiX: Math.round(x), dpiY: Math.round(y) };
    }
    return { dpiX: 72, dpiY: 72 }; // default
  }

  function extractPngDPI(bytes) {
    // Search for pHYs chunk
    for (let i = 8; i < bytes.length - 12; ) {
      const len = readUint32(bytes, i);
      const type = String.fromCharCode(bytes[i+4], bytes[i+5], bytes[i+6], bytes[i+7]);
      if (type === "pHYs" && len === 9) {
        const ppuX = readUint32(bytes, i + 8);
        const ppuY = readUint32(bytes, i + 12);
        const unit = bytes[i + 16];
        if (unit === 1) {
          // Meters to DPI
          return { dpiX: Math.round(ppuX / 39.3701), dpiY: Math.round(ppuY / 39.3701) };
        }
        return { dpiX: ppuX, dpiY: ppuY }; // unknown unit
      }
      i += 12 + len;
    }
    return { dpiX: null, dpiY: null };
  }

  function extractBmpDPI(bytes) {
    if (bytes.length < 42) return { dpiX: null, dpiY: null };
    const xPPM = readUint32LE(bytes, 38);
    const yPPM = readUint32LE(bytes, 42);
    return {
      dpiX: Math.round(xPPM / 39.3701),
      dpiY: Math.round(yPPM / 39.3701),
    };
  }

  // ── EXIF Parser (basic) ──

  function extractEXIF(bytes) {
    const exif = {};
    // Find APP1 marker
    let offset = -1;
    for (let i = 0; i < bytes.length - 4; i++) {
      if (bytes[i] === 0xFF && bytes[i + 1] === 0xE1) {
        // Verify "Exif\0\0"
        if (bytes[i + 4] === 0x45 && bytes[i + 5] === 0x78 &&
            bytes[i + 6] === 0x69 && bytes[i + 7] === 0x66) {
          offset = i + 10; // Start of TIFF header
          break;
        }
      }
    }
    if (offset < 0) return exif;

    const littleEndian = bytes[offset] === 0x49; // 'II'
    const read16 = littleEndian ? (o) => readUint16LE(bytes, o) : (o) => readUint16(bytes, o);
    const read32 = littleEndian ? (o) => readUint32LE(bytes, o) : (o) => readUint32(bytes, o);

    const ifdOffset = read32(offset + 4);
    parseIFD(offset + ifdOffset);

    function parseIFD(start) {
      if (start >= bytes.length - 2) return;
      const count = read16(start);
      for (let i = 0; i < count; i++) {
        const entryOff = start + 2 + i * 12;
        if (entryOff + 12 > bytes.length) break;
        const tag = read16(entryOff);
        const type = read16(entryOff + 2);
        const numValues = read32(entryOff + 4);
        const valueOff = entryOff + 8;

        const tagName = EXIF_TAGS[tag];
        if (!tagName) continue;

        let value;
        if (type === 2) { // ASCII
          const strOff = numValues > 4 ? offset + read32(valueOff) : valueOff;
          value = readString(bytes, strOff, numValues - 1);
        } else if (type === 3) { // SHORT
          value = read16(valueOff);
        } else if (type === 4) { // LONG
          value = read32(valueOff);
        } else if (type === 5) { // RATIONAL
          const rOff = offset + read32(valueOff);
          if (rOff + 8 <= bytes.length) {
            value = read32(rOff) / (read32(rOff + 4) || 1);
          }
        } else if (type === 10) { // SRATIONAL
          const rOff = offset + read32(valueOff);
          if (rOff + 8 <= bytes.length) {
            const num = toSigned32(read32(rOff));
            const den = toSigned32(read32(rOff + 4)) || 1;
            value = num / den;
          }
        }

        if (value !== undefined) {
          // Navigate into sub-IFDs
          if (tag === 0x8769 || tag === 0x8825) {
            parseIFD(offset + value);
          } else {
            exif[tagName] = value;
          }
        }
      }
    }

    return exif;
  }

  const EXIF_TAGS = {
    0x010E: "ImageDescription", 0x010F: "Make", 0x0110: "Model",
    0x0112: "Orientation", 0x011A: "XResolution", 0x011B: "YResolution",
    0x0128: "ResolutionUnit", 0x0131: "Software", 0x0132: "DateTime",
    0x013B: "Artist", 0x0213: "YCbCrPositioning",
    0x8769: "ExifIFDPointer", 0x8825: "GPSInfoIFDPointer",
    0x829A: "ExposureTime", 0x829D: "FNumber",
    0x8827: "ISOSpeedRatings", 0x9000: "ExifVersion",
    0x9003: "DateTimeOriginal", 0x9004: "DateTimeDigitized",
    0x920A: "FocalLength", 0xA001: "ColorSpace",
    0xA002: "PixelXDimension", 0xA003: "PixelYDimension",
    0xA404: "DigitalZoomRatio", 0xA405: "FocalLengthIn35mmFilm",
    0xA406: "SceneCaptureType", 0xA430: "CameraOwnerName",
    0xA431: "BodySerialNumber", 0xA432: "LensInfo",
    0xA433: "LensMake", 0xA434: "LensModel",
    0x0001: "GPSLatitudeRef", 0x0003: "GPSLongitudeRef",
  };

  // ── Binary helpers ──

  function readUint16(b, o) { return (b[o] << 8) | b[o + 1]; }
  function readUint32(b, o) { return (b[o] << 24) | (b[o+1] << 16) | (b[o+2] << 8) | b[o+3]; }
  function readUint16LE(b, o) { return b[o] | (b[o+1] << 8); }
  function readUint32LE(b, o) { return b[o] | (b[o+1] << 8) | (b[o+2] << 16) | ((b[o+3] << 24) >>> 0); }
  function readString(b, o, len) {
    let s = "";
    for (let i = 0; i < len && o + i < b.length; i++) {
      const c = b[o + i];
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s;
  }
  function toSigned32(v) { return v > 0x7FFFFFFF ? v - 0x100000000 : v; }
  function parseRational(v) { return typeof v === "number" ? v : null; }

  function gcd(a, b) { return b === 0 ? a : gcd(b, a % b); }

  // ══════════════════════════════════════════════════════════════
  // UI Wiring
  // ══════════════════════════════════════════════════════════════

  // ── Drag & drop + click ──
  function setupDropZone(dropEl, inputEl, side) {
    dropEl.addEventListener("click", () => inputEl.click());

    dropEl.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropEl.classList.add("drag-over");
    });
    dropEl.addEventListener("dragleave", () => dropEl.classList.remove("drag-over"));
    dropEl.addEventListener("drop", (e) => {
      e.preventDefault();
      dropEl.classList.remove("drag-over");
      const files = e.dataTransfer.files;
      if (files.length) handleFile(files[0], side);
    });

    inputEl.addEventListener("change", () => {
      if (inputEl.files.length) handleFile(inputEl.files[0], side);
    });
  }
  setupDropZone(localDrop, localFileInput, "local");
  setupDropZone(cloudDrop, cloudFileInput, "cloud");

  // ── Cloud URL fetch ──
  cloudFetchBtn.addEventListener("click", async () => {
    const rawUrl = cloudUrlInput.value.trim();
    if (!rawUrl) return;

    // Basic URL validation
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
      if (!["http:", "https:"].includes(parsedUrl.protocol)) {
        throw new Error("Invalid protocol");
      }
    } catch {
      alert("Please enter a valid https:// URL");
      return;
    }

    cloudFetchBtn.disabled = true;
    cloudFetchBtn.innerHTML = '<span class="loading-spinner"></span>Fetching…';
    try {
      const entry = await processUrl(parsedUrl.href);
      state.cloud = entry;
      showPreview("cloud", entry);
    } catch (err) {
      alert("Could not fetch image.\n\nThis may be due to CORS restrictions. Try downloading the image and uploading the file instead.\n\nError: " + err.message);
    } finally {
      cloudFetchBtn.disabled = false;
      cloudFetchBtn.textContent = "Fetch";
    }
  });

  // ── Handle file selection ──
  async function handleFile(file, side) {
    if (!file.type.startsWith("image/") && !isImageExtension(file.name)) {
      alert("Please select an image file.");
      return;
    }
    try {
      const entry = await processFile(file);
      state[side] = entry;
      showPreview(side, entry);
    } catch (err) {
      alert("Error processing image: " + err.message);
    }
  }

  function isImageExtension(name) {
    return /\.(jpe?g|png|gif|bmp|webp|avif|tiff?|svg)$/i.test(name);
  }

  function showPreview(side, entry) {
    const previewC = side === "local" ? localPreviewC : cloudPreviewC;
    const previewImg = side === "local" ? localPreview : cloudPreview;
    const nameEl = side === "local" ? localFilename : cloudFilename;
    const dropZone = side === "local" ? localDrop : cloudDrop;

    previewImg.src = entry.url;
    nameEl.textContent = entry.name + ` (${formatBytes(entry.file.size)})`;
    previewC.hidden = false;
    dropZone.style.display = "none";

    updateCompareButton();
  }

  function removeImage(side) {
    if (state[side]?.url) URL.revokeObjectURL(state[side].url);
    state[side] = null;
    const previewC = side === "local" ? localPreviewC : cloudPreviewC;
    const dropZone = side === "local" ? localDrop : cloudDrop;
    previewC.hidden = true;
    dropZone.style.display = "";
    updateCompareButton();
    resultsSection.hidden = true;
  }
  localRemove.addEventListener("click", () => removeImage("local"));
  cloudRemove.addEventListener("click", () => removeImage("cloud"));

  function updateCompareButton() {
    btnCompare.disabled = !(state.local && state.cloud);
  }

  // ══════════════════════════════════════════════════════════════
  // Comparison
  // ══════════════════════════════════════════════════════════════

  btnCompare.addEventListener("click", () => {
    if (!state.local || !state.cloud) return;
    runComparison(state.local, state.cloud);
  });

  function runComparison(a, b) {
    resultsSection.hidden = false;
    resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });

    buildSummary(a.meta, b.meta);
    buildTable(a.meta, b.meta);
    buildExif(a.meta, b.meta);
    buildVisuals(a, b);
    buildReport(a.meta, b.meta);
  }

  // ── Summary Banner ──
  function buildSummary(am, bm) {
    const chips = [];

    if (am.format === bm.format) {
      chips.push(chip("match", "Same format: " + am.format));
    } else {
      chips.push(chip("diff", `Format: ${am.format} → ${bm.format}`));
    }

    if (am.width === bm.width && am.height === bm.height) {
      chips.push(chip("match", `Resolution: ${am.width}×${am.height}`));
    } else {
      chips.push(chip("diff", `Resolution differs`));
    }

    if (am.dpiX != null && bm.dpiX != null) {
      if (am.dpiX === bm.dpiX && am.dpiY === bm.dpiY) {
        chips.push(chip("match", `DPI: ${am.dpiX}`));
      } else {
        chips.push(chip("warn", `DPI: ${am.dpiX} → ${bm.dpiX}`));
      }
    }

    const sizeDiff = ((bm.fileSize - am.fileSize) / am.fileSize * 100).toFixed(1);
    if (Math.abs(sizeDiff) < 1) {
      chips.push(chip("match", "Same file size"));
    } else {
      const dir = sizeDiff > 0 ? "larger" : "smaller";
      chips.push(chip("warn", `Size ${Math.abs(sizeDiff)}% ${dir}`));
    }

    if (am.bitDepth && bm.bitDepth) {
      if (am.bitDepth === bm.bitDepth) {
        chips.push(chip("match", `Bit depth: ${am.bitDepth}`));
      } else {
        chips.push(chip("diff", `Bit depth: ${am.bitDepth} → ${bm.bitDepth}`));
      }
    }

    summaryBanner.innerHTML = chips.join("");
  }

  function chip(type, text) {
    const icon = type === "match" ? "✓" : type === "warn" ? "⚠" : "✗";
    return `<span class="summary-chip chip-${type}">${icon} ${escapeHtml(text)}</span>`;
  }

  // ── Comparison Table ──
  function buildTable(am, bm) {
    const rows = [
      row("File Name",      am.fileName,                    bm.fileName),
      row("Format",          am.format,                      bm.format),
      row("MIME Type",       am.mimeType,                    bm.mimeType),
      row("File Size",       formatBytes(am.fileSize),       formatBytes(bm.fileSize),      am.fileSize !== bm.fileSize ? "warn" : "match"),
      row("Width",           am.width + " px",               bm.width + " px",              am.width !== bm.width ? "diff" : "match"),
      row("Height",          am.height + " px",              bm.height + " px",             am.height !== bm.height ? "diff" : "match"),
      row("Total Pixels",    formatNumber(am.pixels),        formatNumber(bm.pixels),       am.pixels !== bm.pixels ? "diff" : "match"),
      row("Aspect Ratio",    am.aspectStr,                   bm.aspectStr,                  am.aspectStr !== bm.aspectStr ? "diff" : "match"),
      row("DPI (X × Y)",     dpiStr(am),                     dpiStr(bm),                    dpiStatus(am, bm)),
      row("Bit Depth",       am.bitDepth ?? "N/A",           bm.bitDepth ?? "N/A",          am.bitDepth !== bm.bitDepth ? "diff" : "match"),
      row("Color Type",      am.colorType ?? "N/A",          bm.colorType ?? "N/A"),
      row("Channels",        am.channels ?? "N/A",           bm.channels ?? "N/A"),
      row("Compression Ratio", am.compressionRatio != null ? (am.compressionRatio * 100).toFixed(1) + "%" : "N/A",
                                bm.compressionRatio != null ? (bm.compressionRatio * 100).toFixed(1) + "%" : "N/A"),
    ];

    // EXIF-based rows
    if (am.exif?.Make || bm.exif?.Make)
      rows.push(row("Camera Make",     am.exif?.Make ?? "—",     bm.exif?.Make ?? "—"));
    if (am.exif?.Model || bm.exif?.Model)
      rows.push(row("Camera Model",    am.exif?.Model ?? "—",    bm.exif?.Model ?? "—"));
    if (am.exif?.Software || bm.exif?.Software)
      rows.push(row("Software",        am.exif?.Software ?? "—", bm.exif?.Software ?? "—"));
    if (am.exif?.DateTime || bm.exif?.DateTime)
      rows.push(row("Date/Time",       am.exif?.DateTime ?? "—", bm.exif?.DateTime ?? "—"));

    comparisonTbody.innerHTML = rows.join("");
  }

  function row(label, valA, valB, status) {
    if (!status) {
      status = String(valA) === String(valB) ? "match" : "diff";
    }
    const icon = status === "match" ? "✓ Match" : status === "warn" ? "⚠ Changed" : "✗ Different";
    return `<tr>
      <td><strong>${escapeHtml(label)}</strong></td>
      <td>${escapeHtml(String(valA))}</td>
      <td>${escapeHtml(String(valB))}</td>
      <td class="status-${status}">${icon}</td>
    </tr>`;
  }

  function dpiStr(m) {
    if (m.dpiX == null) return "N/A";
    return m.dpiX === m.dpiY ? `${m.dpiX}` : `${m.dpiX} × ${m.dpiY}`;
  }
  function dpiStatus(am, bm) {
    if (am.dpiX == null || bm.dpiX == null) return "match";
    return (am.dpiX === bm.dpiX && am.dpiY === bm.dpiY) ? "match" : "warn";
  }

  // ── EXIF Panel ──
  function buildExif(am, bm) {
    const aKeys = Object.keys(am.exif || {});
    const bKeys = Object.keys(bm.exif || {});
    if (aKeys.length === 0 && bKeys.length === 0) {
      exifDetails.hidden = true;
      return;
    }
    exifDetails.hidden = false;

    exifGrid.innerHTML = `
      <div class="exif-panel">
        <h4>Local Image EXIF</h4>
        <table>${aKeys.map(k => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(String(am.exif[k]))}</td></tr>`).join("") || "<tr><td colspan='2'>No EXIF data</td></tr>"}</table>
      </div>
      <div class="exif-panel">
        <h4>Cloud Image EXIF</h4>
        <table>${bKeys.map(k => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(String(bm.exif[k]))}</td></tr>`).join("") || "<tr><td colspan='2'>No EXIF data</td></tr>"}</table>
      </div>`;
  }

  // ══════════════════════════════════════════════════════════════
  // Visual Comparisons
  // ══════════════════════════════════════════════════════════════

  function buildVisuals(a, b) {
    drawSideBySide(a, b);
    drawDiff(a, b, parseInt($("#diff-threshold").value));
    drawSlider(a, b, parseInt($("#slider-range").value));

    // View toggle
    document.querySelectorAll(".btn-view").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".btn-view").forEach(b2 => b2.classList.remove("active"));
        btn.classList.add("active");
        document.querySelectorAll(".view-panel").forEach(p => p.hidden = true);
        $(`#view-${btn.dataset.view}`).hidden = false;
      });
    });

    // Diff sensitivity
    $("#diff-threshold").addEventListener("input", () => {
      drawDiff(a, b, parseInt($("#diff-threshold").value));
    });

    // Slider
    $("#slider-range").addEventListener("input", () => {
      drawSlider(a, b, parseInt($("#slider-range").value));
    });
  }

  function drawSideBySide(a, b) {
    drawToCanvas($("#canvas-local"), a.img);
    drawToCanvas($("#canvas-cloud"), b.img);
  }

  function drawToCanvas(canvas, img) {
    const maxW = 500;
    const scale = Math.min(1, maxW / img.naturalWidth);
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  }

  function drawDiff(a, b, threshold) {
    const canvas = $("#canvas-diff");
    const w = Math.max(a.img.naturalWidth, b.img.naturalWidth);
    const h = Math.max(a.img.naturalHeight, b.img.naturalHeight);
    const maxW = 700;
    const scale = Math.min(1, maxW / w);
    const sw = Math.round(w * scale);
    const sh = Math.round(h * scale);
    canvas.width = sw;
    canvas.height = sh;

    // Draw both to temp canvases
    const tmpA = document.createElement("canvas");
    tmpA.width = sw; tmpA.height = sh;
    tmpA.getContext("2d").drawImage(a.img, 0, 0, sw, sh);

    const tmpB = document.createElement("canvas");
    tmpB.width = sw; tmpB.height = sh;
    tmpB.getContext("2d").drawImage(b.img, 0, 0, sw, sh);

    const dataA = tmpA.getContext("2d").getImageData(0, 0, sw, sh);
    const dataB = tmpB.getContext("2d").getImageData(0, 0, sw, sh);
    const diff = canvas.getContext("2d").createImageData(sw, sh);

    let diffCount = 0;
    const total = sw * sh;
    const t = threshold * 2.55; // 0-255

    for (let i = 0; i < dataA.data.length; i += 4) {
      const dr = Math.abs(dataA.data[i]     - dataB.data[i]);
      const dg = Math.abs(dataA.data[i + 1] - dataB.data[i + 1]);
      const db = Math.abs(dataA.data[i + 2] - dataB.data[i + 2]);
      const delta = (dr + dg + db) / 3;

      if (delta > t) {
        diff.data[i]     = 255;  // Red
        diff.data[i + 1] = 60;
        diff.data[i + 2] = 80;
        diff.data[i + 3] = 200;
        diffCount++;
      } else {
        // Dim original
        diff.data[i]     = dataA.data[i]     * 0.3;
        diff.data[i + 1] = dataA.data[i + 1] * 0.3;
        diff.data[i + 2] = dataA.data[i + 2] * 0.3;
        diff.data[i + 3] = 255;
      }
    }

    canvas.getContext("2d").putImageData(diff, 0, 0);
    const pct = ((diffCount / total) * 100).toFixed(2);
    $("#diff-percent").textContent = `${pct}% pixels differ`;
  }

  function drawSlider(a, b, pct) {
    const canvas = $("#canvas-slider");
    const w = Math.max(a.img.naturalWidth, b.img.naturalWidth);
    const h = Math.max(a.img.naturalHeight, b.img.naturalHeight);
    const maxW = 700;
    const scale = Math.min(1, maxW / w);
    const sw = Math.round(w * scale);
    const sh = Math.round(h * scale);
    canvas.width = sw;
    canvas.height = sh;

    const ctx = canvas.getContext("2d");
    const split = Math.round(sw * pct / 100);

    // Draw cloud (right side)
    ctx.drawImage(b.img, 0, 0, sw, sh);

    // Clip and draw local (left side)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, split, sh);
    ctx.clip();
    ctx.drawImage(a.img, 0, 0, sw, sh);
    ctx.restore();

    // Slider line position
    $("#slider-line").style.left = split + "px";
  }

  // ══════════════════════════════════════════════════════════════
  // Summary Report Generator
  // ══════════════════════════════════════════════════════════════

  function buildReport(am, bm) {
    const findings = [];
    let severity = 0; // 0 = identical, 1 = minor, 2 = significant

    // Format change
    if (am.format !== bm.format) {
      findings.push({
        tag: "changed",
        text: `<strong>File format changed</strong> from ${esc(am.format)} to ${esc(bm.format)}. This means the image was re-encoded, which can introduce generation loss (especially converting from a lossless format like PNG to a lossy format like JPEG) or alter transparency support.`,
      });
      severity = 2;
    }

    // Resolution
    if (am.width !== bm.width || am.height !== bm.height) {
      const origPx = am.pixels;
      const newPx = bm.pixels;
      const pctChange = ((newPx - origPx) / origPx * 100).toFixed(1);
      const dir = newPx < origPx ? "reduced" : "increased";
      findings.push({
        tag: "changed",
        text: `<strong>Resolution changed</strong> from ${am.width}&times;${am.height} to ${bm.width}&times;${bm.height} (${dir} by ${Math.abs(pctChange)}% total pixels). ${
          newPx < origPx
            ? "The cloud image has fewer pixels &mdash; detail and sharpness may be permanently lost."
            : "The cloud image has more pixels, possibly upscaled. Upscaling does not recover lost detail."
        }`,
      });
      severity = 2;
    } else {
      findings.push({ tag: "kept", text: `<strong>Resolution preserved</strong> at ${am.width}&times;${am.height}.` });
    }

    // DPI
    if (am.dpiX != null && bm.dpiX != null) {
      if (am.dpiX !== bm.dpiX || am.dpiY !== bm.dpiY) {
        findings.push({
          tag: "warn",
          text: `<strong>DPI changed</strong> from ${am.dpiX}&times;${am.dpiY} to ${bm.dpiX}&times;${bm.dpiY}. This affects physical print size but not on-screen pixel dimensions. If the image is intended for print, the output dimensions will differ.`,
        });
        severity = Math.max(severity, 1);
      } else {
        findings.push({ tag: "kept", text: `<strong>DPI preserved</strong> at ${am.dpiX}.` });
      }
    }

    // File size & compression
    const sizeDelta = bm.fileSize - am.fileSize;
    const sizePct = ((sizeDelta / am.fileSize) * 100).toFixed(1);
    if (Math.abs(sizePct) >= 1) {
      const dir = sizeDelta < 0 ? "smaller" : "larger";
      let explanation = "";
      if (sizeDelta < 0 && am.format === bm.format) {
        explanation = " This likely indicates <strong>additional compression</strong> was applied, which can degrade quality (especially with lossy formats like JPEG/WebP).";
        severity = Math.max(severity, 1);
      } else if (sizeDelta > 0 && am.format === bm.format) {
        explanation = " The cloud version is larger, possibly saved at a higher quality setting or with extra metadata.";
      }
      findings.push({
        tag: sizeDelta < 0 ? "warn" : "changed",
        text: `<strong>File size ${dir}</strong> by ${Math.abs(sizePct)}% (${formatBytes(am.fileSize)} &rarr; ${formatBytes(bm.fileSize)}).${explanation}`,
      });
    } else {
      findings.push({ tag: "kept", text: `<strong>File size nearly identical</strong> (${formatBytes(am.fileSize)} vs ${formatBytes(bm.fileSize)}).` });
    }

    // Bit depth
    if (am.bitDepth && bm.bitDepth && am.bitDepth !== bm.bitDepth) {
      findings.push({
        tag: "changed",
        text: `<strong>Bit depth changed</strong> from ${am.bitDepth}-bit to ${bm.bitDepth}-bit. ${
          bm.bitDepth < am.bitDepth
            ? "Reduced bit depth means fewer possible color values per channel, which can cause banding or posterization."
            : "Increased bit depth, though this doesn&rsquo;t recover color information lost from the original."
        }`,
      });
      severity = Math.max(severity, 1);
    }

    // Color type / channels
    if (am.colorType && bm.colorType && am.colorType !== bm.colorType) {
      findings.push({
        tag: "changed",
        text: `<strong>Color type changed</strong> from ${esc(am.colorType)} to ${esc(bm.colorType)}. This may indicate an alpha channel was added or removed, or the image was converted between color spaces.`,
      });
      severity = Math.max(severity, 1);
    }

    // Compression ratio comparison
    if (am.compressionRatio != null && bm.compressionRatio != null && am.format === bm.format) {
      const diff = Math.abs(am.compressionRatio - bm.compressionRatio);
      if (diff > 0.05) {
        const who = bm.compressionRatio < am.compressionRatio ? "more aggressively compressed" : "less compressed";
        findings.push({
          tag: "warn",
          text: `<strong>Compression level differs</strong> &mdash; the cloud image is ${who} (${(am.compressionRatio * 100).toFixed(1)}% &rarr; ${(bm.compressionRatio * 100).toFixed(1)}% ratio).`,
        });
        severity = Math.max(severity, 1);
      }
    }

    // EXIF metadata stripped
    const origExifKeys = Object.keys(am.exif || {});
    const cloudExifKeys = Object.keys(bm.exif || {});
    if (origExifKeys.length > 0 && cloudExifKeys.length === 0) {
      findings.push({
        tag: "warn",
        text: `<strong>EXIF metadata stripped</strong> &mdash; the original had ${origExifKeys.length} EXIF tags (camera info, date, GPS, etc.) but the cloud image has none. Many cloud services strip metadata for privacy or file-size reduction.`,
      });
      severity = Math.max(severity, 1);
    } else if (origExifKeys.length > 0 && cloudExifKeys.length > 0) {
      const lost = origExifKeys.filter(k => !(k in bm.exif));
      const added = cloudExifKeys.filter(k => !(k in am.exif));
      const changed = origExifKeys.filter(k => k in bm.exif && String(am.exif[k]) !== String(bm.exif[k]));
      if (lost.length || changed.length) {
        const parts = [];
        if (lost.length) parts.push(`${lost.length} tag(s) removed (${lost.slice(0, 4).join(", ")}${lost.length > 4 ? "…" : ""})`);
        if (changed.length) parts.push(`${changed.length} tag(s) modified (${changed.slice(0, 4).join(", ")}${changed.length > 4 ? "…" : ""})`);
        if (added.length) parts.push(`${added.length} new tag(s) added`);
        findings.push({
          tag: "warn",
          text: `<strong>EXIF metadata altered</strong>: ${parts.join("; ")}.`,
        });
        severity = Math.max(severity, 1);
      } else {
        findings.push({ tag: "kept", text: "<strong>EXIF metadata unchanged.</strong>" });
      }
    }

    // Aspect ratio
    if (am.aspectStr !== bm.aspectStr) {
      findings.push({
        tag: "changed",
        text: `<strong>Aspect ratio changed</strong> from ${esc(am.aspectStr)} to ${esc(bm.aspectStr)}. The image may have been cropped or padded.`,
      });
      severity = 2;
    }

    // Build HTML
    const listHtml = findings.map(f =>
      `<li><span class="tag tag-${f.tag}">${f.tag === "kept" ? "Preserved" : f.tag === "warn" ? "Warning" : "Changed"}</span> ${f.text}</li>`
    ).join("");

    let verdictClass, verdictText;
    if (severity === 0) {
      verdictClass = "verdict-identical";
      verdictText = "The cloud image appears identical to the original across all analysed properties. No compression loss, resolution change, or metadata alterations were detected.";
    } else if (severity === 1) {
      verdictClass = "verdict-minor";
      verdictText = "The cloud image shows minor differences from the original &mdash; typically metadata changes, DPI adjustment, or light recompression. Pixel-level content is likely intact, but quality may be marginally affected.";
    } else {
      verdictClass = "verdict-significant";
      verdictText = "The cloud image has significant differences from the original. Key properties such as resolution, format, or bit depth have changed, which typically indicates visible quality loss or structural alteration.";
    }

    $("#report-body").innerHTML = `
      <p>Comparing <strong>${esc(am.fileName)}</strong> (original) against <strong>${esc(bm.fileName)}</strong> (cloud):</p>
      <ul>${listHtml}</ul>
      <div class="verdict ${verdictClass}">${verdictText}</div>
    `;
  }

  function esc(s) { return escapeHtml(String(s)); }

  // ── Utility ──
  function formatBytes(b) {
    if (b < 1024) return b + " B";
    if (b < 1048576) return (b / 1024).toFixed(1) + " KB";
    return (b / 1048576).toFixed(2) + " MB";
  }

  function formatNumber(n) {
    return n.toLocaleString();
  }

  function escapeHtml(str) {
    const el = document.createElement("span");
    el.textContent = str;
    return el.innerHTML;
  }
})();
