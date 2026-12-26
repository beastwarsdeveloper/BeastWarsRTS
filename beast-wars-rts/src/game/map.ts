import type {
  MapHazard,
  MapId,
  MapObstacle,
  MapProp,
  MapPropKind,
  MapWaterfall,
  PlayerSlot,
  ResourceNode,
} from './types.ts';

export const TILE_SIZE = 32;
export const MAP_TILES = 72;
export const WORLD_SIZE = TILE_SIZE * MAP_TILES; // 2304 x 2304
export const SANDBOX_MAP_TILES = 44; // 1408 x 1408 completely open smaller arena

// 0 = meadow grass, 1 = deep meadow band, 2 = mossy rock cliff, 3 = river/lake water, 4 = log bridge, 5 = temple stone terrace, 6 = temple stairs
export type TileKind = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface GameMap {
  mapId: MapId;
  mapTiles: number;
  worldSize: number;
  tiles: Uint8Array;
  variants: Uint8Array;
  blocked: Uint8Array; // 1 if cliff, water, berry, obstacle, or building
  buildingBlocked: Uint8Array; // 1 if cliff, berry, obstacle, or building (swimmers can pass water)
  creep: Uint8Array; // 1 if insect creep present
  fog: Uint8Array; // 0 = unexplored, 1 = explored, 2 = visible
  resources: ResourceNode[];
  props: MapProp[];
  obstacles: MapObstacle[];
  hazards: MapHazard[];
  waterfalls: MapWaterfall[];
  isFastest?: boolean;
  starts: Record<PlayerSlot, { tx: number; ty: number }>;
  playerBuiltBridges: Set<number>;
  gateOwners: Int8Array; // -1 if none, else PlayerSlot of completed gate owner
  gateWidths: Uint8Array; // contiguous same-owner same-orientation gate count at each gate tile
  buildingIds: Int32Array; // 0 = non-building, -1 = wall/gate, >0 = non-wall/non-gate building id
}

export function getMapTileCount(mapId: MapId): number {
  switch (mapId) {
    case 'sunlit_bowl':
      return 56;
    case 'ruined_grove':
      return 84;
    case 'thorn_maze':
    case 'sunken_swamp':
    case 'crimson_quarry':
      return 96;
    case 'fastest_box':
      return 112;
    default:
      return MAP_TILES;
  }
}

export function getRequiredGateWidth(unitSize: number): number {
  if (unitSize >= 26) return 3; // Colossal Mammoth (27), T-Rex (28)
  if (unitSize >= 18) return 2; // Large beasts: Porcupine, Rhino, Elephant, Mantis, Croc, etc.
  return 1;
}

export interface GateMaskInput {
  defId: string;
  owner: PlayerSlot;
  tx: number;
  ty: number;
  isComplete: boolean;
  orientation?: 'h' | 'v';
}

export function recomputeGateMasks(
  map: GameMap,
  buildings: ReadonlyArray<GateMaskInput>,
  mapTiles = map.mapTiles || MAP_TILES
): void {
  map.gateOwners.fill(-1);
  map.gateWidths.fill(0);

  const wallOrGateAt = new Map<string, Set<PlayerSlot>>();
  for (const b of buildings) {
    if (b.defId !== 'm_wall' && b.defId !== 'm_gate') continue;
    const key = `${b.tx},${b.ty}`;
    let set = wallOrGateAt.get(key);
    if (!set) {
      set = new Set<PlayerSlot>();
      wallOrGateAt.set(key, set);
    }
    set.add(b.owner);
  }
  const hasWallOrGate = (owner: PlayerSlot, tx: number, ty: number) =>
    wallOrGateAt.get(`${tx},${ty}`)?.has(owner) ?? false;

  const resolvedGates = new Map<string, { owner: PlayerSlot; ori: 'h' | 'v'; tx: number; ty: number }>();
  for (const b of buildings) {
    if (b.defId !== 'm_gate' || !b.isComplete) continue;
    let ori: 'h' | 'v' = b.orientation === 'v' || b.orientation === 'h' ? b.orientation : 'h';
    if (b.orientation !== 'h' && b.orientation !== 'v') {
      const hasNS = hasWallOrGate(b.owner, b.tx, b.ty - 1) || hasWallOrGate(b.owner, b.tx, b.ty + 1);
      const hasEW = hasWallOrGate(b.owner, b.tx - 1, b.ty) || hasWallOrGate(b.owner, b.tx + 1, b.ty);
      if (hasNS && !hasEW) ori = 'v';
      else if (hasEW && !hasNS) ori = 'h';
    }
    resolvedGates.set(`${b.tx},${b.ty}`, { owner: b.owner, ori, tx: b.tx, ty: b.ty });
  }

  for (const g of resolvedGates.values()) {
    const idx = g.ty * mapTiles + g.tx;
    if (idx < 0 || idx >= map.gateOwners.length) continue;
    map.gateOwners[idx] = g.owner;
    let count = 1;
    if (g.ori === 'h') {
      for (let dx = -1; ; dx--) {
        const nb = resolvedGates.get(`${g.tx + dx},${g.ty}`);
        if (!nb || nb.owner !== g.owner || nb.ori !== 'h') break;
        count++;
      }
      for (let dx = 1; ; dx++) {
        const nb = resolvedGates.get(`${g.tx + dx},${g.ty}`);
        if (!nb || nb.owner !== g.owner || nb.ori !== 'h') break;
        count++;
      }
    } else {
      for (let dy = -1; ; dy--) {
        const nb = resolvedGates.get(`${g.tx},${g.ty + dy}`);
        if (!nb || nb.owner !== g.owner || nb.ori !== 'v') break;
        count++;
      }
      for (let dy = 1; ; dy++) {
        const nb = resolvedGates.get(`${g.tx},${g.ty + dy}`);
        if (!nb || nb.owner !== g.owner || nb.ori !== 'v') break;
        count++;
      }
    }
    map.gateWidths[idx] = Math.min(255, count);
  }
}

export interface BuildingGridInput {
  id: number;
  isWallOrGate: boolean;
  tx: number;
  ty: number;
  tileWidth: number;
  tileHeight: number;
}

export function recomputeBuildingGrid(
  map: GameMap,
  buildings: ReadonlyArray<BuildingGridInput>,
  mapTiles = map.mapTiles || MAP_TILES
): void {
  if (!map.buildingIds) {
    map.buildingIds = new Int32Array(mapTiles * mapTiles);
  } else {
    map.buildingIds.fill(0);
  }
  for (const b of buildings) {
    const val = b.isWallOrGate ? -1 : b.id;
    for (let dy = 0; dy < b.tileHeight; dy++) {
      for (let dx = 0; dx < b.tileWidth; dx++) {
        const tx = b.tx + dx;
        const ty = b.ty + dy;
        if (tx >= 0 && ty >= 0 && tx < mapTiles && ty < mapTiles) {
          map.buildingIds[ty * mapTiles + tx] = val;
        }
      }
    }
  }
}

export function createSkirmishMap(mapId: MapId = 'green_meadow'): GameMap {
  const tilesCount = getMapTileCount(mapId);
  const isLargeMap = tilesCount >= 96;
  const isFastest = mapId === 'fastest_box';
  const worldSize = tilesCount * TILE_SIZE;
  const halfTiles = Math.floor(tilesCount / 2);
  const centerCoord = (tilesCount - 1) / 2;
  const startCorner = mapId === 'sunlit_bowl' ? 10 : isFastest ? 13 : 12;

  const size = tilesCount * tilesCount;
  const tiles = new Uint8Array(size);
  const variants = new Uint8Array(size);
  const blocked = new Uint8Array(size);
  const buildingBlocked = new Uint8Array(size);
  const creep = new Uint8Array(size);
  const fog = new Uint8Array(size);
  const gateOwners = new Int8Array(size).fill(-1);
  const gateWidths = new Uint8Array(size);
  const buildingIds = new Int32Array(size);

  const hashTile = (tx: number, ty: number) =>
    (((tx * 73856093) ^ (ty * 19349663) ^ ((tx + 17) * (ty + 31) * 83492791)) >>> 0);

  for (let ty = 0; ty < tilesCount; ty++) {
    for (let tx = 0; tx < tilesCount; tx++) {
      const idx = ty * tilesCount + tx;
      variants[idx] = hashTile(tx, ty) % 16;
    }
  }

  const setTile = (tx: number, ty: number, kind: TileKind) => {
    if (tx < 0 || ty < 0 || tx >= tilesCount || ty >= tilesCount) return;
    const idx = ty * tilesCount + tx;
    tiles[idx] = kind;
    if (kind === 2) {
      blocked[idx] = 1;
      buildingBlocked[idx] = 1;
    } else if (kind === 3) {
      blocked[idx] = 1;
      buildingBlocked[idx] = 0; // swimmers can cross water
    } else {
      blocked[idx] = 0;
      buildingBlocked[idx] = 0;
    }
  };

  // 4-way 90-degree rotational symmetry around map center
  const rot4Coords = (tx: number, ty: number): Array<[number, number]> => [
    [tx, ty],
    [tilesCount - 1 - ty, tx],
    [tilesCount - 1 - tx, tilesCount - 1 - ty],
    [ty, tilesCount - 1 - tx],
  ];

  const setTileRot4 = (tx: number, ty: number, kind: TileKind) => {
    for (const [rx, ry] of rot4Coords(tx, ty)) {
      setTile(rx, ry, kind);
    }
  };

  // 4-way horizontal + vertical mirror symmetry (used for twin_rivers)
  const mirror4Coords = (tx: number, ty: number): Array<[number, number]> => [
    [tx, ty],
    [tilesCount - 1 - tx, ty],
    [tilesCount - 1 - tx, tilesCount - 1 - ty],
    [tx, tilesCount - 1 - ty],
  ];

  const mirrorQt = (qt: 0 | 1 | 2 | 3, qIdx: number): 0 | 1 | 2 | 3 => {
    if (qIdx === 1) return (qt ^ 1) as 0 | 1 | 2 | 3;
    if (qIdx === 2) return (qt ^ 2) as 0 | 1 | 2 | 3;
    if (qIdx === 3) return (qt ^ 3) as 0 | 1 | 2 | 3;
    return qt;
  };

  const blobRot4 = (cx: number, cy: number, rx: number, ry: number, kind: TileKind, jitter = 0.24) => {
    const rMaxX = Math.ceil(rx + 1);
    const rMaxY = Math.ceil(ry + 1);
    for (let dy = -rMaxY; dy <= rMaxY; dy++) {
      for (let dx = -rMaxX; dx <= rMaxX; dx++) {
        const tx = Math.round(cx + dx);
        const ty = Math.round(cy + dy);
        const frac = (hashTile(tx, ty) % 1000) / 1000;
        const d = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry);
        if (d <= 1.0 + (frac - 0.5) * jitter) {
          setTileRot4(tx, ty, kind);
        }
      }
    }
  };

  const ridgeRot4 = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    radius: number,
    kind: TileKind,
    jitter = 0.2
  ) => {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2 + 1;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const px = x0 + (x1 - x0) * t;
      const py = y0 + (y1 - y0) * t;
      blobRot4(px, py, radius, radius, kind, jitter);
    }
  };

  const clearCircleRot4 = (cx: number, cy: number, radius: number) => {
    const rMax = Math.ceil(radius);
    for (let dy = -rMax; dy <= rMax; dy++) {
      for (let dx = -rMax; dx <= rMax; dx++) {
        if (dx * dx + dy * dy <= radius * radius) {
          const tx = Math.round(cx + dx);
          const ty = Math.round(cy + dy);
          for (const [rx, ry] of rot4Coords(tx, ty)) {
            if (rx > 0 && ry > 0 && rx < tilesCount - 1 && ry < tilesCount - 1) {
              setTile(rx, ry, 0);
            }
          }
        }
      }
    }
  };

  const clearRectRot4 = (x0: number, y0: number, x1: number, y1: number) => {
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        for (const [rx, ry] of rot4Coords(tx, ty)) {
          if (rx > 0 && ry > 0 && rx < tilesCount - 1 && ry < tilesCount - 1) {
            setTile(rx, ry, 0);
          }
        }
      }
    }
  };

  // Organic symmetrical deep-meadow turf bands (tiles = 1)
  for (let ty = 1; ty < halfTiles; ty++) {
    for (let tx = 1; tx < halfTiles; tx++) {
      const band = Math.sin(tx * 0.26 + ty * 0.19) + Math.cos((tx - ty) * 0.22);
      if (band > 0.58) {
        setTileRot4(tx, ty, 1);
      }
    }
  }

  // Perimeter border cliffs (or bright icy waters on Frost Isle) + natural sculpted coves & promontories
  const borderKind: TileKind = mapId === 'crimson_quarry' ? 3 : 2;
  for (let i = 0; i < tilesCount; i++) {
    setTile(i, 0, borderKind);
    setTile(i, tilesCount - 1, borderKind);
    setTile(0, i, borderKind);
    setTile(tilesCount - 1, i, borderKind);
  }
  blobRot4(2.5, 2.5, 2.5, 2.5, borderKind, 0.26);
  blobRot4(5.5, 1.5, 1.8, 1.3, borderKind, 0.22);
  blobRot4(1.5, 5.5, 1.3, 1.8, borderKind, 0.22);
  blobRot4(Math.round(tilesCount * 0.28) + 0.5, 1.6, 2.2, 1.5, borderKind, 0.22);

  if (mapId === 'green_meadow') {
    blobRot4(35, 19, 1.9, 2.0, 2, 0.24);
    blobRot4(28, 30, 2.0, 1.8, 2, 0.24);
    blobRot4(centerCoord, centerCoord, 1.8, 1.8, 2, 0.15);
  } else if (mapId === 'twin_rivers') {
    // 72x72 Twin Rivers: two sweeping West-East rivers divide the North Bank, Central River Valley, and South Bank
    const northRiverY = (tx: number) =>
      20.2 + Math.cos(((tx - centerCoord) / (tilesCount * 0.48)) * Math.PI * 1.4) * 1.4;

    for (let tx = 1; tx < tilesCount - 1; tx++) {
      const cyN = northRiverY(tx);
      for (let dy = -2; dy <= 2; dy++) {
        const ty = Math.round(cyN + dy);
        if (ty <= 1 || ty >= tilesCount - 2) continue;
        if (Math.abs(ty - cyN) <= 1.68) {
          setTile(tx, ty, 3);
          setTile(tx, tilesCount - 1 - ty, 3);
        }
      }
    }

    // Three wide walkable wooden fords across each river (West, Center, East)
    const fordRanges: Array<[number, number]> = [
      [10, 14],
      [33, 38],
      [tilesCount - 15, tilesCount - 11],
    ];
    for (const [fx0, fx1] of fordRanges) {
      for (let tx = fx0; tx <= fx1; tx++) {
        const cyN = northRiverY(tx);
        for (let ty = Math.floor(cyN - 2.3); ty <= Math.ceil(cyN + 2.3); ty++) {
          if (ty > 1 && ty < tilesCount - 2) {
            setTile(tx, ty, 4);
            setTile(tx, tilesCount - 1 - ty, 4);
          }
        }
      }
    }

    // Central river valley monolith
    blobRot4(centerCoord, centerCoord, 1.8, 1.8, 2, 0.16);
  } else if (mapId === 'canyon_pass') {
    // 72x72 Canyon Pass: sweeping cardinal canyon spines, diagonal mesa bluffs, and a tight central canyon ring with 4 tactical passes
    ridgeRot4(35.5, 1.5, 35.5, 14.5, 2.2, 2, 0.14);
    ridgeRot4(21.0, 20.5, 26.5, 26.0, 2.0, 2, 0.13);
    ridgeRot4(26.0, 30.0, 31.0, 30.0, 1.55, 2, 0.10);
    blobRot4(centerCoord, centerCoord, 2.3, 2.3, 2, 0.16);
  } else if (mapId === 'thorn_maze') {
    // 96x96 Thorn Maze: full 15x15 4-way symmetric rock labyrinth
    // Every corridor is 4 tiles wide (128px) so even T-Rex & Mammoth pass easily.
    // Walls are 2 tiles thick (64px) and lined with cosmetic brown thorn bushes.
    tiles.fill(2);
    blocked.fill(1);
    buildingBlocked.fill(1);

    const CELL_SIZE = 4;
    const WALL_THICK = 2;
    const STRIDE = CELL_SIZE + WALL_THICK; // 6
    const OFFSET = 4; // 4-tile outer rock rim on all sides -> cell 7 is exact center (46..49)
    const GRID = 15;

    const openCell = (r: number, c: number) => {
      const x0 = OFFSET + c * STRIDE;
      const y0 = OFFSET + r * STRIDE;
      for (let ty = y0; ty < y0 + CELL_SIZE; ty++) {
        for (let tx = x0; tx < x0 + CELL_SIZE; tx++) {
          setTile(tx, ty, 0);
        }
      }
    };

    const openRectCells = (r0: number, c0: number, r1: number, c1: number) => {
      const x0 = OFFSET + c0 * STRIDE;
      const y0 = OFFSET + r0 * STRIDE;
      const x1 = OFFSET + c1 * STRIDE + CELL_SIZE - 1;
      const y1 = OFFSET + r1 * STRIDE + CELL_SIZE - 1;
      for (let ty = y0; ty <= y1; ty++) {
        for (let tx = x0; tx <= x1; tx++) {
          setTile(tx, ty, 0);
        }
      }
    };

    const rot4Cell = (r: number, c: number): Array<[number, number]> => [
      [r, c],
      [c, GRID - 1 - r],
      [GRID - 1 - r, GRID - 1 - c],
      [GRID - 1 - c, r],
    ];

    const openPassage = (r1: number, c1: number, r2: number, c2: number) => {
      openCell(r1, c1);
      openCell(r2, c2);
      if (r1 === r2 && Math.abs(c1 - c2) === 1) {
        const minC = Math.min(c1, c2);
        const wx0 = OFFSET + minC * STRIDE + CELL_SIZE;
        const wy0 = OFFSET + r1 * STRIDE;
        for (let ty = wy0; ty < wy0 + CELL_SIZE; ty++) {
          for (let tx = wx0; tx < wx0 + WALL_THICK; tx++) {
            setTile(tx, ty, 0);
          }
        }
      } else if (c1 === c2 && Math.abs(r1 - r2) === 1) {
        const minR = Math.min(r1, r2);
        const wx0 = OFFSET + c1 * STRIDE;
        const wy0 = OFFSET + minR * STRIDE + CELL_SIZE;
        for (let ty = wy0; ty < wy0 + WALL_THICK; ty++) {
          for (let tx = wx0; tx < wx0 + CELL_SIZE; tx++) {
            setTile(tx, ty, 0);
          }
        }
      }
    };

    const openPassageRot4 = (r1: number, c1: number, r2: number, c2: number) => {
      const a = rot4Cell(r1, c1);
      const b = rot4Cell(r2, c2);
      for (let q = 0; q < 4; q++) {
        openPassage(a[q][0], a[q][1], b[q][0], b[q][1]);
      }
    };

    // Carve all 15x15 maze cell rooms
    for (let r = 0; r < GRID; r++) {
      for (let c = 0; c < GRID; c++) {
        openCell(r, c);
      }
    }

    // 1. Spacious clearings for every berry grove (HQ + multiple buildings fit comfortably)
    // Corner Main Bases (16x16 tiles each)
    for (let q = 0; q < 4; q++) {
      const a = rot4Cell(0, 0)[q];
      const b = rot4Cell(2, 2)[q];
      openRectCells(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]));
    }
    // Natural Expansions (10x10 tiles each)
    for (let q = 0; q < 4; q++) {
      const a = rot4Cell(0, 5)[q];
      const b = rot4Cell(1, 6)[q];
      openRectCells(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]));
    }
    // Mid-Flank Contested Expansions (10x10 tiles each)
    for (let q = 0; q < 4; q++) {
      const a = rot4Cell(4, 2)[q];
      const b = rot4Cell(5, 3)[q];
      openRectCells(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]));
    }
    // Central Grand Prize Chamber (16x16 tiles)
    openRectCells(6, 6, 8, 8);

    // 2. Mini-maze protecting each Main Base (single exit weaving around the base pocket)
    openPassageRot4(2, 1, 3, 1);
    openPassageRot4(3, 1, 3, 0); // dead-end scouting alcove near outer wall
    openPassageRot4(3, 1, 3, 2);
    openPassageRot4(3, 2, 3, 3);
    openPassageRot4(3, 3, 2, 3);
    openPassageRot4(2, 3, 1, 3);
    openPassageRot4(1, 3, 0, 3);
    openPassageRot4(0, 3, 0, 4);
    openPassageRot4(0, 4, 0, 5); // enters Natural Expansion after winding mini-maze

    // 3. Outer dead-end spur & mini-branch near each base/natural
    openPassageRot4(1, 4, 2, 4);
    openPassageRot4(2, 4, 2, 5);
    openPassageRot4(2, 5, 3, 5); // connects back down into the deeper maze
    openPassageRot4(1, 4, 1, 5); // tight inner backdoor loop? No, keep blocked? Actually nice flank turn!
    openPassageRot4(3, 5, 3, 6);
    openPassageRot4(3, 6, 2, 6); // pocket alcove beside Natural

    // 4. Outer perimeter labyrinth linking toward adjacent player quadrants
    openPassageRot4(3, 0, 4, 0);
    openPassageRot4(4, 0, 4, 1); // dead-end ambush alcove off outer corridor
    openPassageRot4(4, 0, 5, 0);
    openPassageRot4(5, 0, 5, 1);
    openPassageRot4(5, 1, 6, 1);
    openPassageRot4(6, 1, 6, 0);
    openPassageRot4(6, 0, 7, 0); // joins neighbor quadrant's (0, 7) axis!
    openPassageRot4(0, 6, 0, 7);
    openPassageRot4(0, 7, 1, 7);
    openPassageRot4(1, 7, 2, 7);
    openPassageRot4(2, 7, 3, 7);

    // 5. Mid-flank maze connecting to the Side Expansion (4..5, 2..3)
    openPassageRot4(3, 3, 3, 4);
    openPassageRot4(3, 4, 4, 4);
    openPassageRot4(4, 4, 4, 3); // entry into Side Expansion from mini-maze hub
    openPassageRot4(5, 2, 6, 2); // exit south out of Side Expansion into larger central maze
    openPassageRot4(6, 2, 6, 3);
    openPassageRot4(6, 3, 6, 4);
    openPassageRot4(6, 4, 5, 4); // loop with twisty wall
    openPassageRot4(5, 4, 5, 5);
    openPassageRot4(5, 5, 6, 5); // connects alcove beside Center Chamber

    // 6. Larger central labyrinth connecting all 4 quadrants & the Central Grand Chamber
    openPassageRot4(3, 5, 4, 5);
    openPassageRot4(4, 5, 4, 6);
    openPassageRot4(4, 6, 3, 6);
    openPassageRot4(4, 6, 4, 7);
    openPassageRot4(4, 7, 5, 7);
    openPassageRot4(5, 7, 6, 7); // North/East/South/West diagonal-ish maze gate into Center Chamber
    openPassageRot4(5, 5, 5, 6);
    openPassageRot4(5, 6, 6, 6); // second winding approach to Center Chamber
    openPassageRot4(6, 1, 7, 1); // dead-end flank off the west border
    openPassageRot4(7, 1, 7, 2);
    openPassageRot4(7, 2, 7, 3);
    openPassageRot4(7, 3, 7, 4);
    openPassageRot4(7, 4, 6, 4);
    openPassageRot4(7, 4, 7, 5);
    openPassageRot4(7, 5, 8, 5); // connects through dead-end/twist near center flank

    // Subtle deep-meadow variation tiles inside open maze turf
    for (let ty = 4; ty < tilesCount - 4; ty++) {
      for (let tx = 4; tx < tilesCount - 4; tx++) {
        const idx = ty * tilesCount + tx;
        if (tiles[idx] === 0 && hashTile(tx * 5 + 3, ty * 7 + 11) % 7 === 0) {
          tiles[idx] = 1;
        }
      }
    }
  } else if (mapId === 'sunken_swamp') {
    blobRot4(34.5, 9.5, 2.3, 3.0, 3, 0.18);
    blobRot4(47.0, 10.5, 3.0, 3.8, 3, 0.2);
    blobRot4(45.5, 29.5, 2.9, 3.4, 3, 0.2);
    blobRot4(46.5, 41.0, 3.2, 3.2, 3, 0.2);

    ridgeRot4(42.5, 9.5, 52.5, 9.5, 1.35, 4, 0.04);
    ridgeRot4(40, 40, 46.5, 46.5, 1.45, 4, 0.04);
    ridgeRot4(45.5, 25, 45.5, 34, 1.35, 4, 0.04);

    // Lush walkable central swamp island around the giant ancient mossy swamp tree
    for (let ty = 41; ty <= 54; ty++) {
      for (let tx = 41; tx <= 54; tx++) {
        const d = Math.hypot(tx - centerCoord, ty - centerCoord);
        if (d <= 6.2) {
          const idx = ty * tilesCount + tx;
          tiles[idx] = hashTile(tx, ty) % 3 === 0 ? 1 : 0;
          blocked[idx] = 0;
          buildingBlocked[idx] = 0;
        }
      }
    }
    // Solid 2x2 central tree trunk footprint (47..48, 47..48): units walk around it, not onto the trunk
    for (let ty = 47; ty <= 48; ty++) {
      for (let tx = 47; tx <= 48; tx++) {
        const idx = ty * tilesCount + tx;
        tiles[idx] = 1;
        blocked[idx] = 1;
        buildingBlocked[idx] = 1;
      }
    }
  } else if (mapId === 'sunlit_bowl') {
    // 56x56 Clover Bowl: compact fast skirmish arena with central clover water ring, 4 broad bridges & side rock spurs
    blobRot4(17.5, 17.5, 1.3, 1.3, 2, 0.18);

    // Central circular moat ring around clover sanctuary
    for (let ty = 17; ty < 39; ty++) {
      for (let tx = 17; tx < 39; tx++) {
        const d = Math.hypot(tx - centerCoord, ty - centerCoord);
        if (d >= 7.8 && d <= 10.0) {
          setTile(tx, ty, 3);
        }
      }
    }
    // 4 broad 4-tile log bridges connecting every quadrant cleanly into the central clover island
    for (let bx = 26; bx <= 29; bx++) {
      for (let by = 17; by <= 22; by++) {
        setTileRot4(bx, by, 4);
      }
    }
    clearCircleRot4(centerCoord, centerCoord, 7.2);
  } else if (mapId === 'split_isle') {
    // 72x72 Four Falls: corner islands divided from each other & large central island by deep rivers fed by 4 edge waterfalls
    for (let ty = 20; ty < 52; ty++) {
      for (let tx = 20; tx < 52; tx++) {
        const d = Math.hypot(tx - centerCoord, ty - centerCoord);
        if (d >= 11.4 && d <= 14.8) {
          setTile(tx, ty, 3);
        }
      }
    }
    ridgeRot4(35.5, 1.5, 35.5, 22, 1.7, 3, 0.1);
    // Ensure crisp 4-tile-wide waterfall mouths meeting all 4 perimeter edges
    for (let wx = 34; wx <= 37; wx++) {
      setTileRot4(wx, 1, 3);
      setTileRot4(wx, 2, 3);
    }

    // Wide outer side bridges + broad diagonal bridges onto the central island
    for (let bx = 33; bx <= 38; bx++) {
      for (let by = 11; by <= 15; by++) {
        setTileRot4(bx, by, 4);
      }
    }
    ridgeRot4(23.5, 23.5, 28.5, 28.5, 2.0, 4, 0.04);

    clearCircleRot4(centerCoord, centerCoord, 10.6);
    blobRot4(centerCoord, centerCoord, 1.6, 1.6, 2, 0.14);
  } else if (mapId === 'ruined_grove') {
    // 84x84 Mossy Ruins: ancient temple courtyard walls with wide breached gates & tranquil flank pools
    ridgeRot4(20, 19, 27, 19, 1.25, 2, 0.10);
    ridgeRot4(19, 20, 19, 27, 1.25, 2, 0.10);
    ridgeRot4(41.5, 4, 41.5, 14, 1.45, 2, 0.14);

    // Tranquil central forest pools with footbridges
    blobRot4(41.5, 27, 2.4, 2.4, 3, 0.16);
    ridgeRot4(38.5, 27, 44.5, 27, 1.15, 4, 0.02);
  } else if (mapId === 'crimson_quarry') {
    // 96x96 Frost Isle: zero rocks, light glacial water borders & lakes, central ice island surrounded by water with 4 wide bridges
    for (let ty = 1; ty < tilesCount - 1; ty++) {
      for (let tx = 1; tx < tilesCount - 1; tx++) {
        const d = Math.hypot(tx - centerCoord, ty - centerCoord);
        const wobble = (Math.sin(tx * 0.35 + ty * 0.27) + Math.cos((tx - ty) * 0.31)) * 0.38;
        if (d + wobble <= 17.0 && d + wobble >= 10.8) {
          setTile(tx, ty, 3);
        } else if (d + wobble < 10.8) {
          setTile(tx, ty, d < 7.8 ? 0 : 1);
        }
      }
    }
    // Gentle outer icy coves extending smoothly from perimeter water
    blobRot4(47.5, 2.5, 3.0, 2.2, 3, 0.18);
    // Four wide walkable bridges connecting mainland onto the central ice island (N, S, W, E)
    for (let w = 46; w <= 49; w++) {
      for (let span = 28; span <= 39; span++) {
        setTileRot4(w, span, 4);
      }
    }
    // Clear snowy landing pads at center and bridge approaches
    clearCircleRot4(centerCoord, centerCoord, 9.2);
  } else if (mapId === 'fastest_box') {
    // 112x112 Fastest Map: 4 generous rock-walled corner boxes with wide single choke ramp + massive open central arena
    ridgeRot4(28.5, 1, 28.5, 22, 1.45, 2, 0.06);
    ridgeRot4(1, 28.5, 22, 28.5, 1.45, 2, 0.06);
    // Clean diagonal choke doorway at corner of each box (6+ tiles wide so Mammoths & T-Rexes never jam)
    clearCircleRot4(26.5, 26.5, 4.8);
    clearRectRot4(4, 4, 25, 25);

    // Vast central arena with subtle outer oasis pools & 4 symmetrical tactical pillars
    blobRot4(55.5, 11, 3.2, 2.5, 3, 0.18);
    blobRot4(43, 43, 1.9, 1.9, 2, 0.16);
    blobRot4(centerCoord, centerCoord, 2.3, 2.3, 2, 0.14);
  }

  // Natural solid corner cove extending smoothly from outer border (0,0) around starting berries
  const carveCornerCoveRot4 = (cx: number, cy: number, clearRadius: number, coveKind: TileKind = 2) => {
    const maxCoord = Math.max(cx, cy) + 4;
    for (let ty = 1; ty <= maxCoord; ty++) {
      for (let tx = 1; tx <= maxCoord; tx++) {
        if (tx >= tilesCount - 1 || ty >= tilesCount - 1) continue;
        const d = Math.hypot(tx - cx, ty - cy);
        const overX = Math.max(0, tx - (cx - 0.5));
        const overY = Math.max(0, ty - (cy - 0.5));
        const taper = 0.65 * overX * overX + 0.65 * overY * overY;
        const jitter = (((hashTile(tx, ty) % 1000) / 1000) - 0.5) * 0.35;
        if (d + jitter >= clearRadius + taper) {
          setTileRot4(tx, ty, coveKind);
        }
      }
    }
  };

  const toLocalArc = (
    tx: number,
    ty: number,
    cx: number,
    cy: number,
    qt: 0 | 1 | 2 | 3
  ): [number, number] => {
    const ox = tx - cx;
    const oy = ty - cy;
    if (qt === 0) return [ox, oy];
    if (qt === 1) return [oy, -ox];
    if (qt === 2) return [-ox, -oy];
    return [-oy, ox];
  };

  // Clear wide buildable base ground directly in front of any crescent curve (preserving bridges & outer cliffs)
  const clearCrescentFront = (
    cx: number,
    cy: number,
    qt: 0 | 1 | 2 | 3,
    frontRadius: number,
    preserveWater = false,
    useMirror4 = false
  ) => {
    const span = Math.ceil(frontRadius) + 8;
    for (let ty = Math.max(1, cy - span); ty <= Math.min(tilesCount - 2, cy + span); ty++) {
      for (let tx = Math.max(1, cx - span); tx <= Math.min(tilesCount - 2, cx + span); tx++) {
        const [lx, ly] = toLocalArc(tx, ty, cx, cy, qt);
        if (lx <= 0.6 && ly <= 0.6 && Math.hypot(lx, ly) >= 6.8) continue;
        const frontDist = Math.hypot(lx - 2.4, ly - 2.4);
        if (frontDist <= frontRadius) {
          if (useMirror4) {
            if (tiles[ty * tilesCount + tx] !== 4 && (!preserveWater || tiles[ty * tilesCount + tx] !== 3)) {
              setTile(tx, ty, 0);
            }
          } else {
            for (const [rx, ry] of rot4Coords(tx, ty)) {
              if (rx <= 0 || ry <= 0 || rx >= tilesCount - 1 || ry >= tilesCount - 1) continue;
              if (tiles[ry * tilesCount + rx] !== 4 && (!preserveWater || tiles[ry * tilesCount + rx] !== 3)) {
                setTile(rx, ry, 0);
              }
            }
          }
        }
      }
    }
  };

  // Sculpt a smooth natural curved stone or water cove behind any crescent curve (never overwriting bridges)
  const carveCrescentBack = (
    cx: number,
    cy: number,
    qt: 0 | 1 | 2 | 3,
    kind: TileKind,
    innerRadius = 7.2,
    outerRadius = 11.0,
    preserveWater = false,
    useMirror4 = false
  ) => {
    const span = Math.ceil(outerRadius) + 2;
    for (let ty = Math.max(1, cy - span); ty <= Math.min(tilesCount - 2, cy + span); ty++) {
      for (let tx = Math.max(1, cx - span); tx <= Math.min(tilesCount - 2, cx + span); tx++) {
        const [lx, ly] = toLocalArc(tx, ty, cx, cy, qt);
        if (lx > 1.2 || ly > 1.2) continue;
        const d = Math.hypot(lx, ly);
        const overX = Math.max(0, lx + 0.5);
        const overY = Math.max(0, ly + 0.5);
        const taper = 0.55 * overX * overX + 0.55 * overY * overY;
        const jitter = (((hashTile(tx, ty) % 1000) / 1000) - 0.5) * 0.34;
        if (d + jitter >= innerRadius + taper && d + jitter <= outerRadius) {
          if (useMirror4) {
            if (tiles[ty * tilesCount + tx] !== 4 && (!preserveWater || tiles[ty * tilesCount + tx] !== 3)) {
              setTile(tx, ty, kind);
            }
          } else {
            for (const [rx, ry] of rot4Coords(tx, ty)) {
              if (rx <= 0 || ry <= 0 || rx >= tilesCount - 1 || ry >= tilesCount - 1) continue;
              if (tiles[ry * tilesCount + rx] !== 4 && (!preserveWater || tiles[ry * tilesCount + rx] !== 3)) {
                setTile(rx, ry, kind);
              }
            }
          }
        }
      }
    }
  };

  // Canonical 6-bush crescent curve shared by every single base & expansion across all non-fastest maps
  const crescentOffsets: Array<[number, number]> = [
    [-6, 0],
    [-6, -2],
    [-5, -4],
    [-4, -5],
    [-2, -6],
    [0, -6],
  ];

  const makeArc = (
    offsets: Array<[number, number]>,
    cx: number,
    cy: number,
    quarterTurns: 0 | 1 | 2 | 3
  ): Array<[number, number]> =>
    offsets.map(([dx, dy]) => {
      if (quarterTurns === 0) return [cx + dx, cy + dy];
      if (quarterTurns === 1) return [cx - dy, cy + dx]; // Top-Right back -> opens Bottom-Left
      if (quarterTurns === 2) return [cx - dx, cy - dy]; // Bottom-Right back -> opens Top-Left
      return [cx + dy, cy - dx]; // Bottom-Left back -> opens Top-Right
    });

  interface CurveSpec {
    cx: number;
    cy: number;
    qt: 0 | 1 | 2 | 3;
    amount: number;
    backKind: TileKind;
    isCornerStart?: boolean;
    frontRadius: number;
    backOuterRadius?: number;
  }

  const berryAmount = isLargeMap ? 1250 : 1400;
  const midBerryAmount = isLargeMap ? 950 : 1000;
  const curveSpecs: CurveSpec[] = [];

  if (mapId === 'sunlit_bowl') {
    curveSpecs.push(
      { cx: 10, cy: 10, qt: 0, amount: 1300, backKind: 2, isCornerStart: true, frontRadius: 7.4 },
      { cx: 25, cy: 8, qt: 1, amount: 1200, backKind: 2, frontRadius: 6.8, backOuterRadius: 10.6 }
    );
  } else if (mapId === 'green_meadow') {
    curveSpecs.push(
      { cx: 12, cy: 12, qt: 0, amount: berryAmount, backKind: 2, isCornerStart: true, frontRadius: 8.2 },
      { cx: 25, cy: 9, qt: 1, amount: berryAmount, backKind: 2, frontRadius: 8.0, backOuterRadius: 11.4 },
      { cx: 22, cy: 26, qt: 3, amount: midBerryAmount, backKind: 2, frontRadius: 7.8, backOuterRadius: 10.6 }
    );
  } else if (mapId === 'canyon_pass') {
    curveSpecs.push(
      { cx: 12, cy: 12, qt: 0, amount: berryAmount, backKind: 2, isCornerStart: true, frontRadius: 8.0 },
      { cx: 24, cy: 8, qt: 1, amount: berryAmount, backKind: 2, frontRadius: 7.4, backOuterRadius: 10.8 },
      { cx: 11, cy: 26, qt: 3, amount: midBerryAmount, backKind: 2, frontRadius: 7.4, backOuterRadius: 10.6 }
    );
  } else if (mapId === 'twin_rivers') {
    curveSpecs.push(
      { cx: 12, cy: 12, qt: 0, amount: berryAmount, backKind: 2, isCornerStart: true, frontRadius: 6.8 },
      { cx: 25, cy: 8, qt: 1, amount: berryAmount, backKind: 2, frontRadius: 6.8, backOuterRadius: 10.2 },
      { cx: 19, cy: 32, qt: 1, amount: midBerryAmount, backKind: 2, frontRadius: 6.6, backOuterRadius: 9.6 }
    );
  } else if (mapId === 'split_isle') {
    curveSpecs.push(
      { cx: 12, cy: 12, qt: 0, amount: berryAmount, backKind: 2, isCornerStart: true, frontRadius: 7.5 },
      { cx: 25, cy: 8, qt: 1, amount: 1250, backKind: 3, frontRadius: 7.3, backOuterRadius: 11.2 },
      { cx: 9, cy: 25, qt: 3, amount: 1250, backKind: 3, frontRadius: 7.3, backOuterRadius: 11.2 }
    );
  } else if (mapId === 'ruined_grove') {
    curveSpecs.push(
      { cx: 12, cy: 12, qt: 0, amount: 1350, backKind: 2, isCornerStart: true, frontRadius: 8.2 },
      { cx: 25, cy: 9, qt: 1, amount: 1200, backKind: 3, frontRadius: 7.8, backOuterRadius: 11.4 },
      { cx: 9, cy: 25, qt: 3, amount: 1200, backKind: 3, frontRadius: 7.8, backOuterRadius: 11.4 },
      { cx: 30, cy: 30, qt: 2, amount: 1250, backKind: 2, frontRadius: 8.0, backOuterRadius: 10.6 }
    );
  } else if (mapId === 'crimson_quarry') {
    curveSpecs.push(
      { cx: 12, cy: 12, qt: 0, amount: berryAmount, backKind: 3, isCornerStart: true, frontRadius: 8.2 },
      { cx: 25, cy: 9, qt: 1, amount: berryAmount, backKind: 3, frontRadius: 7.8, backOuterRadius: 11.4 },
      { cx: 9, cy: 25, qt: 3, amount: berryAmount, backKind: 3, frontRadius: 7.8, backOuterRadius: 11.4 },
      { cx: 39, cy: 9, qt: 1, amount: 1200, backKind: 3, frontRadius: 7.8, backOuterRadius: 11.4 },
      { cx: 9, cy: 39, qt: 3, amount: 1200, backKind: 3, frontRadius: 7.8, backOuterRadius: 11.4 }
    );
  } else if (mapId === 'thorn_maze') {
    // Berry groves are placed explicitly inside the hand-carved maze clearings below
  } else if (mapId === 'sunken_swamp') {
    curveSpecs.push(
      { cx: 12, cy: 12, qt: 0, amount: berryAmount, backKind: 2, isCornerStart: true, frontRadius: 8.2 },
      { cx: 26, cy: 9, qt: 1, amount: berryAmount, backKind: 3, frontRadius: 7.8, backOuterRadius: 11.4 },
      { cx: 9, cy: 26, qt: 3, amount: berryAmount, backKind: 3, frontRadius: 7.8, backOuterRadius: 11.4 },
      { cx: 39, cy: 18, qt: 1, amount: berryAmount, backKind: 3, frontRadius: 7.8, backOuterRadius: 10.8 },
      { cx: 18, cy: 39, qt: 3, amount: berryAmount, backKind: 3, frontRadius: 7.8, backOuterRadius: 10.8 },
      { cx: 33, cy: 33, qt: 2, amount: midBerryAmount, backKind: 3, frontRadius: 8.0, backOuterRadius: 10.6 }
    );
  }

  const useMirror4Curves = mapId === 'twin_rivers';

  // Pass 1: Clear generous flat buildable base pads in front of every curve
  if (isFastest) {
    clearCircleRot4(14.5, 14.5, 8.0);
  } else if (mapId !== 'thorn_maze') {
    for (const spec of curveSpecs) {
      if (useMirror4Curves) {
        const centers = mirror4Coords(spec.cx, spec.cy);
        for (let q = 0; q < 4; q++) {
          clearCrescentFront(centers[q][0], centers[q][1], mirrorQt(spec.qt, q), spec.frontRadius, true, true);
        }
      } else {
        clearCrescentFront(spec.cx, spec.cy, spec.qt, spec.frontRadius);
      }
    }
  }

  // Pass 2: Sculpt integrated curved rock or water backstops cleanly behind every curve
  if (!isFastest && mapId !== 'thorn_maze') {
    for (const spec of curveSpecs) {
      if (spec.isCornerStart) {
        carveCornerCoveRot4(
          spec.cx,
          spec.cy,
          mapId === 'sunlit_bowl' ? 7.0 : 7.2,
          mapId === 'crimson_quarry' ? 3 : 2
        );
      } else if (useMirror4Curves) {
        const centers = mirror4Coords(spec.cx, spec.cy);
        for (let q = 0; q < 4; q++) {
          carveCrescentBack(
            centers[q][0],
            centers[q][1],
            mirrorQt(spec.qt, q),
            spec.backKind,
            7.2,
            spec.backOuterRadius ?? 11.0,
            true,
            true
          );
        }
      } else {
        carveCrescentBack(
          spec.cx,
          spec.cy,
          spec.qt,
          spec.backKind,
          7.2,
          spec.backOuterRadius ?? 11.0
        );
      }
    }
  }

  const resources: ResourceNode[] = [];
  const usedBerryTiles = new Set<string>();
  let nextResId = 1;

  const addBerryLine = (
    coords: Array<[number, number]>,
    amount: number,
    opts?: { maxWorkers?: number; harvestTime?: number; carryMultiplier?: number; isSuperBerry?: boolean; isUnlimited?: boolean }
  ) => {
    coords.forEach(([tx, ty], i) => {
      if (tx <= 1 || ty <= 1 || tx >= tilesCount - 2 || ty >= tilesCount - 2) return;
      const key = `${tx},${ty}`;
      if (usedBerryTiles.has(key)) return;
      usedBerryTiles.add(key);

      // Guarantee a 1-tile dry meadow collar around every berry bush so rock/water never touches it
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = tx + dx;
          const ny = ty + dy;
          if (nx <= 0 || ny <= 0 || nx >= tilesCount - 1 || ny >= tilesCount - 1) continue;
          const nIdx = ny * tilesCount + nx;
          if (tiles[nIdx] === 2 || tiles[nIdx] === 3) {
            setTile(nx, ny, 0);
          }
        }
      }

      const idx = ty * tilesCount + tx;
      blocked[idx] = 1;
      buildingBlocked[idx] = 1;
      resources.push({
        id: nextResId++,
        kind: 'berry',
        tx,
        ty,
        x: (tx + 0.5) * TILE_SIZE,
        y: (ty + 0.5) * TILE_SIZE,
        amount,
        maxAmount: amount,
        variant: i % 4,
        maxWorkers: opts?.maxWorkers,
        harvestTime: opts?.harvestTime,
        carryMultiplier: opts?.carryMultiplier,
        isSuperBerry: opts?.isSuperBerry,
        isUnlimited: opts?.isUnlimited,
      });
    });
  };

  if (isFastest) {
    // Fastest Map: 1 stacked unlimited fast-harvesting berry bush directly beside each corner's single HQ!
    const fastBushCoords = rot4Coords(10, 14);
    for (let q = 0; q < 4; q++) {
      addBerryLine([fastBushCoords[q]], 50000, {
        maxWorkers: 12,
        harvestTime: 0.24,
        isSuperBerry: true,
        isUnlimited: true,
      });
    }
  } else if (mapId === 'thorn_maze') {
    // 1. Corner Main Bases (tx=4..19, ty=4..19): crescent tucked in outer corner behind HQ at (12, 12)
    const mainArc = makeArc(crescentOffsets, 12, 12, 0);
    for (let q = 0; q < 4; q++) {
      addBerryLine(
        mainArc.map(([x, y]) => rot4Coords(x, y)[q]),
        berryAmount
      );
    }
    // 2. Natural Expansions (tx=34..43, ty=4..13): 6 bushes tucked along north edge, leaving 10x6 open front for HQ + buildings
    const natArc: Array<[number, number]> = [
      [35, 7],
      [35, 5],
      [37, 5],
      [39, 5],
      [41, 5],
      [42, 7],
    ];
    for (let q = 0; q < 4; q++) {
      addBerryLine(
        natArc.map(([x, y]) => rot4Coords(x, y)[q]),
        berryAmount
      );
    }
    // 3. Mid-Flank Contested Expansions (tx=16..25, ty=28..37): 6 bushes tucked along west edge, leaving 6x10 open front for HQ + buildings
    const flankArc: Array<[number, number]> = [
      [17, 29],
      [17, 31],
      [17, 33],
      [17, 35],
      [19, 29],
      [19, 35],
    ];
    for (let q = 0; q < 4; q++) {
      addBerryLine(
        flankArc.map(([x, y]) => rot4Coords(x, y)[q]),
        berryAmount
      );
    }
    // 4. Center Grand Prize Chamber (tx=40..55, ty=40..55): rich berry ring centered at (47.5, 47.5) with wide buildable ring on all 4 sides
    const centerRing: Array<[number, number]> = [];
    for (const [cx, cy] of [
      [46, 46],
      [47, 45],
    ]) {
      for (const pt of rot4Coords(cx, cy)) {
        centerRing.push(pt);
      }
    }
    addBerryLine(centerRing, midBerryAmount);
  } else {
    for (const spec of curveSpecs) {
      if (useMirror4Curves) {
        const centers = mirror4Coords(spec.cx, spec.cy);
        for (let q = 0; q < 4; q++) {
          addBerryLine(
            makeArc(crescentOffsets, centers[q][0], centers[q][1], mirrorQt(spec.qt, q)),
            spec.amount
          );
        }
      } else {
        const tlArc = makeArc(crescentOffsets, spec.cx, spec.cy, spec.qt);
        for (let q = 0; q < 4; q++) {
          addBerryLine(
            tlArc.map(([x, y]) => rot4Coords(x, y)[q]),
            spec.amount
          );
        }
      }
    }
    if (mapId === 'crimson_quarry') {
      // Rich symmetric berry clusters on the central ice island spaced >= 5.6 tiles from (47.5, 47.5) so a 3x3 HQ fits right in the middle
      const islandCorner: Array<[number, number]> = [
        [43, 43],
        [42, 43],
        [43, 42],
        [44, 42],
        [42, 44],
      ];
      const islandBerries: Array<[number, number]> = [];
      for (const [bx, by] of islandCorner) {
        for (const pt of rot4Coords(bx, by)) {
          islandBerries.push(pt);
        }
      }
      addBerryLine(islandBerries, midBerryAmount);

      // Guarantee zero rocks exist anywhere on Frost Isle (all solid borders/backstops are light water)
      for (let i = 0; i < tiles.length; i++) {
        if (tiles[i] === 2) {
          tiles[i] = 3;
          blocked[i] = 1;
          buildingBlocked[i] = 1;
        }
      }
    }
  }

  // Mossy Ruins: Giant stepped mossy rock temple in the center with 4 wide staircases going out
  if (mapId === 'ruined_grove') {
    const tMin = 35;
    const tMax = 48;
    // Clear flat meadow apron around the temple exterior & stair approaches
    for (let ty = tMin - 3; ty <= tMax + 3; ty++) {
      for (let tx = tMin - 3; tx <= tMax + 3; tx++) {
        const idx = ty * tilesCount + tx;
        const occupiedByBerry = resources.some((r) => r.tx === tx && r.ty === ty);
        if (!occupiedByBerry && tiles[idx] === 2) {
          tiles[idx] = 0;
          blocked[idx] = 0;
          buildingBlocked[idx] = 0;
        }
      }
    }
    // Perimeter mossy rock cliff retaining walls (2-tile thick chamfered bastion)
    for (let ty = tMin; ty <= tMax; ty++) {
      for (let tx = tMin; tx <= tMax; tx++) {
        const isWall = tx <= tMin + 1 || tx >= tMax - 1 || ty <= tMin + 1 || ty >= tMax - 1;
        const isExtremeCorner =
          (tx === tMin || tx === tMax) && (ty === tMin || ty === tMax);
        const idx = ty * tilesCount + tx;
        if (isExtremeCorner) {
          tiles[idx] = 0;
          blocked[idx] = 0;
          buildingBlocked[idx] = 0;
        } else if (isWall) {
          tiles[idx] = 2;
          blocked[idx] = 1;
          buildingBlocked[idx] = 1;
        } else {
          // Spacious 10x10 raised upper temple platform where units fight up top
          tiles[idx] = 5;
          blocked[idx] = 0;
          buildingBlocked[idx] = 0;
        }
      }
    }
    // Four broad 4-tile-wide stone stairways going out in N, S, W, E directions
    for (let s = 40; s <= 43; s++) {
      for (let d = 33; d <= 37; d++) {
        // North stairs
        const nIdx = d * tilesCount + s;
        tiles[nIdx] = 6;
        blocked[nIdx] = 0;
        buildingBlocked[nIdx] = 1;
        // South stairs
        const sIdx = (83 - d) * tilesCount + s;
        tiles[sIdx] = 6;
        blocked[sIdx] = 0;
        buildingBlocked[sIdx] = 1;
        // West stairs
        const wIdx = s * tilesCount + d;
        tiles[wIdx] = 6;
        blocked[wIdx] = 0;
        buildingBlocked[wIdx] = 1;
        // East stairs
        const eIdx = s * tilesCount + (83 - d);
        tiles[eIdx] = 6;
        blocked[eIdx] = 0;
        buildingBlocked[eIdx] = 1;
      }
    }
  }

  const starts: Record<PlayerSlot, { tx: number; ty: number }> = {
    0: { tx: startCorner, ty: tilesCount - startCorner - 3 }, // Bottom-Left
    1: { tx: tilesCount - startCorner - 3, ty: startCorner }, // Top-Right
    2: { tx: startCorner, ty: startCorner }, // Top-Left
    3: { tx: tilesCount - startCorner - 3, ty: tilesCount - startCorner - 3 }, // Bottom-Right
  };

  // Deterministic benign decorative props tailored to each map's theme (never block units or touch berries/HQ spawns)
  const props: MapProp[] = [];
  const nearStartOrBerry = (tx: number, ty: number) => {
    for (const s of Object.values(starts)) {
      if (Math.hypot(tx - (s.tx + 1.5), ty - (s.ty + 1.5)) < 4.5) return true;
    }
    for (const r of resources) {
      if (Math.hypot(tx - r.tx, ty - r.ty) < 2.1) return true;
    }
    return false;
  };
  const hasAdjacentTile = (tx: number, ty: number, kind: TileKind) => {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = tx + dx;
        const ny = ty + dy;
        if (nx < 0 || ny < 0 || nx >= tilesCount || ny >= tilesCount) continue;
        if (tiles[ny * tilesCount + nx] === kind) return true;
      }
    }
    return false;
  };

  if (mapId === 'canyon_pass') {
    // Organic pseudorandom scatter across the desert (no grid rows or columns)
    const rand01 = (seed: number, salt: number) => {
      const s = Math.sin(seed * 127.1 + salt * 311.7) * 43758.5453123;
      return s - Math.floor(s);
    };
    const placedDesert: Array<{ x: number; y: number; r: number }> = [];
    const totalAttempts = 620;
    for (let i = 0; i < totalAttempts; i++) {
      const fx = 2.1 + rand01(i, 17) * (tilesCount - 4.2);
      const fy = 2.1 + rand01(i, 43) * (tilesCount - 4.2);
      const tx = Math.floor(fx);
      const ty = Math.floor(fy);
      const t = tiles[ty * tilesCount + tx];
      const wx = fx * TILE_SIZE;
      const wy = fy * TILE_SIZE;
      const rot = rand01(i, 71) * Math.PI * 2;
      const scale = 0.78 + rand01(i, 97) * 0.46;
      const variant = Math.floor(rand01(i, 131) * 4);

      if (t === 3) {
        if (!hasAdjacentTile(tx, ty, 4) && rand01(i, 163) < 0.22) {
          props.push({ x: wx, y: wy, kind: 'lily_pad', rot, scale, variant });
        }
        continue;
      }
      if (t !== 0 && t !== 1) continue;
      if (nearStartOrBerry(tx, ty)) continue;

      const nearRock = hasAdjacentTile(tx, ty, 2);
      const nearWater = hasAdjacentTile(tx, ty, 3);
      if (nearWater && rand01(i, 191) < 0.35) {
        props.push({ x: wx, y: wy, kind: 'reeds', rot: 0, scale, variant });
        continue;
      }

      const pick = rand01(i, 223);
      let kind: MapPropKind | null = null;
      if (pick < (nearRock ? 0.38 : 0.26)) kind = 'cactus';
      else if (pick < 0.68) kind = 'dry_grass';
      else if (pick < 0.84) kind = 'quarry_slate';
      if (!kind) continue;

      const minGap = kind === 'cactus' ? 1.55 * TILE_SIZE : 1.05 * TILE_SIZE;
      if (placedDesert.some((p) => Math.hypot(p.x - wx, p.y - wy) < Math.max(minGap, p.r))) continue;
      placedDesert.push({ x: wx, y: wy, r: minGap * 0.8 });
      props.push({ x: wx, y: wy, kind, rot, scale, variant });
    }
  } else if (mapId === 'crimson_quarry') {
    // Frost Isle: organic large evergreen trees across the snow with impassable stump tiles (no rocks/lily pads)
    const rand01 = (seed: number, salt: number) => {
      const s = Math.sin(seed * 143.7 + salt * 289.3) * 43758.5453123;
      return s - Math.floor(s);
    };
    const isNearWaterOrBridge = (tx: number, ty: number, rad: number) => {
      for (let dy = -rad; dy <= rad; dy++) {
        for (let dx = -rad; dx <= rad; dx++) {
          const nx = tx + dx;
          const ny = ty + dy;
          if (nx < 0 || ny < 0 || nx >= tilesCount || ny >= tilesCount) return true;
          const nt = tiles[ny * tilesCount + nx];
          if (nt === 3 || nt === 4) return true;
        }
      }
      return false;
    };
    const nearBaseOrBerryWide = (tx: number, ty: number) => {
      for (const s of Object.values(starts)) {
        if (Math.hypot(tx - (s.tx + 1.5), ty - (s.ty + 1.5)) < 8.5) return true;
      }
      // Keep evergreen stumps well outside any HQ build zone near berries (HQ sits ~5-6 tiles out + 3x3 footprint)
      for (const r of resources) {
        if (Math.hypot(tx - r.tx, ty - r.ty) < 8.2) return true;
      }
      return false;
    };
    const treePositions: Array<{ tx: number; ty: number }> = [];
    // Scatter trees evenly around all 4 quadrants using deterministic pseudorandom sampling
    const maxAttempts = 1800;
    for (let i = 0; i < maxAttempts && treePositions.length < 155; i++) {
      const tx = 4 + Math.floor(rand01(i, 19) * (tilesCount - 8));
      const ty = 4 + Math.floor(rand01(i, 53) * (tilesCount - 8));
      const idx = ty * tilesCount + tx;
      if (tiles[idx] !== 0 && tiles[idx] !== 1) continue;
      if (blocked[idx] || buildingBlocked[idx]) continue;
      // Keep the entire central ice island clear so units and a central HQ have full room
      const distCenter = Math.hypot(tx - centerCoord, ty - centerCoord);
      if (distCenter < 12.0) continue;
      // Keep bridge approaches clear along center N/S/W/E lanes
      if ((Math.abs(tx - centerCoord) < 3.8 && distCenter < 24) || (Math.abs(ty - centerCoord) < 3.8 && distCenter < 24)) {
        continue;
      }
      if (nearBaseOrBerryWide(tx, ty)) continue;
      if (isNearWaterOrBridge(tx, ty, 2)) continue;
      if (treePositions.some((p) => Math.hypot(p.tx - tx, p.ty - ty) < 3.2)) continue;

      treePositions.push({ tx, ty });
      // Impassable stump tile — units walk around it and buildings cannot be placed on it
      blocked[idx] = 1;
      buildingBlocked[idx] = 1;
      const scale = 0.88 + rand01(i, 89) * 0.34;
      const variant = Math.floor(rand01(i, 127) * 4);
      props.push({
        x: (tx + 0.5) * TILE_SIZE,
        y: (ty + 0.5) * TILE_SIZE,
        kind: 'evergreen_tree',
        rot: 0,
        scale,
        variant,
      });
    }
  } else {
    const propSpacing = 3;
    for (let ty = 2; ty < tilesCount - 2; ty += propSpacing) {
      for (let tx = 2; tx < tilesCount - 2; tx += propSpacing) {
        const h = hashTile(tx * 13 + 7, ty * 19 + 11);
        const t = tiles[ty * tilesCount + tx];
        const wx = (tx + 0.25 + ((h % 50) / 100)) * TILE_SIZE;
        const wy = (ty + 0.25 + (((h >>> 8) % 50) / 100)) * TILE_SIZE;
        const rot = (((h >>> 12) % 360) * Math.PI) / 180;
        const scale = 0.82 + ((h >>> 16) % 40) / 100;
        const variant = (h >>> 20) % 4;

        if (t === 3) {
          // Lily pads on water away from bridges
          if (!hasAdjacentTile(tx, ty, 4) && h % 5 === 0) {
            props.push({ x: wx, y: wy, kind: 'lily_pad', rot, scale, variant });
          }
          continue;
        }

        if (t !== 0 && t !== 1) continue;
        if (nearStartOrBerry(tx, ty)) continue;

        const nearWater = hasAdjacentTile(tx, ty, 3);
        const nearRock = hasAdjacentTile(tx, ty, 2);

        if (nearWater && h % 3 === 0) {
          props.push({ x: wx, y: wy, kind: 'reeds', rot: 0, scale, variant });
          continue;
        }

        let kind: MapPropKind | null = null;
        if (mapId === 'sunken_swamp' || mapId === 'split_isle') {
          if (h % 9 === 1) kind = 'puddle';
          else if (h % 13 === 2) kind = 'mushrooms';
          else if (nearRock && h % 5 === 3) kind = 'fallen_log';
        } else if (mapId === 'ruined_grove') {
          if (h % 23 === 1) kind = 'ruin_stone';
          else if (h % 29 === 3) kind = 'ruin_pillar';
          else if (h % 19 === 2) kind = 'mushrooms';
          else if (nearRock && h % 14 === 0) kind = 'fallen_log';
          else if (h % 21 === 4) kind = 'wildflowers';
        } else if (mapId === 'fastest_box') {
          if (h % 10 === 1) kind = 'quarry_slate';
          else if (h % 12 === 2) kind = 'wildflowers';
          else if (nearRock && h % 8 === 0) kind = 'fallen_log';
          else if (h % 17 === 3) kind = 'mushrooms';
        } else if (mapId === 'sunlit_bowl') {
          if (h % 6 === 1) kind = 'wildflowers';
          else if (nearRock && h % 7 === 0) kind = 'fallen_log';
          else if (h % 14 === 3) kind = 'mushrooms';
        } else {
          if (h % 10 === 1) kind = 'wildflowers';
          else if (nearRock && h % 8 === 2) kind = 'fallen_log';
          else if (h % 17 === 4) kind = 'mushrooms';
        }

        if (mapId === 'sunken_swamp' && tx >= 46 && tx <= 49 && ty >= 46 && ty <= 49) {
          continue;
        }

        if (kind) {
          props.push({ x: wx, y: wy, kind, rot, scale, variant });
        }
      }
    }
  }

  if (mapId === 'sunken_swamp') {
    props.push({
      x: 48 * TILE_SIZE,
      y: 48 * TILE_SIZE,
      kind: 'swamp_tree',
      rot: 0,
      scale: 1,
      variant: 0,
    });
  }

  // Clover Bowl: scatter rich 4-leaf clovers across the grassy meadows & center sanctuary island
  if (mapId === 'sunlit_bowl') {
    for (let ty = 2; ty < tilesCount - 2; ty += 2) {
      for (let tx = 2; tx < tilesCount - 2; tx += 2) {
        const idx = ty * tilesCount + tx;
        const t = tiles[idx];
        if (t !== 0 && t !== 1) continue;
        const h = hashTile(tx * 29 + 3, ty * 37 + 17);
        if (h % 5 !== 0 && h % 5 !== 2) continue;
        const insideStartHq = Object.values(starts).some(
          (s) => tx >= s.tx - 1 && tx <= s.tx + 3 && ty >= s.ty - 1 && ty <= s.ty + 3
        );
        if (insideStartHq) continue;
        const nearBerry = resources.some((r) => Math.hypot(tx - r.tx, ty - r.ty) < 1.6);
        if (nearBerry) continue;
        const wx = (tx + 0.2 + ((h % 60) / 100)) * TILE_SIZE;
        const wy = (ty + 0.2 + (((h >>> 7) % 60) / 100)) * TILE_SIZE;
        const rot = (((h >>> 14) % 360) * Math.PI) / 180;
        const scale = 0.85 + ((h >>> 20) % 45) / 100;
        props.push({ x: wx, y: wy, kind: 'clover_4leaf', rot, scale, variant: (h >>> 24) % 4 });
      }
    }
  }

  // Four Falls: 4 cliffside waterfalls along the map border pouring inward into the 4 rivers
  const waterfalls: MapWaterfall[] = [];
  if (mapId === 'split_isle') {
    waterfalls.push(
      { x: 36 * TILE_SIZE, y: 1.05 * TILE_SIZE, dir: 'n', width: 4.3 * TILE_SIZE },
      { x: (tilesCount - 1.05) * TILE_SIZE, y: 36 * TILE_SIZE, dir: 'e', width: 4.3 * TILE_SIZE },
      { x: 36 * TILE_SIZE, y: (tilesCount - 1.05) * TILE_SIZE, dir: 's', width: 4.3 * TILE_SIZE },
      { x: 1.05 * TILE_SIZE, y: 36 * TILE_SIZE, dir: 'w', width: 4.3 * TILE_SIZE }
    );
  }

  // Mossy Ruins: destructible 2x2 broken pillars & mossy rock structures blocking movement & building until destroyed
  const obstacles: MapObstacle[] = [];
  if (mapId === 'ruined_grove') {
    let nextObsId = 900001;
    const addMossyRuinRot4 = (tx: number, ty: number, tileWidth = 2, tileHeight = 2, forcedVariant?: number) => {
      const c1 = rot4Coords(tx, ty);
      const c2 = rot4Coords(tx + tileWidth - 1, ty + tileHeight - 1);
      for (let q = 0; q < 4; q++) {
        const rtx = Math.min(c1[q][0], c2[q][0]);
        const rty = Math.min(c1[q][1], c2[q][1]);
        let valid = true;
        for (let dy = 0; dy < tileHeight && valid; dy++) {
          for (let dx = 0; dx < tileWidth; dx++) {
            const cx = rtx + dx;
            const cy = rty + dy;
            if (cx <= 2 || cy <= 2 || cx >= tilesCount - 3 || cy >= tilesCount - 3) {
              valid = false;
              break;
            }
            // Keep clear of central temple ramparts & stairs (32..51)
            if (cx >= 32 && cx <= 51 && cy >= 32 && cy <= 51) {
              valid = false;
              break;
            }
            const idx = cy * tilesCount + cx;
            if ((tiles[idx] !== 0 && tiles[idx] !== 1) || blocked[idx] || buildingBlocked[idx]) {
              valid = false;
              break;
            }
            for (const s of Object.values(starts)) {
              if (Math.hypot(cx - (s.tx + 1.5), cy - (s.ty + 1.5)) < 6.0) {
                valid = false;
                break;
              }
            }
            for (const r of resources) {
              if (Math.hypot(cx - r.tx, cy - r.ty) < 2.6) {
                valid = false;
                break;
              }
            }
          }
        }
        if (!valid) continue;
        for (let dy = 0; dy < tileHeight; dy++) {
          for (let dx = 0; dx < tileWidth; dx++) {
            const idx = (rty + dy) * tilesCount + (rtx + dx);
            blocked[idx] = 1;
            buildingBlocked[idx] = 1;
          }
        }
        obstacles.push({
          id: nextObsId++,
          kind: 'mossy_ruin',
          tx: rtx,
          ty: rty,
          tileWidth,
          tileHeight,
          x: (rtx + tileWidth / 2) * TILE_SIZE,
          y: (rty + tileHeight / 2) * TILE_SIZE,
          hp: 360,
          maxHp: 360,
          variant: forcedVariant ?? ((rtx * 3 + rty * 5 + q) % 4),
          hitFlashTimer: 0,
        });
      }
    };

    // Destructible broken temple pillars, collapsed rock walls, and runed obelisks across courtyard plazas
    addMossyRuinRot4(30, 19, 2, 2, 0);
    addMossyRuinRot4(19, 30, 2, 2, 1);
    addMossyRuinRot4(35, 16, 2, 2, 2);
    addMossyRuinRot4(16, 35, 2, 2, 3);
    addMossyRuinRot4(30, 36, 2, 2, 0);
  }

  // Thorn Maze now uses purely cosmetic brown thorn bushes baked along every rock maze wall edge (no damaging or blocking hazards).
  const hazards: MapHazard[] = [];

  return {
    mapId,
    mapTiles: tilesCount,
    worldSize,
    tiles,
    variants,
    blocked,
    buildingBlocked,
    creep,
    fog,
    resources,
    props,
    obstacles,
    hazards,
    waterfalls,
    isFastest,
    starts,
    playerBuiltBridges: new Set<number>(),
    gateOwners,
    gateWidths,
    buildingIds,
  };
}

export function createSandboxMap(): GameMap {
  const tilesCount = SANDBOX_MAP_TILES;
  const size = tilesCount * tilesCount;
  const tiles = new Uint8Array(size);
  const variants = new Uint8Array(size);
  const blocked = new Uint8Array(size);
  const buildingBlocked = new Uint8Array(size);
  const creep = new Uint8Array(size);
  const fog = new Uint8Array(size);
  fog.fill(2);
  const gateOwners = new Int8Array(size).fill(-1);
  const gateWidths = new Uint8Array(size);
  const buildingIds = new Int32Array(size);

  const hashTile = (tx: number, ty: number) =>
    (((tx * 73856093) ^ (ty * 19349663) ^ ((tx + 17) * (ty + 31) * 83492791)) >>> 0);

  for (let ty = 0; ty < tilesCount; ty++) {
    for (let tx = 0; tx < tilesCount; tx++) {
      const idx = ty * tilesCount + tx;
      variants[idx] = hashTile(tx, ty) % 16;
      const band = Math.sin(tx * 0.24 + ty * 0.18) + Math.cos((tx - ty) * 0.2);
      if (band > 0.65) {
        tiles[idx] = 1;
      }
    }
  }

  // Outer perimeter rock frame only; interior is 100% open meadow
  for (let i = 0; i < tilesCount; i++) {
    const edges = [
      i,
      (tilesCount - 1) * tilesCount + i,
      i * tilesCount,
      i * tilesCount + (tilesCount - 1),
    ];
    for (const idx of edges) {
      tiles[idx] = 2;
      blocked[idx] = 1;
      buildingBlocked[idx] = 1;
    }
  }

  const sandboxResources: ResourceNode[] = [];

  return {
    mapId: 'green_meadow',
    mapTiles: tilesCount,
    worldSize: tilesCount * TILE_SIZE,
    tiles,
    variants,
    blocked,
    buildingBlocked,
    creep,
    fog,
    resources: sandboxResources,
    props: [],
    obstacles: [],
    hazards: [],
    waterfalls: [],
    starts: {
      0: { tx: 9, ty: Math.floor(tilesCount / 2) },
      1: { tx: tilesCount - 10, ty: Math.floor(tilesCount / 2) },
      2: { tx: 9, ty: 9 },
      3: { tx: tilesCount - 10, ty: tilesCount - 10 },
    },
    playerBuiltBridges: new Set<number>(),
    gateOwners,
    gateWidths,
    buildingIds,
  };
}

export interface TilePathResult {
  path: { x: number; y: number }[];
  reachedGoal: boolean;
}

export function findTilePath(
  map: GameMap,
  startX: number,
  startY: number,
  goalX: number,
  goalY: number,
  maxSteps = 450,
  canSwim = false,
  unitOwner?: PlayerSlot,
  minGateWidth = 1,
  unitSize = 14,
  areAllies?: (a: PlayerSlot, b: PlayerSlot) => boolean
): { x: number; y: number }[] {
  return findTilePathEx(map, startX, startY, goalX, goalY, maxSteps, canSwim, false, unitOwner, minGateWidth, unitSize, areAllies).path;
}

export function findTilePathEx(
  map: GameMap,
  startX: number,
  startY: number,
  goalX: number,
  goalY: number,
  maxSteps = 4500,
  canSwim = false,
  rockOnly = false,
  unitOwner?: PlayerSlot,
  minGateWidth = 1,
  unitSize = 14,
  areAllies?: (a: PlayerSlot, b: PlayerSlot) => boolean
): TilePathResult {
  const tilesCount = map.mapTiles || MAP_TILES;
  const sx = Math.max(1, Math.min(tilesCount - 2, Math.floor(startX / TILE_SIZE)));
  const sy = Math.max(1, Math.min(tilesCount - 2, Math.floor(startY / TILE_SIZE)));
  let gx = Math.max(1, Math.min(tilesCount - 2, Math.floor(goalX / TILE_SIZE)));
  let gy = Math.max(1, Math.min(tilesCount - 2, Math.floor(goalY / TILE_SIZE)));

  const bIds = map.buildingIds;
  const isSmall = !rockOnly && unitSize <= 15 && Boolean(bIds);
  const isLarge = !rockOnly && unitSize >= 21 && Boolean(bIds);

  const isTileBlocked = (idx: number) =>
    rockOnly
      ? map.tiles[idx] !== 2
      : unitOwner !== undefined &&
        map.gateOwners &&
        map.gateOwners[idx] >= 0 &&
        (areAllies ? areAllies(map.gateOwners[idx] as PlayerSlot, unitOwner) : map.gateOwners[idx] === unitOwner)
      ? (map.gateWidths ? map.gateWidths[idx] : 1) < minGateWidth
      : canSwim
      ? map.buildingBlocked[idx] === 1
      : map.blocked[idx] === 1;

  const hasRightSeam = (tx: number, ty: number) => {
    if (!bIds || tx >= tilesCount - 2) return false;
    const idx = ty * tilesCount + tx;
    const a = bIds[idx];
    const b = bIds[idx + 1];
    return a > 0 && b > 0 && a !== b;
  };
  const hasBottomSeam = (tx: number, ty: number) => {
    if (!bIds || ty >= tilesCount - 2) return false;
    const idx = ty * tilesCount + tx;
    const a = bIds[idx];
    const b = bIds[idx + tilesCount];
    return a > 0 && b > 0 && a !== b;
  };
  const isSeamTile = (tx: number, ty: number) => isSmall && (hasRightSeam(tx, ty) || hasBottomSeam(tx, ty));
  const isLargePinched = (tx: number, ty: number) => {
    if (!isLarge || !bIds) return false;
    const idx = ty * tilesCount + tx;
    const pinchH =
      isTileBlocked(idx - 1) &&
      isTileBlocked(idx + 1) &&
      (bIds[idx - 1] !== 0 || bIds[idx + 1] !== 0);
    if (pinchH) return true;
    const pinchV =
      isTileBlocked(idx - tilesCount) &&
      isTileBlocked(idx + tilesCount) &&
      (bIds[idx - tilesCount] !== 0 || bIds[idx + tilesCount] !== 0);
    return pinchV;
  };
  const isGoalTileBlocked = (tx: number, ty: number) => {
    const idx = ty * tilesCount + tx;
    if (isSeamTile(tx, ty)) return false;
    if (!isTileBlocked(idx)) return isLargePinched(tx, ty);
    return true;
  };

  const rawGoalBlocked = isGoalTileBlocked(gx, gy);
  const goalWasBlocked = rawGoalBlocked;

  if (rawGoalBlocked) {
    let bestScore = Infinity;
    let bx = gx;
    let by = gy;
    const goalTileX = goalX / TILE_SIZE - 0.5;
    const goalTileY = goalY / TILE_SIZE - 0.5;
    const startTileX = startX / TILE_SIZE - 0.5;
    const startTileY = startY / TILE_SIZE - 0.5;
    for (let r = 1; r <= 9; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const nx = gx + dx;
          const ny = gy + dy;
          if (nx <= 0 || ny <= 0 || nx >= tilesCount - 1 || ny >= tilesCount - 1) continue;
          if (!isGoalTileBlocked(nx, ny)) {
            const score =
              Math.hypot(nx - goalTileX, ny - goalTileY) +
              0.08 * Math.hypot(nx - startTileX, ny - startTileY);
            if (score < bestScore) {
              bestScore = score;
              bx = nx;
              by = ny;
            }
          }
        }
      }
      if (bestScore < Infinity && r >= 2) break;
    }
    gx = bx;
    gy = by;
  }

  if (sx === gx && sy === gy) {
    if (goalWasBlocked) {
      return { path: [], reachedGoal: false };
    }
    return { path: [{ x: goalX, y: goalY }], reachedGoal: true };
  }

  const total = tilesCount * tilesCount;
  const gScore = new Float32Array(total).fill(1e9);
  const cameFrom = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);
  const startIdx = sy * tilesCount + sx;
  const goalIdx = gy * tilesCount + gx;
  const startBlocked = isTileBlocked(startIdx) && !isSeamTile(sx, sy);
  gScore[startIdx] = 0;

  const fScore = new Float32Array(total).fill(1e9);
  const inOpen = new Uint8Array(total);
  fScore[startIdx] = Math.hypot(gx - sx, gy - sy);

  // Fast binary min-heap keyed by fScore (handles large maps & detours without frame drops)
  const heap: number[] = [];
  const heapPush = (node: number) => {
    let i = heap.length;
    heap.push(node);
    const nf = fScore[node];
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (fScore[heap[p]] <= nf) break;
      heap[i] = heap[p];
      i = p;
    }
    heap[i] = node;
  };
  const heapPop = (): number => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      const lf = fScore[last];
      let i = 0;
      const len = heap.length;
      while (true) {
        let best = i;
        const l = (i << 1) + 1;
        const r = l + 1;
        if (l < len && fScore[heap[l]] < lf) best = l;
        if (r < len && fScore[heap[r]] < (best === i ? lf : fScore[heap[best]])) best = r;
        if (best === i) break;
        heap[i] = heap[best];
        i = best;
      }
      heap[i] = last;
    }
    return top;
  };
  heapPush(startIdx);
  inOpen[startIdx] = 1;

  const dirs = [
    [1, 0, 1],
    [-1, 0, 1],
    [0, 1, 1],
    [0, -1, 1],
    [1, 1, 1.414],
    [-1, 1, 1.414],
    [1, -1, 1.414],
    [-1, -1, 1.414],
  ];

  let steps = 0;
  let closestIdx = startIdx;
  let closestH = fScore[startIdx];

  while (heap.length > 0 && steps < maxSteps) {
    const curr = heapPop();
    if (closed[curr]) continue;
    steps++;

    if (curr === goalIdx) {
      closestIdx = curr;
      break;
    }

    closed[curr] = 1;
    const cx = curr % tilesCount;
    const cy = Math.floor(curr / tilesCount);
    const h = Math.hypot(gx - cx, gy - cy);
    if (h < closestH) {
      closestH = h;
      closestIdx = curr;
    }

    const escapingStart = startBlocked && gScore[curr] < 1.5;
    const currRSeam = isSmall && hasRightSeam(cx, cy);
    const currBSeam = isSmall && hasBottomSeam(cx, cy);
    const currSeam = currRSeam || currBSeam;

    for (let d = 0; d < dirs.length; d++) {
      const dx = dirs[d][0];
      const dy = dirs[d][1];
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx <= 0 || ny <= 0 || nx >= tilesCount - 1 || ny >= tilesCount - 1) continue;
      const nIdx = ny * tilesCount + nx;
      if (closed[nIdx]) continue;

      const nextOpen = !isTileBlocked(nIdx);
      const nextRSeam = isSmall && hasRightSeam(nx, ny);
      const nextBSeam = isSmall && hasBottomSeam(nx, ny);
      const nextSeam = nextRSeam || nextBSeam;

      if (!nextOpen && !nextSeam) continue;
      if (nextOpen && !escapingStart && isLargePinched(nx, ny)) continue;

      if (!escapingStart) {
        if (nextSeam) {
          // Only enter/traverse a seam tile along a matching seam corridor or its open entrance corners
          const validEnterR =
            nextRSeam && (dx === 0 || (currSeam && dy === 0 && currBSeam) || (!currSeam && dx === -1 && dy !== 0));
          const validEnterB =
            nextBSeam && (dy === 0 || (currSeam && dx === 0 && currRSeam) || (!currSeam && dy === -1 && dx !== 0));
          if (!validEnterR && !validEnterB) continue;
        }
        if (currSeam) {
          const validExitR =
            currRSeam && (dx === 0 || (nextBSeam && dy === 0) || (nextOpen && dx === 1 && dy !== 0));
          const validExitB =
            currBSeam && (dy === 0 || (nextRSeam && dx === 0) || (nextOpen && dy === 1 && dx !== 0));
          if (!validExitR && !validExitB) continue;
        }
        if (!currSeam && !nextSeam && dx !== 0 && dy !== 0) {
          const c1 = cy * tilesCount + nx;
          const c2 = ny * tilesCount + cx;
          const b1 = isTileBlocked(c1);
          const b2 = isTileBlocked(c2);
          if (b1 || b2) {
            if (!isSmall || !bIds) continue;
            const ok1 = !b1 || bIds[c1] > 0;
            const ok2 = !b2 || bIds[c2] > 0;
            if (!ok1 || !ok2) continue;
            if (bIds[c1] > 0 && bIds[c2] > 0 && bIds[c1] === bIds[c2]) continue;
          }
        }
      }

      const seamPenalty = nextSeam ? 0.15 : 0;
      const tentative = gScore[curr] + dirs[d][2] + seamPenalty;
      if (tentative < gScore[nIdx]) {
        cameFrom[nIdx] = curr;
        gScore[nIdx] = tentative;
        fScore[nIdx] = tentative + Math.hypot(gx - nx, gy - ny) * 1.001;
        heapPush(nIdx);
        inOpen[nIdx] = 1;
      }
    }
  }

  const result: { x: number; y: number }[] = [];
  let trace = closestIdx;
  while (trace !== -1 && trace !== startIdx) {
    const tx = trace % tilesCount;
    const ty = Math.floor(trace / tilesCount);
    let wx = (tx + 0.5) * TILE_SIZE;
    let wy = (ty + 0.5) * TILE_SIZE;
    if (isSmall && isTileBlocked(trace)) {
      if (hasRightSeam(tx, ty)) wx = (tx + 1) * TILE_SIZE;
      if (hasBottomSeam(tx, ty)) wy = (ty + 1) * TILE_SIZE;
    }
    result.push({ x: wx, y: wy });
    trace = cameFrom[trace];
  }
  result.reverse();

  const reachedGoal = closestIdx === goalIdx && !goalWasBlocked;
  if (reachedGoal) {
    if (result.length > 0) {
      result[result.length - 1] = { x: goalX, y: goalY };
    } else {
      result.push({ x: goalX, y: goalY });
    }
  }

  return { path: result, reachedGoal };
}
