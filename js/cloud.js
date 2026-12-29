/* Lightweight zero-dependency Supabase Auth, REST & Storage sync client (offline-first) */
(function () {
  const SESSION_KEY = 'acreline_cloud_session_v1';
  const CFG_KEY = 'acreline_cloud_config_v1';

  const TABLES = [
    { key: 'farms', table: 'farms', toRow: farmToRow, fromRow: rowToFarm },
    { key: 'fields', table: 'fields', toRow: fieldToRow, fromRow: rowToField },
    { key: 'captures', table: 'captures', toRow: captureToRow, fromRow: rowToCapture },
    { key: 'livestock', table: 'livestock', toRow: herdToRow, fromRow: rowToHerd },
    { key: 'livestockLogs', table: 'livestock_logs', toRow: llogToRow, fromRow: rowToLlog },
    { key: 'observations', table: 'observations', toRow: obsToRow, fromRow: rowToObs },
    { key: 'cropLogs', table: 'crop_logs', toRow: clogToRow, fromRow: rowToClog },
    { key: 'tasks', table: 'tasks', toRow: taskToRow, fromRow: rowToTask }
  ];

  function normalizeSupabaseUrl(raw) {
    let u = (raw || '').trim();
    if (!u) return '';
    // Auto-convert pasted dashboard link: https://supabase.com/dashboard/project/<ref>/...
    const dash = u.match(/supabase\.com\/dashboard\/project\/([a-z0-9]+)/i);
    if (dash) return `https://${dash[1]}.supabase.co`;
    if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
    u = u.replace(/\/(rest|auth|storage)\/v1.*$/i, '');
    return u.replace(/\/+$/, '');
  }

  function getConfig() {
    const def = window.ACRELINE_CONFIG || {};
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(CFG_KEY) || '{}'); } catch {}
    return {
      url: normalizeSupabaseUrl(saved.url || def.supabaseUrl || ''),
      anonKey: (saved.anonKey || def.supabaseAnonKey || '').trim()
    };
  }

  function saveConfig(url, anonKey) {
    const clean = { url: normalizeSupabaseUrl(url), anonKey: (anonKey || '').trim() };
    localStorage.setItem(CFG_KEY, JSON.stringify(clean));
    return clean;
  }

  function isConfigured() {
    const c = getConfig();
    return Boolean(c.url && c.anonKey);
  }

  function getSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch { return null; }
  }

  function setSession(sess) {
    if (sess) localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
    else localStorage.removeItem(SESSION_KEY);
  }

  function headers(extra = {}, useAuth = true) {
    const cfg = getConfig();
    const sess = getSession();
    const h = {
      apikey: cfg.anonKey,
      'Content-Type': 'application/json',
      ...extra
    };
    if (useAuth && sess?.access_token) {
      h.Authorization = `Bearer ${sess.access_token}`;
    } else if (!h.Authorization && cfg.anonKey && cfg.anonKey.startsWith('eyJ')) {
      h.Authorization = `Bearer ${cfg.anonKey}`;
    }
    return h;
  }

  async function apiFetch(path, opts = {}, retry = true) {
    const cfg = getConfig();
    if (!cfg.url || !cfg.anonKey) throw new Error('Supabase is not configured yet.');
    const res = await fetch(`${cfg.url}${path}`, opts);
    if (res.status === 401 && retry && getSession()?.refresh_token) {
      const ok = await refreshSession();
      if (ok) {
        const fresh = getSession();
        const nextHeaders = { ...(opts.headers || {}) };
        if (fresh?.access_token) nextHeaders.Authorization = `Bearer ${fresh.access_token}`;
        return fetch(`${cfg.url}${path}`, { ...opts, headers: nextHeaders });
      }
    }
    return res;
  }

  async function signUp(email, password) {
    const res = await fetch(`${getConfig().url}/auth/v1/signup`, {
      method: 'POST',
      headers: headers({}, false),
      body: JSON.stringify({ email, password })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.msg || data.error_description || data.message || 'Sign up failed');
    if (data.access_token) setSession(data);
    return data;
  }

  async function signIn(email, password) {
    const res = await fetch(`${getConfig().url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: headers({}, false),
      body: JSON.stringify({ email, password })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error_description || data.msg || 'Sign in failed');
    setSession(data);
    return data;
  }

  async function refreshSession() {
    const sess = getSession();
    if (!sess?.refresh_token) return false;
    try {
      const res = await fetch(`${getConfig().url}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: headers({}, false),
        body: JSON.stringify({ refresh_token: sess.refresh_token })
      });
      if (!res.ok) {
        if (res.status === 400 || res.status === 401 || res.status === 403) setSession(null);
        return false;
      }
      const data = await res.json();
      setSession(data);
      return true;
    } catch {
      return false;
    }
  }

  async function signOut() {
    const sess = getSession();
    if (sess?.access_token && isConfigured()) {
      try {
        await fetch(`${getConfig().url}/auth/v1/logout`, {
          method: 'POST',
          headers: headers({}, true)
        });
      } catch {}
    }
    setSession(null);
  }

  function dataUrlToBlob(dataUrl) {
    const [meta, b64] = dataUrl.split(',');
    const mime = (meta.match(/:(.*?);/) || [])[1] || 'image/jpeg';
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }

  function inferMediaType(path) {
    if (!path) return 'image';
    return /\.(mp4|mov|webm|m4v)(\?|$)/i.test(path) ? 'video' : 'image';
  }

  async function uploadMediaBlob(path, blob, fallbackType = 'image/jpeg', retry = true) {
    const cfg = getConfig();
    const res = await fetch(`${cfg.url}/storage/v1/object/drone-imagery/${path}`, {
      method: 'POST',
      headers: {
        apikey: cfg.anonKey,
        Authorization: `Bearer ${getSession()?.access_token || ''}`,
        'Content-Type': blob.type || fallbackType,
        'x-upsert': 'true'
      },
      body: blob
    });
    if (res.status === 401 && retry && getSession()?.refresh_token) {
      const ok = await refreshSession();
      if (ok) return uploadMediaBlob(path, blob, fallbackType, false);
    }
    if (!res.ok) throw new Error(`Upload failed (${res.status})`);
    return path;
  }

  async function uploadCaptureImage(capture, userId) {
    if (!capture.src || !capture.src.startsWith('data:image/')) return capture.storagePath || null;
    const path = `${userId}/${capture.farmId}/${capture.id}.jpg`;
    const blob = dataUrlToBlob(capture.src);
    await uploadMediaBlob(path, blob, 'image/jpeg');
    capture.storagePath = path;
    return path;
  }

  async function signedCaptureUrl(storagePath, expiresIn = 604800) {
    if (!storagePath) return null;
    const res = await apiFetch(`/storage/v1/object/sign/drone-imagery/${storagePath}`, {
      method: 'POST',
      headers: headers({}, true),
      body: JSON.stringify({ expiresIn })
    });
    if (!res.ok) return null;
    const data = await res.json();
    const rel = data.signedURL || data.signedUrl;
    return rel ? `${getConfig().url}/storage/v1${rel.startsWith('/') ? '' : '/'}${rel}` : null;
  }

  /* Row mappers (camelCase <-> snake_case) */
  function ts(v) { return v || new Date().toISOString(); }
  function farmToRow(f, uid) {
    return {
      id: f.id, user_id: uid, name: f.name, location: f.location || '', coords: f.coords || '',
      center_lat: f.centerLat ?? null, center_lon: f.centerLon ?? null, zoom: f.zoom || 16,
      map_type: f.mapType || 'image', total_acres: f.totalAcres || 0,
      width_meters: f.widthMeters || 1420, height_meters: f.heightMeters || 799,
      image_width: f.imageWidth || 1344, image_height: f.imageHeight || 756,
      notes: f.notes || '', is_demo: Boolean(f.isDemo), deleted: Boolean(f.deleted), updated_at: ts(f.updatedAt)
    };
  }
  function rowToFarm(r) {
    return {
      id: r.id, name: r.name, location: r.location || '', coords: r.coords || '',
      centerLat: r.center_lat, centerLon: r.center_lon, zoom: r.zoom || 16,
      mapType: r.map_type || (r.center_lat != null ? 'satellite' : 'image'),
      totalAcres: r.total_acres || 0, widthMeters: r.width_meters || 1420, heightMeters: r.height_meters || 799,
      imageWidth: r.image_width || 1344, imageHeight: r.image_height || 756,
      notes: r.notes || '', isDemo: Boolean(r.is_demo), updatedAt: r.updated_at
    };
  }
  function captureToRow(c, uid) {
    return {
      id: c.id, user_id: uid, farm_id: c.farmId, date: c.date, label: c.label || '', short_date: c.shortDate || '',
      source: c.source || '', altitude_ft: c.altitudeFt ?? null, gsd_cm: c.gsdCm ?? null,
      rainfall_in: c.rainfallIn ?? null, temp_f: c.tempF ?? null, storage_path: c.storagePath || null,
      lat: c.lat ?? null, lon: c.lon ?? null, bounds: c.bounds || null,
      offset_x: c.offsetX || 0, offset_y: c.offsetY || 0, scale: c.scale || 1, rotation: c.rotation || 0,
      notes: c.notes || '', deleted: Boolean(c.deleted), updated_at: ts(c.updatedAt)
    };
  }
  function rowToCapture(r) {
    return {
      id: r.id, farmId: r.farm_id, date: r.date, label: r.label, shortDate: r.short_date,
      source: r.source, altitudeFt: r.altitude_ft, gsdCm: r.gsd_cm, rainfallIn: r.rainfall_in, tempF: r.temp_f,
      storagePath: r.storage_path, mediaType: inferMediaType(r.storage_path),
      lat: r.lat, lon: r.lon, bounds: r.bounds,
      offsetX: r.offset_x || 0, offsetY: r.offset_y || 0, scale: r.scale || 1, rotation: r.rotation || 0,
      notes: r.notes || '', updatedAt: r.updated_at
    };
  }
  function fieldToRow(f, uid) {
    return {
      id: f.id, user_id: uid, farm_id: f.farmId, name: f.name, kind: f.kind || 'crop', crop: f.crop || '',
      variety: f.variety || '', stage: f.stage || '', status: f.status || 'healthy', color: f.color || '#4F9E65',
      soil: f.soil || '', irrigation: f.irrigation || '', planted_date: f.plantedDate || '',
      expected_yield: f.expectedYield || '', notes: f.notes || '', points: f.points || [],
      geo_points: f.geoPoints || [], deleted: Boolean(f.deleted), updated_at: ts(f.updatedAt)
    };
  }
  function rowToField(r) {
    return {
      id: r.id, farmId: r.farm_id, name: r.name, kind: r.kind, crop: r.crop, variety: r.variety,
      stage: r.stage, status: r.status, color: r.color, soil: r.soil, irrigation: r.irrigation,
      plantedDate: r.planted_date, expectedYield: r.expected_yield, notes: r.notes,
      points: r.points || [], geoPoints: r.geo_points || [], updatedAt: r.updated_at
    };
  }
  function herdToRow(h, uid) {
    return {
      id: h.id, user_id: uid, farm_id: h.farmId, name: h.name, species: h.species, breed: h.breed || '',
      head_count: h.headCount || 1, paddock_id: h.paddockId || null, status: h.status || 'healthy',
      avg_weight_lb: h.avgWeightLb ?? null, last_moved: h.lastMoved || '', next_move: h.nextMove || '',
      water_status: h.waterStatus || '', x: h.x ?? null, y: h.y ?? null, lat: h.lat ?? null, lon: h.lon ?? null,
      notes: h.notes || '', deleted: Boolean(h.deleted), updated_at: ts(h.updatedAt)
    };
  }
  function rowToHerd(r) {
    return {
      id: r.id, farmId: r.farm_id, name: r.name, species: r.species, breed: r.breed,
      headCount: r.head_count, paddockId: r.paddock_id, status: r.status, avgWeightLb: r.avg_weight_lb,
      lastMoved: r.last_moved, nextMove: r.next_move, waterStatus: r.water_status,
      x: r.x, y: r.y, lat: r.lat, lon: r.lon, notes: r.notes || '', updatedAt: r.updated_at
    };
  }
  function llogToRow(l, uid) {
    return { id: l.id, user_id: uid, farm_id: l.farmId, herd_id: l.herdId, date: l.date, type: l.type, summary: l.summary, detail: l.detail || '', deleted: Boolean(l.deleted), updated_at: ts(l.updatedAt) };
  }
  function rowToLlog(r) {
    return { id: r.id, farmId: r.farm_id, herdId: r.herd_id, date: r.date, type: r.type, summary: r.summary, detail: r.detail || '', updatedAt: r.updated_at };
  }
  const PHOTO_TAG_ALL_RE = /\[\[photo:([^\]]+)\]\]/g;
  const PHOTO_TAG_STRIP_RE = /(?:\n?\s*\[\[photo:[^\]]+\]\])+/g;

  function obsToRow(o, uid) {
    let notes = (o.notes || '').replace(PHOTO_TAG_STRIP_RE, '').trim();
    const paths = [];
    if (Array.isArray(o.media) && o.media.length) {
      for (const m of o.media) {
        if (m && m.path && !paths.includes(m.path)) paths.push(m.path);
      }
    } else if (o.photoPath) {
      paths.push(o.photoPath);
    }
    if (paths.length) {
      notes = `${notes}${notes ? '\n' : ''}${paths.map((p) => `[[photo:${p}]]`).join('\n')}`;
    }
    return {
      id: o.id, user_id: uid, farm_id: o.farmId, capture_id: o.captureId || null, field_id: o.fieldId || null,
      title: o.title, category: o.category, severity: o.severity, status: o.status, date: o.date,
      x: o.x ?? null, y: o.y ?? null, lat: o.lat ?? null, lon: o.lon ?? null, notes,
      deleted: Boolean(o.deleted), updated_at: ts(o.updatedAt)
    };
  }
  function rowToObs(r) {
    const raw = r.notes || '';
    const paths = [];
    let match;
    PHOTO_TAG_ALL_RE.lastIndex = 0;
    while ((match = PHOTO_TAG_ALL_RE.exec(raw)) !== null) {
      const p = match[1].trim();
      if (p && !paths.includes(p)) paths.push(p);
    }
    const media = paths.map((p, idx) => ({
      id: `m-${idx}`,
      path: p,
      mediaType: inferMediaType(p)
    }));
    const photoPath = paths[0] || null;
    return {
      id: r.id, farmId: r.farm_id, captureId: r.capture_id, fieldId: r.field_id,
      title: r.title, category: r.category, severity: r.severity, status: r.status, date: r.date,
      x: r.x, y: r.y, lat: r.lat, lon: r.lon,
      notes: raw.replace(PHOTO_TAG_STRIP_RE, '').trim(),
      media,
      photoPath,
      photoMediaType: inferMediaType(photoPath),
      updatedAt: r.updated_at
    };
  }
  function clogToRow(l, uid) {
    return { id: l.id, user_id: uid, farm_id: l.farmId, field_id: l.fieldId || null, date: l.date, activity: l.activity, input: l.input || '', qty: l.qty || '', notes: l.notes || '', deleted: Boolean(l.deleted), updated_at: ts(l.updatedAt) };
  }
  function rowToClog(r) {
    return { id: r.id, farmId: r.farm_id, fieldId: r.field_id, date: r.date, activity: r.activity, input: r.input || '', qty: r.qty || '', notes: r.notes || '', updatedAt: r.updated_at };
  }
  function taskToRow(t, uid) {
    return { id: t.id, user_id: uid, farm_id: t.farmId, field_id: t.fieldId || null, title: t.title, category: t.category || '', due: t.due || '', priority: t.priority || 'medium', done: Boolean(t.done), notes: t.notes || '', deleted: Boolean(t.deleted), updated_at: ts(t.updatedAt) };
  }
  function rowToTask(r) {
    return { id: r.id, farmId: r.farm_id, fieldId: r.field_id, title: r.title, category: r.category, due: r.due, priority: r.priority, done: Boolean(r.done), notes: r.notes || '', updatedAt: r.updated_at };
  }

  async function fetchMyProfile() {
    const sess = getSession();
    if (!sess?.user?.id || !isConfigured()) return null;
    try {
      const res = await apiFetch(`/rest/v1/profiles?user_id=eq.${encodeURIComponent(sess.user.id)}&select=*&limit=1`, {
        method: 'GET',
        headers: headers({}, true)
      });
      if (!res.ok) {
        const msg = await res.text().catch(() => String(res.status));
        window.__canopyProfileError = `HTTP ${res.status}: ${msg.slice(0, 140)}`;
        return null;
      }
      window.__canopyProfileError = null;
      const rows = await res.json();
      if (!rows?.length) {
        window.__canopyProfileError = 'No row found in profiles table for your user yet.';
        return null;
      }
      return rows[0];
    } catch (e) {
      window.__canopyProfileError = e.message || 'Network error reading profile';
      return null;
    }
  }

  async function fetchClients() {
    const sess = getSession();
    if (!sess?.user?.id || !isConfigured()) return [];
    try {
      const res = await apiFetch('/rest/v1/profiles?select=user_id,email,full_name,role,created_at&order=email.asc', {
        method: 'GET',
        headers: headers({}, true)
      });
      if (!res.ok) return [];
      return await res.json();
    } catch {
      return [];
    }
  }

  async function fetchMyMemberships() {
    const sess = getSession();
    if (!sess?.user?.id || !isConfigured()) return [];
    try {
      const res = await apiFetch('/rest/v1/farm_members?select=*', {
        method: 'GET',
        headers: headers({}, true)
      });
      if (!res.ok) return [];
      return await res.json();
    } catch {
      return [];
    }
  }

  /* Full bidirectional offline-first sync (excludes built-in demo farm; preserves client ownerUserId in Photographer & co-edit modes) */
  async function syncAll(localState) {
    const sess = getSession();
    if (!sess?.user?.id) throw new Error('Sign in required to sync.');
    const uid = sess.user.id;
    const myEmail = (sess.user.email || '').toLowerCase();
    const demoFarmIds = new Set((localState.farms || []).filter((f) => f.isDemo).map((f) => f.id));

    // Fetch memberships so viewer-only shared farms never attempt forbidden writes
    const memberships = await fetchMyMemberships();
    const roleByFarmKey = new Map();
    for (const m of memberships) {
      const isMe = (m.member_user_id && m.member_user_id === uid) || (m.member_email && m.member_email.toLowerCase() === myEmail);
      if (isMe) roleByFarmKey.set(`${m.owner_user_id}|${m.farm_id}`, m.role);
    }

    const farmOwnerById = new Map();
    const viewerFarmIds = new Set();
    for (const f of (localState.farms || [])) {
      if (f.isDemo) continue;
      const ownerId = f.ownerUserId || uid;
      farmOwnerById.set(f.id, ownerId);
      if (ownerId !== uid) {
        const memRole = roleByFarmKey.get(`${ownerId}|${f.id}`);
        if (memRole) f.shareRole = memRole;
        if (memRole === 'viewer') viewerFarmIds.add(f.id);
      } else {
        f.shareRole = 'owner';
      }
    }

    // 1. Upload any new local drone photos or videos into the farm OWNER's private folder
    for (const c of (localState.captures || [])) {
      if (demoFarmIds.has(c.farmId) || viewerFarmIds.has(c.farmId)) continue;
      if (c.deleted || c.storagePath) continue;
      const ownerId = c.ownerUserId || farmOwnerById.get(c.farmId) || uid;
      if (c.mediaType === 'video' || window.AcrelineStorage?.isVideoUrl?.(c.src)) {
        const blob = await window.AcrelineStorage?.getMediaBlob?.(c.id);
        if (blob) {
          c.ownerUserId = ownerId;
          const ext = c.fileExt || (blob.type?.includes('quicktime') ? 'mov' : blob.type?.includes('webm') ? 'webm' : 'mp4');
          const path = `${ownerId}/${c.farmId}/${c.id}.${ext}`;
          try {
            await uploadMediaBlob(path, blob, blob.type || 'video/mp4');
            c.storagePath = path;
            c.mediaType = 'video';
          } catch (e) { console.warn('Video sync skipped:', e); }
        }
      } else if (c.src && c.src.startsWith('data:image/')) {
        c.ownerUserId = ownerId;
        try { await uploadCaptureImage(c, ownerId); } catch (e) { console.warn('Photo sync skipped:', e); }
      }
    }

    // 1b. Upload any new ground-level observation pin photos or videos (supports multiple per pin) into the farm OWNER's private folder
    for (const o of (localState.observations || [])) {
      if (demoFarmIds.has(o.farmId) || viewerFarmIds.has(o.farmId)) continue;
      if (o.deleted) continue;
      if (!Array.isArray(o.media)) {
        if (o.photoSrc || o.photoPath || o.photoThumb) {
          o.media = [{
            id: o.id,
            blobKey: o.id,
            src: o.photoSrc || null,
            thumb: o.photoThumb || null,
            path: o.photoPath || null,
            mediaType: o.photoMediaType || inferMediaType(o.photoPath),
            ext: o.photoExt || null,
            durationSec: o.photoDurationSec ?? null
          }];
        } else {
          o.media = [];
        }
      }
      const ownerId = o.ownerUserId || farmOwnerById.get(o.farmId) || uid;
      for (let i = 0; i < o.media.length; i++) {
        const m = o.media[i];
        if (!m || m.path) continue;
        const itemId = m.id || `m${i}`;
        if (m.mediaType === 'video') {
          const blob = (await window.AcrelineStorage?.getMediaBlob?.(m.blobKey || itemId))
            || (await window.AcrelineStorage?.getMediaBlob?.(o.id));
          if (blob) {
            o.ownerUserId = ownerId;
            const ext = m.ext || (blob.type?.includes('quicktime') ? 'mov' : blob.type?.includes('webm') ? 'webm' : 'mp4');
            const path = itemId === o.id
              ? `${ownerId}/${o.farmId}/obs/${o.id}.${ext}`
              : `${ownerId}/${o.farmId}/obs/${o.id}_${itemId}.${ext}`;
            try {
              await uploadMediaBlob(path, blob, blob.type || 'video/mp4');
              m.path = path;
              m.mediaType = 'video';
            } catch (e) { console.warn('Pin video sync skipped:', e); }
          }
        } else if (m.src && m.src.startsWith('data:image/')) {
          o.ownerUserId = ownerId;
          const path = itemId === o.id
            ? `${ownerId}/${o.farmId}/obs/${o.id}.jpg`
            : `${ownerId}/${o.farmId}/obs/${o.id}_${itemId}.jpg`;
          try {
            const blob = dataUrlToBlob(m.src);
            await uploadMediaBlob(path, blob, 'image/jpeg');
            m.path = path;
            m.mediaType = 'image';
          } catch (e) { console.warn('Pin photo sync skipped:', e); }
        }
      }
      const first = o.media[0] || null;
      o.photoPath = o.media.find((x) => x.path)?.path || null;
      if (first) {
        o.photoMediaType = first.mediaType || inferMediaType(first.path);
      }
    }

    // 2. Pull remote first, then push ONLY newer/missing local records (prevents stale devices from overwriting newer cloud edits)
    for (const def of TABLES) {
      const pullRes = await apiFetch(`/rest/v1/${def.table}?select=*`, {
        method: 'GET',
        headers: headers({}, true)
      });
      if (!pullRes.ok) {
        const msg = await pullRes.text().catch(() => '');
        if (pullRes.status === 404) {
          throw new Error(`Error 404: Table "${def.table}" was not found in Supabase.`);
        }
        throw new Error(`Sync pull failed for ${def.table} (${pullRes.status}): ${msg}`);
      }
      const remoteRows = await pullRes.json();

      // Index newest remote row by id (handles any legacy duplicate user_id rows cleanly)
      const remoteById = new Map();
      for (const r of remoteRows) {
        const prev = remoteById.get(r.id);
        const rTs = r.updated_at ? Date.parse(r.updated_at) : 0;
        const prevTs = prev?.updated_at ? Date.parse(prev.updated_at) : -1;
        if (!prev || rTs >= prevTs) remoteById.set(r.id, r);
      }

      const localItems = (localState[def.key] || []).filter((it) => {
        if (def.key === 'farms') return !it.isDemo && !viewerFarmIds.has(it.id);
        return !demoFarmIds.has(it.farmId) && !viewerFarmIds.has(it.farmId);
      });

      const toPush = [];
      for (const it of localItems) {
        const rem = remoteById.get(it.id);
        if (rem) {
          const remTs = rem.updated_at ? Date.parse(rem.updated_at) : 0;
          const locTs = it.updatedAt ? Date.parse(it.updatedAt) : 0;
          const hasNewCaptureMedia = def.key === 'captures' && it.storagePath && !rem.storage_path;
          const localMediaCount = def.key === 'observations' ? (it.media || []).filter((m) => m?.path).length : 0;
          const remoteMediaCount = def.key === 'observations' ? ((rem.notes || '').match(/\[\[photo:/g) || []).length : 0;
          const hasNewObsMedia = def.key === 'observations' && localMediaCount > remoteMediaCount;
          if (rem.deleted && locTs <= remTs) continue;
          if (!hasNewCaptureMedia && !hasNewObsMedia && locTs <= remTs) continue;
        } else if (it.deleted) {
          continue;
        }
        const ownerId = it.ownerUserId || rem?.user_id || farmOwnerById.get(it.farmId) || uid;
        it.ownerUserId = ownerId;
        toPush.push(def.toRow(it, ownerId));
      }

      const pushedIds = new Set(toPush.map((row) => row.id));
      if (toPush.length) {
        const res = await apiFetch(`/rest/v1/${def.table}?on_conflict=user_id,id`, {
          method: 'POST',
          headers: headers({ Prefer: 'resolution=merge-duplicates,return=minimal' }, true),
          body: JSON.stringify(toPush)
        });
        if (!res.ok) {
          const msg = await res.text().catch(() => '');
          if (res.status === 404) {
            throw new Error(`Error 404: Table "${def.table}" was not found in Supabase. Open Supabase → SQL Editor and run schema.sql.`);
          }
          throw new Error(`Sync push failed for ${def.table}: ${msg || res.status}`);
        }
      }

      // Merge into localState keeping demo items intact
      const byId = new Map((localState[def.key] || []).map((x) => [x.id, x]));
      for (const r of remoteRows) {
        if (r.deleted) {
          if (!pushedIds.has(r.id)) byId.delete(r.id);
          continue;
        }
        const incoming = def.fromRow(r);
        incoming.ownerUserId = r.user_id;
        const existing = byId.get(incoming.id);
        if (def.key === 'farms') {
          farmOwnerById.set(incoming.id, r.user_id);
          const memRole = roleByFarmKey.get(`${r.user_id}|${incoming.id}`);
          incoming.shareRole = r.user_id === uid ? 'owner' : (memRole || existing?.shareRole || null);
        }
        const signObsMedia = async (obsObj) => {
          if (!obsObj) return;
          if (!Array.isArray(obsObj.media)) obsObj.media = [];
          for (const m of obsObj.media) {
            if (m && m.path && !m.src) {
              const url = await signedCaptureUrl(m.path);
              if (url) m.src = url;
            }
          }
          if (!obsObj.media.length && obsObj.photoPath && !obsObj.photoSrc) {
            const url = await signedCaptureUrl(obsObj.photoPath);
            if (url) {
              obsObj.photoSrc = url;
              obsObj.media.push({ id: 'm-0', path: obsObj.photoPath, src: url, mediaType: inferMediaType(obsObj.photoPath) });
            }
          }
          if (obsObj.media[0]) {
            obsObj.photoPath = obsObj.media[0].path || obsObj.photoPath || null;
            obsObj.photoSrc = obsObj.media[0].src || obsObj.photoSrc || null;
            obsObj.photoMediaType = obsObj.media[0].mediaType || inferMediaType(obsObj.photoPath);
          }
        };
        if (!existing) {
          if (def.key === 'captures' && incoming.storagePath) {
            const url = await signedCaptureUrl(incoming.storagePath);
            if (url) {
              incoming.src = url;
              if (incoming.mediaType !== 'video') incoming.thumb = url;
            }
          }
          if (def.key === 'observations') {
            await signObsMedia(incoming);
          }
          byId.set(incoming.id, incoming);
        } else {
          existing.ownerUserId = existing.ownerUserId || r.user_id;
          const locTs = existing.updatedAt ? Date.parse(existing.updatedAt) : 0;
          const remTs = incoming.updatedAt ? Date.parse(incoming.updatedAt) : 0;
          if (remTs > locTs) {
            if (def.key === 'captures') {
              if (existing.src && !incoming.src) incoming.src = existing.src;
              if (existing.thumb && !incoming.thumb) incoming.thumb = existing.thumb;
              if (existing.fileExt && !incoming.fileExt) incoming.fileExt = existing.fileExt;
              if (existing.durationSec != null && incoming.durationSec == null) incoming.durationSec = existing.durationSec;
              if (incoming.storagePath && !incoming.src) {
                const url = await signedCaptureUrl(incoming.storagePath);
                if (url) {
                  incoming.src = url;
                  if (incoming.mediaType !== 'video' && !incoming.thumb) incoming.thumb = url;
                }
              }
            }
            if (def.key === 'observations') {
              // Merge local thumbnails / object URLs by path when present
              const prevByPath = new Map();
              for (const pm of (existing.media || [])) {
                if (pm && pm.path) prevByPath.set(pm.path, pm);
              }
              for (const nm of (incoming.media || [])) {
                const prev = nm.path ? prevByPath.get(nm.path) : null;
                if (prev) {
                  if (prev.src && !nm.src) nm.src = prev.src;
                  if (prev.thumb && !nm.thumb) nm.thumb = prev.thumb;
                  if (prev.ext && !nm.ext) nm.ext = prev.ext;
                  if (prev.durationSec != null && nm.durationSec == null) nm.durationSec = prev.durationSec;
                  if (prev.blobKey && !nm.blobKey) nm.blobKey = prev.blobKey;
                }
              }
              await signObsMedia(incoming);
            }
            byId.set(incoming.id, incoming);
          } else if (def.key === 'captures' && incoming.storagePath && !existing.src) {
            const url = await signedCaptureUrl(incoming.storagePath);
            if (url) {
              existing.storagePath = incoming.storagePath;
              existing.src = url;
              if (incoming.mediaType === 'video') existing.mediaType = 'video';
              else if (!existing.thumb) existing.thumb = url;
            }
          } else if (def.key === 'observations') {
            if ((!existing.media || !existing.media.length) && incoming.media?.length) {
              existing.media = incoming.media;
            }
            await signObsMedia(existing);
          }
        }
      }
      localState[def.key] = Array.from(byId.values());
    }

    return { syncedAt: new Date().toISOString(), userEmail: sess.user.email };
  }

  async function deleteRecord(table, id) {
    const sess = getSession();
    if (!sess?.user?.id || !isConfigured() || !id) return false;
    const res = await apiFetch(`/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: headers({ Prefer: 'return=minimal' }, true),
      body: JSON.stringify({ deleted: true, updated_at: new Date().toISOString() })
    });
    if (!res.ok) {
      const msg = await res.text().catch(() => '');
      throw new Error(`Cloud delete failed (${res.status}): ${msg.slice(0, 120)}`);
    }
    return true;
  }

  /* ==================== FARM SHARING & READ-ONLY LINKS ==================== */
  function generateShareToken() {
    const bytes = new Uint8Array(18);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function sharingTableError(status, msg) {
    if (status === 404 || /farm_members|farm_share_links|get_shared_farm/i.test(msg)) {
      return new Error('Sharing tables are not set up yet. Copy & run sharing_schema.sql in Supabase SQL Editor first.');
    }
    return new Error(`Sharing error (${status}): ${msg.slice(0, 140)}`);
  }

  async function fetchFarmMembers(farmId, ownerUserId) {
    const res = await apiFetch(
      `/rest/v1/farm_members?farm_id=eq.${encodeURIComponent(farmId)}&owner_user_id=eq.${encodeURIComponent(ownerUserId)}&select=*&order=created_at.asc`,
      { method: 'GET', headers: headers({}, true) }
    );
    if (!res.ok) throw sharingTableError(res.status, await res.text().catch(() => ''));
    return await res.json();
  }

  async function inviteFarmMember(farmId, ownerUserId, email, role = 'editor') {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) throw new Error('Enter a valid email address.');
    const res = await apiFetch('/rest/v1/farm_members?on_conflict=farm_id,owner_user_id,member_email', {
      method: 'POST',
      headers: headers({ Prefer: 'resolution=merge-duplicates,return=representation' }, true),
      body: JSON.stringify([{
        farm_id: farmId,
        owner_user_id: ownerUserId,
        member_email: cleanEmail,
        role: role === 'viewer' ? 'viewer' : 'editor'
      }])
    });
    if (!res.ok) throw sharingTableError(res.status, await res.text().catch(() => ''));
    const rows = await res.json();
    return rows[0] || null;
  }

  async function updateFarmMemberRole(memberId, role) {
    const res = await apiFetch(`/rest/v1/farm_members?id=eq.${encodeURIComponent(memberId)}`, {
      method: 'PATCH',
      headers: headers({ Prefer: 'return=minimal' }, true),
      body: JSON.stringify({ role: role === 'viewer' ? 'viewer' : 'editor' })
    });
    if (!res.ok) throw sharingTableError(res.status, await res.text().catch(() => ''));
    return true;
  }

  async function removeFarmMember(memberId) {
    const res = await apiFetch(`/rest/v1/farm_members?id=eq.${encodeURIComponent(memberId)}`, {
      method: 'DELETE',
      headers: headers({ Prefer: 'return=minimal' }, true)
    });
    if (!res.ok) throw sharingTableError(res.status, await res.text().catch(() => ''));
    return true;
  }

  async function buildShareMediaMap(localState, farmId) {
    const map = {};
    const THIRTY_DAYS = 2592000;
    const paths = new Set();
    for (const c of (localState?.captures || [])) {
      if (c.farmId === farmId && !c.deleted && c.storagePath) paths.add(c.storagePath);
    }
    for (const o of (localState?.observations || [])) {
      if (o.farmId === farmId && !o.deleted) {
        if (Array.isArray(o.media)) {
          for (const m of o.media) { if (m?.path) paths.add(m.path); }
        }
        if (o.photoPath) paths.add(o.photoPath);
      }
    }
    for (const p of paths) {
      const url = await signedCaptureUrl(p, THIRTY_DAYS);
      if (url) map[p] = url;
    }
    return map;
  }

  async function fetchShareLinks(farmId, ownerUserId) {
    const res = await apiFetch(
      `/rest/v1/farm_share_links?farm_id=eq.${encodeURIComponent(farmId)}&owner_user_id=eq.${encodeURIComponent(ownerUserId)}&active=eq.true&select=*&order=created_at.desc`,
      { method: 'GET', headers: headers({}, true) }
    );
    if (!res.ok) throw sharingTableError(res.status, await res.text().catch(() => ''));
    return await res.json();
  }

  async function createShareLink(localState, farmId, ownerUserId, label = 'Read-only view link') {
    const token = generateShareToken();
    const mediaUrls = await buildShareMediaMap(localState, farmId);
    const res = await apiFetch('/rest/v1/farm_share_links', {
      method: 'POST',
      headers: headers({ Prefer: 'return=representation' }, true),
      body: JSON.stringify([{
        token,
        farm_id: farmId,
        owner_user_id: ownerUserId,
        label,
        active: true,
        media_urls: mediaUrls
      }])
    });
    if (!res.ok) throw sharingTableError(res.status, await res.text().catch(() => ''));
    const rows = await res.json();
    return rows[0] || null;
  }

  async function refreshShareLinkMedia(linkId, localState, farmId) {
    const mediaUrls = await buildShareMediaMap(localState, farmId);
    const res = await apiFetch(`/rest/v1/farm_share_links?id=eq.${encodeURIComponent(linkId)}`, {
      method: 'PATCH',
      headers: headers({ Prefer: 'return=minimal' }, true),
      body: JSON.stringify({ media_urls: mediaUrls, updated_at: new Date().toISOString() })
    });
    if (!res.ok) throw sharingTableError(res.status, await res.text().catch(() => ''));
    return true;
  }

  async function revokeShareLink(linkId) {
    const res = await apiFetch(`/rest/v1/farm_share_links?id=eq.${encodeURIComponent(linkId)}`, {
      method: 'PATCH',
      headers: headers({ Prefer: 'return=minimal' }, true),
      body: JSON.stringify({ active: false, updated_at: new Date().toISOString() })
    });
    if (!res.ok) throw sharingTableError(res.status, await res.text().catch(() => ''));
    return true;
  }

  async function fetchSharedFarm(token) {
    if (!isConfigured()) throw new Error('Canopy cloud is not configured.');
    const res = await fetch(`${getConfig().url}/rest/v1/rpc/get_shared_farm`, {
      method: 'POST',
      headers: headers({}, false),
      body: JSON.stringify({ p_token: token })
    });
    if (!res.ok) throw sharingTableError(res.status, await res.text().catch(() => ''));
    const data = await res.json();
    if (!data || !data.farm) return null;
    const mediaUrls = data.mediaUrls || {};
    const farm = rowToFarm(data.farm);
    farm.shareRole = 'viewer';
    farm.ownerUserId = data.farm.user_id;
    const captures = (data.captures || []).map((r) => {
      const c = rowToCapture(r);
      if (c.storagePath && mediaUrls[c.storagePath]) {
        c.src = mediaUrls[c.storagePath];
        if (c.mediaType !== 'video') c.thumb = c.src;
      }
      return c;
    });
    const observations = (data.observations || []).map((r) => {
      const o = rowToObs(r);
      if (Array.isArray(o.media)) {
        for (const m of o.media) {
          if (m?.path && mediaUrls[m.path]) m.src = mediaUrls[m.path];
        }
        if (o.media[0]) {
          o.photoSrc = o.media[0].src || null;
          o.photoPath = o.media[0].path || null;
          o.photoMediaType = o.media[0].mediaType || inferMediaType(o.photoPath);
        }
      } else if (o.photoPath && mediaUrls[o.photoPath]) {
        o.photoSrc = mediaUrls[o.photoPath];
      }
      return o;
    });
    return {
      activeFarmId: farm.id,
      farms: [farm],
      captures,
      fields: (data.fields || []).map(rowToField),
      livestock: (data.livestock || []).map(rowToHerd),
      livestockLogs: (data.livestockLogs || []).map(rowToLlog),
      observations,
      cropLogs: (data.cropLogs || []).map(rowToClog),
      tasks: (data.tasks || []).map(rowToTask),
      shareLabel: data.label || 'Shared View'
    };
  }

  window.AcrelineCloud = {
    getConfig,
    saveConfig,
    isConfigured,
    getSession,
    signUp,
    signIn,
    signOut,
    fetchMyProfile,
    fetchClients,
    fetchMyMemberships,
    fetchFarmMembers,
    inviteFarmMember,
    updateFarmMemberRole,
    removeFarmMember,
    fetchShareLinks,
    createShareLink,
    refreshShareLinkMedia,
    revokeShareLink,
    fetchSharedFarm,
    syncAll,
    deleteRecord,
    signedCaptureUrl
  };
})();
