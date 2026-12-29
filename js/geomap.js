/* Real satellite GPS map engine powered by locally bundled Leaflet 1.9.4 (Esri World Imagery + Clarity + USGS + OSM + Live GPS + Drone Overlay) */
(function () {
  const SAT_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
  const CLARITY_URL = 'https://clarity.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
  const USGS_URL = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}';
  const SAT_LABELS_URL = 'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';
  const OSM_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

  function computeOverlayBounds(capture, farm) {
    if (capture?.bounds && Array.isArray(capture.bounds) && capture.bounds.length === 2) {
      return capture.bounds;
    }
    const lat = capture?.lat ?? farm?.centerLat ?? 44.9182;
    const lon = capture?.lon ?? farm?.centerLon ?? -123.0411;
    // Estimate footprint from farm acreage or default ~400m wide drone shot
    const baseHalfW = Math.max(120, Math.min(1200, (farm?.widthMeters || 460) * 0.48)) * (capture?.scale || 1);
    const aspect = 9 / 16;
    const baseHalfH = baseHalfW * aspect;
    const dLat = ((capture?.offsetY || 0) * -400) / 111320;
    const dLon = ((capture?.offsetX || 0) * 400) / (111320 * Math.cos(lat * Math.PI / 180));
    const latSpan = baseHalfH / 111320;
    const lonSpan = baseHalfW / (111320 * Math.cos(lat * Math.PI / 180));
    return [
      [lat + dLat - latSpan, lon + dLon - lonSpan],
      [lat + dLat + latSpan, lon + dLon + lonSpan]
    ];
  }

  class GeoFarmMap {
    constructor(containerId, opts = {}) {
      this.container = document.getElementById(containerId);
      this.opts = opts;
      this.map = null;
      this.basemap = 'satellite';
      this.layers = {};
      this.fieldGroup = null;
      this.pinGroup = null;
      this.drawGroup = null;
      this.measureGroup = null;
      this.editGroup = null;
      this.editPolygon = null;
      this.editFieldId = null;
      this.editPoints = [];
      this.editUndoStack = [];
      this.gpsMarker = null;
      this.gpsCircle = null;
      this.gpsWatchId = null;
      this.droneOverlay = null;
      this.droneOpacity = 0.85;
      this.showDroneOverlay = true;
      this.showFields = true;
      this.showPins = true;
      this.tool = 'pan'; // pan | draw | pin | measure | edit
      this.drawPoints = []; // [[lat, lon], ...]
      this.measurePoints = [];
      this.currentState = {
        farm: null,
        primaryCapture: null,
        fields: [],
        observations: [],
        livestock: [],
        selectedFieldId: null,
        selectedObsId: null
      };
    }

    ensureInit() {
      if (this.map || !window.L || !this.container) return;
      const farm = this.currentState.farm;
      const lat = farm?.centerLat ?? 44.9182;
      const lon = farm?.centerLon ?? -123.0411;
      const zoom = farm?.zoom || 16;

      this.map = L.map(this.container, {
        center: [lat, lon],
        zoom,
        zoomControl: false,
        attributionControl: true
      });

      this.layers.sat = L.tileLayer(SAT_URL, {
        maxNativeZoom: 19,
        maxZoom: 20,
        attribution: 'Imagery © Esri'
      });
      this.layers.clarity = L.tileLayer(CLARITY_URL, {
        maxNativeZoom: 19,
        maxZoom: 20,
        attribution: 'Imagery © Esri Clarity'
      });
      this.layers.usgs = L.tileLayer(USGS_URL, {
        maxNativeZoom: 16,
        maxZoom: 20,
        attribution: 'Imagery © USGS National Map'
      });
      this.layers.labels = L.tileLayer(SAT_LABELS_URL, {
        maxNativeZoom: 19,
        maxZoom: 20,
        opacity: 0.72
      });
      this.layers.osm = L.tileLayer(OSM_URL, {
        maxZoom: 19,
        attribution: '© OpenStreetMap'
      });

      this.layers.sat.addTo(this.map);
      this.layers.labels.addTo(this.map);

      this.fieldGroup = L.layerGroup().addTo(this.map);
      this.pinGroup = L.layerGroup().addTo(this.map);
      this.drawGroup = L.layerGroup().addTo(this.map);
      this.measureGroup = L.layerGroup().addTo(this.map);
      this.editGroup = L.layerGroup().addTo(this.map);

      this.map.on('click', (e) => {
        const pt = [e.latlng.lat, e.latlng.lng];
        if (this.tool === 'draw') {
          this.drawPoints.push(pt);
          this.renderDraw();
          this.opts.onDrawChange?.(this.drawPoints);
        } else if (this.tool === 'pin') {
          this.opts.onPinTap?.(pt);
        } else if (this.tool === 'measure') {
          if (this.measurePoints.length >= 2) this.measurePoints = [];
          this.measurePoints.push(pt);
          this.renderMeasure();
          this.opts.onMeasureChange?.(this.measurePoints);
        }
      });
    }

    setBasemap(mode) {
      this.ensureInit();
      const valid = (mode === 'clarity' || mode === 'usgs' || mode === 'osm') ? mode : 'satellite';
      this.basemap = valid;
      if (!this.map) return;
      const baseKeys = ['sat', 'clarity', 'usgs', 'osm'];
      const targetKey = valid === 'satellite' ? 'sat' : valid;
      baseKeys.forEach((k) => {
        if (k !== targetKey && this.layers[k] && this.map.hasLayer(this.layers[k])) {
          this.map.removeLayer(this.layers[k]);
        }
      });
      const targetLayer = this.layers[targetKey];
      if (targetLayer && !this.map.hasLayer(targetLayer)) {
        targetLayer.addTo(this.map);
      }
      if (targetLayer && typeof targetLayer.bringToBack === 'function') {
        targetLayer.bringToBack();
      }
      if (valid === 'osm') {
        if (this.map.hasLayer(this.layers.labels)) this.map.removeLayer(this.layers.labels);
      } else {
        if (!this.map.hasLayer(this.layers.labels)) this.layers.labels.addTo(this.map);
      }
    }

    invalidate() {
      if (this.map) setTimeout(() => this.map.invalidateSize(), 60);
    }

    zoomIn() { this.map?.zoomIn(); }
    zoomOut() { this.map?.zoomOut(); }

    fit() {
      this.ensureInit();
      if (!this.map) return;
      const farm = this.currentState.farm;
      const fieldsWithGeo = (this.currentState.fields || []).filter((f) => f.geoPoints && f.geoPoints.length >= 3);
      if (fieldsWithGeo.length) {
        const all = fieldsWithGeo.flatMap((f) => f.geoPoints);
        this.map.fitBounds(L.latLngBounds(all), { padding: [44, 44], maxZoom: 18 });
      } else if (farm?.centerLat != null && farm?.centerLon != null) {
        this.map.setView([farm.centerLat, farm.centerLon], farm.zoom || 16);
      }
    }

    focusField(field) {
      this.ensureInit();
      if (!this.map || !field?.geoPoints?.length) return;
      this.map.fitBounds(L.latLngBounds(field.geoPoints), { padding: [54, 54], maxZoom: 19 });
    }

    focusLatLng(lat, lon, zoom = 18) {
      this.ensureInit();
      if (!this.map || lat == null || lon == null) return;
      this.map.setView([lat, lon], zoom);
    }

    locateUser(onError) {
      this.ensureInit();
      if (!('geolocation' in navigator)) {
        onError?.('GPS geolocation is not available in this browser.');
        return;
      }
      if (this.gpsWatchId != null) {
        navigator.geolocation.clearWatch(this.gpsWatchId);
        this.gpsWatchId = null;
        if (this.gpsMarker) { this.map.removeLayer(this.gpsMarker); this.gpsMarker = null; }
        if (this.gpsCircle) { this.map.removeLayer(this.gpsCircle); this.gpsCircle = null; }
        return false;
      }
      let centered = false;
      this.gpsWatchId = navigator.geolocation.watchPosition(
        (pos) => {
          const ll = [pos.coords.latitude, pos.coords.longitude];
          const acc = pos.coords.accuracy || 15;
          if (!this.gpsMarker) {
            this.gpsMarker = L.circleMarker(ll, {
              radius: 7, color: '#FFFFFF', weight: 2.5, fillColor: '#1E7CE5', fillOpacity: 1
            }).addTo(this.map);
            this.gpsCircle = L.circle(ll, {
              radius: acc, color: '#1E7CE5', weight: 1, fillColor: '#1E7CE5', fillOpacity: 0.14
            }).addTo(this.map);
          } else {
            this.gpsMarker.setLatLng(ll);
            this.gpsCircle.setLatLng(ll).setRadius(acc);
          }
          if (!centered) {
            this.map.setView(ll, Math.max(this.map.getZoom(), 17));
            centered = true;
          }
        },
        (err) => onError?.(err.message || 'Unable to read GPS location.'),
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
      );
      return true;
    }

    setTool(tool) {
      this.tool = tool;
      if (this.container) {
        this.container.style.cursor = (tool === 'pan' || tool === 'edit') ? '' : 'crosshair';
      }
      if (tool !== 'draw') this.drawPoints = [];
      if (tool !== 'measure') this.measurePoints = [];
      if (tool !== 'edit') {
        this.editFieldId = null;
        this.editPoints = [];
        this.editUndoStack = [];
        this.editPolygon = null;
        if (this.editGroup) this.editGroup.clearLayers();
      }
      this.renderDraw();
      this.renderMeasure();
      this.renderFields();
    }

    startEditField(field) {
      this.ensureInit();
      if (!this.map || !field?.geoPoints || field.geoPoints.length < 3) return;
      this.editFieldId = field.id;
      this.editPoints = field.geoPoints.map(([lat, lon]) => [lat, lon]);
      this.editUndoStack = [];
      this.setTool('edit');
      this.focusField(field);
      this.renderEdit();
      this.opts.onEditChange?.(this.editPoints);
    }

    stopEditField() {
      this.setTool('pan');
    }

    _pushEditUndo() {
      this.editUndoStack.push(this.editPoints.map(([lat, lon]) => [lat, lon]));
      if (this.editUndoStack.length > 40) this.editUndoStack.shift();
    }

    undoToolPoint() {
      if (this.tool === 'draw' && this.drawPoints.length) {
        this.drawPoints.pop();
        this.renderDraw();
        this.opts.onDrawChange?.(this.drawPoints);
      } else if (this.tool === 'measure' && this.measurePoints.length) {
        this.measurePoints.pop();
        this.renderMeasure();
        this.opts.onMeasureChange?.(this.measurePoints);
      } else if (this.tool === 'edit' && this.editUndoStack.length) {
        this.editPoints = this.editUndoStack.pop();
        this.renderEdit();
        this.opts.onEditChange?.(this.editPoints);
      }
    }

    setDroneOpacity(val) {
      this.droneOpacity = Math.max(0, Math.min(1, val));
      if (this.droneOverlay) this.droneOverlay.setOpacity(this.showDroneOverlay ? this.droneOpacity : 0);
    }

    setShowDroneOverlay(show) {
      this.showDroneOverlay = show;
      this.renderDroneOverlay();
    }

    updateData(next) {
      const prevFarmId = this.currentState.farm?.id;
      this.currentState = { ...this.currentState, ...next };
      this.ensureInit();
      if (!this.map) return;

      if (next.farm && next.farm.id !== prevFarmId) {
        this.fit();
      }
      this.renderDroneOverlay();
      this.renderFields();
      this.renderPins();
    }

    renderDroneOverlay() {
      if (!this.map) return;
      if (this.droneOverlay) {
        this.map.removeLayer(this.droneOverlay);
        this.droneOverlay = null;
      }
      const cap = this.currentState.primaryCapture;
      if (!this.showDroneOverlay || !cap || !cap.src) return;
      if (cap.mediaType === 'video' || window.AcrelineStorage?.isVideoUrl?.(cap.storagePath || cap.src)) return;
      const bounds = computeOverlayBounds(cap, this.currentState.farm);
      this.droneOverlay = L.imageOverlay(cap.src, bounds, {
        opacity: this.droneOpacity,
        interactive: false
      }).addTo(this.map);
      if (cap.rotation && this.droneOverlay.getElement()) {
        const el = this.droneOverlay.getElement();
        el.style.transformOrigin = 'center center';
        el.style.transform += ` rotate(${cap.rotation}deg)`;
      }
    }

    renderFields() {
      if (!this.fieldGroup) return;
      this.fieldGroup.clearLayers();
      if (!this.showFields) return;
      const { fields, selectedFieldId } = this.currentState;
      const { geoPolygonAcres } = window.AcrelineStorage;

      for (const f of (fields || [])) {
        if (!f.geoPoints || f.geoPoints.length < 3) continue;
        if (this.tool === 'edit' && f.id === this.editFieldId) continue;
        const isSel = f.id === selectedFieldId;
        const dim = this.tool === 'edit';
        const poly = L.polygon(f.geoPoints, {
          color: isSel ? '#FFFFFF' : (f.color || '#4F9E65'),
          weight: dim ? 1.4 : (isSel ? 3.2 : 2.2),
          fillColor: f.color || '#4F9E65',
          fillOpacity: dim ? 0.05 : (isSel ? 0.28 : 0.14)
        });
        poly.on('click', (e) => {
          if (this.tool !== 'pan') return;
          L.DomEvent.stopPropagation(e);
          this.opts.onSelectField?.(f.id);
        });
        poly.addTo(this.fieldGroup);

        const acres = geoPolygonAcres(f.geoPoints);
        const center = poly.getBounds().getCenter();
        const labelHtml = `<div class="geo-label${isSel ? ' sel' : ''}"><strong>${escapeLabel(f.name)}</strong><span>${acres.toFixed(1)} ac</span></div>`;
        L.marker(center, {
          interactive: false,
          icon: L.divIcon({ className: 'geo-label-wrap', html: labelHtml, iconSize: [0, 0] })
        }).addTo(this.fieldGroup);
      }
    }

    renderPins() {
      if (!this.pinGroup) return;
      this.pinGroup.clearLayers();
      if (!this.showPins) return;
      const sevColor = {
        critical: '#7F1D1D',
        urgent: '#B43F32',
        moderate: '#C95B1A',
        watch: '#C47B2B',
        low: '#2B6EA6',
        healthy: '#287549'
      };

      for (const h of (this.currentState.livestock || [])) {
        if (h.lat == null || h.lon == null) continue;
        const m = L.marker([h.lat, h.lon], {
          icon: L.divIcon({
            className: 'geo-herd-wrap',
            html: `<div class="geo-herd-badge">${h.headCount} hd</div>`,
            iconSize: [54, 24],
            iconAnchor: [27, 12]
          })
        });
        m.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          this.opts.onSelectHerd?.(h.id);
        });
        m.addTo(this.pinGroup);
      }

      const canDrag = !this.currentState.readOnly && this.tool === 'pan';
      for (const o of (this.currentState.observations || [])) {
        if (o.lat == null || o.lon == null) continue;
        const fill = o.status === 'resolved' ? '#647068' : (sevColor[o.severity] || '#C47B2B');
        const isSel = o.id === this.currentState.selectedObsId;
        const m = L.marker([o.lat, o.lon], {
          draggable: canDrag,
          autoPan: true,
          zIndexOffset: isSel ? 400 : 200,
          icon: L.divIcon({
            className: `geo-pin-wrap${canDrag ? ' draggable' : ''}`,
            html: `<div class="geo-pin-dot${isSel ? ' sel' : ''}" style="background:${fill}"></div>`,
            iconSize: [32, 32],
            iconAnchor: [16, 16]
          })
        });
        m.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          this.opts.onSelectObs?.(o.id);
        });
        m.on('dragend', (e) => {
          const ll = e.target.getLatLng();
          o.lat = ll.lat;
          o.lon = ll.lng;
          this.opts.onMoveObs?.(o.id, [ll.lat, ll.lng]);
        });
        m.addTo(this.pinGroup);
      }
    }

    renderEdit() {
      if (!this.editGroup) return;
      this.editGroup.clearLayers();
      this.editPolygon = null;
      if (this.tool !== 'edit' || this.editPoints.length < 3) return;

      this.editPolygon = L.polygon(this.editPoints, {
        color: '#FFFFFF',
        weight: 2.8,
        fillColor: '#E5A44D',
        fillOpacity: 0.28,
        interactive: false
      }).addTo(this.editGroup);

      const n = this.editPoints.length;
      const midMarkers = [];
      for (let i = 0; i < n; i++) {
        const a = this.editPoints[i];
        const b = this.editPoints[(i + 1) % n];
        const mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
        const mm = L.marker(mid, {
          interactive: true,
          zIndexOffset: 300,
          icon: L.divIcon({
            className: 'geo-mid-wrap',
            html: '<div class="geo-mid-dot" title="Tap to add corner">+</div>',
            iconSize: [28, 28],
            iconAnchor: [14, 14]
          })
        });
        mm.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          this._pushEditUndo();
          this.editPoints.splice(i + 1, 0, mid);
          this.renderEdit();
          this.opts.onEditChange?.(this.editPoints);
        });
        mm.addTo(this.editGroup);
        midMarkers.push(mm);
      }

      const updateMids = () => {
        const len = this.editPoints.length;
        for (let k = 0; k < midMarkers.length && k < len; k++) {
          const a = this.editPoints[k];
          const b = this.editPoints[(k + 1) % len];
          midMarkers[k].setLatLng([(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]);
        }
      };

      const removeVertex = (idx) => {
        if (this.editPoints.length <= 3) return;
        this._pushEditUndo();
        this.editPoints.splice(idx, 1);
        this.renderEdit();
        this.opts.onEditChange?.(this.editPoints);
      };

      let lastTap = { idx: -1, time: 0 };
      this.editPoints.forEach((pt, idx) => {
        const vm = L.marker(pt, {
          draggable: true,
          autoPan: true,
          zIndexOffset: 500,
          icon: L.divIcon({
            className: 'geo-vertex-wrap',
            html: '<div class="geo-vertex-dot"></div>',
            iconSize: [34, 34],
            iconAnchor: [17, 17]
          })
        });
        vm.on('dragstart', () => {
          this._pushEditUndo();
        });
        vm.on('drag', (e) => {
          const ll = e.target.getLatLng();
          this.editPoints[idx] = [ll.lat, ll.lng];
          this.editPolygon?.setLatLngs(this.editPoints);
          updateMids();
          this.opts.onEditChange?.(this.editPoints);
        });
        vm.on('dragend', () => {
          this.renderEdit();
          this.opts.onEditChange?.(this.editPoints);
        });
        vm.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          const now = Date.now();
          if (lastTap.idx === idx && now - lastTap.time < 380) {
            lastTap = { idx: -1, time: 0 };
            removeVertex(idx);
          } else {
            lastTap = { idx, time: now };
          }
        });
        vm.on('dblclick', (e) => {
          L.DomEvent.stopPropagation(e);
          removeVertex(idx);
        });
        vm.on('contextmenu', (e) => {
          L.DomEvent.stopPropagation(e);
          removeVertex(idx);
        });
        vm.addTo(this.editGroup);
      });
    }

    renderDraw() {
      if (!this.drawGroup) return;
      this.drawGroup.clearLayers();
      if (!this.drawPoints.length) return;
      if (this.drawPoints.length >= 3) {
        L.polygon(this.drawPoints, { color: '#FFFFFF', weight: 2.5, fillColor: '#E5A44D', fillOpacity: 0.25 }).addTo(this.drawGroup);
      } else {
        L.polyline(this.drawPoints, { color: '#FFFFFF', weight: 2.5, dashArray: '6,5' }).addTo(this.drawGroup);
      }
      this.drawPoints.forEach((pt, idx) => {
        L.circleMarker(pt, {
          radius: idx === 0 ? 7 : 5, color: '#1C241E', weight: 2,
          fillColor: idx === 0 ? '#E5A44D' : '#FFFFFF', fillOpacity: 1
        }).addTo(this.drawGroup);
      });
    }

    renderMeasure() {
      if (!this.measureGroup) return;
      this.measureGroup.clearLayers();
      if (!this.measurePoints.length) return;
      if (this.measurePoints.length >= 2) {
        L.polyline(this.measurePoints, { color: '#FFFFFF', weight: 3 }).addTo(this.measureGroup);
        const [a, b] = this.measurePoints;
        const dM = window.AcrelineStorage.geoDistanceMeters(a, b);
        const mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
        L.marker(mid, {
          interactive: false,
          icon: L.divIcon({
            className: 'geo-label-wrap',
            html: `<div class="geo-label sel"><strong>${Math.round(dM * 3.28084).toLocaleString()} ft</strong><span>${Math.round(dM)} m</span></div>`,
            iconSize: [0, 0]
          })
        }).addTo(this.measureGroup);
      }
      for (const pt of this.measurePoints) {
        L.circleMarker(pt, { radius: 6, color: '#FFFFFF', weight: 2, fillColor: '#E5A44D', fillOpacity: 1 }).addTo(this.measureGroup);
      }
    }
  }

  function escapeLabel(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  async function searchLocation(query) {
    if (!query || !query.trim()) return [];
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(query.trim())}`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return [];
    const rows = await res.json();
    return rows.map((r) => ({
      name: r.display_name,
      lat: parseFloat(r.lat),
      lon: parseFloat(r.lon)
    }));
  }

  window.GeoFarmMap = GeoFarmMap;
  window.AcrelineGeo = { searchLocation };
})();
