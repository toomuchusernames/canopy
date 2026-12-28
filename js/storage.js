/* Offline-first IndexedDB persistence with automatic seed & JSON backup */
(function () {
  const DB_NAME = 'acreline_db';
  const DB_VER = 2;
  const STORE = 'app_state';
  const BLOB_STORE = 'media_blobs';
  const KEY = 'workspace_v3';

  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE);
        }
        if (!db.objectStoreNames.contains(BLOB_STORE)) {
          db.createObjectStore(BLOB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function putMediaBlob(id, blob) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readwrite');
      tx.objectStore(BLOB_STORE).put(blob, id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getMediaBlob(id) {
    try {
      const db = await openDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(BLOB_STORE, 'readonly');
        const req = tx.objectStore(BLOB_STORE).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  async function deleteMediaBlob(id) {
    try {
      const db = await openDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(BLOB_STORE, 'readwrite');
        tx.objectStore(BLOB_STORE).delete(id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      return false;
    }
  }

  function isVideoUrl(val) {
    if (!val || typeof val !== 'string') return false;
    return val.startsWith('data:video/') || /\.(mp4|mov|webm|m4v)(\?|$)/i.test(val);
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  async function loadState() {
    try {
      const db = await openDB();
      const val = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(KEY);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      if (val && val.farms && val.farms.length) {
        return val;
      }
    } catch (err) {
      // Fall back to localStorage below
      try {
        const raw = localStorage.getItem(KEY);
        if (raw) return JSON.parse(raw);
      } catch (_) {}
    }
    const seed = clone(window.ACRELINE_SEED);
    await saveState(seed);
    return seed;
  }

  async function saveState(state) {
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(state, KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return true;
    } catch (err) {
      try {
        localStorage.setItem(KEY, JSON.stringify(state));
      } catch (_) {}
      return false;
    }
  }

  async function resetState() {
    const seed = clone(window.ACRELINE_SEED);
    await saveState(seed);
    return seed;
  }

  function exportJSON(state) {
    const payload = JSON.stringify(state, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `canopy-backup-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* Geometry helpers for acreage & distance calculation */
  function polygonAreaNormalized(points) {
    if (!points || points.length < 3) return 0;
    let sum = 0;
    for (let i = 0; i < points.length; i++) {
      const [x1, y1] = points[i];
      const [x2, y2] = points[(i + 1) % points.length];
      sum += x1 * y2 - x2 * y1;
    }
    return Math.abs(sum) * 0.5;
  }

  function fieldAcres(field, farm) {
    if (field?.geoPoints && field.geoPoints.length >= 3) {
      return geoPolygonAcres(field.geoPoints);
    }
    if (!field || !farm || !field.points || field.points.length < 3) return 0;
    const totalSqMeters = (farm.widthMeters || 1420) * (farm.heightMeters || 799);
    const sqM = polygonAreaNormalized(field.points) * totalSqMeters;
    return sqM / 4046.8564224;
  }

  /* Spherical polygon area in acres for WGS84 [[lat, lon], ...] */
  function geoPolygonAcres(latlngs) {
    if (!latlngs || latlngs.length < 3) return 0;
    const R = 6378137;
    const rad = Math.PI / 180;
    let sum = 0;
    const n = latlngs.length;
    for (let i = 0; i < n; i++) {
      const [lat1, lon1] = latlngs[i];
      const [lat2, lon2] = latlngs[(i + 1) % n];
      sum += (lon2 - lon1) * rad * (2 + Math.sin(lat1 * rad) + Math.sin(lat2 * rad));
    }
    const sqMeters = Math.abs(sum * R * R * 0.5);
    return sqMeters / 4046.8564224;
  }

  /* Haversine distance in meters between [lat1, lon1] and [lat2, lon2] */
  function geoDistanceMeters(a, b) {
    const R = 6371000;
    const rad = Math.PI / 180;
    const dLat = (b[0] - a[0]) * rad;
    const dLon = (b[1] - a[1]) * rad;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  }

  function exportFieldsGeoJSON(fields, farm) {
    const fc = {
      type: 'FeatureCollection',
      name: farm?.name || 'Canopy Fields',
      features: (fields || []).filter((f) => f.geoPoints && f.geoPoints.length >= 3).map((f) => {
        const ring = f.geoPoints.map(([lat, lon]) => [lon, lat]);
        ring.push(ring[0]);
        return {
          type: 'Feature',
          properties: {
            id: f.id, name: f.name, kind: f.kind, crop: f.crop, variety: f.variety,
            acres: Number(geoPolygonAcres(f.geoPoints).toFixed(2)),
            status: f.status, color: f.color, notes: f.notes || ''
          },
          geometry: { type: 'Polygon', coordinates: [ring] }
        };
      })
    };
    const blob = new Blob([JSON.stringify(fc, null, 2)], { type: 'application/geo+json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(farm?.name || 'farm').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-fields.geojson`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return fc.features.length;
  }

  /* Parse GeoJSON or KML text into [{ name, geoPoints: [[lat,lon],...] }] */
  function parseBoundariesFile(text, filename) {
    const out = [];
    if (/\.kml$/i.test(filename || '') || text.trim().startsWith('<')) {
      const doc = new DOMParser().parseFromString(text, 'application/xml');
      const placemarks = Array.from(doc.querySelectorAll('Placemark'));
      placemarks.forEach((pm, idx) => {
        const name = pm.querySelector('name')?.textContent?.trim() || `Imported Parcel ${idx + 1}`;
        const coordEl = pm.querySelector('Polygon coordinates, coordinates');
        if (!coordEl) return;
        const pts = coordEl.textContent.trim().split(/\s+/).map((tok) => {
          const parts = tok.split(',').map(Number);
          if (parts.length >= 2 && isFinite(parts[0]) && isFinite(parts[1])) {
            return [parts[1], parts[0]]; // [lat, lon]
          }
          return null;
        }).filter(Boolean);
        if (pts.length >= 3) out.push({ name, geoPoints: pts });
      });
      return out;
    }

    const json = JSON.parse(text);
    const feats = json.type === 'FeatureCollection' ? (json.features || []) : (json.type === 'Feature' ? [json] : []);
    feats.forEach((ft, idx) => {
      const g = ft.geometry;
      if (!g) return;
      const ring = g.type === 'Polygon' ? g.coordinates?.[0] : (g.type === 'MultiPolygon' ? g.coordinates?.[0]?.[0] : null);
      if (!ring || ring.length < 3) return;
      const pts = ring.map(([lon, lat]) => [lat, lon]);
      if (pts.length > 3 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
      out.push({
        name: ft.properties?.name || ft.properties?.Name || `Imported Field ${idx + 1}`,
        crop: ft.properties?.crop || '',
        notes: ft.properties?.notes || '',
        geoPoints: pts
      });
    });
    return out;
  }

  function polygonCentroid(points) {
    if (!points || !points.length) return [0.5, 0.5];
    let sx = 0, sy = 0;
    points.forEach(([x, y]) => { sx += x; sy += y; });
    return [sx / points.length, sy / points.length];
  }

  function distanceMeters(p1, p2, farm) {
    const dx = (p2[0] - p1[0]) * (farm.widthMeters || 1420);
    const dy = (p2[1] - p1[1]) * (farm.heightMeters || 799);
    return Math.hypot(dx, dy);
  }

  function pointInPolygon(pt, vs) {
    const [x, y] = pt;
    let inside = false;
    for (let i = 0, j = vs.length - 1; i < vs.length; j = i++) {
      const [xi, yi] = vs[i];
      const [xj, yj] = vs[j];
      const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  window.AcrelineStorage = {
    loadState,
    saveState,
    resetState,
    putMediaBlob,
    getMediaBlob,
    deleteMediaBlob,
    isVideoUrl,
    exportJSON,
    exportFieldsGeoJSON,
    parseBoundariesFile,
    fieldAcres,
    geoPolygonAcres,
    geoDistanceMeters,
    polygonCentroid,
    distanceMeters,
    pointInPolygon
  };
})();
