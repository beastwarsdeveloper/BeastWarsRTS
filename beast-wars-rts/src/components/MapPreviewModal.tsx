import React, { useEffect, useState } from 'react';
import { Check, Eye, Map as MapIcon, X } from 'lucide-react';
import { MAPS } from '../game/factions';
import { createSkirmishMap, getMapTileCount, MAP_TILES, TILE_SIZE } from '../game/map';
import { MapId, PlayerSlot } from '../game/types';

interface MapPreviewModalProps {
  initialMapId: MapId;
  selectedMapId: MapId;
  canSelect?: boolean;
  onSelectMap?: (mapId: MapId) => void;
  onClose: () => void;
}

const MAP_TACTICAL_NOTES: Record<
  MapId,
  { difficulty: string; resources: string; summary: string }
> = {
  green_meadow: {
    difficulty: 'Standard',
    resources: '12 berry groves',
    summary:
      'Wide open grasslands with light rock outcrops framing expansion pockets and a central stone monolith.',
  },
  twin_rivers: {
    difficulty: 'Standard',
    resources: '12 berry groves',
    summary:
      'Two sweeping east-west rivers divide the north bank, central river valley, and south bank, each linked by three wide wooden fords.',
  },
  canyon_pass: {
    difficulty: 'Tactical',
    resources: '12 berry groves',
    summary:
      'Sun-baked desert sands, warm sandstone canyon walls, scattered cacti, and dry scrub carve tactical passes and sheltered flank pockets.',
  },
  thorn_maze: {
    difficulty: 'Tactical',
    resources: '13 berry groves',
    summary:
      'Full rock labyrinth lined with thorny brown hedges. Wide passages fit every beast, each base sits behind a mini-maze, and every berry grove opens into a buildable clearing.',
  },
  sunken_swamp: {
    difficulty: 'Tactical',
    resources: '24 island berry groves',
    summary:
      'Large flooded marshland linked by reed causeways with abundant island berry bases and a towering mossy swamp tree guarding the central island.',
  },
  sunlit_bowl: {
    difficulty: 'Fast',
    resources: '12 berry groves',
    summary:
      'Compact sunlit meadow speckled with lucky four-leaf clovers, framed by a smooth ring moat and four broad bridges converging on center berries.',
  },
  split_isle: {
    difficulty: 'Tactical',
    resources: '16 berry groves',
    summary:
      'Four corner mainlands plus a lush central sanctuary island fed by four roaring waterfalls pouring inward from the map edges.',
  },
  ruined_grove: {
    difficulty: 'Tactical',
    resources: '24 courtyard groves',
    summary:
      'Overgrown temple ruins centered around a towering climbable stone sanctuary with four outward staircases and shattered pillar & rock barriers you can destroy.',
  },
  crimson_quarry: {
    difficulty: 'Epic',
    resources: '24+ berry groves',
    summary:
      'Snow-blanketed evergreen wilderness framed by bright icy waters with a rich central berry island connected by four bridges.',
  },
  fastest_box: {
    difficulty: 'Fastest',
    resources: '4 unlimited fast bushes',
    summary:
      'Every player starts inside a fortified corner pocket with an unlimited fast-harvesting berry bush right beside their HQ.',
  },
};

const thumbnailUrlCache = new Map<MapId, string>();

function renderMapToCanvas(canvas: HTMLCanvasElement, mapId: MapId, detailed: boolean) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const map = createSkirmishMap(mapId);
  const mapTiles = map.mapTiles || MAP_TILES;
  const w = canvas.width;
  const h = canvas.height;
  const cellW = w / mapTiles;
  const cellH = h / mapTiles;

  const isDesert = mapId === 'canyon_pass';
  const isSnow = mapId === 'crimson_quarry';
  const isMidDarkGrass = mapId === 'split_isle';
  const isDarkGrass = mapId === 'ruined_grove' || mapId === 'sunken_swamp';
  ctx.fillStyle = isDesert
    ? '#dfbe84'
    : isSnow
    ? '#e2edf5'
    : isMidDarkGrass
    ? '#539049'
    : isDarkGrass
    ? '#487e3f'
    : '#5da152';
  ctx.fillRect(0, 0, w, h);

  // 1. Subtle ground tone (grass turf, desert dunes, or snow drifts)
  for (let ty = 0; ty < mapTiles; ty++) {
    for (let tx = 0; tx < mapTiles; tx++) {
      const tile = map.tiles[ty * mapTiles + tx];
      if (tile === 1) {
        ctx.fillStyle = isDesert
          ? '#cca265'
          : isSnow
          ? '#c6d9ea'
          : isMidDarkGrass
          ? '#44793c'
          : isDarkGrass
          ? '#3b6933'
          : '#4c8743';
        ctx.fillRect(tx * cellW, ty * cellH, Math.ceil(cellW), Math.ceil(cellH));
      }
    }
  }

  // 2. Smooth non-squared water (rounded bends + concave peninsula fillets)
  const isWater = (tx: number, ty: number) => {
    if (tx < 0 || ty < 0 || tx >= mapTiles || ty >= mapTiles) return false;
    const t = map.tiles[ty * mapTiles + tx];
    return t === 3 || t === 4;
  };
  const drawWaterCell = (tx: number, ty: number, inset: number, cornerRad: number) => {
    const hasN = isWater(tx, ty - 1);
    const hasS = isWater(tx, ty + 1);
    const hasW = isWater(tx - 1, ty);
    const hasE = isWater(tx + 1, ty);
    const x0 = tx * cellW + (hasW ? -0.35 : inset);
    const y0 = ty * cellH + (hasN ? -0.35 : inset);
    const x1 = (tx + 1) * cellW + (hasE ? 0.35 : -inset);
    const y1 = (ty + 1) * cellH + (hasS ? 0.35 : -inset);
    const rNW = !hasN && !hasW ? cornerRad : 0;
    const rNE = !hasN && !hasE ? cornerRad : 0;
    const rSE = !hasS && !hasE ? cornerRad : 0;
    const rSW = !hasS && !hasW ? cornerRad : 0;
    ctx.beginPath();
    ctx.moveTo(x0 + rNW, y0);
    ctx.lineTo(x1 - rNE, y0);
    if (rNE > 0) ctx.quadraticCurveTo(x1, y0, x1, y0 + rNE);
    ctx.lineTo(x1, y1 - rSE);
    if (rSE > 0) ctx.quadraticCurveTo(x1, y1, x1 - rSE, y1);
    ctx.lineTo(x0 + rSW, y1);
    if (rSW > 0) ctx.quadraticCurveTo(x0, y1, x0, y1 - rSW);
    ctx.lineTo(x0, y0 + rNW);
    if (rNW > 0) ctx.quadraticCurveTo(x0, y0, x0 + rNW, y0);
    ctx.closePath();
    ctx.fill();
  };
  const drawWaterFillets = (rad: number) => {
    for (let ty = 0; ty < mapTiles; ty++) {
      for (let tx = 0; tx < mapTiles; tx++) {
        if (isWater(tx, ty) || map.tiles[ty * mapTiles + tx] === 2) continue;
        const hasN = isWater(tx, ty - 1);
        const hasS = isWater(tx, ty + 1);
        const hasW = isWater(tx - 1, ty);
        const hasE = isWater(tx + 1, ty);
        const x0 = tx * cellW;
        const y0 = ty * cellH;
        const x1 = (tx + 1) * cellW;
        const y1 = (ty + 1) * cellH;
        if (hasN && hasW) {
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x0 + rad, y0);
          ctx.quadraticCurveTo(x0, y0, x0, y0 + rad);
          ctx.closePath();
          ctx.fill();
        }
        if (hasN && hasE) {
          ctx.beginPath();
          ctx.moveTo(x1, y0);
          ctx.lineTo(x1 - rad, y0);
          ctx.quadraticCurveTo(x1, y0, x1, y0 + rad);
          ctx.closePath();
          ctx.fill();
        }
        if (hasS && hasE) {
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x1 - rad, y1);
          ctx.quadraticCurveTo(x1, y1, x1, y1 - rad);
          ctx.closePath();
          ctx.fill();
        }
        if (hasS && hasW) {
          ctx.beginPath();
          ctx.moveTo(x0, y1);
          ctx.lineTo(x0 + rad, y1);
          ctx.quadraticCurveTo(x0, y1, x0, y1 - rad);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  };

  ctx.fillStyle = isSnow ? '#a8e4f5' : '#38bdf8';
  for (let ty = 0; ty < mapTiles; ty++) {
    for (let tx = 0; tx < mapTiles; tx++) {
      if (isWater(tx, ty)) drawWaterCell(tx, ty, 0, cellW * 0.48);
    }
  }
  drawWaterFillets(cellW * 0.45);

  ctx.fillStyle = isSnow ? '#73cce8' : '#2563eb';
  for (let ty = 0; ty < mapTiles; ty++) {
    for (let tx = 0; tx < mapTiles; tx++) {
      if (isWater(tx, ty)) drawWaterCell(tx, ty, cellW * 0.14, cellW * 0.36);
    }
  }
  drawWaterFillets(cellW * 0.28);

  // 3. Bridges, Temple Terrace, Stairways & Contoured Rock Cliffs
  for (let ty = 0; ty < mapTiles; ty++) {
    for (let tx = 0; tx < mapTiles; tx++) {
      const idx = ty * mapTiles + tx;
      const tile = map.tiles[idx];
      const px = tx * cellW;
      const py = ty * cellH;
      if (tile === 4) {
        ctx.fillStyle = '#92400e';
        ctx.fillRect(px, py, Math.ceil(cellW), Math.ceil(cellH));
        if (detailed) {
          ctx.fillStyle = '#b45309';
          ctx.fillRect(px + cellW * 0.1, py + cellH * 0.2, cellW * 0.8, Math.max(1, cellH * 0.28));
        }
      } else if (tile === 5) {
        ctx.fillStyle = (tx + ty) % 2 === 0 ? '#8d9382' : '#7f8575';
        ctx.fillRect(px, py, Math.ceil(cellW), Math.ceil(cellH));
      } else if (tile === 6) {
        ctx.fillStyle = '#aeb4a1';
        ctx.fillRect(px, py, Math.ceil(cellW), Math.ceil(cellH));
        if (detailed) {
          ctx.fillStyle = '#5c6252';
          if (ty < 39 || ty > 44) {
            ctx.fillRect(px, py + cellH * 0.35, Math.ceil(cellW), Math.max(1, cellH * 0.22));
          } else {
            ctx.fillRect(px + cellW * 0.35, py, Math.max(1, cellW * 0.22), Math.ceil(cellH));
          }
        }
      } else if (tile === 2) {
        ctx.fillStyle = isDesert ? '#9b6039' : '#485745';
        ctx.fillRect(px, py, Math.ceil(cellW), Math.ceil(cellH));
        if (detailed) {
          const topOpen = ty > 0 && map.tiles[(ty - 1) * mapTiles + tx] !== 2;
          const botOpen = ty < mapTiles - 1 && map.tiles[(ty + 1) * mapTiles + tx] !== 2;
          if (topOpen) {
            ctx.fillStyle = isDesert ? '#d29a68' : '#6c7e68';
            ctx.fillRect(px, py, Math.ceil(cellW), Math.max(1.5, cellH * 0.28));
          }
          if (botOpen) {
            ctx.fillStyle = isDesert ? '#54311c' : '#263024';
            ctx.fillRect(px, py + cellH * 0.72, Math.ceil(cellW), Math.max(1.5, cellH * 0.28));
          }
        }
        if (mapId === 'thorn_maze') {
          const topOpen = ty > 0 && map.tiles[(ty - 1) * mapTiles + tx] !== 2;
          const botOpen = ty < mapTiles - 1 && map.tiles[(ty + 1) * mapTiles + tx] !== 2;
          const leftOpen = tx > 0 && map.tiles[ty * mapTiles + (tx - 1)] !== 2;
          const rightOpen = tx < mapTiles - 1 && map.tiles[ty * mapTiles + (tx + 1)] !== 2;
          const edgeW = Math.max(1, detailed ? cellW * 0.34 : cellW * 0.38);
          ctx.fillStyle = '#6b3e1f';
          if (topOpen) ctx.fillRect(px, py - edgeW * 0.35, Math.ceil(cellW), edgeW);
          if (botOpen) ctx.fillRect(px, py + cellH - edgeW * 0.65, Math.ceil(cellW), edgeW);
          if (leftOpen) ctx.fillRect(px - edgeW * 0.35, py, edgeW, Math.ceil(cellH));
          if (rightOpen) ctx.fillRect(px + cellW - edgeW * 0.65, py, edgeW, Math.ceil(cellH));
        }
      }
    }
  }

  if (mapId === 'ruined_grove' && detailed) {
    ctx.strokeStyle = '#ca8a04';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(42 * cellW, 42 * cellH, cellW * 1.9, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 4. Special map props & landmarks (4-leaf clovers, swamp tree, waterfalls, destructible mossy ruins, brown stakes)
  if (map.props) {
    for (const p of map.props) {
      if (p.kind === 'clover_4leaf') {
        const cx = (p.x / TILE_SIZE) * cellW;
        const cy = (p.y / TILE_SIZE) * cellH;
        ctx.fillStyle = '#86efac';
        const s = detailed ? Math.max(1.6, cellW * 0.26) : Math.max(1.1, cellW * 0.2);
        ctx.fillRect(cx - s, cy - s * 0.35, s * 2, s * 0.7);
        ctx.fillRect(cx - s * 0.35, cy - s, s * 0.7, s * 2);
      } else if (p.kind === 'cactus') {
        const cx = (p.x / TILE_SIZE) * cellW;
        const cy = (p.y / TILE_SIZE) * cellH;
        ctx.fillStyle = '#2f6f3e';
        const r = detailed ? Math.max(1.5, cellW * 0.26) : Math.max(1.0, cellW * 0.2);
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'evergreen_tree') {
        const cx = (p.x / TILE_SIZE) * cellW;
        const cy = (p.y / TILE_SIZE) * cellH;
        const r = detailed ? Math.max(2.2, cellW * 0.62 * p.scale) : Math.max(1.6, cellW * 0.56 * p.scale);
        ctx.fillStyle = '#14382c';
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#265c49';
        ctx.beginPath();
        ctx.arc(cx - r * 0.12, cy - r * 0.12, r * 0.72, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#eef6fb';
        ctx.beginPath();
        ctx.arc(cx - r * 0.18, cy - r * 0.18, r * 0.34, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'swamp_tree') {
        const cx = (p.x / TILE_SIZE) * cellW;
        const cy = (p.y / TILE_SIZE) * cellH;
        const crownR = detailed ? cellW * 2.9 : cellW * 3.1;
        ctx.fillStyle = '#14532d';
        ctx.beginPath();
        ctx.arc(cx, cy, crownR, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#4d7c0f';
        ctx.beginPath();
        ctx.arc(cx - crownR * 0.15, cy - crownR * 0.1, crownR * 0.74, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#84cc16';
        ctx.beginPath();
        ctx.arc(cx - crownR * 0.2, cy - crownR * 0.2, crownR * 0.44, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#5c381f';
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(2, cellW * 0.85), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  for (const wf of map.waterfalls ?? []) {
    const cx = (wf.x / TILE_SIZE) * cellW;
    const cy = (wf.y / TILE_SIZE) * cellH;
    const span = (wf.width / TILE_SIZE) * cellW;
    ctx.save();
    ctx.translate(cx, cy);
    const rot = wf.dir === 'w' ? 0 : wf.dir === 'n' ? Math.PI * 0.5 : wf.dir === 'e' ? Math.PI : -Math.PI * 0.5;
    ctx.rotate(rot);
    ctx.fillStyle = '#bae6fd';
    ctx.fillRect(-cellW * 0.4, -span * 0.45, cellW * 1.15, span * 0.9);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cellW * 0.15, -span * 0.42, cellW * 0.45, span * 0.84);
    ctx.restore();
  }

  for (const obs of map.obstacles ?? []) {
    const ox = obs.tx * cellW;
    const oy = obs.ty * cellH;
    const ow = obs.tileWidth * cellW;
    const oh = obs.tileHeight * cellH;
    ctx.fillStyle = '#a8a29e';
    ctx.beginPath();
    ctx.arc(ox + ow * 0.34, oy + oh * 0.45, Math.max(1.4, ow * 0.22), 0, Math.PI * 2);
    ctx.arc(ox + ow * 0.68, oy + oh * 0.58, Math.max(1.4, ow * 0.2), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#65a30d';
    ctx.beginPath();
    ctx.arc(ox + ow * 0.48, oy + oh * 0.35, Math.max(1.2, ow * 0.16), 0, Math.PI * 2);
    ctx.fill();
  }

  for (const hz of map.hazards ?? []) {
    const hx = (hz.x / TILE_SIZE) * cellW;
    const hy = (hz.y / TILE_SIZE) * cellH;
    const hr = Math.max(detailed ? 2.8 : 1.7, (hz.radius / TILE_SIZE) * cellW);
    ctx.fillStyle = '#7c4521';
    ctx.beginPath();
    ctx.arc(hx, hy, hr, 0, Math.PI * 2);
    ctx.fill();
    if (detailed) {
      ctx.strokeStyle = '#d6b48c';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }
  }

  // Berry bushes
  for (const r of map.resources) {
    const cx = (r.tx + 0.5) * cellW;
    const cy = (r.ty + 0.5) * cellH;
    const radScale = r.isSuperBerry ? 1.55 : 1.0;
    if (detailed) {
      if (r.isSuperBerry) {
        ctx.fillStyle = 'rgba(250, 204, 21, 0.45)';
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(4.5, cellW * 1.15), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#14532d';
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(2.6, cellW * 0.54 * radScale), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = r.isSuperBerry ? '#fb7185' : '#f43f5e';
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(1.8, cellW * 0.38 * radScale), 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = r.isSuperBerry ? '#facc15' : '#fb7185';
      const sz = Math.max(1.8, cellW * radScale);
      ctx.fillRect(cx - sz * 0.5, cy - sz * 0.5, sz, sz);
    }
  }

  // 4 randomized corner starting HQ locations
  const slots: PlayerSlot[] = [0, 1, 2, 3];
  for (const slot of slots) {
    const start = map.starts[slot];
    const sx = (start.tx + 0.5) * cellW;
    const sy = (start.ty + 0.5) * cellH;
    if (detailed) {
      ctx.fillStyle = 'rgba(12, 10, 7, 0.72)';
      ctx.beginPath();
      ctx.arc(sx, sy, cellW * 2.1, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#fde68a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sx, sy, cellW * 1.9, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#d97706';
      ctx.beginPath();
      ctx.arc(sx, sy, cellW * 1.3, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('?', sx, sy + 0.5);
    } else {
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(
        (start.tx - 1.5) * cellW,
        (start.ty - 1.5) * cellH,
        Math.max(4, cellW * 4),
        Math.max(4, cellH * 4)
      );
    }
  }
}

export function getMapThumbnailUrl(mapId: MapId): string {
  const existing = thumbnailUrlCache.get(mapId);
  if (existing) return existing;
  if (typeof document === 'undefined') return '';
  const canvas = document.createElement('canvas');
  canvas.width = 144;
  canvas.height = 144;
  renderMapToCanvas(canvas, mapId, false);
  const url = canvas.toDataURL();
  thumbnailUrlCache.set(mapId, url);
  return url;
}

export const MapPreviewModal: React.FC<MapPreviewModalProps> = ({
  initialMapId,
  selectedMapId,
  canSelect = true,
  onSelectMap,
  onClose,
}) => {
  const [viewedMapId, setViewedMapId] = useState<MapId>(initialMapId);
  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (!canvasEl) return;
    renderMapToCanvas(canvasEl, viewedMapId, true);
  }, [canvasEl, viewedMapId]);

  const meta = MAPS.find((m) => m.id === viewedMapId) ?? MAPS[0];
  const notes = MAP_TACTICAL_NOTES[viewedMapId];
  const isAlreadySelected = viewedMapId === selectedMapId;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-3 md:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[820px] max-h-[92vh] overflow-y-auto bw-scroll bw-panel rounded-2xl p-5 md:p-6 text-stone-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 mb-4 pb-3 border-b border-[#4a3c22]">
          <div className="flex items-center gap-2.5">
            <MapIcon className="w-5 h-5 text-[#fbd85d]" />
            <h2 className="font-pixel text-lg text-[#fbd85d]">Map Preview</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close map preview"
            className="bw-bronze-btn rounded-lg p-1.5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Map Switcher Tabs */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 mb-4">
          {MAPS.map((m) => {
            const viewing = m.id === viewedMapId;
            const currentPick = m.id === selectedMapId;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setViewedMapId(m.id)}
                className={`rounded-lg px-2 py-2 text-left transition-colors cursor-pointer border flex items-center gap-2 ${
                  viewing
                    ? 'bg-[#3b2f17] border-[#e8b43c] text-stone-100 shadow-[inset_0_0_0_1px_rgba(251,216,93,0.35)]'
                    : 'bg-[#2a2215] border-[#4b3e24] text-stone-300 hover:border-[#8f743e]'
                }`}
              >
                <img
                  src={getMapThumbnailUrl(m.id)}
                  alt={m.name}
                  className="w-7 h-7 rounded-[4px] border border-[#5d4a26] shrink-0 object-cover"
                />
                <div className="min-w-0">
                  <div className="font-bold text-[11px] leading-tight truncate">{m.name}</div>
                  {currentPick && (
                    <div className="text-[9px] text-[#fbd85d] font-semibold mt-0.5">Active</div>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* Main Preview + Details */}
        <div className="grid grid-cols-1 md:grid-cols-[360px_1fr] gap-4 items-start">
          <div className="bg-[#141009] border-2 border-[#5d4a26] rounded-lg p-2 flex items-center justify-center">
            <canvas
              ref={setCanvasEl}
              width={432}
              height={432}
              className="w-full max-w-[344px] aspect-square rounded border border-[#362c1a]"
            />
          </div>

          <div className="space-y-3">
            <div className="bg-[#1a150d] border border-[#4b3e24] rounded-lg p-3.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-base font-extrabold text-[#fbd85d]">{meta.name}</h3>
                <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-[#2e2516] border border-[#6e562b] text-[#e5dcc5]">
                  {notes.difficulty}
                </span>
              </div>
              <p className="text-xs text-[#d6cbb0] mt-1.5 leading-relaxed">{notes.summary}</p>
              <div className="mt-2.5 pt-2.5 border-t border-[#362c1a] text-xs space-y-1">
                <div className="flex justify-between gap-2">
                  <span className="text-[#a89c7c]">Berry Patches:</span>
                  <span className="text-stone-100 font-semibold">{notes.resources}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#a89c7c]">Map Size:</span>
                  <span className="text-stone-100 font-semibold">
                    {(() => {
                      const t = getMapTileCount(viewedMapId);
                      if (t <= 60) return `Small (${t}x${t})`;
                      if (t <= 76) return `Standard (${t}x${t})`;
                      if (t <= 88) return `Medium-Large (${t}x${t})`;
                      if (t <= 100) return `Large (${t}x${t})`;
                      return `Largest (${t}x${t})`;
                    })()}
                  </span>
                </div>
              </div>
            </div>

            {/* Terrain & Spawn Legend */}
            <div className="bg-[#1a150d] border border-[#4b3e24] rounded-lg p-3.5">
              <div className="text-[11px] font-semibold tracking-widest uppercase text-[#a89c7c] mb-2">
                Map Legend
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs text-[#d6cbb0]">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-xs bg-[#5da152] border border-[#3a6b33] shrink-0" />
                  <span>Meadow Ground</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-xs bg-[#485745] border border-[#6c7e68] shrink-0" />
                  <span>Rock Cliffs</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-xs bg-[#2563eb] border border-[#60a5fa] shrink-0" />
                  <span>Deep Water</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-xs bg-[#92400e] border border-[#b45309] shrink-0" />
                  <span>Ford Bridge</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-[#f43f5e] border border-[#14532d] shrink-0" />
                  <span>Berry Bushes</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-[#d97706] border border-[#fde68a] shrink-0" />
                  <span>Starting Bases</span>
                </div>
              </div>
            </div>

            {/* Footer Actions */}
            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="bw-bronze-btn rounded-lg px-4 py-2 font-bold text-xs cursor-pointer"
              >
                Close
              </button>
              {canSelect && onSelectMap && (
                <button
                  type="button"
                  onClick={() => {
                    onSelectMap(viewedMapId);
                    onClose();
                  }}
                  className="bw-gold-btn inline-flex items-center gap-1.5 rounded-lg px-5 py-2 font-bold text-xs cursor-pointer"
                >
                  {isAlreadySelected ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Using This Map</span>
                    </>
                  ) : (
                    <>
                      <Eye className="w-3.5 h-3.5" />
                      <span>Select {meta.name}</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
