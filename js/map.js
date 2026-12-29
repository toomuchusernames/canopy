/* Interactive cross-platform aerial map viewport (mouse, wheel, touch pan + pinch zoom, split/blend/dual) */
(function () {
  const SVG_NS = 'http://www.w3.org/2000/svg';

  function el(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
    return node;
  }

  class AerialMap {
    constructor(opts) {
      this.viewport = document.getElementById('map-viewport');
      this.tPrimary = document.getElementById('transform-primary');
      this.tCompare = document.getElementById('transform-compare');
      this.tSide = document.getElementById('transform-side');
      this.tOverlay = document.getElementById('transform-overlay');
      this.overlayLayer = document.getElementById('overlay-layer');
      this.splitReveal = document.getElementById('split-reveal');
      this.splitHandle = document.getElementById('split-handle');
      this.paneSide = document.getElementById('pane-side');

      this.imgPrimary = document.getElementById('img-primary');
      this.imgBlend = document.getElementById('img-blend');
      this.imgCompare = document.getElementById('img-compare');
      this.imgSide = document.getElementById('img-side');

      this.vegPrimary = document.getElementById('veg-primary');
      this.vegBlend = document.getElementById('veg-blend');
      this.vegCompare = document.getElementById('veg-compare');
      this.vegSide = document.getElementById('veg-side');

      this.svgPrimary = document.getElementById('overlay-svg');
      this.svgSide = document.getElementById('overlay-svg-side');
      this.scaleLine = document.getElementById('scale-line');
      this.scaleLabel = document.getElementById('scale-label');

      this.opts = opts || {};

      this.baseW = 1344;
      this.baseH = 756;
      this.tx = 0;
      this.ty = 0;
      this.scale = 1;
      this.minScale = 0.4;
      this.maxScale = 8;

      this.compareMode = 'single'; // single | split | blend | side
      this.splitPos = 50;
      this.blendOpacity = 0.5;
      this.showVeg = false;
      this.vegOpacity = 0.68;
      this.showFields = true;
      this.showPins = true;

      this.tool = 'pan'; // pan | draw | pin | measure | edit
      this.drawPoints = [];
      this.measurePoints = [];
      this.editFieldId = null;
      this.editPoints = [];
      this.editUndoStack = [];
      this.editingVertex = null;
      this._lastVertexTap = { idx: -1, time: 0 };

      this.pointers = new Map();
      this.isDragging = false;
      this.dragMoved = false;
      this.lastX = 0;
      this.lastY = 0;
      this.pinchStartDist = 0;
      this.pinchStartScale = 1;
      this.pinchCenter = null;

      this.currentState = {
        farm: null,
        primaryCapture: null,
        compareCapture: null,
        fields: [],
        observations: [],
        livestock: [],
        selectedFieldId: null,
        selectedObsId: null
      };

      this._bindEvents();
      this._observeResize();
    }

    _observeResize() {
      if ('ResizeObserver' in window) {
        this.ro = new ResizeObserver(() => {
          this._sizeLayers();
          if (!this._userMoved) this.fit();
          else this._applyTransform();
        });
        this.ro.observe(this.viewport);
      } else {
        window.addEventListener('resize', () => {
          this._sizeLayers();
          this._applyTransform();
        });
      }
    }

    _paneRect() {
      if (this.compareMode === 'side') {
        const p = document.getElementById('pane-primary');
        return p.getBoundingClientRect();
      }
      return this.viewport.getBoundingClientRect();
    }

    _sizeLayers() {
      const layers = [this.tPrimary, this.tCompare, this.tSide, this.tOverlay];
      for (const l of layers) {
        if (!l) continue;
        l.style.width = `${this.baseW}px`;
        l.style.height = `${this.baseH}px`;
      }
      this.svgPrimary.setAttribute('viewBox', `0 0 ${this.baseW} ${this.baseH}`);
      this.svgSide.setAttribute('viewBox', `0 0 ${this.baseW} ${this.baseH}`);
    }

    fit(resetUserFlag = true) {
      this._sizeLayers();
      const rect = this._paneRect();
      if (!rect.width || !rect.height) return;
      const sx = rect.width / this.baseW;
      const sy = rect.height / this.baseH;
      // Cover-like fit with slight breathing room for mobile, full contain on wide screens
      this.scale = Math.max(sx, sy);
      if (this.scale * this.baseW > rect.width * 1.45 || this.scale * this.baseH > rect.height * 1.45) {
        this.scale = Math.min(sx, sy);
      }
      this.minScale = Math.min(sx, sy) * 0.72;
      this.tx = (rect.width - this.baseW * this.scale) * 0.5;
      this.ty = (rect.height - this.baseH * this.scale) * 0.5;
      if (resetUserFlag) this._userMoved = false;
      this._applyTransform();
      this.renderOverlay();
    }

    zoomAt(factor, clientX, clientY) {
      const rect = this._paneRect();
      const cx = clientX !== undefined ? clientX - rect.left : rect.width * 0.5;
      const cy = clientY !== undefined ? clientY - rect.top : rect.height * 0.5;
      const prevScale = this.scale;
      const nextScale = Math.max(this.minScale, Math.min(this.maxScale, prevScale * factor));
      const worldX = (cx - this.tx) / prevScale;
      const worldY = (cy - this.ty) / prevScale;
      this.scale = nextScale;
      this.tx = cx - worldX * nextScale;
      this.ty = cy - worldY * nextScale;
      this._userMoved = true;
      this._applyTransform();
      this.renderOverlay();
    }

    focusPoint(nx, ny, targetScale) {
      const rect = this._paneRect();
      if (!rect.width) return;
      if (targetScale) this.scale = Math.max(this.minScale, Math.min(this.maxScale, targetScale));
      this.tx = rect.width * 0.5 - nx * this.baseW * this.scale;
      this.ty = rect.height * 0.5 - ny * this.baseH * this.scale;
      this._userMoved = true;
      this._applyTransform();
      this.renderOverlay();
    }

    focusField(field) {
      if (!field || !field.points || !field.points.length) return;
      let minX = 1, maxX = 0, minY = 1, maxY = 0;
      for (const [x, y] of field.points) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      const rect = this._paneRect();
      const bw = Math.max(0.08, (maxX - minX) * this.baseW);
      const bh = Math.max(0.08, (maxY - minY) * this.baseH);
      const s = Math.min((rect.width * 0.72) / bw, (rect.height * 0.68) / bh);
      this.focusPoint((minX + maxX) * 0.5, (minY + maxY) * 0.5, Math.min(4.2, Math.max(this.minScale, s)));
    }

    _clampPan() {
      const rect = this._paneRect();
      const margin = 90;
      const w = this.baseW * this.scale;
      const h = this.baseH * this.scale;
      const minX = Math.min(margin, rect.width - w - margin);
      const maxX = Math.max(rect.width - margin, margin);
      if (w <= rect.width) {
        this.tx = Math.max(-margin, Math.min(rect.width - w + margin, this.tx));
      } else {
        this.tx = Math.max(rect.width - w - margin, Math.min(margin, this.tx));
      }
      if (h <= rect.height) {
        this.ty = Math.max(-margin, Math.min(rect.height - h + margin, this.ty));
      } else {
        this.ty = Math.max(rect.height - h - margin, Math.min(margin, this.ty));
      }
      void minX; void maxX;
    }

    _applyTransform() {
      this._clampPan();
      const tr = `translate3d(${this.tx.toFixed(2)}px, ${this.ty.toFixed(2)}px, 0) scale(${this.scale.toFixed(4)})`;
      this.tPrimary.style.transform = tr;
      this.tCompare.style.transform = tr;
      this.tSide.style.transform = tr;
      if (this.tOverlay) this.tOverlay.style.transform = tr;
      this._updateCaptureAlignment(this.imgPrimary, this.vegPrimary, this.currentState.primaryCapture);
      this._updateCaptureAlignment(this.imgBlend, this.vegBlend, this.currentState.compareCapture);
      this._updateCaptureAlignment(this.imgCompare, this.vegCompare, this.currentState.compareCapture);
      this._updateCaptureAlignment(this.imgSide, this.vegSide, this.currentState.compareCapture);
      this._updateScaleBar();
    }

    _updateCaptureAlignment(imgEl, vegEl, capture) {
      if (!imgEl) return;
      if (!capture || (!capture.offsetX && !capture.offsetY && (!capture.scale || capture.scale === 1) && !capture.rotation)) {
        imgEl.style.transform = '';
        if (vegEl) vegEl.style.transform = '';
        return;
      }
      const ox = (capture.offsetX || 0) * this.baseW;
      const oy = (capture.offsetY || 0) * this.baseH;
      const sc = capture.scale || 1;
      const rot = capture.rotation || 0;
      const css = `translate(${ox}px, ${oy}px) scale(${sc}) rotate(${rot}deg)`;
      imgEl.style.transform = css;
      if (vegEl) vegEl.style.transform = css;
    }

    _updateScaleBar() {
      const farm = this.currentState.farm;
      if (!farm || !this.scaleLine || !this.scaleLabel) return;
      const metersPerBasePx = (farm.widthMeters || 1420) / this.baseW;
      const feetPerScreenPx = (metersPerBasePx * 3.28084) / this.scale;
      const targetPx = 92;
      const rawFeet = feetPerScreenPx * targetPx;
      const niceSteps = [50, 100, 150, 200, 250, 500, 750, 1000, 1500, 2000, 2640, 5280];
      let chosen = niceSteps[0];
      for (const s of niceSteps) {
        if (rawFeet >= s * 0.72) chosen = s;
      }
      const widthPx = Math.max(40, Math.min(160, chosen / feetPerScreenPx));
      this.scaleLine.style.width = `${Math.round(widthPx)}px`;
      this.scaleLabel.textContent = chosen === 5280 ? '1 mi' : chosen === 2640 ? '0.5 mi' : `${chosen} ft`;
    }

    clientToNormalized(clientX, clientY) {
      const rect = this._paneRect();
      const px = (clientX - rect.left - this.tx) / this.scale;
      const py = (clientY - rect.top - this.ty) / this.scale;
      return [
        Math.max(0, Math.min(1, px / this.baseW)),
        Math.max(0, Math.min(1, py / this.baseH))
      ];
    }

    setCompareMode(mode) {
      this.compareMode = mode;
      this.viewport.classList.toggle('side-by-side', mode === 'side');
      if (this.overlayLayer) {
        const primaryPane = document.getElementById('pane-primary');
        if (mode === 'side' && this.overlayLayer.parentElement !== primaryPane) {
          primaryPane.appendChild(this.overlayLayer);
        } else if (mode !== 'side' && this.overlayLayer.parentElement !== this.viewport) {
          this.viewport.insertBefore(this.overlayLayer, this.splitHandle);
        }
      }
      this.splitReveal.hidden = mode !== 'split';
      this.splitHandle.hidden = mode !== 'split';
      this.imgBlend.hidden = mode !== 'blend';
      this.vegBlend.hidden = !(mode === 'blend' && this.showVeg);
      this.paneSide.hidden = mode !== 'side';
      this.vegCompare.hidden = !(mode === 'split' && this.showVeg);
      this.vegSide.hidden = !(mode === 'side' && this.showVeg);
      if (mode === 'blend') {
        this.imgBlend.style.opacity = String(this.blendOpacity);
        this.vegBlend.style.opacity = String(this.blendOpacity * this.vegOpacity);
      }
      this.setSplitPos(this.splitPos);
      this.fit(true);
    }

    setSplitPos(pct) {
      this.splitPos = Math.max(5, Math.min(95, pct));
      this.splitReveal.style.clipPath = `inset(0 0 0 ${this.splitPos}%)`;
      this.splitHandle.style.left = `${this.splitPos}%`;
      this.splitHandle.setAttribute('aria-valuenow', String(Math.round(this.splitPos)));
    }

    setBlendOpacity(val) {
      this.blendOpacity = Math.max(0, Math.min(1, val));
      this.imgBlend.style.opacity = String(this.blendOpacity);
      this.vegBlend.style.opacity = String(this.blendOpacity * this.vegOpacity);
    }

    async setVegOverlay(enabled, opacity) {
      this.showVeg = enabled;
      if (opacity !== undefined) this.vegOpacity = opacity;
      this.vegPrimary.hidden = !enabled;
      this.vegPrimary.style.opacity = String(this.vegOpacity);
      this.vegCompare.hidden = !(enabled && this.compareMode === 'split');
      this.vegCompare.style.opacity = String(this.vegOpacity);
      this.vegSide.hidden = !(enabled && this.compareMode === 'side');
      this.vegSide.style.opacity = String(this.vegOpacity);
      this.vegBlend.hidden = !(enabled && this.compareMode === 'blend');
      this.vegBlend.style.opacity = String(this.blendOpacity * this.vegOpacity);

      if (enabled) await this.refreshVegCanvases();
    }

    async refreshVegCanvases() {
      if (!this.showVeg) return;
      const { primaryCapture, compareCapture } = this.currentState;
      if (primaryCapture) {
        const a = await window.AcrelineVeg.analyzeCapture(primaryCapture);
        if (a) window.AcrelineVeg.paintOverlayTo(this.vegPrimary, a);
      }
      if (compareCapture) {
        const b = await window.AcrelineVeg.analyzeCapture(compareCapture);
        if (b) {
          window.AcrelineVeg.paintOverlayTo(this.vegCompare, b);
          window.AcrelineVeg.paintOverlayTo(this.vegSide, b);
          window.AcrelineVeg.paintOverlayTo(this.vegBlend, b);
        }
      }
    }

    setTool(tool) {
      this.tool = tool;
      this.viewport.classList.toggle('mode-draw', tool === 'draw');
      this.viewport.classList.toggle('mode-pin', tool === 'pin');
      this.viewport.classList.toggle('mode-measure', tool === 'measure');
      this.viewport.classList.toggle('mode-edit', tool === 'edit');
      if (tool !== 'draw') this.drawPoints = [];
      if (tool !== 'measure') this.measurePoints = [];
      if (tool !== 'edit') {
        this.editFieldId = null;
        this.editPoints = [];
        this.editUndoStack = [];
        this.editingVertex = null;
      }
      this.renderOverlay();
    }

    startEditField(field) {
      if (!field || !field.points || field.points.length < 3) return;
      this.editFieldId = field.id;
      this.editPoints = field.points.map(([x, y]) => [x, y]);
      this.editUndoStack = [];
      this.editingVertex = null;
      this.setTool('edit');
      this.focusField(field);
      this.opts.onEditChange?.(this.editPoints);
    }

    stopEditField() {
      this.setTool('pan');
    }

    _pushEditUndo() {
      this.editUndoStack.push(this.editPoints.map(([x, y]) => [x, y]));
      if (this.editUndoStack.length > 40) this.editUndoStack.shift();
    }

    undoToolPoint() {
      if (this.tool === 'draw' && this.drawPoints.length) {
        this.drawPoints.pop();
        this.renderOverlay();
        this.opts.onDrawChange?.(this.drawPoints);
      } else if (this.tool === 'measure' && this.measurePoints.length) {
        this.measurePoints.pop();
        this.renderOverlay();
        this.opts.onMeasureChange?.(this.measurePoints);
      } else if (this.tool === 'edit' && this.editUndoStack.length) {
        this.editPoints = this.editUndoStack.pop();
        this.renderOverlay();
        this.opts.onEditChange?.(this.editPoints);
      }
    }

    updateData(next) {
      const prevPrimarySrc = this.currentState.primaryCapture?.src;
      const prevCompareSrc = this.currentState.compareCapture?.src;
      this.currentState = { ...this.currentState, ...next };

      if (next.farm) {
        this.baseW = next.farm.imageWidth || 1344;
        this.baseH = next.farm.imageHeight || 756;
      }

      const pCap = this.currentState.primaryCapture;
      const cCap = this.currentState.compareCapture;
      const displaySrc = (cap) => {
        if (!cap) return '';
        const isVid = cap.mediaType === 'video' || window.AcrelineStorage?.isVideoUrl?.(cap.storagePath || cap.src);
        return isVid ? (cap.thumb || '') : (cap.src || '');
      };
      const pSrc = displaySrc(pCap);
      const cSrc = displaySrc(cCap);
      if (pCap && pSrc && pSrc !== this._prevPrimaryDisplaySrc) {
        this.imgPrimary.src = pSrc;
        this._prevPrimaryDisplaySrc = pSrc;
      }
      if (cCap && cSrc && cSrc !== this._prevCompareDisplaySrc) {
        this.imgCompare.src = cSrc;
        this.imgBlend.src = cSrc;
        this.imgSide.src = cSrc;
        this._prevCompareDisplaySrc = cSrc;
      }
      void prevPrimarySrc; void prevCompareSrc;

      this._sizeLayers();
      this._applyTransform();
      if (this.showVeg) this.refreshVegCanvases();
      this.renderOverlay();
    }

    renderOverlay() {
      this._renderSvgInto(this.svgPrimary, true);
      if (this.compareMode === 'side') {
        this._renderSvgInto(this.svgSide, false);
      }
    }

    _renderSvgInto(svg, interactive) {
      if (!svg) return;
      svg.innerHTML = '';
      const { farm, fields, observations, livestock, selectedFieldId, selectedObsId } = this.currentState;
      const inv = 1 / Math.max(0.4, this.scale);
      const { fieldAcres, polygonCentroid, distanceMeters } = window.AcrelineStorage;

      // 1. Field polygons
      if (this.showFields && fields && fields.length) {
        for (const f of fields) {
          if (!f.points || f.points.length < 3) continue;
          if (interactive && this.tool === 'edit' && f.id === this.editFieldId) continue;
          const isSel = f.id === selectedFieldId;
          const dim = interactive && this.tool === 'edit';
          const pts = f.points.map(([x, y]) => `${(x * this.baseW).toFixed(1)},${(y * this.baseH).toFixed(1)}`).join(' ');
          const poly = el('polygon', {
            points: pts,
            fill: f.color || '#4F9E65',
            'fill-opacity': dim ? '0.06' : (isSel ? '0.24' : '0.10'),
            stroke: isSel ? '#FFFFFF' : (f.color || '#4F9E65'),
            'stroke-width': dim ? '1.4' : (isSel ? '3.2' : '2'),
            'stroke-linejoin': 'round',
            class: `field-poly${isSel ? ' selected' : ''}`
          });
          if (interactive) {
            poly.addEventListener('click', (e) => {
              if (this.tool !== 'pan' || this.dragMoved) return;
              e.stopPropagation();
              this.opts.onSelectField?.(f.id);
            });
          }
          svg.appendChild(poly);

          // Label pill at centroid
          const [cx, cy] = polygonCentroid(f.points);
          const acres = fieldAcres(f, farm);
          const g = el('g', {
            class: 'field-label-group',
            transform: `translate(${(cx * this.baseW).toFixed(1)}, ${(cy * this.baseH).toFixed(1)}) scale(${inv.toFixed(3)})`
          });
          const labelText = f.name;
          const subText = f.kind === 'water' ? 'Pond' : `${acres.toFixed(0)} ac`;
          const textW = Math.max(66, Math.min(180, labelText.length * 6.8 + 20));
          const bg = el('rect', {
            x: (-textW / 2).toFixed(1),
            y: '-18',
            width: textW.toFixed(1),
            height: '34',
            rx: '8',
            fill: isSel ? '#1C241E' : 'rgba(22, 29, 24, 0.72)',
            stroke: isSel ? '#FFFFFF' : 'rgba(255,255,255,0.22)',
            'stroke-width': isSel ? '1.6' : '1'
          });
          const t1 = el('text', {
            x: '0',
            y: '-3',
            'text-anchor': 'middle',
            fill: '#FFFFFF',
            'font-size': '11',
            'font-weight': '700',
            'font-family': 'Plus Jakarta Sans, sans-serif'
          });
          t1.textContent = labelText;
          const t2 = el('text', {
            x: '0',
            y: '10',
            'text-anchor': 'middle',
            fill: '#D8DDD8',
            'font-size': '9.5',
            'font-weight': '600',
            'font-family': 'IBM Plex Mono, monospace'
          });
          t2.textContent = subText;
          g.append(bg, t1, t2);
          svg.appendChild(g);
        }
      }

      // 2. Livestock herd markers
      if (this.showPins && livestock && livestock.length) {
        for (const h of livestock) {
          if (typeof h.x !== 'number' || typeof h.y !== 'number') continue;
          const g = el('g', {
            class: 'obs-marker',
            transform: `translate(${(h.x * this.baseW).toFixed(1)}, ${(h.y * this.baseH).toFixed(1)}) scale(${inv.toFixed(3)})`
          });
          const badgeW = 54;
          const rect = el('rect', {
            x: (-badgeW / 2).toFixed(1),
            y: '-12',
            width: badgeW,
            height: '24',
            rx: '12',
            fill: '#F6F4EE',
            stroke: '#2D5A3D',
            'stroke-width': '2'
          });
          const txt = el('text', {
            x: '0',
            y: '4',
            'text-anchor': 'middle',
            fill: '#1C241E',
            'font-size': '10',
            'font-weight': '700',
            'font-family': 'IBM Plex Mono, monospace'
          });
          txt.textContent = `${h.headCount} hd`;
          g.append(rect, txt);
          if (interactive) {
            g.addEventListener('click', (e) => {
              if (this.tool !== 'pan' || this.dragMoved) return;
              e.stopPropagation();
              this.opts.onSelectHerd?.(h.id);
            });
          }
          svg.appendChild(g);
        }
      }

      // 3. Observation pins
      if (this.showPins && observations && observations.length) {
        const sevColor = {
          critical: '#7F1D1D',
          urgent: '#B43F32',
          moderate: '#C95B1A',
          watch: '#C47B2B',
          low: '#2B6EA6',
          healthy: '#287549'
        };
        const canDrag = interactive && !this.currentState.readOnly && this.tool === 'pan';
        for (const obs of observations) {
          if (typeof obs.x !== 'number' || typeof obs.y !== 'number') continue;
          const isResolved = obs.status === 'resolved';
          const isSel = obs.id === selectedObsId;
          const fill = isResolved ? '#647068' : (sevColor[obs.severity] || '#C47B2B');
          const g = el('g', {
            class: `obs-marker${canDrag ? ' draggable' : ''}`,
            transform: `translate(${(obs.x * this.baseW).toFixed(1)}, ${(obs.y * this.baseH).toFixed(1)}) scale(${inv.toFixed(3)})`
          });
          // Generous invisible thumb hit target for mobile dragging
          g.appendChild(el('circle', { cx: '0', cy: '-12', r: '22', fill: 'transparent' }));
          if (isSel) {
            g.appendChild(el('circle', { cx: '0', cy: '-12', r: '18', fill: 'rgba(255,255,255,0.28)', stroke: '#FFFFFF', 'stroke-width': '2' }));
          }
          // Crisp pin teardrop
          const path = el('path', {
            d: 'M0,-26 C-7.2,-26 -12.5,-20.7 -12.5,-13.8 C-12.5,-5.8 0,2 0,2 C0,2 12.5,-5.8 12.5,-13.8 C12.5,-20.7 7.2,-26 0,-26 Z',
            fill,
            stroke: '#FFFFFF',
            'stroke-width': '2'
          });
          const dot = el('circle', { cx: '0', cy: '-14', r: '4.2', fill: '#FFFFFF' });
          g.append(path, dot);
          if (canDrag) {
            let dragging = false;
            let moved = false;
            let startX = 0;
            let startY = 0;
            let lastPt = [obs.x, obs.y];
            g.addEventListener('pointerdown', (e) => {
              e.stopPropagation();
              dragging = true;
              moved = false;
              startX = e.clientX;
              startY = e.clientY;
              lastPt = [obs.x, obs.y];
              g.setPointerCapture(e.pointerId);
            });
            g.addEventListener('pointermove', (e) => {
              if (!dragging) return;
              e.stopPropagation();
              if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return;
              moved = true;
              lastPt = this.clientToNormalized(e.clientX, e.clientY);
              g.setAttribute('transform', `translate(${(lastPt[0] * this.baseW).toFixed(1)}, ${(lastPt[1] * this.baseH).toFixed(1)}) scale(${inv.toFixed(3)})`);
            });
            const endPin = (e) => {
              if (!dragging) return;
              e.stopPropagation();
              dragging = false;
              if (moved) {
                obs.x = lastPt[0];
                obs.y = lastPt[1];
                this.opts.onMoveObs?.(obs.id, lastPt);
              } else {
                this.opts.onSelectObs?.(obs.id);
              }
            };
            g.addEventListener('pointerup', endPin);
            g.addEventListener('pointercancel', endPin);
          } else if (interactive) {
            g.addEventListener('click', (e) => {
              if (this.tool !== 'pan' || this.dragMoved) return;
              e.stopPropagation();
              this.opts.onSelectObs?.(obs.id);
            });
          }
          svg.appendChild(g);
        }
      }

      // 4. Active drawing polygon preview
      if (interactive && this.tool === 'draw' && this.drawPoints.length) {
        const ptsStr = this.drawPoints.map(([x, y]) => `${(x * this.baseW).toFixed(1)},${(y * this.baseH).toFixed(1)}`).join(' ');
        if (this.drawPoints.length >= 3) {
          svg.appendChild(el('polygon', {
            points: ptsStr,
            fill: '#E5A44D',
            'fill-opacity': '0.26',
            stroke: '#FFFFFF',
            'stroke-width': (2.4 * inv).toFixed(2)
          }));
        } else {
          svg.appendChild(el('polyline', {
            points: ptsStr,
            fill: 'none',
            stroke: '#FFFFFF',
            'stroke-width': (2.4 * inv).toFixed(2),
            'stroke-dasharray': `${6 * inv} ${4 * inv}`
          }));
        }
        this.drawPoints.forEach(([x, y], i) => {
          svg.appendChild(el('circle', {
            cx: (x * this.baseW).toFixed(1),
            cy: (y * this.baseH).toFixed(1),
            r: (i === 0 ? 7 : 5) * inv,
            fill: i === 0 ? '#E5A44D' : '#FFFFFF',
            stroke: '#1C241E',
            'stroke-width': 1.8 * inv
          }));
        });
      }

      // 4b. Interactive field outline reshape editor
      if (interactive && this.tool === 'edit' && this.editPoints.length >= 3) {
        const ptsStr = this.editPoints.map(([x, y]) => `${(x * this.baseW).toFixed(1)},${(y * this.baseH).toFixed(1)}`).join(' ');
        const editPoly = el('polygon', {
          points: ptsStr,
          fill: '#E5A44D',
          'fill-opacity': '0.28',
          stroke: '#FFFFFF',
          'stroke-width': (2.8 * inv).toFixed(2),
          'stroke-linejoin': 'round'
        });
        svg.appendChild(editPoly);

        const n = this.editPoints.length;
        const midEls = [];
        for (let i = 0; i < n; i++) {
          const a = this.editPoints[i];
          const b = this.editPoints[(i + 1) % n];
          const mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
          const mg = el('g', {
            class: 'midpoint-handle',
            transform: `translate(${(mid[0] * this.baseW).toFixed(1)}, ${(mid[1] * this.baseH).toFixed(1)}) scale(${inv.toFixed(3)})`
          });
          mg.appendChild(el('circle', { r: '14', fill: 'transparent' }));
          mg.appendChild(el('circle', { r: '8', fill: 'rgba(28,36,30,0.85)', stroke: '#FFFFFF', 'stroke-width': '1.6' }));
          const ptTxt = el('text', { x: '0', y: '3.5', 'text-anchor': 'middle', fill: '#FFFFFF', 'font-size': '12', 'font-weight': '700' });
          ptTxt.textContent = '+';
          mg.appendChild(ptTxt);
          mg.addEventListener('pointerdown', (e) => e.stopPropagation());
          mg.addEventListener('click', (e) => {
            e.stopPropagation();
            this._pushEditUndo();
            this.editPoints.splice(i + 1, 0, mid);
            this.renderOverlay();
            this.opts.onEditChange?.(this.editPoints);
          });
          svg.appendChild(mg);
          midEls.push(mg);
        }

        const removeVertex = (idx) => {
          if (this.editPoints.length <= 3) return;
          this._pushEditUndo();
          this.editPoints.splice(idx, 1);
          this.renderOverlay();
          this.opts.onEditChange?.(this.editPoints);
        };

        this.editPoints.forEach(([x, y], idx) => {
          const vg = el('g', {
            class: 'vertex-handle',
            transform: `translate(${(x * this.baseW).toFixed(1)}, ${(y * this.baseH).toFixed(1)}) scale(${inv.toFixed(3)})`
          });
          vg.appendChild(el('circle', { r: '18', fill: 'transparent' }));
          vg.appendChild(el('circle', { r: '11', fill: 'rgba(229,164,77,0.45)' }));
          vg.appendChild(el('circle', { r: '7.5', fill: '#FFFFFF', stroke: '#1C241E', 'stroke-width': '2.4' }));

          let moved = false;
          vg.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
            moved = false;
            this._pushEditUndo();
            this.editingVertex = idx;
            vg.setPointerCapture(e.pointerId);
          });
          vg.addEventListener('pointermove', (e) => {
            if (this.editingVertex !== idx) return;
            e.stopPropagation();
            moved = true;
            const np = this.clientToNormalized(e.clientX, e.clientY);
            this.editPoints[idx] = np;
            editPoly.setAttribute('points', this.editPoints.map(([px, py]) => `${(px * this.baseW).toFixed(1)},${(py * this.baseH).toFixed(1)}`).join(' '));
            vg.setAttribute('transform', `translate(${(np[0] * this.baseW).toFixed(1)}, ${(np[1] * this.baseH).toFixed(1)}) scale(${inv.toFixed(3)})`);
            const len = this.editPoints.length;
            for (let k = 0; k < midEls.length && k < len; k++) {
              const a = this.editPoints[k];
              const b = this.editPoints[(k + 1) % len];
              const mx = (a[0] + b[0]) * 0.5;
              const my = (a[1] + b[1]) * 0.5;
              midEls[k].setAttribute('transform', `translate(${(mx * this.baseW).toFixed(1)}, ${(my * this.baseH).toFixed(1)}) scale(${inv.toFixed(3)})`);
            }
            this.opts.onEditChange?.(this.editPoints);
          });
          const endDrag = (e) => {
            if (this.editingVertex !== idx) return;
            e.stopPropagation();
            this.editingVertex = null;
            if (!moved) {
              this.editUndoStack.pop();
              const now = Date.now();
              if (this._lastVertexTap.idx === idx && now - this._lastVertexTap.time < 380) {
                this._lastVertexTap = { idx: -1, time: 0 };
                removeVertex(idx);
                return;
              }
              this._lastVertexTap = { idx, time: now };
            }
            this.renderOverlay();
            this.opts.onEditChange?.(this.editPoints);
          };
          vg.addEventListener('pointerup', endDrag);
          vg.addEventListener('pointercancel', endDrag);
          vg.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            removeVertex(idx);
          });
          svg.appendChild(vg);
        });
      }

      // 5. Active measurement line
      if (interactive && this.tool === 'measure' && this.measurePoints.length) {
        if (this.measurePoints.length >= 2) {
          const [p1, p2] = this.measurePoints;
          const distM = distanceMeters(p1, p2, farm);
          const distFt = distM * 3.28084;
          svg.appendChild(el('line', {
            x1: (p1[0] * this.baseW).toFixed(1),
            y1: (p1[1] * this.baseH).toFixed(1),
            x2: (p2[0] * this.baseW).toFixed(1),
            y2: (p2[1] * this.baseH).toFixed(1),
            stroke: '#FFFFFF',
            'stroke-width': (2.8 * inv).toFixed(2)
          }));
          const mx = ((p1[0] + p2[0]) * 0.5) * this.baseW;
          const my = ((p1[1] + p2[1]) * 0.5) * this.baseH;
          const g = el('g', { transform: `translate(${mx.toFixed(1)}, ${(my - 14 * inv).toFixed(1)}) scale(${inv.toFixed(3)})` });
          const label = `${Math.round(distFt).toLocaleString()} ft (${Math.round(distM)} m)`;
          const bw = label.length * 7 + 16;
          g.appendChild(el('rect', { x: -bw / 2, y: -12, width: bw, height: 22, rx: 6, fill: '#1C241E', stroke: '#E5A44D', 'stroke-width': 1.5 }));
          const t = el('text', { x: 0, y: 3, 'text-anchor': 'middle', fill: '#fff', 'font-size': 11, 'font-weight': 700, 'font-family': 'IBM Plex Mono, monospace' });
          t.textContent = label;
          g.appendChild(t);
          svg.appendChild(g);
        }
        for (const [x, y] of this.measurePoints) {
          svg.appendChild(el('circle', {
            cx: (x * this.baseW).toFixed(1),
            cy: (y * this.baseH).toFixed(1),
            r: 6 * inv,
            fill: '#E5A44D',
            stroke: '#FFFFFF',
            'stroke-width': 2 * inv
          }));
        }
      }
    }

    _bindEvents() {
      // Split handle drag
      let splitDragging = false;
      this.splitHandle.addEventListener('pointerdown', (e) => {
        splitDragging = true;
        this.splitHandle.setPointerCapture(e.pointerId);
        e.stopPropagation();
      });
      this.splitHandle.addEventListener('pointermove', (e) => {
        if (!splitDragging) return;
        const rect = this.viewport.getBoundingClientRect();
        this.setSplitPos(((e.clientX - rect.left) / rect.width) * 100);
        e.stopPropagation();
      });
      const endSplit = () => { splitDragging = false; };
      this.splitHandle.addEventListener('pointerup', endSplit);
      this.splitHandle.addEventListener('pointercancel', endSplit);
      this.splitHandle.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft') this.setSplitPos(this.splitPos - 4);
        if (e.key === 'ArrowRight') this.setSplitPos(this.splitPos + 4);
      });

      // Pointer pan + pinch-zoom + tool tap
      this.viewport.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.map-toolbar-top, .map-controls-right, .overlay-legend, .tool-banner, .split-handle, .vertex-handle, .midpoint-handle')) return;
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        this.viewport.setPointerCapture(e.pointerId);

        if (this.pointers.size === 2) {
          const [a, b] = Array.from(this.pointers.values());
          this.pinchStartDist = Math.hypot(b.x - a.x, b.y - a.y);
          this.pinchStartScale = this.scale;
          this.pinchCenter = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
          this.isDragging = false;
        } else if (this.pointers.size === 1) {
          this.isDragging = true;
          this.dragMoved = false;
          this.lastX = e.clientX;
          this.lastY = e.clientY;
          if (this.tool === 'pan') this.viewport.classList.add('grabbing');
        }
      });

      this.viewport.addEventListener('pointermove', (e) => {
        if (!this.pointers.has(e.pointerId)) return;
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

        if (this.pointers.size === 2) {
          const [a, b] = Array.from(this.pointers.values());
          const dist = Math.hypot(b.x - a.x, b.y - a.y);
          if (this.pinchStartDist > 0) {
            const targetScale = this.pinchStartScale * (dist / this.pinchStartDist);
            const cx = (a.x + b.x) * 0.5;
            const cy = (a.y + b.y) * 0.5;
            this.zoomAt(targetScale / this.scale, cx, cy);
          }
          this.dragMoved = true;
          return;
        }

        if (this.isDragging) {
          const dx = e.clientX - this.lastX;
          const dy = e.clientY - this.lastY;
          if (Math.abs(dx) + Math.abs(dy) > 2.5) this.dragMoved = true;
          if (this.tool === 'pan' || this.tool === 'edit' || this.dragMoved) {
            this.tx += dx;
            this.ty += dy;
            this.lastX = e.clientX;
            this.lastY = e.clientY;
            this._userMoved = true;
            this._applyTransform();
          }
        }
      });

      const handleUp = (e) => {
        const wasSingleTap = this.pointers.size === 1 && !this.dragMoved && !e.target.closest('.map-toolbar-top, .map-controls-right, .overlay-legend, .tool-banner, .split-handle, .vertex-handle, .midpoint-handle');
        this.pointers.delete(e.pointerId);
        if (this.pointers.size < 2) this.pinchStartDist = 0;
        if (this.pointers.size === 0) {
          this.isDragging = false;
          this.viewport.classList.remove('grabbing');
        }

        if (wasSingleTap) {
          const pt = this.clientToNormalized(e.clientX, e.clientY);
          if (this.tool === 'pin') {
            this.opts.onPinTap?.(pt);
          } else if (this.tool === 'draw') {
            this.drawPoints.push(pt);
            this.renderOverlay();
            this.opts.onDrawChange?.(this.drawPoints);
          } else if (this.tool === 'measure') {
            if (this.measurePoints.length >= 2) this.measurePoints = [];
            this.measurePoints.push(pt);
            this.renderOverlay();
            this.opts.onMeasureChange?.(this.measurePoints);
          }
        }
      };

      this.viewport.addEventListener('pointerup', handleUp);
      this.viewport.addEventListener('pointercancel', handleUp);

      // Wheel zoom
      this.viewport.addEventListener('wheel', (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.14 : 0.88;
        this.zoomAt(factor, e.clientX, e.clientY);
      }, { passive: false });

      // Double-click zoom in
      this.viewport.addEventListener('dblclick', (e) => {
        if (this.tool !== 'pan') return;
        if (e.target.closest('.map-toolbar-top, .map-controls-right, .overlay-legend, .tool-banner')) return;
        this.zoomAt(1.6, e.clientX, e.clientY);
      });
    }
  }

  window.AerialMap = AerialMap;
})();
