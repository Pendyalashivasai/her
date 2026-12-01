(() => {
  'use strict';

  const PORTRAITS = (window.PORTRAITS && window.PORTRAITS.length)
    ? window.PORTRAITS
    : (window.PORTRAIT_DATA ? [window.PORTRAIT_DATA] : []);

  if (!PORTRAITS.length || !PORTRAITS[0].cells) {
    console.error('Portrait data missing.');
    return;
  }

  // Region identifiers matching portrait-data.js
  const R_HAIR  = 1;
  const R_FACE  = 2;
  const R_EYE_L = 3;
  const R_EYE_R = 4;
  const R_BINDI = 5;
  const R_HAND  = 6;
  const R_BODY  = 7;

  const FALL_GLYPHS = ['.', ':', ',', ';', '-', '~', '+', '*', '!', '?'];
  const LID_SKIN_RAMP = [4, 6, 7, 8, 9, 12, 13, 14, 15]; // smooth skin texture chars: ;-~=+*#%@0

  let DATA, COLS, ROWS, SRC_W, SRC_H, CELL_W, CELL_H, RAMP, RAMP_LEN;
  let FACE_CX, FACE_CY, EYE_MID_X, EYE_MID_Y;
  let activePortraitIdx = 0;
  let isColorMode = true;

  // Timeline constants (seconds)
  const PHASE1_END = 5.0;     // 0–5s: top-to-bottom portrait materialization
  const REVEAL_END = 7.0;     // 5–7s: 2-second full portrait reveal hold
  const ZOOM_END   = 10.4;    // 7–10.4s: smooth cinematic zoom toward face

  // Canvas setup
  const canvas = document.getElementById('wallpaper');
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });

  // Offscreen lightweight bloom canvas (1/4 resolution) for subtle silver-white highlight glow
  const glowCanvas = document.createElement('canvas');
  const glowCtx = glowCanvas.getContext('2d', { alpha: true });

  // 8x8x8 (512-color) RGB palette buckets on pure black background
  const C_BITS = 8;
  const BUCKETS = C_BITS * C_BITS * C_BITS;
  const PALETTE = new Array(BUCKETS);
  for (let r = 0; r < C_BITS; r++) {
    const rv = Math.round((r / (C_BITS - 1)) * 255);
    for (let g = 0; g < C_BITS; g++) {
      const gv = Math.round((g / (C_BITS - 1)) * 255);
      for (let b = 0; b < C_BITS; b++) {
        const bv = Math.round((b / (C_BITS - 1)) * 255);
        PALETTE[(r << 6) | (g << 3) | b] = `rgb(${rv},${gv},${bv})`;
      }
    }
  }

  // Deterministic pseudo-random helper
  function hash01(n) {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
    return s - Math.floor(s);
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function smootherstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  // =========================================================================
  // CELL STORAGE (Typed arrays for zero-GC 60 FPS performance)
  // =========================================================================
  let N = 0;
  let baseX, baseY, baseIdx, baseLum, baseR, baseG, baseB, regionArr, hairWeight, hairStrand, hairZone, eyeU, eyeV, isHairEdge;
  let faceSkinR = 195, faceSkinG = 140, faceSkinB = 110;
  let seedA, seedB, seedC;
  let spawnTime, lockTime, fallStartY, fallDriftX, floatHold;
  let curOffX, curOffY, curVelX, curVelY;
  let hairEdgeIndices = [];
  const MAX_EXTRA_PARTICLES = 200;
  const bucketHead = new Int32Array(BUCKETS);
  let cellNext, cellChar, cellSX, cellSY;
  let glowChar, glowX, glowY, glowAlpha;
  let glowCnt = 0;

  function initCellStorage(portraitData) {
    DATA = portraitData;
    COLS = DATA.cols;
    ROWS = DATA.rows;
    SRC_W = DATA.srcW;
    SRC_H = DATA.srcH;
    CELL_W = SRC_W / COLS;
    CELL_H = SRC_H / ROWS;
    RAMP = DATA.ramp;
    RAMP_LEN = RAMP.length;
    FACE_CX = DATA.faceCenter[0] * SRC_W;
    FACE_CY = DATA.faceCenter[1] * SRC_H;
    EYE_MID_X = ((DATA.eyes.left.cx + DATA.eyes.right.cx) * 0.5) * SRC_W;
    EYE_MID_Y = ((DATA.eyes.left.cy + DATA.eyes.right.cy) * 0.5) * SRC_H;

    const rawCells = DATA.cells;
    N = rawCells.length;

    baseX       = new Float32Array(N);
    baseY       = new Float32Array(N);
    baseIdx     = new Uint8Array(N);
    baseLum     = new Uint8Array(N);
    baseR       = new Uint8Array(N);
    baseG       = new Uint8Array(N);
    baseB       = new Uint8Array(N);
    regionArr   = new Uint8Array(N);
    hairWeight  = new Float32Array(N);
    hairStrand  = new Uint8Array(N);
    hairZone    = new Uint8Array(N);
    eyeU        = new Float32Array(N);
    eyeV        = new Float32Array(N);
    isHairEdge  = new Uint8Array(N);

    seedA       = new Float32Array(N);
    seedB       = new Float32Array(N);
    seedC       = new Float32Array(N);

    spawnTime   = new Float32Array(N);
    lockTime    = new Float32Array(N);
    fallStartY  = new Float32Array(N);
    fallDriftX  = new Float32Array(N);
    floatHold   = new Float32Array(N);

    curOffX     = new Float32Array(N);
    curOffY     = new Float32Array(N);
    curVelX     = new Float32Array(N);
    curVelY     = new Float32Array(N);

    hairEdgeIndices = [];

    let minRow = ROWS;
    for (let i = 0; i < N; i++) {
      if (rawCells[i][1] < minRow) minRow = rawCells[i][1];
    }
    const activeRowStart = Math.max(0, minRow - 2);

    let skinSumR = 0, skinSumG = 0, skinSumB = 0, skinCnt = 0;
    for (let i = 0; i < N; i++) {
      const cell = rawCells[i];
      const col = cell[0];
      const row = cell[1];
      const idx = cell[2];
      const lum = cell[3];
      const reg = cell[4];
      const hw  = cell[5] / 100;
      const hs  = cell[6];
      const hz  = cell[7];
      const uOrEdge = cell[8];
      const vInt    = cell[9];
      const rgbInt  = cell.length > 10 ? cell[10] : ((lum << 16) | (lum << 8) | lum);

      baseX[i]      = (col + 0.5) * CELL_W;
      baseY[i]      = (row + 0.5) * CELL_H;
      baseIdx[i]    = idx;
      baseLum[i]    = lum;
      baseR[i]      = (rgbInt >> 16) & 255;
      baseG[i]      = (rgbInt >> 8) & 255;
      baseB[i]      = rgbInt & 255;
      regionArr[i]  = reg;
      hairWeight[i] = hw;
      hairStrand[i] = hs;
      hairZone[i]   = hz;

      if (reg === R_FACE) {
        skinSumR += baseR[i];
        skinSumG += baseG[i];
        skinSumB += baseB[i];
        skinCnt++;
      }

      if (reg === R_EYE_L || reg === R_EYE_R) {
        eyeU[i] = uOrEdge / 100;
        eyeV[i] = vInt / 100;
      } else if (reg === R_HAIR && uOrEdge === 1) {
        isHairEdge[i] = 1;
        hairEdgeIndices.push(i);
      }

      const r1 = hash01(i * 1.13 + row * 7.3 + col * 3.1);
      const r2 = hash01(i * 2.71 + col * 11.9 + row * 1.7);
      const r3 = hash01(i * 4.37 + row * 5.9 + col * 13.3);
      seedA[i] = r1;
      seedB[i] = r2;
      seedC[i] = r3;

      const rowFrac = clamp((row - activeRowStart) / Math.max(1, ROWS - 1 - activeRowStart), 0, 1);
      const colWave = Math.sin(col * 0.075 + row * 0.04) * 0.14 + (r1 - 0.5) * 0.24;
      const targetT = 0.58 + rowFrac * 4.05 + colWave;
      const fallDur = 0.58 + r2 * 0.68;

      lockTime[i]   = clamp(targetT, 0.35, PHASE1_END - 0.06);
      spawnTime[i]  = Math.max(0.02, lockTime[i] - fallDur);
      fallStartY[i] = -(115 + r3 * 225 + (1 - rowFrac) * 55);
      fallDriftX[i] = (r1 - 0.5) * 56;
      floatHold[i]  = r3 > 0.76 ? (0.14 + (r3 - 0.76) * 0.72) : 0;
    }

    if (skinCnt > 0) {
      faceSkinR = Math.round(skinSumR / skinCnt);
      faceSkinG = Math.round(skinSumG / skinCnt);
      faceSkinB = Math.round(skinSumB / skinCnt);
    }

    const totalSlots = N + MAX_EXTRA_PARTICLES;
    cellNext = new Int32Array(totalSlots);
    cellChar = new Uint8Array(totalSlots);
    cellSX   = new Float32Array(totalSlots);
    cellSY   = new Float32Array(totalSlots);

    glowChar  = new Uint8Array(N);
    glowX     = new Float32Array(N);
    glowY     = new Float32Array(N);
    glowAlpha = new Float32Array(N);
    glowCnt   = 0;
  }

  // =========================================================================
  // 1. VIEWPORT & CAMERA SYSTEM (Phase 2 Cinematic Face Zoom + Responsive Fit)
  // =========================================================================
  let vw = window.innerWidth;
  let vh = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  const camera = {
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    baseScale: 1,
    baseOffsetX: 0,
    baseOffsetY: 0,
    zoomProgress: 0,

    resize() {
      vw = window.innerWidth;
      vh = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = Math.round(vw * dpr);
      canvas.height = Math.round(vh * dpr);
      canvas.style.width = vw + 'px';
      canvas.style.height = vh + 'px';

      glowCanvas.width = Math.max(1, Math.round(vw * 0.28));
      glowCanvas.height = Math.max(1, Math.round(vh * 0.28));

      // Compute seamless full-screen base framing (centered vertical portrait on pure black)
      this.baseScale = Math.min(vw / SRC_W, vh / SRC_H);
      this.baseOffsetX = (vw - SRC_W * this.baseScale) * 0.5;
      this.baseOffsetY = (vh - SRC_H * this.baseScale) * 0.5;
    },

    update(elapsed) {
      // Phase 2: Smooth cinematic face zoom from 7.0s to 10.4s
      const zp = smootherstep(REVEAL_END, ZOOM_END, elapsed);
      this.zoomProgress = zp;

      // Target close-up framing proportional to portrait dimensions: face, eyes, smile & hair
      const desiredCloseHeight = SRC_H * 0.34;
      const desiredCloseWidth  = SRC_W * 0.68;
      const closeScale = Math.min(vh / desiredCloseHeight, vw / desiredCloseWidth);
      const targetScale = Math.max(this.baseScale * 1.55, Math.min(this.baseScale * 2.55, closeScale));

      // Subtle living micro-breathing drift after zoom settles (never resets to black)
      const postZoom = smoothstep(ZOOM_END, ZOOM_END + 2.5, elapsed);
      const breathZoom = postZoom * (Math.sin((elapsed - ZOOM_END) * 0.34) * 0.022);
      const breathPanX = postZoom * (Math.sin((elapsed - ZOOM_END) * 0.23) * 3.5);
      const breathPanY = postZoom * (Math.cos((elapsed - ZOOM_END) * 0.29) * 2.5);

      // Focus point in portrait coordinates: eyes/bindi/nose/smile centered
      const focusX = FACE_CX + breathPanX;
      const focusY = FACE_CY + 14 + breathPanY;

      const curScale = this.baseScale + (targetScale - this.baseScale) * zp;
      const finalScale = curScale * (1 + breathZoom);

      const closeOffsetX = vw * 0.50 - focusX * finalScale;
      const closeOffsetY = vh * 0.50 - focusY * finalScale;

      // Exact match at zp = 0
      const startOX = this.baseOffsetX;
      const startOY = this.baseOffsetY;

      this.scale = finalScale;
      this.offsetX = startOX + (closeOffsetX - startOX) * zp;
      this.offsetY = startOY + (closeOffsetY - startOY) * zp;
    },

    screenToPortraitX(sx) {
      return (sx - this.offsetX) / this.scale;
    },

    screenToPortraitY(sy) {
      return (sy - this.offsetY) / this.scale;
    }
  };

  // =========================================================================
  // 2. FALLING AMBIENT DIGITAL DUST (Phase 1 Top-to-Bottom Materialization)
  // =========================================================================
  const INTRO_PARTICLES = 135;
  let introP = [];

  function initIntroParticles() {
    introP = Array.from({ length: INTRO_PARTICLES }, (_, k) => ({
      x: hash01(k * 9.1) * SRC_W,
      y: -hash01(k * 5.7) * 380,
      speed: 90 + hash01(k * 3.3) * 155,
      swayAmp: 3 + hash01(k * 7.9) * 8,
      swayFreq: 1.2 + hash01(k * 2.1) * 1.8,
      phase: hash01(k * 13.7) * Math.PI * 2,
      glyphIdx: 1 + Math.floor(hash01(k * 17.3) * 5),
      lum: 75 + Math.floor(hash01(k * 19.1) * 115),
    }));
  }

  // =========================================================================
  // 3. INDEPENDENT LAYER 1: CONTINUOUS FLOWING HAIR + STRAY DRIFT PARTICLES
  // =========================================================================
  const STRAY_COUNT = 54;
  let strayParticles = [];

  function initStrayParticles() {
    strayParticles = [];
    if (hairEdgeIndices.length > 0) {
      for (let k = 0; k < STRAY_COUNT; k++) {
        const homeIdx = hairEdgeIndices[Math.floor(hash01(k * 11.7 + 3.1) * hairEdgeIndices.length)];
        strayParticles.push({
          homeIdx,
          phase: hash01(k * 6.3 + 1.9) * 14.0,
          period: 4.8 + hash01(k * 8.9) * 4.4,
          driftX: (baseX[homeIdx] < FACE_CX ? -1 : 1) * (12 + hash01(k * 4.7) * 26),
          driftY: -8 + hash01(k * 15.1) * 34,
          curlFreq: 1.4 + hash01(k * 3.9) * 1.6,
          glyphIdx: 1 + Math.floor(hash01(k * 19.3) * 6),
        });
      }
    }
  }

  // Smooth organic invisible-breeze gust envelope (runs continuously forever)
  function computeWindState(t) {
    // Layered slow harmonic gusts so wind swells & softens organically, never mechanical
    const gust = 0.72
      + 0.28 * Math.sin(t * 0.41)
      + 0.18 * Math.sin(t * 0.73 + 1.4)
      + 0.12 * Math.cos(t * 0.19 - 0.8);
    const crossDraft = Math.sin(t * 0.33 + 0.6) * 0.55 + Math.cos(t * 0.58) * 0.3;
    return { gust, crossDraft };
  }

  // =========================================================================
  // 4. INDEPENDENT LAYER 2: REALISTIC ASCII EYES (BLINKING + GAZE TRACKING)
  // =========================================================================
  const eyeSystem = {
    blink: 0,               // 0 = fully open, 1 = fully closed
    blinkState: 'idle',     // 'idle' | 'closing' | 'hold' | 'opening'
    blinkTimer: 0,
    nextBlinkIn: 6.25,      // First natural blink right near end of 2-second reveal!
    doubleBlinkPending: false,
    forcedBlink: null,      // Optional inspection override

    gazeX: 0,               // Normalized horizontal iris shift [-0.28 .. 0.28]
    gazeY: 0,               // Normalized vertical iris shift [-0.18 .. 0.18]
    targetGazeX: 0,
    targetGazeY: 0,
    idleSaccadeTimer: 2.2,
    idleTargetX: 0,
    idleTargetY: 0,
    shimmerPulse: 0,

    update(dt, elapsed, cursor) {
      // 1) Irregular natural blinking state machine
      if (this.forcedBlink !== null) {
        this.blink = this.forcedBlink;
      } else if (elapsed > 4.6) {
        if (this.blinkState === 'idle') {
          this.nextBlinkIn -= dt;
          if (this.nextBlinkIn <= 0) {
            this.blinkState = 'closing';
            this.blinkTimer = 0;
          }
        } else if (this.blinkState === 'closing') {
          const closeDur = 0.078;
          this.blinkTimer += dt;
          const p = clamp(this.blinkTimer / closeDur, 0, 1);
          // Natural smooth ease-in acceleration of upper eyelid
          this.blink = p * p * (2.2 - 1.2 * p);
          if (p >= 1) {
            this.blink = 1;
            this.blinkState = 'hold';
            this.blinkTimer = 0;
          }
        } else if (this.blinkState === 'hold') {
          const holdDur = 0.036;
          this.blinkTimer += dt;
          this.blink = 1;
          if (this.blinkTimer >= holdDur) {
            this.blinkState = 'opening';
            this.blinkTimer = 0;
          }
        } else if (this.blinkState === 'opening') {
          const openDur = 0.145;
          this.blinkTimer += dt;
          const p = clamp(this.blinkTimer / openDur, 0, 1);
          // Smooth silky reopen ease-out
          const inv = 1 - p;
          this.blink = inv * inv * inv;
          if (p >= 1) {
            this.blink = 0;
            this.blinkState = 'idle';
            if (this.doubleBlinkPending) {
              this.doubleBlinkPending = false;
              this.nextBlinkIn = 0.19 + Math.random() * 0.11;
            } else {
              // Natural irregular human blink interval (2.7s – 6.4s)
              this.nextBlinkIn = 2.7 + Math.random() * 3.7;
              this.doubleBlinkPending = Math.random() < 0.17;
            }
          }
        }
      }

      // 2) Subtle eye tracking (follows cursor naturally, plus calm micro-movements when idle)
      this.idleSaccadeTimer -= dt;
      if (this.idleSaccadeTimer <= 0) {
        this.idleSaccadeTimer = 2.2 + Math.random() * 3.6;
        // Very subtle contemplative idle glance
        this.idleTargetX = (Math.random() - 0.5) * 0.14;
        this.idleTargetY = (Math.random() - 0.5) * 0.08;
      }

      const cursorActiveWeight = cursor.active ? clamp(1 - cursor.idleTime / 4.5, 0, 1) : 0;
      if (cursorActiveWeight > 0.02 && elapsed > 4.2) {
        const dx = cursor.px - EYE_MID_X;
        const dy = cursor.py - EYE_MID_Y;
        // Soft atan curve so nearby cursor tracking feels fluid and distant cursor stays natural
        const cx = Math.atan(dx / 155) * (2 / Math.PI) * 0.27;
        const cy = Math.atan(dy / 135) * (2 / Math.PI) * 0.17;
        this.targetGazeX = cx * cursorActiveWeight + this.idleTargetX * (1 - cursorActiveWeight);
        this.targetGazeY = cy * cursorActiveWeight + this.idleTargetY * (1 - cursorActiveWeight);
      } else {
        this.targetGazeX = this.idleTargetX;
        this.targetGazeY = this.idleTargetY;
      }

      // Smooth organic eye-muscle damping
      const lerpRate = 1 - Math.exp(-dt * 5.8);
      this.gazeX += (this.targetGazeX - this.gazeX) * lerpRate;
      this.gazeY += (this.targetGazeY - this.gazeY) * lerpRate;

      // Delicate white shimmer around the eyes
      this.shimmerPulse = 0.5 + 0.5 * Math.sin(elapsed * 2.15) * Math.cos(elapsed * 0.87 + 0.5);
    },

    // Compute live ASCII luminance & glyph index for an eye cell purely via ASCII structure
    evaluateEyeCell(i, origLum) {
      const u = eyeU[i];
      const v = eyeV[i];
      const b = this.blink;

      // Curved almond eyelid sweep boundaries (gently curved downward crescent at closed)
      const lidTop = -1.06 + b * 1.76; // sweeps smoothly top -> lower-middle crescent
      const lidBot =  1.06 - b * 0.18; // subtle natural lower-lid rise

      // Smooth rounded eyelid dome shading: brighter at center-lower dome, softly shaded at corners & upper crease
      const dome = Math.cos(u * 1.25) * 34 + Math.sin((v + 0.55) * 1.25) * 24;
      const creaseShadow = smoothstep(-0.35, -1.0, v) * 36;
      const microTex = (seedA[i] - 0.5) * 14;
      const lidSkinLum = clamp(154 + dome - creaseShadow + microTex, 68, 212);

      // 1) Covered by descending upper eyelid
      if (v < lidTop - 0.19) {
        return { lum: lidSkinLum, shimmer: 0, isLidSkin: true };
      }

      // 2) Graceful dark eyelash crescent along the moving eyelid edge
      if (b > 0.05 && v <= lidTop + 0.18) {
        const edgeDist = Math.abs(v - lidTop) / 0.185;
        // Crisp dark lash arc that preserves the natural almond eye curve when closed
        const lashLum = 8 + edgeDist * edgeDist * 42;
        return { lum: lashLum, shimmer: 0, isLidSkin: false };
      }

      // 3) Subtle lower lid rise during full blink
      if (b > 0.18 && v > lidBot) {
        return { lum: clamp(lidSkinLum * 0.90, 58, 185), shimmer: 0, isLidSkin: true };
      }

      // 4) Open eye region: original eye ASCII + smooth cursor-tracked iris/catchlight shift
      let lum = origLum;
      const gx = this.gazeX;
      const gy = this.gazeY;

      // Resting iris center in normalized almond coords
      const restU = -0.05;
      const restV = -0.04;
      const irisRU = 0.42;
      const irisRV = 0.66;

      const dRest = Math.hypot((u - restU) / irisRU, (v - restV) / irisRV);
      const dNew  = Math.hypot((u - (restU + gx)) / irisRU, (v - (restV + gy)) / irisRV);

      const mRest = 1 - smoothstep(0.55, 1.15, dRest);
      const mNew  = 1 - smoothstep(0.55, 1.15, dNew);

      // Transfer iris darkness cleanly from resting position to live gaze position
      // (At gx=0, gy=0 -> mRest === mNew, preserving the reference eye 100% identically!)
      const deltaIris = mNew - mRest;
      lum -= deltaIris * 128;

      // Subtle sclera luminance balance where iris vacated
      if (deltaIris < -0.08) {
        lum = Math.max(lum, 138 + (-deltaIris) * 58);
      }

      // Delicate specular white catchlight moving softly with her iris
      const catchU = restU + gx + 0.18;
      const catchV = restV + gy - 0.22;
      const dCatch = Math.hypot((u - catchU) / 0.25, (v - catchV) / 0.36);
      const catchAmt = (1 - smoothstep(0.0, 1.0, dCatch)) * (1 - b);

      // Delicate white shimmer along eye catchlight & inner eye highlight
      const shimmerStrength = catchAmt * (0.72 + 0.28 * this.shimmerPulse);
      lum += catchAmt * (64 + 28 * this.shimmerPulse);

      // Soft upper-lid ambient shadow when eyelid is partially closing
      if (b > 0.05) {
        const shadowNearLid = 1 - smoothstep(0.18, 0.56, v - lidTop);
        lum *= (1 - shadowNearLid * 0.35 * b);
      }

      return { lum: clamp(lum, 0, 255), shimmer: shimmerStrength, isLidSkin: false };
    }
  };

  // =========================================================================
  // 5. INDEPENDENT LAYER 5: INTERACTIVE CURSOR + RIPPLE WAVES
  // =========================================================================
  const MAX_RIPPLES = 8;
  const ripples = [];

  const cursor = {
    sx: -9999,
    sy: -9999,
    px: -9999,
    py: -9999,
    prevPx: -9999,
    prevPy: -9999,
    vx: 0,
    vy: 0,
    speed: 0,
    active: false,
    idleTime: 10,
    rippleCooldown: 0,

    onMove(clientX, clientY) {
      this.sx = clientX;
      this.sy = clientY;
      this.active = true;
      this.idleTime = 0;
    },

    onLeave() {
      this.active = false;
      this.vx = 0;
      this.vy = 0;
      this.speed = 0;
    },

    update(dt) {
      this.idleTime += dt;
      this.rippleCooldown = Math.max(0, this.rippleCooldown - dt);

      if (this.active) {
        const newPx = camera.screenToPortraitX(this.sx);
        const newPy = camera.screenToPortraitY(this.sy);
        if (this.prevPx < -5000) {
          this.prevPx = newPx;
          this.prevPy = newPy;
        }
        const rawVx = (newPx - this.prevPx) / Math.max(dt, 0.008);
        const rawVy = (newPy - this.prevPy) / Math.max(dt, 0.008);
        const damp = 1 - Math.exp(-dt * 12);
        this.vx += (clamp(rawVx, -900, 900) - this.vx) * damp;
        this.vy += (clamp(rawVy, -900, 900) - this.vy) * damp;
        this.speed = Math.hypot(this.vx, this.vy);
        this.px = newPx;
        this.py = newPy;
        this.prevPx = newPx;
        this.prevPy = newPy;

        // Spawn soft concentric ASCII ripple when cursor glides across portrait
        if (this.speed > 55 && this.rippleCooldown <= 0) {
          if (ripples.length >= MAX_RIPPLES) ripples.shift();
          ripples.push({
            x: newPx,
            y: newPy,
            radius: 10,
            maxRadius: 95 + Math.min(85, this.speed * 0.14),
            strength: Math.min(1.0, 0.35 + this.speed / 480),
            age: 0,
            life: 0.95,
          });
          this.rippleCooldown = 0.11;
        }
      } else {
        const decay = Math.exp(-dt * 7);
        this.vx *= decay;
        this.vy *= decay;
        this.speed *= decay;
        this.prevPx = -9999;
        this.prevPy = -9999;
      }

      // Advance active expanding ripple rings
      for (let r = ripples.length - 1; r >= 0; r--) {
        const rp = ripples[r];
        rp.age += dt;
        const p = rp.age / rp.life;
        if (p >= 1) {
          ripples.splice(r, 1);
        } else {
          // Ease-out expansion
          rp.radius = 10 + (rp.maxRadius - 10) * (1 - (1 - p) * (1 - p));
        }
      }
    }
  };

  window.addEventListener('pointermove', (e) => cursor.onMove(e.clientX, e.clientY), { passive: true });
  window.addEventListener('pointerdown', (e) => {
    cursor.onMove(e.clientX, e.clientY);
    if (ripples.length >= MAX_RIPPLES) ripples.shift();
    ripples.push({
      x: camera.screenToPortraitX(e.clientX),
      y: camera.screenToPortraitY(e.clientY),
      radius: 8,
      maxRadius: 155,
      strength: 1.0,
      age: 0,
      life: 1.1,
    });
  }, { passive: true });
  window.addEventListener('pointerleave', () => cursor.onLeave(), { passive: true });
  window.addEventListener('blur', () => cursor.onLeave(), { passive: true });

  // =========================================================================
  // RIGHT-SIDE SQUARE PORTRAIT SWITCHER & MULTI-PORTRAIT LOADER
  // =========================================================================
  const switcherEl = document.getElementById('portrait-switcher');
  const thumbButtons = [];

  function renderThumbCanvas(tCanvas, portraitData) {
    const size = 116;
    tCanvas.width = size;
    tCanvas.height = size;
    const tctx = tCanvas.getContext('2d', { alpha: true });
    tctx.fillStyle = '#050507';
    tctx.fillRect(0, 0, size, size);

    const pCells = portraitData.cells;
    if (!pCells.length) return;
    const cw = portraitData.srcW / portraitData.cols;
    const ch = portraitData.srcH / portraitData.rows;

    // Fit active portrait bounding box into the square thumbnail
    let minX = portraitData.srcW, maxX = 0, minY = portraitData.srcH, maxY = 0;
    for (let i = 0; i < pCells.length; i++) {
      const x = (pCells[i][0] + 0.5) * cw;
      const y = (pCells[i][1] + 0.5) * ch;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const bw = Math.max(1, maxX - minX);
    const bh = Math.max(1, maxY - minY);
    const pad = 8;
    const sc = Math.min((size - pad * 2) / bw, (size - pad * 2) / bh);
    const ox = (size - bw * sc) * 0.5 - minX * sc;
    const oy = (size - bh * sc) * 0.5 - minY * sc;

    const fSize = Math.max(2.2, ch * sc * 1.1);
    tctx.font = `500 ${fSize.toFixed(1)}px "SF Mono", "Menlo", "Consolas", monospace`;
    tctx.textAlign = 'center';
    tctx.textBaseline = 'middle';

    // Sample every cell (or stride 2 for very dense grids) into 4x4x4=64 color buckets
    const step = pCells.length > 16000 ? 2 : 1;
    const ramp = portraitData.ramp;
    const thumbBuckets = new Array(64);
    for (let i = 0; i < pCells.length; i += step) {
      const c = pCells[i];
      if (c[2] <= 0 || c[3] < 24) continue;
      let rc, gc, bc;
      if (isColorMode && c.length > 10) {
        const rgb = c[10];
        const r = (rgb >> 16) & 255;
        const g = (rgb >> 8) & 255;
        const b = rgb & 255;
        const reg = c[4];
        const gain = (reg === R_FACE || reg === R_HAND) ? 1.24 : 1.12;
        const scaleC = (c[3] / Math.max(1, r, g, b)) * gain;
        rc = clamp(Math.round(r * scaleC), 0, 255);
        gc = clamp(Math.round(g * scaleC), 0, 255);
        bc = clamp(Math.round(b * scaleC), 0, 255);
      } else {
        const v = clamp(c[3], 0, 255);
        rc = v;
        gc = v;
        bc = v;
      }
      const bi = ((rc >> 6) << 4) | ((gc >> 6) << 2) | (bc >> 6);
      if (!thumbBuckets[bi]) thumbBuckets[bi] = [];
      thumbBuckets[bi].push(i);
    }
    for (let bi = 0; bi < 64; bi++) {
      const list = thumbBuckets[bi];
      if (!list) continue;
      const r = Math.round(((bi >> 4) & 3) * (255 / 3));
      const g = Math.round(((bi >> 2) & 3) * (255 / 3));
      const b = Math.round((bi & 3) * (255 / 3));
      tctx.fillStyle = `rgb(${r},${g},${b})`;
      for (let k = 0; k < list.length; k++) {
        const c = pCells[list[k]];
        const sx = ox + (c[0] + 0.5) * cw * sc;
        const sy = oy + (c[1] + 0.5) * ch * sc;
        tctx.fillText(ramp[c[2]], sx, sy);
      }
    }
  }

  function loadPortrait(index) {
    if (index < 0 || index >= PORTRAITS.length) return;
    activePortraitIdx = index;
    initCellStorage(PORTRAITS[index]);
    initIntroParticles();
    initStrayParticles();
    ripples.length = 0;
    eyeSystem.blink = 0;
    eyeSystem.blinkState = 'idle';
    eyeSystem.nextBlinkIn = 6.25;
    eyeSystem.doubleBlinkPending = false;
    eyeSystem.gazeX = 0;
    eyeSystem.gazeY = 0;
    manualElapsed = null;
    startTime = performance.now();
    lastTime = startTime;
    camera.resize();

    for (let i = 0; i < thumbButtons.length; i++) {
      thumbButtons[i].classList.toggle('active', i === index);
    }
  }

  function buildSwitcher() {
    if (!switcherEl) return;
    switcherEl.innerHTML = '';
    thumbButtons.length = 0;
    switcherEl.addEventListener('pointerdown', (e) => e.stopPropagation(), { passive: true });
    switcherEl.addEventListener('pointermove', (e) => e.stopPropagation(), { passive: true });

    PORTRAITS.forEach((p, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'portrait-thumb' + (idx === activePortraitIdx ? ' active' : '');
      btn.title = p.title || `Portrait ${idx + 1}`;
      btn.setAttribute('aria-label', btn.title);
      const tCanvas = document.createElement('canvas');
      renderThumbCanvas(tCanvas, p);
      btn.appendChild(tCanvas);
      btn.addEventListener('click', () => loadPortrait(idx));
      switcherEl.appendChild(btn);
      thumbButtons.push(btn);
    });
  }

  const colorToggleEl = document.getElementById('color-toggle');
  if (colorToggleEl) {
    const syncToggleUI = () => {
      colorToggleEl.textContent = isColorMode ? 'Color' : 'B&W';
      colorToggleEl.classList.toggle('is-color', isColorMode);
    };
    syncToggleUI();
    colorToggleEl.addEventListener('pointerdown', (e) => e.stopPropagation(), { passive: true });
    colorToggleEl.addEventListener('click', () => {
      isColorMode = !isColorMode;
      syncToggleUI();
      for (let i = 0; i < thumbButtons.length; i++) {
        const tc = thumbButtons[i].querySelector('canvas');
        if (tc) renderThumbCanvas(tc, PORTRAITS[i]);
      }
    });
  }

  let startTime = performance.now();
  let lastTime = startTime;
  let manualElapsed = null;

  loadPortrait(0);
  buildSwitcher();
  window.addEventListener('resize', () => camera.resize());

  function renderFrame(now) {
    const rawDt = (now - lastTime) * 0.001;
    const dt = clamp(rawDt, 0.001, 0.05);
    lastTime = now;

    const elapsed = manualElapsed !== null ? manualElapsed : (now - startTime) * 0.001;

    // Update independent top-level systems
    camera.update(elapsed);
    cursor.update(dt);
    eyeSystem.update(dt, elapsed, cursor);

    const wind = computeWindState(elapsed);
    // Smoothly ramp hair breeze from gentle whisper during assembly to full continuous flow
    const hairFlowStrength = smoothstep(0.6, 5.4, elapsed);
    // Subtle living breathing cycle (Layer 3: Face / Hand / Body)
    const liveRamp = smoothstep(3.8, 6.2, elapsed);
    const breathPhase = elapsed * 1.15; // ~5.46s calm human breath
    const bodyBreathY = Math.sin(breathPhase) * 0.72 * liveRamp;
    const handBreathY = Math.sin(breathPhase - 0.35) * 0.44 * liveRamp;
    const faceBreathY = Math.sin(breathPhase - 0.55) * 0.28 * liveRamp;
    const faceBreathX = Math.sin(elapsed * 0.42) * 0.16 * liveRamp;

    // Reset per-frame draw buckets
    bucketHead.fill(-1);
    let extraSlot = N;
    glowCnt = 0;

    const scale = camera.scale;
    const offX = camera.offsetX;
    const offY = camera.offsetY;
    const interactRamp = smoothstep(2.5, 5.2, elapsed);
    const curRadius = 96;
    const curRadiusSq = curRadius * curRadius;

    // Spring constants for smooth character scatter & return
    const springK = 28.0;
    const damping = Math.exp(-dt * 7.8);

    // -----------------------------------------------------------------------
    // PER-CELL INDEPENDENT LAYER EVALUATION
    // -----------------------------------------------------------------------
    for (let i = 0; i < N; i++) {
      const tSpawn = spawnTime[i];
      if (elapsed < tSpawn) continue;

      const reg = regionArr[i];
      const bx = baseX[i];
      const by = baseY[i];
      const tLock = lockTime[i];

      let px = bx;
      let py = by;
      let lum = baseLum[i];
      let charIdx = baseIdx[i];
      let extraGlow = 0;
      let isLidSkin = false;

      // ---- PHASE 1: PORTRAIT MATERIALIZATION ----
      let matAlpha = 1.0;
      if (elapsed < tLock) {
        const dur = tLock - tSpawn;
        const p = clamp((elapsed - tSpawn) / dur, 0, 1);
        const hold = floatHold[i];

        if (hold > 0 && p > 1 - hold) {
          // Gently float near target position before locking in
          const hp = (p - (1 - hold)) / hold;
          const hoverEase = 1 - smootherstep(0, 1, hp);
          px += Math.sin(elapsed * 9.5 + seedA[i] * 20) * 3.8 * hoverEase;
          py += Math.cos(elapsed * 7.5 + seedB[i] * 20) * 3.2 * hoverEase - 5.5 * hoverEase;
          matAlpha = 0.72 + 0.28 * hp;
        } else {
          const fp = hold > 0 ? p / (1 - hold) : p;
          // Smooth cubic deceleration fall from above
          const inv = 1 - fp;
          const fallEase = inv * inv * inv;
          py += fallStartY[i] * fallEase;
          px += fallDriftX[i] * fallEase + Math.sin(fp * Math.PI * 2 + seedA[i] * 6.28) * 5.0 * inv;
          matAlpha = smoothstep(0.0, 0.22, fp) * (0.45 + 0.55 * fp);
        }

        // Cycle subtly through delicate falling ASCII characters before settling
        if (p < 0.82) {
          const gStep = Math.floor(elapsed * 14 + seedB[i] * 10) % FALL_GLYPHS.length;
          charIdx = Math.min(RAMP_LEN - 1, Math.max(1, Math.round(1 + (gStep / FALL_GLYPHS.length) * Math.max(2, charIdx))));
        }
        lum = Math.max(lum, 150) * matAlpha;
      } else {
        // Brief silver arrival gleam right as the character locks into its home slot
        const sinceLock = elapsed - tLock;
        if (sinceLock < 0.42) {
          const gleam = (1 - sinceLock / 0.42);
          const g2 = gleam * gleam;
          lum = Math.min(255, lum + g2 * 65);
          extraGlow += g2 * 0.45;
        }
      }

      // ---- INDEPENDENT LAYER 1: CONTINUOUS FLOWING HAIR ----
      if (reg === R_HAIR) {
        const hw = hairWeight[i] * hairFlowStrength;
        const hs = hairStrand[i];
        const hz = hairZone[i];
        const strandPhase = hs * 0.78 + seedA[i] * 0.35;

        let waveX = 0;
        let waveY = 0;
        let waveCrest = 0;

        if (hz === 0) {
          // Crown hair: delicate anchored breeze sway
          const w1 = Math.sin(by * 0.022 - elapsed * 1.45 + strandPhase);
          waveX = w1 * 3.6 * hw * wind.gust;
          waveY = Math.cos(by * 0.022 - elapsed * 1.45 + strandPhase) * 1.2 * hw;
          waveCrest = w1;
        } else if (hz === 1) {
          // Long sweeping left cascade: rich traveling waves from top of head to ends
          const w1 = Math.sin(by * 0.0175 - elapsed * 1.85 + strandPhase);
          const w2 = Math.sin(by * 0.036  - elapsed * 2.95 + strandPhase * 1.65);
          const w3 = Math.sin(by * 0.0105 - elapsed * 1.02 + hs * 0.42);
          waveX = (w1 * 9.8 + w2 * 3.6 + w3 * 5.8 * wind.gust + wind.crossDraft * 3.2) * hw;
          waveY = (Math.cos(by * 0.0175 - elapsed * 1.85 + strandPhase) * 2.5 + w2 * 1.1) * hw;
          waveCrest = 0.65 * w1 + 0.35 * w2;
        } else if (hz === 2) {
          // Right cascade: independent frequency & breeze cadence
          const w1 = Math.sin(by * 0.0195 - elapsed * 1.62 + strandPhase + 1.9);
          const w2 = Math.sin(by * 0.039  - elapsed * 2.68 + strandPhase * 1.4);
          waveX = (w1 * 7.2 + w2 * 2.9 + wind.crossDraft * 2.4) * hw * wind.gust;
          waveY = Math.cos(by * 0.0195 - elapsed * 1.62 + strandPhase + 1.9) * 2.1 * hw;
          waveCrest = 0.65 * w1 + 0.35 * w2;
        } else {
          // Shoulder-level hair strands (hz === 3 left shoulder, hz === 4 right shoulder):
          // Move independently with shorter wavelength and organic curl flutter
          const dirSign = hz === 3 ? -1 : 1;
          const w1 = Math.sin(by * 0.027 - elapsed * 2.28 + strandPhase * 1.25 + dirSign * 0.9);
          const w2 = Math.cos(by * 0.048 - elapsed * 3.35 + seedB[i] * 6.28);
          waveX = (w1 * 6.6 + w2 * 2.6) * hw * wind.gust;
          waveY = (Math.cos(by * 0.027 - elapsed * 2.28 + strandPhase) * 2.4) * hw;
          waveCrest = 0.6 * w1 + 0.4 * w2;
        }

        px += waveX;
        py += waveY;

        // Subtle ASCII character rippling & silver sheen along traveling wave crests
        if (elapsed >= tLock && charIdx > 0) {
          const lumRipple = waveCrest * 26 * hw;
          lum = clamp(lum + lumRipple, 28, 255);
          const idxShift = Math.round(waveCrest * 1.65 * hw);
          charIdx = clamp(charIdx + idxShift, 1, RAMP_LEN - 1);
          if (waveCrest > 0.62 && lum > 155) {
            extraGlow += (waveCrest - 0.62) * 0.45 * hw;
          }
        }

      // ---- INDEPENDENT LAYER 2: REALISTIC ASCII EYES ----
      } else if (reg === R_EYE_L || reg === R_EYE_R) {
        px += faceBreathX;
        py += faceBreathY;
        if (elapsed >= tLock) {
          const res = eyeSystem.evaluateEyeCell(i, lum);
          lum = res.lum;
          isLidSkin = res.isLidSkin;
          if (lum < 14) {
            charIdx = 0;
          } else if (res.isLidSkin) {
            const lidStep = clamp(Math.floor(((lum - 48) / 172) * (LID_SKIN_RAMP.length - 1)), 0, LID_SKIN_RAMP.length - 1);
            charIdx = LID_SKIN_RAMP[lidStep];
          } else {
            charIdx = clamp(Math.floor(Math.pow(lum / 255, 0.92) * (RAMP_LEN - 1)), 1, RAMP_LEN - 1);
          }
          extraGlow += res.shimmer * 0.78;
        }

      // ---- INDEPENDENT LAYER 3: SUBTLE LIVING FACE / HAND / BODY ----
      } else if (reg === R_FACE || reg === R_BINDI) {
        px += faceBreathX;
        py += faceBreathY;
      } else if (reg === R_HAND) {
        px += faceBreathX * 0.55;
        py += handBreathY;
      } else if (reg === R_BODY) {
        py += bodyBreathY;
      }

      // ---- INDEPENDENT LAYER 4: GENTLE ASCII FLICKER & HIGHLIGHT SHIMMER ----
      if (elapsed >= tLock && charIdx > 0 && reg !== R_BINDI && reg !== R_EYE_L && reg !== R_EYE_R) {
        const flicker = Math.sin(elapsed * (1.8 + seedA[i] * 2.9) + seedB[i] * 62.8);
        // Subtle silver shimmer strongest on bright highlights
        const hiWeight = lum > 155 ? 1.0 : 0.42;
        lum = clamp(lum + flicker * 11 * hiWeight, 22, 255);
        // Occasional delicate 1-step ASCII glyph micro-shimmer on ~14% of highlight cells
        if (seedC[i] > 0.86 && lum > 135 && flicker > 0.82) {
          charIdx = clamp(charIdx + (seedA[i] > 0.5 ? 1 : -1), 1, RAMP_LEN - 1);
        }
      }

      // ---- INDEPENDENT LAYER 5: INTERACTIVE CURSOR DISPLACEMENT & RIPPLES ----
      let forceX = 0;
      let forceY = 0;
      let rippleGlint = 0;

      if (interactRamp > 0.01 && elapsed >= tLock) {
        // Region responsiveness: hair flows generously; core face/eyes stay gentle & recognizable
        const resp = reg === R_HAIR ? 1.72
          : (reg === R_EYE_L || reg === R_EYE_R || reg === R_BINDI) ? 0.24
          : reg === R_FACE ? 0.42
          : 0.92;

        // 1) Localized smooth repulsion + soft directional wake around cursor
        if (cursor.active) {
          const dx = px - cursor.px;
          const dy = py - cursor.py;
          const d2 = dx * dx + dy * dy;
          if (d2 < curRadiusSq && d2 > 0.001) {
            const dist = Math.sqrt(d2);
            const falloff = 1 - dist / curRadius;
            const smoothF = falloff * falloff * (3 - 2 * falloff);
            const nx = dx / dist;
            const ny = dy / dist;

            // Gentle radial parting + soft tangential swirl
            const push = 310 * smoothF * resp * interactRamp;
            forceX += nx * push - ny * push * 0.16;
            forceY += ny * push + nx * push * 0.16;

            // Hair catches subtle directional air-current from cursor velocity
            if (reg === R_HAIR && cursor.speed > 12) {
              const drag = smoothF * 0.52 * hairWeight[i] * interactRamp;
              forceX += cursor.vx * drag;
              forceY += cursor.vy * drag;
            }

            rippleGlint += smoothF * 28 * resp;
          }
        }

        // 2) Expanding concentric ripple rings
        for (let r = 0; r < ripples.length; r++) {
          const rp = ripples[r];
          const dx = px - rp.x;
          const dy = py - rp.y;
          const dist = Math.hypot(dx, dy);
          const band = Math.abs(dist - rp.radius);
          if (band < 26 && dist > 1) {
            const wave = Math.cos((band / 26) * Math.PI * 0.5);
            const env = (1 - rp.age / rp.life) * rp.strength * wave * wave;
            const nx = dx / dist;
            const ny = dy / dist;
            const rPush = 240 * env * resp * interactRamp;
            forceX += nx * rPush;
            forceY += ny * rPush;
            rippleGlint += env * 34;
          }
        }
      }

      // Spring-damper integration (always pulls characters smoothly back to 0,0)
      let vx = (curVelX[i] + (forceX - curOffX[i] * springK) * dt) * damping;
      let vy = (curVelY[i] + (forceY - curOffY[i] * springK) * dt) * damping;
      let ox = curOffX[i] + vx * dt;
      let oy = curOffY[i] + vy * dt;

      // Safety clamp so face identity is never distorted
      const maxDisp = reg === R_HAIR ? 34 : (reg === R_FACE || reg === R_EYE_L || reg === R_EYE_R || reg === R_BINDI) ? 7.5 : 20;
      const dMag = Math.hypot(ox, oy);
      if (dMag > maxDisp) {
        const s = maxDisp / dMag;
        ox *= s;
        oy *= s;
      }

      curVelX[i] = vx;
      curVelY[i] = vy;
      curOffX[i] = ox;
      curOffY[i] = oy;

      px += ox;
      py += oy;

      if (rippleGlint > 0.5 && charIdx > 0) {
        lum = clamp(lum + rippleGlint, 0, 255);
        extraGlow += Math.min(0.45, rippleGlint / 90);
      }

      if (charIdx <= 0 || lum < 16) continue;

      // Project to screen space
      const sx = offX + px * scale;
      const sy = offY + py * scale;

      // Frustum cull (vital for crisp 60 FPS during close-up zoom!)
      if (sx < -24 || sx > vw + 24 || sy < -24 || sy > vh + 24) continue;

      // Assign into 8x8x8 bucket (full color with lifted skin tones, or cool-silver B&W)
      let rCol, gCol, bCol;
      if (isColorMode) {
        const crBase = isLidSkin ? faceSkinR : baseR[i];
        const cgBase = isLidSkin ? faceSkinG : baseG[i];
        const cbBase = isLidSkin ? faceSkinB : baseB[i];
        const maxC = Math.max(1, crBase, cgBase, cbBase);
        const isSkin = isLidSkin || reg === R_FACE || reg === R_HAND;
        const colorGain = isSkin ? 1.24 : 1.12;
        const lumScale = (lum / maxC) * colorGain;
        const glowBoost = extraGlow * 85;
        rCol = clamp((crBase * lumScale + glowBoost) | 0, 0, 255);
        gCol = clamp((cgBase * lumScale + glowBoost) | 0, 0, 255);
        bCol = clamp((cbBase * lumScale + glowBoost) | 0, 0, 255);
      } else {
        const t = clamp((lum - 16) / 239, 0, 1);
        const v = Math.round(32 + t * 223);
        rCol = clamp(Math.round(v * (0.97 + 0.03 * t)), 0, 255);
        gCol = clamp(Math.round(v * (0.985 + 0.015 * t)), 0, 255);
        bCol = clamp(Math.round(v + (t > 0.65 ? (t - 0.65) * 10 : 0)), 0, 255);
      }
      const bIdx = ((rCol >> 5) << 6) | ((gCol >> 5) << 3) | (bCol >> 5);
      cellChar[i] = charIdx;
      cellSX[i] = sx;
      cellSY[i] = sy;
      cellNext[i] = bucketHead[bIdx];
      bucketHead[bIdx] = i;

      // Subtle glow contribution for brightest highlights & shimmering eyes
      if (lum > 186 || extraGlow > 0.14) {
        const gStrength = clamp(((lum - 180) / 75) * 0.55 + extraGlow, 0.1, 1.0);
        glowChar[glowCnt] = charIdx;
        glowX[glowCnt] = sx;
        glowY[glowCnt] = sy;
        glowAlpha[glowCnt] = gStrength;
        glowCnt++;
      }
    }

    // -----------------------------------------------------------------------
    // PHASE 1 AMBIENT FALLING DIGITAL PARTICLES (fades out cleanly by 5.0s)
    // -----------------------------------------------------------------------
    if (elapsed < PHASE1_END + 0.35) {
      const dustFade = smoothstep(0.0, 0.45, elapsed) * (1 - smoothstep(PHASE1_END - 0.9, PHASE1_END + 0.2, elapsed));
      const frontierY = clamp((elapsed / (PHASE1_END - 0.25)) * SRC_H, 0, SRC_H);
      for (let k = 0; k < INTRO_PARTICLES; k++) {
        const p = introP[k];
        const py = ((p.y + elapsed * p.speed) % (SRC_H + 140)) - 70;
        // Keep falling particles gently ahead of / around the descending assembly frontier
        const distAhead = py - frontierY;
        if (distAhead > 110 || py < -30) continue;
        const localFade = dustFade * (1 - smoothstep(15, 110, distAhead));
        const lum = p.lum * localFade;
        if (lum < 22) continue;

        const px = p.x + Math.sin(elapsed * p.swayFreq + p.phase) * p.swayAmp;
        const sx = offX + px * scale;
        const sy = offY + py * scale;
        if (sx < -20 || sx > vw + 20 || sy < -20 || sy > vh + 20) continue;

        const lv = clamp(lum | 0, 0, 255);
        const bIdx = ((lv >> 5) << 6) | ((lv >> 5) << 3) | (lv >> 5);
        if (extraSlot < cellNext.length) {
          cellChar[extraSlot] = p.glyphIdx;
          cellSX[extraSlot] = sx;
          cellSY[extraSlot] = sy;
          cellNext[extraSlot] = bucketHead[bIdx];
          bucketHead[bIdx] = extraSlot++;
        }
      }
    }

    // -----------------------------------------------------------------------
    // STRAY DRIFTING HAIR ASCII PARTICLES (detach gently & return naturally)
    // -----------------------------------------------------------------------
    if (elapsed > 3.2 && strayParticles.length > 0) {
      const strayRamp = smoothstep(3.2, 6.2, elapsed);
      for (let k = 0; k < strayParticles.length; k++) {
        const sp = strayParticles[k];
        const hi = sp.homeIdx;
        if (elapsed < lockTime[hi]) continue;

        const cycle = ((elapsed + sp.phase) % sp.period) / sp.period; // 0..1
        // Active drift loop occupies 0..0.68 of cycle, then rests back in hair
        if (cycle > 0.68) continue;
        const p = cycle / 0.68;
        // Smooth out-and-back excursion: sin(pi * p) peaks smoothly then returns to home strand
        const arc = Math.sin(p * Math.PI);
        const arcSmooth = arc * arc;

        const px = baseX[hi] + sp.driftX * arcSmooth * wind.gust
          + Math.sin(p * Math.PI * 2 * sp.curlFreq + sp.phase) * 5.5 * arc;
        const py = baseY[hi] + sp.driftY * arcSmooth
          + Math.cos(p * Math.PI * 2 + sp.phase) * 4.5 * arc;

        const sx = offX + px * scale;
        const sy = offY + py * scale;
        if (sx < -20 || sx > vw + 20 || sy < -20 || sy > vh + 20) continue;

        const lum = (92 + 78 * arc) * strayRamp;
        if (lum < 22) continue;

        const lv = clamp(lum | 0, 0, 255);
        const bIdx = ((lv >> 5) << 6) | ((lv >> 5) << 3) | (lv >> 5);
        if (extraSlot < cellNext.length) {
          cellChar[extraSlot] = sp.glyphIdx;
          cellSX[extraSlot] = sx;
          cellSY[extraSlot] = sy;
          cellNext[extraSlot] = bucketHead[bIdx];
          bucketHead[bIdx] = extraSlot++;
        }
      }
    }

    // =======================================================================
    // RENDER PASS 1: PURE #000000 BACKGROUND + CRISP RETINA ASCII CHARACTERS
    // =======================================================================
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, vw, vh);

    // Font size scales dynamically with camera zoom so characters stay razor-sharp during zoom
    const fontSize = Math.max(5.5, CELL_H * scale * 1.13);
    ctx.font = `500 ${fontSize.toFixed(2)}px "SF Mono", "Menlo", "Consolas", "Liberation Mono", "Courier New", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let b = 0; b < BUCKETS; b++) {
      let idx = bucketHead[b];
      if (idx === -1) continue;
      ctx.fillStyle = PALETTE[b];
      while (idx !== -1) {
        ctx.fillText(RAMP[cellChar[idx]], cellSX[idx], cellSY[idx]);
        idx = cellNext[idx];
      }
    }

    // =======================================================================
    // RENDER PASS 2: SUBTLE SILVER-WHITE BLOOM ON BRIGHTEST CHARACTERS & EYES
    // =======================================================================
    if (glowCnt > 0) {
      const gw = glowCanvas.width;
      const gh = glowCanvas.height;
      const gsx = gw / vw;
      const gsy = gh / vh;

      glowCtx.clearRect(0, 0, gw, gh);
      const gFontSize = Math.max(2.5, fontSize * gsy * 1.18);
      glowCtx.font = `600 ${gFontSize.toFixed(2)}px "SF Mono", "Menlo", "Consolas", monospace`;
      glowCtx.textAlign = 'center';
      glowCtx.textBaseline = 'middle';
      glowCtx.fillStyle = 'rgba(236, 244, 255, 0.85)';

      for (let j = 0; j < glowCnt; j++) {
        if (glowAlpha[j] > 0.22) {
          glowCtx.fillText(RAMP[glowChar[j]], glowX[j] * gsx, glowY[j] * gsy);
        }
      }

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.18;
      if ('filter' in ctx) {
        ctx.filter = 'blur(3.5px)';
      }
      ctx.drawImage(glowCanvas, 0, 0, vw, vh);
      ctx.restore();
    }

    requestAnimationFrame(renderFrame);
  }

  // Non-intrusive inspection hook (invisible to users, useful for automated frame verification)
  window.__WALLPAPER__ = {
    loadPortrait(idx) { loadPortrait(idx); },
    setElapsed(t) { manualElapsed = t; },
    clearElapsed() { manualElapsed = null; startTime = performance.now(); },
    setBlink(b) { eyeSystem.forcedBlink = b; },
    setCursor(x, y) { cursor.onMove(x, y); },
    clearCursor() { cursor.onLeave(); },
    getStats() {
      return {
        activePortrait: activePortraitIdx,
        totalPortraits: PORTRAITS.length,
        cells: N,
        scale: camera.scale,
        zoomProgress: camera.zoomProgress,
        blink: eyeSystem.blink,
        gazeX: eyeSystem.gazeX,
        gazeY: eyeSystem.gazeY,
      };
    }
  };

  // Optional URL query inspection overrides (inactive during normal wallpaper viewing)
  const params = new URLSearchParams(window.location.search);
  if (params.has('_t')) {
    manualElapsed = parseFloat(params.get('_t')) || 0;
  }
  if (params.has('_blink')) {
    eyeSystem.forcedBlink = clamp(parseFloat(params.get('_blink')) || 0, 0, 1);
  }
  if (params.has('_cx') && params.has('_cy')) {
    const cx = parseFloat(params.get('_cx')) * window.innerWidth;
    const cy = parseFloat(params.get('_cy')) * window.innerHeight;
    cursor.onMove(cx, cy);
  }

  requestAnimationFrame(renderFrame);
})();
