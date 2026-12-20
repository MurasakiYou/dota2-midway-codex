/* ==========================================================================
   MIDWAY OF MADNESS — VAC-SAFE LIVE SCREEN-VISION SHOP SCANNER (v2)
   - Excluded from capture via WDA_EXCLUDEFROMCAPTURE (zero feedback loop)
   - Dual-metric matching: ZNCC (shape/pattern) + Brightness-Normalized RGB MAE
     (rejects wrong-color terrain & low-contrast gradients)
   - 2-frame temporal stability filter (eliminates moving game-world noise)
   - Hard sanity cap so the screen can NEVER flood with false boxes
   ========================================================================== */

(function () {
  // Normalized reference height (0.5x of 1080p Panorama = 540px tall)
  // At 1080p: .BasicItemImage = 80x58 -> at 540p: 40x29
  // At 1080p: .RecipeItemImage = 58x42 -> at 540p: 29x21
  const NORM_H = 540;
  const SCALES = [
    { name: 'basic', w: 40, h: 29 },
    { name: 'recipe', w: 29, h: 21 },
  ];

  const FINE_W = 12;
  const FINE_H = 9;
  const COARSE_W = 6;
  const COARSE_H = 4;
  const INSET = 0.12;

  const MAX_RAW_HITS_SANITY = 12;
  const MAX_DISPLAY_HITS = 8;

  class ShopVisionScanner {
    constructor() {
      this.running = false;
      this.stream = null;
      this.video = null;
      this.timer = null;
      this.busy = false;
      this.threshold = 0.90; // Strict ZNCC threshold
      this.maxMae = 26;      // Brightness-normalized RGB Mean Absolute Error (0..255)
      this.intervalMs = 350; // Fast scan (~2.8 Hz) so 2-frame confirmation takes ~0.7s

      this.frameCanvas = document.createElement('canvas');
      this.frameCtx = this.frameCanvas.getContext('2d', { willReadFrequently: true });
      this.tplCanvas = document.createElement('canvas');
      this.tplCtx = this.tplCanvas.getContext('2d', { willReadFrequently: true });

      this.templateCache = new Map();
      this.prevFrameHits = []; // For 2-frame temporal stability confirmation
      this.onMatches = null;
      this.onStats = null;
      this.getWatchlist = null;
      this.activeDisplayBounds = { x: 0, y: 0, width: 1920, height: 1080 };
    }

    // Extract both unit-norm zero-mean RGB vector (for ZNCC) AND raw RGB + mean brightness (for color MAE)
    static extractPatch(rgba, imgW, rx, ry, rw, rh, gridW, gridH, needRaw) {
      const len = gridW * gridH * 3;
      const raw = new Float32Array(len);
      const insetX = rw * INSET;
      const insetY = rh * INSET;
      const innerW = rw - 2 * insetX;
      const innerH = rh - 2 * insetY;

      let sum = 0;
      let idx = 0;
      for (let gy = 0; gy < gridH; gy++) {
        const py = Math.floor(ry + insetY + ((gy + 0.5) / gridH) * innerH);
        const rowOff = py * imgW;
        for (let gx = 0; gx < gridW; gx++) {
          const px = Math.floor(rx + insetX + ((gx + 0.5) / gridW) * innerW);
          const pOff = (rowOff + px) * 4;
          const r = rgba[pOff];
          const g = rgba[pOff + 1];
          const b = rgba[pOff + 2];
          raw[idx] = r;
          raw[idx + 1] = g;
          raw[idx + 2] = b;
          sum += r + g + b;
          idx += 3;
        }
      }

      const mean = sum / len;
      if (mean < 16) return null; // Pitch-black / fogged region — reject

      const norm = new Float32Array(len);
      let sqSum = 0;
      for (let i = 0; i < len; i++) {
        const d = raw[i] - mean;
        norm[i] = d;
        sqSum += d * d;
      }

      // Require real internal icon contrast (stdDev >= 22, i.e. variance >= 484)
      const variance = sqSum / len;
      if (variance < 484) return null;

      const invNorm = 1 / Math.sqrt(sqSum);
      for (let i = 0; i < len; i++) norm[i] *= invNorm;

      return needRaw ? { norm, raw, mean, stdDev: Math.sqrt(variance) } : { norm };
    }

    static dot(a, b) {
      let s = 0;
      for (let i = 0; i < a.length; i++) s += a[i] * b[i];
      return s;
    }

    // Brightness-scaled RGB Mean Absolute Error (allows 0.45x dimmed CantAfford up to 1.55x hovered,
    // while strictly rejecting wrong hues/colors!)
    static computeColorMae(patchObj, tplObj) {
      const ratio = patchObj.mean / Math.max(1, tplObj.mean);
      if (ratio < 0.40 || ratio > 1.65) return 999;

      const p = patchObj.raw;
      const t = tplObj.raw;
      let errSum = 0;
      for (let i = 0; i < p.length; i++) {
        errSum += Math.abs(p[i] - t[i] * ratio);
      }
      // Normalize error back to template brightness scale so dimmed patches aren't artificially easier
      const normFactor = Math.max(0.55, Math.min(1.25, ratio));
      return (errSum / p.length) / normFactor;
    }

    async loadTemplate(itemId, iconUrl) {
      if (this.templateCache.has(itemId)) return this.templateCache.get(itemId);

      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error(`Failed to load ${iconUrl}`));
        el.src = iconUrl;
      });

      this.tplCanvas.width = img.naturalWidth || 88;
      this.tplCanvas.height = img.naturalHeight || 64;
      this.tplCtx.clearRect(0, 0, this.tplCanvas.width, this.tplCanvas.height);
      this.tplCtx.drawImage(img, 0, 0);
      const data = this.tplCtx.getImageData(0, 0, this.tplCanvas.width, this.tplCanvas.height).data;

      const coarse = ShopVisionScanner.extractPatch(
        data, this.tplCanvas.width, 0, 0, this.tplCanvas.width, this.tplCanvas.height, COARSE_W, COARSE_H, false
      );
      const fine = ShopVisionScanner.extractPatch(
        data, this.tplCanvas.width, 0, 0, this.tplCanvas.width, this.tplCanvas.height, FINE_W, FINE_H, true
      );

      const entry = { itemId, coarse, fine };
      this.templateCache.set(itemId, entry);
      return entry;
    }

    async start(sourceId, displayBounds, options = {}) {
      this.stop();
      this.activeDisplayBounds = displayBounds || { x: 0, y: 0, width: 1920, height: 1080 };
      if (options.threshold) this.setThreshold(options.threshold);
      if (options.intervalMs) this.intervalMs = options.intervalMs;

      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: 'desktop',
            chromeMediaSourceId: sourceId,
            maxFrameRate: 5,
          },
        },
      });

      this.video = document.createElement('video');
      this.video.srcObject = this.stream;
      this.video.muted = true;
      await this.video.play();

      this.running = true;
      this.prevFrameHits = [];
      this.timer = setInterval(() => this.scanTick(), this.intervalMs);
      setTimeout(() => this.scanTick(), 250);
    }

    stop() {
      this.running = false;
      this.prevFrameHits = [];
      if (this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      if (this.stream) {
        this.stream.getTracks().forEach(t => t.stop());
        this.stream = null;
      }
      this.video = null;
      this.busy = false;
      if (this.onMatches) this.onMatches([]);
    }

    setThreshold(val) {
      this.threshold = val;
      // Scale color MAE allowance with strictness
      if (val >= 0.92) this.maxMae = 22;
      else if (val >= 0.89) this.maxMae = 26;
      else this.maxMae = 31;
    }

    // Detect non-black active game viewport (handles letterboxed / centered Dota 2 inside 1440p/4K monitors!)
    static detectActiveViewport(rgba, w, h) {
      const isLit = (x, y) => {
        const o = (y * w + x) * 4;
        return (rgba[o] + rgba[o + 1] + rgba[o + 2]) > 24;
      };
      let top = 0, bottom = h - 1, left = 0, right = w - 1;
      const sampleCols = 24;
      const sampleRows = 16;

      for (let y = 0; y < Math.floor(h * 0.4); y++) {
        let hits = 0;
        for (let i = 1; i < sampleCols; i++) if (isLit(Math.floor((i * w) / sampleCols), y)) hits++;
        if (hits >= 2) { top = y; break; }
      }
      for (let y = h - 1; y > Math.floor(h * 0.6); y--) {
        let hits = 0;
        for (let i = 1; i < sampleCols; i++) if (isLit(Math.floor((i * w) / sampleCols), y)) hits++;
        if (hits >= 2) { bottom = y; break; }
      }
      for (let x = 0; x < Math.floor(w * 0.4); x++) {
        let hits = 0;
        for (let i = 1; i < sampleRows; i++) if (isLit(x, Math.floor((i * h) / sampleRows))) hits++;
        if (hits >= 2) { left = x; break; }
      }
      for (let x = w - 1; x > Math.floor(w * 0.6); x--) {
        let hits = 0;
        for (let i = 1; i < sampleRows; i++) if (isLit(x, Math.floor((i * h) / sampleRows))) hits++;
        if (hits >= 2) { right = x; break; }
      }

      const vw = right - left + 1;
      const vh = bottom - top + 1;
      if (vw < w * 0.35 || vh < h * 0.35) {
        return { x: 0, y: 0, w, h };
      }
      return { x: left, y: top, w: vw, h: vh };
    }

    matchFrameImageData(rgba, normW, normH, templatesWithMeta, requireTemporal = false, viewportMapping = null) {
      const t0 = performance.now();

      // Midway of Madness ShopBody ROI inside the normalized game viewport (excludes top HUD and bottom inventory bar!)
      const roiX0 = Math.floor(normW * 0.14);
      const roiX1 = Math.floor(normW * 0.86);
      const roiY0 = Math.floor(normH * 0.08);
      const roiY1 = Math.floor(normH * 0.78);

      const coarseThreshold = Math.max(0.66, this.threshold - 0.18);
      const rawHits = [];

      const activeScales = SCALES;

      for (const scale of activeScales) {
        const sw = scale.w;
        const sh = scale.h;
        const stride = 2;
        const maxX = roiX1 - sw;
        const maxY = roiY1 - sh;

        const candidates = [];
        for (let y = roiY0; y <= maxY; y += stride) {
          for (let x = roiX0; x <= maxX; x += stride) {
            const pCoarse = ShopVisionScanner.extractPatch(
              rgba, normW, x, y, sw, sh, COARSE_W, COARSE_H, false
            );
            if (!pCoarse) continue;

            let bestScore = coarseThreshold;
            let bestTpl = null;
            for (let ti = 0; ti < templatesWithMeta.length; ti++) {
              const t = templatesWithMeta[ti];
              if (!t.coarse || !t.fine) continue;
              const s = ShopVisionScanner.dot(pCoarse.norm, t.coarse.norm);
              if (s > bestScore) {
                bestScore = s;
                bestTpl = t;
              }
            }
            if (bestTpl) {
              candidates.push({ x, y, tpl: bestTpl });
            }
          }
        }

        // Fine refinement (±2px at 1px step) with BOTH ZNCC AND Brightness-Normalized RGB MAE!
        const checked = new Set();
        for (const cand of candidates) {
          let bestFine = this.threshold;
          let bestMae = this.maxMae;
          let bestX = -1;
          let bestY = -1;

          const minRx = Math.max(roiX0, cand.x - stride);
          const maxRx = Math.min(maxX, cand.x + stride);
          const minRy = Math.max(roiY0, cand.y - stride);
          const maxRy = Math.min(maxY, cand.y + stride);

          for (let ry = minRy; ry <= maxRy; ry++) {
            for (let rx = minRx; rx <= maxRx; rx++) {
              const key = (ry << 12) | rx;
              if (checked.has(key)) continue;
              const pFine = ShopVisionScanner.extractPatch(
                rgba, normW, rx, ry, sw, sh, FINE_W, FINE_H, true
              );
              if (!pFine) continue;
              const score = ShopVisionScanner.dot(pFine.norm, cand.tpl.fine.norm);
              if (score < bestFine) continue;
              const mae = ShopVisionScanner.computeColorMae(pFine, cand.tpl.fine);
              if (mae > this.maxMae) continue;

              bestFine = score;
              bestMae = mae;
              bestX = rx;
              bestY = ry;
            }
          }

          if (bestX >= 0) {
            checked.add((bestY << 12) | bestX);
            // Map normalized viewport coordinates back to full monitor 0..1 coordinates
            const vx = viewportMapping ? viewportMapping.nx : 0;
            const vy = viewportMapping ? viewportMapping.ny : 0;
            const vw = viewportMapping ? viewportMapping.nw : 1;
            const vh = viewportMapping ? viewportMapping.nh : 1;
            rawHits.push({
              itemId: cand.tpl.itemId,
              itemName: cand.tpl.itemName,
              forAntiques: cand.tpl.forAntiques,
              isRecipeScroll: cand.tpl.isRecipeScroll,
              isReadyAntique: cand.tpl.isReadyAntique,
              scaleName: scale.name,
              score: bestFine,
              mae: bestMae,
              nx: vx + (bestX / normW) * vw,
              ny: vy + (bestY / normH) * vh,
              nw: (sw / normW) * vw,
              nh: (sh / normH) * vh,
            });
          }
        }
      }

      // Non-Maximum Suppression
      rawHits.sort((a, b) => b.score - a.score);
      const nmsHits = [];
      for (const h of rawHits) {
        const overlaps = nmsHits.some(k => {
          const ix = Math.max(0, Math.min(h.nx + h.nw, k.nx + k.nw) - Math.max(h.nx, k.nx));
          const iy = Math.max(0, Math.min(h.ny + h.nh, k.ny + k.nh) - Math.max(h.ny, k.ny));
          const inter = ix * iy;
          const minArea = Math.min(h.nw * h.nh, k.nw * k.nh);
          return inter > minArea * 0.2;
        });
        if (!overlaps) nmsHits.push(h);
      }

      // Hard sanity guard: Midway shop never displays > 12 matching antique components at once
      if (nmsHits.length > MAX_RAW_HITS_SANITY) {
        this.prevFrameHits = [];
        return { matches: [], elapsedMs: Math.round(performance.now() - t0), abortedNoise: true };
      }

      // 2-Frame Temporal Stability Confirmation (rejects transient combat/camera frames!)
      let confirmed = nmsHits;
      if (requireTemporal) {
        confirmed = nmsHits.filter(h =>
          this.prevFrameHits.some(p =>
            p.itemId === h.itemId &&
            Math.abs(p.nx - h.nx) < 0.008 &&
            Math.abs(p.ny - h.ny) < 0.012
          )
        );
      }
      this.prevFrameHits = nmsHits;

      const finalMatches = confirmed.slice(0, MAX_DISPLAY_HITS);
      const elapsedMs = Math.round(performance.now() - t0);
      return { matches: finalMatches, elapsedMs, abortedNoise: false };
    }

    async scanTick() {
      if (!this.running || this.busy || !this.video || this.video.readyState < 2) return;
      this.busy = true;
      try {
        const vw = this.video.videoWidth;
        const vh = this.video.videoHeight;
        if (!vw || !vh) return;

        // Step 1: Draw full monitor to small probe canvas to auto-detect any black letterboxing
        const probeW = 480;
        const probeH = Math.round((vh / vw) * probeW);
        if (!this.probeCanvas) {
          this.probeCanvas = document.createElement('canvas');
          this.probeCtx = this.probeCanvas.getContext('2d', { willReadFrequently: true });
        }
        this.probeCanvas.width = probeW;
        this.probeCanvas.height = probeH;
        this.probeCtx.drawImage(this.video, 0, 0, probeW, probeH);
        const probeData = this.probeCtx.getImageData(0, 0, probeW, probeH).data;
        const vp = ShopVisionScanner.detectActiveViewport(probeData, probeW, probeH);

        // Convert detected viewport back to video pixel rect & full-screen 0..1 mapping
        const sx = Math.floor((vp.x / probeW) * vw);
        const sy = Math.floor((vp.y / probeH) * vh);
        const sw = Math.max(1, Math.floor((vp.w / probeW) * vw));
        const sh = Math.max(1, Math.floor((vp.h / probeH) * vh));
        const viewportMapping = {
          nx: vp.x / probeW,
          ny: vp.y / probeH,
          nw: vp.w / probeW,
          nh: vp.h / probeH,
        };

        // Step 2: Normalize the active game viewport to NORM_H = 540
        const normH = NORM_H;
        const normW = Math.round((sw / sh) * normH);
        if (this.frameCanvas.width !== normW || this.frameCanvas.height !== normH) {
          this.frameCanvas.width = normW;
          this.frameCanvas.height = normH;
        }

        this.frameCtx.drawImage(this.video, sx, sy, sw, sh, 0, 0, normW, normH);
        const rgba = this.frameCtx.getImageData(0, 0, normW, normH).data;

        const watchlist = this.getWatchlist ? this.getWatchlist() : [];
        if (watchlist.length === 0) {
          this.prevFrameHits = [];
          if (this.onMatches) this.onMatches([]);
          return;
        }

        const templates = [];
        for (const w of watchlist) {
          try {
            const tpl = await this.loadTemplate(w.itemId, w.iconUrl);
            templates.push({ ...tpl, ...w });
          } catch (_) {}
        }

        const { matches, elapsedMs } = this.matchFrameImageData(rgba, normW, normH, templates, true, viewportMapping);
        if (this.onMatches) this.onMatches(matches);
        if (this.onStats) this.onStats({ elapsedMs, watchedCount: templates.length, hitCount: matches.length });
      } catch (err) {
        console.error('ShopScanner tick error:', err);
      } finally {
        this.busy = false;
      }
    }
  }

  globalThis.ShopVisionScanner = ShopVisionScanner;
})();
