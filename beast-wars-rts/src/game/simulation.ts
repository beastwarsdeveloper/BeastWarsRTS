import { AiController } from './ai.ts';
import {
  BERRY_MAX_WORKERS,
  BUILDING_DEFS,
  canBuildingDefHitAir,
  canUnitBoardElephant,
  canUnitDefHitAir,
  HQ_MAX_WORKERS,
  isFinalBossUnit,
  isVeteranUnit,
  RACES,
  UNIT_DEFS,
  UPGRADE_DEFS,
} from './factions.ts';
import {
  createSandboxMap,
  createSkirmishMap,
  findTilePathEx,
  type GameMap,
  getRequiredGateWidth,
  MAP_TILES,
  recomputeBuildingGrid,
  recomputeGateMasks,
  TILE_SIZE,
} from './map.ts';
import {
  encodeUint8Base64,
  type OnlineStateSnapshot,
  type OnlineUnitDto,
  type PlayerCommand,
  type SimSoundEvent,
} from './partyTypes.ts';
import type {
  Building,
  Difficulty,
  FloatingText,
  GamePhase,
  GroundEffect,
  GroundScorch,
  MapId,
  MapObstacle,
  Particle,
  PlayerSlot,
  PlayerState,
  Projectile,
  ProjectileStyle,
  RaceId,
  ResourceNode,
  TeamId,
  Unit,
  UnitDef,
} from './types.ts';

export interface SimMatchConfig {
  mapId: MapId;
  difficulty: Difficulty;
  isSandbox?: boolean;
  isTutorial?: boolean;
  slots: Array<{
    slot: PlayerSlot;
    race: RaceId;
    isHuman: boolean;
    team?: TeamId;
    difficulty?: Difficulty;
  }>;
}

export interface SlotTransientEvents {
  particles: Particle[];
  floatingTexts: FloatingText[];
  sounds: SimSoundEvent[];
  alert: { message: string; x?: number; y?: number } | null;
  announcement: string | null;
  shake: { duration: number; intensity: number } | null;
}

function emptyEvents(): SlotTransientEvents {
  return {
    particles: [],
    floatingTexts: [],
    sounds: [],
    alert: null,
    announcement: null,
    shake: null,
  };
}

const PORCUPINE_QUILLS: ReadonlyArray<{
  bf: number;
  bs: number;
  bu: number;
  tf: number;
  ts: number;
  tu: number;
}> = [
  { bf: 4.8, bs: -2.2, bu: 12.6, tf: -2.6, ts: -5.2, tu: 22.8 },
  { bf: 4.8, bs: 2.2, bu: 12.6, tf: -2.6, ts: 5.2, tu: 22.8 },
  { bf: 0.4, bs: -2.6, bu: 13.6, tf: -8.6, ts: -5.8, tu: 24.4 },
  { bf: 0.4, bs: 2.6, bu: 13.6, tf: -8.6, ts: 5.8, tu: 24.4 },
  { bf: 2.8, bs: -6.2, bu: 10.2, tf: -6.0, ts: -12.8, tu: 17.6 },
  { bf: 2.8, bs: 6.2, bu: 10.2, tf: -6.0, ts: 12.8, tu: 17.6 },
  { bf: -4.2, bs: -2.5, bu: 13.4, tf: -14.8, ts: -5.2, tu: 22.8 },
  { bf: -4.2, bs: 2.5, bu: 13.4, tf: -14.8, ts: 5.2, tu: 22.8 },
  { bf: -2.8, bs: -6.8, bu: 9.8, tf: -12.6, ts: -14.2, tu: 16.4 },
  { bf: -2.8, bs: 6.8, bu: 9.8, tf: -12.6, ts: 14.2, tu: 16.4 },
  { bf: -8.2, bs: -5.6, bu: 9.6, tf: -18.8, ts: -11.4, tu: 14.2 },
  { bf: -8.2, bs: 5.6, bu: 9.6, tf: -18.8, ts: 11.4, tu: 14.2 },
  { bf: 2.4, bs: 0, bu: 14.2, tf: -6.2, ts: 0, tu: 26.2 },
  { bf: -9.8, bs: 0, bu: 11.4, tf: -21.8, ts: 0, tu: 16.8 },
  { bf: -5.8, bs: -4.4, bu: 12.2, tf: -16.8, ts: -9.6, tu: 19.6 },
  { bf: -5.8, bs: 4.4, bu: 12.2, tf: -16.8, ts: 9.6, tu: 19.6 },
];

export class GameSimulation {
  public map: GameMap;
  public mapId: MapId = 'green_meadow';
  public difficulty: Difficulty = 'normal';
  public players: PlayerState[] = [];
  public aiControllers: Array<{ slot: PlayerSlot; ctrl: AiController; difficulty: Difficulty }> = [];
  public humanSlots = new Set<PlayerSlot>();
  public units: Unit[] = [];
  public buildings: Building[] = [];
  public projectiles: Projectile[] = [];
  public scorches: GroundScorch[] = [];
  private lastCarrierShotAt = new Map<number, number>();
  public groundEffects: GroundEffect[] = [];
  public timeElapsed = 0;
  public winnerSlot: PlayerSlot | null = null;
  public winnerTeam: TeamId | null = null;
  public matchEnded = false;
  public startCountdown = 0;
  public testMode = false;
  public isSandbox = false;
  public isTutorial = false;

  private nextEntityId = 1;
  private creepTimer = 0;
  private fogTimer = 0;
  private aiSurrenderTimer = 0;
  private fogs = new Map<PlayerSlot, Uint8Array>();
  private seenEnemyBuildings = new Map<PlayerSlot, Map<number, Building>>();
  private pendingEvents = new Map<PlayerSlot, SlotTransientEvents>();
  private alertCooldowns = new Map<string, number>();
  private creepDirtyFor = new Set<PlayerSlot>();
  private unitStuckRetries = new Map<number, number>();

  private get mapTiles(): number {
    return this.map.mapTiles || MAP_TILES;
  }

  private get worldSize(): number {
    return this.map.worldSize || this.mapTiles * TILE_SIZE;
  }

  constructor() {
    this.map = createSkirmishMap('green_meadow');
  }

  public initMatch(config: SimMatchConfig): void {
    this.mapId = config.mapId;
    this.difficulty = config.difficulty;
    this.isSandbox = Boolean(config.isSandbox);
    this.isTutorial = Boolean(config.isTutorial);
    this.map = this.isSandbox ? createSandboxMap() : createSkirmishMap(config.mapId);
    this.players = [];
    this.aiControllers = [];
    this.humanSlots.clear();
    this.fogs.clear();
    this.seenEnemyBuildings.clear();
    this.pendingEvents.clear();
    this.alertCooldowns.clear();
    this.creepDirtyFor.clear();
    this.unitStuckRetries.clear();

    this.units = [];
    this.buildings = [];
    this.projectiles = [];
    this.scorches = [];
    this.groundEffects = [];
    this.timeElapsed = 0;
    this.nextEntityId = 1;
    this.creepTimer = 0;
    this.fogTimer = 0;
    this.aiSurrenderTimer = 0;
    this.winnerSlot = null;
    this.winnerTeam = null;
    this.matchEnded = false;
    this.startCountdown = this.isSandbox || this.isTutorial ? 0 : 3.0;
    this.testMode = false;

    const tileTotal = this.mapTiles * this.mapTiles;
    for (const s of config.slots) {
      const defaultTeam: TeamId = this.isSandbox ? (s.slot === 0 ? 1 : 2) : ((s.slot + 1) as TeamId);
      const player = this.createEmptyPlayer(s.slot, s.race, s.team ?? defaultTeam);
      if (this.isSandbox) {
        player.minerals = 99999;
        player.supplyCap = 9999;
      } else if (this.isTutorial && s.slot === 0) {
        // Double starting minerals in tutorial so player flows smoothly through build steps
        player.minerals = 150;
      }
      this.players.push(player);
      if (this.isSandbox && !s.isHuman) {
        this.pendingEvents.set(s.slot, emptyEvents());
      }
      if (s.isHuman) {
        this.humanSlots.add(s.slot);
        const fogArr = new Uint8Array(tileTotal);
        if (this.isSandbox) fogArr.fill(2);
        this.fogs.set(s.slot, fogArr);
        this.pendingEvents.set(s.slot, emptyEvents());
        this.creepDirtyFor.add(s.slot);
      } else if (!this.isSandbox) {
        player.difficulty = s.difficulty ?? config.difficulty;
        this.fogs.set(s.slot, new Uint8Array(tileTotal));
        this.aiControllers.push({
          slot: s.slot,
          ctrl: new AiController(s.slot),
          difficulty: s.difficulty ?? config.difficulty,
        });
      }
    }

    // Keep map.fog synced to first human slot (used seamlessly by solo GameEngine)
    const firstHuman = config.slots.find((s) => s.isHuman);
    if (firstHuman) {
      const f = this.fogs.get(firstHuman.slot);
      if (f) this.map.fog = f;
    }

    if (!this.isSandbox) {
      if (this.isTutorial) {
        // Fixed tutorial corners: Player (0, mammals) = Top-Left, Enemy AI (1, insects) = Top-Right
        const topLeft = { ...this.map.starts[2] };
        const topRight = { ...this.map.starts[1] };
        const bottomLeft = { ...this.map.starts[0] };
        const bottomRight = { ...this.map.starts[3] };
        this.map.starts = {
          0: topLeft,
          1: topRight,
          2: bottomLeft,
          3: bottomRight,
        };
      } else {
        // Randomize starting corner assignment across all 4 symmetric corners
        const corners = [
          { ...this.map.starts[0] },
          { ...this.map.starts[1] },
          { ...this.map.starts[2] },
          { ...this.map.starts[3] },
        ];
        for (let i = corners.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [corners[i], corners[j]] = [corners[j], corners[i]];
        }
        this.map.starts = {
          0: corners[0],
          1: corners[1],
          2: corners[2],
          3: corners[3],
        };
      }

      for (const p of this.players) {
        const st = this.map.starts[p.id];
        this.spawnInitialBase(p.id, p.race, st.tx, st.ty);
        this.recomputeSupply(p.id);
      }

      if (this.isTutorial) {
        // Give the Insect AI a tiny defending garrison & half-HP Spawning Warren next to its HQ
        const aiHq = this.buildings.find((b) => b.owner === 1 && BUILDING_DEFS[b.defId]?.isHq);
        if (aiHq) {
          const candidates = [
            { tx: aiHq.tx - 3, ty: aiHq.ty + 1 },
            { tx: aiHq.tx + 1, ty: aiHq.ty + 4 },
            { tx: aiHq.tx - 3, ty: aiHq.ty + 3 },
            { tx: aiHq.tx + 3, ty: aiHq.ty + 1 },
          ];
          for (const c of candidates) {
            if (this.canPlaceBuildingAt(1, 'i_warren', c.tx, c.ty)) {
              this.createBuildingEntity(1, 'i_warren', c.tx, c.ty, true);
              break;
            }
          }
          // Small defending garrison of 2 Soldier Ants around the enemy base
          for (let i = 0; i < 2; i++) {
            const pt = this.findFreeSpawnAroundBuilding(aiHq, Math.PI * 0.75 + i * 0.55, 10, false, false);
            this.createUnitEntity(1, 'i_swarmer', pt.x, pt.y);
          }
          this.recomputeSupply(1);
        }
      }
    }

    this.updateCreep();
    this.updateAllFogs();
  }

  public getFriendlyWallAt(owner: PlayerSlot, tx: number, ty: number): Building | undefined {
    return this.buildings.find(
      (b) => b.owner === owner && b.tx === tx && b.ty === ty && b.defId === 'm_wall'
    );
  }

  public getEffectiveBuildingCost(owner: PlayerSlot, defId: string, tx: number, ty: number): number {
    const def = BUILDING_DEFS[defId];
    if (!def) return 0;
    if (defId === 'm_gate' && this.getFriendlyWallAt(owner, tx, ty)) {
      return Math.max(0, def.mineralCost - BUILDING_DEFS.m_wall.mineralCost);
    }
    return def.mineralCost;
  }

  public canSandboxPlaceBuilding(defId: string, tx: number, ty: number, owner?: PlayerSlot): boolean {
    const def = BUILDING_DEFS[defId];
    if (!def) return false;
    if (
      tx < 0 ||
      ty < 0 ||
      tx + def.tileWidth > this.mapTiles ||
      ty + def.tileHeight > this.mapTiles
    ) {
      return false;
    }
    for (let dy = 0; dy < def.tileHeight; dy++) {
      for (let dx = 0; dx < def.tileWidth; dx++) {
        const idx = (ty + dy) * this.mapTiles + (tx + dx);
        if (this.map.blocked[idx] || this.map.tiles[idx] === 4) {
          const canConvertWall =
            defId === 'm_gate' &&
            owner !== undefined &&
            Boolean(this.getFriendlyWallAt(owner, tx + dx, ty + dy));
          if (!canConvertWall) return false;
        }
      }
    }
    return true;
  }

  public sandboxSpawnBuilding(
    owner: PlayerSlot,
    defId: string,
    tx: number,
    ty: number,
    orientation?: 'h' | 'v'
  ): Building | null {
    if (!this.isSandbox) return null;
    if (!this.canSandboxPlaceBuilding(defId, tx, ty, owner)) return null;
    let resolvedOri = orientation;
    if (defId === 'm_gate') {
      const existingWall = this.getFriendlyWallAt(owner, tx, ty);
      if (existingWall) {
        if (!resolvedOri && existingWall.orientation) resolvedOri = existingWall.orientation;
        this.buildings = this.buildings.filter((x) => x.id !== existingWall.id);
      }
    }
    const b = this.createBuildingEntity(owner, defId, tx, ty, true, resolvedOri);
    if (!b) return null;
    if (BUILDING_DEFS[defId].isMonument && BUILDING_DEFS[defId].spawnsUnitId) {
      b.excavateProgress = 1;
    }
    this.recomputeSupply(owner);
    this.updateCreep();
    this.pushSpatialSound(b.x, b.y, { kind: 'buildComplete', race: b.race });
    for (let k = 0; k < 8; k++) {
      const ang = (k / 8) * Math.PI * 2;
      this.pushParticleAt(b.x, b.y, {
        x: b.x + Math.cos(ang) * 14,
        y: b.y + Math.sin(ang) * 14,
        vx: Math.cos(ang) * 45,
        vy: Math.sin(ang) * 45,
        size: 3.2,
        color: owner === 0 ? '#22d3ee' : '#f43f5e',
        alpha: 0.9,
        life: 0.28,
        maxLife: 0.28,
        kind: 'spark',
      });
    }
    return b;
  }

  public sandboxSpawnUnit(owner: PlayerSlot, defId: string, wx: number, wy: number): Unit[] {
    if (!this.isSandbox) return [];
    const def = UNIT_DEFS[defId];
    if (!def) return [];
    const count = def.spawnCount || 1;
    const spawned: Unit[] = [];
    for (let i = 0; i < count; i++) {
      const pt = this.findFreeSpawnPoint(
        wx + (i > 0 ? (i - (count - 1) * 0.5) * 20 : 0),
        wy,
        Boolean(def.isFlyer),
        Boolean(def.isSwimmer),
        def.size
      );
      const u = this.createUnitEntity(owner, defId, pt.x, pt.y);
      spawned.push(u);
      this.pushParticleAt(u.x, u.y, {
        x: u.x,
        y: u.y,
        vx: 0,
        vy: 0,
        size: def.size + 10,
        color: owner === 0 ? '#22d3ee' : '#f43f5e',
        alpha: 0.9,
        life: 0.28,
        maxLife: 0.28,
        kind: 'ring',
      });
    }
    this.recomputeSupply(owner);
    this.pushSpatialSound(wx, wy, { kind: 'order', orderKind: 'move', race: def.race });
    return spawned;
  }

  public sandboxClearArena(): void {
    if (!this.isSandbox) return;
    this.units = [];
    this.buildings = [];
    this.projectiles = [];
    this.scorches = [];
    this.groundEffects = [];
    this.map = createSandboxMap();
    const firstFog = this.fogs.get(0);
    if (firstFog) {
      firstFog.fill(2);
      this.map.fog = firstFog;
    }
    for (const p of this.players) {
      p.supplyUsed = 0;
      p.supplyCap = 9999;
      p.minerals = 99999;
    }
    this.updateCreep();
    this.updateAllFogs();
  }

  public sandboxOrderEnemiesAttack(): void {
    if (!this.isSandbox) return;
    const enemies = this.units.filter((u) => u.owner !== 0 && u.hp > 0 && !u.transportId);
    if (enemies.length === 0) return;
    const playerTargets = [
      ...this.units.filter((u) => u.owner === 0 && u.hp > 0 && !u.transportId).map((u) => ({ x: u.x, y: u.y })),
      ...this.buildings.filter((b) => b.owner === 0 && b.hp > 0).map((b) => ({ x: b.x, y: b.y })),
    ];
    let tx = this.worldSize * 0.5;
    let ty = this.worldSize * 0.5;
    if (playerTargets.length > 0) {
      tx = playerTargets.reduce((s, t) => s + t.x, 0) / playerTargets.length;
      ty = playerTargets.reduce((s, t) => s + t.y, 0) / playerTargets.length;
    }
    this.issueAttackMove(enemies, tx, ty);
    this.spawnOrderMarkerForSlot(0, tx, ty, '#ef4444');
  }

  public getPlayer(slot: PlayerSlot): PlayerState | undefined {
    return this.players.find((p) => p.id === slot);
  }

  public getFogFor(slot: PlayerSlot): Uint8Array {
    return this.fogs.get(slot) ?? this.map.fog;
  }

  public areAllies(a: PlayerSlot, b: PlayerSlot): boolean {
    if (a === b) return true;
    const pa = this.getPlayer(a);
    const pb = this.getPlayer(b);
    if (!pa || !pb) return false;
    return pa.team === pb.team;
  }

  private createEmptyPlayer(id: PlayerSlot, race: RaceId, team: TeamId): PlayerState {
    return {
      id,
      race,
      team,
      alive: true,
      minerals: 75,
      supplyUsed: 0,
      supplyCap: 0,
      upgrades: {},
      stats: {
        berriesGathered: 0,
        unitsTrained: 0,
        unitsLost: 0,
        enemiesKilled: 0,
        buildingsBuilt: 0,
      },
    };
  }

  private spawnInitialBase(owner: PlayerSlot, race: RaceId, tx: number, ty: number) {
    const meta = RACES[race];
    const hq = this.createBuildingEntity(owner, meta.hqId, tx, ty, true);
    if (!hq) return;

    const nearBerries = this.map.resources
      .filter((r) => r.kind === 'berry')
      .slice()
      .sort((a, b) => Math.hypot(a.x - hq.x, a.y - hq.y) - Math.hypot(b.x - hq.x, b.y - hq.y));
    const localBerries = nearBerries.filter((r) => Math.hypot(r.x - hq.x, r.y - hq.y) <= 320);
    const startBerries = localBerries.length > 0 ? localBerries : nearBerries;

    const leadBerry = startBerries[0];
    const wdef = UNIT_DEFS[meta.workerId];
    for (let i = 0; i < 4; i++) {
      const berry = startBerries[i % Math.max(1, Math.min(6, startBerries.length))];
      const tx = berry?.x ?? leadBerry?.x ?? hq.x;
      const ty = berry?.y ?? leadBerry?.y ?? hq.y + 56;
      const angle = Math.atan2(ty - hq.y, tx - hq.x);
      const spot = this.findFreeSpawnAroundBuilding(
        hq,
        angle,
        wdef.size,
        false,
        Boolean(wdef.isSwimmer)
      );
      const worker = this.createUnitEntity(owner, meta.workerId, spot.x, spot.y);
      if (berry) {
        this.assignHarvest(worker, berry, hq.id);
      }
    }
  }

  public activateTestMode(slot: PlayerSlot): void {
    if (this.testMode) return;
    this.testMode = true;
    const p = this.getPlayer(slot);
    if (p) {
      p.minerals = Math.max(p.minerals, 100000);
      this.recomputeSupply(slot);
    }

    // Complete any already-placed buildings, monuments, and active training/research queues for this player
    for (const u of this.units) {
      if (u.owner === slot && u.order === 'build' && u.pendingBuildSite) {
        const site = u.pendingBuildSite;
        u.pendingBuildSite = null;
        if (this.canPlaceBuildingAt(slot, site.defId, site.tx, site.ty, u.id, true)) {
          this.createBuildingEntity(slot, site.defId, site.tx, site.ty, true, site.orientation);
        }
        for (const q of u.buildQueue) {
          if (this.canPlaceBuildingAt(slot, q.defId, q.tx, q.ty, u.id, true)) {
            this.createBuildingEntity(slot, q.defId, q.tx, q.ty, true, q.orientation);
          }
        }
        u.buildQueue = [];
        u.order = 'idle';
        u.isWorking = false;
        u.targetEntityId = null;
      }
    }

    for (const b of [...this.buildings]) {
      if (b.owner !== slot) continue;
      if (!b.isComplete) {
        this.completeBuilding(b);
      }
      const bdef = BUILDING_DEFS[b.defId];
      if (bdef.isMonument && bdef.spawnsUnitId && !b.excavateComplete) {
        this.awakenMonument(b);
      }
      for (const item of b.queue) {
        item.remainingTime = 0;
      }
      for (const item of b.upgradeQueue) {
        item.remainingTime = 0;
      }
    }

    this.recomputeSupply(slot);
    this.pushAlert(slot, 'TEST MODE ACTIVATED!');
    this.pushSoundForSlot(slot, { kind: 'buildComplete', race: p?.race ?? 'mammals' });
  }

  public spawnTutorialRaidAnts(): number[] {
    const playerHq = this.buildings.find((b) => b.owner === 0 && BUILDING_DEFS[b.defId]?.isHq);
    const enemyHq = this.buildings.find((b) => b.owner === 1 && BUILDING_DEFS[b.defId]?.isHq);
    if (!playerHq) return [];

    // Spawn 2 Soldier Ants ~11-12 tiles east/southeast of player's base toward the enemy base so they arrive cleanly in frame
    const dirX = enemyHq ? enemyHq.x - playerHq.x : 1;
    const dirY = enemyHq ? enemyHq.y - playerHq.y : 0.25;
    const dirLen = Math.max(1, Math.hypot(dirX, dirY));
    const ux = dirX / dirLen;
    const uy = dirY / dirLen;

    const baseSpawnX = Math.max(TILE_SIZE * 2, Math.min(this.worldSize - TILE_SIZE * 2, playerHq.x + ux * 340));
    const baseSpawnY = Math.max(TILE_SIZE * 2, Math.min(this.worldSize - TILE_SIZE * 2, playerHq.y + uy * 340 + 36));

    const ids: number[] = [];
    for (let i = 0; i < 2; i++) {
      const ant = this.createUnitEntity(1, 'i_swarmer', baseSpawnX + i * 22, baseSpawnY + i * 18);
      ant.order = 'attackMove';
      ant.targetX = playerHq.x + 28;
      ant.targetY = playerHq.y + 28;
      ant.targetEntityId = null;
      ids.push(ant.id);
    }
    this.recomputeSupply(1);
    return ids;
  }

  public update(dt: number): void {
    if (this.matchEnded) return;
    if (this.startCountdown > 0) {
      this.startCountdown = Math.max(0, this.startCountdown - dt);
      return;
    }
    this.timeElapsed += dt;

    if (this.testMode || this.isSandbox) {
      for (const pl of this.players) {
        if (this.isSandbox || pl.id === 0) {
          if (pl.minerals < 99999) pl.minerals = 99999;
          pl.supplyCap = 9999;
        }
      }
    }

    for (const [key, cd] of this.alertCooldowns.entries()) {
      if (cd > 0) {
        const next = cd - dt;
        if (next <= 0) this.alertCooldowns.delete(key);
        else this.alertCooldowns.set(key, next);
      }
    }

    if (!this.isSandbox && !this.isTutorial && !this.matchEnded && this.timeElapsed >= 75) {
      this.aiSurrenderTimer -= dt;
      if (this.aiSurrenderTimer <= 0) {
        this.aiSurrenderTimer = 3.0;
        for (const aiEntry of this.aiControllers) {
          const aiPlayer = this.getPlayer(aiEntry.slot);
          if (!aiPlayer || !aiPlayer.alive) continue;
          let aiHqs = 0;
          let aiBuildings = 0;
          let aiProdBuildings = 0;
          for (const b of this.buildings) {
            if (b.owner !== aiEntry.slot || b.hp <= 0) continue;
            const bdef = BUILDING_DEFS[b.defId];
            aiBuildings += 1;
            if (bdef?.isHq) aiHqs += 1;
            if (bdef?.trains && bdef.trains.length > 0 && b.isComplete) aiProdBuildings += 1;
          }
          let aiWorkers = 0;
          let aiCombatSupply = 0;
          let enemyCombatSupply = 0;
          let enemyWorkers = 0;
          for (const u of this.units) {
            if (u.hp <= 0) continue;
            const udef = UNIT_DEFS[u.defId];
            if (!udef) continue;
            if (u.owner === aiEntry.slot) {
              if (udef.isWorker) aiWorkers += 1;
              else aiCombatSupply += Math.max(1, udef.supplyCost ?? 1);
            } else if (!this.areAllies(aiEntry.slot, u.owner)) {
              if (udef.isWorker) enemyWorkers += 1;
              else enemyCombatSupply += Math.max(1, udef.supplyCost ?? 1);
            }
          }
          const enemyThreat = enemyCombatSupply + enemyWorkers * 0.5;
          const noEconomyOrHq =
            aiHqs === 0 && aiWorkers === 0 && aiPlayer.minerals < 100 && aiCombatSupply <= 4 && enemyThreat >= 4;
          const crushedRemnant =
            aiHqs === 0 && aiBuildings <= 2 && aiWorkers <= 1 && aiPlayer.minerals < 150 && aiCombatSupply <= 2 && enemyThreat >= 10;
          const hopelessLoss =
            aiBuildings <= 1 && aiProdBuildings === 0 && aiWorkers === 0 && aiCombatSupply <= 2 && enemyThreat >= 8;
          const completelyDefeated =
            aiBuildings === 0 && aiCombatSupply === 0 && aiWorkers === 0;
          if (noEconomyOrHq || crushedRemnant || hopelessLoss || completelyDefeated) {
            aiPlayer.alive = false;
            aiPlayer.surrendered = true;
            for (const other of this.players) {
              if (other.id !== aiEntry.slot && other.alive && this.humanSlots.has(other.id)) {
                this.pushAlert(other.id, `Player ${aiEntry.slot + 1} has surrendered!`);
              }
            }
            this.checkWinLoss();
            if (this.matchEnded) break;
          }
        }
      }
    }

    for (const aiEntry of this.aiControllers) {
      if (this.isTutorial) continue;
      const aiPlayer = this.getPlayer(aiEntry.slot);
      if (!aiPlayer || !aiPlayer.alive) continue;
      aiEntry.ctrl.update(
        dt,
        aiEntry.difficulty,
        aiPlayer,
        this.units,
        this.buildings,
        this.map.resources.filter((r) => r.kind === 'berry'),
        {
        mapTiles: this.mapTiles,
        timeElapsed: this.timeElapsed,
        fog: this.fogs.get(aiEntry.slot),
        mapStarts: this.map.starts,
        tryPlaceBuilding: (owner, defId, tx, ty) => {
          const bdef = BUILDING_DEFS[defId];
          const workers = this.units.filter(
            (u) =>
              u.owner === owner &&
              u.hp > 0 &&
              UNIT_DEFS[u.defId]?.isWorker &&
              !UNIT_DEFS[u.defId]?.cannotBuild &&
              (!bdef?.requiresBeaver || u.defId === 'm_beaver') &&
              u.order !== 'build' &&
              !u.pendingBuildSite &&
              u.order !== 'excavate'
          );
          const builder =
            workers.find((w) => w.order === 'idle') ??
            workers.find((w) => w.carryingAmount === 0) ??
            workers[0];
          if (!builder) return false;
          return this.assignPendingBuild(owner, builder, defId, tx, ty, false);
        },
        tryQueueUnit: (owner, b, defId) => this.tryQueueUnit(owner, b, defId, false),
        tryQueueUpgrade: (owner, b, upgId) => this.tryQueueUpgrade(owner, b, upgId, false),
        assignHarvest: (u, r, hqId) => this.assignHarvest(u, r, hqId),
        assignBuild: (u, b) => this.assignBuild(u, b),
        assignRepair: (u, b) => {
          this.cancelPendingBuilds(u);
          u.order = 'repair';
          u.targetEntityId = b.id;
          u.targetResourceId = null;
          u.path = [];
        },
        assignExcavate: (u, b) => {
          this.cancelPendingBuilds(u);
          u.order = 'excavate';
          u.targetEntityId = b.id;
          u.targetResourceId = null;
          u.path = [];
        },
        issueMove: (units, x, y) => this.issueMove(units, x, y),
        issueAttackMove: (units, x, y) => this.issueAttackMove(units, x, y),
        issueAttackTarget: (units, targetId) => {
          for (const u of units) {
            this.cancelPendingBuilds(u);
            u.order = 'attackTarget';
            u.targetEntityId = targetId;
            u.targetResourceId = null;
            u.attackFocused = false;
            u.path = [];
          }
        },
        issueHold: (units) => {
          for (const u of units) {
            this.cancelPendingBuilds(u);
            u.order = 'hold';
            u.targetEntityId = null;
            u.targetResourceId = null;
            u.path = [];
          }
        },
        triggerAbility: (owner, unitIds, opts) => {
          this.applyCommand(owner, {
            type: 'triggerAbility',
            unitIds,
            abilitySlot: opts?.abilitySlot,
            targetId: opts?.targetId,
            targetX: opts?.targetX,
            targetY: opts?.targetY,
          });
        },
        boardSightPost: (u, sp) => {
          this.applyCommand(u.owner, {
            type: 'boardSightPost',
            unitIds: [u.id],
            buildingId: sp.id,
          });
        },
        canPlaceAt: (owner, defId, tx, ty) => this.canPlaceBuildingAt(owner, defId, tx, ty),
        tryEmergeTunnel: (owner, originId, tx, ty) => this.tryEmergeTunnel(owner, originId, tx, ty).ok,
        areAllies: (a, b) => this.areAllies(a, b),
      });
    }

    this.updateBuildings(dt);
    this.updateUnits(dt);
    this.updateProjectiles(dt);
    this.updateScorches(dt);
    this.updateGroundEffects(dt);
    this.updateMapHazardsAndObstacles(dt);

    this.creepTimer -= dt;
    if (this.creepTimer <= 0) {
      this.creepTimer = 0.6;
      this.updateCreep();
    }

    this.fogTimer -= dt;
    if (this.fogTimer <= 0) {
      this.fogTimer = 0.16;
      this.updateAllFogs();
    }

    if (!this.isSandbox) {
      this.checkWinLoss();
    }
  }

  public drainEventsFor(slot: PlayerSlot): SlotTransientEvents {
    const ev = this.pendingEvents.get(slot);
    if (!ev) return emptyEvents();
    this.pendingEvents.set(slot, emptyEvents());
    return ev;
  }

  public getSnapshotFor(slot: PlayerSlot, includeCreep = false): OnlineStateSnapshot {
    const fog = this.getFogFor(slot);
    const p = this.getPlayer(slot);
    const ev = this.drainEventsFor(slot);

    const hasAliveAlly = this.players.some(
      (other) => other.id !== slot && other.alive && this.areAllies(slot, other.id)
    );
    let phase: GamePhase = 'PLAYING';
    if (this.matchEnded) {
      phase = p && this.winnerTeam != null && p.team === this.winnerTeam ? 'VICTORY' : 'DEFEAT';
    } else if (p && (p.surrendered || (!p.alive && !hasAliveAlly))) {
      phase = 'DEFEAT';
    }

    const visibleUnits: OnlineUnitDto[] = [];
    for (const u of this.units) {
      if (u.hp <= 0) continue;
      if (!this.areAllies(slot, u.owner)) {
        if (!this.isPointVisibleToSlot(slot, u.x, u.y)) continue;
        if (u.isBurrowed || u.cloakTimer > 0) continue;
      }
      visibleUnits.push({
        id: u.id,
        defId: u.defId,
        owner: u.owner,
        race: u.race,
        x: Math.round(u.x * 10) / 10,
        y: Math.round(u.y * 10) / 10,
        vx: Math.round(u.vx * 10) / 10,
        vy: Math.round(u.vy * 10) / 10,
        facing: Math.round(u.facing * 100) / 100,
        hp: u.hp,
        maxHp: u.maxHp,
        shield: u.shield,
        maxShield: u.maxShield,
        poisonTimer: u.poisonTimer,
        poisonDps: u.poisonDps,
        slowTimer: u.slowTimer,
        order: u.order,
        onlyAttackWorkers: u.onlyAttackWorkers ? true : undefined,
        carryingAmount: u.carryingAmount,
        abilityTimer: u.abilityTimer,
        ability2Timer: (u.ability2Timer ?? 0) > 0 ? Math.round((u.ability2Timer ?? 0) * 10) / 10 : 0,
        cocoonTimer: (u.cocoonTimer ?? 0) > 0 ? Math.round((u.cocoonTimer ?? 0) * 10) / 10 : 0,
        cocoonMaxTimer: u.cocoonMaxTimer,
        dazedTimer: (u.dazedTimer ?? 0) > 0 ? Math.round((u.dazedTimer ?? 0) * 10) / 10 : 0,
        dazeChannelTimer: (u.dazeChannelTimer ?? 0) > 0 ? Math.round((u.dazeChannelTimer ?? 0) * 100) / 100 : 0,
        nectarBuffed: Boolean(u.nectarBuffed),
        cloakTimer: u.cloakTimer,
        cloakMaxTimer: u.cloakTimer > 0 ? u.cloakMaxTimer : undefined,
        isBurrowed: u.isBurrowed,
        burrowState: u.burrowState ?? (u.isBurrowed ? 'burrowed' : 'none'),
        burrowTimer: (u.burrowTimer ?? 0) > 0 ? Math.round((u.burrowTimer ?? 0) * 10) / 10 : 0,
        siegeState: u.siegeState,
        siegeTimer: (u.siegeTimer ?? 0) > 0 ? Math.round((u.siegeTimer ?? 0) * 10) / 10 : 0,
        roarBuffTimer: u.roarBuffTimer,
        animTime: u.animTime,
        attackAnimTimer: Math.round(u.attackAnimTimer * 1000) / 1000,
        attackAnimDuration: Math.round(u.attackAnimDuration * 1000) / 1000,
        attackTimer: Math.round(u.attackTimer * 100) / 100,
        lastAttackKind: u.lastAttackKind,
        isCharging: Boolean(u.isCharging),
        healEnergy: u.defId === 'm_bat' ? Math.round(u.healEnergy ?? 100) : undefined,
        healAnimTimer: (u.healAnimTimer ?? 0) > 0 ? Math.round((u.healAnimTimer ?? 0) * 1000) / 1000 : 0,
        healTargets: u.healTargets,
        leapTimer: u.leapTimer && u.leapTimer > 0 ? Math.round(u.leapTimer * 1000) / 1000 : 0,
        leapDuration: u.leapDuration,
        leapKind: u.leapKind,
        flightTimer: u.flightTimer && u.flightTimer > 0 ? Math.round(u.flightTimer * 100) / 100 : 0,
        pendingBuildSite:
          u.owner === slot && u.pendingBuildSite
            ? {
                defId: u.pendingBuildSite.defId,
                tx: u.pendingBuildSite.tx,
                ty: u.pendingBuildSite.ty,
                orientation: u.pendingBuildSite.orientation,
              }
            : null,
        buildQueue:
          u.owner === slot && u.buildQueue.length > 0
            ? u.buildQueue.map((q) => ({ defId: q.defId, tx: q.tx, ty: q.ty, orientation: q.orientation }))
            : undefined,
        isWorking: u.isWorking,
        hitFlashTimer: u.hitFlashTimer,
        shieldFlashTimer: u.shieldFlashTimer,
        kills: u.kills,
        transportId: u.transportId ?? null,
        cargoUnitIds: u.cargoUnitIds.length > 0 ? [...u.cargoUnitIds] : undefined,
        disabledTimer: (u.disabledTimer ?? 0) > 0 ? Math.round((u.disabledTimer ?? 0) * 10) / 10 : 0,
        spikes: u.defId === 'm_porcupine' ? (u.spikes ?? 16) : undefined,
        spikeRegenTimer: u.defId === 'm_porcupine' ? Math.round((u.spikeRegenTimer ?? 0) * 10) / 10 : undefined,
        sprayAnimTimer: (u.sprayAnimTimer ?? 0) > 0 ? Math.round((u.sprayAnimTimer ?? 0) * 100) / 100 : 0,
        roarAnimTimer: (u.roarAnimTimer ?? 0) > 0 ? Math.round((u.roarAnimTimer ?? 0) * 100) / 100 : 0,
        attackWindupTimer: (u.attackWindupTimer ?? 0) > 0 ? Math.round((u.attackWindupTimer ?? 0) * 100) / 100 : 0,
      });
    }

    const visibleBuildings: Building[] = [];
    const seenMap = this.getOrCreateSeenEnemyBuildings(slot);
    for (const b of this.buildings) {
      const bdef = BUILDING_DEFS[b.defId];
      if (this.isSandbox || this.areAllies(slot, b.owner)) {
        visibleBuildings.push({
          ...b,
          workerCount: bdef.isHq && b.isComplete ? this.getHqWorkerCount(b.id) : undefined,
          queue: b.owner === slot ? b.queue.map((q) => ({ ...q })) : [],
          upgradeQueue: b.owner === slot ? b.upgradeQueue.map((q) => ({ ...q })) : [],
        });
      } else if (this.isBuildingVisibleInFog(b, fog)) {
        visibleBuildings.push({
          ...b,
          workerCount: undefined,
          queue: [],
          upgradeQueue: [],
        });
      }
    }
    if (!this.isSandbox) {
      for (const snap of seenMap.values()) {
        if (!visibleBuildings.some((vb) => vb.id === snap.id)) {
          visibleBuildings.push(snap);
        }
      }
    }

    const visibleProjectiles = this.projectiles.filter(
      (proj) => this.areAllies(slot, proj.owner) || this.isPointVisibleToSlot(slot, proj.x, proj.y)
    );

    const visibleScorches = this.scorches.filter((s) => this.isPointExploredToSlot(slot, s.x, s.y));
    const visibleGroundEffects = this.groundEffects.filter(
      (g) => this.areAllies(slot, g.owner) || this.isPointVisibleToSlot(slot, g.x, g.y)
    );

    const sendCreep = includeCreep || this.creepDirtyFor.has(slot);
    if (sendCreep) this.creepDirtyFor.delete(slot);

    return {
      timeElapsed: this.timeElapsed,
      phase,
      winnerSlot: this.winnerSlot,
      winnerTeam: this.winnerTeam,
      players: this.players.map((pl) => ({
        id: pl.id,
        race: pl.race,
        team: pl.team,
        alive: pl.alive,
        minerals: pl.id === slot ? pl.minerals : 0,
        supplyUsed: pl.id === slot ? pl.supplyUsed : 0,
        supplyCap: pl.id === slot ? pl.supplyCap : 0,
        upgrades: pl.id === slot ? { ...pl.upgrades } : {},
        stats: pl.id === slot ? { ...pl.stats } : pl.stats,
      })),
      units: visibleUnits,
      buildings: visibleBuildings,
      projectiles: visibleProjectiles,
      resources: this.map.resources.map((r) => [r.id, r.amount]),
      obstacles: (this.map.obstacles ?? []).map((o) => [o.id, o.hp, o.hitFlashTimer ?? 0]),
      fogB64: encodeUint8Base64(fog),
      creepB64: sendCreep ? encodeUint8Base64(this.map.creep) : undefined,
      playerBuiltBridges: Array.from(this.map.playerBuiltBridges),
      particles: ev.particles,
      scorches: visibleScorches,
      groundEffects: visibleGroundEffects,
      floatingTexts: ev.floatingTexts,
      sounds: ev.sounds,
      alert: ev.alert ?? undefined,
      announcement: ev.announcement ?? undefined,
      shake: ev.shake ?? undefined,
      startCountdown: this.startCountdown,
    };
  }

  // ==================== EVENT DISPATCH HELPERS ====================
  private pushParticleAt(x: number, y: number, pt: Particle, onlySlot?: PlayerSlot) {
    for (const slot of this.humanSlots) {
      if (onlySlot !== undefined && slot !== onlySlot) continue;
      if (onlySlot === slot || this.isPointVisibleToSlot(slot, x, y)) {
        const ev = this.pendingEvents.get(slot);
        if (ev && ev.particles.length < 180) ev.particles.push(pt);
      }
    }
  }

  private pushFloatingText(ft: FloatingText, onlySlot?: PlayerSlot) {
    for (const slot of this.humanSlots) {
      if (onlySlot !== undefined && slot !== onlySlot) continue;
      if (onlySlot === slot || this.isPointVisibleToSlot(slot, ft.x, ft.y)) {
        const ev = this.pendingEvents.get(slot);
        if (ev) ev.floatingTexts.push(ft);
      }
    }
  }

  private pushSoundForSlot(slot: PlayerSlot, s: SimSoundEvent) {
    const ev = this.pendingEvents.get(slot);
    if (ev) ev.sounds.push(s);
  }

  private pushSpatialSound(x: number, y: number, s: SimSoundEvent) {
    for (const slot of this.humanSlots) {
      if (this.isPointVisibleToSlot(slot, x, y)) {
        const ev = this.pendingEvents.get(slot);
        if (ev) ev.sounds.push(s);
      }
    }
  }

  private pushAlert(slot: PlayerSlot, message: string, x?: number, y?: number) {
    const ev = this.pendingEvents.get(slot);
    if (ev) ev.alert = { message, x, y };
  }

  private pushGlobalAnnouncement(message: string) {
    for (const slot of this.humanSlots) {
      const ev = this.pendingEvents.get(slot);
      if (ev) {
        ev.announcement = message;
        ev.sounds.push({ kind: 'alert' });
      }
    }
  }

  private triggerShakeAt(x: number, y: number, duration: number, intensity: number) {
    for (const slot of this.humanSlots) {
      if (this.isPointVisibleToSlot(slot, x, y)) {
        this.triggerShakeForSlot(slot, duration, intensity);
      }
    }
  }

  private triggerShakeForSlot(slot: PlayerSlot, duration: number, intensity: number) {
    const ev = this.pendingEvents.get(slot);
    if (!ev) return;
    if (!ev.shake) {
      ev.shake = { duration, intensity };
    } else {
      ev.shake.duration = Math.max(ev.shake.duration, duration);
      ev.shake.intensity = Math.max(ev.shake.intensity, intensity);
    }
  }

  // ==================== CLIENT / SERVER COMMAND HANDLER ====================
  public applyCommand(slot: PlayerSlot, cmd: PlayerCommand): void {
    if (this.matchEnded || (this.startCountdown > 0 && cmd.type !== 'surrender')) return;
    const p = this.getPlayer(slot);
    if (!p || !p.alive) return;

    const getOwnedUnits = (ids: number[]): Unit[] => {
      if (!Array.isArray(ids) || ids.length === 0) return [];
      const idSet = new Set(ids);
      return this.units.filter((u) => u.owner === slot && u.hp > 0 && !u.transportId && idSet.has(u.id));
    };

    switch (cmd.type) {
      case 'move': {
        if (!Number.isFinite(cmd.x) || !Number.isFinite(cmd.y)) return;
        const owned = getOwnedUnits(cmd.unitIds);
        if (owned.length === 0) return;
        if (owned.every((u) => this.isButterflyDazeLocked(u))) {
          this.pushAlert(slot, 'Butterfly cannot move while releasing daze powder!');
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        this.issueMove(owned, cmd.x, cmd.y);
        this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
        this.spawnOrderMarkerForSlot(slot, cmd.x, cmd.y, '#22c55e');
        break;
      }

      case 'attackMove': {
        if (!Number.isFinite(cmd.x) || !Number.isFinite(cmd.y)) return;
        const owned = getOwnedUnits(cmd.unitIds);
        if (owned.length === 0) return;
        if (owned.every((u) => this.isButterflyDazeLocked(u))) {
          this.pushAlert(slot, 'Butterfly cannot move while releasing daze powder!');
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        this.issueAttackMove(owned, cmd.x, cmd.y);
        this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'attack', race: p.race });
        this.spawnOrderMarkerForSlot(slot, cmd.x, cmd.y, '#ef4444');
        break;
      }

      case 'attackTarget': {
        const owned = getOwnedUnits(cmd.unitIds);
        if (owned.length === 0) return;
        const canTargetEntityOwner = (owner: PlayerSlot) => owner === slot || !this.areAllies(slot, owner);
        const eu = this.units.find(
          (u) =>
            u.id === cmd.targetId &&
            u.hp > 0 &&
            u.transportId == null &&
            canTargetEntityOwner(u.owner) &&
            !u.isBurrowed &&
            (u.owner === slot || u.cloakTimer <= 0)
        );
        const eb = !eu
          ? this.buildings.find((b) => b.id === cmd.targetId && b.hp > 0 && canTargetEntityOwner(b.owner))
          : null;
        const obs = !eu && !eb
          ? (this.map.obstacles ?? []).find((o) => o.id === cmd.targetId && o.hp > 0)
          : null;
        const target = eu ?? eb ?? obs;
        if (!target) return;
        const targetIsAir = Boolean(eu && this.isUnitAirborne(eu));
        const nonSieged = owned.filter((u) => !this.isTortoiseSiegeLocked(u) && !this.isMoleBurrowingLocked(u));
        const nonCloaked = nonSieged.filter(
          (u) => u.id !== target.id && u.cloakTimer <= 0 && UNIT_DEFS[u.defId].attackDamage > 0
        );
        if (nonSieged.length === 0 && owned.some((u) => this.isTortoiseSiegeLocked(u))) {
          this.pushAlert(slot, 'Cannot attack while in Shell Siege (press R to emerge)');
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        if (nonSieged.length === 0 && owned.some((u) => this.isMoleBurrowingLocked(u))) {
          this.pushAlert(slot, 'Mole is burrowing underground (press B to cancel)');
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        if (nonCloaked.length === 0 && nonSieged.some((u) => u.id !== target.id && u.cloakTimer > 0)) {
          this.pushAlert(slot, 'Cannot attack while invisible (press C to reappear)');
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        const validAttackers = targetIsAir
          ? nonCloaked.filter((u) => canUnitDefHitAir(UNIT_DEFS[u.defId]))
          : nonCloaked;
        if (targetIsAir && validAttackers.length === 0) {
          this.pushAlert(slot, 'Only projectile or flying units can attack air units');
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        let assigned = 0;
        const targetIsWorker = Boolean(eu && !this.areAllies(slot, eu.owner) && UNIT_DEFS[eu.defId]?.isWorker);
        for (const u of validAttackers) {
          this.cancelPendingBuilds(u);
          u.order = 'attackTarget';
          u.attackFocused = Boolean(cmd.focused || (!obs && (eu ?? eb)?.owner === slot));
          u.onlyAttackWorkers = targetIsWorker;
          u.targetEntityId = target.id;
          u.path = [];
          assigned++;
        }
        if (assigned > 0) {
          this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'attack', race: p.race });
          this.spawnOrderMarkerForSlot(slot, target.x, target.y, '#ef4444');
        }
        break;
      }

      case 'patrol': {
        if (!Number.isFinite(cmd.x) || !Number.isFinite(cmd.y)) return;
        const owned = getOwnedUnits(cmd.unitIds);
        if (owned.length === 0) return;
        if (owned.every((u) => this.isButterflyDazeLocked(u))) {
          this.pushAlert(slot, 'Butterfly cannot move while releasing daze powder!');
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        const cols = Math.ceil(Math.sqrt(owned.length));
        let assigned = 0;
        owned.forEach((u, idx) => {
          if (u.isBurrowed || this.isMoleBurrowingLocked(u) || this.isTortoiseSiegeLocked(u) || this.isButterflyDazeLocked(u)) return;
          this.cancelPendingBuilds(u);
          u.onlyAttackWorkers = false;
          const ox = ((idx % cols) - (cols - 1) / 2) * 26;
          const oy = (Math.floor(idx / cols) - (cols - 1) / 2) * 26;
          const destX = Math.max(TILE_SIZE * 2, Math.min(this.worldSize - TILE_SIZE * 2, cmd.x + ox));
          const destY = Math.max(TILE_SIZE * 2, Math.min(this.worldSize - TILE_SIZE * 2, cmd.y + oy));
          u.order = 'patrol';
          u.patrolStartX = u.x;
          u.patrolStartY = u.y;
          u.patrolEndX = destX;
          u.patrolEndY = destY;
          u.patrolToEnd = true;
          u.targetX = destX;
          u.targetY = destY;
          u.targetEntityId = null;
          u.targetResourceId = null;
          u.assignedHqId = null;
          u.path = [];
          u.stuckTimer = 0;
          u.stuckGoalX = undefined;
          u.stuckGoalY = undefined;
          assigned++;
        });
        if (assigned > 0) {
          this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
          this.spawnOrderMarkerForSlot(slot, cmd.x, cmd.y, '#38bdf8');
        }
        break;
      }

      case 'harvest': {
        const selectedWorkers = getOwnedUnits(cmd.unitIds).filter(
          (u) => UNIT_DEFS[u.defId]?.isWorker || UNIT_DEFS[u.defId]?.isRepairer
        );
        const owned = selectedWorkers.filter((u) => !UNIT_DEFS[u.defId]?.cannotGather);
        if (owned.length === 0) {
          if (selectedWorkers.some((u) => UNIT_DEFS[u.defId]?.cannotGather)) {
            this.pushAlert(slot, 'Beavers are pure builders and cannot collect berries!');
            this.pushSoundForSlot(slot, { kind: 'error' });
          }
          return;
        }
        const res = this.map.resources.find((r) => r.id === cmd.resourceId && r.amount > 0);
        if (!res) return;
        const sortedWorkers = [...owned].sort((a, b) => {
          const aSame = (a.order === 'harvest' || a.order === 'returnCargo') && a.targetResourceId === res.id ? 0 : 1;
          const bSame = (b.order === 'harvest' || b.order === 'returnCargo') && b.targetResourceId === res.id ? 0 : 1;
          if (aSame !== bSame) return aSame - bSame;
          return Math.hypot(a.x - res.x, a.y - res.y) - Math.hypot(b.x - res.x, b.y - res.y);
        });
        let anyAssigned = false;
        let hitHqFull = false;
        let hitBushFull = false;
        let markerRes: ResourceNode | null = null;
        for (const w of sortedWorkers) {
          const status = this.tryAssignHarvest(w, res);
          if (status === 'ok') {
            anyAssigned = true;
            if (!markerRes) {
              markerRes = this.map.resources.find((r) => r.id === w.targetResourceId) ?? res;
            }
          } else if (status === 'hq_full') {
            hitHqFull = true;
          } else {
            hitBushFull = true;
          }
        }
        if (anyAssigned) {
          this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'harvest', race: p.race });
          const mr = markerRes ?? res;
          this.spawnOrderMarkerForSlot(slot, mr.x, mr.y, '#f43f5e');
          if (hitHqFull) {
            this.pushAlert(slot, `HQ full (${HQ_MAX_WORKERS}/${HQ_MAX_WORKERS}) — build another HQ for remaining workers!`);
          }
        } else if (hitHqFull) {
          this.pushAlert(slot, `HQ worker limit reached (${HQ_MAX_WORKERS}/${HQ_MAX_WORKERS}) — build another HQ!`);
          this.pushSoundForSlot(slot, { kind: 'error' });
        } else if (hitBushFull) {
          const capMsg = res.maxWorkers ?? BERRY_MAX_WORKERS;
          this.pushAlert(slot, `All berry bushes are full (max ${capMsg} workers per bush)!`);
          this.pushSoundForSlot(slot, { kind: 'error' });
        }
        break;
      }

      case 'gatherNearest': {
        const selectedWorkers = getOwnedUnits(cmd.unitIds).filter((u) => UNIT_DEFS[u.defId]?.isWorker);
        const owned = selectedWorkers.filter((u) => !UNIT_DEFS[u.defId]?.cannotGather);
        if (owned.length === 0) {
          if (selectedWorkers.some((u) => UNIT_DEFS[u.defId]?.cannotGather)) {
            this.pushAlert(slot, 'Beavers are pure builders and cannot collect berries!');
            this.pushSoundForSlot(slot, { kind: 'error' });
          }
          return;
        }
        let firstBerry: ResourceNode | null = null;
        let hitHqFull = false;
        let hitBushFull = false;
        for (const w of owned) {
          const hq = this.findBestOpenHq(slot, w.x, w.y, w.id);
          if (!hq) {
            hitHqFull = true;
            continue;
          }
          const berry = this.findBestOpenBerry(w.x, w.y, hq, w.id);
          if (!berry) {
            hitBushFull = true;
            continue;
          }
          if (this.tryAssignHarvest(w, berry, hq.id) === 'ok' && !firstBerry) {
            firstBerry = berry;
          }
        }
        if (firstBerry) {
          this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'harvest', race: p.race });
          this.spawnOrderMarkerForSlot(slot, firstBerry.x, firstBerry.y, '#f43f5e');
          if (hitHqFull) {
            this.pushAlert(slot, `HQ full (${HQ_MAX_WORKERS}/${HQ_MAX_WORKERS}) — build another HQ for remaining workers!`);
          }
        } else if (hitHqFull) {
          this.pushAlert(slot, `HQ worker limit reached (${HQ_MAX_WORKERS}/${HQ_MAX_WORKERS}) — build another HQ!`);
          this.pushSoundForSlot(slot, { kind: 'error' });
        } else if (hitBushFull) {
          this.pushAlert(slot, 'All nearby berry bushes are full!');
          this.pushSoundForSlot(slot, { kind: 'error' });
        }
        break;
      }

      case 'stop': {
        const owned = getOwnedUnits(cmd.unitIds).filter((u) => !this.isButterflyDazeLocked(u));
        if (owned.length === 0) return;
        const allStopped = owned.every((u) => u.order === 'stopped');
        for (const u of owned) {
          this.cancelPendingBuilds(u);
          u.onlyAttackWorkers = false;
          u.order = allStopped ? 'idle' : 'stopped';
          u.isWorking = false;
          if (UNIT_DEFS[u.defId]?.isCharge) u.isCharging = false;
          u.vx = 0;
          u.vy = 0;
          u.path = [];
          u.targetEntityId = null;
          u.targetResourceId = null;
        }
        this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
        break;
      }

      case 'hold': {
        const owned = getOwnedUnits(cmd.unitIds).filter((u) => !this.isButterflyDazeLocked(u));
        if (owned.length === 0) return;
        for (const u of owned) {
          this.cancelPendingBuilds(u);
          u.onlyAttackWorkers = false;
          u.order = 'hold';
          u.path = [];
          u.targetEntityId = null;
          u.targetResourceId = null;
        }
        this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
        break;
      }

      case 'interactBuilding': {
        const owned = getOwnedUnits(cmd.unitIds).filter(
          (u) => UNIT_DEFS[u.defId]?.isWorker || UNIT_DEFS[u.defId]?.isRepairer
        );
        if (owned.length === 0) return;
        const b = this.buildings.find((x) => x.id === cmd.buildingId && x.owner === slot);
        if (!b) return;
        if (!b.isComplete) {
          const bdef = BUILDING_DEFS[b.defId];
          const builders = owned.filter(
            (w) => !UNIT_DEFS[w.defId]?.cannotBuild && (!bdef?.requiresBeaver || w.defId === 'm_beaver')
          );
          if (builders.length === 0) {
            if (bdef?.requiresBeaver) {
              this.pushAlert(slot, 'Only Beavers can build that!');
              this.pushSoundForSlot(slot, { kind: 'error' });
            } else if (owned.some((w) => UNIT_DEFS[w.defId]?.cannotBuild)) {
              this.pushAlert(slot, 'Field Mice cannot build — send a Beaver!');
              this.pushSoundForSlot(slot, { kind: 'error' });
            }
            return;
          }
          for (const w of builders) this.assignBuild(w, b);
          this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'harvest', race: p.race });
        } else if (BUILDING_DEFS[b.defId].isHq) {
          const carriers = owned.filter((w) => w.carryingAmount > 0 && !UNIT_DEFS[w.defId]?.cannotGather);
          if (carriers.length > 0) {
            let anyAssigned = false;
            let hitHqCap = false;
            for (const w of carriers) {
              if (this.getHqWorkerCount(b.id, w.id) >= HQ_MAX_WORKERS) {
                hitHqCap = true;
                continue;
              }
              this.cancelPendingBuilds(w);
              w.order = 'returnCargo';
              w.targetEntityId = b.id;
              w.assignedHqId = b.id;
              w.path = [];
              anyAssigned = true;
            }
            if (anyAssigned) this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'harvest', race: p.race });
            if (hitHqCap) {
              this.pushAlert(slot, `HQ worker limit reached (${HQ_MAX_WORKERS}/${HQ_MAX_WORKERS}) — build another HQ!`);
              if (!anyAssigned) this.pushSoundForSlot(slot, { kind: 'error' });
            }
          } else if (b.hp < b.maxHp && (this.isSandbox || p.race === 'mammals')) {
            const repairers = owned.filter((w) => UNIT_DEFS[w.defId]?.isRepairer);
            if (repairers.length > 0) {
              for (const w of repairers) {
                this.cancelPendingBuilds(w);
                w.order = 'repair';
                w.targetEntityId = b.id;
                w.path = [];
              }
              this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'harvest', race: p.race });
            }
          }
        } else if (BUILDING_DEFS[b.defId].isMonument && b.defId !== 'm_iceberg' && !b.excavateComplete) {
          const excavators = owned.filter((w) => !UNIT_DEFS[w.defId]?.cannotGather);
          for (const w of excavators) {
            this.cancelPendingBuilds(w);
            w.order = 'excavate';
            w.targetEntityId = b.id;
            w.path = [];
          }
          if (excavators.length > 0) {
            this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'harvest', race: p.race });
          }
        } else if (b.isComplete && b.hp < b.maxHp && (this.isSandbox || p.race === 'mammals')) {
          const repairers = owned.filter((w) => UNIT_DEFS[w.defId]?.isRepairer);
          if (repairers.length > 0) {
            for (const w of repairers) {
              this.cancelPendingBuilds(w);
              w.order = 'repair';
              w.targetEntityId = b.id;
              w.path = [];
            }
            this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'harvest', race: p.race });
          }
        }
        break;
      }

      case 'joinQueuedBuild': {
        const bdef = BUILDING_DEFS[cmd.defId];
        if (!bdef) return;
        const selectedWorkers = getOwnedUnits(cmd.unitIds).filter((u) => UNIT_DEFS[u.defId]?.isWorker);
        const workers = selectedWorkers.filter(
          (u) => !UNIT_DEFS[u.defId]?.cannotBuild && (!bdef.requiresBeaver || u.defId === 'm_beaver')
        );
        if (workers.length === 0) {
          if (bdef.requiresBeaver) {
            this.pushAlert(slot, 'Only Beavers can build that!');
            this.pushSoundForSlot(slot, { kind: 'error' });
          } else if (selectedWorkers.some((u) => UNIT_DEFS[u.defId]?.cannotBuild)) {
            this.pushAlert(slot, 'Field Mice cannot build — send a Beaver!');
            this.pushSoundForSlot(slot, { kind: 'error' });
          }
          return;
        }
        const existingB = this.buildings.find(
          (b) => b.owner === slot && b.defId === cmd.defId && b.tx === cmd.tx && b.ty === cmd.ty
        );
        if (existingB) {
          if (!existingB.isComplete) {
            for (const w of workers) this.assignBuild(w, existingB);
            this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'harvest', race: p.race });
          }
          return;
        }
        let matchingOri: 'h' | 'v' | undefined;
        let isActivePending = false;
        let siteExists = false;
        for (const u of this.units) {
          if (u.owner !== slot || u.hp <= 0) continue;
          if (
            u.pendingBuildSite?.defId === cmd.defId &&
            u.pendingBuildSite.tx === cmd.tx &&
            u.pendingBuildSite.ty === cmd.ty
          ) {
            matchingOri = u.pendingBuildSite.orientation;
            isActivePending = true;
            siteExists = true;
          }
          const qMatch = u.buildQueue.find((q) => q.defId === cmd.defId && q.tx === cmd.tx && q.ty === cmd.ty);
          if (qMatch) {
            if (!matchingOri) matchingOri = qMatch.orientation;
            siteExists = true;
          }
        }
        if (!siteExists) return;
        let preservedCost = 0;
        for (const w of workers) {
          if (
            w.order === 'build' &&
            w.pendingBuildSite &&
            w.pendingBuildSite.defId === cmd.defId &&
            w.pendingBuildSite.tx === cmd.tx &&
            w.pendingBuildSite.ty === cmd.ty
          ) {
            preservedCost += w.pendingBuildSite.cost ?? 0;
            w.pendingBuildSite.cost = 0;
          }
          for (const q of w.buildQueue) {
            if (q.defId === cmd.defId && q.tx === cmd.tx && q.ty === cmd.ty && (q.cost ?? 0) > 0) {
              preservedCost += q.cost ?? 0;
              q.cost = 0;
            }
          }
          this.cancelPendingBuilds(w);
        }
        if (!isActivePending) {
          for (const other of this.units) {
            if (other.owner !== slot || other.hp <= 0 || other.buildQueue.length === 0) continue;
            other.buildQueue = other.buildQueue.filter((q) => {
              const match = q.defId === cmd.defId && q.tx === cmd.tx && q.ty === cmd.ty;
              if (match) {
                preservedCost += q.cost ?? 0;
                return false;
              }
              return true;
            });
          }
        }
        workers.forEach((w, idx) => {
          w.order = 'build';
          w.targetEntityId = null;
          w.targetResourceId = null;
          w.pendingBuildSite = {
            defId: cmd.defId,
            tx: cmd.tx,
            ty: cmd.ty,
            cost: idx === 0 ? preservedCost : 0,
            orientation: matchingOri,
          };
          w.path = [];
        });
        this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'harvest', race: p.race });
        this.spawnOrderMarkerForSlot(
          slot,
          (cmd.tx + bdef.tileWidth / 2) * TILE_SIZE,
          (cmd.ty + bdef.tileHeight / 2) * TILE_SIZE,
          '#facc15'
        );
        break;
      }

      case 'placeBuilding': {
        const def = BUILDING_DEFS[cmd.defId];
        if (!def || (!this.isSandbox && def.race !== p.race)) return;
        if (!Number.isInteger(cmd.tx) || !Number.isInteger(cmd.ty)) return;
        const allWorkers = getOwnedUnits(cmd.workerIds).filter((u) => UNIT_DEFS[u.defId]?.isWorker);
        const buildCapable = allWorkers.filter((u) => !UNIT_DEFS[u.defId]?.cannotBuild);
        const workers = def.requiresBeaver ? buildCapable.filter((u) => u.defId === 'm_beaver') : buildCapable;

        if (workers.length === 0) {
          if (def.requiresBeaver) {
            this.pushAlert(slot, 'Only Beavers can build that!');
          } else if (allWorkers.some((u) => UNIT_DEFS[u.defId]?.cannotBuild)) {
            this.pushAlert(slot, 'Field Mice cannot build — select a Beaver!');
          } else {
            this.pushAlert(slot, 'Select a builder to build');
          }
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }

        const effectiveCost = this.getEffectiveBuildingCost(slot, def.id, cmd.tx, cmd.ty);
        if (p.minerals < effectiveCost) {
          this.pushAlert(slot, 'Not enough berries');
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }

        if (def.isMonument && def.spawnsUnitId && this.units.some((u) => u.owner === slot && u.hp > 0 && u.defId === def.spawnsUnitId)) {
          this.pushAlert(slot, `Only 1 ${UNIT_DEFS[def.spawnsUnitId]?.name ?? 'final beast'} allowed at a time!`);
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }

        const shouldQueue = Boolean(cmd.queue || workers.every((w) => w.order === 'build'));
        const ok = this.assignPendingBuildGroup(slot, workers, def.id, cmd.tx, cmd.ty, shouldQueue, cmd.orientation);
        if (ok) {
          this.pushSoundForSlot(slot, { kind: 'buildPlace' });
          this.spawnOrderMarkerForSlot(
            slot,
            (cmd.tx + def.tileWidth / 2) * TILE_SIZE,
            (cmd.ty + def.tileHeight / 2) * TILE_SIZE,
            '#facc15'
          );
        } else {
          this.pushAlert(slot, shouldQueue ? 'Cannot queue building there' : 'Cannot build there');
          this.pushSoundForSlot(slot, { kind: 'error' });
        }
        break;
      }

      case 'deconstructBuilding': {
        if (!this.isSandbox && p.race !== 'mammals') return;
        const ownedSelected = getOwnedUnits(cmd.unitIds);
        const beavers = ownedSelected.filter((u) => u.defId === 'm_beaver');
        if (beavers.length === 0) {
          this.pushAlert(slot, 'Select a Beaver to take apart buildings');
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        const b = this.buildings.find((x) => x.id === cmd.buildingId && x.owner === slot);
        if (!b) {
          this.pushAlert(slot, 'Click one of your buildings to take apart');
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        const bdef = BUILDING_DEFS[b.defId];
        if (
          !this.isSandbox &&
          bdef?.isHq &&
          this.buildings.filter((x) => x.owner === slot && BUILDING_DEFS[x.defId]?.isHq).length <= 1
        ) {
          this.pushAlert(slot, 'Cannot take apart your last HQ!');
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        for (const beaver of beavers) {
          this.cancelPendingBuilds(beaver);
          beaver.order = 'deconstruct';
          beaver.targetEntityId = b.id;
          beaver.targetResourceId = null;
          beaver.path = [];
        }
        this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'harvest', race: p.race });
        this.spawnOrderMarkerForSlot(slot, b.x, b.y, '#fbbf24');
        break;
      }

      case 'tunnelTeleport': {
        if (!this.isSandbox && p.race !== 'insects') return;
        const destTunnel = this.buildings.find(
          (b) =>
            b.id === cmd.destBuildingId &&
            b.owner === slot &&
            b.isComplete &&
            BUILDING_DEFS[b.defId].isTunnelMound
        );
        if (!destTunnel) return;
        const originTunnel = cmd.originBuildingId
          ? this.buildings.find(
              (b) =>
                b.id === cmd.originBuildingId &&
                b.owner === slot &&
                b.isComplete &&
                BUILDING_DEFS[b.defId].isTunnelMound
            )
          : null;
        const selSet = new Set(cmd.selectedUnitIds ?? []);
        const warpUnits = this.units.filter(
          (u) =>
            u.owner === slot &&
            u.hp > 0 &&
            !UNIT_DEFS[u.defId].isFlyer &&
            (selSet.size > 0
              ? selSet.has(u.id)
              : originTunnel
              ? Math.hypot(u.x - originTunnel.x, u.y - originTunnel.y) <= 180
              : false)
        );
        if (warpUnits.length === 0) return;
        warpUnits.forEach((u) => {
          const udef = UNIT_DEFS[u.defId];
          const pt = this.findFreeSpawnAroundBuilding(
            destTunnel,
            Math.PI * 0.5,
            udef.size,
            false,
            Boolean(udef.isSwimmer)
          );
          u.x = pt.x;
          u.y = pt.y;
          u.vx = 0;
          u.vy = 0;
          u.order = 'idle';
          u.targetX = pt.x;
          u.targetY = pt.y;
          u.targetEntityId = null;
          u.tunnelDestId = null;
          u.targetResourceId = null;
          u.path = [];
          u.pathTimer = 0;
        });
        if (originTunnel) {
          this.spawnOrderMarkerForSlot(slot, originTunnel.x, originTunnel.y, '#d97706');
        }
        this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: 'insects' });
        this.spawnOrderMarkerForSlot(slot, destTunnel.x, destTunnel.y, '#facc15');
        break;
      }

      case 'emergeTunnel': {
        if (!this.isSandbox && p.race !== 'insects') return;
        if (!Number.isInteger(cmd.tx) || !Number.isInteger(cmd.ty)) return;
        const res = this.tryEmergeTunnel(slot, cmd.originBuildingId, cmd.tx, cmd.ty);
        if (!res.ok) {
          this.pushAlert(slot, res.reason ?? 'Cannot emerge exit Tunnel Mound there');
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        this.pushSoundForSlot(slot, { kind: 'buildPlace' });
        const bdef = BUILDING_DEFS['i_tunnel'];
        this.spawnOrderMarkerForSlot(
          slot,
          (cmd.tx + bdef.tileWidth / 2) * TILE_SIZE,
          (cmd.ty + bdef.tileHeight / 2) * TILE_SIZE,
          '#facc15'
        );
        break;
      }

      case 'enterTunnel': {
        if (!this.isSandbox && p.race !== 'insects') return;
        const originTunnel = this.buildings.find(
          (b) =>
            b.id === cmd.originBuildingId &&
            b.owner === slot &&
            b.isComplete &&
            BUILDING_DEFS[b.defId].isTunnelMound
        );
        const destTunnel = this.buildings.find(
          (b) =>
            b.id === cmd.destBuildingId &&
            b.owner === slot &&
            b.isComplete &&
            BUILDING_DEFS[b.defId].isTunnelMound &&
            b.id !== cmd.originBuildingId
        );
        if (!originTunnel || !destTunnel) return;
        const groundOwned = getOwnedUnits(cmd.unitIds).filter(
          (u) => !UNIT_DEFS[u.defId].isFlyer && !this.isTortoiseSiegeLocked(u)
        );
        if (groundOwned.length === 0) return;
        for (const u of groundOwned) {
          this.cancelPendingBuilds(u);
          u.order = 'enterTunnel';
          u.targetEntityId = originTunnel.id;
          u.tunnelDestId = destTunnel.id;
          u.targetResourceId = null;
          u.targetX = originTunnel.x;
          u.targetY = originTunnel.y;
          u.path = [];
          u.pathTimer = 0;
        }
        this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
        this.spawnOrderMarkerForSlot(slot, originTunnel.x, originTunnel.y, '#facc15');
        break;
      }

      case 'boardElephant': {
        const elephant = this.units.find(
          (x) => x.id === cmd.elephantId && x.owner === slot && x.hp > 0 && x.defId === 'm_elephant' && !x.transportId
        );
        if (!elephant) return;
        const owned = getOwnedUnits(cmd.unitIds).filter((u) => u.id !== elephant.id);
        if (owned.length === 0) return;
        const cap = this.getElephantCapacity(elephant);
        const usedSupply = this.getElephantUsedSupply(elephant);
        if (usedSupply >= cap) {
          this.pushAlert(slot, `Elephant platform is full (${usedSupply}/${cap} supply)!`);
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        const eligible = owned.filter(
          (u) =>
            !u.isBurrowed &&
            !this.isMoleBurrowingLocked(u) &&
            !this.isTortoiseSiegeLocked(u) &&
            !(u.flightTimer && u.flightTimer > 0) &&
            canUnitBoardElephant(UNIT_DEFS[u.defId])
        );
        if (eligible.length === 0) {
          this.pushAlert(slot, 'War Rhinos, Vampire Bats & giant units cannot board War Elephants!');
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        const fitting = eligible.filter(
          (u) => this.getUnitBoardingSupplyCost(UNIT_DEFS[u.defId]) <= cap - usedSupply
        );
        if (fitting.length === 0) {
          this.pushAlert(slot, `Not enough Elephant platform space (${usedSupply}/${cap} supply)!`);
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        for (const u of fitting) {
          this.cancelPendingBuilds(u);
          u.order = 'boardElephant';
          u.targetEntityId = elephant.id;
          u.targetResourceId = null;
          u.targetX = elephant.x;
          u.targetY = elephant.y;
          u.path = [];
          u.pathTimer = 0;
        }
        this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
        this.spawnOrderMarkerForSlot(slot, elephant.x, elephant.y, '#facc15');
        break;
      }

      case 'unloadElephant': {
        const elephants = this.units.filter(
          (x) =>
            cmd.elephantIds.includes(x.id) &&
            x.owner === slot &&
            x.hp > 0 &&
            x.defId === 'm_elephant' &&
            x.cargoUnitIds.length > 0
        );
        if (elephants.length === 0) return;
        let totalUnloaded = 0;
        for (const el of elephants) {
          totalUnloaded += this.unloadElephantCargo(el, cmd.unitIds, true);
        }
        if (totalUnloaded > 0) {
          this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
        }
        break;
      }

      case 'boardSightPost': {
        const sp = this.buildings.find(
          (b) =>
            b.id === cmd.buildingId &&
            b.owner === slot &&
            b.hp > 0 &&
            b.defId === 'm_sightpost' &&
            b.isComplete
        );
        if (!sp) return;
        if (sp.garrisonUnitId != null) {
          const aliveGarrison = this.units.some((u) => u.id === sp.garrisonUnitId && u.hp > 0);
          if (aliveGarrison) {
            this.pushAlert(slot, 'Sight Post already holds 1 unit (1/1)!');
            this.pushSoundForSlot(slot, { kind: 'error' });
            return;
          }
          sp.garrisonUnitId = null;
        }
        const owned = getOwnedUnits(cmd.unitIds);
        if (owned.length === 0) return;
        const garrisonable = owned.filter(
          (u) => (u.defId === 'm_monkey' || u.defId === 'm_porcupine') && !u.isBurrowed && !this.isMoleBurrowingLocked(u)
        );
        if (garrisonable.length === 0) {
          this.pushAlert(slot, 'Only a Rock Monkey or Porcupine can garrison a Sight Post!');
          this.pushSoundForSlot(slot, { kind: 'error' });
          return;
        }
        garrisonable.sort((a, b) => Math.hypot(a.x - sp.x, a.y - sp.y) - Math.hypot(b.x - sp.x, b.y - sp.y));
        const chosen = garrisonable[0];
        this.cancelPendingBuilds(chosen);
        chosen.order = 'boardSightPost';
        chosen.targetEntityId = sp.id;
        chosen.targetResourceId = null;
        chosen.targetX = sp.x;
        chosen.targetY = sp.y;
        chosen.path = [];
        chosen.pathTimer = 0;
        this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
        this.spawnOrderMarkerForSlot(slot, sp.x, sp.y, '#facc15');
        break;
      }

      case 'unloadSightPost': {
        const sp = this.buildings.find(
          (b) => b.id === cmd.buildingId && b.owner === slot && b.hp > 0 && b.defId === 'm_sightpost'
        );
        if (!sp || sp.garrisonUnitId == null) return;
        const unloaded = this.unloadSightPostBuilding(sp);
        if (unloaded > 0) {
          this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
        }
        break;
      }

      case 'focusBuildingTarget': {
        const idSet = new Set(cmd.buildingIds);
        const posts = this.buildings.filter(
          (b) => b.owner === slot && b.hp > 0 && b.isComplete && b.defId === 'm_sightpost' && idSet.has(b.id)
        );
        if (posts.length === 0) return;
        if (cmd.targetId == null) {
          for (const sp of posts) {
            sp.focusTargetId = null;
          }
          this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
          break;
        }
        const eu = this.units.find(
          (u) =>
            u.id === cmd.targetId &&
            !this.areAllies(slot, u.owner) &&
            u.hp > 0 &&
            u.transportId == null &&
            !u.isBurrowed &&
            u.cloakTimer <= 0
        );
        const eb = !eu ? this.buildings.find((b) => b.id === cmd.targetId && !this.areAllies(slot, b.owner) && b.hp > 0) : null;
        const tgt = eu ?? eb;
        if (!tgt) return;
        for (const sp of posts) {
          sp.focusTargetId = tgt.id;
        }
        this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'attack', race: p.race });
        this.spawnOrderMarkerForSlot(slot, tgt.x, tgt.y, '#ef4444');
        break;
      }

      case 'surrender': {
        if (this.isSandbox || this.matchEnded) return;
        p.alive = false;
        p.surrendered = true;
        this.pushAlert(slot, 'You surrendered!');
        this.pushSoundForSlot(slot, { kind: 'victory', won: false });
        for (const other of this.players) {
          if (other.id !== slot && other.alive && this.humanSlots.has(other.id)) {
            this.pushAlert(other.id, `Player ${slot + 1} has surrendered!`);
          }
        }
        this.checkWinLoss();
        break;
      }

      case 'trainUnit': {
        const b = this.buildings.find((x) => x.id === cmd.buildingId && x.owner === slot && x.isComplete);
        if (!b) return;
        const def = BUILDING_DEFS[b.defId];
        if (!(def.trains ?? []).includes(cmd.unitDefId)) return;
        if (!this.tryQueueUnit(slot, b, cmd.unitDefId, true)) {
          this.pushSoundForSlot(slot, { kind: 'error' });
        }
        break;
      }

      case 'researchUpgrade': {
        const b = this.buildings.find((x) => x.id === cmd.buildingId && x.owner === slot && x.isComplete);
        if (!b) return;
        const def = BUILDING_DEFS[b.defId];
        if (!(def.upgrades ?? []).includes(cmd.upgradeId)) return;
        if (!this.tryQueueUpgrade(slot, b, cmd.upgradeId, true)) {
          this.pushSoundForSlot(slot, { kind: 'error' });
        }
        break;
      }

      case 'cancelQueue': {
        const b = this.buildings.find((x) => x.id === cmd.buildingId && x.owner === slot);
        if (!b || !Number.isInteger(cmd.index)) return;
        if (cmd.queueKind === 'upgrade') {
          if (cmd.index < 0 || cmd.index >= b.upgradeQueue.length) return;
          const item = b.upgradeQueue.splice(cmd.index, 1)[0];
          p.minerals += UPGRADE_DEFS[item.defId].mineralCost;
        } else {
          if (cmd.index < 0 || cmd.index >= b.queue.length) return;
          const item = b.queue.splice(cmd.index, 1)[0];
          if (item.kind === 'unit') {
            p.minerals += UNIT_DEFS[item.defId].mineralCost;
          } else {
            p.minerals += UPGRADE_DEFS[item.defId].mineralCost;
          }
          this.recomputeSupply(slot);
        }
        break;
      }

      case 'cancelBuilding': {
        const b = this.buildings.find((x) => x.id === cmd.buildingId && x.owner === slot && !x.isComplete);
        if (!b) return;
        const def = BUILDING_DEFS[b.defId];
        for (let dy = 0; dy < def.tileHeight; dy++) {
          for (let dx = 0; dx < def.tileWidth; dx++) {
            const idx = (b.ty + dy) * this.mapTiles + (b.tx + dx);
            const tile = this.map.tiles[idx];
            this.map.blocked[idx] = tile === 2 || tile === 3 ? 1 : 0;
            this.map.buildingBlocked[idx] = tile === 2 ? 1 : 0;
            this.map.gateOwners[idx] = -1;
          }
        }
        this.buildings = this.buildings.filter((x) => x.id !== b.id);
        this.syncBuildingGrid();
        if (def.isGate || def.isWall) {
          recomputeGateMasks(this.map, this.buildings, this.mapTiles);
        }
        for (const w of this.units) {
          if (w.owner !== slot || w.hp <= 0) continue;
          if (w.order === 'build' && w.targetEntityId === b.id) {
            w.isWorking = false;
            w.targetEntityId = null;
            if (w.buildQueue.length > 0) {
              const next = w.buildQueue.shift()!;
              w.pendingBuildSite = {
                defId: next.defId,
                tx: next.tx,
                ty: next.ty,
                cost: next.cost ?? 0,
                orientation: next.orientation,
              };
            } else {
              w.order = 'idle';
            }
            w.path = [];
          }
        }
        if (b.selfConstructing && b.linkedTunnelId != null) {
          const origin = this.buildings.find((x) => x.id === b.linkedTunnelId && x.owner === slot);
          if (origin) {
            origin.tunnelPairSpawned = false;
            origin.linkedTunnelId = null;
          }
        }
        const refund = !(this.testMode && slot === 0) && !b.selfConstructing ? def.mineralCost : 0;
        if (refund > 0) {
          p.minerals += refund;
          this.pushFloatingText(
            {
              x: b.x,
              y: b.y - 12,
              text: `+${refund}`,
              color: '#fde047',
              life: 1.0,
              maxLife: 1.0,
            },
            slot
          );
        }
        for (let k = 0; k < 10; k++) {
          this.pushParticleAt(b.x, b.y, {
            x: b.x + (Math.random() - 0.5) * 26,
            y: b.y + (Math.random() - 0.5) * 26,
            vx: (Math.random() - 0.5) * 90,
            vy: -20 - Math.random() * 40,
            size: 3.5,
            color: '#cbd5e1',
            alpha: 0.9,
            life: 0.35,
            maxLife: 0.35,
            kind: 'smoke',
          });
        }
        this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
        this.recomputeSupply(slot);
        this.updateCreep();
        break;
      }

      case 'setRally': {
        if (!Number.isFinite(cmd.x) || !Number.isFinite(cmd.y)) return;
        const b = this.buildings.find((x) => x.id === cmd.buildingId && x.owner === slot);
        if (!b || !BUILDING_DEFS[b.defId].trains) return;
        b.rallyX = Math.max(TILE_SIZE, Math.min(this.worldSize - TILE_SIZE, cmd.x));
        b.rallyY = Math.max(TILE_SIZE, Math.min(this.worldSize - TILE_SIZE, cmd.y));
        this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
        this.spawnOrderMarkerForSlot(slot, b.rallyX, b.rallyY, '#facc15');
        break;
      }

      case 'triggerAbility': {
        const selected = getOwnedUnits(cmd.unitIds).filter((u) => (u.stunTimer ?? 0) <= 0);
        if (selected.length === 0) return;

        if (cmd.abilitySlot === 'morph') {
          if ((p.upgrades['i_metamorphosis'] ?? 0) <= 0) {
            this.pushAlert(slot, 'Research Metamorphosis at Dragonfly Pond first!');
            this.pushSoundForSlot(slot, { kind: 'error' });
            return;
          }
          const cats = selected.filter(
            (u) =>
              u.defId === 'i_caterpillar' &&
              !(u.cocoonTimer && u.cocoonTimer > 0) &&
              (u.disabledTimer ?? 0) <= 0
          );
          if (cats.length === 0) return;
          const morphCost = this.isSandbox ? 0 : 80;
          if (!this.isSandbox && p.minerals < morphCost) {
            this.pushAlert(slot, 'Need 80 berries for Metamorphosis!');
            this.pushSoundForSlot(slot, { kind: 'error' });
            return;
          }
          let morphedCount = 0;
          for (const cat of cats) {
            if (!this.isSandbox && p.minerals < morphCost) break;
            if (!this.isSandbox) p.minerals -= morphCost;
            cat.cocoonTimer = 30;
            cat.cocoonMaxTimer = 30;
            cat.order = 'idle';
            cat.attackFocused = false;
            cat.silkSpinTimer = undefined;
            cat.silkTentTask = undefined;
            cat.nectarTask = undefined;
            cat.targetEntityId = null;
            cat.path = [];
            cat.vx = 0;
            cat.vy = 0;
            cat.isWorking = false;
            morphedCount++;
            this.pushParticleAt(cat.x, cat.y, {
              x: cat.x,
              y: cat.y,
              vx: 0,
              vy: 0,
              size: 24,
              color: '#f8fafc',
              alpha: 0.9,
              life: 0.35,
              maxLife: 0.35,
              kind: 'ring',
            });
            for (let k = 0; k < 8; k++) {
              const ang = (k / 8) * Math.PI * 2;
              this.pushParticleAt(cat.x, cat.y, {
                x: cat.x,
                y: cat.y,
                vx: Math.cos(ang) * 28,
                vy: Math.sin(ang) * 28 - 10,
                size: 2.8,
                color: k % 2 === 0 ? '#f8fafc' : '#fde68a',
                alpha: 0.95,
                life: 0.35,
                maxLife: 0.35,
                kind: 'spark',
              });
            }
          }
          if (morphedCount > 0) {
            this.pushFloatingText({
              x: cats[0].x,
              y: cats[0].y - 16,
              text: 'COCOON (30s)',
              color: '#fef08a',
              life: 1.1,
              maxLife: 1.1,
            });
            this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
          }
          return;
        }

        if (cmd.targetX !== undefined && cmd.targetY !== undefined) {
          if (!Number.isFinite(cmd.targetX) || !Number.isFinite(cmd.targetY)) return;
          const butterflies = selected.filter((u) => u.defId === 'i_butterfly');
          if (butterflies.length > 0 && cmd.abilitySlot !== 2) {
            const activeBfs = butterflies.filter(
              (u) => (u.disabledTimer ?? 0) <= 0 && !this.isButterflyDazeLocked(u)
            );
            if (activeBfs.length === 0) {
              this.pushAlert(
                slot,
                butterflies.some((u) => this.isButterflyDazeLocked(u))
                  ? 'Butterfly cannot use abilities while releasing daze powder!'
                  : 'Abilities disabled!'
              );
              this.pushSoundForSlot(slot, { kind: 'error' });
              return;
            }
            const readyBf = activeBfs
              .filter((u) => u.abilityTimer <= 0)
              .sort(
                (a, b) =>
                  Math.hypot(a.x - cmd.targetX!, a.y - cmd.targetY!) -
                  Math.hypot(b.x - cmd.targetX!, b.y - cmd.targetY!)
              )[0];
            if (!readyBf) {
              this.pushAlert(slot, 'Powder Nectar cooling down');
              return;
            }
            const nectarRange = 240;
            if (Math.hypot(readyBf.x - cmd.targetX, readyBf.y - cmd.targetY) > nectarRange + 18) {
              this.pushAlert(slot, 'Target out of Powder Nectar range!');
              this.pushSoundForSlot(slot, { kind: 'error' });
              return;
            }
            const nectarRadius = 95;
            const dx = cmd.targetX - readyBf.x;
            const dy = cmd.targetY - readyBf.y;
            const len = Math.hypot(dx, dy);
            const ux = len > 4 ? dx / len : Math.cos(readyBf.facing);
            const uy = len > 4 ? dy / len : Math.sin(readyBf.facing);
            const mapMax = this.mapTiles * TILE_SIZE - 24;
            const startX = Math.max(24, Math.min(mapMax, cmd.targetX - ux * (nectarRadius * 0.85)));
            const startY = Math.max(24, Math.min(mapMax, cmd.targetY - uy * (nectarRadius * 0.85)));
            const endX = Math.max(24, Math.min(mapMax, cmd.targetX + ux * (nectarRadius * 0.92)));
            const endY = Math.max(24, Math.min(mapMax, cmd.targetY + uy * (nectarRadius * 0.92)));
            const startInside = Math.hypot(readyBf.x - cmd.targetX, readyBf.y - cmd.targetY) <= nectarRadius * 0.72;
            this.cancelPendingBuilds(readyBf);
            readyBf.order = 'powderNectar';
            readyBf.targetEntityId = null;
            readyBf.targetResourceId = null;
            readyBf.path = [];
            readyBf.facing = Math.atan2(cmd.targetY - readyBf.y, cmd.targetX - readyBf.x);
            readyBf.abilityTimer = UNIT_DEFS['i_butterfly'].abilityCooldown ?? 30;
            readyBf.nectarTask = {
              centerX: cmd.targetX,
              centerY: cmd.targetY,
              startX: startInside ? readyBf.x : startX,
              startY: startInside ? readyBf.y : startY,
              endX,
              endY,
              radius: nectarRadius,
              phase: startInside ? 'sweep' : 'approach',
              sweepProgress: 0,
              buffedUnitIds: [],
            };
            if (startInside) {
              this.beginNectarSweep(readyBf);
            }
            this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
            this.spawnOrderMarkerForSlot(slot, cmd.targetX, cmd.targetY, '#facc15');
            return;
          }

          const skunksInSel = selected.filter((u) => u.defId === 'm_skunk');
          if (skunksInSel.length > 0) {
            const activeSkunks = skunksInSel.filter((u) => (u.disabledTimer ?? 0) <= 0);
            if (activeSkunks.length === 0) {
              this.pushAlert(slot, 'Unit attacks & abilities are disabled!');
              this.pushSoundForSlot(slot, { kind: 'error' });
              return;
            }
            const readySkunks = activeSkunks
              .filter((u) => u.abilityTimer <= 0)
              .sort(
                (a, b) =>
                  Math.hypot(a.x - cmd.targetX!, a.y - cmd.targetY!) -
                  Math.hypot(b.x - cmd.targetX!, b.y - cmd.targetY!)
              );
            const skunk = readySkunks[0];
            if (!skunk) {
              this.pushAlert(slot, 'Stink Spray cooling down');
              return;
            }
            const sprayRange = 205;
            const dist = Math.hypot(skunk.x - cmd.targetX, skunk.y - cmd.targetY);
            if (dist > sprayRange + 18) {
              this.pushAlert(slot, 'Target out of Stink Spray range!');
              this.pushSoundForSlot(slot, { kind: 'error' });
              return;
            }
            const aimAng = Math.atan2(cmd.targetY - skunk.y, cmd.targetX - skunk.x);
            // Skunk turns around (180 degrees away) so its tail faces the target!
            skunk.facing = aimAng + Math.PI;
            skunk.order = 'idle';
            skunk.targetEntityId = null;
            skunk.path = [];
            skunk.vx = 0;
            skunk.vy = 0;
            skunk.sprayAnimTimer = 0.55;
            skunk.attackAnimDuration = 0.42;
            skunk.attackAnimTimer = 0.42;
            skunk.attackTimer = Math.max(skunk.attackTimer, 0.55);
            skunk.abilityTimer = UNIT_DEFS['m_skunk'].abilityCooldown ?? 30;
            skunk.lastCombatAt = this.timeElapsed;

            const startX = skunk.x + Math.cos(aimAng) * 8;
            const startY = skunk.y + Math.sin(aimAng) * 8;
            const hasSlowUpg = (p.upgrades['m_skunk_slow'] ?? 0) > 0;
            this.projectiles.push({
              id: this.nextEntityId++,
              owner: slot,
              attackerEntityId: skunk.id,
              attackerDefId: 'm_skunk',
              style: 'stink',
              x: startX,
              y: startY,
              startX,
              startY,
              targetId: -1,
              targetX: cmd.targetX,
              targetY: cmd.targetY,
              speed: 118,
              damage: 6,
              buildingMult: 0.25,
              poisonDps: 0,
              poisonDuration: 0,
              splashRadius: 66,
              slowOnHit: hasSlowUpg,
              slowFactor: 0.72,
              upgraded: hasSlowUpg,
              progress: 0,
            });
            for (let k = 0; k < 9; k++) {
              const sprAng = aimAng + (Math.random() - 0.5) * 0.85;
              this.pushParticleAt(startX, startY, {
                x: startX + (Math.random() - 0.5) * 8,
                y: startY + (Math.random() - 0.5) * 6,
                vx: Math.cos(sprAng) * (28 + Math.random() * 28),
                vy: Math.sin(sprAng) * (28 + Math.random() * 28) - 10,
                size: 5.5 + Math.random() * 3.5,
                color: k % 3 === 0 ? '#a3e635' : k % 3 === 1 ? '#4ade80' : '#22c55e',
                alpha: 0.85,
                life: 0.45 + Math.random() * 0.15,
                maxLife: 0.6,
                kind: 'smoke',
              });
            }
            this.pushSpatialSound(skunk.x, skunk.y, { kind: 'unitAttack', defId: 'm_skunk', style: 'stink', race: 'mammals' });
            this.spawnOrderMarkerForSlot(slot, cmd.targetX, cmd.targetY, '#84cc16');
            return;
          }

          const readyCatsTent = selected.filter(
            (u) => u.defId === 'i_caterpillar' && !(u.cocoonTimer && u.cocoonTimer > 0)
          );
          if (readyCatsTent.length > 0 && cmd.abilitySlot === 2) {
            const tx = Math.floor(cmd.targetX / TILE_SIZE - 1);
            const ty = Math.floor(cmd.targetY / TILE_SIZE - 1);
            const check = this.canPlaceSilkTentAt(slot, tx, ty);
            if (!check.valid) {
              this.pushAlert(slot, check.reason ?? 'Cannot spin a Silk Tent here!');
              this.pushSoundForSlot(slot, { kind: 'error' });
              return;
            }
            const cx = (tx + 1.5) * TILE_SIZE;
            const cy = (ty + 1.5) * TILE_SIZE;
            const readyCat = readyCatsTent
              .filter((u) => (u.ability2Timer ?? 0) <= 0 && (u.disabledTimer ?? 0) <= 0)
              .sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))[0];
            if (!readyCat) {
              this.pushAlert(slot, 'Silk Tent is still cooling down!');
              this.pushSoundForSlot(slot, { kind: 'error' });
              return;
            }
            this.cancelPendingBuilds(readyCat);
            readyCat.order = 'spinSilkTent';
            readyCat.targetEntityId = null;
            readyCat.targetResourceId = null;
            readyCat.path = [];
            readyCat.silkTentTask = { tx, ty, x: cx, y: cy, spinTimer: 0 };
            this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
            this.spawnOrderMarkerForSlot(slot, cx, cy, '#f8fafc');
            return;
          }

          const readySpiders = selected
            .filter((u) => u.defId === 'i_tarantula' && u.abilityTimer <= 0 && (u.disabledTimer ?? 0) <= 0)
            .sort(
              (a, b) =>
                Math.hypot(a.x - cmd.targetX!, a.y - cmd.targetY!) -
                Math.hypot(b.x - cmd.targetX!, b.y - cmd.targetY!)
            );
          const spider = readySpiders[0];
          if (!spider) {
            this.pushAlert(slot, 'Ability cooling down');
            return;
          }
          const dist = Math.hypot(spider.x - cmd.targetX, spider.y - cmd.targetY);
          if (dist > 240) {
            this.pushAlert(slot, 'Target out of Big Web range!');
            this.pushSoundForSlot(slot, { kind: 'error' });
            return;
          }
          spider.facing = Math.atan2(cmd.targetY - spider.y, cmd.targetX - spider.x);
          spider.attackAnimDuration = 0.28;
          spider.attackAnimTimer = 0.28;
          spider.abilityTimer = UNIT_DEFS['i_tarantula'].abilityCooldown ?? 30;
          this.projectiles.push({
            id: this.nextEntityId++,
            owner: slot,
            attackerEntityId: spider.id,
            attackerDefId: 'i_tarantula',
            style: 'web',
            x: spider.x,
            y: spider.y,
            startX: spider.x,
            startY: spider.y,
            targetId: -1,
            targetX: cmd.targetX,
            targetY: cmd.targetY,
            speed: 340,
            damage: 0,
            buildingMult: 1,
            poisonDps: 0,
            poisonDuration: 0,
            splashRadius: 58,
            slowOnHit: true,
            isBigWeb: true,
            progress: 0,
          });
          this.pushSpatialSound(spider.x, spider.y, { kind: 'unitAttack', defId: 'i_tarantula', style: 'web', race: 'insects' });
          this.spawnOrderMarkerForSlot(slot, cmd.targetX, cmd.targetY, '#f8fafc');
          return;
        }

        if (cmd.targetId !== undefined) {
          // Caterpillar Ability 1: Walk up to a friendly building and spin Silk Shield (does not stack)
          const catsInSel = selected.filter(
            (u) => u.defId === 'i_caterpillar' && !(u.cocoonTimer && u.cocoonTimer > 0)
          );
          if (catsInSel.length > 0 && cmd.abilitySlot !== 2) {
            const targetB = this.buildings.find((b) => b.id === cmd.targetId && this.areAllies(slot, b.owner) && b.hp > 0);
            if (!targetB || BUILDING_DEFS[targetB.defId]?.isSilkTent) {
              this.pushAlert(slot, 'Select a friendly building to shield with silk!');
              this.pushSoundForSlot(slot, { kind: 'error' });
              return;
            }
            if (targetB.silkShielded && targetB.shield > 0) {
              this.pushAlert(slot, 'Building already has Silk Shield!');
              this.pushSoundForSlot(slot, { kind: 'error' });
              return;
            }
            const readyCat = catsInSel
              .filter((u) => u.abilityTimer <= 0 && (u.disabledTimer ?? 0) <= 0)
              .sort(
                (a, b) =>
                  this.closestPointOnBuilding(targetB, a.x, a.y).dist -
                  this.closestPointOnBuilding(targetB, b.x, b.y).dist
              )[0];
            if (!readyCat) {
              this.pushAlert(slot, 'Silk Shield is still cooling down!');
              this.pushSoundForSlot(slot, { kind: 'error' });
              return;
            }
            this.cancelPendingBuilds(readyCat);
            readyCat.order = 'spinSilkShield';
            readyCat.targetEntityId = targetB.id;
            readyCat.targetResourceId = null;
            readyCat.silkSpinTimer = 0;
            readyCat.path = [];
            this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
            this.spawnOrderMarkerForSlot(slot, targetB.x, targetB.y, '#f8fafc');
            return;
          }

          // Butterfly Ability 2: Butterfly Daze (fly to enemy unit, channel powder 1s locked in place, mind-control 8s)
          const bfsInSel = selected.filter((u) => u.defId === 'i_butterfly');
          if (bfsInSel.length > 0 && cmd.abilitySlot === 2) {
            const targetUnit = this.units.find(
              (u) =>
                u.id === cmd.targetId &&
                !this.areAllies(slot, u.owner) &&
                u.hp > 0 &&
                !u.isBurrowed &&
                u.cloakTimer <= 0 &&
                u.transportId == null &&
                !(u.cocoonTimer && u.cocoonTimer > 0)
            );
            if (!targetUnit) {
              this.pushAlert(slot, 'Select a visible enemy unit to daze!');
              this.pushSoundForSlot(slot, { kind: 'error' });
              return;
            }
            if (
              targetUnit.defId === 'r_trex' ||
              targetUnit.defId === 'm_mammoth' ||
              targetUnit.defId === 'i_queen'
            ) {
              this.pushAlert(slot, 'Butterfly Daze cannot affect T-Rex, Colossal Mammoth, or Queen Bee!');
              this.pushSoundForSlot(slot, { kind: 'error' });
              return;
            }
            const readyBf = bfsInSel
              .filter(
                (u) =>
                  (u.ability2Timer ?? 0) <= 0 &&
                  (u.disabledTimer ?? 0) <= 0 &&
                  !this.isButterflyDazeLocked(u)
              )
              .sort(
                (a, b) =>
                  Math.hypot(targetUnit.x - a.x, targetUnit.y - a.y) -
                  Math.hypot(targetUnit.x - b.x, targetUnit.y - b.y)
              )[0];
            if (!readyBf) {
              this.pushAlert(
                slot,
                bfsInSel.some((u) => this.isButterflyDazeLocked(u))
                  ? 'Butterfly is already releasing daze powder!'
                  : 'Butterfly Daze cooling down!'
              );
              this.pushSoundForSlot(slot, { kind: 'error' });
              return;
            }
            this.cancelPendingBuilds(readyBf);
            readyBf.order = 'butterflyDaze';
            readyBf.targetEntityId = targetUnit.id;
            readyBf.targetResourceId = null;
            readyBf.path = [];
            readyBf.vx = 0;
            readyBf.vy = 0;
            readyBf.facing = Math.atan2(targetUnit.y - readyBf.y, targetUnit.x - readyBf.x);
            readyBf.dazeTask = {
              targetUnitId: targetUnit.id,
              phase: 'approach',
              channelTimer: 0,
            };
            readyBf.dazeChannelTimer = 0;
            this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'move', race: p.race });
            this.spawnOrderMarkerForSlot(slot, targetUnit.x, targetUnit.y, '#f472b6');
            return;
          }

          const eu = this.units.find(
            (u) =>
              u.id === cmd.targetId &&
              !this.areAllies(slot, u.owner) &&
              u.hp > 0 &&
              !u.isBurrowed &&
              u.cloakTimer <= 0
          );
          const eb = !eu ? this.buildings.find((b) => b.id === cmd.targetId && !this.areAllies(slot, b.owner)) : null;
          const target = eu ?? eb;
          if (!target) {
            this.pushAlert(slot, 'Select an enemy unit or building');
            this.pushSoundForSlot(slot, { kind: 'error' });
            return;
          }
          const anacondas = selected.filter((u) => u.defId === 'r_anaconda');
          const readyAnacondas = anacondas.filter(
            (u) => u.abilityTimer <= 0 && !(u.leapTimer && u.leapTimer > 0) && (u.disabledTimer ?? 0) <= 0
          );
          if (readyAnacondas.length === 0) {
            this.pushAlert(slot, anacondas.some((u) => (u.disabledTimer ?? 0) > 0) ? 'Abilities disabled!' : 'Ability cooling down');
            return;
          }
          const leapRange = 230;
          const distToTarget = (u: Unit) => {
            if (eu) {
              return Math.max(0, Math.hypot(eu.x - u.x, eu.y - u.y) - UNIT_DEFS[eu.defId].size);
            }
            return this.closestPointOnBuilding(eb!, u.x, u.y).dist;
          };
          const inRange = readyAnacondas
            .filter((u) => distToTarget(u) <= leapRange)
            .sort((a, b) => distToTarget(a) - distToTarget(b));
          const conda = inRange[0];
          if (!conda) {
            this.pushAlert(slot, 'Target out of Leap Strike range!');
            this.pushSoundForSlot(slot, { kind: 'error' });
            return;
          }

          const condaDef = UNIT_DEFS['r_anaconda'];
          const canSwim = Boolean(condaDef.isSwimmer);
          let rawEndX = target.x;
          let rawEndY = target.y;
          if (eb) {
            const edge = this.closestPointOnBuilding(eb, conda.x, conda.y);
            rawEndX = edge.px + edge.nx * (condaDef.size * 0.72 + 4);
            rawEndY = edge.py + edge.ny * (condaDef.size * 0.72 + 4);
          } else if (eu) {
            const ang = Math.atan2(conda.y - eu.y, conda.x - eu.x);
            const standoff = condaDef.size * 0.48 + UNIT_DEFS[eu.defId].size * 0.65 + 4;
            rawEndX = eu.x + Math.cos(ang) * standoff;
            rawEndY = eu.y + Math.sin(ang) * standoff;
          }
          const landPt = this.isSpawnSpotPassable(rawEndX, rawEndY, false, canSwim, condaDef.size)
            ? { x: rawEndX, y: rawEndY }
            : this.findFreeSpawnPoint(rawEndX, rawEndY, false, canSwim, condaDef.size);

          this.cancelPendingBuilds(conda);
          conda.facing = Math.atan2(target.y - conda.y, target.x - conda.x);
          conda.leapStartX = conda.x;
          conda.leapStartY = conda.y;
          conda.leapEndX = landPt.x;
          conda.leapEndY = landPt.y;
          conda.leapDuration = 0.44;
          conda.leapTimer = 0.44;
          conda.leapTargetId = target.id;
          conda.order = 'attackTarget';
          conda.targetEntityId = target.id;
          conda.targetResourceId = null;
          conda.path = [];
          conda.vx = 0;
          conda.vy = 0;
          const hasCoils = (p.upgrades['r_coils'] ?? 0) > 0;
          conda.abilityTimer = hasCoils ? 16 : condaDef.abilityCooldown ?? 25;
          conda.lastCombatAt = this.timeElapsed;

          this.pushParticleAt(conda.x, conda.y, {
            x: conda.x,
            y: conda.y,
            vx: 0,
            vy: 0,
            size: 28,
            color: '#a3e635',
            alpha: 0.9,
            life: 0.28,
            maxLife: 0.28,
            kind: 'ring',
          });
          for (let k = 0; k < 6; k++) {
            const ang = conda.facing + Math.PI + (Math.random() - 0.5) * 1.4;
            this.pushParticleAt(conda.x, conda.y, {
              x: conda.x,
              y: conda.y,
              vx: Math.cos(ang) * (55 + Math.random() * 45),
              vy: Math.sin(ang) * (55 + Math.random() * 45),
              size: 3,
              color: k % 2 === 0 ? '#bef264' : '#facc15',
              alpha: 1,
              life: 0.26,
              maxLife: 0.26,
              kind: 'spark',
            });
          }
          this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'attack', race: p.race });
          this.spawnOrderMarkerForSlot(slot, target.x, target.y, '#a3e635');
          return;
        }

        let triggered = false;
        const anyCloakedChameleon = selected.some((u) => u.defId === 'r_chameleon' && u.cloakTimer > 0);
        const shouldEnterTortoiseSiege = selected.some(
          (u) =>
            u.defId === 'r_tortoise' &&
            (u.disabledTimer ?? 0) <= 0 &&
            (!u.siegeState || u.siegeState === 'none' || u.siegeState === 'exiting')
        );
        for (const u of selected) {
          const def = UNIT_DEFS[u.defId];
          if (!def.abilityKey) continue;
          if ((u.disabledTimer ?? 0) > 0) continue;
          if (u.defId === 'r_chameleon' && cmd.abilitySlot === 2) {
            if ((u.ability2Timer ?? 0) > 0) continue;
            const cloakRadius = 2.5 * TILE_SIZE;
            const deep = (p.upgrades['r_camo'] ?? 0) > 0;
            const cloakDur = 5 + (deep ? 3 : 0);
            let cloakedCount = 0;
            for (const ally of this.units) {
              if (
                ally.hp > 0 &&
                ally.defId !== 'r_chameleon' &&
                !ally.isBurrowed &&
                ally.transportId == null &&
                this.areAllies(slot, ally.owner) &&
                Math.hypot(ally.x - u.x, ally.y - u.y) <= cloakRadius
              ) {
                if (cloakDur >= ally.cloakTimer) {
                  ally.cloakTimer = cloakDur;
                  ally.cloakSourceId = u.id;
                  ally.cloakMaxTimer = cloakDur;
                }
                if (ally.order === 'attackTarget') {
                  ally.order = 'idle';
                  ally.attackFocused = false;
                  ally.targetEntityId = null;
                }
                cloakedCount++;
                this.pushParticleAt(
                  ally.x,
                  ally.y,
                  {
                    x: ally.x,
                    y: ally.y,
                    vx: 0,
                    vy: 0,
                    size: 18,
                    color: '#2dd4bf',
                    alpha: 0.85,
                    life: 0.28,
                    maxLife: 0.28,
                    kind: 'ring',
                  },
                  slot
                );
              }
            }
            u.ability2Timer = def.ability2Cooldown ?? 25;
            this.pushParticleAt(
              u.x,
              u.y,
              {
                x: u.x,
                y: u.y,
                vx: 0,
                vy: 0,
                size: cloakRadius * 0.55,
                color: '#38bdf8',
                alpha: 0.55,
                life: 0.35,
                maxLife: 0.35,
                kind: 'ring',
              },
              slot
            );
            if (cloakedCount > 0) {
              this.pushFloatingText(
                {
                  x: u.x,
                  y: u.y - 16,
                  text: `CLOAK x${cloakedCount}`,
                  color: '#5eead4',
                  life: 0.85,
                  maxLife: 0.85,
                },
                slot
              );
            }
            triggered = true;
            continue;
          }
          if (u.defId === 'r_chameleon' && anyCloakedChameleon && cmd.abilitySlot !== 2) {
            if (u.cloakTimer > 0) {
              u.cloakTimer = 0;
              this.pushParticleAt(
                u.x,
                u.y,
                {
                  x: u.x,
                  y: u.y,
                  vx: 0,
                  vy: 0,
                  size: 24,
                  color: '#4ade80',
                  alpha: 0.9,
                  life: 0.25,
                  maxLife: 0.25,
                  kind: 'ring',
                },
                slot
              );
              triggered = true;
            }
            continue;
          }
          if (u.abilityTimer > 0 && !(u.defId === 'm_mole' && (u.isBurrowed || u.burrowState === 'burrowing'))) continue;

          if (u.defId === 'i_queen') {
            const waspDef = UNIT_DEFS['i_wasp'];
            if (!this.isSandbox && !(this.testMode && slot === 0) && p.supplyUsed + waspDef.supplyCost > p.supplyCap) {
              this.pushAlert(slot, 'Supply limit reached — cannot drop more Wasps!');
              continue;
            }
            const pt = this.findFreeSpawnPoint(u.x + 14, u.y + 10, Boolean(waspDef.isFlyer), false);
            const wasp = this.createUnitEntity(slot, 'i_wasp', pt.x, pt.y);
            wasp.facing = u.facing;
            p.stats.unitsTrained++;
            this.recomputeSupply(slot);
            this.pushParticleAt(wasp.x, wasp.y, {
              x: wasp.x,
              y: wasp.y,
              vx: 0,
              vy: 0,
              size: 28,
              color: '#facc15',
              alpha: 0.95,
              life: 0.3,
              maxLife: 0.3,
              kind: 'ring',
            });
            this.pushSpatialSound(wasp.x, wasp.y, { kind: 'unitProduce', defId: 'i_wasp', race: 'insects' });
            u.abilityTimer = def.abilityCooldown ?? 10;
            triggered = true;
          } else if (u.defId === 'r_chameleon') {
            const deep = (p.upgrades['r_camo'] ?? 0) > 0;
            const selfDur = deep ? 26 : 14;
            u.cloakTimer = Math.max(u.cloakTimer, selfDur);
            u.cloakSourceId = undefined;
            u.cloakMaxTimer = selfDur;
            u.abilityTimer = def.abilityCooldown ?? 30;
            if (u.order === 'attackTarget') {
              u.order = 'idle';
              u.targetEntityId = null;
            }
            this.pushParticleAt(
              u.x,
              u.y,
              {
                x: u.x,
                y: u.y,
                vx: 0,
                vy: 0,
                size: 24,
                color: '#38bdf8',
                alpha: 0.9,
                life: 0.25,
                maxLife: 0.25,
                kind: 'ring',
              },
              slot
            );
            triggered = true;
          } else if (u.defId === 'r_trex') {
            const swipeRadius = 145;
            const rearAng = u.facing + Math.PI;
            const halfCone = (80 * Math.PI) / 180; // 160-degree cone behind T-Rex
            const inBehindCone = (tx: number, ty: number) => {
              const angTo = Math.atan2(ty - u.y, tx - u.x);
              const diff = Math.atan2(Math.sin(angTo - rearAng), Math.cos(angTo - rearAng));
              return Math.abs(diff) <= halfCone;
            };

            u.lastAttackKind = 'tail';
            u.attackAnimDuration = 0.30;
            u.attackAnimTimer = 0.30;
            u.attackTimer = Math.max(u.attackTimer, 0.28);
            u.lastCombatAt = this.timeElapsed;

            for (const eu of [...this.units]) {
              if (!this.areAllies(slot, eu.owner) && eu.hp > 0 && eu.cloakTimer <= 0 && eu.transportId == null) {
                const euDef = UNIT_DEFS[eu.defId];
                if (this.isUnitAirborne(eu, euDef)) continue;
                const d = Math.hypot(eu.x - u.x, eu.y - u.y) - euDef.size;
                if (d <= swipeRadius && inBehindCone(eu.x, eu.y)) {
                  this.applyDamageToEntity(eu.id, 70, 0, 0, slot, u.id, true);
                  if (eu.hp > 0) {
                    const dxK = eu.x - u.x;
                    const dyK = eu.y - u.y;
                    const ang = Math.hypot(dxK, dyK) > 0.5 ? Math.atan2(dyK, dxK) : rearAng;
                    const isFly = this.isUnitAirborne(eu, euDef);
                    const canSwim = Boolean(euDef.isSwimmer);
                    const knock = isFly ? 64 : 96;
                    let maxFrac = 1.0;
                    if (!isFly) {
                      const steps = 10;
                      for (let s = 1; s <= steps; s++) {
                        const f = s / steps;
                        const sx = eu.x + Math.cos(ang) * knock * f;
                        const sy = eu.y + Math.sin(ang) * knock * f;
                        const tx = Math.floor(sx / TILE_SIZE);
                        const ty = Math.floor(sy / TILE_SIZE);
                        if (
                          tx < 1 ||
                          ty < 1 ||
                          tx >= this.mapTiles - 1 ||
                          ty >= this.mapTiles - 1 ||
                          this.map.tiles[ty * this.mapTiles + tx] === 2
                        ) {
                          maxFrac = Math.max(0.1, (s - 1) / steps);
                          break;
                        }
                      }
                    }
                    let landPt: { x: number; y: number } | null = null;
                    for (let f = maxFrac; f >= 0.15; f -= 0.12) {
                      const cx = Math.max(TILE_SIZE * 1.4, Math.min(this.worldSize - TILE_SIZE * 1.4, eu.x + Math.cos(ang) * knock * f));
                      const cy = Math.max(TILE_SIZE * 1.4, Math.min(this.worldSize - TILE_SIZE * 1.4, eu.y + Math.sin(ang) * knock * f));
                      if (this.isSpawnSpotPassable(cx, cy, isFly, canSwim, euDef.size, eu.owner)) {
                        landPt = { x: cx, y: cy };
                        break;
                      }
                    }
                    if (!landPt) {
                      const targetX = Math.max(TILE_SIZE * 1.4, Math.min(this.worldSize - TILE_SIZE * 1.4, eu.x + Math.cos(ang) * knock * maxFrac));
                      const targetY = Math.max(TILE_SIZE * 1.4, Math.min(this.worldSize - TILE_SIZE * 1.4, eu.y + Math.sin(ang) * knock * maxFrac));
                      landPt = this.findFreeSpawnPoint(targetX, targetY, isFly, canSwim, euDef.size, eu.owner);
                    }
                    eu.isBurrowed = false;
                    eu.burrowState = 'none';
                    eu.burrowTimer = 0;
                    eu.isCharging = false;
                    eu.isWorking = false;
                    eu.leapStartX = eu.x;
                    eu.leapStartY = eu.y;
                    eu.leapEndX = landPt.x;
                    eu.leapEndY = landPt.y;
                    eu.leapDuration = 0.42;
                    eu.leapTimer = 0.42;
                    eu.leapKind = 'knockback';
                    eu.leapTargetId = undefined;
                    eu.path = [];
                    eu.vx = 0;
                    eu.vy = 0;
                  }
                }
              }
            }
            for (const eb of [...this.buildings]) {
              if (!this.areAllies(slot, eb.owner) && eb.hp > 0) {
                const edge = this.closestPointOnBuilding(eb, u.x, u.y);
                if (edge.dist <= swipeRadius && inBehindCone(edge.px, edge.py)) {
                  this.applyDamageToEntity(eb.id, 70, 0, 0, slot, u.id, true);
                }
              }
            }
            for (let k = 0; k < 11; k++) {
              const ang = rearAng + (k / 10 - 0.5) * 2 * halfCone;
              this.pushParticleAt(u.x, u.y, {
                x: u.x + Math.cos(ang) * 44,
                y: u.y + Math.sin(ang) * 44,
                vx: Math.cos(ang) * 195,
                vy: Math.sin(ang) * 195,
                size: 4,
                color: k % 2 === 0 ? '#86efac' : '#fde047',
                alpha: 1,
                life: 0.30,
                maxLife: 0.30,
                kind: 'spark',
              });
            }
            this.triggerShakeAt(u.x, u.y, 0.24, 4.5);
            this.pushSpatialSound(u.x, u.y, { kind: 'unitAttack', defId: 'r_trex', style: 'tail', race: 'reptiles' });
            u.abilityTimer = def.abilityCooldown ?? 15;
            triggered = true;
          } else if (u.defId === 'm_mammoth') {
            u.roarAnimTimer = 1.05;
            for (const ally of this.units) {
              if (this.areAllies(slot, ally.owner) && ally.hp > 0 && Math.hypot(ally.x - u.x, ally.y - u.y) <= 190) {
                ally.roarBuffTimer = 15;
                for (let s = 0; s < 5; s++) {
                  this.pushParticleAt(ally.x, ally.y, {
                    x: ally.x + (Math.random() - 0.5) * 18,
                    y: ally.y - 2,
                    vx: (Math.random() - 0.5) * 28,
                    vy: -34 - Math.random() * 24,
                    size: s === 0 ? 3.4 : 2.6,
                    color: s % 2 === 0 ? '#fef08a' : '#fbbf24',
                    alpha: 0.95,
                    life: 0.52,
                    maxLife: 0.52,
                    kind: 'spark',
                  });
                }
              }
            }
            this.pushParticleAt(u.x, u.y, {
              x: u.x,
              y: u.y,
              vx: 0,
              vy: 0,
              size: 192,
              color: '#f59e0b',
              alpha: 0.95,
              life: 0.56,
              maxLife: 0.56,
              kind: 'ring',
            });
            this.pushParticleAt(u.x, u.y, {
              x: u.x,
              y: u.y,
              vx: 0,
              vy: 0,
              size: 145,
              color: '#fef08a',
              alpha: 0.92,
              life: 0.40,
              maxLife: 0.40,
              kind: 'ring',
            });
            this.pushParticleAt(u.x, u.y, {
              x: u.x,
              y: u.y,
              vx: 0,
              vy: 0,
              size: 86,
              color: '#f97316',
              alpha: 0.9,
              life: 0.28,
              maxLife: 0.28,
              kind: 'ring',
            });
            for (let k = 0; k < 18; k++) {
              const ang = (k / 18) * Math.PI * 2 + Math.random() * 0.2;
              const spd = 85 + Math.random() * 95;
              this.pushParticleAt(u.x, u.y, {
                x: u.x + Math.cos(ang) * 14,
                y: u.y + Math.sin(ang) * 10 - 6,
                vx: Math.cos(ang) * spd,
                vy: Math.sin(ang) * spd * 0.72 - 22,
                size: k % 3 === 0 ? 3.8 : 2.8,
                color: k % 3 === 0 ? '#fef9c3' : k % 2 === 0 ? '#fbbf24' : '#f97316',
                alpha: 1,
                life: 0.48 + Math.random() * 0.16,
                maxLife: 0.64,
                kind: 'spark',
              });
            }
            this.pushFloatingText({
              x: u.x,
              y: u.y - 28,
              text: 'PACK ROAR! +25% ATK & SPD',
              color: '#fde047',
              life: 1.05,
              maxLife: 1.05,
            });
            this.triggerShakeAt(u.x, u.y, 0.34, 5.5);
            this.pushSpatialSound(u.x, u.y, { kind: 'unitAttack', defId: 'm_mammoth', style: 'roar', race: 'mammals' });
            u.abilityTimer = def.abilityCooldown ?? 35;
            triggered = true;
          } else if (u.defId === 'r_draco') {
            if ((u.flightTimer ?? 0) > 0 || (u.leapTimer ?? 0) > 0) continue;
            u.flightTimer = 10;
            u.abilityTimer = def.abilityCooldown ?? 25;
            u.attackTimer = Math.max(u.attackTimer, 0.25);
            if (u.order === 'attackTarget' || u.order === 'hold') {
              u.order = 'idle';
              u.targetEntityId = null;
            }
            u.path = [];
            this.pushParticleAt(u.x, u.y, {
              x: u.x,
              y: u.y,
              vx: 0,
              vy: 0,
              size: 24,
              color: '#fbbf24',
              alpha: 0.9,
              life: 0.26,
              maxLife: 0.26,
              kind: 'ring',
            });
            for (let k = 0; k < 6; k++) {
              const ang = (k / 6) * Math.PI * 2;
              this.pushParticleAt(u.x, u.y, {
                x: u.x,
                y: u.y,
                vx: Math.cos(ang) * 58,
                vy: Math.sin(ang) * 58 - 10,
                size: 2.6,
                color: k % 2 === 0 ? '#f59e0b' : '#fef08a',
                alpha: 0.95,
                life: 0.24,
                maxLife: 0.24,
                kind: 'spark',
              });
            }
            triggered = true;
          } else if (u.defId === 'm_mole') {
            const curBurrow = u.burrowState ?? (u.isBurrowed ? 'burrowed' : 'none');
            if (curBurrow === 'burrowing') {
              // Cancel burrow channel
              u.burrowState = 'none';
              u.burrowTimer = 0;
              u.isBurrowed = false;
              this.pushFloatingText({
                x: u.x,
                y: u.y - 16,
                text: 'BURROW CANCELED',
                color: '#cbd5e1',
                life: 0.75,
                maxLife: 0.75,
              });
            } else if (curBurrow === 'burrowed' || u.isBurrowed) {
              // Emerge immediately with 1.5x ambush buff
              u.isBurrowed = false;
              u.burrowState = 'none';
              u.burrowTimer = 0;
              u.abilityTimer = def.abilityCooldown ?? 10;
              u.unburrowBoostTimer = 3.0;
              this.pushFloatingText({
                x: u.x,
                y: u.y - 16,
                text: 'AMBUSH! 1.5x ATK (3s)',
                color: '#fbbf24',
                life: 0.9,
                maxLife: 0.9,
              });
              this.pushParticleAt(u.x, u.y, {
                x: u.x,
                y: u.y + 3,
                vx: 0,
                vy: 0,
                size: 20,
                color: '#a16207',
                alpha: 0.85,
                life: 0.28,
                maxLife: 0.28,
                kind: 'ring',
              });
              for (let k = 0; k < 9; k++) {
                const ang = (k / 9) * Math.PI * 2 + Math.random() * 0.3;
                const spd = 28 + Math.random() * 44;
                this.pushParticleAt(u.x, u.y, {
                  x: u.x + Math.cos(ang) * 5,
                  y: u.y + 4,
                  vx: Math.cos(ang) * spd,
                  vy: Math.sin(ang) * spd * 0.5 - (22 + Math.random() * 20),
                  size: k % 2 === 0 ? 3.4 : 2.6,
                  color: k % 3 === 0 ? '#451a03' : k % 3 === 1 ? '#78350f' : '#a16207',
                  alpha: 0.95,
                  life: 0.34,
                  maxLife: 0.34,
                  kind: 'smoke',
                });
              }
            } else {
              // Begin 3-second burrow channel
              this.cancelPendingBuilds(u);
              u.burrowState = 'burrowing';
              u.burrowTimer = 3.0;
              u.isBurrowed = false;
              u.order = 'idle';
              u.path = [];
              u.vx = 0;
              u.vy = 0;
              u.targetEntityId = null;
              u.targetResourceId = null;
              u.abilityTimer = 0;
              u.unburrowBoostTimer = 0;
              this.pushFloatingText({
                x: u.x,
                y: u.y - 16,
                text: 'BURROWING (3s)...',
                color: '#fde047',
                life: 0.9,
                maxLife: 0.9,
              });
              this.pushParticleAt(u.x, u.y, {
                x: u.x,
                y: u.y + 3,
                vx: 0,
                vy: 0,
                size: 16,
                color: '#a16207',
                alpha: 0.8,
                life: 0.28,
                maxLife: 0.28,
                kind: 'ring',
              });
              for (let k = 0; k < 5; k++) {
                const ang = (k / 5) * Math.PI * 2 + Math.random() * 0.4;
                const spd = 20 + Math.random() * 32;
                this.pushParticleAt(u.x, u.y, {
                  x: u.x + Math.cos(ang) * 4,
                  y: u.y + 4,
                  vx: Math.cos(ang) * spd,
                  vy: Math.sin(ang) * spd * 0.4 - (16 + Math.random() * 14),
                  size: 2.8,
                  color: k % 2 === 0 ? '#78350f' : '#a16207',
                  alpha: 0.9,
                  life: 0.3,
                  maxLife: 0.3,
                  kind: 'smoke',
                });
              }
            }
            triggered = true;
          } else if (u.defId === 'm_porcupine') {
            const avail = Math.max(0, Math.min(16, u.spikes ?? 0));
            if (avail <= 0) continue;
            const totalSlots = 16;
            const slotAngles: number[] = [];
            for (let s = 0; s < totalSlots; s++) {
              slotAngles.push((s / totalSlots) * Math.PI * 2 + (Math.random() - 0.5) * 0.16);
            }
            for (let s = slotAngles.length - 1; s > 0; s--) {
              const j = Math.floor(Math.random() * (s + 1));
              [slotAngles[s], slotAngles[j]] = [slotAngles[j], slotAngles[s]];
            }
            const chosenAngles = slotAngles.slice(0, avail).sort((a, b) => a - b);
            const quillSlots = Array.from({ length: avail }, (_, qi) => {
              const origin = this.getPorcupineQuillOrigin(u, qi);
              return {
                origin,
                ang: Math.atan2(origin.y - u.y, origin.x - u.x),
              };
            }).sort((a, b) => a.ang - b.ang);
            const roarMult = u.roarBuffTimer > 0 ? 1.25 : 1;
            const vetMult = this.getVeteranDamageMultiplier(u);
            const quillDmg = Math.round(def.attackDamage * this.getPackBondMultiplier(u) * roarMult * vetMult);
            const burstDist = 185;
            for (let idx = 0; idx < chosenAngles.length; idx++) {
              const ang = chosenAngles[idx];
              const origin = quillSlots[idx].origin;
              const sx = origin.x;
              const sy = origin.y;
              const tx = Math.max(16, Math.min(this.worldSize - 16, u.x + Math.cos(ang) * burstDist));
              const ty = Math.max(16, Math.min(this.worldSize - 16, u.y + Math.sin(ang) * burstDist));
              this.projectiles.push({
                id: this.nextEntityId++,
                owner: slot,
                attackerEntityId: u.id,
                attackerDefId: 'm_porcupine_burst',
                style: 'quill',
                x: sx,
                y: sy,
                startX: sx,
                startY: sy,
                targetId: -1,
                targetX: tx,
                targetY: ty,
                speed: 440,
                damage: quillDmg,
                buildingMult: 0.75,
                poisonDps: 0,
                poisonDuration: 0,
                splashRadius: 0,
                slowOnHit: false,
                progress: 0,
              });
            }
            u.spikes = 0;
            u.attackAnimDuration = 0.36;
            u.attackAnimTimer = 0.36;
            u.attackTimer = Math.max(u.attackTimer, 0.36);
            u.abilityTimer = def.abilityCooldown ?? 16;
            this.pushParticleAt(u.x, u.y, {
              x: u.x,
              y: u.y,
              vx: 0,
              vy: 0,
              size: 46,
              color: '#fde68a',
              alpha: 0.9,
              life: 0.28,
              maxLife: 0.28,
              kind: 'ring',
            });
            this.pushFloatingText({
              x: u.x,
              y: u.y - 22,
              text: `QUILL BURST! (x${avail})`,
              color: '#fde68a',
              life: 0.85,
              maxLife: 0.85,
            });
            this.pushSpatialSound(u.x, u.y, { kind: 'unitAttack', defId: 'm_porcupine', style: 'quill', race: 'mammals' });
            triggered = true;
          } else if (u.defId === 'r_tortoise') {
            const curState = u.siegeState ?? 'none';
            if (shouldEnterTortoiseSiege) {
              if (curState === 'entering' || curState === 'sieged') continue;
              u.siegeState = 'entering';
              u.siegeTimer = curState === 'exiting' ? Math.max(0.25, 2.5 - (u.siegeTimer ?? 0)) : 2.5;
              u.order = 'idle';
              u.targetEntityId = null;
              u.path = [];
              u.vx = 0;
              u.vy = 0;
              this.pushParticleAt(u.x, u.y, {
                x: u.x,
                y: u.y + 4,
                vx: 0,
                vy: 0,
                size: 24,
                color: '#86efac',
                alpha: 0.85,
                life: 0.28,
                maxLife: 0.28,
                kind: 'ring',
              });
            } else {
              if (curState === 'none' || curState === 'exiting') continue;
              u.siegeState = 'exiting';
              u.siegeTimer = curState === 'entering' ? Math.max(0.25, 2.5 - (u.siegeTimer ?? 0)) : 2.5;
              u.order = 'idle';
              u.targetEntityId = null;
              u.path = [];
              u.vx = 0;
              u.vy = 0;
              this.pushParticleAt(u.x, u.y, {
                x: u.x,
                y: u.y + 4,
                vx: 0,
                vy: 0,
                size: 22,
                color: '#fde68a',
                alpha: 0.85,
                life: 0.28,
                maxLife: 0.28,
                kind: 'ring',
              });
            }
            u.abilityTimer = 0;
            triggered = true;
          }
        }
        if (triggered) {
          this.pushSoundForSlot(slot, { kind: 'order', orderKind: 'attack', race: p.race });
        } else {
          const anyDisabled = selected.some((u) => UNIT_DEFS[u.defId]?.abilityKey && (u.disabledTimer ?? 0) > 0);
          const anyEmptyPorc = selected.some(
            (u) => u.defId === 'm_porcupine' && u.abilityTimer <= 0 && (u.spikes ?? 0) <= 0
          );
          const quillSec = (p.upgrades['m_porcupine_quills'] ?? 0) > 0 ? 5 : 8;
          this.pushAlert(
            slot,
            anyDisabled
              ? 'Attacks & abilities disabled!'
              : anyEmptyPorc
              ? `No spikes ready yet (regrowing 1 every ${quillSec}s)`
              : 'Ability cooling down'
          );
        }
        break;
      }
    }
  }

  private spawnOrderMarkerForSlot(slot: PlayerSlot, x: number, y: number, color: string) {
    const ev = this.pendingEvents.get(slot);
    if (!ev) return;
    ev.particles.push({
      x,
      y,
      vx: 0,
      vy: 0,
      size: 16,
      color,
      alpha: 1,
      life: 0.35,
      maxLife: 0.35,
      kind: 'order',
    });
  }

  // ==================== BUILDINGS ====================
  private updateBuildings(dt: number) {
    for (const b of [...this.buildings]) {
      if (!this.buildings.includes(b)) continue;
      b.animTime += dt;
      if (b.hitFlashTimer > 0) b.hitFlashTimer = Math.max(0, b.hitFlashTimer - dt);
      if (b.shieldFlashTimer > 0) b.shieldFlashTimer = Math.max(0, b.shieldFlashTimer - dt);
      if ((b.attackAnimTimer ?? 0) > 0) b.attackAnimTimer = Math.max(0, (b.attackAnimTimer ?? 0) - dt);

      const def = BUILDING_DEFS[b.defId];
      const ownerPlayer = this.getPlayer(b.owner);
      if (!ownerPlayer) continue;

      if (!b.isComplete) {
        if (b.selfConstructing) {
          const duration = Math.max(1, b.buildTime || 30);
          const prevProg = b.buildProgress;
          b.buildProgress = Math.min(1, b.buildProgress + dt / duration);
          const deltaProg = Math.max(0, b.buildProgress - prevProg);
          const startHp = Math.max(30, Math.round(b.maxHp * (def.isTunnelMound ? 0.2 : 0.1)));
          b.hp = Math.min(b.maxHp, b.hp + (b.maxHp - startHp) * deltaProg);
          if (Math.random() < 0.25) {
            this.pushParticleAt(b.x, b.y, {
              x: b.x + (Math.random() - 0.5) * 34,
              y: b.y + (Math.random() - 0.5) * 24,
              vx: (Math.random() - 0.5) * 28,
              vy: -18 - Math.random() * 18,
              size: 3.2,
              color: Math.random() < 0.5 ? '#78350f' : '#a16207',
              alpha: 0.9,
              life: 0.35,
              maxLife: 0.35,
              kind: 'smoke',
            });
          }
          if (b.buildProgress >= 1) {
            b.selfConstructing = false;
            this.completeBuilding(b);
            this.pushAlert(b.owner, 'Exit Tunnel Mound emerged & linked!', b.x, b.y);
          }
        }
        continue;
      }

      // Damaged building smoke & fire particles
      if (b.hp > 0 && b.hp < b.maxHp * 0.6) {
        const hpRatio = b.hp / b.maxHp;
        const rate = hpRatio < 0.3 ? 0.34 : 0.14;
        if (Math.random() < rate) {
          const halfW = def.tileWidth * 13;
          const halfH = def.tileHeight * 13;
          this.pushParticleAt(b.x, b.y, {
            x: b.x + (Math.random() - 0.5) * halfW,
            y: b.y + (Math.random() - 0.5) * halfH,
            vx: (Math.random() - 0.5) * 14,
            vy: -22 - Math.random() * 14,
            size: hpRatio < 0.3 ? 4.5 : 3.5,
            color: hpRatio < 0.3 && Math.random() < 0.45 ? (Math.random() < 0.5 ? '#f97316' : '#fde047') : '#334155',
            alpha: 0.9,
            life: 0.55,
            maxLife: 0.55,
            kind: 'smoke',
          });
        }
      }

      // Carnivorous / botanical towers (Venus Fly Trap, Flickweed) sprout smaller clones every 60s within 2 squares (max 2 sprouts, 40% less HP & dmg)
      if (def.canSprout && !b.isSprout && b.sproutedCount < 2) {
        b.sproutTimer = (b.sproutTimer ?? 60) - dt;
        if (b.sproutTimer <= 0) {
          b.sproutTimer = 60;
          const ownedSame = this.buildings.filter((x) => x.owner === b.owner && x.defId === b.defId).length;
          if (ownedSame < 30) {
            const candidates: Array<{ tx: number; ty: number }> = [];
            for (let dy = -2; dy <= 2; dy++) {
              for (let dx = -2; dx <= 2; dx++) {
                if (dx === 0 && dy === 0) continue;
                const dist = Math.hypot(dx, dy);
                if (dist < 1 || dist > 2.5) continue;
                const stx = b.tx + dx;
                const sty = b.ty + dy;
                if (this.canPlaceBuildingAt(b.owner, b.defId, stx, sty)) {
                  candidates.push({ tx: stx, ty: sty });
                }
              }
            }
            if (candidates.length > 0) {
              const pick = candidates[Math.floor(Math.random() * candidates.length)];
              const sprout = this.createBuildingEntity(b.owner, b.defId, pick.tx, pick.ty, true);
              if (sprout) {
                sprout.isSprout = true;
                sprout.maxHp = Math.round(def.hp * 0.6);
                sprout.hp = sprout.maxHp;
                sprout.sproutedCount = 2; // Mini sprouts don't infinitely recurse
                b.sproutedCount += 1;
                const sproutLabel = def.isFlyTrap ? 'Fly Trap' : def.name;
                this.pushAlert(b.owner, `A mini ${sproutLabel} sprouted!`, sprout.x, sprout.y);
                this.pushSoundForSlot(b.owner, { kind: 'buildComplete', race: 'insects' });
                this.pushParticleAt(sprout.x, sprout.y, {
                  x: sprout.x,
                  y: sprout.y,
                  vx: 0,
                  vy: 0,
                  size: 28,
                  color: '#4ade80',
                  alpha: 0.95,
                  life: 0.35,
                  maxLife: 0.35,
                  kind: 'ring',
                });
              }
            }
          }
        }
      }

      if (b.defId === 'm_iceberg' && def.spawnsUnitId && !b.excavateComplete) {
        b.excavateProgress = Math.min(1, b.excavateProgress + dt / 80);
        if (Math.random() < 0.12) {
          this.pushParticleAt(b.x, b.y, {
            x: b.x + (Math.random() - 0.5) * 44,
            y: b.y + (Math.random() - 0.5) * 32,
            vx: (Math.random() - 0.5) * 14,
            vy: -14,
            size: 3,
            color: '#bae6fd',
            alpha: 0.75,
            life: 0.45,
            maxLife: 0.45,
            kind: 'smoke',
          });
        }
        if (b.excavateProgress >= 1) {
          this.awakenMonument(b);
          continue;
        }
      }

      if (
        b.maxShield > 0 &&
        !b.silkShielded &&
        b.shield < b.maxShield &&
        this.timeElapsed - Math.max(b.lastDamagedAt, b.lastCombatAt ?? -20) >= 15
      ) {
        const stronger = (ownerPlayer.upgrades['r_stronger_skin'] ?? 0) > 0;
        const mult = stronger ? 1.35 : 1.0;
        b.shield = Math.min(b.maxShield, b.shield + 8 * mult * dt);
      }

      if (def.isHeatLamp) {
        if (b.heatCooldown > 0) {
          b.heatCooldown = Math.max(0, b.heatCooldown - dt);
          b.heatPool = Math.min(200, b.heatPool + 6 * dt);
        } else {
          let healedAny = false;
          if (b.heatPool > 0) {
            const radius = def.shieldAuraRadius ?? 230;
            for (const ally of this.units) {
              if (this.areAllies(b.owner, ally.owner) && ally.hp > 0 && ally.maxShield > 0 && ally.shield < ally.maxShield) {
                if (Math.hypot(ally.x - b.x, ally.y - b.y) <= radius) {
                  const healAmt = Math.min(ally.maxShield - ally.shield, b.heatPool, 10 * dt);
                  if (healAmt > 0) healedAny = true;
                  ally.shield += healAmt;
                  b.heatPool -= healAmt;
                  if (healAmt > 0 && Math.random() < 0.14) {
                    this.pushParticleAt(ally.x, ally.y, {
                      x: ally.x + (Math.random() - 0.5) * 12,
                      y: ally.y - 4,
                      vx: (Math.random() - 0.5) * 14,
                      vy: -22,
                      size: 2.5,
                      color: '#fde047',
                      alpha: 0.95,
                      life: 0.35,
                      maxLife: 0.35,
                      kind: 'spark',
                    });
                  }
                  if (b.heatPool <= 0.1) {
                    b.heatPool = 0;
                    b.heatCooldown = 8;
                    break;
                  }
                }
              }
            }
          }
          if (!healedAny && b.heatCooldown <= 0 && b.heatPool < 200) {
            b.heatPool = Math.min(200, b.heatPool + 5 * dt);
          }
        }
      }

      if (def.attackDamage && def.attackRange && def.attackCooldown) {
        if ((b.attackWindupTimer ?? 0) > 0) {
          b.attackWindupTimer = Math.max(0, (b.attackWindupTimer ?? 0) - dt);
          if (b.attackWindupTimer === 0) {
            const destX = b.windupTargetX ?? b.attackTargetX ?? b.x;
            const destY = b.windupTargetY ?? b.attackTargetY ?? b.y;
            b.attackTimer = def.attackCooldown;
            b.attackAnimTimer = 0.56;
            b.lastCombatAt = this.timeElapsed;
            b.attackTargetX = destX;
            b.attackTargetY = destY;
            const style: ProjectileStyle = def.projectileStyle ?? 'stone';
            this.spawnProjectile(
              b.owner,
              style,
              b.x,
              b.y - 14,
              0,
              destX,
              destY,
              def.attackDamage,
              def.buildingMult ?? 1,
              0,
              0,
              def.splashRadius ?? 0,
              false,
              false,
              false,
              b.id,
              b.defId,
              0.55,
              false,
              0,
              true
            );
            for (let k = 0; k < 5; k++) {
              this.pushParticleAt(b.x, b.y, {
                x: b.x + (Math.random() - 0.5) * 18,
                y: b.y - 8 + (Math.random() - 0.5) * 10,
                vx: (Math.random() - 0.5) * 38,
                vy: -18 - Math.random() * 24,
                size: 3.4,
                color: k % 2 === 0 ? '#d6d3d1' : '#a8a29e',
                alpha: 0.78,
                life: 0.34,
                maxLife: 0.34,
                kind: 'smoke',
              });
            }
            this.pushSpatialSound(b.x, b.y, { kind: 'attack', style, defId: b.defId, race: b.race });
          }
        } else {
          b.attackTimer -= dt;
          if (b.attackTimer <= 0) {
            const allowAir = canBuildingDefHitAir(def);
            const isLogRoller = b.defId === 'm_turret';
            const isRockBlockedTurret = b.defId === 'i_bee_tower';
            const targetUnit = def.isFlyTrap
              ? this.findNearestEnemyUnitWithRadius(b.owner, b.x, b.y, def.attackRange, allowAir)
              : isLogRoller
              ? this.findNearestEnemyUnit(b.owner, b.x, b.y, def.attackRange, allowAir, (eu) =>
                  this.hasClearLineOfSight(b.x, b.y, eu.x, eu.y, b.id)
                )
              : isRockBlockedTurret
              ? this.findNearestEnemyUnit(b.owner, b.x, b.y, def.attackRange, allowAir, (eu) =>
                  this.isUnitAirborne(eu) ||
                  this.hasRockLineOfSight(
                    b.x,
                    b.y,
                    eu.x,
                    eu.y,
                    undefined,
                    this.isDracoPerchedOnRock(eu)
                      ? { tx: Math.floor(eu.x / TILE_SIZE), ty: Math.floor(eu.y / TILE_SIZE) }
                      : undefined
                  )
                )
              : this.findNearestEnemyUnit(b.owner, b.x, b.y, def.attackRange, allowAir);
            const targetBuilding = !targetUnit
              ? isLogRoller
                ? this.findNearestEnemyBuilding(b.owner, b.x, b.y, def.attackRange, (eb, px, py) =>
                    this.hasClearLineOfSight(b.x, b.y, px, py, b.id, eb.id)
                  )
                : isRockBlockedTurret
                ? this.findNearestEnemyBuilding(b.owner, b.x, b.y, def.attackRange, (_eb, px, py) =>
                    this.hasRockLineOfSight(b.x, b.y, px, py)
                  )
                : this.findNearestEnemyBuilding(b.owner, b.x, b.y, def.attackRange)
              : null;
            const target = targetUnit
              ? { id: targetUnit.id, x: targetUnit.x, y: targetUnit.y }
              : targetBuilding;
            if (target) {
              if (def.windupTime && def.windupTime > 0) {
                b.attackWindupTimer = def.windupTime;
                b.windupTargetX = target.x;
                b.windupTargetY = target.y;
                b.windupTargetId = target.id;
                b.attackTargetX = target.x;
                b.attackTargetY = target.y;
                b.lastCombatAt = this.timeElapsed;
              } else {
                b.attackTimer = def.attackCooldown;
                b.attackAnimTimer = def.isFlyTrap ? 0.36 : b.defId === 'i_flickweed' ? 0.38 : 0.34;
                b.lastCombatAt = this.timeElapsed;
                b.attackTargetX = target.x;
                b.attackTargetY = target.y;
                const style: ProjectileStyle = def.projectileStyle ?? 'stone';
                const atkDamage =
                  def.canSprout && b.isSprout ? Math.round(def.attackDamage * 0.6) : def.attackDamage;
                if (def.isFlyTrap) {
                  // Venus Fly Trap lunges & chomps nearby foes directly within 1-square radius
                  this.applyDamageToEntity(target.id, atkDamage, 0, 0, b.owner, b.id, true);
                  for (let k = 0; k < 5; k++) {
                    this.pushParticleAt(target.x, target.y, {
                      x: target.x + (Math.random() - 0.5) * 10,
                      y: target.y + (Math.random() - 0.5) * 10,
                      vx: (Math.random() - 0.5) * 90,
                      vy: (Math.random() - 0.5) * 90,
                      size: 3,
                      color: k % 2 === 0 ? '#a3e635' : '#ef4444',
                      alpha: 1,
                      life: 0.24,
                      maxLife: 0.24,
                      kind: 'spark',
                    });
                  }
                  this.pushSpatialSound(b.x, b.y, { kind: 'attack', style: 'acid', defId: b.defId, race: b.race });
                } else {
                  let destX = target.x;
                  let destY = target.y;
                  if (def.lineCrush) {
                    const dx = target.x - b.x;
                    const dy = target.y - b.y;
                    const d = Math.max(1, Math.hypot(dx, dy));
                    const rollDist = Math.min(def.attackRange + 32, Math.max(155, d + 54));
                    destX = b.x + (dx / d) * rollDist;
                    destY = b.y + (dy / d) * rollDist;
                  }
                  this.spawnProjectile(
                    b.owner,
                    style,
                    b.x,
                    isLogRoller ? b.y : b.y - 6,
                    target.id,
                    destX,
                    destY,
                    atkDamage,
                    def.buildingMult ?? 1,
                    0,
                    0,
                    def.splashRadius ?? 0,
                    false,
                    false,
                    Boolean(def.lineCrush),
                    b.id,
                    b.defId
                  );
                  this.pushSpatialSound(b.x, b.y, { kind: 'attack', style, defId: b.defId, race: b.race });
                }
              }
            }
          }
        }
      }

      if (b.queue.length > 0) {
        const frontItem = b.queue[0];
        const massProd =
          frontItem.kind === 'unit' &&
          b.race === 'insects' &&
          (ownerPlayer.upgrades['i_mass_prod'] ?? 0) > 0
            ? 1.25
            : 1.0;
        const tutSpeed = this.isTutorial && b.owner === 0 ? 2.0 : 1.0;
        const speedMult = this.testMode && b.owner === 0 ? 1000 : massProd * tutSpeed;
        b.queue[0].remainingTime -= dt * speedMult;
        while (b.queue.length > 0 && b.queue[0].remainingTime <= 0) {
          const item = b.queue.shift()!;
          if (item.kind === 'unit') {
            const udef = UNIT_DEFS[item.defId];
            const count = udef.spawnCount;
            for (let i = 0; i < count; i++) {
              const spawnAngle = Math.atan2(b.rallyY - b.y, b.rallyX - b.x) + (i - (count - 1) * 0.5) * 0.45;
              const spawnPt = this.findFreeSpawnAroundBuilding(
                b,
                spawnAngle,
                udef.size,
                Boolean(udef.isFlyer),
                Boolean(udef.isSwimmer)
              );
              const unit = this.createUnitEntity(b.owner, item.defId, spawnPt.x, spawnPt.y);
              ownerPlayer.stats.unitsTrained++;
              if (udef.isWorker && !udef.cannotGather) {
                const openHq = this.findBestOpenHq(b.owner, b.x, b.y, unit.id, BUILDING_DEFS[b.defId].isHq ? b.id : null);
                const berry = openHq ? this.findBestOpenBerry(b.x, b.y, openHq, unit.id) : null;
                if (openHq && berry) {
                  this.assignHarvest(unit, berry, openHq.id);
                } else {
                  this.pushAlert(b.owner, `HQ worker limit reached (${HQ_MAX_WORKERS}/${HQ_MAX_WORKERS}) — build another HQ to gather!`);
                }
              } else if (Math.hypot(b.rallyX - b.x, b.rallyY - b.y) > 40) {
                this.issueMove([unit], b.rallyX + (i * 18 - 9), b.rallyY);
              }
            }
            this.pushSoundForSlot(b.owner, { kind: 'unitProduce', defId: item.defId, race: b.race });
          } else {
            ownerPlayer.upgrades[item.defId] = (ownerPlayer.upgrades[item.defId] ?? 0) + 1;
            this.applyUpgradeRetroactively(b.owner, item.defId);
            this.pushAlert(b.owner, `${UPGRADE_DEFS[item.defId].name} Complete!`);
            this.pushSoundForSlot(b.owner, { kind: 'researchComplete', race: b.race });
          }
          this.recomputeSupply(b.owner);
          if (b.queue.length > 0 && this.testMode && b.owner === 0) {
            b.queue[0].remainingTime = 0;
          } else {
            break;
          }
        }
      }

      if (b.upgradeQueue.length > 0) {
        const speedMult = (this.testMode && b.owner === 0) || this.isSandbox ? 1000 : 1.0;
        const head = b.upgradeQueue[0];
        head.remainingTime -= dt * speedMult;
        while (b.upgradeQueue.length > 0 && b.upgradeQueue[0].remainingTime <= 0) {
          const item = b.upgradeQueue.shift()!;
          const upgDef = UPGRADE_DEFS[item.defId];
          ownerPlayer.upgrades[item.defId] = (ownerPlayer.upgrades[item.defId] ?? 0) + 1;
          this.applyUpgradeRetroactively(b.owner, item.defId);
          this.pushAlert(this.isSandbox ? 0 : b.owner, `${upgDef.name} Complete!`);
          this.pushSoundForSlot(this.isSandbox ? 0 : b.owner, { kind: 'researchComplete', race: b.race });
          if (b.upgradeQueue.length > 0 && ((this.testMode && b.owner === 0) || this.isSandbox)) {
            b.upgradeQueue[0].remainingTime = 0;
          } else {
            break;
          }
        }
      }
    }
  }

  private awakenMonument(b: Building) {
    const def = BUILDING_DEFS[b.defId];
    if (!def.spawnsUnitId || b.excavateComplete) return;
    b.excavateComplete = true;
    b.excavateProgress = 1;
    if (this.countActiveOrQueuedFinalUnits(b.owner, def.spawnsUnitId, b.id) >= 1) {
      this.pushAlert(b.owner, 'Max 1 final beast active — monument shattered', b.x, b.y);
      this.destroyBuilding(b);
      return;
    }
    const mdef = UNIT_DEFS[def.spawnsUnitId];
    const pt = this.findFreeSpawnAroundBuilding(
      b,
      Math.PI * 0.5,
      mdef.size,
      Boolean(mdef.isFlyer),
      Boolean(mdef.isSwimmer)
    );
    this.createUnitEntity(b.owner, def.spawnsUnitId, pt.x, pt.y);
    this.pushSoundForSlot(b.owner, { kind: 'unitProduce', defId: def.spawnsUnitId, race: mdef.race });
    const ownerPlayer = this.getPlayer(b.owner);
    if (ownerPlayer) ownerPlayer.stats.unitsTrained++;
    this.recomputeSupply(b.owner);
    const alertText =
      b.defId === 'i_amber'
        ? 'Queen Bee mined out of the Amber Rock!'
        : b.defId === 'r_excavation'
        ? 'T-Rex dug out of the Excavation Site!'
        : b.defId === 'm_iceberg'
        ? 'Colossal Mammoth melted out of the Ice Berg!'
        : `${mdef.name} Unleashed!`;
    this.pushAlert(b.owner, alertText, b.x, b.y);
    this.pushGlobalAnnouncement(`A ${mdef.name} has been born!`);
    const ringCol =
      b.defId === 'm_iceberg' ? '#7dd3fc' : b.defId === 'i_amber' ? '#fbbf24' : '#fde047';
    this.pushParticleAt(b.x, b.y, {
      x: b.x,
      y: b.y,
      vx: 0,
      vy: 0,
      size: 92,
      color: ringCol,
      alpha: 1,
      life: 0.48,
      maxLife: 0.48,
      kind: 'ring',
    });
    const shardPalette =
      b.defId === 'm_iceberg'
        ? ['#ffffff', '#bae6fd', '#38bdf8', '#7dd3fc']
        : b.defId === 'i_amber'
        ? ['#d97706', '#f59e0b', '#fbbf24', '#fef08a']
        : ['#92400e', '#78350f', '#a8a29e', '#fef3c7'];
    for (let k = 0; k < 28; k++) {
      const ang = (k / 28) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      const spd = 85 + Math.random() * 155;
      this.pushParticleAt(b.x, b.y, {
        x: b.x + Math.cos(ang) * 16,
        y: b.y + Math.sin(ang) * 12,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd * 0.8 - (32 + Math.random() * 38),
        size: k % 3 === 0 ? 5.6 : 3.8,
        color: shardPalette[k % shardPalette.length],
        alpha: 0.98,
        life: 0.48 + Math.random() * 0.24,
        maxLife: 0.72,
        kind: 'spark',
      });
    }
    this.scorches.push({
      x: b.x,
      y: b.y,
      radius: 76,
      life: 4.8,
      maxLife: 4.8,
      kind:
        b.defId === 'r_excavation'
          ? 'dirt_debris'
          : b.defId === 'i_amber'
          ? 'amber_debris'
          : 'ice_debris',
      seed: Math.floor(Math.random() * 1e9),
    });
    this.triggerShakeAt(b.x, b.y, 0.38, 6.2);
    this.destroyBuilding(b, true);
    this.pushSoundForSlot(b.owner, { kind: 'buildComplete', race: b.race });
  }

  private applyUpgradeRetroactively(owner: PlayerSlot, upgradeId: string) {
    for (const u of this.units) {
      if (u.owner !== owner) continue;
      if (upgradeId === 'r_stronger_skin') {
        const base = UNIT_DEFS[u.defId].shield;
        const newMax = Math.round(base * 1.25);
        const diff = newMax - u.maxShield;
        u.maxShield = newMax;
        u.shield += Math.max(0, diff);
      } else if (upgradeId === 'r_scales' && u.defId === 'r_croc') {
        u.maxHp += 30;
        u.hp += 30;
      } else if (upgradeId === 'r_shell' && u.defId === 'r_tortoise') {
        u.maxHp += 100;
        u.hp += 100;
      } else if (upgradeId === 'r_coils' && u.defId === 'r_anaconda') {
        u.maxHp += 80;
        u.hp += 80;
      } else if (upgradeId === 'm_howdah' && u.defId === 'm_elephant') {
        u.maxHp += 120;
        u.hp += 120;
      } else if (upgradeId === 'm_hide' && u.defId === 'm_rhino') {
        u.maxHp += 80;
        u.hp += 80;
      } else if (upgradeId === 'i_bastion' && u.defId === 'i_scorpion') {
        u.maxHp += 100;
        u.hp += 100;
      }
    }
  }

  // ==================== UNITS ====================
  private updateUnits(dt: number) {
    const carrierSameTickStagger = new Map<number, number>();
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (u.hp <= 0) continue;
      const def = UNIT_DEFS[u.defId];
      const ownerPlayer = this.getPlayer(u.owner);
      if (!ownerPlayer) continue;

      u.animTime += dt;
      if (u.hitFlashTimer > 0) u.hitFlashTimer = Math.max(0, u.hitFlashTimer - dt);
      if (u.shieldFlashTimer > 0) u.shieldFlashTimer = Math.max(0, u.shieldFlashTimer - dt);
      if (u.attackTimer > 0) u.attackTimer = Math.max(0, u.attackTimer - dt);
      if (u.attackAnimTimer > 0) u.attackAnimTimer = Math.max(0, u.attackAnimTimer - dt);
      if ((u.healAnimTimer ?? 0) > 0) {
        u.healAnimTimer = Math.max(0, (u.healAnimTimer ?? 0) - dt);
        if (u.healAnimTimer === 0) u.healTargets = undefined;
      }
      if ((u.roarAnimTimer ?? 0) > 0) u.roarAnimTimer = Math.max(0, (u.roarAnimTimer ?? 0) - dt);
      if (u.slowTimer > 0) u.slowTimer = Math.max(0, u.slowTimer - dt);
      if (u.healTimer > 0) u.healTimer = Math.max(0, u.healTimer - dt);
      if (u.abilityTimer > 0) u.abilityTimer = Math.max(0, u.abilityTimer - dt);
      if ((u.ability2Timer ?? 0) > 0) u.ability2Timer = Math.max(0, (u.ability2Timer ?? 0) - dt);
      if ((u.dazedTimer ?? 0) > 0) {
        u.dazedTimer = Math.max(0, (u.dazedTimer ?? 0) - dt);
        if (u.dazedTimer === 0 && u.dazedOrigOwner !== undefined) {
          const prevOwner = u.owner;
          u.owner = u.dazedOrigOwner;
          u.dazedOrigOwner = undefined;
          u.order = 'idle';
          u.targetEntityId = null;
          u.targetResourceId = null;
          u.path = [];
          u.vx = 0;
          u.vy = 0;
          this.recomputeSupply(prevOwner);
          this.recomputeSupply(u.owner);
          this.updateAllFogs();
          this.pushFloatingText({
            x: u.x,
            y: u.y - 16,
            text: 'Daze ended',
            color: '#f472b6',
            life: 0.9,
            maxLife: 0.9,
          });
        }
      }
      if ((u.disabledTimer ?? 0) > 0) u.disabledTimer = Math.max(0, (u.disabledTimer ?? 0) - dt);
      if ((u.stunTimer ?? 0) > 0) u.stunTimer = Math.max(0, (u.stunTimer ?? 0) - dt);
      if ((u.unburrowBoostTimer ?? 0) > 0) u.unburrowBoostTimer = Math.max(0, (u.unburrowBoostTimer ?? 0) - dt);
      if ((u.sprayAnimTimer ?? 0) > 0) u.sprayAnimTimer = Math.max(0, (u.sprayAnimTimer ?? 0) - dt);
      if (u.defId === 'm_porcupine') {
        const curSpikes = u.spikes ?? 16;
        const regenTime = (this.getPlayer(u.owner)?.upgrades['m_porcupine_quills'] ?? 0) > 0 ? 5 : 8;
        if (curSpikes < 16) {
          u.spikeRegenTimer = (u.spikeRegenTimer ?? 0) + dt;
          while (u.spikeRegenTimer >= regenTime && (u.spikes ?? 0) < 16) {
            u.spikeRegenTimer -= regenTime;
            u.spikes = Math.min(16, (u.spikes ?? 0) + 1);
          }
          if ((u.spikes ?? 0) >= 16) {
            u.spikeRegenTimer = 0;
          }
        } else {
          u.spikeRegenTimer = 0;
        }
      }
      if (u.cloakTimer > 0) {
        u.cloakTimer = Math.max(0, u.cloakTimer - dt);
        if (u.cloakTimer === 0) {
          u.cloakSourceId = undefined;
          u.cloakMaxTimer = undefined;
        }
      }
      if ((u.flightTimer ?? 0) > 0) {
        u.flightTimer = Math.max(0, (u.flightTimer ?? 0) - dt);
        if (u.flightTimer === 0) {
          const canSwim = Boolean(def.isSwimmer);
          const landedOnRock = u.defId === 'r_draco' && this.isPlayableRockTile(u.x, u.y);
          if (!landedOnRock && !this.isSpawnSpotPassable(u.x, u.y, false, canSwim, def.size)) {
            const safePt = this.findFreeSpawnPoint(u.x, u.y, false, canSwim, def.size);
            u.x = safePt.x;
            u.y = safePt.y;
          }
          u.path = [];
          this.resolveUnitObstacles(u, def);
          this.pushParticleAt(u.x, u.y, {
            x: u.x,
            y: u.y,
            vx: 0,
            vy: 0,
            size: 18,
            color: '#fbbf24',
            alpha: 0.75,
            life: 0.24,
            maxLife: 0.24,
            kind: 'ring',
          });
        }
      }
      if (u.roarBuffTimer > 0) u.roarBuffTimer = Math.max(0, u.roarBuffTimer - dt);

      if (u.poisonTimer > 0) {
        u.poisonTimer -= dt;
        u.hp -= u.poisonDps * dt;
        if (Math.random() < 0.25) {
          this.pushParticleAt(
            u.x,
            u.y,
            {
              x: u.x + (Math.random() - 0.5) * 12,
              y: u.y - 4 + (Math.random() - 0.5) * 10,
              vx: (Math.random() - 0.5) * 14,
              vy: -18 - Math.random() * 14,
              size: 3,
              color: Math.random() < 0.5 ? '#84cc16' : '#a3e635',
              alpha: 0.9,
              life: 0.45,
              maxLife: 0.45,
              kind: 'poison',
            },
            u.cloakTimer > 0 || u.isBurrowed ? u.owner : undefined
          );
        }
        if (u.hp <= 0) {
          this.killUnit(u, u.poisonSourceOwner, u.poisonSourceUnitId);
          continue;
        }
      }

      if (
        u.maxShield > 0 &&
        u.shield < u.maxShield &&
        this.timeElapsed - Math.max(u.lastDamagedAt, u.lastCombatAt ?? -20) >= 15
      ) {
        const stronger = (ownerPlayer.upgrades['r_stronger_skin'] ?? 0) > 0;
        const regenRate = stronger ? 6 * 1.35 : 6;
        u.shield = Math.min(u.maxShield, u.shield + regenRate * dt);
      }

      if (def.isHealer && (u.disabledTimer ?? 0) <= 0 && (u.stunTimer ?? 0) <= 0 && u.order !== 'stopped') {
        const quick = (ownerPlayer.upgrades['m_bat_heal'] ?? 0) > 0;
        const maxEnergy = 100;
        const regenRate = quick ? 3.4 : 2.2;
        u.healEnergy = Math.min(maxEnergy, (u.healEnergy ?? maxEnergy) + regenRate * dt);
        u.healRestTimer = 0;
        const healCost = quick ? 7 : 8;
        if (u.healTimer <= 0 && (u.healEnergy ?? maxEnergy) >= healCost) {
          const healRange = 3.5 * 32 + 12;
          const injured = this.units
            .filter(
              (ally) =>
                ally.id !== u.id &&
                this.areAllies(u.owner, ally.owner) &&
                ally.hp > 0 &&
                !ally.transportId &&
                ally.hp < ally.maxHp &&
                Math.hypot(ally.x - u.x, ally.y - u.y) <= healRange
            )
            .sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)
            .slice(0, 1);
          if (injured.length > 0) {
            u.healEnergy = Math.max(0, (u.healEnergy ?? maxEnergy) - healCost);
            const healAmt = quick ? 17 : 12;
            u.healAnimTimer = 0.45;
            u.healTargets = injured.map((ally) => ({ x: ally.x, y: ally.y }));
            for (const ally of injured) {
              ally.hp = Math.min(ally.maxHp, ally.hp + healAmt);
              for (let k = 0; k < 3; k++) {
                this.pushParticleAt(ally.x, ally.y, {
                  x: ally.x + (Math.random() - 0.5) * 10,
                  y: ally.y - 6,
                  vx: (Math.random() - 0.5) * 14,
                  vy: -20,
                  size: 2.5,
                  color: k === 0 ? '#fca5a5' : '#ef4444',
                  alpha: 1,
                  life: 0.4,
                  maxLife: 0.4,
                  kind: 'spark',
                });
              }
            }
            u.healTimer = quick ? 0.85 : 1.05;
          }
        }
      }

      if (u.transportId != null) {
        const carrier = this.units.find(
          (x) => x.id === u.transportId && x.hp > 0 && x.defId === 'm_elephant'
        );
        if (carrier) {
          const aliveCargo = carrier.cargoUnitIds
            .map((cid) => this.units.find((x) => x.id === cid && x.hp > 0))
            .filter((x): x is Unit => Boolean(x));
          const seatIdx = Math.max(0, aliveCargo.findIndex((x) => x.id === u.id));
          const seatPos = this.getElephantSeatWorldPos(carrier, seatIdx, Math.max(1, aliveCargo.length));
          u.x = seatPos.x;
          u.y = seatPos.y;
          u.vx = 0;
          u.vy = 0;
          u.isWorking = false;

          if (
            def.isRanged &&
            def.attackDamage > 0 &&
            def.projectileStyle &&
            u.cloakTimer <= 0 &&
            (u.disabledTimer ?? 0) <= 0 &&
            (u.stunTimer ?? 0) <= 0
          ) {
            const pUp = ownerPlayer.upgrades;
            let cdMult = 1.0;
            if (u.defId === 'm_monkey' && (pUp['m_hurl'] ?? 0) > 0) cdMult *= 0.78;
            if (u.roarBuffTimer > 0) cdMult *= 0.8;
            const atkCooldown = def.attackCooldown * cdMult;
            const effRange = this.getUnitAttackRange(u, def);
            const canAir = canUnitDefHitAir(def);
            const checkRockLos = !this.isUnitAirborne(u, def) && !this.isLobberUnitDefId(u.defId);

            const siblingTargetCounts = new Map<number, number>();
            for (const sib of aliveCargo) {
              if (sib.id !== u.id && sib.targetEntityId != null) {
                siblingTargetCounts.set(sib.targetEntityId, (siblingTargetCounts.get(sib.targetEntityId) ?? 0) + 1);
              }
            }

            let target: {
              id: number;
              kind: 'unit' | 'building';
              x: number;
              y: number;
              radius: number;
            } | null = null;

            if (carrier.order === 'attackTarget' && carrier.attackFocused && carrier.targetEntityId != null) {
              const fu = this.units.find(
                (eu) =>
                  eu.id === carrier.targetEntityId &&
                  !this.areAllies(u.owner, eu.owner) &&
                  eu.hp > 0 &&
                  !eu.isBurrowed &&
                  eu.cloakTimer <= 0 &&
                  eu.transportId == null &&
                  (canAir || !this.isUnitAirborne(eu))
              );
              if (fu) {
                const rad = UNIT_DEFS[fu.defId].size;
                const d = Math.hypot(fu.x - u.x, fu.y - u.y);
                const endAllow = this.isDracoPerchedOnRock(fu)
                  ? { tx: Math.floor(fu.x / TILE_SIZE), ty: Math.floor(fu.y / TILE_SIZE) }
                  : undefined;
                if (
                  Math.max(0, d - rad) <= effRange &&
                  (!checkRockLos ||
                    this.isUnitAirborne(fu) ||
                    this.hasRockLineOfSight(u.x, u.y, fu.x, fu.y, undefined, endAllow))
                ) {
                  target = { id: fu.id, kind: 'unit', x: fu.x, y: fu.y, radius: rad };
                }
              } else {
                const fb = this.buildings.find(
                  (eb) => eb.id === carrier.targetEntityId && !this.areAllies(u.owner, eb.owner) && eb.hp > 0
                );
                if (fb) {
                  const edge = this.closestPointOnBuilding(fb, u.x, u.y);
                  if (
                    Math.max(0, edge.dist - 8) <= effRange &&
                    (!checkRockLos || this.hasRockLineOfSight(u.x, u.y, edge.px, edge.py))
                  ) {
                    target = { id: fb.id, kind: 'building', x: edge.px, y: edge.py, radius: 8 };
                  }
                }
              }
            }

            if (!target) {
              target = this.findMountedEnemyTarget(
                u.owner,
                u,
                def,
                effRange,
                canAir,
                checkRockLos,
                siblingTargetCounts
              );
            }

            u.targetEntityId = target ? target.id : null;
            if (target) {
              u.facing = Math.atan2(target.y - u.y, target.x - u.x);
              if (u.attackTimer <= 0) {
                const sameTickCount = carrierSameTickStagger.get(carrier.id) ?? 0;
                const lastShot = this.lastCarrierShotAt.get(carrier.id) ?? -999;
                const sinceLast = this.timeElapsed - lastShot;
                const minInterval = 0.14;
                if (sameTickCount > 0 || sinceLast < minInterval) {
                  const waitNeeded = Math.max(minInterval * (sameTickCount + 1), minInterval - Math.max(0, sinceLast));
                  u.attackTimer = Math.min(atkCooldown * 0.72, waitNeeded);
                  carrierSameTickStagger.set(carrier.id, sameTickCount + 1);
                } else {
                  this.lastCarrierShotAt.set(carrier.id, this.timeElapsed);
                  carrierSameTickStagger.set(carrier.id, 1);
                  this.performUnitAttack(u, def, target, atkCooldown);
                }
              }
            } else if ((u.attackAnimTimer ?? 0) <= 0) {
              u.facing = carrier.facing;
            }
          } else {
            u.targetEntityId = null;
            u.facing = carrier.facing;
          }
          continue;
        }
        const sightPost = this.buildings.find(
          (b) => b.id === u.transportId && b.hp > 0 && b.defId === 'm_sightpost' && b.garrisonUnitId === u.id
        );
        if (sightPost) {
          u.x = sightPost.x;
          u.y = sightPost.y;
          u.vx = 0;
          u.vy = 0;
          u.isWorking = false;
          const pUp = ownerPlayer.upgrades;
          let cdMult = 1.0;
          if (u.defId === 'm_monkey' && (pUp['m_hurl'] ?? 0) > 0) cdMult *= 0.78;
          if (u.roarBuffTimer > 0) cdMult *= 0.8;

          let dmg = def.attackDamage;
          let splash = def.splashRadius;
          let poisonDps = def.poisonDps;
          dmg = Math.round(dmg * this.getPackBondMultiplier(u));
          if (u.roarBuffTimer > 0) dmg = Math.round(dmg * 1.25);
          if (u.defId === 'i_wasp' && (pUp['i_venom'] ?? 0) > 0) dmg += 20;
          else if (u.defId === 'r_cobra' && (pUp['r_mamba'] ?? 0) > 0) poisonDps = 5;
          else if (u.defId === 'r_komodo' && (pUp['r_jaws'] ?? 0) > 0) {
            dmg += 14;
            poisonDps += 4;
          } else if (u.defId === 'm_wolf' && (pUp['m_fangs'] ?? 0) > 0) dmg += 3;
          else if (u.defId === 'm_elephant' && (pUp['m_howdah'] ?? 0) > 0) splash += 18;
          const vetMult = this.getVeteranDamageMultiplier(u);
          if (vetMult > 1) dmg = Math.round(dmg * vetMult);

          const towerRange = this.getUnitAttackRange(u, def) + 72;
          const canAir = canUnitDefHitAir(def);
          let target: { id: number; kind: 'unit' | 'building'; x: number; y: number; radius: number; dist: number; hitDist: number } | null = null;
          const checkTowerRockLos = !this.isUnitAirborne(u, def) && !this.isLobberUnitDefId(u.defId);
          if (sightPost.focusTargetId != null) {
            const fu = this.units.find(
              (eu) =>
                eu.id === sightPost.focusTargetId &&
                !this.areAllies(u.owner, eu.owner) &&
                eu.hp > 0 &&
                !eu.isBurrowed &&
                eu.cloakTimer <= 0 &&
                eu.transportId == null &&
                (canAir || !this.isUnitAirborne(eu))
            );
            if (fu) {
              const rad = UNIT_DEFS[fu.defId].size;
              const d = Math.hypot(fu.x - sightPost.x, fu.y - sightPost.y);
              const hitDist = Math.max(0, d - rad);
              const endAllow = this.isDracoPerchedOnRock(fu)
                ? { tx: Math.floor(fu.x / TILE_SIZE), ty: Math.floor(fu.y / TILE_SIZE) }
                : undefined;
              if (
                hitDist <= towerRange &&
                (!checkTowerRockLos ||
                  this.isUnitAirborne(fu) ||
                  this.hasRockLineOfSight(sightPost.x, sightPost.y, fu.x, fu.y, undefined, endAllow))
              ) {
                target = { id: fu.id, kind: 'unit', x: fu.x, y: fu.y, radius: rad, dist: d, hitDist };
              }
            } else {
              const fb = this.buildings.find(
                (eb) => eb.id === sightPost.focusTargetId && !this.areAllies(u.owner, eb.owner) && eb.hp > 0
              );
              if (fb) {
                const edge = this.closestPointOnBuilding(fb, sightPost.x, sightPost.y);
                const hitDist = Math.max(0, edge.dist - 8);
                if (
                  hitDist <= towerRange &&
                  (!checkTowerRockLos || this.hasRockLineOfSight(sightPost.x, sightPost.y, edge.px, edge.py))
                ) {
                  target = {
                    id: fb.id,
                    kind: 'building',
                    x: edge.px,
                    y: edge.py,
                    radius: 8,
                    dist: edge.dist,
                    hitDist,
                  };
                }
              } else {
                sightPost.focusTargetId = null;
              }
            }
          }
          if (!target) {
            target = this.findNearestEnemyTarget(
              u.owner,
              sightPost.x,
              sightPost.y,
              towerRange,
              canAir,
              u,
              def
            );
          }

          if (target && (u.disabledTimer ?? 0) <= 0) {
            u.facing = Math.atan2(target.y - sightPost.y, target.x - sightPost.x);
            const hasAmmo = u.defId !== 'm_porcupine' || (u.spikes ?? 16) > 0;
            if (hasAmmo && u.attackTimer <= 0) {
              if (u.defId === 'm_porcupine') {
                u.spikes = Math.max(0, (u.spikes ?? 16) - 1);
              }
              u.attackTimer = def.attackCooldown * cdMult;
              u.attackAnimDuration = 0.34;
              u.attackAnimTimer = 0.34;
              u.attackTargetX = target.x;
              u.attackTargetY = target.y;
              u.lastCombatAt = this.timeElapsed;
              const style: ProjectileStyle = def.projectileStyle ?? 'stone';
              const isSilkSlow = u.defId === 'i_tarantula' && (pUp['i_silk'] ?? 0) > 0;
              const slow = Boolean(def.slowOnHit) || isSilkSlow;
              const slowFactor = def.slowFactor ?? (isSilkSlow ? 0.72 : 0.55);
              const scatter = u.defId === 'i_beetle' && (pUp['i_splatter'] ?? 0) > 0;
              this.spawnProjectile(
                u.owner,
                style,
                sightPost.x,
                sightPost.y - 24,
                target.id,
                target.x,
                target.y,
                dmg,
                1,
                poisonDps,
                def.poisonDuration,
                splash,
                slow,
                scatter,
                false,
                u.id,
                u.defId,
                slowFactor,
                false,
                0,
                style === 'dung'
              );
              this.pushSpatialSound(sightPost.x, sightPost.y, { kind: 'unitAttack', defId: u.defId, style, race: u.race });
            }
          }
          continue;
        }
        const safePt = this.findFreeSpawnPoint(
          u.x,
          u.y,
          false,
          Boolean(def.isSwimmer),
          def.size,
          u.owner
        );
        u.transportId = null;
        u.x = safePt.x;
        u.y = safePt.y;
        u.order = 'idle';
        u.vx = 0;
        u.vy = 0;
      }

      if ((u.cocoonTimer ?? 0) > 0) {
        u.cocoonTimer = Math.max(0, (u.cocoonTimer ?? 0) - (this.testMode && u.owner === 0 ? dt * 60 : dt));
        u.vx = 0;
        u.vy = 0;
        u.isWorking = false;
        u.order = 'idle';
        if (u.cocoonTimer <= 0) {
          const bfDef = UNIT_DEFS['i_butterfly'];
          u.defId = 'i_butterfly';
          u.cocoonTimer = undefined;
          u.cocoonMaxTimer = undefined;
          u.maxHp = bfDef.hp;
          u.hp = bfDef.hp;
          u.shield = bfDef.shield;
          u.maxShield = bfDef.shield;
          u.abilityTimer = 0;
          u.ability2Timer = 0;
          u.order = 'idle';
          u.targetEntityId = null;
          u.path = [];
          this.recomputeSupply(u.owner);
          this.updateAllFogs();
          this.pushParticleAt(u.x, u.y, {
            x: u.x,
            y: u.y,
            vx: 0,
            vy: 0,
            size: 38,
            color: '#f472b6',
            alpha: 0.95,
            life: 0.45,
            maxLife: 0.45,
            kind: 'ring',
          });
          for (let k = 0; k < 14; k++) {
            const ang = (k / 14) * Math.PI * 2;
            this.pushParticleAt(u.x, u.y, {
              x: u.x,
              y: u.y,
              vx: Math.cos(ang) * (40 + Math.random() * 45),
              vy: Math.sin(ang) * (40 + Math.random() * 45) - 12,
              size: 3.2,
              color: k % 3 === 0 ? '#f472b6' : k % 3 === 1 ? '#fde047' : '#38bdf8',
              alpha: 1,
              life: 0.55,
              maxLife: 0.55,
              kind: 'spark',
            });
          }
          this.pushFloatingText({
            x: u.x,
            y: u.y - 18,
            text: 'Butterfly Hatched!',
            color: '#fde047',
            life: 1.4,
            maxLife: 1.4,
          });
          this.pushSpatialSound(u.x, u.y, { kind: 'unitProduce', defId: 'i_butterfly', race: u.race });
        }
        continue;
      }

      if (u.isBurrowed) {
        u.vx = 0;
        u.vy = 0;
        continue;
      }

      if (u.defId === 'm_mole' && u.burrowState === 'burrowing') {
        const stepDt = this.testMode && u.owner === 0 ? dt * 3 : dt;
        const prevTimer = u.burrowTimer ?? 0;
        u.burrowTimer = Math.max(0, prevTimer - stepDt);
        if (Math.floor(prevTimer * 4) !== Math.floor(u.burrowTimer * 4) && u.burrowTimer > 0) {
          const ang = Math.random() * Math.PI * 2;
          this.pushParticleAt(u.x, u.y, {
            x: u.x + Math.cos(ang) * 5,
            y: u.y + 4,
            vx: Math.cos(ang) * 26,
            vy: Math.sin(ang) * 12 - 18,
            size: 2.8,
            color: Math.random() < 0.5 ? '#78350f' : '#a16207',
            alpha: 0.85,
            life: 0.28,
            maxLife: 0.28,
            kind: 'smoke',
          });
        }
        if (u.burrowTimer <= 0) {
          u.burrowState = 'burrowed';
          u.burrowTimer = 0;
          u.isBurrowed = true;
          this.pushParticleAt(u.x, u.y, {
            x: u.x,
            y: u.y + 3,
            vx: 0,
            vy: 0,
            size: 20,
            color: '#a16207',
            alpha: 0.9,
            life: 0.3,
            maxLife: 0.3,
            kind: 'ring',
          });
          for (let k = 0; k < 8; k++) {
            const ang = (k / 8) * Math.PI * 2 + Math.random() * 0.3;
            const spd = 24 + Math.random() * 38;
            this.pushParticleAt(u.x, u.y, {
              x: u.x + Math.cos(ang) * 5,
              y: u.y + 4,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd * 0.5 - (18 + Math.random() * 18),
              size: 3.0,
              color: k % 2 === 0 ? '#451a03' : '#78350f',
              alpha: 0.95,
              life: 0.32,
              maxLife: 0.32,
              kind: 'smoke',
            });
          }
          this.pushFloatingText(
            {
              x: u.x,
              y: u.y - 16,
              text: 'BURROWED!',
              color: '#fde047',
              life: 0.8,
              maxLife: 0.8,
            },
            u.owner
          );
        }
        u.vx = 0;
        u.vy = 0;
        u.isWorking = false;
        u.order = 'idle';
        u.targetEntityId = null;
        u.path = [];
        continue;
      }

      if (u.defId === 'r_tortoise' && u.siegeState && u.siegeState !== 'none') {
        if (u.siegeState === 'entering' || u.siegeState === 'exiting') {
          const stepDt = this.testMode && u.owner === 0 ? dt * 3 : dt;
          u.siegeTimer = Math.max(0, (u.siegeTimer ?? 0) - stepDt);
          if (u.siegeTimer <= 0) {
            if (u.siegeState === 'entering') {
              u.siegeState = 'sieged';
              u.siegeTimer = 0;
              this.pushParticleAt(u.x, u.y, {
                x: u.x,
                y: u.y + 4,
                vx: 0,
                vy: 0,
                size: 28,
                color: '#4ade80',
                alpha: 0.92,
                life: 0.34,
                maxLife: 0.34,
                kind: 'ring',
              });
              this.pushFloatingText(
                {
                  x: u.x,
                  y: u.y - 22,
                  text: 'SHELL SIEGED! (+10 ARMOR)',
                  color: '#86efac',
                  life: 0.95,
                  maxLife: 0.95,
                },
                u.owner
              );
            } else {
              u.siegeState = 'none';
              u.siegeTimer = 0;
              this.pushParticleAt(u.x, u.y, {
                x: u.x,
                y: u.y + 4,
                vx: 0,
                vy: 0,
                size: 22,
                color: '#e2e8f0',
                alpha: 0.85,
                life: 0.26,
                maxLife: 0.26,
                kind: 'ring',
              });
            }
          }
        }
        u.vx = 0;
        u.vy = 0;
        u.isWorking = false;
        u.order = 'idle';
        u.targetEntityId = null;
        u.path = [];
        continue;
      }

      const pUpgrades = ownerPlayer.upgrades;
      let speedMult = 1.0;
      let cdMult = 1.0;

      if (u.defId === 'i_swarmer' && (pUpgrades['i_quickness'] ?? 0) > 0) {
        speedMult *= 1.25;
      } else if (u.defId === 'i_dragonfly' && (pUpgrades['i_wings'] ?? 0) > 0) {
        speedMult *= 5.0 / 3.8;
      } else if (u.defId === 'i_mantis' && (pUpgrades['i_scythes'] ?? 0) > 0) {
        cdMult *= 1.2 / 1.8;
      } else if (u.defId === 'm_monkey' && (pUpgrades['m_hurl'] ?? 0) > 0) {
        cdMult *= 0.78;
      }
      if (u.roarBuffTimer > 0) {
        cdMult *= 0.8;
      }

      if (u.slowTimer > 0) {
        speedMult *= u.slowFactor ?? 0.55;
      }

      for (const ge of this.groundEffects) {
        if (ge.kind === 'web' && !this.areAllies(ge.owner, u.owner)) {
          if (Math.hypot(u.x - ge.x, u.y - ge.y) <= ge.radius + def.size) {
            speedMult *= 0.25;
            break;
          }
        }
      }

      if ((u.flightTimer ?? 0) > 0) {
        if (u.defId === 'r_draco') {
          speedMult *= (pUpgrades['r_glide'] ?? 0) > 0 ? 3.4 / def.displaySpeed : 1.0;
        } else {
          speedMult *= 1.15;
        }
      }

      if (u.defId === 'm_skunk' && (u.sprayAnimTimer ?? 0) > 0.15) {
        u.vx = 0;
        u.vy = 0;
        continue;
      }

      if ((u.attackWindupTimer ?? 0) > 0) {
        if (
          u.hp <= 0 ||
          u.cloakTimer > 0 ||
          (u.disabledTimer ?? 0) > 0 ||
          (u.stunTimer ?? 0) > 0 ||
          u.transportId != null
        ) {
          u.attackWindupTimer = 0;
          u.windupTargetId = null;
        } else {
          u.vx = 0;
          u.vy = 0;
          u.attackWindupTimer = Math.max(0, (u.attackWindupTimer ?? 0) - dt);
          if (u.attackWindupTimer === 0 && u.defId === 'r_devil') {
            this.fireHornedLizardBloodJets(u, def);
          }
          continue;
        }
      }

      if (def.isCharge) {
        if ((u.disabledTimer ?? 0) > 0 || (u.stunTimer ?? 0) > 0) {
          u.isCharging = false;
        } else if (!u.isCharging && !u.chargeReady && this.timeElapsed - (u.lastCombatAt ?? -999) >= 3.5) {
          u.chargeReady = true;
        }
        if (u.isCharging) {
          speedMult *= 1.9;
        }
      }

      const moveSpeed = def.speed * speedMult;
      const atkCooldown = def.attackCooldown * cdMult;

      if ((u.leapTimer ?? 0) > 0) {
        u.leapTimer = Math.max(0, (u.leapTimer ?? 0) - dt);
        const isSwoop = u.leapKind === 'swoop';
        const isKnockback = u.leapKind === 'knockback';
        const dur = Math.max(0.1, u.leapDuration ?? (isSwoop ? 0.28 : isKnockback ? 0.42 : 0.44));
        const progress = 1 - u.leapTimer / dur;
        const ease = isKnockback ? progress * (2 - progress) : progress * (2 - progress);
        const sx = u.leapStartX ?? u.x;
        const sy = u.leapStartY ?? u.y;
        const ex = u.leapEndX ?? u.x;
        const ey = u.leapEndY ?? u.y;
        u.x = sx + (ex - sx) * ease;
        u.y = sy + (ey - sy) * ease;
        u.vx = 0;
        u.vy = 0;
        if (Math.random() < (isKnockback ? 0.5 : 0.6)) {
          const arcY = isSwoop
            ? Math.max(0, 1 - progress) * 16
            : Math.sin(progress * Math.PI) * (isKnockback ? 38 : 26);
          this.pushParticleAt(u.x, u.y, {
            x: u.x + (Math.random() - 0.5) * 10,
            y: u.y - arcY,
            vx: (Math.random() - 0.5) * 28,
            vy: isSwoop ? 6 : -10 - Math.random() * 16,
            size: isSwoop || isKnockback ? 2.4 : 2.8,
            color: isKnockback
              ? Math.random() < 0.5
                ? '#fde68a'
                : '#d6d3d1'
              : isSwoop
              ? Math.random() < 0.5
                ? '#fbbf24'
                : '#fde68a'
              : Math.random() < 0.5
              ? '#a3e635'
              : '#fde047',
            alpha: 0.9,
            life: 0.22,
            maxLife: 0.22,
            kind: isKnockback ? 'smoke' : 'spark',
          });
        }
        if (u.leapTimer === 0) {
          const landedKind = u.leapKind;
          u.leapKind = undefined;
          this.resolveUnitObstacles(u, def);
          if (landedKind === 'knockback') {
            this.pushParticleAt(u.x, u.y, {
              x: u.x,
              y: u.y + 4,
              vx: 0,
              vy: 0,
              size: Math.max(18, def.size + 4),
              color: '#d6d3d1',
              alpha: 0.72,
              life: 0.24,
              maxLife: 0.24,
              kind: 'ring',
            });
            for (let k = 0; k < 6; k++) {
              const ang = (k / 6) * Math.PI * 2 + Math.random() * 0.4;
              this.pushParticleAt(u.x, u.y, {
                x: u.x,
                y: u.y + 4,
                vx: Math.cos(ang) * 58,
                vy: Math.sin(ang) * 42 - 10,
                size: 2.6,
                color: k % 2 === 0 ? '#a8a29e' : '#fef3c7',
                alpha: 0.9,
                life: 0.25,
                maxLife: 0.25,
                kind: 'smoke',
              });
            }
            u.leapTargetId = undefined;
            continue;
          }
          const target = this.getEntityById(u.leapTargetId ?? null);
          const isSelfSwoop = Boolean(
            isSwoop &&
              target &&
              target.owner === u.owner &&
              u.order === 'attackTarget' &&
              u.targetEntityId === target.id
          );
          if (target && (!this.areAllies(target.owner, u.owner) || isSelfSwoop)) {
            u.facing = Math.atan2(target.y - u.y, target.x - u.x);
            let pounceDmg = Math.round(def.attackDamage * 2);
            if (u.roarBuffTimer > 0) pounceDmg = Math.round(pounceDmg * 1.25);
            const vetMult = this.getVeteranDamageMultiplier(u);
            if (vetMult > 1) pounceDmg = Math.round(pounceDmg * vetMult);
            this.applyDamageToEntity(
              target.id,
              pounceDmg,
              def.poisonDps,
              def.poisonDuration,
              u.owner,
              u.id,
              true,
              0,
              0.55,
              isSelfSwoop
            );
            u.lastCombatAt = this.timeElapsed;
            u.attackAnimDuration = isSwoop ? 0.26 : 0.36;
            u.attackAnimTimer = isSwoop ? 0.26 : 0.36;
            u.attackTimer = atkCooldown;
            u.order = 'attackTarget';
            u.targetEntityId = target.id;
            this.pushParticleAt(target.x, target.y, {
              x: target.x,
              y: target.y,
              vx: 0,
              vy: 0,
              size: isSwoop ? 24 : 34,
              color: isSwoop ? '#fbbf24' : '#a3e635',
              alpha: 0.95,
              life: 0.26,
              maxLife: 0.26,
              kind: 'ring',
            });
            const sparkCount = isSwoop ? 6 : 8;
            for (let k = 0; k < sparkCount; k++) {
              const ang = (k / sparkCount) * Math.PI * 2;
              this.pushParticleAt(target.x, target.y, {
                x: target.x,
                y: target.y,
                vx: Math.cos(ang) * (isSwoop ? 72 : 95),
                vy: Math.sin(ang) * (isSwoop ? 72 : 95),
                size: isSwoop ? 2.6 : 3.2,
                color: isSwoop
                  ? k % 2 === 0
                    ? '#fbbf24'
                    : '#fef08a'
                  : k % 2 === 0
                  ? '#bef264'
                  : '#facc15',
                alpha: 1,
                life: 0.24,
                maxLife: 0.24,
                kind: 'spark',
              });
            }
            if (!isSwoop) {
              this.triggerShakeAt(u.x, u.y, 0.14, 2.8);
            }
            this.pushSpatialSound(u.x, u.y, { kind: 'unitAttack', defId: u.defId, style: 'melee', race: u.race });
          }
          u.leapTargetId = undefined;
        }
        continue;
      }

      if ((u.stunTimer ?? 0) > 0) {
        u.vx = 0;
        u.vy = 0;
        u.isWorking = false;
        if (def.isCharge) u.isCharging = false;
        continue;
      }

      this.processUnitOrder(u, def, moveSpeed, atkCooldown, dt);
    }

    for (let i = 0; i < this.units.length; i++) {
      const a = this.units[i];
      if (a.hp <= 0 || a.isBurrowed || a.transportId != null || (a.leapTimer ?? 0) > 0) continue;
      const defA = UNIT_DEFS[a.defId];
      const ra = defA.size;
      for (let j = i + 1; j < this.units.length; j++) {
        const b = this.units[j];
        if (b.hp <= 0 || b.isBurrowed || b.transportId != null || (b.leapTimer ?? 0) > 0) continue;
        if (!this.areAllies(a.owner, b.owner) && (a.cloakTimer > 0 || b.cloakTimer > 0)) continue;
        const defB = UNIT_DEFS[b.defId];
        if (this.isUnitAirborne(a, defA) !== this.isUnitAirborne(b, defB)) continue;
        if (this.isDracoPerchedOnRock(a) !== this.isDracoPerchedOnRock(b)) continue;
        // Actively working workers slip smoothly past friendly combat units so armies don't trap eco lines,
        // while workers physically collide and get in each other's way so spreading across bushes & HQs is faster.
        if (
          this.areAllies(a.owner, b.owner) &&
          Boolean(defA.isWorker) !== Boolean(defB.isWorker) &&
          ((defA.isWorker && a.order !== 'idle') || (defB.isWorker && b.order !== 'idle'))
        ) {
          continue;
        }
        const bothWorkers = Boolean(defA.isWorker && defB.isWorker);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const minDist = bothWorkers ? (ra + defB.size) * 0.76 : ra + defB.size;
        const distSq = dx * dx + dy * dy;
        if (distSq > 0.001 && distSq < minDist * minDist) {
          const dist = Math.sqrt(distSq);
          const overlap = (minDist - dist) * (bothWorkers ? 0.5 : 0.45);
          const nx = dx / dist;
          const ny = dy / dist;
          const aHarvesting = a.order === 'harvest' && a.harvestTimer > 0;
          const bHarvesting = b.order === 'harvest' && b.harvestTimer > 0;
          const aSiege = this.isTortoiseSiegeLocked(a) || this.isButterflyDazeLocked(a);
          const bSiege = this.isTortoiseSiegeLocked(b) || this.isButterflyDazeLocked(b);
          const aAttacksB = this.isUnitAttackingUnit(a, defA, b, defB);
          const bAttacksA = this.isUnitAttackingUnit(b, defB, a, defA);
          let aMov = aSiege ? 0.05 : aHarvesting ? 0.12 : 0.5;
          let bMov = bSiege ? 0.05 : bHarvesting ? 0.12 : 0.5;
          if (aAttacksB && bAttacksA) {
            aMov = 0;
            bMov = 0;
          } else if (aAttacksB) {
            bMov = 0;
            aMov = aSiege ? 0 : 0.65;
          } else if (bAttacksA) {
            aMov = 0;
            bMov = bSiege ? 0 : 0.65;
          }
          a.x -= nx * overlap * aMov;
          a.y -= ny * overlap * aMov;
          b.x += nx * overlap * bMov;
          b.y += ny * overlap * bMov;
          if (bothWorkers) {
            const sign = a.id < b.id ? 1 : -1;
            const slip = Math.min(1.6, overlap * 0.35) * sign;
            if (!aHarvesting) {
              a.x += -ny * slip;
              a.y += nx * slip;
            }
            if (!bHarvesting) {
              b.x -= -ny * slip;
              b.y -= nx * slip;
            }
          }
        } else if (bothWorkers && distSq <= 0.001) {
          const sign = a.id < b.id ? 1 : -1;
          a.x -= 0.75 * sign;
          b.x += 0.75 * sign;
        }
      }
      this.resolveUnitObstacles(a, defA);
    }

    for (const el of this.units) {
      if (el.hp > 0 && el.defId === 'm_elephant' && el.cargoUnitIds.length > 0) {
        this.syncElephantRiderPositions(el);
      }
    }

    this.units = this.units.filter((u) => u.hp > 0);
  }

  private isUnitAttackingUnit(attacker: Unit, defAtk: UnitDef, target: Unit, defTgt: UnitDef): boolean {
    if (attacker.order === 'attackTarget' && attacker.targetEntityId === target.id) {
      return true;
    }
    if (target.lastAttackerId === attacker.id && this.timeElapsed - target.lastAttackedAt <= 1.25) {
      return true;
    }
    if (
      !this.areAllies(attacker.owner, target.owner) &&
      defAtk.attackDamage > 0 &&
      attacker.cloakTimer <= 0 &&
      attacker.order !== 'stopped' &&
      attacker.order !== 'move'
    ) {
      const dist = Math.hypot(target.x - attacker.x, target.y - attacker.y);
      if (dist - defTgt.size <= this.getUnitAttackRange(attacker, defAtk) + 12) {
        return true;
      }
    }
    return false;
  }

  private processUnitOrder(u: Unit, def: UnitDef, moveSpeed: number, atkCooldown: number, dt: number) {
    u.isWorking = false;

    const effAttackRange = this.getUnitAttackRange(u, def);

    if (u.order === 'stopped') {
      if (def.isCharge) u.isCharging = false;
      u.vx = 0;
      u.vy = 0;
      return;
    }

    if (u.order === 'idle' || u.order === 'hold') {
      if (u.order === 'hold' && def.isCharge) {
        u.isCharging = false;
      }
      if (def.isHealer && u.order === 'idle') {
        const hurtAlly = this.units.find(
          (ally) =>
            ally.id !== u.id &&
            this.areAllies(u.owner, ally.owner) &&
            ally.hp > 0 &&
            ally.hp < ally.maxHp &&
            Math.hypot(ally.x - u.x, ally.y - u.y) <= 220
        );
        const batEnergy = u.healEnergy ?? 100;
        if (hurtAlly && batEnergy >= 30) {
          const dAlly = Math.hypot(hurtAlly.x - u.x, hurtAlly.y - u.y);
          if (dAlly > 88) {
            this.stepMoveToward(u, hurtAlly.x, hurtAlly.y, moveSpeed, dt);
            return;
          }
        }
      }

      if (u.cloakTimer > 0 || (u.flightTimer ?? 0) > 0 || def.attackDamage <= 0) {
        u.vx = 0;
        u.vy = 0;
        return;
      }

      const workersOnly = Boolean(u.onlyAttackWorkers);
      const scanRange =
        u.order === 'hold'
          ? effAttackRange + 12
          : workersOnly
          ? Math.max(effAttackRange + 64, 110)
          : Math.max(effAttackRange + 95, def.isHealer ? 220 : 195);
      let enemy: ReturnType<GameSimulation['findBestCombatTarget']>;
      if (workersOnly) {
        enemy = this.findNearestEnemyTarget(u.owner, u.x, u.y, scanRange, canUnitDefHitAir(def), u, def, true);
      } else if (u.order === 'hold') {
        enemy = this.findNearestEnemyTarget(u.owner, u.x, u.y, scanRange, canUnitDefHitAir(def), u, def);
        if (!enemy || enemy.kind === 'building') {
          const holdRetaliate = this.findRetaliationTarget(u, def, effAttackRange);
          if (holdRetaliate && holdRetaliate.kind === 'unit') {
            enemy = holdRetaliate;
          }
        }
      } else {
        enemy = this.findBestCombatTarget(u, def, scanRange);
      }
      if (enemy) {
        const hitDist =
          enemy.kind === 'building'
            ? Math.max(0, enemy.dist - (def.isRanged ? 8 : 4))
            : Math.max(0, enemy.dist - enemy.radius);
        const canReachMeleeElevation = this.canUnitEngageAtElevation(u, def, enemy.kind, enemy.id);
        let effSpeed = moveSpeed;
        if (def.isCharge && u.chargeReady && !u.isCharging) {
          if (hitDist >= 3.5 * 32) {
            u.isCharging = true;
            u.chargeReady = false;
            effSpeed *= 1.9;
          } else {
            u.chargeReady = false;
          }
        }
        const canShootRockLos =
          !def.isRanged ||
          this.isUnitAirborne(u, def) ||
          this.isLobberUnitDefId(u.defId) ||
          this.hasUnitShotLineOfSight(u, enemy);
        if (hitDist <= effAttackRange && canReachMeleeElevation && canShootRockLos) {
          u.vx = 0;
          u.vy = 0;
          this.performUnitAttack(u, def, enemy, atkCooldown);
        } else if (u.order === 'idle' && (!def.isWorker || this.isSandbox)) {
          const movedOk =
            enemy.dist > 56
              ? this.followPathOrMove(u, enemy.x, enemy.y, effSpeed, dt)
              : this.stepMoveToward(u, enemy.x, enemy.y, effSpeed, dt);
          if (!movedOk) {
            u.vx = 0;
            u.vy = 0;
          }
        }
      } else {
        if (def.isCharge) u.isCharging = false;
        u.vx = 0;
        u.vy = 0;
      }
      return;
    }

    if (u.order === 'move') {
      if (def.isCharge) u.isCharging = false;
      const dist = Math.hypot(u.targetX - u.x, u.targetY - u.y);
      if (dist < 10 || !this.followPathOrMove(u, u.targetX, u.targetY, moveSpeed, dt)) {
        u.order = 'idle';
        u.path = [];
        u.vx = 0;
        u.vy = 0;
      }
      return;
    }

    if (u.order === 'patrol') {
      const canFight = u.cloakTimer <= 0 && def.attackDamage > 0 && (!def.isWorker || this.isSandbox);
      const enemy = canFight ? this.findBestCombatTarget(u, def, Math.max(effAttackRange + 150, 260)) : null;
      if (enemy) {
        if ((u.flightTimer ?? 0) > 0) {
          const swoopDist = enemy.kind === 'building' ? enemy.dist : enemy.dist - enemy.radius;
          if (swoopDist <= 52 && (u.disabledTimer ?? 0) <= 0) {
            this.startDracoSwoop(u, def, enemy);
          } else if (swoopDist > 52) {
            this.stepMoveToward(u, enemy.x, enemy.y, moveSpeed, dt);
          }
          return;
        }
        const hitDist =
          enemy.kind === 'building'
            ? Math.max(0, enemy.dist - (def.isRanged ? 8 : 4))
            : Math.max(0, enemy.dist - enemy.radius);
        const canReachMeleeElevation = this.canUnitEngageAtElevation(u, def, enemy.kind, enemy.id);
        let effSpeed = moveSpeed;
        if (def.isCharge && u.chargeReady && !u.isCharging) {
          if (hitDist >= 3.5 * 32) {
            u.isCharging = true;
            u.chargeReady = false;
            effSpeed *= 1.9;
          } else {
            u.chargeReady = false;
          }
        }
        const canShootRockLos =
          !def.isRanged ||
          this.isUnitAirborne(u, def) ||
          this.isLobberUnitDefId(u.defId) ||
          this.hasUnitShotLineOfSight(u, enemy);
        if (hitDist <= effAttackRange && canReachMeleeElevation && canShootRockLos) {
          u.vx = 0;
          u.vy = 0;
          this.performUnitAttack(u, def, enemy, atkCooldown);
        } else {
          const movedOk =
            enemy.dist > 56
              ? this.followPathOrMove(u, enemy.x, enemy.y, effSpeed, dt)
              : this.stepMoveToward(u, enemy.x, enemy.y, effSpeed, dt);
          if (!movedOk) {
            u.vx = 0;
            u.vy = 0;
          }
        }
        return;
      }
      if (def.isCharge) u.isCharging = false;
      const sx = u.patrolStartX ?? u.x;
      const sy = u.patrolStartY ?? u.y;
      const ex = u.patrolEndX ?? u.targetX;
      const ey = u.patrolEndY ?? u.targetY;
      if (Math.hypot(ex - sx, ey - sy) < 16) {
        u.order = 'idle';
        u.path = [];
        u.vx = 0;
        u.vy = 0;
        return;
      }
      const gx = u.patrolToEnd !== false ? ex : sx;
      const gy = u.patrolToEnd !== false ? ey : sy;
      if (Math.hypot(gx - u.x, gy - u.y) < 16) {
        u.patrolToEnd = u.patrolToEnd === false;
        u.path = [];
        u.stuckTimer = 0;
      } else if (!this.followPathOrMove(u, gx, gy, moveSpeed, dt)) {
        u.patrolToEnd = u.patrolToEnd === false;
        u.path = [];
        u.stuckTimer = 0;
        const altX = u.patrolToEnd !== false ? ex : sx;
        const altY = u.patrolToEnd !== false ? ey : sy;
        if (!this.followPathOrMove(u, altX, altY, moveSpeed, dt)) {
          u.order = 'idle';
          u.path = [];
          u.vx = 0;
          u.vy = 0;
        }
      }
      return;
    }

    if (u.order === 'attackMove') {
      const enemy =
        u.cloakTimer > 0 || def.attackDamage <= 0
          ? null
          : this.findBestCombatTarget(u, def, Math.max(effAttackRange + 150, 270));
      if (enemy) {
        if ((u.flightTimer ?? 0) > 0) {
          const swoopDist = enemy.kind === 'building' ? enemy.dist : enemy.dist - enemy.radius;
          if (swoopDist <= 52 && (u.disabledTimer ?? 0) <= 0) {
            this.startDracoSwoop(u, def, enemy);
          } else if (swoopDist > 52) {
            this.stepMoveToward(u, enemy.x, enemy.y, moveSpeed, dt);
          }
          return;
        }
        const hitDist =
          enemy.kind === 'building'
            ? Math.max(0, enemy.dist - (def.isRanged ? 8 : 4))
            : Math.max(0, enemy.dist - enemy.radius);
        const canReachMeleeElevation = this.canUnitEngageAtElevation(u, def, enemy.kind, enemy.id);
        let effSpeed = moveSpeed;
        if (def.isCharge && u.chargeReady && !u.isCharging) {
          if (hitDist >= 3.5 * 32) {
            u.isCharging = true;
            u.chargeReady = false;
            effSpeed *= 1.9;
          } else {
            u.chargeReady = false;
          }
        }
        const canShootRockLos =
          !def.isRanged ||
          this.isUnitAirborne(u, def) ||
          this.isLobberUnitDefId(u.defId) ||
          this.hasUnitShotLineOfSight(u, enemy);
        if (hitDist <= effAttackRange && canReachMeleeElevation && canShootRockLos) {
          u.vx = 0;
          u.vy = 0;
          this.performUnitAttack(u, def, enemy, atkCooldown);
        } else {
          const movedOk =
            enemy.dist > 56
              ? this.followPathOrMove(u, enemy.x, enemy.y, effSpeed, dt)
              : this.stepMoveToward(u, enemy.x, enemy.y, effSpeed, dt);
          if (!movedOk) {
            u.vx = 0;
            u.vy = 0;
          }
        }
        return;
      }
      if (def.isCharge) u.isCharging = false;
      const dist = Math.hypot(u.targetX - u.x, u.targetY - u.y);
      if (dist < 14) {
        u.order = 'idle';
        u.path = [];
        u.vx = 0;
        u.vy = 0;
      } else if (!this.followPathOrMove(u, u.targetX, u.targetY, moveSpeed, dt)) {
        const blockingBldg =
          def.attackDamage > 0
            ? this.findNearestEnemyTarget(u.owner, u.x, u.y, 440, canUnitDefHitAir(def), u, def)
            : null;
        if (blockingBldg) {
          this.stepMoveToward(u, blockingBldg.x, blockingBldg.y, moveSpeed, dt);
        } else {
          u.order = 'idle';
          u.path = [];
          u.vx = 0;
          u.vy = 0;
        }
      }
      return;
    }

    if (u.order === 'attackTarget') {
      if (u.cloakTimer > 0 || def.attackDamage <= 0) {
        if (def.isCharge) u.isCharging = false;
        u.order = 'idle';
        u.attackFocused = false;
        u.targetEntityId = null;
        u.vx = 0;
        u.vy = 0;
        return;
      }
      let target = this.getEntityById(u.targetEntityId);
      if (!u.attackFocused && !u.onlyAttackWorkers && target && target.kind === 'building') {
        const retaliate = this.findRetaliationTarget(u, def);
        if (retaliate && retaliate.kind === 'unit' && retaliate.id !== u.targetEntityId) {
          u.targetEntityId = retaliate.id;
          u.path = [];
          target = this.getEntityById(u.targetEntityId);
        }
      }
      if (!target || target.id === u.id) {
        if (def.isCharge) u.isCharging = false;
        u.order = 'idle';
        u.attackFocused = false;
        u.targetEntityId = null;
        return;
      }
      if (target.kind === 'unit') {
        const eu = this.units.find((x) => x.id === target.id);
        if (
          eu &&
          ((this.isUnitAirborne(eu) && !canUnitDefHitAir(def)) ||
            (!this.areAllies(target.owner, u.owner) && (eu.isBurrowed || eu.cloakTimer > 0)))
        ) {
          if (def.isCharge) u.isCharging = false;
          u.order = 'idle';
          u.targetEntityId = null;
          return;
        }
      }
      if (target.kind === 'obstacle') {
        const obs = (this.map.obstacles ?? []).find((x) => x.id === target.id && x.hp > 0);
        if (obs) {
          const edge = this.closestPointOnObstacle(obs, u.x, u.y);
          if ((u.flightTimer ?? 0) > 0) {
            if (edge.dist <= 54 && (u.disabledTimer ?? 0) <= 0) {
              this.startDracoSwoop(u, def, {
                id: obs.id,
                kind: 'obstacle',
                x: edge.px,
                y: edge.py,
                radius: 8,
              });
            } else if (edge.dist > 54) {
              this.stepMoveToward(u, edge.px, edge.py, moveSpeed, dt);
            }
            return;
          }
          const bPad = def.isRanged ? 8 : 4;
          const canReachObsElevation = this.canUnitEngageAtElevation(u, def, 'obstacle', obs.id);
          let effSpeed = moveSpeed;
          if (def.isCharge && u.chargeReady && !u.isCharging) {
            if (edge.dist >= 3.5 * 32) {
              u.isCharging = true;
              u.chargeReady = false;
              effSpeed *= 1.9;
            } else {
              u.chargeReady = false;
            }
          }
          const canShootRockLos =
            !def.isRanged ||
            this.isUnitAirborne(u, def) ||
            this.isLobberUnitDefId(u.defId) ||
            this.hasRockLineOfSight(u.x, u.y, edge.px, edge.py);
          if (edge.dist <= effAttackRange + bPad && canReachObsElevation && canShootRockLos) {
            u.vx = 0;
            u.vy = 0;
            this.performUnitAttack(u, def, { ...target, kind: 'obstacle', x: edge.px, y: edge.py }, atkCooldown);
          } else if (!this.followPathOrMove(u, edge.px + edge.nx * 10, edge.py + edge.ny * 10, effSpeed, dt)) {
            if (def.isCharge) u.isCharging = false;
            u.order = 'idle';
            u.targetEntityId = null;
            u.path = [];
            u.vx = 0;
            u.vy = 0;
          }
          return;
        }
      }
      if (target.kind === 'building') {
        const b = this.buildings.find((x) => x.id === target.id);
        if (b) {
          const edge = this.closestPointOnBuilding(b, u.x, u.y);
          if ((u.flightTimer ?? 0) > 0) {
            if (edge.dist <= 54 && (u.disabledTimer ?? 0) <= 0) {
              this.startDracoSwoop(u, def, {
                id: b.id,
                kind: 'building',
                x: edge.px,
                y: edge.py,
                radius: 8,
              });
            } else if (edge.dist > 54) {
              this.stepMoveToward(u, edge.px, edge.py, moveSpeed, dt);
            }
            return;
          }
          const bPad = def.isRanged ? 8 : 4;
          const canReachBldgElevation = this.canUnitEngageAtElevation(u, def, 'building', b.id);
          let effSpeed = moveSpeed;
          if (def.isCharge && u.chargeReady && !u.isCharging) {
            if (edge.dist >= 3.5 * 32) {
              u.isCharging = true;
              u.chargeReady = false;
              effSpeed *= 1.9;
            } else {
              u.chargeReady = false;
            }
          }
          const canShootRockLos =
            !def.isRanged ||
            this.isUnitAirborne(u, def) ||
            this.isLobberUnitDefId(u.defId) ||
            this.hasRockLineOfSight(u.x, u.y, edge.px, edge.py);
          if (edge.dist <= effAttackRange + bPad && canReachBldgElevation && canShootRockLos) {
            u.vx = 0;
            u.vy = 0;
            this.performUnitAttack(u, def, { ...target, x: edge.px, y: edge.py }, atkCooldown);
          } else if (!this.followPathOrMove(u, edge.px + edge.nx * 10, edge.py + edge.ny * 10, effSpeed, dt)) {
            if (def.isCharge) u.isCharging = false;
            u.order = 'idle';
            u.targetEntityId = null;
            u.path = [];
            u.vx = 0;
            u.vy = 0;
          }
          return;
        }
      }
      const dist = Math.hypot(target.x - u.x, target.y - u.y);
      if ((u.flightTimer ?? 0) > 0) {
        if (dist - target.radius <= 50 && (u.disabledTimer ?? 0) <= 0) {
          this.startDracoSwoop(u, def, target);
        } else if (dist - target.radius > 50) {
          this.stepMoveToward(u, target.x, target.y, moveSpeed, dt);
        }
        return;
      }
      const hitDist = Math.max(0, dist - target.radius);
      const canReachTargetElevation = this.canUnitEngageAtElevation(u, def, target.kind, target.id);
      let effSpeed = moveSpeed;
      if (def.isCharge && u.chargeReady && !u.isCharging) {
        if (hitDist >= 3.5 * 32) {
          u.isCharging = true;
          u.chargeReady = false;
          effSpeed *= 1.9;
        } else {
          u.chargeReady = false;
        }
      }
      const canShootRockLos =
        !def.isRanged ||
        this.isUnitAirborne(u, def) ||
        this.isLobberUnitDefId(u.defId) ||
        this.hasUnitShotLineOfSight(u, target);
      if (dist <= effAttackRange + target.radius && canReachTargetElevation && canShootRockLos) {
        u.vx = 0;
        u.vy = 0;
        this.performUnitAttack(u, def, target, atkCooldown);
      } else if (!this.followPathOrMove(u, target.x, target.y, effSpeed, dt)) {
        if (def.isCharge) u.isCharging = false;
        u.order = 'idle';
        u.targetEntityId = null;
        u.path = [];
        u.vx = 0;
        u.vy = 0;
      }
      return;
    }

    if (u.order === 'repair') {
      const bOrU = this.getEntityById(u.targetEntityId);
      const ownerPlayer = this.getPlayer(u.owner);
      if (!bOrU || bOrU.owner !== u.owner || bOrU.hp >= bOrU.maxHp || !ownerPlayer) {
        u.order = 'idle';
        u.targetEntityId = null;
        return;
      }
      let reachDist = Math.hypot(bOrU.x - u.x, bOrU.y - u.y) - bOrU.radius;
      let moveGoalX = bOrU.x;
      let moveGoalY = bOrU.y;
      if (bOrU.kind === 'building') {
        const b = this.buildings.find((x) => x.id === bOrU.id);
        if (b) {
          const edge = this.closestPointOnBuilding(b, u.x, u.y);
          reachDist = edge.dist;
          moveGoalX = edge.px + edge.nx * 14;
          moveGoalY = edge.py + edge.ny * 14;
        }
      }
      if (reachDist > 26) {
        this.followPathOrMove(u, moveGoalX, moveGoalY, moveSpeed, dt);
      } else {
        u.vx = 0;
        u.vy = 0;
        u.facing = Math.atan2(bOrU.y - u.y, bOrU.x - u.x);
        if (ownerPlayer.minerals >= 0.5) {
          u.isWorking = true;
          const healRate = def.isRepairer ? 28 : 16;
          bOrU.rawHeal(healRate * dt);
          ownerPlayer.minerals = Math.max(0, ownerPlayer.minerals - 2.0 * dt);
          if (Math.random() < 0.22) {
            this.pushParticleAt(bOrU.x, bOrU.y, {
              x: bOrU.x + (Math.random() - 0.5) * 16,
              y: bOrU.y + (Math.random() - 0.5) * 16,
              vx: (Math.random() - 0.5) * 35,
              vy: -25,
              size: 2,
              color: '#fde047',
              alpha: 1,
              life: 0.3,
              maxLife: 0.3,
              kind: 'spark',
            });
          }
        }
      }
      return;
    }

    if (u.order === 'deconstruct') {
      const b = this.buildings.find((x) => x.id === u.targetEntityId && x.owner === u.owner);
      const ownerPlayer = this.getPlayer(u.owner);
      if (!b || !ownerPlayer) {
        u.isWorking = false;
        u.order = 'idle';
        u.targetEntityId = null;
        return;
      }
      const bdef = BUILDING_DEFS[b.defId];
      if (
        !this.isSandbox &&
        bdef?.isHq &&
        this.buildings.filter((x) => x.owner === u.owner && BUILDING_DEFS[x.defId]?.isHq).length <= 1
      ) {
        u.isWorking = false;
        u.order = 'idle';
        u.targetEntityId = null;
        return;
      }
      const edge = this.closestPointOnBuilding(b, u.x, u.y);
      if (edge.dist > 26) {
        this.followPathOrMove(u, edge.px + edge.nx * 14, edge.py + edge.ny * 14, moveSpeed, dt);
      } else {
        u.vx = 0;
        u.vy = 0;
        u.isWorking = false;
        u.facing = Math.atan2(b.y - u.y, b.x - u.x);
        if (b.garrisonUnitId != null) {
          this.unloadSightPostBuilding(b);
        }
        for (let dy = 0; dy < bdef.tileHeight; dy++) {
          for (let dx = 0; dx < bdef.tileWidth; dx++) {
            const idx = (b.ty + dy) * this.mapTiles + (b.tx + dx);
            const tile = this.map.tiles[idx];
            this.map.blocked[idx] = tile === 2 || tile === 3 ? 1 : 0;
            this.map.buildingBlocked[idx] = tile === 2 ? 1 : 0;
            this.map.gateOwners[idx] = -1;
          }
        }
        this.buildings = this.buildings.filter((x) => x.id !== b.id);
        this.syncBuildingGrid();
        if (bdef.isGate || bdef.isWall) {
          recomputeGateMasks(this.map, this.buildings, this.mapTiles);
        }
        for (const w of this.units) {
          if (w.owner !== b.owner || w.hp <= 0) continue;
          if ((w.order === 'build' || w.order === 'deconstruct' || w.order === 'repair') && w.targetEntityId === b.id) {
            w.isWorking = false;
            w.targetEntityId = null;
            if (w.order === 'build' && w.buildQueue.length > 0) {
              const next = w.buildQueue.shift()!;
              w.pendingBuildSite = {
                defId: next.defId,
                tx: next.tx,
                ty: next.ty,
                cost: next.cost ?? 0,
                orientation: next.orientation,
              };
            } else {
              w.order = 'idle';
            }
            w.path = [];
          }
        }
        let refund =
          this.isSandbox || (this.testMode && b.owner === 0) || b.selfConstructing
            ? 0
            : b.isComplete
            ? Math.round(bdef.mineralCost * 0.8)
            : bdef.mineralCost;
        if (!(this.testMode && b.owner === 0) && !this.isSandbox) {
          for (const item of b.queue) {
            refund += item.kind === 'unit' ? UNIT_DEFS[item.defId]?.mineralCost ?? 0 : UPGRADE_DEFS[item.defId]?.mineralCost ?? 0;
          }
          for (const item of b.upgradeQueue) {
            refund += UPGRADE_DEFS[item.defId]?.mineralCost ?? 0;
          }
        }
        if (refund > 0) {
          ownerPlayer.minerals += refund;
          this.pushFloatingText(
            {
              x: b.x,
              y: b.y - 12,
              text: `+${refund}`,
              color: '#fde047',
              life: 1.0,
              maxLife: 1.0,
            },
            b.owner
          );
        }
        this.pushParticleAt(b.x, b.y, {
          x: b.x,
          y: b.y,
          vx: 0,
          vy: 0,
          size: Math.max(22, bdef.tileWidth * 14),
          color: '#fbbf24',
          alpha: 0.85,
          life: 0.28,
          maxLife: 0.28,
          kind: 'ring',
        });
        for (let k = 0; k < 12; k++) {
          const ang = (k / 12) * Math.PI * 2;
          const spd = 38 + Math.random() * 55;
          this.pushParticleAt(b.x, b.y, {
            x: b.x + (Math.random() - 0.5) * 18,
            y: b.y + (Math.random() - 0.5) * 18,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd * 0.7 - 24,
            size: k % 2 === 0 ? 3.2 : 2.4,
            color: k % 2 === 0 ? '#d97706' : '#cbd5e1',
            alpha: 0.95,
            life: 0.36,
            maxLife: 0.36,
            kind: 'smoke',
          });
        }
        this.pushSoundForSlot(b.owner, { kind: 'buildComplete', race: 'mammals' });
        this.recomputeSupply(b.owner);
        this.updateCreep();
        u.order = 'idle';
        u.targetEntityId = null;
      }
      return;
    }

    if (u.order === 'enterTunnel') {
      const originTunnel = this.buildings.find(
        (b) =>
          b.id === u.targetEntityId &&
          b.owner === u.owner &&
          b.isComplete &&
          BUILDING_DEFS[b.defId].isTunnelMound
      );
      if (!originTunnel) {
        u.order = 'idle';
        u.targetEntityId = null;
        u.tunnelDestId = null;
        return;
      }
      let destTunnel = this.buildings.find(
        (b) =>
          b.id === u.tunnelDestId &&
          b.owner === u.owner &&
          b.isComplete &&
          BUILDING_DEFS[b.defId].isTunnelMound &&
          b.id !== originTunnel.id
      );
      if (!destTunnel) {
        const alt = this.buildings
          .filter(
            (b) =>
              b.owner === u.owner &&
              b.isComplete &&
              BUILDING_DEFS[b.defId].isTunnelMound &&
              b.id !== originTunnel.id
          )
          .sort((a, b) => a.id - b.id);
        destTunnel = alt[0];
        if (!destTunnel) {
          u.order = 'idle';
          u.targetEntityId = null;
          u.tunnelDestId = null;
          return;
        }
        u.tunnelDestId = destTunnel.id;
      }
      const edge = this.closestPointOnBuilding(originTunnel, u.x, u.y);
      if (edge.dist > 18) {
        this.followPathOrMove(u, edge.px + edge.nx * 10, edge.py + edge.ny * 10, moveSpeed, dt);
      } else {
        const pt = this.findFreeSpawnAroundBuilding(
          destTunnel,
          Math.PI * 0.5,
          def.size,
          false,
          Boolean(def.isSwimmer)
        );
        this.spawnOrderMarkerForSlot(u.owner, originTunnel.x, originTunnel.y, '#d97706');
        u.x = pt.x;
        u.y = pt.y;
        u.vx = 0;
        u.vy = 0;
        u.order = 'idle';
        u.targetX = pt.x;
        u.targetY = pt.y;
        u.targetEntityId = null;
        u.tunnelDestId = null;
        u.path = [];
        u.pathTimer = 0;
        this.spawnOrderMarkerForSlot(u.owner, pt.x, pt.y, '#facc15');
        this.pushSpatialSound(pt.x, pt.y, { kind: 'order', orderKind: 'move', race: 'insects' });
      }
      return;
    }

    if (u.order === 'boardElephant') {
      const elephant = this.units.find(
        (x) =>
          x.id === u.targetEntityId &&
          x.owner === u.owner &&
          x.hp > 0 &&
          x.defId === 'm_elephant' &&
          !x.transportId
      );
      if (!elephant || !canUnitBoardElephant(def)) {
        u.order = 'idle';
        u.targetEntityId = null;
        u.vx = 0;
        u.vy = 0;
        return;
      }
      const cap = this.getElephantCapacity(elephant);
      const unitSupply = this.getUnitBoardingSupplyCost(def);
      if (this.getElephantUsedSupply(elephant) + unitSupply > cap) {
        u.order = 'idle';
        u.targetEntityId = null;
        u.vx = 0;
        u.vy = 0;
        return;
      }
      const dist = Math.hypot(elephant.x - u.x, elephant.y - u.y);
      const boardDist = UNIT_DEFS['m_elephant'].size + def.size + 14;
      if (dist > boardDist) {
        if (dist > 64) {
          this.followPathOrMove(u, elephant.x, elephant.y, moveSpeed, dt);
        } else {
          this.stepMoveToward(u, elephant.x, elephant.y, moveSpeed, dt);
        }
      } else {
        if (!elephant.cargoUnitIds.includes(u.id)) {
          elephant.cargoUnitIds.push(u.id);
        }
        u.transportId = elephant.id;
        u.order = 'idle';
        u.targetEntityId = null;
        u.targetResourceId = null;
        u.path = [];
        u.vx = 0;
        u.vy = 0;
        u.isWorking = false;
        const aliveCargo = elephant.cargoUnitIds
          .map((cid) => this.units.find((x) => x.id === cid && x.hp > 0))
          .filter((x): x is Unit => Boolean(x));
        const slotIdx = Math.max(0, aliveCargo.findIndex((x) => x.id === u.id));
        const seatPos = this.getElephantSeatWorldPos(elephant, slotIdx, Math.max(1, aliveCargo.length));
        u.x = seatPos.x;
        u.y = seatPos.y;
        u.facing = elephant.facing;
        u.attackTimer = Math.max(u.attackTimer, (slotIdx % 4) * 0.22);
        this.pushParticleAt(elephant.x, elephant.y - 12, {
          x: elephant.x,
          y: elephant.y - 12,
          vx: 0,
          vy: -14,
          size: 16,
          color: '#fde68a',
          alpha: 0.75,
          life: 0.24,
          maxLife: 0.24,
          kind: 'ring',
        });
      }
      return;
    }

    if (u.order === 'boardSightPost') {
      const sp = this.buildings.find(
        (b) =>
          b.id === u.targetEntityId &&
          b.owner === u.owner &&
          b.hp > 0 &&
          b.defId === 'm_sightpost' &&
          b.isComplete
      );
      if (
        !sp ||
        (u.defId !== 'm_monkey' && u.defId !== 'm_porcupine') ||
        sp.garrisonUnitId != null
      ) {
        u.order = 'idle';
        u.targetEntityId = null;
        u.vx = 0;
        u.vy = 0;
        return;
      }
      const edge = this.closestPointOnBuilding(sp, u.x, u.y);
      if (edge.dist > 22) {
        if (edge.dist > 48) {
          this.followPathOrMove(u, edge.px + edge.nx * 10, edge.py + edge.ny * 10, moveSpeed, dt);
        } else {
          this.stepMoveToward(u, sp.x, sp.y, moveSpeed, dt);
        }
      } else {
        sp.garrisonUnitId = u.id;
        u.transportId = sp.id;
        u.order = 'idle';
        u.targetEntityId = null;
        u.targetResourceId = null;
        u.path = [];
        u.vx = 0;
        u.vy = 0;
        u.isWorking = false;
        u.x = sp.x;
        u.y = sp.y;
        this.pushParticleAt(sp.x, sp.y - 24, {
          x: sp.x,
          y: sp.y - 24,
          vx: 0,
          vy: -12,
          size: 14,
          color: '#fde68a',
          alpha: 0.8,
          life: 0.24,
          maxLife: 0.24,
          kind: 'ring',
        });
      }
      return;
    }

    if (u.order === 'build') {
      if (u.pendingBuildSite && !u.targetEntityId) {
        const site = u.pendingBuildSite;
        const sdef = BUILDING_DEFS[site.defId];
        if (!sdef) {
          u.pendingBuildSite = null;
          u.order = 'idle';
          return;
        }
        // Check if another worker already placed this exact building at the site
        const existingBuilding = this.buildings.find(
          (b) => b.owner === u.owner && b.defId === site.defId && b.tx === site.tx && b.ty === site.ty
        );
        if (existingBuilding) {
          u.pendingBuildSite = null;
          if (!existingBuilding.isComplete) {
            u.targetEntityId = existingBuilding.id;
            u.path = [];
            return;
          }
          // Already completed by helpers — move to next queued build or idle
          if (u.buildQueue.length > 0) {
            const next = u.buildQueue.shift()!;
            const ndef = BUILDING_DEFS[next.defId];
            if (ndef) {
              u.pendingBuildSite = {
                defId: next.defId,
                tx: next.tx,
                ty: next.ty,
                cost: next.cost ?? 0,
                orientation: next.orientation,
              };
              u.path = [];
              return;
            }
          }
          u.order = 'idle';
          return;
        }

        const minX = site.tx * TILE_SIZE;
        const minY = site.ty * TILE_SIZE;
        const maxX = (site.tx + sdef.tileWidth) * TILE_SIZE;
        const maxY = (site.ty + sdef.tileHeight) * TILE_SIZE;
        const margin = def.size * 0.55;
        if (
          u.x > minX - margin &&
          u.x < maxX + margin &&
          u.y > minY - margin &&
          u.y < maxY + margin
        ) {
          // Worker is standing inside the placement area — move smoothly out of the footprint first
          const outPad = def.size + 8;
          const candidates = [
            { d: u.x - minX, x: minX - outPad, y: Math.max(minY, Math.min(maxY, u.y)) },
            { d: maxX - u.x, x: maxX + outPad, y: Math.max(minY, Math.min(maxY, u.y)) },
            { d: u.y - minY, x: Math.max(minX, Math.min(maxX, u.x)), y: minY - outPad },
            { d: maxY - u.y, x: Math.max(minX, Math.min(maxX, u.x)), y: maxY + outPad },
          ].sort((a, b) => a.d - b.d);
          const pick =
            candidates.find((c) =>
              this.isSpawnSpotPassable(
                Math.max(TILE_SIZE * 1.4, Math.min(this.worldSize - TILE_SIZE * 1.4, c.x)),
                Math.max(TILE_SIZE * 1.4, Math.min(this.worldSize - TILE_SIZE * 1.4, c.y)),
                false,
                Boolean(def.isSwimmer),
                def.size,
                u.owner
              )
            ) ?? candidates[0];
          const txOut = Math.max(TILE_SIZE * 1.4, Math.min(this.worldSize - TILE_SIZE * 1.4, pick.x));
          const tyOut = Math.max(TILE_SIZE * 1.4, Math.min(this.worldSize - TILE_SIZE * 1.4, pick.y));
          const dx = txOut - u.x;
          const dy = tyOut - u.y;
          const d = Math.hypot(dx, dy);
          if (d > 1) {
            const step = Math.min(d, moveSpeed * dt);
            u.vx = (dx / d) * moveSpeed;
            u.vy = (dy / d) * moveSpeed;
            u.x += (dx / d) * step;
            u.y += (dy / d) * step;
            u.facing = Math.atan2(dy, dx);
          }
          return;
        }

        const edge = this.closestPointOnRect(minX, minY, maxX, maxY, u.x, u.y);
        if (edge.dist > 22) {
          this.followPathOrMove(u, edge.px + edge.nx * 14, edge.py + edge.ny * 14, moveSpeed, dt);
          return;
        }

        u.vx = 0;
        u.vy = 0;
        const sharedSite = { owner: u.owner, defId: site.defId, tx: site.tx, ty: site.ty };
        if (this.canPlaceBuildingAt(u.owner, site.defId, site.tx, site.ty, u.id, true, sharedSite)) {
          let replacedWallId: number | null = null;
          let resolvedOrientation = site.orientation;
          if (site.defId === 'm_gate') {
            const existingWall = this.getFriendlyWallAt(u.owner, site.tx, site.ty);
            if (existingWall) {
              replacedWallId = existingWall.id;
              if (!resolvedOrientation && existingWall.orientation) {
                resolvedOrientation = existingWall.orientation;
              }
              this.buildings = this.buildings.filter((x) => x.id !== existingWall.id);
              const wIdx = site.ty * this.mapTiles + site.tx;
              this.map.blocked[wIdx] = 0;
              this.map.buildingBlocked[wIdx] = 0;
            }
          }
          const placed = this.createBuildingEntity(
            u.owner,
            site.defId,
            site.tx,
            site.ty,
            false,
            resolvedOrientation
          );
          if (replacedWallId !== null) {
            recomputeGateMasks(this.map, this.buildings, this.mapTiles);
          }
          u.pendingBuildSite = null;
          if (placed) {
            u.targetEntityId = placed.id;
            u.path = [];
            // Attach any sibling workers heading to this same site or building the converted wall
            for (const other of this.units) {
              if (other.id === u.id || other.owner !== u.owner || other.hp <= 0) continue;
              if (replacedWallId !== null && other.order === 'build' && other.targetEntityId === replacedWallId) {
                other.targetEntityId = placed.id;
                other.path = [];
              }
              if (
                other.pendingBuildSite &&
                other.pendingBuildSite.defId === site.defId &&
                other.pendingBuildSite.tx === site.tx &&
                other.pendingBuildSite.ty === site.ty
              ) {
                other.pendingBuildSite = null;
                other.targetEntityId = placed.id;
                other.path = [];
              }
              for (const q of other.buildQueue) {
                if (q.defId === site.defId && q.tx === site.tx && q.ty === site.ty) {
                  q.cost = 0;
                }
              }
            }
            this.pushSoundForSlot(u.owner, { kind: 'buildPlace' });
          } else {
            this.refundOrTransferSiteCost(u.owner, site.defId, site.tx, site.ty, site.cost, u.id);
            u.order = 'idle';
          }
        } else {
          this.refundOrTransferSiteCost(u.owner, site.defId, site.tx, site.ty, site.cost, u.id);
          u.pendingBuildSite = null;
          // Clear matching site from sibling helpers too so they don't also fail on blocked ground
          for (const other of this.units) {
            if (other.id === u.id || other.owner !== u.owner || other.hp <= 0) continue;
            if (other.buildQueue.length > 0) {
              other.buildQueue = other.buildQueue.filter((q) => {
                const same = q.defId === site.defId && q.tx === site.tx && q.ty === site.ty;
                if (same && (q.cost ?? 0) > 0) {
                  const op = this.getPlayer(u.owner);
                  if (op) op.minerals += q.cost ?? 0;
                }
                return !same;
              });
            }
            if (
              other.pendingBuildSite &&
              other.pendingBuildSite.defId === site.defId &&
              other.pendingBuildSite.tx === site.tx &&
              other.pendingBuildSite.ty === site.ty
            ) {
              if (other.pendingBuildSite.cost > 0) {
                const op = this.getPlayer(u.owner);
                if (op) op.minerals += other.pendingBuildSite.cost;
              }
              other.pendingBuildSite = null;
              if (other.buildQueue.length > 0) {
                const next = other.buildQueue.shift()!;
                const ndef = BUILDING_DEFS[next.defId];
                if (ndef) {
                  other.pendingBuildSite = {
                    defId: next.defId,
                    tx: next.tx,
                    ty: next.ty,
                    cost: next.cost ?? 0,
                    orientation: next.orientation,
                  };
                  other.path = [];
                  continue;
                }
              }
              other.order = 'idle';
            }
          }
          this.pushAlert(u.owner, 'Build site blocked!', edge.px, edge.py);
          this.pushSoundForSlot(u.owner, { kind: 'error' });
          if (u.buildQueue.length > 0) {
            const next = u.buildQueue.shift()!;
            const ndef = BUILDING_DEFS[next.defId];
            if (ndef) {
              u.pendingBuildSite = {
                defId: next.defId,
                tx: next.tx,
                ty: next.ty,
                cost: next.cost ?? 0,
                orientation: next.orientation,
              };
              u.path = [];
              return;
            }
          }
          u.order = 'idle';
        }
        return;
      }

      const b = this.buildings.find((x) => x.id === u.targetEntityId);
      if (!b || b.isComplete) {
        u.isWorking = false;
        if (u.buildQueue.length > 0) {
          const next = u.buildQueue.shift()!;
          const ndef = BUILDING_DEFS[next.defId];
          if (ndef) {
            u.targetEntityId = null;
            u.pendingBuildSite = {
              defId: next.defId,
              tx: next.tx,
              ty: next.ty,
              cost: next.cost ?? 0,
              orientation: next.orientation,
            };
            u.path = [];
            return;
          }
        }
        u.order = 'idle';
        u.targetEntityId = null;
        return;
      }
      const edge = this.closestPointOnBuilding(b, u.x, u.y);
      if (edge.dist > 26) {
        this.followPathOrMove(u, edge.px + edge.nx * 14, edge.py + edge.ny * 14, moveSpeed, dt);
      } else {
        u.vx = 0;
        u.vy = 0;
        u.isWorking = true;
        u.facing = Math.atan2(b.y - u.y, b.x - u.x);
        const baseBuildBoost = u.defId === 'm_beaver' ? 1.5 : def.isRepairer ? 1.5 : 1.0;
        const buildBoost = baseBuildBoost * (this.isTutorial && u.owner === 0 ? 2.0 : 1.0);
        const prevProg = b.buildProgress;
        b.buildProgress = Math.min(1, b.buildProgress + (dt * buildBoost) / b.buildTime);
        const deltaProg = Math.max(0, b.buildProgress - prevProg);
        const startHp = Math.max(30, Math.round(b.maxHp * (BUILDING_DEFS[b.defId]?.isTunnelMound ? 0.2 : 0.1)));
        b.hp = Math.min(b.maxHp, b.hp + (b.maxHp - startHp) * deltaProg);
        if (b.maxShield > 0) {
          const startShield = Math.round(b.maxShield * 0.1);
          b.shield = Math.min(b.maxShield, b.shield + (b.maxShield - startShield) * deltaProg);
        }
        if (Math.random() < 0.2) {
          this.pushParticleAt(b.x, b.y, {
            x: b.x + (Math.random() - 0.5) * 26,
            y: b.y + (Math.random() - 0.5) * 26,
            vx: (Math.random() - 0.5) * 35,
            vy: -28,
            size: 2,
            color: '#fbbf24',
            alpha: 1,
            life: 0.25,
            maxLife: 0.25,
            kind: 'spark',
          });
        }
        if (b.buildProgress >= 1) {
          this.completeBuilding(b);
          if (BUILDING_DEFS[b.defId].isMonument && b.defId !== 'm_iceberg' && !b.excavateComplete) {
            u.isWorking = false;
            u.order = 'excavate';
            u.targetEntityId = b.id;
            u.path = [];
          } else if (u.buildQueue.length > 0) {
            const next = u.buildQueue.shift()!;
            const ndef = BUILDING_DEFS[next.defId];
            if (ndef) {
              u.isWorking = false;
              u.targetEntityId = null;
              u.pendingBuildSite = {
                defId: next.defId,
                tx: next.tx,
                ty: next.ty,
                cost: next.cost ?? 0,
                orientation: next.orientation,
              };
              u.path = [];
              return;
            }
            u.isWorking = false;
            u.order = 'idle';
            u.targetEntityId = null;
          } else {
            u.isWorking = false;
            u.order = 'idle';
            u.targetEntityId = null;
          }
        }
      }
      return;
    }

    if (u.order === 'excavate') {
      const b = this.buildings.find((x) => x.id === u.targetEntityId);
      if (!b || b.excavateComplete || b.defId === 'm_iceberg') {
        u.isWorking = false;
        u.order = 'idle';
        u.targetEntityId = null;
        return;
      }
      const edge = this.closestPointOnBuilding(b, u.x, u.y);
      if (edge.dist > 26) {
        this.followPathOrMove(u, edge.px + edge.nx * 12, edge.py + edge.ny * 12, moveSpeed, dt);
      } else {
        u.vx = 0;
        u.vy = 0;
        u.isWorking = true;
        u.facing = Math.atan2(b.y - u.y, b.x - u.x);
        b.excavateProgress = Math.min(1, b.excavateProgress + dt / 120);
        if (Math.random() < 0.22) {
          this.pushParticleAt(b.x, b.y, {
            x: b.x + (Math.random() - 0.5) * 26,
            y: b.y + (Math.random() - 0.5) * 26,
            vx: (Math.random() - 0.5) * 40,
            vy: -26,
            size: 2.5,
            color:
              b.defId === 'i_amber'
                ? Math.random() < 0.55
                  ? '#f59e0b'
                  : '#fde047'
                : Math.random() < 0.6
                ? '#92400e'
                : '#d6d3d1',
            alpha: 1,
            life: 0.28,
            maxLife: 0.28,
            kind: 'spark',
          });
        }
        if (b.excavateProgress >= 1) {
          this.awakenMonument(b);
          u.isWorking = false;
          u.order = 'idle';
          u.targetEntityId = null;
        }
      }
      return;
    }

    if (u.order === 'spinSilkShield') {
      const targetB = this.buildings.find(
        (b) => b.id === u.targetEntityId && this.areAllies(b.owner, u.owner) && b.hp > 0 && !BUILDING_DEFS[b.defId]?.isSilkTent
      );
      if (
        !targetB ||
        (targetB.silkShielded && targetB.shield > 0) ||
        (u.disabledTimer ?? 0) > 0 ||
        (u.cocoonTimer ?? 0) > 0
      ) {
        u.isWorking = false;
        u.order = 'idle';
        u.targetEntityId = null;
        u.silkSpinTimer = undefined;
        return;
      }
      const edge = this.closestPointOnBuilding(targetB, u.x, u.y);
      if (edge.dist > 24 && (u.silkSpinTimer ?? 0) <= 0) {
        this.followPathOrMove(u, edge.px + edge.nx * 12, edge.py + edge.ny * 12, moveSpeed, dt);
        return;
      }
      u.vx = 0;
      u.vy = 0;
      u.isWorking = true;
      u.facing = Math.atan2(targetB.y - u.y, targetB.x - u.x);
      u.silkSpinTimer = (u.silkSpinTimer ?? 0) + dt;
      if (Math.random() < 0.45) {
        const ang = u.facing + (Math.random() - 0.5) * 0.5;
        this.pushParticleAt(u.x, u.y, {
          x: u.x + Math.cos(u.facing) * 10,
          y: u.y + Math.sin(u.facing) * 10,
          vx: Math.cos(ang) * 75,
          vy: Math.sin(ang) * 75 - 10,
          size: 2.4,
          color: Math.random() < 0.6 ? '#ffffff' : '#e2e8f0',
          alpha: 0.9,
          life: 0.25,
          maxLife: 0.25,
          kind: 'spark',
        });
      }
      if (u.silkSpinTimer >= 0.85) {
        const bdef = BUILDING_DEFS[targetB.defId];
        const ownerP = this.getPlayer(targetB.owner);
        const stronger = bdef.race === 'reptiles' && (ownerP?.upgrades['r_stronger_skin'] ?? 0) > 0;
        const baseMax = Math.round(bdef.shield * (stronger ? 1.25 : 1.0));
        const shieldCap = baseMax + 200;
        targetB.maxShield = Math.max(targetB.maxShield, shieldCap);
        targetB.shield = Math.min(targetB.maxShield, targetB.shield + 200);
        targetB.silkShielded = true;
        targetB.shieldFlashTimer = 0.28;
        u.abilityTimer = UNIT_DEFS['i_caterpillar'].abilityCooldown ?? 30;
        u.attackAnimDuration = 0.35;
        u.attackAnimTimer = 0.35;
        u.isWorking = false;
        u.order = 'idle';
        u.targetEntityId = null;
        u.silkSpinTimer = undefined;
        this.pushParticleAt(targetB.x, targetB.y, {
          x: targetB.x,
          y: targetB.y,
          vx: 0,
          vy: 0,
          size: bdef.tileWidth * 18,
          color: '#f8fafc',
          alpha: 0.95,
          life: 0.4,
          maxLife: 0.4,
          kind: 'ring',
        });
        for (let k = 0; k < 12; k++) {
          const ang = (k / 12) * Math.PI * 2;
          this.pushParticleAt(targetB.x, targetB.y, {
            x: targetB.x + Math.cos(ang) * (bdef.tileWidth * 14),
            y: targetB.y + Math.sin(ang) * (bdef.tileHeight * 14),
            vx: Math.cos(ang) * 20,
            vy: -14 - Math.random() * 12,
            size: 3,
            color: k % 2 === 0 ? '#f8fafc' : '#cbd5e1',
            alpha: 0.92,
            life: 0.45,
            maxLife: 0.45,
            kind: 'spark',
          });
        }
        this.pushFloatingText({
          x: targetB.x,
          y: targetB.y - 18,
          text: '+200 SILK SHIELD',
          color: '#f8fafc',
          life: 1.0,
          maxLife: 1.0,
        });
        this.pushSpatialSound(targetB.x, targetB.y, { kind: 'attack', style: 'web' });
      }
      return;
    }

    if (u.order === 'spinSilkTent') {
      const task = u.silkTentTask;
      if (!task || (u.disabledTimer ?? 0) > 0 || (u.cocoonTimer ?? 0) > 0) {
        u.isWorking = false;
        u.order = 'idle';
        u.silkTentTask = undefined;
        return;
      }
      const dist = Math.hypot(task.x - u.x, task.y - u.y);
      if (dist > 28 && task.spinTimer <= 0) {
        this.followPathOrMove(u, task.x, task.y, moveSpeed, dt);
        return;
      }
      u.vx = 0;
      u.vy = 0;
      u.isWorking = true;
      u.facing = (u.facing + dt * 4.2) % (Math.PI * 2);
      task.spinTimer += dt;
      if (Math.random() < 0.55) {
        const ang = u.facing + (Math.random() - 0.5) * 0.9;
        this.pushParticleAt(task.x, task.y, {
          x: u.x + Math.cos(u.facing) * 10,
          y: u.y + Math.sin(u.facing) * 10,
          vx: Math.cos(ang) * (42 + Math.random() * 28),
          vy: Math.sin(ang) * (34 + Math.random() * 20) - 16,
          size: 2.5,
          color: Math.random() < 0.6 ? '#ffffff' : '#e2e8f0',
          alpha: 0.92,
          life: 0.34,
          maxLife: 0.34,
          kind: 'spark',
        });
      }
      if (task.spinTimer >= 1.1) {
        const check = this.canPlaceSilkTentAt(u.owner, task.tx, task.ty);
        if (check.valid) {
          const tent = this.createBuildingEntity(u.owner, 'i_silk_tent', task.tx, task.ty, true);
          if (tent) {
            u.ability2Timer = UNIT_DEFS['i_caterpillar'].ability2Cooldown ?? 25;
            u.attackAnimDuration = 0.35;
            u.attackAnimTimer = 0.35;
            this.pushParticleAt(tent.x, tent.y, {
              x: tent.x,
              y: tent.y,
              vx: 0,
              vy: 0,
              size: 56,
              color: '#f8fafc',
              alpha: 0.95,
              life: 0.45,
              maxLife: 0.45,
              kind: 'ring',
            });
            for (let k = 0; k < 14; k++) {
              const ang = (k / 14) * Math.PI * 2;
              this.pushParticleAt(tent.x, tent.y, {
                x: tent.x + Math.cos(ang) * 32,
                y: tent.y + Math.sin(ang) * 26,
                vx: Math.cos(ang) * 22,
                vy: -14 - Math.random() * 14,
                size: 3.0,
                color: k % 2 === 0 ? '#ffffff' : '#cbd5e1',
                alpha: 0.95,
                life: 0.48,
                maxLife: 0.48,
                kind: 'spark',
              });
            }
            this.pushFloatingText({
              x: tent.x,
              y: tent.y - 20,
              text: 'SILK TENT',
              color: '#f8fafc',
              life: 1.1,
              maxLife: 1.1,
            });
            this.pushSpatialSound(tent.x, tent.y, { kind: 'attack', style: 'web' });
            this.updateAllFogs();
          }
        }
        u.isWorking = false;
        u.order = 'idle';
        u.silkTentTask = undefined;
      }
      return;
    }

    if (u.order === 'powderNectar') {
      const task = u.nectarTask;
      if (!task || (u.disabledTimer ?? 0) > 0) {
        u.order = 'idle';
        u.nectarTask = undefined;
        u.vx = 0;
        u.vy = 0;
        return;
      }
      if (task.phase === 'approach') {
        const dist = Math.hypot(task.startX - u.x, task.startY - u.y);
        if (dist > 14) {
          this.stepMoveToward(u, task.startX, task.startY, moveSpeed * 1.35, dt);
          return;
        }
        task.phase = 'sweep';
        task.startX = u.x;
        task.startY = u.y;
        task.sweepProgress = 0;
        this.beginNectarSweep(u);
      }

      const chordLen = Math.max(40, Math.hypot(task.endX - task.startX, task.endY - task.startY));
      const sweepSpeed = moveSpeed * 1.45;
      const prevX = u.x;
      const prevY = u.y;
      task.sweepProgress = Math.min(1, task.sweepProgress + (sweepSpeed * dt) / chordLen);
      const nx = task.startX + (task.endX - task.startX) * task.sweepProgress;
      const ny = task.startY + (task.endY - task.startY) * task.sweepProgress;
      u.x = nx;
      u.y = ny;
      u.vx = (nx - prevX) / Math.max(0.001, dt);
      u.vy = (ny - prevY) / Math.max(0.001, dt);
      const flightAng = Math.atan2(task.endY - task.startY, task.endX - task.startX);
      u.facing = flightAng;

      // Shed golden-pink nectar dust from both wings while flying across
      const perpX = -Math.sin(flightAng);
      const perpY = Math.cos(flightAng);
      for (const side of [-1, 1]) {
        if (Math.random() < 0.85) {
          const wx = u.x + perpX * side * 12 + (Math.random() - 0.5) * 4;
          const wy = u.y - 11 + perpY * side * 8 + (Math.random() - 0.5) * 4;
          this.pushParticleAt(wx, wy, {
            x: wx,
            y: wy,
            vx: perpX * side * (12 + Math.random() * 14) - Math.cos(flightAng) * 8,
            vy: 14 + Math.random() * 14,
            size: 3.1,
            color: Math.random() < 0.68 ? '#fef08a' : Math.random() < 0.5 ? '#fde047' : '#f472b6',
            alpha: 0.95,
            life: 0.65 + Math.random() * 0.35,
            maxLife: 1.0,
            kind: 'spark',
          });
        }
      }

      // Apply non-stackable +20% max & current HP to unbuffed non-Butterfly allies as Butterfly sweeps across
      for (const ally of this.units) {
        if (
          !this.areAllies(ally.owner, u.owner) ||
          ally.defId === 'i_butterfly' ||
          ally.hp <= 0 ||
          ally.transportId != null ||
          (ally.cocoonTimer ?? 0) > 0 ||
          ally.nectarBuffed
        ) {
          continue;
        }
        const aSize = UNIT_DEFS[ally.defId].size;
        const inCircle = Math.hypot(ally.x - task.centerX, ally.y - task.centerY) <= task.radius + aSize;
        if (!inCircle) continue;
        const nearWings = Math.hypot(ally.x - u.x, ally.y - u.y) <= 74 + aSize;
        if (nearWings || task.sweepProgress >= 1) {
          this.applyPowderNectarToUnit(ally, task.buffedUnitIds);
        }
      }

      if (task.sweepProgress >= 1) {
        const count = task.buffedUnitIds.length;
        this.pushFloatingText({
          x: task.centerX,
          y: task.centerY - 14,
          text: count > 0 ? `+20% MAX HP (${count})` : 'POWDER NECTAR',
          color: '#fde047',
          life: 1.05,
          maxLife: 1.05,
        });
        u.order = 'idle';
        u.nectarTask = undefined;
        u.vx = 0;
        u.vy = 0;
      }
      return;
    }

    if (u.order === 'butterflyDaze') {
      const task = u.dazeTask;
      const targetUnit = task
        ? this.units.find(
            (eu) =>
              eu.id === task.targetUnitId &&
              eu.hp > 0 &&
              !this.areAllies(u.owner, eu.owner) &&
              eu.transportId == null &&
              !eu.isBurrowed &&
              eu.cloakTimer <= 0 &&
              !(eu.cocoonTimer && eu.cocoonTimer > 0)
          )
        : undefined;
      if (!task || !targetUnit || (u.disabledTimer ?? 0) > 0) {
        u.order = 'idle';
        u.dazeTask = undefined;
        u.dazeChannelTimer = 0;
        u.targetEntityId = null;
        u.isWorking = false;
        u.vx = 0;
        u.vy = 0;
        return;
      }
      const tDef = UNIT_DEFS[targetUnit.defId];
      if (task.phase === 'approach') {
        const dist = Math.hypot(targetUnit.x - u.x, targetUnit.y - u.y);
        const engageDist = Math.max(16, tDef.size * 0.75 + 6);
        if (dist > engageDist) {
          this.stepMoveToward(u, targetUnit.x, targetUnit.y, moveSpeed * 1.2, dt);
          return;
        }
        task.phase = 'channel';
        task.channelTimer = 0.001;
        u.dazeChannelTimer = task.channelTimer;
        u.vx = 0;
        u.vy = 0;
        u.path = [];
        u.facing = Math.atan2(targetUnit.y - u.y, targetUnit.x - u.x);
      }

      // Locked in place while releasing daze powder for 1.0 second
      u.vx = 0;
      u.vy = 0;
      u.path = [];
      u.isWorking = true;
      u.facing = Math.atan2(targetUnit.y - u.y, targetUnit.x - u.x);
      task.channelTimer += dt;
      u.dazeChannelTimer = task.channelTimer;

      if (Math.random() < 0.92) {
        const px = u.x + (Math.random() - 0.5) * 18;
        const py = u.y - 12 + (Math.random() - 0.5) * 6;
        this.pushParticleAt(u.x, u.y, {
          x: px,
          y: py,
          vx: (targetUnit.x - u.x) * 1.3 + (Math.random() - 0.5) * 24,
          vy: (targetUnit.y - u.y) * 1.3 + 18 + Math.random() * 14,
          size: 2.9 + Math.random() * 1.1,
          color: Math.random() < 0.6 ? '#f472b6' : Math.random() < 0.5 ? '#f9a8d4' : '#fde047',
          alpha: 0.95,
          life: 0.45 + Math.random() * 0.2,
          maxLife: 0.65,
          kind: 'spark',
        });
      }

      if (task.channelTimer >= 1.0) {
        if (targetUnit.defId === 'm_elephant' && targetUnit.cargoUnitIds.length > 0) {
          this.unloadElephantCargo(targetUnit);
        }
        const origOwner = targetUnit.dazedOrigOwner ?? targetUnit.owner;
        targetUnit.dazedOrigOwner = origOwner;
        targetUnit.owner = u.owner;
        targetUnit.dazedTimer = 8;
        targetUnit.order = 'idle';
        targetUnit.targetEntityId = null;
        targetUnit.targetResourceId = null;
        targetUnit.path = [];
        targetUnit.pendingBuildSite = null;
        targetUnit.buildQueue = [];
        u.ability2Timer = UNIT_DEFS['i_butterfly'].ability2Cooldown ?? 45;
        this.recomputeSupply(u.owner);
        this.recomputeSupply(origOwner);
        this.updateAllFogs();

        this.pushParticleAt(targetUnit.x, targetUnit.y, {
          x: targetUnit.x,
          y: targetUnit.y,
          vx: 0,
          vy: 0,
          size: 30,
          color: '#f472b6',
          alpha: 0.95,
          life: 0.45,
          maxLife: 0.45,
          kind: 'ring',
        });
        for (let k = 0; k < 12; k++) {
          const ang = (k / 12) * Math.PI * 2;
          this.pushParticleAt(targetUnit.x, targetUnit.y, {
            x: targetUnit.x,
            y: targetUnit.y,
            vx: Math.cos(ang) * 44,
            vy: Math.sin(ang) * 44 - 12,
            size: 2.8,
            color: k % 2 === 0 ? '#f472b6' : '#fde047',
            alpha: 0.95,
            life: 0.45,
            maxLife: 0.45,
            kind: 'spark',
          });
        }
        this.pushFloatingText({
          x: targetUnit.x,
          y: targetUnit.y - 18,
          text: 'DAZED! (8s)',
          color: '#f472b6',
          life: 1.1,
          maxLife: 1.1,
        });
        this.pushSpatialSound(targetUnit.x, targetUnit.y, { kind: 'buildComplete', race: u.race });

        u.order = 'idle';
        u.dazeTask = undefined;
        u.dazeChannelTimer = 0;
        u.targetEntityId = null;
        u.isWorking = false;
        u.vx = 0;
        u.vy = 0;
      }
      return;
    }

    if (u.order === 'harvest') {
      const res = this.map.resources.find((r) => r.id === u.targetResourceId);
      let hq = u.assignedHqId
        ? this.buildings.find(
            (b) => b.id === u.assignedHqId && b.owner === u.owner && b.isComplete && BUILDING_DEFS[b.defId].isHq
          ) ?? null
        : null;
      if (!hq || this.getHqWorkerCount(hq.id, u.id) >= HQ_MAX_WORKERS) {
        hq = this.findBestOpenHq(u.owner, res?.x ?? u.x, res?.y ?? u.y, u.id);
        if (!hq) {
          u.order = 'idle';
          u.assignedHqId = null;
          u.targetResourceId = null;
          u.isWorking = false;
          u.harvestTimer = 0;
          return;
        }
        u.assignedHqId = hq.id;
      }

      const resMaxWorkers = res?.maxWorkers ?? BERRY_MAX_WORKERS;
      const bushCrowdedOut =
        Boolean(res && res.amount > 0) &&
        u.harvestTimer === 0 &&
        this.countHigherPriorityBushWorkers(res!.id, u) >= resMaxWorkers;

      if (!res || res.amount <= 0 || bushCrowdedOut) {
        const localBerry = this.findBestOpenBerryNearHq(hq, u.id, 380);
        if (localBerry) {
          this.assignHarvest(u, localBerry, hq.id);
        } else {
          const candidateHqs = this.buildings
            .filter(
              (b) =>
                b.id !== hq!.id &&
                b.owner === u.owner &&
                b.isComplete &&
                BUILDING_DEFS[b.defId].isHq &&
                this.getHqWorkerCount(b.id, u.id) < HQ_MAX_WORKERS
            )
            .sort(
              (a, b) =>
                this.closestPointOnBuilding(a, u.x, u.y).dist -
                this.closestPointOnBuilding(b, u.x, u.y).dist
            );
          let migrated = false;
          for (const nextHq of candidateHqs) {
            const nextBerry = this.findBestOpenBerryNearHq(nextHq, u.id, 380);
            if (nextBerry) {
              this.assignHarvest(u, nextBerry, nextHq.id);
              migrated = true;
              break;
            }
          }
          if (!migrated) {
            const anyBerry = this.findBestOpenBerry(u.x, u.y, null, u.id);
            if (anyBerry) {
              const closestHq = this.findBestOpenHq(u.owner, anyBerry.x, anyBerry.y, u.id) ?? hq;
              this.assignHarvest(u, anyBerry, closestHq.id);
            } else {
              u.order = 'idle';
              u.assignedHqId = null;
              u.targetResourceId = null;
              u.isWorking = false;
              u.harvestTimer = 0;
            }
          }
        }
        return;
      }

      if (!res) return;
      const half = TILE_SIZE * 0.5;
      const edge = this.closestPointOnRect(res.x - half, res.y - half, res.x + half, res.y + half, u.x, u.y);
      if (edge.dist > 24) {
        const goalX = edge.px + edge.nx * 10;
        const goalY = edge.py + edge.ny * 10;
        const moved = this.followPathOrMove(u, goalX, goalY, moveSpeed, dt);
        if (!moved && edge.dist <= 64) {
          this.stepMoveToward(u, res.x, res.y, moveSpeed, dt);
        }
      } else {
        u.vx = 0;
        u.vy = 0;
        u.isWorking = true;
        u.facing = Math.atan2(res.y - u.y, res.x - u.x);
        u.harvestTimer += dt;
        if (Math.random() < 0.14) {
          this.pushParticleAt(res.x, res.y, {
            x: res.x + (Math.random() - 0.5) * 14,
            y: res.y + (Math.random() - 0.5) * 14,
            vx: (Math.random() - 0.5) * 24,
            vy: -18,
            size: 2,
            color: res.isSuperBerry ? '#fbbf24' : '#f43f5e',
            alpha: 1,
            life: 0.34,
            maxLife: 0.34,
            kind: 'spark',
          });
        }
        if (u.harvestTimer >= (res.harvestTime ?? 1.35)) {
          u.harvestTimer = 0;
          const cap = Math.round((def.carryCapacity ?? 8) * (res.carryMultiplier ?? 1));
          const amount = res.isUnlimited ? cap : Math.min(cap, res.amount);
          if (!res.isUnlimited) {
            res.amount -= amount;
          }
          u.carryingAmount = amount;
          u.order = 'returnCargo';
          u.path = [];
        }
      }
      return;
    }

    if (u.order === 'returnCargo') {
      let explicitHq = u.targetEntityId
        ? this.buildings.find(
            (b) => b.id === u.targetEntityId && b.owner === u.owner && b.isComplete && BUILDING_DEFS[b.defId].isHq
          ) ?? null
        : null;
      if (explicitHq && this.getHqWorkerCount(explicitHq.id, u.id) >= HQ_MAX_WORKERS) {
        explicitHq = null;
      }
      const hq = explicitHq ?? this.findBestOpenHq(u.owner, u.x, u.y, u.id);
      if (!hq) {
        u.order = 'idle';
        u.assignedHqId = null;
        u.targetEntityId = null;
        u.path = [];
        return;
      }
      u.assignedHqId = hq.id;
      const edge = this.closestPointOnBuilding(hq, u.x, u.y);
      if (edge.dist > 28) {
        const moved = this.followPathOrMove(u, edge.px + edge.nx * 14, edge.py + edge.ny * 14, moveSpeed, dt);
        if (!moved && edge.dist <= 68) {
          this.stepMoveToward(u, edge.px, edge.py, moveSpeed, dt);
        }
      } else {
        const p = this.getPlayer(u.owner);
        const depositAmt = this.isTutorial && u.owner === 0 ? u.carryingAmount * 2 : u.carryingAmount;
        if (p) {
          p.minerals += depositAmt;
          p.stats.berriesGathered += depositAmt;
        }
        if (depositAmt > 0) {
          this.pushFloatingText(
            {
              x: u.x,
              y: u.y - 16,
              text: `+${depositAmt}`,
              color: '#fef08a',
              life: 0.95,
              maxLife: 0.95,
            },
            u.owner
          );
        }
        u.carryingAmount = 0;
        u.targetEntityId = null;
        u.order = 'harvest';
        u.path = [];
      }
    }
  }

  private getPackBondMultiplier(u: Unit): number {
    const p = this.getPlayer(u.owner);
    if (!p || u.race !== 'mammals' || (p.upgrades['m_pack_bond'] ?? 0) <= 0) return 1.0;
    if (UNIT_DEFS[u.defId]?.isWorker) return 1.0;
    let allies = 0;
    for (const other of this.units) {
      if (
        other.id !== u.id &&
        other.owner === u.owner &&
        other.race === 'mammals' &&
        !UNIT_DEFS[other.defId]?.isWorker &&
        other.transportId == null &&
        other.hp > 0 &&
        Math.hypot(other.x - u.x, other.y - u.y) <= 145
      ) {
        allies++;
      }
    }
    return 1 + Math.min(0.25, allies * 0.008);
  }

  private performUnitAttack(
    u: Unit,
    def: UnitDef,
    target: { id: number; kind: 'unit' | 'building' | 'obstacle'; x: number; y: number; radius: number },
    atkCooldown: number
  ) {
    if (u.cloakTimer > 0) return;
    if ((u.disabledTimer ?? 0) > 0) return;
    if (this.isTortoiseSiegeLocked(u) || this.isMoleBurrowingLocked(u)) return;
    if (u.defId === 'm_skunk' && (u.sprayAnimTimer ?? 0) > 0) return;
    if (u.defId === 'm_porcupine' && (u.spikes ?? 16) <= 0) return;
    if ((u.attackWindupTimer ?? 0) > 0) return;
    u.facing = Math.atan2(target.y - u.y, target.x - u.x);
    if (u.attackTimer > 0) return;
    if (u.defId === 'r_devil' && def.windupTime && def.windupTime > 0) {
      u.lastCombatAt = this.timeElapsed;
      u.attackTimer = atkCooldown;
      u.attackWindupTimer = def.windupTime;
      u.windupTargetId = target.id;
      u.windupTargetX = target.x;
      u.windupTargetY = target.y;
      u.vx = 0;
      u.vy = 0;
      return;
    }
    u.lastCombatAt = this.timeElapsed;
    u.attackTimer = atkCooldown;
    const targetUnitObj = target.kind === 'unit' ? this.units.find((eu) => eu.id === target.id) : null;
    const targetVisualY = targetUnitObj && this.isUnitAirborne(targetUnitObj) ? target.y - 10 : target.y;
    const dxT = target.x - u.x;
    const dyT = targetVisualY - u.y;
    const dT = Math.hypot(dxT, dyT);
    if (u.defId === 'r_chameleon' && dT > 1) {
      const stopBack =
        target.kind === 'building' || target.kind === 'obstacle'
          ? Math.min(target.radius * 0.75, dT - 6)
          : Math.min(target.radius * 0.42, dT * 0.25);
      const contactD = Math.max(4, dT - Math.max(0, stopBack));
      u.attackTargetX = u.x + (dxT / dT) * contactD;
      u.attackTargetY = u.y + (dyT / dT) * contactD;
    } else {
      u.attackTargetX = target.x;
      u.attackTargetY = targetVisualY;
    }
    u.attackAnimDuration =
      u.defId === 'r_trex' || u.defId === 'm_elephant' || u.defId === 'm_mammoth'
        ? 0.42
        : u.defId === 'm_monkey'
        ? 0.38
        : u.defId === 'i_mantis' || u.defId === 'r_anaconda' || u.defId === 'm_rhino'
        ? 0.36
        : u.defId === 'i_beetle' || u.defId === 'r_chameleon' || u.defId === 'm_wolf' || u.defId === 'm_mole' || u.defId === 'm_bat' || u.defId === 'm_skunk'
        ? 0.34
        : u.defId === 'm_worker' || u.defId === 'm_beaver' || u.defId === 'm_porcupine'
        ? 0.3
        : Math.min(0.36, Math.max(0.22, atkCooldown * 0.62));
    if (u.defId === 'r_trex' || u.defId === 'm_rhino') u.lastAttackKind = undefined;
    if (u.defId === 'm_mole' || u.defId === 'm_skunk') {
      u.lastAttackKind = u.lastAttackKind === 'lclaw' ? 'rclaw' : 'lclaw';
    }
    u.attackAnimTimer = u.attackAnimDuration;

    const ownerPlayer = this.getPlayer(u.owner);
    const pUpgrades = ownerPlayer?.upgrades ?? {};
    let dmg = def.attackDamage;
    let splash = def.splashRadius;
    let poisonDps = def.poisonDps;
    const poisonDuration = def.poisonDuration;
    let buildingMult = 1.0;

    dmg = Math.round(dmg * this.getPackBondMultiplier(u));
    if (u.roarBuffTimer > 0) dmg = Math.round(dmg * 1.25);
    if (u.defId === 'm_mole' && (u.unburrowBoostTimer ?? 0) > 0) {
      dmg = Math.round(dmg * 1.5);
    }

    let isChargeImpact = false;
    if (def.isCharge && u.isCharging) {
      isChargeImpact = true;
      dmg = Math.round(dmg * 2.5);
      u.isCharging = false;
      u.chargeReady = false;
      u.lastAttackKind = 'charge';
      u.attackAnimDuration = 0.44;
      u.attackAnimTimer = 0.44;
      this.pushParticleAt(target.x, target.y, {
        x: target.x,
        y: target.y,
        vx: 0,
        vy: 0,
        size: 32,
        color: '#fbbf24',
        alpha: 0.95,
        life: 0.3,
        maxLife: 0.3,
        kind: 'ring',
      });
      for (let k = 0; k < 8; k++) {
        const ang = (k / 8) * Math.PI * 2 + Math.random() * 0.25;
        const spd = 52 + Math.random() * 58;
        this.pushParticleAt(target.x, target.y, {
          x: target.x,
          y: target.y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd * 0.8 - 18,
          size: 3.0,
          color: k % 2 === 0 ? '#fef08a' : '#f59e0b',
          alpha: 1,
          life: 0.30,
          maxLife: 0.30,
          kind: 'spark',
        });
      }
      this.triggerShakeAt(target.x, target.y, 0.14, 2.8);
      this.pushFloatingText({
        x: u.x,
        y: u.y - 18,
        text: 'CHARGE!',
        color: '#fbbf24',
        life: 0.7,
        maxLife: 0.7,
      });
    }

    if (u.defId === 'i_wasp' && (pUpgrades['i_venom'] ?? 0) > 0) {
      dmg += 20;
    } else if (u.defId === 'i_scorpion') {
      if (
        u.lastComboAttackTime == null ||
        u.lastComboAttackTime < 0 ||
        this.timeElapsed - u.lastComboAttackTime > atkCooldown + 0.06
      ) {
        u.comboStep = 0;
      }
      const step = u.comboStep ?? 0;
      if (step === 0) {
        // Hit 1: Right Claw (1x dmg, no poison)
        poisonDps = 0;
        u.lastAttackKind = 'rclaw';
        u.attackAnimDuration = 0.28;
        u.attackAnimTimer = u.attackAnimDuration;
      } else if (step === 1) {
        // Hit 2: Left Claw (1x dmg, no poison)
        poisonDps = 0;
        u.lastAttackKind = 'lclaw';
        u.attackAnimDuration = 0.28;
        u.attackAnimTimer = u.attackAnimDuration;
      } else {
        // Hit 3: Tail Venom Strike (2x damage + venom poison!)
        dmg = Math.round(dmg * 2);
        poisonDps = def.poisonDps;
        u.lastAttackKind = 'tail';
        u.attackAnimDuration = 0.36;
        u.attackAnimTimer = u.attackAnimDuration;
        this.pushParticleAt(target.x, target.y, {
          x: target.x,
          y: target.y,
          vx: 0,
          vy: 0,
          size: 22,
          color: '#a3e635',
          alpha: 0.95,
          life: 0.24,
          maxLife: 0.24,
          kind: 'ring',
        });
      }
      u.lastComboAttackTime = this.timeElapsed;
      u.comboStep = (step + 1) % 3;
    } else if (u.defId === 'i_mantis') {
      u.lastAttackKind = u.lastAttackKind === 'lclaw' ? 'rclaw' : 'lclaw';
    } else if (u.defId === 'r_cobra' && (pUpgrades['r_mamba'] ?? 0) > 0) {
      poisonDps = 5;
    } else if (u.defId === 'r_komodo' && (pUpgrades['r_jaws'] ?? 0) > 0) {
      dmg += 14;
      poisonDps += 4;
    } else if (u.defId === 'm_wolf' && (pUpgrades['m_fangs'] ?? 0) > 0) {
      dmg += 3;
    } else if (u.defId === 'm_elephant' && (pUpgrades['m_howdah'] ?? 0) > 0) {
      splash += 18;
    }

    const vetMult = this.getVeteranDamageMultiplier(u);
    if (vetMult > 1) {
      dmg = Math.round(dmg * vetMult);
    }

    const targetEntity = this.getEntityById(target.id);
    const isExplicitSelfTarget = Boolean(
      targetEntity &&
        targetEntity.kind !== 'obstacle' &&
        targetEntity.owner === u.owner &&
        u.order === 'attackTarget' &&
        u.targetEntityId === target.id
    );

    if (def.isKamikaze) {
      this.applyDamageToEntity(target.id, dmg, 0, 0, u.owner, u.id, true, 0, 0.55, isExplicitSelfTarget);
      const splashDmg = Math.round((20 + ((pUpgrades['i_venom'] ?? 0) > 0 ? 20 : 0)) * vetMult);
      this.applySplashDamage(u.owner, target.x, target.y, splash || 56, splashDmg, 0, 0, 1, u.id);
      this.pushParticleAt(u.x, u.y, {
        x: u.x,
        y: u.y,
        vx: 0,
        vy: 0,
        size: splash || 56,
        color: '#f97316',
        alpha: 0.95,
        life: 0.34,
        maxLife: 0.34,
        kind: 'ring',
      });
      this.pushParticleAt(u.x, u.y, {
        x: u.x,
        y: u.y,
        vx: 0,
        vy: 0,
        size: (splash || 56) * 0.55,
        color: '#fef08a',
        alpha: 0.95,
        life: 0.24,
        maxLife: 0.24,
        kind: 'ring',
      });
      for (let k = 0; k < 14; k++) {
        const ang = (k / 14) * Math.PI * 2 + Math.random() * 0.35;
        const spd = 65 + Math.random() * 115;
        this.pushParticleAt(u.x, u.y, {
          x: u.x,
          y: u.y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd - 15,
          size: k % 3 === 0 ? 4.5 : 3.2,
          color: k % 3 === 0 ? '#fef08a' : k % 2 === 0 ? '#f97316' : '#ef4444',
          alpha: 1,
          life: 0.38,
          maxLife: 0.38,
          kind: 'spark',
        });
      }
      for (let k = 0; k < 7; k++) {
        this.pushParticleAt(u.x, u.y, {
          x: u.x + (Math.random() - 0.5) * 18,
          y: u.y + (Math.random() - 0.5) * 14,
          vx: (Math.random() - 0.5) * 38,
          vy: -28 - Math.random() * 28,
          size: 5 + Math.random() * 3,
          color: k % 2 === 0 ? '#44403c' : '#292524',
          alpha: 0.85,
          life: 0.55,
          maxLife: 0.55,
          kind: 'smoke',
        });
      }
      this.scorches.push({ x: u.x, y: u.y, radius: 18, life: 12, maxLife: 12 });
      this.scorches.push({
        x: u.x,
        y: u.y,
        radius: Math.round(def.size * 0.95),
        life: 5,
        maxLife: 5,
        kind: 'yellow_splatter',
        seed: Math.floor(Math.random() * 2147483646) + 1,
      });
      this.triggerShakeAt(u.x, u.y, 0.18, 3.6);
      this.pushSpatialSound(u.x, u.y, { kind: 'unitDeath', defId: u.defId, race: u.race });
      u.hp = 0;
      this.recomputeSupply(u.owner);
      return;
    }

    if (u.defId === 'r_chameleon') {
      this.applyDamageToEntity(target.id, dmg, poisonDps, poisonDuration, u.owner, u.id, true, 0, 0.55, isExplicitSelfTarget);
      const hitX = u.attackTargetX ?? target.x;
      const hitY = u.attackTargetY ?? target.y;
      this.pushParticleAt(hitX, hitY, {
        x: hitX,
        y: hitY,
        vx: 0,
        vy: 0,
        size: 11,
        color: '#fb7185',
        alpha: 0.92,
        life: 0.2,
        maxLife: 0.2,
        kind: 'ring',
      });
      this.pushSpatialSound(u.x, u.y, { kind: 'unitAttack', defId: u.defId, style: 'spine', race: u.race });
    } else if (def.isRanged && def.projectileStyle) {
      let spawnX = u.x;
      let spawnY = u.y;
      if (u.defId === 'm_porcupine') {
        const qi = Math.max(0, Math.min(15, (u.spikes ?? 16) - 1));
        const origin = this.getPorcupineQuillOrigin(u, qi);
        spawnX = origin.x;
        spawnY = origin.y;
        u.spikes = Math.max(0, (u.spikes ?? 16) - 1);
      }
      const isSilkSlow = u.defId === 'i_tarantula' && (pUpgrades['i_silk'] ?? 0) > 0;
      const slow = Boolean(def.slowOnHit) || isSilkSlow;
      const slowFactor = def.slowFactor ?? (isSilkSlow ? 0.72 : 0.55);
      const scatter = u.defId === 'i_beetle' && (pUpgrades['i_splatter'] ?? 0) > 0;
      const startLift =
        u.transportId != null && this.units.some((el) => el.id === u.transportId && el.hp > 0 && el.defId === 'm_elephant')
          ? 16
          : 0;
      this.spawnProjectile(
        u.owner,
        def.projectileStyle,
        spawnX,
        spawnY,
        target.id,
        target.x,
        target.y,
        dmg,
        buildingMult,
        poisonDps,
        poisonDuration,
        splash,
        slow,
        scatter,
        false,
        u.id,
        u.defId,
        slowFactor,
        isExplicitSelfTarget,
        startLift,
        def.projectileStyle === 'dung'
      );
      this.pushSpatialSound(u.x, u.y, { kind: 'unitAttack', defId: u.defId, style: def.projectileStyle, race: u.race });
    } else if (def.isCleave) {
      // Wide directional scythe slash directly in front of Giant Mantis hitting multiple enemies
      const cleaveR = splash || 42;
      const cleaveX = u.x + Math.cos(u.facing) * 24;
      const cleaveY = u.y + Math.sin(u.facing) * 24;
      const hitSet = new Set<number>();
      this.applyDamageToEntity(target.id, dmg, poisonDps, poisonDuration, u.owner, u.id, true, 0, 0.55, isExplicitSelfTarget);
      hitSet.add(target.id);
      for (const eu of [...this.units]) {
        if (this.areAllies(u.owner, eu.owner) || eu.hp <= 0 || hitSet.has(eu.id) || this.isUnitAirborne(eu)) continue;
        const dFront = Math.hypot(eu.x - cleaveX, eu.y - cleaveY);
        const dTarget = Math.hypot(eu.x - target.x, eu.y - target.y);
        const ur = UNIT_DEFS[eu.defId].size;
        if (dFront <= cleaveR + ur || dTarget <= cleaveR * 0.75 + ur) {
          hitSet.add(eu.id);
          this.applyDamageToEntity(eu.id, dmg * 0.85, poisonDps, poisonDuration, u.owner, u.id, true);
        }
      }
      for (const eb of [...this.buildings]) {
        if (this.areAllies(u.owner, eb.owner) || hitSet.has(eb.id)) continue;
        const edge = this.closestPointOnBuilding(eb, cleaveX, cleaveY);
        if (edge.dist <= cleaveR * 0.85) {
          hitSet.add(eb.id);
          this.applyDamageToEntity(eb.id, dmg * 0.85, 0, 0, u.owner, u.id, true);
        }
      }
      const dirSign = u.lastAttackKind === 'lclaw' ? -1 : 1;
      for (let s = -1; s <= 1; s++) {
        const sparkAng = u.facing + s * 0.55;
        const tangentAng = sparkAng + dirSign * Math.PI * 0.45;
        this.pushParticleAt(cleaveX, cleaveY, {
          x: u.x + Math.cos(sparkAng) * 28,
          y: u.y + Math.sin(sparkAng) * 28,
          vx: Math.cos(tangentAng) * 75,
          vy: Math.sin(tangentAng) * 75,
          size: 2.6,
          color: s === 0 ? '#dcfce7' : '#4ade80',
          alpha: 0.95,
          life: 0.18,
          maxLife: 0.18,
          kind: 'spark',
        });
      }
      this.pushSpatialSound(u.x, u.y, { kind: 'unitAttack', defId: u.defId, style: 'cleave', race: u.race });
    } else {
      if (splash > 0) {
        const maxTargets = u.defId === 'm_mammoth' ? 2 : undefined;
        this.applySplashDamage(
          u.owner,
          target.x,
          target.y,
          splash,
          dmg,
          poisonDps,
          poisonDuration,
          1,
          u.id,
          0,
          0.55,
          canUnitDefHitAir(def),
          undefined,
          false,
          maxTargets,
          target.id,
          undefined,
          isExplicitSelfTarget ? target.id : undefined
        );
      } else {
        this.applyDamageToEntity(target.id, dmg, poisonDps, poisonDuration, u.owner, u.id, true, 0, 0.55, isExplicitSelfTarget);
        if (isChargeImpact && target.kind === 'unit') {
          const hitUnit = this.units.find((x) => x.id === target.id);
          if (hitUnit && hitUnit.hp > 0) {
            hitUnit.stunTimer = Math.max(hitUnit.stunTimer ?? 0, 0.5);
            if (UNIT_DEFS[hitUnit.defId]?.isCharge) {
              hitUnit.isCharging = false;
            }
          }
        }
      }
      const isHeavyMammalStomp = u.defId === 'm_elephant' || u.defId === 'm_mammoth';
      if (isHeavyMammalStomp) {
        for (let k = 0; k < (u.defId === 'm_mammoth' ? 10 : 7); k++) {
          const ang = (k / (u.defId === 'm_mammoth' ? 10 : 7)) * Math.PI * 2 + Math.random() * 0.3;
          const spd = 44 + Math.random() * 58;
          this.pushParticleAt(target.x, target.y, {
            x: target.x + Math.cos(ang) * 8,
            y: target.y + 4,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd * 0.55 - (18 + Math.random() * 18),
            size: k % 2 === 0 ? 3.8 : 2.8,
            color: k % 3 === 0 ? '#fef08a' : k % 3 === 1 ? '#92400e' : '#78716c',
            alpha: 0.92,
            life: 0.34,
            maxLife: 0.34,
            kind: k % 3 === 0 ? 'spark' : 'smoke',
          });
        }
        this.triggerShakeAt(u.x, u.y, u.defId === 'm_mammoth' ? 0.18 : 0.13, u.defId === 'm_mammoth' ? 3.2 : 2.2);
      }
      if (u.defId === 'm_bat') {
        const quick = (pUpgrades['m_bat_heal'] ?? 0) > 0;
        const energyGain = target.kind === 'unit' ? (quick ? 34 : 26) : (quick ? 14 : 10);
        u.healEnergy = Math.min(100, (u.healEnergy ?? 100) + energyGain);
        const dxB = u.x - target.x;
        const dyB = (u.y - 10) - target.y;
        for (let k = 0; k < 5; k++) {
          this.pushParticleAt(target.x, target.y, {
            x: target.x + (Math.random() - 0.5) * 8,
            y: target.y + (Math.random() - 0.5) * 8,
            vx: dxB * (2.2 + Math.random() * 1.4) + (Math.random() - 0.5) * 18,
            vy: dyB * (2.2 + Math.random() * 1.4) + (Math.random() - 0.5) * 18,
            size: k % 2 === 0 ? 3.0 : 2.3,
            color: k % 2 === 0 ? '#ef4444' : '#fca5a5',
            alpha: 0.96,
            life: 0.28,
            maxLife: 0.28,
            kind: 'spark',
          });
        }
      }
      this.pushParticleAt(target.x, target.y, {
        x: target.x + (Math.random() - 0.5) * 10,
        y: target.y + (Math.random() - 0.5) * 10,
        vx: 0,
        vy: 0,
        size: splash > 0 ? 18 : 10,
        color: u.defId === 'm_bat' ? '#ef4444' : poisonDps > 0 ? '#a3e635' : '#fde68a',
        alpha: 0.9,
        life: 0.16,
        maxLife: 0.16,
        kind: 'ring',
      });
      const atkStyle =
        isChargeImpact
          ? 'charge'
          : u.defId === 'i_scorpion' && u.lastAttackKind === 'tail'
          ? 'tail'
          : 'melee';
      this.pushSpatialSound(u.x, u.y, { kind: 'unitAttack', defId: u.defId, style: atkStyle, race: u.race });
    }
  }

  private fireHornedLizardBloodJets(u: Unit, def: UnitDef) {
    if (u.hp <= 0 || u.cloakTimer > 0 || (u.disabledTimer ?? 0) > 0 || (u.stunTimer ?? 0) > 0) return;
    const ownerPlayer = this.getPlayer(u.owner);
    const pUpgrades = ownerPlayer?.upgrades ?? {};
    const hasHemotoxic = (pUpgrades['r_barbs'] ?? 0) > 0;
    const disableDur = hasHemotoxic ? 0.3 : 0;

    // Aim at live target if still valid, otherwise last windup spot
    const liveTarget = u.windupTargetId ? this.getEntityById(u.windupTargetId) : null;
    const aimX = liveTarget ? liveTarget.x : (u.windupTargetX ?? u.x + Math.cos(u.facing) * 140);
    const aimY = liveTarget ? liveTarget.y : (u.windupTargetY ?? u.y + Math.sin(u.facing) * 140);
    u.windupTargetId = null;

    const baseAng = Math.atan2(aimY - u.y, aimX - u.x);
    u.facing = baseAng;

    let dmg = def.attackDamage;
    if (u.roarBuffTimer > 0) dmg = Math.round(dmg * 1.25);
    const vetMult = this.getVeteranDamageMultiplier(u);
    if (vetMult > 1) dmg = Math.round(dmg * vetMult);

    // Self-HP cost per volley (bypasses shield, never kills itself directly below 1 HP)
    const hpCost = def.selfHpCost ?? 14;
    if (hpCost > 0 && u.hp > 1) {
      const actualCost = Math.min(hpCost, Math.max(0, u.hp - 1));
      u.hp = Math.max(1, u.hp - actualCost);
      if (actualCost > 0) {
        this.pushFloatingText({
          x: u.x,
          y: u.y - 16,
          text: `-${Math.round(actualCost)}`,
          color: '#fb7185',
          life: 0.55,
          maxLife: 0.55,
        });
      }
    }

    const fwdX = Math.cos(baseAng);
    const fwdY = Math.sin(baseAng);
    const perpX = -fwdY;
    const perpY = fwdX;
    const jetRange = Math.max(this.getUnitAttackRange(u, def) + 28, 188);

    // Alternate which eye locks onto the primary target; the other fires off at a separate non-homing angle across crowds
    const aimedEyeSign: -1 | 1 = u.bloodAimEye === 1 ? -1 : 1;
    u.bloodAimEye = aimedEyeSign;
    const wildEyeSign: -1 | 1 = aimedEyeSign === 1 ? -1 : 1;
    const wildSpread = wildEyeSign * (0.28 + Math.random() * 0.24);
    const eyes: Array<{ sign: -1 | 1; ang: number }> = [
      { sign: aimedEyeSign, ang: baseAng },
      { sign: wildEyeSign, ang: baseAng + wildSpread },
    ];

    for (const eye of eyes) {
      const sx = u.x + fwdX * 9.5 + perpX * eye.sign * 3.8;
      const sy = u.y + fwdY * 9.5 + perpY * eye.sign * 3.8;
      const ex = sx + Math.cos(eye.ang) * jetRange;
      const ey = sy + Math.sin(eye.ang) * jetRange;
      this.spawnProjectile(
        u.owner,
        'blood',
        sx,
        sy,
        0,
        ex,
        ey,
        dmg,
        1.0,
        0,
        0,
        0,
        false,
        false,
        false,
        u.id,
        u.defId,
        0.55,
        false,
        7,
        true
      );
      const proj = this.projectiles[this.projectiles.length - 1];
      if (proj) {
        proj.piercing = true;
        proj.hitUnitIds = [];
        proj.hitBuildingIds = [];
        proj.disableDuration = disableDur > 0 ? disableDur : undefined;
        proj.upgraded = hasHemotoxic || undefined;
      }

      // Pressurized eye burst droplets
      for (let k = 0; k < 5; k++) {
        const spAng = eye.ang + (Math.random() - 0.5) * 0.45;
        const spd = 75 + Math.random() * 75;
        this.pushParticleAt(sx, sy, {
          x: sx,
          y: sy,
          vx: Math.cos(spAng) * spd,
          vy: Math.sin(spAng) * spd - 8,
          size: k % 2 === 0 ? 2.8 : 2.0,
          color: k % 3 === 0 ? '#b91c1c' : k % 2 === 0 ? '#881313' : '#450a0a',
          alpha: 0.95,
          life: 0.24,
          maxLife: 0.24,
          kind: 'spark',
        });
      }
    }

    u.attackAnimDuration = 0.36;
    u.attackAnimTimer = 0.36;
    u.attackTargetX = u.x + fwdX * 36;
    u.attackTargetY = u.y + fwdY * 36;
    this.pushParticleAt(u.x + fwdX * 10, u.y + fwdY * 10, {
      x: u.x + fwdX * 10,
      y: u.y + fwdY * 10,
      vx: 0,
      vy: 0,
      size: 16,
      color: hasHemotoxic ? '#fb7185' : '#dc2626',
      alpha: 0.85,
      life: 0.2,
      maxLife: 0.2,
      kind: 'ring',
    });
    this.triggerShakeAt(u.x, u.y, 0.08, 1.4);
    this.pushSpatialSound(u.x, u.y, { kind: 'unitAttack', defId: u.defId, style: 'blood', race: u.race });
  }

  private isUnitAirborne(u: Unit, def?: UnitDef): boolean {
    const d = def ?? UNIT_DEFS[u.defId];
    return Boolean(d?.isFlyer || (u.flightTimer ?? 0) > 0);
  }

  private isPlayableRockTile(wx: number, wy: number): boolean {
    const tx = Math.floor(wx / TILE_SIZE);
    const ty = Math.floor(wy / TILE_SIZE);
    if (tx < 1 || ty < 1 || tx >= this.mapTiles - 1 || ty >= this.mapTiles - 1) return false;
    const idx = ty * this.mapTiles + tx;
    if (this.map.tiles[idx] !== 2) return false;
    if (this.map.resources.some((r) => r.amount > 0 && r.tx === tx && r.ty === ty)) return false;
    return true;
  }

  private isDracoPerchedOnRock(u: Unit): boolean {
    return (
      u.defId === 'r_draco' &&
      (u.flightTimer ?? 0) <= 0 &&
      (u.leapTimer ?? 0) <= 0 &&
      this.isPlayableRockTile(u.x, u.y)
    );
  }

  private canUnitEngageAtElevation(
    u: Unit,
    def: UnitDef,
    targetKind: 'unit' | 'building' | 'obstacle',
    targetId: number
  ): boolean {
    if (def.isRanged || this.isUnitAirborne(u, def)) return true;
    const selfPerched = this.isDracoPerchedOnRock(u);
    if (targetKind === 'building' || targetKind === 'obstacle') {
      return !selfPerched;
    }
    const targetUnit = this.units.find((eu) => eu.id === targetId && eu.hp > 0);
    if (!targetUnit) return true;
    return selfPerched === this.isDracoPerchedOnRock(targetUnit);
  }

  private findNearestPlayableRockPoint(wx: number, wy: number): { x: number; y: number } {
    const baseTx = Math.max(1, Math.min(this.mapTiles - 2, Math.floor(wx / TILE_SIZE)));
    const baseTy = Math.max(1, Math.min(this.mapTiles - 2, Math.floor(wy / TILE_SIZE)));
    let bestPt = { x: wx, y: wy };
    let bestD = Infinity;
    for (let rad = 0; rad <= 6; rad++) {
      for (let dy = -rad; dy <= rad; dy++) {
        for (let dx = -rad; dx <= rad; dx++) {
          const tx = baseTx + dx;
          const ty = baseTy + dy;
          if (tx < 1 || ty < 1 || tx >= this.mapTiles - 1 || ty >= this.mapTiles - 1) continue;
          const idx = ty * this.mapTiles + tx;
          if (this.map.tiles[idx] !== 2) continue;
          const px = (tx + 0.5) * TILE_SIZE;
          const py = (ty + 0.5) * TILE_SIZE;
          const d = Math.hypot(px - wx, py - wy);
          if (d < bestD) {
            bestD = d;
            bestPt = { x: px, y: py };
          }
        }
      }
      if (bestD < Infinity) break;
    }
    return bestPt;
  }

  private startDracoSwoop(
    u: Unit,
    def: UnitDef,
    target: { id: number; kind: 'unit' | 'building' | 'obstacle'; x: number; y: number; radius: number }
  ) {
    const canSwim = Boolean(def.isSwimmer);
    let rawEndX = target.x;
    let rawEndY = target.y;
    if (target.kind === 'building') {
      const eb = this.buildings.find((b) => b.id === target.id);
      if (eb) {
        const edge = this.closestPointOnBuilding(eb, u.x, u.y);
        rawEndX = edge.px + edge.nx * (def.size * 0.72 + 4);
        rawEndY = edge.py + edge.ny * (def.size * 0.72 + 4);
      }
    } else if (target.kind === 'obstacle') {
      const obs = (this.map.obstacles ?? []).find((o) => o.id === target.id);
      if (obs) {
        const edge = this.closestPointOnObstacle(obs, u.x, u.y);
        rawEndX = edge.px + edge.nx * (def.size * 0.72 + 4);
        rawEndY = edge.py + edge.ny * (def.size * 0.72 + 4);
      }
    } else {
      const ang = Math.atan2(u.y - target.y, u.x - target.x);
      const standoff = def.size * 0.65 + target.radius * 0.7 + 3;
      rawEndX = target.x + Math.cos(ang) * standoff;
      rawEndY = target.y + Math.sin(ang) * standoff;
    }
    const targetUnit = target.kind === 'unit' ? this.units.find((eu) => eu.id === target.id) : undefined;
    const landOnTargetRock =
      Boolean(targetUnit && this.isDracoPerchedOnRock(targetUnit)) &&
      this.isPlayableRockTile(rawEndX, rawEndY);
    const landPt =
      landOnTargetRock || this.isSpawnSpotPassable(rawEndX, rawEndY, false, canSwim, def.size)
        ? { x: rawEndX, y: rawEndY }
        : this.findFreeSpawnPoint(rawEndX, rawEndY, false, canSwim, def.size);

    u.flightTimer = 0;
    u.facing = Math.atan2(target.y - u.y, target.x - u.x);
    u.leapStartX = u.x;
    u.leapStartY = u.y;
    u.leapEndX = landPt.x;
    u.leapEndY = landPt.y;
    u.leapDuration = 0.28;
    u.leapTimer = 0.28;
    u.leapKind = 'swoop';
    u.leapTargetId = target.id;
    u.order = 'attackTarget';
    u.targetEntityId = target.id;
    u.targetResourceId = null;
    u.path = [];
    u.vx = 0;
    u.vy = 0;
    u.lastCombatAt = this.timeElapsed;

    this.pushParticleAt(u.x, u.y, {
      x: u.x,
      y: u.y - 10,
      vx: 0,
      vy: 0,
      size: 20,
      color: '#fbbf24',
      alpha: 0.88,
      life: 0.22,
      maxLife: 0.22,
      kind: 'ring',
    });
  }

  private followPathOrMove(u: Unit, gx: number, gy: number, speed: number, dt: number): boolean {
    const def = UNIT_DEFS[u.defId];
    if (this.isUnitAirborne(u, def)) {
      return this.stepMoveToward(u, gx, gy, speed, dt);
    }

    if (
      u.stuckGoalX === undefined ||
      u.stuckGoalY === undefined ||
      Math.hypot(gx - u.stuckGoalX, gy - u.stuckGoalY) > 28
    ) {
      u.stuckGoalX = gx;
      u.stuckGoalY = gy;
      u.stuckCheckX = u.x;
      u.stuckCheckY = u.y;
      u.stuckTimer = 0;
      this.unitStuckRetries.delete(u.id);
    }

    const canSwim = Boolean(def.isSwimmer);
    const rockOnly = this.isDracoPerchedOnRock(u);
    const minGateWidth = getRequiredGateWidth(def.size);
    const seamPathSize = u.defId === 'r_croc' ? 15 : def.size;

    // Force immediate repath if the upcoming waypoint tile became blocked (e.g. newly built wall/building)
    if (
      u.path.length > 0 &&
      this.isTileBlockedAtWorld(u.path[0].x, u.path[0].y, canSwim, rockOnly, u.owner, minGateWidth)
    ) {
      u.pathTimer = 0;
    }

    const computePath = () =>
      findTilePathEx(
        this.map,
        u.x,
        u.y,
        gx,
        gy,
        4500,
        canSwim,
        rockOnly,
        u.owner,
        minGateWidth,
        seamPathSize,
        (a, b) => this.areAllies(a, b)
      );

    u.pathTimer -= dt;
    if (u.path.length === 0 || u.pathTimer <= 0) {
      const res = computePath();
      if (res.path.length === 0 && !res.reachedGoal) {
        u.path = [];
        u.vx = 0;
        u.vy = 0;
        this.unitStuckRetries.delete(u.id);
        return false;
      }
      if (!res.reachedGoal && res.path.length === 1 && Math.hypot(res.path[0].x - u.x, res.path[0].y - u.y) < 10) {
        u.path = [];
        u.vx = 0;
        u.vy = 0;
        this.unitStuckRetries.delete(u.id);
        return false;
      }
      u.path = res.path;
      u.pathTimer = 1.1;
    }

    // Advance cleanly through reached waypoints so units don't hesitate or orbit tile centers
    const isFinalBlockedApproach =
      u.path.length === 1 && this.isTileBlockedAtWorld(gx, gy, canSwim, rockOnly, u.owner, minGateWidth);
    while (u.path.length > 0) {
      const wp = u.path[0];
      const thresh = u.path.length === 1 && isFinalBlockedApproach ? 6 : u.path.length > 1 ? 20 : 12;
      if (Math.hypot(wp.x - u.x, wp.y - u.y) < thresh) {
        u.path.shift();
      } else {
        break;
      }
    }
    if (u.path.length === 0 && this.isTileBlockedAtWorld(gx, gy, canSwim, rockOnly, u.owner, minGateWidth)) {
      u.vx = 0;
      u.vy = 0;
      this.unitStuckRetries.delete(u.id);
      return false;
    }

    const nextWp = u.path[0] ?? { x: gx, y: gy };
    const stepMoved = this.stepMoveToward(u, nextWp.x, nextWp.y, speed, dt);

    u.stuckTimer = (u.stuckTimer ?? 0) + dt;
    if (u.stuckTimer >= 0.45 || !stepMoved) {
      const moved = Math.hypot(u.x - (u.stuckCheckX ?? u.x), u.y - (u.stuckCheckY ?? u.y));
      if (moved < (stepMoved ? 6 : 2.5)) {
        const retries = (this.unitStuckRetries.get(u.id) ?? 0) + 1;
        if (retries >= 5) {
          u.vx = 0;
          u.vy = 0;
          u.path = [];
          u.stuckTimer = 0;
          this.unitStuckRetries.delete(u.id);
          return false;
        }
        this.unitStuckRetries.set(u.id, retries);
        u.stuckTimer = 0;
        u.stuckCheckX = u.x;
        u.stuckCheckY = u.y;
        // Try a fresh full A* path AND nudge perpendicularly around corners/crowds
        const fresh = computePath();
        if (fresh.path.length > 0) {
          u.path = fresh.path;
          u.pathTimer = 0.85;
        } else {
          u.path = [];
          u.pathTimer = 0.25;
        }
        const toTarget = u.path[0] ?? { x: gx, y: gy };
        const baseAng = Math.atan2(toTarget.y - u.y, toTarget.x - u.x);
        const sideSign = (u.id + retries) % 2 === 0 ? 1 : -1;
        const nudgeDist = Math.max(speed * dt * 1.4, 8);
        for (const deg of [55, 85, 115]) {
          const ang = baseAng + sideSign * ((deg * Math.PI) / 180);
          const tx = u.x + Math.cos(ang) * nudgeDist;
          const ty = u.y + Math.sin(ang) * nudgeDist;
          if (!this.isPositionBlockedForSize(tx, ty, def.size, canSwim, rockOnly, u.owner, minGateWidth, u.defId)) {
            u.x = tx;
            u.y = ty;
            u.facing = ang;
            break;
          }
        }
        return true;
      }
      if (moved >= 10) {
        this.unitStuckRetries.delete(u.id);
      }
      if (u.stuckTimer >= 0.45) {
        u.stuckCheckX = u.x;
        u.stuckCheckY = u.y;
        u.stuckTimer = 0;
      }
    }
    return true;
  }

  private getBuildingColliderInset(b: Building): number {
    const bdef = BUILDING_DEFS[b.defId];
    if (!bdef || bdef.isWall || bdef.isGate) return 0;
    return bdef.tileWidth === 1 && bdef.tileHeight === 1 ? 5.5 : 6.5;
  }

  private fitsBuildingSeam(unitSize: number, defId?: string): boolean {
    return unitSize <= 15 || defId === 'r_croc';
  }

  private getUnitCollisionRadii(unitSize: number, defId?: string): { tRadius: number; bRadius: number } {
    const tRadius = Math.min(10, Math.max(5, unitSize * 0.42));
    const bRadius = unitSize >= 21 ? 24.0 : this.fitsBuildingSeam(unitSize, defId) ? 5.2 : 9.0;
    return { tRadius, bRadius };
  }

  private isPositionBlockedForSize(
    wx: number,
    wy: number,
    unitSize: number,
    canSwim: boolean,
    rockOnly: boolean,
    owner?: PlayerSlot,
    minGateWidth = 1,
    defId?: string
  ): boolean {
    const { tRadius, bRadius } = this.getUnitCollisionRadii(unitSize, defId);
    if (this.isTileBlockedWithRadius(wx, wy, tRadius, canSwim, rockOnly, owner, minGateWidth, !rockOnly)) {
      return true;
    }
    if (!rockOnly) {
      for (const b of this.buildings) {
        if (b.hp <= 0) continue;
        const bdef = BUILDING_DEFS[b.defId];
        if (!bdef || bdef.isWall || bdef.isGate || bdef.walkable) continue;
        const inset = this.getBuildingColliderInset(b);
        const left = b.tx * TILE_SIZE + inset;
        const top = b.ty * TILE_SIZE + inset;
        const right = (b.tx + bdef.tileWidth) * TILE_SIZE - inset;
        const bottom = (b.ty + bdef.tileHeight) * TILE_SIZE - inset;
        if (wx < left - bRadius || wx > right + bRadius || wy < top - bRadius || wy > bottom + bRadius) continue;
        const cx = Math.max(left, Math.min(right, wx));
        const cy = Math.max(top, Math.min(bottom, wy));
        if ((wx - cx) * (wx - cx) + (wy - cy) * (wy - cy) < bRadius * bRadius) {
          return true;
        }
      }
    }
    return false;
  }

  private stepMoveToward(u: Unit, tx: number, ty: number, speed: number, dt: number): boolean {
    const dx = tx - u.x;
    const dy = ty - u.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) {
      u.vx = 0;
      u.vy = 0;
      return false;
    }
    const prevX = u.x;
    const prevY = u.y;
    const vx = (dx / dist) * speed;
    const vy = (dy / dist) * speed;
    u.vx = vx;
    u.vy = vy;
    u.facing = Math.atan2(dy, dx);

    const nx = u.x + vx * dt;
    const ny = u.y + vy * dt;
    const def = UNIT_DEFS[u.defId];

    if (this.isUnitAirborne(u, def)) {
      u.x = Math.max(TILE_SIZE * 1.2, Math.min(this.worldSize - TILE_SIZE * 1.2, nx));
      u.y = Math.max(TILE_SIZE * 1.2, Math.min(this.worldSize - TILE_SIZE * 1.2, ny));
      return true;
    }

    const canSwim = Boolean(def.isSwimmer);
    const rockOnly = this.isDracoPerchedOnRock(u);
    const minGateWidth = getRequiredGateWidth(def.size);

    if (!this.isPositionBlockedForSize(nx, u.y, def.size, canSwim, rockOnly, u.owner, minGateWidth, u.defId)) {
      u.x = nx;
    } else if (!this.isTileBlockedAtWorld(nx, u.y, canSwim, rockOnly, u.owner, minGateWidth)) {
      u.x = nx;
    }
    if (!this.isPositionBlockedForSize(u.x, ny, def.size, canSwim, rockOnly, u.owner, minGateWidth, u.defId)) {
      u.y = ny;
    } else if (!this.isTileBlockedAtWorld(u.x, ny, canSwim, rockOnly, u.owner, minGateWidth)) {
      u.y = ny;
    }

    // Angled corner-sliding steering probes when axis-aligned slide is blocked by a stump, rock, or building corner
    let movedSoFar = Math.hypot(u.x - prevX, u.y - prevY);
    const stepLen = speed * dt;
    if (dt > 0 && movedSoFar < stepLen * 0.35) {
      const baseAng = Math.atan2(dy, dx);
      const preferSign = u.id % 2 === 0 ? 1 : -1;
      for (const deg of [35, 65, 95]) {
        let slipped = false;
        for (const s of [preferSign, -preferSign]) {
          const ang = baseAng + s * ((deg * Math.PI) / 180);
          const sx = prevX + Math.cos(ang) * stepLen;
          const sy = prevY + Math.sin(ang) * stepLen;
          if (!this.isPositionBlockedForSize(sx, sy, def.size, canSwim, rockOnly, u.owner, minGateWidth, u.defId)) {
            u.x = sx;
            u.y = sy;
            u.facing = ang;
            u.vx = Math.cos(ang) * speed;
            u.vy = Math.sin(ang) * speed;
            slipped = true;
            break;
          }
        }
        if (slipped) break;
      }
    }

    this.resolveUnitObstacles(u, def);
    const actualMoved = Math.hypot(u.x - prevX, u.y - prevY);
    if (dt > 0 && actualMoved < Math.max(0.05, speed * dt * 0.08)) {
      u.vx = 0;
      u.vy = 0;
      return false;
    }
    return true;
  }

  private isTileBlockedForOwner(
    idx: number,
    canSwim: boolean,
    rockOnly: boolean,
    owner?: PlayerSlot,
    minGateWidth = 1,
    ignoreNonWallBuildings = false
  ): boolean {
    if (rockOnly) return this.map.tiles[idx] !== 2;
    if (ignoreNonWallBuildings && this.map.buildingIds && this.map.buildingIds[idx] > 0) {
      return false;
    }
    if (
      owner !== undefined &&
      this.map.gateOwners &&
      this.map.gateOwners[idx] >= 0 &&
      this.areAllies(this.map.gateOwners[idx] as PlayerSlot, owner)
    ) {
      return (this.map.gateWidths ? this.map.gateWidths[idx] : 1) < minGateWidth;
    }
    return canSwim ? this.map.buildingBlocked[idx] === 1 : this.map.blocked[idx] === 1;
  }

  private isTileBlockedAtWorld(
    wx: number,
    wy: number,
    canSwim: boolean,
    rockOnly = false,
    owner?: PlayerSlot,
    minGateWidth = 1
  ): boolean {
    const tx = Math.floor(wx / TILE_SIZE);
    const ty = Math.floor(wy / TILE_SIZE);
    if (tx < 1 || ty < 1 || tx >= this.mapTiles - 1 || ty >= this.mapTiles - 1) return true;
    const idx = ty * this.mapTiles + tx;
    if (!rockOnly && this.map.buildingIds && this.map.buildingIds[idx] > 0) {
      const bId = this.map.buildingIds[idx];
      const b = this.buildings.find((x) => x.id === bId);
      if (b) {
        const bdef = BUILDING_DEFS[b.defId];
        const inset = this.getBuildingColliderInset(b);
        return (
          wx > b.tx * TILE_SIZE + inset &&
          wx < (b.tx + bdef.tileWidth) * TILE_SIZE - inset &&
          wy > b.ty * TILE_SIZE + inset &&
          wy < (b.ty + bdef.tileHeight) * TILE_SIZE - inset
        );
      }
    }
    return this.isTileBlockedForOwner(idx, canSwim, rockOnly, owner, minGateWidth, false);
  }

  private isTileBlockedWithRadius(
    wx: number,
    wy: number,
    r: number,
    canSwim: boolean,
    rockOnly = false,
    owner?: PlayerSlot,
    minGateWidth = 1,
    ignoreNonWallBuildings = false
  ): boolean {
    const minTx = Math.floor((wx - r) / TILE_SIZE);
    const maxTx = Math.floor((wx + r) / TILE_SIZE);
    const minTy = Math.floor((wy - r) / TILE_SIZE);
    const maxTy = Math.floor((wy + r) / TILE_SIZE);
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        if (tx < 1 || ty < 1 || tx >= this.mapTiles - 1 || ty >= this.mapTiles - 1) return true;
        const idx = ty * this.mapTiles + tx;
        const blocked = this.isTileBlockedForOwner(
          idx,
          canSwim,
          rockOnly,
          owner,
          minGateWidth,
          ignoreNonWallBuildings
        );
        if (!blocked) continue;
        const cx = Math.max(tx * TILE_SIZE, Math.min((tx + 1) * TILE_SIZE, wx));
        const cy = Math.max(ty * TILE_SIZE, Math.min((ty + 1) * TILE_SIZE, wy));
        if ((wx - cx) * (wx - cx) + (wy - cy) * (wy - cy) < r * r) {
          return true;
        }
      }
    }
    return false;
  }

  private resolveUnitObstacles(u: Unit, def: UnitDef) {
    u.x = Math.max(TILE_SIZE * 1.2, Math.min(this.worldSize - TILE_SIZE * 1.2, u.x));
    u.y = Math.max(TILE_SIZE * 1.2, Math.min(this.worldSize - TILE_SIZE * 1.2, u.y));
    if (this.isUnitAirborne(u, def)) return;

    const canSwim = Boolean(def.isSwimmer);
    const rockOnly = this.isDracoPerchedOnRock(u);
    const { tRadius: r, bRadius } = this.getUnitCollisionRadii(def.size, u.defId);
    const minGateWidth = getRequiredGateWidth(def.size);

    for (let pass = 0; pass < 2; pass++) {
      const minTx = Math.floor((u.x - r) / TILE_SIZE);
      const maxTx = Math.floor((u.x + r) / TILE_SIZE);
      const minTy = Math.floor((u.y - r) / TILE_SIZE);
      const maxTy = Math.floor((u.y + r) / TILE_SIZE);

      for (let ty = minTy; ty <= maxTy; ty++) {
        for (let tx = minTx; tx <= maxTx; tx++) {
          if (tx < 1 || ty < 1 || tx >= this.mapTiles - 1 || ty >= this.mapTiles - 1) continue;
          const idx = ty * this.mapTiles + tx;
          const blocked = this.isTileBlockedForOwner(idx, canSwim, rockOnly, u.owner, minGateWidth, !rockOnly);
          if (!blocked) continue;

          const left = tx * TILE_SIZE;
          const right = (tx + 1) * TILE_SIZE;
          const top = ty * TILE_SIZE;
          const bottom = (ty + 1) * TILE_SIZE;
          const cx = Math.max(left, Math.min(right, u.x));
          const cy = Math.max(top, Math.min(bottom, u.y));
          const dx = u.x - cx;
          const dy = u.y - cy;
          const distSq = dx * dx + dy * dy;

          if (distSq < 0.0001) {
            const dL = u.x - left;
            const dR = right - u.x;
            const dT = u.y - top;
            const dB = bottom - u.y;
            const m = Math.min(dL, dR, dT, dB);
            if (m === dL) u.x = left - r - 0.5;
            else if (m === dR) u.x = right + r + 0.5;
            else if (m === dT) u.y = top - r - 0.5;
            else u.y = bottom + r + 0.5;
          } else if (distSq < r * r) {
            const dist = Math.sqrt(distSq);
            const push = r - dist + 0.25;
            u.x += (dx / dist) * push;
            u.y += (dy / dist) * push;
          }
        }
      }

      if (!rockOnly) {
        for (const b of this.buildings) {
          if (b.hp <= 0) continue;
          const bdef = BUILDING_DEFS[b.defId];
          if (!bdef || bdef.isWall || bdef.isGate || bdef.walkable) continue;
          const inset = this.getBuildingColliderInset(b);
          const left = b.tx * TILE_SIZE + inset;
          const top = b.ty * TILE_SIZE + inset;
          const right = (b.tx + bdef.tileWidth) * TILE_SIZE - inset;
          const bottom = (b.ty + bdef.tileHeight) * TILE_SIZE - inset;
          if (u.x < left - bRadius || u.x > right + bRadius || u.y < top - bRadius || u.y > bottom + bRadius) continue;
          const cx = Math.max(left, Math.min(right, u.x));
          const cy = Math.max(top, Math.min(bottom, u.y));
          const dx = u.x - cx;
          const dy = u.y - cy;
          const distSq = dx * dx + dy * dy;
          if (distSq < 0.0001) {
            const dL = u.x - left;
            const dR = right - u.x;
            const dT = u.y - top;
            const dB = bottom - u.y;
            const m = Math.min(dL, dR, dT, dB);
            if (m === dL) u.x = left - bRadius - 0.5;
            else if (m === dR) u.x = right + bRadius + 0.5;
            else if (m === dT) u.y = top - bRadius - 0.5;
            else u.y = bottom + bRadius + 0.5;
          } else if (distSq < bRadius * bRadius) {
            const dist = Math.sqrt(distSq);
            const push = bRadius - dist + 0.25;
            u.x += (dx / dist) * push;
            u.y += (dy / dist) * push;
          }
        }
      }
    }

    if (this.isTileBlockedAtWorld(u.x, u.y, canSwim, rockOnly, u.owner, minGateWidth)) {
      const free = rockOnly
        ? this.findNearestPlayableRockPoint(u.x, u.y)
        : this.findFreeSpawnPoint(u.x, u.y, false, canSwim, def.size, u.owner);
      u.x = free.x;
      u.y = free.y;
    }

    u.x = Math.max(TILE_SIZE * 1.35, Math.min(this.worldSize - TILE_SIZE * 1.35, u.x));
    u.y = Math.max(TILE_SIZE * 1.35, Math.min(this.worldSize - TILE_SIZE * 1.35, u.y));
  }

  private hasUnitOverlap(px: number, py: number, unitRadius: number, isFlyer: boolean): boolean {
    for (const u of this.units) {
      if (u.hp <= 0 || u.isBurrowed) continue;
      const udef = UNIT_DEFS[u.defId];
      if (this.isUnitAirborne(u, udef) !== isFlyer) continue;
      const minDist = unitRadius + udef.size + 2;
      const dx = px - u.x;
      const dy = py - u.y;
      if (dx * dx + dy * dy < minDist * minDist) return true;
    }
    return false;
  }

  private minUnitClearance(px: number, py: number, unitRadius: number, isFlyer: boolean): number {
    let minClear = Infinity;
    for (const u of this.units) {
      if (u.hp <= 0 || u.isBurrowed) continue;
      const udef = UNIT_DEFS[u.defId];
      if (this.isUnitAirborne(u, udef) !== isFlyer) continue;
      const clear = Math.hypot(px - u.x, py - u.y) - (unitRadius + udef.size);
      if (clear < minClear) minClear = clear;
    }
    return minClear;
  }

  private isSpawnSpotPassable(
    px: number,
    py: number,
    isFlyer: boolean,
    canSwim: boolean,
    unitRadius: number,
    owner?: PlayerSlot
  ): boolean {
    const pad = TILE_SIZE * 1.4;
    if (px < pad || py < pad || px > this.worldSize - pad || py > this.worldSize - pad) return false;
    if (isFlyer) return true;
    return !this.isPositionBlockedForSize(
      px,
      py,
      unitRadius,
      canSwim,
      false,
      owner,
      getRequiredGateWidth(unitRadius)
    );
  }

  private findFreeSpawnAroundBuilding(
    b: Building,
    preferredAngle: number,
    unitRadius: number,
    isFlyer: boolean,
    canSwim: boolean
  ): { x: number; y: number } {
    const bdef = BUILDING_DEFS[b.defId];
    const halfW = bdef.tileWidth * TILE_SIZE * 0.5;
    const halfH = bdef.tileHeight * TILE_SIZE * 0.5;
    let fallbackPt: { x: number; y: number } | null = null;
    let bestClearance = -Infinity;

    for (let ring = 0; ring < 5; ring++) {
      const pad = unitRadius + 6 + ring * Math.max(22, unitRadius * 1.75);
      const steps = 16 + ring * 8;
      for (let i = 0; i < steps; i++) {
        const k = i === 0 ? 0 : Math.ceil(i / 2) * (i % 2 === 1 ? 1 : -1);
        const ang = preferredAngle + (k * Math.PI * 2) / steps;
        const px = b.x + Math.cos(ang) * (halfW + pad);
        const py = b.y + Math.sin(ang) * (halfH + pad);
        if (!this.isSpawnSpotPassable(px, py, isFlyer, canSwim, unitRadius, b.owner)) continue;
        if (!this.hasUnitOverlap(px, py, unitRadius, isFlyer)) {
          return { x: px, y: py };
        }
        const clearance = this.minUnitClearance(px, py, unitRadius, isFlyer);
        if (clearance > bestClearance) {
          bestClearance = clearance;
          fallbackPt = { x: px, y: py };
        }
      }
    }
    if (fallbackPt) return fallbackPt;
    return this.findFreeSpawnPoint(
      b.x + Math.cos(preferredAngle) * (halfW + unitRadius + 8),
      b.y + Math.sin(preferredAngle) * (halfH + unitRadius + 8),
      isFlyer,
      canSwim,
      unitRadius,
      b.owner
    );
  }

  private findFreeSpawnPoint(
    wx: number,
    wy: number,
    isFlyer: boolean,
    canSwim: boolean,
    unitRadius = 10,
    owner?: PlayerSlot
  ): { x: number; y: number } {
    const cx = Math.max(TILE_SIZE * 1.4, Math.min(this.worldSize - TILE_SIZE * 1.4, wx));
    const cy = Math.max(TILE_SIZE * 1.4, Math.min(this.worldSize - TILE_SIZE * 1.4, wy));
    if (
      this.isSpawnSpotPassable(cx, cy, isFlyer, canSwim, unitRadius, owner) &&
      !this.hasUnitOverlap(cx, cy, unitRadius, isFlyer)
    ) {
      return { x: cx, y: cy };
    }

    let fallbackPt: { x: number; y: number } | null = null;
    let bestClearance = -Infinity;
    for (let ring = 1; ring <= 6; ring++) {
      const dist = ring * Math.max(20, unitRadius * 1.7);
      const steps = 12 + ring * 6;
      for (let i = 0; i < steps; i++) {
        const ang = (i / steps) * Math.PI * 2;
        const px = cx + Math.cos(ang) * dist;
        const py = cy + Math.sin(ang) * dist;
        if (!this.isSpawnSpotPassable(px, py, isFlyer, canSwim, unitRadius, owner)) continue;
        if (!this.hasUnitOverlap(px, py, unitRadius, isFlyer)) {
          return { x: px, y: py };
        }
        const clearance = this.minUnitClearance(px, py, unitRadius, isFlyer);
        if (clearance > bestClearance) {
          bestClearance = clearance;
          fallbackPt = { x: px, y: py };
        }
      }
    }
    if (fallbackPt) return fallbackPt;

    const baseTx = Math.floor(cx / TILE_SIZE);
    const baseTy = Math.floor(cy / TILE_SIZE);
    let bestPt: { x: number; y: number } | null = null;
    let bestD = Infinity;
    for (let r = 1; r <= 6; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const tx = baseTx + dx;
          const ty = baseTy + dy;
          if (tx < 1 || ty < 1 || tx >= this.mapTiles - 1 || ty >= this.mapTiles - 1) continue;
          const idx = ty * this.mapTiles + tx;
          const blocked = this.isTileBlockedForOwner(
            idx,
            canSwim,
            false,
            owner,
            getRequiredGateWidth(unitRadius)
          );
          if (blocked) continue;
          const px = (tx + 0.5) * TILE_SIZE;
          const py = (ty + 0.5) * TILE_SIZE;
          const d = Math.hypot(px - cx, py - cy);
          if (d < bestD) {
            bestD = d;
            bestPt = { x: px, y: py };
          }
        }
      }
      if (bestPt) return bestPt;
    }
    return { x: cx, y: cy };
  }

  // ==================== PROJECTILES & COMBAT ====================
  private updateProjectiles(dt: number) {
    const remaining: Projectile[] = [];
    for (const p of this.projectiles) {
      const target = this.getEntityById(p.targetId);
      const targetStealthed =
        target?.kind === 'unit' &&
        !this.areAllies(target.owner, p.owner) &&
        this.units.some((eu) => eu.id === target.id && (eu.cloakTimer > 0 || eu.isBurrowed));
      if (
        target &&
        target.kind === 'unit' &&
        !p.lineCrush &&
        !p.piercing &&
        !p.groundTargeted &&
        !targetStealthed &&
        p.attackerDefId !== 'r_turret' &&
        p.style !== 'orb' &&
        p.style !== 'dung'
      ) {
        p.targetX = target.x;
        p.targetY = target.y;
      }
      const totalDist = Math.max(1, Math.hypot(p.targetX - p.startX, p.targetY - p.startY));
      if (p.style === 'blood') {
        // Blood squirt shoots out fast and visibly slows down as gravity pulls it to the ground
        const decel = Math.max(0.28, 1.42 - p.progress * 1.16);
        p.progress += (p.speed * decel * dt) / totalDist;
      } else {
        p.progress += p.flightTime && p.flightTime > 0 ? dt / p.flightTime : (p.speed * dt) / totalDist;
      }

      if (p.attackerDefId === 'm_porcupine_burst') {
        const nextProgress = Math.min(1, p.progress);
        const nextX = p.startX + (p.targetX - p.startX) * nextProgress;
        const nextY = p.startY + (p.targetY - p.startY) * nextProgress;
        let hitSomething = false;
        let rockImpact = false;
        let impactX = nextX;
        let impactY = nextY;
        const segDx = nextX - p.x;
        const segDy = nextY - p.y;
        const segLen = Math.hypot(segDx, segDy);
        const segLenSq = segDx * segDx + segDy * segDy;

        const rSteps = Math.max(1, Math.ceil(segLen / 8));
        for (let s = 1; s <= rSteps; s++) {
          const frac = s / rSteps;
          const rx = p.x + segDx * frac;
          const ry = p.y + segDy * frac;
          const rtx = Math.floor(rx / TILE_SIZE);
          const rty = Math.floor(ry / TILE_SIZE);
          if (
            rtx >= 0 &&
            rty >= 0 &&
            rtx < this.mapTiles &&
            rty < this.mapTiles &&
            this.map.tiles[rty * this.mapTiles + rtx] === 2
          ) {
            hitSomething = true;
            rockImpact = true;
            impactX = rx;
            impactY = ry;
            break;
          }
        }

        if (!rockImpact) {
          for (const eu of [...this.units]) {
            if (this.areAllies(eu.owner, p.owner) || eu.hp <= 0 || eu.cloakTimer > 0 || eu.transportId != null) continue;
            const r = UNIT_DEFS[eu.defId].size + 5;
            const tProj =
              segLenSq > 0.0001
                ? Math.max(0, Math.min(1, ((eu.x - p.x) * segDx + (eu.y - p.y) * segDy) / segLenSq))
                : 0;
            const cx = p.x + segDx * tProj;
            const cy = p.y + segDy * tProj;
            if (Math.hypot(eu.x - cx, eu.y - cy) <= r) {
              impactX = cx;
              impactY = cy;
              hitSomething = true;
              const tent = this.findProtectingSilkTentForUnit(eu, p.startX, p.startY);
              if (tent) {
                this.applyDamageToEntity(tent.id, p.damage, 0, 0, p.owner, p.attackerEntityId, false);
              } else {
                this.applyDamageToEntity(eu.id, p.damage, 0, 0, p.owner, p.attackerEntityId, false);
              }
              break;
            }
          }
        }
        if (!hitSomething) {
          for (const eb of [...this.buildings]) {
            if (this.areAllies(eb.owner, p.owner) || eb.hp <= 0) continue;
            const edge = this.closestPointOnBuilding(eb, nextX, nextY);
            if (edge.dist <= 8) {
              impactX = edge.px;
              impactY = edge.py;
              hitSomething = true;
              this.applyDamageToEntity(eb.id, p.damage * p.buildingMult, 0, 0, p.owner, p.attackerEntityId, false);
              break;
            }
          }
        }
        if (!hitSomething) {
          for (const obs of [...(this.map.obstacles ?? [])]) {
            if (obs.hp <= 0) continue;
            const edge = this.closestPointOnObstacle(obs, nextX, nextY);
            if (edge.dist <= 8) {
              impactX = edge.px;
              impactY = edge.py;
              hitSomething = true;
              this.applyDamageToEntity(obs.id, p.damage * p.buildingMult, 0, 0, p.owner, p.attackerEntityId, false);
              break;
            }
          }
        }
        if (hitSomething) {
          for (let k = 0; k < 4; k++) {
            this.pushParticleAt(impactX, impactY, {
              x: impactX,
              y: impactY,
              vx: (Math.random() - 0.5) * 90,
              vy: (Math.random() - 0.5) * 90,
              size: 2.6,
              color: rockImpact ? '#a8a29e' : k % 2 === 0 ? '#fef3c7' : '#27272a',
              alpha: 0.95,
              life: 0.2,
              maxLife: 0.2,
              kind: 'spark',
            });
          }
          continue;
        }
      } else if (!p.lineCrush && !p.piercing) {
        const isLobberProj =
          p.style === 'orb' || p.style === 'dung' || p.style === 'stink' || p.style === 'boulder' || Boolean(p.isBigWeb);
        const isFlyerProj = Boolean(p.attackerDefId && UNIT_DEFS[p.attackerDefId]?.isFlyer);
        const targetUnitAirborne = Boolean(
          p.targetIsAirborne ||
            (target?.kind === 'unit' &&
              (() => {
                const tu = this.units.find((eu) => eu.id === target.id);
                return Boolean(tu && this.isUnitAirborne(tu));
              })())
        );
        if (!isLobberProj && !isFlyerProj && !targetUnitAirborne) {
          const nextProgress = Math.min(1, p.progress);
          const nextX = p.startX + (p.targetX - p.startX) * nextProgress;
          const nextY = p.startY + (p.targetY - p.startY) * nextProgress;
          const stepDist = Math.hypot(nextX - p.x, nextY - p.y);
          const steps = Math.max(1, Math.ceil(stepDist / 8));
          const targetPerched =
            target?.kind === 'unit'
              ? (() => {
                  const tu = this.units.find((eu) => eu.id === target.id);
                  return tu && this.isDracoPerchedOnRock(tu)
                    ? { tx: Math.floor(tu.x / TILE_SIZE), ty: Math.floor(tu.y / TILE_SIZE) }
                    : undefined;
                })()
              : undefined;
          let rockHit: { x: number; y: number } | null = null;
          for (let s = 1; s <= steps; s++) {
            const frac = s / steps;
            const rx = p.x + (nextX - p.x) * frac;
            const ry = p.y + (nextY - p.y) * frac;
            const rtx = Math.floor(rx / TILE_SIZE);
            const rty = Math.floor(ry / TILE_SIZE);
            if (rtx < 0 || rty < 0 || rtx >= this.mapTiles || rty >= this.mapTiles) continue;
            if (targetPerched && rtx === targetPerched.tx && rty === targetPerched.ty) continue;
            if (this.map.tiles[rty * this.mapTiles + rtx] === 2) {
              rockHit = { x: rx, y: ry };
              break;
            }
          }
          if (rockHit) {
            for (let k = 0; k < 4; k++) {
              this.pushParticleAt(rockHit.x, rockHit.y, {
                x: rockHit.x,
                y: rockHit.y,
                vx: (Math.random() - 0.5) * 80,
                vy: (Math.random() - 0.5) * 80 - 10,
                size: 2.5,
                color: k % 2 === 0 ? '#a8a29e' : '#e7e5e4',
                alpha: 0.92,
                life: 0.22,
                maxLife: 0.22,
                kind: 'spark',
              });
            }
            continue;
          }
        }
      }

      let logBlocked = false;
      if (p.lineCrush) {
        const nextProgress = Math.min(1, p.progress);
        const nextX = p.startX + (p.targetX - p.startX) * nextProgress;
        const nextY = p.startY + (p.targetY - p.startY) * nextProgress;
        let activeX = nextX;
        let activeY = nextY;

        if (p.attackerDefId === 'm_turret') {
          const stepDist = Math.hypot(nextX - p.x, nextY - p.y);
          const steps = Math.max(1, Math.ceil(stepDist / 8));
          for (let s = 1; s <= steps; s++) {
            const frac = s / steps;
            const sx = p.x + (nextX - p.x) * frac;
            const sy = p.y + (nextY - p.y) * frac;
            const tx = Math.floor(sx / TILE_SIZE);
            const ty = Math.floor(sy / TILE_SIZE);
            if (
              tx < 0 ||
              ty < 0 ||
              tx >= this.mapTiles ||
              ty >= this.mapTiles ||
              this.map.tiles[ty * this.mapTiles + tx] === 2
            ) {
              activeX = sx;
              activeY = sy;
              logBlocked = true;
              for (let k = 0; k < 7; k++) {
                const ang = Math.random() * Math.PI * 2;
                const spd = 40 + Math.random() * 65;
                this.pushParticleAt(sx, sy, {
                  x: sx,
                  y: sy,
                  vx: Math.cos(ang) * spd,
                  vy: Math.sin(ang) * spd * 0.7 - 16,
                  size: 3.1,
                  color: k % 2 === 0 ? '#b45309' : '#a8a29e',
                  alpha: 0.95,
                  life: 0.28,
                  maxLife: 0.28,
                  kind: 'spark',
                });
              }
              break;
            }
            let hitB: Building | null = null;
            for (const ob of [...this.buildings]) {
              if (ob.hp <= 0 || ob.id === p.attackerEntityId) continue;
              const odef = BUILDING_DEFS[ob.defId];
              if (odef.walkable && this.areAllies(ob.owner, p.owner)) continue;
              const bx0 = ob.tx * TILE_SIZE - 3;
              const by0 = ob.ty * TILE_SIZE - 3;
              const bx1 = (ob.tx + odef.tileWidth) * TILE_SIZE + 3;
              const by1 = (ob.ty + odef.tileHeight) * TILE_SIZE + 3;
              if (sx >= bx0 && sx <= bx1 && sy >= by0 && sy <= by1) {
                hitB = ob;
                break;
              }
            }
            if (hitB) {
              activeX = sx;
              activeY = sy;
              logBlocked = true;
              if (!this.areAllies(hitB.owner, p.owner) && !p.hitBuildingIds?.includes(hitB.id)) {
                if (!p.hitBuildingIds) p.hitBuildingIds = [];
                p.hitBuildingIds.push(hitB.id);
                this.applyDamageToEntity(hitB.id, p.damage * p.buildingMult, 0, 0, p.owner, p.attackerEntityId, false);
              }
              for (let k = 0; k < 7; k++) {
                const ang = Math.random() * Math.PI * 2;
                const spd = 45 + Math.random() * 68;
                this.pushParticleAt(sx, sy, {
                  x: sx,
                  y: sy,
                  vx: Math.cos(ang) * spd,
                  vy: Math.sin(ang) * spd * 0.7 - 16,
                  size: 3.2,
                  color: k % 3 === 0 ? '#fef3c7' : k % 3 === 1 ? '#b45309' : '#78350f',
                  alpha: 0.95,
                  life: 0.28,
                  maxLife: 0.28,
                  kind: 'spark',
                });
              }
              break;
            }
          }
        }

        for (const eu of [...this.units]) {
          if (
            !this.areAllies(eu.owner, p.owner) &&
            eu.hp > 0 &&
            eu.cloakTimer <= 0 &&
            !this.isUnitAirborne(eu) &&
            Math.hypot(eu.x - activeX, eu.y - activeY) <= 22 &&
            (p.attackerDefId !== 'm_turret' ||
              this.hasClearLineOfSight(p.x, p.y, eu.x, eu.y, p.attackerEntityId))
          ) {
            const tent =
              p.attackerDefId === 'm_turret'
                ? this.findProtectingSilkTentForUnit(eu, p.startX, p.startY)
                : null;
            if (tent) {
              this.applyDamageToEntity(tent.id, p.damage * dt * 4.5, 0, 0, p.owner, p.attackerEntityId, false);
            } else {
              this.applyDamageToEntity(eu.id, p.damage * dt * 4.5, 0, 0, p.owner, p.attackerEntityId, false);
            }
          }
        }
        if (p.attackerDefId !== 'm_turret') {
          for (const eb of [...this.buildings]) {
            if (!this.areAllies(eb.owner, p.owner) && eb.hp > 0 && !p.hitBuildingIds?.includes(eb.id)) {
              const edge = this.closestPointOnBuilding(eb, p.x, p.y);
              if (edge.dist <= 18) {
                if (!p.hitBuildingIds) p.hitBuildingIds = [];
                p.hitBuildingIds.push(eb.id);
                this.applyDamageToEntity(eb.id, p.damage * p.buildingMult, 0, 0, p.owner, p.attackerEntityId, false);
                for (let k = 0; k < 4; k++) {
                  this.pushParticleAt(edge.px, edge.py, {
                    x: edge.px,
                    y: edge.py,
                    vx: (Math.random() - 0.5) * 90,
                    vy: -20 - Math.random() * 35,
                    size: 2.8,
                    color: k % 2 === 0 ? '#d97706' : '#d6d3d1',
                    alpha: 1,
                    life: 0.25,
                    maxLife: 0.25,
                    kind: 'spark',
                  });
                }
              }
            }
          }
        }
        if (Math.random() < 0.45) {
          this.pushParticleAt(activeX, activeY, {
            x: activeX + (Math.random() - 0.5) * 12,
            y: activeY + (Math.random() - 0.5) * 12,
            vx: (Math.random() - 0.5) * 28,
            vy: -14 - Math.random() * 14,
            size: 3,
            color: Math.random() < 0.5 ? '#a8a29e' : '#78350f',
            alpha: 0.75,
            life: 0.25,
            maxLife: 0.25,
            kind: 'smoke',
          });
        }
        if (logBlocked) continue;
      }

      if (p.piercing) {
        const nextProgress = Math.min(1, p.progress);
        const nextX = p.startX + (p.targetX - p.startX) * nextProgress;
        const nextY = p.startY + (p.targetY - p.startY) * nextProgress;
        const segDx = nextX - p.x;
        const segDy = nextY - p.y;
        const segLen = Math.hypot(segDx, segDy);
        const segLenSq = segDx * segDx + segDy * segDy;
        let rockBlocked = false;
        let blockX = nextX;
        let blockY = nextY;

        const rSteps = Math.max(1, Math.ceil(segLen / 8));
        for (let s = 1; s <= rSteps; s++) {
          const frac = s / rSteps;
          const rx = p.x + segDx * frac;
          const ry = p.y + segDy * frac;
          const rtx = Math.floor(rx / TILE_SIZE);
          const rty = Math.floor(ry / TILE_SIZE);
          if (
            rtx >= 0 &&
            rty >= 0 &&
            rtx < this.mapTiles &&
            rty < this.mapTiles &&
            this.map.tiles[rty * this.mapTiles + rtx] === 2
          ) {
            rockBlocked = true;
            blockX = rx;
            blockY = ry;
            break;
          }
        }

        const endX = rockBlocked ? blockX : nextX;
        const endY = rockBlocked ? blockY : nextY;
        const hitSegDx = endX - p.x;
        const hitSegDy = endY - p.y;
        const hitSegLenSq = hitSegDx * hitSegDx + hitSegDy * hitSegDy;
        if (!p.hitUnitIds) p.hitUnitIds = [];
        if (!p.hitBuildingIds) p.hitBuildingIds = [];

        for (const eu of [...this.units]) {
          if (
            this.areAllies(eu.owner, p.owner) ||
            eu.hp <= 0 ||
            eu.cloakTimer > 0 ||
            eu.isBurrowed ||
            eu.transportId != null ||
            p.hitUnitIds.includes(eu.id)
          ) {
            continue;
          }
          const r = UNIT_DEFS[eu.defId].size + 7;
          const tProj =
            hitSegLenSq > 0.0001
              ? Math.max(0, Math.min(1, ((eu.x - p.x) * hitSegDx + (eu.y - p.y) * hitSegDy) / hitSegLenSq))
              : 0;
          const cx = p.x + hitSegDx * tProj;
          const cy = p.y + hitSegDy * tProj;
          if (Math.hypot(eu.x - cx, eu.y - cy) <= r) {
            p.hitUnitIds.push(eu.id);
            const tent = this.findProtectingSilkTentForUnit(eu, p.startX, p.startY);
            if (tent) {
              if (!p.hitBuildingIds.includes(tent.id)) {
                p.hitBuildingIds.push(tent.id);
                this.applyDamageToEntity(tent.id, p.damage, 0, 0, p.owner, p.attackerEntityId, false);
              }
            } else {
              this.applyDamageToEntity(eu.id, p.damage, 0, 0, p.owner, p.attackerEntityId, false);
              if (p.disableDuration && p.disableDuration > 0 && eu.hp > 0) {
                eu.disabledTimer = Math.max(eu.disabledTimer ?? 0, p.disableDuration);
              }
            }
            for (let k = 0; k < 4; k++) {
              this.pushParticleAt(cx, cy, {
                x: cx,
                y: cy,
                vx: (Math.random() - 0.5) * 95,
                vy: (Math.random() - 0.5) * 95 - 10,
                size: k % 2 === 0 ? 3.0 : 2.1,
                color: k % 3 === 0 ? '#fda4af' : k % 2 === 0 ? '#dc2626' : '#7f1d1d',
                alpha: 0.95,
                life: 0.26,
                maxLife: 0.26,
                kind: 'spark',
              });
            }
          }
        }

        for (const eb of [...this.buildings]) {
          if (this.areAllies(eb.owner, p.owner) || eb.hp <= 0 || p.hitBuildingIds.includes(eb.id)) continue;
          const edge = this.closestPointOnBuilding(eb, endX, endY);
          if (edge.dist <= 9) {
            p.hitBuildingIds.push(eb.id);
            this.applyDamageToEntity(eb.id, p.damage * p.buildingMult, 0, 0, p.owner, p.attackerEntityId, false);
            for (let k = 0; k < 4; k++) {
              this.pushParticleAt(edge.px, edge.py, {
                x: edge.px,
                y: edge.py,
                vx: (Math.random() - 0.5) * 75,
                vy: -14 - Math.random() * 28,
                size: 2.5,
                color: k % 2 === 0 ? '#dc2626' : '#7f1d1d',
                alpha: 0.92,
                life: 0.24,
                maxLife: 0.24,
                kind: 'spark',
              });
            }
          }
        }

        for (const obs of [...(this.map.obstacles ?? [])]) {
          if (obs.hp <= 0 || p.hitBuildingIds.includes(obs.id)) continue;
          const edge = this.closestPointOnObstacle(obs, endX, endY);
          if (edge.dist <= 9) {
            p.hitBuildingIds.push(obs.id);
            this.applyDamageToEntity(obs.id, p.damage * p.buildingMult, 0, 0, p.owner, p.attackerEntityId, false);
          }
        }

        if (rockBlocked) {
          this.scorches.push({
            x: blockX,
            y: blockY,
            radius: 8 + Math.round(Math.random() * 2),
            life: 4.5,
            maxLife: 4.5,
            kind: 'dark_crimson_splatter',
            seed: Math.floor(Math.random() * 2147483646) + 1,
          });
          for (let k = 0; k < 6; k++) {
            this.pushParticleAt(blockX, blockY, {
              x: blockX,
              y: blockY,
              vx: (Math.random() - 0.5) * 75,
              vy: (Math.random() - 0.5) * 75 - 10,
              size: 2.0 + Math.random() * 1.4,
              color: k % 3 === 0 ? '#450a0a' : k % 2 === 0 ? '#991b1b' : '#7f1d1d',
              alpha: 0.92,
              life: 0.28,
              maxLife: 0.28,
              kind: 'blood',
            });
          }
          continue;
        }

        if (p.progress >= 1) {
          // Leave a dark crimson splatter matching reptile death blood where the shot lands
          this.scorches.push({
            x: endX,
            y: endY,
            radius: 9 + Math.round(Math.random() * 3),
            life: 5.5,
            maxLife: 5.5,
            kind: 'dark_crimson_splatter',
            seed: Math.floor(Math.random() * 2147483646) + 1,
          });
          for (let k = 0; k < 7; k++) {
            const ang = Math.random() * Math.PI * 2;
            const spd = 18 + Math.random() * 44;
            this.pushParticleAt(endX, endY, {
              x: endX,
              y: endY,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd * 0.75 - 8,
              size: 1.9 + Math.random() * 1.6,
              color: k % 4 === 0 ? '#450a0a' : k % 3 === 0 ? '#b91c1c' : k % 2 === 0 ? '#991b1b' : '#7f1d1d',
              alpha: 0.92,
              life: 0.28 + Math.random() * 0.14,
              maxLife: 0.42,
              kind: 'blood',
            });
          }
          continue;
        }

        p.x = nextX;
        p.y = nextY;
        if (Math.random() < 0.7) {
          const arcY = p.y - (p.startLift ?? 0) * (1 - p.progress) - Math.sin(p.progress * Math.PI) * 14;
          this.pushParticleAt(p.x, p.y, {
            x: p.x + (Math.random() - 0.5) * 6,
            y: arcY + (Math.random() - 0.5) * 4,
            vx: (Math.random() - 0.5) * 26,
            vy: 14 + Math.random() * 24,
            size: 1.8 + Math.random() * 1.5,
            color: Math.random() < 0.35 ? '#450a0a' : Math.random() < 0.65 ? '#881313' : '#7f1d1d',
            alpha: 0.9,
            life: 0.24 + Math.random() * 0.14,
            maxLife: 0.38,
            kind: 'blood',
          });
        }
        remaining.push(p);
        continue;
      }

        if (p.progress >= 1) {
          const isLightSlow = (p.slowFactor ?? 0.55) > 0.6;
          const slowDuration = p.slowOnHit ? (isLightSlow ? 2.2 : 3.0) : 0;
          const slowFactor = p.slowFactor ?? 0.55;

          if (p.isBigWeb) {
            const webRadius = p.splashRadius > 0 ? p.splashRadius : 58;
            this.groundEffects.push({
              id: this.nextEntityId++,
              owner: p.owner,
              kind: 'web',
              x: p.targetX,
              y: p.targetY,
              radius: webRadius,
              life: 10,
              maxLife: 10,
            });
            this.pushParticleAt(p.targetX, p.targetY, {
              x: p.targetX,
              y: p.targetY,
              vx: 0,
              vy: 0,
              size: webRadius,
              color: '#f8fafc',
              alpha: 0.9,
              life: 0.35,
              maxLife: 0.35,
              kind: 'ring',
            });
          } else if (p.style === 'stink') {
            const radius = p.splashRadius > 0 ? p.splashRadius : 66;
            const stinkSlow = Boolean(p.slowOnHit);
            const stinkSlowFactor = p.slowFactor ?? 0.72;
            let hitUnitsCount = 0;
            const stinkInterceptedTents = new Set<number>();
            for (const eu of [...this.units]) {
              if (this.areAllies(eu.owner, p.owner) || eu.hp <= 0 || eu.cloakTimer > 0 || eu.transportId != null) continue;
              const d = Math.hypot(eu.x - p.targetX, eu.y - p.targetY);
              if (d <= radius + UNIT_DEFS[eu.defId].size) {
                const tent = this.findProtectingSilkTentForUnit(eu, p.startX, p.startY);
                if (tent) {
                  if (!stinkInterceptedTents.has(tent.id)) {
                    stinkInterceptedTents.add(tent.id);
                    this.applyDamageToEntity(tent.id, p.damage, 0, 0, p.owner, p.attackerEntityId, false);
                  }
                  continue;
                }
                hitUnitsCount++;
                eu.disabledTimer = Math.max(eu.disabledTimer ?? 0, 3.5);
                eu.isCharging = false;
                eu.chargeReady = false;
                eu.healAnimTimer = 0;
                eu.healTargets = undefined;
                eu.sprayAnimTimer = 0;
                if (stinkSlow) {
                  if (eu.slowTimer <= 0.05 || (eu.slowFactor ?? 1) >= stinkSlowFactor) {
                    eu.slowFactor = stinkSlowFactor;
                  }
                  eu.slowTimer = Math.max(eu.slowTimer, 5);
                }
                this.applyDamageToEntity(eu.id, p.damage, 0, 0, p.owner, p.attackerEntityId, false);
              }
            }
            for (const eb of [...this.buildings]) {
              if (this.areAllies(eb.owner, p.owner) || eb.hp <= 0 || stinkInterceptedTents.has(eb.id)) continue;
              const edge = this.closestPointOnBuilding(eb, p.targetX, p.targetY);
              if (edge.dist <= radius) {
                this.applyDamageToEntity(eb.id, p.damage * p.buildingMult, 0, 0, p.owner, p.attackerEntityId, false);
              }
            }
            this.pushParticleAt(p.targetX, p.targetY, {
              x: p.targetX,
              y: p.targetY,
              vx: 0,
              vy: 0,
              size: radius * 1.05,
              color: stinkSlow ? '#16a34a' : '#4ade80',
              alpha: stinkSlow ? 0.85 : 0.75,
              life: 0.75,
              maxLife: 0.75,
              kind: 'ring',
            });
            for (let k = 0; k < 28; k++) {
              const ang = (k / 28) * Math.PI * 2 + Math.random() * 0.4;
              const rad = (k < 6 ? 0.22 : 0.85) * Math.random() * radius;
              const px = p.targetX + Math.cos(ang) * rad;
              const py = p.targetY + Math.sin(ang) * rad;
              this.pushParticleAt(p.targetX, p.targetY, {
                x: px,
                y: py,
                vx: Math.cos(ang) * (8 + Math.random() * 14),
                vy: Math.sin(ang) * (6 + Math.random() * 10) - 8 - Math.random() * 8,
                size: 10 + Math.random() * 8,
                color: stinkSlow
                  ? k % 4 === 0
                    ? '#4ade80'
                    : k % 4 === 1
                    ? '#22c55e'
                    : k % 4 === 2
                    ? '#16a34a'
                    : '#15803d'
                  : k % 4 === 0
                  ? '#bef264'
                  : k % 4 === 1
                  ? '#84cc16'
                  : k % 4 === 2
                  ? '#4ade80'
                  : '#22c55e',
                alpha: stinkSlow ? 0.64 : 0.56,
                life: 1.65 + Math.random() * 0.75,
                maxLife: 2.4,
                kind: 'smoke',
              });
            }
            if (hitUnitsCount > 0) {
              this.pushFloatingText({
                x: p.targetX,
                y: p.targetY - 18,
                text: stinkSlow ? 'DISABLED & SLOWED! 5s' : 'DISABLED! 5s',
                color: stinkSlow ? '#4ade80' : '#bef264',
                life: 1.1,
                maxLife: 1.1,
              });
            }
          } else if (p.splashRadius > 0) {
            this.applySplashDamage(
              p.owner,
              p.targetX,
              p.targetY,
              p.splashRadius,
              p.damage,
              p.poisonDps,
              p.poisonDuration,
              p.buildingMult,
              p.attackerEntityId,
              slowDuration,
              slowFactor,
              !p.lineCrush && p.style !== 'boulder',
              p.hitBuildingIds,
              p.attackerDefId === 'm_turret',
              undefined,
              p.style === 'dung' ? undefined : p.targetId,
              { x: p.startX, y: p.startY },
              p.allowSelfTarget ? p.targetId : undefined
            );
            if (p.scatterOnHit) {
              const baseAng = Math.atan2(p.targetY - p.startY, p.targetX - p.startX);
              const offsets = [-0.42, 0, 0.42];
              const distances = [78, 96, 78];
              for (let k = 0; k < offsets.length; k++) {
                const ang = baseAng + offsets[k];
                const dist = distances[k];
                const sx = Math.max(24, Math.min(this.worldSize - 24, p.targetX + Math.cos(ang) * dist));
                const sy = Math.max(24, Math.min(this.worldSize - 24, p.targetY + Math.sin(ang) * dist));
                remaining.push({
                  id: this.nextEntityId++,
                  owner: p.owner,
                  attackerEntityId: p.attackerEntityId,
                  attackerDefId: 'i_beetle_splatter',
                  style: 'dung',
                  x: p.targetX,
                  y: p.targetY,
                  startX: p.targetX,
                  startY: p.targetY,
                  targetId: 0,
                  targetX: sx,
                  targetY: sy,
                  speed: 250,
                  damage: 11,
                  buildingMult: 1,
                  poisonDps: 0,
                  poisonDuration: 0,
                  splashRadius: 22,
                  slowOnHit: false,
                  scatterOnHit: false,
                  lineCrush: false,
                  progress: 0,
                });
              }
            }
            this.pushParticleAt(p.targetX, p.targetY, {
              x: p.targetX,
              y: p.targetY,
              vx: 0,
              vy: 0,
              size: p.splashRadius * 0.95,
              color: p.style === 'orb' ? '#f97316' : p.style === 'fire' ? '#f97316' : '#a16207',
              alpha: 0.95,
              life: 0.28,
              maxLife: 0.28,
              kind: 'ring',
            });
            if (p.style === 'orb') {
              // Exploding egg shockwave + yolk blobs + cracked eggshell fragments
              this.pushParticleAt(p.targetX, p.targetY, {
                x: p.targetX,
                y: p.targetY,
                vx: 0,
                vy: 0,
                size: p.splashRadius * 0.58,
                color: '#fef08a',
                alpha: 0.95,
                life: 0.24,
                maxLife: 0.24,
                kind: 'ring',
              });
              for (let k = 0; k < 14; k++) {
                const ang = (k / 14) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
                const spd = 55 + Math.random() * 95;
                const isShell = k % 3 === 0;
                const isYolk = k % 3 === 1;
                this.pushParticleAt(p.targetX, p.targetY, {
                  x: p.targetX + Math.cos(ang) * 3,
                  y: p.targetY + Math.sin(ang) * 3,
                  vx: Math.cos(ang) * spd,
                  vy: Math.sin(ang) * spd - (24 + Math.random() * 18),
                  size: isShell ? 3.8 : isYolk ? 3.2 : 2.6,
                  color: isShell ? '#fffbeb' : isYolk ? '#facc15' : '#f97316',
                  alpha: 1,
                  life: 0.36 + Math.random() * 0.14,
                  maxLife: 0.5,
                  kind: isYolk ? 'blood' : 'spark',
                });
              }
              this.scorches.push({
                x: p.targetX,
                y: p.targetY,
                radius: Math.max(11, Math.round(p.splashRadius * 0.30)),
                life: 6.5,
                maxLife: 6.5,
                kind: 'egg_splatter',
                seed: Math.floor(Math.random() * 2147483646) + 1,
              });
              this.pushSpatialSound(p.targetX, p.targetY, { kind: 'explosion', heavy: false });
            } else if (p.style === 'dung') {
              const isPiece = p.attackerDefId === 'i_beetle_splatter';
              const splatLife = isPiece ? 4.5 : 6.5;
              this.scorches.push({
                x: p.targetX,
                y: p.targetY,
                radius: Math.max(9, Math.round(p.splashRadius * (isPiece ? 0.56 : 0.64))),
                life: splatLife,
                maxLife: splatLife,
                kind: 'dung_splatter',
                seed: Math.floor(Math.random() * 2147483646) + 1,
              });
              const clumpCount = isPiece ? 5 : 11;
              for (let k = 0; k < clumpCount; k++) {
                const ang = (k / clumpCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
                const spd = (isPiece ? 34 : 48) + Math.random() * (isPiece ? 44 : 68);
                this.pushParticleAt(p.targetX, p.targetY, {
                  x: p.targetX + Math.cos(ang) * 4,
                  y: p.targetY + Math.sin(ang) * 4,
                  vx: Math.cos(ang) * spd,
                  vy: Math.sin(ang) * spd * 0.78 - (14 + Math.random() * 18),
                  size: isPiece ? 2.1 + Math.random() * 1.4 : 2.6 + Math.random() * 2.0,
                  color: k % 3 === 0 ? '#a16207' : k % 2 === 0 ? '#713f12' : '#4c2c06',
                  alpha: 0.95,
                  life: 0.3 + Math.random() * 0.16,
                  maxLife: 0.46,
                  kind: 'blood',
                });
              }
            } else if (p.style === 'boulder') {
              this.scorches.push({ x: p.targetX, y: p.targetY, radius: 15, life: 10, maxLife: 10 });
              this.pushParticleAt(p.targetX, p.targetY, {
                x: p.targetX,
                y: p.targetY,
                vx: 0,
                vy: 0,
                size: p.splashRadius * 0.7,
                color: '#d6d3d1',
                alpha: 0.92,
                life: 0.32,
                maxLife: 0.32,
                kind: 'ring',
              });
              for (let k = 0; k < 12; k++) {
                const ang = (k / 12) * Math.PI * 2 + Math.random() * 0.35;
                const spd = 48 + Math.random() * 82;
                this.pushParticleAt(p.targetX, p.targetY, {
                  x: p.targetX + Math.cos(ang) * 4,
                  y: p.targetY + Math.sin(ang) * 4,
                  vx: Math.cos(ang) * spd,
                  vy: Math.sin(ang) * spd * 0.72 - (20 + Math.random() * 18),
                  size: k % 3 === 0 ? 4.0 : 2.8,
                  color: k % 3 === 0 ? '#a8a29e' : k % 3 === 1 ? '#78716c' : '#57534e',
                  alpha: 0.95,
                  life: 0.36 + Math.random() * 0.14,
                  maxLife: 0.5,
                  kind: k % 4 === 0 ? 'smoke' : 'spark',
                });
              }
              this.triggerShakeAt(p.targetX, p.targetY, 0.2, 4.2);
              this.pushSpatialSound(p.targetX, p.targetY, { kind: 'explosion', heavy: true });
            } else if (p.style === 'fire') {
              this.scorches.push({ x: p.targetX, y: p.targetY, radius: 14, life: 12, maxLife: 12 });
              this.triggerShakeAt(p.targetX, p.targetY, 0.14, 3.0);
            } else if (p.style === 'stone') {
              this.triggerShakeAt(p.targetX, p.targetY, 0.12, 2.4);
            }
          } else if (target) {
            const isSelfTargetHit = Boolean(p.allowSelfTarget && target.owner === p.owner);
            let interceptedTent: Building | null = null;
            if (target.kind === 'unit' && !isSelfTargetHit) {
              const tu = this.units.find((x) => x.id === target.id);
              if (tu) {
                interceptedTent = this.findProtectingSilkTentForUnit(tu, p.startX, p.startY);
              }
            }
            if (interceptedTent) {
              this.applyDamageToEntity(
                interceptedTent.id,
                p.damage,
                0,
                0,
                p.owner,
                p.attackerEntityId,
                false
              );
              for (let k = 0; k < 4; k++) {
                this.pushParticleAt(p.targetX, p.targetY, {
                  x: p.targetX,
                  y: p.targetY,
                  vx: (Math.random() - 0.5) * 65,
                  vy: -14 - Math.random() * 24,
                  size: 2.6,
                  color: k % 2 === 0 ? '#ffffff' : '#cbd5e1',
                  alpha: 0.92,
                  life: 0.24,
                  maxLife: 0.24,
                  kind: 'spark',
                });
              }
            } else {
              this.applyDamageToEntity(
                target.id,
                target.kind === 'building' ? p.damage * p.buildingMult : p.damage,
                p.poisonDps,
                p.poisonDuration,
                p.owner,
                p.attackerEntityId,
                false,
                slowDuration,
                slowFactor,
                isSelfTargetHit
              );
            }
          }

        if (p.style === 'stone') {
          this.pushParticleAt(p.targetX, p.targetY, {
            x: p.targetX,
            y: p.targetY,
            vx: 0,
            vy: 0,
            size: 16,
            color: '#d6d3d1',
            alpha: 0.85,
            life: 0.22,
            maxLife: 0.22,
            kind: 'ring',
          });
          for (let k = 0; k < 7; k++) {
            const ang = (k / 7) * Math.PI * 2 + Math.random() * 0.4;
            const spd = 45 + Math.random() * 65;
            this.pushParticleAt(p.targetX, p.targetY, {
              x: p.targetX,
              y: p.targetY,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd * 0.75 - 16,
              size: k % 2 === 0 ? 3.2 : 2.3,
              color: k % 3 === 0 ? '#e7e5e4' : k % 3 === 1 ? '#a8a29e' : '#57534e',
              alpha: 0.95,
              life: 0.28,
              maxLife: 0.28,
              kind: 'spark',
            });
          }
        } else if (p.style === 'log') {
          for (let k = 0; k < 8; k++) {
            const ang = (k / 8) * Math.PI * 2 + Math.random() * 0.35;
            const spd = 48 + Math.random() * 72;
            this.pushParticleAt(p.targetX, p.targetY, {
              x: p.targetX,
              y: p.targetY,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd * 0.7 - 16,
              size: k % 2 === 0 ? 3.5 : 2.5,
              color: k % 3 === 0 ? '#fef3c7' : k % 3 === 1 ? '#b45309' : '#78350f',
              alpha: 0.95,
              life: 0.30,
              maxLife: 0.30,
              kind: 'spark',
            });
          }
        } else if (p.style === 'quill') {
          for (let k = 0; k < 4; k++) {
            this.pushParticleAt(p.targetX, p.targetY, {
              x: p.targetX,
              y: p.targetY,
              vx: (Math.random() - 0.5) * 90,
              vy: (Math.random() - 0.5) * 90,
              size: 2.5,
              color: k % 2 === 0 ? '#fef3c7' : '#27272a',
              alpha: 1,
              life: 0.22,
              maxLife: 0.22,
              kind: 'spark',
            });
          }
        } else if (p.style === 'seed') {
          for (let k = 0; k < 5; k++) {
            const ang = (k / 5) * Math.PI * 2 + Math.random() * 0.5;
            const spd = 45 + Math.random() * 55;
            this.pushParticleAt(p.targetX, p.targetY, {
              x: p.targetX,
              y: p.targetY,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd - 12,
              size: k % 2 === 0 ? 2.8 : 2.1,
              color: k % 3 === 0 ? '#fde047' : k % 3 === 1 ? '#ca8a04' : '#4ade80',
              alpha: 0.95,
              life: 0.24,
              maxLife: 0.24,
              kind: 'spark',
            });
          }
        } else {
          const burstColor =
            p.style === 'venom' || p.style === 'acid' || p.style === 'stink'
              ? '#a3e635'
              : p.style === 'fire' || p.style === 'orb'
              ? '#fb923c'
              : p.style === 'web'
              ? '#f8fafc'
              : p.style === 'glue'
              ? '#fef08a'
              : '#d6d3d1';
          for (let k = 0; k < 4; k++) {
            this.pushParticleAt(p.targetX, p.targetY, {
              x: p.targetX,
              y: p.targetY,
              vx: (Math.random() - 0.5) * 85,
              vy: (Math.random() - 0.5) * 85,
              size: 2.5,
              color: burstColor,
              alpha: 1,
              life: 0.22,
              maxLife: 0.22,
              kind: 'spark',
            });
          }
        }
      } else {
        p.x = p.startX + (p.targetX - p.startX) * p.progress;
        p.y = p.startY + (p.targetY - p.startY) * p.progress;
        if (p.style === 'stink' && Math.random() < 0.88) {
          this.pushParticleAt(p.x, p.y, {
            x: p.x + (Math.random() - 0.5) * 22,
            y: p.y + (Math.random() - 0.5) * 16,
            vx: (Math.random() - 0.5) * 16,
            vy: -10 - Math.random() * 14,
            size: 6.5 + Math.random() * 5.5,
            color: p.upgraded
              ? Math.random() < 0.45
                ? '#16a34a'
                : Math.random() < 0.75
                ? '#22c55e'
                : '#4ade80'
              : Math.random() < 0.45
              ? '#84cc16'
              : Math.random() < 0.7
              ? '#4ade80'
              : '#a3e635',
            alpha: p.upgraded ? 0.65 : 0.58,
            life: 0.65 + Math.random() * 0.25,
            maxLife: 0.9,
            kind: 'smoke',
          });
        }
        remaining.push(p);
      }
    }
    this.projectiles = remaining;
  }

  private updateScorches(dt: number) {
    this.scorches = this.scorches.filter((s) => {
      s.life -= dt;
      return s.life > 0;
    });
  }

  private updateGroundEffects(dt: number) {
    const active: GroundEffect[] = [];
    for (const ge of this.groundEffects) {
      ge.life -= dt;
      if (ge.life <= 0) continue;
      if (ge.kind === 'honey') {
        for (const eu of this.units) {
          if (this.areAllies(eu.owner, ge.owner) || eu.hp <= 0 || eu.isBurrowed || eu.cloakTimer > 0) continue;
          const udef = UNIT_DEFS[eu.defId];
          if (udef.isFlyer) continue;
          if (Math.hypot(eu.x - ge.x, eu.y - ge.y) <= ge.radius + udef.size) {
            eu.slowTimer = Math.max(eu.slowTimer, 0.35);
          }
        }
      }
      active.push(ge);
    }
    this.groundEffects = active;
  }

  private updateMapHazardsAndObstacles(dt: number) {
    if (this.map.obstacles) {
      for (const obs of this.map.obstacles) {
        if ((obs.hitFlashTimer ?? 0) > 0) {
          obs.hitFlashTimer = Math.max(0, (obs.hitFlashTimer ?? 0) - dt);
        }
      }
    }
    const hazards = this.map.hazards;
    if (!hazards || hazards.length === 0) return;

    const thornDps = 14;
    for (const u of [...this.units]) {
      if (u.hp <= 0 || u.transportId != null || u.isBurrowed) continue;
      const def = UNIT_DEFS[u.defId];
      if (!def || this.isUnitAirborne(u, def)) continue;

      const { tRadius } = this.getUnitCollisionRadii(def.size, u.defId);
      const touchMargin = Math.max(tRadius + 14, def.size * 1.1, 20);
      let touching = false;
      for (const hz of hazards) {
        const htx = Math.floor(hz.x / TILE_SIZE);
        const hty = Math.floor(hz.y / TILE_SIZE);
        const left = htx * TILE_SIZE;
        const right = (htx + 1) * TILE_SIZE;
        const top = hty * TILE_SIZE;
        const bottom = (hty + 1) * TILE_SIZE;
        const cx = Math.max(left, Math.min(right, u.x));
        const cy = Math.max(top, Math.min(bottom, u.y));
        if (
          Math.hypot(u.x - cx, u.y - cy) <= touchMargin ||
          Math.hypot(u.x - hz.x, u.y - hz.y) <= hz.radius + def.size * 0.95
        ) {
          touching = true;
          break;
        }
      }
      if (!touching) continue;

      const dmg = thornDps * dt;
      u.lastDamagedAt = this.timeElapsed;
      if (u.shield > 0) {
        const absorbed = Math.min(u.shield, dmg);
        u.shield -= absorbed;
        const leftover = dmg - absorbed;
        if (leftover > 0) {
          u.hp -= leftover;
        }
      } else {
        u.hp -= dmg;
      }

      if (Math.random() < dt * 4.5) {
        u.hitFlashTimer = Math.max(u.hitFlashTimer, 0.08);
        this.pushParticleAt(u.x, u.y, {
          x: u.x + (Math.random() - 0.5) * 10,
          y: u.y + (Math.random() - 0.5) * 8,
          vx: (Math.random() - 0.5) * 44,
          vy: -20 - Math.random() * 24,
          size: 2.2,
          color: Math.random() < 0.5 ? '#ef4444' : '#84cc16',
          alpha: 0.9,
          life: 0.22,
          maxLife: 0.22,
          kind: 'blood',
        });
      }
      if (u.hp <= 0) {
        this.killUnit(u, null);
      }
    }
  }

  private applySplashDamage(
    attackerOwner: PlayerSlot,
    cx: number,
    cy: number,
    radius: number,
    damage: number,
    poisonDps: number,
    poisonDuration: number,
    buildingMult = 1,
    attackerUnitId?: number,
    slowDuration = 0,
    slowFactor = 0.55,
    canHitAir = true,
    skipBuildingIds?: number[],
    requireLineOfSight = false,
    maxTargets?: number,
    primaryTargetId?: number,
    rangedOrigin?: { x: number; y: number },
    allowSelfTargetId?: number
  ) {
    type SplashCandidate =
      | { kind: 'unit'; id: number; dist: number; sortDist: number; x: number; y: number }
      | { kind: 'building'; id: number; dist: number; sortDist: number; px: number; py: number }
      | { kind: 'obstacle'; id: number; dist: number; sortDist: number; px: number; py: number };

    const candidates: SplashCandidate[] = [];
    for (const u of [...this.units]) {
      const isAllowedSelf = Boolean(
        allowSelfTargetId !== undefined &&
          u.id === allowSelfTargetId &&
          u.id !== attackerUnitId &&
          u.owner === attackerOwner
      );
      if (
        (this.areAllies(u.owner, attackerOwner) && !isAllowedSelf) ||
        (!isAllowedSelf && u.cloakTimer > 0) ||
        u.transportId != null
      ) {
        continue;
      }
      if (!canHitAir && this.isUnitAirborne(u)) continue;
      const d = Math.hypot(u.x - cx, u.y - cy);
      if (d <= radius + UNIT_DEFS[u.defId].size) {
        if (requireLineOfSight && !this.hasClearLineOfSight(cx, cy, u.x, u.y, attackerUnitId)) continue;
        candidates.push({
          kind: 'unit',
          id: u.id,
          dist: d,
          sortDist: u.id === primaryTargetId ? -1 : d,
          x: u.x,
          y: u.y,
        });
      }
    }
    for (const b of [...this.buildings]) {
      const isAllowedSelf = Boolean(allowSelfTargetId !== undefined && b.id === allowSelfTargetId && b.owner === attackerOwner);
      if ((this.areAllies(b.owner, attackerOwner) && !isAllowedSelf) || skipBuildingIds?.includes(b.id)) continue;
      const edge = this.closestPointOnBuilding(b, cx, cy);
      if (edge.dist <= radius) {
        if (requireLineOfSight && !this.hasClearLineOfSight(cx, cy, edge.px, edge.py, attackerUnitId, b.id)) continue;
        candidates.push({
          kind: 'building',
          id: b.id,
          dist: edge.dist,
          sortDist: b.id === primaryTargetId ? -1 : edge.dist,
          px: edge.px,
          py: edge.py,
        });
      }
    }
    for (const obs of [...(this.map.obstacles ?? [])]) {
      if (obs.hp <= 0) continue;
      const edge = this.closestPointOnObstacle(obs, cx, cy);
      if (edge.dist <= radius) {
        candidates.push({
          kind: 'obstacle',
          id: obs.id,
          dist: edge.dist,
          sortDist: obs.id === primaryTargetId ? -1 : edge.dist,
          px: edge.px,
          py: edge.py,
        });
      }
    }
    if (maxTargets !== undefined && candidates.length > maxTargets) {
      candidates.sort((a, b) => a.sortDist - b.sortDist);
      candidates.length = maxTargets;
    }
    const interceptedTents = new Set<number>();
    const damagedBuildings = new Set<number>();
    for (const c of candidates) {
      const isAllowedSelf = allowSelfTargetId !== undefined && c.id === allowSelfTargetId;
      if (c.kind === 'unit') {
        const falloff = c.dist < radius * 0.45 ? 1 : 0.7;
        if (rangedOrigin && !isAllowedSelf) {
          const targetUnit = this.units.find((x) => x.id === c.id);
          const tent = targetUnit
            ? this.findProtectingSilkTentForUnit(targetUnit, rangedOrigin.x, rangedOrigin.y)
            : null;
          if (tent) {
            if (!interceptedTents.has(tent.id)) {
              interceptedTents.add(tent.id);
              damagedBuildings.add(tent.id);
              this.applyDamageToEntity(tent.id, damage * falloff, 0, 0, attackerOwner, attackerUnitId);
            }
            continue;
          }
        }
        this.applyDamageToEntity(
          c.id,
          damage * falloff,
          poisonDps,
          poisonDuration,
          attackerOwner,
          attackerUnitId,
          false,
          slowDuration,
          slowFactor,
          isAllowedSelf
        );
      } else if (c.kind === 'obstacle') {
        const obsFalloff = c.dist < radius * 0.45 ? 1.0 : 0.85;
        this.applyDamageToEntity(
          c.id,
          damage * obsFalloff * buildingMult,
          0,
          0,
          attackerOwner,
          attackerUnitId,
          false
        );
      } else {
        if (damagedBuildings.has(c.id)) continue;
        damagedBuildings.add(c.id);
        const bldgFalloff = buildingMult > 1 && c.dist < radius * 0.45 ? 1.0 : 0.85;
        this.applyDamageToEntity(
          c.id,
          damage * bldgFalloff * buildingMult,
          0,
          0,
          attackerOwner,
          attackerUnitId,
          false,
          0,
          0.55,
          isAllowedSelf
        );
      }
    }
  }

  private applyDamageToEntity(
    targetId: number,
    rawDamage: number,
    poisonDps: number,
    poisonDuration: number,
    attackerOwner: PlayerSlot,
    attackerUnitId?: number,
    isMelee = false,
    slowDuration = 0,
    slowFactor = 0.55,
    allowSelfDamage = false
  ) {
    const u = this.units.find((x) => x.id === targetId);
    if (u) {
      if (u.transportId != null) return;
      const isSelfHit = allowSelfDamage && attackerOwner === u.owner;
      if (this.areAllies(attackerOwner, u.owner) && !isSelfHit) return;
      if (u.cloakTimer > 0 && !isSelfHit) return;
      u.lastDamagedAt = this.timeElapsed;
      if (attackerUnitId && !this.areAllies(attackerOwner, u.owner)) {
        u.lastAttackerId = attackerUnitId;
        u.lastAttackedAt = this.timeElapsed;
      }
      if (u.shield > 0) {
        const absorbed = Math.min(u.shield, rawDamage);
        u.shield -= absorbed;
        u.shieldFlashTimer = 0.14;
        const leftover = rawDamage - absorbed;
        if (leftover > 0) {
          const armor = this.getUnitArmor(u);
          u.hp -= armor > 0 ? Math.max(1, leftover - armor) : leftover;
          u.hitFlashTimer = 0.12;
        }
      } else {
        const armor = this.getUnitArmor(u);
        u.hp -= armor > 0 ? Math.max(1, rawDamage - armor) : rawDamage;
        u.hitFlashTimer = 0.12;
      }

      if (poisonDps > 0 && poisonDuration > 0) {
        u.poisonTimer = Math.max(u.poisonTimer, poisonDuration);
        u.poisonDps = Math.max(u.poisonDps, poisonDps);
        u.poisonSourceOwner = attackerOwner;
        u.poisonSourceUnitId = attackerUnitId;
      }

      if (slowDuration > 0) {
        if (u.slowTimer <= 0.05 || (u.slowFactor ?? 1) >= slowFactor) {
          u.slowFactor = slowFactor;
        }
        u.slowTimer = Math.max(u.slowTimer, slowDuration);
      }

      const tDef = UNIT_DEFS[u.defId];
      if (isMelee && attackerUnitId && tDef.thornsDamage && u.hp > 0) {
        const attacker = this.units.find((x) => x.id === attackerUnitId);
        if (attacker && attacker.hp > 0 && !this.areAllies(attacker.owner, u.owner)) {
          const ownerPlayer = this.getPlayer(u.owner);
          const barbed = (ownerPlayer?.upgrades['r_barbs'] ?? 0) > 0;
          const reflect = barbed ? 18 : tDef.thornsDamage;
          attacker.hp -= reflect;
          attacker.hitFlashTimer = 0.1;
          if (attacker.hp <= 0) {
            this.killUnit(attacker, u.owner, u.id);
          }
        }
      }

      if (!this.areAllies(attackerOwner, u.owner)) {
        this.notifyUnderAttack(u.owner, u.x, u.y, 'army');
      }
      if (u.hp <= 0) {
        this.killUnit(u, attackerOwner, attackerUnitId);
      }
      return;
    }

    const b = this.buildings.find((x) => x.id === targetId);
    if (b) {
      const isSelfHit = allowSelfDamage && attackerOwner === b.owner;
      if (this.areAllies(attackerOwner, b.owner) && !isSelfHit) return;
      b.lastDamagedAt = this.timeElapsed;
      if (b.shield > 0) {
        const absorbed = Math.min(b.shield, rawDamage);
        b.shield -= absorbed;
        b.shieldFlashTimer = 0.14;
        if (b.silkShielded && b.shield <= 0.01) {
          b.shield = 0;
          b.silkShielded = false;
          const bdef = BUILDING_DEFS[b.defId];
          const stronger = bdef.race === 'reptiles' && ((this.getPlayer(b.owner)?.upgrades['r_stronger_skin'] ?? 0) > 0);
          b.maxShield = Math.round(bdef.shield * (stronger ? 1.25 : 1.0));
        }
        const leftover = rawDamage - absorbed;
        if (leftover > 0) {
          b.hp -= leftover;
          b.hitFlashTimer = 0.12;
        }
      } else {
        b.hp -= rawDamage;
        b.hitFlashTimer = 0.12;
      }

      if (!this.areAllies(attackerOwner, b.owner)) {
        const isHq = Boolean(BUILDING_DEFS[b.defId]?.isHq);
        this.notifyUnderAttack(b.owner, b.x, b.y, isHq ? 'hq' : 'base');
      }
      if (b.hp <= 0) {
        this.destroyBuilding(b);
      }
      return;
    }

    const obs = (this.map.obstacles ?? []).find((x) => x.id === targetId);
    if (obs && obs.hp > 0) {
      obs.hp -= rawDamage;
      obs.hitFlashTimer = 0.12;
      if (obs.hp <= 0) {
        this.destroyObstacle(obs);
      }
    }
  }

  private notifyUnderAttack(owner: PlayerSlot, x: number, y: number, kind: 'hq' | 'base' | 'army') {
    if (!this.humanSlots.has(owner)) return;
    const key = `${owner}:${kind}`;
    if (!this.alertCooldowns.has(key)) {
      this.alertCooldowns.set(key, kind === 'hq' ? 5.0 : 3.0);
      this.pushAlert(
        owner,
        kind === 'hq'
          ? 'Your HQ is under attack!'
          : kind === 'base'
          ? 'Your base is under attack!'
          : 'Your army is under attack!',
        x,
        y
      );
      this.pushSoundForSlot(owner, { kind: 'alert' });
    }
  }

  private killUnit(u: Unit, killerOwner: PlayerSlot | null, killerUnitId?: number) {
    u.hp = 0;
    this.cancelPendingBuilds(u);
    if (u.transportId != null) {
      const carrier = this.units.find((x) => x.id === u.transportId);
      if (carrier) {
        carrier.cargoUnitIds = carrier.cargoUnitIds.filter((id) => id !== u.id);
      }
      const sp = this.buildings.find((b) => b.id === u.transportId && b.garrisonUnitId === u.id);
      if (sp) {
        sp.garrisonUnitId = null;
      }
      u.transportId = null;
    }
    if (u.defId === 'm_elephant' && u.cargoUnitIds.length > 0) {
      this.unloadElephantCargo(u);
    }
    if (u.defId === 'r_chameleon') {
      for (const ally of this.units) {
        if (ally.id !== u.id && ally.cloakSourceId === u.id) {
          ally.cloakTimer = 0;
          ally.cloakSourceId = undefined;
          ally.cloakMaxTimer = undefined;
        }
      }
    }
    const ownerPlayer = this.getPlayer(u.owner);
    if (ownerPlayer) ownerPlayer.stats.unitsLost++;
    if (killerOwner !== null && !this.areAllies(killerOwner, u.owner)) {
      const killerPlayer = this.getPlayer(killerOwner);
      if (killerPlayer) killerPlayer.stats.enemiesKilled++;
    }
    if (killerUnitId && (killerOwner === null || !this.areAllies(killerOwner, u.owner))) {
      const ku = this.units.find((x) => x.id === killerUnitId);
      if (ku) {
        ku.kills++;
        if (ku.hp > 0 && !ku.isVeteran && isVeteranUnit(ku.defId, ku.kills)) {
          ku.isVeteran = true;
          const bonusHp = Math.max(1, Math.round(ku.maxHp * 0.15));
          ku.maxHp += bonusHp;
          ku.hp = Math.min(ku.maxHp, ku.hp + bonusHp);
          this.pushFloatingText({
            x: ku.x,
            y: ku.y - 22,
            text: `VETERAN! +${bonusHp} HP`,
            color: '#fde047',
            life: 1.3,
            maxLife: 1.3,
          });
          this.pushParticleAt(ku.x, ku.y, {
            x: ku.x,
            y: ku.y,
            vx: 0,
            vy: 0,
            size: 28,
            color: '#facc15',
            alpha: 0.95,
            life: 0.45,
            maxLife: 0.45,
            kind: 'ring',
          });
          for (let k = 0; k < 8; k++) {
            const ang = (k / 8) * Math.PI * 2;
            this.pushParticleAt(ku.x, ku.y, {
              x: ku.x,
              y: ku.y - 6,
              vx: Math.cos(ang) * 42,
              vy: Math.sin(ang) * 28 - 22,
              size: 3.2,
              color: k % 2 === 0 ? '#fef08a' : '#f59e0b',
              alpha: 1,
              life: 0.45,
              maxLife: 0.45,
              kind: 'spark',
            });
          }
        }
      }
    }

    const uDef = UNIT_DEFS[u.defId];
    if (u.race === 'insects') {
      const splatRadius = Math.round(uDef.size * 0.95 + (uDef.size >= 18 ? 4 : 0));
      const splatLife = 5.0 + Math.round((uDef.size - 12) * 0.25);
      this.scorches.push({
        x: u.x,
        y: u.y,
        radius: splatRadius,
        life: splatLife,
        maxLife: splatLife,
        kind: 'yellow_splatter',
        seed: Math.floor(Math.random() * 2147483646) + 1,
      });
      const dropCount = Math.max(8, Math.round(uDef.size * 0.8));
      const dropSpeed = 85 + uDef.size * 4;
      const sizeScale = uDef.size / 12;
      for (let k = 0; k < dropCount; k++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = dropSpeed * (0.35 + Math.random() * 0.85);
        this.pushParticleAt(u.x, u.y, {
          x: u.x + Math.cos(ang) * (uDef.size * 0.25),
          y: u.y + Math.sin(ang) * (uDef.size * 0.2),
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd * 0.8 - (18 + Math.random() * 24),
          size: (2.2 + Math.random() * 2.4) * sizeScale,
          color: k % 3 === 0 ? '#fef08a' : k % 3 === 1 ? '#facc15' : '#eab308',
          alpha: 1,
          life: 0.28 + Math.random() * 0.22,
          maxLife: 0.5,
          kind: 'blood',
        });
      }
    } else if (u.race === 'mammals') {
      const splatRadius = Math.round(uDef.size * 0.9 + (uDef.size >= 20 ? 5 : 0));
      const splatLife = 5.5 + Math.round((uDef.size - 11) * 0.25);
      this.scorches.push({
        x: u.x,
        y: u.y,
        radius: splatRadius,
        life: splatLife,
        maxLife: splatLife,
        kind: 'crimson_splatter',
        seed: Math.floor(Math.random() * 2147483646) + 1,
      });
      const dropCount = Math.max(8, Math.round(uDef.size * 0.78));
      const dropSpeed = 82 + uDef.size * 3.8;
      const sizeScale = uDef.size / 12;
      for (let k = 0; k < dropCount; k++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = dropSpeed * (0.35 + Math.random() * 0.85);
        this.pushParticleAt(u.x, u.y, {
          x: u.x + Math.cos(ang) * (uDef.size * 0.25),
          y: u.y + Math.sin(ang) * (uDef.size * 0.2),
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd * 0.8 - (16 + Math.random() * 22),
          size: (2.2 + Math.random() * 2.2) * sizeScale,
          color: k % 4 === 0 ? '#78350f' : k % 3 === 0 ? '#ef4444' : '#b91c1c',
          alpha: 1,
          life: 0.28 + Math.random() * 0.22,
          maxLife: 0.5,
          kind: k % 4 === 0 ? 'smoke' : 'blood',
        });
      }
    } else if (u.race === 'reptiles') {
      const splatRadius = Math.round(uDef.size * 0.9 + (uDef.size >= 20 ? 5 : 0));
      const splatLife = 5.5 + Math.round((uDef.size - 11) * 0.25);
      this.scorches.push({
        x: u.x,
        y: u.y,
        radius: splatRadius,
        life: splatLife,
        maxLife: splatLife,
        kind: 'dark_crimson_splatter',
        seed: Math.floor(Math.random() * 2147483646) + 1,
      });
      const dropCount = Math.max(8, Math.round(uDef.size * 0.78));
      const dropSpeed = 82 + uDef.size * 3.8;
      const sizeScale = uDef.size / 12;
      for (let k = 0; k < dropCount; k++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = dropSpeed * (0.35 + Math.random() * 0.85);
        this.pushParticleAt(u.x, u.y, {
          x: u.x + Math.cos(ang) * (uDef.size * 0.25),
          y: u.y + Math.sin(ang) * (uDef.size * 0.2),
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd * 0.8 - (16 + Math.random() * 22),
          size: (2.2 + Math.random() * 2.2) * sizeScale,
          color: k % 4 === 0 ? '#450a0a' : k % 3 === 0 ? '#991b1b' : '#7f1d1d',
          alpha: 1,
          life: 0.28 + Math.random() * 0.22,
          maxLife: 0.5,
          kind: k % 4 === 0 ? 'smoke' : 'blood',
        });
      }
    } else {
      for (let k = 0; k < 10; k++) {
        this.pushParticleAt(u.x, u.y, {
          x: u.x,
          y: u.y,
          vx: (Math.random() - 0.5) * 120,
          vy: (Math.random() - 0.5) * 120,
          size: 3 + Math.random() * 2,
          color: k % 2 === 0 ? '#f97316' : '#fde68a',
          alpha: 1,
          life: 0.35 + Math.random() * 0.2,
          maxLife: 0.55,
          kind: 'blood',
        });
      }
    }
    this.pushSpatialSound(u.x, u.y, {
      kind: 'unitDeath',
      defId: u.defId,
      race: u.race,
      heavy: uDef.size >= 17,
    });
    if (u.dazedOrigOwner !== undefined) {
      this.recomputeSupply(u.dazedOrigOwner);
    }
    this.recomputeSupply(u.owner);
  }

  private destroyBuilding(b: Building, suppressExplosion = false) {
    const def = BUILDING_DEFS[b.defId];
    if (b.garrisonUnitId != null) {
      this.unloadSightPostBuilding(b);
    }
    for (let dy = 0; dy < def.tileHeight; dy++) {
      for (let dx = 0; dx < def.tileWidth; dx++) {
        const idx = (b.ty + dy) * this.mapTiles + (b.tx + dx);
        const tile = this.map.tiles[idx];
        this.map.blocked[idx] = tile === 2 || tile === 3 ? 1 : 0;
        this.map.buildingBlocked[idx] = tile === 2 ? 1 : 0;
        this.map.gateOwners[idx] = -1;
      }
    }

    this.buildings = this.buildings.filter((x) => x.id !== b.id);
    this.syncBuildingGrid();
    if (def.isGate || def.isWall) {
      recomputeGateMasks(this.map, this.buildings, this.mapTiles);
    }
    if (!suppressExplosion) {
      this.scorches.push({ x: b.x, y: b.y, radius: def.tileWidth * 13, life: 22, maxLife: 22 });
      for (let k = 0; k < 20; k++) {
        this.pushParticleAt(b.x, b.y, {
          x: b.x + (Math.random() - 0.5) * 32,
          y: b.y + (Math.random() - 0.5) * 32,
          vx: (Math.random() - 0.5) * 160,
          vy: (Math.random() - 0.5) * 160,
          size: 4 + Math.random() * 4,
          color: k % 3 === 0 ? '#fbbf24' : k % 3 === 1 ? '#ef4444' : '#475569',
          alpha: 1,
          life: 0.5 + Math.random() * 0.3,
          maxLife: 0.8,
          kind: 'smoke',
        });
      }
    }
    this.pushSpatialSound(b.x, b.y, { kind: 'explosion', heavy: true });
    this.triggerShakeAt(b.x, b.y, 0.26, 6);
    this.recomputeSupply(b.owner);
    this.updateCreep();
  }

  private destroyObstacle(obs: MapObstacle) {
    for (let dy = 0; dy < obs.tileHeight; dy++) {
      for (let dx = 0; dx < obs.tileWidth; dx++) {
        const idx = (obs.ty + dy) * this.mapTiles + (obs.tx + dx);
        const tile = this.map.tiles[idx];
        this.map.blocked[idx] = tile === 2 || tile === 3 ? 1 : 0;
        this.map.buildingBlocked[idx] = tile === 2 ? 1 : 0;
      }
    }
    this.map.obstacles = (this.map.obstacles ?? []).filter((o) => o.id !== obs.id);
    this.scorches.push({ x: obs.x, y: obs.y, radius: obs.tileWidth * 13, life: 18, maxLife: 18 });
    for (let k = 0; k < 18; k++) {
      this.pushParticleAt(obs.x, obs.y, {
        x: obs.x + (Math.random() - 0.5) * 28,
        y: obs.y + (Math.random() - 0.5) * 28,
        vx: (Math.random() - 0.5) * 145,
        vy: (Math.random() - 0.5) * 145 - 12,
        size: 3.5 + Math.random() * 3.5,
        color: k % 3 === 0 ? '#78716c' : k % 3 === 1 ? '#a8a29e' : '#4d7c0f',
        alpha: 0.95,
        life: 0.45 + Math.random() * 0.25,
        maxLife: 0.7,
        kind: 'smoke',
      });
    }
    this.pushSpatialSound(obs.x, obs.y, { kind: 'explosion', heavy: false });
    this.triggerShakeAt(obs.x, obs.y, 0.2, 4);
  }

  private checkWinLoss() {
    if (this.isSandbox) return;
    for (const p of this.players) {
      const hasStandingKeyBuilding = this.buildings.some((b) => {
        if (b.owner !== p.id || b.hp <= 0 || !b.isComplete) return false;
        const def = BUILDING_DEFS[b.defId];
        if (!def || def.isSilkTent) return false;
        if (def.tileWidth <= 1 && def.tileHeight <= 1) return false;
        return true;
      });
      if (p.alive && !hasStandingKeyBuilding) {
        p.alive = false;
        const hasAliveAlly = this.players.some(
          (other) => other.id !== p.id && other.alive && this.areAllies(p.id, other.id)
        );
        if (this.humanSlots.has(p.id) && !hasAliveAlly) {
          this.pushSoundForSlot(p.id, { kind: 'victory', won: false });
        } else if (this.humanSlots.has(p.id) && hasAliveAlly) {
          this.pushAlert(p.id, 'All your buildings fell — sharing team vision with allies!');
        }
      }
    }
    const alivePlayers = this.players.filter((p) => p.alive);
    const aliveTeams = new Set(alivePlayers.map((p) => p.team));
    if (aliveTeams.size <= 1) {
      this.matchEnded = true;
      this.winnerTeam = aliveTeams.size === 1 ? [...aliveTeams][0] : null;
      this.winnerSlot = alivePlayers[0]?.id ?? null;
      for (const pl of this.players) {
        if (!this.humanSlots.has(pl.id)) continue;
        const won = this.winnerTeam != null && pl.team === this.winnerTeam;
        this.pushSoundForSlot(pl.id, { kind: 'victory', won });
      }
    }
  }

  // ==================== HELPERS & PRODUCTION ====================
  private createUnitEntity(owner: PlayerSlot, defId: string, x: number, y: number): Unit {
    const def = UNIT_DEFS[defId];
    const p = this.getPlayer(owner);
    const upgs = p?.upgrades ?? {};
    const stronger = def.race === 'reptiles' && (upgs['r_stronger_skin'] ?? 0) > 0;
    let maxHp = def.hp;
    if (defId === 'i_scorpion' && (upgs['i_bastion'] ?? 0) > 0) maxHp += 100;
    if (defId === 'r_croc' && (upgs['r_scales'] ?? 0) > 0) maxHp += 30;
    if (defId === 'r_tortoise' && (upgs['r_shell'] ?? 0) > 0) maxHp += 100;
    if (defId === 'r_anaconda' && (upgs['r_coils'] ?? 0) > 0) maxHp += 80;
    if (defId === 'm_rhino' && (upgs['m_hide'] ?? 0) > 0) maxHp += 80;
    if (defId === 'm_elephant' && (upgs['m_howdah'] ?? 0) > 0) maxHp += 120;
    const maxShield = Math.round(def.shield * (stronger ? 1.25 : 1.0));

    const unit: Unit = {
      id: this.nextEntityId++,
      defId,
      owner,
      race: def.race,
      x,
      y,
      vx: 0,
      vy: 0,
      facing: Math.atan2(this.worldSize * 0.5 - y, this.worldSize * 0.5 - x),
      hp: maxHp,
      maxHp,
      shield: maxShield,
      maxShield,
      lastDamagedAt: -20,
      lastCombatAt: -20,
      lastAttackerId: null,
      lastAttackedAt: -10,
      poisonTimer: 0,
      poisonDps: 0,
      poisonSourceOwner: null,
      slowTimer: 0,
      order: 'idle',
      targetX: x,
      targetY: y,
      targetEntityId: null,
      targetResourceId: null,
      assignedHqId: null,
      buildQueue: [],
      pendingBuildSite: null,
      isWorking: false,
      bridgeTx: 0,
      bridgeTy: 0,
      carryingAmount: 0,
      harvestTimer: 0,
      attackTimer: 0,
      attackAnimTimer: 0,
      attackAnimDuration: 0.24,
      comboStep: 0,
      comboTargetId: null,
      lastComboAttackTime: -999,
      healTimer: 0,
      healActiveTimer: 0,
      healRestTimer: 0,
      healEnergy: defId === 'm_bat' ? 100 : undefined,
      abilityTimer: 0,
      cloakTimer: 0,
      flightTimer: 0,
      disabledTimer: 0,
      spikes: defId === 'm_porcupine' ? 16 : undefined,
      spikeRegenTimer: defId === 'm_porcupine' ? 0 : undefined,
      sprayAnimTimer: 0,
      isBurrowed: false,
      burrowState: 'none',
      burrowTimer: 0,
      siegeState: 'none',
      siegeTimer: 0,
      unburrowBoostTimer: 0,
      roarBuffTimer: 0,
      chargeReady: true,
      isCharging: false,
      cargoUnitIds: [],
      transportId: null,
      animTime: Math.random() * 5,
      hitFlashTimer: 0,
      shieldFlashTimer: 0,
      kills: 0,
      path: [],
      pathTimer: 0,
    };
    this.units.push(unit);
    return unit;
  }

  private createBuildingEntity(
    owner: PlayerSlot,
    defId: string,
    tx: number,
    ty: number,
    isComplete: boolean,
    orientation?: 'h' | 'v'
  ): Building | null {
    const def = BUILDING_DEFS[defId];
    if (!def) return null;

    if (!def.walkable) {
      for (let dy = 0; dy < def.tileHeight; dy++) {
        for (let dx = 0; dx < def.tileWidth; dx++) {
          const idx = (ty + dy) * this.mapTiles + (tx + dx);
          this.map.blocked[idx] = 1;
          this.map.buildingBlocked[idx] = 1;
          if (isComplete && def.isGate) {
            this.map.gateOwners[idx] = owner;
          }
        }
      }
    }

    const cx = (tx + def.tileWidth / 2) * TILE_SIZE;
    const cy = (ty + def.tileHeight / 2) * TILE_SIZE;
    const p = this.getPlayer(owner);
    const stronger = def.race === 'reptiles' && ((p?.upgrades['r_stronger_skin'] ?? 0) > 0);
    const maxShield = Math.round(def.shield * (stronger ? 1.25 : 1.0));
    const maxHp = def.hp;
    const tutHalfHp = this.isTutorial && owner !== 0;

    const b: Building = {
      id: this.nextEntityId++,
      defId,
      owner,
      race: def.race,
      tx,
      ty,
      x: cx,
      y: cy,
      orientation,
      hp: isComplete
        ? tutHalfHp
          ? Math.max(1, Math.round(maxHp * 0.5))
          : maxHp
        : Math.max(30, Math.round(maxHp * (def.isTunnelMound ? 0.2 : 0.1))),
      maxHp,
      shield: isComplete ? maxShield : Math.round(maxShield * 0.1),
      maxShield,
      lastDamagedAt: -20,
      lastCombatAt: -20,
      isComplete,
      buildProgress: isComplete ? 1 : 0.01,
      buildTime: def.buildTime,
      excavateProgress: 0,
      excavateComplete: false,
      heatPool: def.isHeatLamp ? 200 : 0,
      heatCooldown: 0,
      sproutedCount: 0,
      sproutTimer: def.canSprout ? 60 : 0,
      isSprout: false,
      queue: [],
      upgradeQueue: [],
      rallyX: cx,
      rallyY: cy + def.tileHeight * 18,
      attackTimer: 0,
      attackAnimTimer: 0,
      attackWindupTimer: 0,
      attackTargetX: cx,
      attackTargetY: cy,
      hitFlashTimer: 0,
      shieldFlashTimer: 0,
      animTime: 0,
      garrisonUnitId: null,
    };

    this.buildings.push(b);
    this.syncBuildingGrid();
    for (const u of this.units) {
      if (u.hp > 0 && !u.isBurrowed) {
        this.resolveUnitObstacles(u, UNIT_DEFS[u.defId]);
      }
    }
    if (isComplete && p) {
      p.stats.buildingsBuilt++;
    }
    return b;
  }

  private syncBuildingGrid() {
    recomputeBuildingGrid(
      this.map,
      this.buildings
        .filter((b) => !BUILDING_DEFS[b.defId]?.walkable)
        .map((b) => {
          const d = BUILDING_DEFS[b.defId];
          return {
            id: b.id,
            isWallOrGate: Boolean(d?.isWall || d?.isGate),
            tx: b.tx,
            ty: b.ty,
            tileWidth: d?.tileWidth ?? 1,
            tileHeight: d?.tileHeight ?? 1,
          };
        }),
      this.mapTiles
    );
  }

  private completeBuilding(b: Building) {
    b.isComplete = true;
    b.buildProgress = 1;
    b.hp = b.hp >= b.maxHp - 2 ? b.maxHp : Math.min(b.maxHp, Math.max(1, Math.round(b.hp)));
    b.shield = b.shield >= b.maxShield - 2 ? b.maxShield : Math.min(b.maxShield, Math.round(b.shield));
    const def = BUILDING_DEFS[b.defId];
    if (def?.isGate || def?.isWall) {
      recomputeGateMasks(this.map, this.buildings, this.mapTiles);
    }
    if (b.defId === 'm_sightpost') {
      this.updateAllFogs();
    }
    const p = this.getPlayer(b.owner);
    if (p) p.stats.buildingsBuilt++;
    this.recomputeSupply(b.owner);
    this.updateCreep();
    this.pushSoundForSlot(b.owner, { kind: 'buildComplete', race: b.race });
  }

  private countPlannedBuildings(owner: PlayerSlot, defId: string): number {
    let count = this.buildings.filter((b) => b.owner === owner && b.defId === defId).length;
    for (const u of this.units) {
      if (u.owner !== owner || u.hp <= 0) continue;
      if (u.pendingBuildSite?.defId === defId) count++;
      for (const q of u.buildQueue) {
        if (q.defId === defId) count++;
      }
    }
    return count;
  }

  public isHqTooCloseToBerries(defId: string, tx: number, ty: number): boolean {
    const def = BUILDING_DEFS[defId];
    if (!def || !def.isHq) return false;
    const hqCx = (tx + def.tileWidth * 0.5) * TILE_SIZE;
    const hqCy = (ty + def.tileHeight * 0.5) * TILE_SIZE;
    const minDist = 5.0 * TILE_SIZE - 0.5;
    for (const res of this.map.resources) {
      if (res.kind !== 'berry' || res.amount <= 0) continue;
      if (Math.hypot(hqCx - res.x, hqCy - res.y) < minDist) {
        return true;
      }
    }
    return false;
  }

  public canPlaceBuildingAt(
    owner: PlayerSlot,
    defId: string,
    tx: number,
    ty: number,
    ignoreUnitId?: number | Set<number>,
    ignoreSelfPendingSite = false,
    sharedSite?: { owner: PlayerSlot; defId: string; tx: number; ty: number },
    ignoreUnits = false
  ): boolean {
    const def = BUILDING_DEFS[defId];
    if (!def) return false;
    if (def.maxCount && this.buildings.filter((b) => b.owner === owner && b.defId === def.id).length >= def.maxCount) {
      return false;
    }
    if (
      def.isMonument &&
      def.spawnsUnitId &&
      this.units.some((u) => u.owner === owner && u.hp > 0 && u.defId === def.spawnsUnitId)
    ) {
      return false;
    }

    if (tx < 0 || ty < 0 || tx + def.tileWidth > this.mapTiles || ty + def.tileHeight > this.mapTiles) {
      return false;
    }

    for (let dy = 0; dy < def.tileHeight; dy++) {
      for (let dx = 0; dx < def.tileWidth; dx++) {
        const idx = (ty + dy) * this.mapTiles + (tx + dx);
        if (this.map.blocked[idx] || this.map.tiles[idx] === 4) {
          const canConvertWall =
            defId === 'm_gate' && Boolean(this.getFriendlyWallAt(owner, tx + dx, ty + dy));
          if (!canConvertWall) return false;
        }
      }
    }

    if (this.isHqTooCloseToBerries(defId, tx, ty)) {
      return false;
    }

    const isIgnoredUnit = (uid: number) =>
      ignoreUnitId instanceof Set ? ignoreUnitId.has(uid) : uid === ignoreUnitId;

    for (const u of this.units) {
      if (u.hp <= 0) continue;
      const sites = [
        ...(!(ignoreSelfPendingSite && isIgnoredUnit(u.id)) && u.pendingBuildSite ? [u.pendingBuildSite] : []),
        ...u.buildQueue,
      ];
      for (const site of sites) {
        if (
          sharedSite &&
          u.owner === sharedSite.owner &&
          site.defId === sharedSite.defId &&
          site.tx === sharedSite.tx &&
          site.ty === sharedSite.ty
        ) {
          continue;
        }
        const sdef = BUILDING_DEFS[site.defId];
        if (!sdef) continue;
        const overlapX = tx < site.tx + sdef.tileWidth && tx + def.tileWidth > site.tx;
        const overlapY = ty < site.ty + sdef.tileHeight && ty + def.tileHeight > site.ty;
        if (overlapX && overlapY) return false;
      }
    }

    if (!ignoreUnits) {
      const fog = this.getFogFor(owner);
      const minX = tx * TILE_SIZE;
      const minY = ty * TILE_SIZE;
      const maxX = (tx + def.tileWidth) * TILE_SIZE;
      const maxY = (ty + def.tileHeight) * TILE_SIZE;
      for (const u of this.units) {
        if (isIgnoredUnit(u.id) || u.hp <= 0) continue;
        if (
          sharedSite &&
          u.owner === sharedSite.owner &&
          u.pendingBuildSite &&
          u.pendingBuildSite.defId === sharedSite.defId &&
          u.pendingBuildSite.tx === sharedSite.tx &&
          u.pendingBuildSite.ty === sharedSite.ty
        ) {
          continue;
        }
        if (!this.areAllies(u.owner, owner) && fog[Math.floor(u.y / TILE_SIZE) * this.mapTiles + Math.floor(u.x / TILE_SIZE)] !== 2) {
          continue;
        }
        if (u.x > minX + 4 && u.x < maxX - 4 && u.y > minY + 4 && u.y < maxY - 4) {
          return false;
        }
      }
    }

    return true;
  }

  private tryEmergeTunnel(
    owner: PlayerSlot,
    originBuildingId: number,
    tx: number,
    ty: number
  ): { ok: boolean; reason?: string } {
    const origin = this.buildings.find(
      (b) =>
        b.id === originBuildingId &&
        b.owner === owner &&
        b.isComplete &&
        BUILDING_DEFS[b.defId]?.isTunnelMound
    );
    if (!origin) return { ok: false, reason: 'Select a completed Tunnel Mound first' };
    if (origin.tunnelPairSpawned) return { ok: false, reason: 'This Tunnel Mound already emerged its linked exit' };
    if (!this.canPlaceBuildingAt(owner, 'i_tunnel', tx, ty, undefined, false, undefined, true)) {
      return { ok: false, reason: 'Cannot emerge exit Tunnel Mound there' };
    }
    const instant = this.testMode && owner === 0;
    const exit = this.createBuildingEntity(owner, 'i_tunnel', tx, ty, instant);
    if (!exit) return { ok: false, reason: 'Cannot emerge exit Tunnel Mound there' };
    exit.buildTime = 30;
    exit.selfConstructing = !instant;
    exit.tunnelPairSpawned = true;
    exit.linkedTunnelId = origin.id;
    origin.tunnelPairSpawned = true;
    origin.linkedTunnelId = exit.id;
    if (instant) {
      this.completeBuilding(exit);
      this.pushAlert(owner, 'Exit Tunnel Mound emerged & linked!', exit.x, exit.y);
    } else {
      this.pushAlert(owner, 'Exit Tunnel Mound emerging (30s)...', exit.x, exit.y);
    }
    return { ok: true };
  }

  private assignPendingBuild(
    owner: PlayerSlot,
    worker: Unit,
    defId: string,
    tx: number,
    ty: number,
    queue: boolean,
    orientation?: 'h' | 'v'
  ): boolean {
    return this.assignPendingBuildGroup(owner, [worker], defId, tx, ty, queue, orientation);
  }

  private assignPendingBuildGroup(
    owner: PlayerSlot,
    workers: Unit[],
    defId: string,
    tx: number,
    ty: number,
    queue: boolean,
    orientation?: 'h' | 'v'
  ): boolean {
    const def = BUILDING_DEFS[defId];
    const p = this.getPlayer(owner);
    const effectiveCost = this.getEffectiveBuildingCost(owner, defId, tx, ty);
    if (!def || !p || workers.length === 0 || p.minerals < effectiveCost) return false;
    if (def.requires && !this.hasCompletedBuilding(owner, def.requires)) return false;
    if (def.maxCount && this.countPlannedBuildings(owner, def.id) >= def.maxCount) return false;
    if (
      def.isMonument &&
      def.spawnsUnitId &&
      this.units.some((u) => u.owner === owner && u.hp > 0 && u.defId === def.spawnsUnitId)
    ) {
      return false;
    }

    if (this.testMode && owner === 0) {
      if (!this.canPlaceBuildingAt(owner, defId, tx, ty)) return false;
      let resolvedOri = orientation;
      if (defId === 'm_gate') {
        const oldWall = this.getFriendlyWallAt(owner, tx, ty);
        if (oldWall) {
          if (!resolvedOri && oldWall.orientation) resolvedOri = oldWall.orientation;
          this.buildings = this.buildings.filter((x) => x.id !== oldWall.id);
        }
      }
      const placed = this.createBuildingEntity(owner, def.id, tx, ty, true, resolvedOri);
      if (!placed) return false;
      this.completeBuilding(placed);
      if (def.isMonument && def.spawnsUnitId && !placed.excavateComplete) {
        this.awakenMonument(placed);
      }
      return true;
    }

    const workerIds = new Set(workers.map((w) => w.id));
    if (!this.canPlaceBuildingAt(owner, defId, tx, ty, workerIds)) return false;

    p.minerals -= effectiveCost;
    for (let i = 0; i < workers.length; i++) {
      const w = workers[i];
      const costShare = i === 0 ? effectiveCost : 0;
      if (queue && w.order === 'build') {
        w.buildQueue.push({ defId: def.id, tx, ty, cost: costShare, orientation });
      } else {
        this.cancelPendingBuilds(w);
        w.order = 'build';
        w.targetEntityId = null;
        w.targetResourceId = null;
        w.pendingBuildSite = { defId: def.id, tx, ty, cost: costShare, orientation };
        w.path = [];
      }
    }
    return true;
  }

  private refundOrTransferSiteCost(
    owner: PlayerSlot,
    defId: string,
    tx: number,
    ty: number,
    cost: number,
    excludeUnitId: number
  ) {
    if (cost <= 0) return;
    for (const other of this.units) {
      if (other.id === excludeUnitId || other.owner !== owner || other.hp <= 0) continue;
      if (
        other.pendingBuildSite &&
        other.pendingBuildSite.defId === defId &&
        other.pendingBuildSite.tx === tx &&
        other.pendingBuildSite.ty === ty
      ) {
        other.pendingBuildSite.cost += cost;
        return;
      }
      for (const q of other.buildQueue) {
        if (q.defId === defId && q.tx === tx && q.ty === ty) {
          q.cost = (q.cost ?? 0) + cost;
          return;
        }
      }
    }
    const p = this.getPlayer(owner);
    if (p) p.minerals += cost;
  }

  private cancelPendingBuilds(u: Unit) {
    u.attackFocused = false;
    u.onlyAttackWorkers = false;
    u.silkSpinTimer = undefined;
    u.silkTentTask = undefined;
    if (u.order === 'powderNectar' && u.nectarTask?.phase === 'approach') {
      u.abilityTimer = 0;
    }
    u.nectarTask = undefined;
    u.dazeTask = undefined;
    u.dazeChannelTimer = 0;
    if (u.pendingBuildSite) {
      const s = u.pendingBuildSite;
      u.pendingBuildSite = null;
      this.refundOrTransferSiteCost(u.owner, s.defId, s.tx, s.ty, s.cost, u.id);
    }
    if (u.buildQueue.length > 0) {
      const items = [...u.buildQueue];
      u.buildQueue = [];
      for (const q of items) {
        const c = q.cost ?? 0;
        if (c > 0) {
          this.refundOrTransferSiteCost(u.owner, q.defId, q.tx, q.ty, c, u.id);
        }
      }
    }
  }

  private closestPointOnRect(minX: number, minY: number, maxX: number, maxY: number, x: number, y: number) {
    const px = Math.max(minX, Math.min(maxX, x));
    const py = Math.max(minY, Math.min(maxY, y));
    const dx = x - px;
    const dy = y - py;
    const dist = Math.hypot(dx, dy);
    let nx = 0;
    let ny = 0;
    if (dist > 0.001) {
      nx = dx / dist;
      ny = dy / dist;
    } else {
      const dLeft = x - minX;
      const dRight = maxX - x;
      const dTop = y - minY;
      const dBottom = maxY - y;
      const m = Math.min(dLeft, dRight, dTop, dBottom);
      if (m === dLeft) nx = -1;
      else if (m === dRight) nx = 1;
      else if (m === dTop) ny = -1;
      else ny = 1;
    }
    return { px, py, dist, nx, ny };
  }

  private closestPointOnBuilding(b: Building, x: number, y: number) {
    const def = BUILDING_DEFS[b.defId];
    return this.closestPointOnRect(
      b.tx * TILE_SIZE,
      b.ty * TILE_SIZE,
      (b.tx + def.tileWidth) * TILE_SIZE,
      (b.ty + def.tileHeight) * TILE_SIZE,
      x,
      y
    );
  }

  private closestPointOnObstacle(obs: MapObstacle, x: number, y: number) {
    return this.closestPointOnRect(
      obs.tx * TILE_SIZE,
      obs.ty * TILE_SIZE,
      (obs.tx + obs.tileWidth) * TILE_SIZE,
      (obs.ty + obs.tileHeight) * TILE_SIZE,
      x,
      y
    );
  }

  private isFinalUnit(defId: string): boolean {
    return isFinalBossUnit(defId);
  }

  private getVeteranDamageMultiplier(u: Unit): number {
    return u.isVeteran || isVeteranUnit(u.defId, u.kills) ? 1.15 : 1;
  }

  private countActiveOrQueuedFinalUnits(owner: PlayerSlot, defId: string, excludeMonumentId?: number): number {
    let count = 0;
    for (const u of this.units) {
      if (u.owner === owner && u.hp > 0 && u.defId === defId) count++;
    }
    for (const b of this.buildings) {
      if (b.owner !== owner) continue;
      for (const item of b.queue) {
        if (item.kind === 'unit' && item.defId === defId) count++;
      }
      const bdef = BUILDING_DEFS[b.defId];
      if (b.id !== excludeMonumentId && bdef.isMonument && bdef.spawnsUnitId === defId && !b.excavateComplete) {
        count++;
      }
    }
    return count;
  }

  public tryQueueUnit(owner: PlayerSlot, building: Building, unitDefId: string, alertOnFail: boolean): boolean {
    const udef = UNIT_DEFS[unitDefId];
    const p = this.getPlayer(owner);
    if (!udef || !p || !building.isComplete || building.queue.length >= 5) return false;
    const bdef = BUILDING_DEFS[building.defId];
    if (bdef?.isMonument && !building.excavateComplete) {
      if (alertOnFail) this.pushAlert(owner, 'Excavation still in progress!');
      return false;
    }
    if (this.isFinalUnit(unitDefId) && this.countActiveOrQueuedFinalUnits(owner, unitDefId) >= 1) {
      if (alertOnFail) this.pushAlert(owner, `Only 1 ${udef.name} allowed at a time!`);
      return false;
    }
    if (udef.maxCount && udef.maxCount > 0) {
      const activeCount =
        this.units.filter((u) => u.owner === owner && u.hp > 0 && u.defId === unitDefId).length +
        this.buildings.reduce(
          (sum, b) =>
            b.owner !== owner ? sum : sum + b.queue.filter((q) => q.kind === 'unit' && q.defId === unitDefId).length,
          0
        );
      if (activeCount >= udef.maxCount) {
        if (alertOnFail) this.pushAlert(owner, `Only ${udef.maxCount} ${udef.name}s allowed at a time!`);
        return false;
      }
    }
    if (udef.requiredBuilding && !this.hasCompletedBuilding(owner, udef.requiredBuilding)) {
      if (alertOnFail) this.pushAlert(owner, `Needs ${BUILDING_DEFS[udef.requiredBuilding]?.name ?? udef.requiredBuilding}`);
      return false;
    }
    if (p.minerals < udef.mineralCost) {
      if (alertOnFail) this.pushAlert(owner, 'Not enough berries');
      return false;
    }
    if (p.supplyUsed + udef.supplyCost > p.supplyCap) {
      if (alertOnFail) this.pushAlert(owner, 'Supply limit reached — build more supply!');
      return false;
    }

    const instant = this.testMode && owner === 0;
    if (!instant) p.minerals -= udef.mineralCost;
    building.queue.push({
      kind: 'unit',
      defId: unitDefId,
      totalTime: instant ? 0.01 : udef.buildTime,
      remainingTime: instant ? 0 : udef.buildTime,
    });
    this.recomputeSupply(owner);
    return true;
  }

  public tryQueueUpgrade(owner: PlayerSlot, building: Building, upgradeId: string, alertOnFail: boolean): boolean {
    const udef = UPGRADE_DEFS[upgradeId];
    const p = this.getPlayer(owner);
    if (!udef || !p || !building.isComplete || building.upgradeQueue.length >= 3) return false;

    const currentLvl = p.upgrades[upgradeId] ?? 0;
    let queuedHere = 0;
    let queuedElsewhere = 0;
    for (const ob of this.buildings) {
      if (ob.owner !== owner || ob.hp <= 0) continue;
      for (const q of ob.upgradeQueue) {
        if (q.defId === upgradeId) {
          if (ob.id === building.id) queuedHere++;
          else queuedElsewhere++;
        }
      }
    }
    if (currentLvl + queuedHere + queuedElsewhere >= udef.maxLevel) {
      if (alertOnFail) {
        this.pushAlert(
          owner,
          queuedElsewhere > 0
            ? `${udef.name} is already being researched!`
            : queuedHere > 0
            ? `${udef.name} is already queued`
            : 'Upgrade already researched'
        );
      }
      return false;
    }
    if (p.minerals < udef.mineralCost) {
      if (alertOnFail) this.pushAlert(owner, 'Not enough berries');
      return false;
    }

    if (this.isSandbox) {
      p.upgrades[upgradeId] = (p.upgrades[upgradeId] ?? 0) + 1;
      this.applyUpgradeRetroactively(owner, upgradeId);
      this.pushAlert(0, `${udef.name} Complete!`);
      this.pushSoundForSlot(0, { kind: 'researchStart', race: building.race });
      this.pushSoundForSlot(0, { kind: 'researchComplete', race: building.race });
      return true;
    }

    const instant = this.testMode && owner === 0;
    if (!instant) p.minerals -= udef.mineralCost;
    building.upgradeQueue.push({
      kind: 'upgrade',
      defId: upgradeId,
      totalTime: instant ? 0.01 : udef.researchTime,
      remainingTime: instant ? 0 : udef.researchTime,
    });
    this.pushSoundForSlot(owner, { kind: 'researchStart', race: building.race });
    return true;
  }

  private recomputeSupply(owner: PlayerSlot) {
    const p = this.getPlayer(owner);
    if (!p) return;
    let cap = 0;
    let used = 0;
    for (const b of this.buildings) {
      if (b.owner === owner && b.isComplete) {
        cap += BUILDING_DEFS[b.defId].supplyProvided;
      }
      if (b.owner === owner) {
        for (const item of b.queue) {
          if (item.kind === 'unit') used += UNIT_DEFS[item.defId].supplyCost;
        }
      }
    }
    for (const u of this.units) {
      if (u.owner === owner && u.hp > 0) {
        used += UNIT_DEFS[u.defId].supplyCost / UNIT_DEFS[u.defId].spawnCount;
      }
    }
    p.supplyCap = this.isSandbox || (this.testMode && owner === 0) ? 9999 : Math.min(150, cap);
    p.supplyUsed = Math.round(used * 10) / 10;
  }

  public hasCompletedBuilding(owner: PlayerSlot, defId: string): boolean {
    return this.buildings.some((b) => b.owner === owner && b.defId === defId && b.isComplete);
  }

  public isTortoiseSiegeLocked(u: Unit): boolean {
    return u.defId === 'r_tortoise' && Boolean(u.siegeState && u.siegeState !== 'none');
  }

  public isMoleBurrowingLocked(u: Unit): boolean {
    return u.defId === 'm_mole' && u.burrowState === 'burrowing';
  }

  public isButterflyDazeLocked(u: Unit): boolean {
    return u.defId === 'i_butterfly' && u.order === 'butterflyDaze' && u.dazeTask?.phase === 'channel';
  }

  public getUnitArmor(u: Unit): number {
    return u.defId === 'r_tortoise' && u.siegeState === 'sieged' ? 10 : 0;
  }

  public getUnitAttackRange(u: Unit, def: UnitDef = UNIT_DEFS[u.defId]): number {
    if (u.defId === 'i_termite') {
      const hasRangeUpg = (this.getPlayer(u.owner)?.upgrades['i_termite_range'] ?? 0) > 0;
      return def.attackRange + (hasRangeUpg ? 1.6 * 32 : 0);
    }
    return def.attackRange;
  }

  public canPlaceSilkTentAt(
    owner: PlayerSlot,
    tx: number,
    ty: number
  ): { valid: boolean; reason?: string } {
    const def = BUILDING_DEFS['i_silk_tent'];
    if (!def) return { valid: false, reason: 'Silk Tent unavailable' };
    if (tx < 0 || ty < 0 || tx + def.tileWidth > this.mapTiles || ty + def.tileHeight > this.mapTiles) {
      return { valid: false, reason: 'Silk Tent must stay inside the map' };
    }
    for (let dy = 0; dy < def.tileHeight; dy++) {
      for (let dx = 0; dx < def.tileWidth; dx++) {
        const gx = tx + dx;
        const gy = ty + dy;
        const idx = gy * this.mapTiles + gx;
        const tile = this.map.tiles[idx];
        if (tile === 2 || tile === 3 || tile === 4 || tile === 6) {
          return { valid: false, reason: 'Silk Tent needs clear open ground' };
        }
      }
    }
    for (const ob of this.buildings) {
      if (ob.hp <= 0) continue;
      const od = BUILDING_DEFS[ob.defId];
      const overlapX = tx < ob.tx + od.tileWidth && tx + def.tileWidth > ob.tx;
      const overlapY = ty < ob.ty + od.tileHeight && ty + def.tileHeight > ob.ty;
      if (overlapX && overlapY) {
        return { valid: false, reason: 'Cannot pitch Silk Tent on another structure' };
      }
    }
    for (const u of this.units) {
      if (u.hp <= 0) continue;
      const sites = [...(u.pendingBuildSite ? [u.pendingBuildSite] : []), ...u.buildQueue];
      for (const site of sites) {
        const sdef = BUILDING_DEFS[site.defId];
        if (!sdef) continue;
        const overlapX = tx < site.tx + sdef.tileWidth && tx + def.tileWidth > site.tx;
        const overlapY = ty < site.ty + sdef.tileHeight && ty + def.tileHeight > site.ty;
        if (overlapX && overlapY) {
          return { valid: false, reason: 'Builder site reserved there' };
        }
      }
    }
    for (const res of this.map.resources) {
      if (res.amount <= 0) continue;
      if (
        res.tx >= tx &&
        res.tx < tx + def.tileWidth &&
        res.ty >= ty &&
        res.ty < ty + def.tileHeight
      ) {
        return { valid: false, reason: 'Cannot pitch Silk Tent over berries' };
      }
    }
    // Check friendly limit: disallow overlapping another Silk Tent's canopy radius too closely
    const cx = (tx + 1.5) * TILE_SIZE;
    const cy = (ty + 1.5) * TILE_SIZE;
    if (
      this.buildings.some(
        (b) =>
          b.owner === owner &&
          b.hp > 0 &&
          BUILDING_DEFS[b.defId]?.isSilkTent &&
          Math.hypot(b.x - cx, b.y - cy) < TILE_SIZE * 2.5
      )
    ) {
      return { valid: false, reason: 'Too close to another Silk Tent' };
    }
    return { valid: true };
  }

  private findProtectingSilkTentForUnit(
    targetUnit: Unit,
    attackerX?: number,
    attackerY?: number
  ): Building | null {
    if (targetUnit.hp <= 0 || targetUnit.transportId != null || this.isUnitAirborne(targetUnit)) {
      return null;
    }
    for (const b of this.buildings) {
      if (!this.areAllies(b.owner, targetUnit.owner) || b.hp <= 0 || !b.isComplete) continue;
      if (!BUILDING_DEFS[b.defId]?.isSilkTent) continue;
      if (Math.hypot(targetUnit.x - b.x, targetUnit.y - b.y) > 50) continue;
      if (
        attackerX !== undefined &&
        attackerY !== undefined &&
        Math.hypot(attackerX - b.x, attackerY - b.y) <= 46
      ) {
        // Attacker is already standing under the tent canopy
        continue;
      }
      return b;
    }
    return null;
  }

  private beginNectarSweep(bf: Unit) {
    const task = bf.nectarTask;
    if (!task) return;
    this.groundEffects.push({
      id: this.nextEntityId++,
      owner: bf.owner,
      kind: 'nectar',
      x: task.centerX,
      y: task.centerY,
      radius: task.radius,
      life: 5.5,
      maxLife: 5.5,
    });
    this.pushParticleAt(task.centerX, task.centerY, {
      x: task.centerX,
      y: task.centerY,
      vx: 0,
      vy: 0,
      size: task.radius,
      color: '#facc15',
      alpha: 0.9,
      life: 0.45,
      maxLife: 0.45,
      kind: 'ring',
    });
    this.pushSpatialSound(bf.x, bf.y, { kind: 'buildComplete', race: bf.race });
  }

  private applyPowderNectarToUnit(ally: Unit, buffedUnitIds: number[]) {
    if (ally.nectarBuffed || ally.defId === 'i_butterfly') return;
    const bonus = Math.max(1, Math.round(ally.maxHp * 0.2));
    ally.maxHp += bonus;
    ally.hp = Math.min(ally.maxHp, ally.hp + bonus);
    ally.nectarBuffed = true;
    buffedUnitIds.push(ally.id);
    for (let k = 0; k < 6; k++) {
      const ang = (k / 6) * Math.PI * 2 + Math.random() * 0.4;
      this.pushParticleAt(ally.x, ally.y, {
        x: ally.x + Math.cos(ang) * 7,
        y: ally.y - 7,
        vx: Math.cos(ang) * 18,
        vy: -20 - Math.random() * 14,
        size: 2.9,
        color: k % 2 === 0 ? '#fef08a' : '#f472b6',
        alpha: 0.98,
        life: 0.6,
        maxLife: 0.6,
        kind: 'spark',
      });
    }
    this.pushFloatingText({
      x: ally.x,
      y: ally.y - 16,
      text: `+${bonus} HP`,
      color: '#fef08a',
      life: 0.95,
      maxLife: 0.95,
    });
  }

  public getUnitBoardingSupplyCost(def: UnitDef): number {
    return Math.max(1, def.supplyCost || 1);
  }

  public getElephantUsedSupply(elephant: Unit): number {
    let used = 0;
    for (const cid of elephant.cargoUnitIds) {
      const cu = this.units.find((x) => x.id === cid && x.hp > 0);
      if (!cu) continue;
      used += this.getUnitBoardingSupplyCost(UNIT_DEFS[cu.defId]);
    }
    return used;
  }

  public getElephantCapacity(elephant: Unit): number {
    const upgs = this.getPlayer(elephant.owner)?.upgrades ?? {};
    return (upgs['m_howdah'] ?? 0) > 0 ? 8 : 4;
  }

  private unloadElephantCargo(elephant: Unit, onlyUnitIds?: number[], requireShoreForLand = false): number {
    const pickSet = onlyUnitIds && onlyUnitIds.length > 0 ? new Set(onlyUnitIds) : null;
    const toUnload = elephant.cargoUnitIds.filter((id) => !pickSet || pickSet.has(id));
    if (toUnload.length === 0) return 0;
    const keptCargo: number[] = [];
    const unloadSet = new Set(toUnload);
    let count = 0;
    let blockedInWater = false;
    const total = toUnload.length;
    for (let i = 0; i < total; i++) {
      const uid = toUnload[i];
      const cu = this.units.find((x) => x.id === uid && x.hp > 0);
      if (!cu) continue;
      const cdef = UNIT_DEFS[cu.defId];
      const ang = elephant.facing + Math.PI + ((i - (total - 1) * 0.5) / Math.max(1, total)) * Math.PI * 1.45;
      const ringDist = 28 + Math.floor(i / 6) * 18;
      const rawX = elephant.x + Math.cos(ang) * ringDist;
      const rawY = elephant.y + Math.sin(ang) * ringDist;
      const canSwim = Boolean(cdef.isSwimmer);
      const pt = this.findFreeSpawnPoint(rawX, rawY, Boolean(cdef.isFlyer), canSwim, cdef.size);
      if (
        requireShoreForLand &&
        !canSwim &&
        !cdef.isFlyer &&
        (!this.isSpawnSpotPassable(pt.x, pt.y, false, false, cdef.size) || Math.hypot(pt.x - elephant.x, pt.y - elephant.y) > 96)
      ) {
        keptCargo.push(uid);
        blockedInWater = true;
        continue;
      }
      cu.transportId = null;
      cu.x = pt.x;
      cu.y = pt.y;
      cu.facing = ang;
      cu.vx = 0;
      cu.vy = 0;
      cu.order = 'idle';
      cu.targetX = pt.x;
      cu.targetY = pt.y;
      cu.targetEntityId = null;
      cu.targetResourceId = null;
      cu.path = [];
      cu.isWorking = false;
      this.resolveUnitObstacles(cu, cdef);
      this.pushParticleAt(pt.x, pt.y, {
        x: pt.x,
        y: pt.y,
        vx: 0,
        vy: -10,
        size: 13,
        color: '#fde68a',
        alpha: 0.72,
        life: 0.22,
        maxLife: 0.22,
        kind: 'ring',
      });
      count++;
    }
    elephant.cargoUnitIds = [...elephant.cargoUnitIds.filter((id) => !unloadSet.has(id)), ...keptCargo];
    if (blockedInWater && count === 0) {
      this.pushAlert(elephant.owner, 'Move War Elephant closer to shore to unload land units!');
      this.pushSoundForSlot(elephant.owner, { kind: 'error' });
    }
    return count;
  }

  private updateCreep() {
    this.map.creep.fill(0);
    for (const slot of this.humanSlots) {
      this.creepDirtyFor.add(slot);
    }
  }

  private updateAllFogs() {
    const tiles = this.mapTiles;
    for (const [slot, fog] of this.fogs.entries()) {
      const slotPlayer = this.getPlayer(slot);
      if (!slotPlayer) continue;
      const hasAnyTeamAlive = this.players.some((pl) => pl.alive && this.areAllies(slot, pl.id));
      if (!hasAnyTeamAlive) continue;
      if (this.isSandbox) {
        fog.fill(2);
        continue;
      }
      for (let i = 0; i < fog.length; i++) {
        if (fog[i] === 2) fog[i] = 1;
      }

      const reveal = (wx: number, wy: number, radiusPx: number) => {
        const rTiles = Math.ceil(radiusPx / TILE_SIZE);
        const cx = Math.floor(wx / TILE_SIZE);
        const cy = Math.floor(wy / TILE_SIZE);
        const rSq = (radiusPx / TILE_SIZE) * (radiusPx / TILE_SIZE);
        for (let dy = -rTiles; dy <= rTiles; dy++) {
          for (let dx = -rTiles; dx <= rTiles; dx++) {
            if (dx * dx + dy * dy > rSq) continue;
            const tx = cx + dx;
            const ty = cy + dy;
            if (tx >= 0 && ty >= 0 && tx < tiles && ty < tiles) {
              fog[ty * tiles + tx] = 2;
            }
          }
        }
      };

      const revealGround = (
        wx: number,
        wy: number,
        radiusPx: number,
        allowStartTile?: { tx: number; ty: number }
      ) => {
        const rTiles = Math.ceil(radiusPx / TILE_SIZE);
        const cx = Math.floor(wx / TILE_SIZE);
        const cy = Math.floor(wy / TILE_SIZE);
        const rSq = (radiusPx / TILE_SIZE) * (radiusPx / TILE_SIZE);
        for (let dy = -rTiles; dy <= rTiles; dy++) {
          for (let dx = -rTiles; dx <= rTiles; dx++) {
            if (dx * dx + dy * dy > rSq) continue;
            const tx = cx + dx;
            const ty = cy + dy;
            if (tx < 0 || ty < 0 || tx >= tiles || ty >= tiles) continue;
            const idx = ty * tiles + tx;
            if (fog[idx] === 2) continue;
            if (dx === 0 && dy === 0) {
              fog[idx] = 2;
              continue;
            }
            const twx = (tx + 0.5) * TILE_SIZE;
            const twy = (ty + 0.5) * TILE_SIZE;
            if (this.hasRockLineOfSight(wx, wy, twx, twy, allowStartTile, { tx, ty })) {
              fog[idx] = 2;
            }
          }
        }
      };

      for (const u of this.units) {
        if (this.areAllies(slot, u.owner) && u.hp > 0) {
          const uDef = UNIT_DEFS[u.defId];
          let sight = uDef.sightRange;
          if (u.defId === 'm_mole' && u.isBurrowed) {
            const ownerPeriscope = (this.getPlayer(u.owner)?.upgrades['m_periscope'] ?? 0) > 0;
            sight = ownerPeriscope ? 12 * TILE_SIZE : 4 * TILE_SIZE;
          }
          if (this.isUnitAirborne(u, uDef)) {
            reveal(u.x, u.y, sight);
          } else {
            const allowStart = this.isDracoPerchedOnRock(u)
              ? { tx: Math.floor(u.x / TILE_SIZE), ty: Math.floor(u.y / TILE_SIZE) }
              : undefined;
            revealGround(u.x, u.y, sight, allowStart);
          }
        }
      }
      for (const b of this.buildings) {
        if (!this.areAllies(slot, b.owner)) continue;
        if (b.defId === 'm_sightpost' && !b.isComplete) continue;
        const sight = BUILDING_DEFS[b.defId].sightRange;
        if (b.defId === 'm_turret') {
          const rTiles = Math.ceil(sight / TILE_SIZE);
          const cx = Math.floor(b.x / TILE_SIZE);
          const cy = Math.floor(b.y / TILE_SIZE);
          const rSq = (sight / TILE_SIZE) * (sight / TILE_SIZE);
          for (let dy = -rTiles; dy <= rTiles; dy++) {
            for (let dx = -rTiles; dx <= rTiles; dx++) {
              if (dx * dx + dy * dy > rSq) continue;
              const tx = cx + dx;
              const ty = cy + dy;
              if (tx < 0 || ty < 0 || tx >= tiles || ty >= tiles) continue;
              if (dx === 0 && dy === 0) {
                fog[ty * tiles + tx] = 2;
                continue;
              }
              let endBuildingId: number | undefined;
              for (const ob of this.buildings) {
                if (ob.id === b.id || ob.hp <= 0) continue;
                const od = BUILDING_DEFS[ob.defId];
                if (tx >= ob.tx && tx < ob.tx + od.tileWidth && ty >= ob.ty && ty < ob.ty + od.tileHeight) {
                  endBuildingId = ob.id;
                  break;
                }
              }
              const wx = (tx + 0.5) * TILE_SIZE;
              const wy = (ty + 0.5) * TILE_SIZE;
              if (this.hasClearLineOfSight(b.x, b.y, wx, wy, b.id, endBuildingId, { tx, ty })) {
                fog[ty * tiles + tx] = 2;
              }
            }
          }
        } else {
          reveal(b.x, b.y, sight);
        }
      }
      if (this.humanSlots.has(slot)) {
        this.syncSeenEnemyBuildings(slot, fog);
      }
    }
  }

  private getOrCreateSeenEnemyBuildings(slot: PlayerSlot): Map<number, Building> {
    let map = this.seenEnemyBuildings.get(slot);
    if (!map) {
      map = new Map<number, Building>();
      this.seenEnemyBuildings.set(slot, map);
    }
    return map;
  }

  private isBuildingVisibleInFog(b: Building, fog: Uint8Array): boolean {
    const bdef = BUILDING_DEFS[b.defId];
    const w = bdef?.tileWidth ?? 1;
    const h = bdef?.tileHeight ?? 1;
    const tiles = this.mapTiles;
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const tx = b.tx + dx;
        const ty = b.ty + dy;
        if (tx >= 0 && ty >= 0 && tx < tiles && ty < tiles && fog[ty * tiles + tx] === 2) {
          return true;
        }
      }
    }
    return false;
  }

  private syncSeenEnemyBuildings(slot: PlayerSlot, fog: Uint8Array): void {
    const seen = this.getOrCreateSeenEnemyBuildings(slot);
    const liveIds = new Set<number>();
    for (const b of this.buildings) {
      if (b.hp <= 0 || this.areAllies(slot, b.owner)) continue;
      liveIds.add(b.id);
      if (this.isBuildingVisibleInFog(b, fog)) {
        seen.set(b.id, {
          ...b,
          attackTimer: 0,
          attackAnimTimer: 0,
          garrisonUnitId: null,
          focusTargetId: null,
          workerCount: undefined,
          queue: [],
          upgradeQueue: [],
        });
      }
    }
    for (const [id, snap] of seen.entries()) {
      if (!liveIds.has(id) && this.isBuildingVisibleInFog(snap, fog)) {
        seen.delete(id);
      }
    }
  }

  public isPointVisibleToSlot(slot: PlayerSlot, wx: number, wy: number): boolean {
    const fog = this.getFogFor(slot);
    const tx = Math.floor(wx / TILE_SIZE);
    const ty = Math.floor(wy / TILE_SIZE);
    const tiles = this.mapTiles;
    if (tx < 0 || ty < 0 || tx >= tiles || ty >= tiles) return false;
    return fog[ty * tiles + tx] === 2;
  }

  public isPointExploredToSlot(slot: PlayerSlot, wx: number, wy: number): boolean {
    const fog = this.getFogFor(slot);
    const tx = Math.floor(wx / TILE_SIZE);
    const ty = Math.floor(wy / TILE_SIZE);
    const tiles = this.mapTiles;
    if (tx < 0 || ty < 0 || tx >= tiles || ty >= tiles) return false;
    return fog[ty * tiles + tx] > 0;
  }

  private getElephantSeatWorldPos(carrier: Unit, slotIndex: number, totalRiders: number): { x: number; y: number } {
    const slots5: ReadonlyArray<[number, number]> = [
      [-1.4, 0],
      [2.6, -2.8],
      [2.6, 2.8],
      [-5.6, -2.8],
      [-5.6, 2.8],
    ];
    const slots8: ReadonlyArray<[number, number]> = [
      [3.2, -3.4],
      [3.2, 0],
      [3.2, 3.4],
      [-1.4, -3.8],
      [-1.4, 3.8],
      [-5.8, -3.4],
      [-5.8, 0],
      [-5.8, 3.4],
    ];
    let f = 0;
    let s = 0;
    if (totalRiders <= 5 && slotIndex < slots5.length) {
      [f, s] = slots5[slotIndex];
    } else if (totalRiders <= 8 && slotIndex < slots8.length) {
      [f, s] = slots8[slotIndex];
    } else {
      const row = Math.floor(slotIndex / 5);
      const col = slotIndex % 5;
      f = -6.8 + row * 5.3 + (col % 2 === 0 ? 0.4 : -0.4);
      s = -4.6 + col * 2.3;
    }
    const k = 1.32;
    const dCos = Math.cos(carrier.facing);
    const dSin = Math.sin(carrier.facing);
    let gx = (dCos * f - dSin * s) * k;
    let gy = (dSin * f + dCos * s) * 0.9 * k;
    const dist = Math.hypot(gx, gy);
    if (dist > 8.9) {
      const clamp = 8.9 / dist;
      gx *= clamp;
      gy *= clamp;
    }
    return { x: carrier.x + gx, y: carrier.y + gy };
  }

  private syncElephantRiderPositions(carrier: Unit) {
    const aliveCargo = carrier.cargoUnitIds
      .map((cid) => this.units.find((x) => x.id === cid && x.hp > 0))
      .filter((x): x is Unit => Boolean(x));
    for (let idx = 0; idx < aliveCargo.length; idx++) {
      const pt = this.getElephantSeatWorldPos(carrier, idx, aliveCargo.length);
      aliveCargo[idx].x = pt.x;
      aliveCargo[idx].y = pt.y;
    }
  }

  private findMountedEnemyTarget(
    owner: PlayerSlot,
    rider: Unit,
    riderDef: UnitDef,
    maxRange: number,
    canHitAir: boolean,
    checkRockLos: boolean,
    siblingTargetCounts: Map<number, number>
  ) {
    let best: { id: number; kind: 'unit' | 'building'; x: number; y: number; radius: number } | null = null;
    let bestScore = Infinity;

    for (const eu of this.units) {
      if (this.areAllies(eu.owner, owner) || eu.hp <= 0 || eu.isBurrowed || eu.cloakTimer > 0 || eu.transportId != null) {
        continue;
      }
      const udef = UNIT_DEFS[eu.defId];
      if (!canHitAir && this.isUnitAirborne(eu, udef)) continue;
      const rad = udef.size;
      const d = Math.hypot(eu.x - rider.x, eu.y - rider.y);
      const hitDist = Math.max(0, d - rad);
      if (hitDist > maxRange) continue;
      if (checkRockLos && !this.isUnitAirborne(eu, udef)) {
        const allowEnd = this.isDracoPerchedOnRock(eu)
          ? { tx: Math.floor(eu.x / TILE_SIZE), ty: Math.floor(eu.y / TILE_SIZE) }
          : undefined;
        if (!this.hasRockLineOfSight(rider.x, rider.y, eu.x, eu.y, undefined, allowEnd)) continue;
      }
      const sibCount = siblingTargetCounts.get(eu.id) ?? 0;
      const score = sibCount * 1000 + hitDist;
      if (score < bestScore) {
        bestScore = score;
        best = { id: eu.id, kind: 'unit', x: eu.x, y: eu.y, radius: rad };
      }
    }

    for (const eb of this.buildings) {
      if (this.areAllies(eb.owner, owner) || eb.hp <= 0) continue;
      const edge = this.closestPointOnBuilding(eb, rider.x, rider.y);
      const hitDist = Math.max(0, edge.dist - 8);
      if (hitDist > maxRange) continue;
      if (checkRockLos && !this.hasRockLineOfSight(rider.x, rider.y, edge.px, edge.py)) continue;
      const sibCount = siblingTargetCounts.get(eb.id) ?? 0;
      const tentPenalty = BUILDING_DEFS[eb.defId]?.isSilkTent ? 36 : 0;
      const score = sibCount * 1000 + hitDist + tentPenalty + 120;
      if (score < bestScore) {
        bestScore = score;
        best = { id: eb.id, kind: 'building', x: edge.px, y: edge.py, radius: 8 };
      }
    }

    return best;
  }

  private getPorcupineQuillOrigin(u: Unit, quillIdx: number): { x: number; y: number } {
    const q = PORCUPINE_QUILLS[Math.max(0, Math.min(PORCUPINE_QUILLS.length - 1, quillIdx))];
    const f = q.bf * 0.35 + q.tf * 0.65;
    const s = q.bs * 0.35 + q.ts * 0.65;
    const up = q.bu * 0.35 + q.tu * 0.65;
    const cos = Math.cos(u.facing);
    const sin = Math.sin(u.facing);
    const k = 1.07; // matches spriteScale 2.14 * 0.5 in engine.ts
    const cxOff = Math.abs(cos) > 0.92 ? Math.sign(cos) * 3 * k : 0;
    const cyOff = 9 * k;
    return {
      x: u.x + cxOff + (cos * f - sin * s) * k,
      y: u.y + cyOff + ((sin * f + cos * s) * 0.9 - up * 0.68) * k,
    };
  }

  private spawnProjectile(
    owner: PlayerSlot,
    style: ProjectileStyle,
    x: number,
    y: number,
    targetId: number,
    tx: number,
    ty: number,
    damage: number,
    buildingMult: number,
    poisonDps: number,
    poisonDuration: number,
    splashRadius: number,
    slowOnHit: boolean,
    scatterOnHit: boolean,
    lineCrush: boolean,
    attackerEntityId?: number,
    attackerDefId?: string,
    slowFactor = 0.55,
    allowSelfTarget = false,
    startLift = 0,
    groundTargeted = false
  ) {
    const speed =
      style === 'blood'
        ? 310
        : style === 'spine' || style === 'web' || style === 'quill'
        ? 435
        : style === 'seed'
        ? 405
        : style === 'log'
        ? 215
        : style === 'boulder'
        ? 210
        : style === 'orb'
        ? 225
        : style === 'stink'
        ? 118
        : style === 'glue'
        ? 330
        : style === 'stone' || style === 'dung'
        ? 300
        : 375;
    const targetUnit = targetId ? this.units.find((eu) => eu.id === targetId) : undefined;
    const targetIsAirborne = Boolean(targetUnit && this.isUnitAirborne(targetUnit));
    this.projectiles.push({
      id: this.nextEntityId++,
      owner,
      attackerEntityId,
      attackerDefId,
      style,
      x,
      y,
      startX: x,
      startY: y,
      targetId,
      targetX: tx,
      targetY: ty,
      speed,
      damage,
      buildingMult,
      poisonDps,
      poisonDuration,
      splashRadius,
      slowOnHit,
      slowFactor,
      scatterOnHit,
      lineCrush,
      targetIsAirborne,
      groundTargeted: groundTargeted || undefined,
      allowSelfTarget: allowSelfTarget || undefined,
      startLift: startLift > 0 ? startLift : undefined,
      flightTime:
        style === 'orb'
          ? 0.85
          : style === 'boulder'
          ? 1.15
          : style === 'dung'
          ? Math.max(0.55, Math.hypot(tx - x, ty - y) / speed)
          : undefined,
      progress: 0,
    });
  }

  public getHqWorkerCount(hqId: number, excludeUnitId?: number): number {
    let count = 0;
    for (const u of this.units) {
      if (
        u.id !== excludeUnitId &&
        u.hp > 0 &&
        u.transportId == null &&
        (u.order === 'harvest' || u.order === 'returnCargo') &&
        u.assignedHqId === hqId
      ) {
        count++;
      }
    }
    return count;
  }

  public getResourceWorkerCount(resId: number, excludeUnitId?: number): number {
    let count = 0;
    for (const u of this.units) {
      if (
        u.id !== excludeUnitId &&
        u.hp > 0 &&
        u.transportId == null &&
        (u.order === 'harvest' || u.order === 'returnCargo') &&
        u.targetResourceId === resId
      ) {
        count++;
      }
    }
    return count;
  }

  private countHigherPriorityBushWorkers(resId: number, self: Unit): number {
    let count = 0;
    for (const u of this.units) {
      if (
        u.id !== self.id &&
        u.hp > 0 &&
        u.transportId == null &&
        (u.order === 'harvest' || u.order === 'returnCargo') &&
        u.targetResourceId === resId
      ) {
        if (u.order === 'returnCargo' || u.harvestTimer > 0 || u.id < self.id) {
          count++;
        }
      }
    }
    return count;
  }

  private findBestOpenHq(
    owner: PlayerSlot,
    refX: number,
    refY: number,
    excludeUnitId?: number,
    preferredHqId?: number | null
  ): Building | null {
    let best: Building | null = null;
    let bestScore = Infinity;
    for (const b of this.buildings) {
      if (b.owner === owner && b.isComplete && BUILDING_DEFS[b.defId].isHq) {
        if (this.getHqWorkerCount(b.id, excludeUnitId) >= HQ_MAX_WORKERS) continue;
        const d = this.closestPointOnBuilding(b, refX, refY).dist;
        const score = b.id === preferredHqId ? d - 20 : d;
        if (score < bestScore) {
          bestScore = score;
          best = b;
        }
      }
    }
    return best;
  }

  private findBestOpenBerryNearHq(
    hq: Building,
    excludeUnitId?: number,
    maxDist = 380
  ): ResourceNode | null {
    let best: ResourceNode | null = null;
    let bestScore = Infinity;
    for (const r of this.map.resources) {
      if (r.kind !== 'berry' || r.amount <= 0) continue;
      const dHq = this.closestPointOnBuilding(hq, r.x, r.y).dist;
      if (dHq > maxDist) continue;
      const maxW = r.maxWorkers ?? BERRY_MAX_WORKERS;
      const wCount = this.getResourceWorkerCount(r.id, excludeUnitId);
      if (wCount >= maxW) continue;
      const loadPenalty = (wCount / Math.max(2, maxW)) * 144;
      const score = dHq + loadPenalty;
      if (score < bestScore) {
        bestScore = score;
        best = r;
      }
    }
    return best;
  }

  private findBestOpenBerry(
    refX: number,
    refY: number,
    hq: Building | null,
    excludeUnitId?: number
  ): ResourceNode | null {
    let best: ResourceNode | null = null;
    let bestScore = Infinity;
    for (const r of this.map.resources) {
      if (r.kind !== 'berry' || r.amount <= 0) continue;
      const maxW = r.maxWorkers ?? BERRY_MAX_WORKERS;
      const wCount = this.getResourceWorkerCount(r.id, excludeUnitId);
      if (wCount >= maxW) continue;
      const dRef = Math.hypot(r.x - refX, r.y - refY);
      const dHq = hq ? this.closestPointOnBuilding(hq, r.x, r.y).dist : 0;
      const loadPenalty = (wCount / Math.max(2, maxW)) * 144;
      const score = hq ? dHq * 0.78 + dRef * 0.42 + loadPenalty : dRef + loadPenalty;
      if (score < bestScore) {
        bestScore = score;
        best = r;
      }
    }
    return best;
  }

  private tryAssignHarvest(
    u: Unit,
    res: ResourceNode,
    preferredHqId?: number | null
  ): 'ok' | 'hq_full' | 'bush_full' {
    if (UNIT_DEFS[u.defId]?.cannotGather || res.amount <= 0) return 'bush_full';
    const preferredHq =
      preferredHqId != null
        ? this.buildings.find(
            (b) =>
              b.id === preferredHqId &&
              b.owner === u.owner &&
              b.isComplete &&
              BUILDING_DEFS[b.defId].isHq &&
              this.getHqWorkerCount(b.id, u.id) < HQ_MAX_WORKERS
          ) ?? null
        : null;
    const hq = preferredHq ?? this.findBestOpenHq(u.owner, res.x, res.y, u.id);
    if (!hq) return 'hq_full';

    let targetRes: ResourceNode | null = res;
    const resMaxW = res.maxWorkers ?? BERRY_MAX_WORKERS;
    if (this.getResourceWorkerCount(res.id, u.id) >= resMaxW) {
      targetRes = this.findBestOpenBerry(res.x, res.y, hq, u.id);
      if (!targetRes) return 'bush_full';
    }

    this.cancelPendingBuilds(u);
    u.order = 'harvest';
    u.targetResourceId = targetRes.id;
    u.targetEntityId = null;
    u.assignedHqId = hq.id;
    u.path = [];
    return 'ok';
  }

  private assignHarvest(u: Unit, res: ResourceNode, preferredHqId?: number | null) {
    this.tryAssignHarvest(u, res, preferredHqId);
  }

  private assignBuild(u: Unit, b: Building) {
    this.cancelPendingBuilds(u);
    u.order = 'build';
    u.targetEntityId = b.id;
    u.targetResourceId = null;
    u.assignedHqId = null;
    u.path = [];
  }

  private issueMove(units: Unit[], x: number, y: number) {
    const cols = Math.ceil(Math.sqrt(units.length));
    units.forEach((u, idx) => {
      if (u.isBurrowed || this.isMoleBurrowingLocked(u) || this.isTortoiseSiegeLocked(u) || this.isButterflyDazeLocked(u)) return;
      this.cancelPendingBuilds(u);
      u.onlyAttackWorkers = false;
      const ox = ((idx % cols) - (cols - 1) / 2) * 26;
      const oy = (Math.floor(idx / cols) - (cols - 1) / 2) * 26;
      u.order = 'move';
      u.targetX = Math.max(TILE_SIZE * 2, Math.min(this.worldSize - TILE_SIZE * 2, x + ox));
      u.targetY = Math.max(TILE_SIZE * 2, Math.min(this.worldSize - TILE_SIZE * 2, y + oy));
      u.targetEntityId = null;
      u.targetResourceId = null;
      u.assignedHqId = null;
      u.path = [];
      u.stuckTimer = 0;
      u.stuckGoalX = undefined;
      u.stuckGoalY = undefined;
    });
  }

  private issueAttackMove(units: Unit[], x: number, y: number) {
    const cols = Math.ceil(Math.sqrt(units.length));
    units.forEach((u, idx) => {
      if (u.isBurrowed || this.isMoleBurrowingLocked(u) || this.isTortoiseSiegeLocked(u) || this.isButterflyDazeLocked(u)) return;
      this.cancelPendingBuilds(u);
      u.onlyAttackWorkers = false;
      const ox = ((idx % cols) - (cols - 1) / 2) * 26;
      const oy = (Math.floor(idx / cols) - (cols - 1) / 2) * 26;
      u.order = 'attackMove';
      u.targetX = Math.max(TILE_SIZE * 2, Math.min(this.worldSize - TILE_SIZE * 2, x + ox));
      u.targetY = Math.max(TILE_SIZE * 2, Math.min(this.worldSize - TILE_SIZE * 2, y + oy));
      u.targetEntityId = null;
      u.targetResourceId = null;
      u.assignedHqId = null;
      u.path = [];
      u.stuckTimer = 0;
      u.stuckGoalX = undefined;
      u.stuckGoalY = undefined;
    });
  }

  private unloadSightPostBuilding(sp: Building): number {
    sp.focusTargetId = null;
    if (sp.garrisonUnitId == null) return 0;
    const cu = this.units.find((x) => x.id === sp.garrisonUnitId && x.hp > 0);
    sp.garrisonUnitId = null;
    if (!cu) return 0;
    const cdef = UNIT_DEFS[cu.defId];
    const pt = this.findFreeSpawnAroundBuilding(sp, Math.PI * 0.5, cdef.size, false, false);
    cu.transportId = null;
    cu.x = pt.x;
    cu.y = pt.y;
    cu.facing = Math.atan2(pt.y - sp.y, pt.x - sp.x);
    cu.vx = 0;
    cu.vy = 0;
    cu.order = 'idle';
    cu.targetX = pt.x;
    cu.targetY = pt.y;
    cu.targetEntityId = null;
    cu.targetResourceId = null;
    cu.path = [];
    cu.isWorking = false;
    this.resolveUnitObstacles(cu, cdef);
    this.pushParticleAt(pt.x, pt.y, {
      x: pt.x,
      y: pt.y,
      vx: 0,
      vy: -10,
      size: 13,
      color: '#fde68a',
      alpha: 0.72,
      life: 0.22,
      maxLife: 0.22,
      kind: 'ring',
    });
    return 1;
  }

  private segmentIntersectsAabb(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number
  ): boolean {
    const dx = x1 - x0;
    const dy = y1 - y0;
    let t0 = 0;
    let t1 = 1;
    const checks: Array<[number, number]> = [
      [-dx, x0 - minX],
      [dx, maxX - x0],
      [-dy, y0 - minY],
      [dy, maxY - y0],
    ];
    for (const [p, q] of checks) {
      if (Math.abs(p) < 1e-6) {
        if (q < 0) return false;
      } else {
        const r = q / p;
        if (p < 0) {
          if (r > t1) return false;
          if (r > t0) t0 = r;
        } else {
          if (r < t0) return false;
          if (r < t1) t1 = r;
        }
      }
    }
    return t0 <= t1;
  }

  private isLobberUnitDefId(defId?: string): boolean {
    return defId === 'i_beetle' || defId === 'r_launcher' || defId === 'i_beetle_splatter';
  }

  private hasRockLineOfSight(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    allowStartTile?: { tx: number; ty: number },
    allowEndTile?: { tx: number; ty: number }
  ): boolean {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) return true;
    const steps = Math.max(1, Math.ceil(dist / 8));
    const tiles = this.mapTiles;
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const tx = Math.floor((x0 + dx * t) / TILE_SIZE);
      const ty = Math.floor((y0 + dy * t) / TILE_SIZE);
      if (tx < 0 || ty < 0 || tx >= tiles || ty >= tiles) continue;
      if (allowStartTile && tx === allowStartTile.tx && ty === allowStartTile.ty) continue;
      if (allowEndTile && tx === allowEndTile.tx && ty === allowEndTile.ty) continue;
      if (this.map.tiles[ty * tiles + tx] === 2) return false;
    }
    return true;
  }

  private hasUnitShotLineOfSight(
    u: Unit,
    target: { id: number; kind: 'unit' | 'building' | 'obstacle'; x: number; y: number }
  ): boolean {
    let allowEnd: { tx: number; ty: number } | undefined;
    if (target.kind === 'unit') {
      const eu = this.units.find((x) => x.id === target.id);
      if (eu && this.isUnitAirborne(eu)) return true;
      if (eu && this.isDracoPerchedOnRock(eu)) {
        allowEnd = { tx: Math.floor(eu.x / TILE_SIZE), ty: Math.floor(eu.y / TILE_SIZE) };
      }
    }
    return this.hasRockLineOfSight(u.x, u.y, target.x, target.y, undefined, allowEnd);
  }

  private hasClearLineOfSight(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    ignoreBuildingId?: number,
    targetBuildingId?: number,
    allowEndTile?: { tx: number; ty: number }
  ): boolean {
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(dist / 8));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const px = x0 + (x1 - x0) * t;
      const py = y0 + (y1 - y0) * t;
      const tx = Math.floor(px / TILE_SIZE);
      const ty = Math.floor(py / TILE_SIZE);
      if (tx < 0 || ty < 0 || tx >= this.mapTiles || ty >= this.mapTiles) continue;
      if (allowEndTile && tx === allowEndTile.tx && ty === allowEndTile.ty) continue;
      if (this.map.tiles[ty * this.mapTiles + tx] === 2) return false;
    }
    for (const ob of this.buildings) {
      if (ob.hp <= 0 || ob.id === ignoreBuildingId || ob.id === targetBuildingId) continue;
      const od = BUILDING_DEFS[ob.defId];
      if (od.walkable) continue;
      const minX = ob.tx * TILE_SIZE + 1.5;
      const minY = ob.ty * TILE_SIZE + 1.5;
      const maxX = (ob.tx + od.tileWidth) * TILE_SIZE - 1.5;
      const maxY = (ob.ty + od.tileHeight) * TILE_SIZE - 1.5;
      if (this.segmentIntersectsAabb(x0, y0, x1, y1, minX, minY, maxX, maxY)) {
        return false;
      }
    }
    return true;
  }

  private findNearestEnemyUnit(
    owner: PlayerSlot,
    x: number,
    y: number,
    maxRange: number,
    canHitAir = true,
    filterFn?: (u: Unit) => boolean
  ) {
    let best: Unit | null = null;
    let bestD = maxRange;
    for (const u of this.units) {
      if (this.areAllies(u.owner, owner) || u.hp <= 0 || u.isBurrowed || u.cloakTimer > 0 || u.transportId != null) continue;
      if (!canHitAir && this.isUnitAirborne(u)) continue;
      const d = Math.hypot(u.x - x, u.y - y);
      if (d <= bestD && (!filterFn || filterFn(u))) {
        bestD = d;
        best = u;
      }
    }
    return best;
  }

  private findNearestEnemyBuilding(
    owner: PlayerSlot,
    x: number,
    y: number,
    maxRange: number,
    filterFn?: (eb: Building, px: number, py: number) => boolean
  ) {
    let best: { id: number; x: number; y: number; dist: number } | null = null;
    let bestD = maxRange;
    for (const eb of this.buildings) {
      if (this.areAllies(eb.owner, owner) || eb.hp <= 0) continue;
      const edge = this.closestPointOnBuilding(eb, x, y);
      if (edge.dist <= bestD && (!filterFn || filterFn(eb, edge.px, edge.py))) {
        bestD = edge.dist;
        best = { id: eb.id, x: edge.px, y: edge.py, dist: edge.dist };
      }
    }
    return best;
  }

  private findNearestEnemyUnitWithRadius(owner: PlayerSlot, x: number, y: number, maxRange: number, canHitAir = true) {
    let best: Unit | null = null;
    let bestD = Infinity;
    for (const u of this.units) {
      if (this.areAllies(u.owner, owner) || u.hp <= 0 || u.isBurrowed || u.cloakTimer > 0 || u.transportId != null) continue;
      if (!canHitAir && this.isUnitAirborne(u)) continue;
      const uRad = Math.min(10, (UNIT_DEFS[u.defId]?.size ?? 10) * 0.4);
      const d = Math.hypot(u.x - x, u.y - y) - uRad;
      if (d <= maxRange && d < bestD) {
        bestD = d;
        best = u;
      }
    }
    return best;
  }

  private findNearestEnemyTarget(
    owner: PlayerSlot,
    x: number,
    y: number,
    maxRange: number,
    canHitAir = true,
    sourceUnit?: Unit,
    sourceDef?: UnitDef,
    workersOnly = false
  ) {
    let best: { id: number; kind: 'unit' | 'building'; x: number; y: number; radius: number; dist: number; hitDist: number } | null = null;
    let bestScore = Infinity;
    const enforceMeleeElevation = Boolean(
      sourceUnit && sourceDef && !sourceDef.isRanged && !this.isUnitAirborne(sourceUnit, sourceDef)
    );
    const sourcePerched = sourceUnit ? this.isDracoPerchedOnRock(sourceUnit) : false;
    const enforceRockLos = Boolean(sourceUnit && sourceDef && !this.isUnitAirborne(sourceUnit, sourceDef));
    const allowStart = sourcePerched ? { tx: Math.floor(x / TILE_SIZE), ty: Math.floor(y / TILE_SIZE) } : undefined;

    for (const u of this.units) {
      if (this.areAllies(u.owner, owner) || u.hp <= 0 || u.isBurrowed || u.cloakTimer > 0 || u.transportId != null) continue;
      const udef = UNIT_DEFS[u.defId];
      if (workersOnly && !udef?.isWorker) continue;
      if (!canHitAir && this.isUnitAirborne(u, udef)) continue;
      if (enforceMeleeElevation && sourcePerched !== this.isDracoPerchedOnRock(u)) continue;
      const rad = udef.size;
      const d = Math.hypot(u.x - x, u.y - y);
      const hitDist = Math.max(0, d - rad);
      if (hitDist <= maxRange && hitDist < bestScore) {
        if (enforceRockLos && !this.isUnitAirborne(u, udef)) {
          const allowEnd = this.isDracoPerchedOnRock(u)
            ? { tx: Math.floor(u.x / TILE_SIZE), ty: Math.floor(u.y / TILE_SIZE) }
            : undefined;
          if (!this.hasRockLineOfSight(x, y, u.x, u.y, allowStart, allowEnd)) continue;
        }
        bestScore = hitDist;
        best = { id: u.id, kind: 'unit', x: u.x, y: u.y, radius: rad, dist: d, hitDist };
      }
    }

    if (!best && !workersOnly && (!enforceMeleeElevation || !sourcePerched)) {
      for (const b of this.buildings) {
        if (this.areAllies(b.owner, owner)) continue;
        const edge = this.closestPointOnBuilding(b, x, y);
        const hitDist = Math.max(0, edge.dist - 8);
        const scoreDist = BUILDING_DEFS[b.defId]?.isSilkTent ? hitDist + 36 : hitDist;
        if (hitDist <= maxRange && scoreDist < bestScore) {
          if (enforceRockLos && !this.hasRockLineOfSight(x, y, edge.px, edge.py, allowStart)) continue;
          bestScore = scoreDist;
          best = {
            id: b.id,
            kind: 'building',
            x: edge.px,
            y: edge.py,
            radius: 8,
            dist: edge.dist,
            hitDist,
          };
        }
      }
    }
    return best;
  }

  private findRetaliationTarget(u: Unit, def: UnitDef, maxHitDist?: number) {
    if (!u.lastAttackerId || this.timeElapsed - u.lastAttackedAt > 2.5) return null;
    const canHitAir = canUnitDefHitAir(def);
    const effRange = this.getUnitAttackRange(u, def);
    const enforceMeleeElevation = !def.isRanged && !this.isUnitAirborne(u, def);
    const selfPerched = this.isDracoPerchedOnRock(u);
    const enforceRockLos = !this.isUnitAirborne(u, def) && !this.isLobberUnitDefId(u.defId);
    const allowStart = selfPerched ? { tx: Math.floor(u.x / TILE_SIZE), ty: Math.floor(u.y / TILE_SIZE) } : undefined;
    const maxDistLimit = maxHitDist ?? Math.max(effRange + 260, 400);

    const rawAttackerUnit = this.units.find(
      (eu) => eu.id === u.lastAttackerId && !this.areAllies(eu.owner, u.owner) && eu.hp > 0
    );
    const transportBuildingAttacker =
      rawAttackerUnit && rawAttackerUnit.transportId != null
        ? this.buildings.find((eb) => eb.id === rawAttackerUnit.transportId && !this.areAllies(eb.owner, u.owner) && eb.hp > 0)
        : undefined;
    const transportUnitAttacker =
      rawAttackerUnit && rawAttackerUnit.transportId != null && !transportBuildingAttacker
        ? this.units.find(
            (eu) =>
              eu.id === rawAttackerUnit.transportId &&
              !this.areAllies(eu.owner, u.owner) &&
              eu.hp > 0 &&
              !eu.isBurrowed &&
              eu.cloakTimer <= 0 &&
              (canHitAir || !this.isUnitAirborne(eu)) &&
              (!enforceMeleeElevation || selfPerched === this.isDracoPerchedOnRock(eu))
          )
        : undefined;
    const attackerUnit =
      transportUnitAttacker ??
      (rawAttackerUnit &&
      rawAttackerUnit.transportId == null &&
      !rawAttackerUnit.isBurrowed &&
      rawAttackerUnit.cloakTimer <= 0 &&
      (canHitAir || !this.isUnitAirborne(rawAttackerUnit)) &&
      (!enforceMeleeElevation || selfPerched === this.isDracoPerchedOnRock(rawAttackerUnit))
        ? rawAttackerUnit
        : undefined);
    if (attackerUnit) {
      const rad = UNIT_DEFS[attackerUnit.defId].size;
      const d = Math.hypot(attackerUnit.x - u.x, attackerUnit.y - u.y);
      const hitDist = Math.max(0, d - rad);
      const allowEnd = this.isDracoPerchedOnRock(attackerUnit)
        ? { tx: Math.floor(attackerUnit.x / TILE_SIZE), ty: Math.floor(attackerUnit.y / TILE_SIZE) }
        : undefined;
      if (
        hitDist <= maxDistLimit &&
        (!enforceRockLos ||
          this.isUnitAirborne(attackerUnit) ||
          this.hasRockLineOfSight(u.x, u.y, attackerUnit.x, attackerUnit.y, allowStart, allowEnd))
      ) {
        return {
          id: attackerUnit.id,
          kind: 'unit' as const,
          x: attackerUnit.x,
          y: attackerUnit.y,
          radius: rad,
          dist: d,
          hitDist,
        };
      }
      return null;
    }

    const attackerB =
      transportBuildingAttacker ??
      this.buildings.find((eb) => eb.id === u.lastAttackerId && !this.areAllies(eb.owner, u.owner) && eb.hp > 0);
    if (attackerB && (!enforceMeleeElevation || !selfPerched)) {
      const edge = this.closestPointOnBuilding(attackerB, u.x, u.y);
      const hitDist = Math.max(0, edge.dist - 8);
      if (
        hitDist <= maxDistLimit &&
        (!enforceRockLos || this.hasRockLineOfSight(u.x, u.y, edge.px, edge.py, allowStart))
      ) {
        return {
          id: attackerB.id,
          kind: 'building' as const,
          x: edge.px,
          y: edge.py,
          radius: 8,
          dist: edge.dist,
          hitDist,
        };
      }
    }
    return null;
  }

  private findBestCombatTarget(u: Unit, def: UnitDef, scanRange: number) {
    const canHitAir = canUnitDefHitAir(def);
    const nearest = this.findNearestEnemyTarget(u.owner, u.x, u.y, scanRange, canHitAir, u, def);
    if (!nearest || nearest.kind === 'building') {
      const retaliate = this.findRetaliationTarget(u, def);
      if (retaliate && retaliate.kind === 'unit') {
        return retaliate;
      }
    }
    return nearest;
  }

  private getEntityById(id: number | null) {
    if (!id) return null;
    const u = this.units.find((x) => x.id === id && x.hp > 0);
    if (u) {
      return {
        id: u.id,
        kind: 'unit' as const,
        owner: u.owner,
        x: u.x,
        y: u.y,
        hp: u.hp,
        maxHp: u.maxHp,
        radius: UNIT_DEFS[u.defId].size,
        rawHeal: (amt: number) => {
          u.hp = Math.min(u.maxHp, u.hp + amt);
        },
      };
    }
    const b = this.buildings.find((x) => x.id === id);
    if (b) {
      return {
        id: b.id,
        kind: 'building' as const,
        owner: b.owner,
        x: b.x,
        y: b.y,
        hp: b.hp,
        maxHp: b.maxHp,
        radius: BUILDING_DEFS[b.defId].tileWidth * 15,
        rawHeal: (amt: number) => {
          b.hp = Math.min(b.maxHp, b.hp + amt);
        },
      };
    }
    const obs = (this.map.obstacles ?? []).find((x) => x.id === id && x.hp > 0);
    if (obs) {
      return {
        id: obs.id,
        kind: 'obstacle' as const,
        owner: -1 as unknown as PlayerSlot,
        x: obs.x,
        y: obs.y,
        hp: obs.hp,
        maxHp: obs.maxHp,
        radius: obs.tileWidth * 15,
        rawHeal: (amt: number) => {
          obs.hp = Math.min(obs.maxHp, obs.hp + amt);
        },
      };
    }
    return null;
  }
}
