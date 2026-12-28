/* Lightweight zero-dependency JPEG EXIF reader for drone photography (date, camera/drone model, GPS coordinates) */
(function () {
  function readString(view, offset, length) {
    let out = '';
    for (let i = 0; i < length; i++) {
      const code = view.getUint8(offset + i);
      if (code === 0) break;
      out += String.fromCharCode(code);
    }
    return out.trim();
  }

  function readRational(view, offset, little) {
    const num = view.getUint32(offset, little);
    const den = view.getUint32(offset + 4, little);
    return den ? num / den : 0;
  }

  function dmsToDecimal(view, offset, little, ref) {
    const d = readRational(view, offset, little);
    const m = readRational(view, offset + 8, little);
    const s = readRational(view, offset + 16, little);
    let dec = d + m / 60 + s / 3600;
    if (ref === 'S' || ref === 'W') dec = -dec;
    return dec;
  }

  function formatCoords(lat, lon) {
    const latStr = `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? 'N' : 'S'}`;
    const lonStr = `${Math.abs(lon).toFixed(4)}°${lon >= 0 ? 'E' : 'W'}`;
    return `${latStr}, ${lonStr}`;
  }

  function parseIFD(view, ifdOffset, tiffStart, little, out, mode) {
    if (ifdOffset <= 0 || tiffStart + ifdOffset + 2 > view.byteLength) return;
    const count = view.getUint16(tiffStart + ifdOffset, little);
    for (let i = 0; i < count; i++) {
      const entry = tiffStart + ifdOffset + 2 + i * 12;
      if (entry + 12 > view.byteLength) break;
      const tag = view.getUint16(entry, little);
      const type = view.getUint16(entry + 2, little);
      const num = view.getUint32(entry + 4, little);
      const valOff = view.getUint32(entry + 8, little);

      const getDataOffset = (byteLen) => (byteLen <= 4 ? entry + 8 : tiffStart + valOff);

      if (mode === 'root') {
        if (tag === 0x010F && type === 2) out.make = readString(view, getDataOffset(num), Math.min(num, 64));
        if (tag === 0x0110 && type === 2) out.model = readString(view, getDataOffset(num), Math.min(num, 64));
        if (tag === 0x0132 && type === 2 && !out.date) out.rawDate = readString(view, getDataOffset(num), Math.min(num, 32));
        if (tag === 0x8769) parseIFD(view, valOff, tiffStart, little, out, 'exif');
        if (tag === 0x8825) parseIFD(view, valOff, tiffStart, little, out, 'gps');
      } else if (mode === 'exif') {
        if ((tag === 0x9003 || tag === 0x9004) && type === 2 && !out.rawOriginalDate) {
          out.rawOriginalDate = readString(view, getDataOffset(num), Math.min(num, 32));
        }
      } else if (mode === 'gps') {
        if (tag === 0x0001 && type === 2) out.latRef = readString(view, getDataOffset(num), 2);
        if (tag === 0x0002 && type === 5 && num >= 3) out.latOff = tiffStart + valOff;
        if (tag === 0x0003 && type === 2) out.lonRef = readString(view, getDataOffset(num), 2);
        if (tag === 0x0004 && type === 5 && num >= 3) out.lonOff = tiffStart + valOff;
        if (tag === 0x0006 && type === 5 && num >= 1) out.altMeters = readRational(view, tiffStart + valOff, little);
      }
    }
  }

  function parseExifBuffer(buffer) {
    const view = new DataView(buffer);
    const out = {};
    if (view.byteLength < 12 || view.getUint16(0, false) !== 0xFFD8) return out;

    let offset = 2;
    while (offset + 4 < view.byteLength) {
      if (view.getUint8(offset) !== 0xFF) break;
      const marker = view.getUint8(offset + 1);
      if (marker === 0xDA || marker === 0xD9) break;
      const segLen = view.getUint16(offset + 2, false);
      if (marker === 0xE1 && segLen > 10 && readString(view, offset + 4, 6) === 'Exif') {
        const tiffStart = offset + 10;
        const endian = view.getUint16(tiffStart, false);
        const little = endian === 0x4949;
        const firstIFD = view.getUint32(tiffStart + 4, little);
        parseIFD(view, firstIFD, tiffStart, little, out, 'root');
        if (out.latOff && out.lonOff) {
          out.lat = dmsToDecimal(view, out.latOff, little, out.latRef || 'N');
          out.lon = dmsToDecimal(view, out.lonOff, little, out.lonRef || 'E');
          out.coords = formatCoords(out.lat, out.lon);
        }
        break;
      }
      offset += 2 + segLen;
    }

    const rawDate = out.rawOriginalDate || out.rawDate;
    if (rawDate) {
      const m = rawDate.match(/^(\d{4}):(\d{2}):(\d{2})/);
      if (m) out.date = `${m[1]}-${m[2]}-${m[3]}`;
    }

    if (out.altMeters && isFinite(out.altMeters) && out.altMeters > 0) {
      out.altitudeFt = Math.round(out.altMeters * 3.28084);
    }

    if (out.make || out.model) {
      const make = out.make || '';
      const model = out.model || '';
      out.camera = model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`.trim();
    }

    return out;
  }

  async function readExif(file) {
    if (!file || !/jpe?g/i.test(file.type || file.name || '')) return {};
    try {
      const slice = file.slice(0, 262144); // First 256 KB holds standard EXIF APP1 header
      const buf = await slice.arrayBuffer();
      return parseExifBuffer(buf);
    } catch {
      return {};
    }
  }

  window.AcrelineExif = { readExif };
})();
