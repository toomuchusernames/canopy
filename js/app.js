/* Main Acreline application controller */
(function () {
  const { loadState, saveState, resetState, exportJSON, fieldAcres, distanceMeters } = window.AcrelineStorage;

  const state = {
    data: null,
    view: 'map',
    itab: 'field', // field | flight | notes
    primaryCaptureId: 'cap-2026-04',
    compareCaptureId: 'cap-2026-08',
    selectedFieldId: 'fld-pivot',
    selectedObsId: null,
    selectedHerdId: null,
    notesFilter: 'all',
    playing: false,
    playTimer: null,
    deferredInstallPrompt: null,
    sharedLinkMode: false,
    sharedLinkToken: null,
    fieldScoreCache: new Map() // `${capId}|${fieldId}` -> { vari, score }
  };

  let map = null;
  let geoMap = null;
  let syncTimer = null;

  function isGeoMode() {
    return activeFarm()?.mapType === 'satellite';
  }

  function getFarmBasemap(farmId) {
    if (!farmId) return 'satellite';
    try {
      const mapPrefs = JSON.parse(localStorage.getItem('canopy_basemaps') || '{}');
      const v = mapPrefs[farmId];
      return (v === 'clarity' || v === 'usgs' || v === 'osm') ? v : 'satellite';
    } catch { return 'satellite'; }
  }

  function saveFarmBasemap(farmId, mode) {
    if (!farmId) return;
    try {
      const mapPrefs = JSON.parse(localStorage.getItem('canopy_basemaps') || '{}');
      mapPrefs[farmId] = mode;
      localStorage.setItem('canopy_basemaps', JSON.stringify(mapPrefs));
    } catch { /* ignore quota/private mode errors */ }
  }

  function syncBasemapButtons(mode) {
    document.querySelectorAll('[data-basemap]').forEach((x) => {
      x.classList.toggle('active', x.dataset.basemap === mode);
    });
  }

  function isCurrentFarmReadOnly() {
    if (state.sharedLinkMode) return true;
    const farm = activeFarm();
    if (!farm || farm.isDemo) return false;
    if (isPhotographer()) return false;
    return farm.shareRole === 'viewer';
  }

  function applyReadOnlyUI() {
    const ro = isCurrentFarmReadOnly();
    document.body.classList.toggle('is-readonly', ro);
    document.body.classList.toggle('is-share-link', Boolean(state.sharedLinkMode));
    const banner = $('shared-view-banner');
    const text = $('shared-view-text');
    const exitBtn = $('btn-exit-shared');
    if (banner && text && exitBtn) {
      if (ro) {
        const name = activeFarm()?.name || 'Shared Farm';
        text.textContent = state.sharedLinkMode
          ? `Read-only shared view — ${name}`
          : `View-only access — ${name}`;
        exitBtn.hidden = !state.sharedLinkMode;
        banner.hidden = false;
      } else {
        banner.hidden = true;
      }
    }
  }

  const $ = (id) => document.getElementById(id);

  function uid(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  function escapeHTML(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const d = new Date(`${iso}T12:00:00`);
    if (isNaN(d)) return iso;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function fmtShort(iso) {
    if (!iso) return '—';
    const d = new Date(`${iso}T12:00:00`);
    if (isNaN(d)) return iso;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
  const VIDEO_POSTER_SVG = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">' +
    '<rect width="320" height="180" fill="#1c241e"/>' +
    '<circle cx="160" cy="90" r="30" fill="rgba(255,255,255,0.14)" stroke="rgba(255,255,255,0.65)" stroke-width="2.5"/>' +
    '<path d="M152 76l24 14-24 14z" fill="#f6f4ee"/>' +
    '</svg>'
  );

  function isVideoFile(file) {
    if (!file) return false;
    if (file.type && file.type.startsWith('video/')) return true;
    return /\.(mp4|mov|webm|m4v)$/i.test(file.name || '');
  }

  function isVideoMedia(obj, isObs = false) {
    if (!obj) return false;
    if (isObs) {
      if (obj.photoMediaType === 'video') return true;
      return Boolean(window.AcrelineStorage?.isVideoUrl?.(obj.photoPath || obj.photoSrc));
    }
    if (obj.mediaType === 'video') return true;
    return Boolean(window.AcrelineStorage?.isVideoUrl?.(obj.storagePath || obj.src));
  }

  function videoExtFromFile(file) {
    const name = file?.name || '';
    const m = name.match(/\.(mp4|mov|webm|m4v)$/i);
    if (m) return m[1].toLowerCase();
    const t = file?.type || '';
    if (t.includes('quicktime')) return 'mov';
    if (t.includes('webm')) return 'webm';
    if (t.includes('x-m4v')) return 'm4v';
    return 'mp4';
  }

  function formatDuration(sec) {
    if (!sec || !isFinite(sec) || sec <= 0) return '';
    const total = Math.round(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function formatFileMB(bytes) {
    if (!bytes || !isFinite(bytes)) return '';
    const mb = bytes / (1024 * 1024);
    return mb < 1 ? `${Math.round(bytes / 1024)} KB` : `${mb.toFixed(1)} MB`;
  }

  function processVideoFile(file) {
    return new Promise((resolve, reject) => {
      if (!file) { reject(new Error('No video file selected')); return; }
      if (file.size > MAX_VIDEO_BYTES) {
        reject(new Error(`"${file.name}" is ${formatFileMB(file.size)}. Videos must be 50 MB or smaller.`));
        return;
      }
      const ext = videoExtFromFile(file);
      const objectUrl = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      video.src = objectUrl;

      let settled = false;
      const finish = (thumb, durationSec, w, h) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.removeAttribute('src');
        try { video.load(); } catch (_) {}
        resolve({
          file,
          isVideo: true,
          blob: file,
          ext,
          thumb: thumb || VIDEO_POSTER_SVG,
          durationSec: (durationSec && isFinite(durationSec)) ? durationSec : null,
          w: w || 0,
          h: h || 0,
          src: objectUrl,
          sizeBytes: file.size
        });
      };

      // iOS Safari/DuckDuckGo can block offscreen video seek before a user gesture
      const timer = setTimeout(() => {
        finish(VIDEO_POSTER_SVG, video.duration, video.videoWidth, video.videoHeight);
      }, 4000);

      video.onloadedmetadata = () => {
        const dur = video.duration;
        const targetTime = (dur && isFinite(dur) && dur > 0) ? Math.min(0.5, dur * 0.25) : 0;
        try {
          video.currentTime = targetTime;
        } catch (_) {
          finish(VIDEO_POSTER_SVG, dur, video.videoWidth, video.videoHeight);
        }
      };

      video.onseeked = () => {
        try {
          const vw = video.videoWidth || 320;
          const vh = video.videoHeight || 180;
          const canvas = document.createElement('canvas');
          canvas.width = 320;
          canvas.height = Math.round((vh / vw) * 320) || 180;
          canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
          const thumb = canvas.toDataURL('image/jpeg', 0.78);
          finish(thumb, video.duration, vw, vh);
        } catch (_) {
          finish(VIDEO_POSTER_SVG, video.duration, video.videoWidth, video.videoHeight);
        }
      };

      video.onerror = () => finish(VIDEO_POSTER_SVG, null, 0, 0);
    });
  }

  async function rehydrateVideoUrls() {
    if (!state.data || !window.AcrelineStorage?.getMediaBlob) return;
    for (const c of (state.data.captures || [])) {
      if (!isVideoMedia(c, false)) continue;
      if (!c.src || c.src.startsWith('blob:')) {
        const blob = await window.AcrelineStorage.getMediaBlob(c.id);
        if (blob) {
          c.src = URL.createObjectURL(blob);
          c.mediaType = 'video';
        } else if (c.src && c.src.startsWith('blob:')) {
          c.src = null; // clear dead blob URL so cloud sync pulls a fresh signed URL
        }
      }
      if (!c.thumb || window.AcrelineStorage.isVideoUrl(c.thumb)) {
        c.thumb = VIDEO_POSTER_SVG;
      }
    }
    for (const o of (state.data.observations || [])) {
      const list = getObsMedia(o);
      for (const m of list) {
        if (m.mediaType !== 'video' && !window.AcrelineStorage.isVideoUrl(m.path || m.src)) continue;
        if (!m.src || m.src.startsWith('blob:')) {
          const blob = (await window.AcrelineStorage.getMediaBlob(m.blobKey || m.id))
            || (await window.AcrelineStorage.getMediaBlob(o.id));
          if (blob) {
            m.src = URL.createObjectURL(blob);
            m.mediaType = 'video';
          } else if (m.src && m.src.startsWith('blob:')) {
            m.src = null;
          }
        }
        if (!m.thumb || window.AcrelineStorage.isVideoUrl(m.thumb)) {
          m.thumb = VIDEO_POSTER_SVG;
        }
      }
      syncObsLegacyMedia(o);
    }
  }

  function getObsMedia(obs) {
    if (!obs) return [];
    if (!Array.isArray(obs.media)) {
      if (obs.photoSrc || obs.photoThumb || obs.photoPath) {
        obs.media = [{
          id: obs.id,
          blobKey: obs.id,
          src: obs.photoSrc || null,
          thumb: obs.photoThumb || null,
          path: obs.photoPath || null,
          mediaType: obs.photoMediaType || (window.AcrelineStorage?.isVideoUrl?.(obs.photoPath || obs.photoSrc) ? 'video' : 'image'),
          ext: obs.photoExt || null,
          durationSec: obs.photoDurationSec ?? null
        }];
      } else {
        obs.media = [];
      }
    }
    return obs.media;
  }

  function syncObsLegacyMedia(obs) {
    if (!obs) return;
    const list = Array.isArray(obs.media) ? obs.media : [];
    const first = list[0] || null;
    obs.photoSrc = first ? (first.src || null) : null;
    obs.photoThumb = first ? (first.thumb || null) : null;
    obs.photoPath = list.find((m) => m?.path)?.path || null;
    obs.photoMediaType = first ? (first.mediaType || null) : null;
    obs.photoExt = first ? (first.ext || null) : null;
    obs.photoDurationSec = first ? (first.durationSec ?? null) : null;
  }

  function renderObsMediaStrip(obs, lg = false) {
    const list = getObsMedia(obs);
    if (!list.length) return '';
    return `<div class="obs-media-strip">${list.map((m, idx) => {
      const isVid = m.mediaType === 'video' || window.AcrelineStorage?.isVideoUrl?.(m.path || m.src);
      const thumbSrc = isVid ? (m.thumb || VIDEO_POSTER_SVG) : (m.src || '');
      if (!thumbSrc) return '';
      const durText = isVid ? (formatDuration(m.durationSec) || 'Video') : '';
      return `
        <div class="obs-media-wrap obs-photo-open" data-oid="${escapeHTML(obs.id)}" data-midx="${idx}">
          <img class="obs-thumb${lg ? ' obs-thumb-lg' : ''}" src="${escapeHTML(thumbSrc)}" alt="${escapeHTML(obs.title)} ${isVid ? 'video' : 'photo'} ${idx + 1}" />
          ${isVid ? `<span class="video-badge"><svg class="ic"><use href="#ic-play"/></svg>${escapeHTML(durText)}</span>` : ''}
        </div>`;
    }).join('')}</div>`;
  }

  async function deleteObsPin(obsId) {
    if (isCurrentFarmReadOnly()) {
      toast('View-only farm — cannot delete pin');
      return;
    }
    const obs = state.data.observations.find((x) => x.id === obsId);
    if (!obs) return;
    const list = getObsMedia(obs);
    await window.AcrelineStorage?.deleteMediaBlob?.(obsId);
    for (const m of list) {
      if (m.blobKey) await window.AcrelineStorage?.deleteMediaBlob?.(m.blobKey);
      if (m.id) await window.AcrelineStorage?.deleteMediaBlob?.(m.id);
    }
    if (state.selectedObsId === obsId) state.selectedObsId = null;
    await softDeleteItem('observations', 'observations', obsId);
    renderAll();
    toast('Pin deleted');
  }

  function openVideoModal(cap) {
    if (!cap) return;
    const durLabel = cap.durationSec ? formatDuration(cap.durationSec) : '';
    openModal(cap.label || 'Aerial Video', `
      ${cap.src
        ? `<video class="video-player-full" controls playsinline autoplay src="${escapeHTML(cap.src)}" poster="${escapeHTML(cap.thumb || VIDEO_POSTER_SVG)}"></video>`
        : `<p class="insp-sub">Video file isn't available locally yet. Tap Sync to stream it from the cloud.</p>`}
      <div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:4px;">
          <span class="badge badge-brand">${escapeHTML(cap.source || 'Drone Video')}</span>
          <span class="insp-sub mono" style="margin:0;">${escapeHTML(fmtDate(cap.date))}${durLabel ? ` · ${escapeHTML(durLabel)}` : ''}</span>
        </div>
        ${cap.notes ? `<p class="insp-sub" style="margin:4px 0 0;">${escapeHTML(cap.notes)}</p>` : ''}
      </div>
      <div class="modal-actions">
        <button class="btn btn-primary" id="m-cancel">Close</button>
      </div>
    `, (root) => {
      root.querySelector('#m-cancel').addEventListener('click', closeModal);
    });
  }

  function toast(msg) {
    const region = $('toast-region');
    const div = document.createElement('div');
    div.className = 'toast';
    div.textContent = msg;
    region.appendChild(div);
    setTimeout(() => div.remove(), 2900);
  }

  function activeFarm() {
    const live = state.data.farms.filter((f) => !f.deleted);
    return live.find((f) => f.id === state.data.activeFarmId) || live[0] || state.data.farms[0];
  }

  function farmCaptures() {
    const fid = activeFarm()?.id;
    return state.data.captures
      .filter((c) => c.farmId === fid && !c.deleted)
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  function farmFields() {
    const fid = activeFarm()?.id;
    return state.data.fields.filter((f) => f.farmId === fid && !f.deleted);
  }

  function farmObs() {
    const fid = activeFarm()?.id;
    return state.data.observations
      .filter((o) => o.farmId === fid && !o.deleted)
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  function farmHerds() {
    const fid = activeFarm()?.id;
    return state.data.livestock.filter((h) => h.farmId === fid && !h.deleted);
  }

  function farmLivestockLogs() {
    const fid = activeFarm()?.id;
    return state.data.livestockLogs
      .filter((l) => l.farmId === fid && !l.deleted)
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  function farmCropLogs() {
    const fid = activeFarm()?.id;
    return state.data.cropLogs
      .filter((l) => l.farmId === fid && !l.deleted)
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  function farmTasks() {
    const fid = activeFarm()?.id;
    return state.data.tasks
      .filter((t) => t.farmId === fid && !t.deleted)
      .sort((a, b) => Number(a.done) - Number(b.done) || (a.due || '').localeCompare(b.due || ''));
  }

  function currentCapture() {
    const caps = farmCaptures();
    return caps.find((c) => c.id === state.primaryCaptureId) || caps[caps.length - 1] || null;
  }

  function compareCapture() {
    const caps = farmCaptures();
    return caps.find((c) => c.id === state.compareCaptureId) || caps[0] || null;
  }

  function updateSyncBadge(status, label) {
    const pill = $('btn-cloud-sync');
    const txt = $('sync-status-text');
    if (!pill || !txt) return;
    pill.classList.remove('synced', 'syncing');
    if (status === 'synced') pill.classList.add('synced');
    if (status === 'syncing') pill.classList.add('syncing');
    txt.textContent = label;
  }

  function isPhotographer() {
    return state.profile?.role === 'photographer';
  }

  async function refreshProfileAndClients() {
    const cloud = window.AcrelineCloud;
    if (!cloud?.isConfigured() || !cloud?.getSession()?.user) {
      state.profile = null;
      state.clients = [];
      const sb = $('btn-studio');
      if (sb) sb.hidden = true;
      return;
    }
    state.profile = await cloud.fetchMyProfile();
    if (isPhotographer()) {
      state.clients = await cloud.fetchClients();
    } else {
      state.clients = [];
    }
    const sb = $('btn-studio');
    if (sb) sb.hidden = !isPhotographer();
  }

  function isBillingEnabled() {
    return Boolean(window.ACRELINE_CONFIG?.billingEnabled);
  }

  async function refreshSubscription() {
    if (!isBillingEnabled() || !window.CanopyBilling) {
      state.sub = null;
      renderTrialBanner();
      return null;
    }
    state.sub = await window.CanopyBilling.fetchSubscription();
    renderTrialBanner();
    return state.sub;
  }

  function renderTrialBanner() {
    const banner = $('trial-banner');
    const text = $('trial-banner-text');
    const btn = $('btn-trial-upgrade');
    if (!banner || !text || !btn) return;
    if (!isBillingEnabled()) {
      banner.hidden = true;
      banner.classList.remove('expired');
      return;
    }
    const sub = state.sub;
    const signedIn = Boolean(window.AcrelineCloud?.getSession()?.user);
    if (!signedIn || isPhotographer() || !sub || sub.isOwner || sub.isActive) {
      banner.hidden = true;
      banner.classList.remove('expired');
      return;
    }
    banner.hidden = false;
    if (sub.isLocked) {
      banner.classList.add('expired');
      text.textContent = 'Your 14-day free trial ended — subscribe to keep syncing & adding farms.';
      btn.textContent = 'Choose Plan';
    } else if (sub.isTrial) {
      banner.classList.remove('expired');
      text.textContent = `${sub.daysLeft} ${sub.daysLeft === 1 ? 'day' : 'days'} left in your free trial · No card required`;
      btn.textContent = 'View Plans';
    } else {
      banner.hidden = true;
    }
  }

  let syncInFlight = false;
  let syncPending = false;

  async function runCloudSync(manual = false) {
    if (state.sharedLinkMode) return;
    if (!window.AcrelineCloud?.isConfigured() || !window.AcrelineCloud?.getSession()) {
      updateSyncBadge('local', 'Local');
      return;
    }
    if (!navigator.onLine) {
      updateSyncBadge('local', 'Offline');
      return;
    }
    if (syncInFlight) {
      syncPending = true;
      return;
    }
    syncInFlight = true;
    updateSyncBadge('syncing', 'Syncing…');
    try {
      await refreshProfileAndClients();
      await refreshSubscription();
      await window.AcrelineCloud.syncAll(state.data);
      await saveState(state.data);
      state.lastSyncError = null;
      state.lastSyncTime = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      updateSyncBadge('synced', 'Synced');
      if (manual || !state.playing) renderAll();
      if (manual) {
        toast('Synced farm records, photos & videos with cloud');
      }
    } catch (err) {
      state.lastSyncError = err.message || 'Cloud sync failed';
      updateSyncBadge('local', 'Sync Error');
      if (manual) toast(state.lastSyncError);
    } finally {
      syncInFlight = false;
      if (syncPending) {
        syncPending = false;
        scheduleAutoSync();
      }
    }
  }

  function scheduleAutoSync() {
    if (state.sharedLinkMode) return;
    if (!window.AcrelineCloud?.isConfigured() || !window.AcrelineCloud?.getSession()) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => runCloudSync(false), 1800);
  }

  async function persist() {
    if (state.sharedLinkMode) return;
    await saveState(state.data);
    scheduleAutoSync();
  }

  async function softDeleteItem(listKey, table, id) {
    if (isCurrentFarmReadOnly()) {
      toast('View-only farm — cannot delete');
      return null;
    }
    const arr = state.data?.[listKey];
    if (!Array.isArray(arr)) return null;
    const item = arr.find((x) => x.id === id);
    if (!item) return null;
    const isDemo = listKey === 'farms' ? Boolean(item.isDemo) : Boolean(state.data.farms.find((f) => f.id === item.farmId)?.isDemo);
    item.deleted = true;
    item.updatedAt = new Date().toISOString();
    await saveState(state.data);
    if (!isDemo && window.AcrelineCloud?.isConfigured() && window.AcrelineCloud?.getSession() && navigator.onLine) {
      try {
        await window.AcrelineCloud.deleteRecord(table, id);
      } catch (err) {
        toast(err.message || `Could not delete from cloud (${table})`);
      }
    }
    scheduleAutoSync();
    return item;
  }

  const PIN_CATEGORY_GROUPS = [
    { label: 'Land & Water', items: ['Irrigation', 'Drainage', 'Water / Pond / Well', 'Flooding / Standing Water', 'Soil / Erosion', 'Road / Access / Culvert'] },
    { label: 'Crops & Forage', items: ['Crop Health', 'Pest / Disease', 'Weeds / Invasive Plants', 'Fertility / Nutrient', 'Planting / Emergence', 'Hay / Forage', 'Harvest'] },
    { label: 'Livestock & Pasture', items: ['Livestock', 'Pasture / Grazing', 'Health / Vet Check', 'Feed / Mineral', 'Predator / Wildlife'] },
    { label: 'Infrastructure & Equipment', items: ['Fence / Gate', 'Building / Barn', 'Equipment / Machinery', 'Power / Solar / Utility', 'Fuel / Chemical Storage'] },
    { label: 'Weather & General', items: ['Storm / Wind Damage', 'Drought / Heat Stress', 'Freeze / Frost Damage', 'Tree / Brush / Clearing', 'Safety / Hazard', 'General Note'] }
  ];

  const PIN_SEVERITIES = [
    { value: 'critical', label: 'Critical', hint: 'Immediate action / hazard' },
    { value: 'urgent', label: 'Urgent', hint: 'Fix today' },
    { value: 'moderate', label: 'Moderate', hint: 'Address this week' },
    { value: 'watch', label: 'Watch', hint: 'Keep an eye on it' },
    { value: 'low', label: 'Low / Minor', hint: 'Routine upkeep' },
    { value: 'healthy', label: 'Info / OK', hint: 'Good condition / note' }
  ];

  function severityLabel(sev) {
    const found = PIN_SEVERITIES.find((s) => s.value === sev);
    return found ? found.label : (sev ? sev.charAt(0).toUpperCase() + sev.slice(1) : 'Note');
  }

  function obsCategoryOptionsHTML(selected) {
    const flat = new Set(PIN_CATEGORY_GROUPS.flatMap((g) => g.items));
    const legacyOpt = (selected && !flat.has(selected))
      ? `<option value="${escapeHTML(selected)}" selected>${escapeHTML(selected)}</option>`
      : '';
    return legacyOpt + PIN_CATEGORY_GROUPS.map((g) => `
      <optgroup label="${escapeHTML(g.label)}">
        ${g.items.map((item) => `<option value="${escapeHTML(item)}" ${item === selected ? 'selected' : ''}>${escapeHTML(item)}</option>`).join('')}
      </optgroup>
    `).join('');
  }

  function obsSeverityOptionsHTML(selected) {
    const target = selected || 'watch';
    return PIN_SEVERITIES.map((s) =>
      `<option value="${escapeHTML(s.value)}" ${s.value === target ? 'selected' : ''}>${escapeHTML(s.label)} — ${escapeHTML(s.hint)}</option>`
    ).join('');
  }

  function statusBadge(status, labelOverride) {
    const mapCls = {
      critical: 'badge-critical',
      urgent: 'badge-urgent',
      moderate: 'badge-moderate',
      watch: 'badge-watch',
      low: 'badge-low',
      healthy: 'badge-healthy',
      water: 'badge-water',
      open: 'badge-watch',
      resolved: 'badge-neutral'
    };
    const cls = mapCls[status] || 'badge-neutral';
    const text = labelOverride || (status ? severityLabel(status) : 'Note');
    return `<span class="badge ${cls}">${escapeHTML(text)}</span>`;
  }

  /* Compute real canopy history for a field across every capture using offscreen pixel analysis */
  async function computeFieldHistory(field) {
    const caps = farmCaptures();
    const series = [];
    for (const c of caps) {
      const key = `${c.id}|${field.id}`;
      let res = state.fieldScoreCache.get(key);
      if (res === undefined) {
        const analysis = await window.AcrelineVeg.analyzeCapture(c);
        res = analysis ? window.AcrelineVeg.fieldScore(analysis, field) : null;
        state.fieldScoreCache.set(key, res);
      }
      series.push({
        captureId: c.id,
        date: c.date,
        shortDate: c.shortDate || fmtShort(c.date),
        label: c.label,
        score: res ? res.score : null,
        vari: res ? res.vari : null
      });
    }
    return series;
  }

  function renderSparklineSVG(series, activeCaptureId) {
    const valid = series.filter((s) => s.score !== null);
    if (!valid.length) return '<p class="insp-sub">Upload aerial photos to compute canopy trend.</p>';
    const W = 280, H = 82, padX = 20, padTop = 14, padBot = 22;
    const min = Math.max(0, Math.min(...valid.map((s) => s.score)) - 10);
    const max = Math.min(100, Math.max(...valid.map((s) => s.score)) + 10);
    const range = Math.max(15, max - min);

    const pts = series.map((s, i) => {
      const x = series.length === 1 ? W / 2 : padX + (i / (series.length - 1)) * (W - padX * 2);
      const y = s.score === null ? H / 2 : padTop + (1 - (s.score - min) / range) * (H - padTop - padBot);
      return { ...s, x, y };
    });

    const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const areaD = `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${H - padBot} L${pts[0].x.toFixed(1)},${H - padBot} Z`;

    return `
      <svg class="spark-svg" viewBox="0 0 ${W} ${H}" aria-label="Historical canopy index chart">
        <defs>
          <linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#2D5A3D" stop-opacity="0.28"/>
            <stop offset="100%" stop-color="#2D5A3D" stop-opacity="0.02"/>
          </linearGradient>
        </defs>
        <path d="${areaD}" fill="url(#sparkFill)" />
        <path d="${lineD}" fill="none" stroke="#2D5A3D" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
        ${pts.map((p) => {
          const act = p.captureId === activeCaptureId;
          return `
            <g class="spark-pt" data-cap="${escapeHTML(p.captureId)}" style="cursor:pointer">
              <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${act ? 5.2 : 3.6}" fill="${act ? '#B97324' : '#FFFFFF'}" stroke="${act ? '#FFFFFF' : '#2D5A3D'}" stroke-width="${act ? 2 : 1.8}" />
              ${act ? `<text x="${p.x.toFixed(1)}" y="${(p.y - 8).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" font-family="IBM Plex Mono, monospace" fill="#1C241E">${p.score}</text>` : ''}
              <text x="${p.x.toFixed(1)}" y="${H - 5}" text-anchor="middle" font-size="9" font-family="IBM Plex Mono, monospace" fill="${act ? '#1C241E' : '#727F76'}" font-weight="${act ? '700' : '500'}">${escapeHTML(p.shortDate.replace(' ', ' '))}</text>
            </g>
          `;
        }).join('')}
      </svg>
    `;
  }

  /* ==================== RENDERING ==================== */
  function renderTopbar() {
    const sel = $('farm-select');
    const farms = state.data.farms.filter((f) => !f.deleted);
    const myUid = window.AcrelineCloud?.getSession()?.user?.id;
    const clientEmail = (uid) => {
      const c = (state.clients || []).find((x) => x.user_id === uid);
      return c?.email ? c.email.split('@')[0] : '';
    };
    sel.innerHTML = farms.map((f) => {
      let tag = '';
      if (isPhotographer() && f.ownerUserId && f.ownerUserId !== myUid && clientEmail(f.ownerUserId)) {
        tag = ` · ${clientEmail(f.ownerUserId)}`;
      } else if (f.ownerUserId && myUid && f.ownerUserId !== myUid) {
        tag = f.shareRole === 'viewer' ? ' · View only' : ' · Shared';
      }
      return `<option value="${escapeHTML(f.id)}" ${f.id === state.data.activeFarmId ? 'selected' : ''}>${escapeHTML(f.name + tag)}</option>`;
    }).join('') + (state.sharedLinkMode ? '' : `${isCurrentFarmReadOnly() ? '' : '<option value="__edit__">✎ Rename / Edit Farm…</option>'}<option value="__new__">+ New Farm…</option>`);

    const farm = activeFarm();
    const caps = farmCaptures();
    const fields = farmFields();
    const mappedAcres = fields.filter((f) => f.kind !== 'water').reduce((sum, f) => sum + fieldAcres(f, farm), 0);
    $('topbar-acres').textContent = `${Math.round(mappedAcres || farm.totalAcres)} ac mapped`;
    $('topbar-coords').textContent = farm.coords || 'Custom grid';
    $('topbar-captures').textContent = `${caps.length} aerial ${caps.length === 1 ? 'flight' : 'flights'}`;
    applyReadOnlyUI();

    const openAlerts = farmObs().filter((o) => o.status !== 'resolved').length;
    const openTasks = farmTasks().filter((t) => !t.done).length;
    const badgeCount = openAlerts + openTasks;
    for (const id of ['nav-open-badge', 'bnav-open-badge']) {
      const b = $(id);
      b.hidden = badgeCount === 0;
      b.textContent = String(badgeCount);
    }
  }

  function syncMap() {
    const farm = activeFarm();
    const pCap = currentCapture();
    const cCap = compareCapture();
    if (!farm || !map) return;

    const geo = isGeoMode();
    $('map-viewport').hidden = geo;
    $('geo-stage').hidden = !geo;

    const payload = {
      farm,
      primaryCapture: pCap,
      compareCapture: cCap,
      fields: farmFields(),
      observations: farmObs(),
      livestock: farmHerds(),
      selectedFieldId: state.selectedFieldId,
      selectedObsId: state.selectedObsId,
      readOnly: isCurrentFarmReadOnly()
    };

    if (geo && geoMap) {
      geoMap.updateData(payload);
      const bm = getFarmBasemap(farm.id);
      if (geoMap.basemap !== bm) geoMap.setBasemap(bm);
      syncBasemapButtons(bm);
      geoMap.invalidate();
      const bar = $('geo-drone-bar');
      if (bar) bar.hidden = !(pCap && pCap.src && !isVideoMedia(pCap, false) && geoMap.showDroneOverlay);
    } else {
      map.updateData(payload);
    }

    $('stamp-primary-text').textContent = pCap ? `${fmtDate(pCap.date)} · ${pCap.label}` : 'No aerial media';
    $('stamp-compare-text').textContent = cCap ? `${fmtDate(cCap.date)} · ${cCap.label}` : 'No compare photo';
    $('stamp-side-text').textContent = cCap ? `${fmtDate(cCap.date)} · ${cCap.label}` : 'No compare photo';
    $('compare-date-short').textContent = cCap ? `vs ${fmtShort(cCap.date)}` : 'Compare';
  }

  function renderTimelineDock() {
    const caps = farmCaptures();
    const strip = $('timeline-filmstrip');
    strip.innerHTML = caps.map((c) => {
      const isActive = c.id === state.primaryCaptureId;
      const isComp = map.compareMode !== 'single' && c.id === state.compareCaptureId;
      const isVid = isVideoMedia(c, false);
      const thumbSrc = isVid ? (c.thumb || VIDEO_POSTER_SVG) : (c.thumb || c.src);
      const durText = isVid ? (formatDuration(c.durationSec) || 'Video') : '';
      return `
        <button class="film-card${isActive ? ' active' : ''}${isComp ? ' is-compare' : ''}" data-cap-id="${escapeHTML(c.id)}" role="option" aria-selected="${isActive}">
          <div class="film-thumb-wrap">
            <img class="film-thumb" src="${escapeHTML(thumbSrc)}" alt="${escapeHTML(c.label)}" loading="lazy" />
            ${isActive ? '<span class="film-tag">Active</span>' : isComp ? '<span class="film-tag" style="background:#B97324">Compare</span>' : ''}
            ${isVid ? `<span class="video-badge"><svg class="ic"><use href="#ic-play"/></svg>${escapeHTML(durText)}</span>` : ''}
          </div>
          <div class="film-meta">
            <span class="film-date mono">${escapeHTML(c.shortDate || fmtShort(c.date))}</span>
            <span class="film-season">${escapeHTML(c.label)}</span>
          </div>
        </button>
      `;
    }).join('');

    strip.querySelectorAll('.film-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        stopTimelapse();
        state.primaryCaptureId = btn.dataset.capId;
        renderAllMapUI();
      });
    });

    const compSelect = $('select-compare-capture');
    compSelect.innerHTML = caps.map((c) => `<option value="${escapeHTML(c.id)}" ${c.id === state.compareCaptureId ? 'selected' : ''}>${escapeHTML(fmtDate(c.date))} — ${escapeHTML(c.label)}${isVideoMedia(c, false) ? ' (Video)' : ''}</option>`).join('');
  }

  async function renderInspector() {
    const body = $('inspector-body');
    const farm = activeFarm();
    const pCap = currentCapture();
    const fields = farmFields();

    if (state.itab === 'flight') {
      if (!pCap) {
        body.innerHTML = `<div class="insp-card"><p class="insp-sub">No aerial flights uploaded yet.</p><button class="btn btn-primary btn-sm" id="insp-add-photo">Import First Photo / Video</button></div>`;
        body.querySelector('#insp-add-photo')?.addEventListener('click', () => openUploadModal());
        return;
      }
      const pIsVid = isVideoMedia(pCap, false);
      const pDur = pIsVid ? formatDuration(pCap.durationSec) : '';
      body.innerHTML = `
        <div class="insp-card">
          <div class="insp-field-head">
            <div>
              <h3 class="insp-title">${escapeHTML(pCap.label)}</h3>
              <p class="insp-sub mono">${escapeHTML(fmtDate(pCap.date))}${pDur ? ` · ${escapeHTML(pDur)}` : ''}</p>
            </div>
            <span class="badge badge-brand">${escapeHTML(pCap.source || (pIsVid ? 'Drone Video' : 'Aerial'))}</span>
          </div>
          ${pIsVid
            ? (pCap.src
              ? `<video class="video-player-inline" controls playsinline poster="${escapeHTML(pCap.thumb || VIDEO_POSTER_SVG)}" src="${escapeHTML(pCap.src)}"></video>`
              : `<div style="margin-top:10px;padding:12px;border-radius:9px;background:var(--bg);font-size:12px;color:var(--ink-2);">Sync to stream this video from the cloud.</div>`)
            : `<img src="${escapeHTML(pCap.thumb || pCap.src)}" alt="${escapeHTML(pCap.label)}" style="width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:9px;margin-top:10px;" />`}
          <div class="insp-stats">
            <div class="stat-mini"><div class="stat-mini-label">Altitude</div><div class="stat-mini-val mono">${pCap.altitudeFt || 360} ft</div></div>
            <div class="stat-mini"><div class="stat-mini-label">Rain (30d)</div><div class="stat-mini-val mono">${pCap.rainfallIn ?? '—'} in</div></div>
            <div class="stat-mini"><div class="stat-mini-label">Temp</div><div class="stat-mini-val mono">${pCap.tempF ?? '—'}°F</div></div>
          </div>
          <p class="insp-sub" style="margin-top:10px;">${escapeHTML(pCap.notes || 'No flight notes added.')}</p>
          ${pIsVid ? `
            <div style="display:flex;gap:6px;margin-top:10px;flex-wrap:wrap;">
              <button class="btn btn-xs btn-primary" id="vid-play-full"><svg class="ic" style="width:12px;height:12px;"><use href="#ic-play"/></svg>Play Fullscreen</button>
              <button class="btn btn-xs btn-ghost" id="align-upload">Add Photo / Video</button>
            </div>
          ` : ''}
        </div>

        ${pIsVid ? `
          <div class="insp-card">
            <div class="section-label">Aerial Video Clip</div>
            <p class="insp-sub" style="margin:0;">Videos stay in your Flight inspector &amp; Imagery archive so your flat map and satellite view stay fast and clear.</p>
          </div>
        ` : `
          <div class="insp-card">
            <div class="section-label">Image Alignment (Overlay Fine-Tune)</div>
            <div class="field-group"><label>Horizontal Offset <span class="mono" id="align-x-val">${((pCap.offsetX || 0) * 100).toFixed(1)}%</span></label>
              <input type="range" min="-0.2" max="0.2" step="0.002" value="${pCap.offsetX || 0}" id="align-x" /></div>
            <div class="field-group" style="margin-top:6px;"><label>Vertical Offset <span class="mono" id="align-y-val">${((pCap.offsetY || 0) * 100).toFixed(1)}%</span></label>
              <input type="range" min="-0.2" max="0.2" step="0.002" value="${pCap.offsetY || 0}" id="align-y" /></div>
            <div class="field-group" style="margin-top:6px;"><label>Scale <span class="mono" id="align-s-val">${(pCap.scale || 1).toFixed(2)}×</span></label>
              <input type="range" min="0.5" max="1.6" step="0.005" value="${pCap.scale || 1}" id="align-s" /></div>
            <div class="field-group" style="margin-top:6px;"><label>Rotation <span class="mono" id="align-r-val">${(pCap.rotation || 0).toFixed(1)}°</span></label>
              <input type="range" min="-180" max="180" step="0.5" value="${pCap.rotation || 0}" id="align-r" /></div>
            <div style="display:flex;gap:6px;margin-top:10px;flex-wrap:wrap;">
              <button class="btn btn-xs btn-ghost" id="align-reset">Reset</button>
              <button class="btn btn-xs btn-primary" id="align-upload">Add Photo / Video</button>
            </div>
          </div>
        `}
      `;
      body.querySelector('#vid-play-full')?.addEventListener('click', () => openVideoModal(pCap));
      const updateAlign = async () => {
        pCap.offsetX = parseFloat(body.querySelector('#align-x').value);
        pCap.offsetY = parseFloat(body.querySelector('#align-y').value);
        pCap.scale = parseFloat(body.querySelector('#align-s').value);
        pCap.rotation = parseFloat(body.querySelector('#align-r').value);
        body.querySelector('#align-x-val').textContent = `${(pCap.offsetX * 100).toFixed(1)}%`;
        body.querySelector('#align-y-val').textContent = `${(pCap.offsetY * 100).toFixed(1)}%`;
        body.querySelector('#align-s-val').textContent = `${pCap.scale.toFixed(2)}×`;
        body.querySelector('#align-r-val').textContent = `${pCap.rotation.toFixed(1)}°`;
        if (isGeoMode() && geoMap) geoMap.renderDroneOverlay();
        else map._applyTransform();
        await persist();
      };
      ['#align-x', '#align-y', '#align-s', '#align-r'].forEach((s) => body.querySelector(s)?.addEventListener('input', updateAlign));
      body.querySelector('#align-reset')?.addEventListener('click', async () => {
        pCap.offsetX = 0; pCap.offsetY = 0; pCap.scale = 1; pCap.rotation = 0;
        await persist();
        renderInspector();
        if (isGeoMode() && geoMap) geoMap.renderDroneOverlay();
        else map._applyTransform();
      });
      body.querySelector('#align-upload')?.addEventListener('click', () => openUploadModal());
      return;
    }

    if (state.itab === 'notes') {
      const obsList = farmObs();
      body.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span class="section-label" style="margin:0;">Scouting Pins (${obsList.length})</span>
          <button class="btn btn-xs btn-primary" id="insp-new-pin">+ Drop Pin</button>
        </div>
        ${isCurrentFarmReadOnly() ? '' : '<p class="insp-sub" style="margin:0;font-size:11.5px;">Tip: Drag any pin on the map to move it.</p>'}
        <div class="field-list-compact">
          ${obsList.map((o) => {
            const mediaList = getObsMedia(o);
            return `
            <div class="field-row-btn${o.id === state.selectedObsId ? ' selected' : ''}" data-obs-id="${escapeHTML(o.id)}">
              <div class="row-main">
                <div class="row-title">${escapeHTML(o.title)}</div>
                <div class="row-meta">${escapeHTML(o.category)} · ${escapeHTML(fmtShort(o.date))}${mediaList.length ? ` · ${mediaList.length} media` : ''}</div>
                <div class="row-meta" style="margin-top:3px;">${escapeHTML(o.notes)}</div>
                ${renderObsMediaStrip(o, false)}
              </div>
              <div style="display:flex;flex-direction:column;align-items:flex-end;gap:5px;">
                ${statusBadge(o.status === 'resolved' ? 'resolved' : o.severity, o.status === 'resolved' ? 'Resolved' : severityLabel(o.severity))}
                <div style="display:flex;gap:4px;">
                  <button class="btn btn-xs btn-ghost obs-edit-btn" data-oid="${escapeHTML(o.id)}">Edit</button>
                  <button class="btn btn-xs btn-ghost obs-add-photo-btn" data-oid="${escapeHTML(o.id)}">+ Media</button>
                </div>
                <div style="display:flex;gap:4px;">
                  <button class="btn btn-xs btn-ghost obs-toggle-btn" data-oid="${escapeHTML(o.id)}">${o.status === 'resolved' ? 'Reopen' : 'Resolve'}</button>
                  <button class="btn btn-xs btn-ghost obs-del-btn" data-oid="${escapeHTML(o.id)}" title="Delete pin" style="color:var(--danger,#B43F32);"><svg class="ic" style="width:13px;height:13px;"><use href="#ic-trash"/></svg></button>
                </div>
              </div>
            </div>`;
          }).join('')}
        </div>
      `;
      body.querySelector('#insp-new-pin')?.addEventListener('click', () => {
        if (isGeoMode()) $('btn-geo-pin')?.click();
        else activateTool('pin');
      });
      body.querySelectorAll('.obs-photo-open').forEach((el) => {
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          const o = obsList.find((x) => x.id === el.dataset.oid);
          if (o) openObsPhotoModal(o, Number(el.dataset.midx || 0));
        });
      });
      body.querySelectorAll('.obs-edit-btn').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const o = state.data.observations.find((x) => x.id === btn.dataset.oid);
          if (o) openObsEditModal(o);
        });
      });
      body.querySelectorAll('.obs-add-photo-btn').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const o = state.data.observations.find((x) => x.id === btn.dataset.oid);
          if (o) pickAndAttachObsPhoto(o);
        });
      });
      body.querySelectorAll('.obs-del-btn').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          await deleteObsPin(btn.dataset.oid);
        });
      });
      body.querySelectorAll('[data-obs-id]').forEach((row) => {
        row.addEventListener('click', (e) => {
          if (e.target.closest('.obs-toggle-btn, .obs-edit-btn, .obs-add-photo-btn, .obs-del-btn, .obs-photo-open')) return;
          const o = obsList.find((x) => x.id === row.dataset.obsId);
          if (!o) return;
          state.selectedObsId = o.id;
          if (o.captureId) state.primaryCaptureId = o.captureId;
          if (isGeoMode() && geoMap && o.lat != null && o.lon != null) geoMap.focusLatLng(o.lat, o.lon, 18);
          else if (o.x != null && o.y != null) map.focusPoint(o.x, o.y, 2.2);
          renderAllMapUI();
        });
      });
      body.querySelectorAll('.obs-toggle-btn').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const o = state.data.observations.find((x) => x.id === btn.dataset.oid);
          if (!o) return;
          o.status = o.status === 'resolved' ? 'open' : 'resolved';
          o.updatedAt = new Date().toISOString();
          await persist();
          renderAll();
          toast(o.status === 'resolved' ? 'Marked observation resolved' : 'Reopened observation');
        });
      });
      return;
    }

    // Default tab: Overview / selected field
    const field = fields.find((f) => f.id === state.selectedFieldId) || fields[0];
    const herdsHere = field ? farmHerds().filter((h) => h.paddockId === field.id) : [];
    const acres = field ? fieldAcres(field, farm) : 0;

    body.innerHTML = `
      ${field ? `
        <div class="insp-card">
          <div class="insp-field-head">
            <div>
              <h3 class="insp-title"><span class="field-swatch" style="background:${escapeHTML(field.color)}"></span>${escapeHTML(field.name)}</h3>
              <p class="insp-sub">${escapeHTML(field.crop)} · ${escapeHTML(field.variety || field.stage)}</p>
            </div>
            ${statusBadge(field.status)}
          </div>
          <div class="insp-stats">
            <div class="stat-mini"><div class="stat-mini-label">Area</div><div class="stat-mini-val mono">${acres.toFixed(1)} ac</div></div>
            <div class="stat-mini"><div class="stat-mini-label">Canopy</div><div class="stat-mini-val mono" id="insp-canopy-score">…</div></div>
            <div class="stat-mini"><div class="stat-mini-label">Yield</div><div class="stat-mini-val" style="font-size:12.5px;">${escapeHTML(field.expectedYield || '—')}</div></div>
          </div>
          <p class="insp-sub" style="margin-top:9px;">${escapeHTML(field.notes || '')}</p>
          ${herdsHere.length ? `<div style="margin-top:9px;padding:7px 9px;border-radius:8px;background:var(--brand-soft);font-size:12px;font-weight:600;color:var(--brand);">Grazing here: ${herdsHere.map((h) => `${escapeHTML(h.name)} (${h.headCount} hd)`).join(', ')}</div>` : ''}
          <div style="display:flex;gap:6px;margin-top:10px;flex-wrap:wrap;">
            <button class="btn btn-xs btn-ghost" id="insp-focus-field">Zoom to Field</button>
            <button class="btn btn-xs btn-ghost" id="insp-reshape-field">Reshape</button>
            <button class="btn btn-xs btn-ghost" id="insp-edit-field">Edit</button>
            <button class="btn btn-xs btn-danger" id="insp-del-field">Delete</button>
            <button class="btn btn-xs btn-primary" id="insp-add-crop-log">+ Crop Note</button>
          </div>
        </div>

        <div class="spark-box" id="insp-spark-box">
          <div class="spark-head">
            <span>Canopy Trend Across Flights</span>
            <span class="mono" style="color:var(--ink-3);">VARI (RGB)</span>
          </div>
          <div id="insp-spark-slot"><p class="insp-sub">Analyzing aerial pixels…</p></div>
        </div>
      ` : ''}

      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <span class="section-label" style="margin:0;">All Mapped Parcels (${fields.length})</span>
          <button class="btn btn-xs btn-ghost" id="insp-draw-new">+ Draw</button>
        </div>
        <div class="field-list-compact">
          ${fields.map((f) => `
            <button class="field-row-btn${f.id === field?.id ? ' selected' : ''}" data-fid="${escapeHTML(f.id)}">
              <div class="row-main">
                <div class="row-title"><span class="field-swatch" style="background:${escapeHTML(f.color)};margin:0;"></span>${escapeHTML(f.name)}</div>
                <div class="row-meta">${escapeHTML(f.crop)} · ${fieldAcres(f, farm).toFixed(1)} ac</div>
              </div>
              ${statusBadge(f.status)}
            </button>
          `).join('')}
        </div>
      </div>
    `;

    body.querySelector('#insp-focus-field')?.addEventListener('click', () => {
      if (!field) return;
      if (isGeoMode() && geoMap) geoMap.focusField(field);
      else map.focusField(field);
    });
    body.querySelector('#insp-reshape-field')?.addEventListener('click', () => field && startReshapeField(field));
    body.querySelector('#insp-edit-field')?.addEventListener('click', () => field && openFieldModal(field));
    body.querySelector('#insp-del-field')?.addEventListener('click', async () => {
      if (!field) return;
      const fid = field.id;
      if (state.selectedFieldId === fid) {
        state.selectedFieldId = farmFields().find((f) => f.id !== fid)?.id || null;
      }
      await softDeleteItem('fields', 'fields', fid);
      renderAll();
      toast('Field deleted');
    });
    body.querySelector('#insp-add-crop-log')?.addEventListener('click', () => openCropLogModal(field?.id));
    body.querySelector('#insp-draw-new')?.addEventListener('click', () => activateTool('draw'));
    body.querySelectorAll('[data-fid]').forEach((b) => {
      b.addEventListener('click', () => {
        state.selectedFieldId = b.dataset.fid;
        const chosen = farmFields().find((f) => f.id === state.selectedFieldId);
        if (chosen) {
          if (isGeoMode() && geoMap) geoMap.focusField(chosen);
          else map.focusField(chosen);
        }
        renderAllMapUI();
      });
    });

    if (field) {
      const series = await computeFieldHistory(field);
      const slot = body.querySelector('#insp-spark-slot');
      const scoreEl = body.querySelector('#insp-canopy-score');
      if (slot && state.selectedFieldId === field.id) {
        slot.innerHTML = renderSparklineSVG(series, state.primaryCaptureId);
        slot.querySelectorAll('.spark-pt').forEach((pt) => {
          pt.addEventListener('click', () => {
            state.primaryCaptureId = pt.dataset.cap;
            renderAllMapUI();
          });
        });
      }
      if (scoreEl && state.selectedFieldId === field.id) {
        const cur = series.find((s) => s.captureId === state.primaryCaptureId);
        scoreEl.textContent = cur && cur.score !== null ? `${cur.score}/100` : '—';
      }
    }
  }

  function renderTimelineView() {
    const caps = farmCaptures().slice().reverse();
    const grid = $('timeline-grid');
    grid.innerHTML = caps.map((c) => {
      const isVid = isVideoMedia(c, false);
      const imgSrc = isVid ? (c.thumb || VIDEO_POSTER_SVG) : (c.src || c.thumb);
      const durText = isVid ? (formatDuration(c.durationSec) || 'Video') : '';
      return `
      <article class="capture-card">
        <div class="capture-img-wrap${isVid ? ' cap-play-trigger' : ''}" ${isVid ? `data-id="${escapeHTML(c.id)}" style="cursor:pointer;"` : ''}>
          <img src="${escapeHTML(imgSrc)}" alt="${escapeHTML(c.label)}" loading="lazy" />
          <span class="capture-date-chip">${escapeHTML(fmtDate(c.date))}</span>
          ${isVid ? `
            <div class="video-play-overlay"><div class="video-play-circle"><svg class="ic"><use href="#ic-play"/></svg></div></div>
            <span class="video-badge"><svg class="ic"><use href="#ic-play"/></svg>${escapeHTML(durText)}</span>
          ` : ''}
        </div>
        <div class="capture-card-body">
          <div class="card-title-row">
            <h3 class="card-title">${escapeHTML(c.label)}</h3>
            <span class="badge badge-brand">${escapeHTML(c.source || (isVid ? 'Drone Video' : 'Aerial'))}</span>
          </div>
          <p class="insp-sub">${escapeHTML(c.notes || 'No flight notes recorded.')}</p>
          <div class="kv-grid">
            <div><div class="kv-label">Altitude</div><div class="kv-val mono">${c.altitudeFt || 360} ft</div></div>
            <div><div class="kv-label">${isVid ? 'Duration' : 'Resolution'}</div><div class="kv-val mono">${isVid ? escapeHTML(durText) : `${c.gsdCm || 2.8} cm/px`}</div></div>
            <div><div class="kv-label">Rainfall (30d)</div><div class="kv-val mono">${c.rainfallIn ?? '—'} in</div></div>
            <div><div class="kv-label">Temp</div><div class="kv-val mono">${c.tempF ?? '—'}°F</div></div>
          </div>
          <div class="card-actions">
            ${isVid
              ? `<button class="btn btn-primary btn-xs cap-play-btn" data-id="${escapeHTML(c.id)}"><svg class="ic" style="width:12px;height:12px;"><use href="#ic-play"/></svg>Play Video</button>
                 <button class="btn btn-ghost btn-xs cap-open-btn" data-id="${escapeHTML(c.id)}">Flight Info</button>`
              : `<button class="btn btn-primary btn-xs cap-open-btn" data-id="${escapeHTML(c.id)}">Open on Map</button>
                 <button class="btn btn-ghost btn-xs cap-comp-btn" data-id="${escapeHTML(c.id)}">Split Compare</button>`}
            ${caps.length > 1 ? `<button class="btn btn-ghost btn-xs cap-del-btn" data-id="${escapeHTML(c.id)}" title="Delete capture"><svg class="ic" style="width:13px;height:13px;"><use href="#ic-trash"/></svg></button>` : ''}
          </div>
        </div>
      </article>`;
    }).join('');

    grid.querySelectorAll('.cap-play-btn, .cap-play-trigger').forEach((el) => {
      el.addEventListener('click', () => {
        const cap = caps.find((c) => c.id === el.dataset.id);
        if (cap) openVideoModal(cap);
      });
    });
    grid.querySelectorAll('.cap-open-btn').forEach((b) => {
      b.addEventListener('click', () => {
        state.primaryCaptureId = b.dataset.id;
        const cap = caps.find((c) => c.id === b.dataset.id);
        setView('map');
        setCompareMode('single');
        if (cap && isVideoMedia(cap, false)) {
          state.itab = 'flight';
          syncInspectorTabs();
          renderInspector();
          openInspector();
        }
      });
    });
    grid.querySelectorAll('.cap-comp-btn').forEach((b) => {
      b.addEventListener('click', () => {
        state.compareCaptureId = b.dataset.id;
        if (state.primaryCaptureId === b.dataset.id) {
          const other = farmCaptures().find((c) => c.id !== b.dataset.id);
          if (other) state.primaryCaptureId = other.id;
        }
        setView('map');
        setCompareMode('split');
      });
    });
    grid.querySelectorAll('.cap-del-btn').forEach((b) => {
      b.addEventListener('click', async () => {
        const id = b.dataset.id;
        await window.AcrelineStorage?.deleteMediaBlob?.(id);
        await softDeleteItem('captures', 'captures', id);
        if (state.primaryCaptureId === id) state.primaryCaptureId = farmCaptures()[0]?.id || '';
        if (state.compareCaptureId === id) state.compareCaptureId = farmCaptures()[0]?.id || '';
        state.fieldScoreCache.clear();
        renderAll();
        toast('Removed aerial capture');
      });
    });
  }

  function renderCropsView() {
    const farm = activeFarm();
    const fields = farmFields();
    const logs = farmCropLogs();
    const totalAcres = fields.filter((f) => f.kind !== 'water').reduce((s, f) => s + fieldAcres(f, farm), 0);
    const cropFields = fields.filter((f) => f.kind === 'crop');

    $('crops-summary').innerHTML = `
      <div class="kpi-tile"><div class="kpi-label">Total Mapped Land</div><div class="kpi-val mono">${Math.round(totalAcres)} ac</div><div class="kpi-note">${fields.length} parcels tracked</div></div>
      <div class="kpi-tile"><div class="kpi-label">Active Crop Fields</div><div class="kpi-val mono">${cropFields.length}</div><div class="kpi-note">Row crop, hay &amp; orchard</div></div>
      <div class="kpi-tile"><div class="kpi-label">Operations Logged</div><div class="kpi-val mono">${logs.length}</div><div class="kpi-note">Seasonal field entries</div></div>
      <div class="kpi-tile"><div class="kpi-label">Latest Flight</div><div class="kpi-val mono" style="font-size:17px;">${escapeHTML(fmtShort(farmCaptures().slice(-1)[0]?.date))}</div><div class="kpi-note">${escapeHTML(farmCaptures().slice(-1)[0]?.label || '')}</div></div>
    `;

    $('fields-grid').innerHTML = fields.map((f) => `
      <article class="data-card">
        <div class="data-card-body">
          <div class="card-title-row">
            <h3 class="card-title"><span class="field-swatch" style="background:${escapeHTML(f.color)}"></span>${escapeHTML(f.name)}</h3>
            ${statusBadge(f.status)}
          </div>
          <div class="kv-grid">
            <div><div class="kv-label">Crop / Use</div><div class="kv-val">${escapeHTML(f.crop)}</div></div>
            <div><div class="kv-label">Area</div><div class="kv-val mono">${fieldAcres(f, farm).toFixed(1)} ac</div></div>
            <div><div class="kv-label">Stage</div><div class="kv-val">${escapeHTML(f.stage || '—')}</div></div>
            <div><div class="kv-label">Irrigation</div><div class="kv-val">${escapeHTML(f.irrigation || '—')}</div></div>
            <div><div class="kv-label">Soil</div><div class="kv-val">${escapeHTML(f.soil || '—')}</div></div>
            <div><div class="kv-label">Target Yield</div><div class="kv-val mono">${escapeHTML(f.expectedYield || '—')}</div></div>
          </div>
          <p class="insp-sub">${escapeHTML(f.notes || '')}</p>
          <div class="card-actions">
            <button class="btn btn-primary btn-xs fld-map-btn" data-id="${escapeHTML(f.id)}">View on Map</button>
            <button class="btn btn-ghost btn-xs fld-reshape-btn" data-id="${escapeHTML(f.id)}">Reshape</button>
            <button class="btn btn-ghost btn-xs fld-edit-btn" data-id="${escapeHTML(f.id)}">Edit</button>
            <button class="btn btn-ghost btn-xs fld-log-btn" data-id="${escapeHTML(f.id)}">+ Log Activity</button>
            <button class="btn btn-ghost btn-xs fld-del-btn" data-id="${escapeHTML(f.id)}" title="Delete field" style="margin-left:auto;color:var(--danger,#B43F32);"><svg class="ic" style="width:13px;height:13px;"><use href="#ic-trash"/></svg></button>
          </div>
        </div>
      </article>
    `).join('');

    $('fields-grid').querySelectorAll('.fld-map-btn').forEach((b) => b.addEventListener('click', () => {
      state.selectedFieldId = b.dataset.id;
      setView('map');
      const f = farmFields().find((x) => x.id === b.dataset.id);
      if (f) setTimeout(() => {
        if (isGeoMode() && geoMap) geoMap.focusField(f);
        else map.focusField(f);
      }, 60);
    }));
    $('fields-grid').querySelectorAll('.fld-reshape-btn').forEach((b) => b.addEventListener('click', () => {
      const f = farmFields().find((x) => x.id === b.dataset.id);
      if (f) startReshapeField(f);
    }));
    $('fields-grid').querySelectorAll('.fld-edit-btn').forEach((b) => b.addEventListener('click', () => {
      const f = farmFields().find((x) => x.id === b.dataset.id);
      if (f) openFieldModal(f);
    }));
    $('fields-grid').querySelectorAll('.fld-del-btn').forEach((b) => b.addEventListener('click', async () => {
      const fid = b.dataset.id;
      if (state.selectedFieldId === fid) {
        state.selectedFieldId = farmFields().find((x) => x.id !== fid)?.id || null;
      }
      await softDeleteItem('fields', 'fields', fid);
      renderAll();
      toast('Field deleted');
    }));
    $('fields-grid').querySelectorAll('.fld-log-btn').forEach((b) => b.addEventListener('click', () => openCropLogModal(b.dataset.id)));

    $('crop-logs-list').innerHTML = logs.length ? logs.map((l) => {
      const f = fields.find((x) => x.id === l.fieldId);
      return `
        <div class="record-item">
          <div class="record-content">
            <div class="record-title">${escapeHTML(l.activity)} — ${escapeHTML(f?.name || 'Farm')}</div>
            <p class="record-desc">${escapeHTML(l.input || '')}${l.qty ? ` · ${escapeHTML(l.qty)}` : ''}${l.notes ? ` — ${escapeHTML(l.notes)}` : ''}</p>
            <div class="record-meta"><span class="mono">${escapeHTML(fmtDate(l.date))}</span></div>
          </div>
          <button class="btn btn-xs btn-ghost del-clog-btn" data-id="${escapeHTML(l.id)}"><svg class="ic" style="width:13px;height:13px;"><use href="#ic-trash"/></svg></button>
        </div>
      `;
    }).join('') : '<div class="insp-card"><p class="insp-sub">No crop activity logged yet.</p></div>';

    $('crop-logs-list').querySelectorAll('.del-clog-btn').forEach((b) => b.addEventListener('click', async () => {
      await softDeleteItem('cropLogs', 'crop_logs', b.dataset.id);
      renderCropsView();
    }));
  }

  function renderLivestockView() {
    const herds = farmHerds();
    const fields = farmFields();
    const logs = farmLivestockLogs();
    const totalHead = herds.reduce((s, h) => s + Number(h.headCount || 0), 0);
    const cattle = herds.filter((h) => /cattle/i.test(h.species)).reduce((s, h) => s + Number(h.headCount || 0), 0);

    $('livestock-summary').innerHTML = `
      <div class="kpi-tile"><div class="kpi-label">Active Herds &amp; Flocks</div><div class="kpi-val mono">${herds.length}</div><div class="kpi-note">Tracked on aerial paddocks</div></div>
      <div class="kpi-tile"><div class="kpi-label">Total Animals</div><div class="kpi-val mono">${totalHead}</div><div class="kpi-note">${cattle} beef cattle</div></div>
      <div class="kpi-tile"><div class="kpi-label">Next Rotation</div><div class="kpi-val mono" style="font-size:17px;">${escapeHTML(fmtShort(herds.map((h) => h.nextMove).filter(Boolean).sort()[0]))}</div><div class="kpi-note">Upcoming paddock move</div></div>
    `;

    $('livestock-grid').innerHTML = herds.map((h) => {
      const pad = fields.find((f) => f.id === h.paddockId);
      return `
        <article class="data-card">
          <div class="data-card-body">
            <div class="card-title-row">
              <div>
                <h3 class="card-title">${escapeHTML(h.name)}</h3>
                <div class="insp-sub">${escapeHTML(h.species)} · ${escapeHTML(h.breed || '')}</div>
              </div>
              ${statusBadge(h.status)}
            </div>
            <div class="kv-grid">
              <div><div class="kv-label">Count</div><div class="kv-val mono">${h.headCount} head</div></div>
              <div><div class="kv-label">Current Paddock</div><div class="kv-val">${escapeHTML(pad?.name || 'Unassigned')}</div></div>
              <div><div class="kv-label">Last Moved</div><div class="kv-val mono">${escapeHTML(fmtShort(h.lastMoved))}</div></div>
              <div><div class="kv-label">Next Move</div><div class="kv-val mono">${escapeHTML(fmtShort(h.nextMove))}</div></div>
              <div style="grid-column:1/-1;"><div class="kv-label">Water / Fence</div><div class="kv-val">${escapeHTML(h.waterStatus || 'OK')}</div></div>
            </div>
            <p class="insp-sub">${escapeHTML(h.notes || '')}</p>
            <div class="card-actions">
              <button class="btn btn-primary btn-xs herd-map-btn" data-id="${escapeHTML(h.id)}">Show on Map</button>
              <button class="btn btn-ghost btn-xs herd-move-btn" data-id="${escapeHTML(h.id)}">Rotate Paddock</button>
              <button class="btn btn-ghost btn-xs herd-log-btn" data-id="${escapeHTML(h.id)}">+ Health Log</button>
            </div>
          </div>
        </article>
      `;
    }).join('');

    $('livestock-grid').querySelectorAll('.herd-map-btn').forEach((b) => b.addEventListener('click', () => {
      const h = herds.find((x) => x.id === b.dataset.id);
      if (!h) return;
      state.selectedFieldId = h.paddockId || state.selectedFieldId;
      setView('map');
      setTimeout(() => map.focusPoint(h.x, h.y, 2.2), 60);
    }));
    $('livestock-grid').querySelectorAll('.herd-move-btn').forEach((b) => b.addEventListener('click', () => {
      const h = herds.find((x) => x.id === b.dataset.id);
      if (h) openRotateHerdModal(h);
    }));
    $('livestock-grid').querySelectorAll('.herd-log-btn').forEach((b) => b.addEventListener('click', () => {
      const h = herds.find((x) => x.id === b.dataset.id);
      if (h) openLivestockLogModal(h);
    }));

    $('livestock-logs-list').innerHTML = logs.length ? logs.map((l) => {
      const h = herds.find((x) => x.id === l.herdId);
      return `
        <div class="record-item">
          <div class="record-content">
            <div class="record-title">${escapeHTML(l.summary)}</div>
            <p class="record-desc">${escapeHTML(l.detail || '')}</p>
            <div class="record-meta">
              <span class="badge badge-brand">${escapeHTML(l.type)}</span>
              <span>${escapeHTML(h?.name || 'Herd')}</span>
              <span class="mono">${escapeHTML(fmtDate(l.date))}</span>
            </div>
          </div>
        </div>
      `;
    }).join('') : '<div class="insp-card"><p class="insp-sub">No grazing or health logs recorded yet.</p></div>';
  }

  function renderNotesView() {
    const f = state.notesFilter;
    const obsAll = farmObs();
    const obsFiltered = f === 'tasks' ? [] : obsAll.filter((o) => {
      if (f === 'open') return o.status !== 'resolved';
      if (f === 'resolved') return o.status === 'resolved';
      return true;
    });

    const fields = farmFields();
    $('observations-list').innerHTML = obsFiltered.length ? obsFiltered.map((o) => {
      const fld = fields.find((x) => x.id === o.fieldId);
      const mediaList = getObsMedia(o);
      return `
        <div class="record-item${o.status === 'resolved' ? ' done' : ''}">
          <div class="record-content">
            <div class="record-title">${escapeHTML(o.title)}</div>
            <p class="record-desc">${escapeHTML(o.notes)}</p>
            <div class="record-meta">
              ${statusBadge(o.status === 'resolved' ? 'resolved' : o.severity, o.status === 'resolved' ? 'Resolved' : severityLabel(o.severity))}
              <span>${escapeHTML(o.category)}</span>
              ${fld ? `<span>· ${escapeHTML(fld.name)}</span>` : ''}
              <span class="mono">· ${escapeHTML(fmtDate(o.date))}</span>
              ${mediaList.length ? `<span>· ${mediaList.length} media</span>` : ''}
            </div>
            ${renderObsMediaStrip(o, true)}
          </div>
          <div style="display:flex;flex-direction:column;gap:5px;align-items:flex-end;">
            <div style="display:flex;gap:4px;">
              <button class="btn btn-xs btn-primary obs-locate-btn" data-id="${escapeHTML(o.id)}">Locate</button>
              <button class="btn btn-xs btn-ghost obs-edit-btn" data-oid="${escapeHTML(o.id)}">Edit</button>
            </div>
            <button class="btn btn-xs btn-ghost obs-add-photo-btn" data-oid="${escapeHTML(o.id)}">+ Media</button>
            <div style="display:flex;gap:4px;">
              <button class="btn btn-xs btn-ghost obs-res-btn" data-id="${escapeHTML(o.id)}">${o.status === 'resolved' ? 'Reopen' : 'Done'}</button>
              <button class="btn btn-xs btn-ghost obs-del-btn" data-oid="${escapeHTML(o.id)}" title="Delete pin" style="color:var(--danger,#B43F32);"><svg class="ic" style="width:13px;height:13px;"><use href="#ic-trash"/></svg></button>
            </div>
          </div>
        </div>
      `;
    }).join('') : '<div class="insp-card"><p class="insp-sub">No matching aerial observations.</p></div>';

    $('observations-list').querySelectorAll('.obs-photo-open').forEach((el) => el.addEventListener('click', () => {
      const o = obsAll.find((x) => x.id === el.dataset.oid);
      if (o) openObsPhotoModal(o, Number(el.dataset.midx || 0));
    }));
    $('observations-list').querySelectorAll('.obs-edit-btn').forEach((b) => b.addEventListener('click', () => {
      const o = state.data.observations.find((x) => x.id === b.dataset.oid);
      if (o) openObsEditModal(o);
    }));
    $('observations-list').querySelectorAll('.obs-add-photo-btn').forEach((b) => b.addEventListener('click', () => {
      const o = state.data.observations.find((x) => x.id === b.dataset.oid);
      if (o) pickAndAttachObsPhoto(o);
    }));
    $('observations-list').querySelectorAll('.obs-del-btn').forEach((b) => b.addEventListener('click', async () => {
      await deleteObsPin(b.dataset.oid);
    }));
    $('observations-list').querySelectorAll('.obs-locate-btn').forEach((b) => b.addEventListener('click', () => {
      const o = obsAll.find((x) => x.id === b.dataset.id);
      if (!o) return;
      state.selectedObsId = o.id;
      if (o.captureId) state.primaryCaptureId = o.captureId;
      setView('map');
      setTimeout(() => {
        if (isGeoMode() && geoMap && o.lat != null && o.lon != null) geoMap.focusLatLng(o.lat, o.lon, 18);
        else if (o.x != null && o.y != null) map.focusPoint(o.x, o.y, 2.3);
      }, 60);
    }));
    $('observations-list').querySelectorAll('.obs-res-btn').forEach((b) => b.addEventListener('click', async () => {
      const o = state.data.observations.find((x) => x.id === b.dataset.id);
      if (!o) return;
      o.status = o.status === 'resolved' ? 'open' : 'resolved';
      o.updatedAt = new Date().toISOString();
      await persist();
      renderAll();
    }));

    const tasks = farmTasks().filter((t) => {
      if (f === 'open') return !t.done;
      if (f === 'resolved') return t.done;
      return true;
    });
    $('tasks-list').innerHTML = tasks.length ? tasks.map((t) => {
      const fld = fields.find((x) => x.id === t.fieldId);
      return `
        <div class="record-item${t.done ? ' done' : ''}">
          <button class="record-check${t.done ? ' checked' : ''}" data-tid="${escapeHTML(t.id)}" aria-label="Toggle task complete">
            ${t.done ? '<svg class="ic"><use href="#ic-check"/></svg>' : ''}
          </button>
          <div class="record-content">
            <div class="record-title">${escapeHTML(t.title)}</div>
            ${t.notes ? `<p class="record-desc">${escapeHTML(t.notes)}</p>` : ''}
            <div class="record-meta">
              ${statusBadge(t.priority === 'high' ? 'urgent' : t.priority === 'medium' ? 'watch' : 'healthy', t.priority)}
              <span>${escapeHTML(t.category || 'General')}</span>
              ${fld ? `<span>· ${escapeHTML(fld.name)}</span>` : ''}
              ${t.due ? `<span class="mono">· Due ${escapeHTML(fmtShort(t.due))}</span>` : ''}
            </div>
          </div>
          <button class="btn btn-xs btn-ghost del-task-btn" data-id="${escapeHTML(t.id)}"><svg class="ic" style="width:13px;height:13px;"><use href="#ic-trash"/></svg></button>
        </div>
      `;
    }).join('') : '<div class="insp-card"><p class="insp-sub">No tasks in this filter.</p></div>';

    $('tasks-list').querySelectorAll('.record-check').forEach((b) => b.addEventListener('click', async () => {
      const t = state.data.tasks.find((x) => x.id === b.dataset.tid);
      if (!t) return;
      t.done = !t.done;
      t.updatedAt = new Date().toISOString();
      await persist();
      renderAll();
    }));
    $('tasks-list').querySelectorAll('.del-task-btn').forEach((b) => b.addEventListener('click', async () => {
      await softDeleteItem('tasks', 'tasks', b.dataset.id);
      renderAll();
    }));
  }

  function renderAllMapUI() {
    syncMap();
    renderTimelineDock();
    renderInspector();
    renderTopbar();
  }

  function renderAll() {
    renderTopbar();
    renderAllMapUI();
    renderTimelineView();
    renderCropsView();
    renderLivestockView();
    renderNotesView();
  }

  /* ==================== NAVIGATION & MODES ==================== */
  function setView(viewName) {
    state.view = viewName;
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));
    document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === viewName));
    if (viewName === 'map') {
      requestAnimationFrame(() => map._sizeLayers());
    } else if (viewName === 'timeline') renderTimelineView();
    else if (viewName === 'crops') renderCropsView();
    else if (viewName === 'livestock') renderLivestockView();
    else if (viewName === 'notes') renderNotesView();
  }

  function setCompareMode(mode) {
    document.querySelectorAll('[data-compare-mode]').forEach((b) => b.classList.toggle('active', b.dataset.compareMode === mode));
    map.setCompareMode(mode);
    const bar = $('dock-compare-bar');
    bar.hidden = mode === 'single';
    $('blend-slider-wrap').hidden = mode !== 'blend';
    const hints = {
      split: 'Drag the white vertical divider on the map to compare dates',
      blend: 'Slide opacity to crossfade between aerial dates',
      side: 'Pan or zoom either map — both views stay synchronized'
    };
    $('compare-hint').textContent = hints[mode] || '';
    if (mode !== 'single' && state.compareCaptureId === state.primaryCaptureId) {
      const other = farmCaptures().find((c) => c.id !== state.primaryCaptureId);
      if (other) state.compareCaptureId = other.id;
    }
    renderAllMapUI();
  }

  function startTimelapse() {
    const caps = farmCaptures();
    if (caps.length < 2) return;
    state.playing = true;
    $('play-icon').innerHTML = '<use href="#ic-pause"/>';
    $('btn-play').setAttribute('aria-label', 'Pause timelapse');
    if (map.compareMode !== 'single') setCompareMode('single');
    state.playTimer = setInterval(() => {
      const list = farmCaptures();
      const idx = list.findIndex((c) => c.id === state.primaryCaptureId);
      const next = list[(idx + 1) % list.length];
      state.primaryCaptureId = next.id;
      renderAllMapUI();
    }, 1500);
  }

  function stopTimelapse() {
    state.playing = false;
    clearInterval(state.playTimer);
    state.playTimer = null;
    $('play-icon').innerHTML = '<use href="#ic-play"/>';
    $('btn-play').setAttribute('aria-label', 'Play timelapse');
  }

  function updateEditBanner(pts, isGeo) {
    if (!pts || pts.length < 3) return;
    const ac = isGeo
      ? window.AcrelineStorage.geoPolygonAcres(pts)
      : fieldAcres({ points: pts }, activeFarm());
    const el = $(isGeo ? 'geo-tool-banner-text' : 'tool-banner-text');
    if (el) {
      el.textContent = `Drag corners · ${ac.toFixed(1)} ac · Tap + to add · 2× tap corner to remove`;
    }
  }

  function refreshMapSizes() {
    requestAnimationFrame(() => {
      if (isGeoMode() && geoMap) geoMap.invalidate();
      else map?._sizeLayers();
    });
  }

  function openInspector() {
    const el = $('inspector');
    if (!el) return;
    el.style.display = '';
    el.classList.remove('collapsed');
    el.classList.add('open');
    refreshMapSizes();
  }

  function closeInspector() {
    const el = $('inspector');
    if (!el) return;
    if (window.innerWidth <= 860) {
      el.classList.remove('open');
    } else {
      el.style.display = '';
      el.classList.add('collapsed');
    }
    refreshMapSizes();
  }

  function toggleInspector() {
    const el = $('inspector');
    if (!el) return;
    if (window.innerWidth <= 860) {
      el.classList.toggle('open');
    } else {
      el.style.display = '';
      el.classList.toggle('collapsed');
    }
    refreshMapSizes();
  }

  function startReshapeField(field) {
    if (!field) return;
    const useGeo = isGeoMode() && geoMap && field.geoPoints && field.geoPoints.length >= 3;
    const useFlat = !useGeo && field.points && field.points.length >= 3;
    if (!useGeo && !useFlat) {
      toast('This field needs at least 3 outline points to reshape');
      return;
    }
    state.selectedFieldId = field.id;
    setView('map');
    if (window.innerWidth <= 860) closeInspector();
    if (useGeo) {
      setGeoTool('edit');
      geoMap.startEditField(field);
    } else {
      activateTool('edit');
      map.startEditField(field);
    }
  }

  function setGeoTool(tool) {
    if (!geoMap) return;
    geoMap.setTool(tool);
    ['btn-geo-pin', 'btn-geo-draw', 'btn-geo-measure'].forEach((id) => $(id)?.classList.remove('active'));
    const banner = $('geo-tool-banner');
    const done = $('geo-done-btn');
    $('geo-undo-btn').hidden = true;
    done.hidden = true;
    done.textContent = 'Finish';
    if (tool === 'pan') { banner.hidden = true; return; }
    banner.hidden = false;
    if (tool === 'pin') {
      $('btn-geo-pin')?.classList.add('active');
      $('geo-tool-banner-text').textContent = 'Tap satellite map to drop a GPS observation pin';
    } else if (tool === 'draw') {
      $('btn-geo-draw')?.classList.add('active');
      $('geo-tool-banner-text').textContent = 'Tap field corners on satellite map (min 3 points)';
      $('geo-undo-btn').hidden = false;
      done.hidden = false;
    } else if (tool === 'edit') {
      $('geo-undo-btn').hidden = false;
      done.hidden = false;
      done.textContent = 'Save';
    } else if (tool === 'measure') {
      $('btn-geo-measure')?.classList.add('active');
      $('geo-tool-banner-text').textContent = 'Tap two points to measure ground distance';
      $('geo-undo-btn').hidden = false;
    }
  }

  function activateTool(tool) {
    setView('map');
    if (isGeoMode() && geoMap) {
      setGeoTool(tool);
      return;
    }
    map.setTool(tool);
    ['btn-tool-pin', 'btn-tool-draw', 'btn-tool-measure'].forEach((id) => $(id).classList.remove('active'));
    const banner = $('tool-banner');
    const undo = $('tool-undo-btn');
    const done = $('tool-done-btn');
    undo.hidden = true;
    done.hidden = true;
    done.textContent = 'Finish';

    if (tool === 'pan') {
      banner.hidden = true;
      return;
    }
    banner.hidden = false;
    if (tool === 'pin') {
      $('btn-tool-pin').classList.add('active');
      $('tool-banner-text').textContent = 'Tap anywhere on the aerial map to drop an observation pin';
    } else if (tool === 'draw') {
      $('btn-tool-draw').classList.add('active');
      $('tool-banner-text').textContent = 'Tap boundary corners around the field (min 3 points)';
      undo.hidden = false;
      done.hidden = false;
    } else if (tool === 'edit') {
      undo.hidden = false;
      done.hidden = false;
      done.textContent = 'Save';
    } else if (tool === 'measure') {
      $('btn-tool-measure').classList.add('active');
      $('tool-banner-text').textContent = 'Tap two points to measure ground distance';
      undo.hidden = false;
    }
  }

  /* ==================== MODALS ==================== */
  function openModal(title, html, onReady) {
    $('modal-title').textContent = title;
    $('modal-body').innerHTML = html;
    $('modal-backdrop').hidden = false;
    onReady?.($('modal-body'));
  }

  function closeModal() {
    $('modal-backdrop').hidden = true;
    $('modal-body').innerHTML = '';
  }

  function processDroneFile(file, optimize) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = async () => {
        const rawUrl = reader.result;
        const exif = window.AcrelineExif ? await window.AcrelineExif.readExif(file) : {};
        const img = new Image();
        img.onerror = () => resolve({ file, exif, src: rawUrl, thumb: rawUrl, w: 0, h: 0 });
        img.onload = () => {
          let src = rawUrl;
          const maxDim = 2200;
          if (optimize && Math.max(img.width, img.height) > maxDim) {
            const scale = maxDim / Math.max(img.width, img.height);
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(img.width * scale);
            canvas.height = Math.round(img.height * scale);
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            src = canvas.toDataURL('image/jpeg', 0.86);
          }
          const tCanvas = document.createElement('canvas');
          tCanvas.width = 320;
          tCanvas.height = Math.round((img.height / img.width) * 320) || 180;
          tCanvas.getContext('2d').drawImage(img, 0, 0, tCanvas.width, tCanvas.height);
          const thumb = tCanvas.toDataURL('image/jpeg', 0.78);
          resolve({ file, exif, src, thumb, w: img.width, h: img.height });
        };
        img.src = rawUrl;
      };
      reader.readAsDataURL(file);
    });
  }

  function openUploadModal(preloadedFiles) {
    let items = [];
    const today = new Date().toISOString().slice(0, 10);

    openModal('Add Drone Photos or Videos', `
      <div class="dropzone" id="cap-dropzone">
        <svg class="ic" style="width:28px;height:28px;color:var(--brand);margin-bottom:4px;"><use href="#ic-drone"/></svg>
        <div style="font-weight:700;">Drop drone photos or videos here, browse SD card, or capture</div>
        <div style="font-size:12px;color:var(--ink-2);margin-top:2px;">Supports JPG, PNG, WebP, MP4, MOV, WebM (videos up to 50 MB) · Auto-reads photo EXIF date, drone model &amp; GPS</div>
        <input type="file" id="cap-file-input" accept="image/*,video/*" multiple hidden />
        <img id="cap-preview" class="dropzone-preview" hidden alt="Drone media preview" />
        <div id="cap-exif-badge" class="badge badge-brand" hidden style="margin-top:8px;"></div>
      </div>
      <label id="cap-optimize-wrap" style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--ink-2);cursor:pointer;">
        <input type="checkbox" id="cap-optimize" checked style="accent-color:var(--brand);" />
        <span>Optimize very large photos (max 2200px) so they save fast &amp; work offline on iPhone/Android</span>
      </label>
      <div class="form-grid">
        <div class="field-group"><label for="cap-date">Capture Date</label><input id="cap-date" type="date" class="input" value="${today}" /></div>
        <div class="field-group"><label for="cap-label">Label / Stage</label><input id="cap-label" class="input" placeholder="e.g. Post-Storm Check" value="Drone Survey" /></div>
        <div class="field-group"><label for="cap-source">Drone / Source</label><input id="cap-source" class="input" list="drone-sources" value="Drone Orthomosaic" placeholder="e.g. DJI Mavic 3E" />
          <datalist id="drone-sources">
            <option value="DJI Mavic 3E Orthomosaic"></option>
            <option value="DJI Mini 4 Pro"></option>
            <option value="DJI Air 3"></option>
            <option value="Drone Orthomosaic"></option>
            <option value="Drone Video Flyover"></option>
            <option value="Satellite Export"></option>
            <option value="Fixed-Wing Survey"></option>
          </datalist>
        </div>
        <div class="field-group"><label for="cap-alt">Altitude (ft)</label><input id="cap-alt" type="number" class="input" value="350" /></div>
        <div class="field-group"><label for="cap-rain">30-Day Rain (in)</label><input id="cap-rain" type="number" step="0.1" class="input" placeholder="Optional" /></div>
        <div class="field-group"><label for="cap-temp">Temp (°F)</label><input id="cap-temp" type="number" class="input" placeholder="Optional" /></div>
        <div class="field-group full"><label for="cap-notes">Flight Notes</label><textarea id="cap-notes" class="input" placeholder="Observations, cloud cover, irrigation status, GPS notes…"></textarea></div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" id="m-cancel">Cancel</button>
        <button class="btn btn-ghost" id="m-save-align" title="Open in transparent Blend mode with alignment sliders">Save &amp; Align on Map</button>
        <button class="btn btn-primary" id="m-save">Add to Timeline</button>
      </div>
    `, (root) => {
      const dz = root.querySelector('#cap-dropzone');
      const fi = root.querySelector('#cap-file-input');
      const prev = root.querySelector('#cap-preview');
      const badge = root.querySelector('#cap-exif-badge');
      const optBox = root.querySelector('#cap-optimize');
      const optWrap = root.querySelector('#cap-optimize-wrap');
      const alignBtn = root.querySelector('#m-save-align');

      const handleFiles = async (fileList) => {
        const valid = Array.from(fileList || []).filter((f) => f && (f.type.startsWith('image/') || isVideoFile(f)));
        if (!valid.length) return;
        badge.hidden = false;
        badge.textContent = valid.length === 1 ? 'Processing media…' : `Processing ${valid.length} drone files…`;
        items = [];
        for (const f of valid) {
          if (isVideoFile(f)) {
            try {
              items.push(await processVideoFile(f));
            } catch (err) {
              toast(err.message || `Could not read video "${f.name}"`);
            }
          } else {
            items.push(await processDroneFile(f, optBox.checked));
          }
        }
        if (!items.length) {
          prev.hidden = true;
          badge.hidden = true;
          return;
        }
        const first = items[0];
        const hasImage = items.some((it) => !it.isVideo);
        const videoCount = items.filter((it) => it.isVideo).length;
        prev.src = first.thumb || first.src;
        prev.hidden = false;
        if (optWrap) optWrap.hidden = !hasImage;
        if (alignBtn) alignBtn.hidden = !hasImage;

        const ex = first.exif || {};
        if (ex.date) root.querySelector('#cap-date').value = ex.date;
        if (ex.camera) root.querySelector('#cap-source').value = ex.camera;
        else if (first.isVideo && !hasImage) root.querySelector('#cap-source').value = 'Drone Video Flyover';
        if (ex.altitudeFt) root.querySelector('#cap-alt').value = String(ex.altitudeFt);
        if (items.length === 1 && first.file?.name) {
          const clean = first.file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
          if (clean && clean.length <= 36) root.querySelector('#cap-label').value = clean;
        }

        const bits = [];
        if (items.length > 1) bits.push(`${items.length} files ready (${videoCount ? `${videoCount} video` : 'photos'})`);
        else if (first.isVideo) bits.push('Video');
        if (first.isVideo && first.durationSec) bits.push(formatDuration(first.durationSec));
        if (first.isVideo && first.sizeBytes) bits.push(formatFileMB(first.sizeBytes));
        if (first.w && first.h) bits.push(`${first.w}×${first.h}px`);
        if (ex.camera) bits.push(ex.camera);
        if (ex.date) bits.push(ex.date);
        if (ex.coords) bits.push(`GPS ${ex.coords}`);
        badge.textContent = bits.length ? `Detected: ${bits.join(' · ')}` : 'Ready to import';
      };

      dz.addEventListener('click', () => fi.click());
      fi.addEventListener('change', (e) => handleFiles(e.target.files));
      dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
      dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
      dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('dragover'); handleFiles(e.dataTransfer.files); });

      if (preloadedFiles && preloadedFiles.length) {
        handleFiles(preloadedFiles);
      }

      const saveItems = async (alignAfter) => {
        if (!items.length) {
          toast('Please select one or more drone photos or videos first');
          return;
        }
        const prevCapId = state.primaryCaptureId;
        const baseDate = root.querySelector('#cap-date').value || today;
        const baseLabel = root.querySelector('#cap-label').value.trim() || 'Drone Survey';
        const baseSource = root.querySelector('#cap-source').value.trim() || 'Drone Photo';
        const baseAlt = Number(root.querySelector('#cap-alt').value) || 350;
        const baseRain = root.querySelector('#cap-rain').value ? Number(root.querySelector('#cap-rain').value) : null;
        const baseTemp = root.querySelector('#cap-temp').value ? Number(root.querySelector('#cap-temp').value) : null;
        const baseNotes = root.querySelector('#cap-notes').value.trim();

        let lastId = null;
        let lastIsVideo = false;
        let videoSavedCount = 0;

        for (let idx = 0; idx < items.length; idx++) {
          const it = items[idx];
          const id = uid('cap');
          const d = it.exif?.date || baseDate;
          const gpsNote = it.exif?.coords ? `GPS: ${it.exif.coords}` : '';
          const noteJoined = [baseNotes, gpsNote].filter(Boolean).join(' · ');
          const cleanName = it.file?.name?.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
          const cap = {
            id,
            farmId: activeFarm().id,
            date: d,
            shortDate: fmtShort(d),
            label: items.length > 1 ? (cleanName || `${baseLabel} ${idx + 1}`) : baseLabel,
            source: it.exif?.camera || baseSource,
            altitudeFt: it.exif?.altitudeFt || baseAlt,
            gsdCm: 2.6,
            rainfallIn: baseRain,
            tempF: baseTemp,
            src: it.isVideo ? it.src : it.src,
            thumb: it.thumb || (it.isVideo ? VIDEO_POSTER_SVG : it.src),
            mediaType: it.isVideo ? 'video' : 'image',
            fileExt: it.isVideo ? it.ext : undefined,
            durationSec: it.isVideo ? it.durationSec : undefined,
            notes: noteJoined,
            lat: it.exif?.lat ?? activeFarm().centerLat ?? null,
            lon: it.exif?.lon ?? activeFarm().centerLon ?? null,
            ownerUserId: activeFarm()?.ownerUserId || null,
            offsetX: 0, offsetY: 0, scale: 1, rotation: 0,
            updatedAt: new Date().toISOString()
          };
          if (it.isVideo) {
            await window.AcrelineStorage.putMediaBlob(id, it.blob);
            videoSavedCount++;
          }
          state.data.captures.push(cap);
          lastId = cap.id;
          lastIsVideo = Boolean(it.isVideo);
        }

        state.primaryCaptureId = lastId;
        state.fieldScoreCache.clear();
        await persist();
        closeModal();
        setView('map');
        if (alignAfter && !lastIsVideo && prevCapId && prevCapId !== lastId) {
          state.compareCaptureId = prevCapId;
          state.itab = 'flight';
          syncInspectorTabs();
          setCompareMode('blend');
          openInspector();
          toast('Slide opacity, offset, scale & rotation to align your drone photo');
        } else {
          if (lastIsVideo) {
            state.itab = 'flight';
            syncInspectorTabs();
            openInspector();
          }
          renderAll();
          if (items.length > 1) toast(`Added ${items.length} aerial files to timeline`);
          else if (videoSavedCount) toast('Drone video saved offline to timeline');
          else toast('Drone photo saved offline to timeline');
        }
      };

      root.querySelector('#m-cancel').addEventListener('click', closeModal);
      root.querySelector('#m-save').addEventListener('click', () => saveItems(false));
      root.querySelector('#m-save-align').addEventListener('click', () => saveItems(true));
    });
  }

  function openFieldModal(existing, newPoints, isGeo = false) {
    const isEdit = Boolean(existing);
    const farm = activeFarm();
    const estAcres = newPoints
      ? (isGeo ? window.AcrelineStorage.geoPolygonAcres(newPoints) : fieldAcres({ points: newPoints }, farm)).toFixed(1)
      : (existing ? fieldAcres(existing, farm).toFixed(1) : '—');
    openModal(isEdit ? 'Edit Field Boundary' : `Save New Field (${estAcres} ac)`, `
      <div class="form-grid">
        <div class="field-group full"><label for="f-name">Field / Paddock Name</label><input id="f-name" class="input" value="${escapeHTML(existing?.name || '')}" placeholder="e.g. West Hay Strip" /></div>
        <div class="field-group"><label for="f-kind">Land Use</label>
          <select id="f-kind" class="input">
            <option value="crop" ${existing?.kind === 'crop' ? 'selected' : ''}>Crop Field</option>
            <option value="pasture" ${existing?.kind === 'pasture' ? 'selected' : ''}>Livestock Pasture</option>
            <option value="water" ${existing?.kind === 'water' ? 'selected' : ''}>Pond / Water</option>
          </select>
        </div>
        <div class="field-group"><label for="f-status">Status</label>
          <select id="f-status" class="input">
            <option value="healthy" ${existing?.status === 'healthy' ? 'selected' : ''}>Healthy</option>
            <option value="watch" ${existing?.status === 'watch' ? 'selected' : ''}>Watch</option>
            <option value="urgent" ${existing?.status === 'urgent' ? 'selected' : ''}>Urgent</option>
            <option value="water" ${existing?.status === 'water' ? 'selected' : ''}>Water</option>
          </select>
        </div>
        <div class="field-group"><label for="f-crop">Crop / Forage</label><input id="f-crop" class="input" value="${escapeHTML(existing?.crop || '')}" placeholder="e.g. Winter Wheat" /></div>
        <div class="field-group"><label for="f-variety">Variety</label><input id="f-variety" class="input" value="${escapeHTML(existing?.variety || '')}" placeholder="Optional" /></div>
        <div class="field-group"><label for="f-irrig">Irrigation</label><input id="f-irrig" class="input" value="${escapeHTML(existing?.irrigation || 'Dryland')}" /></div>
        <div class="field-group"><label for="f-color">Map Color</label><input id="f-color" type="color" class="input" style="height:36px;padding:3px;" value="${escapeHTML(existing?.color || '#4F9E65')}" /></div>
        <div class="field-group full"><label for="f-notes">Notes</label><textarea id="f-notes" class="input">${escapeHTML(existing?.notes || '')}</textarea></div>
      </div>
      <div class="modal-actions">
        ${isEdit ? `<button class="btn btn-danger" id="m-del" style="margin-right:auto;">Delete</button>` : ''}
        ${isEdit ? `<button class="btn btn-ghost" id="m-reshape">Reshape Outline</button>` : ''}
        <button class="btn btn-ghost" id="m-cancel">Cancel</button>
        <button class="btn btn-primary" id="m-save">${isEdit ? 'Save Changes' : 'Save Field'}</button>
      </div>
    `, (root) => {
      root.querySelector('#m-cancel').addEventListener('click', closeModal);
      root.querySelector('#m-reshape')?.addEventListener('click', () => {
        closeModal();
        startReshapeField(existing);
      });
      root.querySelector('#m-del')?.addEventListener('click', async () => {
        const fid = existing.id;
        if (state.selectedFieldId === fid) {
          state.selectedFieldId = farmFields().find((f) => f.id !== fid)?.id || null;
        }
        await softDeleteItem('fields', 'fields', fid);
        closeModal();
        renderAll();
        toast('Field deleted');
      });
      root.querySelector('#m-save').addEventListener('click', async () => {
        const name = root.querySelector('#f-name').value.trim() || 'Untitled Field';
        if (isEdit) {
          existing.name = name;
          existing.kind = root.querySelector('#f-kind').value;
          existing.status = root.querySelector('#f-status').value;
          existing.crop = root.querySelector('#f-crop').value.trim();
          existing.variety = root.querySelector('#f-variety').value.trim();
          existing.irrigation = root.querySelector('#f-irrig').value.trim();
          existing.color = root.querySelector('#f-color').value;
          existing.notes = root.querySelector('#f-notes').value.trim();
          existing.updatedAt = new Date().toISOString();
        } else {
          const nf = {
            id: uid('fld'),
            farmId: farm.id,
            ownerUserId: farm?.ownerUserId || null,
            name,
            kind: root.querySelector('#f-kind').value,
            status: root.querySelector('#f-status').value,
            crop: root.querySelector('#f-crop').value.trim() || 'Mixed',
            variety: root.querySelector('#f-variety').value.trim(),
            stage: 'Mapped',
            irrigation: root.querySelector('#f-irrig').value.trim(),
            soil: 'Unclassified',
            expectedYield: '—',
            color: root.querySelector('#f-color').value,
            notes: root.querySelector('#f-notes').value.trim(),
            points: isGeo ? [] : newPoints,
            geoPoints: isGeo ? newPoints : [],
            updatedAt: new Date().toISOString()
          };
          state.data.fields.push(nf);
          state.selectedFieldId = nf.id;
        }
        await persist();
        closeModal();
        renderAll();
        toast(isEdit ? 'Field updated' : 'New field mapped');
      });
    });
  }

  function compressFieldPhoto(file, maxDim = 1280) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => {
        const rawUrl = reader.result;
        const img = new Image();
        img.onerror = () => resolve(rawUrl);
        img.onload = () => {
          const w = img.width;
          const h = img.height;
          if (!w || !h) { resolve(rawUrl); return; }
          const scale = Math.max(w, h) > maxDim ? maxDim / Math.max(w, h) : 1;
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(w * scale);
          canvas.height = Math.round(h * scale);
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.82));
        };
        img.src = rawUrl;
      };
      reader.readAsDataURL(file);
    });
  }

  function pickAndAttachObsPhoto(obs, onDone) {
    if (isCurrentFarmReadOnly()) {
      toast('View-only farm — cannot add media');
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*,video/*';
    input.multiple = true;
    input.onchange = async (e) => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      const list = getObsMedia(obs);
      let added = 0;
      toast(files.length > 1 ? `Attaching ${files.length} files…` : 'Attaching media…');
      for (const file of files) {
        const mid = uid('m');
        if (isVideoFile(file)) {
          try {
            const res = await processVideoFile(file);
            const blobKey = `${obs.id}_${mid}`;
            await window.AcrelineStorage.putMediaBlob(blobKey, res.blob);
            list.push({
              id: mid,
              blobKey,
              src: res.src,
              thumb: res.thumb || VIDEO_POSTER_SVG,
              ext: res.ext,
              durationSec: res.durationSec,
              mediaType: 'video',
              path: null
            });
            added++;
          } catch (err) {
            toast(err.message || `Could not attach "${file.name}"`);
          }
        } else {
          try {
            const src = await compressFieldPhoto(file, 1280);
            list.push({
              id: mid,
              src,
              thumb: null,
              ext: 'jpg',
              durationSec: null,
              mediaType: 'image',
              path: null
            });
            added++;
          } catch {
            toast(`Could not read "${file.name}"`);
          }
        }
      }
      if (!added) return;
      syncObsLegacyMedia(obs);
      obs.ownerUserId = obs.ownerUserId || activeFarm()?.ownerUserId || null;
      obs.updatedAt = new Date().toISOString();
      await persist();
      renderAll();
      toast(added > 1 ? `Added ${added} items to pin` : 'Added to pin');
      if (onDone) onDone(list.length - 1);
    };
    input.click();
  }

  function openObsPhotoModal(obs, initialIdx = 0) {
    const list = getObsMedia(obs);
    let idx = Math.max(0, Math.min(list.length - 1, Number(initialIdx) || 0));

    const renderBody = (root) => {
      const cur = list[idx] || null;
      const isVid = cur ? (cur.mediaType === 'video' || window.AcrelineStorage?.isVideoUrl?.(cur.path || cur.src)) : false;
      const durLabel = isVid && cur?.durationSec ? formatDuration(cur.durationSec) : '';
      const mediaHTML = cur
        ? (isVid
          ? (cur.src
            ? `<video class="video-player-full" controls playsinline autoplay src="${escapeHTML(cur.src)}" poster="${escapeHTML(cur.thumb || VIDEO_POSTER_SVG)}"></video>`
            : `<p class="insp-sub">Video isn't loaded locally yet. Tap Sync to stream it from the cloud.</p>`)
          : (cur.src
            ? `<img class="obs-photo-full" src="${escapeHTML(cur.src)}" alt="${escapeHTML(obs.title)}" />`
            : `<p class="insp-sub">Photo isn't loaded locally yet. Tap Sync to load it.</p>`))
        : `<p class="insp-sub">No photos or videos attached yet.</p>`;

      const thumbsHTML = list.length > 1 ? `
        <div class="obs-gallery-thumbs">
          ${list.map((m, i) => {
            const mVid = m.mediaType === 'video' || window.AcrelineStorage?.isVideoUrl?.(m.path || m.src);
            const tSrc = mVid ? (m.thumb || VIDEO_POSTER_SVG) : (m.src || VIDEO_POSTER_SVG);
            return `
              <button type="button" class="obs-gallery-thumb${i === idx ? ' active' : ''}" data-gidx="${i}">
                <img src="${escapeHTML(tSrc)}" alt="Item ${i + 1}" />
                ${mVid ? '<span class="video-badge" style="padding:1px 4px;font-size:8px;"><svg class="ic" style="width:8px;height:8px;"><use href="#ic-play"/></svg></span>' : ''}
              </button>`;
          }).join('')}
        </div>` : '';

      root.innerHTML = `
        ${mediaHTML}
        ${thumbsHTML}
        <div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:4px;">
            ${statusBadge(obs.status === 'resolved' ? 'resolved' : obs.severity, obs.status === 'resolved' ? 'Resolved' : severityLabel(obs.severity))}
            <span class="insp-sub" style="margin:0;">${escapeHTML(obs.category)} · ${escapeHTML(fmtDate(obs.date))}${list.length ? ` · ${idx + 1}/${list.length}` : ''}${durLabel ? ` · ${escapeHTML(durLabel)}` : ''}</span>
          </div>
          ${obs.notes ? `<p class="insp-sub" style="margin:4px 0 0;">${escapeHTML(obs.notes)}</p>` : ''}
          ${isCurrentFarmReadOnly() ? '' : `
            <div class="form-grid" style="margin-top:8px;">
              <div class="field-group"><label for="op-cat">Category</label>
                <select id="op-cat" class="input">${obsCategoryOptionsHTML(obs.category)}</select>
              </div>
              <div class="field-group"><label for="op-sev">Severity</label>
                <select id="op-sev" class="input">${obsSeverityOptionsHTML(obs.severity)}</select>
              </div>
            </div>
          `}
        </div>
        <div class="modal-actions" style="flex-wrap:wrap;">
          <button class="btn btn-danger" id="op-del-pin" style="margin-right:auto;">Delete Pin</button>
          <button class="btn btn-ghost" id="op-edit-pin">Edit Details</button>
          ${cur ? `<button class="btn btn-ghost" id="op-remove">Remove ${isVid ? 'Video' : 'Photo'}</button>` : ''}
          <button class="btn btn-ghost" id="op-add-media">+ Add Photo / Video</button>
          <button class="btn btn-primary" id="m-cancel">Done</button>
        </div>
      `;

      root.querySelector('#m-cancel').addEventListener('click', closeModal);
      root.querySelector('#op-edit-pin')?.addEventListener('click', () => {
        closeModal();
        openObsEditModal(obs);
      });
      root.querySelector('#op-cat')?.addEventListener('change', async (e) => {
        obs.category = e.target.value;
        obs.updatedAt = new Date().toISOString();
        await persist();
        renderAll();
        renderBody(root);
        toast(`Category set to ${obs.category}`);
      });
      root.querySelector('#op-sev')?.addEventListener('change', async (e) => {
        obs.severity = e.target.value;
        obs.updatedAt = new Date().toISOString();
        await persist();
        renderAll();
        renderBody(root);
        toast(`Severity set to ${severityLabel(obs.severity)}`);
      });
      root.querySelector('#op-del-pin')?.addEventListener('click', async () => {
        closeModal();
        await deleteObsPin(obs.id);
      });
      root.querySelector('#op-add-media')?.addEventListener('click', () => {
        pickAndAttachObsPhoto(obs, (newIdx) => {
          idx = newIdx;
          renderBody(root);
        });
      });
      root.querySelectorAll('.obs-gallery-thumb').forEach((btn) => {
        btn.addEventListener('click', () => {
          idx = Number(btn.dataset.gidx || 0);
          renderBody(root);
        });
      });
      root.querySelector('#op-remove')?.addEventListener('click', async () => {
        if (!cur) return;
        if (cur.blobKey) await window.AcrelineStorage?.deleteMediaBlob?.(cur.blobKey);
        if (cur.id) await window.AcrelineStorage?.deleteMediaBlob?.(cur.id);
        list.splice(idx, 1);
        syncObsLegacyMedia(obs);
        obs.updatedAt = new Date().toISOString();
        await persist();
        renderAll();
        if (idx >= list.length) idx = Math.max(0, list.length - 1);
        toast(isVid ? 'Removed video from pin' : 'Removed photo from pin');
        if (!list.length) closeModal();
        else renderBody(root);
      });
    };

    openModal(obs.title || 'Field Pin Media', '<div></div>', renderBody);
  }

  function openObsEditModal(obs) {
    if (!obs) return;
    if (isCurrentFarmReadOnly()) {
      openObsPhotoModal(obs, 0);
      return;
    }
    const fields = farmFields();
    const renderForm = (root) => {
      const mediaList = getObsMedia(obs);
      root.innerHTML = `
        <div class="form-grid">
          <div class="field-group full"><label for="oe-title">Observation Title</label><input id="oe-title" class="input" value="${escapeHTML(obs.title || '')}" placeholder="e.g. Leaky valve or broken fence" /></div>
          <div class="field-group"><label for="oe-cat">Category</label>
            <select id="oe-cat" class="input">${obsCategoryOptionsHTML(obs.category)}</select>
          </div>
          <div class="field-group"><label for="oe-sev">Severity</label>
            <select id="oe-sev" class="input">${obsSeverityOptionsHTML(obs.severity)}</select>
          </div>
          <div class="field-group"><label for="oe-status">Status</label>
            <select id="oe-status" class="input">
              <option value="open" ${obs.status !== 'resolved' ? 'selected' : ''}>Open</option>
              <option value="resolved" ${obs.status === 'resolved' ? 'selected' : ''}>Resolved</option>
            </select>
          </div>
          <div class="field-group"><label for="oe-date">Date</label><input id="oe-date" type="date" class="input" value="${escapeHTML(obs.date || new Date().toISOString().slice(0, 10))}" /></div>
          <div class="field-group full"><label for="oe-field">Linked Field</label>
            <select id="oe-field" class="input"><option value="">General Farm</option>${fields.map((f) => `<option value="${escapeHTML(f.id)}" ${f.id === obs.fieldId ? 'selected' : ''}>${escapeHTML(f.name)}</option>`).join('')}</select>
          </div>
          <div class="field-group full"><label for="oe-notes">Field Notes</label><textarea id="oe-notes" class="input" placeholder="What did you spot here?">${escapeHTML(obs.notes || '')}</textarea></div>
          <div class="field-group full">
            <label>Photos &amp; Videos (${mediaList.length})</label>
            <div class="obs-attach-row">
              <button type="button" class="btn btn-ghost btn-sm" id="oe-add-media">
                <svg class="ic"><use href="#ic-camera"/></svg>
                <span>+ Add Photos / Videos</span>
              </button>
              <span class="insp-sub" style="margin:0;font-size:11.5px;">Drag this pin on the map to move it.</span>
            </div>
            ${renderObsMediaStrip(obs, true)}
          </div>
        </div>
        <div class="modal-actions" style="flex-wrap:wrap;">
          <button class="btn btn-danger" id="oe-del" style="margin-right:auto;">Delete Pin</button>
          <button class="btn btn-ghost" id="m-cancel">Cancel</button>
          <button class="btn btn-primary" id="m-save">Save Changes</button>
        </div>
      `;

      root.querySelector('#m-cancel').addEventListener('click', closeModal);
      root.querySelector('#oe-del').addEventListener('click', async () => {
        closeModal();
        await deleteObsPin(obs.id);
      });
      root.querySelector('#oe-add-media').addEventListener('click', () => {
        const draftTitle = root.querySelector('#oe-title').value;
        const draftCat = root.querySelector('#oe-cat').value;
        const draftSev = root.querySelector('#oe-sev').value;
        const draftStatus = root.querySelector('#oe-status').value;
        const draftDate = root.querySelector('#oe-date').value;
        const draftField = root.querySelector('#oe-field').value;
        const draftNotes = root.querySelector('#oe-notes').value;
        pickAndAttachObsPhoto(obs, () => {
          obs.title = draftTitle;
          obs.category = draftCat;
          obs.severity = draftSev;
          obs.status = draftStatus;
          obs.date = draftDate;
          obs.fieldId = draftField || null;
          obs.notes = draftNotes;
          renderForm(root);
        });
      });
      root.querySelectorAll('.obs-photo-open').forEach((el) => {
        el.addEventListener('click', () => openObsPhotoModal(obs, Number(el.dataset.midx || 0)));
      });
      root.querySelector('#m-save').addEventListener('click', async () => {
        obs.title = root.querySelector('#oe-title').value.trim() || 'Field Observation';
        obs.category = root.querySelector('#oe-cat').value;
        obs.severity = root.querySelector('#oe-sev').value;
        obs.status = root.querySelector('#oe-status').value;
        obs.date = root.querySelector('#oe-date').value || obs.date;
        obs.fieldId = root.querySelector('#oe-field').value || null;
        obs.notes = root.querySelector('#oe-notes').value.trim();
        obs.updatedAt = new Date().toISOString();
        await persist();
        closeModal();
        renderAll();
        toast('Pin updated');
      });
    };

    openModal('Edit Observation Pin', '<div></div>', renderForm);
  }

  function openNewObsModal(pt, isGeo = false) {
    const fields = farmFields();
    const matched = !isGeo ? fields.find((f) => f.points?.length >= 3 && window.AcrelineStorage.pointInPolygon(pt, f.points)) : null;
    const cap = currentCapture();
    let attachedItems = []; // [{ id, isVideo, blob?, src, thumb?, ext, durationSec?, sizeBytes? }]

    openModal(isGeo ? 'Drop GPS Observation Pin' : 'Drop Aerial Observation Pin', `
      <div class="form-grid">
        <div class="field-group full"><label for="o-title">Observation Title</label><input id="o-title" class="input" placeholder="e.g. Leaky valve or broken fence" /></div>
        <div class="field-group"><label for="o-cat">Category</label>
          <select id="o-cat" class="input">${obsCategoryOptionsHTML('Irrigation')}</select>
        </div>
        <div class="field-group"><label for="o-sev">Severity</label>
          <select id="o-sev" class="input">${obsSeverityOptionsHTML('watch')}</select>
        </div>
        <div class="field-group full"><label for="o-field">Linked Field</label>
          <select id="o-field" class="input"><option value="">General Farm</option>${fields.map((f) => `<option value="${escapeHTML(f.id)}" ${f.id === matched?.id ? 'selected' : ''}>${escapeHTML(f.name)}</option>`).join('')}</select>
        </div>
        <div class="field-group full"><label for="o-notes">Field Notes</label><textarea id="o-notes" class="input" placeholder="What did you spot here?"></textarea></div>
        <div class="field-group full">
          <label>Ground Photos or Videos (Optional · select multiple · videos up to 50 MB)</label>
          <div class="obs-attach-row">
            <button type="button" class="btn btn-ghost btn-sm" id="o-photo-btn">
              <svg class="ic"><use href="#ic-camera"/></svg>
              <span>Add Photos / Videos</span>
            </button>
            <input type="file" id="o-photo-input" accept="image/*,video/*" multiple hidden />
          </div>
          <div id="o-media-badge" class="badge badge-brand" hidden style="margin-top:6px;"></div>
          <div id="o-preview-grid" class="obs-preview-grid" hidden></div>
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" id="m-cancel">Cancel</button>
        <button class="btn btn-primary" id="m-save">Save Pin</button>
      </div>
    `, (root) => {
      const pInput = root.querySelector('#o-photo-input');
      const pGrid = root.querySelector('#o-preview-grid');
      const pBadge = root.querySelector('#o-media-badge');

      const renderPreviews = () => {
        if (!attachedItems.length) {
          pGrid.hidden = true;
          pGrid.innerHTML = '';
          pBadge.hidden = true;
          return;
        }
        pBadge.hidden = false;
        const vidCount = attachedItems.filter((x) => x.isVideo).length;
        const imgCount = attachedItems.length - vidCount;
        const bits = [];
        if (imgCount) bits.push(`${imgCount} ${imgCount === 1 ? 'photo' : 'photos'}`);
        if (vidCount) bits.push(`${vidCount} ${vidCount === 1 ? 'video' : 'videos'}`);
        pBadge.textContent = `${bits.join(' + ')} attached`;

        pGrid.hidden = false;
        pGrid.innerHTML = attachedItems.map((it, i) => `
          <div class="obs-preview-item">
            <img src="${escapeHTML(it.isVideo ? (it.thumb || VIDEO_POSTER_SVG) : it.src)}" alt="Attachment ${i + 1}" />
            ${it.isVideo ? '<span class="video-badge" style="padding:1px 4px;font-size:8px;"><svg class="ic" style="width:8px;height:8px;"><use href="#ic-play"/></svg></span>' : ''}
            <button type="button" class="obs-preview-rm" data-idx="${i}" aria-label="Remove">&times;</button>
          </div>
        `).join('');
        pGrid.querySelectorAll('.obs-preview-rm').forEach((btn) => {
          btn.addEventListener('click', () => {
            attachedItems.splice(Number(btn.dataset.idx), 1);
            renderPreviews();
          });
        });
      };

      root.querySelector('#o-photo-btn').addEventListener('click', () => pInput.click());
      pInput.addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []);
        if (!files.length) return;
        pBadge.hidden = false;
        pBadge.textContent = `Processing ${files.length} file${files.length === 1 ? '' : 's'}…`;
        for (const file of files) {
          const mid = uid('m');
          if (isVideoFile(file)) {
            try {
              const res = await processVideoFile(file);
              attachedItems.push({ id: mid, isVideo: true, blob: res.blob, src: res.src, thumb: res.thumb || VIDEO_POSTER_SVG, ext: res.ext, durationSec: res.durationSec });
            } catch (err) {
              toast(err.message || `Could not read "${file.name}"`);
            }
          } else {
            try {
              const src = await compressFieldPhoto(file, 1280);
              attachedItems.push({ id: mid, isVideo: false, src, thumb: null, ext: 'jpg', durationSec: null });
            } catch {
              toast(`Could not read "${file.name}"`);
            }
          }
        }
        pInput.value = '';
        renderPreviews();
      });

      root.querySelector('#m-cancel').addEventListener('click', closeModal);
      root.querySelector('#m-save').addEventListener('click', async () => {
        const obsId = uid('obs');
        const media = [];
        for (const it of attachedItems) {
          if (it.isVideo) {
            const blobKey = `${obsId}_${it.id}`;
            await window.AcrelineStorage.putMediaBlob(blobKey, it.blob);
            media.push({ id: it.id, blobKey, src: it.src, thumb: it.thumb || VIDEO_POSTER_SVG, ext: it.ext, durationSec: it.durationSec, mediaType: 'video', path: null });
          } else {
            media.push({ id: it.id, src: it.src, thumb: null, ext: 'jpg', durationSec: null, mediaType: 'image', path: null });
          }
        }
        const obs = {
          id: obsId,
          farmId: activeFarm().id,
          ownerUserId: activeFarm()?.ownerUserId || null,
          captureId: cap?.id || null,
          fieldId: root.querySelector('#o-field').value || null,
          title: root.querySelector('#o-title').value.trim() || 'Field Observation',
          category: root.querySelector('#o-cat').value,
          severity: root.querySelector('#o-sev').value,
          status: 'open',
          date: cap?.date || new Date().toISOString().slice(0, 10),
          x: isGeo ? null : pt[0],
          y: isGeo ? null : pt[1],
          lat: isGeo ? pt[0] : null,
          lon: isGeo ? pt[1] : null,
          notes: root.querySelector('#o-notes').value.trim(),
          media,
          updatedAt: new Date().toISOString()
        };
        syncObsLegacyMedia(obs);
        state.data.observations.push(obs);
        state.selectedObsId = obs.id;
        await persist();
        closeModal();
        if (isGeo) $('geo-cancel-btn')?.click();
        else activateTool('pan');
        renderAll();
        toast(media.length ? `Pin saved with ${media.length} attachment${media.length === 1 ? '' : 's'}` : 'Observation pin added to map');
      });
    });
  }

  function openCropLogModal(defaultFieldId) {
    const fields = farmFields();
    openModal('Log Crop Activity', `
      <div class="form-grid">
        <div class="field-group full"><label for="cl-field">Field</label>
          <select id="cl-field" class="input">${fields.map((f) => `<option value="${escapeHTML(f.id)}" ${f.id === defaultFieldId ? 'selected' : ''}>${escapeHTML(f.name)}</option>`).join('')}</select>
        </div>
        <div class="field-group"><label for="cl-date">Date</label><input id="cl-date" type="date" class="input" value="${new Date().toISOString().slice(0, 10)}" /></div>
        <div class="field-group"><label for="cl-act">Activity</label>
          <select id="cl-act" class="input"><option>Seeding</option><option>Irrigation</option><option>Fertilizing</option><option>Spraying</option><option>Scouting</option><option>Tillage</option><option>Baling</option><option>Harvest</option></select>
        </div>
        <div class="field-group"><label for="cl-input">Input / Equipment</label><input id="cl-input" class="input" placeholder="e.g. Urea 46-0-0" /></div>
        <div class="field-group"><label for="cl-qty">Quantity / Yield</label><input id="cl-qty" class="input" placeholder="e.g. 120 lb/ac" /></div>
        <div class="field-group full"><label for="cl-notes">Notes</label><textarea id="cl-notes" class="input"></textarea></div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" id="m-cancel">Cancel</button>
        <button class="btn btn-primary" id="m-save">Save Record</button>
      </div>
    `, (root) => {
      root.querySelector('#m-cancel').addEventListener('click', closeModal);
      root.querySelector('#m-save').addEventListener('click', async () => {
        state.data.cropLogs.push({
          id: uid('clog'),
          farmId: activeFarm().id,
          fieldId: root.querySelector('#cl-field').value,
          date: root.querySelector('#cl-date').value,
          activity: root.querySelector('#cl-act').value,
          input: root.querySelector('#cl-input').value.trim(),
          qty: root.querySelector('#cl-qty').value.trim(),
          notes: root.querySelector('#cl-notes').value.trim()
        });
        await persist();
        closeModal();
        renderAll();
        toast('Crop record saved');
      });
    });
  }

  function openAddHerdModal() {
    const fields = farmFields();
    openModal('Add Livestock Herd / Group', `
      <div class="form-grid">
        <div class="field-group full"><label for="h-name">Herd / Flock Name</label><input id="h-name" class="input" placeholder="e.g. Spring Lambs" /></div>
        <div class="field-group"><label for="h-species">Species</label>
          <select id="h-species" class="input"><option>Beef Cattle</option><option>Dairy Cattle</option><option>Sheep</option><option>Goats</option><option>Poultry</option><option>Horses</option><option>Hogs</option></select>
        </div>
        <div class="field-group"><label for="h-count">Head Count</label><input id="h-count" type="number" class="input" value="25" min="1" /></div>
        <div class="field-group"><label for="h-breed">Breed</label><input id="h-breed" class="input" placeholder="Optional" /></div>
        <div class="field-group"><label for="h-pad">Paddock / Field</label>
          <select id="h-pad" class="input">${fields.map((f) => `<option value="${escapeHTML(f.id)}">${escapeHTML(f.name)}</option>`).join('')}</select>
        </div>
        <div class="field-group full"><label for="h-notes">Notes</label><textarea id="h-notes" class="input" placeholder="Water setup, fencing, body condition…"></textarea></div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" id="m-cancel">Cancel</button>
        <button class="btn btn-primary" id="m-save">Add Herd</button>
      </div>
    `, (root) => {
      root.querySelector('#m-cancel').addEventListener('click', closeModal);
      root.querySelector('#m-save').addEventListener('click', async () => {
        const pad = fields.find((f) => f.id === root.querySelector('#h-pad').value);
        const [x, y] = pad ? window.AcrelineStorage.polygonCentroid(pad.points) : [0.5, 0.5];
        state.data.livestock.push({
          id: uid('herd'),
          farmId: activeFarm().id,
          name: root.querySelector('#h-name').value.trim() || 'Livestock Group',
          species: root.querySelector('#h-species').value,
          breed: root.querySelector('#h-breed').value.trim(),
          headCount: Number(root.querySelector('#h-count').value) || 1,
          paddockId: pad?.id || null,
          status: 'healthy',
          lastMoved: new Date().toISOString().slice(0, 10),
          nextMove: '',
          waterStatus: 'Checked OK',
          x, y,
          notes: root.querySelector('#h-notes').value.trim()
        });
        await persist();
        closeModal();
        renderAll();
        toast('Livestock group added');
      });
    });
  }

  function openRotateHerdModal(herd) {
    const fields = farmFields();
    openModal(`Rotate ${herd.name}`, `
      <div class="form-grid">
        <div class="field-group full"><label for="r-pad">Move to Paddock</label>
          <select id="r-pad" class="input">${fields.map((f) => `<option value="${escapeHTML(f.id)}" ${f.id === herd.paddockId ? 'selected' : ''}>${escapeHTML(f.name)}</option>`).join('')}</select>
        </div>
        <div class="field-group"><label for="r-date">Move Date</label><input id="r-date" type="date" class="input" value="${new Date().toISOString().slice(0, 10)}" /></div>
        <div class="field-group"><label for="r-next">Next Planned Move</label><input id="r-next" type="date" class="input" value="${escapeHTML(herd.nextMove || '')}" /></div>
        <div class="field-group full"><label for="r-water">Water / Fence Check</label><input id="r-water" class="input" value="${escapeHTML(herd.waterStatus || 'OK')}" /></div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" id="m-cancel">Cancel</button>
        <button class="btn btn-primary" id="m-save">Record Move</button>
      </div>
    `, (root) => {
      root.querySelector('#m-cancel').addEventListener('click', closeModal);
      root.querySelector('#m-save').addEventListener('click', async () => {
        const pad = fields.find((f) => f.id === root.querySelector('#r-pad').value);
        herd.paddockId = pad?.id || null;
        herd.lastMoved = root.querySelector('#r-date').value;
        herd.nextMove = root.querySelector('#r-next').value;
        herd.waterStatus = root.querySelector('#r-water').value.trim();
        if (pad) {
          const [cx, cy] = window.AcrelineStorage.polygonCentroid(pad.points);
          herd.x = cx;
          herd.y = cy;
        }
        state.data.livestockLogs.push({
          id: uid('llog'),
          farmId: activeFarm().id,
          herdId: herd.id,
          date: herd.lastMoved,
          type: 'Rotation',
          summary: `Rotated ${herd.name} to ${pad?.name || 'new paddock'}`,
          detail: herd.waterStatus
        });
        await persist();
        closeModal();
        renderAll();
        toast(`Moved ${herd.name}`);
      });
    });
  }

  function openLivestockLogModal(herd) {
    openModal(`Log Entry — ${herd.name}`, `
      <div class="form-grid">
        <div class="field-group"><label for="ll-date">Date</label><input id="ll-date" type="date" class="input" value="${new Date().toISOString().slice(0, 10)}" /></div>
        <div class="field-group"><label for="ll-type">Type</label>
          <select id="ll-type" class="input"><option>Health Check</option><option>Vaccination</option><option>Weight / BCS</option><option>Feed / Mineral</option><option>Calving / Birth</option><option>Fence Check</option></select>
        </div>
        <div class="field-group full"><label for="ll-sum">Summary</label><input id="ll-sum" class="input" placeholder="e.g. Spring booster vaccines" /></div>
        <div class="field-group full"><label for="ll-det">Details</label><textarea id="ll-det" class="input"></textarea></div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" id="m-cancel">Cancel</button>
        <button class="btn btn-primary" id="m-save">Save Log</button>
      </div>
    `, (root) => {
      root.querySelector('#m-cancel').addEventListener('click', closeModal);
      root.querySelector('#m-save').addEventListener('click', async () => {
        state.data.livestockLogs.push({
          id: uid('llog'),
          farmId: activeFarm().id,
          herdId: herd.id,
          date: root.querySelector('#ll-date').value,
          type: root.querySelector('#ll-type').value,
          summary: root.querySelector('#ll-sum').value.trim() || 'Herd entry',
          detail: root.querySelector('#ll-det').value.trim()
        });
        await persist();
        closeModal();
        renderAll();
        toast('Livestock log saved');
      });
    });
  }

  function openTaskModal() {
    const fields = farmFields();
    openModal('New Farm Task', `
      <div class="form-grid">
        <div class="field-group full"><label for="t-title">Task Title</label><input id="t-title" class="input" placeholder="e.g. Check north culvert after rain" /></div>
        <div class="field-group"><label for="t-cat">Category</label>
          <select id="t-cat" class="input"><option>Irrigation</option><option>Livestock</option><option>Harvest</option><option>Drainage</option><option>Water</option><option>Repair</option></select>
        </div>
        <div class="field-group"><label for="t-pri">Priority</label>
          <select id="t-pri" class="input"><option value="medium">Medium</option><option value="high">High</option><option value="low">Low</option></select>
        </div>
        <div class="field-group"><label for="t-field">Field</label>
          <select id="t-field" class="input"><option value="">General Farm</option>${fields.map((f) => `<option value="${escapeHTML(f.id)}">${escapeHTML(f.name)}</option>`).join('')}</select>
        </div>
        <div class="field-group"><label for="t-due">Due Date</label><input id="t-due" type="date" class="input" value="${new Date().toISOString().slice(0, 10)}" /></div>
        <div class="field-group full"><label for="t-notes">Notes</label><textarea id="t-notes" class="input"></textarea></div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" id="m-cancel">Cancel</button>
        <button class="btn btn-primary" id="m-save">Add Task</button>
      </div>
    `, (root) => {
      root.querySelector('#m-cancel').addEventListener('click', closeModal);
      root.querySelector('#m-save').addEventListener('click', async () => {
        state.data.tasks.push({
          id: uid('tsk'),
          farmId: activeFarm().id,
          fieldId: root.querySelector('#t-field').value || null,
          title: root.querySelector('#t-title').value.trim() || 'Farm Task',
          category: root.querySelector('#t-cat').value,
          priority: root.querySelector('#t-pri').value,
          due: root.querySelector('#t-due').value,
          done: false,
          notes: root.querySelector('#t-notes').value.trim()
        });
        await persist();
        closeModal();
        renderAll();
        toast('Task added');
      });
    });
  }

  function openEditFarmModal(farm) {
    if (!farm) return;
    if (isCurrentFarmReadOnly()) {
      toast('View-only farm — cannot rename');
      return;
    }
    const sess = window.AcrelineCloud?.getSession?.();
    const myUid = sess?.user?.id || null;
    const isOwnerOrPhoto = !farm.ownerUserId || !myUid || farm.ownerUserId === myUid || isPhotographer();
    const liveCount = state.data.farms.filter((f) => !f.deleted).length;
    const canDelete = !farm.isDemo && isOwnerOrPhoto && liveCount > 1;
    let confirmDel = false;

    openModal('Rename / Edit Farm', `
      <div class="form-grid">
        <div class="field-group full"><label for="ef-name">Farm Name</label><input id="ef-name" class="input" value="${escapeHTML(farm.name || '')}" placeholder="e.g. Ridgeview Acres" /></div>
        ${farm.isDemo ? '' : `
          <div class="field-group full">
            <label for="ef-search">Find New Address / Location</label>
            <div style="display:flex;gap:6px;">
              <input id="ef-search" class="input" placeholder="Address, town, county, or zip code" />
              <button type="button" class="btn btn-ghost btn-sm" id="ef-search-btn">Find</button>
              <button type="button" class="btn btn-ghost btn-sm" id="ef-gps-btn" title="Use my current GPS location"><svg class="ic"><use href="#ic-gps"/></svg></button>
            </div>
            <div id="ef-results" class="search-results" style="margin-top:6px;"></div>
          </div>
          <div class="field-group"><label for="ef-lat">Latitude</label><input id="ef-lat" type="number" step="0.00001" class="input mono" value="${farm.centerLat != null ? escapeHTML(String(farm.centerLat)) : ''}" placeholder="e.g. 44.9182" /></div>
          <div class="field-group"><label for="ef-lon">Longitude</label><input id="ef-lon" type="number" step="0.00001" class="input mono" value="${farm.centerLon != null ? escapeHTML(String(farm.centerLon)) : ''}" placeholder="e.g. -123.0411" /></div>
        `}
        <div class="field-group full"><label for="ef-loc">Location / Label (Optional)</label><input id="ef-loc" class="input" value="${escapeHTML(farm.location || '')}" placeholder="e.g. Salem, OR" /></div>
        <div class="field-group full"><label for="ef-notes">Farm Notes</label><textarea id="ef-notes" class="input" placeholder="Acreage notes, gate codes, reminders…">${escapeHTML(farm.notes || '')}</textarea></div>
      </div>
      <div class="modal-actions" style="flex-wrap:wrap;">
        ${canDelete ? `<button class="btn btn-danger" id="ef-del" style="margin-right:auto;">Delete Farm</button>` : ''}
        <button class="btn btn-ghost" id="m-cancel">Cancel</button>
        <button class="btn btn-primary" id="m-save">Save Changes</button>
      </div>
    `, (root) => {
      const resultsEl = root.querySelector('#ef-results');
      const latEl = root.querySelector('#ef-lat');
      const lonEl = root.querySelector('#ef-lon');
      const locEl = root.querySelector('#ef-loc');

      root.querySelector('#ef-search')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); root.querySelector('#ef-search-btn')?.click(); }
      });

      root.querySelector('#ef-search-btn')?.addEventListener('click', async () => {
        const q = root.querySelector('#ef-search').value.trim();
        if (!q) return;
        resultsEl.innerHTML = '<div class="insp-sub">Searching map locations…</div>';
        try {
          const hits = await window.AcrelineGeo.searchLocation(q);
          if (!hits.length) {
            resultsEl.innerHTML = '<div class="insp-sub">No matches found — try a nearby town or enter latitude/longitude directly.</div>';
            return;
          }
          resultsEl.innerHTML = hits.map((h, i) => `<button type="button" class="search-result-btn" data-hi="${i}">${escapeHTML(h.name)}</button>`).join('');
          resultsEl.querySelectorAll('.search-result-btn').forEach((b) => b.addEventListener('click', () => {
            const hit = hits[Number(b.dataset.hi)];
            latEl.value = hit.lat.toFixed(5);
            lonEl.value = hit.lon.toFixed(5);
            locEl.value = hit.name.split(',').slice(0, 2).join(',').trim();
            resultsEl.innerHTML = `<div class="badge badge-healthy">Selected: ${hit.lat.toFixed(4)}, ${hit.lon.toFixed(4)}</div>`;
          }));
        } catch {
          resultsEl.innerHTML = '<div class="insp-sub">Location search unavailable offline — use GPS or enter coordinates.</div>';
        }
      });

      root.querySelector('#ef-gps-btn')?.addEventListener('click', () => {
        if (!('geolocation' in navigator)) { toast('GPS unavailable in this browser'); return; }
        resultsEl.innerHTML = '<div class="insp-sub">Getting your GPS coordinates…</div>';
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const lat = pos.coords.latitude;
            const lon = pos.coords.longitude;
            latEl.value = lat.toFixed(5);
            lonEl.value = lon.toFixed(5);
            resultsEl.innerHTML = `<div class="badge badge-healthy">GPS locked: ${lat.toFixed(4)}, ${lon.toFixed(4)}</div>`;
          },
          (err) => { resultsEl.innerHTML = `<div class="insp-sub">${escapeHTML(err.message)}</div>`; },
          { enableHighAccuracy: true, timeout: 12000 }
        );
      });

      root.querySelector('#m-cancel').addEventListener('click', closeModal);
      const delBtn = root.querySelector('#ef-del');
      delBtn?.addEventListener('click', async () => {
        if (!confirmDel) {
          confirmDel = true;
          delBtn.textContent = 'Tap again to delete';
          return;
        }
        const fid = farm.id;
        await softDeleteItem('farms', 'farms', fid);
        const nextFarm = state.data.farms.find((f) => !f.deleted);
        if (nextFarm) state.data.activeFarmId = nextFarm.id;
        const caps = farmCaptures();
        state.primaryCaptureId = caps[0]?.id || '';
        state.compareCaptureId = caps[caps.length - 1]?.id || '';
        state.selectedFieldId = farmFields()[0]?.id || null;
        await persist();
        closeModal();
        renderAll();
        toast('Farm deleted');
      });
      root.querySelector('#m-save').addEventListener('click', async () => {
        const nextName = root.querySelector('#ef-name').value.trim();
        if (!nextName) { toast('Enter a farm name'); return; }
        let coordsChanged = false;
        if (latEl && lonEl && (latEl.value.trim() || lonEl.value.trim())) {
          const lat = parseFloat(latEl.value);
          const lon = parseFloat(lonEl.value);
          if (!isFinite(lat) || lat < -90 || lat > 90 || !isFinite(lon) || lon < -180 || lon > 180) {
            toast('Enter valid latitude (-90 to 90) and longitude (-180 to 180)');
            return;
          }
          coordsChanged = (farm.centerLat !== lat || farm.centerLon !== lon);
          if (coordsChanged) {
            farm.centerLat = lat;
            farm.centerLon = lon;
            farm.coords = `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(4)}°${lon >= 0 ? 'E' : 'W'}`;
            farm.mapType = 'satellite';
          }
        }
        farm.name = nextName;
        farm.location = locEl.value.trim();
        farm.notes = root.querySelector('#ef-notes').value.trim();
        farm.updatedAt = new Date().toISOString();
        await persist();
        closeModal();
        renderAll();
        if (coordsChanged && geoMap && farm.centerLat != null && farm.centerLon != null) {
          geoMap.focusLatLng(farm.centerLat, farm.centerLon, farm.zoom || 16);
        }
        toast(coordsChanged ? 'Farm details & map location updated' : `Saved changes for "${nextName}"`);
      });
    });
  }

  function openNewFarmModal(targetOwnerUserId) {
    const sub = state.sub;
    const realFarmCount = state.data.farms.filter((f) => !f.isDemo).length;
    if (isBillingEnabled() && !isPhotographer() && sub && sub.isLocked) {
      openPricingModal('Your 14-day free trial ended — choose a plan to add new farms.');
      return;
    }
    if (isBillingEnabled() && !isPhotographer() && sub && sub.isActive && !sub.isOwner && sub.plan === 'basic' && realFarmCount >= 1) {
      openPricingModal('Basic ($10/mo) includes 1 farm. Upgrade to Pro Unlimited ($30/mo) to manage unlimited farms.');
      return;
    }

    let chosenLat = null;
    let chosenLon = null;
    const myUid = window.AcrelineCloud?.getSession()?.user?.id || '';
    const clientSelectHtml = isPhotographer() && state.clients.length ? `
        <div class="field-group full">
          <label for="nf-owner">Assign to Client Portal</label>
          <select id="nf-owner" class="input">
            ${state.clients.map((c) => `<option value="${escapeHTML(c.user_id)}" ${(targetOwnerUserId || myUid) === c.user_id ? 'selected' : ''}>${escapeHTML(c.full_name ? `${c.full_name} (${c.email})` : c.email)}${c.user_id === myUid ? ' — You' : ''}</option>`).join('')}
          </select>
        </div>` : '';

    openModal(isPhotographer() ? 'Create Farm for Client' : 'Add Your Real Farm', `
      <div class="form-grid">
        ${clientSelectHtml}
        <div class="field-group full"><label for="nf-name">Farm Name</label><input id="nf-name" class="input" placeholder="e.g. Ridgeview Acres" /></div>
        <div class="field-group full">
          <label for="nf-search">Find Your Farm on Satellite Map</label>
          <div style="display:flex;gap:6px;">
            <input id="nf-search" class="input" placeholder="Town, county, address, or zip code" />
            <button type="button" class="btn btn-ghost btn-sm" id="nf-search-btn">Find</button>
            <button type="button" class="btn btn-ghost btn-sm" id="nf-gps-btn" title="Use my current GPS location"><svg class="ic"><use href="#ic-gps"/></svg></button>
          </div>
          <div id="nf-results" class="search-results" style="margin-top:6px;"></div>
        </div>
        <div class="field-group"><label for="nf-lat">Latitude</label><input id="nf-lat" type="number" step="0.0001" class="input mono" placeholder="e.g. 44.9182" /></div>
        <div class="field-group"><label for="nf-lon">Longitude</label><input id="nf-lon" type="number" step="0.0001" class="input mono" placeholder="e.g. -123.0411" /></div>
        <div class="field-group"><label for="nf-loc">Region / Notes</label><input id="nf-loc" class="input" placeholder="e.g. Polk County, OR" /></div>
        <div class="field-group"><label for="nf-acres">Est. Acres</label><input id="nf-acres" type="number" class="input" value="160" /></div>
      </div>
      <p class="insp-sub" style="margin:0;">Opens directly on real Esri satellite imagery so you can draw GPS field boundaries, import KML/GeoJSON, track livestock, and overlay EXIF-tagged drone photos.</p>
      <div class="modal-actions">
        <button class="btn btn-ghost" id="m-cancel">Cancel</button>
        <button class="btn btn-primary" id="m-save">Create Real Farm</button>
      </div>
    `, (root) => {
      const resultsEl = root.querySelector('#nf-results');
      const latEl = root.querySelector('#nf-lat');
      const lonEl = root.querySelector('#nf-lon');
      const locEl = root.querySelector('#nf-loc');

      root.querySelector('#nf-search-btn').addEventListener('click', async () => {
        const q = root.querySelector('#nf-search').value.trim();
        if (!q) return;
        resultsEl.innerHTML = '<div class="insp-sub">Searching map locations…</div>';
        try {
          const hits = await window.AcrelineGeo.searchLocation(q);
          if (!hits.length) {
            resultsEl.innerHTML = '<div class="insp-sub">No matches found — try a nearby town or enter latitude/longitude directly.</div>';
            return;
          }
          resultsEl.innerHTML = hits.map((h, i) => `<button type="button" class="search-result-btn" data-hi="${i}">${escapeHTML(h.name)}</button>`).join('');
          resultsEl.querySelectorAll('.search-result-btn').forEach((b) => b.addEventListener('click', () => {
            const hit = hits[Number(b.dataset.hi)];
            chosenLat = hit.lat;
            chosenLon = hit.lon;
            latEl.value = hit.lat.toFixed(5);
            lonEl.value = hit.lon.toFixed(5);
            locEl.value = hit.name.split(',').slice(0, 2).join(',').trim();
            resultsEl.innerHTML = `<div class="badge badge-healthy">Selected: ${hit.lat.toFixed(4)}, ${hit.lon.toFixed(4)}</div>`;
          }));
        } catch {
          resultsEl.innerHTML = '<div class="insp-sub">Location search unavailable offline — use GPS or enter coordinates.</div>';
        }
      });

      root.querySelector('#nf-gps-btn').addEventListener('click', () => {
        if (!('geolocation' in navigator)) { toast('GPS unavailable in this browser'); return; }
        resultsEl.innerHTML = '<div class="insp-sub">Getting your GPS coordinates…</div>';
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            chosenLat = pos.coords.latitude;
            chosenLon = pos.coords.longitude;
            latEl.value = chosenLat.toFixed(5);
            lonEl.value = chosenLon.toFixed(5);
            resultsEl.innerHTML = `<div class="badge badge-healthy">GPS locked: ${chosenLat.toFixed(4)}, ${chosenLon.toFixed(4)}</div>`;
          },
          (err) => { resultsEl.innerHTML = `<div class="insp-sub">${escapeHTML(err.message)}</div>`; },
          { enableHighAccuracy: true, timeout: 12000 }
        );
      });

      root.querySelector('#m-cancel').addEventListener('click', closeModal);
      root.querySelector('#m-save').addEventListener('click', async () => {
        const ac = Number(root.querySelector('#nf-acres').value) || 160;
        const lat = latEl.value ? parseFloat(latEl.value) : (chosenLat ?? 44.9182);
        const lon = lonEl.value ? parseFloat(lonEl.value) : (chosenLon ?? -123.0411);
        const totalSqM = ac * 4046.856;
        const wM = Math.round(Math.sqrt(totalSqM * (16 / 9)));
        const hM = Math.round(wM * (9 / 16));
        const ownerUserId = root.querySelector('#nf-owner')?.value || targetOwnerUserId || myUid || null;
        const farm = {
          id: uid('farm'),
          ownerUserId,
          name: root.querySelector('#nf-name').value.trim() || 'My Farm',
          location: locEl.value.trim(),
          coords: `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(4)}°${lon >= 0 ? 'E' : 'W'}`,
          centerLat: lat,
          centerLon: lon,
          zoom: 16,
          mapType: 'satellite',
          isDemo: false,
          totalAcres: ac,
          widthMeters: wM,
          heightMeters: hM,
          imageWidth: 1344,
          imageHeight: 756,
          notes: '',
          updatedAt: new Date().toISOString()
        };
        state.data.farms.push(farm);
        state.data.activeFarmId = farm.id;
        state.selectedFieldId = null;
        state.primaryCaptureId = '';
        state.compareCaptureId = '';
        localStorage.setItem('acreline_welcomed_v1', '1');
        await persist();
        closeModal();
        setView('map');
        renderAll();
        if (geoMap) {
          geoMap.focusLatLng(lat, lon, 16);
          geoMap.invalidate();
        }
        toast(`Created ${farm.name} on live satellite map`);
      });
    });
  }

  function shareUrlForToken(token) {
    return `${location.origin}${location.pathname}?share=${encodeURIComponent(token)}`;
  }

  async function openShareModal() {
    const cloud = window.AcrelineCloud;
    const sess = cloud?.getSession?.();
    const farm = activeFarm();
    if (!farm) return;

    if (farm.isDemo) {
      openModal('Share Farm', `
        <p class="insp-sub" style="margin:0;">The built-in <strong>Alder Creek Demo Farm</strong> stays local to each device. Switch to your own real farm (top dropdown → <strong>+ New Farm…</strong>) to co-edit by email or create a read-only share link.</p>
        <div class="modal-actions">
          <button class="btn btn-primary" id="m-cancel">Got it</button>
        </div>
      `, (root) => root.querySelector('#m-cancel').addEventListener('click', closeModal));
      return;
    }

    if (!sess?.user?.id || !cloud.isConfigured()) {
      openModal('Share Farm', `
        <p class="insp-sub" style="margin:0;">Sign in with <strong>Cloud Sync</strong> first so Canopy can save your shared team and generate a share link.</p>
        <div class="modal-actions">
          <button class="btn btn-ghost" id="m-cancel">Cancel</button>
          <button class="btn btn-primary" id="sh-open-cloud">Open Cloud Sync</button>
        </div>
      `, (root) => {
        root.querySelector('#m-cancel').addEventListener('click', closeModal);
        root.querySelector('#sh-open-cloud').addEventListener('click', () => { closeModal(); openCloudModal(); });
      });
      return;
    }

    const ownerId = farm.ownerUserId || sess.user.id;
    const canManage = (ownerId === sess.user.id) || isPhotographer();
    if (!canManage) {
      openModal(`Share ${farm.name}`, `
        <p class="insp-sub" style="margin:0;">You have <strong>${farm.shareRole === 'viewer' ? 'view-only' : 'co-editor'}</strong> access to <strong>${escapeHTML(farm.name)}</strong>. Only the farm owner (or photographer) can invite others or manage share links.</p>
        <div class="modal-actions">
          <button class="btn btn-primary" id="m-cancel">Close</button>
        </div>
      `, (root) => root.querySelector('#m-cancel').addEventListener('click', closeModal));
      return;
    }

    const cfg = cloud.getConfig();
    const projMatch = (cfg.url || '').match(/^https?:\/\/([a-z0-9-]+)\.supabase\.co/i);
    const sqlEditorUrl = projMatch ? `https://supabase.com/dashboard/project/${projMatch[1]}/sql/new` : 'https://supabase.com/dashboard';

    openModal(`Share ${farm.name}`, `<p class="insp-sub" style="margin:0;">Loading sharing settings…</p>`, async (root) => {
      let members = [];
      let links = [];
      let setupError = null;
      try {
        [members, links] = await Promise.all([
          cloud.fetchFarmMembers(farm.id, ownerId),
          cloud.fetchShareLinks(farm.id, ownerId)
        ]);
      } catch (err) {
        setupError = err.message || 'Sharing tables not ready yet.';
      }

      if (setupError) {
        root.innerHTML = `
          <div style="padding:11px 12px;border-radius:10px;background:var(--ochre-soft);border:1px solid rgba(185,115,36,0.3);font-size:12.5px;line-height:1.45;">
            <strong>One-time Supabase setup needed:</strong><br/>
            ${escapeHTML(setupError)}
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
            <button class="btn btn-primary btn-sm" id="sh-copy-sql">Copy Sharing SQL</button>
            <a class="btn btn-ghost btn-sm" href="${escapeHTML(sqlEditorUrl)}" target="_blank" rel="noopener">Open SQL Editor</a>
          </div>
          <div class="modal-actions">
            <button class="btn btn-ghost" id="m-cancel">Close</button>
          </div>
        `;
        root.querySelector('#m-cancel').addEventListener('click', closeModal);
        root.querySelector('#sh-copy-sql').addEventListener('click', async () => {
          try {
            const sql = await fetch('./supabase/sharing_schema.sql').then((r) => r.text());
            await navigator.clipboard.writeText(sql);
            toast('Copied sharing_schema.sql — paste & Run in Supabase SQL Editor');
          } catch {
            toast('Could not copy SQL automatically');
          }
        });
        return;
      }

      const renderBody = () => {
        root.innerHTML = `
          <div class="insp-card">
            <div class="section-label" style="margin-bottom:6px;">Share by Email (Co-Edit / View)</div>
            <p class="insp-sub" style="margin:0 0 8px;">Invited people sign in with their email and automatically see <strong>${escapeHTML(farm.name)}</strong> in their farm dropdown.</p>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <input id="sh-email" type="email" class="input" placeholder="partner@farm.com" style="flex:1;min-width:170px;" />
              <select id="sh-role" class="input" style="width:120px;">
                <option value="editor">Can edit</option>
                <option value="viewer">View only</option>
              </select>
              <button class="btn btn-primary btn-sm" id="sh-invite">Invite</button>
            </div>
            <div class="share-member-list">
              ${members.length ? members.map((m) => `
                <div class="share-row">
                  <div class="share-row-info">
                    <div class="share-row-email">${escapeHTML(m.member_email)}</div>
                    <div class="insp-sub" style="margin:0;font-size:11px;">${m.role === 'editor' ? 'Can edit fields, pins, photos & videos' : 'View only — cannot edit or delete'}</div>
                  </div>
                  <select class="input sh-member-role" data-mid="${escapeHTML(m.id)}" style="width:108px;height:30px;font-size:11.5px;">
                    <option value="editor" ${m.role === 'editor' ? 'selected' : ''}>Can edit</option>
                    <option value="viewer" ${m.role === 'viewer' ? 'selected' : ''}>View only</option>
                  </select>
                  <button class="btn btn-xs btn-danger sh-remove-member" data-mid="${escapeHTML(m.id)}">Remove</button>
                </div>
              `).join('') : '<p class="insp-sub" style="margin:4px 0 0;">No one invited yet.</p>'}
            </div>
          </div>

          <div class="insp-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <div>
                <div class="section-label" style="margin:0;">Read-Only View Link</div>
                <p class="insp-sub" style="margin:2px 0 0;">Anyone with this link can view the map, imagery, videos &amp; records — no account required.</p>
              </div>
              <button class="btn btn-primary btn-sm" id="sh-create-link">${links.length ? 'New Link' : 'Create View Link'}</button>
            </div>
            ${links.length ? links.map((l) => {
              const url = shareUrlForToken(l.token);
              return `
                <div class="share-link-box">
                  <input class="input" readonly value="${escapeHTML(url)}" onclick="this.select()" />
                  <button class="btn btn-xs btn-primary sh-copy-link" data-url="${escapeHTML(url)}">Copy</button>
                  <button class="btn btn-xs btn-ghost sh-refresh-link" data-lid="${escapeHTML(l.id)}" title="Re-sign photos & videos for 30 days">Refresh Media</button>
                  <button class="btn btn-xs btn-danger sh-revoke-link" data-lid="${escapeHTML(l.id)}">Revoke</button>
                </div>
              `;
            }).join('') : '<p class="insp-sub" style="margin:8px 0 0;">No active link yet.</p>'}
          </div>

          <div class="modal-actions">
            <button class="btn btn-ghost" id="m-cancel">Done</button>
          </div>
        `;

        root.querySelector('#m-cancel').addEventListener('click', closeModal);
        root.querySelector('#sh-invite').addEventListener('click', async () => {
          const email = root.querySelector('#sh-email').value.trim();
          const role = root.querySelector('#sh-role').value;
          try {
            await cloud.inviteFarmMember(farm.id, ownerId, email, role);
            members = await cloud.fetchFarmMembers(farm.id, ownerId);
            toast(`Shared ${farm.name} with ${email}`);
            renderBody();
          } catch (err) {
            toast(err.message || 'Could not invite email');
          }
        });
        root.querySelectorAll('.sh-member-role').forEach((sel) => {
          sel.addEventListener('change', async () => {
            try {
              await cloud.updateFarmMemberRole(sel.dataset.mid, sel.value);
              const target = members.find((x) => x.id === sel.dataset.mid);
              if (target) target.role = sel.value;
              toast('Updated access level');
              renderBody();
            } catch (err) {
              toast(err.message || 'Could not update role');
            }
          });
        });
        root.querySelectorAll('.sh-remove-member').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await cloud.removeFarmMember(btn.dataset.mid);
              members = members.filter((x) => x.id !== btn.dataset.mid);
              toast('Removed access');
              renderBody();
            } catch (err) {
              toast(err.message || 'Could not remove member');
            }
          });
        });
        root.querySelector('#sh-create-link').addEventListener('click', async () => {
          try {
            toast('Creating share link & signing media…');
            await cloud.createShareLink(state.data, farm.id, ownerId, `${farm.name} — View Only`);
            links = await cloud.fetchShareLinks(farm.id, ownerId);
            toast('Read-only share link ready');
            renderBody();
          } catch (err) {
            toast(err.message || 'Could not create link');
          }
        });
        root.querySelectorAll('.sh-copy-link').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await navigator.clipboard.writeText(btn.dataset.url);
              toast('Copied share link!');
            } catch {
              toast('Select & copy the link box above');
            }
          });
        });
        root.querySelectorAll('.sh-refresh-link').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              toast('Refreshing photo & video links (30 days)…');
              await cloud.refreshShareLinkMedia(btn.dataset.lid, state.data, farm.id);
              toast('Media links refreshed for 30 days');
            } catch (err) {
              toast(err.message || 'Could not refresh media');
            }
          });
        });
        root.querySelectorAll('.sh-revoke-link').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await cloud.revokeShareLink(btn.dataset.lid);
              links = links.filter((x) => x.id !== btn.dataset.lid);
              toast('Revoked view link');
              renderBody();
            } catch (err) {
              toast(err.message || 'Could not revoke link');
            }
          });
        });
      };

      renderBody();
    });
  }

  function openCloudModal() {
    const cloud = window.AcrelineCloud;
    const cfg = cloud.getConfig();
    const sess = cloud.getSession();
    const configured = cloud.isConfigured();
    const projMatch = (cfg.url || '').match(/^https?:\/\/([a-z0-9-]+)\.supabase\.co/i);
    const sqlEditorUrl = projMatch ? `https://supabase.com/dashboard/project/${projMatch[1]}/sql/new` : 'https://supabase.com/dashboard';
    const needsSql = state.lastSyncError && /404|table/i.test(state.lastSyncError);

    openModal('Cloud Sync & Account', `
      ${state.lastSyncError ? `
        <div style="padding:10px 12px;border-radius:10px;background:var(--urgent-soft);border:1px solid rgba(180,63,50,0.28);color:var(--urgent);font-size:12.5px;line-height:1.4;">
          <strong>Sync issue:</strong> ${escapeHTML(state.lastSyncError)}
        </div>
      ` : state.lastSyncTime ? `
        <div style="padding:9px 12px;border-radius:10px;background:var(--healthy-soft);border:1px solid rgba(40,117,73,0.25);color:var(--healthy);font-size:12.5px;">
          <strong>Synced cleanly</strong> at ${escapeHTML(state.lastSyncTime)}
        </div>
      ` : configured ? `
        <div style="padding:9px 12px;border-radius:10px;background:var(--healthy-soft);border:1px solid rgba(40,117,73,0.25);color:var(--healthy);font-size:12.5px;">
          <strong>Connected to Canopy Cloud</strong> — just sign in on each device to sync.
        </div>
      ` : ''}

      ${sess?.user ? `
        <div class="insp-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div>
              <div style="font-weight:700;">Signed in as ${escapeHTML(sess.user.email)}</div>
              <div class="insp-sub">Role: <strong>${escapeHTML(state.profile?.role || 'not loaded')}</strong> · <span class="mono">v23</span>${window.__canopyProfileError ? ` · <span style="color:var(--urgent);">${escapeHTML(window.__canopyProfileError)}</span>` : ''}</div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${isPhotographer() ? `<button class="btn btn-primary btn-sm" id="sb-open-studio">Open Studio</button>` : ''}
              <button class="btn btn-ghost btn-sm" id="sb-open-share"><svg class="ic" style="width:13px;height:13px;"><use href="#ic-share"/></svg>Share Farm</button>
              <button class="btn ${isPhotographer() ? 'btn-ghost' : 'btn-primary'} btn-sm" id="sb-sync-now">Sync Now</button>
              ${isBillingEnabled() ? `<button class="btn btn-ghost btn-sm" id="sb-plans-btn">Plans</button>` : ''}
              <button class="btn btn-ghost btn-sm" id="sb-signout">Sign Out</button>
            </div>
          </div>
          ${!isPhotographer() ? `
            <div style="margin-top:9px;padding:8px 10px;border-radius:8px;background:var(--ochre-soft);font-size:11.5px;color:var(--ink);">
              Want <strong>Studio</strong> mode on this account? Run this in Supabase SQL Editor, then tap <strong>Sync Now</strong>:
              <div style="margin-top:5px;display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                <code style="font-size:10.5px;word-break:break-all;">update public.profiles set role = 'photographer' where lower(email) = lower('${escapeHTML(sess.user.email)}');</code>
                <button class="btn btn-xs btn-primary" id="sb-copy-role-sql">Copy</button>
              </div>
            </div>
          ` : ''}
        </div>
      ` : `
        <div class="insp-card">
          <div class="section-label" style="margin-bottom:8px;">Sign In / Create Account</div>
          <div class="form-grid">
            <div class="field-group"><label for="sb-email">Email</label><input id="sb-email" type="email" class="input" placeholder="you@farm.com" /></div>
            <div class="field-group"><label for="sb-pass">Password</label><input id="sb-pass" type="password" class="input" placeholder="Min 6 characters" /></div>
          </div>
          <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
            <button class="btn btn-primary btn-sm" id="sb-signin">Sign In</button>
            <button class="btn btn-ghost btn-sm" id="sb-signup">Create Account</button>
          </div>
          <p class="insp-sub" id="sb-auth-msg" style="margin-top:8px;"></p>
        </div>
      `}

      <details class="insp-card" ${needsSql || !configured ? 'open' : ''}>
        <summary style="cursor:pointer;font-weight:700;font-size:12.5px;color:var(--ink-2);">One-Time Database Setup (SQL Tables)</summary>
        <p class="insp-sub" style="margin:8px 0;">Use these 1-tap buttons to copy setup SQL for your Supabase SQL Editor.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-xs btn-primary" id="sb-copy-sql">Copy Base SQL</button>
          <button class="btn btn-xs btn-ghost" id="sb-copy-photo-sql">Copy Photographer SQL</button>
          <a class="btn btn-xs btn-ghost" href="${escapeHTML(sqlEditorUrl)}" target="_blank" rel="noopener" style="text-decoration:none;">Open My SQL Editor</a>
        </div>
        <p class="insp-sub" id="sb-sql-msg" style="margin:6px 0 0;font-size:11.5px;"></p>
      </details>

      <details class="insp-card" ${!configured ? 'open' : ''}>
        <summary style="cursor:pointer;font-weight:700;font-size:12.5px;color:var(--ink-2);">Connection Settings</summary>
        <div class="form-grid" style="margin-top:8px;">
          <div class="field-group full"><label for="sb-url">Project URL</label><input id="sb-url" class="input mono" value="${escapeHTML(cfg.url)}" placeholder="https://xxxx.supabase.co" /></div>
          <div class="field-group full"><label for="sb-key">Publishable / Anon Key</label><input id="sb-key" class="input mono" value="${escapeHTML(cfg.anonKey)}" placeholder="sb_publishable_... or eyJ..." /></div>
        </div>
        <div style="display:flex;justify-content:flex-end;margin-top:8px;">
          <button class="btn btn-xs btn-primary" id="sb-save-cfg">Save Connection</button>
        </div>
      </details>

      <div class="modal-actions">
        <button class="btn btn-ghost" id="m-cancel">Close</button>
      </div>
    `, (root) => {
      root.querySelector('#m-cancel').addEventListener('click', closeModal);

      root.querySelector('#sb-copy-sql').addEventListener('click', async () => {
        const msg = root.querySelector('#sb-sql-msg');
        try {
          const res = await fetch('./supabase/schema.sql');
          const sql = await res.text();
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(sql);
            msg.textContent = 'Copied! Now click "Open My SQL Editor", paste, and hit Run.';
          } else {
            msg.innerHTML = `<textarea class="input mono" style="margin-top:6px;height:120px;font-size:11px;">${escapeHTML(sql)}</textarea>`;
          }
        } catch {
          msg.textContent = 'Open supabase/schema.sql in your GitHub repo to copy the setup script.';
        }
      });

      root.querySelector('#sb-copy-photo-sql').addEventListener('click', async () => {
        const msg = root.querySelector('#sb-sql-msg');
        try {
          const res = await fetch('./supabase/photographer_schema.sql');
          const sql = await res.text();
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(sql);
            msg.textContent = 'Photographer SQL copied! Paste into SQL Editor → Run.';
          } else {
            msg.innerHTML = `<textarea class="input mono" style="margin-top:6px;height:120px;font-size:11px;">${escapeHTML(sql)}</textarea>`;
          }
        } catch {
          msg.textContent = 'Open supabase/photographer_schema.sql in GitHub to copy it.';
        }
      });

      root.querySelector('#sb-save-cfg').addEventListener('click', () => {
        const u = root.querySelector('#sb-url').value;
        const k = root.querySelector('#sb-key').value;
        cloud.saveConfig(u, k);
        state.lastSyncError = null;
        toast(cloud.isConfigured() ? 'Supabase connection saved' : 'Cleared cloud settings');
        openCloudModal();
      });

      root.querySelector('#sb-sync-now')?.addEventListener('click', async () => {
        await runCloudSync(true);
        openCloudModal();
      });
      root.querySelector('#sb-open-studio')?.addEventListener('click', () => { closeModal(); openStudioModal(); });
      root.querySelector('#sb-open-share')?.addEventListener('click', () => { closeModal(); openShareModal(); });
      root.querySelector('#sb-copy-role-sql')?.addEventListener('click', async () => {
        const sql = `update public.profiles set role = 'photographer' where lower(email) = lower('${sess.user.email}');`;
        try { await navigator.clipboard.writeText(sql); toast('Copied role SQL — paste into SQL Editor & tap Run'); }
        catch { toast('Long-press the SQL line above to copy'); }
      });
      root.querySelector('#sb-plans-btn')?.addEventListener('click', () => openPricingModal());
      root.querySelector('#sb-signout')?.addEventListener('click', async () => {
        await cloud.signOut();
        state.lastSyncError = null;
        state.sub = null;
        state.profile = null;
        state.clients = [];
        const sb = $('btn-studio');
        if (sb) sb.hidden = true;
        renderTrialBanner();
        updateSyncBadge('local', 'Local');
        toast('Signed out — local offline data kept safely');
        openCloudModal();
      });

      const doAuth = async (mode) => {
        const msg = root.querySelector('#sb-auth-msg');
        if (!cloud.isConfigured()) {
          msg.textContent = 'Save your Supabase Project URL and Publishable Key in Connection Settings first.';
          return;
        }
        const email = root.querySelector('#sb-email').value.trim();
        const pass = root.querySelector('#sb-pass').value;
        if (!email || !pass) { msg.textContent = 'Enter email and password.'; return; }
        msg.textContent = mode === 'up' ? 'Creating account…' : 'Signing in…';
        try {
          const data = mode === 'up' ? await cloud.signUp(email, pass) : await cloud.signIn(email, pass);
          if (mode === 'up' && !data.access_token) {
            msg.textContent = 'Check your email to confirm your account, then sign in.';
            return;
          }
          await runCloudSync(true);
          openCloudModal();
        } catch (err) {
          msg.textContent = err.message || 'Authentication failed.';
        }
      };

      root.querySelector('#sb-signin')?.addEventListener('click', () => doAuth('in'));
      root.querySelector('#sb-signup')?.addEventListener('click', () => doAuth('up'));
    });
  }

  function openPricingModal(reason) {
    const billing = window.CanopyBilling;
    const sub = state.sub || billing?.summarize(null);
    const signedIn = Boolean(window.AcrelineCloud?.getSession()?.user);
    const basic = billing.PLANS.basic;
    const pro = billing.PLANS.pro;

    openModal('Canopy Plans & Billing', `
      ${reason ? `<div style="padding:9px 12px;border-radius:10px;background:var(--ochre-soft);color:var(--ink);font-size:12.5px;"><strong>${escapeHTML(reason)}</strong></div>` : ''}
      <p class="insp-sub" style="margin:0;">Every new farm account starts with a <strong>14-day free trial — no credit card required</strong>. Your farm data is never deleted if a trial ends; subscribe anytime to keep syncing across iPhone, Android, and desktop.</p>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 11px;border-radius:10px;background:var(--surface-muted);border:1px solid var(--border);font-size:12.5px;">
        <span>Current status: <strong>${escapeHTML(signedIn ? sub.planLabel : 'Not signed in (Demo Free)')}</strong></span>
        ${sub.isActive && !sub.isOwner ? `<button class="btn btn-xs btn-ghost" id="bill-portal-btn">Manage / Cancel Billing</button>` : ''}
      </div>

      <div class="pricing-grid">
        <div class="plan-card">
          <div class="plan-head">
            <span class="plan-name">${escapeHTML(basic.name)}</span>
            <span class="plan-price">${escapeHTML(basic.price)}<small>${escapeHTML(basic.period)}</small></span>
          </div>
          <ul class="plan-features">${basic.features.map((f) => `<li>${escapeHTML(f)}</li>`).join('')}</ul>
          <button class="btn ${sub.plan === 'basic' && sub.isActive ? 'btn-ghost' : 'btn-primary'}" id="bill-choose-basic">
            ${sub.plan === 'basic' && sub.isActive ? 'Current Plan' : 'Choose Basic — $10/mo'}
          </button>
        </div>

        <div class="plan-card featured">
          <div class="plan-head">
            <span class="plan-name">${escapeHTML(pro.name)}</span>
            <span class="plan-price">${escapeHTML(pro.price)}<small>${escapeHTML(pro.period)}</small></span>
          </div>
          <ul class="plan-features">${pro.features.map((f) => `<li>${escapeHTML(f)}</li>`).join('')}</ul>
          <button class="btn ${sub.plan === 'pro' && sub.isActive ? 'btn-ghost' : 'btn-primary'}" id="bill-choose-pro">
            ${sub.plan === 'pro' && sub.isActive ? 'Current Plan' : 'Choose Pro — $30/mo'}
          </button>
        </div>
      </div>

      <p class="insp-sub" id="bill-msg" style="margin:0;font-size:12px;"></p>
      <div class="modal-actions">
        ${!signedIn ? `<button class="btn btn-primary" id="bill-start-trial">Start 14-Day Free Trial</button>` : ''}
        <button class="btn btn-ghost" id="m-cancel">Close</button>
      </div>
    `, (root) => {
      const msg = root.querySelector('#bill-msg');
      root.querySelector('#m-cancel').addEventListener('click', closeModal);
      root.querySelector('#bill-start-trial')?.addEventListener('click', openCloudModal);

      const handlePlan = async (plan) => {
        if (!signedIn) { openCloudModal(); return; }
        msg.textContent = 'Opening secure Stripe checkout…';
        try {
          await billing.startCheckout(plan);
        } catch (err) {
          msg.textContent = err.message || 'Could not start checkout.';
        }
      };

      root.querySelector('#bill-choose-basic').addEventListener('click', () => handlePlan('basic'));
      root.querySelector('#bill-choose-pro').addEventListener('click', () => handlePlan('pro'));
      root.querySelector('#bill-portal-btn')?.addEventListener('click', async () => {
        msg.textContent = 'Opening billing portal…';
        try {
          await billing.openPortal();
        } catch (err) {
          msg.textContent = err.message || 'Could not open billing portal.';
        }
      });
    });
  }

  function openStudioModal() {
    const clients = state.clients || [];
    const farms = state.data.farms.filter((f) => !f.isDemo);
    const myUid = window.AcrelineCloud?.getSession()?.user?.id || '';
    const appUrl = 'https://toomuchusernames.github.io/canopy/';

    openModal('Photographer Studio — Client Portals', `
      <p class="insp-sub" style="margin:0;">You're signed in as a <strong>Photographer</strong>. Pick any client's farm to upload fresh drone flights straight into their private Canopy portal.</p>

      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-primary btn-sm" id="st-new-farm">+ New Client Farm</button>
        <button class="btn btn-ghost btn-sm" id="st-copy-invite">Copy Client Invite Text</button>
        <button class="btn btn-ghost btn-sm" id="st-refresh">Refresh Clients</button>
      </div>
      <p class="insp-sub" id="st-msg" style="margin:0;font-size:11.5px;"></p>

      <div class="section-label" style="margin:4px 0 0;">Clients (${clients.length})</div>
      <div class="field-list-compact">
        ${clients.length ? clients.map((c) => {
          const clientFarms = farms.filter((f) => f.ownerUserId === c.user_id);
          const flightCount = state.data.captures.filter((cap) => clientFarms.some((f) => f.id === cap.farmId)).length;
          return `
            <div class="insp-card" style="padding:11px;">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                <div style="min-width:0;">
                  <div style="font-weight:700;font-size:13.5px;">${escapeHTML(c.full_name || c.email)}${c.user_id === myUid ? ' <span class="badge badge-brand">You</span>' : ''}</div>
                  <div class="insp-sub" style="margin:1px 0 0;">${escapeHTML(c.email)} · ${clientFarms.length} ${clientFarms.length === 1 ? 'farm' : 'farms'} · ${flightCount} flights</div>
                </div>
                <button class="btn btn-xs btn-ghost st-add-for" data-uid="${escapeHTML(c.user_id)}">+ Farm</button>
              </div>
              ${clientFarms.length ? `
                <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px;">
                  ${clientFarms.map((f) => `
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:6px 8px;border-radius:8px;background:var(--surface);border:1px solid var(--border);">
                      <span style="font-weight:600;font-size:12.5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHTML(f.name)}</span>
                      <div style="display:flex;gap:5px;flex-shrink:0;">
                        <button class="btn btn-xs btn-ghost st-open-farm" data-fid="${escapeHTML(f.id)}">Open</button>
                        <button class="btn btn-xs btn-primary st-upload-farm" data-fid="${escapeHTML(f.id)}">Upload Flight</button>
                      </div>
                    </div>
                  `).join('')}
                </div>
              ` : `<div class="insp-sub" style="margin-top:6px;">No farm created yet — tap <b>+ Farm</b> to map their land.</div>`}
            </div>
          `;
        }).join('') : `<div class="insp-card"><p class="insp-sub" style="margin:0;">No client accounts yet. Send them the invite text so they create a free login on their iPhone or computer!</p></div>`}
      </div>

      <div class="modal-actions">
        <button class="btn btn-ghost" id="m-cancel">Close</button>
      </div>
    `, (root) => {
      root.querySelector('#m-cancel').addEventListener('click', closeModal);
      root.querySelector('#st-new-farm').addEventListener('click', () => { closeModal(); openNewFarmModal(); });
      root.querySelector('#st-refresh').addEventListener('click', async () => {
        root.querySelector('#st-msg').textContent = 'Refreshing client list & farms…';
        await runCloudSync(false);
        openStudioModal();
      });
      root.querySelector('#st-copy-invite').addEventListener('click', async () => {
        const msgText = `Your farm's aerial portal is ready on Canopy!\n\nOpen this link on your iPhone, Android, or computer:\n${appUrl}\n\n1. Tap the Cloud button (top-right)\n2. Create your free login with your email & password\n3. Reply when you're in and I'll upload your drone imagery straight to your map!`;
        const out = root.querySelector('#st-msg');
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(msgText);
            out.textContent = 'Invite text copied — ready to paste into iMessage / SMS / email!';
          } else {
            out.innerHTML = `<textarea class="input" style="margin-top:6px;height:110px;">${escapeHTML(msgText)}</textarea>`;
          }
        } catch {
          out.innerHTML = `<textarea class="input" style="margin-top:6px;height:110px;">${escapeHTML(msgText)}</textarea>`;
        }
      });
      root.querySelectorAll('.st-add-for').forEach((b) => b.addEventListener('click', () => {
        closeModal();
        openNewFarmModal(b.dataset.uid);
      }));
      root.querySelectorAll('.st-open-farm').forEach((b) => b.addEventListener('click', async () => {
        state.data.activeFarmId = b.dataset.fid;
        state.selectedFieldId = farmFields()[0]?.id || null;
        await persist();
        closeModal();
        setView('map');
        renderAll();
        if (isGeoMode() && geoMap) geoMap.fit();
        else map.fit(true);
      }));
      root.querySelectorAll('.st-upload-farm').forEach((b) => b.addEventListener('click', async () => {
        state.data.activeFarmId = b.dataset.fid;
        state.selectedFieldId = farmFields()[0]?.id || null;
        await persist();
        closeModal();
        setView('map');
        renderAll();
        openUploadModal();
      }));
    });
  }

  function openWelcomeModal() {
    openModal('Welcome to Canopy', `
      <p class="insp-sub" style="margin:0;">Track real fields on satellite imagery, align your own drone flights over time, and keep crop &amp; livestock records synced offline on iPhone, Android, and desktop.</p>
      <div class="welcome-hero">
        <button class="welcome-choice" id="w-real">
          <svg class="ic" style="color:var(--brand);width:24px;height:24px;"><use href="#ic-globe"/></svg>
          <strong>Set Up My Real Farm</strong>
          <span>Find your land on live satellite imagery, draw GPS fields, import KML/GeoJSON, and upload drone photos.</span>
        </button>
        <button class="welcome-choice" id="w-demo">
          <svg class="ic" style="color:var(--ochre);width:24px;height:24px;"><use href="#ic-drone"/></svg>
          <strong>Explore Demo Farm</strong>
          <span>Tour Alder Creek Farm with 5 aligned seasonal aerial flights, split compare, and live canopy trends.</span>
        </button>
      </div>
    `, (root) => {
      root.querySelector('#w-real').addEventListener('click', () => {
        localStorage.setItem('acreline_welcomed_v1', '1');
        closeModal();
        openNewFarmModal();
      });
      root.querySelector('#w-demo').addEventListener('click', () => {
        localStorage.setItem('acreline_welcomed_v1', '1');
        closeModal();
      });
    });
  }

  function openInstallOptionsModal() {
    openModal('Install & App Options', `
      <p class="insp-sub" style="margin:0;">Canopy is a cross-platform Progressive Web App — install it once to your home screen or desktop for full-screen offline use in the field.</p>
      ${state.deferredInstallPrompt ? `<button class="btn btn-primary" id="pwa-install-now">Install Canopy App Now</button>` : ''}
      <div class="install-step">
        <div class="install-icon-box"><svg class="ic"><use href="#ic-phone"/></svg></div>
        <div><strong>iPhone / iPad (Safari)</strong><span>Tap Share (square with arrow) → <b>Add to Home Screen</b>. Launches full-screen with offline aerial maps.</span></div>
      </div>
      <div class="install-step">
        <div class="install-icon-box"><svg class="ic"><use href="#ic-phone"/></svg></div>
        <div><strong>Android (Chrome / Edge)</strong><span>Tap the menu (⋮) → <b>Install app</b> or <b>Add to Home screen</b>.</span></div>
      </div>
      <div class="install-step">
        <div class="install-icon-box"><svg class="ic"><use href="#ic-fit"/></svg></div>
        <div><strong>Mac / Windows / Chromebook</strong><span>Click the install icon in the browser address bar to run Canopy in its own desktop window.</span></div>
      </div>
      <div class="field-group" style="padding-top:8px;border-top:1px solid var(--border);">
        <label>Active Farm &amp; Data Backup</label>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          ${isCurrentFarmReadOnly() ? '' : '<button class="btn btn-primary btn-sm" id="opt-edit-farm">Rename / Edit Farm</button>'}
          <button class="btn btn-ghost btn-sm" id="opt-export"><svg class="ic"><use href="#ic-download"/></svg>Export JSON Backup</button>
          <button class="btn btn-ghost btn-sm" id="opt-import">Restore Backup</button>
          <button class="btn btn-danger btn-sm" id="opt-reset">Reset Demo Data</button>
          <input type="file" id="opt-import-file" accept=".json,application/json" hidden />
        </div>
      </div>
    `, (root) => {
      root.querySelector('#opt-edit-farm')?.addEventListener('click', () => {
        closeModal();
        openEditFarmModal(activeFarm());
      });
      root.querySelector('#pwa-install-now')?.addEventListener('click', async () => {
        if (!state.deferredInstallPrompt) return;
        state.deferredInstallPrompt.prompt();
        await state.deferredInstallPrompt.userChoice;
        state.deferredInstallPrompt = null;
        closeModal();
      });
      root.querySelector('#opt-export').addEventListener('click', () => {
        exportJSON(state.data);
        toast('Downloaded JSON backup');
      });
      root.querySelector('#opt-import').addEventListener('click', () => root.querySelector('#opt-import-file').click());
      root.querySelector('#opt-import-file').addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const r = new FileReader();
        r.onload = async () => {
          try {
            const parsed = JSON.parse(r.result);
            if (!parsed.farms) throw new Error('Invalid');
            state.data = parsed;
            state.fieldScoreCache.clear();
            await persist();
            closeModal();
            renderAll();
            toast('Backup restored successfully');
          } catch {
            toast('Could not read backup JSON');
          }
        };
        r.readAsText(file);
      });
      root.querySelector('#opt-reset').addEventListener('click', async () => {
        state.data = await resetState();
        state.primaryCaptureId = 'cap-2026-04';
        state.compareCaptureId = 'cap-2026-08';
        state.selectedFieldId = 'fld-pivot';
        state.fieldScoreCache.clear();
        closeModal();
        renderAll();
        toast('Reset to Alder Creek demo farm');
      });
    });
  }

  /* ==================== BOOT ==================== */
  async function init() {
    const shareToken = new URLSearchParams(location.search).get('share');
    if (shareToken && window.AcrelineCloud?.isConfigured()) {
      try {
        const shared = await window.AcrelineCloud.fetchSharedFarm(shareToken);
        if (shared && shared.farms?.length) {
          state.sharedLinkMode = true;
          state.sharedLinkToken = shareToken;
          state.data = shared;
        } else {
          toast('That share link is invalid or has been revoked');
        }
      } catch (err) {
        toast(err.message || 'Could not load shared farm link');
      }
    }

    if (!state.data) {
      state.data = await loadState();
      await rehydrateVideoUrls();
    }

    // Ensure valid initial IDs
    const caps = farmCaptures();
    if (!caps.find((c) => c.id === state.primaryCaptureId)) state.primaryCaptureId = caps[1]?.id || caps[0]?.id;
    if (!caps.find((c) => c.id === state.compareCaptureId)) state.compareCaptureId = caps[caps.length - 1]?.id || caps[0]?.id;
    if (!farmFields().find((f) => f.id === state.selectedFieldId)) state.selectedFieldId = farmFields()[0]?.id || null;

    map = new window.AerialMap({
      onSelectField: (fid) => {
        state.selectedFieldId = fid;
        state.selectedObsId = null;
        state.itab = 'field';
        syncInspectorTabs();
        openInspector();
        renderAllMapUI();
      },
      onSelectObs: (oid) => {
        state.selectedObsId = oid;
        state.itab = 'notes';
        syncInspectorTabs();
        openInspector();
        renderAllMapUI();
      },
      onSelectHerd: (hid) => {
        const herd = farmHerds().find((h) => h.id === hid);
        if (herd && herd.paddockId) {
          state.selectedFieldId = herd.paddockId;
          state.itab = 'field';
          syncInspectorTabs();
          openInspector();
          renderAllMapUI();
          toast(`${herd.name} · ${herd.headCount} head`);
        }
      },
      onPinTap: (pt) => { if (!isCurrentFarmReadOnly()) openNewObsModal(pt); },
      onMoveObs: async (oid, pt) => {
        if (isCurrentFarmReadOnly()) return;
        const obs = state.data.observations.find((o) => o.id === oid);
        if (!obs) return;
        obs.x = pt[0];
        obs.y = pt[1];
        obs.updatedAt = new Date().toISOString();
        state.selectedObsId = oid;
        await persist();
        renderAllMapUI();
        toast('Moved pin to new location');
      },
      onDrawChange: (pts) => {
        if (pts.length >= 3) {
          const ac = fieldAcres({ points: pts }, activeFarm());
          $('tool-banner-text').textContent = `${pts.length} points · ~${ac.toFixed(1)} ac — tap Finish when done`;
        } else {
          $('tool-banner-text').textContent = `Tap boundary corners (${pts.length}/3 minimum)`;
        }
      },
      onEditChange: (pts) => updateEditBanner(pts, false),
      onMeasureChange: (pts) => {
        if (pts.length === 2) {
          const d = distanceMeters(pts[0], pts[1], activeFarm());
          $('tool-banner-text').textContent = `Measured ${Math.round(d * 3.28084).toLocaleString()} ft (${Math.round(d)} m) — tap to re-measure`;
        }
      }
    });

    if (window.GeoFarmMap) {
      geoMap = new window.GeoFarmMap('geo-map', {
        onSelectField: (fid) => {
          state.selectedFieldId = fid;
          state.selectedObsId = null;
          state.itab = 'field';
          syncInspectorTabs();
          openInspector();
          renderAllMapUI();
        },
        onSelectObs: (oid) => {
          state.selectedObsId = oid;
          state.itab = 'notes';
          syncInspectorTabs();
          openInspector();
          renderAllMapUI();
        },
        onSelectHerd: (hid) => {
          const herd = farmHerds().find((h) => h.id === hid);
          if (herd && herd.paddockId) {
            state.selectedFieldId = herd.paddockId;
            state.itab = 'field';
            syncInspectorTabs();
            openInspector();
            renderAllMapUI();
            toast(`${herd.name} · ${herd.headCount} head`);
          }
        },
        onPinTap: (ll) => { if (!isCurrentFarmReadOnly()) openNewObsModal(ll, true); },
        onMoveObs: async (oid, ll) => {
          if (isCurrentFarmReadOnly()) return;
          const obs = state.data.observations.find((o) => o.id === oid);
          if (!obs) return;
          obs.lat = ll[0];
          obs.lon = ll[1];
          obs.updatedAt = new Date().toISOString();
          state.selectedObsId = oid;
          await persist();
          renderAllMapUI();
          toast('Moved pin to new location');
        },
        onDrawChange: (pts) => {
          if (pts.length >= 3) {
            const ac = window.AcrelineStorage.geoPolygonAcres(pts);
            $('geo-tool-banner-text').textContent = `${pts.length} GPS points · ${ac.toFixed(2)} ac — tap Finish when done`;
          } else {
            $('geo-tool-banner-text').textContent = `Tap boundary corners on satellite map (${pts.length}/3 minimum)`;
          }
        },
        onEditChange: (pts) => updateEditBanner(pts, true),
        onMeasureChange: (pts) => {
          if (pts.length === 2) {
            const d = window.AcrelineStorage.geoDistanceMeters(pts[0], pts[1]);
            $('geo-tool-banner-text').textContent = `Measured ${Math.round(d * 3.28084).toLocaleString()} ft (${Math.round(d)} m) — tap to re-measure`;
          }
        }
      });
    }

    bindUI();
    renderAll();
    requestAnimationFrame(() => {
      if (isGeoMode() && geoMap) geoMap.fit();
      else map.fit(true);
    });

    // Offline & cloud sync status
    const syncOnline = () => {
      $('offline-indicator').hidden = navigator.onLine;
      if (window.AcrelineCloud?.isConfigured() && window.AcrelineCloud?.getSession()) {
        if (navigator.onLine) runCloudSync(false);
        else updateSyncBadge('local', 'Offline');
      } else {
        updateSyncBadge('local', 'Local');
      }
    };
    window.addEventListener('online', syncOnline);
    window.addEventListener('offline', syncOnline);
    syncOnline();

    // First-visit choice between real farm setup vs Alder Creek demo
    const hasRealFarm = state.data.farms.some((f) => !f.isDemo);
    if (!state.sharedLinkMode && !hasRealFarm && !localStorage.getItem('acreline_welcomed_v1')) {
      setTimeout(openWelcomeModal, 220);
    }

    // Handle return from Stripe Checkout
    const qp = new URLSearchParams(location.search);
    if (qp.get('billing') === 'success') {
      toast('Subscription activated — thank you for choosing Canopy!');
      history.replaceState({}, '', location.pathname);
      refreshSubscription();
    } else if (qp.get('billing') === 'canceled') {
      toast('Checkout canceled — your free trial is unchanged');
      history.replaceState({}, '', location.pathname);
    }

    // PWA install prompt
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
    });

    // Register service worker
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  function syncInspectorTabs() {
    document.querySelectorAll('.itab').forEach((t) => t.classList.toggle('active', t.dataset.itab === state.itab));
  }

  function bindUI() {
    // View navigation
    document.querySelectorAll('[data-view]').forEach((b) => {
      b.addEventListener('click', () => setView(b.dataset.view));
    });
    $('brand-home-btn').addEventListener('click', () => setView('map'));
    $('mobile-brand-btn').addEventListener('click', openInstallOptionsModal);

    // Farm selector
    $('farm-select').addEventListener('change', async (e) => {
      if (e.target.value === '__edit__') {
        e.target.value = state.data.activeFarmId;
        openEditFarmModal(activeFarm());
        return;
      }
      if (e.target.value === '__new__') {
        e.target.value = state.data.activeFarmId;
        openNewFarmModal();
        return;
      }
      state.data.activeFarmId = e.target.value;
      const caps = farmCaptures();
      state.primaryCaptureId = caps[0]?.id || '';
      state.compareCaptureId = caps[caps.length - 1]?.id || '';
      state.selectedFieldId = farmFields()[0]?.id || null;
      await persist();
      renderAll();
      map.fit(true);
    });

    // Compare modes
    document.querySelectorAll('[data-compare-mode]').forEach((b) => {
      b.addEventListener('click', () => setCompareMode(b.dataset.compareMode));
    });
    $('btn-toggle-compare-bar').addEventListener('click', () => {
      const bar = $('dock-compare-bar');
      if (map.compareMode === 'single') {
        setCompareMode('split');
      } else {
        bar.hidden = !bar.hidden;
      }
    });
    $('select-compare-capture').addEventListener('change', (e) => {
      state.compareCaptureId = e.target.value;
      renderAllMapUI();
    });
    $('blend-opacity').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      $('blend-opacity-val').textContent = `${v}%`;
      map.setBlendOpacity(v / 100);
    });

    // Overlay toggles
    $('btn-toggle-veg').addEventListener('click', async (e) => {
      const next = !map.showVeg;
      e.currentTarget.classList.toggle('active', next);
      e.currentTarget.setAttribute('aria-pressed', String(next));
      $('veg-legend').hidden = !next;
      await map.setVegOverlay(next);
      if (next) toast('Computed canopy contrast (VARI) from aerial RGB pixels');
    });
    $('veg-opacity').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      $('veg-opacity-val').textContent = `${v}%`;
      map.setVegOverlay(true, v / 100);
    });
    $('btn-toggle-fields').addEventListener('click', (e) => {
      map.showFields = !map.showFields;
      e.currentTarget.classList.toggle('active', map.showFields);
      e.currentTarget.setAttribute('aria-pressed', String(map.showFields));
      map.renderOverlay();
    });
    $('btn-toggle-pins').addEventListener('click', (e) => {
      map.showPins = !map.showPins;
      e.currentTarget.classList.toggle('active', map.showPins);
      e.currentTarget.setAttribute('aria-pressed', String(map.showPins));
      map.renderOverlay();
    });

    // Map zoom & tools
    $('btn-zoom-in').addEventListener('click', () => map.zoomAt(1.3));
    $('btn-zoom-out').addEventListener('click', () => map.zoomAt(0.77));
    $('btn-zoom-fit').addEventListener('click', () => map.fit(true));
    $('btn-tool-pin').addEventListener('click', () => activateTool(map.tool === 'pin' ? 'pan' : 'pin'));
    $('btn-tool-draw').addEventListener('click', () => activateTool(map.tool === 'draw' ? 'pan' : 'draw'));
    $('btn-tool-measure').addEventListener('click', () => activateTool(map.tool === 'measure' ? 'pan' : 'measure'));
    $('tool-undo-btn').addEventListener('click', () => map.undoToolPoint());
    $('tool-cancel-btn').addEventListener('click', () => activateTool('pan'));
    $('tool-done-btn').addEventListener('click', async () => {
      if (map.tool === 'edit' && map.editFieldId && map.editPoints.length >= 3) {
        const fld = state.data.fields.find((f) => f.id === map.editFieldId);
        const pts = map.editPoints.map(([x, y]) => [x, y]);
        activateTool('pan');
        if (fld) {
          fld.points = pts;
          fld.updatedAt = new Date().toISOString();
          state.fieldScoreCache.clear();
          await persist();
          renderAll();
          toast(`Saved updated outline (${fieldAcres(fld, activeFarm()).toFixed(1)} ac)`);
        }
      } else if (map.tool === 'draw' && map.drawPoints.length >= 3) {
        const pts = map.drawPoints.slice();
        activateTool('pan');
        openFieldModal(null, pts);
      } else {
        toast('Add at least 3 points to finish a field boundary');
      }
    });

    // Inspector panel open/close (desktop & mobile)
    $('btn-open-sheet').addEventListener('click', toggleInspector);
    $('btn-close-inspector').addEventListener('click', closeInspector);

    // Inspector tabs
    document.querySelectorAll('.itab').forEach((t) => {
      t.addEventListener('click', () => {
        state.itab = t.dataset.itab;
        syncInspectorTabs();
        renderInspector();
      });
    });

    // Timelapse play
    $('btn-play').addEventListener('click', () => state.playing ? stopTimelapse() : startTimelapse());

    // Header & view buttons
    $('btn-studio').addEventListener('click', openStudioModal);
    $('btn-share-farm').addEventListener('click', openShareModal);
    $('btn-exit-shared').addEventListener('click', () => { location.href = location.pathname; });
    $('btn-cloud-sync').addEventListener('click', openCloudModal);
    $('btn-trial-upgrade').addEventListener('click', () => openPricingModal());
    $('btn-import-capture').addEventListener('click', () => openUploadModal());
    $('open-upload-rail').addEventListener('click', () => openUploadModal());
    $('timeline-add-photo').addEventListener('click', () => openUploadModal());
    $('open-install-rail').addEventListener('click', openInstallOptionsModal);
    $('btn-more-menu').addEventListener('click', openInstallOptionsModal);
    $('btn-export-data').addEventListener('click', () => { exportJSON(state.data); toast('Downloaded farm backup JSON'); });
    $('crops-draw-field').addEventListener('click', () => activateTool('draw'));
    $('crops-add-log').addEventListener('click', () => openCropLogModal(state.selectedFieldId));

    // GeoJSON / KML boundary import & export
    $('crops-import-geo').addEventListener('click', () => $('crops-geo-file').click());
    $('crops-geo-file').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const parsed = window.AcrelineStorage.parseBoundariesFile(reader.result, file.name);
          if (!parsed.length) { toast('No polygon boundaries found in file'); return; }
          const farm = activeFarm();
          const colors = ['#4F9E65', '#C7923E', '#5B9A7D', '#6BA35A', '#88A65E', '#3D88AA'];
          parsed.forEach((p, idx) => {
            state.data.fields.push({
              id: uid('fld'),
              farmId: farm.id,
              name: p.name,
              kind: 'crop',
              status: 'healthy',
              crop: p.crop || 'Imported',
              variety: '',
              stage: 'Imported Boundary',
              irrigation: 'Unclassified',
              soil: 'Unclassified',
              expectedYield: '—',
              color: colors[idx % colors.length],
              notes: p.notes || `Imported from ${file.name}`,
              points: [],
              geoPoints: p.geoPoints,
              updatedAt: new Date().toISOString()
            });
          });
          // Switch farm to real satellite GPS mode so imported WGS84 parcels display accurately
          if (farm.mapType !== 'satellite') {
            farm.mapType = 'satellite';
            const firstPt = parsed[0].geoPoints[0];
            farm.centerLat = firstPt[0];
            farm.centerLon = firstPt[1];
          }
          await persist();
          renderAll();
          setView('map');
          setTimeout(() => geoMap?.fit(), 120);
          toast(`Imported ${parsed.length} field ${parsed.length === 1 ? 'boundary' : 'boundaries'}`);
        } catch {
          toast('Could not parse GeoJSON or KML file');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });
    $('crops-export-geo').addEventListener('click', () => {
      const count = window.AcrelineStorage.exportFieldsGeoJSON(farmFields(), activeFarm());
      toast(count ? `Exported ${count} GPS field boundaries as GeoJSON` : 'No GPS boundaries yet to export');
    });

    // Satellite GPS map controls
    document.querySelectorAll('[data-basemap]').forEach((b) => {
      b.addEventListener('click', () => {
        const mode = b.dataset.basemap;
        syncBasemapButtons(mode);
        geoMap?.setBasemap(mode);
        const f = activeFarm();
        if (f?.id) saveFarmBasemap(f.id, mode);
      });
    });
    $('btn-geo-zoom-in').addEventListener('click', () => geoMap?.zoomIn());
    $('btn-geo-zoom-out').addEventListener('click', () => geoMap?.zoomOut());
    $('btn-geo-fit').addEventListener('click', () => geoMap?.fit());
    $('btn-geo-locate').addEventListener('click', (e) => {
      if (!geoMap) return;
      const active = geoMap.locateUser((err) => toast(err));
      e.currentTarget.classList.toggle('active', Boolean(active));
      if (active) toast('Live GPS tracking enabled');
    });
    $('btn-geo-drone').addEventListener('click', (e) => {
      if (!geoMap) return;
      const next = !geoMap.showDroneOverlay;
      e.currentTarget.classList.toggle('active', next);
      e.currentTarget.setAttribute('aria-pressed', String(next));
      geoMap.setShowDroneOverlay(next);
      const cur = currentCapture();
      $('geo-drone-bar').hidden = !(next && cur?.src && !isVideoMedia(cur, false));
    });
    $('btn-geo-fields').addEventListener('click', (e) => {
      if (!geoMap) return;
      geoMap.showFields = !geoMap.showFields;
      e.currentTarget.classList.toggle('active', geoMap.showFields);
      e.currentTarget.setAttribute('aria-pressed', String(geoMap.showFields));
      geoMap.renderFields();
    });
    $('btn-geo-pins').addEventListener('click', (e) => {
      if (!geoMap) return;
      geoMap.showPins = !geoMap.showPins;
      e.currentTarget.classList.toggle('active', geoMap.showPins);
      e.currentTarget.setAttribute('aria-pressed', String(geoMap.showPins));
      geoMap.renderPins();
    });
    $('btn-geo-pin').addEventListener('click', () => setGeoTool(geoMap?.tool === 'pin' ? 'pan' : 'pin'));
    $('btn-geo-draw').addEventListener('click', () => setGeoTool(geoMap?.tool === 'draw' ? 'pan' : 'draw'));
    $('btn-geo-measure').addEventListener('click', () => setGeoTool(geoMap?.tool === 'measure' ? 'pan' : 'measure'));
    $('btn-geo-sheet').addEventListener('click', toggleInspector);
    $('geo-undo-btn').addEventListener('click', () => geoMap?.undoToolPoint());
    $('geo-cancel-btn').addEventListener('click', () => setGeoTool('pan'));
    $('geo-done-btn').addEventListener('click', async () => {
      if (geoMap?.tool === 'edit' && geoMap.editFieldId && geoMap.editPoints.length >= 3) {
        const fld = state.data.fields.find((f) => f.id === geoMap.editFieldId);
        const pts = geoMap.editPoints.map(([lat, lon]) => [lat, lon]);
        setGeoTool('pan');
        if (fld) {
          fld.geoPoints = pts;
          fld.updatedAt = new Date().toISOString();
          state.fieldScoreCache.clear();
          await persist();
          renderAll();
          toast(`Saved updated outline (${window.AcrelineStorage.geoPolygonAcres(pts).toFixed(1)} ac)`);
        }
      } else if (geoMap?.tool === 'draw' && geoMap.drawPoints.length >= 3) {
        const pts = geoMap.drawPoints.slice();
        setGeoTool('pan');
        openFieldModal(null, pts, true);
      } else {
        toast('Tap at least 3 corners to save a GPS field');
      }
    });
    $('geo-drone-opacity').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      $('geo-drone-opacity-val').textContent = `${v}%`;
      geoMap?.setDroneOpacity(v / 100);
    });

    $('livestock-add-btn').addEventListener('click', openAddHerdModal);
    $('notes-drop-pin').addEventListener('click', () => activateTool('pin'));
    $('notes-add-task').addEventListener('click', openTaskModal);

    // Notes filter bar
    document.querySelectorAll('[data-nfilter]').forEach((b) => {
      b.addEventListener('click', () => {
        state.notesFilter = b.dataset.nfilter;
        document.querySelectorAll('[data-nfilter]').forEach((x) => x.classList.toggle('active', x === b));
        renderNotesView();
      });
    });

    // Modal close
    $('modal-close').addEventListener('click', closeModal);
    $('modal-backdrop').addEventListener('click', (e) => { if (e.target === $('modal-backdrop')) closeModal(); });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target.matches('input, textarea, select')) return;
      if (e.key === 'Escape') {
        if (!$('modal-backdrop').hidden) closeModal();
        else if (geoMap && geoMap.tool !== 'pan') setGeoTool('pan');
        else if (map.tool !== 'pan') activateTool('pan');
      } else if (state.view === 'map' && e.key === 'ArrowRight') {
        const list = farmCaptures();
        const i = list.findIndex((c) => c.id === state.primaryCaptureId);
        if (i < list.length - 1) { state.primaryCaptureId = list[i + 1].id; renderAllMapUI(); }
      } else if (state.view === 'map' && e.key === 'ArrowLeft') {
        const list = farmCaptures();
        const i = list.findIndex((c) => c.id === state.primaryCaptureId);
        if (i > 0) { state.primaryCaptureId = list[i - 1].id; renderAllMapUI(); }
      } else if (state.view === 'map' && e.key === ' ') {
        e.preventDefault();
        state.playing ? stopTimelapse() : startTimelapse();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
