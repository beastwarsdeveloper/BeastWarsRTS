import { PlayerSlot, RaceId } from './types';

export type SpriteDir = 'E' | 'NE' | 'N' | 'SE' | 'S';

export interface SpriteCacheEntry {
  canvas: HTMLCanvasElement;
  w: number;
  h: number;
}

const spriteCache = new Map<string, SpriteCacheEntry>();
const iconDataUrlCache = new Map<string, string>();

export function scale2xGrid(src: (string | null)[], sw: number, sh: number): (string | null)[] {
  const dw = sw * 2;
  const dh = sh * 2;
  const dst = new Array<string | null>(dw * dh).fill(null);
  const at = (x: number, y: number): string | null =>
    x < 0 || x >= sw || y < 0 || y >= sh ? null : src[y * sw + x];
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const P = at(x, y);
      const A = at(x, y - 1);
      const B = at(x + 1, y);
      const C = at(x - 1, y);
      const D = at(x, y + 1);
      let p1 = P;
      let p2 = P;
      let p3 = P;
      let p4 = P;
      if (C === A && C !== D && A !== B) p1 = A;
      if (A === B && A !== C && B !== D) p2 = B;
      if (D === C && D !== B && C !== A) p3 = C;
      if (B === D && B !== A && D !== C) p4 = D;
      const ox = x * 2;
      const oy = y * 2;
      dst[oy * dw + ox] = p1;
      dst[oy * dw + ox + 1] = p2;
      dst[(oy + 1) * dw + ox] = p3;
      dst[(oy + 1) * dw + ox + 1] = p4;
    }
  }
  return dst;
}

// Smooth beveled sprite buffer using multi-pass Scale2x + high-quality bilinear resampling
class PixBuf {
  public w: number;
  public h: number;
  public canvas: HTMLCanvasElement;
  public ctx: CanvasRenderingContext2D;
  private grid: (string | null)[];

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.canvas = document.createElement('canvas');
    this.canvas.width = w * 3;
    this.canvas.height = h * 3;
    this.ctx = this.canvas.getContext('2d')!;
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = 'high';
    this.grid = new Array(w * h).fill(null);
  }

  public set(x: number, y: number, color: string) {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= this.w || iy < 0 || iy >= this.h) return;
    this.grid[iy * this.w + ix] = color;
  }

  public rect(x: number, y: number, rw: number, rh: number, color: string, _ditherColor?: string) {
    for (let py = Math.round(y); py < Math.round(y + rh); py++) {
      for (let px = Math.round(x); px < Math.round(x + rw); px++) {
        this.set(px, py, color);
      }
    }
  }

  public roundRect(x: number, y: number, rw: number, rh: number, r: number, color: string, hiColor?: string, shadeColor?: string) {
    const x0 = Math.round(x);
    const y0 = Math.round(y);
    const w = Math.round(rw);
    const h = Math.round(rh);
    const rad = Math.max(0, Math.min(r, Math.floor(Math.min(w, h) / 2)));
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        let inside = true;
        if (rad > 0) {
          const cx = px < rad ? rad - px - 0.5 : px >= w - rad ? px - (w - rad) + 0.5 : 0;
          const cy = py < rad ? rad - py - 0.5 : py >= h - rad ? py - (h - rad) + 0.5 : 0;
          if (cx > 0 && cy > 0 && cx * cx + cy * cy > rad * rad) inside = false;
        }
        if (!inside) continue;
        let c = color;
        if (hiColor && (py === 0 || (px === 0 && py < h - 2))) c = hiColor;
        else if (shadeColor && (py === h - 1 || px === w - 1)) c = shadeColor;
        this.set(x0 + px, y0 + py, c);
      }
    }
  }

  public ellipse(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    color: string,
    shadeColor?: string,
    hiColor?: string,
    _ditherShade?: boolean
  ) {
    const x0 = Math.floor(cx - rx);
    const x1 = Math.ceil(cx + rx);
    const y0 = Math.floor(cy - ry);
    const y1 = Math.ceil(cy + ry);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / (rx || 1);
        const dy = (y - cy) / (ry || 1);
        const d = dx * dx + dy * dy;
        if (d <= 1.0) {
          let c = color;
          if (hiColor && dx + dy < -0.35) {
            c = hiColor;
          } else if (shadeColor && dx + dy > 0.35) {
            c = shadeColor;
          }
          this.set(x, y, c);
        }
      }
    }
  }

  public ellipseAng(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    angle: number,
    color: string,
    shadeColor?: string,
    hiColor?: string
  ) {
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    const bound = Math.ceil(Math.max(rx, ry)) + 1;
    for (let y = Math.floor(cy - bound); y <= Math.ceil(cy + bound); y++) {
      for (let x = Math.floor(cx - bound); x <= Math.ceil(cx + bound); x++) {
        const lx = x - cx;
        const ly = y - cy;
        const rxCoord = (lx * cos - ly * sin) / (rx || 1);
        const ryCoord = (lx * sin + ly * cos) / (ry || 1);
        if (rxCoord * rxCoord + ryCoord * ryCoord <= 1.0) {
          let c = color;
          const grad = (lx / (bound || 1)) + (ly / (bound || 1));
          if (hiColor && grad < -0.25) c = hiColor;
          else if (shadeColor && grad > 0.25) c = shadeColor;
          this.set(x, y, c);
        }
      }
    }
  }

  public bandedEllipseAng(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    angle: number,
    color: string,
    shadeColor: string,
    hiColor: string,
    bandColor: string,
    bandShade: string,
    bandStarts: number[],
    bandWidth: number
  ) {
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    const bound = Math.ceil(Math.max(rx, ry)) + 1;
    for (let y = Math.floor(cy - bound); y <= Math.ceil(cy + bound); y++) {
      for (let x = Math.floor(cx - bound); x <= Math.ceil(cx + bound); x++) {
        const lx = x - cx;
        const ly = y - cy;
        const rxCoord = (lx * cos - ly * sin) / (rx || 1);
        const ryCoord = (lx * sin + ly * cos) / (ry || 1);
        if (rxCoord * rxCoord + ryCoord * ryCoord <= 1.0) {
          const isBand = bandStarts.some((s) => x >= s && x < s + bandWidth);
          const grad = lx / (bound || 1) + ly / (bound || 1);
          let c = isBand ? bandColor : color;
          if (!isBand && grad < -0.25) c = hiColor;
          else if (grad > 0.25) c = isBand ? bandShade : shadeColor;
          this.set(x, y, c);
        }
      }
    }
  }

  public poly(pts: Array<[number, number]>, color: string, shadeColor?: string, hiColor?: string) {
    if (pts.length < 3) return;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [px, py] of pts) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const x0 = Math.floor(minX);
    const x1 = Math.ceil(maxX);
    const y0 = Math.floor(minY);
    const y1 = Math.ceil(maxY);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const hw = Math.max(1, (maxX - minX) * 0.5);
    const hh = Math.max(1, (maxY - minY) * 0.5);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        let inside = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const xi = pts[i][0];
          const yi = pts[i][1];
          const xj = pts[j][0];
          const yj = pts[j][1];
          const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 0.0001) + xi;
          if (intersect) inside = !inside;
        }
        if (inside) {
          let c = color;
          const grad = (x - cx) / hw + (y - cy) / hh;
          if (hiColor && grad < -0.35) c = hiColor;
          else if (shadeColor && grad > 0.35) c = shadeColor;
          this.set(x, y, c);
        }
      }
    }
  }

  public line(x0: number, y0: number, x1: number, y1: number, color: string) {
    let ix0 = Math.round(x0);
    let iy0 = Math.round(y0);
    const ix1 = Math.round(x1);
    const iy1 = Math.round(y1);
    const dx = Math.abs(ix1 - ix0);
    const dy = Math.abs(iy1 - iy0);
    const sx = ix0 < ix1 ? 1 : -1;
    const sy = iy0 < iy1 ? 1 : -1;
    let err = dx - dy;
    while (true) {
      this.set(ix0, iy0, color);
      if (ix0 === ix1 && iy0 === iy1) break;
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        ix0 += sx;
      }
      if (e2 < dx) {
        err += dx;
        iy0 += sy;
      }
    }
  }

  public thickLine(x0: number, y0: number, x1: number, y1: number, color: string) {
    this.line(x0, y0, x1, y1, color);
    this.line(x0, y0 + 1, x1, y1 + 1, color);
    this.line(x0 + 1, y0, x1 + 1, y1, color);
  }

  public applyOutline(outlineColor = '#181410') {
    const copy = [...this.grid];
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        if (copy[y * this.w + x] !== null) continue;
        const hasNeighbor =
          (x > 0 && copy[y * this.w + (x - 1)] !== null) ||
          (x < this.w - 1 && copy[y * this.w + (x + 1)] !== null) ||
          (y > 0 && copy[(y - 1) * this.w + x] !== null) ||
          (y < this.h - 1 && copy[(y + 1) * this.w + x] !== null);
        if (hasNeighbor) {
          this.grid[y * this.w + x] = outlineColor;
        }
      }
    }
  }

  public bake(): HTMLCanvasElement {
    const g2 = scale2xGrid(this.grid, this.w, this.h);
    const g4 = scale2xGrid(g2, this.w * 2, this.h * 2);
    const w4 = this.w * 4;
    const h4 = this.h * 4;

    const hiCanvas = document.createElement('canvas');
    hiCanvas.width = w4;
    hiCanvas.height = h4;
    const hctx = hiCanvas.getContext('2d')!;
    hctx.imageSmoothingEnabled = false;
    for (let y = 0; y < h4; y++) {
      for (let x = 0; x < w4; x++) {
        const c = g4[y * w4 + x];
        if (c) {
          hctx.fillStyle = c;
          hctx.fillRect(x, y, 1, 1);
        }
      }
    }

    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = 'high';
    this.ctx.drawImage(hiCanvas, 0, 0, this.canvas.width, this.canvas.height);
    return this.canvas;
  }
}

interface TeamPalette {
  flag: string;
  flagHi: string;
  trim: string;
  trimDark: string;
}

function getTeamPalette(owner: PlayerSlot): TeamPalette {
  if (owner === 0) {
    return { flag: '#3b82f6', flagHi: '#93c5fd', trim: '#2563eb', trimDark: '#1e3a8a' };
  }
  if (owner === 1) {
    return { flag: '#ef4444', flagHi: '#fca5a5', trim: '#dc2626', trimDark: '#7f1d1d' };
  }
  if (owner === 2) {
    return { flag: '#a855f7', flagHi: '#d8b4fe', trim: '#9333ea', trimDark: '#581c87' };
  }
  return { flag: '#f59e0b', flagHi: '#fde68a', trim: '#d97706', trimDark: '#78350f' };
}

/**
 * Renders a hand-crafted ASCII pixel-art matrix with optional walk/wing animation.
 * - 'f' = front/left step paw/foot (shifts +1/-1 on walk frames)
 * - 'F' = back/right step paw/foot (shifts -1/+1 on walk frames)
 * - 'w'/'W'/'v' = wing pixels (shift vertically on flap frames for flyers)
 * - 'T'/'U'/'V' = team color / highlight / shadow
 */
function renderUnitMatrix(
  rows: string[],
  palette: Record<string, string>,
  team: TeamPalette,
  frame: number,
  isFlyer = false,
  outlineColor = '#181410'
): SpriteCacheEntry {
  const h = rows.length + 4;
  const w = Math.max(...rows.map((r) => r.length)) + 4;
  const p = new PixBuf(w, h);
  const fullPal: Record<string, string> = {
    T: team.flag,
    U: team.flagHi,
    V: team.trimDark,
    ...palette,
  };
  const wave = frame > 0 ? Math.sin(((frame - 1) / 8) * Math.PI * 2) : 0;
  const flapDy = isFlyer ? Math.round(wave * 1.4) : 0;
  const stepA = !isFlyer ? Math.round(wave * 1.1) : 0;
  const stepB = !isFlyer ? -stepA : 0;

  for (let y = 0; y < rows.length; y++) {
    const row = rows[y];
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch === '.' || ch === ' ') continue;
      const col = fullPal[ch];
      if (!col) continue;
      let dx = 0;
      let dy = 0;
      if (isFlyer && (ch === 'w' || ch === 'W' || ch === 'v')) {
        dy = flapDy;
      } else if (!isFlyer) {
        if (ch === 'f') dx = stepA;
        else if (ch === 'F') dx = stepB;
      }
      p.set(x + 2 + dx, y + 2 + dy, col);
    }
  }
  p.applyOutline(outlineColor);
  return { canvas: p.bake(), w: p.w, h: p.h };
}

// Helper to draw a jointed arthropod leg (coxa -> femur -> tibia -> tarsus)
function drawJointedLeg(
  p: PixBuf,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  femurCol: string,
  tibiaCol: string,
  thickFemur = false
) {
  if (thickFemur) {
    p.thickLine(x0, y0, x1, y1, femurCol);
  } else {
    p.line(x0, y0, x1, y1, femurCol);
  }
  p.line(x1, y1, x2, y2, tibiaCol);
  p.set(x2, y2, '#1c1917');
}

// Helper to draw a realistic translucent veined insect wing
function drawVeinedWing(
  p: PixBuf,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  angle: number,
  membrane: string,
  edgeHi: string,
  veinCol: string,
  darkStigma = false
) {
  p.ellipseAng(cx, cy, rx, ry, angle, membrane, veinCol, edgeHi);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  // Central longitudinal wing vein & branching radial veins
  p.line(cx - c * (rx * 0.78), cy - s * (rx * 0.78), cx + c * (rx * 0.8), cy + s * (rx * 0.8), veinCol);
  p.line(cx - c * (rx * 0.2), cy - s * (rx * 0.2), cx + c * (rx * 0.45) - s * (ry * 0.55), cy + s * (rx * 0.45) + c * (ry * 0.55), veinCol);
  p.line(cx + c * (rx * 0.1), cy + s * (rx * 0.1), cx + c * (rx * 0.55) + s * (ry * 0.5), cy + s * (rx * 0.55) - c * (ry * 0.5), veinCol);
  if (darkStigma) {
    const sx = Math.round(cx - c * (rx * 0.58));
    const sy = Math.round(cy - s * (rx * 0.58) - 1);
    p.rect(sx, sy, 3, 2, '#334155');
  }
}

// Shoulder-anchored rapid motion-blur wing (stays pinned to thorax root for smooth ultra-fast buzz)
function drawBuzzingWing(
  p: PixBuf,
  rootX: number,
  rootY: number,
  length: number,
  width: number,
  baseAngle: number,
  wave: number,
  membrane: string,
  veinCol: string,
  darkStigma = false,
  sweepAmplitude = 0.22
) {
  const rx = length * 0.5;
  const drawAtAngle = (ang: number, memCol: string, edgeCol: string, drawVeins: boolean) => {
    const wx = rootX + Math.cos(ang) * rx;
    const wy = rootY + Math.sin(ang) * rx;
    if (drawVeins) {
      drawVeinedWing(p, wx, wy, rx, width, ang, memCol, edgeCol, veinCol, darkStigma);
    } else {
      p.ellipseAng(wx, wy, rx, width * 1.08, ang, memCol);
    }
  };
  // Soft swept humming blur envelope (after-images across high/low stroke extremes)
  drawAtAngle(baseAngle - sweepAmplitude, 'rgba(241, 245, 249, 0.26)', 'rgba(255,255,255,0.35)', false);
  drawAtAngle(baseAngle + sweepAmplitude, 'rgba(226, 232, 240, 0.24)', 'rgba(255,255,255,0.3)', false);
  // Rapidly fluttering crisp wing membrane anchored cleanly at rootX, rootY
  const flutterAng = baseAngle + wave * (sweepAmplitude * 0.62);
  drawAtAngle(flutterAng, membrane, '#ffffff', true);
}

// Authentic Monarch Butterfly wing painter (shape, black border, radial veins, apical & border white spots, vibrant orange cells)
function drawMonarchWing(
  p: PixBuf,
  rootX: number,
  rootY: number,
  angle: number,
  length: number,
  width: number,
  kind: 'fore' | 'hind',
  leadSign: number
) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const bound = Math.ceil(Math.max(length, width) * 1.15) + 2;
  const xMin = Math.floor(rootX - bound);
  const xMax = Math.ceil(rootX + bound);
  const yMin = Math.floor(rootY - bound);
  const yMax = Math.ceil(rootY + bound);

  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const dx = x - rootX;
      const dy = y - rootY;
      // Local u along span [0..length], v across wing [-width..+width] oriented toward leading edge
      const uRaw = dx * cos + dy * sin;
      const vRaw = (-dx * sin + dy * cos) * leadSign;
      if (uRaw < -0.5 || uRaw > length + 0.5) continue;
      const nu = Math.max(0, Math.min(1, uRaw / length));

      let vLead: number;
      let vTrail: number;
      let uMax = 1.0;
      if (kind === 'fore') {
        vLead = width * (0.14 + 0.64 * Math.sin(Math.pow(nu, 0.7) * Math.PI * 0.74));
        vTrail = -width * (0.09 + 0.34 * Math.sin(Math.pow(nu, 0.9) * Math.PI * 0.96));
        uMax = 1.0 - 0.018 * Math.sin(nu * Math.PI);
      } else {
        vLead = width * (0.16 + 0.48 * Math.sin(nu * Math.PI * 0.92));
        vTrail = -width * (0.16 + 0.64 * Math.sin(Math.pow(nu, 0.82) * Math.PI * 0.96));
        // Gentle Monarch hindwing scalloped outer margin
        const roughNv = (vRaw - vTrail) / Math.max(0.01, vLead - vTrail);
        uMax = 1.0 - 0.032 * Math.abs(Math.sin(roughNv * Math.PI * 5));
      }

      if (nu > uMax) continue;
      if (vRaw < vTrail || vRaw > vLead) continue;

      const spanV = Math.max(0.01, vLead - vTrail);
      const nv = (vRaw - vTrail) / spanV; // 0 = rear edge, 1 = leading costa edge

      const outerBorder = kind === 'fore' ? 0.82 : 0.77;
      const isApicalBlack = kind === 'fore' && nu > 0.65 && nv > 0.44 + (0.76 - nu) * 0.9;
      const isBorder =
        nu > outerBorder ||
        nv > (kind === 'fore' ? 0.89 : 0.92) ||
        nv < (kind === 'fore' ? 0.08 : 0.09) ||
        nu < 0.06 ||
        isApicalBlack;

      if (isBorder) {
        let col = '#09090b';
        // Double row of crisp white marginal spots along black outer wing frame
        if (nu > outerBorder + 0.03 && nu < 0.97 && nv > 0.07 && nv < 0.93) {
          const spotFreq = kind === 'fore' ? 11.5 : 10.5;
          const phase1 = Math.abs(((nv * spotFreq) % 1) - 0.5);
          const phase2 = Math.abs((((nv + 0.045) * spotFreq) % 1) - 0.5);
          if (nu > 0.89 && phase1 < 0.21) col = '#ffffff';
          else if (nu > outerBorder + 0.035 && nu <= 0.89 && phase2 < 0.19) col = '#f1f5f9';
        } else if (isApicalBlack && nu > 0.68 && nu < 0.84) {
          // Warm cream-white & pale-peach apical spots clustered inside black forewing tip
          const apSpots: Array<[number, number, number]> = [
            [0.73, 0.76, 0.045],
            [0.77, 0.62, 0.042],
            [0.72, 0.58, 0.036],
            [0.81, 0.72, 0.035],
          ];
          for (const [su, sv, sr] of apSpots) {
            if (Math.hypot((nu - su) * 1.15, nv - sv) < sr) {
              col = su > 0.76 ? '#fffbeb' : '#fed7aa';
              break;
            }
          }
        }
        p.set(x, y, col);
        continue;
      }

      // Radiating jet-black Monarch veins dividing the wing into stained-glass orange cells
      const veinCenters =
        kind === 'fore' ? [0.22, 0.38, 0.54, 0.69, 0.82] : [0.22, 0.40, 0.58, 0.76];
      let isVein = false;
      for (const vc of veinCenters) {
        const veinNv = vc + (nu - 0.3) * (kind === 'fore' ? 0.06 : 0.04);
        const veinTol = nu < 0.35 ? 0.045 : 0.036;
        if (Math.abs(nv - veinNv) < veinTol) {
          isVein = true;
          break;
        }
      }
      // Discal cell closing cross-vein on forewing
      if (kind === 'fore' && Math.abs(nu - 0.47) < 0.038 && nv > 0.40 && nv < 0.82) {
        isVein = true;
      }
      if (isVein) {
        p.set(x, y, '#111113');
        continue;
      }

      // Vibrant Monarch orange cells with subtle sunlit amber highlight & deep burnt-orange edge shading
      const cellShade =
        nu > 0.66 || nv < 0.25
          ? '#ea580c'
          : nu < 0.38 && nv > 0.48
          ? '#fb923c'
          : '#f97316';
      p.set(x, y, cellShade);
    }
  }
}

function parseDungScale(pose: string): number {
  if (pose === 'dung_0') return 0;
  if (pose === 'dung_1') return 0.28;
  if (pose === 'dung_2') return 0.48;
  if (pose === 'dung_3') return 0.66;
  if (pose === 'dung_4') return 0.84;
  if (pose === 'dung_5') return 0.95;
  return 1;
}

function parseMantisSlash(pose: string): { dir: number; stage: number } | null {
  if (!pose.startsWith('rslash_') && !pose.startsWith('lslash_')) return null;
  const dir = pose.startsWith('lslash_') ? -1 : 1;
  const stage = Number(pose.split('_')[1] ?? '1');
  return { dir, stage };
}

function parseWorkerPincer(pose: string): number {
  if (pose === 'pinch_0') return 1;
  if (pose === 'pinch_1') return -1;
  return 0;
}

function buildInsectDirectionalSprite(
  defId: string,
  team: TeamPalette,
  frame: number,
  dir: Exclude<SpriteDir, 'E'>,
  pose: string,
  upgMask = 0
): SpriteCacheEntry | null {
  const hasUnitUpg = (upgMask & 1) !== 0;
  const hasRaceUpg = (upgMask & 2) !== 0;
  const saddleCol = hasRaceUpg ? team.flagHi : team.flag;
  const saddleShade = hasRaceUpg ? '#b45309' : team.trimDark;
  const wave = frame > 0 ? Math.sin(((frame - 1) / 8) * Math.PI * 2) : 0;
  const fastWave = frame > 0 ? Math.sin(((frame - 1) / 4) * Math.PI * 2) : 0;
  const stepA = wave * 2.3;
  const stepB = -stepA;
  const flapDy = wave * 1.8;

  // Ground-plane heading: E=0, NE=-45deg, N=-90deg, SE=+45deg, S=+90deg
  const dirAngle =
    dir === 'N' ? -Math.PI / 2 : dir === 'S' ? Math.PI / 2 : dir === 'NE' ? -Math.PI * 0.25 : Math.PI * 0.25;
  const cos = Math.cos(dirAngle);
  const sin = Math.sin(dirAngle);
  const ySquash = 0.94;
  const gx = (f: number, s: number) => cos * f - sin * s;
  const gy = (f: number, s: number) => sin * f + cos * s;
  const proj = (f: number, s: number, u: number): [number, number] => [
    cx + gx(f, s),
    cy + gy(f, s) * ySquash - u * 0.62,
  ];
  const depthOf = (f: number, s: number, u: number, bias = 0) => gy(f, s) * ySquash + u * 0.08 + bias;
  const screenAng = Math.atan2(sin * ySquash, cos);
  const fScreen = Math.hypot(cos, sin * ySquash);
  const projEll = (
    p: PixBuf,
    f: number,
    s: number,
    u: number,
    rf: number,
    rs: number,
    ru: number,
    col: string,
    shade?: string,
    hi?: string
  ) => {
    const [x, y] = proj(f, s, u);
    const rx = Math.max(rf * fScreen, Math.abs(sin) * ru * 0.68);
    const ry = Math.hypot(rs * sin, Math.max(rs * ySquash, ru * 0.68) * cos);
    p.ellipseAng(x, y, rx, ry, screenAng, col, shade, hi);
  };

  // Generous matching canvas dimensions so N/NE/SE/S sprites are never clipped or shrunk
  const isVertical = dir === 'N' || dir === 'S';
  const dim =
    defId === 'i_scorpion'
      ? isVertical
        ? [74, 82]
        : [86, 74]
      : defId === 'i_queen'
      ? isVertical
        ? [82, 92]
        : [92, 82]
      : defId === 'i_mantis'
      ? isVertical
        ? [68, 86]
        : [82, 76]
      : defId === 'i_dragonfly'
      ? isVertical
        ? [78, 82]
        : [82, 74]
      : defId === 'i_tarantula'
      ? isVertical
        ? [72, 76]
        : [80, 70]
      : defId === 'i_beetle'
      ? isVertical
        ? [60, 78]
        : [78, 66]
      : defId === 'i_wasp'
      ? isVertical
        ? [58, 68]
        : [68, 58]
      : defId === 'i_butterfly'
      ? isVertical
        ? [80, 84]
        : [84, 78]
      : defId === 'i_caterpillar'
      ? isVertical
        ? [68, 76]
        : [76, 68]
      : isVertical
      ? [48, 64]
      : [62, 54];

  const p = new PixBuf(dim[0], dim[1]);
  const cx = p.w * 0.5;
  const cy =
    defId === 'i_scorpion'
      ? dir === 'S'
        ? p.h * 0.5 + 8
        : dir === 'N'
        ? p.h * 0.5 + 2
        : p.h * 0.5 + 4
      : p.h * 0.5 + (defId === 'i_mantis' || defId === 'i_queen' ? 5 : 2);

  type DrawCmd = { depth: number; draw: () => void };
  const cmds: DrawCmd[] = [];
  const push = (depth: number, draw: () => void) => cmds.push({ depth, draw });

  const addLeg = (
    f0: number,
    s0: number,
    u0: number,
    f1: number,
    s1: number,
    u1: number,
    f2: number,
    s2: number,
    u2: number,
    femurCol: string,
    tibiaCol: string,
    thick = false,
    kneeSpot?: string
  ) => {
    const d = depthOf((f0 + f2) * 0.5, s1, (u0 + u1) * 0.5);
    push(d, () => {
      const [x0, y0] = proj(f0, s0, u0);
      const [x1, y1] = proj(f1, s1, u1);
      const [x2, y2] = proj(f2, s2, u2);
      drawJointedLeg(p, x0, y0, x1, y1, x2, y2, femurCol, tibiaCol, thick);
      if (kneeSpot) p.rect(x1 - 1, y1 - 1, 2, 2, kneeSpot);
    });
  };

  const outlineCol =
    defId === 'i_swarmer'
      ? '#240606'
      : defId === 'i_worker'
      ? '#201005'
      : defId === 'i_mantis'
      ? '#0b2210'
      : defId === 'i_dragonfly'
      ? '#082026'
      : defId === 'i_scorpion'
      ? '#12100e'
      : defId === 'i_tarantula'
      ? '#16110e'
      : defId === 'i_beetle'
      ? '#0d1017'
      : defId === 'i_queen'
      ? '#181205'
      : defId === 'i_termite'
      ? '#261808'
      : defId === 'i_caterpillar'
      ? '#09090b'
      : defId === 'i_butterfly'
      ? '#1c1208'
      : '#1a1406';

  if (defId === 'i_worker' || defId === 'i_swarmer') {
    const isSoldier = defId === 'i_swarmer';
    const main = isSoldier ? (hasUnitUpg ? '#991b1b' : '#dc2626') : '#b45309';
    const gasterMain = isSoldier ? (hasUnitUpg ? '#7f1d1d' : '#b91c1c') : '#b45309';
    const dark = isSoldier ? (hasUnitUpg ? '#2d0606' : '#450a0a') : '#5c2808';
    const mid = isSoldier ? (hasUnitUpg ? '#5f1212' : '#7f1d1d') : '#78350f';
    const hi = isSoldier ? (hasUnitUpg ? '#f87171' : '#fca5a5') : '#fbbf24';

    // 6 jointed legs with alternating tripod gait
    for (let l = 0; l < 3; l++) {
      const fBase = -2 + l * 4.5;
      const offL = l % 2 === 0 ? stepA : stepB;
      const offR = l % 2 === 0 ? stepB : stepA;
      const sKnee = 9.5;
      const sFoot = 14.2;
      const fReach = (l - 1) * 5.2;
      addLeg(fBase, -3.2, 6, fBase + fReach * 0.5, -sKnee, 9, fBase + fReach + offL, -sFoot, 0, mid, dark, true);
      addLeg(fBase, 3.2, 6, fBase + fReach * 0.5, sKnee, 9, fBase + fReach + offR, sFoot, 0, mid, dark, true);
    }

    // Gaster (rear plump abdomen matching E size)
    push(depthOf(-13.5, 0, 7), () => {
      projEll(p, -13.5, 0, 7, 9.8, 6.6, 6.6, gasterMain, dark, hi);
      const [b0x, b0y] = proj(-15.5, -5.0, 9.2);
      const [b1x, b1y] = proj(-15.5, 5.0, 9.2);
      p.line(b0x, b0y, b1x, b1y, mid);
      const [c0x, c0y] = proj(-10.5, -5.2, 9.2);
      const [c1x, c1y] = proj(-10.5, 5.2, 9.2);
      p.line(c0x, c0y, c1x, c1y, mid);
      const [hix, hiy] = proj(-14.5, -1.6, 11.8);
      p.ellipse(hix, hiy, 2.4, 1.4, isSoldier ? '#fca5a5' : '#fde68a');
    });

    // 2-node petiole waist + arched thorax with team saddle
    push(depthOf(-3.5, 0, 6.5), () => {
      const [p1x, p1y] = proj(-4.5, 0, 6.5);
      const [p2x, p2y] = proj(-1.8, 0, 6.5);
      p.ellipse(p1x, p1y, 2.2, 1.8, mid, dark);
      p.ellipse(p2x, p2y, 2.0, 1.6, main, dark);
    });

    push(depthOf(3.5, 0, 8), () => {
      projEll(p, 3.5, 0, 8, 5.8, 4.1, 4.0, main, dark, hi);
      projEll(p, 3.5, 0, 10.6, 3.8, 2.8, 2.5, saddleCol, saddleShade, team.flagHi);
    });

    // Head + compound eyes + crescent mandibles + elbowed antennae
    const workerPinch = isSoldier ? 0 : parseWorkerPincer(pose);
    push(depthOf(13, 0, 7.5), () => {
      projEll(p, 13, 0, 7.5, isSoldier ? 6.5 : 5.2, isSoldier ? 6.0 : 4.5, isSoldier ? 5.6 : 4.2, main, dark, hi);
      for (const side of [-1, 1]) {
        const [ex, ey] = proj(14, side * (isSoldier ? 3.8 : 2.7), 9.2);
        p.ellipse(ex, ey, 1.7, 1.7, '#18181b');
        p.set(ex - 0.5, ey - 0.5, '#ffffff');
        const mReach = isSoldier ? 20.6 : workerPinch === 1 ? 20.8 : workerPinch === -1 ? 21.2 : 19.6;
        const mMidS = isSoldier ? 2.5 : workerPinch === 1 ? 4.4 : workerPinch === -1 ? 1.8 : 2.8;
        const mTipF = isSoldier ? 22.0 : workerPinch === 1 ? 22.2 : workerPinch === -1 ? 22.4 : 20.8;
        const mTipS = isSoldier ? 0.7 : workerPinch === 1 ? 3.0 : workerPinch === -1 ? 0.2 : 0.7;
        const [mx0, my0] = proj(17.2, side * 2.2, 6.2);
        const [mx1, my1] = proj(mReach, side * mMidS, 5.3);
        const [mx2, my2] = proj(mTipF, side * mTipS, 5.1);
        p.thickLine(mx0, my0, mx1, my1, isSoldier ? '#fef08a' : '#fde68a');
        p.line(mx1, my1, mx2, my2, isSoldier ? '#ffffff' : workerPinch === -1 ? '#fef9c3' : '#eab308');
        const [ax0, ay0] = proj(15, side * 2.3, 10.5);
        const [ax1, ay1] = proj(18.5, side * 5.6, 15.0);
        const [ax2, ay2] = proj(23.0, side * 4.5, 11.5);
        p.line(ax0, ay0, ax1, ay1, dark);
        p.line(ax1, ay1, ax2, ay2, mid);
      }
    });
  } else if (defId === 'i_termite') {
    // Nasute Termite: smaller than Soldier Ant, pale cream abdomen, amber glue-nozzle snout head
    for (let l = 0; l < 3; l++) {
      const fBase = -1.5 + l * 3.6;
      const offL = l % 2 === 0 ? stepA * 0.85 : stepB * 0.85;
      const offR = l % 2 === 0 ? stepB * 0.85 : stepA * 0.85;
      const fReach = (l - 1) * 4.2;
      addLeg(fBase, -2.5, 5, fBase + fReach * 0.45, -7.8, 7.5, fBase + fReach + offL, -11.6, 0, '#b45309', '#78350f', false);
      addLeg(fBase, 2.5, 5, fBase + fReach * 0.45, 7.8, 7.5, fBase + fReach + offR, 11.6, 0, '#b45309', '#78350f', false);
    }

    push(depthOf(-10.5, 0, 6), () => {
      projEll(p, -10.5, 0, 6, 8.0, 5.4, 5.2, '#fef3c7', '#d6b888', '#ffffff');
      const [b0x, b0y] = proj(-12.5, -4.0, 8);
      const [b1x, b1y] = proj(-12.5, 4.0, 8);
      p.line(b0x, b0y, b1x, b1y, '#c29b61');
      const [c0x, c0y] = proj(-7.8, -4.2, 8);
      const [c1x, c1y] = proj(-7.8, 4.2, 8);
      p.line(c0x, c0y, c1x, c1y, '#c29b61');
    });

    push(depthOf(1.5, 0, 6.8), () => {
      projEll(p, 1.5, 0, 6.8, 5.2, 3.6, 3.5, hasUnitUpg ? '#b45309' : '#d97706', '#78350f', '#fde68a');
      projEll(p, 1.5, 0, 9.0, 3.2, 2.4, 2.2, saddleCol, saddleShade, team.flagHi);
    });

    push(depthOf(10.5, 0, 7), () => {
      projEll(p, 9.8, 0, 7, 4.8, 4.2, 4.0, hasUnitUpg ? '#78350f' : '#92400e', '#451a03', '#f59e0b');
      // Tapered bulbous nasute glue-horn pointing forward
      const [n0x, n0y] = proj(12.2, 0, 6.8);
      const [n1x, n1y] = proj(hasUnitUpg ? 20.6 : 19.2, 0, 6.2);
      p.thickLine(n0x, n0y, n1x, n1y, hasUnitUpg ? '#92400e' : '#b45309');
      p.ellipse(n1x, n1y, 1.8, 1.8, hasUnitUpg ? '#a3e635' : '#fef08a', hasUnitUpg ? '#4d7c0f' : '#b45309');
      for (const side of [-1, 1]) {
        const [ex, ey] = proj(10.5, side * 3.0, 8.6);
        p.ellipse(ex, ey, 1.4, 1.4, '#18181b');
        const [ax0, ay0] = proj(12, side * 1.8, 9.2);
        const [ax1, ay1] = proj(16.5, side * 4.4, 12.2);
        p.line(ax0, ay0, ax1, ay1, '#78350f');
      }
    });
  } else if (defId === 'i_caterpillar') {
    // Authentic Monarch caterpillar: bold alternating black, cream-white & vivid yellow transverse bands + front & rear black tentacles
    const segs = 7;
    const bandCycle = [
      { main: '#f8fafc', edge: '#94a3b8', hi: '#ffffff', stripe: '#18181b' },
      { main: '#facc15', edge: '#ca8a04', hi: '#fef08a', stripe: '#18181b' },
      { main: '#18181b', edge: '#09090b', hi: '#52525b', stripe: '#f8fafc' },
    ];
    // Rear pair of shorter black tentacles on tail segment
    push(depthOf(-21, 0, 10), () => {
      for (const side of [-1, 1]) {
        const [rx0, ry0] = proj(-18.5, side * 3.0, 8.2);
        const [rx1, ry1] = proj(-22.2, side * 4.4, 11.4);
        const [rx2, ry2] = proj(-25.0, side * 5.2, 13.5);
        p.thickLine(rx0, ry0, rx1, ry1, '#18181b');
        p.line(rx1, ry1, rx2, ry2, '#09090b');
      }
    });
    for (let i = 0; i < segs; i++) {
      const t = i / (segs - 1);
      const f = -18 + i * 5.6;
      const sway = Math.sin(wave * 2 + i * 0.9) * 1.0;
      const arch = Math.sin(t * Math.PI) * 1.4 + (frame > 0 ? Math.max(0, Math.sin(wave * 2 + i)) * 1.2 : 0);
      const rad = 5.4 + Math.sin(t * Math.PI) * 2.5;
      const band = bandCycle[i % 3];
      push(depthOf(f, sway, 5.4 + arch), () => {
        // Tiny stubby black prolegs tucked tightly under the belly
        for (const side of [-1, 1]) {
          const [lx0, ly0] = proj(f, sway + side * (rad * 0.42), 1.6);
          const [lx1, ly1] = proj(f, sway + side * (rad * 0.56), 0);
          p.thickLine(lx0, ly0, lx1, ly1, i >= 5 ? '#18181b' : '#27272a');
        }
        projEll(p, f, sway, 5.4 + arch, 4.1, rad, rad * 0.96, band.main, band.edge, band.hi);
        // Sharp contrasting Monarch stripe band across the dorsal ridge
        const [st0x, st0y] = proj(f - 1.2, sway - rad * 0.72, 5.6 + arch + rad * 0.45);
        const [st1x, st1y] = proj(f - 1.2, sway + rad * 0.72, 5.6 + arch + rad * 0.45);
        p.thickLine(st0x, st0y, st1x, st1y, band.stripe);
        if (i === 5) {
          // Subtle team identification collar right behind the head capsule
          projEll(p, f + 0.8, sway, 5.8 + arch + rad * 0.42, 2.2, 3.0, 2.0, team.flag, team.trimDark, team.flagHi);
        }
      });
    }
    // Black & yellow striped Monarch head capsule + long forward-curving black front tentacles
    push(depthOf(20, 0, 5.8), () => {
      projEll(p, 19.2, 0, 5.8, 4.4, 4.8, 4.5, '#facc15', '#18181b', '#fef08a');
      const [hb0x, hb0y] = proj(19.6, -4.0, 6.8);
      const [hb1x, hb1y] = proj(19.6, 4.0, 6.8);
      p.thickLine(hb0x, hb0y, hb1x, hb1y, '#18181b');
      for (const side of [-1, 1]) {
        const [ex, ey] = proj(20.8, side * 2.8, 6.8);
        p.ellipse(ex, ey, 1.5, 1.5, '#09090b');
        p.set(ex - 0.3, ey - 0.3, '#ffffff');
        // Prominent sweeping black anterior tentacles
        const [tx0, ty0] = proj(16.8, side * 2.8, 9.0);
        const [tx1, ty1] = proj(21.2, side * 4.4, 13.8);
        const [tx2, ty2] = proj(25.2, side * 5.6, 17.0);
        p.thickLine(tx0, ty0, tx1, ty1, '#18181b');
        p.line(tx1, ty1, tx2, ty2, '#09090b');
      }
      const [spx, spy] = proj(23.5, 0, 4.2);
      p.ellipse(spx, spy, 1.8, 1.8, '#f8fafc', '#94a3b8');
    });
  } else if (defId === 'i_butterfly') {
    // Authentic Monarch Butterfly: burnt-orange stained-glass wing cells, black veins, black borders & wingtips with white spots
    const wingBeat = Math.sin(wave * 2.2) * 3.8;
    const flapScale = 1.0 - Math.max(0, wingBeat) * 0.035;
    push(depthOf(-6, 0, 9), () => {
      // Slender jet-black segmented abdomen dotted with crisp white Monarch flank spots
      for (let seg = 0; seg < 5; seg++) {
        const sf = -13 + seg * 3.0;
        const rad = 2.0 - seg * 0.14;
        projEll(p, sf, 0, 8.8, 2.4, rad, rad, '#18181b', '#09090b', '#52525b');
        if (seg % 2 === 1) {
          const [sxL, syL] = proj(sf, -1.9, 9.2);
          const [sxR, syR] = proj(sf, 1.9, 9.2);
          p.set(sxL, syL, '#f8fafc');
          p.set(sxR, syR, '#f8fafc');
        }
      }
      projEll(p, 3.0, 0, 10.2, 4.8, 3.2, 3.0, '#111113', '#09090b', '#52525b');
      // Subtle team collar accent at thorax shoulders
      projEll(p, 4.6, 0, 12.1, 2.6, 1.7, 1.5, team.flag, team.trimDark, team.flagHi);
    });
    for (const side of [-1, 1]) {
      push(depthOf(1, side * 12, 14 + wingBeat, 2), () => {
        const baseWingAng = Math.atan2(sin * ySquash, cos) + side * (Math.PI * 0.56 - wingBeat * 0.038);
        // Rounded scalloped Monarch hindwing tucked slightly behind forewing
        const [hwRootX, hwRootY] = proj(-1.5, side * 2.6, 10.5 + wingBeat * 0.35);
        drawMonarchWing(
          p,
          hwRootX,
          hwRootY,
          baseWingAng + side * 0.34,
          20.5 * flapScale,
          12.2 * flapScale,
          'hind',
          -side
        );
        // Broad rounded-triangular Monarch forewing sweeping forward with black apical tip & white spots
        const [fwRootX, fwRootY] = proj(3.2, side * 2.8, 11.4 + wingBeat * 0.42);
        drawMonarchWing(
          p,
          fwRootX,
          fwRootY,
          baseWingAng - side * 0.14,
          26.5 * flapScale,
          14.5 * flapScale,
          'fore',
          -side
        );
      });
    }
    push(depthOf(11.0, 0, 10.5), () => {
      projEll(p, 11.0, 0, 10.5, 3.2, 3.2, 3.0, '#111113', '#09090b', '#52525b');
      for (const side of [-1, 1]) {
        const [ex, ey] = proj(12.0, side * 2.1, 11.4);
        p.set(ex, ey, '#f8fafc');
        const [ax0, ay0] = proj(12.5, side * 1.4, 12.6);
        const [ax1, ay1] = proj(16.2, side * 3.0, 15.8);
        const [ax2, ay2] = proj(19.8, side * 4.8, 17.4);
        p.line(ax0, ay0, ax1, ay1, '#111113');
        p.line(ax1, ay1, ax2, ay2, '#18181b');
        p.ellipse(ax2, ay2, 1.3, 1.3, '#09090b', '#09090b', '#71717a');
      }
    });
  } else if (defId === 'i_wasp') {
    // Kamikaze Wasp matching E proportions (62x42)
    for (const side of [-1, 1]) {
      for (let l = 0; l < 3; l++) {
        const fb = (l - 1) * 3.4;
        addLeg(fb, side * 3.2, 5, fb - 2.2, side * 7.0, 2, fb - 5.2, side * 9.2, -1, '#a16207', '#27272a');
      }
    }

    push(depthOf(-13, 0, 7), () => {
      const [sx0, sy0] = proj(-24, 0, 6.5);
      const [sx1, sy1] = proj(-18, 0, 7);
      p.thickLine(sx0, sy0, sx1, sy1, hasUnitUpg ? '#a3e635' : '#fef9c3');
      if (hasUnitUpg) p.set(sx0, sy0, '#bef264');
      for (let seg = 0; seg < 6; seg++) {
        const sf = -17 + seg * 2.8;
        const rad = 3.0 + Math.sin(((seg + 0.7) / 6) * Math.PI) * 3.9;
        const isDark = seg % 2 === 1;
        projEll(
          p,
          sf,
          0,
          7.5,
          2.8,
          rad,
          rad,
          isDark ? '#18181b' : hasUnitUpg ? '#eab308' : '#facc15',
          isDark ? '#09090b' : hasUnitUpg ? '#854d0e' : '#a16207',
          isDark ? '#3f3f46' : '#fef08a'
        );
      }
    });

    push(depthOf(4, 0, 8.5), () => {
      const [w0x, w0y] = proj(-1.5, 0, 8);
      const [w1x, w1y] = proj(1.5, 0, 8);
      p.line(w0x, w0y, w1x, w1y, '#27272a');
      projEll(p, 4.5, 0, 8.5, 5.8, 5.2, 5.0, '#27272a', '#09090b', '#52525b');
      projEll(p, 4.5, 0, 11.4, 3.8, 3.2, 2.8, saddleCol, saddleShade, team.flagHi);
    });

    for (const side of [-1, 1]) {
      push(depthOf(2, side * 5, 13, 2), () => {
        const [rHx, rHy] = proj(2.0, side * 2.8, 10.2);
        const [rFx, rFy] = proj(5.0, side * 3.2, 11.2);
        const wBase = Math.atan2(sin * ySquash, cos) + side * Math.PI * 0.72;
        drawBuzzingWing(p, rHx, rHy, 19.5, 3.3, wBase + side * 0.14, fastWave, 'rgba(226, 232, 240, 0.64)', '#64748b', false, 0.24);
        drawBuzzingWing(p, rFx, rFy, 23.5, 3.8, wBase - side * 0.04, fastWave, 'rgba(241, 245, 249, 0.76)', '#94a3b8', false, 0.28);
      });
    }

    push(depthOf(14, 0, 9), () => {
      projEll(p, 14, 0, 9, 5.0, 5.0, 4.8, '#facc15', '#b45309', '#fef08a');
      for (const side of [-1, 1]) {
        const [ex, ey] = proj(15, side * 3.3, 10);
        p.ellipse(ex, ey, 1.9, 2.3, '#18181b', '#09090b', '#52525b');
        p.set(ex - 0.5, ey - 0.6, '#ffffff');
        const [ax0, ay0] = proj(16.5, side * 1.8, 12.5);
        const [ax1, ay1] = proj(21.0, side * 4.5, 16.0);
        p.line(ax0, ay0, ax1, ay1, '#18181b');
      }
    });
  } else if (defId === 'i_queen') {
    // Queen Bee: full E proportions (84x54!) — massive regal abdomen, plush thorax, 18px wings & ruby crown!
    for (const side of [-1, 1]) {
      for (let l = 0; l < 3; l++) {
        const fb = (l - 1) * 4.8;
        addLeg(fb, side * 4.5, 6, fb - 2.5, side * 10, 2, fb - 6, side * 13, -1, '#a16207', '#292524', true);
      }
    }

    // Needle stinger + long regal 6-band honey-gold & obsidian abdomen
    push(depthOf(-17, 0, 8.5), () => {
      const [sx0, sy0] = proj(-34, 0, 8);
      const [sx1, sy1] = proj(-27, 0, 8.5);
      p.thickLine(sx0, sy0, sx1, sy1, '#fef9c3');
      for (let seg = 0; seg < 6; seg++) {
        const sf = -27.5 + seg * 4.2;
        const rad = 4.6 + Math.sin(((seg + 0.7) / 6) * Math.PI) * 5.6;
        const isDark = seg % 2 === 1;
        projEll(
          p,
          sf,
          0,
          9.0,
          4.2,
          rad,
          rad * 0.96,
          isDark ? '#1c1917' : '#facc15',
          isDark ? '#09090b' : '#a16207',
          isDark ? '#3f3f46' : '#fef08a'
        );
      }
    });

    // Plush golden thorax + royal team mantle
    push(depthOf(5, 0, 10), () => {
      projEll(p, 5, 0, 10, 8.4, 7.8, 7.6, '#d97706', '#78350f', '#fde047');
      projEll(p, 5, 0, 13.5, 5.4, 5.0, 4.4, team.flag, team.trimDark, team.flagHi);
    });

    // 4 huge shimmering honey-tinted wings
    for (const side of [-1, 1]) {
      push(depthOf(-4, side * 15, 14 + flapDy, 2), () => {
        const [hwx, hwy] = proj(-9, side * 12.5, 13 + flapDy * 0.8);
        const [fwx, fwy] = proj(-4, side * 16.0, 16.5 + flapDy);
        const wAng = Math.atan2(sin * ySquash, cos) + side * (Math.PI * 0.72 - flapDy * 0.04);
        drawVeinedWing(p, hwx, hwy, 14.5, 4.6, wAng + side * 0.14, 'rgba(254, 249, 195, 0.72)', '#ffffff', '#94a3b8');
        drawVeinedWing(p, fwx, fwy, 18.0, 5.4, wAng, 'rgba(241, 245, 249, 0.84)', '#ffffff', '#94a3b8');
      });
    }

    // Royal head + compound eyes + 3-point golden ruby crown
    push(depthOf(16.5, 0, 11), () => {
      projEll(p, 16.5, 0, 11, 6.4, 6.2, 6.0, '#facc15', '#b45309', '#fef08a');
      for (const side of [-1, 1]) {
        const [ex, ey] = proj(17.8, side * 4.1, 12);
        p.ellipse(ex, ey, 2.5, 3.0, '#1c1917', '#09090b', '#44403c');
        p.set(ex - 0.5, ey - 0.8, '#ffffff');
        const [ax0, ay0] = proj(19.5, side * 2.4, 15);
        const [ax1, ay1] = proj(24.5, side * 5.8, 20);
        p.line(ax0, ay0, ax1, ay1, '#1c1917');
      }
      const [crx, cry] = proj(15.5, 0, 19);
      p.rect(crx - 5, cry - 2, 11, 3, '#eab308');
      p.rect(crx - 5, cry - 5, 2, 3, '#fde047');
      p.rect(crx - 1, cry - 6, 3, 4, '#fde047');
      p.rect(crx + 4, cry - 5, 2, 3, '#fde047');
      p.set(crx, cry - 1, '#ef4444');
      p.set(crx, cry - 6, '#fef9c3');
    });
  } else if (defId === 'i_dragonfly') {
    // Dragonfly: full 59px E-matching length & 16px long veined wings
    push(depthOf(-16, 0, 7.5), () => {
      const [tc0x, tc0y] = proj(-32, -1.8, 7.5);
      const [tc1x, tc1y] = proj(-28.5, -0.5, 7.5);
      const [tc2x, tc2y] = proj(-32, 1.8, 7.5);
      const [tc3x, tc3y] = proj(-28.5, 0.5, 7.5);
      p.line(tc0x, tc0y, tc1x, tc1y, '#0e7490');
      p.line(tc2x, tc2y, tc3x, tc3y, '#0e7490');
      for (let seg = 0; seg < 9; seg++) {
        const sf = -28.5 + seg * 3.4;
        projEll(
          p,
          sf,
          0,
          7.5,
          2.5,
          2.2,
          2.2,
          hasUnitUpg ? (seg % 2 === 0 ? '#0284c7' : '#0369a1') : seg % 2 === 0 ? '#06b6d4' : '#0891b2',
          '#164e63',
          hasUnitUpg ? '#bae6fd' : '#a5f3fc'
        );
      }
    });

    push(depthOf(7, 0, 9), () => {
      projEll(p, 7, 0, 9, 7.2, 5.4, 5.2, hasUnitUpg ? '#0369a1' : '#0891b2', '#155e75', '#67e8f9');
      projEll(p, 7, 0, 11.5, 4.4, 3.4, 2.8, saddleCol, saddleShade, team.flagHi);
    });

    for (const side of [-1, 1]) {
      push(depthOf(5, side * 8, 12, 2), () => {
        const [rFx, rFy] = proj(9.0, side * 3.8, 11.2);
        const [rHx, rHy] = proj(4.2, side * 3.6, 10.4);
        const baseWAng = Math.atan2(sin * ySquash, cos) + side * Math.PI * 0.5;
        drawBuzzingWing(
          p,
          rFx,
          rFy,
          29.0,
          3.4,
          baseWAng - side * 0.14,
          fastWave,
          hasUnitUpg ? 'rgba(186, 230, 253, 0.78)' : 'rgba(224, 242, 254, 0.72)',
          hasUnitUpg ? '#0284c7' : '#64748b',
          true,
          0.24
        );
        drawBuzzingWing(
          p,
          rHx,
          rHy,
          25.0,
          3.2,
          baseWAng + side * 0.12,
          fastWave,
          hasUnitUpg ? 'rgba(125, 211, 252, 0.70)' : 'rgba(186, 230, 253, 0.66)',
          hasUnitUpg ? '#0284c7' : '#64748b',
          true,
          0.22
        );
      });
    }

    push(depthOf(17, 0, 9.5), () => {
      projEll(p, 17, 0, 9.5, 5.6, 5.6, 5.4, '#0284c7', '#0c4a6e', '#bae6fd');
      for (const side of [-1, 1]) {
        const [ex, ey] = proj(18.2, side * 3.1, 11);
        p.ellipse(ex, ey, 3.3, 2.8, '#fde047', '#ca8a04', '#ffffff');
        p.set(ex, ey, '#18181b');
      }
    });
  } else if (defId === 'i_mantis') {
    // Giant Mantis: full E proportions (78x54)
    for (const side of [-1, 1]) {
      const off1 = side < 0 ? stepA : stepB;
      const off2 = side < 0 ? stepB : stepA;
      addLeg(-6, side * 5, 6, -10, side * 12, 9.5, -15 + off1, side * 17.5, 0, '#22c55e', '#14532d', true);
      addLeg(2, side * 5, 6, 3, side * 12.5, 9.5, 0 + off2, side * 18.0, 0, '#22c55e', '#14532d', true);
    }

    push(depthOf(-13, 0, 7), () => {
      projEll(p, -13, 0, 7, 15.5, 7.6, 7.2, hasUnitUpg ? '#15803d' : '#16a34a', '#14532d', '#86efac');
      const [v0x, v0y] = proj(-24, 0, 10.5);
      const [v1x, v1y] = proj(-2, 0, 10.5);
      p.line(v0x, v0y, v1x, v1y, '#bbf7d0');
    });

    push(depthOf(4.5, 0, 13.5), () => {
      const [n0x, n0y] = proj(0, 0, 8);
      const [n1x, n1y] = proj(9.5, 0, 19);
      p.thickLine(n0x, n0y, n1x, n1y, hasUnitUpg ? '#15803d' : '#22c55e');
      p.line(n0x + 1, n0y, n1x + 1, n1y, '#4ade80');
      const [tx, ty] = proj(5, 0, 14);
      p.ellipse(tx, ty, 3.8, 3.2, saddleCol, saddleShade, team.flagHi);
    });

    push(depthOf(11, 0, 21), () => {
      projEll(p, 11, 0, 21, 5.2, 5.4, 4.6, '#4ade80', '#15803d', '#bbf7d0');
      for (const side of [-1, 1]) {
        const [ex, ey] = proj(12, side * 4.1, 21.5);
        p.ellipse(ex, ey, 2.3, 2.3, '#facc15', '#ca8a04', '#fef9c3');
        p.set(ex, ey, '#18181b');
        const [an0x, an0y] = proj(12, side * 2.2, 23.5);
        const [an1x, an1y] = proj(18, side * 5.2, 29);
        p.line(an0x, an0y, an1x, an1y, '#15803d');
      }
    });

    const mSlash = parseMantisSlash(pose);
    const sweepSide = mSlash
      ? mSlash.dir * (mSlash.stage === 0 ? -9.5 : mSlash.stage === 1 ? 2.5 : 10.0)
      : 0;
    const sweepReach = mSlash ? (mSlash.stage === 0 ? -2.5 : mSlash.stage === 1 ? 7.5 : 4.5) : 0;
    const sweepLift = mSlash ? (mSlash.stage === 0 ? 5.5 : mSlash.stage === 1 ? -1.5 : -2.5) : 0;

    for (const side of [-1, 1]) {
      const isLead = mSlash ? side === (mSlash.dir > 0 ? -1 : 1) : true;
      const armSideShift = mSlash ? sweepSide * (isLead ? 1.0 : 0.65) : 0;
      const armReach = mSlash ? sweepReach * (isLead ? 1.0 : 0.72) : 0;
      const armLift = mSlash ? sweepLift * (isLead ? 1.0 : 0.7) : 0;
      push(depthOf(15 + armReach * 0.5, side * 5.5 + armSideShift * 0.6, 11.5), () => {
        const [s0x, s0y] = proj(7.5, side * 3.8, 15.5);
        const [s1x, s1y] = proj(15.5 + armReach * 0.45, side * 7.2 + armSideShift * 0.55, 8 + armLift * 0.6);
        const [s2x, s2y] = proj(20 + armReach * 0.75, side * 5.6 + armSideShift * 0.85, 16 + armLift);
        const [s3x, s3y] = proj(26.5 + armReach, side * 3.4 + armSideShift, 6.5 + armLift * 0.4);
        const [s4x, s4y] = proj(22.5 + armReach * 0.95, side * 2.2 + armSideShift * 1.1, 2 + armLift * 0.3);
        p.thickLine(s0x, s0y, s1x, s1y, hasUnitUpg ? '#15803d' : '#22c55e');
        p.thickLine(s1x, s1y, s2x, s2y, hasUnitUpg ? '#86efac' : '#4ade80');
        p.thickLine(s2x, s2y, s3x, s3y, hasUnitUpg ? '#bae6fd' : '#dcfce7');
        p.line(s3x, s3y, s4x, s4y, hasUnitUpg ? '#f8fafc' : '#ffffff');
        p.set((s1x + s2x) * 0.5, (s1y + s2y) * 0.5 + 1, '#fef9c3');
        p.set((s2x + s3x) * 0.5, (s2y + s3y) * 0.5 + 1, '#fef9c3');
      });
    }
  } else if (defId === 'i_beetle') {
    // Dung Beetle: ALWAYS BEHIND (-f), scarab ALWAYS IN FRONT facing forward (+f), with regrow scale!
    const dungScale = parseDungScale(pose);
    const rollShift = frame === 1 ? 2 : frame === 2 ? -2 : 0;

    // 4 stepping forward legs + 2 hind legs bracing back toward dung boulder
    for (const side of [-1, 1]) {
      const off1 = side < 0 ? stepA : stepB;
      addLeg(14, side * 5, 5, 17, side * 10, 7, 21 + off1, side * 13.5, 0, '#1e293b', '#0f172a', true);
      addLeg(5, side * 5.5, 5, 6, side * 11.5, 7, 5 - off1, side * 14.5, 0, '#1e293b', '#0f172a', true);
      addLeg(-4, side * 4.5, 5, -7, side * 7.5, 7, -10, side * 5.5, 8, '#1e293b', '#0f172a', true);
    }

    // Giant textured dung boulder ALWAYS BEHIND the beetle (grows back from 0 -> 1.0 before next shot!)
    if (dungScale > 0) {
      push(depthOf(-15, 0, 9.5 * dungScale), () => {
        const [dx, dy] = proj(-15, 0, 9.5 * dungScale);
        const rx = 13.2 * dungScale;
        const ry = 12.6 * dungScale;
        p.ellipse(dx, dy, rx, ry, '#854d0e', '#451a03', '#ca8a04');
        if (dungScale >= 0.4) {
          p.ellipse(dx - 2 * dungScale, dy - 2.5 * dungScale, 6.2 * dungScale, 5.0 * dungScale, '#a16207', '#78350f', '#eab308');
          p.rect(dx - 4 * dungScale + rollShift * 0.6, dy - 4 * dungScale, 3, 2, '#fde047');
          p.rect(dx + 2 * dungScale - rollShift * 0.6, dy + 2 * dungScale, 3, 2, '#5c3c09');
        }
      });
    }

    // Iridescent midnight-blue scarab IN FRONT facing forward (+f)
    push(depthOf(5, 0, 8.5), () => {
      projEll(p, 3.5, 0, 8.5, 11.5, 9.0, 8.4, hasUnitUpg ? '#1e1b4b' : '#1e3a8a', '#0f172a', hasUnitUpg ? '#818cf8' : '#60a5fa');
      const [sl0x, sl0y] = proj(-5.5, 0, 13);
      const [sl1x, sl1y] = proj(12.0, 0, 13);
      p.line(sl0x, sl0y, sl1x, sl1y, '#020617');
      projEll(p, 12.5, 0, 9, 5.4, 6.8, 6.2, hasUnitUpg ? '#312e81' : '#1d4ed8', '#0f172a', '#93c5fd');
      projEll(p, 12.5, 0, 12.2, 3.4, 3.8, 3.0, saddleCol, saddleShade, team.flagHi);
      projEll(p, 18.5, 0, 8, 3.9, 3.9, 3.8, '#0f172a', '#020617', '#3b82f6');
      const [h0x, h0y] = proj(20, 0, 10);
      const [h1x, h1y] = proj(hasUnitUpg ? 27.5 : 26, 0, hasUnitUpg ? 16.5 : 15);
      p.thickLine(h0x, h0y, h1x, h1y, hasUnitUpg ? '#fde047' : '#60a5fa');
    });
  } else if (defId === 'i_tarantula') {
    // Tarantula: full 76x48 matching proportions
    for (const side of [-1, 1]) {
      for (let l = 0; l < 4; l++) {
        const fBase = -3 + l * 4.0;
        const off = (l + (side > 0 ? 1 : 0)) % 2 === 0 ? stepA : stepB;
        const fSpread = (l - 1.5) * 5.0;
        addLeg(
          fBase,
          side * 5.5,
          6,
          fBase + fSpread * 0.55,
          side * 13.8,
          11.5,
          fBase + fSpread + off,
          side * 19.5,
          0,
          '#78350f',
          '#292524',
          true,
          '#fb923c'
        );
      }
    }

    push(depthOf(-12, 0, 7.8), () => {
      projEll(p, -12, 0, 7.8, 13.2, 10.4, 9.6, '#7c3f1c', '#3b1908', '#c2855c');
      projEll(p, -12, 0, 11.0, 7.2, 5.0, 4.0, '#9a5126', '#5c2808', '#d99b6e');
      if (hasUnitUpg) {
        // Silvery spiderweb pattern etched naturally on dorsal abdomen
        const webHub = proj(-12.2, 0, 15.2);
        const spokeAngs = [0, 1, 2, 3, 4, 5].map((k) => (k * Math.PI) / 3);
        const outerPts = spokeAngs.map((a) => proj(-12.2 + Math.cos(a) * 8.0, Math.sin(a) * 6.2, 13.2));
        const innerPts = spokeAngs.map((a) => proj(-12.2 + Math.cos(a) * 4.2, Math.sin(a) * 3.3, 14.3));
        for (let k = 0; k < 6; k++) {
          const nk = (k + 1) % 6;
          p.line(webHub[0], webHub[1], outerPts[k][0], outerPts[k][1], '#e2e8f0');
          p.line(outerPts[k][0], outerPts[k][1], outerPts[nk][0], outerPts[nk][1], '#cbd5e1');
          p.line(innerPts[k][0], innerPts[k][1], innerPts[nk][0], innerPts[nk][1], '#f8fafc');
        }
        p.set(webHub[0], webHub[1], '#ffffff');
      } else {
        for (const [bf, bs] of [
          [-15, -3.5],
          [-11, 3.5],
          [-7.5, -4.5],
        ] as const) {
          const [hx, hy] = proj(bf, bs, 13.5);
          p.set(hx, hy, '#eab308');
        }
      }
    });

    push(depthOf(6.5, 0, 8), () => {
      projEll(p, 6.5, 0, 8, 8.8, 7.8, 6.8, '#5c2808', '#291509', '#9a5126');
      projEll(p, 6, 0, 10.8, 4.8, 4.0, 3.4, saddleCol, saddleShade, team.flagHi);
      for (const side of [-1, 1]) {
        const [ex, ey] = proj(13, side * 2.2, 10);
        p.rect(ex, ey, 2, 2, '#facc15');
        const [fx0, fy0] = proj(13.8, side * 1.9, 6);
        const [fx1, fy1] = proj(17.2, side * 1.6, 2.5);
        p.thickLine(fx0, fy0, fx1, fy1, hasUnitUpg ? '#f8fafc' : '#d6d3d1');
        const [px0, py0] = proj(12, side * 5.2, 6.5);
        const [px1, py1] = proj(17.5, side * 7.0, 4.5);
        p.line(px0, py0, px1, py1, '#f97316');
      }
    });
  } else if (defId === 'i_scorpion') {
    const parts = pose.split('_');
    const poseKind = parts[0] ?? 'idle';
    const poseStage = Number(parts[1] ?? '0');

    // 8 compact basalt arachnid legs matching E scale
    for (const side of [-1, 1]) {
      for (let l = 0; l < 4; l++) {
        const fBase = -8 + l * 4.8;
        const off = (l + (side > 0 ? 1 : 0)) % 2 === 0 ? stepA : stepB;
        const fSpread = (l - 1.5) * 3.6;
        addLeg(
          fBase,
          side * 7.5,
          5,
          fBase + fSpread * 0.5,
          side * 12.8,
          7.5,
          fBase + fSpread + off,
          side * 16.5,
          0,
          '#57534e',
          '#292524',
          true
        );
      }
    }

    // Heavy wide armored carapace + prosoma head + red eyes (matches E chunky tank proportions in all directions)
    push(depthOf(0, 0, 7.5), () => {
      projEll(p, -2.0, 0, 7.5, 15.8, 10.6, 8.4, hasUnitUpg ? '#44403c' : '#57534e', '#1c1917', hasUnitUpg ? '#d6d3d1' : '#a8a29e');
      for (const sf of [-10, -4.5, 1, 6.5]) {
        const [s0x, s0y] = proj(sf, -8.5, 10.8);
        const [s1x, s1y] = proj(sf, 8.5, 10.8);
        p.line(s0x, s0y, s1x, s1y, hasUnitUpg ? '#b45309' : '#292524');
      }
      projEll(p, 3.5, 0, 11.4, 5.2, 4.2, 3.4, saddleCol, saddleShade, team.flagHi);
      projEll(p, 13, 0, 7.8, 5.8, 6.2, 5.2, hasUnitUpg ? '#292524' : '#44403c', '#1c1917', '#78716c');
      for (const side of [-1, 1]) {
        const [ex, ey] = proj(15.6, side * 2.4, 9.8);
        p.rect(ex, ey, 2, 2, '#ef4444');
      }
    });

    // Proportional compact side-mounted left & right pedipalp arms & rounded pincers matching E
    const drawSideClaw = (side: -1 | 1, reach: number, gap: number, active: boolean) => {
      const fArm = 15 + reach * 0.5;
      push(depthOf(fArm, side * 9, 6), () => {
        const [shx, shy] = proj(10.5, side * 6.0, 7.2);
        const [elx, ely] = proj(13.5 + reach * 0.28, side * (11.6 - reach * 0.12), 6.8);
        const [wrx, wry] = proj(18.5 + reach * 0.78, side * (9.2 - reach * 0.16), 6.2);
        p.thickLine(shx, shy, elx, ely, active ? '#a8a29e' : '#78716c');
        p.thickLine(elx, ely, wrx, wry, active ? '#d6d3d1' : '#78716c');
        projEll(p, 20.2 + reach * 0.78, side * (9.2 - reach * 0.16), 6.2, 4.2, 3.0, 2.8, '#78716c', '#292524', '#d6d3d1');
        const [fTopX, fTopY] = proj(24.8 + reach * 0.9, side * (9.2 - gap - reach * 0.16), 6.2);
        const [fBotX, fBotY] = proj(24.8 + reach * 0.9, side * (9.2 + gap - reach * 0.16), 6.2);
        p.thickLine(wrx, wry, fTopX, fTopY, active ? '#fef9c3' : '#d6d3d1');
        p.thickLine(wrx, wry, fBotX, fBotY, '#a8a29e');
      });
    };

    const rReach = poseKind === 'rclaw' ? (poseStage === 0 ? -3.0 : poseStage === 1 ? 8.5 : 3.0) : 0;
    const rGap = poseKind === 'rclaw' ? (poseStage === 0 ? 4.0 : poseStage === 1 ? 0.5 : 1.8) : 2.0;
    const lReach = poseKind === 'lclaw' ? (poseStage === 0 ? -3.0 : poseStage === 1 ? 8.5 : 3.0) : 0;
    const lGap = poseKind === 'lclaw' ? (poseStage === 0 ? 4.0 : poseStage === 1 ? 0.5 : 1.8) : 2.0;
    drawSideClaw(-1, lReach, lGap, poseKind === 'lclaw');
    drawSideClaw(1, rReach, rGap, poseKind === 'rclaw');

    // Compact 5-segment armored 3D tail with slight S-poise on vertical headings so tail & stinger stay legible & same size across N/NE/SE/S
    const tailSweep = Math.abs(sin) > 0.35 && !(poseKind === 'tail' && poseStage === 1) ? 3.8 : 0;
    const tailArc: Array<[number, number, number, number]> =
      poseKind === 'tail' && poseStage === 0
        ? [
            [-14.5, 0, 7, 4.3],
            [-20, tailSweep * 0.35, 13, 4.0],
            [-21, tailSweep * 0.7, 20, 3.8],
            [-15, tailSweep * 0.85, 25, 3.5],
            [-7, tailSweep * 0.7, 27, 3.3],
          ]
        : poseKind === 'tail' && poseStage === 1
        ? [
            [-14, 0, 8, 4.3],
            [-11, 0, 17, 4.0],
            [-2, 0, 24, 3.8],
            [9, 0, 25, 3.5],
            [18, 0, 19, 3.3],
          ]
        : poseKind === 'tail' && poseStage === 2
        ? [
            [-14, 0, 8, 4.3],
            [-15, tailSweep * 0.25, 16, 4.0],
            [-9, tailSweep * 0.45, 23, 3.8],
            [0, tailSweep * 0.45, 26, 3.5],
            [9, tailSweep * 0.35, 24, 3.3],
          ]
        : [
            [-14.5, 0, 7, 4.3],
            [-19.5, tailSweep * 0.35, 13, 4.0],
            [-18.5, tailSweep * 0.75, 20, 3.8],
            [-11, tailSweep * 0.85, 25, 3.5],
            [-2, tailSweep * 0.75, 25.5, 3.3],
          ];

    for (let i = 0; i < tailArc.length; i++) {
      const [tf, ts, tu, rad] = tailArc[i];
      push(depthOf(tf, ts, tu, 5), () => {
        const [tx, ty] = proj(tf, ts, tu);
        p.ellipse(tx, ty, rad, rad * 0.9, '#57534e', '#292524', '#a8a29e');
        p.set(tx - 1, ty - 1, '#d6d3d1');
      });
    }

    if (poseKind === 'tail' && poseStage === 1) {
      push(depthOf(24, 0, 13, 7), () => {
        const [vx, vy] = proj(24, 0, 13);
        const [sx, sy] = proj(27.5, 0, 2);
        p.ellipse(vx, vy, 4.5, 3.7, '#b45309', '#451a03', '#f59e0b');
        p.thickLine(vx, vy, sx, sy, '#fef9c3');
        p.ellipse(sx, sy, 3.3, 3.3, '#a3e635', '#4d7c0f', '#ecfccb');
      });
    } else {
      const vf = poseKind === 'tail' && poseStage === 0 ? 0.5 : poseKind === 'tail' && poseStage === 2 ? 15 : 5.5;
      const vs = tailSweep * 0.5;
      const vu = poseKind === 'tail' && poseStage === 0 ? 25.5 : poseKind === 'tail' && poseStage === 2 ? 20.5 : 24.0;
      const sf = vf + 6.5;
      const su = vu - 3.5;
      push(depthOf(vf, vs, vu, 6), () => {
        const [vx, vy] = proj(vf, vs, vu);
        const [sx, sy] = proj(sf, vs * 0.5, su);
        p.ellipse(vx, vy, 4.2, 3.4, '#b45309', '#451a03', '#f59e0b');
        p.thickLine(vx, vy, sx, sy, '#fef9c3');
        p.ellipse(sx, sy, 2.4, 2.4, '#a3e635', '#4d7c0f', '#ecfccb');
      });
    }
  } else {
    return null;
  }

  cmds.sort((a, b) => a.depth - b.depth);
  for (const c of cmds) c.draw();

  p.applyOutline(outlineCol);
  return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
}

function buildInsectUnitSprite(
  defId: string,
  team: TeamPalette,
  frame: number,
  dir: SpriteDir = 'E',
  pose = 'idle',
  upgMask = 0
): SpriteCacheEntry | null {
  const hasUnitUpg = (upgMask & 1) !== 0;
  const hasRaceUpg = (upgMask & 2) !== 0;
  const saddleCol = hasRaceUpg ? team.flagHi : team.flag;
  const saddleShade = hasRaceUpg ? '#b45309' : team.trimDark;

  if (defId === 'i_caterpillar' && pose === 'cocoon') {
    const p = new PixBuf(46, 54);
    const pulse = Math.sin(frame * 0.8) * 1;
    // Silk anchor thread & twig
    p.thickLine(12, 8, 34, 6, '#78350f');
    p.line(23, 7, 23, 13, '#f8fafc');
    // Outer luminous golden-ivory cocoon shell
    p.ellipseAng(23, 29, 11.5, 17.0, 0.04, '#fef3c7', '#ca8a04', '#ffffff');
    p.ellipse(23, 28, 8.5, 13.5, '#fde68a', '#d97706', '#ffffff');
    // Criss-cross silk wrapping bands + team badge ribbon
    p.line(13, 21, 33, 25, '#f8fafc');
    p.line(14, 30, 32, 27, '#e2e8f0');
    p.line(14, 34, 32, 38, '#f8fafc');
    p.ellipse(23, 28 + pulse * 0.4, 5.2, 3.0, saddleCol, saddleShade, team.flagHi);
    p.applyOutline('#292116');
    return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
  }

  if (dir !== 'E') {
    return buildInsectDirectionalSprite(defId, team, frame, dir, pose, upgMask);
  }

  const wave = frame > 0 ? Math.sin(((frame - 1) / 8) * Math.PI * 2) : 0;
  const fastWave = frame > 0 ? Math.sin(((frame - 1) / 4) * Math.PI * 2) : 0;
  const stepA = Math.round(wave * 2.2);
  const stepB = -stepA;
  const flapDy = Math.round(wave * 2.2);

  if (defId === 'i_worker') {
    // Worker Ant: realistic chestnut-amber ant with segmented gaster, 2-node petiole waist, arched thorax,
    // compound eyes, twin mandibles, elbowed antennae & 6 jointed legs
    const p = new PixBuf(56, 36);
    // Far-side legs (3)
    drawJointedLeg(p, 25, 19, 21, 14, 17 + stepB, 27, '#5c2808', '#451a03');
    drawJointedLeg(p, 29, 19, 30, 14, 31 + stepA, 27, '#5c2808', '#451a03');
    drawJointedLeg(p, 33, 19, 37, 14, 41 + stepB, 27, '#5c2808', '#451a03');
    // Plump segmented gaster (abdomen)
    p.ellipseAng(13, 17, 9.5, 6.5, -0.18, '#b45309', '#5c2808', '#fbbf24');
    p.line(10, 11, 12, 23, '#78350f');
    p.line(15, 12, 16, 22, '#78350f');
    p.ellipse(11, 14, 3, 1.5, '#fde68a');
    // Narrow 2-node petiole waist
    p.ellipse(23, 18, 2.2, 1.6, '#78350f', '#451a03');
    p.ellipse(26, 17.5, 1.8, 1.5, '#92400e', '#451a03');
    // Arched thorax with team carapace saddle
    p.ellipseAng(31, 16, 5.5, 3.6, 0.15, '#b45309', '#78350f', '#f59e0b');
    p.ellipse(31, 14.5, 3.6, 2.2, saddleCol, saddleShade, team.flagHi);
    // Sculpted ant head + compound eye + twin animated pincer mandibles
    const pinch = parseWorkerPincer(pose);
    p.ellipseAng(40, 16, 4.8, 4.2, 0.1, '#92400e', '#451a03', '#d97706');
    p.ellipse(41, 15, 1.6, 1.5, '#18181b');
    p.set(40.5, 14.2, '#ffffff');
    if (pinch === 1) {
      // Mandibles spread wide to grab berry/amber
      p.thickLine(44, 16, 48, 14, '#fde68a');
      p.line(48, 14, 50, 15, '#fef9c3');
      p.thickLine(44, 19, 48, 22, '#eab308');
      p.line(48, 22, 50, 20, '#fde68a');
    } else if (pinch === -1) {
      // Mandibles snapped clamped shut
      p.thickLine(44, 17, 48, 17.5, '#fde68a');
      p.line(48, 17.5, 50, 18.5, '#fef9c3');
      p.thickLine(44, 19, 48, 19, '#eab308');
      p.line(48, 19, 50, 18.5, '#fef9c3');
    } else {
      p.thickLine(44, 17, 48, 18, '#fde68a');
      p.line(44, 19, 47, 20, '#eab308');
    }
    // Elbowed antennae
    p.line(41, 13, 44, 7, '#5c2808');
    p.line(44, 7, 49, 10, '#78350f');
    p.line(39, 13, 41, 6, '#5c2808');
    p.line(41, 6, 46, 8, '#78350f');
    // Near-side jointed legs (3)
    drawJointedLeg(p, 26, 20, 22, 24, 15 + stepA, 31, '#92400e', '#451a03', true);
    drawJointedLeg(p, 30, 20, 30, 25, 29 + stepB, 31, '#92400e', '#451a03', true);
    drawJointedLeg(p, 34, 20, 39, 24, 43 + stepA, 30, '#92400e', '#451a03', true);
    p.applyOutline('#201005');
    return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
  }

  if (defId === 'i_swarmer') {
    // Soldier Ant: fierce crimson-maroon major ant with massive broad head & curved serrated ivory mandibles
    const p = new PixBuf(58, 38);
    // Far legs
    drawJointedLeg(p, 24, 19, 20, 14, 15 + stepB, 28, '#450a0a', '#240606');
    drawJointedLeg(p, 29, 19, 30, 14, 31 + stepA, 28, '#450a0a', '#240606');
    drawJointedLeg(p, 34, 19, 38, 14, 42 + stepB, 28, '#450a0a', '#240606');
    // Glossy segmented crimson gaster
    p.ellipseAng(12, 18, 9.2, 6.2, -0.14, hasUnitUpg ? '#7f1d1d' : '#b91c1c', hasUnitUpg ? '#2d0606' : '#450a0a', hasUnitUpg ? '#ef4444' : '#f87171');
    p.line(9, 12, 11, 24, hasUnitUpg ? '#5f1212' : '#7f1d1d');
    p.line(14, 13, 15, 23, hasUnitUpg ? '#5f1212' : '#7f1d1d');
    p.ellipse(10, 15, 2.5, 1.2, '#fca5a5');
    // Petiole waist + armored thorax with team war-plate
    p.ellipse(22, 19, 2.2, 1.5, hasUnitUpg ? '#5f1212' : '#7f1d1d', '#450a0a');
    p.ellipseAng(29, 17, 5.5, 3.8, 0.12, hasUnitUpg ? '#991b1b' : '#dc2626', '#7f1d1d', '#fca5a5');
    p.ellipse(29, 15.5, 3.8, 2.4, saddleCol, saddleShade, team.flagHi);
    // Broad powerful soldier head
    p.ellipseAng(40, 17, 6.2, 5.6, 0.08, hasUnitUpg ? '#991b1b' : '#dc2626', '#7f1d1d', '#fca5a5');
    p.ellipse(42, 15.5, 1.9, 1.7, '#18181b');
    p.set(41.2, 14.6, '#ffffff');
    // Compact serrated ivory crescent mandibles
    p.thickLine(45, 16, 48.5, 15, '#fef08a');
    p.line(48.5, 15, 50.5, 17, '#ffffff');
    p.thickLine(45, 19, 48.5, 20, '#fde047');
    p.line(48.5, 20, 50.5, 18, '#fef9c3');
    // Elbowed antennae
    p.line(42, 12, 46, 6, '#450a0a');
    p.line(46, 6, 51, 9, '#7f1d1d');
    p.line(39, 12, 42, 5, '#450a0a');
    p.line(42, 5, 47, 7, '#7f1d1d');
    // Near legs
    drawJointedLeg(p, 25, 21, 20, 26, 14 + stepA, 33, '#7f1d1d', '#450a0a', true);
    drawJointedLeg(p, 30, 21, 30, 26, 29 + stepB, 33, '#7f1d1d', '#450a0a', true);
    drawJointedLeg(p, 35, 21, 40, 25, 45 + stepA, 32, '#7f1d1d', '#450a0a', true);
    p.applyOutline('#240606');
    return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
  }

  if (defId === 'i_termite') {
    // Nasute Termite (compact vs Soldier Ant): pale cream abdomen, tan thorax, amber glue-nozzle head
    const p = new PixBuf(50, 34);
    drawJointedLeg(p, 21, 18, 18, 13, 14 + stepB * 0.85, 25, '#78350f', '#451a03');
    drawJointedLeg(p, 25, 18, 26, 13, 27 + stepA * 0.85, 25, '#78350f', '#451a03');
    drawJointedLeg(p, 29, 18, 33, 13, 36 + stepB * 0.85, 25, '#78350f', '#451a03');
    p.ellipseAng(12, 17, 7.6, 5.2, -0.14, '#fef3c7', '#d6b888', '#ffffff');
    p.line(9, 12, 10.5, 22, '#c29b61');
    p.line(14, 13, 15, 21, '#c29b61');
    p.ellipse(20, 17, 1.8, 1.4, '#b45309', '#78350f');
    p.ellipseAng(26, 16, 4.8, 3.2, 0.12, hasUnitUpg ? '#b45309' : '#d97706', '#78350f', '#fde68a');
    p.ellipse(26, 14.5, 3.1, 2.0, saddleCol, saddleShade, team.flagHi);
    p.ellipse(34, 16.5, 4.4, 3.8, hasUnitUpg ? '#78350f' : '#92400e', '#451a03', '#f59e0b');
    p.thickLine(37, 16, hasUnitUpg ? 45 : 44, 17, hasUnitUpg ? '#92400e' : '#b45309');
    p.ellipse(hasUnitUpg ? 45.5 : 44.5, 17, 1.7, 1.7, hasUnitUpg ? '#a3e635' : '#fef08a', hasUnitUpg ? '#4d7c0f' : '#b45309');
    p.ellipse(35.5, 15, 1.4, 1.4, '#18181b');
    p.set(35, 14.5, '#ffffff');
    p.line(35, 13, 38, 8, '#78350f');
    p.line(38, 8, 42, 10, '#92400e');
    drawJointedLeg(p, 22, 19, 18, 24, 13 + stepA * 0.85, 29, '#b45309', '#78350f', true);
    drawJointedLeg(p, 26, 19, 26, 24, 25 + stepB * 0.85, 29, '#b45309', '#78350f', true);
    drawJointedLeg(p, 30, 19, 34, 24, 38 + stepA * 0.85, 28, '#b45309', '#78350f', true);
    p.applyOutline('#261808');
    return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
  }

  if (defId === 'i_wasp') {
    // Kamikaze Wasp: true yellowjacket hornet with bold black/gold striped tapered abdomen, needle stinger,
    // thread pedicel waist, 2 pairs of swept veined wings, large kidney eye & 6 tucked legs
    const p = new PixBuf(62, 42);
    // Tapered yellow & obsidian striped gaster + lethal needle stinger
    p.thickLine(6, 22, 11, 22, hasUnitUpg ? '#a3e635' : '#fef9c3');
    if (hasUnitUpg) p.set(6, 22, '#bef264');
    p.bandedEllipseAng(
      20,
      22,
      11.5,
      6.4,
      -0.06,
      hasUnitUpg ? '#eab308' : '#facc15',
      hasUnitUpg ? '#854d0e' : '#a16207',
      '#fef08a',
      '#18181b',
      '#09090b',
      [13, 18, 23, 27],
      2
    );
    p.line(13, 18, 27, 17, '#fef9c3');
    // Narrow wasp waist
    p.line(31, 22, 34, 21, '#27272a');
    // Armored thorax + team stripe
    p.ellipse(38, 20, 5.5, 4.5, '#27272a', '#09090b', '#52525b');
    p.ellipse(38, 19, 3.6, 2.5, saddleCol, saddleShade, team.flagHi);
    // Hindwing + Forewing (shoulder-anchored rapid buzz blur)
    drawBuzzingWing(p, 37, 17, 19.5, 3.2, -2.55, fastWave, 'rgba(226, 232, 240, 0.64)', '#64748b', false, 0.24);
    drawBuzzingWing(p, 38, 16, 24.0, 3.8, -2.8, fastWave, 'rgba(241, 245, 249, 0.76)', '#94a3b8', false, 0.28);
    // Sculpted wasp head with big compound eye & yellow face mask
    p.ellipse(47, 21, 4.8, 4.6, '#facc15', '#ca8a04', '#fef08a');
    p.ellipseAng(48, 20, 2.2, 3.2, -0.2, '#18181b', '#09090b', '#52525b');
    p.set(47.5, 18.5, '#ffffff');
    p.line(49, 17, 53, 12, '#18181b');
    p.line(53, 12, 57, 14, '#27272a');
    p.line(47, 16, 50, 11, '#18181b');
    // Swept flying legs
    drawJointedLeg(p, 35, 24, 31, 29, 26, 33, '#ca8a04', '#27272a');
    drawJointedLeg(p, 38, 24, 36, 30, 32, 35, '#ca8a04', '#27272a');
    drawJointedLeg(p, 41, 24, 42, 30, 40, 35, '#ca8a04', '#27272a');
    p.applyOutline('#1a1406');
    return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
  }

  if (defId === 'i_dragonfly') {
    // Dragonfly: long 9-segment iridescent cyan-emerald tail, muscular thorax with team saddle,
    // huge wrap-around compound eyes & 4 long narrow veined translucent wings spread wide out to the sides!
    const p = new PixBuf(74, 74);
    const midY = 37;
    // Long segmented iridescent tail
    for (let seg = 0; seg < 9; seg++) {
      const sx = 8 + seg * 4;
      const sy = midY;
      p.ellipse(
        sx,
        sy,
        2.6,
        2.2,
        hasUnitUpg ? (seg % 2 === 0 ? '#0284c7' : '#0369a1') : seg % 2 === 0 ? '#06b6d4' : '#0891b2',
        '#164e63',
        hasUnitUpg ? '#bae6fd' : '#a5f3fc'
      );
      p.line(sx + 2, sy - 2, sx + 2, sy + 2, '#083344');
    }
    // Tail claspers
    p.line(4, midY - 2, 7, midY - 1, '#0e7490');
    p.line(4, midY + 2, 7, midY + 1, '#0e7490');
    // Muscular thorax + team saddle
    p.ellipseAng(48, midY - 1, 7.2, 5.2, 0.1, hasUnitUpg ? '#0369a1' : '#0891b2', '#155e75', '#67e8f9');
    p.ellipse(48, midY - 2, 4.5, 3.2, saddleCol, saddleShade, team.flagHi);
    // Four iconic long narrow veined wings spread out laterally from the thorax (fast buzz blur)
    const dfWingFill = hasUnitUpg ? 'rgba(186, 230, 253, 0.78)' : 'rgba(224, 242, 254, 0.72)';
    const dfWingFill2 = hasUnitUpg ? 'rgba(125, 211, 252, 0.72)' : 'rgba(186, 230, 253, 0.68)';
    const dfWingVein = hasUnitUpg ? '#0284c7' : '#64748b';
    drawBuzzingWing(p, 49, midY - 4, 28.0, 3.2, -1.42, fastWave, dfWingFill, dfWingVein, true, 0.18);
    drawBuzzingWing(p, 45, midY - 4, 25.0, 3.0, -1.72, fastWave, dfWingFill2, dfWingVein, true, 0.16);
    drawBuzzingWing(p, 45, midY + 4, 25.0, 3.0, 1.72, -fastWave, dfWingFill2, dfWingVein, true, 0.16);
    drawBuzzingWing(p, 49, midY + 4, 28.0, 3.2, 1.42, -fastWave, dfWingFill, dfWingVein, true, 0.18);
    // Huge wrap-around glossy compound eyes
    p.ellipse(58, midY - 1, 5.4, 5.2, '#0284c7', '#0c4a6e', '#bae6fd');
    p.ellipse(59, midY - 3.5, 3.6, 3.0, '#fde047', '#ca8a04', '#ffffff');
    p.ellipse(59, midY + 1.5, 3.4, 2.8, '#facc15', '#a16207', '#fef9c3');
    p.set(58, midY - 4.5, '#18181b');
    p.set(58, midY + 2.5, '#18181b');
    p.set(60, midY - 4.5, '#ffffff');
    p.applyOutline('#082026');
    return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
  }

  if (defId === 'i_caterpillar') {
    // Authentic Monarch caterpillar: bold black, cream-white & vivid yellow bands + curved black front & rear tentacles
    const p = new PixBuf(80, 50);
    const bandCycle = [
      { main: '#f8fafc', edge: '#94a3b8', hi: '#ffffff', stripe: '#18181b' },
      { main: '#facc15', edge: '#ca8a04', hi: '#fef08a', stripe: '#18181b' },
      { main: '#18181b', edge: '#09090b', hi: '#52525b', stripe: '#f8fafc' },
    ];
    // Shorter rear black tentacles
    p.thickLine(12, 22, 6, 15, '#18181b');
    p.line(6, 15, 3, 12, '#09090b');
    p.thickLine(14, 23, 9, 17, '#27272a');

    const segs = 7;
    for (let i = 0; i < segs; i++) {
      const t = i / (segs - 1);
      const sx = 13 + i * 6.8;
      const arch = Math.sin(t * Math.PI) * 1.6 + (frame > 0 ? Math.max(0, Math.sin(wave * 2 + i * 0.8)) * 1.3 : 0);
      const rad = 5.6 + Math.sin(t * Math.PI) * 2.5;
      const sy = 27 - arch;
      const legTop = sy + rad * 0.56;
      const legBot = sy + rad * 0.88 + 1.4;
      p.thickLine(sx - 1, legTop, sx - 1, legBot, '#18181b');
      p.thickLine(sx + 1.5, legTop, sx + 1.5, legBot, '#27272a');
      const band = bandCycle[i % 3];
      p.ellipse(sx, sy, 4.7, rad, band.main, band.edge, band.hi);
      // Bold vertical Monarch ring stripe along segment crest
      p.thickLine(sx - 1.6, sy - rad * 0.72, sx - 1.6, sy + rad * 0.65, band.stripe);
      if (i === 5) {
        p.ellipse(sx, sy - rad * 0.58, 2.8, 1.8, team.flag, team.trimDark, team.flagHi);
      }
    }
    // Long prominent forward-sweeping black front tentacles behind head
    p.thickLine(55, 19, 61, 10, '#18181b');
    p.line(61, 10, 66, 6, '#09090b');
    p.thickLine(53, 20, 57, 11, '#27272a');
    // Black & yellow striped Monarch head capsule
    p.ellipse(60, 26, 5.2, 5.0, '#facc15', '#18181b', '#fef08a');
    p.thickLine(59.5, 21.5, 60.5, 30.2, '#18181b');
    p.ellipse(62.5, 24.4, 1.6, 1.6, '#09090b');
    p.set(62, 23.9, '#ffffff');
    p.ellipse(66.5, 28.2, 1.9, 1.9, '#f8fafc', '#94a3b8');
    p.applyOutline('#09090b');
    return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
  }

  if (defId === 'i_butterfly') {
    const p = new PixBuf(84, 66);
    const wDy = Math.round(wave * 2.5);
    // Far Monarch forewing peeking slightly behind
    drawMonarchWing(p, 41, 36, -1.94 + wave * 0.08, 25, 13.0, 'fore', 1);
    // Broad sculpted Monarch hindwing (rounded scalloped fan with black border, white dots & orange cells)
    drawMonarchWing(p, 37, 37, -2.68 + wave * 0.10, 23.0, 13.2, 'hind', 1);
    // Tall sweeping Monarch forewing (rounded triangle, black veins, black apical tip with white spots)
    drawMonarchWing(p, 40, 36, -2.26 + wave * 0.08, 29.0, 15.2, 'fore', 1);

    // Slender jet-black segmented body dotted with white spots + subtle team collar
    for (let seg = 0; seg < 4; seg++) {
      const bx = 18 + seg * 4.4;
      const by = 41 - seg * 0.4;
      p.ellipse(bx, by, 3.1 - seg * 0.18, 2.3 - seg * 0.14, '#18181b', '#09090b', '#52525b');
      if (seg % 2 === 1) p.set(bx, by + 1, '#f8fafc');
    }
    p.ellipse(39, 38.5, 5.2, 3.8, '#111113', '#09090b', '#52525b');
    p.ellipse(41, 37.5, 2.4, 2.0, team.flag, team.trimDark, team.flagHi);

    // Head + white eye rim + gracefully arched clubbed black antennae
    p.ellipse(48, 37, 3.6, 3.6, '#111113', '#09090b', '#52525b');
    p.set(49.5, 36, '#f8fafc');
    p.set(48.8, 35.3, '#f8fafc');
    p.line(49, 33.5 + wDy * 0.15, 54, 27.5, '#111113');
    p.line(54, 27.5, 59, 24.5, '#18181b');
    p.ellipse(59.4, 24.3, 1.4, 1.4, '#09090b', '#09090b', '#71717a');
    p.line(47, 33 + wDy * 0.15, 51, 26, '#111113');
    p.line(51, 26, 55, 22, '#18181b');
    p.ellipse(55.4, 21.8, 1.4, 1.4, '#09090b', '#09090b', '#71717a');
    p.applyOutline('#0f0d0b');
    return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
  }

  if (defId === 'i_mantis') {
    // Giant Mantis: folded leaf-veined wings over plump segmented emerald abdomen, upright prothorax,
    // triangular head with bulging eyes & thread antennae, and huge spiked praying scythe forelegs!
    const p = new PixBuf(78, 54);
    // Far rear walking legs
    drawJointedLeg(p, 33, 35, 29, 27, 22 + stepB, 45, '#15803d', '#14532d');
    drawJointedLeg(p, 39, 34, 42, 26, 46 + stepA, 45, '#15803d', '#14532d');
    // Plump abdomen + folded leaf-veined wing covers (tegmina)
    p.ellipseAng(22, 34, 15.5, 7.2, -0.22, hasUnitUpg ? '#15803d' : '#16a34a', '#14532d', '#86efac');
    p.line(12, 37, 32, 30, '#bbf7d0');
    p.line(16, 34, 22, 31, '#15803d');
    p.line(23, 32, 29, 29, '#15803d');
    // Upright slender prothorax neck with team crest
    p.thickLine(34, 31, 44, 16, hasUnitUpg ? '#15803d' : '#22c55e');
    p.thickLine(35, 30, 45, 16, '#4ade80');
    p.ellipse(40, 23, 3.6, 3.0, saddleCol, saddleShade, team.flagHi);
    // Triangular praying mantis head + bulging eyes + long slender antennae
    p.ellipseAng(46, 13, 5.2, 4.2, -0.2, '#4ade80', '#15803d', '#bbf7d0');
    p.ellipse(49, 12, 2.3, 2.3, '#facc15', '#ca8a04', '#fef9c3');
    p.set(49.5, 12, '#18181b');
    p.set(48.5, 11, '#ffffff');
    p.line(47, 9, 53, 3, '#15803d');
    p.line(45, 9, 49, 2, '#15803d');
    // Iconic spiked raptorial praying scythe arms (animate across stages for side-to-side slash)
    const mSlashE = parseMantisSlash(pose);
    const armShiftX = mSlashE ? (mSlashE.stage === 0 ? -4 : mSlashE.stage === 1 ? 6 : 4) : 0;
    const armShiftY = mSlashE
      ? mSlashE.dir * (mSlashE.stage === 0 ? -9 : mSlashE.stage === 1 ? 3 : 9)
      : 0;
    p.thickLine(43, 19, 55 + armShiftX * 0.5, 25 + armShiftY * 0.45, hasUnitUpg ? '#15803d' : '#22c55e');
    p.thickLine(55 + armShiftX * 0.5, 25 + armShiftY * 0.45, 62 + armShiftX * 0.85, 16 + armShiftY * 0.75, hasUnitUpg ? '#86efac' : '#4ade80');
    p.thickLine(62 + armShiftX * 0.85, 16 + armShiftY * 0.75, 71 + armShiftX, 25 + armShiftY, hasUnitUpg ? '#bae6fd' : '#dcfce7');
    p.line(71 + armShiftX, 25 + armShiftY, 67 + armShiftX, 31 + armShiftY * 1.08, hasUnitUpg ? '#f8fafc' : '#ffffff');
    // Second scythe arm slightly offset below
    const arm2Y = armShiftY * 0.7;
    p.thickLine(41, 21, 52 + armShiftX * 0.4, 29 + arm2Y * 0.45, '#16a34a');
    p.thickLine(52 + armShiftX * 0.4, 29 + arm2Y * 0.45, 59 + armShiftX * 0.75, 21 + arm2Y * 0.75, '#22c55e');
    p.thickLine(59 + armShiftX * 0.75, 21 + arm2Y * 0.75, 66 + armShiftX * 0.9, 29 + arm2Y, hasUnitUpg ? '#bae6fd' : '#dcfce7');
    // Sharp white femur spines along praying arms
    for (const [sx, sy] of [
      [56 + armShiftX * 0.5, 22 + armShiftY * 0.45],
      [59 + armShiftX * 0.65, 19 + armShiftY * 0.6],
      [64 + armShiftX * 0.85, 20 + armShiftY * 0.8],
      [67 + armShiftX * 0.95, 23 + armShiftY * 0.9],
    ]) {
      p.set(sx, sy + 2, '#fef9c3');
    }
    // Near rear walking legs
    drawJointedLeg(p, 29, 37, 23, 41, 14 + stepA, 48, '#22c55e', '#14532d', true);
    drawJointedLeg(p, 35, 36, 37, 42, 42 + stepB, 48, '#22c55e', '#14532d', true);
    p.applyOutline('#0b2210');
    return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
  }

  if (defId === 'i_beetle') {
    // Dung Beetle (East): dung boulder ALWAYS BEHIND on the left (grows 0 -> 1.0 before next attack) + scarab facing East on the right!
    const p = new PixBuf(72, 44);
    const dungScale = parseDungScale(pose);
    const rollShift = frame === 1 ? 2 : frame === 2 ? -2 : 0;

    // Giant textured dung boulder ALWAYS behind (x=18), scaled by regrow stage
    if (dungScale > 0) {
      const dx = 18;
      const dy = 22;
      p.ellipse(dx, dy, 13.5 * dungScale, 13.0 * dungScale, '#854d0e', '#451a03', '#ca8a04');
      if (dungScale >= 0.4) {
        p.ellipse(dx - 3 * dungScale, dy - 4 * dungScale, 7 * dungScale, 5.5 * dungScale, '#a16207', '#78350f', '#eab308');
        for (const [fx, fy, col] of [
          [dx - 5 * dungScale + rollShift * 0.6, dy - 6 * dungScale, '#fde047'],
          [dx + 3 * dungScale - rollShift * 0.6, dy - 3 * dungScale, '#5c3c09'],
          [dx - 4 * dungScale - rollShift * 0.6, dy + 3 * dungScale, '#ca8a04'],
          [dx + 4 * dungScale + rollShift * 0.6, dy + 4 * dungScale, '#451a03'],
          [dx, dy + rollShift * 0.6, '#eab308'],
        ] as const) {
          p.rect(fx, fy, 3, 2, col);
        }
      }
    }

    // Far scarab legs (facing East)
    drawJointedLeg(p, 38, 20, 35, 13, 29 + stepB, 24, '#0f172a', '#020617');
    drawJointedLeg(p, 47, 20, 50, 13, 56 + stepA, 25, '#0f172a', '#020617');
    // Iridescent royal-blue domed elytra & pronotum scarab shell facing East
    p.ellipseAng(40, 22, 11.5, 8.8, 0.05, hasUnitUpg ? '#1e1b4b' : '#1e3a8a', '#0f172a', hasUnitUpg ? '#818cf8' : '#60a5fa');
    p.line(31, 22, 49, 22, '#020617'); // elytra wing-case split seam
    // Pronotum shield with team heraldry
    p.ellipse(49, 21, 5.5, 6.8, hasUnitUpg ? '#312e81' : '#1d4ed8', '#0f172a', '#93c5fd');
    p.ellipse(49, 21, 3.2, 4.2, saddleCol, saddleShade, team.flagHi);
    // Scarab head + curved forward rhino scarab horn facing East (+X)
    p.ellipse(56, 22, 3.8, 3.8, '#0f172a', '#020617', '#3b82f6');
    p.thickLine(57, 19, hasUnitUpg ? 65 : 63, hasUnitUpg ? 11 : 13, hasUnitUpg ? '#fde047' : '#60a5fa');
    p.set(57, 20, '#facc15');
    // Near scarab legs + hind leg bracing dung ball behind
    drawJointedLeg(p, 35, 27, 30, 30, 25, 24, '#1e293b', '#0f172a', true);
    drawJointedLeg(p, 43, 28, 40, 33, 35 + stepA, 38, '#1e293b', '#0f172a', true);
    drawJointedLeg(p, 52, 27, 56, 33, 61 + stepB, 37, '#1e293b', '#0f172a', true);
    p.applyOutline('#0d1017');
    return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
  }

  if (defId === 'i_scorpion') {
    // Titan Scorpion (East): heavy plated basalt-bronze carapace, compact proportional side-mounted arms,
    // and full articulated 3-hit combo poses: rclaw_0..2, lclaw_0..2, tail_0..2!
    const parts = pose.split('_');
    const poseKind = parts[0] ?? 'idle';
    const poseStage = Number(parts[1] ?? '0');

    const p = new PixBuf(86, 64);

    // Far-side 4 compact arachnid legs (upper body edge)
    for (let l = 0; l < 4; l++) {
      const lx = 28 + l * 5;
      const off = l % 2 === 0 ? stepA : stepB;
      drawJointedLeg(p, lx, 33, lx - 2, 26, lx - 5 + off, 31, '#292524', '#1c1917');
    }

    // Far/Left Arm (shorter proportional arm emerging from UPPER/LEFT side of prosoma)
    const lReach = poseKind === 'lclaw' ? (poseStage === 0 ? -4 : poseStage === 1 ? 10 : 3.5) : 0;
    const lOpen = poseKind === 'lclaw' ? (poseStage === 0 ? 4.0 : poseStage === 1 ? 0.5 : 1.8) : 2.1;
    const lShoulderX = 46;
    const lShoulderY = 32;
    const lElbowX = 49 + lReach * 0.3;
    const lElbowY = 23;
    const lWristX = 54 + lReach * 0.85;
    const lWristY = 23;
    p.thickLine(lShoulderX, lShoulderY, lElbowX, lElbowY, poseKind === 'lclaw' ? '#78716c' : '#57534e');
    p.thickLine(lElbowX, lElbowY, lWristX, lWristY, poseKind === 'lclaw' ? '#a8a29e' : '#57534e');
    p.ellipseAng(lWristX + 3, lWristY, 4.3, 2.8, -0.1, '#78716c', '#292524', '#d6d3d1');
    p.thickLine(lWristX + 5, lWristY - 1, lWristX + 11, lWristY - 1 - lOpen, poseKind === 'lclaw' ? '#fef9c3' : '#d6d3d1');
    p.thickLine(lWristX + 5, lWristY + 1, lWristX + 10, lWristY + 1 + lOpen, '#a8a29e');

    // Heavy plated mesosoma carapace + team crest + prosoma head
    p.ellipseAng(32, 37, 17.0, 8.6, 0.04, hasUnitUpg ? '#44403c' : '#57534e', '#1c1917', hasUnitUpg ? '#d6d3d1' : '#a8a29e');
    for (const sx of [21, 27, 33, 39]) {
      p.line(sx, 29, sx - 1, 45, '#292524');
      p.line(sx + 1, 30, sx, 44, hasUnitUpg ? '#b45309' : '#78716c');
    }
    p.ellipse(38, 34, 5.2, 3.4, saddleCol, saddleShade, team.flagHi);
    p.ellipse(47, 37, 6.0, 5.2, hasUnitUpg ? '#292524' : '#44403c', '#1c1917', '#78716c');
    p.rect(49, 35, 2, 2, '#ef4444');
    p.rect(51, 37, 2, 2, '#f87171');

    // Articulated 5-segment tail (coils back on tail_0, whips straight forward & stabs DOWN onto target on tail_1!)
    const tailPts: Array<[number, number, number]> =
      poseKind === 'tail' && poseStage === 0
        ? [
            [16, 34, 4.5],
            [8, 28, 4.2],
            [5, 18, 3.9],
            [10, 9, 3.6],
            [18, 6, 3.3],
          ]
        : poseKind === 'tail' && poseStage === 1
        ? [
            [17, 33, 4.5],
            [13, 21, 4.2],
            [20, 10, 3.9],
            [34, 7, 3.6],
            [49, 11, 3.4],
          ]
        : poseKind === 'tail' && poseStage === 2
        ? [
            [16, 33, 4.5],
            [10, 23, 4.2],
            [13, 12, 3.9],
            [24, 7, 3.5],
            [36, 8, 3.3],
          ]
        : [
            [16, 34, 4.5],
            [9, 28, 4.2],
            [7, 19, 3.9],
            [13, 12, 3.5],
            [22, 10, 3.3],
          ];
    for (const [tx, ty, r] of tailPts) {
      p.ellipse(tx, ty, r, r * 0.88, '#57534e', '#292524', '#a8a29e');
      p.set(tx - 1, ty - 1, '#d6d3d1');
    }
    if (poseKind === 'tail' && poseStage === 1) {
      // Venom gland & razor stinger diving straight down onto enemy!
      p.ellipse(59, 18, 4.8, 3.8, '#b45309', '#451a03', '#f59e0b');
      p.thickLine(61, 21, 66, 35, '#fef9c3');
      p.ellipse(67, 37, 3.4, 3.4, '#a3e635', '#4d7c0f', '#ecfccb');
    } else if (poseKind === 'tail' && poseStage === 0) {
      p.ellipse(26, 6, 4.3, 3.5, '#b45309', '#451a03', '#f59e0b');
      p.thickLine(29, 7, 36, 11, '#fef9c3');
      p.ellipse(37, 12, 2.5, 2.5, '#a3e635', '#4d7c0f', '#ecfccb');
    } else if (poseKind === 'tail' && poseStage === 2) {
      p.ellipse(45, 10, 4.4, 3.5, '#b45309', '#451a03', '#f59e0b');
      p.thickLine(48, 12, 55, 20, '#fef9c3');
      p.ellipse(56, 22, 2.7, 2.7, '#a3e635', '#4d7c0f', '#ecfccb');
    } else {
      p.ellipse(31, 12, 4.3, 3.5, '#b45309', '#451a03', '#f59e0b');
      p.thickLine(34, 12, 42, 16, '#fef9c3');
      p.ellipse(43, 18, 2.2, 2.2, '#a3e635', '#4d7c0f', '#ecfccb');
    }

    // Near/Right Arm (shorter proportional arm emerging from LOWER/RIGHT side of prosoma)
    const rReach = poseKind === 'rclaw' ? (poseStage === 0 ? -4 : poseStage === 1 ? 10 : 3.5) : 0;
    const rOpen = poseKind === 'rclaw' ? (poseStage === 0 ? 4.1 : poseStage === 1 ? 0.5 : 1.8) : 2.1;
    const rShoulderX = 46;
    const rShoulderY = 42;
    const rElbowX = 49 + rReach * 0.3;
    const rElbowY = 51;
    const rWristX = 55 + rReach * 0.85;
    const rWristY = 49;
    p.thickLine(rShoulderX, rShoulderY, rElbowX, rElbowY, poseKind === 'rclaw' ? '#a8a29e' : '#78716c');
    p.thickLine(rElbowX, rElbowY, rWristX, rWristY, poseKind === 'rclaw' ? '#d6d3d1' : '#78716c');
    p.ellipseAng(rWristX + 3, rWristY, 4.4, 2.9, 0.08, '#78716c', '#292524', '#d6d3d1');
    p.thickLine(rWristX + 5, rWristY - 1, rWristX + 11, rWristY - 1 - rOpen, poseKind === 'rclaw' ? '#fef9c3' : '#d6d3d1');
    p.thickLine(rWristX + 5, rWristY + 1, rWristX + 11, rWristY + 1 + rOpen, '#a8a29e');

    // Near-side 4 compact jointed arachnid legs (clearly behind near shoulder)
    for (let l = 0; l < 4; l++) {
      const lx = 24 + l * 5.5;
      const off = l % 2 === 0 ? stepB : stepA;
      drawJointedLeg(p, lx, 43, lx - 2, 47, lx - 5 + off, 52, '#57534e', '#292524', true);
    }
    p.applyOutline('#12100e');
    return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
  }

  if (defId === 'i_tarantula') {
    // Tarantula: plump velvety russet-chestnut abdomen with bristle highlights, sculpted cephalothorax with
    // clustered glossy eyes & twin fangs, and 8 thick furry orange-knee-banded spider legs!
    const p = new PixBuf(76, 48);
    // Far-side 4 arched hairy spider legs
    for (let l = 0; l < 4; l++) {
      const lx = 30 + l * 6;
      const off = l % 2 === 0 ? stepA : stepB;
      const kx = lx - 4 + l * 2;
      const ky = 11;
      drawJointedLeg(p, lx, 22, kx, ky, kx - 5 + off, 20, '#451a03', '#292524', true);
      p.set(kx, ky, '#f97316');
    }
    // Plump fuzzy abdomen with warm dorsal stripe & bristle highlights
    p.ellipseAng(21, 25, 13.0, 10.2, -0.1, '#7c3f1c', '#3b1908', '#c2855c');
    p.ellipse(20, 23, 7, 4.2, '#9a5126', '#5c2808', '#d99b6e');
    if (hasUnitUpg) {
      // Silvery spiderweb pattern etched naturally on dorsal abdomen
      const wx = 19.5;
      const wy = 23.0;
      const spokeAngs = [0, 1, 2, 3, 4, 5].map((k) => (k * Math.PI) / 3);
      const outerPts = spokeAngs.map((a) => [wx + Math.cos(a) * 8.2, wy + Math.sin(a) * 6.0] as const);
      const innerPts = spokeAngs.map((a) => [wx + Math.cos(a) * 4.3, wy + Math.sin(a) * 3.2] as const);
      for (let k = 0; k < 6; k++) {
        const nk = (k + 1) % 6;
        p.line(wx, wy, outerPts[k][0], outerPts[k][1], '#e2e8f0');
        p.line(outerPts[k][0], outerPts[k][1], outerPts[nk][0], outerPts[nk][1], '#cbd5e1');
        p.line(innerPts[k][0], innerPts[k][1], innerPts[nk][0], innerPts[nk][1], '#f8fafc');
      }
      p.set(wx, wy, '#ffffff');
    } else {
      // Fine hair flecks on abdomen
      for (const [hx, hy] of [
        [14, 20],
        [19, 17],
        [25, 19],
        [15, 29],
        [23, 30],
      ]) {
        p.set(hx, hy, '#eab308');
      }
    }
    // Cephalothorax (prosoma) with team carapace patch
    p.ellipse(40, 25, 8.8, 7.2, '#5c2808', '#291509', '#9a5126');
    p.ellipse(39, 24, 4.8, 3.6, saddleCol, saddleShade, team.flagHi);
    // Clustered glossy spider eyes + curved chelicerae fangs + fuzzy pedipalps
    p.rect(46, 22, 2, 2, '#facc15');
    p.rect(48, 24, 2, 2, '#fde047');
    p.set(45, 24, '#ffffff');
    p.thickLine(48, 26, 52, 31, hasUnitUpg ? '#f8fafc' : '#d6d3d1');
    p.thickLine(49, 24, 55, 26, '#78350f');
    p.line(55, 26, 57, 30, '#f97316');
    // Near-side 4 thick furry red-knee tarantula legs
    for (let l = 0; l < 4; l++) {
      const lx = 32 + l * 6;
      const off = l % 2 === 0 ? stepB : stepA;
      const kx = lx - 4 + l * 3;
      const ky = 37;
      drawJointedLeg(p, lx, 30, kx, ky, kx - 6 + off, 43, '#78350f', '#292524', true);
      p.rect(kx - 1, ky - 1, 2, 2, '#fb923c'); // red-knee tarantula joint band!
    }
    p.applyOutline('#16110e');
    return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
  }

  if (defId === 'i_queen') {
    // Queen Bee: regal elongated honey-gold & velvet-black abdomen with stinger, plush golden thorax with
    // royal team mantle, 4 shimmering veined honey-tinted wings, big bee eyes, ruby royal crown & 6 legs
    const p = new PixBuf(84, 54);
    // Needle stinger + long regal banded abdomen
    p.thickLine(6, 30, 12, 30, '#fef9c3');
    p.bandedEllipseAng(
      25,
      30,
      16.5,
      9.5,
      -0.05,
      '#facc15',
      '#a16207',
      '#fef08a',
      '#1c1917',
      '#09090b',
      [14, 20, 26, 32, 37],
      3
    );
    p.line(15, 24, 36, 23, '#fef9c3');
    // Plush fuzzy thorax + royal team mantle
    p.ellipse(47, 28, 8.2, 7.6, '#d97706', '#78350f', '#fde047');
    p.ellipse(47, 27, 5.2, 4.8, saddleCol, saddleShade, team.flagHi);
    // 4 large shimmering veined wings (hindwing + forewing, animated flap)
    drawVeinedWing(p, 31, 17 + flapDy, 14.5, 4.6, 0.28, 'rgba(254, 249, 195, 0.72)', '#ffffff', '#94a3b8');
    drawVeinedWing(p, 28, 10 + flapDy, 18.0, 5.4, 0.16, 'rgba(241, 245, 249, 0.84)', '#ffffff', '#94a3b8');
    // Royal head with glossy compound eye + antennae
    p.ellipse(58, 28, 6.2, 6.0, '#facc15', '#b45309', '#fef08a');
    p.ellipseAng(60, 28, 2.8, 3.8, -0.15, '#1c1917', '#09090b', '#44403c');
    p.set(59.5, 26, '#ffffff');
    p.line(61, 23, 66, 17, '#1c1917');
    p.line(66, 17, 71, 19, '#292524');
    p.line(59, 22, 62, 16, '#1c1917');
    // Royal golden 3-point crown with glowing ruby center gem!
    p.rect(53, 19, 10, 3, '#eab308');
    p.rect(53, 16, 2, 3, '#fde047');
    p.rect(57, 15, 3, 4, '#fde047');
    p.rect(61, 16, 2, 3, '#fde047');
    p.set(58, 19, '#ef4444');
    p.set(58, 15, '#fef9c3');
    // 6 jointed royal bee legs
    drawJointedLeg(p, 42, 35, 38, 41, 32, 46, '#a16207', '#292524', true);
    drawJointedLeg(p, 47, 36, 46, 42, 42, 47, '#a16207', '#292524', true);
    drawJointedLeg(p, 52, 35, 54, 41, 52, 46, '#a16207', '#292524', true);
    p.applyOutline('#181205');
    return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
  }

  return null;
}

function parseBiteStage(pose: string): { kind: 'bite' | 'tail' | 'spit' | 'tongue' | 'pinch' | 'leap' | 'swim' | 'idle'; stage: number; isSwim: boolean } {
  const isSwim = pose === 'swim' || pose.startsWith('swim_');
  const base = pose.startsWith('swim_') ? pose.slice(5) : pose;
  if (base === 'swim') return { kind: 'swim', stage: 0, isSwim: true };
  if (base.startsWith('bite_')) return { kind: 'bite', stage: Number(base.split('_')[1] ?? '1'), isSwim };
  if (base.startsWith('tail_')) return { kind: 'tail', stage: Number(base.split('_')[1] ?? '1'), isSwim };
  if (base.startsWith('spit_')) return { kind: 'spit', stage: Number(base.split('_')[1] ?? '1'), isSwim };
  if (base.startsWith('tongue_')) return { kind: 'tongue', stage: Number(base.split('_')[1] ?? '1'), isSwim };
  if (base.startsWith('pinch_')) return { kind: 'pinch', stage: Number(base.split('_')[1] ?? '0'), isSwim };
  if (base.startsWith('leap_')) return { kind: 'leap', stage: Number(base.split('_')[1] ?? '1'), isSwim };
  return { kind: 'idle', stage: 0, isSwim };
}

function buildReptileUnitSprite(
  defId: string,
  team: TeamPalette,
  frame: number,
  dir: SpriteDir = 'E',
  pose = 'idle',
  upgMask = 0
): SpriteCacheEntry | null {
  const hasUnitUpg = (upgMask & 1) !== 0;
  const hasRaceUpg = (upgMask & 2) !== 0;
  const saddleCol = hasRaceUpg ? team.flagHi : team.flag;
  const saddleShade = hasRaceUpg ? '#b45309' : team.trimDark;
  const wave = frame > 0 ? Math.sin(((frame - 1) / 8) * Math.PI * 2) : 0;
  const fastWave = frame > 0 ? Math.sin(((frame - 1) / 4) * Math.PI * 2) : 0;
  const stepA = wave * 1.9;
  const stepB = -stepA;
  const flapDy = wave * 4.2;
  const parsedPose = parseBiteStage(pose);

  // 3D ground-plane heading: E=0, NE=-45deg, N=-90deg, SE=+45deg, S=+90deg
  const dirAngle =
    dir === 'E'
      ? 0
      : dir === 'N'
      ? -Math.PI / 2
      : dir === 'S'
      ? Math.PI / 2
      : dir === 'NE'
      ? -Math.PI * 0.25
      : Math.PI * 0.25;
  const cos = Math.cos(dirAngle);
  const sin = Math.sin(dirAngle);
  const ySquash = 0.90;
  const uLift = 0.66;
  const gx = (f: number, s: number) => cos * f - sin * s;
  const gy = (f: number, s: number) => sin * f + cos * s;

  const isVertical = dir === 'N' || dir === 'S';
  const dim: [number, number] =
    defId === 'r_trex'
      ? isVertical
        ? [98, 128]
        : [128, 96]
      : defId === 'r_anaconda'
      ? isVertical
        ? [88, 120]
        : [120, 86]
      : defId === 'r_komodo'
      ? isVertical
        ? [68, 94]
        : [94, 58]
      : defId === 'r_croc'
      ? isVertical
        ? [64, 90]
        : [90, 54]
      : defId === 'r_tortoise'
      ? isVertical
        ? [68, 76]
        : [78, 62]
      : defId === 'r_devil'
      ? isVertical
        ? [64, 74]
        : [76, 54]
      : defId === 'r_chameleon'
      ? isVertical
        ? [52, 68]
        : [68, 50]
      : defId === 'r_cobra'
      ? isVertical
        ? [64, 82]
        : [78, 62]
      : defId === 'r_draco'
      ? isVertical
        ? [62, 74]
        : [74, 62]
      : isVertical
      ? [48, 64]
      : [64, 42]; // r_worker

  const p = new PixBuf(dim[0], dim[1]);
  const cx =
    defId === 'r_trex' && dir === 'E'
      ? p.w * 0.5 + 5
      : defId === 'r_croc' && dir === 'E'
      ? p.w * 0.5 + 2
      : defId === 'r_komodo' && dir === 'E'
      ? p.w * 0.5 + 3
      : defId === 'r_cobra' && dir === 'E'
      ? p.w * 0.5 + 5
      : defId === 'r_anaconda' && dir === 'E'
      ? p.w * 0.5 + 8
      : p.w * 0.5;
  const cy =
    defId === 'r_trex'
      ? dir === 'S'
        ? p.h * 0.5 + 12
        : dir === 'N'
        ? p.h * 0.5 + 16
        : p.h * 0.5 + 14
      : defId === 'r_anaconda'
      ? dir === 'S'
        ? p.h * 0.5 + 11
        : dir === 'N'
        ? p.h * 0.5 + 16
        : p.h * 0.5 + 14
      : defId === 'r_cobra'
      ? dir === 'S'
        ? p.h * 0.5 + 11
        : dir === 'N'
        ? p.h * 0.5 + 13
        : p.h * 0.5 + 12
      : defId === 'r_tortoise' || defId === 'r_chameleon'
      ? p.h * 0.5 + 7
      : defId === 'r_devil'
      ? p.h * 0.5 + 5
      : p.h * 0.5 + 4;

  const proj = (f: number, s: number, u: number): [number, number] => [
    cx + gx(f, s),
    cy + gy(f, s) * ySquash - u * uLift,
  ];
  const depthOf = (f: number, s: number, u: number, bias = 0) => gy(f, s) * ySquash + u * 0.1 + bias;
  const screenAng = Math.atan2(sin * ySquash, cos);
  const fScreen = Math.hypot(cos, sin * ySquash);

  const projEll = (
    f: number,
    s: number,
    u: number,
    rf: number,
    rs: number,
    ru: number,
    col: string,
    shade?: string,
    hi?: string
  ) => {
    const [x, y] = proj(f, s, u);
    const rx = Math.max(rf * fScreen, Math.abs(sin) * ru * 0.68);
    const ry = Math.hypot(rs * sin, Math.max(rs * ySquash, ru * 0.68) * cos);
    p.ellipseAng(x, y, rx, ry, screenAng, col, shade, hi);
  };

  type DrawCmd = { depth: number; draw: () => void };
  const cmds: DrawCmd[] = [];
  const push = (depth: number, draw: () => void) => cmds.push({ depth, draw });

  const poly3D = (
    pts: Array<[number, number, number]>,
    col: string,
    shade?: string,
    hi?: string,
    bias = 0
  ) => {
    let af = 0;
    let as = 0;
    let au = 0;
    for (const [f, s, u] of pts) {
      af += f;
      as += s;
      au += u;
    }
    const n = pts.length || 1;
    push(depthOf(af / n, as / n, au / n, bias), () => {
      p.poly(
        pts.map(([f, s, u]) => proj(f, s, u)),
        col,
        shade,
        hi
      );
    });
  };

  // Continuous, smooth 3-pass shaded spline ribbon (zero beaded balls-of-color seams!)
  type RibbonNode = [number, number, number, number]; // [f, s, u, radius]
  const addSmoothRibbon = (
    nodes: RibbonNode[],
    col: string,
    shade: string,
    hi: string,
    options?: {
      bandCol?: string;
      bandShade?: string;
      bandPositions?: number[];
      bandWidth?: number;
      bias?: number;
      splitLoopByDepth?: boolean;
      anacondaSpots?: { blotchCol: string; ocelliCol: string; count?: number };
    }
  ) => {
    if (nodes.length < 2) return;
    const samples: Array<{ f: number; s: number; u: number; r: number; t: number; d: number }> = [];
    const totalSegs = nodes.length - 1;
    for (let seg = 0; seg < totalSegs; seg++) {
      const [f0, s0, u0, r0] = nodes[seg];
      const [f1, s1, u1, r1] = nodes[seg + 1];
      const [x0, y0] = proj(f0, s0, u0);
      const [x1, y1] = proj(f1, s1, u1);
      const dist = Math.hypot(x1 - x0, y1 - y0);
      const sub = Math.max(6, Math.ceil(dist * 2.2));
      const startI = seg === 0 ? 0 : 1;
      for (let i = startI; i <= sub; i++) {
        const lt = i / sub;
        const ft = f0 + (f1 - f0) * lt;
        const st = s0 + (s1 - s0) * lt;
        const ut = u0 + (u1 - u0) * lt;
        const rt = r0 + (r1 - r0) * lt;
        const gt = (seg + lt) / totalSegs;
        samples.push({ f: ft, s: st, u: ut, r: rt, t: gt, d: depthOf(ft, st, ut, options?.bias ?? 0) });
      }
    }
    if (samples.length < 2) return;

    const drawChunk = (chunk: typeof samples, chunkDepth: number) => {
      push(chunkDepth, () => {
        // Pass 1: Continuous shaded outer silhouette
        for (const smp of chunk) {
          const [x, y] = proj(smp.f, smp.s, smp.u);
          p.ellipse(x, y, smp.r, Math.max(0.65, smp.r * 0.90), shade);
        }
        // Pass 2: Main sleek body tone shifted subtly toward top-left light
        for (const smp of chunk) {
          if (smp.r < 0.75) continue;
          const [x, y] = proj(smp.f, smp.s, smp.u);
          p.ellipse(
            x - smp.r * 0.14,
            y - smp.r * 0.22,
            smp.r * 0.82,
            Math.max(0.55, smp.r * 0.74),
            col
          );
        }
        // Pass 3: Smooth dorsal crest highlight along upper ridge
        for (const smp of chunk) {
          if (smp.r < 1.15) continue;
          const [x, y] = proj(smp.f, smp.s, smp.u);
          p.ellipse(
            x - smp.r * 0.28,
            y - smp.r * 0.42,
            smp.r * 0.44,
            Math.max(0.45, smp.r * 0.36),
            hi
          );
        }
        // Pass 4: Optional crisp transverse scale bands across the spine normal (never beaded balls!)
        if (options?.bandCol && options.bandPositions && options.bandPositions.length > 0) {
          const bw = options.bandWidth ?? 0.032;
          for (const smp of chunk) {
            if (smp.r < 1.0) continue;
            const inBand = options.bandPositions.some((bp) => Math.abs(smp.t - bp) <= bw);
            if (!inBand) continue;
            const [x, y] = proj(smp.f, smp.s, smp.u);
            p.ellipse(x, y, smp.r * 0.92, Math.max(0.6, smp.r * 0.82), options.bandCol, options.bandShade ?? shade);
          }
        }
        // Pass 5: Authentic staggered dorsal blackish-brown oval blotches & side ocelli for Anaconda
        if (options?.anacondaSpots) {
          const { blotchCol, ocelliCol, count = 11 } = options.anacondaSpots;
          for (let k = 1; k <= count; k++) {
            const targetT = k / (count + 1);
            let best: (typeof samples)[number] | null = null;
            let bestDiff = 0.025;
            for (const smp of chunk) {
              const diff = Math.abs(smp.t - targetT);
              if (diff < bestDiff) {
                bestDiff = diff;
                best = smp;
              }
            }
            if (!best || best.r < 1.1) continue;
            const [x, y] = proj(best.f, best.s, best.u);
            const stagger = (k % 2 === 0 ? 1 : -1) * best.r * 0.18;
            p.ellipse(
              x + stagger,
              y - best.r * 0.34,
              best.r * 0.68,
              Math.max(0.7, best.r * 0.46),
              blotchCol,
              shade
            );
            if (best.r >= 1.8) {
              const flankX = x - stagger * 1.4;
              const flankY = y + best.r * 0.24;
              p.ellipse(flankX, flankY, best.r * 0.36, Math.max(0.6, best.r * 0.30), blotchCol);
              p.ellipse(flankX, flankY, best.r * 0.19, Math.max(0.4, best.r * 0.16), ocelliCol);
            }
          }
        }
      });
    };

    if (options?.splitLoopByDepth) {
      // Split into depth-monotonic sub-runs so overlapping loops occlude cleanly while remaining silky smooth
      let start = 0;
      let prevDir = 0;
      for (let i = 1; i < samples.length; i++) {
        const diff = samples[i].d - samples[i - 1].d;
        const curDir = Math.abs(diff) < 0.06 ? prevDir : diff > 0 ? 1 : -1;
        if (prevDir !== 0 && curDir !== 0 && curDir !== prevDir && i - start >= 4) {
          const slice = samples.slice(start, i + 1);
          const avgD = slice.reduce((acc, s) => acc + s.d, 0) / slice.length;
          drawChunk(slice, avgD);
          start = i;
        }
        if (curDir !== 0) prevDir = curDir;
      }
      const tailSlice = samples.slice(start);
      if (tailSlice.length > 0) {
        const avgD = tailSlice.reduce((acc, s) => acc + s.d, 0) / tailSlice.length;
        drawChunk(tailSlice, avgD);
      }
    } else {
      const avgD = samples.reduce((acc, s) => acc + s.d, 0) / samples.length;
      drawChunk(samples, avgD);
    }
  };

  const addSprawlLeg = (
    fHip: number,
    sHip: number,
    uHip: number,
    fKnee: number,
    sKnee: number,
    uKnee: number,
    fFoot: number,
    sFoot: number,
    uFoot: number,
    rHip: number,
    rKnee: number,
    rFoot: number,
    col: string,
    shade: string,
    hi: string,
    footStyle: 'geckoPads' | 'claws' | 'stump' | 'mitten',
    padCol = '#fef9c3'
  ) => {
    addSmoothRibbon(
      [
        [fHip, sHip, uHip, rHip],
        [fKnee, sKnee, uKnee, rKnee],
        [fFoot, sFoot, uFoot, rFoot],
      ],
      col,
      shade,
      hi
    );
    const sideSign = sFoot >= 0 ? 1 : -1;
    push(depthOf(fFoot, sFoot, uFoot, 0.45), () => {
      const [fx, fy] = proj(fFoot, sFoot, uFoot);
      if (footStyle === 'geckoPads') {
        for (const [df, ds] of [
          [2.0, sideSign * 0.3],
          [1.3, sideSign * 1.8],
          [-0.4, sideSign * 2.0],
        ] as const) {
          const [tx, ty] = proj(fFoot + df, sFoot + ds, uFoot);
          p.line(fx, fy, tx, ty, col);
          p.ellipse(tx, ty, 1.25, 1.05, padCol, col);
        }
      } else if (footStyle === 'claws') {
        for (const [df, ds] of [
          [2.2, sideSign * 0.2],
          [1.5, sideSign * 1.5],
          [0.1, sideSign * 1.9],
        ] as const) {
          const [tx, ty] = proj(fFoot + df, sFoot + ds, uFoot);
          p.line(fx, fy, tx, ty, padCol);
        }
      } else if (footStyle === 'stump') {
        p.ellipse(fx, fy, rFoot + 0.7, rFoot + 0.5, col, shade, hi);
        for (const [df, ds] of [
          [1.7, -0.5 * sideSign],
          [2.0, 0.7 * sideSign],
          [1.0, 1.7 * sideSign],
        ] as const) {
          const [nx, ny] = proj(fFoot + df, sFoot + ds, uFoot);
          p.rect(nx - 0.5, ny - 0.5, 1.4, 1.4, padCol);
        }
      } else {
        const [ax, ay] = proj(fFoot + 1.8, sFoot + sideSign * 0.4, uFoot);
        const [bx, by] = proj(fFoot - 1.4, sFoot + sideSign * 1.2, uFoot);
        p.thickLine(fx, fy, ax, ay, padCol);
        p.thickLine(fx, fy, bx, by, col);
      }
    });
  };

  const addThorn = (f: number, s: number, u: number, df: number, ds: number, du: number, baseCol: string, tipCol: string, bias = 0.2) => {
    push(depthOf(f, s, u, bias), () => {
      const [x0, y0] = proj(f, s, u);
      const [x1, y1] = proj(f + df, s + ds, u + du);
      const [xL, yL] = proj(f - 0.9, s - 0.9, u);
      const [xR, yR] = proj(f + 0.9, s + 0.9, u);
      p.poly(
        [
          [xL, yL],
          [x1, y1],
          [xR, yR],
        ],
        baseCol
      );
      p.line((x0 + x1) * 0.5, (y0 + y1) * 0.5, x1, y1, tipCol);
    });
  };

  const outlineCol =
    defId === 'r_anaconda'
      ? '#0a1f05'
      : defId === 'r_komodo'
      ? '#141210'
      : defId === 'r_devil'
      ? '#261406'
      : defId === 'r_draco'
      ? '#171d08'
      : defId === 'r_trex'
      ? '#091807'
      : '#071b11';

  // ================= 1. GECKO (r_worker) =================
  // Compact emerald Madagascar Day Gecko with short tucked toe-padded legs & silky tapered ringed tail!
  if (defId === 'r_worker') {
    const body = '#22c55e';
    const shade = '#15803d';
    const hi = '#86efac';
    const belly = '#fef9c3';
    const spotCol = '#ef4444';
    const tailWag = frame > 0 ? wave * 2.4 : 0;
    const isChomping = parsedPose.kind === 'pinch';
    const headDip = isChomping ? (parsedPose.stage === 0 ? 1.2 : -1.1) : 0;
    const geckoJaw = isChomping ? (parsedPose.stage === 0 ? 3.2 : 0.15) : 0;

    // 4 short tucked gecko legs with fanned adhesive toe-pads
    addSprawlLeg(4.2, -3.0, 3.2, 6.2, -5.6, 2.4, 8.2 + stepA * 0.65, -7.6, 0, 1.9, 1.5, 1.25, body, shade, hi, 'geckoPads', '#bbf7d0');
    addSprawlLeg(4.2, 3.0, 3.2, 6.2, 5.6, 2.4, 8.2 + stepB * 0.65, 7.6, 0, 1.9, 1.5, 1.25, body, shade, hi, 'geckoPads', '#bbf7d0');
    addSprawlLeg(-5.2, -3.0, 3.2, -7.0, -5.8, 2.4, -6.6 + stepB * 0.65, -7.8, 0, 2.0, 1.5, 1.25, body, shade, hi, 'geckoPads', '#bbf7d0');
    addSprawlLeg(-5.2, 3.0, 3.2, -7.0, 5.8, 2.4, -6.6 + stepA * 0.65, 7.8, 0, 2.0, 1.5, 1.25, body, shade, hi, 'geckoPads', '#bbf7d0');

    // Smooth continuous carrot-tapered tail with subtle teal/coral Day Gecko bands
    addSmoothRibbon(
      [
        [-7.5, 0, 5.0, 3.2],
        [-12.5, tailWag * 0.4 + 1.2, 4.8, 2.5],
        [-17.5, tailWag * 0.8 + 1.5, 4.9, 1.7],
        [-22.5, tailWag * 1.1 - 0.4, 5.2, 0.75],
      ],
      body,
      shade,
      hi,
      { bandCol: '#14b8a6', bandPositions: [0.46, 0.72], bandWidth: 0.05 }
    );

    // Sleek flattened gecko torso + crimson dorsal spots + team shoulder harness
    push(depthOf(0, 0, 5), () => {
      projEll(0, 0, 3.8, 8.5, 4.2, 3.0, belly, shade, belly);
      projEll(-0.5, 0, 5.2, 8.8, 4.5, 3.6, body, shade, hi);
      projEll(3.2, 0, 7.0, 3.2, 3.6, 2.5, team.flag, team.trimDark, team.flagHi);
      for (const [sf, ss] of [
        [-4.5, 0],
        [-2.0, -1.2],
        [-1.0, 1.2],
        [0.4, 0],
      ] as const) {
        const [rx, ry] = proj(sf, ss, 8.2);
        p.rect(rx - 0.5, ry - 0.5, 1.6, 1.4, spotCol);
      }
    });

    // Tapered triangular gecko head with articulated lower jaw for chomping when harvesting & building!
    push(depthOf(12.5, 0, 6.0 + headDip), () => {
      projEll(8.2, 0, 5.6 + headDip * 0.4, 3.4, 3.2, 2.9, body, shade, hi);
      if (geckoJaw > 0.5) {
        projEll(15.6, 0, 3.6 + headDip - geckoJaw * 0.95, 3.9, 2.2, 1.3, belly, shade, '#ffffff');
        const [mx, my] = proj(15.2, 0, 5.1 + headDip - geckoJaw * 0.35);
        p.ellipse(mx, my, 2.9, 1.7, '#e11d48', '#881337');
      }
      projEll(12.5, 0, 6.2 + headDip + geckoJaw * 0.25, 4.5, 4.1, 3.4, body, shade, hi);
      projEll(17.2, 0, 5.5 + headDip + geckoJaw * 0.45, 3.4, 2.6, 2.3, body, shade, hi);
      if (geckoJaw > 0.5) {
        for (const side of [-1, 1]) {
          for (let t = 0; t < 3; t++) {
            const tf = 15.0 + t * 1.5;
            const [ux, uy] = proj(tf, side * 1.9, 4.4 + headDip + geckoJaw * 0.38);
            p.set(ux, uy, '#fef9c3');
            const [lx, ly] = proj(tf + 0.4, side * 1.6, 4.1 + headDip - geckoJaw * 0.72);
            p.set(lx, ly, '#fef9c3');
          }
        }
      }
      const [nx, ny] = proj(19.6, 0, 5.5 + headDip + geckoJaw * 0.45);
      p.set(nx, ny, '#14532d');
      for (const side of [-1, 1]) {
        const [st0x, st0y] = proj(13.8, side * 3.0, 6.8 + headDip + geckoJaw * 0.3);
        const [st1x, st1y] = proj(18.0, side * 1.9, 6.1 + headDip + geckoJaw * 0.42);
        p.line(st0x, st0y, st1x, st1y, spotCol);
        const [ex, ey] = proj(13.2, side * 3.2, 7.5 + headDip + geckoJaw * 0.2);
        p.ellipse(ex, ey, 1.8, 1.8, '#facc15', '#ca8a04', '#fef9c3');
        p.line(ex, ey - 1, ex, ey + 1, '#09090b');
        p.set(ex - 0.5, ey - 0.6, '#ffffff');
      }
    });
  }

  // ================= 2. ALLIGATOR (r_croc) =================
  // American Alligator: dark charcoal-olive armored hide, short clawed legs,
  // broad rounded U-shaped snout (upper teeth visible over lower jaw), & heavy ridged tail!
  else if (defId === 'r_croc') {
    const body = hasUnitUpg ? '#2d3b26' : '#38462c';
    const shade = '#13190e';
    const scute = hasUnitUpg ? '#475569' : '#222b1a';
    const hi = hasUnitUpg ? '#94a3b8' : '#6f8759';
    const belly = '#e4dfc1';
    const isSwim = parsedPose.isSwim;
    const swimDrop = isSwim ? -2.8 : 0;
    const jawOpen =
      parsedPose.kind === 'bite' ? (parsedPose.stage === 0 ? 4.8 : parsedPose.stage === 1 ? 0.6 : 1.8) : 0;
    const tailWag = isSwim ? wave * 5.2 : frame > 0 ? wave * 3.6 : 0;

    // 4 short low-slung muscular clawed legs (hidden below waterline while swimming)
    if (!isSwim) {
      addSprawlLeg(7.5, -5.2, 3.2, 9.5, -7.8, 2.4, 11.2 + stepA * 0.7, -9.8, 0, 2.7, 2.1, 1.7, body, shade, hi, 'claws');
      addSprawlLeg(7.5, 5.2, 3.2, 9.5, 7.8, 2.4, 11.2 + stepB * 0.7, 9.8, 0, 2.7, 2.1, 1.7, body, shade, hi, 'claws');
      addSprawlLeg(-8.5, -5.2, 3.2, -10.5, -8.2, 2.4, -9.8 + stepB * 0.7, -10.2, 0, 3.0, 2.3, 1.8, body, shade, hi, 'claws');
      addSprawlLeg(-8.5, 5.2, 3.2, -10.5, 8.2, 2.4, -9.8 + stepA * 0.7, 10.2, 0, 3.0, 2.3, 1.8, body, shade, hi, 'claws');
    }

    // Smooth continuous heavy armored swimming tail + double scute ridge
    addSmoothRibbon(
      [
        [-11, 0, 5.2 + swimDrop, 5.1],
        [-18.5, tailWag * 0.35, 4.7 + swimDrop, 4.0],
        [-26.5, tailWag * 0.8, 4.1 + swimDrop, 2.7],
        [-34.5, tailWag * 1.2, 3.5 + swimDrop, 0.95],
      ],
      body,
      shade,
      hi,
      { bandCol: scute, bandPositions: [0.22, 0.48, 0.74], bandWidth: 0.03 }
    );
    for (let i = 0; i < 6; i++) {
      const tf = -12 - i * 3.5;
      const ts = tailWag * ((i + 1) / 6);
      const tu = 8.0 - i * 0.45 + swimDrop;
      addThorn(tf, ts, tu, -0.9, 0, 2.7 - i * 0.2, scute, hi, 0.35);
    }

    // Broad heavily armored alligator torso + dorsal osteoderm scutes + team saddle
    push(depthOf(0, 0, 5.5 + swimDrop), () => {
      if (!isSwim) {
        projEll(0, 0, 3.6, 13.0, 7.2, 3.8, belly, shade, belly);
      }
      projEll(0, 0, 5.8 + swimDrop, 13.6, 7.4, isSwim ? 4.4 : 5.4, body, shade, hi);
      projEll(4.6, 0, 9.2 + swimDrop, 4.4, 5.5, 3.0, saddleCol, saddleShade, team.flagHi);
      for (const sf of [-8.8, -4.5, -0.2, 8.4]) {
        for (const ss of [-2.4, 2.4]) {
          const [ox, oy] = proj(sf, ss, 10.2 + swimDrop);
          p.ellipse(ox, oy, 1.9, 1.3, scute, shade, hi);
        }
      }
    });

    // Broad U-shaped American Alligator skull, heavy brow ridges, dark-olive upper jaw overbite!
    push(depthOf(18, 0, 6.8 + swimDrop * 0.7), () => {
      projEll(21.2, 0, 3.4 + swimDrop * 0.7 - jawOpen * 0.85, 7.8, 4.1, 2.2, scute, shade, body);
      if (jawOpen > 1.0) {
        const [gx0, gy0] = proj(20.0, 0, 5.0 + swimDrop * 0.7 - jawOpen * 0.3);
        p.ellipse(gx0, gy0, 5.2, 2.5, '#be123c', '#881337');
      }
      projEll(15.2, 0, 7.4 + swimDrop * 0.7, 5.6, 5.4, 4.2, body, shade, hi);
      projEll(22.6, 0, 6.5 + swimDrop * 0.7 + jawOpen * 0.35, 6.8, 4.6, 2.9, body, shade, hi);
      projEll(27.8, 0, 6.8 + swimDrop * 0.7 + jawOpen * 0.35, 2.6, 3.2, 2.1, scute, shade, hi);
      const [nL, nLy] = proj(28.5, -1.3, 7.6 + swimDrop * 0.7 + jawOpen * 0.35);
      const [nR, nRy] = proj(28.5, 1.3, 7.6 + swimDrop * 0.7 + jawOpen * 0.35);
      p.set(nL, nLy, '#09090b');
      p.set(nR, nRy, '#09090b');

      for (const side of [-1, 1]) {
        for (let t = 0; t < 5; t++) {
          const tf = 17.8 + t * 2.2;
          const [ux, uy] = proj(tf, side * 4.0, 5.0 + swimDrop * 0.7 + jawOpen * 0.25);
          p.set(ux, uy, '#fef9c3');
          if (jawOpen > 1.2) {
            const [lx, ly] = proj(tf + 0.7, side * 3.4, 4.1 + swimDrop * 0.7 - jawOpen * 0.6);
            p.set(lx, ly, '#fef9c3');
          }
        }
        const [bx, by] = proj(15.6, side * 3.4, 10.2 + swimDrop * 0.7);
        p.ellipse(bx, by, 2.3, 1.9, scute, shade, hi);
        const [ex, ey] = proj(15.9, side * 3.4, 9.6 + swimDrop * 0.7);
        p.ellipse(ex, ey, 1.7, 1.5, '#eab308', '#854d0e', '#fef9c3');
        p.line(ex, ey - 1, ex, ey + 1, '#09090b');
      }
    });
  }

  // ================= 3. SPITTING COBRA (r_cobra) =================
  // Larger fierce viper/elapid head + smooth continuous banded snake body:
  // - Sitting still (frame === 0): curled sleekly into a grounded spiral coil
  // - Walking (frame > 0): uncoiled & actively slithering in an undulating S-wave!
  else if (defId === 'r_cobra') {
    const body = hasUnitUpg ? '#334155' : '#16a34a';
    const dark = hasUnitUpg ? '#0f172a' : '#14532d';
    const band = hasUnitUpg ? '#09090b' : '#18181b';
    const hi = hasUnitUpg ? '#94a3b8' : '#86efac';
    const cream = hasUnitUpg ? '#e2e8f0' : '#fef3c7';
    const hoodCol = hasUnitUpg ? '#475569' : '#22c55e';
    const isMoving = frame > 0;
    const walkPhase = isMoving ? ((frame - 1) / 8) * Math.PI * 2 : 0;
    const sway = isMoving ? Math.sin(walkPhase) * 2.2 : 0;
    const spitPose = parsedPose.kind === 'spit';

    if (!isMoving) {
      // SITTING STILL (frame === 0): sleek continuous coiled cobra spiral (NO balls of color!)
      const coilNodes: RibbonNode[] = [];
      const N = 24;
      for (let i = 0; i <= N; i++) {
        const t = i / N; // 0 = base at hood waist -> 1 = pointed tail tip on outside/front
        const ang = -0.35 + t * Math.PI * 3.1;
        const rad = 4.2 + t * 7.2;
        const cf = -2.5 + Math.cos(ang) * rad;
        const cs = Math.sin(ang) * rad * 0.90;
        const cu = 5.4 - t * 3.6;
        const r = 3.25 - t * 2.6;
        coilNodes.push([cf, cs, cu, Math.max(0.65, r)]);
      }
      addSmoothRibbon(coilNodes, body, dark, hi, {
        bandCol: band,
        bandShade: '#09090b',
        bandPositions: [0.14, 0.28, 0.42, 0.56, 0.70, 0.84],
        bandWidth: 0.022,
        splitLoopByDepth: true,
      });
    } else {
      // WALKING (frame > 0): uncoiled undulating S-wave slithering snake body!
      const slitherNodes: RibbonNode[] = [];
      const N = 18;
      for (let i = 0; i <= N; i++) {
        const t = i / N; // 0 = hood base -> 1 = whipping tail tip behind
        const sf = 2.0 - t * 30.0;
        const amp = 2.4 + Math.sin(t * Math.PI * 0.85) * 3.2;
        const ss = Math.sin(t * Math.PI * 2.35 - walkPhase) * amp;
        const su = 5.8 - Math.min(1, t * 2.2) * 3.6;
        const r = 3.25 - t * 2.65;
        slitherNodes.push([sf, ss, su, Math.max(0.6, r)]);
      }
      addSmoothRibbon(slitherNodes, body, dark, hi, {
        bandCol: band,
        bandShade: '#09090b',
        bandPositions: [0.14, 0.30, 0.46, 0.62, 0.78],
        bandWidth: 0.025,
      });
    }

    // Reared-up vertical snake neck + wide flared cervical hood
    const hoodW = spitPose ? 10.6 : 9.2;
    const baseF = isMoving ? 2.5 : 1.0;
    for (let h = 0; h <= 8; h++) {
      const t = h / 8;
      const hf = baseF + Math.sin(t * Math.PI * 0.68) * 6.8;
      const hu = 5.5 + t * 17.5;
      const hs = sway * t;
      const widthAtH = 3.6 + Math.sin(Math.pow(t, 0.76) * Math.PI) * (hoodW - 3.6);
      push(depthOf(hf, hs, hu, 0.5), () => {
        projEll(hf - 0.8, hs, hu, 2.9, widthAtH, 2.5, hoodCol, dark, hi);
        projEll(
          hf + 1.4,
          hs,
          hu,
          2.0,
          widthAtH * 0.74,
          2.1,
          h === 4 ? '#1c1917' : cream,
          h === 4 ? '#09090b' : '#eab308',
          '#ffffff'
        );
      });
    }
    // Team crest clasp & dorsal spectacle ocelli markings on hood back
    push(depthOf(baseF + 2.8, sway * 0.35, 11.5, 1.0), () => {
      projEll(baseF + 2.8, sway * 0.35, 11.5, 2.4, 3.6, 2.2, saddleCol, saddleShade, team.flagHi);
    });
    push(depthOf(baseF + 3.2, sway * 0.75, 18.2, 0.8), () => {
      for (const side of [-1, 1]) {
        const [ox, oy] = proj(baseF + 2.2, sway * 0.75 + side * 3.5, 18.2);
        p.ellipse(ox, oy, 2.1, 1.8, '#18181b');
        p.set(ox, oy, '#fef08a');
      }
      const [bx0, by0] = proj(baseF + 2.2, sway * 0.75 - 2.6, 17.7);
      const [bx1, by1] = proj(baseF + 2.2, sway * 0.75 + 2.6, 17.7);
      p.line(bx0, by0, bx1, by1, '#fef08a');
    });

    // LARGER, BOLDER Spitting Cobra Head + fierce supraorbital brow scales, glossy golden slit eyes, fangs & forked tongue
    const headBaseF = baseF + 9.2;
    push(depthOf(headBaseF + 2.0, sway, 24.8, 1.6), () => {
      // Broad wedge elapid crown
      projEll(headBaseF, sway, 24.8, 5.6, 5.2, 3.8, body, dark, hi);
      // Heavy protruding cobra snout & chin
      projEll(headBaseF + 4.8, sway, 24.2, 4.6, 3.7, 3.0, body, dark, hi);
      // Raised venomous supraorbital brow ridge + dark scale pattern
      for (const side of [-1, 1]) {
        const [br0x, br0y] = proj(headBaseF + 1.0, sway + side * 3.2, 26.8);
        const [br1x, br1y] = proj(headBaseF + 4.8, sway + side * 2.4, 26.2);
        p.thickLine(br0x, br0y, br1x, br1y, dark);
        const [ex, ey] = proj(headBaseF + 3.2, sway + side * 3.1, 25.4);
        p.ellipse(ex, ey, 1.9, 1.8, '#facc15', '#b45309', '#fef9c3');
        p.line(ex, ey - 1.1, ex, ey + 1.1, '#09090b');
        p.set(ex - 0.5, ey - 0.6, '#ffffff');
      }
      if (spitPose) {
        projEll(headBaseF + 5.2, sway, 21.8, 3.8, 2.8, 2.0, '#991b1b', '#450a0a');
        for (const side of [-1, 1]) {
          const [fx, fy] = proj(headBaseF + 7.2, sway + side * 1.6, 23.2);
          p.thickLine(fx, fy, fx, fy + 2.8, '#ffffff');
        }
        const [vx, vy] = proj(headBaseF + 10.2, sway, 23.0);
        p.ellipse(vx, vy, 2.3, 1.9, '#a3e635', '#4d7c0f', '#ecfccb');
      } else {
        const [t0x, t0y] = proj(headBaseF + 8.6, sway, 23.4);
        const [t1x, t1y] = proj(headBaseF + 12.8, sway, 23.2);
        const [t2x, t2y] = proj(headBaseF + 15.2, sway - 1.7, 23.8);
        const [t3x, t3y] = proj(headBaseF + 15.2, sway + 1.7, 22.8);
        p.thickLine(t0x, t0y, t1x, t1y, '#ef4444');
        p.line(t1x, t1y, t2x, t2y, '#f87171');
        p.line(t1x, t1y, t3x, t3y, '#f87171');
      }
    });
  }

  // ================= 4. ANCIENT TORTOISE (r_tortoise) =================
  // Larger, more massive Giant Tortoise with short stocky wrinkled elephantine pillar legs,
  // grand deeply vaulted hexagonal-scute dome shell & smooth tapered stubby tail!
  else if (defId === 'r_tortoise') {
    const tuck =
      pose === 'sieged' ? 1.0 : pose === 'siege_1' ? 0.8 : pose === 'siege_0' ? 0.45 : 0;
    const isFullySieged = tuck >= 0.95;
    const shellDrop = tuck * 4.4;
    const legSpan = 1 - tuck * 0.65;
    const legLift = tuck * 1.4;
    const legStepA = tuck > 0 ? 0 : stepA;
    const legStepB = tuck > 0 ? 0 : stepB;

    const shell = hasUnitUpg ? '#4d351d' : '#5c3f22';
    const shellDark = hasUnitUpg ? '#26180b' : '#33200f';
    const shellGroove = '#1a1007';
    const shellHi = hasUnitUpg ? '#dfb267' : '#d6a456';
    const skin = hasUnitUpg ? '#6b6438' : '#7a7241';
    const skinDark = '#3a3519';
    const skinHi = '#c2b472';

    if (!isFullySieged) {
      // 4 short, ultra-sturdy elephantine pillar legs with warm olive-ochre scales pulling inward during siege
      addSprawlLeg(
        -2 + 9.0 * legSpan, -8.8 * legSpan, 3.6 - legLift * 0.5,
        -2 + 10.2 * legSpan, -10.0 * legSpan, 2.0 - legLift * 0.4,
        -2 + 10.8 * legSpan + legStepA * 0.55, -10.5 * legSpan, 0,
        3.5, 3.2, 2.9, skin, skinDark, skinHi, 'stump'
      );
      addSprawlLeg(
        -2 + 9.0 * legSpan, 8.8 * legSpan, 3.6 - legLift * 0.5,
        -2 + 10.2 * legSpan, 10.0 * legSpan, 2.0 - legLift * 0.4,
        -2 + 10.8 * legSpan + legStepB * 0.55, 10.5 * legSpan, 0,
        3.5, 3.2, 2.9, skin, skinDark, skinHi, 'stump'
      );
      addSprawlLeg(
        -2 - 7.5 * legSpan, -8.8 * legSpan, 3.6 - legLift * 0.5,
        -2 - 8.4 * legSpan, -10.0 * legSpan, 2.0 - legLift * 0.4,
        -2 - 8.0 * legSpan + legStepB * 0.55, -10.5 * legSpan, 0,
        3.7, 3.3, 3.0, skin, skinDark, skinHi, 'stump'
      );
      addSprawlLeg(
        -2 - 7.5 * legSpan, 8.8 * legSpan, 3.6 - legLift * 0.5,
        -2 - 8.4 * legSpan, 10.0 * legSpan, 2.0 - legLift * 0.4,
        -2 - 8.0 * legSpan + legStepA * 0.55, 10.5 * legSpan, 0,
        3.7, 3.3, 3.0, skin, skinDark, skinHi, 'stump'
      );
      // Warm amber-gold armored scale studs on front legs
      for (const side of [-1, 1] as const) {
        const [sx, sy] = proj(-2 + 10.6 * legSpan, side * 10.4 * legSpan, 2.2 - legLift * 0.4);
        p.ellipse(sx, sy, 1.8, 1.4, '#c28b37', skinDark, '#f3d08a');
      }

      // Short smooth tapered armored tortoise tail tucking inward
      const tailLen = 1 - tuck * 0.8;
      addSmoothRibbon(
        [
          [-16.5 + tuck * 4.5, 0, 5.2 - shellDrop * 0.5, 2.2 * (1 - tuck * 0.4)],
          [-16.5 - 6.0 * tailLen + tuck * 4.5, 0, 3.8 - shellDrop * 0.5, 0.75],
        ],
        skin,
        skinDark,
        skinHi
      );
    }

    // Smooth domed multi-tone tortoise carapace with chestnut borders, amber growth rings & sandy centers
    push(depthOf(-2, 0, 11.5 - shellDrop), () => {
      // Marginal rim skirt + notched outer scutes
      projEll(
        -2.0,
        0,
        5.8 - shellDrop,
        isFullySieged ? 18.8 : 18.2,
        isFullySieged ? 15.4 : 14.8,
        isFullySieged ? 5.2 : 4.8,
        isFullySieged ? '#4a351e' : '#6e4e2a',
        shellDark,
        shellHi
      );
      // Single continuous smooth vaulted carapace dome
      projEll(-2.0, 0, 12.2 - shellDrop, 16.4, 13.6, 12.6, shell, shellDark, shellHi);

      // Project normalized (nf, ns) inside [-1..1] onto the 3D vaulted carapace surface
      const domePt = (nf: number, ns: number): [number, number] => {
        const rr = nf * nf + ns * ns;
        const clamped = rr > 0.94 ? Math.sqrt(0.94 / rr) : 1;
        const cf = nf * clamped;
        const cs = ns * clamped;
        const h = Math.sqrt(Math.max(0.02, 1 - (cf * cf + cs * cs) * 0.9));
        return proj(-2.0 + cf * 15.8, cs * 13.0, 7.2 - shellDrop + h * 15.6);
      };

      const drawScutePlate = (
        polyN: Array<[number, number]>,
        outerCol: string,
        midCol: string,
        centerCol: string,
        sutCol = shellDark
      ) => {
        const pts = polyN.map(([nf, ns]) => domePt(nf, ns));
        p.poly(pts, outerCol, sutCol);
        let af = 0;
        let as = 0;
        for (const [nf, ns] of polyN) {
          af += nf;
          as += ns;
        }
        af /= polyN.length;
        as /= polyN.length;
        const midPts = polyN.map(([nf, ns]) => domePt(af + (nf - af) * 0.72, as + (ns - as) * 0.72));
        p.poly(midPts, midCol, hasUnitUpg ? shellGroove : '#593c1e');
        const centerPts = polyN.map(([nf, ns]) => domePt(af + (nf - af) * 0.42, as + (ns - as) * 0.42));
        p.poly(centerPts, centerCol, hasUnitUpg ? shellGroove : '#8c612a');

        // Natural tortoise radial sunburst streaks across each scute (carved deeper/darker when upgraded)
        const [cxP, cyP] = domePt(af, as);
        for (let i = 0; i < pts.length; i++) {
          const [ox, oy] = pts[i];
          const [ix, iy] = centerPts[i];
          p.line(ix, iy, ox, oy, hasUnitUpg ? shellGroove : '#4a3118');
          if (hasUnitUpg) {
            const [nx, ny] = pts[(i + 1) % pts.length];
            p.thickLine(ox, oy, nx, ny, shellGroove);
          }
        }
        if (hasUnitUpg) {
          const innerGroovePts = polyN.map(([nf, ns]) => domePt(af + (nf - af) * 0.22, as + (ns - as) * 0.22));
          p.poly(innerGroovePts, midCol, shellGroove);
        } else {
          p.set(cxP, cyP, centerCol);
        }
      };

      // 3 Central Vertebral hexagonal scutes along the spine (rich umber -> amber -> warm sandy cream)
      drawScutePlate(
        [
          [-0.78, -0.18],
          [-0.56, -0.32],
          [-0.28, -0.26],
          [-0.28, 0.26],
          [-0.56, 0.32],
          [-0.78, 0.18],
        ],
        '#4a321a',
        '#b4782e',
        '#e3c68c'
      );
      drawScutePlate(
        [
          [-0.26, -0.26],
          [-0.02, -0.36],
          [0.26, -0.26],
          [0.26, 0.26],
          [-0.02, 0.36],
          [-0.26, 0.26],
        ],
        '#573b1f',
        '#c78836',
        '#edd59f'
      );
      drawScutePlate(
        [
          [0.28, -0.26],
          [0.56, -0.32],
          [0.78, -0.16],
          [0.78, 0.16],
          [0.56, 0.32],
          [0.28, 0.26],
        ],
        '#4a321a',
        '#b4782e',
        '#e3c68c'
      );

      // 3 pairs of lateral Costal polygonal scutes on left/right flanks
      for (const side of [-1, 1]) {
        drawScutePlate(
          [
            [-0.76, side * 0.22],
            [-0.55, side * 0.36],
            [-0.44, side * 0.72],
            [-0.74, side * 0.58],
          ],
          '#3e2915',
          '#9e6828',
          '#d9b97e'
        );
        drawScutePlate(
          [
            [-0.42, side * 0.72],
            [-0.52, side * 0.36],
            [0.02, side * 0.38],
            [0.24, side * 0.30],
            [0.22, side * 0.76],
            [-0.14, side * 0.84],
          ],
          '#4d331a',
          '#bc7e32',
          '#e6cb94'
        );
        drawScutePlate(
          [
            [0.26, side * 0.30],
            [0.56, side * 0.36],
            [0.76, side * 0.22],
            [0.66, side * 0.58],
            [0.26, side * 0.74],
          ],
          '#3e2915',
          '#9e6828',
          '#d9b97e'
        );
      }

      // Alternating warm amber & dark umber marginal rim plates + notched sutures along the outer shell rim
      for (let i = 0; i < 12; i++) {
        const ang0 = (i / 12) * Math.PI * 2;
        const ang1 = ((i + 0.75) / 12) * Math.PI * 2;
        const [rx, ry] = proj(-2.0 + Math.cos(ang1) * 16.8, Math.sin(ang1) * 13.7, 6.9 - shellDrop);
        p.ellipse(rx, ry, 2.0, 1.4, i % 2 === 0 ? '#a87434' : '#573d20', hasUnitUpg ? shellGroove : shellDark);
        const [x0, y0] = domePt(Math.cos(ang0) * 0.78, Math.sin(ang0) * 0.78);
        const [x1, y1] = proj(-2.0 + Math.cos(ang0) * 17.6, Math.sin(ang0) * 14.3, 6.4 - shellDrop);
        if (hasUnitUpg) {
          p.thickLine(x0, y0, x1, y1, shellGroove);
        } else {
          p.line(x0, y0, x1, y1, shellDark);
        }
      }

      // Flat painted war-crest emblem integrated cleanly onto front-center scute
      const crestPts: Array<[number, number]> = [
        domePt(0.18, 0),
        domePt(0.0, -0.19),
        domePt(-0.18, 0),
        domePt(0.0, 0.19),
      ];
      p.poly(crestPts, saddleCol, saddleShade);
    });

    if (!isFullySieged) {
      // Wrinkled olive-ochre neck + stern hooked amber-beaked tortoise head tucking into shell
      const headBack = tuck * 11.5;
      const headDrop = tuck * 3.8;
      addSmoothRibbon(
        [
          [12.5 - headBack * 0.65, 0, 8.2 - headDrop, 3.6],
          [18.2 - headBack, 0, 10.2 - headDrop, 3.3],
        ],
        skin,
        skinDark,
        skinHi,
        { bias: 0.6 }
      );
      push(depthOf(21 - headBack, 0, 10.8 - headDrop, 1.0), () => {
        projEll(21.2 - headBack, 0, 11.0 - headDrop, 5.2, 4.3, 4.1, skin, skinDark, skinHi);
        projEll(21.0 - headBack, 0, 13.6 - headDrop, 3.2, 3.0, 1.4, '#b8964d', skinDark, '#f0d78c');
        projEll(25.4 - headBack, 0, 10.0 - headDrop, 2.4, 2.6, 2.4, '#dec68c', '#826a36', '#fef3c7');
        const [bx, by] = proj(27.2 - headBack, 0, 8.9 - headDrop);
        p.set(bx, by, '#fef3c7');
        for (const side of [-1, 1]) {
          const [ex, ey] = proj(22.0 - headBack, side * 3.2, 12.2 - headDrop);
          p.ellipse(ex, ey, 1.6, 1.5, '#facc15', '#854d0e');
          p.set(ex, ey, '#09090b');
        }
      });
    }
  }

  // ================= 5. KOMODO DRAGON (r_komodo) =================
  // Realistic Indonesian Komodo Dragon (Varanus komodoensis):
  // weathered earthy grey-brown beaded hide with subtle dark mottling (no iguana spikes/bright spots),
  // heavy wrinkled muscular neck, broad tapered monitor skull, & smaller forked pale-pink tongue!
  else if (defId === 'r_komodo') {
    const hide = hasUnitUpg ? '#544a3d' : '#6b6052';
    const dark = '#241f1a';
    const hi = hasUnitUpg ? '#9c8f7d' : '#a89c8c';
    const mid = hasUnitUpg ? '#3f372e' : '#51483c';
    const mottle = hasUnitUpg ? '#29231d' : '#3a332a';
    const belly = '#8c7f6e';
    const isSwim = parsedPose.isSwim;
    const swimDrop = isSwim ? -3.0 : 0;
    const tailWag = isSwim ? wave * 5.0 : frame > 0 ? wave * 3.4 : 0;
    const komLiftA = frame > 0 ? Math.max(0, Math.cos(((frame - 1) / 8) * Math.PI * 2)) * 3.8 : 0;
    const komLiftB = frame > 0 ? Math.max(0, -Math.cos(((frame - 1) / 8) * Math.PI * 2)) * 3.8 : 0;
    const jawOpen =
      parsedPose.kind === 'bite' ? (parsedPose.stage === 0 ? 4.8 : parsedPose.stage === 1 ? 0.6 : 1.8) : 0;

    // 4 athletic muscular monitor legs (hidden below waterline while swimming)
    if (!isSwim) {
      addSprawlLeg(8.5, -5.8, 3.6 + komLiftA * 0.2, 10.8 + stepA * 0.5, -8.8, 2.5 + komLiftA * 0.65, 12.2 + stepA * 1.45, -10.8, komLiftA, 3.6, 2.7, 2.1, mid, dark, hi, 'claws');
      addSprawlLeg(8.5, 5.8, 3.6 + komLiftB * 0.2, 10.8 + stepB * 0.5, 8.8, 2.5 + komLiftB * 0.65, 12.2 + stepB * 1.45, 10.8, komLiftB, 3.6, 2.7, 2.1, mid, dark, hi, 'claws');
      addSprawlLeg(-9.5, -5.8, 3.6 + komLiftB * 0.2, -11.5 + stepB * 0.5, -9.0, 2.5 + komLiftB * 0.65, -10.6 + stepB * 1.45, -11.0, komLiftB, 3.8, 2.8, 2.2, mid, dark, hi, 'claws');
      addSprawlLeg(-9.5, 5.8, 3.6 + komLiftA * 0.2, -11.5 + stepA * 0.5, 9.0, 2.5 + komLiftA * 0.65, -10.6 + stepA * 1.45, 11.0, komLiftA, 3.8, 2.8, 2.2, mid, dark, hi, 'claws');
    }

    // Thick heavy laterally compressed monitor tail tapering cleanly
    addSmoothRibbon(
      [
        [-12.0, 0, 6.8 + swimDrop, 5.5],
        [-20.5, tailWag * 0.4, 6.0 + swimDrop, 4.3],
        [-29.5, tailWag * 0.85, 5.0 + swimDrop, 2.8],
        [-38.0, tailWag * 1.25, 4.2 + swimDrop, 1.0],
      ],
      hide,
      dark,
      hi,
      { bandCol: mottle, bandPositions: [0.25, 0.52, 0.78], bandWidth: 0.03 }
    );

    // Massive broad monitor torso + wrinkled muscular neck folds + subtle beaded osteoderm mottling + team saddle
    push(depthOf(0, 0, 7.2 + swimDrop), () => {
      if (!isSwim) {
        projEll(-1.0, 0, 4.8, 13.8, 7.2, 3.8, belly, dark, hi);
      }
      projEll(-1.0, 0, 7.2 + swimDrop, 14.8, 8.0, isSwim ? 5.2 : 6.4, hide, dark, hi);
      projEll(10.8, 0, 6.4 + swimDrop * 0.8, 5.4, 5.2, 4.6, mid, dark, hi);
      projEll(13.2, 0, 7.0 + swimDrop * 0.7, 4.2, 4.6, 4.0, hide, dark, hi);
      projEll(4.2, 0, 11.4 + swimDrop, 4.4, 5.6, 3.2, saddleCol, saddleShade, team.flagHi);
      for (const [sf, ss, r1, r2, col] of [
        [-8.5, -2.8, 2.1, 1.4, mottle],
        [-5.0, 3.2, 1.8, 1.3, mottle],
        [-2.0, -3.5, 1.6, 1.2, dark],
        [-6.5, 0.2, 2.0, 1.3, mid],
        [0.4, 2.9, 1.7, 1.2, mottle],
        [9.4, -2.0, 1.5, 1.1, dark],
      ] as const) {
        const [px, py] = proj(sf, ss, 12.2 + swimDrop);
        p.ellipse(px, py, r1, r2, col);
      }
      for (const nf of [9.6, 12.0]) {
        const [fL, fLy] = proj(nf, -3.8, 8.4 + swimDrop * 0.75);
        const [fR, fRy] = proj(nf + 0.6, 3.8, 8.4 + swimDrop * 0.75);
        p.line(fL, fLy, fL + 1, fLy + 2, dark);
        p.line(fR, fRy, fR - 1, fRy + 2, dark);
      }
    });

    // Broad flat-topped tapered Monitor skull + parted jaw + smaller realistic forked tongue
    push(depthOf(20, 0, 9 + swimDrop * 0.5), () => {
      const hLift = swimDrop * 0.5;
      projEll(20.4, 0, 5.8 + hLift - jawOpen * 0.85, 6.4, 4.1, 2.6, mid, dark, hide);
      if (jawOpen > 1.0) {
        const [gx, gy] = proj(21.4, 0, 7.0 + hLift - jawOpen * 0.3);
        p.ellipse(gx, gy, 4.4, 2.1, '#9f1239', '#4c0519');
      }
      projEll(17.8, 0, 9.2 + hLift, 5.8, 5.0, 4.0, hide, dark, hi);
      projEll(23.8, 0, 8.6 + hLift + jawOpen * 0.25, 4.9, 3.6, 3.0, hide, dark, hi);
      projEll(27.0, 0, 8.3 + hLift + jawOpen * 0.25, 2.0, 2.4, 2.0, mid, dark, hide);
      for (const side of [-1, 1]) {
        const [bx, by] = proj(18.6, side * 3.4, 10.9 + hLift);
        p.ellipse(bx, by, 1.9, 1.2, mottle);
        const [ex, ey] = proj(19.0, side * 3.5, 10.2 + hLift);
        p.ellipse(ex, ey, 1.4, 1.2, '#451a03', '#1c1917', '#d97706');
        p.set(ex, ey, '#09090b');
        const [nx, ny] = proj(27.6, side * 1.1, 9.1 + hLift + jawOpen * 0.25);
        p.set(nx, ny, '#09090b');
        const [earX, earY] = proj(14.0, side * 4.3, 8.4 + hLift);
        p.ellipse(earX, earY, 1.1, 0.9, '#1c1917');
      }
      const [t0x, t0y] = proj(28.2, 0, 7.7 + hLift);
      const [t1x, t1y] = proj(30.4, 0, 7.5 + hLift);
      const [t2x, t2y] = proj(31.8, -1.0, 7.7 + hLift);
      const [t3x, t3y] = proj(31.8, 1.0, 7.3 + hLift);
      p.line(t0x, t0y, t1x, t1y, '#fda4af');
      p.line(t1x, t1y, t2x, t2y, '#fecdd3');
      p.line(t1x, t1y, t3x, t3y, '#fecdd3');
    });
  }

  // ================= 6. ANACONDA (r_anaconda) =================
  // Colossal Brown & Blackish Anaconda (Eunectes):
  // longer, thicker olive-brown hide with staggered dark blackish-brown dorsal oval blotches & tan flank ocelli!
  // - Walking (frame > 0): long thick heavy body slithering smoothly in sweeping S-waves!
  // - Sitting still (frame === 0) or biting (bite_0/1/2): massive coiled anchor base + upright reared neck standing STRAIGHT UP!
  // - Leap Strike (leap_0/1/2): coiled spring -> stretched ballistic airborne constrictor lunge -> crushing jaw bite!
  else if (defId === 'r_anaconda') {
    const body = hasUnitUpg ? '#524324' : '#695732';
    const dark = '#1e1810';
    const hi = hasUnitUpg ? '#8f7b4c' : '#a38d58';
    const blotch = '#14110d';
    const flankOcelli = hasUnitUpg ? '#eab308' : '#c2923c';
    const belly = '#dfd0a0';
    const isSwim = parsedPose.isSwim;
    const isMoving = (frame > 0 || isSwim) && parsedPose.kind !== 'bite' && parsedPose.kind !== 'leap';
    const walkPhase = frame > 0 ? ((frame - 1) / 8) * Math.PI * 2 : 0;

    if (parsedPose.kind === 'leap') {
      // LEAP STRIKE ANIMATION:
      const stage = parsedPose.stage;
      if (stage === 0) {
        const springNodes: RibbonNode[] = [];
        for (let i = 0; i <= 24; i++) {
          const t = i / 24;
          const ang = -0.2 + t * Math.PI * 2.9;
          const rad = 4.4 + t * 8.6;
          const sf = -3.0 + Math.cos(ang) * rad;
          const ss = Math.sin(ang) * rad * 0.92;
          const su = 5.6 - t * 2.5;
          springNodes.push([sf, ss, su, Math.max(1.25, 5.5 - t * 3.8)]);
        }
        addSmoothRibbon(springNodes, body, dark, hi, {
          splitLoopByDepth: true,
          anacondaSpots: { blotchCol: blotch, ocelliCol: flankOcelli, count: 10 },
        });
        addSmoothRibbon(
          [
            [-1.0, 0, 5.8, 5.2],
            [4.5, 0, 15.8, 4.7],
            [9.5, 0, 23.5, 4.2],
          ],
          body,
          dark,
          hi,
          { bias: 1.0, anacondaSpots: { blotchCol: blotch, ocelliCol: flankOcelli, count: 3 } }
        );
        push(depthOf(13, 0, 24, 1.8), () => {
          projEll(11.5, 0, 23.8, 5.8, 5.0, 4.0, body, dark, hi);
          projEll(16.6, 0, 24.6, 4.8, 3.8, 2.9, body, dark, hi);
          projEll(16.2, 0, 20.6, 4.2, 3.2, 2.1, '#9f1239', '#4c0519');
          for (const side of [-1, 1]) {
            const [st0x, st0y] = proj(10.8, side * 3.2, 24.2);
            const [st1x, st1y] = proj(15.6, side * 2.4, 24.8);
            p.thickLine(st0x, st0y, st1x, st1y, blotch);
            const [ex, ey] = proj(14.0, side * 2.9, 25.8);
            p.ellipse(ex, ey, 1.6, 1.4, '#d97706', '#78350f', '#fef08a');
            p.set(ex, ey, '#09090b');
            const [fx, fy] = proj(18.8, side * 1.7, 23.4);
            p.line(fx, fy, fx, fy + 2.8, '#ffffff');
          }
        });
      } else {
        const isCrunch = stage === 2;
        const flyNodes: RibbonNode[] = [];
        for (let i = 0; i <= 24; i++) {
          const t = i / 24;
          const lf = 17.5 - t * 54.0;
          const amp = (isCrunch ? 2.8 : 4.8) * (0.35 + t * 0.65);
          const ls = Math.sin(t * Math.PI * 2.4 + (isCrunch ? 1.2 : 0)) * amp;
          const lu = isCrunch
            ? 15.5 - Math.sin(t * Math.PI * 0.5) * 9.5
            : 12.5 + Math.sin(t * Math.PI) * 5.6;
          flyNodes.push([lf, ls, lu, Math.max(1.2, 5.8 - t * 4.2)]);
        }
        addSmoothRibbon(flyNodes, body, dark, hi, {
          anacondaSpots: { blotchCol: blotch, ocelliCol: flankOcelli, count: 12 },
        });
        const headF = isCrunch ? 19.5 : 22.0;
        const headU = isCrunch ? 14.0 : 15.5;
        const jawSpread = isCrunch ? 1.8 : 4.8;
        push(depthOf(headF, 0, headU, 2.0), () => {
          projEll(headF - 2.2, 0, headU + 1.0, 4.6, 5.0, 3.3, team.flag, team.trimDark, team.flagHi);
          projEll(headF + 1.6, 0, headU + jawSpread * 0.35, 6.0, 4.9, 3.5, body, dark, hi);
          projEll(headF + 6.4, 0, headU + jawSpread * 0.45, 5.0, 3.8, 2.7, body, dark, hi);
          projEll(headF + 4.0, 0, headU - jawSpread * 0.75, 5.0, 3.6, 2.1, dark, '#09090b', body);
          projEll(headF + 5.0, 0, headU - jawSpread * 0.15, 4.2, 2.9, 2.3, '#9f1239', '#4c0519');
          for (const side of [-1, 1]) {
            const [st0x, st0y] = proj(headF + 0.6, side * 3.1, headU + 1.4 + jawSpread * 0.3);
            const [st1x, st1y] = proj(headF + 5.6, side * 2.4, headU + 1.6 + jawSpread * 0.35);
            p.thickLine(st0x, st0y, st1x, st1y, blotch);
            const [ex, ey] = proj(headF + 3.4, side * 2.9, headU + 2.5 + jawSpread * 0.3);
            p.ellipse(ex, ey, 1.7, 1.5, '#d97706', '#78350f', '#fef08a');
            p.set(ex, ey, '#09090b');
            const [fx, fy] = proj(headF + 8.6, side * 1.7, headU + jawSpread * 0.1);
            p.thickLine(fx, fy, fx, fy + (isCrunch ? 1.8 : 3.2), '#ffffff');
          }
        });
      }
    } else if (isMoving) {
      // WALKING OR SWIMMING: sleek undulating S-waves (lower & sinuous across the water surface when swimming!)
      const slitherNodes: RibbonNode[] = [];
      const N = 26;
      for (let i = 0; i <= N; i++) {
        const t = i / N;
        const sf = 17.5 - t * 63.5;
        const amp = isSwim ? 4.2 + Math.sin(t * Math.PI * 0.9) * 6.8 : 3.2 + Math.sin(t * Math.PI * 0.9) * 5.8;
        const ss = Math.sin(t * Math.PI * (isSwim ? 2.6 : 2.35) - walkPhase) * amp;
        const su = isSwim ? 3.2 - t * 1.4 : 5.8 - t * 2.4;
        const r = Math.max(1.15, (isSwim ? 5.2 : 5.9) - t * 4.0);
        slitherNodes.push([sf, ss, su, r]);
      }
      addSmoothRibbon(slitherNodes, body, dark, hi, {
        anacondaSpots: { blotchCol: blotch, ocelliCol: flankOcelli, count: 12 },
      });

      const headS = Math.sin(-walkPhase) * (isSwim ? 4.2 : 3.2);
      const headDrop = isSwim ? -2.2 : 0;
      push(depthOf(11, headS * 0.65, 10.4 + headDrop, 0.9), () => {
        projEll(11.0, headS * 0.65, 10.4 + headDrop, 3.8, 4.8, 3.0, team.flag, team.trimDark, team.flagHi);
      });

      push(depthOf(23, headS, 7.6 + headDrop, 1.5), () => {
        projEll(20.0, headS, 7.2 + headDrop, 5.8, 5.1, 3.8, body, dark, hi);
        projEll(25.4, headS, 6.6 + headDrop, 4.9, 4.0, 2.9, body, dark, hi);
        for (const side of [-1, 1]) {
          const [st0x, st0y] = proj(17.8, headS + side * 3.3, 7.6 + headDrop);
          const [st1x, st1y] = proj(23.2, headS + side * 2.5, 7.2 + headDrop);
          p.thickLine(st0x, st0y, st1x, st1y, blotch);
          const [ex, ey] = proj(22.2, headS + side * 3.0, 8.6 + headDrop);
          p.ellipse(ex, ey, 1.6, 1.4, '#d97706', '#78350f', '#fef08a');
          p.set(ex, ey, '#09090b');
          const [nx, ny] = proj(28.4, headS + side * 1.1, 7.6 + headDrop);
          p.set(nx, ny, blotch);
        }
        const [t0x, t0y] = proj(29.2, headS, 6.0 + headDrop);
        const [t1x, t1y] = proj(32.2, headS, 5.6 + headDrop);
        const [t2x, t2y] = proj(34.2, headS - 1.3, 5.8 + headDrop);
        const [t3x, t3y] = proj(34.2, headS + 1.3, 5.4 + headDrop);
        p.line(t0x, t0y, t1x, t1y, '#ef4444');
        p.line(t1x, t1y, t2x, t2y, '#f87171');
        p.line(t1x, t1y, t3x, t3y, '#f87171');
      });
    } else {
      // SITTING STILL (frame === 0) OR BITING (bite_0/1/2):
      // Massive coiled anchor base + tall thick upright neck standing straight up!
      const coilNodes: RibbonNode[] = [];
      const N = 28;
      for (let i = 0; i <= N; i++) {
        const t = i / N;
        const ang = -0.35 + t * Math.PI * 3.2;
        const rad = 5.2 + t * 10.2;
        const cf = -2.5 + Math.cos(ang) * rad;
        const cs = Math.sin(ang) * rad * 0.90;
        const cu = 6.6 - t * 3.8;
        const r = Math.max(1.15, 6.0 - t * 4.55);
        coilNodes.push([cf, cs, cu, r]);
      }
      addSmoothRibbon(coilNodes, body, dark, hi, {
        splitLoopByDepth: true,
        anacondaSpots: { blotchCol: blotch, ocelliCol: flankOcelli, count: 12 },
      });

      const isBiting = parsedPose.kind === 'bite';
      const biteStage = parsedPose.stage;
      const lungeF = isBiting ? (biteStage === 0 ? -1.5 : biteStage === 1 ? 9.5 : 2.8) : 0;
      const jawOpen = isBiting ? (biteStage === 0 ? 5.2 : biteStage === 1 ? 0.8 : 2.2) : 0;

      // Upright reared muscular Anaconda torso standing straight up!
      addSmoothRibbon(
        [
          [0.5, 0, 6.6, 5.4],
          [2.0 + lungeF * 0.25, 0, 15.2, 5.0],
          [3.8 + lungeF * 0.65, 0, 24.4, 4.6],
          [6.4 + lungeF, 0, isBiting && biteStage === 1 ? 26.2 : 29.8, 4.2],
        ],
        body,
        dark,
        hi,
        { bias: 0.9, anacondaSpots: { blotchCol: blotch, ocelliCol: flankOcelli, count: 4 } }
      );

      // Ventral buff-tan belly plates & team saddle crest on upright torso
      push(depthOf(4.6 + lungeF * 0.4, 0, 16.5, 1.3), () => {
        projEll(4.0 + lungeF * 0.35, 0, 15.5, 3.4, 4.8, 3.0, team.flag, team.trimDark, team.flagHi);
        projEll(5.6 + lungeF * 0.45, 0, 20.5, 2.5, 3.4, 2.8, belly, flankOcelli, '#fef9c3');
      });

      // Broad flat-crowned Anaconda skull held high at top of upright neck + dark eye-stripe + biting jaws
      const hf = 8.0 + lungeF;
      const hu = isBiting && biteStage === 1 ? 26.5 : 30.4;
      push(depthOf(hf + 3.2, 0, hu, 1.8), () => {
        if (isBiting) {
          projEll(hf + 4.2, 0, hu - 2.6 - jawOpen * 0.75, 5.0, 3.8, 2.3, dark, '#09090b', body);
          if (jawOpen > 1.0) {
            projEll(hf + 4.6, 0, hu - 0.6 - jawOpen * 0.2, 4.4, 3.0, 2.3, '#9f1239', '#4c0519');
          }
        }
        projEll(hf + 0.8, 0, hu + jawOpen * 0.25, 6.2, 5.5, 4.0, body, dark, hi);
        projEll(hf + 6.4, 0, hu - 0.4 + jawOpen * 0.35, 5.1, 4.2, 3.0, body, dark, hi);
        for (const side of [-1, 1]) {
          const [st0x, st0y] = proj(hf + 0.6, side * 3.5, hu + 0.8 + jawOpen * 0.25);
          const [st1x, st1y] = proj(hf + 5.8, side * 2.6, hu + 0.2 + jawOpen * 0.25);
          p.thickLine(st0x, st0y, st1x, st1y, blotch);
          const [ex, ey] = proj(hf + 3.8, side * 3.3, hu + 1.4 + jawOpen * 0.3);
          p.ellipse(ex, ey, 1.8, 1.6, '#d97706', '#78350f', '#fef08a');
          p.line(ex, ey - 1, ex, ey + 1, '#09090b');
          const [nx, ny] = proj(hf + 9.4, side * 1.1, hu + 0.6 + jawOpen * 0.35);
          p.set(nx, ny, blotch);
          if (isBiting) {
            const [fx, fy] = proj(hf + 8.4, side * 1.7, hu - 1.2 + jawOpen * 0.15);
            p.thickLine(fx, fy, fx, fy + 2.8, '#ffffff');
          }
        }
        if (!isBiting) {
          const [t0x, t0y] = proj(hf + 9.8, 0, hu - 1.1);
          const [t1x, t1y] = proj(hf + 13.0, 0, hu - 1.6);
          const [t2x, t2y] = proj(hf + 15.0, -1.3, hu - 1.3);
          const [t3x, t3y] = proj(hf + 15.0, 1.3, hu - 1.9);
          p.line(t0x, t0y, t1x, t1y, '#ef4444');
          p.line(t1x, t1y, t2x, t2y, '#f87171');
          p.line(t1x, t1y, t3x, t3y, '#f87171');
        }
      });
    }
  }

  // ================= 7. CHAMELEON (r_chameleon) =================
  // Panther / Veiled Chameleon with shorter tucked mitten-clasping legs & silky coiled spiral tail!
  else if (defId === 'r_chameleon') {
    const emerald = hasUnitUpg ? '#0d9488' : '#22c55e';
    const dark = hasUnitUpg ? '#134e4a' : '#064e3b';
    const hi = hasUnitUpg ? '#99f6e4' : '#bbf7d0';
    const teal = hasUnitUpg ? '#9333ea' : '#06b6d4';
    const amber = hasUnitUpg ? '#facc15' : '#f59e0b';
    const tongueOut = parsedPose.kind === 'tongue';
    const chamLiftA = frame > 0 ? Math.max(0, Math.cos(((frame - 1) / 8) * Math.PI * 2)) * 2.5 : 0;
    const chamLiftB = frame > 0 ? Math.max(0, -Math.cos(((frame - 1) / 8) * Math.PI * 2)) * 2.5 : 0;

    // Shorter, tucked chameleon legs with brisk active stepping stride so it never looks like it's levitating
    addSprawlLeg(4.8, -2.5, 3.2, 5.6 + stepA * 0.6, -4.0, 1.8 + chamLiftA * 0.6, 6.2 + stepA * 1.45, -4.8, chamLiftA, 1.5, 1.25, 1.1, emerald, dark, hi, 'mitten', '#a3e635');
    addSprawlLeg(4.8, 2.5, 3.2, 5.6 + stepB * 0.6, 4.0, 1.8 + chamLiftB * 0.6, 6.2 + stepB * 1.45, 4.8, chamLiftB, 1.5, 1.25, 1.1, emerald, dark, hi, 'mitten', '#a3e635');
    addSprawlLeg(-5.2, -2.5, 3.2, -5.8 + stepB * 0.6, -4.0, 1.8 + chamLiftB * 0.6, -5.6 + stepB * 1.45, -4.8, chamLiftB, 1.5, 1.25, 1.1, teal, dark, hi, 'mitten', '#a3e635');
    addSprawlLeg(-5.2, 2.5, 3.2, -5.8 + stepA * 0.6, 4.0, 1.8 + chamLiftA * 0.6, -5.6 + stepA * 1.45, 4.8, chamLiftA, 1.5, 1.25, 1.1, teal, dark, hi, 'mitten', '#a3e635');

    // Smooth continuous tightly coiled prehensile cinnamon-roll spiral tail
    const spiralNodes: RibbonNode[] = [];
    const spiralN = 20;
    for (let i = 0; i <= spiralN; i++) {
      const t = i / spiralN;
      const ang = -0.3 + t * Math.PI * 2.55;
      const rad = 6.2 * (1 - t * 0.68);
      const tf = -14.5 + Math.cos(ang) * rad;
      const tu = 9.0 + Math.sin(ang) * rad;
      const rSeg = Math.max(0.7, 2.5 - t * 1.7);
      spiralNodes.push([tf, 0, tu, rSeg]);
    }
    addSmoothRibbon(spiralNodes, emerald, dark, hi, {
      bandCol: teal,
      bandPositions: [0.22, 0.48, 0.74],
      bandWidth: 0.04,
      splitLoopByDepth: true,
    });

    // Laterally compressed high-arched leaf body + Panther Chameleon vertical color bars
    push(depthOf(0, 0, 9.5), () => {
      projEll(0, 0, 9.5, 10.2, 4.2, 7.4, emerald, dark, hi);
      for (const [bf, bcol] of [
        [-5.2, teal],
        [-1.4, amber],
        [2.5, teal],
        [6.0, amber],
      ] as const) {
        const [bx0, by0] = proj(bf, 0, 14.5);
        const [bx1, by1] = proj(bf, 0, 5.2);
        p.thickLine(bx0, by0, bx1, by1, bcol);
      }
      projEll(2.0, 0, 14.8, 3.6, 2.8, 2.2, team.flag, team.trimDark, team.flagHi);
      for (const sf of [-6, -3, 0, 3, 6]) {
        const [cx0, cy0] = proj(sf, 0, 16.5 - Math.abs(sf) * 0.25);
        p.set(cx0, cy0, '#fef08a');
      }
    });

    // Sculpted bony head casque (helmet crest), protruding conical turret eyes & pink tongue bud
    push(depthOf(12.5, 0, 11.5), () => {
      poly3D(
        [
          [8.5, 0, 12.5],
          [11.2, 0, 21.0],
          [15.0, 0, 15.5],
          [14.5, 0, 10.0],
        ],
        emerald,
        dark,
        '#fde047',
        0.3
      );
      projEll(13.5, 0, 12.0, 4.8, 3.6, 4.4, emerald, dark, hi);
      projEll(17.8, 0, 11.0, 2.8, 2.4, 2.4, '#84cc16', dark, '#d9f99d');
      const [m0x, m0y] = proj(14.5, 0, 9.6);
      const [m1x, m1y] = proj(19.6, 0, 10.2);
      p.line(m0x, m0y, m1x, m1y, '#fef9c3');
      if (tongueOut) {
        const [tx, ty] = proj(21.0, 0, 10.2);
        p.ellipse(tx, ty, 2.0, 1.6, '#fb7185', '#9d174d', '#fecdd3');
      }
      for (const side of [-1, 1]) {
        const [ex, ey] = proj(14.5, side * 3.1, 13.0);
        p.ellipse(ex, ey, 2.2, 2.0, '#facc15', '#b45309', '#fef9c3');
        p.ellipse(ex, ey, 1.1, 1.0, '#16a34a', '#14532d');
        p.set(ex + 0.3, ey, '#09090b');
      }
    });
  }

  // ================= 8. GIANT THORNY DEVIL (r_devil) =================
  // Larger, beefier Australian Moloch horridus: short sturdy thorny legs, wide armored camel-ochre/terracotta body,
  // prominent false-head spiny dorsal knob, sweeping horns & sleek spiked upturned tail!
  else if (defId === 'r_devil') {
    const sand = hasUnitUpg ? '#d97706' : '#f59e0b';
    const saddle = hasUnitUpg ? '#7c2d12' : '#9a3412';
    const dark = '#451a03';
    const hi = '#fde68a';
    const spikeBase = hasUnitUpg ? '#9a3412' : '#b45309';
    const spikeTip = hasUnitUpg ? '#fca5a5' : '#fef9c3';

    // 4 short sturdy desert legs tucked close to flanks
    addSprawlLeg(6.2, -6.0, 3.4, 8.2, -8.4, 2.4, 9.2 + stepA * 0.7, -10.2, 0, 2.9, 2.2, 1.8, sand, dark, hi, 'claws', spikeTip);
    addSprawlLeg(6.2, 6.0, 3.4, 8.2, 8.4, 2.4, 9.2 + stepB * 0.7, 10.2, 0, 2.9, 2.2, 1.8, sand, dark, hi, 'claws', spikeTip);
    addSprawlLeg(-6.8, -6.0, 3.4, -8.8, -8.6, 2.4, -8.2 + stepB * 0.7, -10.4, 0, 3.1, 2.3, 1.8, sand, dark, hi, 'claws', spikeTip);
    addSprawlLeg(-6.8, 6.0, 3.4, -8.8, 8.6, 2.4, -8.2 + stepA * 0.7, 10.4, 0, 3.1, 2.3, 1.8, sand, dark, hi, 'claws', spikeTip);

    for (const side of [-1, 1]) {
      addThorn(8.2, side * 8.4, 3.6, 0, side * 2.0, 2.5, spikeBase, spikeTip, 0.3);
      addThorn(-8.8, side * 8.6, 3.6, 0, side * 2.0, 2.5, spikeBase, spikeTip, 0.3);
    }

    // Smooth continuous upturned thorny desert tail tapering cleanly to tip
    addSmoothRibbon(
      [
        [-10.5, 0, 5.6, 3.8],
        [-17.5, 0, 7.8, 2.4],
        [-24.0, 0, 11.0, 0.85],
      ],
      sand,
      dark,
      hi,
      { bandCol: saddle, bandPositions: [0.42, 0.72], bandWidth: 0.06 }
    );
    for (const [tf, tu] of [
      [-13.5, 7.6],
      [-17.8, 9.5],
      [-21.8, 11.6],
    ] as const) {
      addThorn(tf, -1.3, tu, -1.0, -1.5, 3.2, spikeBase, spikeTip, 0.3);
      addThorn(tf, 1.3, tu, -1.0, 1.5, 3.2, spikeBase, spikeTip, 0.3);
    }

    // Larger, broader armored body + terracotta saddles + prominent false-head spiked neck boss
    push(depthOf(0, 0, 6.8), () => {
      projEll(-0.5, 0, 6.8, 12.6, 8.8, 6.2, sand, dark, hi);
      projEll(-5.2, 0, 9.6, 4.4, 6.5, 3.4, saddle, dark, '#ea580c');
      projEll(2.8, 0, 9.8, 4.4, 6.7, 3.4, saddle, dark, '#ea580c');
      projEll(9.8, 0, 12.6, 3.8, 4.0, 3.8, sand, dark, hi);
      projEll(6.0, 0, 11.8, 3.2, 4.6, 2.8, team.flag, team.trimDark, team.flagHi);
    });
    for (const sf of [-8.8, -4.4, 0.2, 4.8, 9.5]) {
      addThorn(sf, -5.4, 9.6, -0.7, -2.8, 4.0, spikeBase, spikeTip, 0.4);
      addThorn(sf, 0, 12.6, -0.7, 0, 4.4, spikeBase, spikeTip, 0.4);
      addThorn(sf, 5.4, 9.6, -0.7, 2.8, 4.0, spikeBase, spikeTip, 0.4);
    }

    // Bolder horned Moloch skull with giant curved brow horns & crimson eye
    push(depthOf(16, 0, 8.4), () => {
      projEll(15.6, 0, 8.2, 5.2, 5.0, 4.2, sand, dark, hi);
      projEll(19.8, 0, 7.2, 2.8, 3.2, 2.8, saddle, dark, sand);
      for (const side of [-1, 1]) {
        const [ex, ey] = proj(16.4, side * 3.4, 9.2);
        p.ellipse(ex, ey, 1.55, 1.4, '#ef4444', '#7f1d1d');
        p.set(ex, ey, '#09090b');
      }
    });
    for (const side of [-1, 1]) {
      addThorn(14.8, side * 3.0, 11.6, -2.0, side * 2.0, 5.0, spikeBase, spikeTip, 0.6);
    }
  }

  // ================= 9. TYRANNOSAURUS REX (r_trex) =================
  // Stockier, grounded apex predator: shorter muscular bird-like digitigrade legs,
  // silky-smooth continuous balancing tiger-striped tail, colossal deep-snouted jaw & fierce talons!
  else if (defId === 'r_trex') {
    // Realistic Tyrannosaurus rex: earthy dark olive-brown predator hide, heavy sculpted boxy skull
    // with lacrimal brow ridges & serrated teeth, horizontal ribcage & long counterbalancing tail,
    // massive muscular digitigrade hind legs, and tiny 2-fingered arms!
    const hide = '#594b34';
    const dark = '#211a10';
    const stripe = '#322819';
    const hi = '#917d5a';
    const belly = '#b8a57d';
    const bone = '#f7f1de';

    const isBite = parsedPose.kind === 'bite';
    const jawOpen = isBite
      ? parsedPose.stage === 0
        ? 7.6
        : parsedPose.stage === 1
        ? 3.8
        : parsedPose.stage === 2
        ? 0.0
        : 1.8
      : 0;
    const upperPitch = isBite
      ? parsedPose.stage === 0
        ? 3.6
        : parsedPose.stage === 1
        ? 1.4
        : parsedPose.stage === 2
        ? -0.6
        : 0.3
      : 0;
    const isTailSwipe = parsedPose.kind === 'tail';
    const tailSweepSide = isTailSwipe
      ? parsedPose.stage === 0
        ? -16.0
        : parsedPose.stage === 1
        ? -26.0
        : parsedPose.stage === 2
        ? 28.0
        : parsedPose.stage === 3
        ? 22.0
        : 7.0
      : wave * 2.4;
    const tailSweepFwd = isTailSwipe
      ? parsedPose.stage === 0
        ? 2.0
        : parsedPose.stage === 1
        ? 12.0
        : parsedPose.stage === 2
        ? 14.0
        : parsedPose.stage === 3
        ? 22.0
        : 4.0
      : 0;
    const rexLiftA = frame > 0 ? Math.max(0, Math.cos(((frame - 1) / 8) * Math.PI * 2)) * 2.8 : 0;
    const rexLiftB = frame > 0 ? Math.max(0, -Math.cos(((frame - 1) / 8) * Math.PI * 2)) * 2.8 : 0;

    // Massive muscular digitigrade tyrannosaur hind legs + 3 clawed toes + dewclaw
    for (const side of [-1, 1]) {
      const step = side < 0 ? stepA * 1.35 : stepB * 1.35;
      const lift = side < 0 ? rexLiftA : rexLiftB;
      const sHip = side * 6.8;
      const sFoot = side * 7.4;
      addSmoothRibbon(
        [
          [-1.5, sHip, 12.2, 5.4],
          [3.6 + step * 0.35, sFoot, 7.6 + lift * 0.45, 3.6],
          [-2.2 + step * 0.72, sFoot, 3.4 + lift * 0.8, 2.3],
          [2.0 + step, sFoot, 0.3 + lift, 2.3],
        ],
        hide,
        dark,
        hi,
        { bandCol: stripe, bandPositions: [0.35, 0.72], bandWidth: 0.08, bias: side * 0.4 }
      );
      push(depthOf(2.2 + step, sFoot, 0.5 + lift, side * 0.6), () => {
        const [fx, fy] = proj(2.0 + step, sFoot, 0.3 + lift);
        for (const [df, ds] of [
          [4.8, 0],
          [3.6, side * 2.6],
          [2.8, -side * 2.2],
        ] as const) {
          const [tx, ty] = proj(2.0 + step + df, sFoot + ds, lift * 0.7);
          p.thickLine(fx, fy, tx, ty, stripe);
          p.set(tx + cos, ty, bone);
        }
      });
    }

    // Sleek, agile counterbalancing T-Rex tail (less thick); during Tail Swipe, draw only the pelvis stump
    // so engine.ts draws the seamless high-speed sweeping tail whip without doubling
    addSmoothRibbon(
      isTailSwipe
        ? [
            [-7.5, tailSweepSide * 0.05, 13.4, 4.5],
            [-12.0, tailSweepSide * 0.14, 13.2, 3.8],
          ]
        : [
            [-7.5, tailSweepSide * 0.08, 13.4, 4.6],
            [-17.0 + tailSweepFwd * 0.15, tailSweepSide * 0.32, 13.0, 3.5],
            [-27.5 + tailSweepFwd * 0.42, tailSweepSide * 0.68, 13.0, 2.4],
            [-37.5 + tailSweepFwd * 0.78, tailSweepSide * 1.02, 13.4, 1.4],
            [-46.5 + tailSweepFwd, tailSweepSide * 1.24, 13.8, 0.65],
          ],
      hide,
      dark,
      hi,
      { bandCol: stripe, bandPositions: isTailSwipe ? [] : [0.18, 0.38, 0.58, 0.78], bandWidth: 0.028 }
    );

    // Deep muscular horizontal theropod chest & pelvis + pale underbelly + subtle dark dorsal mottling + team war saddle
    push(depthOf(2.5, 0, 14.0), () => {
      projEll(3.0, 0, 10.6, 13.4, 7.2, 5.4, belly, dark, '#fef3c7');
      projEll(2.0, 0, 14.8, 14.2, 8.0, 7.0, hide, dark, hi);
      for (const [sf, ss, r1, r2] of [
        [-6.5, -2.5, 2.2, 1.4],
        [-1.8, 3.0, 2.0, 1.3],
        [3.2, -3.2, 2.1, 1.4],
        [7.5, 2.4, 1.8, 1.2],
      ] as const) {
        const [mx, my] = proj(sf, ss, 19.6);
        p.ellipse(mx, my, r1, r2, stripe);
      }
      projEll(5.2, 0, 19.2, 4.8, 6.0, 3.2, team.flag, team.trimDark, team.flagHi);
    });

    // Iconic tiny muscular 2-fingered T-Rex arms tucked high beneath deep chest
    for (const side of [-1, 1]) {
      push(depthOf(13.5, side * 5.8, 10.6, side * 0.5), () => {
        const [ax0, ay0] = proj(12.2, side * 5.4, 12.6);
        const [ax1, ay1] = proj(15.2, side * 6.0, 9.6);
        const [ax2, ay2] = proj(17.2, side * 5.1, 8.4);
        p.thickLine(ax0, ay0, ax1, ay1, hide);
        p.line(ax1, ay1, ax2, ay2, stripe);
        p.set(ax2 + cos, ay2 + 0.4, bone);
        p.set(ax2 + cos, ay2 - 0.6, bone);
      });
    }

    // Thick S-curved muscular neck into colossal boxy Tyrannosaurus skull with articulated snapping jaws!
    addSmoothRibbon(
      [
        [10.5, 0, 16.4, 6.2],
        [17.2, 0, 22.8 + upperPitch * 0.25, 5.3],
      ],
      hide,
      dark,
      hi,
      { bias: 1.0 }
    );
    const getLowerJawTopRimU = (tf: number): number => {
      const f0 = 18.8;
      const f1 = 24.8 - jawOpen * 0.14;
      const f2 = 30.6 - jawOpen * 0.28;
      if (tf <= f1) {
        const k = Math.max(0, Math.min(1, (tf - f0) / Math.max(0.1, f1 - f0)));
        const uCenter = 20.4 + (16.8 - jawOpen * 0.68 - 20.4) * k;
        const rJaw = 2.9 + (2.2 - 2.9) * k;
        return uCenter + rJaw * 0.85;
      }
      const k = Math.max(0, Math.min(1, (tf - f1) / Math.max(0.1, f2 - f1)));
      const uCenter = 16.8 - jawOpen * 0.68 + (16.4 - jawOpen * 1.12 - (16.8 - jawOpen * 0.68)) * k;
      const rJaw = 2.2 + (1.6 - 2.2) * k;
      return uCenter + rJaw * 0.85;
    };

    push(depthOf(24, 0, 24, 1.5), () => {
      projEll(14.5, 0, 18.8, 5.0, 4.2, 3.6, belly, dark, '#fef3c7');

      // Articulated hinged lower mandible drawn directly inside head layer before mouth & teeth
      {
        const jawNodes: Array<[number, number, number]> = [
          [18.8, 20.4, 2.9],
          [24.8 - jawOpen * 0.14, 16.8 - jawOpen * 0.68, 2.2],
          [30.6 - jawOpen * 0.28, 16.4 - jawOpen * 1.12, 1.6],
        ];
        const jawSamples: Array<{ x: number; y: number; r: number }> = [];
        for (let seg = 0; seg < jawNodes.length - 1; seg++) {
          const [f0, u0, r0] = jawNodes[seg];
          const [f1, u1, r1] = jawNodes[seg + 1];
          const [x0, y0] = proj(f0, 0, u0);
          const [x1, y1] = proj(f1, 0, u1);
          const sub = Math.max(6, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2.2));
          for (let i = seg === 0 ? 0 : 1; i <= sub; i++) {
            const k = i / sub;
            const [sx, sy] = proj(f0 + (f1 - f0) * k, 0, u0 + (u1 - u0) * k);
            jawSamples.push({ x: sx, y: sy, r: r0 + (r1 - r0) * k });
          }
        }
        for (const smp of jawSamples) {
          p.ellipse(smp.x, smp.y, smp.r, Math.max(0.65, smp.r * 0.9), dark);
        }
        for (const smp of jawSamples) {
          p.ellipse(smp.x - smp.r * 0.14, smp.y - smp.r * 0.22, smp.r * 0.82, Math.max(0.55, smp.r * 0.74), hide);
        }
        for (const smp of jawSamples) {
          p.ellipse(smp.x - smp.r * 0.2, smp.y + smp.r * 0.18, smp.r * 0.45, Math.max(0.45, smp.r * 0.38), belly);
        }
      }

      // Dark mouth shadow recess + deep crimson throat & tongue when jaws open!
      {
        const [m0x, m0y] = proj(21.4, dir === 'E' || dir === 'NE' || dir === 'SE' ? 1.8 : 0, 20.2 - jawOpen * 0.25);
        const [m1x, m1y] = proj(30.4, dir === 'E' || dir === 'NE' || dir === 'SE' ? 1.8 : 0, 19.6 - jawOpen * 0.55);
        p.thickLine(m0x, m0y, m1x, m1y, '#180505');
      }
      if (jawOpen > 0.9) {
        const [gx, gy] = proj(23.8, 0, 20.8 - jawOpen * 0.36);
        p.ellipse(gx, gy, 5.8, 2.2 + jawOpen * 0.28, '#991b1b', '#450a0a');
        const [tx, ty] = proj(25.2, 0, 19.6 - jawOpen * 0.55);
        p.ellipse(tx, ty, 3.8, 1.4, '#e11d48', '#881337');
        for (const side of [-1, 1]) {
          if (dir !== 'S' && side < 0) continue;
          const [jx0, jy0] = proj(19.8, side * 3.0, 22.8 + upperPitch * 0.2);
          const [jx1, jy1] = proj(21.4, side * 2.6, 19.2 - jawOpen * 0.45);
          p.thickLine(jx0, jy0, jx1, jy1, '#be123c');
        }
      }

      // In South-facing view, draw jaw teeth before upper snout ellipses so the snout naturally occludes rear roots
      if (dir === 'S') {
        for (const side of [-1, 1]) {
          for (let t = 1; t < 6; t++) {
            const tf = 21.8 + t * 2.05;
            const toothFrac = (t + 1) / 6;
            const [ux, uy] = proj(tf, side * 2.4, 22.6 + upperPitch * (0.35 + toothFrac * 0.55));
            const [, mandRimY] = proj(tf, side * 1.4, getLowerJawTopRimU(tf));
            const upperLen = t === 2 || t === 4 ? 3.2 : 2.5;
            const upperTipY = Math.min(uy + upperLen, mandRimY - 0.6);
            if (upperTipY > uy + 0.35) {
              p.line(ux, uy, ux, upperTipY, bone);
            }
            if (jawOpen > 1.0) {
              const ltf = tf + 0.3 - jawOpen * 0.04 * toothFrac;
              const [lx, ly] = proj(ltf, side * 1.4, getLowerJawTopRimU(ltf));
              const lowerTop = Math.max(uy + 0.6, ly - (jawOpen > 1.4 ? 2.2 : 1.3));
              if (lowerTop < ly - 0.35) {
                p.line(lx, ly, lx, lowerTop, bone);
              }
            }
          }
        }
      }

      // Broad muscular rear cranium + deep boxy tyrannosaur upper snout pitching upward when gaping
      projEll(19.6, 0, 26.2 + upperPitch * 0.32, 7.0, 5.8, 5.0, hide, dark, hi);
      projEll(27.8, 0, 25.8 + upperPitch * 0.78, 6.8, 4.0, 3.6, hide, dark, hi);
      projEll(32.8, 0, 25.5 + upperPitch, 2.5, 2.9, 2.8, hide, dark, hi);

      // Dark antorbital hollow & nostril
      for (const side of [-1, 1]) {
        const [fenX, fenY] = proj(25.6, side * 3.4, 25.6 + upperPitch * 0.65);
        p.ellipse(fenX, fenY, 2.2, 1.4, stripe);
        const [nosX, nosY] = proj(33.2, side * 1.4, 27.0 + upperPitch);
        p.set(nosX, nosY, '#09090b');

        // Serrated tyrannosaur teeth strictly inside the upper mouth gap above the lower mandible rim
        if ((dir === 'NE' || dir === 'E' || dir === 'SE') && side > 0) {
          for (let t = 0; t < 6; t++) {
            const tf = 21.6 + t * 2.05;
            const toothFrac = (t + 1) / 6;
            const [ux, uy] = proj(tf, side * 2.2, 22.6 + upperPitch * (0.35 + toothFrac * 0.55));
            const [, mandRimY] = proj(tf, side * 1.3, getLowerJawTopRimU(tf));
            const upperLen = (t === 2 || t === 4 ? 3.4 : 2.7) + (jawOpen > 1.2 ? 0.6 : 0);
            const upperTipY = Math.min(uy + upperLen, mandRimY - 0.6);
            if (upperTipY > uy + 0.35) {
              p.line(ux, uy, ux, upperTipY, bone);
              if (t % 2 === 0 && upperTipY > uy + 1.0) {
                p.set(ux + cos, uy + 0.5, bone);
              }
            }
            if (jawOpen > 1.0) {
              const ltf = tf + 0.6 - jawOpen * 0.04 * toothFrac;
              const [lx, ly] = proj(ltf, side * 1.4, getLowerJawTopRimU(ltf));
              const lowerLen = jawOpen > 1.4 ? 2.3 : 1.5;
              const lowerTipY = Math.max(uy + 0.5, ly - lowerLen);
              if (lowerTipY < ly - 0.35) {
                p.line(lx, ly, lx, lowerTipY, bone);
              }
            }
          }
        }
        // Iconic ridged lacrimal brow crest over keen amber-gold predator eye
        const [bx, by] = proj(21.0, side * 4.0, 29.5 + upperPitch * 0.45);
        p.ellipse(bx, by, 2.6, 1.6, stripe, dark, hi);
        const [ex, ey] = proj(21.2, side * 4.2, 27.4 + upperPitch * 0.45);
        p.ellipse(ex, ey, 1.7, 1.5, '#f59e0b', '#78350f', '#fef08a');
        p.line(ex, ey - 1, ex, ey + 1, '#09090b');
      }
    });
  } else if (defId === 'r_draco') {
    // ================= 10. DRACO LIZARD (r_draco) =================
    // Gecko-sized flying dragon (*Draco volans*): mottled mossy-olive & bark-brown agamid lizard
    // with bright saffron-yellow throat dewlap, banded whip tail, folded ribbed flank patagia on ground,
    // and broad vibrant amber/orange spotted ribbed gliding wings fanned wide when airborne!
    const body = hasUnitUpg ? '#4d5d22' : '#6b7c32';
    const shade = '#3f4a1c';
    const hi = '#a3b859';
    const bandCol = '#2e3116';
    const belly = '#fef3c7';
    const dewlapCol = '#facc15';
    const dewlapEdge = '#ea580c';
    const isGliding = pose === 'glide';
    const isBite = parsedPose.kind === 'bite';
    const jawOpen = isBite ? (parsedPose.stage === 0 ? 3.2 : parsedPose.stage === 1 ? 1.1 : 0.2) : 0;
    const headFwd = isBite ? (parsedPose.stage === 0 ? -0.9 : parsedPose.stage === 1 ? 2.2 : 0.6) : 0;
    const headLift = isGliding ? 0.8 : isBite ? (parsedPose.stage === 0 ? 1.3 : -0.7) : 0;
    const tailWag = isGliding ? wave * 0.7 : frame > 0 ? wave * 2.1 : 0;
    const wingWave = isGliding ? wave * 0.85 : 0;

    // 4 slender agamid legs: brisk stepping on ground, tucked streamlined alongside flanks/hips in flight
    if (isGliding) {
      for (const side of [-1, 1]) {
        addSprawlLeg(4.6, side * 2.6, 4.6, 3.2, side * 5.2, 4.3, 1.0, side * 6.8, 3.8, 1.4, 1.1, 0.9, body, shade, hi, 'claws', '#e7e5e4');
        addSprawlLeg(-5.8, side * 2.4, 4.4, -9.2, side * 4.4, 4.0, -12.8, side * 4.0, 3.6, 1.5, 1.1, 0.9, body, shade, hi, 'claws', '#e7e5e4');
      }
    } else {
      addSprawlLeg(4.5, -2.8, 3.8, 6.8, -5.8, 2.8, 8.8 + stepA * 0.75, -7.8, 0, 1.6, 1.25, 1.0, body, shade, hi, 'claws', '#e7e5e4');
      addSprawlLeg(4.5, 2.8, 3.8, 6.8, 5.8, 2.8, 8.8 + stepB * 0.75, 7.8, 0, 1.6, 1.25, 1.0, body, shade, hi, 'claws', '#e7e5e4');
      addSprawlLeg(-5.2, -2.8, 3.6, -7.2, -5.8, 2.6, -6.5 + stepB * 0.75, -7.8, 0, 1.7, 1.25, 1.0, body, shade, hi, 'claws', '#e7e5e4');
      addSprawlLeg(-5.2, 2.8, 3.6, -7.2, 5.8, 2.6, -6.5 + stepA * 0.75, 7.8, 0, 1.7, 1.25, 1.0, body, shade, hi, 'claws', '#e7e5e4');
    }

    // Iconic Draco ribbed patagia (gliding wing membranes) between forelimbs and hindlimbs
    for (const side of [-1, 1]) {
      if (isGliding) {
        // Broad fanned semicircular patagium wing with warm amber/vermilion/gold bands, spots & 6 bone ribs!
        const wLift = 4.9 + wingWave * 0.7;
        const pts3D: [number, number, number][] = [
          [4.2, side * 3.0, 5.4],
          [3.6, side * 12.2, wLift + 0.6],
          [1.0, side * 17.4, wLift + 0.2],
          [-2.6, side * 17.8, wLift - 0.1],
          [-5.6, side * 14.2, wLift - 0.4],
          [-6.4, side * 7.2, 4.9],
          [-6.2, side * 2.8, 5.0],
        ];
        push(depthOf(-1.0, side * 10.5, 4.8, side * 0.2), () => {
          const pts2D = pts3D.map(([f, s, u]) => proj(f, s, u));
          p.poly(pts2D, hasUnitUpg ? '#ef4444' : '#f97316', '#7c2d12', '#fdba74');

          // Warm golden-amber outer membrane margin
          const outerBand: [number, number][] = [
            proj(3.2, side * 9.6, wLift + 0.4),
            proj(3.5, side * 12.2, wLift + 0.6),
            proj(1.0, side * 17.2, wLift + 0.2),
            proj(-2.6, side * 17.6, wLift - 0.1),
            proj(-5.4, side * 14.0, wLift - 0.4),
            proj(-5.2, side * 10.0, wLift - 0.2),
          ];
          p.poly(outerBand, hasUnitUpg ? '#fde047' : '#facc15');

          // Rich crimson-vermilion inner wing wash near the ribs
          const innerBand: [number, number][] = [
            proj(3.8, side * 3.4, 5.3),
            proj(3.0, side * 8.6, wLift + 0.2),
            proj(-1.2, side * 10.6, wLift),
            proj(-5.0, side * 7.8, 5.0),
            proj(-5.8, side * 3.2, 5.0),
          ];
          p.poly(innerBand, hasUnitUpg ? '#dc2626' : '#ea580c');

          // 6 elongated thoracic rib rays supporting the gliding membrane
          for (let r = 0; r < 6; r++) {
            const t = r / 5;
            const rf0 = 3.4 - t * 8.6;
            const rf1 = 3.0 - t * 8.2;
            const rs1 = 12.0 + Math.sin(t * Math.PI) * 5.6;
            const [rx0, ry0] = proj(rf0, side * 3.2, 5.2);
            const [rx1, ry1] = proj(rf1, side * rs1, wLift + (0.4 - t * 0.6));
            p.line(rx0, ry0, rx1, ry1, '#451a03');
          }

          // Characteristic dark chocolate-brown Draco wing spots & scalloped bands
          for (const [sf, ss] of [
            [1.6, 8.2],
            [0.8, 12.8],
            [-1.2, 10.2],
            [-2.2, 14.6],
            [-3.8, 11.4],
          ] as const) {
            const [sx, sy] = proj(sf, side * ss, wLift + 0.1);
            p.ellipse(sx, sy, 1.35, 1.0, '#451a03');
          }
        });
      } else {
        // Neatly folded patagia tucked along flanks on the ground — flashes hint of orange/amber pattern
        push(depthOf(-1.2, side * 4.4, 4.6, side * 0.25), () => {
          const foldPts: [number, number][] = [
            proj(3.6, side * 3.2, 5.1),
            proj(1.5, side * 5.2, 4.6),
            proj(-2.8, side * 5.3, 4.4),
            proj(-6.0, side * 3.8, 4.6),
            proj(-5.6, side * 2.8, 5.0),
          ];
          p.poly(foldPts, '#c2410c', '#451a03', '#fb923c');
          const [fx0, fy0] = proj(1.8, side * 4.5, 4.7);
          const [fx1, fy1] = proj(-4.2, side * 4.4, 4.6);
          p.line(fx0, fy0, fx1, fy1, '#facc15');
        });
      }
    }

    // Long slender banded whip tail (aerodynamic rudder in glide, subtle sway on ground)
    addSmoothRibbon(
      [
        [-7.5, 0, 5.1, 2.5],
        [-13.0, tailWag * 0.35, 5.0, 1.85],
        [-19.2, tailWag * 0.75, 4.9, 1.2],
        [-25.5, tailWag * 1.05, 4.9, 0.55],
      ],
      body,
      shade,
      hi,
      { bandCol, bandPositions: [0.22, 0.44, 0.66, 0.85], bandWidth: 0.06 }
    );

    // Slender agamid torso + lichen mottling + low dorsal crest + team shoulder harness
    push(depthOf(0, 0, 5.2, 0.1), () => {
      projEll(0, 0, 3.8, 8.4, 3.5, 2.4, belly, shade, belly);
      projEll(-0.5, 0, 5.2, 8.6, 3.6, 2.9, body, shade, hi);
      projEll(3.4, 0, 6.4, 2.8, 3.2, 2.1, team.flag, team.trimDark, team.flagHi);
      for (const [df, ds] of [
        [-4.2, 0],
        [-2.0, -1.1],
        [-1.8, 1.1],
        [0.4, -0.9],
        [0.6, 1.0],
      ] as const) {
        const [bx, by] = proj(df, ds, 7.6);
        p.rect(bx - 0.7, by - 0.5, 1.5, 1.1, bandCol);
      }
    });
    // Low spiky nuchal/dorsal crest along neck & back
    for (const cf of [6.4, 4.2, 1.8, -0.6, -3.0]) {
      addThorn(cf, 0, 7.4, -0.7, 0, 1.3, shade, hi, 0.2);
    }

    // Angular agamid head + vivid yellow throat dewlap + articulated biting jaws
    push(depthOf(12.2 + headFwd, 0, 6.2 + headLift, 0.3), () => {
      // Neck & bright yellow-orange gular dewlap flag under throat (flared on ground/display, tucked in flight)
      projEll(8.0 + headFwd * 0.4, 0, 5.7 + headLift * 0.5, 3.2, 2.5, 2.3, body, shade, hi);
      if (!isGliding) {
        const [d0x, d0y] = proj(10.0 + headFwd * 0.6, 0, 4.4 + headLift);
        const [d1x, d1y] = proj(13.8 + headFwd * 0.8, 0, 3.9 + headLift - jawOpen * 0.4);
        const [d2x, d2y] = proj(11.4 + headFwd * 0.7, 0, 1.1 + headLift - jawOpen * 0.5);
        p.poly(
          [
            [d0x, d0y],
            [d1x, d1y],
            [d2x, d2y],
          ],
          dewlapCol,
          dewlapEdge,
          '#fef08a'
        );
      } else {
        projEll(11.5, 0, 4.3 + headLift, 2.4, 1.3, 1.0, dewlapCol, dewlapEdge);
      }

      if (jawOpen > 0.5) {
        projEll(15.2 + headFwd, 0, 4.1 + headLift - jawOpen * 0.85, 3.5, 1.8, 1.1, belly, shade, '#ffffff');
        const [mx, my] = proj(14.8 + headFwd, 0, 5.3 + headLift - jawOpen * 0.35);
        p.ellipse(mx, my, 2.5, 1.4, '#e11d48', '#881337');
      }

      // Sculpted agamid skull & pointed snout
      projEll(12.2 + headFwd, 0, 6.4 + headLift + jawOpen * 0.2, 3.9, 3.3, 2.9, body, shade, hi);
      projEll(16.6 + headFwd, 0, 5.8 + headLift + jawOpen * 0.4, 3.1, 2.1, 1.9, body, shade, hi);

      if (jawOpen > 0.5) {
        for (const side of [-1, 1]) {
          for (let t = 0; t < 3; t++) {
            const tf = 14.6 + headFwd + t * 1.4;
            const [ux, uy] = proj(tf, side * 1.5, 4.8 + headLift + jawOpen * 0.35);
            p.set(ux, uy, '#fef9c3');
            const [lx, ly] = proj(tf + 0.3, side * 1.3, 4.4 + headLift - jawOpen * 0.65);
            p.set(lx, ly, '#fef9c3');
          }
        }
      }

      const [nx, ny] = proj(19.0 + headFwd, 0, 5.9 + headLift + jawOpen * 0.4);
      p.set(nx, ny, bandCol);
      for (const side of [-1, 1]) {
        const [brow0x, brow0y] = proj(11.4 + headFwd, side * 2.4, 7.9 + headLift + jawOpen * 0.2);
        const [brow1x, brow1y] = proj(15.0 + headFwd, side * 2.0, 7.2 + headLift + jawOpen * 0.3);
        p.line(brow0x, brow0y, brow1x, brow1y, hi);
        const [ex, ey] = proj(12.8 + headFwd, side * 2.7, 7.2 + headLift + jawOpen * 0.2);
        p.ellipse(ex, ey, 1.5, 1.4, '#f59e0b', '#78350f', '#fef08a');
        p.set(ex, ey, '#09090b');
      }
    });
  } else {
    return null;
  }

  cmds.sort((a, b) => a.depth - b.depth);
  for (const c of cmds) c.draw();

  p.applyOutline(outlineCol);
  return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
}

function parseMammalPose(pose: string): { kind: string; stage: number; isSwim: boolean } {
  const isSwim = pose === 'swim' || pose.startsWith('swim_');
  const base = pose.startsWith('swim_') ? pose.slice(5) : pose;
  if (base === 'swim') return { kind: 'swim', stage: 0, isSwim: true };
  if (base === 'charge') return { kind: 'charge', stage: 0, isSwim };
  if (base.startsWith('pinch_')) return { kind: 'pinch', stage: Number(base.split('_')[1] ?? '0'), isSwim };
  if (base.startsWith('dig_')) return { kind: 'dig', stage: Number(base.split('_')[1] ?? '0'), isSwim };
  if (base.startsWith('bite_')) return { kind: 'bite', stage: Number(base.split('_')[1] ?? '1'), isSwim };
  if (base.startsWith('throw_')) return { kind: 'throw', stage: Number(base.split('_')[1] ?? '1'), isSwim };
  if (base.startsWith('lclaw_')) return { kind: 'lclaw', stage: Number(base.split('_')[1] ?? '0'), isSwim };
  if (base.startsWith('rclaw_')) return { kind: 'rclaw', stage: Number(base.split('_')[1] ?? '0'), isSwim };
  if (base.startsWith('claw_')) return { kind: 'claw', stage: Number(base.split('_')[1] ?? '0'), isSwim };
  if (base.startsWith('heal_')) return { kind: 'heal', stage: Number(base.split('_')[1] ?? '0'), isSwim };
  if (base.startsWith('gore_')) return { kind: 'gore', stage: Number(base.split('_')[1] ?? '1'), isSwim };
  if (base.startsWith('stomp_')) return { kind: 'stomp', stage: Number(base.split('_')[1] ?? '1'), isSwim };
  if (base.startsWith('roar_')) return { kind: 'roar', stage: Number(base.split('_')[1] ?? '0'), isSwim };
  if (base.startsWith('spray_')) return { kind: 'spray', stage: Number(base.split('_')[1] ?? '0'), isSwim };
  if (base.startsWith('quills_')) return { kind: 'quills', stage: Number(base.split('_')[1] ?? '14'), isSwim };
  if (base.startsWith('shoot_')) return { kind: 'shoot', stage: Number(base.split('_')[1] ?? '14'), isSwim };
  return { kind: 'idle', stage: 0, isSwim };
}

function buildMammalUnitSprite(
  defId: string,
  team: TeamPalette,
  frame: number,
  dir: SpriteDir,
  pose: string,
  upgMask = 0
): SpriteCacheEntry | null {
  const hasUnitUpg = (upgMask & 1) !== 0;
  const hasRaceUpg = (upgMask & 2) !== 0;
  const saddleCol = hasRaceUpg ? team.flagHi : team.flag;
  const saddleShade = hasRaceUpg ? '#b45309' : team.trimDark;
  const wave = frame > 0 ? Math.sin(((frame - 1) / 8) * Math.PI * 2) : 0;
  const wave2 = frame > 0 ? Math.cos(((frame - 1) / 8) * Math.PI * 2) : 0;
  const stepA = wave * 2.8;
  const stepB = -stepA;
  const liftA = frame > 0 ? Math.max(0, Math.cos(((frame - 1) / 8) * Math.PI * 2)) : 0;
  const liftB = frame > 0 ? Math.max(0, -Math.cos(((frame - 1) / 8) * Math.PI * 2)) : 0;
  const parsedPose = parseMammalPose(pose);

  const dirAngle =
    dir === 'E'
      ? 0
      : dir === 'N'
      ? -Math.PI / 2
      : dir === 'S'
      ? Math.PI / 2
      : dir === 'NE'
      ? -Math.PI * 0.25
      : Math.PI * 0.25;
  const cos = Math.cos(dirAngle);
  const sin = Math.sin(dirAngle);
  const ySquash = 0.90;
  const uLift = 0.68;
  const gx = (f: number, s: number) => cos * f - sin * s;
  const gy = (f: number, s: number) => sin * f + cos * s;

  const isVertical = dir === 'N' || dir === 'S';
  const dim: [number, number] =
    defId === 'm_mammoth'
      ? isVertical
        ? [120, 158]
        : [162, 132]
      : defId === 'm_elephant'
      ? isVertical
        ? [94, 124]
        : [124, 98]
      : defId === 'm_rhino'
      ? isVertical
        ? [88, 122]
        : [124, 88]
      : defId === 'm_bat'
      ? isVertical
        ? [92, 76]
        : [94, 72]
      : defId === 'm_porcupine'
      ? isVertical
        ? [82, 108]
        : [112, 82]
      : defId === 'm_wolf'
      ? isVertical
        ? [76, 102]
        : [106, 76]
      : defId === 'm_skunk'
      ? isVertical
        ? [70, 96]
        : [100, 72]
      : defId === 'm_monkey'
      ? isVertical
        ? [76, 98]
        : [98, 82]
      : defId === 'm_beaver'
      ? isVertical
        ? [58, 76]
        : [78, 56]
      : defId === 'm_mole'
      ? isVertical
        ? [62, 74]
        : [76, 62]
      : isVertical
      ? [50, 70]
      : [70, 52]; // m_worker

  const p = new PixBuf(dim[0], dim[1]);
  const cx =
    defId === 'm_mammoth' && dir === 'E'
      ? p.w * 0.5 + 6
      : defId === 'm_elephant' && dir === 'E'
      ? p.w * 0.5 + 4
      : defId === 'm_rhino' && dir === 'E'
      ? p.w * 0.5 + 4
      : defId === 'm_porcupine' && dir === 'E'
      ? p.w * 0.5 + 3
      : defId === 'm_wolf' && dir === 'E'
      ? p.w * 0.5 + 3
      : defId === 'm_skunk' && dir === 'E'
      ? p.w * 0.5 + 2
      : defId === 'm_monkey' && dir === 'E'
      ? p.w * 0.5 + 2
      : defId === 'm_beaver' && dir === 'E'
      ? p.w * 0.5 + 2
      : defId === 'm_worker' && dir === 'E'
      ? p.w * 0.5 + 3
      : p.w * 0.5;
  const cy =
    defId === 'm_mammoth'
      ? dir === 'S'
        ? p.h * 0.5 + 14
        : dir === 'N'
        ? p.h * 0.5 + 19
        : p.h * 0.5 + 16
      : defId === 'm_elephant'
      ? dir === 'S'
        ? p.h * 0.5 + 11
        : dir === 'N'
        ? p.h * 0.5 + 14
        : p.h * 0.5 + 12
      : defId === 'm_rhino'
      ? p.h * 0.5 + 9
      : defId === 'm_porcupine'
      ? p.h * 0.5 + 9
      : defId === 'm_monkey'
      ? p.h * 0.5 + 9
      : defId === 'm_wolf' || defId === 'm_skunk'
      ? p.h * 0.5 + 7
      : defId === 'm_bat'
      ? p.h * 0.5 + 3
      : p.h * 0.5 + 5;

  const proj = (f: number, s: number, u: number): [number, number] => [
    cx + gx(f, s),
    cy + gy(f, s) * ySquash - u * uLift,
  ];
  const depthOf = (f: number, s: number, u: number, bias = 0) => gy(f, s) * ySquash + u * 0.1 + bias;
  const screenAng = Math.atan2(sin * ySquash, cos);
  const fScreen = Math.hypot(cos, sin * ySquash);

  const projEll = (
    f: number,
    s: number,
    u: number,
    rf: number,
    rs: number,
    ru: number,
    col: string,
    shade?: string,
    hi?: string
  ) => {
    const [x, y] = proj(f, s, u);
    const rx = Math.max(rf * fScreen, Math.abs(sin) * ru * 0.68);
    const ry = Math.hypot(rs * sin, Math.max(rs * ySquash, ru * 0.68) * cos);
    p.ellipseAng(x, y, rx, ry, screenAng, col, shade, hi);
  };

  type DrawCmd = { depth: number; draw: () => void };
  const cmds: DrawCmd[] = [];
  const push = (depth: number, draw: () => void) => cmds.push({ depth, draw });

  const poly3D = (
    pts: Array<[number, number, number]>,
    col: string,
    shade?: string,
    hi?: string,
    bias = 0
  ) => {
    let af = 0;
    let as = 0;
    let au = 0;
    for (const [f, s, u] of pts) {
      af += f;
      as += s;
      au += u;
    }
    const n = pts.length || 1;
    push(depthOf(af / n, as / n, au / n, bias), () => {
      p.poly(
        pts.map(([f, s, u]) => proj(f, s, u)),
        col,
        shade,
        hi
      );
    });
  };

  type RibbonNode = [number, number, number, number];
  const addSmoothRibbon = (
    nodes: RibbonNode[],
    col: string,
    shade: string,
    hi: string,
    options?: {
      bandCol?: string;
      bandShade?: string;
      bandPositions?: number[];
      bandWidth?: number;
      bias?: number;
    }
  ) => {
    if (nodes.length < 2) return;
    const samples: Array<{ f: number; s: number; u: number; r: number; t: number; d: number }> = [];
    const totalSegs = nodes.length - 1;
    for (let seg = 0; seg < totalSegs; seg++) {
      const [f0, s0, u0, r0] = nodes[seg];
      const [f1, s1, u1, r1] = nodes[seg + 1];
      const [x0, y0] = proj(f0, s0, u0);
      const [x1, y1] = proj(f1, s1, u1);
      const dist = Math.hypot(x1 - x0, y1 - y0);
      const sub = Math.max(6, Math.ceil(dist * 2.2));
      const startI = seg === 0 ? 0 : 1;
      for (let i = startI; i <= sub; i++) {
        const lt = i / sub;
        const ft = f0 + (f1 - f0) * lt;
        const st = s0 + (s1 - s0) * lt;
        const ut = u0 + (u1 - u0) * lt;
        const rt = r0 + (r1 - r0) * lt;
        const gt = (seg + lt) / totalSegs;
        samples.push({ f: ft, s: st, u: ut, r: rt, t: gt, d: depthOf(ft, st, ut, options?.bias ?? 0) });
      }
    }
    if (samples.length < 2) return;
    const avgD = samples.reduce((acc, s) => acc + s.d, 0) / samples.length;
    push(avgD, () => {
      for (const smp of samples) {
        const [x, y] = proj(smp.f, smp.s, smp.u);
        p.ellipse(x, y, smp.r, Math.max(0.65, smp.r * 0.90), shade);
      }
      for (const smp of samples) {
        if (smp.r < 0.75) continue;
        const [x, y] = proj(smp.f, smp.s, smp.u);
        p.ellipse(
          x - smp.r * 0.14,
          y - smp.r * 0.22,
          smp.r * 0.82,
          Math.max(0.55, smp.r * 0.74),
          col
        );
      }
      for (const smp of samples) {
        if (smp.r < 1.15) continue;
        const [x, y] = proj(smp.f, smp.s, smp.u);
        p.ellipse(
          x - smp.r * 0.28,
          y - smp.r * 0.42,
          smp.r * 0.44,
          Math.max(0.45, smp.r * 0.36),
          hi
        );
      }
      if (options?.bandCol && options.bandPositions && options.bandPositions.length > 0) {
        const bw = options.bandWidth ?? 0.035;
        for (const smp of samples) {
          if (smp.r < 0.9) continue;
          const inBand = options.bandPositions.some((bp) => Math.abs(smp.t - bp) <= bw);
          if (!inBand) continue;
          const [x, y] = proj(smp.f, smp.s, smp.u);
          p.ellipse(x, y, smp.r * 0.92, Math.max(0.6, smp.r * 0.82), options.bandCol, options.bandShade ?? shade);
        }
      }
    });
  };

  const addMammalLeg = (
    fHip: number,
    sHip: number,
    uHip: number,
    fKnee: number,
    sKnee: number,
    uKnee: number,
    fFoot: number,
    sFoot: number,
    uFoot: number,
    rHip: number,
    rKnee: number,
    rFoot: number,
    col: string,
    shade: string,
    hi: string,
    footStyle: 'paw' | 'hoof' | 'pillar' | 'webbed' | 'shovel' | 'tinyPink',
    accentCol = '#e2e8f0',
    bias = 0
  ) => {
    addSmoothRibbon(
      [
        [fHip, sHip, uHip, rHip],
        [fKnee, sKnee, uKnee, rKnee],
        [fFoot, sFoot, uFoot, rFoot],
      ],
      col,
      shade,
      hi,
      { bias }
    );
    const sideSign = sFoot >= 0 ? 1 : -1;
    push(depthOf(fFoot, sFoot, uFoot, bias + 0.35), () => {
      const [fx, fy] = proj(fFoot, sFoot, uFoot);
      if (footStyle === 'tinyPink') {
        p.ellipse(fx, fy, rFoot + 0.7, rFoot + 0.45, accentCol, '#f43f5e');
        for (const [df, ds] of [
          [1.2, sideSign * 0.25],
          [0.8, sideSign * 0.9],
        ] as const) {
          const [tx, ty] = proj(fFoot + df, sFoot + ds, uFoot);
          p.set(tx, ty, '#ffe4e6');
        }
      } else if (footStyle === 'paw') {
        p.ellipse(fx + cos * 0.75, fy + sin * 0.5, rFoot + 1.0, rFoot + 0.65, col, shade, hi);
        for (const [df, ds] of [
          [1.8, -0.35 * sideSign],
          [2.0, 0.35 * sideSign],
          [1.2, 1.15 * sideSign],
        ] as const) {
          const [cx2, cy2] = proj(fFoot + df, sFoot + ds, uFoot);
          p.set(cx2, cy2, accentCol);
        }
      } else if (footStyle === 'hoof') {
        p.ellipse(fx, fy, rFoot + 1.0, rFoot + 0.7, '#1e293b', '#0f172a', '#475569');
        for (const ds of [-0.9, 0, 0.9]) {
          const [nx, ny] = proj(fFoot + 1.6, sFoot + ds, uFoot);
          p.set(nx, ny, '#94a3b8');
        }
      } else if (footStyle === 'pillar') {
        p.ellipse(fx, fy, rFoot + 1.1, rFoot + 0.75, col, shade, hi);
        for (const [df, ds] of [
          [2.4, -0.9 * sideSign],
          [2.8, 0.4 * sideSign],
          [1.7, 1.8 * sideSign],
        ] as const) {
          const [nx, ny] = proj(fFoot + df, sFoot + ds, uFoot);
          p.rect(nx - 0.7, ny - 0.7, 1.7, 1.7, accentCol);
        }
      } else if (footStyle === 'webbed') {
        p.ellipse(fx, fy, rFoot + 0.9, rFoot + 0.7, '#27272a', '#09090b');
        for (const [df, ds] of [
          [2.5, sideSign * 0.15],
          [1.8, sideSign * 1.65],
          [0.1, sideSign * 2.1],
        ] as const) {
          const [tx, ty] = proj(fFoot + df, sFoot + ds, uFoot);
          p.thickLine(fx, fy, tx, ty, accentCol);
        }
      } else {
        // Broad excavator shovel mole paws (pink palms, not red!) with 4 prominent curved ivory claws
        p.ellipse(fx + cos * 0.6, fy + sin * 0.4, rFoot + 1.5, rFoot + 1.1, '#f9a8d4', '#db2777', '#fdf2f8');
        for (const [df, ds] of [
          [3.1, -0.5 * sideSign],
          [3.3, 0.45 * sideSign],
          [2.5, 1.45 * sideSign],
          [1.3, 2.15 * sideSign],
        ] as const) {
          const [tx, ty] = proj(fFoot + df, sFoot + ds, uFoot);
          p.thickLine(fx, fy, tx, ty, accentCol);
        }
      }
    });
  };

  // Draws a 3D-projected pointed fur/wool lock so furred mammals show a rich layered fur coat!
  const drawFurTuftNow = (
    f: number,
    s: number,
    u: number,
    df: number,
    ds: number,
    du: number,
    halfW: number,
    col: string,
    shade: string,
    hi: string
  ) => {
    const [bx0, by0] = proj(f + halfW * 0.35, s - halfW, u + halfW * 0.35);
    const [bx1, by1] = proj(f - halfW * 0.2, s + halfW, u - halfW * 0.35);
    const [tx, ty] = proj(f + df, s + ds, u + du);
    p.poly([[bx0, by0], [tx, ty], [bx1, by1]], col, shade, hi);
    const [mx, my] = proj(f + df * 0.72, s + ds * 0.72, u + du * 0.72);
    const [rx, ry] = proj(f, s, u);
    p.line(rx, ry, mx, my, hi);
  };

  // Draws directional fur hair-strokes across a 3D surface patch for fine coat grain
  const drawFurGrainNow = (
    strokes: ReadonlyArray<readonly [number, number, number, number, number, number]>,
    darkCol: string,
    hiCol: string
  ) => {
    for (let i = 0; i < strokes.length; i++) {
      const [f, s, u, df, ds, du] = strokes[i];
      const [x0, y0] = proj(f, s, u);
      const [x1, y1] = proj(f + df, s + ds, u + du);
      p.line(x0, y0, x1, y1, i % 2 === 0 ? hiCol : darkCol);
    }
  };

  const outlineCol =
    defId === 'm_mammoth' || defId === 'm_beaver' || defId === 'm_monkey' || defId === 'm_mole' || defId === 'm_porcupine'
      ? '#1a0e07'
      : defId === 'm_bat' || defId === 'm_skunk'
      ? '#0d0d10'
      : '#161b22';

  // ================= 1. FIELD MOUSE (m_worker) =================
  if (defId === 'm_worker') {
    const fur = '#cbd5e1';
    const shade = '#64748b';
    const dorsal = '#94a3b8';
    const hi = '#f8fafc';
    const belly = '#fef3c7';
    const pink = '#f9a8d4';
    const pinkDark = '#db2777';
    const isWorking = parsedPose.kind === 'pinch';
    const isBite = parsedPose.kind === 'bite';
    const st = parsedPose.stage;
    const headDip = isWorking ? (st === 0 ? -1.8 : 0.9) : isBite ? (st === 0 ? 1.5 : st === 1 ? -1.4 : 0) : 0;
    const headFwd = isBite ? (st === 0 ? -1.0 : st === 1 ? 2.6 : 0.8) : 0;
    const pawReach = isWorking ? (st === 0 ? 2.2 : 0.6) : isBite ? (st === 1 ? 2.4 : 0.6) : 0;
    const tailWag = frame > 0 ? wave * 3.1 : 0;

    // 4 nimble pink-padded mouse paws + plump hind haunches
    addMammalLeg(3.8, -3.5, 2.4, 5.0 + pawReach * 0.5, -4.8, 1.2, 6.0 + pawReach + stepA * 0.6, -5.0, liftA * 0.9, 1.6, 1.15, 0.95, fur, shade, hi, 'tinyPink', pink);
    addMammalLeg(3.8, 3.5, 2.4, 5.0 + pawReach * 0.5, 4.8, 1.2, 6.0 + pawReach + stepB * 0.6, 5.0, liftB * 0.9, 1.6, 1.15, 0.95, fur, shade, hi, 'tinyPink', pink);
    addMammalLeg(-4.5, -4.1, 3.0, -5.2, -5.4, 1.4, -4.4 + stepB * 0.65, -5.7, liftB * 0.9, 2.3, 1.3, 1.05, fur, shade, hi, 'tinyPink', pink);
    addMammalLeg(-4.5, 4.1, 3.0, -5.2, 5.4, 1.4, -4.4 + stepA * 0.65, 5.7, liftA * 0.9, 2.3, 1.3, 1.05, fur, shade, hi, 'tinyPink', pink);

    // Graceful S-curved twitching pink mouse tail
    addSmoothRibbon(
      [
        [-7.2, 0, 2.8, 1.25],
        [-11.8, tailWag * 0.45 + 1.9, 2.3, 0.95],
        [-16.4, tailWag * 0.9 - 1.3, 2.9, 0.72],
        [-19.8, tailWag * 1.15 - 3.6, 4.0, 0.5],
      ],
      pink,
      pinkDark,
      '#fdf2f8',
      { bias: -0.22 }
    );

    // Pear-shaped furry mouse body: plump haunches, cream belly, textured coat tufts & knotted team neckerchief
    push(depthOf(-1.6, 0, 4.2), () => {
      projEll(-1.2, 0, 2.8, 6.4, 4.8, 2.8, belly, shade, '#ffffff');
      projEll(-3.2, 0, 4.5, 5.6, 5.6, 4.5, fur, shade, hi);
      projEll(0.8, 0, 4.3, 5.4, 4.5, 3.9, fur, shade, hi);
      projEll(-1.8, 0, 7.3, 5.2, 2.2, 1.5, dorsal, shade, hi);
      // Soft mouse fur coat tufts & hair grain along flanks & spine
      drawFurTuftNow(-4.2, -4.6, 4.2, -2.0, -1.6, -0.4, 1.1, fur, shade, hi);
      drawFurTuftNow(-4.2, 4.6, 4.2, -2.0, 1.6, -0.4, 1.1, fur, shade, hi);
      drawFurTuftNow(-2.8, 0, 7.8, -2.2, 0, 1.3, 1.0, dorsal, shade, hi);
      drawFurTuftNow(-5.2, 0, 6.4, -2.0, 0, 1.1, 1.0, fur, shade, hi);
      drawFurGrainNow(
        [
          [-0.4, -3.5, 5.6, -2.2, -0.5, 0.2],
          [-0.4, 3.5, 5.6, -2.2, 0.5, 0.2],
          [-3.2, -3.9, 5.0, -2.1, -0.4, -0.2],
          [-3.2, 3.9, 5.0, -2.1, 0.4, -0.2],
          [0.4, 0, 7.2, -2.4, 0, 0.2],
        ],
        shade,
        hi
      );
      // Team neckerchief & fluttering knot
      projEll(3.6, 0, 5.2, 2.1, 3.8, 2.4, team.flag, team.trimDark, team.flagHi);
      const [kx, ky] = proj(2.2, 2.6, 6.2);
      p.ellipse(kx, ky, 1.5, 1.1, team.flag, team.trimDark, team.flagHi);
    });

    // Pointed furry head, large cupped rose-pink inner ears, cheek fur tufts, whiskers & snapping incisors
    push(depthOf(6.6 + headFwd, 0, 5.6 + headDip, 0.55), () => {
      projEll(5.8 + headFwd, 0, 5.2 + headDip, 4.4, 4.1, 3.5, fur, shade, hi);
      projEll(9.0 + headFwd, 0, 4.6 + headDip, 2.6, 2.2, 2.0, fur, shade, hi);
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(5.4 + headFwd, side * 3.7, 4.4 + headDip, -1.6, side * 1.5, 0.2, 0.9, fur, shade, hi);
        const [ex, ey] = proj(4.0 + headFwd, side * 4.1, 8.9 + headDip);
        p.ellipse(ex, ey, 3.1, 3.1, fur, shade, hi);
        p.ellipse(ex + cos * 0.35, ey + sin * 0.25, 1.9, 1.9, pink, pinkDark, '#fdf2f8');
        const [eyeX, eyeY] = proj(7.5 + headFwd, side * 2.2, 6.0 + headDip);
        p.ellipse(eyeX, eyeY, 1.25, 1.25, '#0f172a');
        p.set(eyeX - 0.35, eyeY - 0.35, '#ffffff');
        // 3 fine whiskers per cheek
        for (const [df, du] of [
          [0.9, 0.7],
          [1.2, -0.1],
          [0.6, -0.9],
        ] as const) {
          const [wx0, wy0] = proj(9.4 + headFwd, side * 1.5, 4.3 + headDip);
          const [wx1, wy1] = proj(9.6 + headFwd + df, side * 5.0, 4.1 + headDip + du);
          p.line(wx0, wy0, wx1, wy1, '#f1f5f9');
        }
      }
      if (isBite && st <= 1) {
        const [tx, ty] = proj(10.8 + headFwd, 0, 3.2 + headDip);
        p.rect(tx - 1.0, ty, 2.0, 2.2, '#ffffff');
      }
      const [nx, ny] = proj(11.4 + headFwd, 0, 4.5 + headDip);
      p.ellipse(nx, ny, 1.3, 1.05, pinkDark, '#9d174d', pink);
    });
  }

  // ================= 2. BEAVER (m_beaver) =================
  else if (defId === 'm_beaver') {
    const fur = '#9a5b2c';
    const shade = '#5c3012';
    const darkFur = '#3b1c08';
    const hi = '#d97706';
    const cheekCol = '#e7c697';
    const tailDark = '#3f3f46';
    const tailShade = '#18181b';
    const isSwim = parsedPose.isSwim;
    const isGnaw = parsedPose.kind === 'pinch';
    const isBite = parsedPose.kind === 'bite';
    const st = parsedPose.stage;
    const swimDrop = isSwim ? -2.4 : 0;
    const headBob = isGnaw ? (st === 0 ? 1.8 : -1.2) : isBite ? (st === 0 ? 2.4 : st === 1 ? -1.5 : 0.4) : 0;
    const headFwd = isBite ? (st === 0 ? -1.2 : st === 1 ? 3.2 : 1.0) : 0;
    const pawBob = isGnaw ? (st === 0 ? 2.6 : 0.8) : isBite ? (st === 1 ? 2.8 : 0.8) : 0;
    const tailBeat = frame > 0 ? wave * (isSwim ? 2.8 : 1.5) : isBite && st === 1 ? 2.2 : 0;

    // Legs & paws hidden underwater while swimming
    if (!isSwim) {
      addMammalLeg(4.6 + pawBob * 0.4, -4.8, 2.6, 5.8 + pawBob * 0.7, -5.8, 1.3 + pawBob * 0.4, 6.6 + pawBob + stepA * 0.7, -6.2, liftA * 0.9, 2.2, 1.65, 1.25, fur, shade, hi, 'paw', '#fde68a');
      addMammalLeg(4.6 + pawBob * 0.4, 4.8, 2.6, 5.8 + pawBob * 0.7, 5.8, 1.3 + pawBob * 0.4, 6.6 + pawBob + stepB * 0.7, 6.2, liftB * 0.9, 2.2, 1.65, 1.25, fur, shade, hi, 'paw', '#fde68a');
      addMammalLeg(-5.2, -5.2, 3.2, -6.2, -6.6, 1.4, -5.2 + stepB * 0.7, -7.2, liftB * 0.9, 2.7, 1.9, 1.45, fur, shade, hi, 'webbed', '#52525b');
      addMammalLeg(-5.2, 5.2, 3.2, -6.2, 6.6, 1.4, -5.2 + stepA * 0.7, 7.2, liftA * 0.9, 2.7, 1.9, 1.45, fur, shade, hi, 'webbed', '#52525b');
    }

    // Iconic broad flat cross-hatched beaver paddle tail + furry tail base
    addSmoothRibbon(
      [
        [-7.5, 0, 3.5 + swimDrop, 2.5],
        [-10.8, tailBeat * 0.25, 2.5 + swimDrop, 2.0],
      ],
      fur,
      shade,
      hi,
      { bias: -0.2 }
    );
    push(depthOf(-14.2, tailBeat * 0.35, 2.1 + swimDrop, -0.35), () => {
      const [tx, ty] = proj(-14.4, tailBeat * 0.55, 2.0 + swimDrop);
      p.ellipseAng(tx, ty, Math.max(5.0, 6.6 * fScreen), Math.max(3.0, 4.3 * Math.abs(cos) + 2.4), screenAng, tailDark, tailShade, '#71717a');
      p.line(tx - 3, ty - 1.2, tx + 3, ty + 1.2, '#52525b');
      p.line(tx - 3, ty + 1.2, tx + 3, ty - 1.2, '#52525b');
      p.line(tx - 1, ty - 2.0, tx + 2, ty + 0.5, '#71717a');
    });

    // Stout plump chestnut fur coat body, tan underbelly (submerged in swim), layered pelt tufts & logger harness
    push(depthOf(-0.8, 0, 5.0 + swimDrop), () => {
      if (!isSwim) {
        projEll(-1.0, 0, 3.4 + swimDrop, 8.0, 5.8, 3.4, cheekCol, shade, '#fef3c7');
      }
      projEll(-1.6, 0, 5.2 + swimDrop, 9.0, 6.8, 5.4, fur, shade, hi);
      // Thick water-repellent pelt tufts & guard-hair texture
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(-4.6, side * 5.8, 4.8 + swimDrop, -2.5, side * 1.9, -0.3, 1.3, fur, shade, hi);
        drawFurTuftNow(-0.4, side * 6.2, 5.2 + swimDrop, -2.2, side * 1.6, 0.2, 1.2, fur, shade, hi);
      }
      drawFurTuftNow(-4.8, 0, 9.0 + swimDrop, -2.8, 0, 1.5, 1.3, fur, shade, hi);
      drawFurTuftNow(-8.0, 0, 7.2 + swimDrop, -2.5, 0, 1.2, 1.2, shade, darkFur, fur);
      drawFurGrainNow(
        [
          [-0.6, -4.4, 7.2 + swimDrop, -2.6, -0.6, 0.2],
          [-0.6, 4.4, 7.2 + swimDrop, -2.6, 0.6, 0.2],
          [-4.2, -4.8, 6.4 + swimDrop, -2.6, -0.5, -0.2],
          [-4.2, 4.8, 6.4 + swimDrop, -2.6, 0.5, -0.2],
          [-2.0, 0, 9.6 + swimDrop, -3.0, 0, 0.2],
        ],
        darkFur,
        hi
      );
      projEll(2.4, 0, 6.2 + swimDrop, 3.2, 5.9, 2.7, team.flag, team.trimDark, team.flagHi);
      projEll(3.2, 0, 6.8 + swimDrop, 1.3, 1.6, 1.2, '#facc15', '#b45309', '#fef08a');
    });

    // Rounded beaver skull, fluffy cheek pads, small ears, shiny black nose & crisp twin chisel buck teeth
    push(depthOf(8.0 + headFwd, 0, 6.2 + swimDrop + headBob, 0.55), () => {
      projEll(7.2 + headFwd, 0, 6.0 + swimDrop + headBob, 5.3, 5.0, 4.5, fur, shade, hi);
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(6.2 + headFwd, side * 4.5, 5.4 + swimDrop + headBob, -1.8, side * 1.6, 0.2, 1.1, fur, shade, hi);
        const [cx2, cy2] = proj(9.4 + headFwd, side * 2.5, 4.8 + swimDrop + headBob);
        p.ellipse(cx2, cy2, 2.1, 1.8, cheekCol, '#b45309', '#fef3c7');
        const [ex, ey] = proj(5.2 + headFwd, side * 4.1, 9.3 + swimDrop + headBob);
        p.ellipse(ex, ey, 1.8, 1.8, fur, shade, hi);
        p.set(ex, ey, '#3b1908');
        const [eyeX, eyeY] = proj(9.4 + headFwd, side * 2.5, 7.1 + swimDrop + headBob);
        p.ellipse(eyeX, eyeY, 1.25, 1.25, '#1c1917');
        p.set(eyeX - 0.3, eyeY - 0.35, '#ffffff');
      }
      if (isBite && st === 0) {
        const [mx, my] = proj(11.4 + headFwd, 0, 4.0 + swimDrop + headBob);
        p.ellipse(mx, my, 2.0, 1.3, '#be123c', '#4c0519');
      }
      const [nx, ny] = proj(12.2 + headFwd, 0, 5.9 + swimDrop + headBob);
      p.ellipse(nx, ny, 1.6, 1.25, '#1c1917', '#09090b', '#71717a');
      const toothDrop = isBite && st === 0 ? 0.5 : 0;
      const [t1x, t1y] = proj(12.0 + headFwd, -1.0, 3.7 + swimDrop + headBob + toothDrop);
      const [t2x, t2y] = proj(12.0 + headFwd, 1.0, 3.7 + swimDrop + headBob + toothDrop);
      p.rect(t1x - 0.9, t1y, 1.8, isBite && st <= 1 ? 3.4 : 2.8, '#fef9c3');
      p.rect(t2x - 0.9, t2y, 1.8, isBite && st <= 1 ? 3.4 : 2.8, '#fef9c3');
      p.line((t1x + t2x) * 0.5, t1y, (t1x + t2x) * 0.5, t1y + 2.8, '#78350f');
    });
  }

  // ================= 3. GREY WOLF (m_wolf) =================
  // Fierce athletic wolf predator with layered wild silver-grey & charcoal fur hackles, textured tail,
  // spiked war-collar & explosive pounce-bite fangs!
  else if (defId === 'm_wolf') {
    const fur = hasUnitUpg ? '#64748b' : '#94a3b8';
    const shade = hasUnitUpg ? '#334155' : '#475569';
    const dorsal = hasUnitUpg ? '#1e293b' : '#334155';
    const darkFur = '#1e293b';
    const hi = hasUnitUpg ? '#cbd5e1' : '#e2e8f0';
    const belly = '#cbd5e1';
    const isBite = parsedPose.kind === 'bite';
    const st = parsedPose.stage;
    const lungeFwd = isBite ? (st === 0 ? -3.2 : st === 1 ? 5.6 : 1.6) : 0;
    const jawOpen = isBite ? (st === 0 ? 4.8 : st === 1 ? 2.2 : 0.4) : 0;
    const headPitch = isBite ? (st === 0 ? 1.8 : st === 1 ? -0.6 : 0) : 0;
    const crouchU = isBite && st === 0 ? -1.4 : isBite && st === 1 ? 0.8 : 0;
    const tailWag = frame > 0 ? wave * 3.0 : isBite && st === 1 ? 2.4 : 0;

    // 4 long athletic digitigrade bounding wolf legs with diagonal paw lift & claws
    for (const [isFront, side] of [
      [true, -1],
      [true, 1],
      [false, -1],
      [false, 1],
    ] as const) {
      const step = (isFront ? (side < 0 ? stepA : stepB) : side < 0 ? stepB : stepA) * 1.45;
      const lift = (isFront ? (side < 0 ? liftA : liftB) : side < 0 ? liftB : liftA) * 2.4;
      const pounceFwd = isBite ? (isFront ? (st === 0 ? -1.6 : st === 1 ? 5.4 : 1.4) : st === 0 ? -2.2 : 1.2) : 0;
      const pounceLift = isBite && isFront && st === 1 ? 2.2 : 0;
      if (isFront) {
        addMammalLeg(7.4 + lungeFwd * 0.35, side * 4.5, 6.2 + lift * 0.25 + crouchU, 9.5 + step * 0.55 + pounceFwd * 0.6, side * 4.9, 3.2 + lift * 0.65 + pounceLift, 9.8 + step + pounceFwd, side * 5.0, lift + pounceLift, 2.7, 1.85, 1.4, fur, dorsal, hi, 'paw', '#f8fafc', side * 0.35);
      } else {
        addMammalLeg(-7.8 + lungeFwd * 0.2, side * 4.8, 6.8 + lift * 0.25 + crouchU * 0.5, -10.8 + step * 0.5 + pounceFwd * 0.4, side * 5.3, 3.5 + lift * 0.65, -9.2 + step + pounceFwd * 0.4, side * 5.4, lift, 3.2, 2.0, 1.45, fur, dorsal, hi, 'paw', '#f8fafc', side * 0.35);
      }
    }

    // Lush bushy silver-and-charcoal wolf tail with jagged fur tufts
    addSmoothRibbon(
      [
        [-11.2, 0, 7.6 + crouchU * 0.4, 2.9],
        [-16.4, tailWag * 0.45, 6.8, 3.4],
        [-21.2, tailWag, 5.4, 2.2],
        [-23.8, tailWag * 1.15, 4.9, 1.0],
      ],
      fur,
      darkFur,
      hi,
      { bandCol: dorsal, bandPositions: [0.55, 0.78], bandWidth: 0.14, bias: -0.25 }
    );
    push(depthOf(-17.5, tailWag * 0.5, 6.6, -0.2), () => {
      drawFurTuftNow(-15.8, tailWag * 0.45 - 1.5, 7.8, -3.0, -1.6, 1.2, 1.4, dorsal, darkFur, hi);
      drawFurTuftNow(-19.2, tailWag * 0.8 + 1.4, 6.2, -2.8, 1.5, -0.4, 1.3, fur, shade, hi);
    });

    // Muscular torso, pale underbelly, charcoal dorsal saddle, layered wolf hackle fur coat & spiked war collar
    push(depthOf(-0.6 + lungeFwd * 0.3, 0, 8.2 + crouchU), () => {
      projEll(-1.6 + lungeFwd * 0.3, 0, 5.6 + crouchU, 9.8, 4.6, 3.2, belly, shade, '#f8fafc');
      projEll(-2.2 + lungeFwd * 0.3, 0, 8.0 + crouchU, 11.4, 5.8, 5.4, fur, shade, hi);
      projEll(-3.2 + lungeFwd * 0.3, 0, 11.6 + crouchU, 8.4, 3.4, 2.2, dorsal, darkFur, fur);
      // Muscular shoulder haunches & plush silver neck hackle ruff
      projEll(5.8 + lungeFwd * 0.4, 0, 9.0 + crouchU, 5.8, 6.2, 5.8, hi, fur, '#ffffff');
      // Jagged overlapping wolf shoulder hackles, dorsal ruff & hip fur tufts!
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(4.6 + lungeFwd * 0.4, side * 5.2, 9.2 + crouchU, -3.4, side * 2.2, 1.2, 1.6, hi, shade, '#ffffff');
        drawFurTuftNow(1.8 + lungeFwd * 0.3, side * 5.0, 8.4 + crouchU, -3.2, side * 1.9, 0.4, 1.5, fur, dorsal, hi);
        drawFurTuftNow(-5.2 + lungeFwd * 0.25, side * 5.0, 8.0 + crouchU, -3.0, side * 1.9, -0.2, 1.5, fur, dorsal, hi);
      }
      drawFurTuftNow(4.4 + lungeFwd * 0.4, 0, 13.8 + crouchU, -3.5, 0, 2.0, 1.5, dorsal, darkFur, hi);
      drawFurTuftNow(0.2 + lungeFwd * 0.3, 0, 12.6 + crouchU, -3.4, 0, 1.8, 1.4, dorsal, darkFur, fur);
      drawFurTuftNow(-4.8 + lungeFwd * 0.25, 0, 11.8 + crouchU, -3.0, 0, 1.4, 1.4, fur, shade, hi);
      drawFurGrainNow(
        [
          [2.0 + lungeFwd * 0.3, -4.4, 9.2 + crouchU, -3.4, -0.5, 0.2],
          [2.0 + lungeFwd * 0.3, 4.4, 9.2 + crouchU, -3.4, 0.5, 0.2],
          [-3.2 + lungeFwd * 0.3, -4.6, 8.6 + crouchU, -3.2, -0.4, -0.2],
          [-3.2 + lungeFwd * 0.3, 4.6, 8.6 + crouchU, -3.2, 0.4, -0.2],
          [-0.6 + lungeFwd * 0.3, 0, 11.4 + crouchU, -3.8, 0, 0.3],
        ],
        darkFur,
        '#ffffff'
      );
      projEll(8.2 + lungeFwd * 0.45, 0, 9.8 + crouchU, 3.2, 4.8, 4.0, saddleCol, saddleShade, team.flagHi);
      projEll(9.0 + lungeFwd * 0.45, 0, 8.6 + crouchU, 1.4, 2.0, 1.4, hasUnitUpg ? '#e2e8f0' : '#facc15', hasUnitUpg ? '#475569' : '#b45309');
    });

    // Sculpted fierce wolf head: spiky cheek ruffs, tall pointed ears, glowing amber eyes & snapping fanged jaws
    push(depthOf(12.6 + lungeFwd, 0, 11.4 + headPitch + crouchU * 0.5, 0.65), () => {
      projEll(9.6 + lungeFwd * 0.55, 0, 10.6 + headPitch * 0.4 + crouchU * 0.5, 3.8, 3.9, 3.8, fur, dorsal, hi);
      if (jawOpen > 0.3) {
        projEll(15.6 + lungeFwd, 0, 8.6 + crouchU * 0.5 - jawOpen * 0.72, 3.6, 2.0, 1.5, fur, darkFur, belly);
        const [mx, my] = proj(15.2 + lungeFwd, 0, 9.6 + crouchU * 0.5 - jawOpen * 0.3);
        p.ellipse(mx, my, 2.8, 1.4 + jawOpen * 0.2, '#be123c', '#4c0519');
      }
      projEll(12.0 + lungeFwd, 0, 11.8 + headPitch + crouchU * 0.5, 5.4, 4.8, 4.4, fur, dorsal, hi);
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(10.8 + lungeFwd, side * 4.1, 10.4 + headPitch + crouchU * 0.5, -2.2, side * 2.2, 0.3, 1.3, hi, fur, '#ffffff');
        const [e0x, e0y] = proj(9.8 + lungeFwd, side * 2.5, 14.2 + headPitch + crouchU * 0.5);
        const [e1x, e1y] = proj(8.2 + lungeFwd, side * 3.8, 19.4 + headPitch + crouchU * 0.5);
        const [e2x, e2y] = proj(12.2 + lungeFwd, side * 3.6, 14.4 + headPitch + crouchU * 0.5);
        p.poly([[e0x, e0y], [e1x, e1y], [e2x, e2y]], dorsal, darkFur, fur);
        const [ei0x, ei0y] = proj(10.3 + lungeFwd, side * 2.7, 14.5 + headPitch + crouchU * 0.5);
        const [ei1x, ei1y] = proj(9.1 + lungeFwd, side * 3.4, 17.8 + headPitch + crouchU * 0.5);
        const [ei2x, ei2y] = proj(11.6 + lungeFwd, side * 3.3, 14.6 + headPitch + crouchU * 0.5);
        p.poly([[ei0x, ei0y], [ei1x, ei1y], [ei2x, ei2y]], '#f9a8d4', '#be185d');
      }
      projEll(16.8 + lungeFwd, 0, 11.1 + headPitch * 1.1 + crouchU * 0.5 + jawOpen * 0.2, 4.2, 2.6, 2.3, hi, fur, '#ffffff');
      projEll(16.6 + lungeFwd, 0, 12.2 + headPitch * 1.1 + crouchU * 0.5 + jawOpen * 0.2, 3.4, 1.4, 1.1, dorsal, darkFur);
      for (const side of [-1, 1] as const) {
        if (jawOpen > 0.3 || isBite) {
          const [fux, fuy] = proj(18.6 + lungeFwd, side * 1.2, 10.0 + crouchU * 0.5 + jawOpen * 0.2);
          p.line(fux, fuy, fux, fuy + 2.8, '#ffffff');
          const [flx, fly] = proj(18.2 + lungeFwd, side * 1.0, 9.2 + crouchU * 0.5 - jawOpen * 0.65);
          p.line(flx, fly, flx, fly - 2.0, '#fef9c3');
        }
        const [ex, ey] = proj(13.8 + lungeFwd, side * 2.7, 12.8 + headPitch + crouchU * 0.5);
        p.ellipse(ex, ey, 1.65, 1.3, '#facc15', '#b45309', '#fef08a');
        p.set(ex + cos * 0.35, ey, '#09090b');
      }
      const [nx, ny] = proj(20.6 + lungeFwd, 0, 11.4 + headPitch * 1.1 + crouchU * 0.5 + jawOpen * 0.2);
      p.ellipse(nx, ny, 1.55, 1.25, '#09090b', '#000000', '#475569');
    });
  }

  // ================= 4. ROCK MONKEY (m_monkey) =================
  else if (defId === 'm_monkey') {
    const fur = hasUnitUpg ? '#7c2d12' : '#9a3412';
    const shade = '#451a03';
    const hi = hasUnitUpg ? '#b45309' : '#d97706';
    const tan = '#fde68a';
    const tanShade = '#b45309';
    const isThrow = parsedPose.kind === 'throw';
    const st = parsedPose.stage;
    const torsoLeanF = isThrow ? (st === 0 ? -2.8 : st === 1 ? 3.0 : 1.6) : 0;
    const tailCoil = frame > 0 ? wave * 2.5 : isThrow && st === 1 ? 2.8 : 0;

    addMammalLeg(-2.5, -4.4, 4.6, -1.5, -5.6, 2.2 + liftA * 0.8, 1.0 + stepA * 1.1, -5.8, liftA * 1.6, 2.6, 1.9, 1.4, fur, shade, hi, 'paw', tan, -0.35);
    addMammalLeg(-2.5, 4.4, 4.6, -1.5, 5.6, 2.2 + liftB * 0.8, 1.0 + stepB * 1.1, 5.8, liftB * 1.6, 2.6, 1.9, 1.4, fur, shade, hi, 'paw', tan, 0.35);

    addSmoothRibbon(
      [
        [-4.8, 0, 5.2, 1.55],
        [-10.2, tailCoil * 0.4, 7.6, 1.3],
        [-14.4, tailCoil * 0.85 + 2.2, 13.0, 1.1],
        [-12.2, tailCoil * 1.0 + 3.8, 16.4, 0.9],
      ],
      fur,
      shade,
      hi,
      { bias: -0.4 }
    );

    // Athletic hunched monkey torso with layered shaggy russet primate fur coat + team war-sash
    push(depthOf(torsoLeanF * 0.4, 0, 7.8), () => {
      projEll(-1.2 + torsoLeanF * 0.4, 0, 7.4, 6.2, 5.8, 6.0, fur, shade, hi);
      projEll(2.0 + torsoLeanF * 0.6, 0, 7.0, 3.5, 4.4, 4.5, tan, tanShade, '#fef3c7');
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(-3.4 + torsoLeanF * 0.35, side * 5.2, 7.8, -2.5, side * 1.9, 0.4, 1.4, fur, shade, hi);
        drawFurTuftNow(-1.2 + torsoLeanF * 0.4, side * 5.4, 5.2, -2.1, side * 1.7, -0.5, 1.2, fur, shade, hi);
      }
      drawFurTuftNow(-4.6 + torsoLeanF * 0.3, 0, 10.2, -2.4, 0, 1.3, 1.3, fur, shade, hi);
      drawFurGrainNow(
        [
          [-1.5 + torsoLeanF * 0.4, -4.4, 8.6, -2.2, -0.6, -0.5],
          [-1.5 + torsoLeanF * 0.4, 4.4, 8.6, -2.2, 0.6, -0.5],
          [-4.0 + torsoLeanF * 0.35, 0, 9.2, -2.4, 0, -0.6],
        ],
        shade,
        hi
      );
      projEll(0.2 + torsoLeanF * 0.5, 0, 9.2, 4.4, 5.6, 2.6, team.flag, team.trimDark, team.flagHi);
    });

    // Left stabilizing arm
    const lBraceF = isThrow ? (st === 0 ? 6.6 : st === 1 ? -1.4 : -1.6) : 4.2 + stepB * 0.8;
    addSmoothRibbon(
      [
        [1.2 + torsoLeanF * 0.5, -5.6, 9.8, 2.0],
        [lBraceF * 0.7, -6.5, 5.2, 1.6],
        [lBraceF, -5.6, 0.8 + liftB * 1.2, 1.35],
      ],
      fur,
      shade,
      hi,
      { bias: -0.4 }
    );
    push(depthOf(lBraceF, -5.6, 0.8 + liftB * 1.2, -0.35), () => {
      const [lhx, lhy] = proj(lBraceF, -5.6, 0.8 + liftB * 1.2);
      p.ellipse(lhx, lhy, 1.8, 1.5, tan, tanShade, '#fef3c7');
    });

    // DEDICATED RIGHT THROWING ARM whipping a jagged boulder forward!
    const rSh: [number, number, number] = [1.4 + torsoLeanF * 0.65, 5.8, 10.2];
    const rElb: [number, number, number] = isThrow
      ? st === 0
        ? [-5.6, 8.4, 16.8]
        : st === 1
        ? [7.8, 7.0, 17.8]
        : [8.8, 4.2, 10.4]
      : [1.6 + stepA * 0.5, 7.6, 6.2];
    const rHand: [number, number, number] = isThrow
      ? st === 0
        ? [-10.2, 7.2, 21.2]
        : st === 1
        ? [16.4, 4.0, 14.6]
        : [14.2, 0.2, 4.8]
      : [4.8 + stepA * 0.7, 6.8, 5.4];

    addSmoothRibbon(
      [
        [rSh[0], rSh[1], rSh[2], 2.1],
        [rElb[0], rElb[1], rElb[2], 1.75],
        [rHand[0], rHand[1], rHand[2], 1.5],
      ],
      fur,
      shade,
      hi,
      { bias: 0.75 }
    );
    push(depthOf(rHand[0], rHand[1], rHand[2], 0.9), () => {
      const [hx, hy] = proj(rHand[0], rHand[1], rHand[2]);
      p.ellipse(hx, hy, 2.0, 1.7, tan, tanShade, '#fef3c7');

      if (!isThrow || st <= 1) {
        const rockF = isThrow && st === 1 ? rHand[0] + 2.6 : rHand[0] + 0.6;
        const rockS = isThrow && st === 1 ? rHand[1] - 0.5 : rHand[1];
        const rockU = isThrow && st === 1 ? rHand[2] + 0.4 : rHand[2] + 1.5;
        const [rx, ry] = proj(rockF, rockS, rockU);
        p.poly(
          [
            [rx - 4.0, ry - 0.6],
            [rx - 1.6, ry - 4.0],
            [rx + 3.0, ry - 2.9],
            [rx + 4.2, ry + 1.3],
            [rx + 0.5, ry + 3.6],
            [rx - 3.2, ry + 2.2],
          ],
          hasUnitUpg ? '#64748b' : '#9ca3af',
          hasUnitUpg ? '#1e293b' : '#4b5563',
          hasUnitUpg ? '#cbd5e1' : '#f3f4f6'
        );
        p.line(rx - 1.5, ry - 1.8, rx + 1.6, ry + 1.2, hasUnitUpg ? '#334155' : '#6b7280');
      }

      if (isThrow && st === 1) {
        const [w0x, w0y] = proj(-3.8, 7.6, 19.8);
        const [w1x, w1y] = proj(5.8, 6.8, 19.4);
        const [w2x, w2y] = proj(14.2, 4.6, 16.2);
        p.line(w0x, w0y, w1x, w1y, '#e2e8f0');
        p.thickLine(w1x, w1y, w2x, w2y, '#ffffff');
      }
    });

    // Expressive primate skull with shaggy cheek sideburns, crown tuft, tan mask & headband
    const hf = 3.8 + torsoLeanF * 0.9;
    push(depthOf(hf, 0, 13.4, 0.55), () => {
      projEll(hf - 0.4, 0, 13.4, 4.8, 4.9, 4.5, fur, shade, hi);
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(hf - 0.2, side * 4.2, 12.2, -1.6, side * 2.0, -0.3, 1.2, fur, shade, hi);
        const [ex, ey] = proj(hf - 1.0, side * 5.4, 14.0);
        p.ellipse(ex, ey, 2.4, 2.4, fur, shade, hi);
        p.ellipse(ex, ey, 1.35, 1.35, tan, tanShade);
      }
      projEll(hf + 2.6, 0, 13.0, 3.0, 3.6, 3.2, tan, tanShade, '#fef3c7');
      projEll(hf + 3.8, 0, 11.4, 2.4, 2.5, 2.0, tan, tanShade, '#fef3c7');
      projEll(hf - 0.2, 0, 15.8, 4.2, 4.4, 1.4, team.flag, team.trimDark, team.flagHi);
      projEll(hf - 1.2, 0, 17.5, 2.2, 2.0, 1.3, hi, fur, '#f59e0b');
      drawFurTuftNow(hf - 1.2, 0, 18.2, -2.2, 0, 1.8, 1.1, hi, fur, '#fef3c7');
      for (const side of [-1, 1] as const) {
        const [eyeX, eyeY] = proj(hf + 3.6, side * 1.8, 14.0);
        p.ellipse(eyeX, eyeY, 1.25, 1.15, '#1c1917');
        p.set(eyeX - 0.3, eyeY - 0.3, '#ffffff');
      }
      if (isThrow) {
        const [mx, my] = proj(hf + 5.2, 0, 11.0);
        p.ellipse(mx, my, 1.6, 1.3, '#991b1b', '#450a0a');
      } else {
        const [mx, my] = proj(hf + 5.2, 0, 11.2);
        p.line(mx - 1.2, my, mx + 1.2, my, '#78350f');
      }
    });
  }

  // ================= 5. MOLE (m_mole) =================
  else if (defId === 'm_mole') {
    const fur = hasUnitUpg ? '#523217' : '#6b4423';
    const shade = '#3b210e';
    const hi = hasUnitUpg ? '#7d4e29' : '#9c6638';
    const sheen = '#c28c5c';
    const clawCol = '#fafaf9';
    // Distinct soft/bright PINK nose & star rays (never red!)
    const pink = '#f9a8d4';
    const pinkRay = '#f472b6';
    const pinkDark = '#db2777';
    const pinkHi = '#fdf2f8';

    const isDig = parsedPose.kind === 'dig';
    const isLClaw = parsedPose.kind === 'lclaw' || (parsedPose.kind === 'claw' && parsedPose.stage === 0);
    const isRClaw = parsedPose.kind === 'rclaw' || (parsedPose.kind === 'claw' && parsedPose.stage === 1);
    const st = parsedPose.stage;
    const leftFwd = isDig
      ? st === 0
        ? 5.6
        : st === 1
        ? -1.2
        : st === 2
        ? -4.4
        : 1.8
      : isLClaw
      ? st === 0
        ? -2.2
        : st === 1
        ? 5.8
        : 2.0
      : 0;
    const leftLift = isDig
      ? st === 0
        ? 2.8
        : st === 1
        ? 0.4
        : st === 2
        ? 0.9
        : 2.3
      : isLClaw
      ? st === 0
        ? 3.8
        : st === 1
        ? 1.2
        : 0.4
      : 0;
    const leftSpread = isDig
      ? st === 0
        ? 1.5
        : st === 1
        ? -0.6
        : st === 2
        ? -1.6
        : 0.6
      : isLClaw
      ? st === 0
        ? -2.0
        : st === 1
        ? 2.4
        : 0.6
      : 0;
    const rightFwd = isDig
      ? st === 0
        ? -4.4
        : st === 1
        ? 1.8
        : st === 2
        ? 5.6
        : -1.2
      : isRClaw
      ? st === 0
        ? -2.2
        : st === 1
        ? 5.8
        : 2.0
      : 0;
    const rightLift = isDig
      ? st === 0
        ? 0.9
        : st === 1
        ? 2.3
        : st === 2
        ? 2.8
        : 0.4
      : isRClaw
      ? st === 0
        ? 3.8
        : st === 1
        ? 1.2
        : 0.4
      : 0;
    const rightSpread = isDig
      ? st === 0
        ? -1.6
        : st === 1
        ? 0.6
        : st === 2
        ? 1.5
        : -0.6
      : isRClaw
      ? st === 0
        ? -2.0
        : st === 1
        ? 2.4
        : 0.6
      : 0;

    // Massive pink-palmed excavator shovel forepaws with long ivory claws + stout hind paws
    addMammalLeg(5.2 + leftFwd * 0.4, -5.2, 2.6 + leftLift * 0.35, 8.2 + leftFwd * 0.75, -7.2 - leftSpread * 0.5, 1.6 + liftA * 0.8 + leftLift * 0.7, 9.6 + leftFwd + stepA * 0.65, -7.8 + leftSpread, liftA * 1.1 + leftLift, 2.8, 2.2, 1.9, fur, shade, hi, 'shovel', clawCol, 0.35);
    addMammalLeg(5.2 + rightFwd * 0.4, 5.2, 2.6 + rightLift * 0.35, 8.2 + rightFwd * 0.75, 7.2 + rightSpread * 0.5, 1.6 + liftB * 0.8 + rightLift * 0.7, 9.6 + rightFwd + stepB * 0.65, 7.8 - rightSpread, liftB * 1.1 + rightLift, 2.8, 2.2, 1.9, fur, shade, hi, 'shovel', clawCol, 0.35);
    addMammalLeg(-5.2, -4.8, 2.8, -6.4, -6.2, 1.3, -5.6 + stepB * 0.7, -6.6, liftB * 0.9, 2.6, 1.8, 1.4, fur, shade, hi, 'paw', clawCol);
    addMammalLeg(-5.2, 4.8, 2.8, -6.4, 6.2, 1.3, -5.6 + stepA * 0.7, 6.6, liftA * 0.9, 2.6, 1.8, 1.4, fur, shade, hi, 'paw', clawCol);

    addSmoothRibbon(
      [
        [-8.8, 0, 3.6, 1.4],
        [-11.8, wave * 0.9, 2.8, 0.8],
      ],
      fur,
      shade,
      hi,
      { bias: -0.2 }
    );

    // Muscular cylindrical velvet mole torso with ruffled dark fur coat tufts + miner harness
    push(depthOf(0, 0, 5.0), () => {
      projEll(-1.0, 0, 4.8, 9.4, 7.0, 5.6, fur, shade, hi);
      projEll(-1.4, 0, 8.6, 5.8, 3.8, 2.0, hi, fur, sheen);
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(-4.8, side * 6.0, 4.8, -2.4, side * 1.8, 0.2, 1.3, fur, shade, hi);
        drawFurTuftNow(-0.4, side * 6.4, 5.0, -2.2, side * 1.6, 0.3, 1.2, hi, shade, sheen);
      }
      drawFurTuftNow(-5.2, 0, 8.8, -2.6, 0, 1.4, 1.3, hi, shade, sheen);
      drawFurTuftNow(-1.2, 0, 9.6, -2.4, 0, 1.3, 1.2, sheen, fur, hi);
      drawFurGrainNow(
        [
          [-0.8, -4.6, 7.0, -2.6, -0.5, 0.2],
          [-0.8, 4.6, 7.0, -2.6, 0.5, 0.2],
          [-4.2, -4.8, 6.4, -2.5, -0.5, -0.2],
          [-4.2, 4.8, 6.4, -2.5, 0.5, -0.2],
        ],
        shade,
        sheen
      );
      projEll(2.8, 0, 6.0, 3.4, 6.5, 3.0, saddleCol, saddleShade, team.flagHi);
      projEll(3.6, 0, 7.2, 1.5, 2.2, 1.3, '#f59e0b', '#b45309', '#fef08a');
      const [px, py] = proj(-1.8, 6.4, 4.4);
      p.ellipse(px, py, 2.0, 1.6, '#78350f', '#451a03', '#b45309');
    });

    // Tapered mole skull, gleaming brass/cyan mining goggles & unmistakable PINK star-nosed snout!
    const headFwd = (isLClaw || isRClaw) && st === 1 ? 1.8 : 0;
    push(depthOf(9.4 + headFwd, 0, 5.0, 0.55), () => {
      projEll(7.6 + headFwd, 0, 5.2, 5.4, 5.0, 4.3, fur, shade, hi);
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(6.8 + headFwd, side * 4.4, 5.0, -1.6, side * 1.4, 0.2, 1.0, fur, shade, hi);
      }
      projEll(8.2 + headFwd, 0, 7.4, 2.8, 4.2, 1.4, '#d97706', '#78350f', '#fef08a');
      if (hasUnitUpg) {
        // Compact brass & cyan periscope eyepiece peeking slightly higher on brow
        const [px0, py0] = proj(8.0 + headFwd, 0, 8.8);
        const [px1, py1] = proj(8.6 + headFwd, 0, 11.4);
        p.thickLine(px0, py0, px1, py1, '#b45309');
        p.ellipse(px1 + cos * 0.6, py1, 1.45, 1.2, '#38bdf8', '#0284c7', '#e0f2fe');
      }
      for (const side of [-1, 1] as const) {
        const [gx, gy] = proj(10.2 + headFwd, side * 2.1, 6.8);
        p.ellipse(gx, gy, 1.85, 1.65, '#f59e0b', '#78350f', '#fef08a');
        p.ellipse(gx + cos * 0.3, gy, 1.15, 1.05, '#38bdf8', '#0284c7', '#e0f2fe');
      }
      const [sx, sy] = proj(13.4 + headFwd, 0, 4.5);
      p.ellipse(sx, sy, 2.6, 2.2, pink, pinkDark, pinkHi);
      for (let a = 0; a < 8; a++) {
        const ang = (a / 8) * Math.PI * 2;
        p.line(sx, sy, sx + Math.cos(ang) * 3.5, sy + Math.sin(ang) * 3.0, a % 2 === 0 ? pinkRay : pink);
      }
      p.ellipse(sx, sy, 1.4, 1.2, '#fbcfe8', pinkRay, '#ffffff');
    });
  }

  // ================= 6. VAMPIRE BAT (m_bat) =================
  // Nocturnal crimson-eyed fanged Vampire Bat: dark ruffled fur pelt, pale throat ruff,
  // gothic bat wings with red healing veins, & fierce wide-jaw fang lunge!
  else if (defId === 'm_bat') {
    const fur = hasUnitUpg ? '#27272a' : '#3f3f46';
    const shade = '#18181b';
    const hi = hasUnitUpg ? '#52525b' : '#71717a';
    const chestCol = hasUnitUpg ? '#a1a1aa' : '#d4d4d8';
    const wingMem = hasUnitUpg ? '#4c1d24' : '#3b242c';
    const wingDark = '#170f13';
    const wingBone = '#71717a';
    const isHealing = parsedPose.kind === 'heal';
    const isBite = parsedPose.kind === 'bite';
    const st = parsedPose.stage;
    const wingFlap = frame > 0 ? wave * 5.8 : isHealing ? (st === 0 ? 4.4 : -3.4) : isBite ? (st === 0 ? 6.2 : st === 1 ? -5.8 : 2.5) : 1.5;
    const headFwd = isBite ? (st === 0 ? -1.4 : st === 1 ? 3.8 : 1.0) : 0;
    const glowEye = isHealing ? '#fca5a5' : '#ef4444';

    // Scalloped gothic vampire bat wings with thumb claws & glowing crimson veins when healing
    for (const side of [-1, 1] as const) {
      const bias = side * 0.28;
      const root: [number, number, number] = [0.8, side * 3.8, 6.0];
      const elbow: [number, number, number] = [3.2 + (isBite && st === 1 ? 2.4 : 0), side * 11.2, 8.6 + wingFlap * 0.55];
      const tip: [number, number, number] = [1.2 + (isBite && st === 1 ? 2.8 : 0), side * 19.6, 7.6 + wingFlap];
      const midFinger: [number, number, number] = [-4.6, side * 14.5, 4.2 + wingFlap * 0.7];
      const innerFinger: [number, number, number] = [-6.2, side * 8.0, 3.2 + wingFlap * 0.35];
      const tailRoot: [number, number, number] = [-4.8, side * 2.6, 3.6];

      poly3D([root, elbow, tip, midFinger, innerFinger, tailRoot], wingMem, wingDark, wingBone, bias - 0.12);
      push(depthOf(0, side * 11.0, 6.8 + wingFlap * 0.5, bias), () => {
        const [rx, ry] = proj(...root);
        const [ex, ey] = proj(...elbow);
        const [tx, ty] = proj(...tip);
        const [mx, my] = proj(...midFinger);
        const [ix, iy] = proj(...innerFinger);
        p.thickLine(rx, ry, ex, ey, hi);
        p.thickLine(ex, ey, tx, ty, hi);
        p.line(ex, ey, mx, my, isHealing ? '#ef4444' : hasUnitUpg ? '#b91c1c' : '#581c2b');
        p.line(ex, ey, ix, iy, isHealing ? '#dc2626' : hasUnitUpg ? '#991b1b' : '#581c2b');
        const [cx2, cy2] = proj(elbow[0] + 1.8, elbow[1] * 0.96, elbow[2] + 1.4);
        p.line(ex, ey, cx2, cy2, '#fef2f2');
        if (isHealing) {
          p.ellipse(tx, ty, 1.35, 1.35, '#fca5a5', '#dc2626');
        }
      });
    }

    // Tucked tail membrane + clawed hind feet + textured dark furry chest ruff & team collar medallion
    push(depthOf(0, 0, 5.2, 0.2), () => {
      poly3D(
        [
          [-3.8, -2.5, 3.6],
          [-7.8, 0, 2.4],
          [-3.8, 2.5, 3.6],
        ],
        wingDark,
        '#09090b',
        wingMem,
        -0.1
      );
      projEll(-0.6, 0, 5.2, 5.6, 4.4, 4.4, fur, shade, hi);
      projEll(1.8, 0, 4.6, 3.0, 3.4, 2.8, chestCol, '#71717a', '#f4f4f5');
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(-2.8, side * 3.8, 5.2, -1.8, side * 1.4, 0.2, 1.1, fur, shade, hi);
        drawFurTuftNow(0.8, side * 3.6, 5.8, -1.5, side * 1.4, 0.4, 1.0, chestCol, hi, '#ffffff');
      }
      drawFurTuftNow(-3.4, 0, 7.6, -2.0, 0, 1.2, 1.1, fur, shade, hi);
      projEll(1.2, 0, 6.0, 2.5, 3.4, 2.4, team.flag, team.trimDark, team.flagHi);
      for (const side of [-1, 1] as const) {
        const [fx, fy] = proj(-6.2, side * 1.9, 2.3);
        p.thickLine(fx, fy, fx - cos * 2.2, fy - sin * 1.6, wingDark);
        p.set(fx - cos * 2.4, fy - sin * 1.8, '#e4e4e7');
      }
    });

    // Sculpted nocturnal Vampire Bat head: radar ears, glowing crimson eyes & gleaming white fangs!
    push(depthOf(5.8 + headFwd, 0, 7.4, 0.65), () => {
      projEll(5.0 + headFwd, 0, 7.2, 4.0, 3.9, 3.8, fur, shade, hi);
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(4.2 + headFwd, side * 3.5, 6.8, -1.4, side * 1.3, 0.3, 0.9, fur, shade, hi);
        const [e0x, e0y] = proj(3.6 + headFwd, side * 2.1, 9.6);
        const [e1x, e1y] = proj(2.4 + headFwd, side * 3.6, 15.2);
        const [e2x, e2y] = proj(5.8 + headFwd, side * 2.9, 9.8);
        p.poly([[e0x, e0y], [e1x, e1y], [e2x, e2y]], fur, wingDark, hi);
        const [ei0x, ei0y] = proj(4.0 + headFwd, side * 2.3, 10.0);
        const [ei1x, ei1y] = proj(3.1 + headFwd, side * 3.2, 13.8);
        const [ei2x, ei2y] = proj(5.3 + headFwd, side * 2.7, 10.0);
        p.poly([[ei0x, ei0y], [ei1x, ei1y], [ei2x, ei2y]], isHealing ? '#fca5a5' : '#9f1239', '#27272a');
        const [eyeX, eyeY] = proj(7.6 + headFwd, side * 2.0, 7.8);
        p.ellipse(eyeX, eyeY, 1.65, 1.4, glowEye, '#991b1b', '#fee2e2');
      }
      if (isBite && st <= 1) {
        const [mx, my] = proj(8.6 + headFwd, 0, 5.2);
        p.ellipse(mx, my, 2.0, 1.5, '#7f1d1d', '#270909');
      }
      // Sharp white vampire fangs visible at snout corners (enlarged during bite!)
      for (const side of [-1, 1] as const) {
        const [fx, fy] = proj(8.7 + headFwd, side * 1.1, 5.9);
        p.line(fx, fy, fx, fy + (isBite && st <= 1 ? 3.2 : 2.1), '#ffffff');
      }
      const [nx, ny] = proj(8.9 + headFwd, 0, 6.9);
      p.ellipse(nx, ny, 1.25, 1.1, '#f472b6', '#9d174d');
    });
  }

  // ================= 7. WAR RHINO (m_rhino) =================
  // Towering armored battering-ram pachyderm: riveted dermal armor plates, flank folds, shoulder/rump guards,
  // gilded brass war-barding, knee armor & colossal striated ivory war horn that thrusts UPWARD on gore/charge!
  else if (defId === 'm_rhino') {
    const hide = hasUnitUpg ? '#5f6b7a' : '#8b98a8';
    const shade = hasUnitUpg ? '#334155' : '#475569';
    const deepShade = hasUnitUpg ? '#1e293b' : '#293548';
    const hi = hasUnitUpg ? '#94a3b8' : '#cbd5e1';
    const plate = hasUnitUpg ? '#3e4a5c' : '#5a687c';
    const brass = '#f59e0b';
    const brassHi = '#fef08a';
    const brassDark = '#92400e';
    const hornCol = '#fef9c3';
    const hornShade = '#b45309';
    const isGore = parsedPose.kind === 'gore';
    const isCharge = parsedPose.kind === 'charge';
    const st = parsedPose.stage;
    // Head dips low on charge & gore_0 windup, then SWINGS HIGH UPWARD on gore_1/gore_2!
    const headDrop = isGore ? (st === 0 ? -4.8 : st === 1 ? 4.8 : 2.2) : isCharge ? -5.0 : 0;
    const headFwd = isGore ? (st === 0 ? -1.5 : st === 1 ? 5.2 : 2.0) : isCharge ? 4.2 : 0;
    const hornUpLift = isGore ? (st === 0 ? -3.4 : st === 1 ? 11.0 : 5.4) : isCharge ? -4.8 : 0;
    const hornFwdTilt = isGore ? (st === 0 ? 1.0 : st === 1 ? -2.4 : -1.0) : isCharge ? 2.6 : 0;
    const frontLift = isGore && st === 1 ? 2.4 : 0;

    // 4 heavy armored pillar legs with knee armor plates & broad 3-toed dark hooves
    addMammalLeg(8.6, -6.8, 6.0 + frontLift * 0.6, 9.8 + stepA * 0.4, -7.2, 2.8 + liftA * 0.9 + frontLift * 0.9, 10.2 + stepA * 1.1, -7.4, liftA * 1.2 + frontLift, 4.0, 3.0, 2.5, hide, deepShade, hi, 'hoof');
    addMammalLeg(8.6, 6.8, 6.0 + frontLift * 0.6, 9.8 + stepB * 0.4, 7.2, 2.8 + liftB * 0.9 + frontLift * 0.9, 10.2 + stepB * 1.1, 7.4, liftB * 1.2 + frontLift, 4.0, 3.0, 2.5, hide, deepShade, hi, 'hoof');
    addMammalLeg(-9.8, -7.2, 6.4, -11.2 + stepB * 0.4, -7.6, 3.0 + liftB * 0.9, -10.2 + stepB * 1.1, -7.8, liftB * 1.2, 4.4, 3.1, 2.6, hide, deepShade, hi, 'hoof');
    addMammalLeg(-9.8, 7.2, 6.4, -11.2 + stepA * 0.4, 7.6, 3.0 + liftA * 0.9, -10.2 + stepA * 1.1, 7.8, liftA * 1.2, 4.4, 3.1, 2.6, hide, deepShade, hi, 'hoof');
    // Knee & ankle armor cuffs
    for (const [kf, ks, ku] of [
      [9.8 + stepA * 0.4, -7.4, 3.4 + liftA * 0.9 + frontLift * 0.9],
      [9.8 + stepB * 0.4, 7.4, 3.4 + liftB * 0.9 + frontLift * 0.9],
      [-11.0 + stepB * 0.4, -7.8, 3.5 + liftB * 0.9],
      [-11.0 + stepA * 0.4, 7.8, 3.5 + liftA * 0.9],
    ] as const) {
      push(depthOf(kf, ks, ku, 0.25), () => {
        const [kx, ky] = proj(kf, ks, ku);
        p.ellipse(kx, ky, 2.6, 1.9, plate, deepShade, hi);
        p.set(kx, ky - 0.5, brassHi);
      });
    }

    addSmoothRibbon(
      [
        [-15.6, 0, 9.2, 1.7],
        [-19.8, wave * 1.6, 5.2, 1.2],
        [-21.2, wave * 1.9, 3.8, 1.45],
      ],
      shade,
      deepShade,
      hide,
      { bias: -0.3 }
    );

    // Towering barrel torso, sculpted riveted armor folds, leather girth straps & gilded team war saddle
    push(depthOf(-1.2, 0, 10.2 + frontLift * 0.3), () => {
      projEll(-2.2, 0, 9.6 + frontLift * 0.3, 15.0, 9.4, 9.0, hide, deepShade, hi);
      projEll(-10.4, 0, 10.2 + frontLift * 0.2, 5.9, 8.8, 7.7, plate, deepShade, hi);
      projEll(6.4, 0, 11.4 + frontLift * 0.4, 6.7, 9.5, 8.5, plate, deepShade, hi);
      projEll(6.8, 0, 15.8 + frontLift * 0.4, 5.6, 6.8, 4.6, hi, plate, '#f1f5f9');
      // Gilded leather war-harness straps + dorsal ridge & team caparison saddle
      projEll(-1.0, 0, 14.8 + frontLift * 0.3, 7.4, 8.6, 3.4, team.flag, team.trimDark, team.flagHi);
      projEll(-1.0, 0, 15.6 + frontLift * 0.3, 5.6, 5.2, 1.8, brass, brassDark, brassHi);
      projEll(-1.0, 0, 16.0 + frontLift * 0.3, 2.8, 2.8, 1.1, team.flag, team.trimDark, team.flagHi);
      for (const side of [-1, 1] as const) {
        // Deep sculpted dermal armor folds
        const [c0x, c0y] = proj(2.2, side * 8.6, 14.2 + frontLift * 0.3);
        const [c1x, c1y] = proj(1.6, side * 8.8, 5.8 + frontLift * 0.3);
        p.thickLine(c0x, c0y, c1x, c1y, deepShade);
        p.line(c0x - 0.8, c0y, c1x - 0.8, c1y, hi);
        const [c2x, c2y] = proj(-5.8, side * 8.4, 13.6 + frontLift * 0.2);
        const [c3x, c3y] = proj(-6.2, side * 8.6, 5.8 + frontLift * 0.2);
        p.thickLine(c2x, c2y, c3x, c3y, deepShade);
        p.line(c2x - 0.8, c2y, c3x - 0.8, c3y, hi);
        // Side armor belt + brass rivets along shoulder & rump plates
        const [sb0x, sb0y] = proj(9.0, side * 7.8, 10.6 + frontLift * 0.35);
        const [sb1x, sb1y] = proj(-10.8, side * 7.8, 10.2 + frontLift * 0.2);
        p.thickLine(sb0x, sb0y, sb1x, sb1y, '#78350f');
        for (const [rf, rs, ru] of [
          [7.4, side * 8.4, 12.8],
          [5.0, side * 8.7, 10.2],
          [-2.0, side * 8.8, 10.4],
          [-8.8, side * 8.2, 11.4],
          [-11.4, side * 7.4, 9.6],
        ] as const) {
          const [rx, ry] = proj(rf, rs, ru + frontLift * 0.3);
          p.ellipse(rx, ry, 1.15, 1.15, brass, brassDark, brassHi);
        }
      }
    });

    // Armored rhino head, riveted brow/cheek plates, notched ears & COLOSSAL striated ivory war horns!
    push(depthOf(14.8 + headFwd, 0, 10.4 + headDrop, 0.65), () => {
      projEll(10.8 + headFwd * 0.4, 0, 11.4 + headDrop * 0.4, 5.5, 7.0, 6.5, plate, deepShade, hi);
      projEll(14.2 + headFwd, 0, 10.0 + headDrop, 7.6, 6.0, 5.8, hide, deepShade, hi);
      // Brow armor crest & lower jaw guard
      projEll(15.0 + headFwd, 0, 12.8 + headDrop, 4.4, 4.6, 2.2, plate, deepShade, hi);
      projEll(17.2 + headFwd, 0, 7.4 + headDrop, 4.2, 3.8, 2.0, shade, deepShade, hide);
      projEll(18.8 + headFwd, 0, 9.6 + headDrop + hornUpLift * 0.15, 4.0, 4.5, 4.1, plate, deepShade, hi);
      for (const side of [-1, 1] as const) {
        const [ex, ey] = proj(10.4 + headFwd, side * 4.5, 14.8 + headDrop);
        p.ellipse(ex, ey, 2.4, 2.8, plate, deepShade, hi);
        p.ellipse(ex + cos * 0.3, ey, 1.2, 1.5, '#334155', deepShade);
        // Cheek armor rivet
        const [crx, cry] = proj(12.6 + headFwd, side * 5.2, 9.6 + headDrop);
        p.ellipse(crx, cry, 1.15, 1.15, brass, brassDark, brassHi);
        // Fierce amber war eye under armored brow
        const [eyeX, eyeY] = proj(15.8 + headFwd, side * 4.3, 11.1 + headDrop);
        p.ellipse(eyeX, eyeY, 1.55, 1.25, '#f97316', '#7c2d12', '#fde047');
        p.set(eyeX + cos * 0.35, eyeY, '#09090b');
        const [nosX, nosY] = proj(20.8 + headFwd, side * 2.2, 9.3 + headDrop);
        p.ellipse(nosX, nosY, 1.0, 0.85, '#0f172a');
      }
      // Colossal curved front ivory war-horn with brass base collar & keratin growth bands
      const [hb0x, hb0y] = proj(17.8 + headFwd, -2.2, 10.1 + headDrop);
      const [hb1x, hb1y] = proj(21.6 + headFwd, 0, 10.1 + headDrop + hornUpLift * 0.1);
      const [hb2x, hb2y] = proj(17.8 + headFwd, 2.2, 10.1 + headDrop);
      const [htipx, htipy] = proj(27.4 + headFwd + hornFwdTilt, 0, 20.4 + headDrop + hornUpLift);
      p.poly([[hb0x, hb0y], [htipx, htipy], [hb1x, hb1y], [hb2x, hb2y]], hornCol, hornShade, '#ffffff');
      // Brass war collar + keratin ridges along horn shaft
      const [r0x, r0y] = proj(18.5 + headFwd, -1.9, 11.4 + headDrop + hornUpLift * 0.18);
      const [r1x, r1y] = proj(21.3 + headFwd, 1.9, 11.4 + headDrop + hornUpLift * 0.18);
      p.thickLine(r0x, r0y, r1x, r1y, brass);
      for (const frac of [0.35, 0.55, 0.74]) {
        const rx = hb1x + (htipx - hb1x) * frac;
        const ry = hb1y + (htipy - hb1y) * frac;
        p.line(rx - 1.4, ry + 0.6, rx + 0.9, ry - 0.6, hornShade);
      }
      p.set(htipx, htipy, '#ffffff');
      // Secondary forehead horn with ridge shading
      const [s0x, s0y] = proj(14.8 + headFwd, -1.5, 12.6 + headDrop);
      const [s1x, s1y] = proj(14.8 + headFwd, 1.5, 12.6 + headDrop);
      const [stx, sty] = proj(17.9 + headFwd + hornFwdTilt * 0.5, 0, 17.2 + headDrop + hornUpLift * 0.65);
      p.poly([[s0x, s0y], [stx, sty], [s1x, s1y]], hornCol, hornShade, '#ffffff');
    });
  }

  // ================= 8. WAR ELEPHANT (m_elephant) =================
  // Detailed towering armored war elephant with wrinkled hide, fringed ears, brass-ringed tusks,
  // embroidered saddlecloth + leather belly straps, and an OPEN WOODEN PLATFORM on its back for up to 15 riders!
  else if (defId === 'm_elephant') {
    const hide = hasUnitUpg ? '#6c798a' : '#8b98a8';
    const shade = hasUnitUpg ? '#364354' : '#475569';
    const deepShade = hasUnitUpg ? '#1f2937' : '#2c3747';
    const hi = hasUnitUpg ? '#9aa7b8' : '#cbd5e1';
    const wood = hasUnitUpg ? '#7c4a12' : '#a16207';
    const woodPlank = hasUnitUpg ? '#9a5f1f' : '#c27829';
    const woodDark = '#5c2d0c';
    const woodHi = hasUnitUpg ? '#fbbf24' : '#f59e0b';
    const brass = '#facc15';
    const brassDark = '#b45309';
    const ivory = '#fef9c3';
    const isStomp = parsedPose.kind === 'stomp';
    const isSwim = parsedPose.isSwim;
    const swimDrop = isSwim ? -5.6 : 0;
    const st = parsedPose.stage;
    const rearLift = isStomp && !isSwim ? (st === 0 ? 6.4 : st === 1 ? 0.6 : 0) : 0;
    const headFwd = isStomp && st === 1 ? 2.8 : 0;
    const trunkCurl = isSwim ? 8.2 + wave2 * 1.9 : isStomp ? (st === 0 ? 10.4 : st === 1 ? -3.6 : 0.8) : wave2 * 1.6;
    const tuskLift = isStomp ? (st === 0 ? 3.4 : st === 1 ? -0.6 : 0) : 0;

    // 4 heavy wrinkled column legs & brass cuffs + hanging tail (all hidden underwater while swimming)
    if (!isSwim) {
      addMammalLeg(8.2, -6.8, 7.2 + rearLift * 0.7, 8.8 + stepA * 0.35, -7.0, 3.6 + rearLift, 9.2 + stepA * 0.85, -7.1, rearLift * 1.15 + liftA * 0.9, 4.3, 3.6, 3.2, hide, deepShade, hi, 'pillar');
      addMammalLeg(8.2, 6.8, 7.2 + rearLift * 0.7, 8.8 + stepB * 0.35, 7.0, 3.6 + rearLift, 9.2 + stepB * 0.85, 7.1, rearLift * 1.15 + liftB * 0.9, 4.3, 3.6, 3.2, hide, deepShade, hi, 'pillar');
      addMammalLeg(-9.8, -7.1, 7.2, -10.2 + stepB * 0.35, -7.3, 3.6, -9.8 + stepB * 0.85, -7.4, liftB * 0.9, 4.5, 3.7, 3.3, hide, deepShade, hi, 'pillar');
      addMammalLeg(-9.8, 7.1, 7.2, -10.2 + stepA * 0.35, 7.3, 3.6, -9.8 + stepA * 0.85, 7.4, liftA * 0.9, 4.5, 3.7, 3.3, hide, deepShade, hi, 'pillar');
      for (const [af, as, au] of [
        [9.0 + stepA * 0.65, -7.1, 1.7 + rearLift * 1.05 + liftA * 0.9],
        [9.0 + stepB * 0.65, 7.1, 1.7 + rearLift * 1.05 + liftB * 0.9],
        [-9.9 + stepB * 0.65, -7.4, 1.7 + liftB * 0.9],
        [-9.9 + stepA * 0.65, 7.4, 1.7 + liftA * 0.9],
      ] as const) {
        push(depthOf(af, as, au, 0.2), () => {
          const [ax, ay] = proj(af, as, au);
          p.ellipse(ax, ay, 3.3, 1.3, brassDark, '#451a03', brass);
        });
      }
      addSmoothRibbon(
        [
          [-14.8, 0, 10.2 + swimDrop, 1.45],
          [-18.0, wave * 1.3, 5.8 + swimDrop, 1.1],
          [-19.2, wave * 1.6, 3.6 + swimDrop, 1.45],
        ],
        shade,
        deepShade,
        hide,
        { bias: -0.3 }
      );
    }

    // Massive wrinkled elephant barrel body + embroidered caparison saddlecloth + leather belly girth straps
    push(depthOf(-1.0, 0, 12.0 + swimDrop + rearLift * 0.45), () => {
      projEll(-1.6, 0, 11.6 + swimDrop + rearLift * 0.45, 14.8, 9.6, isSwim ? 7.2 : 9.4, hide, deepShade, hi);
      for (const side of [-1, 1] as const) {
        for (const wf of [-8.2, -4.6, 4.4, 7.4]) {
          const [w0x, w0y] = proj(wf, side * 8.6, 13.4 + swimDrop + rearLift * 0.45);
          const [w1x, w1y] = proj(wf - 0.5, side * 8.7, (isSwim ? 10.2 : 7.6) + swimDrop + rearLift * 0.45);
          p.line(w0x, w0y, w1x, w1y, deepShade);
        }
      }
      projEll(-1.2, 0, 15.2 + swimDrop + rearLift * 0.45, 11.4, 9.8, 5.0, team.flag, team.trimDark, team.flagHi);
      projEll(-1.2, 0, 13.1 + swimDrop + rearLift * 0.45, 10.6, 9.6, 1.9, brass, brassDark, '#fef08a');
      for (const side of [-1, 1] as const) {
        for (const gf of [-5.2, 2.8]) {
          const [g0x, g0y] = proj(gf, side * 6.8, 18.8 + swimDrop + rearLift * 0.45);
          const [g1x, g1y] = proj(gf, side * 8.8, (isSwim ? 10.6 : 6.2) + swimDrop + rearLift * 0.45);
          p.thickLine(g0x, g0y, g1x, g1y, woodDark);
          const [bx, by] = proj(gf, side * 8.7, 10.6 + swimDrop + rearLift * 0.45);
          p.ellipse(bx, by, 1.3, 1.3, brass, brassDark, '#fef08a');
        }
      }
    });

    // OPEN WOODEN PLANK PLATFORM on the War Elephant's back
    const platZ = 20.6 + swimDrop + rearLift * 0.45;
    const fMin = -9.6;
    const fMax = 6.8;
    const sHalf = 6.8;
    push(depthOf(-1.4, 0, platZ + 1.2, 0.42), () => {
      for (const bf of [-6.4, -1.4, 3.6]) {
        const [u0x, u0y] = proj(bf, -sHalf + 0.5, platZ - 1.4);
        const [u1x, u1y] = proj(bf, sHalf - 0.5, platZ - 1.4);
        p.thickLine(u0x, u0y, u1x, u1y, woodDark);
      }

      const [b0x, b0y] = proj(fMin, -sHalf, platZ - 1.6);
      const [b1x, b1y] = proj(fMax, -sHalf, platZ - 1.6);
      const [b2x, b2y] = proj(fMax, sHalf, platZ - 1.6);
      const [b3x, b3y] = proj(fMin, sHalf, platZ - 1.6);
      const [d0x, d0y] = proj(fMin, -sHalf, platZ);
      const [d1x, d1y] = proj(fMax, -sHalf, platZ);
      const [d2x, d2y] = proj(fMax, sHalf, platZ);
      const [d3x, d3y] = proj(fMin, sHalf, platZ);

      p.poly([[b0x, b0y], [b1x, b1y], [d1x, d1y], [d0x, d0y]], wood, woodDark, woodHi);
      p.poly([[b2x, b2y], [b3x, b3y], [d3x, d3y], [d2x, d2y]], wood, woodDark, woodHi);
      p.poly([[b1x, b1y], [b2x, b2y], [d2x, d2y], [d1x, d1y]], woodPlank, woodDark, woodHi);
      p.poly([[b3x, b3y], [b0x, b0y], [d0x, d0y], [d3x, d3y]], wood, woodDark, woodHi);
      p.poly([[d0x, d0y], [d1x, d1y], [d2x, d2y], [d3x, d3y]], woodPlank, woodDark, woodHi);

      for (let i = 1; i <= 4; i++) {
        const pf = fMin + ((fMax - fMin) * i) / 5;
        const [p0x, p0y] = proj(pf, -sHalf + 0.4, platZ + 0.1);
        const [p1x, p1y] = proj(pf, sHalf - 0.4, platZ + 0.1);
        p.line(p0x, p0y, p1x, p1y, woodDark);
        if (i < 4) {
          const [h0x, h0y] = proj(pf + 1.2, -sHalf + 1.0, platZ + 0.15);
          const [h1x, h1y] = proj(pf + 1.2, sHalf - 1.0, platZ + 0.15);
          p.line(h0x, h0y, h1x, h1y, '#d97706');
        }
      }
      const [m0x, m0y] = proj(fMin + 0.4, 0, platZ + 0.1);
      const [m1x, m1y] = proj(fMax - 0.4, 0, platZ + 0.1);
      p.line(m0x, m0y, m1x, m1y, woodDark);

      const railZ = platZ + 2.5;
      const postZ = platZ + 4.0;
      const corners: ReadonlyArray<readonly [number, number]> = [
        [fMin + 0.3, -sHalf + 0.3],
        [fMax - 0.3, -sHalf + 0.3],
        [fMax - 0.3, sHalf - 0.3],
        [fMin + 0.3, sHalf - 0.3],
      ];
      for (let c = 0; c < 4; c++) {
        const [cf0, cs0] = corners[c];
        const [cf1, cs1] = corners[(c + 1) % 4];
        const [r0x, r0y] = proj(cf0, cs0, railZ);
        const [r1x, r1y] = proj(cf1, cs1, railZ);
        p.thickLine(r0x, r0y, r1x, r1y, wood);
        p.line(r0x, r0y - 0.6, r1x, r1y - 0.6, woodHi);
        const [mbx, mby] = proj((cf0 + cf1) * 0.5, (cs0 + cs1) * 0.5, platZ);
        const [mtx, mty] = proj((cf0 + cf1) * 0.5, (cs0 + cs1) * 0.5, railZ);
        p.line(mbx, mby, mtx, mty, woodDark);
      }
      for (const [cf, cs] of corners) {
        const [pbx, pby] = proj(cf, cs, platZ - 0.4);
        const [ptx, pty] = proj(cf, cs, postZ);
        p.thickLine(pbx, pby, ptx, pty, woodDark);
        p.line(pbx, pby, ptx, pty, woodHi);
        p.ellipse(ptx, pty, 1.35, 1.35, brass, brassDark, '#fef08a');
        if (cf < 0) {
          p.poly(
            [
              [ptx, pty + 0.5],
              [ptx - cos * 3.4, pty - sin * 2.2 + 1.2],
              [ptx, pty + 2.4],
            ],
            team.flag,
            team.trimDark,
            team.flagHi
          );
        }
      }
      for (const side of [-1, 1] as const) {
        const [sx, sy] = proj(-1.4, side * (sHalf + 0.3), platZ - 0.4);
        p.ellipse(sx, sy, 2.2, 2.2, brass, brassDark, '#fef08a');
        p.ellipse(sx, sy, 1.2, 1.2, team.flag);
      }
    });

    // Domed head, gilded war brow-plate, veined flapping ears & brass-banded sweeping ivory war tusks!
    const headSwimDrop = swimDrop * 0.72;
    push(depthOf(14.2 + headFwd, 0, 14.0 + headSwimDrop + rearLift * 0.8, 0.58), () => {
      for (const side of [-1, 1] as const) {
        const earFlap = Math.sin(wave * 1.6) * 0.9 + (isStomp && st === 0 ? 1.8 : 0);
        const [ex, ey] = proj(10.6 + headFwd, side * 7.8, 15.0 + headSwimDrop + rearLift * 0.8 + earFlap);
        p.ellipseAng(ex, ey, Math.max(5.5, 6.4 * fScreen), 6.8, screenAng, hide, deepShade, hi);
        p.ellipseAng(ex + cos * 0.4, ey + 0.5, Math.max(3.5, 4.1 * fScreen), 4.5, screenAng, '#9ca3af', '#475569');
        p.line(ex - 1.5, ey - 2.0, ex + 2.2, ey + 1.4, deepShade);
        p.line(ex - 1.0, ey + 1.6, ex + 2.0, ey - 1.2, shade);
      }
      projEll(13.0 + headFwd, 0, 14.0 + headSwimDrop + rearLift * 0.8, 7.1, 6.4, 6.7, hide, deepShade, hi);
      projEll(16.2 + headFwd, 0, 17.8 + headSwimDrop + rearLift * 0.8, 3.2, 3.5, 2.2, brass, brassDark, '#fef08a');
      projEll(16.5 + headFwd, 0, 18.0 + headSwimDrop + rearLift * 0.8, 1.8, 2.1, 1.4, team.flag, team.trimDark, team.flagHi);
      for (const side of [-1, 1] as const) {
        const [eyeX, eyeY] = proj(16.4 + headFwd, side * 4.3, 15.2 + headSwimDrop + rearLift * 0.8);
        p.ellipse(eyeX, eyeY, 1.5, 1.3, '#0f172a');
        p.set(eyeX - 0.35, eyeY - 0.35, '#ffffff');
        const [t0x, t0y] = proj(16.0 + headFwd, side * 3.6, 11.2 + headSwimDrop + rearLift * 0.8);
        const [t1x, t1y] = proj(24.0 + headFwd, side * 4.5, 10.2 + headSwimDrop + rearLift * 0.8 + tuskLift * 0.4);
        const [t2x, t2y] = proj(28.2 + headFwd, side * 2.8, 15.6 + headSwimDrop + rearLift * 0.8 + tuskLift);
        p.thickLine(t0x, t0y, t1x, t1y, ivory);
        p.thickLine(t1x, t1y, t2x, t2y, '#ffffff');
        p.ellipse((t0x + t1x) * 0.5, (t0y + t1y) * 0.5, 1.5, 1.5, brassDark, '#451a03', brass);
        p.ellipse(t1x, t1y, 1.25, 1.25, brassDark, '#451a03', brass);
        p.set(t2x, t2y, brass);
      }
    });

    // Thick articulated wrinkled muscular trunk (raised high like a snorkel when swimming!)
    addSmoothRibbon(
      [
        [17.4 + headFwd, 0, 12.8 + headSwimDrop + rearLift * 0.8, 3.0],
        [20.8 + headFwd, 0, 9.2 + headSwimDrop + rearLift * 0.8 + trunkCurl * 0.5, 2.4],
        [22.8 + headFwd, 0, 4.8 + headSwimDrop + rearLift * 0.8 + trunkCurl * 0.85, 1.9],
        [25.4 + headFwd, 0, 3.4 + headSwimDrop + rearLift * 0.8 + trunkCurl, 1.5],
      ],
      hide,
      deepShade,
      hi,
      { bandCol: '#f59e0b', bandPositions: [0.36, 0.62, 0.84], bandWidth: 0.055, bias: 0.78 }
    );
  }

  // ================= 9. COLOSSAL MAMMOTH (m_mammoth) =================
  // True Ice-Age Titan: towering high-domed shaggy skull, thick layered woolly fur coat & chest mane,
  // frosted wool highlights, gilded leather harness & horned war-saddle, clean double-curved ivory tusks,
  // and muscular trunk with curling tip lobes that bellows skyward on Pack Roar!
  else if (defId === 'm_mammoth') {
    const wool = '#5c361d';
    const shade = '#3b2110';
    const darkWool = '#241107';
    const midWool = '#754626';
    const hi = '#9a623c';
    const frostHi = '#caa07a';
    const ivory = '#fef9c3';
    const isStomp = parsedPose.kind === 'stomp';
    const isRoar = parsedPose.kind === 'roar';
    const st = parsedPose.stage;
    const rearLift = isStomp
      ? st === 0
        ? 8.4
        : st === 1
        ? 0.8
        : 0
      : isRoar
      ? st === 0
        ? 2.2
        : st === 1
        ? 7.6
        : 3.4
      : 0;
    const headFwd = isStomp && st === 1 ? 4.0 : isRoar && st === 1 ? -1.4 : isRoar && st === 2 ? 2.2 : 0;
    const trunkLift = isRoar
      ? st === 0
        ? 7.5
        : st === 1
        ? 22.0
        : 14.5
      : isStomp
      ? st === 0
        ? 13.0
        : st === 1
        ? -4.0
        : 0.8
      : wave2 * 1.6;
    const tuskLift = isStomp
      ? st === 0
        ? 4.4
        : st === 1
        ? -0.6
        : 0
      : isRoar
      ? st === 0
        ? 1.2
        : st === 1
        ? 5.2
        : 2.0
      : 0;

    // 4 colossal shaggy tree-trunk pillar legs with thick woolly leg cuffs, fur tufts & ivory toenails
    addMammalLeg(10.8, -8.8, 9.2 + rearLift * 0.7, 11.4 + stepA * 0.3, -9.0, 4.6 + rearLift, 11.8 + stepA * 0.8, -9.2, rearLift * 1.15 + liftA * 0.8, 5.8, 5.1, 4.4, wool, darkWool, hi, 'pillar', '#e7e5e4');
    addMammalLeg(10.8, 8.8, 9.2 + rearLift * 0.7, 11.4 + stepB * 0.3, 9.0, 4.6 + rearLift, 11.8 + stepB * 0.8, 9.2, rearLift * 1.15 + liftB * 0.8, 5.8, 5.1, 4.4, wool, darkWool, hi, 'pillar', '#e7e5e4');
    addMammalLeg(-12.6, -9.2, 9.2, -13.2 + stepB * 0.3, -9.4, 4.6, -12.6 + stepB * 0.8, -9.5, liftB * 0.8, 6.1, 5.3, 4.5, wool, darkWool, hi, 'pillar', '#e7e5e4');
    addMammalLeg(-12.6, 9.2, 9.2, -13.2 + stepA * 0.3, 9.4, 4.6, -12.6 + stepA * 0.8, 9.5, liftA * 0.8, 6.1, 5.3, 4.5, wool, darkWool, hi, 'pillar', '#e7e5e4');

    // Woolly leg-skirt cuffs clinging over upper ankles
    for (const [lf, ls, lu] of [
      [11.4 + stepA * 0.5, -9.1, 5.6 + rearLift * 0.95],
      [11.4 + stepB * 0.5, 9.1, 5.6 + rearLift * 0.95],
      [-12.8 + stepB * 0.5, -9.4, 5.6],
      [-12.8 + stepA * 0.5, 9.4, 5.6],
    ] as const) {
      push(depthOf(lf, ls, lu, 0.25), () => {
        drawFurTuftNow(lf, ls, lu, -1.2, ls < 0 ? -1.4 : 1.4, -3.2, 2.2, wool, darkWool, hi);
        drawFurTuftNow(lf + 1.4, ls, lu + 1.4, -0.8, ls < 0 ? -1.2 : 1.2, -2.6, 1.8, midWool, shade, frostHi);
      });
    }

    // Thick shaggy tufted tail
    addSmoothRibbon(
      [
        [-20.2, 0, 13.4, 2.2],
        [-24.2, wave * 1.5, 7.6, 1.75],
        [-25.4, wave * 1.8, 4.8, 2.1],
      ],
      shade,
      darkWool,
      hi,
      { bias: -0.35 }
    );

    // Towering humped woolly body + dense 3-tier shaggy fur skirt + shoulder & rump wool locks + war-saddle
    push(depthOf(-1.5, 0, 15.8 + rearLift * 0.45), () => {
      projEll(-2.6, 0, 9.0 + rearLift * 0.45, 16.8, 11.4, 6.4, darkWool, '#170a04', shade);
      projEll(-3.2, 0, 14.8 + rearLift * 0.45, 19.6, 12.8, 12.2, wool, shade, hi);
      projEll(5.8, 0, 19.6 + rearLift * 0.45, 12.0, 11.4, 9.8, midWool, wool, frostHi);

      // Dense overlapping shaggy wool skirt + upper coat locks across shoulders, chest, ribs & rump
      for (const side of [-1, 1] as const) {
        for (const [lf, lu, dropU] of [
          [9.6, 10.2, -5.2],
          [5.6, 9.4, -5.0],
          [1.2, 8.6, -5.2],
          [-3.2, 8.2, -5.2],
          [-7.6, 8.4, -5.0],
          [-12.0, 9.0, -4.8],
        ] as const) {
          drawFurTuftNow(lf, side * 11.4, lu + rearLift * 0.45, -1.8, side * 1.6, dropU, 2.3, darkWool, '#170a04', shade);
          drawFurTuftNow(lf + 1.1, side * 10.9, lu + 3.6 + rearLift * 0.45, -2.1, side * 1.7, -4.0, 2.1, wool, darkWool, hi);
          drawFurTuftNow(lf + 0.4, side * 10.1, lu + 7.2 + rearLift * 0.45, -2.5, side * 1.8, -3.5, 1.9, midWool, wool, frostHi);
        }
        // Frost-dusted shoulder & hip wool capes
        drawFurTuftNow(7.2, side * 9.5, 18.8 + rearLift * 0.45, -3.4, side * 2.2, -2.6, 2.3, hi, wool, frostHi);
        drawFurTuftNow(-10.2, side * 10.0, 16.4 + rearLift * 0.45, -3.6, side * 2.1, -2.0, 2.2, wool, darkWool, hi);
        // Chest brisket shaggy mane
        drawFurTuftNow(13.2, side * 5.4, 12.6 + rearLift * 0.65, 1.2, side * 1.5, -4.2, 2.0, midWool, darkWool, frostHi);
      }
      // Shaggy ridge mane along high shoulder hump & spine
      for (const [mf, mu, colM, hiM] of [
        [8.4, 27.6, hi, frostHi],
        [4.2, 26.8, midWool, frostHi],
        [-8.6, 23.6, wool, hi],
        [-12.8, 21.8, wool, hi],
      ] as const) {
        drawFurTuftNow(mf, 0, mu + rearLift * 0.45, -4.0, 0, 2.4, 2.1, colM, darkWool, hiM);
      }

      // Fine dense fur grain strokes over torso flanks & shoulder hump
      drawFurGrainNow(
        [
          [7.4, -7.8, 21.0 + rearLift * 0.45, -2.6, -0.7, -3.8],
          [7.4, 7.8, 21.0 + rearLift * 0.45, -2.6, 0.7, -3.8],
          [4.2, -8.8, 17.8 + rearLift * 0.45, -2.6, -0.7, -3.8],
          [4.2, 8.8, 17.8 + rearLift * 0.45, -2.6, 0.7, -3.8],
          [0.4, -9.4, 16.2 + rearLift * 0.45, -2.5, -0.7, -3.6],
          [0.4, 9.4, 16.2 + rearLift * 0.45, -2.5, 0.7, -3.6],
          [-3.4, -9.4, 15.6 + rearLift * 0.45, -2.5, -0.7, -3.6],
          [-3.4, 9.4, 15.6 + rearLift * 0.45, -2.5, 0.7, -3.6],
          [-7.6, -8.8, 15.2 + rearLift * 0.45, -2.4, -0.7, -3.5],
          [-7.6, 8.8, 15.2 + rearLift * 0.45, -2.4, 0.7, -3.5],
          [-11.2, -8.0, 14.6 + rearLift * 0.45, -2.3, -0.7, -3.2],
          [-11.2, 8.0, 14.6 + rearLift * 0.45, -2.3, 0.7, -3.2],
        ],
        darkWool,
        frostHi
      );

      // Leather belly girth straps & gilded brass buckles holding the war mantle
      for (const side of [-1, 1] as const) {
        for (const gf of [-5.8, 2.2]) {
          const [g0x, g0y] = proj(gf, side * 8.4, 21.2 + rearLift * 0.45);
          const [g1x, g1y] = proj(gf, side * 10.6, 8.0 + rearLift * 0.45);
          p.thickLine(g0x, g0y, g1x, g1y, '#291509');
          const [bx, by] = proj(gf, side * 10.4, 13.8 + rearLift * 0.45);
          p.ellipse(bx, by, 1.5, 1.5, '#f59e0b', '#78350f', '#fef08a');
        }
      }

      // Ornate Royal Team War Mantle + Gilded War-Horn Saddle Crest
      projEll(-1.4, 0, 23.4 + rearLift * 0.45, 10.8, 10.8, 5.2, team.flag, team.trimDark, team.flagHi);
      projEll(-1.4, 0, 21.8 + rearLift * 0.45, 10.2, 10.4, 1.8, '#f59e0b', '#783509', '#fef08a');
      projEll(-1.4, 0, 25.2 + rearLift * 0.45, 5.4, 5.4, 2.2, '#facc15', '#b45309', '#fef08a');
      for (const side of [-1, 1] as const) {
        const [h0x, h0y] = proj(0.5, side * 7.2, 23.6 + rearLift * 0.45);
        const [h1x, h1y] = proj(4.2, side * 9.8, 28.8 + rearLift * 0.45);
        p.thickLine(h0x, h0y, h1x, h1y, ivory);
        p.set(h1x, h1y, '#f59e0b');
      }
    });

    // Towering shaggy crown dome, frosted wool locks, brass war-crest, amber eyes & sculpted double-curved tusks
    push(depthOf(18.0 + headFwd, 0, 19.6 + rearLift * 0.85, 0.6), () => {
      projEll(16.6 + headFwd, 0, 18.2 + rearLift * 0.85, 9.2, 8.4, 9.0, wool, shade, hi);
      projEll(15.2 + headFwd, 0, 25.6 + rearLift * 0.85, 7.0, 6.6, 6.4, midWool, wool, frostHi);
      drawFurTuftNow(15.0 + headFwd, 0, 30.8 + rearLift * 0.85, -3.6, 0, 2.6, 2.0, hi, shade, frostHi);
      drawFurTuftNow(17.8 + headFwd, 0, 28.4 + rearLift * 0.85, -2.6, 0, 2.2, 1.8, frostHi, midWool, '#f5e6d3');
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(14.6 + headFwd, side * 7.4, 17.6 + rearLift * 0.85, -2.4, side * 2.0, -2.8, 1.9, wool, darkWool, hi);
        drawFurTuftNow(17.4 + headFwd, side * 6.8, 22.8 + rearLift * 0.85, -2.2, side * 1.8, -2.2, 1.7, midWool, wool, frostHi);
        const [ex, ey] = proj(12.2 + headFwd, side * 8.2, 18.8 + rearLift * 0.85);
        p.ellipse(ex, ey, 3.1, 3.9, shade, darkWool, wool);
        const [eyeX, eyeY] = proj(20.8 + headFwd, side * 5.4, 18.8 + rearLift * 0.85);
        p.ellipse(eyeX, eyeY, 1.7, 1.35, isRoar && st === 1 ? '#fef08a' : '#facc15', '#78350f', '#ffffff');
        p.set(eyeX + cos * 0.35, eyeY, '#09090b');
      }
      // Gilded brow crest + inset team jewel + cheek harness straps
      projEll(22.0 + headFwd, 0, 21.4 + rearLift * 0.85, 3.4, 4.0, 2.8, '#f59e0b', '#b45309', '#fef08a');
      projEll(22.4 + headFwd, 0, 21.6 + rearLift * 0.85, 2.1, 2.6, 1.8, team.flag, team.trimDark, team.flagHi);

      // Sculpted ancient ivory double-curved tusks + golden tusk collars
      for (const side of [-1, 1] as const) {
        const [t0x, t0y] = proj(20.4 + headFwd, side * 4.8, 13.6 + rearLift * 0.85);
        const [t1x, t1y] = proj(29.2 + headFwd, side * 6.8, 9.6 + rearLift * 0.85 + tuskLift * 0.35);
        const [t2x, t2y] = proj(37.6 + headFwd, side * 5.8, 14.2 + rearLift * 0.85 + tuskLift * 0.75);
        const [t3x, t3y] = proj(39.6 + headFwd, side * 2.8, 23.6 + rearLift * 0.85 + tuskLift);
        p.thickLine(t0x, t0y, t1x, t1y, ivory);
        p.thickLine(t1x, t1y, t2x, t2y, '#fffbeb');
        p.thickLine(t2x, t2y, t3x, t3y, '#ffffff');
        p.line(t0x, t0y - 0.8, t1x, t1y - 0.8, '#ffffff');
        p.ellipse((t0x + t1x) * 0.5, (t0y + t1y) * 0.5, 1.55, 1.55, '#b45309', '#451a03', '#facc15');
      }
    });

    // Heavy shaggy articulated trunk with subtle fur ridges & wide roaring trumpet tip on Pack Roar
    addSmoothRibbon(
      [
        [22.6 + headFwd, 0, 15.8 + rearLift * 0.85, 3.9],
        [27.0 + headFwd, 0, 10.8 + rearLift * 0.85 + trunkLift * 0.55, 3.1],
        [29.2 + headFwd, 0, 5.4 + rearLift * 0.85 + trunkLift * 0.9, 2.4],
        [(isRoar ? 30.8 : 32.6) + headFwd, 0, 3.8 + rearLift * 0.85 + trunkLift, isRoar && st === 1 ? 2.5 : 1.85],
      ],
      wool,
      shade,
      hi,
      { bandCol: '#3b2110', bandPositions: [0.28, 0.52, 0.76], bandWidth: 0.045, bias: 0.82 }
    );
  }

  // ================= 10. SKUNK (m_skunk) =================
  // Glossy pitch-black fur coat with twin crisp ivory-white dorsal V-stripes, towering arched fluffy plume tail,
  // quick front claw swipe & rear-facing noxious green Stink Spray stance!
  else if (defId === 'm_skunk') {
    const fur = hasUnitUpg ? '#141416' : '#1e1b18';
    const shade = '#09090b';
    const hi = hasUnitUpg ? '#334155' : '#44403c';
    const stripe = hasUnitUpg ? '#dcfce7' : '#f8fafc';
    const stripeShade = hasUnitUpg ? '#86efac' : '#cbd5e1';
    const isClaw = parsedPose.kind === 'lclaw' || parsedPose.kind === 'rclaw';
    const isLeftClaw = parsedPose.kind === 'lclaw';
    const isSpray = parsedPose.kind === 'spray';
    const st = parsedPose.stage;

    const headFwd = isClaw ? (st === 0 ? -1.4 : st === 1 ? 2.6 : 0.8) : isSpray ? 1.8 : 0;
    const headDrop = isSpray ? -1.8 : 0;
    const tailRaise = isSpray ? (st === 0 ? 4.2 : st === 1 ? 7.0 : 3.5) : 0;
    const tailSway = frame > 0 ? wave * 2.2 : isSpray && st === 1 ? wave2 * 1.4 : 0;

    // 4 nimble black paws with pale digging claws & alternating claw swipe
    for (const [isFront, side] of [
      [true, -1],
      [true, 1],
      [false, -1],
      [false, 1],
    ] as const) {
      const step = (isFront ? (side < 0 ? stepA : stepB) : side < 0 ? stepB : stepA) * 1.1;
      const lift = (isFront ? (side < 0 ? liftA : liftB) : side < 0 ? liftB : liftA) * 1.6;
      const swipeActive = isClaw && isFront && ((isLeftClaw && side < 0) || (!isLeftClaw && side > 0));
      const swF = swipeActive ? (st === 0 ? -1.8 : st === 1 ? 6.4 : 2.2) : 0;
      const swU = swipeActive ? (st === 0 ? 4.6 : st === 1 ? 3.2 : 1.0) : 0;
      if (isFront) {
        addMammalLeg(5.2, side * 4.2, 4.4, 6.4 + step * 0.5 + swF * 0.5, side * 4.6, 2.2 + lift * 0.5 + swU * 0.7, 7.0 + step + swF, side * 4.5, lift + swU, 2.2, 1.5, 1.2, fur, shade, hi, 'paw', '#e2e8f0', side * 0.3);
      } else {
        addMammalLeg(-6.6, side * 4.6, 5.2, -8.2 + step * 0.5, side * 5.0, 2.6 + lift * 0.5, -7.2 + step, side * 4.9, lift, 2.7, 1.7, 1.25, fur, shade, hi, 'paw', '#e2e8f0', side * 0.3);
      }
    }

    // Lush overarching fluffy black-and-white skunk plume tail!
    addSmoothRibbon(
      [
        [-9.2, 0, 7.2 + tailRaise * 0.25, 3.0],
        [-13.8, tailSway * 0.35, 13.8 + tailRaise * 0.65, 4.4],
        [-11.8, tailSway * 0.75, 20.4 + tailRaise, 4.6],
        [-5.6, tailSway, 23.0 + tailRaise * 1.05, 3.3],
        [-2.0, tailSway * 1.05, 21.8 + tailRaise * 0.95, 1.8],
      ],
      fur,
      shade,
      hi,
      { bias: 0.35 }
    );
    // White dorsal tail crest stripe + lush fluffy fur plumes along arched tail
    addSmoothRibbon(
      [
        [-9.4, 0, 8.6 + tailRaise * 0.25, 1.4],
        [-13.4, tailSway * 0.35, 15.6 + tailRaise * 0.65, 2.1],
        [-11.2, tailSway * 0.75, 22.0 + tailRaise, 2.2],
        [-5.8, tailSway, 24.4 + tailRaise * 1.05, 1.6],
      ],
      stripe,
      stripeShade,
      '#ffffff',
      { bias: 0.55 }
    );
    push(depthOf(-11.0, tailSway * 0.6, 18.0 + tailRaise, 0.45), () => {
      drawFurTuftNow(-13.8, tailSway * 0.4 - 2.2, 16.4 + tailRaise * 0.75, -2.8, -1.6, 1.8, 1.5, fur, shade, hi);
      drawFurTuftNow(-13.8, tailSway * 0.4 + 2.2, 16.4 + tailRaise * 0.75, -2.8, 1.6, 1.8, 1.5, fur, shade, hi);
      drawFurTuftNow(-8.6, tailSway * 0.85, 23.8 + tailRaise, -2.2, 0, 2.4, 1.6, stripe, stripeShade, '#ffffff');
      if (isSpray && st <= 1) {
        const [gx, gy] = proj(-11.2, 0, 7.6 + tailRaise * 0.2);
        p.ellipse(gx, gy, 3.6, 2.8, hasUnitUpg ? '#22c55e' : '#84cc16', hasUnitUpg ? '#14532d' : '#365314', hasUnitUpg ? '#86efac' : '#d9f99d');
      }
    });

    // Plump sleek glossy skunk torso with fluffy fur coat + twin bright white V-stripes + team neckerchief
    push(depthOf(-1.0, 0, 6.4), () => {
      projEll(-1.6, 0, 6.2, 9.2, 5.8, 4.9, fur, shade, hi);
      projEll(-3.2, 0, 9.2, 7.2, 4.8, 2.6, fur, shade, hi);
      // Fluffy black flank & rump fur tufts + guard-hair sheen
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(-4.8, side * 5.2, 6.2, -2.8, side * 1.8, 0.2, 1.35, fur, shade, hi);
        drawFurTuftNow(0.8, side * 5.0, 6.6, -2.4, side * 1.6, 0.4, 1.25, fur, shade, hi);
        // Twin bright ivory-white dorsal V-stripes sweeping from crown/neck down both sides of back!
        const [s0x, s0y] = proj(4.2, side * 1.1, 10.2);
        const [s1x, s1y] = proj(-1.2, side * 2.9, 10.6);
        const [s2x, s2y] = proj(-8.2, side * 2.5, 9.6);
        p.thickLine(s0x, s0y, s1x, s1y, stripe);
        p.thickLine(s1x, s1y, s2x, s2y, stripeShade);
        p.line(s0x, s0y - 0.5, s1x, s1y - 0.5, '#ffffff');
      }
      drawFurGrainNow(
        [
          [-0.4, -4.4, 7.2, -2.8, -0.5, 0.2],
          [-0.4, 4.4, 7.2, -2.8, 0.5, 0.2],
          [-5.2, -4.4, 6.8, -2.6, -0.4, -0.2],
          [-5.2, 4.4, 6.8, -2.6, 0.4, -0.2],
        ],
        shade,
        hi
      );
      projEll(4.6, 0, 7.8, 2.9, 4.2, 3.0, saddleCol, saddleShade, team.flagHi);
    });

    // Tapered skunk head: white forehead blaze, small rounded ears, bright dark eyes & pointed nose
    push(depthOf(8.8 + headFwd, 0, 8.6 + headDrop, 0.65), () => {
      projEll(7.6 + headFwd, 0, 8.4 + headDrop, 4.6, 4.0, 3.7, fur, shade, hi);
      projEll(11.4 + headFwd, 0, 7.8 + headDrop, 3.0, 2.1, 1.9, fur, shade, hi);
      // White forehead stripe tapering down nasal bridge
      const [b0x, b0y] = proj(5.4 + headFwd, 0, 11.4 + headDrop);
      const [b1x, b1y] = proj(10.6 + headFwd, 0, 10.0 + headDrop);
      p.thickLine(b0x, b0y, b1x, b1y, stripe);
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(6.6 + headFwd, side * 3.6, 7.6 + headDrop, -1.6, side * 1.5, 0.1, 1.0, fur, shade, hi);
        const [ex, ey] = proj(5.8 + headFwd, side * 2.8, 11.4 + headDrop);
        p.ellipse(ex, ey, 1.65, 1.65, fur, shade, hi);
        p.set(ex, ey, '#9ca3af');
        const [eyeX, eyeY] = proj(10.0 + headFwd, side * 2.0, 9.2 + headDrop);
        p.ellipse(eyeX, eyeY, 1.35, 1.2, '#0f172a');
        p.set(eyeX - 0.3, eyeY - 0.3, '#ffffff');
      }
      const [nx, ny] = proj(13.8 + headFwd, 0, 8.0 + headDrop);
      p.ellipse(nx, ny, 1.25, 1.05, '#09090b', '#000000', '#6b7280');
    });
  }

  // ================= 11. PORCUPINE (m_porcupine) =================
  // Large bristling spiky rodent with detailed brown under-fur coat, whiskered snout, team collar,
  // and 14 DISTINCT visible black-and-ivory banded quills that disappear 1-by-1 as fired & regrow!
  else if (defId === 'm_porcupine') {
    const fur = hasUnitUpg ? '#4a2b17' : '#6b4226';
    const shade = hasUnitUpg ? '#281509' : '#3b2110';
    const darkFur = hasUnitUpg ? '#170b04' : '#241207';
    const hi = hasUnitUpg ? '#754728' : '#9a6540';
    const snoutCol = hasUnitUpg ? '#b8946e' : '#d6b38c';
    const spikeCount =
      parsedPose.kind === 'quills' || parsedPose.kind === 'shoot'
        ? Math.max(0, Math.min(16, parsedPose.stage))
        : 16;
    const isShoot = parsedPose.kind === 'shoot';
    const bodyTilt = isShoot ? 1.0 : 0;

    // 4 sturdy clawed legs gripping the ground
    addMammalLeg(7.0, -5.6, 5.0, 8.0 + stepA * 0.4, -5.8, 2.4 + liftA * 0.7, 8.4 + stepA, -5.8, liftA * 1.1, 2.9, 2.2, 1.7, fur, darkFur, hi, 'paw', '#e7e5e4', -0.25);
    addMammalLeg(7.0, 5.6, 5.0, 8.0 + stepB * 0.4, 5.8, 2.4 + liftB * 0.7, 8.4 + stepB, 5.8, liftB * 1.1, 2.9, 2.2, 1.7, fur, darkFur, hi, 'paw', '#e7e5e4', 0.25);
    addMammalLeg(-7.6, -6.0, 5.4, -8.8 + stepB * 0.4, -6.2, 2.6 + liftB * 0.7, -8.0 + stepB, -6.2, liftB * 1.1, 3.2, 2.4, 1.8, fur, darkFur, hi, 'paw', '#e7e5e4', -0.25);
    addMammalLeg(-7.6, 6.0, 5.4, -8.8 + stepA * 0.4, 6.2, 2.6 + liftA * 0.7, -8.0 + stepA, 6.2, liftA * 1.1, 3.2, 2.4, 1.8, fur, darkFur, hi, 'paw', '#e7e5e4', 0.25);

    // Stout furry porcupine torso + dense undercoat tufts + team leather war-collar
    push(depthOf(-1.2, 0, 7.6 + bodyTilt * 0.4), () => {
      projEll(-2.2, 0, 7.6 + bodyTilt * 0.4, 12.2, 8.4, 7.0, fur, darkFur, hi);
      projEll(0.8, 0, 5.4 + bodyTilt * 0.2, 9.4, 6.4, 4.0, shade, darkFur, fur);
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(-5.2, side * 7.2, 6.8, -3.0, side * 2.1, -0.4, 1.5, fur, darkFur, hi);
        drawFurTuftNow(1.8, side * 7.0, 7.2, -2.6, side * 1.9, 0.2, 1.4, fur, darkFur, hi);
        drawFurTuftNow(-9.8, side * 4.4, 7.6, -2.8, side * 1.4, 0.4, 1.4, shade, darkFur, fur);
      }
      drawFurTuftNow(-6.0, 0, 13.0, -3.2, 0, 1.2, 1.4, shade, darkFur, hi);
      drawFurGrainNow(
        [
          [3.2, -5.6, 8.2, -2.6, -0.6, -0.4],
          [3.2, 5.6, 8.2, -2.6, 0.6, -0.4],
          [-2.8, -6.6, 8.0, -2.8, -0.6, -0.4],
          [-2.8, 6.6, 8.0, -2.8, 0.6, -0.4],
        ],
        darkFur,
        hi
      );
      projEll(6.4, 0, 8.4, 3.1, 5.4, 3.8, team.flag, team.trimDark, team.flagHi);
    });

    // Stout whiskered porcupine head, small rounded ears & buck-tooth snout
    push(depthOf(10.8, 0, 8.8 + bodyTilt * 0.4, 0.65), () => {
      projEll(9.6, 0, 8.8 + bodyTilt * 0.4, 5.4, 5.2, 4.6, fur, darkFur, hi);
      projEll(13.6, 0, 8.0 + bodyTilt * 0.4, 3.1, 2.7, 2.5, snoutCol, shade, '#fef3c7');
      for (const side of [-1, 1] as const) {
        drawFurTuftNow(7.6, side * 4.6, 8.4, -1.8, side * 1.6, 0.2, 1.15, fur, darkFur, hi);
        const [ex, ey] = proj(7.8, side * 3.8, 12.2);
        p.ellipse(ex, ey, 1.9, 1.9, fur, darkFur, hi);
        p.set(ex, ey, '#3b1908');
        const [eyeX, eyeY] = proj(12.2, side * 2.8, 9.8);
        p.ellipse(eyeX, eyeY, 1.4, 1.25, '#09090b');
        p.set(eyeX - 0.3, eyeY - 0.3, '#ffffff');
        const [wx, wy] = proj(14.8, side * 2.2, 7.6);
        p.line(wx, wy, wx - cos * 1.8 - sin * side * 3.2, wy + 1.2, '#44403c');
      }
      const [nx, ny] = proj(16.2, 0, 8.6 + bodyTilt * 0.4);
      p.ellipse(nx, ny, 1.5, 1.2, '#291509', '#09090b', '#78716c');
    });

    // 14 DISTINCT INDIVIDUAL QUILLS arranged across back, shoulders, flanks, and rump (rendered up to spikeCount!)
    // Ordered front-to-back & outer-to-inner alternating so all 14 are clearly countable and vanish 1-by-1 cleanly!
    const allQuills: ReadonlyArray<{
      bf: number;
      bs: number;
      bu: number;
      tf: number;
      ts: number;
      tu: number;
    }> = [
      // Quills 1-2: Front crown/shoulder crest pair
      { bf: 4.8, bs: -2.2, bu: 12.6, tf: -2.6, ts: -5.2, tu: 22.8 },
      { bf: 4.8, bs: 2.2, bu: 12.6, tf: -2.6, ts: 5.2, tu: 22.8 },
      // Quills 3-4: Mid-upper spine crest pair
      { bf: 0.4, bs: -2.6, bu: 13.6, tf: -8.6, ts: -5.8, tu: 24.4 },
      { bf: 0.4, bs: 2.6, bu: 13.6, tf: -8.6, ts: 5.8, tu: 24.4 },
      // Quills 5-6: Side shoulder flare pair
      { bf: 2.8, bs: -6.2, bu: 10.2, tf: -6.0, ts: -12.8, tu: 17.6 },
      { bf: 2.8, bs: 6.2, bu: 10.2, tf: -6.0, ts: 12.8, tu: 17.6 },
      // Quills 7-8: Rear spine high crest pair
      { bf: -4.2, bs: -2.5, bu: 13.4, tf: -14.8, ts: -5.2, tu: 22.8 },
      { bf: -4.2, bs: 2.5, bu: 13.4, tf: -14.8, ts: 5.2, tu: 22.8 },
      // Quills 9-10: Mid flank broadside fan pair
      { bf: -2.8, bs: -6.8, bu: 9.8, tf: -12.6, ts: -14.2, tu: 16.4 },
      { bf: -2.8, bs: 6.8, bu: 9.8, tf: -12.6, ts: 14.2, tu: 16.4 },
      // Quills 11-12: Hind hip defensive fan pair
      { bf: -8.2, bs: -5.6, bu: 9.6, tf: -18.8, ts: -11.4, tu: 14.2 },
      { bf: -8.2, bs: 5.6, bu: 9.6, tf: -18.8, ts: 11.4, tu: 14.2 },
      // Quills 13-16: Tail/crown centerpiece & upper rear crest quills
      { bf: 2.4, bs: 0, bu: 14.2, tf: -6.2, ts: 0, tu: 26.2 },
      { bf: -9.8, bs: 0, bu: 11.4, tf: -21.8, ts: 0, tu: 16.8 },
      { bf: -5.8, bs: -4.4, bu: 12.2, tf: -16.8, ts: -9.6, tu: 19.6 },
      { bf: -5.8, bs: 4.4, bu: 12.2, tf: -16.8, ts: 9.6, tu: 19.6 },
    ];

    for (let qi = 0; qi < spikeCount; qi++) {
      const q = allQuills[qi];
      push(depthOf((q.bf + q.tf) * 0.5, (q.bs + q.ts) * 0.5, (q.bu + q.tu) * 0.5, 0.35 + qi * 0.01), () => {
        const [bx, by] = proj(q.bf, q.bs, q.bu);
        const [tx, ty] = proj(q.tf, q.ts, q.tu);
        const m1x = bx + (tx - bx) * 0.34;
        const m1y = by + (ty - by) * 0.34;
        const m2x = bx + (tx - bx) * 0.68;
        const m2y = by + (ty - by) * 0.68;
        const m3x = bx + (tx - bx) * 0.86;
        const m3y = by + (ty - by) * 0.86;
        p.thickLine(bx, by, m1x, m1y, '#451a03');
        p.thickLine(m1x, m1y, m2x, m2y, '#fef3c7');
        p.thickLine(m2x, m2y, m3x, m3y, '#18181b');
        p.line(m3x, m3y, tx, ty, '#ffffff');
      });
    }
  } else {
    return null;
  }

  cmds.sort((a, b) => a.depth - b.depth);
  for (const c of cmds) c.draw();

  p.applyOutline(outlineCol);
  return { canvas: p.bake(), w: p.w * 0.5, h: p.h * 0.5 };
}

function buildUnitSprite(
  defId: string,
  owner: PlayerSlot,
  frame: number,
  dir: SpriteDir = 'E',
  pose = 'idle',
  upgMask = 0
): SpriteCacheEntry {
  const team = getTeamPalette(owner);

  if (defId.startsWith('i_')) {
    const insect = buildInsectUnitSprite(defId, team, frame, dir, pose, upgMask);
    if (insect) return insect;
  }

  if (defId.startsWith('r_')) {
    const reptile = buildReptileUnitSprite(defId, team, frame, dir, pose, upgMask);
    if (reptile) return reptile;
  }

  if (defId.startsWith('m_')) {
    const mammal = buildMammalUnitSprite(defId, team, frame, dir, pose, upgMask);
    if (mammal) return mammal;
  }

  return renderUnitMatrix(['..TT..'], {}, team, frame, false, '#181410');
}

function drawPixelCrown(p: PixBuf, cx: number, topY: number) {
  p.rect(cx - 7, topY + 4, 15, 4, '#eab308', '#ca8a04');
  p.rect(cx - 7, topY + 1, 3, 3, '#fde047');
  p.rect(cx - 2, topY, 5, 4, '#fde047');
  p.rect(cx + 5, topY + 1, 3, 3, '#fde047');
  p.set(cx - 6, topY + 1, '#fef9c3');
  p.set(cx, topY, '#fef9c3');
  p.set(cx + 6, topY + 1, '#fef9c3');
  p.set(cx, topY + 4, '#ef4444');
  p.set(cx, topY + 5, '#b91c1c');
  p.set(cx - 4, topY + 5, '#fef08a');
  p.set(cx + 4, topY + 5, '#fef08a');
  p.line(cx - 8, topY + 8, cx + 8, topY + 8, '#1c1917');
}

function drawPlotFlag(p: PixBuf, fx: number, fy: number, team: TeamPalette) {
  p.line(fx, fy, fx, fy + 13, '#1e293b');
  p.line(fx + 1, fy, fx + 1, fy + 13, '#475569');
  p.rect(fx + 2, fy + 1, 7, 5, team.flag);
  p.rect(fx + 2, fy + 1, 4, 2, team.flagHi);
  p.rect(fx + 9, fy + 2, 2, 3, team.flag);
  p.line(fx + 2, fy + 6, fx + 8, fy + 6, team.trimDark);
}

function drawStonePedestal(p: PixBuf, x: number, y: number) {
  p.rect(x - 4, y + 2, 9, 4, '#57534e', '#44403c');
  p.rect(x - 3, y - 3, 7, 5, '#78716c', '#57534e');
  p.rect(x - 4, y - 4, 9, 2, '#d6d3d1');
  p.set(x - 1, y - 5, '#fbbf24');
  p.set(x, y - 6, '#fef08a');
  p.set(x + 1, y - 5, '#f59e0b');
}

function drawMiniFlag(p: PixBuf, fx: number, fy: number, team: TeamPalette) {
  p.line(fx, fy, fx, fy + 8, '#1e293b');
  p.rect(fx + 1, fy, 5, 4, team.flag);
  p.rect(fx + 1, fy, 3, 2, team.flagHi);
  p.line(fx + 1, fy + 4, fx + 5, fy + 4, team.trimDark);
}

function drawTorch(p: PixBuf, x: number, y: number) {
  p.rect(x - 1, y, 2, 7, '#57534e', '#292524');
  p.rect(x - 2, y - 1, 4, 2, '#78716c');
  p.set(x - 1, y - 2, '#f97316');
  p.set(x + 1, y - 2, '#f97316');
  p.set(x, y - 2, '#fde047');
  p.set(x, y - 3, '#fef9c3');
}

function drawGroundBanner(p: PixBuf, fx: number, fy: number, team: TeamPalette) {
  p.line(fx, fy, fx, fy + 11, '#292524');
  p.line(fx + 1, fy, fx + 1, fy + 11, '#78716c');
  p.set(fx, fy - 1, '#fde047');
  p.rect(fx + 2, fy + 1, 6, 4, team.flag);
  p.rect(fx + 2, fy + 1, 4, 2, team.flagHi);
  p.rect(fx + 8, fy + 2, 2, 2, team.flag);
  p.line(fx + 2, fy + 5, fx + 7, fy + 5, team.trimDark);
}

function buildMammalBuildingSprite(
  defId: string,
  team: TeamPalette,
  pose: string
): SpriteCacheEntry | null {
  const mkCanvas = (size: number): [HTMLCanvasElement, CanvasRenderingContext2D] => {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext('2d')!;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    return [canvas, g];
  };

  const drawPoly = (
    g: CanvasRenderingContext2D,
    pts: [number, number][],
    fill: string | CanvasGradient,
    stroke?: string,
    lw = 2
  ) => {
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
    if (stroke) {
      g.strokeStyle = stroke;
      g.lineWidth = lw;
      g.lineJoin = 'round';
      g.stroke();
    }
  };

  const drawBeam = (
    g: CanvasRenderingContext2D,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    w: number,
    col: string,
    hi: string,
    outline = '#1c1008'
  ) => {
    g.lineCap = 'round';
    g.strokeStyle = outline;
    g.lineWidth = w + 2.4;
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.stroke();
    g.strokeStyle = col;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.stroke();
    g.strokeStyle = hi;
    g.lineWidth = Math.max(1.1, w * 0.28);
    g.beginPath();
    g.moveTo(x1 - 0.7, y1 - 0.7);
    g.lineTo(x2 - 0.7, y2 - 0.7);
    g.stroke();
  };

  const drawBanner = (
    g: CanvasRenderingContext2D,
    px: number,
    py: number,
    poleH: number,
    bw: number,
    bh: number
  ) => {
    g.lineCap = 'round';
    g.strokeStyle = '#18181b';
    g.lineWidth = 3.2;
    g.beginPath();
    g.moveTo(px, py);
    g.lineTo(px, py - poleH);
    g.stroke();
    g.strokeStyle = '#92400e';
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(px, py);
    g.lineTo(px, py - poleH);
    g.stroke();
    // Brass finial orb
    g.fillStyle = '#facc15';
    g.strokeStyle = '#78350f';
    g.lineWidth = 1;
    g.beginPath();
    g.arc(px, py - poleH - 1.5, 2.2, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    // Pennant cloth
    const topY = py - poleH + 2;
    drawPoly(
      g,
      [
        [px + 1, topY],
        [px + bw, topY + bh * 0.25],
        [px + bw * 0.76, topY + bh * 0.55],
        [px + bw, topY + bh * 0.85],
        [px + 1, topY + bh],
      ],
      team.flag,
      team.trimDark,
      1.5
    );
    g.fillStyle = team.flagHi;
    g.beginPath();
    g.moveTo(px + 2, topY + 1.5);
    g.lineTo(px + bw * 0.7, topY + bh * 0.26);
    g.lineTo(px + 2, topY + bh * 0.45);
    g.closePath();
    g.fill();
  };

  const drawTorchCanvas = (g: CanvasRenderingContext2D, tx: number, ty: number, scale = 1) => {
    g.save();
    g.translate(tx, ty);
    g.scale(scale, scale);
    g.fillStyle = '#451a03';
    g.strokeStyle = '#1c1008';
    g.lineWidth = 1.4;
    g.fillRect(-2, 0, 4, 10);
    g.strokeRect(-2, 0, 4, 10);
    g.fillStyle = '#57534e';
    g.fillRect(-3.2, -2, 6.4, 3);
    // Flame aura
    const fg = g.createRadialGradient(0, -6, 1, 0, -6, 10);
    fg.addColorStop(0, 'rgba(254, 240, 138, 0.75)');
    fg.addColorStop(0.6, 'rgba(249, 115, 22, 0.3)');
    fg.addColorStop(1, 'rgba(249, 115, 22, 0)');
    g.fillStyle = fg;
    g.beginPath();
    g.arc(0, -6, 10, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#f97316';
    g.beginPath();
    g.moveTo(-3.5, -2);
    g.quadraticCurveTo(-4, -8, 0, -11);
    g.quadraticCurveTo(4, -8, 3.5, -2);
    g.closePath();
    g.fill();
    g.fillStyle = '#fef08a';
    g.beginPath();
    g.moveTo(-1.8, -2);
    g.quadraticCurveTo(-2, -6.5, 0, -8.5);
    g.quadraticCurveTo(2, -6.5, 1.8, -2);
    g.closePath();
    g.fill();
    g.restore();
  };

  if (defId === 'm_hq') {
    // 3x3 Great Burrow (160x160): grand sod-roofed oak lodge built into a mossy burrow mound,
    // arched oak doorway framed by massive carved ivory Mammoth tusks, warm glowing windows, smoking chimney & crown
    const [canvas, g] = mkCanvas(160);

    // Contact shadow
    g.fillStyle = 'rgba(12, 16, 8, 0.38)';
    g.beginPath();
    g.ellipse(80, 128, 68, 22, 0, 0, Math.PI * 2);
    g.fill();

    // Earth & mossy hill foundation
    drawPoly(
      g,
      [
        [12, 114],
        [20, 82],
        [44, 62],
        [116, 62],
        [140, 82],
        [148, 114],
        [126, 132],
        [34, 132],
      ],
      '#5c381c',
      '#241409',
      2.6
    );
    // Cobblestone terrace apron & lower stone retaining wall
    drawPoly(
      g,
      [
        [22, 118],
        [30, 94],
        [130, 94],
        [138, 118],
        [118, 131],
        [42, 131],
      ],
      '#78716c',
      '#292524',
      2.0
    );
    for (let sx = 32; sx <= 122; sx += 15) {
      g.strokeStyle = '#44403c';
      g.lineWidth = 1.3;
      g.strokeRect(sx, 102 + ((sx % 30) === 0 ? 4 : 0), 12, 8);
    }

    // Timber lodge front facade
    drawPoly(
      g,
      [
        [32, 110],
        [35, 68],
        [125, 68],
        [128, 110],
        [104, 121],
        [56, 121],
      ],
      '#7c4a21',
      '#291509',
      2.4
    );
    // Horizontal timber plank joints
    g.strokeStyle = '#451a03';
    g.lineWidth = 1.4;
    for (const py of [78, 88, 98, 108]) {
      g.beginPath();
      g.moveTo(35, py);
      g.lineTo(125, py);
      g.stroke();
    }

    // Smoking fieldstone chimney rising on right flank
    drawPoly(g, [[106, 68], [108, 22], [122, 22], [124, 68]], '#78716c', '#292524', 2.2);
    g.fillStyle = '#a8a29e';
    g.fillRect(105, 19, 20, 5);
    g.strokeStyle = '#292524';
    g.lineWidth = 1.6;
    g.strokeRect(105, 19, 20, 5);
    // Soft rising hearth smoke puffs
    for (const [smx, smy, smr, sma] of [
      [115, 14, 5.5, 0.68],
      [119, 8, 7.2, 0.52],
      [125, 4, 8.5, 0.34],
    ] as const) {
      g.fillStyle = `rgba(226, 232, 240, ${sma})`;
      g.beginPath();
      g.ellipse(smx, smy, smr, smr * 0.68, -0.2, 0, Math.PI * 2);
      g.fill();
    }

    // Lush overarching sod-grass & wildflower lodge roof
    drawPoly(
      g,
      [
        [18, 78],
        [28, 46],
        [80, 32],
        [132, 46],
        [142, 78],
        [114, 71],
        [80, 68],
        [46, 71],
      ],
      '#365314',
      '#1a2e05',
      2.6
    );
    drawPoly(
      g,
      [
        [24, 71],
        [34, 48],
        [80, 35],
        [126, 48],
        [136, 71],
        [108, 65],
        [80, 62],
        [52, 65],
      ],
      '#4d7c0f'
    );
    drawPoly(
      g,
      [
        [36, 61],
        [48, 46],
        [80, 37],
        [112, 46],
        [120, 58],
        [80, 53],
      ],
      '#65a30d'
    );
    // Grass overhang tufts & tiny yellow wildflowers on roof
    g.fillStyle = '#84cc16';
    for (const [gx, gy] of [
      [34, 67],
      [54, 63],
      [76, 60],
      [102, 62],
      [124, 66],
      [62, 47],
      [94, 49],
    ] as const) {
      g.beginPath();
      g.ellipse(gx, gy, 5.5, 2.6, 0, 0, Math.PI * 2);
      g.fill();
    }
    for (const [fx, fy, fc] of [
      [48, 52, '#fef08a'],
      [71, 45, '#fde047'],
      [104, 52, '#f9a8d4'],
      [115, 61, '#fef08a'],
    ] as const) {
      g.fillStyle = fc;
      g.beginPath();
      g.arc(fx, fy, 1.8, 0, Math.PI * 2);
      g.fill();
    }

    // Heavy oak gable beams & corner pillars
    drawBeam(g, 26, 76, 80, 38, 6.5, '#78350f', '#b45309');
    drawBeam(g, 134, 76, 80, 38, 6.5, '#78350f', '#b45309');
    drawBeam(g, 37, 74, 37, 114, 7, '#6b3a17', '#a16207');
    drawBeam(g, 123, 74, 123, 114, 7, '#6b3a17', '#a16207');

    // Warm glowing mullioned oak windows with shutters
    for (const wx of [44, 102]) {
      g.fillStyle = '#451a03';
      g.fillRect(wx - 2, 79, 18, 15);
      const wg = g.createRadialGradient(wx + 7, 86, 1, wx + 7, 86, 10);
      wg.addColorStop(0, '#fef9c3');
      wg.addColorStop(0.65, '#facc15');
      wg.addColorStop(1, '#d97706');
      g.fillStyle = wg;
      g.fillRect(wx, 81, 14, 11);
      g.strokeStyle = '#291509';
      g.lineWidth = 1.6;
      g.strokeRect(wx, 81, 14, 11);
      g.beginPath();
      g.moveTo(wx + 7, 81);
      g.lineTo(wx + 7, 92);
      g.moveTo(wx, 86.5);
      g.lineTo(wx + 14, 86.5);
      g.stroke();
    }

    // Grand recessed stone & timber arched double doorway
    g.fillStyle = '#44403c';
    g.strokeStyle = '#1c1917';
    g.lineWidth = 2.4;
    g.beginPath();
    g.arc(80, 102, 18, Math.PI, 0);
    g.lineTo(98, 125);
    g.lineTo(62, 125);
    g.closePath();
    g.fill();
    g.stroke();
    // Double oak doors with brass hinge straps & warm threshold glow
    g.fillStyle = '#5c2d0c';
    g.beginPath();
    g.arc(80, 103, 14, Math.PI, 0);
    g.lineTo(94, 124);
    g.lineTo(66, 124);
    g.closePath();
    g.fill();
    g.strokeStyle = '#291509';
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(80, 89);
    g.lineTo(80, 124);
    g.stroke();
    g.fillStyle = '#facc15';
    g.fillRect(76, 109, 2.2, 3.2);
    g.fillRect(82, 109, 2.2, 3.2);

    // Massive curved carved ivory Mammoth tusks framing the Great Burrow entrance!
    for (const dir of [-1, 1] as const) {
      g.beginPath();
      g.moveTo(80 + dir * 18, 121);
      g.quadraticCurveTo(80 + dir * 40, 114, 80 + dir * 46, 86);
      g.quadraticCurveTo(80 + dir * 35, 107, 80 + dir * 18, 113);
      g.closePath();
      g.fillStyle = '#fef9c3';
      g.fill();
      g.strokeStyle = '#78350f';
      g.lineWidth = 1.8;
      g.stroke();
      // Ivory highlight streak
      g.strokeStyle = '#ffffff';
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(80 + dir * 21, 117);
      g.quadraticCurveTo(80 + dir * 36, 110, 80 + dir * 43, 91);
      g.stroke();
    }

    // Twin flickering torches, team heraldic banner & golden royal crown crest
    drawTorchCanvas(g, 52, 107, 1.05);
    drawTorchCanvas(g, 108, 107, 1.05);
    drawBanner(g, 127, 84, 34, 18, 13);

    // Royal golden crown above main gable peak
    g.save();
    g.translate(80, 24);
    drawPoly(
      g,
      [
        [-11, 7],
        [-12, -4],
        [-5, 2],
        [0, -7],
        [5, 2],
        [12, -4],
        [11, 7],
      ],
      '#facc15',
      '#451a03',
      1.8
    );
    g.fillStyle = '#ef4444';
    g.beginPath();
    g.arc(0, 3, 2, 0, Math.PI * 2);
    g.fill();
    g.restore();

    return { canvas, w: 160, h: 160 };
  }

  if (defId === 'm_supply') {
    // 2x2 Warren (128x128): lush terraced grassy meadow burrow mound with 3 timber-shored arched tunnels,
    // woven grain sacks, tied hay bale, spilled red berries & team awning banner
    const [canvas, g] = mkCanvas(128);

    g.fillStyle = 'rgba(10, 16, 6, 0.36)';
    g.beginPath();
    g.ellipse(64, 100, 55, 19, 0, 0, Math.PI * 2);
    g.fill();

    // Earthen burrow base mound
    drawPoly(
      g,
      [
        [12, 92],
        [18, 66],
        [38, 46],
        [90, 46],
        [110, 66],
        [116, 92],
        [94, 107],
        [34, 107],
      ],
      '#6b3e1b',
      '#241409',
      2.4
    );
    // Lush grassy meadow cap draping over upper hill
    drawPoly(
      g,
      [
        [16, 75],
        [24, 52],
        [48, 38],
        [80, 38],
        [104, 52],
        [112, 75],
        [92, 68],
        [64, 71],
        [36, 68],
      ],
      '#3f6212',
      '#1a2e05',
      2.0
    );
    g.fillStyle = '#65a30d';
    g.beginPath();
    g.ellipse(64, 54, 38, 16, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#84cc16';
    g.beginPath();
    g.ellipse(60, 49, 26, 9, -0.06, 0, Math.PI * 2);
    g.fill();

    // Stepping flagstones & grass tufts
    for (const [fx, fy, frx, fry] of [
      [64, 103, 9, 3.6],
      [48, 99, 7, 2.8],
      [81, 99, 7, 2.8],
    ] as const) {
      g.fillStyle = '#78716c';
      g.strokeStyle = '#292524';
      g.lineWidth = 1.3;
      g.beginPath();
      g.ellipse(fx, fy, frx, fry, 0, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }

    // Helper for cozy arched timber burrow entrance
    const drawTunnel = (tx: number, ty: number, rw: number, rh: number, glowing: boolean) => {
      g.fillStyle = '#78350f';
      g.strokeStyle = '#291509';
      g.lineWidth = 2;
      g.beginPath();
      g.arc(tx, ty, rw + 3, Math.PI, 0);
      g.lineTo(tx + rw + 3, ty + rh);
      g.lineTo(tx - rw - 3, ty + rh);
      g.closePath();
      g.fill();
      g.stroke();
      g.fillStyle = '#18181b';
      g.beginPath();
      g.arc(tx, ty + 1, rw - 1, Math.PI, 0);
      g.lineTo(tx + rw - 1, ty + rh);
      g.lineTo(tx - rw + 1, ty + rh);
      g.closePath();
      g.fill();
      if (glowing) {
        const lg = g.createRadialGradient(tx, ty + rh * 0.4, 1, tx, ty + rh * 0.4, rw);
        lg.addColorStop(0, 'rgba(251, 191, 36, 0.65)');
        lg.addColorStop(1, 'rgba(251, 191, 36, 0)');
        g.fillStyle = lg;
        g.beginPath();
        g.arc(tx, ty + rh * 0.4, rw, 0, Math.PI * 2);
        g.fill();
      }
    };

    drawTunnel(35, 82, 8.5, 9, false);
    drawTunnel(93, 82, 8.5, 9, false);
    drawTunnel(64, 79, 13.5, 16, true);

    // Team-colored fabric awning canopy above the central burrow arch
    drawPoly(
      g,
      [
        [48, 72],
        [53, 62],
        [75, 62],
        [80, 72],
      ],
      team.flag,
      team.trimDark,
      1.6
    );
    g.fillStyle = team.flagHi;
    g.fillRect(54, 64, 19, 3);

    // Golden tied hay bale on left + spilled berry basket & carrots on right
    g.fillStyle = '#ca8a04';
    g.strokeStyle = '#451a03';
    g.lineWidth = 1.6;
    g.beginPath();
    g.roundRect(22, 91, 16, 10, 2);
    g.fill();
    g.stroke();
    g.strokeStyle = '#fef08a';
    g.lineWidth = 1.2;
    g.beginPath();
    g.moveTo(24, 94);
    g.lineTo(36, 94);
    g.moveTo(24, 98);
    g.lineTo(36, 98);
    g.stroke();
    g.strokeStyle = '#78350f';
    g.beginPath();
    g.moveTo(27, 91);
    g.lineTo(27, 101);
    g.moveTo(33, 91);
    g.lineTo(33, 101);
    g.stroke();

    // Wooden supply crate overflowing with crimson berries & leafy greens
    g.fillStyle = '#92400e';
    g.strokeStyle = '#291509';
    g.lineWidth = 1.6;
    g.fillRect(88, 91, 16, 10);
    g.strokeRect(88, 91, 16, 10);
    for (const [bx, by, bc] of [
      [91, 90, '#ef4444'],
      [95, 89, '#dc2626'],
      [99, 90, '#ef4444'],
      [93, 87, '#22c55e'],
      [101, 98, '#fb923c'],
    ] as const) {
      g.fillStyle = bc;
      g.beginPath();
      g.arc(bx, by, 2.3, 0, Math.PI * 2);
      g.fill();
    }

    drawBanner(g, 97, 56, 26, 14, 10);
    return { canvas, w: 128, h: 128 };
  }

  if (defId === 'm_barracks') {
    // 2x2 Wolf Den (128x128): grim jagged dark slate-granite crag cave (no moss on top!),
    // dead gnarled roots gripping spires, stalactite cave-mouth fangs, smoldering crimson-amber hearth,
    // eerie shadow glints inside, spiked timber barricades, skull & scattered bones
    const [canvas, g] = mkCanvas(128);

    g.fillStyle = 'rgba(6, 6, 10, 0.44)';
    g.beginPath();
    g.ellipse(64, 103, 56, 18, 0, 0, Math.PI * 2);
    g.fill();

    // Jagged craggy dark slate cliff massif with sharp rocky spires (zero moss!)
    drawPoly(
      g,
      [
        [9, 96],
        [13, 66],
        [23, 46],
        [34, 24],
        [46, 37],
        [63, 18],
        [78, 35],
        [94, 23],
        [106, 48],
        [116, 68],
        [119, 96],
        [96, 108],
        [32, 108],
      ],
      '#3f3f46',
      '#09090b',
      2.6
    );
    // Sharp chiseled dark-granite crag facets & crevices
    drawPoly(g, [[15, 86], [20, 56], [35, 31], [48, 49], [36, 77]], '#52525b', '#18181b', 1.6);
    drawPoly(g, [[79, 49], [93, 30], [107, 56], [113, 86], [90, 77]], '#27272a', '#09090b', 1.6);
    drawPoly(g, [[43, 46], [63, 24], [83, 44], [65, 55]], '#52525b', '#18181b', 1.5);
    drawPoly(g, [[53, 38], [63, 27], [73, 39], [63, 46]], '#71717a');

    // Gnarled dead blackened thorn roots clutching the upper rocky ridge (no green moss!)
    g.strokeStyle = '#291509';
    g.lineWidth = 3.0;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(28, 52);
    g.quadraticCurveTo(38, 39, 51, 45);
    g.moveTo(98, 52);
    g.quadraticCurveTo(88, 38, 76, 46);
    g.stroke();

    // Deep pitch-black jagged cavern mouth
    drawPoly(
      g,
      [
        [34, 103],
        [33, 74],
        [44, 57],
        [64, 51],
        [84, 57],
        [95, 74],
        [94, 103],
      ],
      '#050507',
      '#18181b',
      2.4
    );

    // Jagged natural stone stalactite rock teeth hanging from upper cave arch
    for (const [sx, sh] of [
      [46, 9],
      [55, 12],
      [64, 8],
      [73, 12],
      [82, 9],
    ] as const) {
      drawPoly(g, [[sx - 4, 56], [sx + 4, 56], [sx, 56 + sh]], '#52525b', '#09090b', 1.3);
    }

    // Smoldering deep crimson-orange fire pit inside the dark cavern + sinister shadow glints
    const caveGlow = g.createRadialGradient(64, 91, 2, 64, 89, 25);
    caveGlow.addColorStop(0, 'rgba(249, 115, 22, 0.72)');
    caveGlow.addColorStop(0.45, 'rgba(185, 28, 28, 0.36)');
    caveGlow.addColorStop(1, 'rgba(127, 29, 29, 0)');
    g.fillStyle = caveGlow;
    g.beginPath();
    g.arc(64, 89, 25, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#dc2626';
    g.beginPath();
    g.moveTo(57, 97);
    g.quadraticCurveTo(61, 84, 64, 80);
    g.quadraticCurveTo(68, 84, 71, 97);
    g.closePath();
    g.fill();
    g.fillStyle = '#fb923c';
    g.beginPath();
    g.moveTo(60, 97);
    g.quadraticCurveTo(63, 88, 64, 86);
    g.quadraticCurveTo(66, 88, 68, 97);
    g.closePath();
    g.fill();

    // Subtle menacing red glints lurking deep inside cave shadow
    for (const ex of [51, 56, 72, 77]) {
      g.fillStyle = '#ef4444';
      g.fillRect(ex, 73, 2, 1.5);
    }

    // Dark charred timber shoring + sharpened outward barricade stakes flanking cave
    drawBeam(g, 35, 103, 40, 60, 5.2, '#451a03', '#78350f');
    drawBeam(g, 93, 103, 88, 60, 5.2, '#451a03', '#78350f');
    drawBeam(g, 36, 60, 92, 60, 5.6, '#451a03', '#78350f');
    for (const [bx0, by0, bx1, by1] of [
      [28, 102, 16, 84],
      [33, 104, 24, 88],
      [100, 102, 112, 84],
      [95, 104, 104, 88],
    ] as const) {
      g.strokeStyle = '#1c1008';
      g.lineWidth = 4.2;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(bx0, by0);
      g.lineTo(bx1, by1);
      g.stroke();
      g.strokeStyle = '#78350f';
      g.lineWidth = 2.4;
      g.beginPath();
      g.moveTo(bx0, by0);
      g.lineTo(bx1, by1);
      g.stroke();
    }

    // Animal skull trophy & scattered bones outside cave threshold
    g.fillStyle = '#e7e5e4';
    g.strokeStyle = '#1c1917';
    g.lineWidth = 1.4;
    g.beginPath();
    g.ellipse(44, 103, 4.8, 3.8, -0.2, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.fillStyle = '#18181b';
    g.fillRect(41.5, 102, 1.6, 1.6);
    g.fillRect(45, 101.5, 1.6, 1.6);
    g.strokeStyle = '#f1f5f9';
    g.lineWidth = 2.3;
    g.beginPath();
    g.moveTo(76, 103);
    g.lineTo(89, 106);
    g.moveTo(80, 107);
    g.lineTo(90, 101);
    g.stroke();

    drawTorchCanvas(g, 29, 82, 0.98);
    drawTorchCanvas(g, 99, 82, 0.98);
    drawBanner(g, 104, 56, 26, 14, 9);

    return { canvas, w: 128, h: 128 };
  }

  if (defId === 'm_turret') {
    // 1x1 Log Roller (96x96): cobbled stone firing berm, heavy angled timber A-frame chute,
    // iron brackets, braided release rope & stacked iron-banded oak logs ('firing' releases front log!)
    const [canvas, g] = mkCanvas(96);

    g.fillStyle = 'rgba(12, 16, 8, 0.36)';
    g.beginPath();
    g.ellipse(48, 77, 36, 12, 0, 0, Math.PI * 2);
    g.fill();

    // Packed earth & cobbled stone firing platform
    drawPoly(
      g,
      [
        [12, 72],
        [18, 56],
        [34, 49],
        [62, 49],
        [78, 56],
        [84, 72],
        [66, 81],
        [30, 81],
      ],
      '#57534e',
      '#1c1917',
      2.2
    );
    drawPoly(g, [[18, 66], [24, 54], [72, 54], [78, 66], [62, 74], [34, 74]], '#78716c');

    // Heavy sloped oak timber ramp legs & side rails
    drawBeam(g, 25, 68, 25, 22, 6.5, '#6b3e1b', '#a16207');
    drawBeam(g, 71, 68, 71, 22, 6.5, '#6b3e1b', '#a16207');
    drawBeam(g, 20, 72, 26, 26, 5.5, '#78350f', '#b45309');
    drawBeam(g, 76, 72, 70, 26, 5.5, '#78350f', '#b45309');

    // Team-colored cross-shield plate & iron brackets
    drawPoly(g, [[24, 41], [72, 41], [72, 50], [24, 50]], team.flag, team.trimDark, 1.8);
    g.fillStyle = team.flagHi;
    g.fillRect(26, 42.5, 44, 2.5);

    const drawStackedLog = (ly: number, r: number) => {
      // Shaded oak log cylinder
      const lg = g.createLinearGradient(0, ly - r, 0, ly + r);
      lg.addColorStop(0, '#b45309');
      lg.addColorStop(0.45, '#78350f');
      lg.addColorStop(1, '#451a03');
      g.fillStyle = lg;
      g.strokeStyle = '#1c1008';
      g.lineWidth = 1.8;
      g.beginPath();
      g.roundRect(24, ly - r, 48, r * 2, r);
      g.fill();
      g.stroke();

      // Bark grain ridges
      g.strokeStyle = '#d97706';
      g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(31, ly - r * 0.42);
      g.lineTo(64, ly - r * 0.42);
      g.stroke();

      // Twin riveted dark iron hoops
      for (const hx of [34, 58]) {
        g.fillStyle = '#475569';
        g.strokeStyle = '#0f172a';
        g.lineWidth = 1.1;
        g.fillRect(hx, ly - r, 4.5, r * 2);
        g.strokeRect(hx, ly - r, 4.5, r * 2);
        g.fillStyle = '#cbd5e1';
        g.fillRect(hx + 1.2, ly - 1.5, 2, 2);
      }

      // Pale cream cut-timber end rings on left & right ends
      for (const ex of [25.5, 70.5]) {
        g.fillStyle = '#fef3c7';
        g.strokeStyle = '#451a03';
        g.lineWidth = 1.3;
        g.beginPath();
        g.ellipse(ex, ly, 3.2, r - 0.6, 0, 0, Math.PI * 2);
        g.fill();
        g.stroke();
        g.fillStyle = '#d97706';
        g.beginPath();
        g.arc(ex, ly, 1.1, 0, Math.PI * 2);
        g.fill();
      }
    };

    // Reserve top & mid logs always visible on the inclined rack
    drawStackedLog(26, 6.2);
    drawStackedLog(43, 6.6);
    if (pose !== 'firing') {
      // Loaded front log resting against the iron latch gate
      drawStackedLog(61, 7.0);
    }

    // Front iron latch lever (kicks open in 'firing' pose!)
    const leverAng = pose === 'firing' ? 0.65 : -0.15;
    g.save();
    g.translate(74, 58);
    g.rotate(leverAng);
    drawBeam(g, 0, 0, 7, -14, 3.2, '#475569', '#94a3b8', '#0f172a');
    g.fillStyle = '#ef4444';
    g.beginPath();
    g.arc(7, -14, 2.5, 0, Math.PI * 2);
    g.fill();
    g.restore();

    return { canvas, w: 96, h: 96 };
  }

  if (defId === 'm_trebuchet') {
    // 2x2 Trebuchet Tower (128x128): heavy cobbled stone & oak siege bastion, diagonal A-frame trestles,
    // iron axle trunnions, tension winch, spare granite boulders; '_base' omits moving throwing arm & counterweight
    // so the live canvas renderer can articulate smooth 360-deg cock/whip/fire/reload motion.
    const [canvas, g] = mkCanvas(128);

    g.fillStyle = 'rgba(10, 14, 8, 0.38)';
    g.beginPath();
    g.ellipse(64, 107, 47, 15, 0, 0, Math.PI * 2);
    g.fill();

    // Heavy octagonal granite & mortar siege bastion platform
    drawPoly(
      g,
      [
        [15, 97],
        [24, 73],
        [44, 65],
        [84, 65],
        [104, 73],
        [113, 97],
        [92, 111],
        [36, 111],
      ],
      '#57534e',
      '#1c1917',
      2.3
    );
    drawPoly(
      g,
      [
        [22, 90],
        [29, 75],
        [46, 68],
        [82, 68],
        [99, 75],
        [106, 90],
        [87, 101],
        [41, 101],
      ],
      '#78716c'
    );
    // Stone masonry block lines on front wall
    g.strokeStyle = '#292524';
    g.lineWidth = 1.4;
    g.beginPath();
    g.moveTo(26, 99);
    g.lineTo(102, 99);
    g.moveTo(46, 99);
    g.lineTo(44, 110);
    g.moveTo(82, 99);
    g.lineTo(84, 110);
    g.stroke();

    // Recessed dark oak timber siege deck & iron guide trough
    drawPoly(g, [[34, 92], [38, 76], [90, 76], [94, 92], [64, 96]], '#5c3416', '#291509', 1.8);
    g.fillStyle = '#3f2310';
    g.fillRect(42, 82, 44, 7);

    // Team-colored iron-trimmed heraldic shield on front stone parapet
    drawPoly(g, [[54, 95], [74, 95], [74, 105], [64, 110], [54, 105]], team.flag, team.trimDark, 1.8);
    g.fillStyle = team.flagHi;
    g.fillRect(56, 96.5, 16, 2.5);

    // Stacked spare crag boulders in lower-right bastion corner
    const drawBoulderPileRock = (rx: number, ry: number, rr: number) => {
      g.fillStyle = '#44403c';
      g.strokeStyle = '#1c1917';
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(rx - rr, ry + rr * 0.2);
      g.lineTo(rx - rr * 0.65, ry - rr * 0.85);
      g.lineTo(rx + rr * 0.35, ry - rr);
      g.lineTo(rx + rr, ry - rr * 0.25);
      g.lineTo(rx + rr * 0.75, ry + rr * 0.85);
      g.lineTo(rx - rr * 0.35, ry + rr * 0.95);
      g.closePath();
      g.fill();
      g.stroke();
      g.fillStyle = '#a8a29e';
      g.beginPath();
      g.moveTo(rx - rr * 0.5, ry - rr * 0.65);
      g.lineTo(rx + rr * 0.25, ry - rr * 0.78);
      g.lineTo(rx + rr * 0.15, ry - rr * 0.1);
      g.lineTo(rx - rr * 0.55, ry);
      g.closePath();
      g.fill();
    };
    drawBoulderPileRock(95, 92, 6.2);
    drawBoulderPileRock(104, 95, 5.4);
    drawBoulderPileRock(99, 85, 5.0);

    // Heavy oak sill rails + rear tension winch wheel on left deck
    drawBeam(g, 31, 90, 96, 90, 6.2, '#451a03', '#78350f');
    drawBeam(g, 33, 78, 94, 78, 5.2, '#451a03', '#78350f');
    g.fillStyle = '#334155';
    g.strokeStyle = '#0f172a';
    g.lineWidth = 1.6;
    g.beginPath();
    g.arc(31, 83, 6.8, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.strokeStyle = '#94a3b8';
    g.lineWidth = 1.4;
    g.beginPath();
    g.moveTo(25, 83);
    g.lineTo(37, 83);
    g.moveTo(31, 77);
    g.lineTo(31, 89);
    g.stroke();

    // Rear & front diagonal A-frame oak trestles rising to twin iron axle trunnions at (64, 48)
    drawBeam(g, 39, 80, 63, 47, 5.6, '#451a03', '#78350f');
    drawBeam(g, 88, 80, 65, 47, 5.6, '#451a03', '#78350f');
    drawBeam(g, 35, 91, 63, 49, 6.8, '#5c3416', '#a16207');
    drawBeam(g, 92, 91, 65, 49, 6.8, '#5c3416', '#a16207');
    // Cross-collar beam below axle
    drawBeam(g, 48, 68, 80, 68, 4.6, '#5c3416', '#92400e');

    // Team pennant fluttering from rear-left trestle post
    drawBanner(g, 37, 79, 17, 13, 8);

    // Complete default/HUD/ghost pose includes cocked throwing beam, counterweight hopper & slung boulder
    if (pose !== '_base') {
      // Long oak throwing beam cocked back toward lower-left
      drawBeam(g, 24, 65, 85, 38, 6.0, '#6b3e1b', '#d97706', '#1c1008');

      // Sling rope from rear arm tip down to loaded boulder resting in deck trough
      g.strokeStyle = '#d6d3d1';
      g.lineWidth = 1.8;
      g.beginPath();
      g.moveTo(24, 65);
      g.lineTo(44, 83);
      g.stroke();
      drawBoulderPileRock(46, 83, 6.6);

      // Heavy iron-strapped counterweight hopper suspended from short upper-right arm tip
      drawBeam(g, 85, 38, 85, 46, 2.4, '#334155', '#94a3b8');
      drawPoly(g, [[76, 46], [94, 46], [96, 61], [74, 61]], '#475569', '#0f172a', 1.8);
      g.fillStyle = '#78350f';
      g.fillRect(78, 48.5, 14, 10);
      g.fillStyle = '#cbd5e1';
      g.fillRect(76, 52, 18, 2.2);
    }

    // Iron axle trunnion cap at pivot (64, 48)
    g.fillStyle = '#334155';
    g.strokeStyle = '#0f172a';
    g.lineWidth = 1.8;
    g.beginPath();
    g.arc(64, 48, 5.2, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.fillStyle = '#e2e8f0';
    g.beginPath();
    g.arc(63.2, 47.2, 1.7, 0, Math.PI * 2);
    g.fill();

    return { canvas, w: 128, h: 128 };
  }

  if (defId === 'm_wall') {
    // 1x1 Log Wall (96x96): sharpened oak palisade stakes lashed with iron hoops & rope;
    // connects cleanly along N/E/S/W arms based on pose ('wall_NESW', default 'wall_0101' for icon).
    const [canvas, g] = mkCanvas(96);
    const mask = pose.startsWith('wall_') && pose.length >= 9 ? pose.slice(5, 9) : '0101';
    const hasN = mask[0] === '1';
    const hasE = mask[1] === '1';
    const hasS = mask[2] === '1';
    const hasW = mask[3] === '1';

    const drawStake = (sx: number, sy: number, sw: number, sh: number) => {
      const lg = g.createLinearGradient(sx, sy, sx + sw, sy);
      lg.addColorStop(0, '#451a03');
      lg.addColorStop(0.32, '#92400e');
      lg.addColorStop(0.68, '#b45309');
      lg.addColorStop(1, '#451a03');
      g.fillStyle = lg;
      g.strokeStyle = '#1c1008';
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(sx, sy + sh);
      g.lineTo(sx, sy + 9);
      g.lineTo(sx + sw * 0.5, sy);
      g.lineTo(sx + sw, sy + 9);
      g.lineTo(sx + sw, sy + sh);
      g.closePath();
      g.fill();
      g.stroke();

      // Pale sharpened timber bevel at tip
      g.fillStyle = '#fde68a';
      g.beginPath();
      g.moveTo(sx + 2, sy + 9);
      g.lineTo(sx + sw * 0.5, sy + 2.2);
      g.lineTo(sx + sw - 2, sy + 9);
      g.closePath();
      g.fill();
    };

    // Ground berm shadow
    g.fillStyle = 'rgba(12, 16, 8, 0.34)';
    g.beginPath();
    g.ellipse(48, 66, hasE || hasW ? 46 : 26, hasN || hasS ? 32 : 16, 0, 0, Math.PI * 2);
    g.fill();

    // North arm (extends cleanly to y=0)
    if (hasN) {
      drawBeam(g, 48, 0, 48, 48, 28, '#5c2d0c', '#92400e', '#1c1008');
      for (const py of [8, 22, 36]) {
        drawStake(36, py - 10, 12, 22);
        drawStake(48, py - 10, 12, 22);
      }
      g.fillStyle = '#475569';
      g.fillRect(34, 14, 28, 4);
      g.fillRect(34, 30, 28, 4);
    }

    // West & East horizontal palisade arms (extend cleanly to x=0 / x=96)
    const drawHorizSegment = (x0: number, x1: number) => {
      g.fillStyle = '#451a03';
      g.fillRect(x0, 58, x1 - x0, 12);
      for (let sx = x0; sx < x1 - 4; sx += 11.5) {
        drawStake(sx, 24, 11.5, 44);
      }
      // Crossbeam + iron strap
      drawBeam(g, x0, 44, x1, 44, 7.5, '#6b3e1b', '#b45309', '#1c1008');
      drawBeam(g, x0, 58, x1, 58, 6.5, '#475569', '#94a3b8', '#0f172a');
    };
    if (hasW) drawHorizSegment(0, 48);
    if (hasE) drawHorizSegment(48, 96);

    // Center fortified post cluster (always present, anchors corners & standalone pillars)
    if (!hasW && !hasE && !hasN && !hasS) {
      for (const sx of [20, 32, 44, 56, 68]) {
        drawStake(sx - 4, 23, 12, 46);
      }
      drawBeam(g, 16, 46, 80, 46, 7.5, '#6b3e1b', '#b45309', '#1c1008');
      drawBeam(g, 18, 60, 78, 60, 6.5, '#475569', '#94a3b8', '#0f172a');
    } else {
      drawStake(35, 19, 13, 50);
      drawStake(48, 19, 13, 50);
    }

    // South arm (drawn after center so stakes layer front-to-back!)
    if (hasS) {
      drawBeam(g, 48, 48, 48, 96, 28, '#5c2d0c', '#92400e', '#1c1008');
      for (const py of [56, 72, 86]) {
        drawStake(36, py - 10, 12, 20);
        drawStake(48, py - 10, 12, 20);
      }
      g.fillStyle = '#475569';
      g.fillRect(34, 62, 28, 4);
      g.fillRect(34, 80, 28, 4);
    }

    // Team-colored timber plaque on center post
    drawPoly(g, [[41, 42], [55, 42], [55, 53], [41, 53]], team.flag, team.trimDark, 1.4);
    g.fillStyle = team.flagHi;
    g.fillRect(43, 43.5, 10, 2.5);

    return { canvas, w: 96, h: 96 };
  }

  if (defId === 'i_silk_tent') {
    // 3x3 Walkable Silk Tent fallback/icon (96x96): translucent woven silk pavilion staked into the turf
    const [canvas, g] = mkCanvas(96);
    g.save();
    // Soft ground shadow under tent canopy
    g.fillStyle = 'rgba(15, 23, 42, 0.24)';
    g.beginPath();
    g.ellipse(48, 60, 34, 18, 0, 0, Math.PI * 2);
    g.fill();

    // Timber perimeter stakes & silk guy lines
    const stakes: Array<[number, number]> = [
      [16, 56],
      [26, 70],
      [70, 70],
      [80, 56],
      [24, 42],
      [72, 42],
    ];
    for (const [sx, sy] of stakes) {
      g.strokeStyle = 'rgba(226, 232, 240, 0.72)';
      g.lineWidth = 1.3;
      g.beginPath();
      g.moveTo(48, 22);
      g.lineTo(sx, sy);
      g.stroke();
      g.fillStyle = '#78350f';
      g.fillRect(sx - 2, sy - 6, 4, 8);
    }

    // Translucent silk pavilion dome
    const domeGrad = g.createRadialGradient(46, 30, 4, 48, 48, 36);
    domeGrad.addColorStop(0, 'rgba(255, 255, 255, 0.9)');
    domeGrad.addColorStop(0.55, 'rgba(241, 245, 249, 0.66)');
    domeGrad.addColorStop(1, 'rgba(203, 213, 225, 0.44)');
    g.fillStyle = domeGrad;
    g.beginPath();
    g.moveTo(16, 56);
    g.quadraticCurveTo(22, 26, 48, 20);
    g.quadraticCurveTo(74, 26, 80, 56);
    g.quadraticCurveTo(64, 68, 48, 66);
    g.quadraticCurveTo(32, 68, 16, 56);
    g.closePath();
    g.fill();

    g.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    g.lineWidth = 1.6;
    g.stroke();

    // Radial woven silk ribs + subtle cross-thread rings
    g.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    g.lineWidth = 1.1;
    for (const tx of [24, 36, 48, 60, 72]) {
      g.beginPath();
      g.moveTo(48, 20);
      g.quadraticCurveTo((48 + tx) * 0.5, 42, tx, 61);
      g.stroke();
    }
    g.beginPath();
    g.ellipse(48, 42, 22, 8, 0, 0, Math.PI);
    g.stroke();

    // Peak silk tuft & team ribbon
    g.fillStyle = team.flag;
    g.fillRect(46, 14, 7, 4);
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(48, 20, 3.2, 0, Math.PI * 2);
    g.fill();
    g.restore();
    return { canvas, w: 96, h: 96 };
  }

  if (defId === 'm_gate') {
    // 1x1 Log Gate (96x96): adjacent same-orientation gates fuse their plank beds seamlessly and join their
    // overhead crossbars into one continuous piece!
    // Poses: 'gate_h' / 'gate_h_XY' / 'gate_h_XY_base' / 'gate_h_XY_top', and same for 'gate_v*'.
    const [canvas, g] = mkCanvas(96);
    const isVertical = pose.startsWith('gate_v');
    const isBaseOnly = pose.endsWith('_base');
    const isTopOnly = pose.endsWith('_top');
    const fuseMatch = pose.match(/^gate_[hv]_([01])([01])/);
    const hasPrev = fuseMatch ? fuseMatch[1] === '1' : false;
    const hasNext = fuseMatch ? fuseMatch[2] === '1' : false;
    const isFused = hasPrev || hasNext;

    const drawGatePillar = (px: number, py: number) => {
      const lg = g.createLinearGradient(px - 10, py, px + 10, py);
      lg.addColorStop(0, '#451a03');
      lg.addColorStop(0.35, '#92400e');
      lg.addColorStop(0.7, '#b45309');
      lg.addColorStop(1, '#451a03');
      g.fillStyle = lg;
      g.strokeStyle = '#1c1008';
      g.lineWidth = 1.8;
      g.beginPath();
      g.roundRect(px - 10, py - 24, 20, 44, 3);
      g.fill();
      g.stroke();

      g.fillStyle = '#fef3c7';
      g.strokeStyle = '#451a03';
      g.lineWidth = 1.2;
      g.beginPath();
      g.ellipse(px, py - 22, 8.8, 3.8, 0, 0, Math.PI * 2);
      g.fill();
      g.stroke();

      g.fillStyle = '#475569';
      g.fillRect(px - 10, py - 11, 20, 3.8);
      g.fillRect(px - 10, py + 10, 20, 3.8);
      drawPoly(
        g,
        [[px - 5.5, py - 4], [px + 5.5, py - 4], [px + 5.5, py + 5], [px, py + 8.5], [px - 5.5, py + 5]],
        team.flag,
        team.trimDark,
        1.2
      );
    };

    const drawFlushBeamH = (x0: number, x1: number, y: number, w: number, col: string, hiCol: string) => {
      const half = w / 2;
      g.fillStyle = '#1c1008';
      g.fillRect(x0, y - half - 1.3, x1 - x0, w + 2.6);
      g.fillStyle = col;
      g.fillRect(x0, y - half, x1 - x0, w);
      g.fillStyle = hiCol;
      g.fillRect(x0, y - half + 1.2, x1 - x0, Math.max(1.5, w * 0.25));
    };

    const drawFlushBeamV = (x: number, y0: number, y1: number, w: number, col: string, hiCol: string) => {
      const half = w / 2;
      g.fillStyle = '#1c1008';
      g.fillRect(x - half - 1.3, y0, w + 2.6, y1 - y0);
      g.fillStyle = col;
      g.fillRect(x - half, y0, w, y1 - y0);
      g.fillStyle = hiCol;
      g.fillRect(x - half + 1.2, y0, Math.max(1.5, w * 0.25), y1 - y0);
    };

    if (!isVertical) {
      // Horizontal wall line (W-E): open N-S plank road; fuse seamlessly when adjacent left (hasPrev) / right (hasNext)
      if (!isTopOnly) {
        const sh0 = hasPrev ? 0 : 20;
        const sh1 = hasNext ? 96 : 76;
        const bed0 = hasPrev ? 0 : 24;
        const bed1 = hasNext ? 96 : 72;
        const plank0 = hasPrev ? 0 : 26;
        const plank1 = hasNext ? 96 : 70;

        g.fillStyle = 'rgba(12, 16, 8, 0.22)';
        g.fillRect(sh0, 2, sh1 - sh0, 92);
        g.fillStyle = '#6b3e1b';
        g.fillRect(bed0, 4, bed1 - bed0, 88);
        for (let py = 8; py < 88; py += 11) {
          g.fillStyle = py % 22 === 8 ? '#854d0e' : '#92400e';
          g.fillRect(plank0, py, plank1 - plank0, 8);
          g.fillStyle = '#451a03';
          g.fillRect(plank0, py + 8, plank1 - plank0, 2);
        }
        // Threshold side curbs & outer wall connector stubs + end pillars ONLY on non-fused outer ends
        g.fillStyle = '#451a03';
        if (!hasPrev) {
          g.fillRect(22, 4, 3, 88);
          drawBeam(g, 0, 44, 14, 44, 8, '#6b3e1b', '#b45309', '#1c1008');
          drawBeam(g, 0, 58, 14, 58, 6.5, '#475569', '#94a3b8', '#0f172a');
          drawGatePillar(12, 54);
        }
        if (!hasNext) {
          g.fillRect(71, 4, 3, 88);
          drawBeam(g, 82, 44, 96, 44, 8, '#6b3e1b', '#b45309', '#1c1008');
          drawBeam(g, 82, 58, 96, 58, 6.5, '#475569', '#94a3b8', '#0f172a');
          drawGatePillar(84, 54);
        }
      }

      if (!isBaseOnly) {
        const bar0 = hasPrev ? 0 : 8;
        const bar1 = hasNext ? 96 : 88;
        if (isTopOnly) {
          g.fillStyle = 'rgba(0, 0, 0, 0.22)';
          g.fillRect(hasPrev ? 0 : 14, 24, (hasNext ? 96 : 82) - (hasPrev ? 0 : 14), 5);
        }
        if (!hasPrev) {
          drawBeam(g, 14, 29, 28, 18, 6.5, '#5c2d0c', '#92400e', '#1c1008');
        }
        if (!hasNext) {
          drawBeam(g, 82, 29, 68, 18, 6.5, '#5c2d0c', '#92400e', '#1c1008');
        }
        drawFlushBeamH(bar0, bar1, 17, 11.5, '#5c2d0c', '#b45309');

        if (!hasPrev) {
          g.fillStyle = '#475569';
          g.strokeStyle = '#0f172a';
          g.lineWidth = 1.2;
          g.fillRect(6, 11.5, 5, 11);
          g.strokeRect(6, 11.5, 5, 11);
          g.fillRect(16, 11.5, 5, 11);
          g.strokeRect(16, 11.5, 5, 11);
        }
        if (!hasNext) {
          g.fillStyle = '#475569';
          g.strokeStyle = '#0f172a';
          g.lineWidth = 1.2;
          g.fillRect(85, 11.5, 5, 11);
          g.strokeRect(85, 11.5, 5, 11);
          g.fillRect(75, 11.5, 5, 11);
          g.strokeRect(75, 11.5, 5, 11);
        }

        if (isFused) {
          // One continuous team banner trim ribbon & brass bolts across the unified lintel bar
          const rib0 = hasPrev ? 0 : 21;
          const rib1 = hasNext ? 96 : 75;
          g.fillStyle = team.trimDark;
          g.fillRect(rib0, 15.2, rib1 - rib0, 4.6);
          g.fillStyle = team.flag;
          g.fillRect(rib0, 15.8, rib1 - rib0, 3.2);
          g.fillStyle = '#facc15';
          for (const bx of [28, 48, 68]) {
            if (bx >= rib0 + 4 && bx <= rib1 - 4) {
              g.fillRect(bx - 1.5, 15.5, 3, 3.5);
            }
          }
        } else {
          drawPoly(g, [[37, 11], [59, 11], [59, 23], [48, 28], [37, 23]], team.flag, team.trimDark, 1.5);
          g.fillStyle = '#facc15';
          g.fillRect(45, 14.5, 6, 5);
        }
      }
    } else {
      // Vertical wall line (N-S): open E-W plank road; fuse seamlessly when adjacent top (hasPrev) / bottom (hasNext)
      if (!isTopOnly) {
        const sh0 = hasPrev ? 0 : 22;
        const sh1 = hasNext ? 96 : 74;
        const bed0 = hasPrev ? 0 : 26;
        const bed1 = hasNext ? 96 : 70;
        const plank0 = hasPrev ? 0 : 28;
        const plank1 = hasNext ? 96 : 68;

        g.fillStyle = 'rgba(12, 16, 8, 0.22)';
        g.fillRect(2, sh0, 92, sh1 - sh0);
        g.fillStyle = '#6b3e1b';
        g.fillRect(4, bed0, 88, bed1 - bed0);
        for (let px = 8; px < 88; px += 11) {
          g.fillStyle = px % 22 === 8 ? '#854d0e' : '#92400e';
          g.fillRect(px, plank0, 8, plank1 - plank0);
          g.fillStyle = '#451a03';
          g.fillRect(px + 8, plank0, 2, plank1 - plank0);
        }
        g.fillStyle = '#451a03';
        if (!hasPrev) {
          g.fillRect(4, 24, 88, 3);
          drawBeam(g, 48, 0, 48, 12, 18, '#5c2d0c', '#92400e', '#1c1008');
          drawGatePillar(48, 20);
        }
        if (!hasNext) {
          g.fillRect(4, 69, 88, 3);
          drawBeam(g, 48, 84, 48, 96, 18, '#5c2d0c', '#92400e', '#1c1008');
          drawGatePillar(48, 84);
        }
      }

      if (!isBaseOnly) {
        if (isTopOnly) {
          g.fillStyle = 'rgba(0, 0, 0, 0.2)';
          g.fillRect(45, hasPrev ? 0 : 14, 5, (hasNext ? 96 : 82) - (hasPrev ? 0 : 14));
        }
        if (!hasPrev) {
          drawBeam(g, 48, 6, 39, 26, 8, '#5c2d0c', '#92400e', '#1c1008');
        }
        if (!hasNext) {
          drawBeam(g, 39, 68, 48, 80, 8, '#5c2d0c', '#92400e', '#1c1008');
        }
        const vBar0 = hasPrev ? 0 : 25;
        const vBar1 = hasNext ? 96 : 69;
        drawFlushBeamV(39, vBar0, vBar1, 10, '#5c2d0c', '#b45309');

        if (!hasPrev) {
          g.fillStyle = '#475569';
          g.strokeStyle = '#0f172a';
          g.lineWidth = 1.2;
          g.fillRect(34, 24, 10, 4.5);
          g.strokeRect(34, 24, 10, 4.5);
        }
        if (!hasNext) {
          g.fillStyle = '#475569';
          g.strokeStyle = '#0f172a';
          g.lineWidth = 1.2;
          g.fillRect(34, 66, 10, 4.5);
          g.strokeRect(34, 66, 10, 4.5);
        }

        if (isFused) {
          const vRib0 = hasPrev ? 0 : 28.5;
          const vRib1 = hasNext ? 96 : 66;
          g.fillStyle = team.trimDark;
          g.fillRect(36.7, vRib0, 4.6, vRib1 - vRib0);
          g.fillStyle = team.flag;
          g.fillRect(37.4, vRib0, 3.2, vRib1 - vRib0);
          g.fillStyle = '#facc15';
          for (const by of [28, 48, 68]) {
            if (by >= vRib0 + 4 && by <= vRib1 - 4) {
              g.fillRect(37.2, by - 1.5, 3.5, 3);
            }
          }
        } else {
          drawPoly(g, [[33, 39], [46, 39], [46, 52], [39.5, 57], [33, 52]], team.flag, team.trimDark, 1.4);
          g.fillStyle = '#facc15';
          g.fillRect(37, 43, 5, 5);
        }
      }
    }

    return { canvas, w: 96, h: 96 };
  }

  if (defId === 'm_foundry') {
    // 3x3 Rhino Pen (160x160): spacious angular savanna rock-and-timber compound with corner thatched
    // war-rhino shelter & bat roost rafters, craggy boulder bluff, mud wallow, ramming beam, trough & fencing
    const [canvas, g] = mkCanvas(160);

    // Asymmetric polygonal paddock ground shadow
    drawPoly(
      g,
      [
        [13, 114],
        [17, 82],
        [34, 58],
        [86, 50],
        [134, 64],
        [148, 96],
        [136, 129],
        [98, 141],
        [38, 134],
      ],
      'rgba(12, 16, 8, 0.35)'
    );

    // Multi-cornered angular savanna paddock floor (not an oval!)
    drawPoly(
      g,
      [
        [14, 110],
        [16, 76],
        [34, 52],
        [84, 46],
        [134, 60],
        [146, 92],
        [134, 126],
        [96, 136],
        [36, 130],
      ],
      '#4d7c0f',
      '#1a2e05',
      2.4
    );
    drawPoly(
      g,
      [
        [22, 106],
        [24, 76],
        [44, 56],
        [88, 52],
        [128, 66],
        [138, 94],
        [125, 120],
        [90, 128],
        [40, 122],
      ],
      '#78502b',
      '#3b2110',
      1.8
    );

    // Irregular curved crescent/kidney mud-wallow pit in center-left front yard
    drawPoly(
      g,
      [
        [42, 104],
        [52, 88],
        [78, 84],
        [102, 92],
        [107, 108],
        [90, 119],
        [64, 120],
        [47, 113],
      ],
      '#5c3416',
      '#291509',
      1.9
    );
    drawPoly(g, [[53, 102], [66, 92], [89, 94], [95, 106], [76, 112], [58, 109]], '#854d0e');
    g.fillStyle = 'rgba(125, 211, 252, 0.34)';
    g.beginPath();
    g.moveTo(57, 101);
    g.quadraticCurveTo(72, 93, 86, 99);
    g.quadraticCurveTo(76, 108, 59, 105);
    g.closePath();
    g.fill();

    // Jagged granite rock bluff anchoring upper-right flank
    drawPoly(g, [[84, 66], [89, 44], [108, 37], [126, 46], [130, 66]], '#78716c', '#292524', 2.0);
    drawPoly(g, [[94, 52], [107, 41], [120, 49], [109, 57]], '#a8a29e');
    drawPoly(g, [[116, 68], [122, 51], [139, 54], [142, 71]], '#57534e', '#1c1917', 1.8);

    // Spacious thatched timber Rhino shelter + roosting rafters in upper-left corner
    drawBeam(g, 24, 86, 24, 48, 5.8, '#5c3416', '#92400e');
    drawBeam(g, 70, 82, 70, 44, 5.8, '#5c3416', '#92400e');
    drawBeam(g, 47, 84, 47, 46, 4.6, '#451a03', '#78350f');
    drawPoly(
      g,
      [
        [15, 55],
        [30, 32],
        [78, 31],
        [82, 52],
        [32, 59],
      ],
      '#a16207',
      '#451a03',
      2.2
    );
    drawPoly(g, [[28, 38], [46, 33], [74, 34], [64, 44], [30, 44]], '#ca8a04');
    g.strokeStyle = '#fde68a';
    g.lineWidth = 1.4;
    g.beginPath();
    g.moveTo(26, 43);
    g.lineTo(74, 40);
    g.moveTo(22, 49);
    g.lineTo(76, 46);
    g.stroke();

    // Heavy iron-ringed oak battering/charging ram log braced between posts on right
    drawBeam(g, 92, 82, 134, 77, 6.4, '#6b3e1b', '#b45309', '#1c1008');
    drawBeam(g, 93, 66, 93, 88, 5.2, '#5c3416', '#92400e');
    drawBeam(g, 133, 62, 133, 89, 5.2, '#5c3416', '#92400e');
    g.fillStyle = '#475569';
    g.fillRect(102, 76, 4, 8);
    g.fillRect(120, 74, 4, 8);

    // Angular split-rail paddock fencing with wide lower gate entrance
    drawBeam(g, 17, 108, 46, 126, 4.8, '#6b3e1b', '#92400e');
    drawBeam(g, 143, 94, 130, 120, 4.8, '#6b3e1b', '#92400e');
    drawBeam(g, 130, 120, 96, 131, 4.8, '#6b3e1b', '#92400e');
    for (const [px, py] of [
      [17, 107],
      [46, 125],
      [96, 130],
      [130, 119],
      [143, 93],
    ] as const) {
      drawBeam(g, px, py - 13, px, py + 4, 5.2, '#5c3416', '#92400e');
    }

    // Savanna hay pile (under shelter) & stone-lined water trough (lower-right)
    drawPoly(g, [[28, 96], [33, 83], [49, 82], [53, 95], [38, 99]], '#ca8a04', '#451a03', 1.6);
    g.fillStyle = '#57534e';
    g.strokeStyle = '#1c1917';
    g.lineWidth = 1.8;
    g.beginPath();
    g.roundRect(108, 94, 26, 12, 3);
    g.fill();
    g.stroke();
    g.fillStyle = '#0284c7';
    g.fillRect(111, 97, 20, 5);

    // Savanna scrub bushes & rhino tracks
    g.fillStyle = '#451a03';
    for (const [tx, ty] of [[68, 124], [81, 126], [62, 74]] as const) {
      g.beginPath();
      g.ellipse(tx, ty, 3.2, 2.2, 0, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = '#65a30d';
    g.beginPath();
    g.arc(134, 72, 6.5, 0, Math.PI * 2);
    g.arc(20, 68, 6.0, 0, Math.PI * 2);
    g.fill();

    drawBanner(g, 129, 58, 30, 15, 10);
    return { canvas, w: 160, h: 160 };
  }

  if (defId === 'm_elephant_grounds') {
    // 3x3 Elephant Grounds (160x160): multi-zone angular savanna sanctuary compound with
    // raised timber shelter & shady acacia tree on upper-left ledge, granite bluff boulders,
    // and an irregular rocky cove watering hole wrapping the lower-right bank
    const [canvas, g] = mkCanvas(160);

    // Irregular angular compound ground shadow
    drawPoly(
      g,
      [
        [14, 114],
        [18, 82],
        [36, 58],
        [94, 52],
        [138, 66],
        [148, 102],
        [130, 132],
        [76, 140],
        [32, 130],
      ],
      'rgba(10, 16, 8, 0.34)'
    );

    // Multi-cornered natural grassy savanna & stony bank base (not an oval!)
    drawPoly(
      g,
      [
        [14, 110],
        [16, 76],
        [34, 52],
        [92, 48],
        [136, 62],
        [147, 98],
        [128, 129],
        [74, 136],
        [30, 126],
      ],
      '#4d7c0f',
      '#1a2e05',
      2.4
    );

    // Raised sandy-earth training terrace on left & upper yard
    drawPoly(
      g,
      [
        [20, 106],
        [22, 74],
        [40, 56],
        [92, 54],
        [106, 74],
        [74, 88],
        [56, 114],
        [34, 120],
      ],
      '#78502b',
      '#3b2110',
      1.7
    );

    // Winding rocky cove watering hole cutting diagonally into lower-right bank
    drawPoly(
      g,
      [
        [56, 120],
        [64, 96],
        [86, 80],
        [118, 76],
        [139, 92],
        [132, 118],
        [102, 129],
        [72, 128],
      ],
      '#5c3416',
      '#291509',
      1.8
    );
    drawPoly(
      g,
      [
        [64, 118],
        [71, 99],
        [92, 85],
        [118, 83],
        [133, 95],
        [126, 115],
        [98, 124],
        [75, 123],
      ],
      '#0284c7',
      '#0c4a6e',
      1.8
    );
    // Sunlit shallow water sheen, ripples & floating lily pads
    g.fillStyle = '#38bdf8';
    g.beginPath();
    g.moveTo(74, 108);
    g.quadraticCurveTo(96, 90, 119, 94);
    g.quadraticCurveTo(106, 110, 78, 113);
    g.closePath();
    g.fill();
    g.strokeStyle = '#e0f2fe';
    g.lineWidth = 1.3;
    g.beginPath();
    g.moveTo(84, 112);
    g.quadraticCurveTo(99, 117, 116, 111);
    g.stroke();
    for (const [lx, ly, hasBloom] of [
      [115, 105, true],
      [81, 118, false],
    ] as const) {
      g.fillStyle = '#22c55e';
      g.beginPath();
      g.ellipse(lx, ly, 5.2, 3.0, -0.15, 0, Math.PI * 2);
      g.fill();
      if (hasBloom) {
        g.fillStyle = '#f472b6';
        g.beginPath();
        g.arc(lx, ly - 1.8, 2.2, 0, Math.PI * 2);
        g.fill();
      }
    }

    // Elephant tracks pressed into the muddy ramp leading down to the cove
    g.fillStyle = '#451a03';
    for (const [fx, fy] of [
      [48, 102],
      [58, 109],
      [43, 114],
    ] as const) {
      g.beginPath();
      g.ellipse(fx, fy, 4.0, 2.6, 0, 0, Math.PI * 2);
      g.fill();
    }

    // Craggy granite bluff boulders jutting above the watering cove on upper-right
    drawPoly(g, [[102, 74], [108, 56], [125, 53], [137, 65], [134, 78]], '#78716c', '#292524', 1.9);
    drawPoly(g, [[110, 62], [123, 56], [131, 64], [119, 69]], '#a8a29e');
    drawPoly(g, [[124, 80], [129, 68], [142, 71], [143, 83]], '#57534e', '#1c1917', 1.6);

    // Tall lakeside reeds & brown cattails along cove edges
    for (const [rx, ry] of [
      [67, 94],
      [73, 89],
      [126, 94],
      [131, 90],
    ] as const) {
      g.strokeStyle = '#3f6212';
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(rx, ry);
      g.lineTo(rx - 2, ry - 14);
      g.moveTo(rx + 2, ry);
      g.lineTo(rx + 4, ry - 12);
      g.stroke();
      g.fillStyle = '#78350f';
      g.fillRect(rx - 3, ry - 14, 2.6, 5.5);
    }

    // Sturdy rustic timber elephant shelter/corral pavilion on upper-left terrace
    drawBeam(g, 24, 92, 24, 62, 5.5, '#5c3416', '#92400e');
    drawBeam(g, 60, 86, 60, 56, 5.5, '#5c3416', '#92400e');
    drawPoly(
      g,
      [
        [16, 65],
        [29, 49],
        [68, 47],
        [72, 62],
        [29, 68],
      ],
      '#a16207',
      '#451a03',
      2.0
    );
    g.strokeStyle = '#fef08a';
    g.lineWidth = 1.2;
    g.beginPath();
    g.moveTo(25, 56);
    g.lineTo(65, 54);
    g.moveTo(22, 61);
    g.lineTo(66, 59);
    g.stroke();

    // Shady flat-topped savanna acacia tree growing behind upper terrace
    drawBeam(g, 68, 66, 73, 38, 7.2, '#5c3416', '#92400e');
    drawBeam(g, 71, 49, 54, 34, 4.2, '#5c3416', '#92400e');
    drawBeam(g, 73, 47, 92, 33, 4.2, '#5c3416', '#92400e');
    g.fillStyle = '#365314';
    g.strokeStyle = '#1a2e05';
    g.lineWidth = 2;
    g.beginPath();
    g.ellipse(74, 27, 34, 14, -0.04, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.fillStyle = '#4d7c0f';
    g.beginPath();
    g.ellipse(65, 25, 22, 10, -0.06, 0, Math.PI * 2);
    g.ellipse(86, 26, 20, 9.5, 0.06, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#84cc16';
    g.beginPath();
    g.ellipse(72, 20, 20, 6.5, 0, 0, Math.PI * 2);
    g.fill();

    // Angular split-rail front-left corral posts framing path into sanctuary
    drawBeam(g, 20, 108, 36, 124, 4.2, '#6b3e1b', '#92400e');
    drawBeam(g, 36, 124, 62, 130, 4.2, '#6b3e1b', '#92400e');
    for (const [bx, by] of [
      [20, 107],
      [36, 123],
      [62, 129],
    ] as const) {
      drawBeam(g, bx, by - 12, bx, by + 3, 4.8, '#5c3416', '#92400e');
    }

    drawBanner(g, 132, 60, 28, 15, 10);
    return { canvas, w: 160, h: 160 };
  }

  if (defId === 'm_sightpost') {
    // 2x2 Sight Post (128x128): tall braced oak frontier watchtower on cobbled plinth with climbable ladder,
    // crenellated lookout platform, brass swivel spyglass, blazing signal brazier & tall team flag
    const [canvas, g] = mkCanvas(128);

    g.fillStyle = 'rgba(10, 14, 8, 0.36)';
    g.beginPath();
    g.ellipse(64, 106, 40, 14, 0, 0, Math.PI * 2);
    g.fill();

    // Cobbled stone foundation plinth
    drawPoly(g, [[29, 103], [36, 91], [92, 91], [99, 103], [84, 112], [44, 112]], '#57534e', '#1c1917', 2.2);
    drawPoly(g, [[36, 98], [41, 92], [87, 92], [92, 98], [64, 104]], '#78716c');

    // Tall battered oak timber corner posts & diagonal X-bracing
    drawBeam(g, 41, 102, 49, 44, 6, '#5c3416', '#92400e');
    drawBeam(g, 87, 102, 79, 44, 6, '#5c3416', '#92400e');
    drawBeam(g, 45, 92, 81, 68, 3.6, '#78350f', '#b45309');
    drawBeam(g, 83, 92, 47, 68, 3.6, '#78350f', '#b45309');
    drawBeam(g, 47, 68, 78, 48, 3.4, '#78350f', '#b45309');
    drawBeam(g, 81, 68, 50, 48, 3.4, '#78350f', '#b45309');

    // Front oak ladder up to lookout hatch
    drawBeam(g, 58, 103, 58, 46, 2.8, '#92400e', '#d97706');
    drawBeam(g, 70, 103, 70, 46, 2.8, '#92400e', '#d97706');
    g.strokeStyle = '#d97706';
    g.lineWidth = 2.0;
    for (let ly = 53; ly <= 98; ly += 9) {
      g.beginPath();
      g.moveTo(58, ly);
      g.lineTo(70, ly);
      g.stroke();
    }

    // Cantilevered lookout deck & timber railing parapet
    drawPoly(g, [[34, 48], [38, 38], [90, 38], [94, 48]], '#78350f', '#291509', 2.2);
    drawPoly(g, [[38, 38], [40, 29], [88, 29], [90, 38]], '#92400e', '#291509', 2.0);
    // Team pennant shield on front parapet
    drawPoly(g, [[53, 39], [75, 39], [75, 48], [64, 52], [53, 48]], team.flag, team.trimDark, 1.5);

    // Blazing iron signal-fire brazier on left deck
    g.fillStyle = '#334155';
    g.strokeStyle = '#0f172a';
    g.lineWidth = 1.4;
    g.beginPath();
    g.roundRect(43, 24, 13, 6, 2);
    g.fill();
    g.stroke();
    const fireG = g.createRadialGradient(49.5, 20, 1, 49.5, 20, 12);
    fireG.addColorStop(0, 'rgba(254, 240, 138, 0.85)');
    fireG.addColorStop(0.6, 'rgba(249, 115, 22, 0.4)');
    fireG.addColorStop(1, 'rgba(249, 115, 22, 0)');
    g.fillStyle = fireG;
    g.beginPath();
    g.arc(49.5, 20, 12, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#f97316';
    g.beginPath();
    g.moveTo(44, 25);
    g.quadraticCurveTo(44, 14, 49.5, 11);
    g.quadraticCurveTo(55, 14, 55, 25);
    g.closePath();
    g.fill();
    g.fillStyle = '#fef08a';
    g.beginPath();
    g.moveTo(46.5, 25);
    g.quadraticCurveTo(47, 17, 49.5, 15);
    g.quadraticCurveTo(52, 17, 52.5, 25);
    g.closePath();
    g.fill();

    // Brass swivel spyglass on right parapet
    drawBeam(g, 74, 29, 74, 21, 2.2, '#451a03', '#78350f');
    drawBeam(g, 70, 23, 86, 17, 4.2, '#d97706', '#fef08a', '#451a03');

    // Tall wind-whipped team signal flag flying above tower
    drawBanner(g, 64, 30, 24, 17, 11);

    return { canvas, w: 128, h: 128 };
  }

  if (defId === 'm_mole_hollow') {
    // 2x2 Mole Hollow (128x128): twin freshly excavated dirt spoil mounds with timber-shored mine portals,
    // iron rail tracks, glowing mine lanterns, brass periscope & shovel leaning on ore cart
    const [canvas, g] = mkCanvas(128);

    g.fillStyle = 'rgba(12, 10, 8, 0.36)';
    g.beginPath();
    g.ellipse(64, 102, 56, 18, 0, 0, Math.PI * 2);
    g.fill();

    // Twin churned earthen mining spoil heaps
    drawPoly(
      g,
      [
        [10, 92],
        [18, 60],
        [42, 44],
        [86, 44],
        [110, 60],
        [118, 92],
        [94, 107],
        [34, 107],
      ],
      '#78350f',
      '#291509',
      2.4
    );
    g.fillStyle = '#92400e';
    g.beginPath();
    g.ellipse(44, 61, 24, 16, -0.1, 0, Math.PI * 2);
    g.ellipse(84, 62, 24, 16, 0.1, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#b45309';
    g.beginPath();
    g.ellipse(42, 54, 14, 7, -0.1, 0, Math.PI * 2);
    g.ellipse(84, 55, 14, 7, 0.1, 0, Math.PI * 2);
    g.fill();

    // Sparkling golden ore flecks & dark gravel in spoil mound
    for (const [ox, oy, oc] of [
      [32, 61, '#facc15'],
      [54, 52, '#fbbf24'],
      [74, 54, '#facc15'],
      [96, 61, '#57534e'],
      [64, 68, '#d6d3d1'],
    ] as const) {
      g.fillStyle = oc;
      g.beginPath();
      g.arc(ox, oy, 2.0, 0, Math.PI * 2);
      g.fill();
    }

    // Brass surveyor periscope peeking from top ridge!
    drawBeam(g, 64, 54, 64, 34, 4.4, '#b45309', '#fde047', '#451a03');
    drawBeam(g, 64, 34, 73, 34, 4.2, '#b45309', '#fef08a', '#451a03');
    g.fillStyle = '#38bdf8';
    g.beginPath();
    g.ellipse(73.5, 34, 1.8, 2.5, 0, 0, Math.PI * 2);
    g.fill();

    // Twin timber-shored mine shafts with iron rail tracks & warm hanging mine lanterns
    for (const mx of [41, 87]) {
      // Shored oak portal frame
      drawBeam(g, mx - 13, 94, mx - 11, 70, 5, '#6b3e1b', '#a16207');
      drawBeam(g, mx + 13, 94, mx + 11, 70, 5, '#6b3e1b', '#a16207');
      drawBeam(g, mx - 14, 70, mx + 14, 70, 5.5, '#78350f', '#d97706');

      g.fillStyle = '#09090b';
      g.beginPath();
      g.roundRect(mx - 10, 72, 20, 22, [6, 6, 0, 0]);
      g.fill();

      // Warm hanging lantern inside tunnel arch
      const lg = g.createRadialGradient(mx, 78, 1, mx, 78, 9);
      lg.addColorStop(0, '#fef9c3');
      lg.addColorStop(0.6, 'rgba(250, 204, 21, 0.55)');
      lg.addColorStop(1, 'rgba(250, 204, 21, 0)');
      g.fillStyle = lg;
      g.beginPath();
      g.arc(mx, 78, 9, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#fde047';
      g.fillRect(mx - 1.8, 75, 3.6, 4);

      // Steel mine rail tracks emerging onto dirt apron
      g.strokeStyle = '#94a3b8';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(mx - 5, 92);
      g.lineTo(mx - 7, 106);
      g.moveTo(mx + 5, 92);
      g.lineTo(mx + 7, 106);
      g.stroke();
      g.strokeStyle = '#451a03';
      g.lineWidth = 1.6;
      for (const ry of [96, 101]) {
        g.beginPath();
        g.moveTo(mx - 7, ry);
        g.lineTo(mx + 7, ry);
        g.stroke();
      }
    }

    // Iron-blade digging shovel & ore bucket between tunnels
    drawBeam(g, 64, 59, 61, 88, 2.8, '#92400e', '#d97706');
    drawPoly(g, [[57, 87], [65, 87], [64, 95], [61, 97], [58, 95]], '#cbd5e1', '#334155', 1.4);
    drawBanner(g, 99, 54, 24, 14, 10);

    return { canvas, w: 128, h: 128 };
  }

  if (defId === 'm_iceberg') {
    // 4x4 Ice Berg (192x192): towering faceted Arctic glacier citadel that casually melts over stages 0..7
    // until a cracked wet ice shell hugs the Colossal Woolly Mammoth right before bursting!
    const [canvas, g] = mkCanvas(192);
    const monStage = pose.startsWith('stage_') ? Math.max(0, Math.min(7, Number(pose.slice(6)) || 0)) : -1;
    const melt = monStage >= 0 ? monStage / 7 : 0.22; // idle icon = crisp showcase glacier view

    g.fillStyle = `rgba(8, 28, 48, ${(0.36 - melt * 0.14).toFixed(2)})`;
    g.beginPath();
    g.ellipse(96, 152, 80 - melt * 12, 26 - melt * 4, 0, 0, Math.PI * 2);
    g.fill();

    // Shrinking craggy outer glacier base
    const baseIn = melt * 22;
    const baseTopDrop = melt * 32;
    drawPoly(
      g,
      [
        [14 + baseIn * 0.7, 138],
        [24 + baseIn, 82 + baseTopDrop],
        [58 + baseIn * 0.4, 56 + baseTopDrop],
        [134 - baseIn * 0.4, 56 + baseTopDrop],
        [168 - baseIn, 82 + baseTopDrop],
        [178 - baseIn * 0.7, 138],
        [142 - baseIn * 0.5, 160 - melt * 8],
        [50 + baseIn * 0.5, 160 - melt * 8],
      ],
      '#0369a1',
      '#0c4a6e',
      2.6
    );

    // Towering glacial spires smoothly melting down into rounded icy ridges
    if (melt < 0.88) {
      const spireFade = Math.max(0.25, 1 - melt * 0.9);
      const sideTipY = 24 + melt * 74;
      const centerTipY = 12 + melt * 74;
      g.save();
      g.globalAlpha = spireFade;
      drawPoly(g, [[26 + baseIn * 0.7, 102 + melt * 14], [44 + melt * 10, sideTipY], [76, 74 + baseTopDrop]], '#38bdf8', '#075985', 2.0);
      drawPoly(g, [[116, 74 + baseTopDrop], [148 - melt * 10, sideTipY - 2], [166 - baseIn * 0.7, 102 + melt * 14]], '#38bdf8', '#075985', 2.0);
      drawPoly(g, [[58 + melt * 8, 84 + baseTopDrop * 0.6], [94, centerTipY], [134 - melt * 8, 62 + baseTopDrop * 0.8], [140 - melt * 10, 96 + melt * 14]], '#bae6fd', '#0369a1', 2.2);
      drawPoly(g, [[94, centerTipY], [134 - melt * 8, 62 + baseTopDrop * 0.8], [110, 86 + baseTopDrop * 0.5]], '#7dd3fc');
      g.restore();
    }

    // Translucent melting crystalline ice casing around the Mammoth
    const coreIn = melt * 18;
    const coreTopY = 38 + melt * 40;
    const coreShoulderY = 68 + melt * 24;
    const iceG = g.createLinearGradient(44, coreTopY, 148, 148);
    iceG.addColorStop(0, '#e0f2fe');
    iceG.addColorStop(0.45, '#38bdf8');
    iceG.addColorStop(1, '#0284c7');
    g.save();
    g.globalAlpha = 0.96 - melt * 0.34;
    drawPoly(
      g,
      [
        [36 + coreIn * 0.8, 130 + melt * 6],
        [44 + coreIn, coreShoulderY],
        [96, coreTopY],
        [148 - coreIn, coreShoulderY],
        [156 - coreIn * 0.8, 130 + melt * 6],
        [126 - coreIn * 0.5, 146 - melt * 4],
        [66 + coreIn * 0.5, 146 - melt * 4],
      ],
      iceG,
      '#075985',
      2.2
    );
    g.restore();

    // Colossal Woolly Mammoth encased inside — grows sharper & clearer as frost melts away!
    g.save();
    g.globalAlpha = monStage >= 0 ? 0.52 + melt * 0.44 : 0.88;
    g.fillStyle = '#4a2914';
    g.strokeStyle = '#241207';
    g.lineWidth = 2.2;
    g.beginPath();
    g.ellipse(91, 106, 32, 23, -0.08, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.beginPath();
    g.ellipse(112, 95, 16, 14, 0, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.fillRect(68, 118, 10, 14);
    g.fillRect(88, 120, 10, 13);
    g.fillRect(108, 116, 10, 15);
    g.strokeStyle = '#5c361d';
    g.lineWidth = 6.5;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(123, 98);
    g.quadraticCurveTo(138, 108, 139, 94);
    g.stroke();
    g.strokeStyle = '#ffffff';
    g.lineWidth = 4.2;
    g.beginPath();
    g.moveTo(118, 103);
    g.quadraticCurveTo(141, 106, 144, 83);
    g.stroke();
    g.strokeStyle = '#e2e8f0';
    g.lineWidth = 3.2;
    g.beginPath();
    g.moveTo(111, 105);
    g.quadraticCurveTo(131, 110, 135, 92);
    g.stroke();
    g.restore();

    // Thick frozen frost veil early -> thin cracked glistening meltwater shell late
    const glazeAlpha = monStage >= 0 ? 0.54 - melt * 0.36 : 0.28;
    drawPoly(
      g,
      [
        [54 + coreIn * 0.6, 124],
        [60 + coreIn * 0.7, coreShoulderY + 6],
        [96, coreTopY + 12],
        [132 - coreIn * 0.7, coreShoulderY + 6],
        [138 - coreIn * 0.6, 124],
      ],
      `rgba(224, 242, 254, ${glazeAlpha.toFixed(2)})`
    );
    g.strokeStyle = melt > 0.65 ? 'rgba(255, 255, 255, 0.95)' : 'rgba(255, 255, 255, 0.82)';
    g.lineWidth = melt > 0.65 ? 2.4 : 2.0;
    g.beginPath();
    g.moveTo(58 + coreIn * 0.5, coreShoulderY + 4);
    g.lineTo(88, coreTopY + 8);
    g.moveTo(64 + coreIn * 0.4, 122);
    g.lineTo(106, coreShoulderY + 8);
    g.moveTo(108, 130);
    g.lineTo(134 - coreIn * 0.5, 94);
    if (melt > 0.55) {
      g.moveTo(74, 88);
      g.lineTo(118, 112);
      g.moveTo(96, coreTopY + 14);
      g.lineTo(86, 126);
    }
    g.stroke();

    // Shrinking snowdrifts around base as the glacier melts
    const snowSc = Math.max(0.22, 1 - melt * 0.78);
    for (const [sx, sy, srx, sry] of [
      [48, 144, 22, 8.5],
      [140, 145, 21, 8.5],
      [96, 150, 26, 7],
    ] as const) {
      g.fillStyle = melt > 0.6 ? '#bae6fd' : '#f0f9ff';
      g.strokeStyle = '#7dd3fc';
      g.lineWidth = 1.4;
      g.beginPath();
      g.ellipse(sx, sy, srx * snowSc, sry * snowSc, 0, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }

    drawBanner(g, 148, 126, 32, 18, 12);
    return { canvas, w: 192, h: 192 };
  }

  if (defId === 'm_hazard_den') {
    // 2x2 Hazard Nest (128x128): fortified timber-and-earth toxic beast nest bristling with ringed
    // porcupine quill-stakes along its eaves, noxious chartreuse-green cauldron & glowing warning sign!
    const [canvas, g] = mkCanvas(128);

    g.fillStyle = 'rgba(10, 14, 10, 0.36)';
    g.beginPath();
    g.ellipse(64, 101, 56, 18, 0, 0, Math.PI * 2);
    g.fill();

    // Mossy stone & earth earthen mound foundation
    drawPoly(
      g,
      [
        [12, 92],
        [20, 62],
        [44, 46],
        [84, 46],
        [108, 62],
        [116, 92],
        [94, 106],
        [34, 106],
      ],
      '#57402a',
      '#1e140b',
      2.4
    );
    drawPoly(
      g,
      [
        [20, 88],
        [28, 64],
        [64, 52],
        [100, 64],
        [108, 88],
      ],
      '#3f6212',
      '#1a2e05',
      1.6
    );

    // Defensive ring of black-and-ivory banded Porcupine Quill stakes bristling around the roof & walls!
    const roofQuills: ReadonlyArray<[number, number, number, number]> = [
      [34, 62, 12, 46],
      [42, 52, 22, 30],
      [52, 45, 38, 20],
      [64, 42, 64, 15],
      [76, 45, 90, 20],
      [86, 52, 106, 30],
      [94, 62, 116, 46],
      [28, 76, 8, 66],
      [100, 76, 120, 66],
    ];
    for (const [qx0, qy0, qx1, qy1] of roofQuills) {
      g.lineCap = 'round';
      g.strokeStyle = '#18181b';
      g.lineWidth = 4.6;
      g.beginPath();
      g.moveTo(qx0, qy0);
      g.lineTo(qx1, qy1);
      g.stroke();

      g.strokeStyle = '#fef3c7';
      g.lineWidth = 2.6;
      g.beginPath();
      g.moveTo(qx0 + (qx1 - qx0) * 0.25, qy0 + (qy1 - qy0) * 0.25);
      g.lineTo(qx0 + (qx1 - qx0) * 0.65, qy0 + (qy1 - qy0) * 0.65);
      g.stroke();

      g.strokeStyle = '#ffffff';
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(qx0 + (qx1 - qx0) * 0.78, qy0 + (qy1 - qy0) * 0.78);
      g.lineTo(qx1, qy1);
      g.stroke();
    }

    // Sloped layered log & dark bark den roof dome
    drawPoly(
      g,
      [
        [24, 72],
        [36, 46],
        [64, 34],
        [92, 46],
        [104, 72],
        [86, 78],
        [42, 78],
      ],
      '#78350f',
      '#291509',
      2.4
    );
    drawPoly(
      g,
      [
        [32, 64],
        [44, 44],
        [64, 36],
        [84, 44],
        [96, 64],
      ],
      '#92400e',
      '#451a03',
      1.6
    );
    drawBeam(g, 38, 53, 90, 53, 4.0, '#5c3416', '#b45309');
    drawBeam(g, 30, 64, 98, 64, 4.4, '#451a03', '#92400e');

    // Arched timber den doorway + noxious emerald-green glow spilling from inside!
    drawBeam(g, 48, 94, 50, 66, 5.2, '#6b3e1b', '#a16207');
    drawBeam(g, 80, 94, 78, 66, 5.2, '#6b3e1b', '#a16207');
    drawBeam(g, 47, 66, 81, 66, 5.5, '#78350f', '#d97706');
    g.fillStyle = '#09090b';
    g.beginPath();
    g.roundRect(52, 68, 24, 26, [8, 8, 0, 0]);
    g.fill();

    // Glowing toxic chartreuse vapor inside entrance & front puddle
    const fumeG = g.createRadialGradient(64, 83, 2, 64, 83, 18);
    fumeG.addColorStop(0, 'rgba(190, 242, 100, 0.85)');
    fumeG.addColorStop(0.55, 'rgba(132, 204, 22, 0.42)');
    fumeG.addColorStop(1, 'rgba(132, 204, 22, 0)');
    g.fillStyle = fumeG;
    g.beginPath();
    g.arc(64, 83, 18, 0, Math.PI * 2);
    g.fill();

    // Bubbling iron stink-cauldron in front-left courtyard
    g.fillStyle = '#334155';
    g.strokeStyle = '#0f172a';
    g.lineWidth = 1.8;
    g.beginPath();
    g.ellipse(36, 91, 9.5, 7.5, 0, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.fillStyle = '#84cc16';
    g.beginPath();
    g.ellipse(36, 86, 7.5, 3.2, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#d9f99d';
    g.beginPath();
    g.arc(33, 84, 2.0, 0, Math.PI * 2);
    g.arc(39, 81, 2.4, 0, Math.PI * 2);
    g.arc(36, 76, 1.8, 0, Math.PI * 2);
    g.fill();

    // Hazard warning placard + glowing green stink puddle on right
    g.fillStyle = 'rgba(132, 204, 22, 0.72)';
    g.strokeStyle = '#365314';
    g.lineWidth = 1.3;
    g.beginPath();
    g.ellipse(64, 101, 14, 4.5, 0, 0, Math.PI * 2);
    g.fill();
    g.stroke();

    drawBeam(g, 93, 98, 93, 76, 3.4, '#451a03', '#78350f');
    drawPoly(g, [[85, 75], [101, 75], [101, 86], [85, 86]], '#facc15', '#451a03', 1.6);
    g.fillStyle = '#1c1917';
    g.beginPath();
    g.arc(93, 80.5, 2.2, 0, Math.PI * 2);
    g.fill();
    g.fillRect(92, 82, 2, 2.4);

    // Team banner over peak
    drawBanner(g, 64, 38, 22, 16, 11);
    return { canvas, w: 128, h: 128 };
  }

  return null;
}

function buildBuildingSprite(
  defId: string,
  owner: PlayerSlot,
  tileW: number,
  tileH: number,
  pose = 'idle'
): SpriteCacheEntry {
  const race = (defId.startsWith('m_') ? 'mammals' : defId.startsWith('r_') ? 'reptiles' : 'insects') as RaceId;
  const team = getTeamPalette(owner);
  const pw = tileW * 32;
  const ph = tileH * 32;
  const p = new PixBuf(pw, ph);
  const cx = Math.floor(pw / 2);
  const cy = Math.floor(ph / 2) + (tileW === 1 ? 1 : 2);
  const rx = Math.floor(pw * 0.44);
  const ry = Math.floor(ph * 0.40);

  if (race === 'insects') {
    if (defId === 'i_hq') {
      // 3x3 Hive (96x96): towering faceted hexagonal honeycomb spire citadel with flared lower buttresses,
      // glistening golden comb cells, mandible gateway, twin banners & royal crown
      p.poly(
        [
          [cx - 43, cy + 28],
          [cx - 34, cy - 2],
          [cx + 34, cy - 2],
          [cx + 43, cy + 28],
          [cx + 22, cy + 36],
          [cx - 22, cy + 36],
        ],
        '#92400e',
        '#451a03',
        '#d97706'
      );
      p.poly(
        [
          [cx - 34, cy + 10],
          [cx - 31, cy - 16],
          [cx, cy - 28],
          [cx + 31, cy - 16],
          [cx + 34, cy + 10],
          [cx + 21, cy + 30],
          [cx - 21, cy + 30],
        ],
        '#b45309',
        '#78350f',
        '#f59e0b'
      );
      p.poly(
        [
          [cx - 23, cy - 12],
          [cx - 17, cy - 32],
          [cx, cy - 38],
          [cx + 17, cy - 32],
          [cx + 23, cy - 12],
          [cx + 15, cy + 6],
          [cx - 15, cy + 6],
        ],
        '#d97706',
        '#92400e',
        '#fbbf24'
      );
      p.line(cx, cy - 38, cx, cy - 26, '#fde68a');
      p.line(cx - 31, cy - 16, cx - 20, cy - 12, '#fbbf24');
      p.line(cx + 31, cy - 16, cx + 20, cy - 12, '#78350f');
      for (let row = 0; row < 5; row++) {
        const yy = cy - 24 + row * 9;
        const span = row === 0 ? 12 : row === 4 ? 18 : 26;
        for (let xx = cx - span + (row % 2) * 4; xx <= cx + span - 4; xx += 8) {
          p.rect(xx, yy, 5, 4, '#78350f');
          p.rect(xx + 1, yy + 1, 3, 2, '#facc15');
          p.set(xx + 1, yy + 1, '#fef9c3');
        }
      }
      p.poly(
        [
          [cx - 14, cy + 35],
          [cx - 11, cy + 17],
          [cx, cy + 13],
          [cx + 11, cy + 17],
          [cx + 14, cy + 35],
        ],
        '#451a03',
        '#1c0f06'
      );
      p.poly(
        [
          [cx - 10, cy + 35],
          [cx - 8, cy + 20],
          [cx, cy + 16],
          [cx + 8, cy + 20],
          [cx + 10, cy + 35],
        ],
        '#120802'
      );
      p.thickLine(cx - 15, cy + 34, cx - 24, cy + 20, '#fef3c7');
      p.thickLine(cx + 15, cy + 34, cx + 24, cy + 20, '#fef3c7');
      p.thickLine(cx - 34, cy + 24, cx - 43, cy + 10, '#f59e0b');
      p.thickLine(cx + 34, cy + 24, cx + 43, cy + 10, '#f59e0b');
      drawGroundBanner(p, cx - 32, cy - 22, team);
      drawGroundBanner(p, cx + 23, cy - 22, team);
      drawPixelCrown(p, cx, 2);
    } else if (defId === 'i_supply') {
      // 2x2 Larva Nest (64x64): 4-corner star-ribbed organic silk & wax cradle with jutting corner spines and glowing larvae
      p.poly([[cx - 28, cy - 23], [cx - 12, cy - 16], [cx - 17, cy - 7]], '#92400e', '#451a03', '#f59e0b');
      p.poly([[cx + 28, cy - 23], [cx + 12, cy - 16], [cx + 17, cy - 7]], '#92400e', '#451a03', '#f59e0b');
      p.poly([[cx - 29, cy + 20], [cx - 13, cy + 15], [cx - 18, cy + 5]], '#78350f', '#451a03', '#d97706');
      p.poly([[cx + 29, cy + 20], [cx + 13, cy + 15], [cx + 18, cy + 5]], '#78350f', '#451a03', '#d97706');
      p.poly(
        [
          [cx - 14, cy - 22],
          [cx + 14, cy - 22],
          [cx + 25, cy - 7],
          [cx + 23, cy + 14],
          [cx + 10, cy + 22],
          [cx - 10, cy + 22],
          [cx - 23, cy + 14],
          [cx - 25, cy - 7],
        ],
        '#b45309',
        '#5c2808',
        '#fbbf24'
      );
      p.poly(
        [
          [cx - 10, cy - 15],
          [cx + 10, cy - 15],
          [cx + 18, cy - 4],
          [cx + 15, cy + 11],
          [cx, cy + 15],
          [cx - 15, cy + 11],
          [cx - 18, cy - 4],
        ],
        '#291707',
        '#140a03'
      );
      p.line(cx - 16, cy - 6, cx + 16, cy + 4, '#78350f');
      p.line(cx - 14, cy + 8, cx + 15, cy - 7, '#78350f');
      for (const [lx, ly, flip] of [
        [-9, -5, 1],
        [8, -6, -1],
        [-8, 6, -1],
        [9, 5, 1],
        [0, 0, 1],
      ] as const) {
        p.ellipse(cx + lx, cy + ly, 5.2, 3.4, '#fef08a', '#ca8a04', '#ffffff');
        p.line(cx + lx - 1, cy + ly - 2, cx + lx - 1, cy + ly + 2, '#a16207');
        p.rect(cx + lx + flip * 3, cy + ly - 1, 2, 2, '#451a03');
      }
      drawMiniFlag(p, cx + 18, cy - 20, team);
      p.rect(cx - 7, cy + 17, 14, 3, team.flag);
    } else if (defId === 'i_warren') {
      // 2x2 Brood Chamber (64x64): asymmetric 3-spired gothic insect hatchery with projecting horn ridges & egg alcoves
      p.thickLine(cx - 18, cy + 14, cx - 28, cy + 20, '#5c2808');
      p.thickLine(cx + 18, cy + 14, cx + 28, cy + 20, '#5c2808');
      p.thickLine(cx - 20, cy - 2, cx - 28, cy - 10, '#fde68a');
      p.thickLine(cx + 20, cy - 2, cx + 28, cy - 10, '#fde68a');
      p.poly([[cx - 24, cy + 14], [cx - 18, cy - 18], [cx - 6, cy - 8], [cx - 5, cy + 16]], '#92400e', '#451a03', '#d97706');
      p.poly([[cx + 24, cy + 14], [cx + 18, cy - 18], [cx + 6, cy - 8], [cx + 5, cy + 16]], '#92400e', '#451a03', '#d97706');
      p.poly([[cx - 14, cy + 18], [cx - 10, cy - 14], [cx, cy - 27], [cx + 10, cy - 14], [cx + 14, cy + 18]], '#b45309', '#5c2808', '#fbbf24');
      p.line(cx, cy - 26, cx, cy - 4, '#fef08a');
      for (const [ax, ay, rw, rh] of [
        [cx - 15, cy + 3, 4, 5],
        [cx + 15, cy + 3, 4, 5],
        [cx, cy + 10, 5, 6],
      ] as const) {
        p.poly([[ax - rw, ay + rh], [ax - rw, ay], [ax, ay - rh], [ax + rw, ay], [ax + rw, ay + rh]], '#1c0f06');
        p.ellipse(ax, ay + 1, rw - 1.2, rh - 1.8, '#facc15', '#b45309', '#fef9c3');
      }
      p.rect(cx - 6, cy - 13, 12, 3, team.flag);
      drawMiniFlag(p, cx + 18, cy - 22, team);
    } else if (defId === 'i_turret') {
      // 1x1 Venus Fly Trap (32x32): creeping vine roots, stalk, and animated opening/chomping trap maw
      p.thickLine(16, 24, 5, 28, '#14532d');
      p.thickLine(16, 24, 27, 28, '#14532d');
      p.thickLine(16, 22, 6, 18, '#15803d');
      p.thickLine(16, 22, 26, 18, '#15803d');
      p.line(16, 28, 16, 22, '#22c55e');
      if (pose === 'open') {
        p.thickLine(16, 25, 14, 15, '#15803d');
        p.line(17, 24, 15, 15, '#4ade80');
        // Wide-open hinged maw rearing up to bite
        p.poly([[4, 8], [9, 1], [23, 1], [27, 7], [16, 10]], '#16a34a', '#14532d', '#86efac');
        p.poly([[4, 15], [16, 12], [27, 15], [22, 22], [10, 22]], '#15803d', '#052e16', '#4ade80');
        p.poly([[6, 11], [16, 6], [26, 11], [16, 17]], '#dc2626', '#7f1d1d', '#f87171');
        p.set(14, 11, '#fef08a');
        p.set(18, 11, '#fef08a');
        for (let tx = 6; tx <= 25; tx += 4) {
          p.line(tx, 6, tx + 1, 10, '#fef9c3');
          p.line(tx + 1, 16, tx, 12, '#fef9c3');
        }
      } else if (pose === 'snap') {
        p.thickLine(16, 25, 17, 14, '#15803d');
        p.line(17, 24, 18, 14, '#4ade80');
        // Tightly clamped shut spiked Venus Fly Trap lobes!
        p.poly([[6, 12], [10, 5], [23, 5], [28, 12], [17, 13]], '#22c55e', '#14532d', '#bbf7d0');
        p.poly([[6, 13], [17, 12], [28, 13], [23, 20], [11, 20]], '#15803d', '#052e16', '#4ade80');
        p.line(7, 12, 27, 12, '#14532d');
        for (let tx = 8; tx <= 25; tx += 3) {
          p.line(tx, 10, tx + 1, 14, '#fef9c3');
        }
      } else if (pose === 'mid') {
        p.thickLine(16, 25, 16, 14, '#15803d');
        p.line(17, 24, 17, 14, '#4ade80');
        p.poly([[5, 11], [10, 4], [22, 4], [27, 11], [16, 12]], '#16a34a', '#14532d', '#86efac');
        p.poly([[6, 13], [16, 12], [26, 13], [22, 19], [10, 19]], '#15803d', '#052e16', '#4ade80');
        p.poly([[8, 12], [16, 10], [24, 12], [16, 14]], '#dc2626', '#7f1d1d');
        for (let tx = 8; tx <= 24; tx += 4) {
          p.line(tx, 10, tx + 1, 13, '#fef9c3');
        }
      } else {
        p.thickLine(16, 25, 15, 14, '#15803d');
        p.line(17, 24, 16, 14, '#4ade80');
        p.poly([[4, 10], [10, 3], [22, 3], [28, 10], [16, 12]], '#16a34a', '#14532d', '#86efac');
        p.poly([[5, 13], [16, 11], [27, 13], [22, 20], [10, 20]], '#15803d', '#052e16', '#4ade80');
        p.poly([[7, 11], [16, 8], [25, 11], [16, 15]], '#dc2626', '#7f1d1d', '#f87171');
        for (let tx = 7; tx <= 25; tx += 4) {
          p.line(tx, 9, tx + 1, 12, '#fef9c3');
          p.line(tx + 1, 14, tx, 11, '#fef9c3');
        }
      }
      p.rect(14, 25, 4, 3, team.flag);
    } else if (defId === 'i_flickweed') {
      // 1x1 Flickweed (96x96 high-detail): coiled botanical spring-stalk plant with splayed leaves & explosive seed pod
      const canvas = document.createElement('canvas');
      canvas.width = 96;
      canvas.height = 96;
      const g = canvas.getContext('2d')!;
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';

      // Soft ground shadow
      g.fillStyle = 'rgba(10, 20, 10, 0.36)';
      g.beginPath();
      g.ellipse(48, 79, 34, 11, 0, 0, Math.PI * 2);
      g.fill();

      // Loamy root mound & gripping vine tendrils
      g.fillStyle = '#3b2412';
      g.strokeStyle = '#1a0f07';
      g.lineWidth = 2;
      g.beginPath();
      g.ellipse(48, 75, 25, 9, 0, 0, Math.PI * 2);
      g.fill();
      g.stroke();

      g.lineCap = 'round';
      for (const [rx, ry, cx1, cy1] of [
        [20, 81, 34, 73],
        [76, 81, 62, 73],
        [27, 67, 38, 71],
        [69, 67, 58, 71],
      ] as const) {
        g.strokeStyle = '#14532d';
        g.lineWidth = 5;
        g.beginPath();
        g.moveTo(48, 74);
        g.quadraticCurveTo(cx1, cy1, rx, ry);
        g.stroke();
        g.strokeStyle = '#22c55e';
        g.lineWidth = 2.2;
        g.beginPath();
        g.moveTo(48, 74);
        g.quadraticCurveTo(cx1, cy1 - 1, rx, ry);
        g.stroke();
      }

      // Rosette of serrated emerald base leaves
      const drawLeaf = (ang: number, len: number, wid: number, dark: string, light: string) => {
        g.save();
        g.translate(48, 71);
        g.rotate(ang);
        g.beginPath();
        g.moveTo(0, 0);
        g.quadraticCurveTo(len * 0.45, -wid, len, 0);
        g.quadraticCurveTo(len * 0.45, wid, 0, 0);
        g.closePath();
        g.fillStyle = dark;
        g.fill();
        g.strokeStyle = '#052e16';
        g.lineWidth = 1.6;
        g.stroke();
        g.strokeStyle = light;
        g.lineWidth = 1.4;
        g.beginPath();
        g.moveTo(2, 0);
        g.lineTo(len * 0.8, 0);
        g.stroke();
        g.restore();
      };
      drawLeaf(-2.65, 31, 8.5, '#15803d', '#86efac');
      drawLeaf(-0.5, 31, 8.5, '#15803d', '#86efac');
      drawLeaf(2.75, 29, 8.0, '#16a34a', '#bbf7d0');
      drawLeaf(0.4, 29, 8.0, '#16a34a', '#bbf7d0');
      drawLeaf(1.57, 23, 7.5, '#22c55e', '#dcfce7');

      // Team-colored botanical collar & root band
      g.fillStyle = team.flag;
      g.strokeStyle = '#140c06';
      g.lineWidth = 1.8;
      g.beginPath();
      g.roundRect(41, 66, 14, 7, 3);
      g.fill();
      g.stroke();

      // Coiled spring-stalk geometry driven by attack pose
      const isWindup = pose === 'windup';
      const isSnap = pose === 'snap';
      const isRecoil = pose === 'recoil';

      const ctrlX = isWindup ? 21 : isSnap ? 56 : isRecoil ? 54 : 33;
      const ctrlY = isWindup ? 58 : isSnap ? 44 : isRecoil ? 49 : 50;
      const headX = isWindup ? 31 : isSnap ? 63 : isRecoil ? 54 : 49;
      const headY = isWindup ? 38 : isSnap ? 23 : isRecoil ? 29 : 31;
      const headRot = isWindup ? -0.95 : isSnap ? 0.55 : isRecoil ? 0.25 : -0.15;

      // Stalk outer casing + inner spring highlight
      g.strokeStyle = '#052e16';
      g.lineWidth = 9.5;
      g.beginPath();
      g.moveTo(48, 69);
      g.quadraticCurveTo(ctrlX, ctrlY, headX, headY);
      g.stroke();

      g.strokeStyle = '#16a34a';
      g.lineWidth = 6.2;
      g.beginPath();
      g.moveTo(48, 69);
      g.quadraticCurveTo(ctrlX, ctrlY, headX, headY);
      g.stroke();

      g.strokeStyle = isWindup ? '#bef264' : '#4ade80';
      g.lineWidth = 2.6;
      g.beginPath();
      g.moveTo(47, 68);
      g.quadraticCurveTo(ctrlX + 1.5, ctrlY - 1, headX - 1, headY);
      g.stroke();

      // Tension spiral coil rings on stalk
      for (const t of [0.35, 0.58, 0.78]) {
        const omt = 1 - t;
        const px = omt * omt * 48 + 2 * omt * t * ctrlX + t * t * headX;
        const py = omt * omt * 69 + 2 * omt * t * ctrlY + t * t * headY;
        g.fillStyle = isWindup ? '#fde047' : '#86efac';
        g.beginPath();
        g.arc(px, py, 2.2, 0, Math.PI * 2);
        g.fill();
      }

      // Pod Head (swollen ribbed seed capsule or flared open firing calyx)
      g.save();
      g.translate(headX, headY);
      g.rotate(headRot);

      if (isSnap || isRecoil) {
        // Flared open seed husk petals after catapult flick!
        const flare = isSnap ? 0.72 : 0.45;
        for (const s of [-1, 1]) {
          g.save();
          g.rotate(s * flare);
          g.fillStyle = '#a16207';
          g.strokeStyle = '#422006';
          g.lineWidth = 1.6;
          g.beginPath();
          g.moveTo(0, 4);
          g.quadraticCurveTo(s * 7, -6, s * 3, -17);
          g.quadraticCurveTo(0, -10, 0, 4);
          g.fill();
          g.stroke();
          g.restore();
        }
        g.fillStyle = isSnap ? '#fef08a' : '#eab308';
        g.beginPath();
        g.arc(0, -5, isSnap ? 5.5 : 3.5, 0, Math.PI * 2);
        g.fill();
      } else {
        // Closed / tautly swelling golden-russet seed pod cradling a glowing seed
        g.fillStyle = '#ca8a04';
        g.strokeStyle = '#451a03';
        g.lineWidth = 2;
        g.beginPath();
        g.ellipse(0, -4, 10.5, 13.5, 0, 0, Math.PI * 2);
        g.fill();
        g.stroke();

        // Dark pod ribs & glowing central seam
        g.strokeStyle = '#713f12';
        g.lineWidth = 1.6;
        g.beginPath();
        g.moveTo(-5, -14);
        g.quadraticCurveTo(-7, -4, -4, 6);
        g.moveTo(5, -14);
        g.quadraticCurveTo(7, -4, 4, 6);
        g.stroke();

        g.fillStyle = isWindup ? '#fef08a' : '#fde047';
        g.beginPath();
        g.ellipse(0, -6, isWindup ? 4.4 : 3.4, 7.2, 0, 0, Math.PI * 2);
        g.fill();

        // Bristled green calyx cup at base of pod
        g.fillStyle = '#15803d';
        g.strokeStyle = '#052e16';
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(-10, 2);
        g.quadraticCurveTo(0, 12, 10, 2);
        g.lineTo(6, -3);
        g.lineTo(0, 3);
        g.lineTo(-6, -3);
        g.closePath();
        g.fill();
        g.stroke();
      }
      g.restore();

      return { canvas, w: 96, h: 96 };
    } else if (defId === 'i_citadel') {
      // 2x2 Dung Beetle Pit (64x64): jagged hexagonal earth-and-basalt quarry pit with giant twin scarab horns & stacked dung boulders
      p.poly(
        [
          [cx - 27, cy + 6],
          [cx - 22, cy - 19],
          [cx, cy - 25],
          [cx + 22, cy - 19],
          [cx + 27, cy + 6],
          [cx + 18, cy + 23],
          [cx - 18, cy + 23],
        ],
        '#78350f',
        '#451a03',
        '#b45309'
      );
      p.poly(
        [
          [cx - 18, cy + 5],
          [cx - 14, cy - 13],
          [cx + 14, cy - 13],
          [cx + 18, cy + 5],
          [cx + 11, cy + 16],
          [cx - 11, cy + 16],
        ],
        '#291509',
        '#140a04'
      );
      p.poly([[cx - 11, cy + 7], [cx + 11, cy + 7], [cx + 8, cy + 15], [cx - 8, cy + 15]], '#65a30d', '#365314', '#bef264');
      p.thickLine(cx - 20, cy + 15, cx - 29, cy + 2, '#d97706');
      p.thickLine(cx - 29, cy + 2, cx - 25, cy - 11, '#fef3c7');
      p.thickLine(cx + 20, cy + 15, cx + 29, cy + 2, '#d97706');
      p.thickLine(cx + 29, cy + 2, cx + 25, cy - 11, '#fef3c7');
      p.ellipse(cx + 7, cy + 3, 6.2, 5.5, '#854d0e', '#451a03', '#ca8a04');
      p.ellipse(cx - 7, cy + 3, 5.6, 5.0, '#6b4c10', '#3f2806', '#a16207');
      p.ellipse(cx, cy - 4, 5.2, 4.7, '#92540f', '#451a03', '#eab308');
      p.set(cx - 1, cy - 6, '#fef08a');
      p.set(cx + 6, cy + 1, '#fde047');
      p.set(cx - 7, cy + 1, '#ca8a04');
      p.rect(cx - 8, cy + 19, 16, 3, team.flag);
      drawMiniFlag(p, cx + 19, cy - 20, team);
    } else if (defId === 'i_spire') {
      // 3x3 Arachnid Den (96x96): natural layered desert sandstone & shale rock burrow surrounded by sun-bleached bones
      // Worn sandy desert apron around the burrow entrance
      p.ellipse(cx, cy + 25, 42, 16, '#8a7250', '#5c492f', '#a68c67');
      p.ellipse(cx, cy + 26, 26, 10, '#6e583b', '#473723');

      // Main natural stratified sandstone & desert rock outcrop mound
      p.poly(
        [
          [cx - 43, cy + 20],
          [cx - 39, cy + 1],
          [cx - 26, cy - 16],
          [cx - 6, cy - 24],
          [cx + 12, cy - 22],
          [cx + 31, cy - 11],
          [cx + 41, cy + 5],
          [cx + 43, cy + 21],
          [cx + 22, cy + 31],
          [cx - 22, cy + 31],
        ],
        '#5c4f42',
        '#29221b',
        '#857564'
      );

      // Upper weathered sandstone strata & stepped rock ledges (clean natural rock cap, no scorpion tail)
      p.poly(
        [
          [cx - 32, cy + 4],
          [cx - 25, cy - 14],
          [cx - 8, cy - 23],
          [cx + 12, cy - 20],
          [cx + 29, cy - 8],
          [cx + 32, cy + 6],
          [cx + 14, cy + 12],
          [cx - 14, cy + 12],
        ],
        '#6e5f50',
        '#382f27',
        '#9c8b78'
      );
      p.poly(
        [[cx - 16, cy - 15], [cx - 5, cy - 25], [cx + 9, cy - 22], [cx + 16, cy - 13], [cx + 2, cy - 10]],
        '#7d6d5c',
        '#473d33',
        '#ad9b86'
      );
      p.line(cx - 28, cy - 3, cx - 10, cy - 6, '#3b3229');
      p.line(cx + 8, cy - 7, cx + 26, cy - 2, '#3b3229');
      p.line(cx - 22, cy - 11, cx + 18, cy - 12, '#a89784');

      // Sculpted sandstone & dark-shale flanking outcrop spurs framing the cave entrance
      p.poly(
        [[cx - 38, cy + 23], [cx - 33, cy + 4], [cx - 19, cy + 2], [cx - 15, cy + 25], [cx - 26, cy + 30]],
        '#4f4338',
        '#241e18',
        '#7d6e5e'
      );
      p.poly(
        [[cx + 15, cy + 25], [cx + 19, cy + 2], [cx + 33, cy + 4], [cx + 38, cy + 23], [cx + 26, cy + 30]],
        '#4f4338',
        '#241e18',
        '#7d6e5e'
      );

      // Natural overhanging cave brow & deep shadowed scorpion burrow opening
      p.poly(
        [[cx - 18, cy + 27], [cx - 15, cy + 9], [cx - 4, cy + 3], [cx + 4, cy + 3], [cx + 15, cy + 9], [cx + 18, cy + 27]],
        '#14100d',
        '#2e251e'
      );
      p.poly([[cx - 11, cy + 27], [cx - 9, cy + 14], [cx, cy + 10], [cx + 9, cy + 14], [cx + 11, cy + 27]], '#090705');
      p.line(cx - 14, cy + 9, cx, cy + 3, '#8a7a68');
      p.line(cx, cy + 3, cx + 14, cy + 9, '#8a7a68');

      // Sun-bleached desert bones scattered around the den apron & burrow mouth
      // Left: half-buried ribcage spine & curved bleached ribs
      p.line(cx - 29, cy + 29, cx - 18, cy + 27, '#d6cbb5');
      for (let r = 0; r < 3; r++) {
        const rx = cx - 27 + r * 4;
        p.line(rx, cy + 28, rx - 1, cy + 24, '#f5f0e1');
        p.line(rx, cy + 28, rx + 2, cy + 31, '#e7dec8');
      }
      // Left-center & right-center: scattered leg bones with joint knobs
      p.line(cx - 16, cy + 32, cx - 7, cy + 33, '#f5f0e1');
      p.ellipse(cx - 16, cy + 32, 1.5, 1.5, '#e7dec8', '#9e8f75');
      p.ellipse(cx - 7, cy + 33, 1.4, 1.4, '#e7dec8', '#9e8f75');

      p.line(cx + 6, cy + 31, cx + 15, cy + 28, '#f5f0e1');
      p.ellipse(cx + 6, cy + 31, 1.4, 1.4, '#e7dec8', '#9e8f75');
      p.ellipse(cx + 15, cy + 28, 1.5, 1.5, '#e7dec8', '#9e8f75');

      // Right: bleached desert skull with dark eye sockets & horns/jaw
      p.ellipse(cx + 26, cy + 27, 4.4, 3.6, '#f5f0e1', '#b8ab92', '#ffffff');
      p.ellipse(cx + 29, cy + 29, 2.4, 1.8, '#e7dec8', '#9e8f75');
      p.set(cx + 25, cy + 26, '#1c1917');
      p.set(cx + 28, cy + 26, '#1c1917');
      p.line(cx + 24, cy + 24, cx + 21, cy + 21, '#d6cbb5');
      p.line(cx + 27, cy + 24, cx + 28, cy + 20, '#d6cbb5');

      // Small desert pebbles & arid scrub tufts around perimeter
      p.ellipse(cx - 34, cy + 27, 3.4, 2.2, '#756656', '#332b23', '#a3927e');
      p.ellipse(cx + 34, cy + 28, 3.2, 2.0, '#6e5f50', '#332b23', '#998976');
      p.line(cx - 36, cy + 23, cx - 39, cy + 17, '#5a6e32');
      p.line(cx + 36, cy + 23, cx + 39, cy + 17, '#5a6e32');

      drawGroundBanner(p, cx - 33, cy - 8, team);
      drawGroundBanner(p, cx + 25, cy - 8, team);
    } else if (defId === 'i_tunnel') {
      // 2x2 Tunnel Mound (64x64): stepped cathedral termite clay spires with hollow chimney vents & flaring buttress roots
      p.poly([[cx - 28, cy + 18], [cx - 12, cy + 2], [cx - 6, cy + 20]], '#926d33', '#5c4014', '#d6b376');
      p.poly([[cx + 28, cy + 18], [cx + 12, cy + 2], [cx + 6, cy + 20]], '#926d33', '#5c4014', '#d6b376');
      p.poly([[cx - 26, cy - 6], [cx - 10, cy - 8], [cx - 12, cy + 10]], '#b58d4c', '#5c4014', '#e5c17d');
      p.poly([[cx - 16, cy + 20], [cx - 11, cy - 18], [cx - 4, cy - 26], [cx + 5, cy - 26], [cx + 12, cy - 16], [cx + 17, cy + 20]], '#d6b376', '#785722', '#f3d8a3');
      p.poly([[cx - 22, cy + 14], [cx - 19, cy - 13], [cx - 11, cy - 13], [cx - 9, cy + 14]], '#b58d4c', '#5c4014', '#e5c17d');
      p.poly([[cx + 9, cy + 14], [cx + 12, cy - 11], [cx + 20, cy - 11], [cx + 23, cy + 14]], '#b58d4c', '#5c4014', '#e5c17d');
      p.ellipse(cx, cy - 22, 4.5, 2.8, '#0d0905');
      p.ellipse(cx - 15, cy - 11, 3.2, 2.0, '#0d0905');
      p.ellipse(cx + 16, cy - 9, 3.2, 2.0, '#0d0905');
      p.poly([[cx - 8, cy + 21], [cx - 6, cy + 8], [cx, cy + 5], [cx + 6, cy + 8], [cx + 8, cy + 21]], '#0d0905');
      p.set(cx - 3, cy + 12, '#facc15');
      p.set(cx + 3, cy + 12, '#facc15');
      drawMiniFlag(p, cx + 17, cy - 22, team);
    } else if (defId === 'i_pond') {
      // 2x2 Dragonfly Pond (64x64): irregular marsh pool with jutting wooden root pier, stepping stones, reeds & perched dragonfly
      p.poly(
        [
          [cx - 27, cy - 4],
          [cx - 18, cy - 21],
          [cx + 6, cy - 23],
          [cx + 25, cy - 12],
          [cx + 27, cy + 8],
          [cx + 14, cy + 22],
          [cx - 10, cy + 21],
          [cx - 25, cy + 12],
        ],
        '#3f6212',
        '#1a2e05',
        '#65a30d'
      );
      p.poly(
        [
          [cx - 21, cy - 2],
          [cx - 14, cy - 15],
          [cx + 5, cy - 17],
          [cx + 20, cy - 8],
          [cx + 21, cy + 7],
          [cx + 10, cy + 16],
          [cx - 9, cy + 15],
          [cx - 20, cy + 8],
        ],
        '#0891b2',
        '#164e63',
        '#22d3ee'
      );
      p.poly([[cx - 12, cy - 4], [cx + 4, cy - 11], [cx + 14, cy - 2], [cx + 8, cy + 9], [cx - 8, cy + 8]], '#22d3ee', '#0e7490', '#a5f3fc');
      p.rect(cx - 24, cy + 2, 13, 4, '#78350f', '#451a03');
      p.line(cx - 24, cy + 2, cx - 12, cy + 2, '#d97706');
      p.ellipse(cx + 14, cy + 13, 5, 3.5, '#78716c', '#44403c', '#d6d3d1');
      p.ellipse(cx - 7, cy + 7, 5.8, 4.2, '#22c55e', '#15803d', '#86efac');
      p.ellipse(cx + 10, cy - 4, 5.2, 3.6, '#22c55e', '#15803d', '#86efac');
      p.set(cx + 10, cy - 5, '#f472b6');
      p.set(cx + 11, cy - 4, '#fbcfe8');
      p.line(cx - 10, cy - 5, cx + 2, cy - 5, '#e0f2fe');
      p.line(cx - 9, cy - 1, cx + 1, cy - 1, '#bae6fd');
      p.line(cx - 4, cy - 7, cx - 4, cy + 6, '#0284c7');
      p.rect(cx - 5, cy - 8, 3, 2, '#facc15');
      p.line(cx - 22, cy + 8, cx - 23, cy - 12, '#4d7c0f');
      p.rect(cx - 24, cy - 15, 2, 5, '#78350f');
      p.line(cx + 21, cy + 10, cx + 22, cy - 10, '#4d7c0f');
      p.rect(cx + 21, cy - 13, 2, 5, '#78350f');
      drawMiniFlag(p, cx + 16, cy + 10, team);
    } else {
      // i_amber (4x4 = 128x128): glowing golden-amber rock monolith without grey plates — outer amber pieces
      // break away piece-by-piece and the amber formation shrinks down small until Queen Bee breaks out!
      const monStage = pose.startsWith('stage_') ? Math.max(0, Math.min(7, Number(pose.slice(6)) || 0)) : -1;
      const shrink = monStage >= 0 ? monStage / 7 : 0;

      // Rich dark fossilized resin pedestal (shrinks alongside the amber formation as it is mined)
      const baseSc = monStage >= 0 ? 1.0 - shrink * 0.44 : 1.0;
      p.poly(
        [
          [cx - Math.round(54 * baseSc), cy + Math.round(35 * baseSc)],
          [cx - Math.round(46 * baseSc), cy + Math.round(5 * baseSc)],
          [cx - Math.round(24 * baseSc), cy + Math.round(13 * baseSc)],
          [cx + Math.round(24 * baseSc), cy + Math.round(12 * baseSc)],
          [cx + Math.round(47 * baseSc), cy + Math.round(4 * baseSc)],
          [cx + Math.round(54 * baseSc), cy + Math.round(35 * baseSc)],
          [cx + Math.round(28 * baseSc), cy + Math.round(47 * baseSc)],
          [cx - Math.round(28 * baseSc), cy + Math.round(47 * baseSc)],
        ],
        '#78350f',
        '#451a03',
        '#b45309'
      );
      p.poly(
        [
          [cx - Math.round(45 * baseSc), cy + Math.round(27 * baseSc)],
          [cx - Math.round(39 * baseSc), cy + Math.round(8 * baseSc)],
          [cx + Math.round(39 * baseSc), cy + Math.round(8 * baseSc)],
          [cx + Math.round(45 * baseSc), cy + Math.round(27 * baseSc)],
          [cx + Math.round(22 * baseSc), cy + Math.round(38 * baseSc)],
          [cx - Math.round(22 * baseSc), cy + Math.round(38 * baseSc)],
        ],
        '#92400e',
        '#451a03',
        '#d97706'
      );

      // Outer amber rock spires/chunks breaking off stage-by-stage as workers mine the deposit
      if (monStage < 2) {
        p.poly([[cx - 42, cy + 26], [cx - 51, cy - 10], [cx - 34, cy - 32], [cx - 18, cy + 20]], '#b45309', '#78350f', '#fbbf24');
      }
      if (monStage < 3) {
        p.poly([[cx + 18, cy + 20], [cx + 34, cy - 30], [cx + 51, cy - 8], [cx + 42, cy + 26]], '#b45309', '#78350f', '#fbbf24');
      }
      if (monStage < 4) {
        p.poly([[cx - 32, cy + 32], [cx - 36, cy - 3], [cx - 22, cy - 16], [cx - 14, cy + 26]], '#d97706', '#92400e', '#fde047');
      }
      if (monStage < 5) {
        p.poly([[cx + 14, cy + 26], [cx + 22, cy - 16], [cx + 37, cy - 2], [cx + 32, cy + 32]], '#d97706', '#92400e', '#fde047');
      }
      if (monStage >= 0 && monStage < 1) {
        // Upper amber crown facet chipped away first
        p.poly([[cx - 14, cy - 34], [cx - 4, cy - 58], [cx + 10, cy - 54], [cx + 18, cy - 32]], '#f59e0b', '#92400e', '#fef08a');
      }
      if (monStage >= 0 && monStage < 6) {
        // Lower amber rim facets chipped away near the end
        p.poly([[cx - 20, cy + 30], [cx - 14, cy + 12], [cx + 14, cy + 12], [cx + 20, cy + 30]], '#b45309', '#78350f', '#f59e0b');
      }

      // Central amber crystal core smoothly shrinks down small around Queen Bee as mining progresses
      const aW = monStage >= 0 ? 1 - shrink * 0.52 : 1;
      const aH = monStage >= 0 ? 1 - shrink * 0.56 : 1;
      p.poly(
        [
          [cx - Math.round(28 * aW), cy + Math.round(28 * aH)],
          [cx - Math.round(31 * aW), cy - Math.round(15 * aH)],
          [cx - Math.round(11 * aW), cy - Math.round(52 * aH)],
          [cx + Math.round(10 * aW), cy - Math.round(52 * aH)],
          [cx + Math.round(31 * aW), cy - Math.round(15 * aH)],
          [cx + Math.round(28 * aW), cy + Math.round(28 * aH)],
        ],
        '#d97706',
        '#92400e',
        '#fde047'
      );
      p.poly(
        [
          [cx - Math.round(20 * aW), cy + Math.round(20 * aH)],
          [cx - Math.round(21 * aW), cy - Math.round(12 * aH)],
          [cx, cy - Math.round(42 * aH)],
          [cx + Math.round(19 * aW), cy - Math.round(12 * aH)],
          [cx + Math.round(18 * aW), cy + Math.round(20 * aH)],
        ],
        monStage >= 4 ? '#fbbf24' : '#f59e0b',
        '#b45309',
        '#fef08a'
      );
      p.line(cx - Math.round(18 * aW), cy - Math.round(14 * aH), cx - 2, cy - Math.round(40 * aH), '#ffffff');
      p.line(cx - 2, cy - Math.round(40 * aH), cx + Math.round(17 * aW), cy - Math.round(14 * aH), '#fef9c3');

      // Fossilized Queen Bee encased inside the amber crystal, growing more exposed as amber shrinks away
      p.ellipse(cx - 9, cy - 11, 12, 4.8, '#fef9c3', '#fde68a');
      p.ellipse(cx + 10, cy - 11, 12, 4.8, '#fef9c3', '#fde68a');
      p.ellipse(cx + 1, cy + 3, 16, 9.8, '#292524', '#0c0a09', '#451a03');
      p.rect(cx - 6, cy + 1, 3, 6, '#facc15');
      p.rect(cx + 0, cy + 1, 3, 6, '#facc15');
      p.rect(cx + 6, cy + 1, 3, 6, '#facc15');
      p.ellipse(cx + 15, cy + 1, 5.2, 4.6, '#1c1917', '#09090b', '#44403c');
      p.set(cx + 15, cy - 4, '#fde047');

      if (monStage === 7) {
        // Final fracture cracks across the shrunken amber core right before Queen Bee bursts out!
        p.line(cx - 12, cy - 16, cx - 1, cy - 1, '#ffffff');
        p.line(cx + 11, cy - 14, cx + 2, cy + 4, '#ffffff');
        p.line(cx - 10, cy + 9, cx + 10, cy + 11, '#fef08a');
      }

      drawTorch(p, cx - 35, cy + 16);
      drawTorch(p, cx + 35, cy + 16);
      drawGroundBanner(p, cx + 31, cy - 22, team);
    }
  } else if (race === 'reptiles') {
    if (defId === 'r_hq') {
      // 3x3 Sun Temple (96x96): ancient weathered mossy grey stepped pyramid temple overgrown with forest moss & vines,
      // worn stone stairway, carved stone serpent balustrades, small shaded upper sanctuary & quiet stone sun relief
      p.poly(
        [
          [cx - 43, cy + 28],
          [cx - 38, cy - 8],
          [cx + 38, cy - 8],
          [cx + 43, cy + 28],
          [cx + 27, cy + 37],
          [cx - 27, cy + 37],
        ],
        '#57534e',
        '#292524',
        '#a8a29e'
      );
      // Lower weathered grey stone pyramid tier
      p.poly(
        [
          [cx - 37, cy + 23],
          [cx - 34, cy - 14],
          [cx + 34, cy - 14],
          [cx + 37, cy + 23],
          [cx + 22, cy + 32],
          [cx - 22, cy + 32],
        ],
        '#78716c',
        '#44403c',
        '#d6d3d1'
      );
      // Middle stepped grey stone pyramid tier
      p.poly(
        [
          [cx - 29, cy + 9],
          [cx - 26, cy - 22],
          [cx + 26, cy - 22],
          [cx + 29, cy + 9],
        ],
        '#57534e',
        '#292524',
        '#a8a29e'
      );
      p.poly(
        [
          [cx - 26, cy + 6],
          [cx - 23, cy - 20],
          [cx + 23, cy - 20],
          [cx + 26, cy + 6],
        ],
        '#78716c',
        '#44403c',
        '#d6d3d1'
      );
      // Upper grey limestone temple sanctum
      p.poly(
        [
          [cx - 18, cy - 6],
          [cx - 15, cy - 30],
          [cx + 15, cy - 30],
          [cx + 18, cy - 6],
        ],
        '#57534e',
        '#292524',
        '#a8a29e'
      );
      p.poly(
        [
          [cx - 14, cy - 8],
          [cx - 12, cy - 27],
          [cx + 12, cy - 27],
          [cx + 14, cy - 8],
        ],
        '#78716c',
        '#44403c',
        '#d6d3d1'
      );
      // Weathered stone masonry joints & cracks
      for (const jy of [cy - 17, cy - 3, cy + 11, cy + 21]) {
        p.line(cx - 27, jy, cx + 27, jy, '#292524');
      }
      p.line(cx - 20, cy - 12, cx - 17, cy - 3, '#292524');
      p.line(cx + 18, cy + 2, cx + 21, cy + 11, '#292524');
      // Lush natural velvet moss cushions & hanging jungle vines draped over the grey pyramid stone
      p.poly([[cx - 42, cy + 22], [cx - 38, cy + 4], [cx - 26, cy + 12], [cx - 29, cy + 29]], '#14532d', '#052e16', '#4d7c0f');
      p.poly([[cx + 42, cy + 22], [cx + 38, cy + 4], [cx + 26, cy + 12], [cx + 29, cy + 29]], '#14532d', '#052e16', '#4d7c0f');
      p.poly([[cx - 32, cy - 6], [cx - 28, cy - 18], [cx - 19, cy - 12], [cx - 22, cy + 1]], '#365314', '#1a2e05', '#65a30d');
      p.poly([[cx + 32, cy - 6], [cx + 28, cy - 18], [cx + 19, cy - 12], [cx + 22, cy + 1]], '#365314', '#1a2e05', '#65a30d');
      p.ellipse(cx - 15, cy - 25, 5, 3.4, '#365314', '#14532d', '#65a30d');
      p.ellipse(cx + 14, cy - 22, 4.5, 3.0, '#15803d', '#052e16', '#4ade80');
      p.line(cx - 24, cy - 12, cx - 25, cy + 10, '#365314');
      p.line(cx + 23, cy - 14, cx + 24, cy + 6, '#15803d');
      p.line(cx - 18, cy + 11, cx - 19, cy + 24, '#4d7c0f');
      // Subtle weathered carved sun-disc stone relief on summit shrine
      p.ellipse(cx, cy - 18, 7.2, 6.0, '#57534e', '#292524', '#a8a29e');
      p.ellipse(cx, cy - 18, 4.0, 3.4, '#a16207', '#78350f', '#eab308');
      // Worn central grey stone stairway & moss-spotted stone serpent balustrades
      p.poly(
        [
          [cx - 11, cy - 3],
          [cx + 11, cy - 3],
          [cx + 16, cy + 35],
          [cx - 16, cy + 35],
        ],
        '#78716c',
        '#292524',
        '#d6d3d1'
      );
      for (let s = 0; s < 6; s++) {
        const sy = cy + 1 + s * 5;
        const sw = 9 + s;
        p.line(cx - sw, sy, cx + sw, sy, '#292524');
        p.line(cx - sw, sy + 1, cx + sw, sy + 1, '#a8a29e');
      }
      p.thickLine(cx - 11, cy - 2, cx - 16, cy + 33, '#57534e');
      p.thickLine(cx + 11, cy - 2, cx + 16, cy + 33, '#57534e');
      p.ellipse(cx - 16, cy + 33, 4.2, 3.2, '#78716c', '#292524', '#a8a29e');
      p.ellipse(cx + 16, cy + 33, 4.2, 3.2, '#78716c', '#292524', '#a8a29e');
      p.set(cx - 17, cy + 32, '#4d7c0f');
      p.set(cx + 17, cy + 32, '#4d7c0f');
      // Deep shadowed inner temple sanctum doorway with quiet ember fire
      p.poly([[cx - 8, cy + 34], [cx - 6, cy + 19], [cx, cy + 16], [cx + 6, cy + 19], [cx + 8, cy + 34]], '#141210', '#09090b');
      p.ellipse(cx, cy + 29, 3.2, 2.2, '#d97706', '#7c2d12', '#fde047');
      drawStonePedestal(p, 12, ph - 11);
      drawStonePedestal(p, pw - 13, ph - 11);
      drawGroundBanner(p, cx - 34, cy - 22, team);
      drawGroundBanner(p, cx + 25, cy - 22, team);
      drawPixelCrown(p, cx, 2);
    } else if (defId === 'r_supply') {
      // 2x2 Egg Clutch (64x64): natural forest-floor mossy earth & twig nest tucked under wild ferns,
      // cradling 5 natural mottled parchment & sage-olive reptile eggs
      for (const [fx, fy, tx, ty] of [
        [-14, -13, -27, -23],
        [14, -13, 27, -23],
        [-20, 0, -29, -3],
        [20, 0, 29, -3],
        [-16, 13, -27, 21],
        [16, 13, 27, 21],
        [0, 17, 0, 25],
      ] as const) {
        p.poly(
          [
            [cx + fx, cy + fy - 3],
            [cx + tx, cy + ty],
            [cx + fx, cy + fy + 4],
          ],
          '#14532d',
          '#052e16',
          '#4d7c0f'
        );
        p.line(cx + fx, cy + fy, cx + tx, cy + ty, '#65a30d');
      }
      // Irregular muddy earth & mossy twig nest rim
      p.poly(
        [
          [cx - 25, cy + 3],
          [cx - 20, cy - 15],
          [cx, cy - 19],
          [cx + 20, cy - 15],
          [cx + 25, cy + 3],
          [cx + 18, cy + 18],
          [cx, cy + 22],
          [cx - 18, cy + 18],
        ],
        '#5c381c',
        '#291509',
        '#8c5a32'
      );
      p.poly(
        [
          [cx - 18, cy + 2],
          [cx - 14, cy - 11],
          [cx + 14, cy - 11],
          [cx + 18, cy + 2],
          [cx + 12, cy + 13],
          [cx - 12, cy + 13],
        ],
        '#291707',
        '#140a03',
        '#78350f'
      );
      p.line(cx - 15, cy - 5, cx + 15, cy + 6, '#854d0e');
      p.line(cx - 14, cy + 8, cx + 15, cy - 6, '#3f6212');
      p.ellipse(cx - 20, cy + 11, 4.5, 3.2, '#57534e', '#292524', '#a8a29e');
      p.ellipse(cx + 19, cy + 12, 4.2, 3.0, '#57534e', '#292524', '#a8a29e');
      p.ellipse(cx - 19, cy - 9, 4.0, 2.8, '#365314', '#1a2e05', '#65a30d');
      // 5 natural mottled earthy/sage reptile eggs
      for (const [ex, ey, rxE, ryE, shell, shade, spot] of [
        [-8, -5, 4.8, 6.4, '#fef3c7', '#a8a29e', '#4d7c0f'],
        [8, -5, 4.8, 6.4, '#e7e5e4', '#78716c', '#365314'],
        [-11, 4, 5.2, 6.8, '#f5f5f4', '#78716c', '#65a30d'],
        [10, 4, 5.2, 6.8, '#fef3c7', '#a16207', '#3f6212'],
        [0, 3, 5.8, 7.6, '#fafaf9', '#a8a29e', '#4d7c0f'],
      ] as const) {
        p.ellipse(cx + ex, cy + ey, rxE, ryE, shell, shade, '#ffffff');
        p.set(cx + ex - 1, cy + ey - 2, spot);
        p.set(cx + ex + 2, cy + ey + 1, spot);
        p.set(cx + ex - 2, cy + ey + 2, spot);
      }
      p.line(cx - 2, cy + 1, cx, cy + 3, '#57534e');
      p.line(cx, cy + 3, cx + 2, cy + 1, '#57534e');
      p.rect(cx - 7, cy + 16, 14, 3, team.flag);
      drawMiniFlag(p, cx + 18, cy - 20, team);
    } else if (defId === 'r_sanctum') {
      // 2x2 Swamp Lair (64x64): authentic murky bayou bog with muddy peat banks, olive-brown swamp water,
      // floating duckweed algae, gnarled cypress roots, rotting mossy log, reeds & dark boulder lair entrance
      // Muddy peat & wet moss swamp shoreline
      p.poly(
        [
          [cx - 28, cy + 5],
          [cx - 25, cy - 13],
          [cx - 4, cy - 22],
          [cx + 22, cy - 15],
          [cx + 28, cy + 6],
          [cx + 19, cy + 22],
          [cx - 20, cy + 22],
        ],
        '#3f2e1d',
        '#1f140a',
        '#5c4328'
      );
      // Murky dark olive-brown bog pool (natural swamp water, zero neon cyan!)
      p.poly(
        [
          [cx - 23, cy + 8],
          [cx - 20, cy - 6],
          [cx + 19, cy - 7],
          [cx + 23, cy + 8],
          [cx + 15, cy + 19],
          [cx - 16, cy + 19],
        ],
        '#1e3a24',
        '#0e1c11',
        '#365314'
      );
      p.poly(
        [
          [cx - 18, cy + 9],
          [cx - 14, cy + 1],
          [cx + 15, cy + 1],
          [cx + 18, cy + 9],
          [cx + 10, cy + 16],
          [cx - 12, cy + 16],
        ],
        '#2b4728',
        '#172916',
        '#4d7c0f'
      );
      // Floating algae / duckweed patches & subtle muddy water ripples
      p.ellipse(cx - 13, cy + 12, 5.2, 2.8, '#4d7c0f', '#365314', '#65a30d');
      p.ellipse(cx + 14, cy + 13, 4.8, 2.6, '#3f6212', '#1a2e05', '#65a30d');
      p.ellipse(cx + 18, cy + 8, 4.5, 2.8, '#15803d', '#052e16', '#4ade80');
      p.line(cx - 6, cy + 12, cx + 6, cy + 12, '#4d7c0f');
      p.line(cx - 3, cy + 15, cx + 4, cy + 15, '#3f6212');
      // Sunken rotting mossy log on left shoreline & cypress knees
      p.thickLine(cx - 24, cy + 13, cx - 12, cy + 4, '#451a03');
      p.line(cx - 22, cy + 11, cx - 14, cy + 5, '#4d7c0f');
      p.line(cx + 22, cy + 12, cx + 25, cy + 5, '#5c381c');
      // Tall wild cattail reeds & swamp grass around banks
      for (const [rxS, ryTop, hasHead] of [
        [-24, -14, true],
        [-20, -17, false],
        [21, -15, true],
        [24, -11, false],
        [-26, -3, false],
      ] as const) {
        p.line(cx + rxS, cy + 6, cx + rxS - 1, cy + ryTop, '#365314');
        if (hasHead) {
          p.rect(cx + rxS - 2, cy + ryTop - 2, 2, 5, '#78350f');
        }
      }
      // Natural mossy boulders & dark root-tangled mud hollow den at north bank
      p.poly(
        [
          [cx - 20, cy + 5],
          [cx - 18, cy - 11],
          [cx - 6, cy - 18],
          [cx + 8, cy - 18],
          [cx + 19, cy - 9],
          [cx + 20, cy + 5],
        ],
        '#57534e',
        '#292524',
        '#78716c'
      );
      p.poly([[cx - 17, cy - 5], [cx - 11, cy - 16], [cx + 2, cy - 17], [cx + 6, cy - 9]], '#365314', '#14532d', '#65a30d');
      p.poly([[cx + 5, cy - 14], [cx + 15, cy - 12], [cx + 19, cy - 3], [cx + 8, cy - 3]], '#3f6212', '#1a2e05', '#4d7c0f');
      // Dark shadowed submerged gator & snake burrow mouth with subtle eyes glinting inside
      p.poly([[cx - 13, cy + 6], [cx - 10, cy - 4], [cx + 10, cy - 4], [cx + 13, cy + 6]], '#0c0a09');
      p.set(cx - 4, cy + 0, '#eab308');
      p.set(cx + 3, cy + 0, '#eab308');
      // Hanging willow moss strands & gnarly cypress roots framing the den
      p.line(cx - 8, cy - 5, cx - 9, cy + 2, '#4d7c0f');
      p.line(cx + 7, cy - 5, cx + 8, cy + 2, '#365314');
      p.thickLine(cx - 14, cy + 4, cx - 21, cy + 11, '#5c381c');
      p.thickLine(cx + 14, cy + 4, cx + 21, cy + 11, '#5c381c');
      p.rect(cx - 5, cy - 19, 10, 3, team.flag);
      drawMiniFlag(p, cx + 19, cy - 20, team);
    } else if (defId === 'r_turret') {
      // 1x1 Egg Launcher (96x96 high-detail): mossy granite base, timber & iron catapult,
      // twisted rope torsion coil, woven twig nest with spotted eggs, and optional loaded sling egg
      const canvas = document.createElement('canvas');
      canvas.width = 96;
      canvas.height = 96;
      const g = canvas.getContext('2d')!;
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';

      const drawSpottedEgg = (
        ex: number,
        ey: number,
        rx: number,
        ry: number,
        rot: number,
        cLight: string,
        cMid: string,
        cDark: string,
        spots: readonly [number, number, number, string][],
        withCrackle = false
      ) => {
        g.save();
        g.translate(ex, ey);
        g.rotate(rot);
        const pathEgg = () => {
          g.beginPath();
          g.moveTo(0, -ry);
          g.bezierCurveTo(rx * 0.78, -ry * 0.94, rx * 1.06, -ry * 0.18, rx * 0.98, ry * 0.34);
          g.bezierCurveTo(rx * 0.9, ry * 0.86, rx * 0.48, ry, 0, ry);
          g.bezierCurveTo(-rx * 0.48, ry, -rx * 0.9, ry * 0.86, -rx * 0.98, ry * 0.34);
          g.bezierCurveTo(-rx * 1.06, -ry * 0.18, -rx * 0.78, -ry * 0.94, 0, -ry);
          g.closePath();
        };
        const grad = g.createRadialGradient(-rx * 0.32, -ry * 0.35, 1, 0, ry * 0.1, ry * 1.25);
        grad.addColorStop(0, cLight);
        grad.addColorStop(0.55, cMid);
        grad.addColorStop(1, cDark);
        pathEgg();
        g.fillStyle = grad;
        g.fill();

        g.save();
        pathEgg();
        g.clip();
        for (const [sx, sy, sr, scol] of spots) {
          g.fillStyle = scol;
          g.beginPath();
          g.ellipse(sx * rx, sy * ry, sr * rx, sr * rx * 0.78, sx + sy, 0, Math.PI * 2);
          g.fill();
        }
        if (withCrackle) {
          g.strokeStyle = 'rgba(249, 115, 22, 0.85)';
          g.lineWidth = 1.2;
          g.beginPath();
          g.moveTo(-rx * 0.35, -ry * 0.1);
          g.lineTo(rx * 0.08, ry * 0.12);
          g.lineTo(rx * 0.38, -ry * 0.05);
          g.stroke();
        }
        g.fillStyle = 'rgba(255, 255, 255, 0.68)';
        g.beginPath();
        g.ellipse(-rx * 0.34, -ry * 0.42, rx * 0.22, ry * 0.22, -0.3, 0, Math.PI * 2);
        g.fill();
        g.restore();

        pathEgg();
        g.strokeStyle = '#291509';
        g.lineWidth = 1.8;
        g.stroke();
        g.restore();
      };

      // Ground contact shadow
      g.fillStyle = 'rgba(12, 18, 10, 0.36)';
      g.beginPath();
      g.ellipse(48, 77, 38, 13, 0, 0, Math.PI * 2);
      g.fill();

      // Mossy natural granite boulder platform
      const drawRockPoly = (pts: [number, number][], fill: string, stroke?: string, lw = 2) => {
        g.beginPath();
        g.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
        g.closePath();
        g.fillStyle = fill;
        g.fill();
        if (stroke) {
          g.strokeStyle = stroke;
          g.lineWidth = lw;
          g.stroke();
        }
      };

      drawRockPoly(
        [
          [11, 71],
          [10, 56],
          [24, 44],
          [48, 41],
          [73, 45],
          [86, 58],
          [84, 72],
          [67, 81],
          [29, 81],
        ],
        '#44403c',
        '#1c1917',
        2.4
      );
      drawRockPoly(
        [
          [15, 65],
          [16, 54],
          [28, 45],
          [50, 43],
          [71, 47],
          [80, 57],
          [75, 68],
          [32, 72],
        ],
        '#57534e'
      );
      drawRockPoly(
        [
          [19, 58],
          [27, 46],
          [50, 44],
          [62, 50],
          [45, 58],
        ],
        '#78716c'
      );

      // Rock cracks, pebbles & lush forest moss patches
      g.strokeStyle = '#292524';
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(22, 68);
      g.lineTo(31, 61);
      g.lineTo(36, 74);
      g.moveTo(58, 72);
      g.lineTo(66, 65);
      g.stroke();

      for (const [mx, my, mrx, mry, mcol] of [
        [18, 63, 7, 4.2, '#365314'],
        [19, 61, 5, 2.8, '#4d7c0f'],
        [77, 67, 7, 4, '#365314'],
        [76, 65, 4.5, 2.5, '#65a30d'],
        [36, 77, 6, 3, '#365314'],
      ] as const) {
        g.fillStyle = mcol;
        g.beginPath();
        g.ellipse(mx, my, mrx, mry, 0, 0, Math.PI * 2);
        g.fill();
      }

      // Woven twig & moss egg nest tucked on right side of boulder
      g.fillStyle = '#3f220d';
      g.beginPath();
      g.ellipse(70, 64, 15, 8.5, 0, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#1c1008';
      g.lineWidth = 1.8;
      g.stroke();
      g.fillStyle = '#365314';
      g.beginPath();
      g.ellipse(70, 62.5, 11.5, 5.5, 0, 0, Math.PI * 2);
      g.fill();

      // 3 detailed spotted spare eggs in nest
      drawSpottedEgg(
        64,
        59,
        5.2,
        6.8,
        -0.24,
        '#f7fee7',
        '#d9f99d',
        '#84a948',
        [
          [-0.35, -0.32, 0.25, '#365314'],
          [0.32, -0.1, 0.22, '#713f12'],
          [-0.1, 0.35, 0.28, '#4d7c0f'],
          [0.35, 0.42, 0.2, '#3f6212'],
        ]
      );
      drawSpottedEgg(
        75,
        58.5,
        5.1,
        6.7,
        0.26,
        '#fffbeb',
        '#fde68a',
        '#ca8a04',
        [
          [-0.32, -0.25, 0.24, '#9a3412'],
          [0.32, -0.35, 0.22, '#7c2d12'],
          [0.05, 0.22, 0.28, '#b45309'],
          [-0.38, 0.4, 0.2, '#78350f'],
        ]
      );
      drawSpottedEgg(
        70,
        62,
        5.4,
        7.0,
        0.04,
        '#fff7ed',
        '#f5e2ba',
        '#c29b61',
        [
          [-0.38, -0.3, 0.26, '#7c2d12'],
          [0.32, -0.18, 0.24, '#4d7c0f'],
          [-0.08, 0.12, 0.27, '#9a3412'],
          [0.36, 0.38, 0.23, '#78350f'],
          [-0.3, 0.48, 0.2, '#b45309'],
        ]
      );

      // Twig weave rim in front of nest eggs
      g.strokeStyle = '#78350f';
      g.lineWidth = 2.4;
      g.lineCap = 'round';
      for (const [x1, y1, x2, y2] of [
        [56, 63, 66, 69],
        [63, 68, 76, 69],
        [72, 69, 83, 63],
        [59, 67, 71, 66],
      ] as const) {
        g.beginPath();
        g.moveTo(x1, y1);
        g.lineTo(x2, y2);
        g.stroke();
      }

      // Crafted Oak Timber Catapult Base & A-Frame
      const drawBeam = (x1: number, y1: number, x2: number, y2: number, w: number, col: string, hi: string) => {
        g.lineCap = 'round';
        g.strokeStyle = '#1c1008';
        g.lineWidth = w + 3.2;
        g.beginPath();
        g.moveTo(x1, y1);
        g.lineTo(x2, y2);
        g.stroke();
        g.strokeStyle = col;
        g.lineWidth = w;
        g.beginPath();
        g.moveTo(x1, y1);
        g.lineTo(x2, y2);
        g.stroke();
        g.strokeStyle = hi;
        g.lineWidth = Math.max(1.2, w * 0.28);
        g.beginPath();
        g.moveTo(x1 - 0.8, y1 - 0.8);
        g.lineTo(x2 - 0.8, y2 - 0.8);
        g.stroke();
      };

      // Lower chassis beams
      drawBeam(20, 68, 59, 68, 6, '#5c3416', '#92400e');
      drawBeam(22, 54, 57, 54, 5, '#5c3416', '#92400e');
      // Back & front A-frame uprights
      drawBeam(27, 67, 39, 41, 5.5, '#6b3e1b', '#b45309');
      drawBeam(52, 67, 41, 41, 5.5, '#6b3e1b', '#b45309');
      drawBeam(24, 69, 34, 43, 5.5, '#78350f', '#d97706');
      drawBeam(54, 69, 45, 43, 5.5, '#78350f', '#d97706');
      // Top padded crossbar
      drawBeam(32, 42, 47, 42, 6, '#5c3416', '#b45309');

      // Iron corner brackets & rivets
      for (const [ix, iy] of [
        [24, 66],
        [52, 66],
        [33, 41],
        [44, 41],
      ] as const) {
        g.fillStyle = '#334155';
        g.fillRect(ix - 2, iy - 2, 5, 5);
        g.strokeStyle = '#0f172a';
        g.lineWidth = 1;
        g.strokeRect(ix - 2, iy - 2, 5, 5);
        g.fillStyle = '#cbd5e1';
        g.fillRect(ix, iy, 1.5, 1.5);
      }

      // Twisted hemp torsion rope coil at axle
      for (let rxCoil = 28; rxCoil <= 48; rxCoil += 4) {
        g.fillStyle = rxCoil % 8 === 0 ? '#d6b37c' : '#a17a45';
        g.beginPath();
        g.ellipse(rxCoil, 59, 2.4, 4.4, 0.25, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = '#451a03';
        g.lineWidth = 1;
        g.stroke();
      }

      // Left-side iron ratchet wheel & winding handle
      g.fillStyle = '#475569';
      g.beginPath();
      g.arc(21, 59, 5.5, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#0f172a';
      g.lineWidth = 1.6;
      g.stroke();
      g.fillStyle = '#94a3b8';
      g.beginPath();
      g.arc(21, 59, 2.2, 0, Math.PI * 2);
      g.fill();
      drawBeam(17, 59, 13, 52, 2.2, '#78350f', '#b45309');

      // Team-colored heraldic shield plate on front chassis
      g.fillStyle = team.trimDark;
      g.fillRect(28, 64, 24, 7);
      g.fillStyle = team.flag;
      g.fillRect(29, 64.5, 22, 5);
      g.fillStyle = team.flagHi;
      g.fillRect(30, 65, 20, 2);
      g.strokeStyle = '#1c1008';
      g.lineWidth = 1.4;
      g.strokeRect(28, 64, 24, 7);

      // Loaded catapult throwing arm, leather sling cup & large spotted volatile egg (hidden while actively firing)
      if (pose !== 'firing') {
        drawBeam(40, 59, 21, 24, 5.2, '#92400e', '#f59e0b');
        // Leather sling pouch & rope collar
        g.fillStyle = '#451a03';
        g.beginPath();
        g.ellipse(21, 24, 10, 7.5, -0.45, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = '#1c1008';
        g.lineWidth = 1.6;
        g.stroke();
        g.strokeStyle = '#d6b37c';
        g.lineWidth = 1.6;
        g.beginPath();
        g.moveTo(27, 32);
        g.lineTo(18, 28);
        g.stroke();

        // Large volatile spotted egg loaded in the sling!
        drawSpottedEgg(
          21,
          20,
          9.4,
          11.8,
          -0.38,
          '#fffbeb',
          '#f5e2ba',
          '#c29b61',
          [
            [-0.36, -0.35, 0.25, '#7c2d12'],
            [0.34, -0.25, 0.23, '#4d7c0f'],
            [-0.42, 0.22, 0.27, '#9a3412'],
            [0.08, 0.05, 0.24, '#78350f'],
            [0.36, 0.36, 0.25, '#b45309'],
            [-0.1, 0.52, 0.22, '#4d7c0f'],
            [0.08, -0.56, 0.18, '#7c2d12'],
          ],
          true
        );
      }

      return { canvas, w: 96, h: 96 };
    } else if (defId === 'r_shrine') {
      // 2x2 Basking Rock (64x64): natural sun-warmed granite & ochre boulder outcrop with moss lichens,
      // desert grass/cactus, stone tortoise-shell petroglyph & small weathered fire bowls
      p.poly(
        [
          [cx - 28, cy + 8],
          [cx - 25, cy - 11],
          [cx - 10, cy - 20],
          [cx + 12, cy - 19],
          [cx + 26, cy - 8],
          [cx + 28, cy + 9],
          [cx + 17, cy + 21],
          [cx - 17, cy + 21],
        ],
        '#57534e',
        '#292524',
        '#78716c'
      );
      // Sun-baked ochre-sandstone upper rock shelf
      p.poly(
        [
          [cx - 22, cy + 5],
          [cx - 19, cy - 11],
          [cx - 6, cy - 17],
          [cx + 11, cy - 15],
          [cx + 21, cy - 5],
          [cx + 19, cy + 9],
          [cx - 14, cy + 12],
        ],
        '#78716c',
        '#44403c',
        '#a8a29e'
      );
      p.poly(
        [
          [cx - 14, cy + 1],
          [cx - 11, cy - 11],
          [cx + 10, cy - 11],
          [cx + 14, cy + 1],
          [cx + 8, cy + 7],
          [cx - 9, cy + 7],
        ],
        '#9a7b56',
        '#6b4f30',
        '#d6bfa3'
      );
      // Natural jagged rock crest behind basking shelf + lichen/moss patches
      for (const [rxS, ryTop] of [[-11, -19], [-2, -21], [7, -18]] as const) {
        p.poly([[cx + rxS - 4, cy - 11], [cx + rxS, cy + ryTop], [cx + rxS + 4, cy - 11]], '#57534e', '#292524', '#a8a29e');
      }
      p.ellipse(cx - 15, cy - 6, 4.2, 2.6, '#4d7c0f', '#1a2e05', '#84cc16');
      p.ellipse(cx + 15, cy + 4, 3.8, 2.4, '#365314', '#1a2e05', '#65a30d');
      // Subtle weathered tortoise-scute petroglyph carved into the flat basking boulder
      p.poly([[cx - 6, cy - 3], [cx - 3, cy - 7], [cx + 3, cy - 7], [cx + 6, cy - 3], [cx + 3, cy + 1], [cx - 3, cy + 1]], '#6b4f30', '#44403c', '#b59876');
      p.line(cx - 5, cy - 3, cx + 5, cy - 3, '#44403c');
      p.line(cx, cy - 6, cx, cy, '#44403c');
      // Natural rough stepped stone path & desert scrub / cactus
      p.rect(cx - 7, cy + 11, 14, 9, '#78716c', '#292524');
      p.line(cx - 6, cy + 14, cx + 6, cy + 14, '#292524');
      p.line(cx - 6, cy + 17, cx + 6, cy + 17, '#292524');
      p.poly([[cx - 23, cy + 12], [cx - 26, cy + 2], [cx - 19, cy + 5]], '#15803d', '#052e16', '#4ade80');
      p.poly([[cx - 21, cy + 13], [cx - 21, cy + 1], [cx - 16, cy + 8]], '#16a34a', '#14532d', '#86efac');
      drawStonePedestal(p, cx - 20, cy - 4);
      drawStonePedestal(p, cx + 20, cy - 4);
      p.rect(cx - 6, cy + 18, 12, 3, team.flag);
      drawMiniFlag(p, cx + 19, cy + 8, team);
    } else if (defId === 'r_citadel') {
      // 3x3 Primeval Pit (96x96): overgrown natural jungle sinkhole & deep murky cenote lagoon
      // with weathered grey moss-draped stone cliffs, gnarled jungle tree roots, reeds & camouflaged Anaconda
      p.poly(
        [
          [cx - 42, cy + 12],
          [cx - 35, cy - 18],
          [cx - 14, cy - 31],
          [cx + 14, cy - 31],
          [cx + 35, cy - 18],
          [cx + 42, cy + 12],
          [cx + 28, cy + 32],
          [cx - 28, cy + 32],
        ],
        '#44403c',
        '#1c1917',
        '#78716c'
      );
      p.poly(
        [
          [cx - 35, cy + 8],
          [cx - 29, cy - 15],
          [cx - 11, cy - 25],
          [cx + 11, cy - 25],
          [cx + 29, cy - 15],
          [cx + 35, cy + 8],
          [cx + 22, cy + 25],
          [cx - 22, cy + 25],
        ],
        '#57534e',
        '#292524',
        '#a8a29e'
      );
      // Deep murky olive-emerald jungle cenote water (natural, zero cyan swimming-pool color)
      p.poly(
        [
          [cx - 26, cy + 6],
          [cx - 21, cy - 11],
          [cx + 21, cy - 11],
          [cx + 26, cy + 6],
          [cx + 16, cy + 18],
          [cx - 16, cy + 18],
        ],
        '#0c1f17',
        '#050e0a'
      );
      p.poly(
        [
          [cx - 22, cy + 6],
          [cx - 17, cy - 8],
          [cx + 17, cy - 8],
          [cx + 22, cy + 6],
          [cx + 13, cy + 15],
          [cx - 13, cy + 15],
        ],
        '#1a3a2a',
        '#0c1f17',
        '#365314'
      );
      p.ellipse(cx - 1, cy + 4, 14, 7.5, '#264d36', '#143020', '#4d7c0f');
      // Natural dark olive-and-black spotted Anaconda resting on submerged moss & roots
      p.thickLine(cx - 14, cy + 7, cx - 5, cy + 1, '#365314');
      p.thickLine(cx - 5, cy + 1, cx + 6, cy + 6, '#4d7c0f');
      p.thickLine(cx + 6, cy + 6, cx + 11, cy + 1, '#3f6212');
      p.set(cx - 10, cy + 4, '#1c1917');
      p.set(cx - 2, cy + 2, '#1c1917');
      p.set(cx + 5, cy + 5, '#1c1917');
      p.ellipse(cx + 12, cy - 1, 4.5, 3.2, '#4d7c0f', '#1a2e05', '#a3e635');
      p.set(cx + 13, cy - 2, '#facc15');
      // Overgrown mossy cliff pillars, hanging jungle vines & tangled ferns
      for (let x = -24; x <= 24; x += 12) {
        p.rect(cx + x - 2, cy - 28, 5, 11, '#57534e', '#292524');
        p.line(cx + x, cy - 17, cx + x + 1, cy - 9, '#365314');
      }
      p.poly([[cx - 35, cy - 8], [cx - 26, cy - 21], [cx - 17, cy - 12], [cx - 23, cy - 1]], '#14532d', '#052e16', '#4d7c0f');
      p.poly([[cx + 35, cy - 8], [cx + 26, cy - 21], [cx + 17, cy - 12], [cx + 23, cy - 1]], '#14532d', '#052e16', '#4d7c0f');
      // Gnarled jungle roots, weathered rocks & horned beast skull on north ridge
      p.thickLine(cx - 25, cy + 20, cx - 35, cy + 6, '#5c381c');
      p.thickLine(cx + 25, cy + 20, cx + 35, cy + 6, '#5c381c');
      p.ellipse(cx, cy - 25, 7, 5.2, '#e7e5e4', '#78716c', '#ffffff');
      p.thickLine(cx - 6, cy - 26, cx - 12, cy - 32, '#d6d3d1');
      p.thickLine(cx + 6, cy - 26, cx + 12, cy - 32, '#d6d3d1');
      p.set(cx - 2, cy - 25, '#1c1917');
      p.set(cx + 2, cy - 25, '#1c1917');
      // Worn stone descent steps & massive tree roots
      p.poly([[cx - 14, cy + 32], [cx - 11, cy + 16], [cx + 11, cy + 16], [cx + 14, cy + 32]], '#57534e', '#292524', '#a8a29e');
      p.thickLine(cx - 13, cy + 19, cx - 26, cy + 29, '#5c381c');
      p.thickLine(cx + 13, cy + 19, cx + 26, cy + 29, '#5c381c');
      for (const sx of [-9, -3, 3, 9]) {
        p.rect(cx + sx, cy + 14, 2, 5, '#e7e5e4');
      }
      drawTorch(p, cx - 22, cy + 9);
      drawTorch(p, cx + 22, cy + 9);
      drawGroundBanner(p, cx - 34, cy - 4, team);
      drawGroundBanner(p, cx + 25, cy - 4, team);
    } else if (defId === 'r_heatlamp') {
      // 1x1 Heat Lamp (96x96 high-detail): stepped mossy basking rock altar, carved warm sun-stone pad,
      // articulated forged-bronze stand with cooling fins & coiled copper conduit, hammered dome reflector,
      // incandescent heat bulb & translucent warm light cone (or dimmed smoky slate in cooldown)
      const isCooling = pose === 'cooldown';
      const canvas = document.createElement('canvas');
      canvas.width = 96;
      canvas.height = 96;
      const g = canvas.getContext('2d')!;
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';

      // Ground contact shadow
      g.fillStyle = 'rgba(12, 18, 10, 0.36)';
      g.beginPath();
      g.ellipse(48, 78, 39, 13, 0, 0, Math.PI * 2);
      g.fill();

      // Layered mossy basking boulder base
      const drawStonePoly = (pts: [number, number][], fill: string, stroke?: string, lw = 2.2) => {
        g.beginPath();
        g.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
        g.closePath();
        g.fillStyle = fill;
        g.fill();
        if (stroke) {
          g.strokeStyle = stroke;
          g.lineWidth = lw;
          g.stroke();
        }
      };

      drawStonePoly(
        [
          [10, 72],
          [9, 58],
          [24, 48],
          [52, 47],
          [75, 49],
          [87, 60],
          [85, 74],
          [66, 83],
          [26, 82],
        ],
        '#44403c',
        '#1c1917',
        2.4
      );
      drawStonePoly(
        [
          [14, 67],
          [14, 57],
          [28, 49],
          [56, 49],
          [75, 52],
          [81, 61],
          [74, 73],
          [28, 75],
        ],
        '#57534e'
      );
      drawStonePoly(
        [
          [18, 61],
          [28, 51],
          [56, 51],
          [63, 56],
          [42, 62],
        ],
        '#78716c'
      );

      // Rock fissures, pebbles & natural moss cushions
      g.strokeStyle = '#292524';
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(16, 70);
      g.lineTo(25, 65);
      g.moveTo(64, 74);
      g.lineTo(75, 68);
      g.stroke();

      for (const [mx, my, mrx, mry, mcol] of [
        [15, 63, 6.5, 4, '#365314'],
        [16, 61, 4.5, 2.5, '#4d7c0f'],
        [80, 68, 6, 3.5, '#365314'],
        [79, 66, 4, 2.2, '#65a30d'],
        [56, 76, 5.5, 3, '#365314'],
      ] as const) {
        g.fillStyle = mcol;
        g.beginPath();
        g.ellipse(mx, my, mrx, mry, 0, 0, Math.PI * 2);
        g.fill();
      }

      // Carved circular basking stone pad beneath the lamp
      g.fillStyle = isCooling ? '#334155' : '#78350f';
      g.beginPath();
      g.ellipse(39, 65, 21, 10.5, 0, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#1c1917';
      g.lineWidth = 2;
      g.stroke();

      const padGrad = g.createRadialGradient(38, 64, 2, 39, 65, 20);
      if (isCooling) {
        padGrad.addColorStop(0, '#64748b');
        padGrad.addColorStop(0.6, '#475569');
        padGrad.addColorStop(1, '#334155');
      } else {
        padGrad.addColorStop(0, '#fef08a');
        padGrad.addColorStop(0.45, '#f59e0b');
        padGrad.addColorStop(1, '#b45309');
      }
      g.fillStyle = padGrad;
      g.beginPath();
      g.ellipse(39, 64.5, 17.5, 8.2, 0, 0, Math.PI * 2);
      g.fill();

      // Sun-disc ring carving on the basking pad
      g.strokeStyle = isCooling ? '#94a3b8' : '#fef9c3';
      g.lineWidth = 1.1;
      g.beginPath();
      g.ellipse(39, 64.5, 11, 5, 0, 0, Math.PI * 2);
      g.stroke();

      // Warm translucent light cone & radiant shimmer motes (when active)
      if (!isCooling) {
        const beamGrad = g.createLinearGradient(39, 28, 39, 67);
        beamGrad.addColorStop(0, 'rgba(254, 240, 138, 0.72)');
        beamGrad.addColorStop(0.45, 'rgba(253, 224, 71, 0.34)');
        beamGrad.addColorStop(1, 'rgba(245, 158, 11, 0.14)');
        g.fillStyle = beamGrad;
        g.beginPath();
        g.moveTo(27, 29);
        g.lineTo(51, 29);
        g.lineTo(58, 65);
        g.lineTo(20, 65);
        g.closePath();
        g.fill();

        // Subtle radiant motes in the warm beam
        g.fillStyle = 'rgba(255, 251, 235, 0.75)';
        for (const [px, py, pr] of [
          [34, 42, 1.5],
          [44, 48, 1.3],
          [37, 55, 1.7],
          [42, 37, 1.2],
        ] as const) {
          g.beginPath();
          g.arc(px, py, pr, 0, Math.PI * 2);
          g.fill();
        }
      }

      // Riveted bronze socket pedestal anchored on the right rock shelf
      drawStonePoly(
        [
          [62, 68],
          [64, 54],
          [79, 54],
          [82, 68],
        ],
        isCooling ? '#475569' : '#78350f',
        '#1c1917',
        2
      );
      g.fillStyle = isCooling ? '#64748b' : '#b45309';
      g.fillRect(66, 56, 11, 4);

      // Articulated curved forged-bronze stand with cooling fins & coiled copper conduit
      g.lineCap = 'round';
      g.lineJoin = 'round';
      const drawArm = (col: string, lw: number) => {
        g.strokeStyle = col;
        g.lineWidth = lw;
        g.beginPath();
        g.moveTo(72, 56);
        g.lineTo(72, 23);
        g.quadraticCurveTo(72, 11, 56, 11);
        g.lineTo(43, 12);
        g.lineTo(39, 19);
        g.stroke();
      };
      drawArm('#1c1008', 9.2);
      drawArm(isCooling ? '#475569' : '#92400e', 6.2);
      drawArm(isCooling ? '#94a3b8' : '#f59e0b', 2.0);

      // Brass cooling collar fins along the vertical shaft
      for (const fy of [31, 37, 43, 49]) {
        g.fillStyle = isCooling ? '#64748b' : '#d97706';
        g.fillRect(66.5, fy, 11, 2.8);
        g.strokeStyle = '#1c1008';
        g.lineWidth = 1.1;
        g.strokeRect(66.5, fy, 11, 2.8);
      }

      // Hinge joint wheel at top elbow
      g.fillStyle = isCooling ? '#64748b' : '#d97706';
      g.beginPath();
      g.arc(71, 20, 4.5, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#1c1008';
      g.lineWidth = 1.5;
      g.stroke();
      g.fillStyle = '#fef3c7';
      g.beginPath();
      g.arc(71, 20, 1.5, 0, Math.PI * 2);
      g.fill();

      // Hammered bronze bell-shaped dome reflector shade
      // Top brass heat cap with cooling vents
      g.fillStyle = isCooling ? '#475569' : '#b45309';
      g.beginPath();
      g.roundRect(33, 13, 12, 6, 2);
      g.fill();
      g.strokeStyle = '#1c1008';
      g.lineWidth = 1.6;
      g.stroke();

      // Main reflector hood
      drawStonePoly(
        [
          [20, 29],
          [28, 18],
          [50, 18],
          [58, 29],
        ],
        isCooling ? '#334155' : '#451a03',
        '#1c1008',
        2.2
      );
      drawStonePoly(
        [
          [24, 27],
          [30, 19],
          [44, 19],
          [39, 27],
        ],
        isCooling ? '#64748b' : '#b45309'
      );
      // Brass rim band & rivets along bottom edge of hood
      g.strokeStyle = isCooling ? '#94a3b8' : '#f59e0b';
      g.lineWidth = 2.4;
      g.beginPath();
      g.moveTo(21, 29);
      g.lineTo(57, 29);
      g.stroke();

      // Glowing underside cavity & infrared quartz bulb
      g.fillStyle = isCooling ? '#1e293b' : '#78350f';
      g.beginPath();
      g.ellipse(39, 30, 16, 4.5, 0, 0, Math.PI * 2);
      g.fill();

      const bulbGrad = g.createRadialGradient(39, 30, 1, 39, 31, 11);
      if (isCooling) {
        bulbGrad.addColorStop(0, '#94a3b8');
        bulbGrad.addColorStop(0.6, '#475569');
        bulbGrad.addColorStop(1, '#1e293b');
      } else {
        bulbGrad.addColorStop(0, '#ffffff');
        bulbGrad.addColorStop(0.45, '#fef08a');
        bulbGrad.addColorStop(1, '#f97316');
      }
      g.fillStyle = bulbGrad;
      g.beginPath();
      g.ellipse(39, 31, 9.5, 4.8, 0, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = isCooling ? '#334155' : '#fde047';
      g.lineWidth = 1.2;
      g.stroke();

      // Faint cooling steam wisps above hood when in cooldown
      if (isCooling) {
        g.strokeStyle = 'rgba(148, 163, 184, 0.72)';
        g.lineWidth = 1.6;
        g.beginPath();
        g.moveTo(35, 11);
        g.quadraticCurveTo(32, 7, 36, 4);
        g.moveTo(43, 11);
        g.quadraticCurveTo(46, 7, 42, 4);
        g.stroke();
      }

      // Team-colored cloth/banner plaque at base edge
      g.fillStyle = team.trimDark;
      g.fillRect(28, 75, 22, 6);
      g.fillStyle = team.flag;
      g.fillRect(29, 75.5, 20, 4);
      g.fillStyle = team.flagHi;
      g.fillRect(30, 76, 18, 1.5);
      g.strokeStyle = '#1c1008';
      g.lineWidth = 1.3;
      g.strokeRect(28, 75, 22, 6);

      return { canvas, w: 96, h: 96 };
    } else if (defId === 'r_grove') {
      // 2x2 Chameleon Grove (64x64): natural ancient mossy jungle banyan tree rooted in weathered boulders,
      // organic deep-forest leaf canopy, hanging vines & natural chameleon perched on bough
      p.poly([[cx - 21, cy + 20], [cx - 17, cy + 12], [cx + 17, cy + 12], [cx + 21, cy + 20], [cx + 12, cy + 24], [cx - 12, cy + 24]], '#57534e', '#292524', '#78716c');
      p.ellipse(cx - 16, cy + 16, 5, 3, '#365314', '#1a2e05', '#4d7c0f');
      p.poly([[cx - 13, cy + 19], [cx - 6, cy + 5], [cx + 6, cy + 5], [cx + 13, cy + 19]], '#5c381c', '#291509', '#92400e');
      p.thickLine(cx - 5, cy + 12, cx - 17, cy + 21, '#451a03');
      p.thickLine(cx + 5, cy + 12, cx + 17, cy + 21, '#451a03');
      // Deep natural forest-green jungle canopy tiers & hanging vines
      p.poly([[cx - 27, cy + 2], [cx - 23, cy - 11], [cx - 8, cy - 14], [cx + 8, cy - 14], [cx + 23, cy - 11], [cx + 27, cy + 2], [cx + 18, cy + 11], [cx - 18, cy + 11]], '#0b321e', '#051a0f', '#15803d');
      p.line(cx - 21, cy + 6, cx - 22, cy + 15, '#365314');
      p.line(cx + 20, cy + 6, cx + 21, cy + 15, '#15803d');
      p.poly([[cx - 26, cy + 3], [cx - 22, cy - 9], [cx - 8, cy - 11], [cx - 5, cy + 4]], '#14532d', '#052e16', '#4d7c0f');
      p.poly([[cx + 5, cy + 4], [cx + 8, cy - 11], [cx + 22, cy - 9], [cx + 26, cy + 3]], '#14532d', '#052e16', '#4d7c0f');
      p.poly([[cx - 16, cy - 5], [cx - 11, cy - 20], [cx, cy - 23], [cx + 11, cy - 20], [cx + 16, cy - 5], [cx + 8, cy - 1], [cx - 8, cy - 1]], '#15803d', '#052e16', '#65a30d');
      // Subtle woodland wildflower buds
      p.rect(cx - 13, cy - 11, 2, 2, '#f472b6');
      p.rect(cx + 12, cy - 12, 2, 2, '#eab308');
      // Thick mossy horizontal branch & perched Chameleon
      p.thickLine(cx - 19, cy + 5, cx + 18, cy + 2, '#5c381c');
      p.line(cx - 18, cy + 4, cx + 17, cy + 1, '#92400e');
      p.poly([[cx - 6, cy + 2], [cx - 3, cy - 4], [cx + 4, cy - 5], [cx + 7, cy + 1]], '#0f766e', '#042f2e', '#2dd4bf');
      p.line(cx - 1, cy - 3, cx - 1, cy + 1, '#eab308');
      p.line(cx + 2, cy - 4, cx + 2, cy + 1, '#22c55e');
      p.poly([[cx + 6, cy + 1], [cx + 8, cy - 6], [cx + 13, cy - 2], [cx + 11, cy + 2]], '#16a34a', '#14532d', '#86efac');
      p.set(cx + 10, cy - 2, '#fef08a');
      p.set(cx + 11, cy - 2, '#0f172a');
      p.line(cx - 4, cy + 2, cx - 4, cy + 4, '#14b8a6');
      p.line(cx + 5, cy + 1, cx + 5, cy + 3, '#14b8a6');
      p.line(cx - 6, cy + 2, cx - 12, cy + 3, '#0f766e');
      p.line(cx - 12, cy + 3, cx - 13, cy - 1, '#14b8a6');
      p.line(cx - 13, cy - 1, cx - 10, cy - 2, '#65a30d');
      p.rect(cx - 6, cy + 21, 12, 2, team.flag);
      drawMiniFlag(p, cx + 19, cy + 6, team);
    } else if (defId === 'r_dracotree') {
      // 2x2 Draco Tree (128x128 high-detail tropical rainforest emergent giant):
      // Sweeping plank buttress roots on mossy rainforest floor with rainwater pool, broad taro/fern fronds & shelf mushrooms,
      // deeply grooved bark trunk with climbing lianas, bromeliads & orchids, sun-dappled multi-tiered rainforest leaf canopy
      // with hanging vines, plus detailed basking & gliding Draco lizards!
      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 128;
      const g = canvas.getContext('2d')!;
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';

      const drawPoly = (pts: [number, number][], fill: string, stroke?: string, lw = 2.0) => {
        g.beginPath();
        g.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
        g.closePath();
        g.fillStyle = fill;
        g.fill();
        if (stroke) {
          g.strokeStyle = stroke;
          g.lineWidth = lw;
          g.stroke();
        }
      };

      const drawTropicalLeafSprig = (x: number, y: number, ang: number, len: number, wid: number, fill: string, vein: string) => {
        g.save();
        g.translate(x, y);
        g.rotate(ang);
        g.fillStyle = fill;
        g.strokeStyle = '#052e16';
        g.lineWidth = 1.1;
        g.beginPath();
        g.moveTo(0, 0);
        g.quadraticCurveTo(len * 0.45, -wid, len, 0);
        g.quadraticCurveTo(len * 0.45, wid, 0, 0);
        g.fill();
        g.stroke();
        g.strokeStyle = vein;
        g.lineWidth = 0.9;
        g.beginPath();
        g.moveTo(1, 0);
        g.lineTo(len * 0.85, 0);
        g.stroke();
        g.restore();
      };

      // Deep rainforest canopy floor shadow
      g.fillStyle = 'rgba(6, 20, 10, 0.44)';
      g.beginPath();
      g.ellipse(64, 107, 56, 16, 0, 0, Math.PI * 2);
      g.fill();

      // Rich damp rainforest humus mound & lush mossy bank
      drawPoly(
        [
          [12, 104],
          [24, 90],
          [104, 90],
          [116, 104],
          [94, 115],
          [34, 115],
        ],
        '#2b1e12',
        '#140d07',
        2.2
      );
      g.fillStyle = '#365314';
      g.beginPath();
      g.ellipse(64, 99, 44, 11, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#4d7c0f';
      g.beginPath();
      g.ellipse(64, 97, 34, 7.5, 0, 0, Math.PI * 2);
      g.fill();

      // Glistening rainforest rainwater puddle beside left root hollow
      g.fillStyle = '#0e7490';
      g.strokeStyle = '#164e63';
      g.lineWidth = 1.4;
      g.beginPath();
      g.ellipse(32, 107, 10.5, 4.2, -0.1, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.fillStyle = '#67e8f9';
      g.beginPath();
      g.ellipse(30, 106, 4.5, 1.3, -0.1, 0, Math.PI * 2);
      g.fill();

      // Moss-covered limestone boulders at tree base
      drawPoly([[15, 102], [20, 92], [33, 92], [35, 103]], '#57534e', '#292524', 1.6);
      drawPoly([[92, 103], [96, 93], [110, 94], [113, 104]], '#57534e', '#292524', 1.6);
      g.fillStyle = '#65a30d';
      g.beginPath();
      g.ellipse(24, 93, 6, 2.5, 0.1, 0, Math.PI * 2);
      g.ellipse(103, 94, 6.5, 2.5, -0.15, 0, Math.PI * 2);
      g.fill();

      // Broad tropical elephant-ear / taro leaves & rainforest ferns around roots
      drawTropicalLeafSprig(26, 98, -2.5, 16, 6.5, '#15803d', '#4ade80');
      drawTropicalLeafSprig(29, 100, -1.9, 14, 5.5, '#22c55e', '#86efac');
      drawTropicalLeafSprig(100, 99, -0.5, 16, 6.2, '#15803d', '#4ade80');
      drawTropicalLeafSprig(96, 101, -1.1, 14, 5.2, '#22c55e', '#86efac');
      drawTropicalLeafSprig(42, 109, -2.7, 13, 4.5, '#16a34a', '#84cc16');
      drawTropicalLeafSprig(86, 109, -0.4, 13, 4.5, '#16a34a', '#84cc16');

      // Towering fluted tropical rainforest buttress trunk (wide sweeping plank roots!)
      drawPoly(
        [
          [26, 106],
          [42, 92],
          [50, 74],
          [52, 42],
          [76, 42],
          [78, 74],
          [86, 92],
          [102, 106],
          [84, 104],
          [74, 96],
          [68, 108],
          [60, 108],
          [54, 96],
          [44, 104],
        ],
        '#4a2c16',
        '#221107',
        2.2
      );
      // Center plank buttress fin & warm sunlit mahogany bark channels
      drawPoly([[57, 108], [61, 78], [67, 78], [71, 108]], '#6e3f1d', '#291509', 1.6);
      g.fillStyle = '#7c4a21';
      g.beginPath();
      g.moveTo(54, 86);
      g.lineTo(55, 45);
      g.lineTo(66, 45);
      g.lineTo(65, 86);
      g.closePath();
      g.fill();

      // Deep vertical bark fissures & pale rainforest lichen patches
      g.strokeStyle = '#291509';
      g.lineWidth = 1.5;
      for (const [bx0, bx1] of [
        [56, 51],
        [61, 61],
        [67, 69],
        [73, 79],
      ] as const) {
        g.beginPath();
        g.moveTo(bx0, 48);
        g.quadraticCurveTo((bx0 + bx1) * 0.5, 72, bx1, 96);
        g.stroke();
      }
      g.fillStyle = '#84cc16';
      g.globalAlpha = 0.72;
      g.beginPath();
      g.ellipse(57, 76, 3.2, 2.2, 0.2, 0, Math.PI * 2);
      g.ellipse(71, 64, 2.6, 3.4, -0.3, 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 1;

      // Orange/amber bracket shelf mushrooms growing on shaded lower bark
      for (const [mx, my, mw] of [
        [49, 88, 5.5],
        [52, 91, 4.2],
        [77, 86, 5.2],
      ] as const) {
        g.fillStyle = '#ea580c';
        g.strokeStyle = '#7c2d12';
        g.lineWidth = 1.1;
        g.beginPath();
        g.ellipse(mx, my, mw, 2.2, 0, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }

      // Twisting strangler-fig vine wrapping up the trunk
      g.strokeStyle = '#3f6212';
      g.lineWidth = 2.8;
      g.beginPath();
      g.moveTo(45, 97);
      g.bezierCurveTo(60, 86, 74, 72, 54, 52);
      g.stroke();
      g.strokeStyle = '#84cc16';
      g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(45, 96);
      g.bezierCurveTo(60, 85, 73, 71, 54, 51);
      g.stroke();

      // Massive spreading gnarled rainforest limbs reaching out into the canopy
      g.lineCap = 'round';
      const drawBranch = (x0: number, y0: number, cx0: number, cy0: number, x1: number, y1: number, w: number) => {
        g.strokeStyle = '#291509';
        g.lineWidth = w + 2.6;
        g.beginPath();
        g.moveTo(x0, y0);
        g.quadraticCurveTo(cx0, cy0, x1, y1);
        g.stroke();
        g.strokeStyle = '#6b3e1b';
        g.lineWidth = w;
        g.beginPath();
        g.moveTo(x0, y0);
        g.quadraticCurveTo(cx0, cy0, x1, y1);
        g.stroke();
      };
      drawBranch(60, 50, 42, 42, 22, 33, 6.2);
      drawBranch(68, 50, 86, 41, 106, 33, 6.2);
      drawBranch(64, 48, 63, 33, 64, 18, 6.4);
      drawBranch(56, 46, 44, 34, 37, 22, 4.4);
      drawBranch(72, 46, 84, 34, 91, 23, 4.4);

      // Sun-warmed lashed bamboo/timber basking perch strapped to mid-trunk
      drawPoly([[46, 63], [83, 60], [83, 67], [46, 70]], '#92400e', '#451a03', 1.6);
      g.fillStyle = '#d97706';
      g.fillRect(49, 62, 31, 2.2);
      g.strokeStyle = '#fef3c7';
      g.lineWidth = 1.2;
      g.beginPath();
      g.moveTo(54, 62);
      g.lineTo(54, 69);
      g.moveTo(74, 61);
      g.lineTo(74, 68);
      g.stroke();

      // Team-colored tribal cloth sash wrapped cleanly around lower trunk
      g.fillStyle = team.flag;
      g.fillRect(52, 74, 24, 5);
      g.strokeStyle = team.trimDark;
      g.lineWidth = 1.4;
      g.strokeRect(52, 74, 24, 5);

      // Deep shaded inner rainforest canopy silhouettes
      const drawCanopyCluster = (
        lx: number,
        ly: number,
        r: number,
        darkCol: string,
        midCol: string,
        hiCol: string
      ) => {
        const lobes = [
          [0, 0, r, r * 0.72],
          [-r * 0.56, r * 0.14, r * 0.62, r * 0.48],
          [r * 0.56, r * 0.14, r * 0.62, r * 0.48],
          [-r * 0.25, -r * 0.34, r * 0.6, r * 0.48],
          [r * 0.26, -r * 0.32, r * 0.58, r * 0.46],
        ] as const;
        g.fillStyle = darkCol;
        g.strokeStyle = '#031d13';
        g.lineWidth = 1.6;
        for (const [dx, dy, rxL, ryL] of lobes) {
          g.beginPath();
          g.ellipse(lx + dx, ly + dy, rxL, ryL, 0, 0, Math.PI * 2);
          g.fill();
          g.stroke();
        }
        g.fillStyle = midCol;
        for (const [dx, dy, rxL, ryL] of lobes) {
          g.beginPath();
          g.ellipse(lx + dx * 0.85, ly + dy * 0.85 - 1.2, rxL * 0.8, ryL * 0.75, 0, 0, Math.PI * 2);
          g.fill();
        }
        g.fillStyle = hiCol;
        g.beginPath();
        g.ellipse(lx - r * 0.16, ly - r * 0.3, r * 0.52, r * 0.34, -0.14, 0, Math.PI * 2);
        g.fill();
      };

      drawCanopyCluster(28, 36, 21, '#022c22', '#064e3b', '#15803d');
      drawCanopyCluster(100, 36, 21, '#022c22', '#064e3b', '#15803d');
      drawCanopyCluster(64, 28, 27, '#052e16', '#14532d', '#16a34a');

      // Hanging rainforest aerial roots & leafy liana vines
      const vineSpecs: Array<[number, number, number, number]> = [
        [15, 45, 74, 3],
        [24, 46, 68, -2],
        [39, 44, 65, 2],
        [89, 44, 66, -2],
        [103, 46, 72, 2],
        [112, 44, 69, -3],
      ];
      for (const [vx, vy0, vy1, sway] of vineSpecs) {
        g.strokeStyle = '#365314';
        g.lineWidth = 1.7;
        g.beginPath();
        g.moveTo(vx, vy0);
        g.quadraticCurveTo(vx + sway, (vy0 + vy1) * 0.5, vx - sway * 0.6, vy1);
        g.stroke();
        // Tiny paired leaves along the hanging vine
        g.fillStyle = '#4d7c0f';
        for (let ly = vy0 + 6; ly < vy1 - 3; ly += 8) {
          g.beginPath();
          g.ellipse(vx + (ly % 16 === 0 ? 2 : -2), ly, 2.2, 1.1, 0.4, 0, Math.PI * 2);
          g.fill();
        }
      }

      // Vivid scarlet bromeliad rosettes & magenta rainforest orchids perched in branch crotches!
      for (const [bx, by, col] of [
        [49, 45, '#ef4444'],
        [79, 45, '#f97316'],
        [63, 41, '#ec4899'],
      ] as const) {
        drawTropicalLeafSprig(bx, by, -2.3, 7, 2.2, '#22c55e', '#bef264');
        drawTropicalLeafSprig(bx, by, -0.8, 7, 2.2, '#22c55e', '#bef264');
        g.fillStyle = col;
        g.beginPath();
        g.arc(bx, by - 2, 2.4, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#fef08a';
        g.beginPath();
        g.arc(bx, by - 2, 0.9, 0, Math.PI * 2);
        g.fill();
      }

      // Sunlit multi-tiered tropical rainforest crowns with dappled chartreuse-lime leaf highlights
      drawCanopyCluster(33, 28, 19, '#14532d', '#15803d', '#65a30d');
      drawCanopyCluster(95, 29, 19, '#14532d', '#15803d', '#65a30d');
      drawCanopyCluster(64, 18, 25, '#14532d', '#16a34a', '#84cc16');
      drawCanopyCluster(47, 21, 15, '#15803d', '#22c55e', '#a3e635');
      drawCanopyCluster(81, 22, 15, '#15803d', '#22c55e', '#a3e635');
      drawCanopyCluster(64, 12, 14, '#16a34a', '#4ade80', '#bef264');

      // Subtle golden sunlight dapples across upper rainforest leaves
      g.fillStyle = 'rgba(254, 240, 138, 0.24)';
      for (const [dx, dy, dr] of [
        [56, 11, 5],
        [72, 16, 4.5],
        [31, 23, 4],
        [94, 24, 4],
      ] as const) {
        g.beginPath();
        g.arc(dx, dy, dr, 0, Math.PI * 2);
        g.fill();
      }

      // Live Draco Lizard #1 basking vertically on the lower-right trunk & wooden perch
      g.strokeStyle = '#3f4a1c';
      g.lineWidth = 2.6;
      g.beginPath();
      g.moveTo(64, 66);
      g.quadraticCurveTo(58, 76, 62, 86);
      g.stroke();
      g.fillStyle = '#6b7c32';
      g.strokeStyle = '#1a2e05';
      g.lineWidth = 1.1;
      g.beginPath();
      g.ellipse(65, 61, 3.8, 6.4, 0.22, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      // Flared golden throat dewlap on basking Draco
      g.fillStyle = '#facc15';
      g.strokeStyle = '#ea580c';
      g.lineWidth = 1.0;
      g.beginPath();
      g.moveTo(67, 56);
      g.lineTo(74, 57);
      g.lineTo(68, 61);
      g.closePath();
      g.fill();
      g.stroke();

      // Live Draco Lizard #2 launching off the left rainforest bough with vibrant amber-spotted gliding wings!
      g.save();
      g.translate(28, 44);
      g.rotate(-0.34);
      g.fillStyle = '#f97316';
      g.strokeStyle = '#7c2d12';
      g.lineWidth = 1.2;
      g.beginPath();
      g.ellipse(0, 0, 10.5, 5.2, 0, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.fillStyle = '#facc15';
      g.beginPath();
      g.ellipse(0, 0, 7.6, 3.0, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#451a03';
      g.beginPath();
      g.arc(-4, -1.8, 0.9, 0, Math.PI * 2);
      g.arc(4, 1.8, 0.9, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#6b7c32';
      g.beginPath();
      g.ellipse(0, 0, 2.5, 6.2, 0.9, 0, Math.PI * 2);
      g.fill();
      g.restore();

      // Team-colored woven rainforest pennant banner hanging from right bough
      g.strokeStyle = '#451a03';
      g.lineWidth = 2.1;
      g.beginPath();
      g.moveTo(100, 44);
      g.lineTo(100, 78);
      g.stroke();
      drawPoly([[101, 47], [118, 52], [101, 58]], team.flag, team.trimDark, 1.5);

      return { canvas, w: 128, h: 128 };
    } else {
      // r_excavation (4x4 = 128x128): starts as a packed earthen dirt pit; as Geckos dig through stages 0..7,
      // dirt clods & earth strata are cleared away piece-by-piece until the full T-Rex skeleton gleams out!
      const monStage = pose.startsWith('stage_') ? Math.max(0, Math.min(7, Number(pose.slice(6)) || 0)) : -1;

      p.poly(
        [
          [cx - 57, cy + 24],
          [cx - 51, cy - 14],
          [cx - 22, cy - 34],
          [cx + 24, cy - 33],
          [cx + 52, cy - 12],
          [cx + 57, cy + 24],
          [cx + 34, cy + 45],
          [cx - 34, cy + 45],
        ],
        '#6b4423',
        '#3b2310',
        '#8c5a32'
      );
      // Natural mossy slate quarry rim ledges
      p.poly(
        [
          [cx - 46, cy + 18],
          [cx - 41, cy - 11],
          [cx - 16, cy - 26],
          [cx + 19, cy - 25],
          [cx + 42, cy - 8],
          [cx + 46, cy + 18],
          [cx + 26, cy + 35],
          [cx - 26, cy + 35],
        ],
        '#57534e',
        '#292524',
        '#78716c'
      );
      // Deep excavated fossil sediment bed
      p.poly(
        [
          [cx - 35, cy + 15],
          [cx - 30, cy - 8],
          [cx + 31, cy - 8],
          [cx + 35, cy + 15],
          [cx + 21, cy + 27],
          [cx - 21, cy + 27],
        ],
        '#29221d',
        '#14100d'
      );
      // Colossal T-Rex fossil spine, curved ribs, leg bone & skull resting in sediment bed
      p.thickLine(cx - 27, cy + 14, cx - 5, cy + 2, '#e7e5e4');
      for (let rxF = -25; rxF <= -6; rxF += 5) {
        p.line(cx + rxF, cy + 3, cx + rxF + 1, cy + 19, '#d6d3d1');
        p.line(cx + rxF + 1, cy + 3, cx + rxF + 2, cy + 18, '#fafaf9');
      }
      p.thickLine(cx - 24, cy + 19, cx - 10, cy + 23, '#e7e5e4');
      p.poly(
        [
          [cx - 4, cy + 5],
          [cx - 1, cy - 11],
          [cx + 18, cy - 12],
          [cx + 31, cy - 3],
          [cx + 28, cy + 6],
          [cx + 5, cy + 7],
        ],
        '#f5f5f4',
        '#a8a29e',
        '#ffffff'
      );
      p.poly([[cx + 1, cy + 15], [cx + 25, cy + 11], [cx + 28, cy + 18], [cx + 4, cy + 21]], '#e7e5e4', '#78716c', '#ffffff');
      p.poly([[cx + 5, cy + 7], [cx + 27, cy + 6], [cx + 24, cy + 13], [cx + 5, cy + 14]], '#1c1917');
      p.ellipse(cx + 6, cy - 4, 3.8, 3.8, '#1c1917');
      p.ellipse(cx + 16, cy - 4, 3.0, 2.6, '#292524');
      for (const txF of [9, 14, 19, 25]) {
        p.rect(cx + txF, cy + 6, 2, 4, '#ffffff');
        p.rect(cx + txF - 1, cy + 11, 2, 3, '#f5f5f4');
      }

      // Layered dirt pit mounds & earthen clods — peeled away piece by piece by Geckos across stages 0..7
      if (monStage >= 0) {
        if (monStage < 1) {
          // Dirt mound 1: full pit base earth cover over spine & ribs
          p.poly([[cx - 34, cy + 15], [cx - 29, cy - 7], [cx + 1, cy - 6], [cx + 3, cy + 25], [cx - 21, cy + 26]], '#784824', '#4a2b13', '#a16234');
          p.ellipse(cx - 16, cy + 8, 9, 5, '#854d27', '#5c3416', '#b4713e');
        }
        if (monStage < 2) {
          // Dirt mound 2: upper-left rib & vertebrae soil pile
          p.poly([[cx - 29, cy + 6], [cx - 27, cy - 8], [cx - 4, cy - 7], [cx - 2, cy + 10], [cx - 22, cy + 12]], '#854d27', '#5c3416', '#a86b3a');
        }
        if (monStage < 3) {
          // Dirt mound 3: lower-left leg bone dirt heap
          p.ellipse(cx - 15, cy + 19, 14, 7, '#6b401e', '#3b200d', '#9c5f30');
        }
        if (monStage < 4) {
          // Dirt mound 4: central earth bank burying neck & rear skull
          p.poly([[cx - 6, cy + 18], [cx - 5, cy - 10], [cx + 14, cy - 9], [cx + 12, cy + 22]], '#7c4a25', '#4a2b13', '#a16234');
        }
        if (monStage < 5) {
          // Dirt mound 5: upper-right mound covering T-Rex snout & skull top
          p.poly([[cx + 6, cy + 8], [cx + 8, cy - 12], [cx + 31, cy - 7], [cx + 32, cy + 11]], '#6b401e', '#3b200d', '#9c5f30');
          p.ellipse(cx + 20, cy - 1, 8, 4.5, '#8c552b', '#5c3416');
        }
        if (monStage < 6) {
          // Dirt mound 6: front lower mandible & tooth pit mound
          p.poly([[cx + 4, cy + 24], [cx + 8, cy + 6], [cx + 32, cy + 7], [cx + 30, cy + 23]], '#784824', '#4a2b13', '#a16234');
        }
        if (monStage < 7) {
          // Final loose quarry clods near rim right before final dig completion
          p.ellipse(cx + 16, cy + 19, 8.5, 4.2, '#6b401e', '#3b200d');
          p.ellipse(cx - 4, cy + 14, 5.5, 3.2, '#8c552b', '#5c3416');
        } else {
          // Stage 7: T-Rex skeleton fully revealed — seismic eruption crack highlights
          p.line(cx - 14, cy + 24, cx + 10, cy + 10, '#facc15');
          p.line(cx + 2, cy - 14, cx + 22, cy + 4, '#fef08a');
        }
      }

      // Wild moss, ferns & boulders around quarry edge
      p.ellipse(cx - 42, cy - 10, 6, 4, '#365314', '#1a2e05', '#65a30d');
      p.ellipse(cx + 40, cy - 12, 7, 4.5, '#57534e', '#292524', '#a8a29e');
      p.ellipse(cx - 38, cy + 30, 7, 4.5, '#14532d', '#052e16', '#4d7c0f');
      // Heavy weathered timber A-frame crane & rope pulley overhanging pit
      p.thickLine(cx - 41, cy + 20, cx - 32, cy - 36, '#5c381c');
      p.thickLine(cx - 19, cy - 10, cx - 32, cy - 36, '#451a03');
      p.rect(cx - 36, cy - 38, 40, 5, '#78350f', '#451a03');
      p.line(cx - 34, cy - 38, cx + 3, cy - 38, '#b45309');
      p.ellipse(cx + 1, cy - 32, 3.8, 3.8, '#64748b', '#1e293b', '#e2e8f0');
      p.line(cx + 1, cy - 28, cx + 1, cy - 9, '#d6d3d1');
      // Quarry crates, pickaxe, torches & banner
      p.rect(cx - 34, cy + 22, 11, 9, '#78350f', '#451a03');
      p.line(cx - 33, cy + 23, cx - 24, cy + 30, '#5c2808');
      p.line(cx + 31, cy + 21, cx + 40, cy + 32, '#78350f');
      p.line(cx + 27, cy + 23, cx + 35, cy + 18, '#cbd5e1');
      drawTorch(p, cx - 44, cy + 4);
      drawTorch(p, cx + 43, cy - 2);
      drawGroundBanner(p, cx + 31, cy + 15, team);
    }
  } else {
    const mammalBld = buildMammalBuildingSprite(defId, team, pose);
    if (mammalBld) return mammalBld;
  }

  p.applyOutline('#1a1712');
  return { canvas: p.bake(), w: p.w, h: p.h };
}

export function getUnitSprite(
  defId: string,
  owner: PlayerSlot,
  frame: number,
  dir: SpriteDir = 'E',
  pose = 'idle',
  upgMask = 0
): SpriteCacheEntry {
  const key = `u_${defId}_${owner}_${frame}_${dir}_${pose}_${upgMask}`;
  const existing = spriteCache.get(key);
  if (existing) return existing;
  const created = buildUnitSprite(defId, owner, frame, dir, pose, upgMask);
  spriteCache.set(key, created);
  return created;
}

export function getBuildingSprite(
  defId: string,
  owner: PlayerSlot,
  tileW: number,
  tileH: number,
  pose = 'idle'
): SpriteCacheEntry {
  const key = `b_${defId}_${owner}_${tileW}x${tileH}_${pose}`;
  const existing = spriteCache.get(key);
  if (existing) return existing;
  const created = buildBuildingSprite(defId, owner, tileW, tileH, pose);
  spriteCache.set(key, created);
  return created;
}

export function getEntityIconUrl(
  kind: 'unit' | 'building' | 'berry',
  defId: string,
  owner: PlayerSlot = 0,
  tileW = 2,
  tileH = 2
): string {
  const key = kind === 'building' ? `icon_${kind}_${defId}_${owner}_${tileW}x${tileH}` : `icon_${kind}_${defId}_${owner}`;
  const cached = iconDataUrlCache.get(key);
  if (cached) return cached;
  let url = '';
  if (kind === 'berry') {
    url = getTerrainTile('berry', 0).toDataURL();
  } else {
    const sprite =
      kind === 'unit' ? getUnitSprite(defId, owner, 0) : getBuildingSprite(defId, owner, tileW, tileH);
    url = sprite.canvas.toDataURL();
  }
  iconDataUrlCache.set(key, url);
  return url;
}

export function getBuildCategoryIconUrl(
  race: RaceId,
  category: 'general' | 'special',
  owner: PlayerSlot = 0
): string {
  const key = `icon_buildcat_${race}_${category}_${owner}`;
  const cached = iconDataUrlCache.get(key);
  if (cached) return cached;

  const S = 96;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const g = canvas.getContext('2d')!;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';

  const slotAccent = ['#3b82f6', '#ef4444', '#a855f7', '#f59e0b'][owner] ?? '#facc15';

  // Soft dark radial vignette glow behind icon emblem
  const bg = g.createRadialGradient(48, 50, 6, 48, 48, 42);
  if (category === 'special') {
    if (race === 'insects') bg.addColorStop(0, 'rgba(251, 191, 36, 0.34)');
    else if (race === 'reptiles') bg.addColorStop(0, 'rgba(74, 222, 128, 0.34)');
    else bg.addColorStop(0, 'rgba(125, 211, 252, 0.34)');
  } else {
    if (race === 'insects') bg.addColorStop(0, 'rgba(217, 119, 6, 0.28)');
    else if (race === 'reptiles') bg.addColorStop(0, 'rgba(34, 197, 94, 0.28)');
    else bg.addColorStop(0, 'rgba(249, 115, 22, 0.28)');
  }
  bg.addColorStop(1, 'rgba(0, 0, 0, 0)');
  g.fillStyle = bg;
  g.beginPath();
  g.arc(48, 48, 42, 0, Math.PI * 2);
  g.fill();

  // Ground shadow
  g.fillStyle = 'rgba(12, 10, 6, 0.55)';
  g.beginPath();
  g.ellipse(48, 77, 29, 7.5, 0, 0, Math.PI * 2);
  g.fill();

  if (category === 'general') {
    if (race === 'insects') {
      // INSECTS GENERAL: Golden honeycomb mound hut with chitin doorway & mossy leaf canopy
      g.fillStyle = '#451a03';
      g.beginPath();
      g.ellipse(48, 58, 27, 19, 0, Math.PI, Math.PI * 2);
      g.lineTo(75, 74);
      g.quadraticCurveTo(48, 79, 21, 74);
      g.closePath();
      g.fill();

      const hiveGrad = g.createLinearGradient(24, 28, 72, 74);
      hiveGrad.addColorStop(0, '#fcd34d');
      hiveGrad.addColorStop(0.55, '#d97706');
      hiveGrad.addColorStop(1, '#78350f');
      g.fillStyle = hiveGrad;
      g.beginPath();
      g.moveTo(23, 72);
      g.quadraticCurveTo(21, 32, 48, 24);
      g.quadraticCurveTo(75, 32, 73, 72);
      g.quadraticCurveTo(48, 76, 23, 72);
      g.closePath();
      g.fill();

      // Honeycomb hex pockets
      const hexCenters: Array<[number, number]> = [
        [36, 41],
        [48, 36],
        [60, 41],
        [33, 53],
        [63, 53],
      ];
      for (const [hx, hy] of hexCenters) {
        g.fillStyle = '#78350f';
        g.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i + Math.PI / 6;
          const px = hx + Math.cos(a) * 5.2;
          const py = hy + Math.sin(a) * 5.2;
          if (i === 0) g.moveTo(px, py);
          else g.lineTo(px, py);
        }
        g.closePath();
        g.fill();
        g.fillStyle = '#facc15';
        g.beginPath();
        g.arc(hx, hy, 2.3, 0, Math.PI * 2);
        g.fill();
      }

      // Chitin arched entrance
      g.fillStyle = '#1c1008';
      g.beginPath();
      g.moveTo(40, 73);
      g.lineTo(40, 58);
      g.arc(48, 58, 8, Math.PI, 0);
      g.lineTo(56, 73);
      g.closePath();
      g.fill();
      g.strokeStyle = '#fde68a';
      g.lineWidth = 2;
      g.stroke();

      // Leaf cap accent + tiny faction banner
      g.fillStyle = '#15803d';
      g.beginPath();
      g.ellipse(34, 28, 13, 5.5, -0.35, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#4ade80';
      g.beginPath();
      g.ellipse(32, 26.5, 8, 2.5, -0.35, 0, Math.PI * 2);
      g.fill();

      // Little amber flag pin
      g.strokeStyle = '#78350f';
      g.lineWidth = 2.5;
      g.beginPath();
      g.moveTo(64, 34);
      g.lineTo(64, 17);
      g.stroke();
      g.fillStyle = slotAccent;
      g.beginPath();
      g.moveTo(64, 17);
      g.lineTo(78, 21);
      g.lineTo(64, 26);
      g.closePath();
      g.fill();
    } else if (race === 'reptiles') {
      // REPTILES GENERAL: Sun-baked sandstone Mayan step-temple with emerald vines & sun keystone
      // Tier 1 base platform
      g.fillStyle = '#57534e';
      g.fillRect(18, 63, 60, 12);
      g.fillStyle = '#a8a29e';
      g.fillRect(18, 63, 60, 3);

      // Tier 2 middle stone
      g.fillStyle = '#78716c';
      g.fillRect(24, 48, 48, 16);
      g.fillStyle = '#d6d3d1';
      g.fillRect(24, 48, 48, 3);

      // Tier 3 top shrine roof
      g.fillStyle = '#57534e';
      g.fillRect(31, 31, 34, 18);
      g.fillStyle = '#e7e5e4';
      g.fillRect(31, 31, 34, 3);

      // Carved stepped pyramid doorway
      g.fillStyle = '#1c1917';
      g.beginPath();
      g.moveTo(41, 75);
      g.lineTo(41, 55);
      g.lineTo(45, 51);
      g.lineTo(51, 51);
      g.lineTo(55, 55);
      g.lineTo(55, 75);
      g.closePath();
      g.fill();

      // Sun-disc keystone emblem above doorway
      g.fillStyle = '#facc15';
      g.beginPath();
      g.arc(48, 40, 6.2, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#fef08a';
      g.beginPath();
      g.arc(46.5, 38.5, 2.5, 0, Math.PI * 2);
      g.fill();

      // Emerald moss/vine accents along left & right ledges
      g.fillStyle = '#16a34a';
      g.beginPath();
      g.roundRect(20, 60, 14, 5, 2.5);
      g.roundRect(62, 46, 12, 4.5, 2);
      g.fill();
      g.fillStyle = '#4ade80';
      g.beginPath();
      g.roundRect(22, 60, 8, 2, 1);
      g.fill();

      // Banner post on temple peak
      g.strokeStyle = '#d6d3d1';
      g.lineWidth = 2.4;
      g.beginPath();
      g.moveTo(48, 31);
      g.lineTo(48, 15);
      g.stroke();
      g.fillStyle = slotAccent;
      g.beginPath();
      g.moveTo(48, 15);
      g.lineTo(64, 19.5);
      g.lineTo(48, 24);
      g.closePath();
      g.fill();
    } else {
      // MAMMALS GENERAL: Sturdy notched oak log cabin / timber lodge with stone hearth & pennant
      // Timber walls
      g.fillStyle = '#78350f';
      g.fillRect(24, 46, 48, 28);
      // Horizontal notched log bands
      g.fillStyle = '#b45309';
      for (const ly of [49, 56, 63, 70]) {
        g.beginPath();
        g.roundRect(21, ly, 54, 4.5, 2);
        g.fill();
      }
      // Log end circles for crisp timber feel
      g.fillStyle = '#fde68a';
      for (const ly of [51.2, 58.2, 65.2, 72.2]) {
        g.beginPath();
        g.arc(22.5, ly, 2, 0, Math.PI * 2);
        g.arc(73.5, ly, 2, 0, Math.PI * 2);
        g.fill();
      }

      // Stone chimney on right side
      g.fillStyle = '#57534e';
      g.fillRect(58, 22, 10, 22);
      g.fillStyle = '#a8a29e';
      g.fillRect(57, 20, 12, 4);

      // Pitched warm wooden roof
      g.fillStyle = '#451a03';
      g.beginPath();
      g.moveTo(15, 48);
      g.lineTo(48, 22);
      g.lineTo(81, 48);
      g.closePath();
      g.fill();

      g.fillStyle = '#d97706';
      g.beginPath();
      g.moveTo(18, 46);
      g.lineTo(48, 25);
      g.lineTo(78, 46);
      g.lineTo(72, 49);
      g.lineTo(48, 31);
      g.lineTo(24, 49);
      g.closePath();
      g.fill();

      // Cabin plank doorway
      g.fillStyle = '#1c1008';
      g.beginPath();
      g.roundRect(41, 56, 14, 18, [6, 6, 0, 0]);
      g.fill();
      g.fillStyle = '#f59e0b';
      g.beginPath();
      g.arc(51, 65, 1.8, 0, Math.PI * 2);
      g.fill();

      // Little hide pennant
      g.strokeStyle = '#fde68a';
      g.lineWidth = 2.2;
      g.beginPath();
      g.moveTo(48, 23);
      g.lineTo(48, 12);
      g.stroke();
      g.fillStyle = slotAccent;
      g.beginPath();
      g.moveTo(48, 12);
      g.lineTo(63, 16);
      g.lineTo(48, 20);
      g.closePath();
      g.fill();
    }
  } else {
    // SPECIAL BUILDINGS: Elite faction tech / relic / monument crests
    if (race === 'insects') {
      // INSECTS SPECIAL: Shimmering dragonfly wings behind a faceted Golden Amber Crystal Spire
      // Twin translucent cyan dragonfly wings
      g.save();
      g.globalAlpha = 0.72;
      g.fillStyle = '#38bdf8';
      g.beginPath();
      g.ellipse(31, 42, 19, 6.5, -0.45, 0, Math.PI * 2);
      g.ellipse(65, 42, 19, 6.5, 0.45, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#bae6fd';
      g.beginPath();
      g.ellipse(29, 53, 15, 5, -0.15, 0, Math.PI * 2);
      g.ellipse(67, 53, 15, 5, 0.15, 0, Math.PI * 2);
      g.fill();
      g.restore();

      // Faceted glowing Amber Crystal Core
      const ambGrad = g.createLinearGradient(34, 16, 62, 70);
      ambGrad.addColorStop(0, '#fef08a');
      ambGrad.addColorStop(0.45, '#f59e0b');
      ambGrad.addColorStop(1, '#b45309');
      g.fillStyle = ambGrad;
      g.beginPath();
      g.moveTo(48, 14);
      g.lineTo(63, 36);
      g.lineTo(57, 68);
      g.lineTo(39, 68);
      g.lineTo(33, 36);
      g.closePath();
      g.fill();

      // Crystal inner facet highlight
      g.fillStyle = 'rgba(255, 251, 235, 0.65)';
      g.beginPath();
      g.moveTo(48, 18);
      g.lineTo(48, 56);
      g.lineTo(37, 36);
      g.closePath();
      g.fill();

      // Dark chitin claw cradle around base
      g.fillStyle = '#291709';
      g.beginPath();
      g.moveTo(27, 74);
      g.quadraticCurveTo(32, 54, 41, 61);
      g.lineTo(48, 66);
      g.lineTo(55, 61);
      g.quadraticCurveTo(64, 54, 69, 74);
      g.closePath();
      g.fill();
      g.strokeStyle = slotAccent;
      g.lineWidth = 2;
      g.stroke();

      // Sparkle star
      g.fillStyle = '#fffbeb';
      g.beginPath();
      g.arc(48, 28, 2.8, 0, Math.PI * 2);
      g.fill();
    } else if (race === 'reptiles') {
      // REPTILES SPECIAL: Ancient obsidian-jade altar cradling a glowing solar-emerald orb & scale crown
      // Carved stone altar pedestal
      g.fillStyle = '#1e293b';
      g.beginPath();
      g.moveTo(26, 75);
      g.lineTo(32, 56);
      g.lineTo(64, 56);
      g.lineTo(70, 75);
      g.closePath();
      g.fill();
      g.fillStyle = '#0f766e';
      g.fillRect(30, 54, 36, 5);

      // Twin obsidian horn pillars framing the orb
      g.fillStyle = '#334155';
      g.beginPath();
      g.moveTo(24, 57);
      g.quadraticCurveTo(21, 33, 34, 24);
      g.lineTo(37, 30);
      g.quadraticCurveTo(29, 39, 32, 57);
      g.closePath();
      g.fill();
      g.beginPath();
      g.moveTo(72, 57);
      g.quadraticCurveTo(75, 33, 62, 24);
      g.lineTo(59, 30);
      g.quadraticCurveTo(67, 39, 64, 57);
      g.closePath();
      g.fill();

      // Radiant Jade-Solar Orb in center
      const orbGrad = g.createRadialGradient(44, 34, 3, 48, 39, 17);
      orbGrad.addColorStop(0, '#fef08a');
      orbGrad.addColorStop(0.45, '#4ade80');
      orbGrad.addColorStop(1, '#065f46');
      g.fillStyle = orbGrad;
      g.beginPath();
      g.arc(48, 39, 15, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#a7f3d0';
      g.lineWidth = 2;
      g.stroke();

      // Orbiting sun crest above orb
      g.fillStyle = '#facc15';
      g.beginPath();
      g.moveTo(48, 14);
      g.lineTo(53, 21);
      g.lineTo(48, 25);
      g.lineTo(43, 21);
      g.closePath();
      g.fill();

      // Altar rune gem
      g.fillStyle = slotAccent;
      g.beginPath();
      g.arc(48, 65, 3.8, 0, Math.PI * 2);
      g.fill();
    } else {
      // MAMMALS SPECIAL: Faceted Glacial Iceberg Spire flanked by twin ivory Mammoth Tusks
      // Jagged iceberg crystal peak
      const iceGrad = g.createLinearGradient(30, 15, 66, 68);
      iceGrad.addColorStop(0, '#f0f9ff');
      iceGrad.addColorStop(0.45, '#7dd3fc');
      iceGrad.addColorStop(1, '#0284c7');
      g.fillStyle = iceGrad;
      g.beginPath();
      g.moveTo(48, 13);
      g.lineTo(66, 40);
      g.lineTo(61, 68);
      g.lineTo(35, 68);
      g.lineTo(30, 40);
      g.closePath();
      g.fill();

      // Crisp left sunlit crystal facet
      g.fillStyle = 'rgba(255, 255, 255, 0.72)';
      g.beginPath();
      g.moveTo(48, 15);
      g.lineTo(48, 65);
      g.lineTo(32, 41);
      g.closePath();
      g.fill();

      // Twin curved ivory mammoth tusks sweeping upward around the frost spire
      const drawTusk = (sign: -1 | 1) => {
        g.fillStyle = '#fef3c7';
        g.strokeStyle = '#b45309';
        g.lineWidth = 1.6;
        g.beginPath();
        g.moveTo(48 + sign * 8, 67);
        g.quadraticCurveTo(48 + sign * 34, 62, 48 + sign * 28, 30);
        g.quadraticCurveTo(48 + sign * 24, 53, 48 + sign * 10, 59);
        g.closePath();
        g.fill();
        g.stroke();
      };
      drawTusk(-1);
      drawTusk(1);

      // Carved stone plinth with team trim
      g.fillStyle = '#334155';
      g.beginPath();
      g.roundRect(28, 64, 40, 11, 3);
      g.fill();
      g.fillStyle = slotAccent;
      g.beginPath();
      g.roundRect(36, 67, 24, 4.5, 2);
      g.fill();
    }
  }

  // Crisp gold corner sparkle on every Special Buildings icon to differentiate at a glance
  if (category === 'special') {
    g.fillStyle = '#fef08a';
    for (const [sx, sy, sr] of [
      [20, 22, 4.2],
      [77, 24, 3.2],
    ] as const) {
      g.beginPath();
      g.moveTo(sx, sy - sr);
      g.lineTo(sx + sr * 0.32, sy - sr * 0.32);
      g.lineTo(sx + sr, sy);
      g.lineTo(sx + sr * 0.32, sy + sr * 0.32);
      g.lineTo(sx, sy + sr);
      g.lineTo(sx - sr * 0.32, sy + sr * 0.32);
      g.lineTo(sx - sr, sy);
      g.lineTo(sx - sr * 0.32, sy - sr * 0.32);
      g.closePath();
      g.fill();
    }
  }

  const url = canvas.toDataURL();
  iconDataUrlCache.set(key, url);
  return url;
}

// Sunlit Meadow + River + Bridge + Berry Bush Tile Palette
const tileCache = new Map<string, HTMLCanvasElement>();

export function getTerrainTile(
  kind: 'ground' | 'dirt' | 'cliff' | 'water' | 'bridge' | 'creep' | 'berry',
  variant = 0
): HTMLCanvasElement {
  const vNorm =
    kind === 'ground' || kind === 'dirt'
      ? variant % 16
      : kind === 'cliff'
      ? variant % 12
      : kind === 'berry'
      ? variant % 4
      : variant % 4;
  const key = `t_${kind}_${vNorm}`;
  const cached = tileCache.get(key);
  if (cached) return cached;

  const S = 96; // 3x smooth resolution for 32x32 logical tiles
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const g = canvas.getContext('2d')!;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';

  const rng = (seed: number) => {
    const x = Math.sin((vNorm + 1) * 91.7 + seed * 17.31) * 43758.5453;
    return x - Math.floor(x);
  };

  const drawSmallPebble = (px: number, py: number, rx: number, ry: number, rot: number) => {
    g.save();
    g.translate(px, py);
    g.rotate(rot);
    g.fillStyle = 'rgba(20, 32, 18, 0.35)';
    g.beginPath();
    g.ellipse(1.2, 1.5, rx + 0.8, ry + 0.6, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#5e6b5c';
    g.beginPath();
    g.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#8b9887';
    g.beginPath();
    g.ellipse(-rx * 0.24, -ry * 0.28, rx * 0.52, ry * 0.42, 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
  };

  if (kind === 'ground' || kind === 'dirt') {
    // Seamless uniform meadow base color so zero tile grid borders ever show!
    g.fillStyle = '#6eb861';
    g.fillRect(0, 0, S, S);
  } else if (kind === 'cliff') {
    // Grounded mossy earth base
    g.fillStyle = '#263425';
    g.fillRect(0, 0, S, S);
    for (let i = 0; i < 3; i++) {
      g.fillStyle = i % 2 === 0 ? 'rgba(54, 82, 48, 0.45)' : 'rgba(20, 28, 20, 0.4)';
      g.beginPath();
      g.ellipse(16 + rng(i * 5) * 64, 18 + rng(i * 5 + 1) * 62, 16, 12, rng(i) * Math.PI, 0, Math.PI * 2);
      g.fill();
    }

    // Helper to draw a sculpted multi-faceted crag/boulder polygon
    const drawBoulder = (
      cx: number,
      cy: number,
      rx: number,
      ry: number,
      seed: number,
      mossTop = true
    ) => {
      const pts: Array<[number, number]> = [];
      const sides = 9;
      for (let i = 0; i < sides; i++) {
        const a = (i / sides) * Math.PI * 2;
        const rJitter = 0.78 + ((Math.sin(seed * 31.7 + i * 19.3) * 43758.5453) % 1 + 1) % 1 * 0.36;
        pts.push([cx + Math.cos(a) * rx * rJitter, cy + Math.sin(a) * ry * rJitter]);
      }

      // Drop shadow beneath rock
      g.fillStyle = 'rgba(12, 18, 12, 0.55)';
      g.beginPath();
      g.ellipse(cx + 3, cy + ry * 0.48, rx * 0.96, ry * 0.68, 0, 0, Math.PI * 2);
      g.fill();

      // Base dark rock body
      g.fillStyle = '#363f35';
      g.beginPath();
      g.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
      g.closePath();
      g.fill();

      // Main mid-stone upper ridge
      g.fillStyle = '#5a6657';
      g.beginPath();
      g.moveTo(cx - rx * 0.72, cy + ry * 0.25);
      g.lineTo(cx - rx * 0.58, cy - ry * 0.56);
      g.lineTo(cx + rx * 0.14, cy - ry * 0.74);
      g.lineTo(cx + rx * 0.68, cy - ry * 0.26);
      g.lineTo(cx + rx * 0.42, cy + ry * 0.28);
      g.lineTo(cx - rx * 0.15, cy + ry * 0.34);
      g.closePath();
      g.fill();

      // Lit top-left stone bevel facet
      g.fillStyle = '#808c7d';
      g.beginPath();
      g.moveTo(cx - rx * 0.52, cy - ry * 0.12);
      g.lineTo(cx - rx * 0.42, cy - ry * 0.56);
      g.lineTo(cx + rx * 0.12, cy - ry * 0.68);
      g.lineTo(cx + rx * 0.25, cy - ry * 0.22);
      g.lineTo(cx - rx * 0.18, cy + ry * 0.04);
      g.closePath();
      g.fill();

      // Crisp specular highlight rim & chiseled rock cracks
      g.strokeStyle = '#a4b09f';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(cx - rx * 0.42, cy - ry * 0.52);
      g.lineTo(cx + rx * 0.12, cy - ry * 0.64);
      g.stroke();

      g.strokeStyle = '#232b22';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(cx - rx * 0.15, cy - ry * 0.1);
      g.lineTo(cx + rx * 0.12, cy + ry * 0.25);
      g.lineTo(cx + rx * 0.48, cy + ry * 0.45);
      g.moveTo(cx - rx * 0.4, cy + ry * 0.18);
      g.lineTo(cx - rx * 0.08, cy + ry * 0.42);
      g.stroke();

      // Organic moss cap on top ledges
      if (mossTop) {
        g.fillStyle = '#4a853f';
        g.beginPath();
        g.ellipse(cx - rx * 0.12, cy - ry * 0.44, rx * 0.48, ry * 0.24, -0.18, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#6db85c';
        g.beginPath();
        g.ellipse(cx - rx * 0.18, cy - ry * 0.49, rx * 0.3, ry * 0.14, -0.18, 0, Math.PI * 2);
        g.fill();
      }
    };

    // 12 distinct varied rock cluster arrangements
    const mode = vNorm % 4;
    if (mode === 0) {
      // Large jagged monolith + flanking small stones
      drawBoulder(48, 49, 37, 34, vNorm + 1, true);
      drawBoulder(21, 70, 13, 10, vNorm + 7, false);
      drawBoulder(76, 68, 12, 10, vNorm + 13, true);
    } else if (mode === 1) {
      // Twin overlapping craggy boulders
      drawBoulder(34, 42, 26, 25, vNorm + 2, true);
      drawBoulder(63, 56, 24, 24, vNorm + 9, true);
      drawBoulder(28, 74, 11, 9, vNorm + 15, false);
    } else if (mode === 2) {
      // Stepped tri-rock cluster
      drawBoulder(54, 38, 25, 23, vNorm + 3, true);
      drawBoulder(31, 56, 23, 21, vNorm + 11, true);
      drawBoulder(64, 67, 17, 15, vNorm + 19, false);
    } else {
      // Broad fractured ridge + moss ledge + base rubble
      drawBoulder(48, 47, 39, 30, vNorm + 5, true);
      drawBoulder(26, 26, 15, 12, vNorm + 14, true);
      drawBoulder(73, 73, 13, 11, vNorm + 21, false);
    }
    drawSmallPebble(14 + rng(111) * 16, 76 + rng(112) * 12, 4.5, 3.2, rng(113));
    drawSmallPebble(70 + rng(114) * 16, 78 + rng(115) * 10, 4.0, 2.8, rng(116));
  } else if (kind === 'water') {
    const isAlt = variant % 2 === 0;
    g.fillStyle = isAlt ? '#2563eb' : '#1f54db';
    g.fillRect(0, 0, S, S);
    g.lineCap = 'round';
    g.lineWidth = 3;
    for (let y = 14; y < 86; y += 24) {
      const off = ((y + variant * 13) % 24);
      g.strokeStyle = 'rgba(96, 165, 250, 0.72)';
      g.beginPath();
      g.moveTo(8 + off, y);
      g.quadraticCurveTo(20 + off, y - 4, 34 + off, y);
      g.stroke();
      g.strokeStyle = 'rgba(147, 197, 253, 0.75)';
      g.beginPath();
      g.moveTo(46 + (off % 16), y + 11);
      g.quadraticCurveTo(58 + (off % 16), y + 7, 72 + (off % 16), y + 11);
      g.stroke();
    }
  } else if (kind === 'bridge') {
    g.fillStyle = '#1d4ed8';
    g.fillRect(0, 0, S, S);
    for (let x = 2; x < S; x += 18) {
      g.fillStyle = '#7c360f';
      g.beginPath();
      g.roundRect(x, 6, 15, 84, 3);
      g.fill();
      g.fillStyle = '#a34d14';
      g.beginPath();
      g.roundRect(x + 2, 8, 9, 80, 2);
      g.fill();
    }
    g.fillStyle = '#451a03';
    g.fillRect(0, 5, S, 7);
    g.fillRect(0, 84, S, 7);
  } else if (kind === 'creep') {
    g.fillStyle = '#825d42';
    g.fillRect(0, 0, S, S);
    g.fillStyle = '#946b4d';
    g.beginPath();
    g.ellipse(30, 30, 16, 12, 0, 0, Math.PI * 2);
    g.ellipse(66, 66, 18, 13, 0, 0, Math.PI * 2);
    g.fill();
  } else if (kind === 'berry') {
    // Rich botanical berry bush (96x96 smooth 3x tile) with woody stems, layered scalloped leaf clusters,
    // serrated leaf silhouettes with veins, delicate wild blossoms, and plump ruby berry clusters
    const jx = (vNorm % 2 === 0 ? -1 : 1) * 3;
    const jy = vNorm >= 2 ? 2.5 : -2;

    // Ground contact shadow
    g.fillStyle = 'rgba(10, 26, 12, 0.42)';
    g.beginPath();
    g.ellipse(49, 73, 39, 17, 0, 0, Math.PI * 2);
    g.fill();

    // Gnarled woody basal branches peeking underneath the shrub
    g.lineCap = 'round';
    for (const [x1, y1, x2, y2, w] of [
      [48, 76, 36 + jx * 0.4, 58, 5],
      [48, 76, 59 + jx * 0.3, 59, 5],
      [48, 77, 48, 63, 6],
    ] as const) {
      g.strokeStyle = '#3f1d0b';
      g.lineWidth = w + 2;
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x2, y2);
      g.stroke();
      g.strokeStyle = '#7c3f1d';
      g.lineWidth = w - 1;
      g.beginPath();
      g.moveTo(x1 - 0.5, y1);
      g.lineTo(x2 - 0.5, y2);
      g.stroke();
    }

    // Scalloped dark forest outline & deep under-foliage lobes
    const outerLobes: Array<[number, number, number, number]> = [
      [22, 56 + jy * 0.3, 15, 14],
      [74, 56 - jy * 0.3, 15, 14],
      [29, 36, 17, 15],
      [67, 36, 17, 15],
      [48, 25 + jy * 0.4, 19, 15],
      [48, 60, 29, 20],
      [35, 50, 21, 18],
      [61, 50, 21, 18],
    ];
    g.fillStyle = '#0d2814';
    for (const [lx, ly, rx, ry] of outerLobes) {
      g.beginPath();
      g.ellipse(lx, ly, rx + 2.5, ry + 2.5, 0, 0, Math.PI * 2);
      g.fill();
    }

    // Deep shadow foliage base
    g.fillStyle = '#14532d';
    for (const [lx, ly, rx, ry] of outerLobes) {
      g.beginPath();
      g.ellipse(lx, ly, rx, ry, 0, 0, Math.PI * 2);
      g.fill();
    }

    // Helper for crisp individual veined leaves protruding along shrub layers
    const drawLeaf = (cxL: number, cyL: number, ang: number, len: number, wid: number, darkCol: string, litCol: string, veinCol: string) => {
      g.save();
      g.translate(cxL, cyL);
      g.rotate(ang);
      g.fillStyle = darkCol;
      g.beginPath();
      g.moveTo(-len * 0.35, 0);
      g.quadraticCurveTo(0, -wid, len * 0.65, 0);
      g.quadraticCurveTo(0, wid, -len * 0.35, 0);
      g.fill();
      g.fillStyle = litCol;
      g.beginPath();
      g.moveTo(-len * 0.25, 0);
      g.quadraticCurveTo(len * 0.1, -wid * 0.85, len * 0.58, 0);
      g.lineTo(-len * 0.25, 0);
      g.fill();
      g.strokeStyle = veinCol;
      g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(-len * 0.2, 0);
      g.lineTo(len * 0.45, 0);
      g.stroke();
      g.restore();
    };

    // Perimeter jagged leaves breaking up the silhouette organically
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + vNorm * 0.35;
      const radX = 33 + Math.sin(i * 2.1 + vNorm) * 3;
      const radY = 26 + Math.cos(i * 1.7) * 2.5;
      const lx = 48 + Math.cos(a) * radX;
      const ly = 47 + Math.sin(a) * radY;
      drawLeaf(lx, ly, a, 12, 5.2, '#14532d', '#16a34a', '#4ade80');
    }

    // Mid-tone emerald shrub tiers with subtle depth crevices
    for (const [lx, ly, rx, ry, col] of [
      [30 + jx * 0.4, 52, 16, 13, '#15803d'],
      [66 - jx * 0.4, 52, 16, 13, '#15803d'],
      [48, 56, 20, 14, '#16a34a'],
      [33, 39 + jy * 0.3, 15, 12, '#22c55e'],
      [63, 40 - jy * 0.3, 15, 12, '#22c55e'],
      [48 + jx * 0.3, 31, 16, 12, '#4ade80'],
    ] as const) {
      g.fillStyle = col;
      g.beginPath();
      g.ellipse(lx, ly, rx, ry, 0, 0, Math.PI * 2);
      g.fill();
    }

    // Crisp sunlit crown leaves inside the bush for rich texture
    for (const [lx, ly, ang] of [
      [31, 35, -2.4],
      [41, 27, -1.7],
      [55, 28, -1.1],
      [66, 37, -0.4],
      [25, 49, -2.9],
      [71, 49, 0.2],
      [47, 44, -1.4],
      [39, 55, 2.5],
      [58, 55, 0.6],
    ] as const) {
      drawLeaf(lx + jx * 0.25, ly + jy * 0.25, ang, 11.5, 4.6, '#16a34a', '#86efac', '#dcfce7');
    }

    // Tiny delicate 4-petal wild berry blossoms
    const blossoms: Array<[number, number]> =
      vNorm % 2 === 0
        ? [
            [40, 31],
            [64, 46],
            [29, 55],
          ]
        : [
            [56, 31],
            [33, 45],
            [62, 57],
          ];
    for (const [fx, fy] of blossoms) {
      g.fillStyle = '#fdf2f8';
      for (const [dx, dy] of [
        [-2.2, 0],
        [2.2, 0],
        [0, -2.2],
        [0, 2.2],
      ] as const) {
        g.beginPath();
        g.arc(fx + dx, fy + dy, 2.0, 0, Math.PI * 2);
        g.fill();
      }
      g.fillStyle = '#facc15';
      g.beginPath();
      g.arc(fx, fy, 1.3, 0, Math.PI * 2);
      g.fill();
    }

    // Natural hanging ruby berry clusters (dark calyx + crimson shadow + bright berry + crisp specular highlight)
    const berryClusters: Array<[number, number, number]> =
      vNorm % 2 === 0
        ? [
            // Cluster 1 (upper-left)
            [28, 39, 4.4],
            [34, 43, 5.2],
            [26, 46, 4.8],
            // Cluster 2 (upper-right)
            [59, 34, 4.6],
            [65, 38, 5.1],
            [57, 40, 4.3],
            // Cluster 3 (lower-center)
            [43, 53, 5.3],
            [50, 56, 5.5],
            [46, 62, 4.8],
            // Cluster 4 (right flank)
            [68, 55, 4.9],
            [62, 60, 4.4],
          ]
        : [
            [33, 36, 4.8],
            [39, 40, 5.2],
            [31, 43, 4.4],
            [55, 41, 5.1],
            [62, 45, 5.4],
            [58, 50, 4.5],
            [33, 58, 4.9],
            [40, 61, 5.2],
            [48, 52, 4.7],
            [52, 62, 4.6],
            [67, 58, 4.5],
          ];
    for (const [bx, by, r] of berryClusters) {
      // Tiny green sepal star behind berry
      g.fillStyle = '#14532d';
      g.beginPath();
      g.arc(bx, by - r * 0.65, r * 0.42, 0, Math.PI * 2);
      g.fill();
      // Deep wine-crimson berry rim/shadow
      g.fillStyle = '#881337';
      g.beginPath();
      g.arc(bx + 0.5, by + 0.6, r + 0.8, 0, Math.PI * 2);
      g.fill();
      // Juicy ruby berry body
      g.fillStyle = '#e11d48';
      g.beginPath();
      g.arc(bx, by, r, 0, Math.PI * 2);
      g.fill();
      // Warm mid-highlight crescent
      g.fillStyle = '#fb7185';
      g.beginPath();
      g.arc(bx - r * 0.2, by - r * 0.22, r * 0.62, 0, Math.PI * 2);
      g.fill();
      // Glossy specular dot
      g.fillStyle = '#fff1f2';
      g.beginPath();
      g.arc(bx - r * 0.34, by - r * 0.36, Math.max(1.2, r * 0.28), 0, Math.PI * 2);
      g.fill();
    }
  }

  tileCache.set(key, canvas);
  return canvas;
}
