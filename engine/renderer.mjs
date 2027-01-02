/**
 * Theme-aware high-FPS QtQuick Canvas 2D renderer + circular radar minimap
 * for Slither Arena (Omarchy Shell Plugin). Zero DOM or external dependencies.
 */

import { ARENA_RADIUS, SKINS } from './config.mjs';

const TWO_PI = Math.PI * 2;
const DEFAULT_SKIN = SKINS[1] || {
  id: 'cyber-cyan',
  colors: ['#00f5d4', '#00bbf9'],
  glow: '#00f5d4',
  eyeColor: '#ffffff',
  pattern: 'gradient',
};

function clamp(val, min, max) {
  return val < min ? min : val > max ? max : val;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function hashId(value) {
  if (typeof value === 'number') return value * 1.6180339;
  const str = String(value || '');
  let h = 0;
  for (let i = 0; i < str.length; i += 1) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return (h & 0xffff) * 0.0173;
}

export class GameRenderer {
  constructor() {
    this.width = 960;
    this.height = 640;

    this.camera = {
      x: 0,
      y: 0,
      zoom: 1,
      initialized: false,
    };

    this._cameraTime = 0;
    this._attractOrbitAngle = 0;
    this._colorCache = new Map();
    this._themeCacheKey = '';
    this._themeCache = null;
    this._stars = this._createStarfield();

    // Reusable loot clustering grid buffers for minimap (20x20 cells)
    this._lootBins = new Float32Array(400);
    this._lootBinX = new Float32Array(400);
    this._lootBinY = new Float32Array(400);
  }

  resetCamera() {
    this.camera.initialized = false;
    this._cameraTime = 0;
  }

  render(ctx, width, height, state, theme) {
    if (!ctx || !state || width <= 0 || height <= 0) return;

    this.width = width;
    this.height = height;

    const arenaRadius = state.arenaRadius || ARENA_RADIUS;
    const time = state.time;
    const pal = this._normalizeTheme(theme);

    // Paint requests can coalesce or repeat. Follow elapsed simulation time once,
    // so a resize or a theme repaint cannot move the camera under a paused snake.
    const dt = clamp(time - this._cameraTime, 0, 0.05);
    this._cameraTime = time;
    if (!this.camera.initialized || dt > 0) {
      this._updateCamera(state, dt, arenaRadius);
    }

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    // Clear canvas (QML GPU Rectangle behind the Canvas provides the themed gradient backdrop)
    ctx.clearRect(0, 0, width, height);

    // 1. Subtle parallax dust/stars
    this._drawStars(ctx, time, pal);

    // 2. World-space camera transform
    const zoom = this.camera.zoom;
    const camX = this.camera.x;
    const camY = this.camera.y;

    const pad = 160 / zoom;
    const halfW = (this.width * 0.5) / zoom + pad;
    const halfH = (this.height * 0.5) / zoom + pad;
    const bounds = {
      minX: camX - halfW,
      maxX: camX + halfW,
      minY: camY - halfH,
      maxY: camY + halfH,
    };

    ctx.save();
    ctx.translate(this.width * 0.5, this.height * 0.5);
    ctx.scale(zoom, zoom);
    ctx.translate(-camX, -camY);

    // 3. Hex grid inside arena + out-of-bounds void + danger boundary ring
    const danger = this._computeBoundaryDanger(state, arenaRadius);
    const maxBoundsR = Math.max(
      Math.hypot(bounds.minX, bounds.minY),
      Math.hypot(bounds.maxX, bounds.minY),
      Math.hypot(bounds.minX, bounds.maxY),
      Math.hypot(bounds.maxX, bounds.maxY)
    );
    const boundaryVisible = maxBoundsR > arenaRadius - 8;

    this._drawArenaFloorAndGrid(ctx, arenaRadius, bounds, zoom, danger, time, pal, boundaryVisible);
    if (boundaryVisible) {
      this._drawArenaVoidAndBoundary(ctx, arenaRadius, bounds, zoom, danger, time, pal);
    }

    // 4. Shimmering food orbs & death loot
    this._drawFoods(ctx, state.foods, bounds, time, pal);

    // 5. Particles
    this._drawParticles(ctx, state.particles, bounds, pal);

    // 6. Snakes rendered tail-to-head (player drawn on top)
    this._drawSnakes(ctx, state.snakes, state.kingId, bounds, time, pal, state.player);

    // 7. Floating nameplates & king crown
    this._drawNameplatesAndCrowns(ctx, state.snakes, state.kingId, bounds, time, pal);

    ctx.restore();

    // 8. Screen-edge danger vignette when player approaches arena wall
    if (danger > 0.35 && state.mode === 'playing') {
      this._drawEdgeDangerVignette(ctx, danger, time, pal);
    }

    ctx.restore();
  }

  renderMinimap(ctx, size, state, theme) {
    if (!ctx || !state || size <= 0) return;

    const arenaRadius = state.arenaRadius || ARENA_RADIUS;
    const time = state.time;
    const pal = this._normalizeTheme(theme);

    const cx = size * 0.5;
    const cy = size * 0.5;
    const radarR = cx - 4;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, size, size);

    ctx.beginPath();
    ctx.arc(cx, cy, radarR, 0, TWO_PI);
    ctx.clip();

    ctx.fillStyle = this._rgba(pal.bgRgb, 0.92);
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = this._rgba(pal.accentRgb, pal.isDark ? 0.18 : 0.24);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, radarR * 0.33, 0, TWO_PI);
    ctx.arc(cx, cy, radarR * 0.66, 0, TWO_PI);
    ctx.moveTo(cx - radarR, cy);
    ctx.lineTo(cx + radarR, cy);
    ctx.moveTo(cx, cy - radarR);
    ctx.lineTo(cx, cy + radarR);
    ctx.stroke();

    const scale = radarR / arenaRadius;

    // 1. Big loot clusters
    const foods = state.foods;
    if (Array.isArray(foods) && foods.length > 0) {
      const bins = this._lootBins;
      const binX = this._lootBinX;
      const binY = this._lootBinY;
      bins.fill(0);
      binX.fill(0);
      binY.fill(0);

      const gridN = 20;
      const invSpan = gridN / (arenaRadius * 2);

      for (let i = 0; i < foods.length; i += 1) {
        const f = foods[i];
        if (!f || (!f.isLoot && (f.value || 0) < 3)) continue;

        const gx = clamp(Math.floor((f.x + arenaRadius) * invSpan), 0, gridN - 1);
        const gy = clamp(Math.floor((f.y + arenaRadius) * invSpan), 0, gridN - 1);
        const idx = gy * gridN + gx;
        const val = f.value || 3;
        bins[idx] += val;
        binX[idx] += f.x * val;
        binY[idx] += f.y * val;
      }

      for (let idx = 0; idx < 400; idx += 1) {
        const totalVal = bins[idx];
        if (totalVal < 8) continue;

        const avgX = binX[idx] / totalVal;
        const avgY = binY[idx] / totalVal;
        const mx = cx + avgX * scale;
        const my = cy + avgY * scale;

        const intensity = clamp((totalVal - 8) / 36, 0.25, 1);
        const blipR = 2.0 + intensity * 2.8;

        ctx.fillStyle = this._rgba(pal.warningRgb, 0.26 + intensity * 0.24);
        ctx.beginPath();
        ctx.arc(mx, my, blipR * 1.8, 0, TWO_PI);
        ctx.fill();

        ctx.fillStyle = pal.warning;
        ctx.beginPath();
        ctx.arc(mx, my, blipR * 0.72, 0, TWO_PI);
        ctx.fill();
      }
    }

    // 2. Snakes
    const snakes = Array.isArray(state.snakes) ? state.snakes : [];
    const player = state.player && state.player.alive ? state.player : null;
    let kingSnake = null;

    for (let i = 0; i < snakes.length; i += 1) {
      const s = snakes[i];
      if (!s || !s.alive) continue;
      if (state.kingId != null && s.id === state.kingId) {
        kingSnake = s;
      }
      if (s.isPlayer) continue;

      const distToPlayer = player ? Math.hypot(s.x - player.x, s.y - player.y) : 0;
      const isLarge = (s.mass || 0) >= 85;
      const isNear = player ? distToPlayer < 1500 : true;
      if (!isLarge && !isNear) continue;

      const mx = cx + s.x * scale;
      const my = cy + s.y * scale;
      const resolvedSkin = this._resolveSkin(s.skin, pal);
      const dotColor = resolvedSkin.glow || resolvedSkin.colors[0] || pal.muted;
      const dotR = isLarge ? clamp(2.0 + Math.sqrt(s.mass) * 0.075, 2.1, 3.8) : 1.8;

      ctx.globalAlpha = isNear || isLarge ? 0.9 : 0.55;
      ctx.fillStyle = dotColor;
      ctx.beginPath();
      ctx.arc(mx, my, dotR, 0, TWO_PI);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // 3. King crown marker on radar
    if (kingSnake) {
      const kx = cx + kingSnake.x * scale;
      const ky = cy + kingSnake.y * scale;
      const ringPulse = 1 + 0.22 * Math.sin(time * 5);

      ctx.strokeStyle = this._rgba(pal.warningRgb, 0.8);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(kx, ky, 5.8 * ringPulse, 0, TWO_PI);
      ctx.stroke();

      this._drawCrownIcon(ctx, kx, ky - 0.5, 4.4);
    }

    // 4. Player heading chevron
    if (player) {
      const px = cx + player.x * scale;
      const py = cy + player.y * scale;

      ctx.fillStyle = this._rgba(pal.accentRgb, 0.3);
      ctx.beginPath();
      ctx.arc(px, py, 7.0, 0, TWO_PI);
      ctx.fill();

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(player.angle || 0);
      ctx.fillStyle = pal.fg;
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(5.2, 0);
      ctx.lineTo(-3.4, -3.2);
      ctx.lineTo(-1.6, 0);
      ctx.lineTo(-3.4, 3.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // 5. Outer radar rim
    ctx.strokeStyle = this._rgba(pal.accentRgb, 0.5);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, radarR - 0.75, 0, TWO_PI);
    ctx.stroke();

    ctx.restore();
  }

  _normalizeTheme(theme) {
    const bg = (theme && theme.bg) || '#101315';
    const fg = (theme && theme.fg) || '#e2e8f0';
    const accent = (theme && theme.accent) || '#00f5d4';
    const urgent = (theme && theme.urgent) || '#ff2a54';
    const warning = (theme && theme.warning) || '#ffd166';
    const muted = (theme && theme.muted) || '#707880';
    const fontFamily = (theme && theme.fontFamily) || 'sans-serif';

    const cacheKey = bg + '|' + fg + '|' + accent + '|' + urgent + '|' + warning + '|' + muted + '|' + fontFamily;
    if (this._themeCache && this._themeCacheKey === cacheKey) {
      return this._themeCache;
    }

    const bgRgb = this._parseHex(bg);
    const fgRgb = this._parseHex(fg);
    const accentRgb = this._parseHex(accent);
    const urgentRgb = this._parseHex(urgent);
    const warningRgb = this._parseHex(warning);
    const mutedRgb = this._parseHex(muted);

    const lum = (0.299 * bgRgb.r + 0.587 * bgRgb.g + 0.114 * bgRgb.b) / 255;
    const isDark = lum < 0.5;

    const mid = this._mixRgb(accentRgb, fgRgb, 0.35);
    const themeMatchSkin = {
      id: 'theme-match',
      name: 'Theme Match',
      colors: [accent, this._rgbStr(mid)],
      glow: accent,
      eyeColor: isDark ? '#ffffff' : '#fefefe',
      pattern: 'gradient',
    };

    const pal = {
      bg,
      fg,
      accent,
      urgent,
      warning,
      muted,
      fontFamily,
      bgRgb,
      fgRgb,
      accentRgb,
      urgentRgb,
      warningRgb,
      mutedRgb,
      isDark,
      themeMatchSkin,
      gridStroke: this._rgba(accentRgb, isDark ? 0.1 : 0.14),
      beaconStroke: this._rgba(accentRgb, isDark ? 0.12 : 0.18),
      scaleRim: isDark ? 'rgba(4, 8, 18, 0.44)' : 'rgba(15, 23, 42, 0.24)',
      rimStyle: isDark ? 'rgba(4, 8, 18, 0.48)' : 'rgba(15, 23, 42, 0.25)',
      plateBgPlayer: this._rgba(bgRgb, 0.84),
      plateBgBot: this._rgba(bgRgb, 0.72),
      plateBorderKing: this._rgba(warningRgb, 0.75),
      plateBorderPlayer: this._rgba(accentRgb, 0.7),
      fontPlayer: 'bold 13px "' + fontFamily + '", sans-serif',
      fontBot: '12px "' + fontFamily + '", sans-serif',
    };

    this._themeCacheKey = cacheKey;
    this._themeCache = pal;
    return pal;
  }

  _resolveSkin(skin, pal) {
    const s = skin || DEFAULT_SKIN;
    if (s.id === 'theme-match' || s.isThemeMatch) {
      return pal.themeMatchSkin;
    }
    return s;
  }

  _createStarfield() {
    const stars = [];
    let seed = 0x51a7e1;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };

    for (let i = 0; i < 44; i += 1) {
      const layer = i < 28 ? 0 : 1;
      stars.push({
        x: nextRand() * 2400,
        y: nextRand() * 1600,
        size: layer === 0 ? 1.0 + nextRand() * 0.9 : 1.4 + nextRand() * 1.1,
        parallax: layer === 0 ? 0.08 : 0.18,
        alpha: layer === 0 ? 0.15 + nextRand() * 0.18 : 0.24 + nextRand() * 0.22,
        phase: nextRand() * TWO_PI,
        speed: 0.8 + nextRand() * 1.6,
        accentTint: (i % 3) === 0,
      });
    }
    return stars;
  }

  _updateCamera(state, dt, arenaRadius) {
    const minDim = Math.min(this.width, this.height);
    const viewportFactor = clamp(minDim / 720, 0.72, 1.05);

    let targetX = this.camera.x;
    let targetY = this.camera.y;
    let targetZoom = 0.94 * viewportFactor;
    let followRate = 14;

    const player = state.player;
    const isPlayingOrPaused = state.mode === 'playing' || state.mode === 'paused';

    if (isPlayingOrPaused && player && player.alive) {
      targetX = player.x;
      targetY = player.y;
      const massAboveBase = Math.max(0, (player.mass || 30) - 30);
      const massZoom = 1.02 / (1 + Math.pow(massAboveBase, 0.43) * 0.046);
      targetZoom = clamp(massZoom, 0.44, 1.02) * viewportFactor;
      followRate = 18;
    } else if (state.mode === 'gameover' && player) {
      targetX = player.x;
      targetY = player.y;
      targetZoom = clamp(this.camera.zoom, 0.65, 0.9) * viewportFactor;
      followRate = 4.5;
    } else {
      const snakes = Array.isArray(state.snakes) ? state.snakes : [];
      let leader = null;

      if (state.kingId != null) {
        for (let i = 0; i < snakes.length; i += 1) {
          if (snakes[i].id === state.kingId && snakes[i].alive) {
            leader = snakes[i];
            break;
          }
        }
      }
      if (!leader) {
        let bestMass = -1;
        for (let i = 0; i < snakes.length; i += 1) {
          const s = snakes[i];
          if (s.alive && (s.mass || 0) > bestMass) {
            bestMass = s.mass || 0;
            leader = s;
          }
        }
      }

      if (state.mode !== 'paused') {
        this._attractOrbitAngle += dt * 0.28;
      }

      if (leader) {
        const orbitR = 48;
        targetX = leader.x + Math.cos(this._attractOrbitAngle) * orbitR;
        targetY = leader.y + Math.sin(this._attractOrbitAngle * 0.85) * orbitR;
        const massAboveBase = Math.max(0, (leader.mass || 30) - 30);
        targetZoom =
          clamp(0.92 / (1 + Math.pow(massAboveBase, 0.4) * 0.038), 0.56, 0.92) * viewportFactor;
        followRate = 3.2;
      } else {
        const roamR = arenaRadius * 0.22;
        targetX = Math.cos(this._attractOrbitAngle * 0.4) * roamR;
        targetY = Math.sin(this._attractOrbitAngle * 0.3) * roamR;
        targetZoom = 0.84 * viewportFactor;
        followRate = 2.0;
      }
    }

    if (!this.camera.initialized) {
      this.camera.x = targetX;
      this.camera.y = targetY;
      this.camera.zoom = targetZoom;
      this.camera.initialized = true;
      return;
    }

    const posAlpha = 1 - Math.exp(-followRate * dt);
    const zoomAlpha = 1 - Math.exp(-4.5 * dt);
    this.camera.x = lerp(this.camera.x, targetX, posAlpha);
    this.camera.y = lerp(this.camera.y, targetY, posAlpha);
    this.camera.zoom = lerp(this.camera.zoom, targetZoom, zoomAlpha);
  }

  _drawStars(ctx, time, pal) {
    const w = this.width;
    const h = this.height;
    const camX = this.camera.x;
    const camY = this.camera.y;
    const spanW = w + 120;
    const spanH = h + 120;
    const alphaScale = pal.isDark ? 1.0 : 0.6;

    for (let i = 0; i < this._stars.length; i += 1) {
      const s = this._stars[i];
      let sx = (s.x - camX * s.parallax) % spanW;
      let sy = (s.y - camY * s.parallax) % spanH;
      if (sx < 0) sx += spanW;
      if (sy < 0) sy += spanH;
      sx -= 60;
      sy -= 60;

      if (sx < -4 || sx > w + 4 || sy < -4 || sy > h + 4) continue;

      const twinkle = 0.65 + 0.35 * Math.sin(time * s.speed + s.phase);
      ctx.globalAlpha = s.alpha * twinkle * alphaScale;
      ctx.fillStyle = s.accentTint ? pal.accent : pal.fg;
      ctx.fillRect(sx - s.size * 0.5, sy - s.size * 0.5, s.size, s.size);
    }
    ctx.globalAlpha = 1;
  }

  _computeBoundaryDanger(state, arenaRadius) {
    const player = state.player;
    if (!player || !player.alive) return 0;
    const distFromCenter = Math.hypot(player.x, player.y);
    const distToWall = arenaRadius - distFromCenter;
    return clamp(1 - distToWall / 520, 0, 1);
  }

  _drawArenaFloorAndGrid(ctx, arenaRadius, bounds, zoom, danger, time, pal, boundaryVisible) {
    if (boundaryVisible) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, arenaRadius, 0, TWO_PI);
      ctx.clip();
    }

    // Subtle interior hex lattice
    const R = 96;
    const dx = Math.sqrt(3) * R;
    const dy = 1.5 * R;
    const w2 = dx * 0.5;
    const r2 = R * 0.5;

    const minRow = Math.floor((bounds.minY - R) / dy);
    const maxRow = Math.ceil((bounds.maxY + R) / dy);
    const minCol = Math.floor((bounds.minX - dx) / dx);
    const maxCol = Math.ceil((bounds.maxX + dx) / dx);

    ctx.beginPath();
    for (let row = minRow; row <= maxRow; row += 1) {
      const cy = row * dy;
      const offsetX = (row & 1) !== 0 ? w2 : 0;
      for (let col = minCol; col <= maxCol; col += 1) {
        const cx = col * dx + offsetX;
        ctx.moveTo(cx - w2, cy + r2);
        ctx.lineTo(cx - w2, cy - r2);
        ctx.lineTo(cx, cy - R);
        ctx.lineTo(cx + w2, cy - r2);
      }
    }
    // Qt's rasterizer gets much slower on this many joined edges above one
    // screen pixel. Leave a little room for transform rounding at any zoom.
    ctx.lineWidth = 0.99 / Math.max(0.65, zoom);
    ctx.strokeStyle = pal.gridStroke;
    ctx.stroke();

    // Center radar beacon
    if (
      bounds.minX < 320 &&
      bounds.maxX > -320 &&
      bounds.minY < 320 &&
      bounds.maxY > -320
    ) {
      ctx.strokeStyle = pal.beaconStroke;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0, 0, 180, 0, TWO_PI);
      ctx.moveTo(-220, 0);
      ctx.lineTo(220, 0);
      ctx.moveTo(0, -220);
      ctx.lineTo(0, 220);
      ctx.stroke();
    }

    if (boundaryVisible) {
      ctx.restore();
    }
  }

  _drawArenaVoidAndBoundary(ctx, arenaRadius, bounds, zoom, danger, time, pal) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(
      bounds.minX - 40,
      bounds.minY - 40,
      bounds.maxX - bounds.minX + 80,
      bounds.maxY - bounds.minY + 80
    );
    ctx.arc(0, 0, arenaRadius, 0, TWO_PI, true);
    const voidRgb = pal.isDark
      ? this._mixRgb(pal.bgRgb, { r: 0, g: 0, b: 0 }, 0.65)
      : this._mixRgb(pal.bgRgb, pal.mutedRgb, 0.45);
    ctx.fillStyle = this._rgba(voidRgb, 0.86);
    ctx.fill('evenodd');
    ctx.restore();

    const pulse = 0.5 + 0.5 * Math.sin(time * (4.5 + danger * 11));
    const dangerMix = clamp(danger * (0.7 + 0.3 * pulse), 0, 1);
    const ringRgb = this._mixRgb(pal.accentRgb, pal.urgentRgb, dangerMix);
    const invZoom = 1 / Math.max(0.6, zoom);

    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, arenaRadius, 0, TWO_PI);
    ctx.lineWidth = (20 + danger * 12) * invZoom;
    ctx.strokeStyle = this._rgba(ringRgb, 0.16 + danger * 0.24);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 0, arenaRadius, 0, TWO_PI);
    ctx.lineWidth = (7 + danger * 3) * invZoom;
    ctx.strokeStyle = this._rgba(ringRgb, 0.55 + danger * 0.35);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 0, arenaRadius, 0, TWO_PI);
    ctx.lineWidth = 2.4 * invZoom;
    ctx.strokeStyle = pal.isDark ? '#ffffff' : pal.urgent;
    ctx.stroke();
    ctx.restore();
  }

  _drawFoods(ctx, foods, bounds, time, pal) {
    if (!Array.isArray(foods) || foods.length === 0) return;

    const { minX, maxX, minY, maxY } = bounds;
    const haloAlphaLoot = pal.isDark ? 0.28 : 0.22;
    const haloAlphaNorm = pal.isDark ? 0.2 : 0.16;

    for (let i = 0; i < foods.length; i += 1) {
      const f = foods[i];
      if (!f) continue;

      const x = f.x;
      const y = f.y;
      const baseR = f.radius || (f.isLoot ? 8.5 : 5);
      const margin = baseR * 3.0;

      if (x + margin < minX || x - margin > maxX || y + margin < minY || y - margin > maxY) {
        continue;
      }

      let fade = 1;
      if (f.expiresAt !== null && f.expiresAt !== undefined) {
        const remaining = f.expiresAt - time;
        if (remaining <= 0) continue;
        if (remaining < 3) {
          fade = remaining / 3;
        }
      }

      const isLoot = Boolean(f.isLoot);
      const phase =
        f.pulsePhase !== undefined
          ? f.pulsePhase
          : (f._phase !== undefined
              ? f._phase
              : (f._phase = f.id != null ? hashId(f.id) : x * 0.031 + y * 0.047));

      const pulseFreq = isLoot ? 4.6 : 3.0;
      const pulseAmp = isLoot ? 0.15 : 0.1;
      const pulse = 1 + Math.sin(time * pulseFreq + phase) * pulseAmp;

      const wobble = isLoot ? 1.4 : 0.8;
      const ox = x + Math.cos(time * 2.1 + phase) * wobble;
      const oy = y + Math.sin(time * 2.4 + phase * 1.3) * wobble;
      const color = f.color || (isLoot ? pal.warning : pal.accent);

      // Soft outer halo
      ctx.globalAlpha = (isLoot ? haloAlphaLoot : haloAlphaNorm) * fade;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(ox, oy, baseR * 1.95 * pulse, 0, TWO_PI);
      ctx.fill();

      // Solid glowing core
      ctx.globalAlpha = fade;
      ctx.beginPath();
      ctx.arc(ox, oy, baseR * pulse, 0, TWO_PI);
      ctx.fill();

      // Specular center dot (loot or larger pellets)
      if (isLoot || baseR >= 5) {
        ctx.fillStyle = '#ffffff';
        ctx.globalAlpha = (pal.isDark ? 0.88 : 0.76) * fade;
        ctx.beginPath();
        ctx.arc(ox, oy, baseR * 0.42 * pulse, 0, TWO_PI);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  _drawParticles(ctx, particles, bounds, pal) {
    if (!Array.isArray(particles) || particles.length === 0) return;

    const { minX, maxX, minY, maxY } = bounds;
    ctx.save();
    if (pal.isDark) {
      ctx.globalCompositeOperation = 'lighter';
    }

    for (let i = 0; i < particles.length; i += 1) {
      const p = particles[i];
      if (!p) continue;
      const r = p.radius !== undefined ? p.radius : (p.size !== undefined ? p.size : 3.5);
      if (p.x + r * 2 < minX || p.x - r * 2 > maxX || p.y + r * 2 < minY || p.y - r * 2 > maxY) {
        continue;
      }

      const lifeRatio =
        p.alpha !== undefined
          ? clamp(p.alpha, 0, 1)
          : clamp((p.life || 0) / Math.max(0.001, p.maxLife || 1), 0, 1);
      if (lifeRatio <= 0.01) continue;

      const color = p.color || pal.accent;
      const drawR = Math.max(0.8, r * (0.45 + 0.55 * lifeRatio));

      ctx.globalAlpha = lifeRatio * 0.85;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, drawR * 1.35, 0, TWO_PI);
      ctx.fill();
    }

    ctx.restore();
  }

  _drawSnakes(ctx, snakes, kingId, bounds, time, pal, player) {
    if (!Array.isArray(snakes) || snakes.length === 0) return;

    const focus = player && player.alive ? player : this.camera;
    const detailRadius = 0.4 * Math.min(this.width, this.height) / this.camera.zoom;
    const detailRadiusSq = detailRadius * detailRadius;
    let playerSnake = null;
    for (let i = 0; i < snakes.length; i += 1) {
      const s = snakes[i];
      if (!s || !s.alive || !Array.isArray(s.segments) || s.segments.length === 0) continue;
      if (s.isPlayer) {
        playerSnake = s;
      } else {
        this._drawSingleSnake(ctx, s, s.id === kingId, bounds, time, pal, focus, detailRadiusSq);
      }
    }
    if (playerSnake) {
      this._drawSingleSnake(ctx, playerSnake, playerSnake.id === kingId, bounds, time, pal, focus, detailRadiusSq);
    }
  }

  _snakeInBounds(segments, radius, bounds) {
    const pad = radius * 3.5;
    const { minX, maxX, minY, maxY } = bounds;
    const step = segments.length > 40 ? 4 : 1;
    for (let i = 0; i < segments.length; i += step) {
      const seg = segments[i];
      if (seg.x + pad >= minX && seg.x - pad <= maxX && seg.y + pad >= minY && seg.y - pad <= maxY) {
        return true;
      }
    }
    const tail = segments[segments.length - 1];
    return (
      tail.x + pad >= minX &&
      tail.x - pad <= maxX &&
      tail.y + pad >= minY &&
      tail.y - pad <= maxY
    );
  }

  _drawSingleSnake(ctx, snake, isKing, bounds, time, pal, focus, detailRadiusSq) {
    const segments = snake.segments;
    const len = segments.length;
    const baseRadius = snake.radius || 12;

    if (!this._snakeInBounds(segments, baseRadius, bounds)) {
      return;
    }

    const skin = this._resolveSkin(snake.skin, pal);
    const colors = Array.isArray(skin.colors) && skin.colors.length > 0 ? skin.colors : [pal.accent];
    const glowColor = skin.glow || colors[0];
    const pattern = skin.pattern || 'solid';
    const boosting = Boolean(snake.boosting);
    const hasSpawnShield = (snake.spawnProtection || 0) > 0;

    ctx.save();

    if (hasSpawnShield) {
      ctx.globalAlpha = 0.52 + 0.34 * Math.abs(Math.sin(time * 13));
    }

    // Build spine path once for underglow + crisp dark contour rim
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(segments[0].x, segments[0].y);
    const glowStride = !snake.isPlayer && len > 100 ? 2 : 1;
    for (let i = glowStride; i < len; i += glowStride) {
      ctx.lineTo(segments[i].x, segments[i].y);
    }
    if ((len - 1) % glowStride !== 0) {
      ctx.lineTo(segments[len - 1].x, segments[len - 1].y);
    }

    // 1. Continuous spline underglow + boost aura
    ctx.save();
    if (pal.isDark) {
      ctx.globalCompositeOperation = 'lighter';
    }
    if (boosting) {
      const boostPulse = 0.24 + 0.1 * Math.sin(time * 22);
      ctx.strokeStyle = glowColor;
      ctx.globalAlpha = (hasSpawnShield ? 0.65 : 1) * boostPulse;
      ctx.lineWidth = baseRadius * 2.85;
      ctx.stroke();

      ctx.globalAlpha = (hasSpawnShield ? 0.65 : 1) * (pal.isDark ? 0.25 : 0.18);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = baseRadius * 2.1;
      ctx.stroke();
    } else {
      ctx.strokeStyle = glowColor;
      ctx.globalAlpha = (hasSpawnShield ? 0.55 : 1) * (isKing ? 0.18 : 0.11);
      ctx.lineWidth = baseRadius * 2.3;
      ctx.stroke();
    }
    ctx.restore();

    // Bots share a single outline. The player gets individual scale rims below.
    if (!snake.isPlayer) {
      ctx.strokeStyle = pal.rimStyle;
      ctx.lineWidth = baseRadius * 2.0 + 2.4;
      ctx.stroke();
    }

    // 2. Boost speed-stream slipstream lines
    if (boosting && len >= 4) {
      this._drawBoostSpeedTrail(ctx, snake, glowColor, baseRadius, time, pal);
    }

    // Draw tail to head. Test each bot segment so a nearby coil stays detailed
    // even when its head is off screen. Anchor skips to the head as the tail grows.
    const taperCount = Math.min(12, Math.max(4, Math.floor(len * 0.24)));
    // The world bounds include a wide margin for effects. Body discs only
    // need their own radius, including the boosted head and the scale rim.
    const cam = this.camera;
    const cullPad = baseRadius * 1.06 + 2;
    const halfW = this.width * 0.5 / cam.zoom + cullPad;
    const halfH = this.height * 0.5 / cam.zoom + cullPad;
    const canSkip = !snake.isPlayer && baseRadius >= 15 && len > 50;

    for (let i = len - 1; i >= 0; i--) {
      const seg = segments[i];
      if (Math.abs(seg.x - cam.x) > halfW || Math.abs(seg.y - cam.y) > halfH) continue;

      const dx = seg.x - focus.x;
      const dy = seg.y - focus.y;
      const detailed = snake.isPlayer || dx * dx + dy * dy <= detailRadiusSq;
      if (!detailed && canSkip && (i & 1) && i > 4 && i < len - taperCount) continue;

      const distFromTail = len - 1 - i;
      let taper = 1;
      if (distFromTail < taperCount) {
        const u = (distFromTail + 1) / (taperCount + 1);
        taper = 0.34 + 0.66 * Math.sin(u * Math.PI * 0.5);
      }

      let segR = baseRadius * taper;
      if (i === 0) {
        segR *= 1.06;
      } else if (boosting) {
        segR *= 1 + 0.03 * Math.sin(i * 0.55 - time * 20);
      }

      const fill = this._getSegmentColor(colors, pattern, i, len, time, boosting);

      if (snake.isPlayer) {
        ctx.fillStyle = pal.scaleRim;
        ctx.beginPath();
        ctx.arc(seg.x, seg.y, segR + 1.1, 0, TWO_PI);
        ctx.fill();
      }

      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(seg.x, seg.y, segR, 0, TWO_PI);
      ctx.fill();

      if (i % (detailed ? 2 : 3) === 0) {
        ctx.fillStyle = boosting ? 'rgba(255, 255, 255, 0.26)' : 'rgba(255, 255, 255, 0.15)';
        ctx.beginPath();
        ctx.arc(seg.x - segR * 0.16, seg.y - segR * 0.18, segR * 0.5, 0, TWO_PI);
        ctx.fill();
      }
    }

    // 4. Expressive eyes tracking snake.targetAngle
    this._drawSnakeEyes(ctx, snake, skin, baseRadius * 1.06);

    // 5. Spawn-protection energy shield arcs
    if (hasSpawnShield) {
      const head = segments[0];
      ctx.save();
      ctx.globalAlpha = clamp(Math.min(1, snake.spawnProtection * 1.5), 0.25, 0.9);
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 2.2;
      const r = baseRadius * 1.62;
      const arcCount = 6;
      const rot = time * 3.2;
      for (let a = 0; a < arcCount; a += 1) {
        const start = rot + (a * TWO_PI) / arcCount;
        ctx.beginPath();
        ctx.arc(head.x, head.y, r, start, start + 0.55);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.restore();
  }

  _drawBoostSpeedTrail(ctx, snake, glowColor, radius, time, pal) {
    const segments = snake.segments;
    const head = segments[0];
    const cosA = Math.cos(snake.angle);
    const sinA = Math.sin(snake.angle);
    const perpX = -sinA;
    const perpY = cosA;

    ctx.save();
    if (pal.isDark) {
      ctx.globalCompositeOperation = 'lighter';
    }
    ctx.lineCap = 'round';

    for (let side = -1; side <= 1; side += 2) {
      const phase = (time * 4.5 + (side > 0 ? 0.5 : 0)) % 1;
      const startBack = radius * (0.6 + phase * 1.4);
      const trailLen = radius * (2.2 + phase * 1.2);
      const lateral = radius * 1.28 * side;

      const x1 = head.x - cosA * startBack + perpX * lateral;
      const y1 = head.y - sinA * startBack + perpY * lateral;
      const x2 = x1 - cosA * trailLen;
      const y2 = y1 - sinA * trailLen;

      ctx.globalAlpha = (1 - phase) * 0.55;
      ctx.strokeStyle = glowColor;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    ctx.restore();
  }

  _drawSnakeEyes(ctx, snake, skin, headRadius) {
    const head = snake.segments[0];
    if (!head) return;

    const bodyAngle = Number.isFinite(snake.angle) ? snake.angle : 0;
    const lookAngle = Number.isFinite(snake.targetAngle) ? snake.targetAngle : bodyAngle;

    const cosA = Math.cos(bodyAngle);
    const sinA = Math.sin(bodyAngle);
    const perpX = -sinA;
    const perpY = cosA;

    const forward = headRadius * 0.36;
    const lateral = headRadius * 0.46;
    const eyeR = Math.max(3.0, headRadius * 0.34);
    const pupilR = Math.max(1.6, eyeR * 0.56);

    const pupilShift = eyeR * 0.36;
    const lookDx = Math.cos(lookAngle) * pupilShift;
    const lookDy = Math.sin(lookAngle) * pupilShift;

    const scleraColor = skin.eyeColor || '#ffffff';

    for (let side = -1; side <= 1; side += 2) {
      const ex = head.x + cosA * forward + perpX * lateral * side;
      const ey = head.y + sinA * forward + perpY * lateral * side;

      ctx.fillStyle = 'rgba(4, 7, 16, 0.72)';
      ctx.beginPath();
      ctx.arc(ex, ey, eyeR + 1, 0, TWO_PI);
      ctx.fill();

      ctx.fillStyle = scleraColor;
      ctx.beginPath();
      ctx.arc(ex, ey, eyeR, 0, TWO_PI);
      ctx.fill();

      const px = ex + lookDx;
      const py = ey + lookDy;
      ctx.fillStyle = '#060a14';
      ctx.beginPath();
      ctx.arc(px, py, pupilR, 0, TWO_PI);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(px - pupilR * 0.32, py - pupilR * 0.32, Math.max(0.85, pupilR * 0.34), 0, TWO_PI);
      ctx.fill();
    }
  }

  _drawNameplatesAndCrowns(ctx, snakes, kingId, bounds, time, pal) {
    if (!Array.isArray(snakes) || snakes.length === 0) return;

    const { minX, maxX, minY, maxY } = bounds;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < snakes.length; i += 1) {
      const s = snakes[i];
      if (!s || !s.alive || !s.segments || s.segments.length === 0) continue;

      const head = s.segments[0];
      const pad = 120;
      if (head.x + pad < minX || head.x - pad > maxX || head.y + pad < minY || head.y - pad > maxY) {
        continue;
      }

      const headR = s.radius || 12;
      const isKing = kingId != null && s.id === kingId;
      const label = s.name || (s.isPlayer ? 'Player' : 'Bot');

      const plateY = head.y - headR - 17;

      if (isKing) {
        const crownBob = Math.sin(time * 3.8) * 2.2;
        this._drawCrownIcon(ctx, head.x, plateY - 18 + crownBob, 11);
      }

      ctx.font = s.isPlayer ? pal.fontPlayer : pal.fontBot;
      const textW = ctx.measureText(label).width;
      const pillW = textW + 14;
      const pillH = 20;

      ctx.fillStyle = s.isPlayer ? pal.plateBgPlayer : pal.plateBgBot;
      this._roundRect(ctx, head.x - pillW * 0.5, plateY - pillH * 0.5, pillW, pillH, 10);
      ctx.fill();

      if (s.isPlayer || isKing) {
        ctx.strokeStyle = isKing ? pal.plateBorderKing : pal.plateBorderPlayer;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }

      ctx.fillStyle = isKing ? pal.warning : (s.isPlayer ? pal.accent : pal.fg);
      ctx.fillText(label, head.x, plateY + 0.5);
    }

    ctx.restore();
  }

  _drawCrownIcon(ctx, x, y, size) {
    ctx.save();
    ctx.translate(x, y);

    ctx.fillStyle = 'rgba(255, 209, 102, 0.26)';
    ctx.beginPath();
    ctx.arc(0, 0, size * 1.15, 0, TWO_PI);
    ctx.fill();

    const w = size;
    const h = size * 0.78;
    ctx.beginPath();
    ctx.moveTo(-w * 0.85, h * 0.55);
    ctx.lineTo(-w, -h * 0.45);
    ctx.lineTo(-w * 0.42, h * 0.05);
    ctx.lineTo(0, -h * 0.78);
    ctx.lineTo(w * 0.42, h * 0.05);
    ctx.lineTo(w, -h * 0.45);
    ctx.lineTo(w * 0.85, h * 0.55);
    ctx.closePath();

    ctx.fillStyle = '#ffd166';
    ctx.fill();
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = '#78350f';
    ctx.stroke();

    ctx.fillStyle = '#fffbeb';
    ctx.beginPath();
    ctx.arc(0, h * 0.14, size * 0.13, 0, TWO_PI);
    ctx.fill();

    ctx.restore();
  }

  _drawEdgeDangerVignette(ctx, danger, time, pal) {
    const w = this.width;
    const h = this.height;
    const pulse = 0.6 + 0.4 * Math.sin(time * (7 + danger * 8));
    const alpha = clamp((danger - 0.35) * 0.45 * pulse, 0, 0.28);
    if (alpha <= 0.01) return;

    const grad = ctx.createRadialGradient(
      w * 0.5,
      h * 0.5,
      Math.min(w, h) * 0.34,
      w * 0.5,
      h * 0.5,
      Math.hypot(w, h) * 0.56
    );
    grad.addColorStop(0, this._rgba(pal.urgentRgb, 0));
    grad.addColorStop(1, this._rgba(pal.urgentRgb, alpha));

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  _getSegmentColor(colors, pattern, index, length, time, boosting) {
    if (colors.length === 1 && pattern !== 'pulse') {
      return colors[0];
    }
    if (pattern === 'solid') {
      return colors[0];
    }
    if (pattern === 'stripe') {
      const bandIndex = Math.floor(index / 3) % colors.length;
      return colors[bandIndex];
    }
    if (pattern === 'pulse') {
      const secondary = colors[1] || '#ffffff';
      const wave = 0.5 + 0.5 * Math.sin(index * 0.52 - time * (boosting ? 13 : 6.5));
      if (colors.length > 2) {
        const scaled = wave * (colors.length - 1);
        const idx = Math.min(colors.length - 2, Math.floor(scaled));
        return this._lerpHex(colors[idx], colors[idx + 1], scaled - idx);
      }
      return this._lerpHex(colors[0], secondary, wave);
    }

    const span = Math.max(12, length * 0.45);
    const cycle = ((index / span) * colors.length) % colors.length;
    const cIdx = Math.floor(cycle);
    const nextIdx = (cIdx + 1) % colors.length;
    return this._lerpHex(colors[cIdx], colors[nextIdx], cycle - cIdx);
  }

  _parseHex(hex) {
    const key = String(hex || '#00f5d4');
    let rgb = this._colorCache.get(key);
    if (rgb) return rgb;

    if (key.startsWith('rgb')) {
      const m = key.match(/\d+/g);
      if (m && m.length >= 3) {
        rgb = { r: Number(m[0]), g: Number(m[1]), b: Number(m[2]) };
        this._colorCache.set(key, rgb);
        return rgb;
      }
    }

    const clean = key.replace('#', '');
    let r = 0;
    let g = 245;
    let b = 212;

    if (clean.length === 3) {
      r = parseInt(clean[0] + clean[0], 16);
      g = parseInt(clean[1] + clean[1], 16);
      b = parseInt(clean[2] + clean[2], 16);
    } else if (clean.length === 6) {
      r = parseInt(clean.slice(0, 2), 16);
      g = parseInt(clean.slice(2, 4), 16);
      b = parseInt(clean.slice(4, 6), 16);
    } else if (clean.length === 8) {
      r = parseInt(clean.slice(2, 4), 16);
      g = parseInt(clean.slice(4, 6), 16);
      b = parseInt(clean.slice(6, 8), 16);
    }

    rgb = {
      r: Number.isFinite(r) ? r : 0,
      g: Number.isFinite(g) ? g : 245,
      b: Number.isFinite(b) ? b : 212,
    };
    this._colorCache.set(key, rgb);
    return rgb;
  }

  _mixRgb(a, b, t) {
    const u = clamp(t, 0, 1);
    return {
      r: Math.round(a.r + (b.r - a.r) * u),
      g: Math.round(a.g + (b.g - a.g) * u),
      b: Math.round(a.b + (b.b - a.b) * u),
    };
  }

  _rgbStr(c) {
    return `rgb(${c.r},${c.g},${c.b})`;
  }

  _rgba(c, a) {
    return `rgba(${c.r},${c.g},${c.b},${clamp(a, 0, 1)})`;
  }

  _lerpHex(hexA, hexB, t) {
    return this._rgbStr(this._mixRgb(this._parseHex(hexA), this._parseHex(hexB), t));
  }

  _roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w * 0.5, h * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.arcTo(x + w, y, x + w, y + radius, radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
    ctx.lineTo(x + radius, y + h);
    ctx.arcTo(x, y + h, x, y + h - radius, radius);
    ctx.lineTo(x, y + radius);
    ctx.arcTo(x, y, x + radius, y, radius);
    ctx.closePath();
  }
}

export default GameRenderer;
