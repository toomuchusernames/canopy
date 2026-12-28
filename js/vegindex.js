/* Live client-side RGB Vegetation Contrast (VARI) computation from aerial photo pixels */
(function () {
  const analysisCache = new Map(); // captureId -> { w, h, grid: Float32Array, overlayCanvas: HTMLCanvasElement }
  const ANALYZE_W = 336;
  const ANALYZE_H = 189;

  // Color ramp: bare/dry terracotta -> amber -> soft yellow -> fresh green -> dense forest green
  function scoreToRGB(val) {
    // val clamped [-0.25, 0.35] mapped to [0, 1]
    const t = Math.max(0, Math.min(1, (val + 0.16) / 0.42));
    const stops = [
      [0.0, [156, 58, 43]],
      [0.28, [217, 138, 43]],
      [0.50, [226, 198, 76]],
      [0.75, [103, 176, 86]],
      [1.0, [27, 104, 59]]
    ];
    for (let i = 0; i < stops.length - 1; i++) {
      const [t0, c0] = stops[i];
      const [t1, c1] = stops[i + 1];
      if (t >= t0 && t <= t1) {
        const f = (t - t0) / (t1 - t0);
        return [
          Math.round(c0[0] + (c1[0] - c0[0]) * f),
          Math.round(c0[1] + (c1[1] - c0[1]) * f),
          Math.round(c0[2] + (c1[2] - c0[2]) * f)
        ];
      }
    }
    return [27, 104, 59];
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  async function analyzeCapture(capture) {
    if (!capture || !capture.src) return null;
    if (capture.mediaType === 'video' || window.AcrelineStorage?.isVideoUrl?.(capture.storagePath || capture.src)) return null;
    const cacheKey = `${capture.id}|${capture.src.slice(0, 80)}`;
    if (analysisCache.has(cacheKey)) return analysisCache.get(cacheKey);

    try {
      const img = await loadImage(capture.src);
      const off = document.createElement('canvas');
      off.width = ANALYZE_W;
      off.height = ANALYZE_H;
      const ctx = off.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, ANALYZE_W, ANALYZE_H);
      const imgData = ctx.getImageData(0, 0, ANALYZE_W, ANALYZE_H);
      const d = imgData.data;

      const outCanvas = document.createElement('canvas');
      outCanvas.width = ANALYZE_W;
      outCanvas.height = ANALYZE_H;
      const outCtx = outCanvas.getContext('2d');
      const outData = outCtx.createImageData(ANALYZE_W, ANALYZE_H);
      const od = outData.data;

      const grid = new Float32Array(ANALYZE_W * ANALYZE_H);

      for (let i = 0, p = 0; i < d.length; i += 4, p++) {
        const r = d[i];
        const g = d[i + 1];
        const b = d[i + 2];
        const denom = g + r - b;
        // VARI = (G - R) / (G + R - B), regularized safely
        const vari = Math.abs(denom) < 8 ? 0 : (g - r) / denom;
        const clamped = Math.max(-0.5, Math.min(0.6, vari));
        grid[p] = clamped;

        const [cr, cg, cb] = scoreToRGB(clamped);
        od[i] = cr;
        od[i + 1] = cg;
        od[i + 2] = cb;
        od[i + 3] = 225;
      }

      outCtx.putImageData(outData, 0, 0);
      const result = { w: ANALYZE_W, h: ANALYZE_H, grid, overlayCanvas: outCanvas };
      analysisCache.set(cacheKey, result);
      return result;
    } catch (err) {
      return null;
    }
  }

  function paintOverlayTo(targetCanvas, analysis) {
    if (!targetCanvas || !analysis) return;
    targetCanvas.width = analysis.w;
    targetCanvas.height = analysis.h;
    const ctx = targetCanvas.getContext('2d');
    ctx.clearRect(0, 0, analysis.w, analysis.h);
    ctx.drawImage(analysis.overlayCanvas, 0, 0);
  }

  /* Compute normalized 0..100 canopy vigor score for a field polygon on a given analyzed capture */
  function fieldScore(analysis, field) {
    if (!analysis || !field || !field.points || field.points.length < 3) return null;
    const { w, h, grid } = analysis;
    const { pointInPolygon } = window.AcrelineStorage;

    let minX = 1, maxX = 0, minY = 1, maxY = 0;
    for (const [x, y] of field.points) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }

    const x0 = Math.max(0, Math.floor(minX * w));
    const x1 = Math.min(w - 1, Math.ceil(maxX * w));
    const y0 = Math.max(0, Math.floor(minY * h));
    const y1 = Math.min(h - 1, Math.ceil(maxY * h));

    let sum = 0;
    let count = 0;
    const step = 2;
    for (let py = y0; py <= y1; py += step) {
      const ny = (py + 0.5) / h;
      for (let px = x0; px <= x1; px += step) {
        const nx = (px + 0.5) / w;
        if (pointInPolygon([nx, ny], field.points)) {
          sum += grid[py * w + px];
          count++;
        }
      }
    }
    if (!count) return null;
    const meanVari = sum / count;
    // Map VARI [-0.14, 0.24] -> readable 0..100 canopy index
    const score = Math.round(Math.max(0, Math.min(100, ((meanVari + 0.14) / 0.36) * 100)));
    return { vari: meanVari, score };
  }

  function clearCache() {
    analysisCache.clear();
  }

  window.AcrelineVeg = {
    analyzeCapture,
    paintOverlayTo,
    fieldScore,
    clearCache
  };
})();
