import { BERRY_MAX_WORKERS, BUILDING_DEFS, HQ_MAX_WORKERS, RACES, UNIT_DEFS, UPGRADE_DEFS } from './factions.ts';
import { MAP_TILES, TILE_SIZE } from './map.ts';
import type { Building, Difficulty, PlayerSlot, PlayerState, ResourceNode, Unit } from './types.ts';

export interface AiEngineCallbacks {
  mapTiles: number;
  timeElapsed: number;
  fog?: Uint8Array;
  mapStarts?: Record<PlayerSlot, { tx: number; ty: number }>;
  tryPlaceBuilding: (owner: PlayerSlot, defId: string, tx: number, ty: number) => boolean;
  tryQueueUnit: (owner: PlayerSlot, building: Building, unitDefId: string) => boolean;
  tryQueueUpgrade: (owner: PlayerSlot, building: Building, upgradeId: string) => boolean;
  assignHarvest: (unit: Unit, res: ResourceNode, preferredHqId?: number | null) => void;
  assignBuild: (unit: Unit, building: Building) => void;
  assignRepair: (unit: Unit, building: Building) => void;
  assignExcavate: (unit: Unit, building: Building) => void;
  issueMove: (units: Unit[], x: number, y: number) => void;
  issueAttackMove: (units: Unit[], x: number, y: number) => void;
  issueAttackTarget: (units: Unit[], targetId: number) => void;
  issueHold: (units: Unit[]) => void;
  triggerAbility: (
    owner: PlayerSlot,
    unitIds: number[],
    opts?: { abilitySlot?: 1 | 2 | 'morph'; targetId?: number; targetX?: number; targetY?: number }
  ) => void;
  boardSightPost: (unit: Unit, sightPost: Building) => void;
  canPlaceAt: (owner: PlayerSlot, defId: string, tx: number, ty: number) => boolean;
  tryEmergeTunnel?: (owner: PlayerSlot, originBuildingId: number, tx: number, ty: number) => boolean;
  areAllies?: (a: PlayerSlot, b: PlayerSlot) => boolean;
}

type EasyPersonality = 'swarm_rush' | 'ranged_poke' | 'heavy_brawler';

export class AiController {
  private owner: PlayerSlot;
  private thinkTimer = 0;
  private waveCooldown = 0;
  private waveCount = 0;
  private raidCooldown = 28;
  private scoutCooldown = 12;
  private abilityTimer = 0;
  private microTimer = 0;
  private monumentSaveUntil = 0;
  private monumentSaveCooldownAt = 0;
  private easyFlavor: EasyPersonality;
  private easyAggressionScale: number;
  private fleeingUntil = new Map<number, number>();
  private workerDefenderTargets = new Map<number, number>();
  private kitingUntil = new Map<number, number>();
  private defenderReleaseAt = 0;
  private defendingUnitIds = new Set<number>();
  private raidSquadIds = new Set<number>();
  private raidPhase = new Map<number, 'flank' | 'strike'>();
  private waveUnitIds = new Set<number>();
  private waveRetreatUntil = 0;
  private spottedEnemyBuildings = new Map<number, Building>();
  private collectorReactAt = new Map<number, number>();
  private baseThreatSince = 0;
  private nextEasyProdAt = 0;

  constructor(owner: PlayerSlot) {
    this.owner = owner;
    this.thinkTimer = 0.25 + owner * 0.16;
    const flavors: EasyPersonality[] = ['swarm_rush', 'ranged_poke', 'heavy_brawler'];
    this.easyFlavor = flavors[Math.floor(Math.random() * flavors.length)];
    this.easyAggressionScale = 0.85 + Math.random() * 0.35;
  }

  private isPointVisible(wx: number, wy: number, fog: Uint8Array | undefined, mapTiles: number): boolean {
    if (!fog) return true;
    const tx = Math.floor(wx / TILE_SIZE);
    const ty = Math.floor(wy / TILE_SIZE);
    if (tx < 0 || ty < 0 || tx >= mapTiles || ty >= mapTiles) return false;
    return fog[ty * mapTiles + tx] === 2;
  }

  private isBuildingVisible(b: Building, fog: Uint8Array | undefined, mapTiles: number): boolean {
    if (!fog) return true;
    const def = BUILDING_DEFS[b.defId];
    const w = def?.tileWidth ?? 2;
    const h = def?.tileHeight ?? 2;
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const tx = b.tx + dx;
        const ty = b.ty + dy;
        if (tx >= 0 && ty >= 0 && tx < mapTiles && ty < mapTiles) {
          if (fog[ty * mapTiles + tx] === 2) return true;
        }
      }
    }
    return false;
  }

  private isBuildingCenterVisible(b: Building, fog: Uint8Array | undefined, mapTiles: number): boolean {
    return this.isPointVisible(b.x, b.y, fog, mapTiles);
  }

  public update(
    dt: number,
    difficulty: Difficulty,
    aiPlayer: PlayerState,
    units: Unit[],
    buildings: Building[],
    resources: ResourceNode[],
    cb: AiEngineCallbacks
  ) {
    if (!aiPlayer.alive) return;

    this.thinkTimer -= dt;
    if (this.waveCooldown > 0) this.waveCooldown -= dt;
    if (this.raidCooldown > 0) this.raidCooldown -= dt;
    if (this.scoutCooldown > 0) this.scoutCooldown -= dt;
    if (this.abilityTimer > 0) this.abilityTimer -= dt;
    if (this.microTimer > 0) this.microTimer -= dt;

    const interval =
      difficulty === 'impossible'
        ? 0.36
        : difficulty === 'hard'
        ? 0.85
        : difficulty === 'normal'
        ? 2.4
        : 4.0;
    if (this.thinkTimer > 0) return;
    this.thinkTimer = interval;

    const now = cb.timeElapsed;
    const owner = this.owner;
    const race = aiPlayer.race;
    const meta = RACES[race];
    const mapTiles = cb.mapTiles || MAP_TILES;
    const worldSize = mapTiles * TILE_SIZE;
    const fog = cb.fog;

    const myUnits = units.filter((u) => u.owner === owner && u.hp > 0);
    const myBuildings = buildings.filter((b) => b.owner === owner && b.hp > 0);

    const isHostile = (other: PlayerSlot) => (cb.areAllies ? !cb.areAllies(owner, other) : other !== owner);

    // STRICT FOG OF WAR & CAMOUFLAGE STEALTH:
    // Just like human players, AI sees only units inside its active vision and never sees cloaked Chameleons.
    const enemyUnits = units.filter(
      (u) =>
        isHostile(u.owner) &&
        u.hp > 0 &&
        !u.isBurrowed &&
        u.cloakTimer <= 0 &&
        u.transportId == null &&
        this.isPointVisible(u.x, u.y, fog, mapTiles)
    );

    const liveEnemyBuildingsMap = new Map<number, Building>();
    for (const b of buildings) {
      if (isHostile(b.owner) && b.hp > 0 && !BUILDING_DEFS[b.defId]?.isSilkTent) {
        liveEnemyBuildingsMap.set(b.id, b);
        if (this.isBuildingVisible(b, fog, mapTiles)) {
          this.spottedEnemyBuildings.set(b.id, { ...b });
        }
      }
    }
    for (const [id, remembered] of this.spottedEnemyBuildings.entries()) {
      const live = liveEnemyBuildingsMap.get(id);
      if (!live) {
        if (!fog || this.isBuildingCenterVisible(remembered, fog, mapTiles)) {
          this.spottedEnemyBuildings.delete(id);
        }
      } else {
        this.spottedEnemyBuildings.set(id, live);
      }
    }
    const enemyBuildings = [...this.spottedEnemyBuildings.values()];

    const allHqs = myBuildings.filter((b) => BUILDING_DEFS[b.defId]?.isHq);
    const hqs = allHqs.filter((b) => b.isComplete);
    const mainHq = hqs[0] ?? allHqs[0] ?? myBuildings.find((b) => b.isComplete) ?? myBuildings[0];
    if (!mainHq) return;

    const workers = myUnits.filter((u) => UNIT_DEFS[u.defId]?.isWorker);
    const harvesters = workers.filter((u) => !UNIT_DEFS[u.defId]?.cannotGather);
    const builders = workers.filter((u) => !UNIT_DEFS[u.defId]?.cannotBuild);
    const combatUnits = myUnits.filter(
      (u) =>
        !UNIT_DEFS[u.defId]?.isWorker &&
        ((UNIT_DEFS[u.defId]?.attackDamage ?? 0) > 0 || u.defId === 'i_caterpillar' || u.defId === 'i_butterfly')
    );

    for (const id of [...this.raidSquadIds]) {
      if (!myUnits.some((u) => u.id === id)) {
        this.raidSquadIds.delete(id);
        this.raidPhase.delete(id);
      }
    }
    for (const id of [...this.defendingUnitIds]) {
      if (!myUnits.some((u) => u.id === id)) {
        this.defendingUnitIds.delete(id);
      }
    }
    for (const id of [...this.waveUnitIds]) {
      if (!myUnits.some((u) => u.id === id)) {
        this.waveUnitIds.delete(id);
      }
    }

    const enemyAnchor = this.findNearestHostileAnchor(mainHq, enemyBuildings, enemyUnits);

    // =========================================================================
    // 1. UNIVERSAL WORKER SELF-DEFENSE & SURVIVAL
    // =========================================================================
    const visibleEnemyById = new Map<number, Unit>();
    for (const eu of enemyUnits) visibleEnemyById.set(eu.id, eu);

    // Release defending workers if target died, vanished from vision, or ran far outside base/mineral line
    const releasedWorkerIds = new Set<number>();
    for (const [wid, targetId] of [...this.workerDefenderTargets.entries()]) {
      const w = workers.find((u) => u.id === wid);
      const target = visibleEnemyById.get(targetId);
      const stillNearBase =
        target &&
        (myBuildings.some((b) => Math.hypot(target.x - b.x, target.y - b.y) <= 340) ||
          workers.some((ow) => !this.workerDefenderTargets.has(ow.id) && Math.hypot(target.x - ow.x, target.y - ow.y) <= 230));
      if (!w || !target || !stillNearBase) {
        this.workerDefenderTargets.delete(wid);
        if (w && w.order === 'attackTarget' && w.targetEntityId === targetId) {
          releasedWorkerIds.add(w.id);
        }
      }
    }

    const isSlowCollectorAi = difficulty === 'easy' || difficulty === 'normal';
    const collectorDetectRadius = difficulty === 'easy' ? 95 : difficulty === 'normal' ? 120 : 175;
    const collectorReactDelay = difficulty === 'easy' ? 3.8 : difficulty === 'normal' ? 2.6 : 0;

    let attackedWorkerThreat: { wx: number; wy: number; enemy: Unit } | null = null;
    const threatenedWorkers: Array<{ w: Unit; threat: Unit }> = [];
    for (const w of workers) {
      if (w.transportId != null) continue;
      const nearbyEnemy = this.findNearestHostileUnit(w.x, w.y, collectorDetectRadius, enemyUnits);
      const recentlyHit = now - (w.lastDamagedAt ?? -99) <= (isSlowCollectorAi ? 1.8 : 2.6);
      const urgentThreat =
        difficulty === 'easy'
          ? recentlyHit
            ? this.findNearestHostileUnit(w.x, w.y, 165, enemyUnits)
            : nearbyEnemy
          : nearbyEnemy ?? (recentlyHit ? this.findNearestHostileUnit(w.x, w.y, isSlowCollectorAi ? 185 : 265, enemyUnits) : null);
      if (urgentThreat) {
        if (collectorReactDelay > 0) {
          const readyAt = this.collectorReactAt.get(w.id);
          if (readyAt == null) {
            this.collectorReactAt.set(w.id, now + collectorReactDelay);
            continue;
          }
          if (now < readyAt) continue;
        }
        threatenedWorkers.push({ w, threat: urgentThreat });
        if (!attackedWorkerThreat) {
          attackedWorkerThreat = { wx: w.x, wy: w.y, enemy: urgentThreat };
        }
      } else {
        this.collectorReactAt.delete(w.id);
      }
    }

    if (attackedWorkerThreat) {
      const primaryThreat = attackedWorkerThreat.enemy;
      const localEnemies = enemyUnits.filter((eu) => Math.hypot(eu.x - primaryThreat.x, eu.y - primaryThreat.y) <= 260);
      const allGroundTargetable =
        localEnemies.length > 0 &&
        localEnemies.every((eu) => {
          const eDef = UNIT_DEFS[eu.defId];
          if (!eDef || eDef.isFlyer || (eu.flightTimer ?? 0) > 0) return false;
          const eHp = eu.hp + (eu.shield ?? 0);
          if (eDef.isKamikaze) return false;
          if ((eDef.isCleave || eDef.isStomp || (eDef.splashRadius ?? 0) >= 35) && eHp > 65) return false;
          return true;
        });

      const localCombatDefenders = combatUnits.filter(
        (cu) =>
          cu.transportId == null &&
          Math.hypot(cu.x - primaryThreat.x, cu.y - primaryThreat.y) <= 135 &&
          (UNIT_DEFS[cu.defId]?.attackDamage ?? 0) > 0
      );
      const localEnemyHp = localEnemies.reduce((sum, eu) => sum + eu.hp + (eu.shield ?? 0), 0);
      const combatDefenderDps = localCombatDefenders.reduce((sum, cu) => {
        const cDef = UNIT_DEFS[cu.defId];
        return sum + (cDef ? cDef.attackDamage / Math.max(0.35, cDef.attackCooldown) : 0);
      }, 0);
      const defendersAlreadyHandling = localCombatDefenders.length >= 2 && combatDefenderDps * 3.0 >= localEnemyHp;

      const fightingWorkerIds = new Set<number>();
      if (difficulty !== 'easy' && allGroundTargetable && !defendersAlreadyHandling && localEnemies.length <= 3) {
        const localEnemyDps = localEnemies.reduce((sum, eu) => {
          const eDef = UNIT_DEFS[eu.defId];
          if (!eDef || eDef.attackDamage <= 0) return sum;
          return sum + eDef.attackDamage / Math.max(0.35, eDef.attackCooldown) + (eDef.poisonDps ?? 0) * 0.55;
        }, 0);
        const totalEnemyThorns = localEnemies.reduce((sum, eu) => sum + (UNIT_DEFS[eu.defId]?.thornsDamage ?? 0), 0);

        const candidateWorkers = workers
          .filter(
            (w) =>
              w.transportId == null &&
              (w.disabledTimer ?? 0) <= 0 &&
              (w.stunTimer ?? 0) <= 0 &&
              w.order !== 'build' &&
              !w.pendingBuildSite &&
              w.order !== 'repair' &&
              w.order !== 'excavate' &&
              (UNIT_DEFS[w.defId]?.attackDamage ?? 0) > 0 &&
              Math.hypot(w.x - primaryThreat.x, w.y - primaryThreat.y) <= (difficulty === 'normal' ? 210 : 310) &&
              !(w.hp <= w.maxHp * 0.34 && w.shield <= 0)
          )
          .sort((a, b) => {
            const da = Math.hypot(a.x - primaryThreat.x, a.y - primaryThreat.y);
            const db = Math.hypot(b.x - primaryThreat.x, b.y - primaryThreat.y);
            return da - db;
          });

        const safetyMult = difficulty === 'normal' ? 1.9 : 1.4;
        let neededCount = 0;
        const maxPull = Math.min(candidateWorkers.length, difficulty === 'normal' ? 3 : 10);
        for (let k = 1; k <= maxPull; k++) {
          const squad = candidateWorkers.slice(0, k);
          const crowdFactor = k <= 4 ? 0.92 : k <= 7 ? 0.8 : 0.7;
          let squadHp = 0;
          let squadDps = 0;
          let squadAtkPerSec = 0;
          let minWorkerHp = Infinity;
          for (const w of squad) {
            const wDef = UNIT_DEFS[w.defId]!;
            const whp = w.hp + (w.shield ?? 0);
            squadHp += whp;
            if (whp < minWorkerHp) minWorkerHp = whp;
            const atkRate = 1 / Math.max(0.35, wDef.attackCooldown);
            squadAtkPerSec += atkRate * crowdFactor;
            squadDps += wDef.attackDamage * atkRate * crowdFactor;
          }
          const ttk = localEnemyHp / Math.max(0.5, squadDps);
          const expectedDamage = localEnemyDps * ttk + totalEnemyThorns * squadAtkPerSec * ttk;
          if (
            ttk <= 12 &&
            squadHp >= expectedDamage * safetyMult &&
            squadHp - expectedDamage >= minWorkerHp * Math.max(0.8, k * 0.45)
          ) {
            neededCount = k;
            break;
          }
        }

        if (neededCount > 0) {
          const maxSquadCap = difficulty === 'normal' ? 3 : 10;
          const pullCount =
            neededCount === 1 && localEnemyHp <= 20
              ? Math.min(candidateWorkers.length, 2, maxSquadCap)
              : Math.min(candidateWorkers.length, Math.max(2, neededCount + 1), maxSquadCap);
          const pullSquad = candidateWorkers.slice(0, pullCount);
          for (const w of pullSquad) {
            fightingWorkerIds.add(w.id);
            this.workerDefenderTargets.set(w.id, primaryThreat.id);
            this.fleeingUntil.delete(w.id);
            releasedWorkerIds.delete(w.id);
            if (w.order !== 'attackTarget' || w.targetEntityId !== primaryThreat.id) {
              cb.issueAttackTarget([w], primaryThreat.id);
            }
          }
        }
      }

      // If no winnable worker defense exists (or extra non-fighting workers are endangered), flee as usual
      for (const { w, threat } of threatenedWorkers) {
        if (fightingWorkerIds.has(w.id)) continue;
        // Release stale defending state if this worker wasn't picked (e.g., wounded or threat escalated)
        this.workerDefenderTargets.delete(w.id);

        const safeHq =
          [...hqs].sort((a, b) => Math.hypot(a.x - w.x, a.y - w.y) - Math.hypot(b.x - w.x, b.y - w.y))[0] ?? mainHq;
        const awayDx = w.x - threat.x;
        const awayDy = w.y - threat.y;
        const awayLen = Math.max(1, Math.hypot(awayDx, awayDy));
        const hqClear = Math.hypot(safeHq.x - threat.x, safeHq.y - threat.y) > 130;
        const fleeX = hqClear ? safeHq.x + (awayDx / awayLen) * 56 : w.x + (awayDx / awayLen) * 185;
        const fleeY = hqClear ? safeHq.y + (awayDy / awayLen) * 56 : w.y + (awayDy / awayLen) * 185;
        const clampedX = Math.max(TILE_SIZE * 2.5, Math.min(worldSize - TILE_SIZE * 2.5, fleeX));
        const clampedY = Math.max(TILE_SIZE * 2.5, Math.min(worldSize - TILE_SIZE * 2.5, fleeY));

        const fleeEnd = this.fleeingUntil.get(w.id) ?? 0;
        if (w.order !== 'move' || now >= fleeEnd - 1.2) {
          cb.issueMove([w], clampedX, clampedY);
          this.fleeingUntil.set(w.id, now + (difficulty === 'impossible' || difficulty === 'hard' ? 3.5 : 2.8));
        }
      }
    }

    const threatenedIds = new Set(threatenedWorkers.map((t) => t.w.id));
    for (const w of workers) {
      if (w.transportId != null || threatenedIds.has(w.id) || this.workerDefenderTargets.has(w.id)) continue;
      if (isSlowCollectorAi) continue;
      const recentlyHit = now - (w.lastDamagedAt ?? -99) <= 2.6;
      if (recentlyHit) {
        const safeHq =
          [...hqs].sort((a, b) => Math.hypot(a.x - w.x, a.y - w.y) - Math.hypot(b.x - w.x, b.y - w.y))[0] ?? mainHq;
        const fleeEnd = this.fleeingUntil.get(w.id) ?? 0;
        if (w.order !== 'move' && Math.hypot(w.x - safeHq.x, w.y - safeHq.y) > 90 && now >= fleeEnd) {
          cb.issueMove([w], safeHq.x, safeHq.y);
          this.fleeingUntil.set(w.id, now + 1.8);
        }
      } else {
        const fleeEnd = this.fleeingUntil.get(w.id) ?? 0;
        if (fleeEnd > 0 && now >= fleeEnd) {
          this.fleeingUntil.delete(w.id);
        }
      }
    }

    // =========================================================================
    // 2. RESUME ORPHANED INCOMPLETE BUILDINGS & REPAIR DAMAGED KEY STRUCTURES
    // =========================================================================
    const incompleteBuildings = myBuildings.filter((b) => !b.isComplete);
    for (const ib of incompleteBuildings) {
      const assignedCount = myUnits.filter(
        (w) =>
          w.order === 'build' &&
          (w.targetEntityId === ib.id ||
            (w.pendingBuildSite && w.pendingBuildSite.tx === ib.tx && w.pendingBuildSite.ty === ib.ty))
      ).length;
      const desiredBuilders =
        (difficulty === 'hard' || difficulty === 'impossible') &&
        (BUILDING_DEFS[ib.defId]?.isMonument || BUILDING_DEFS[ib.defId]?.isHq)
          ? 2
          : 1;
      if (assignedCount < desiredBuilders) {
        const bdef = BUILDING_DEFS[ib.defId];
        const candidate = builders
          .filter(
            (w) =>
              !this.fleeingUntil.has(w.id) &&
              !this.workerDefenderTargets.has(w.id) &&
              w.order !== 'build' &&
              !w.pendingBuildSite &&
              w.order !== 'excavate' &&
              (!bdef?.requiresBeaver || w.defId === 'm_beaver')
          )
          .sort((a, b) => Math.hypot(a.x - ib.x, a.y - ib.y) - Math.hypot(b.x - ib.x, b.y - ib.y))[0];
        if (candidate) {
          cb.assignBuild(candidate, ib);
        }
      }
    }

    if (race === 'mammals' && difficulty !== 'easy') {
      const damaged = myBuildings
        .filter((b) => b.isComplete && b.hp < b.maxHp * 0.88 && !this.findNearestHostileUnit(b.x, b.y, 175, enemyUnits))
        .sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
      if (damaged) {
        const alreadyRepairing = myUnits.some((u) => u.order === 'repair' && u.targetEntityId === damaged.id);
        if (!alreadyRepairing) {
          const beaver = builders.find(
            (b) => b.defId === 'm_beaver' && b.order === 'idle' && !this.fleeingUntil.has(b.id)
          );
          if (beaver) {
            cb.assignRepair(beaver, damaged);
          }
        }
      }
    }

    // =========================================================================
    // 3. HARVESTING, STUCK WORKER RECOVERY, EXPANSION BALANCING & EXCAVATION
    // =========================================================================
    const countHqWorkers = (hqId: number) =>
      units.filter(
        (u) =>
          u.owner === owner &&
          u.hp > 0 &&
          u.transportId == null &&
          (u.order === 'harvest' || u.order === 'returnCargo') &&
          u.assignedHqId === hqId
      ).length;
    const countBushWorkers = (resId: number) =>
      units.filter(
        (u) =>
          u.owner === owner &&
          u.hp > 0 &&
          u.transportId == null &&
          (u.order === 'harvest' || u.order === 'returnCargo') &&
          u.targetResourceId === resId
      ).length;

    const activeExcavateMon =
      race !== 'mammals'
        ? myBuildings.find((b) => BUILDING_DEFS[b.defId]?.isMonument && b.isComplete && !b.excavateComplete)
        : undefined;
    let excavatingWorkers = activeExcavateMon
      ? harvesters.filter((w) => w.order === 'excavate' && w.targetEntityId === activeExcavateMon.id).length
      : 0;
    const desiredExcavators = difficulty === 'impossible' ? 5 : difficulty === 'hard' ? 4 : 3;

    if (activeExcavateMon && excavatingWorkers < desiredExcavators) {
      const candidates = harvesters
        .filter((w) => !this.fleeingUntil.has(w.id) && w.order !== 'excavate' && w.order !== 'build' && !w.pendingBuildSite)
        .sort(
          (a, b) =>
            Math.hypot(a.x - activeExcavateMon.x, a.y - activeExcavateMon.y) -
            Math.hypot(b.x - activeExcavateMon.x, b.y - activeExcavateMon.y)
        );
      for (const w of candidates) {
        if (excavatingWorkers >= desiredExcavators) break;
        cb.assignExcavate(w, activeExcavateMon);
        excavatingWorkers++;
      }
    }

    // Rebalance workers onto under-staffed expansion HQs
    if (hqs.length > 1) {
      const targetPerExp = difficulty === 'impossible' ? 11 : difficulty === 'hard' ? 8 : 5;
      const understaffedHq = hqs.find((h) => countHqWorkers(h.id) < targetPerExp);
      const crowdedHq = hqs.find((h) => countHqWorkers(h.id) >= targetPerExp + 1 && h.id !== understaffedHq?.id);
      if (understaffedHq && crowdedHq) {
        const transferCount = difficulty === 'impossible' ? 2 : 1;
        let transferred = 0;
        for (const mover of harvesters) {
          if (transferred >= transferCount) break;
          if (
            !this.fleeingUntil.has(mover.id) &&
            mover.assignedHqId === crowdedHq.id &&
            mover.order === 'harvest' &&
            mover.carryingAmount === 0
          ) {
            const transferBerry = this.findNearestOpenBerry(
              understaffedHq.x,
              understaffedHq.y,
              resources,
              countBushWorkers
            );
            if (!transferBerry) break;
            cb.assignHarvest(mover, transferBerry, understaffedHq.id);
            transferred++;
          }
        }
      }
    }

    // Assign idle harvesters + recover stuck workers whose assigned HQ/resource vanished
    const hqIdsSet = new Set(hqs.map((h) => h.id));
    for (const w of harvesters) {
      if (this.fleeingUntil.has(w.id) || this.workerDefenderTargets.has(w.id)) continue;
      const badReturnHq = w.order === 'returnCargo' && (!w.assignedHqId || !hqIdsSet.has(w.assignedHqId));
      const stuckHarvest =
        (w.order === 'harvest' || w.order === 'returnCargo') && (w.stuckTimer ?? 0) >= 1.6;
      if (w.order === 'idle' || releasedWorkerIds.has(w.id) || badReturnHq || stuckHarvest) {
        if (activeExcavateMon && excavatingWorkers < desiredExcavators && w.order === 'idle') {
          cb.assignExcavate(w, activeExcavateMon);
          excavatingWorkers++;
        } else {
          const openHqs = [...hqs]
            .filter((h) => countHqWorkers(h.id) < HQ_MAX_WORKERS)
            .sort((a, b) => {
              const ca = countHqWorkers(a.id);
              const cb2 = countHqWorkers(b.id);
              if (Math.abs(ca - cb2) >= 2) return ca - cb2;
              return Math.hypot(a.x - w.x, a.y - w.y) - Math.hypot(b.x - w.x, b.y - w.y);
            });
          const fallbackHqs = openHqs.length > 0 ? openHqs : hqs;
          for (const openHq of fallbackHqs) {
            const berry = this.findNearestOpenBerry(openHq.x, openHq.y, resources, countBushWorkers);
            if (berry) {
              cb.assignHarvest(w, berry, openHq.id);
              break;
            }
          }
        }
      }
    }

    for (const wid of releasedWorkerIds) {
      const rw = workers.find((u) => u.id === wid);
      if (rw && rw.order === 'attackTarget') {
        cb.issueMove([rw], mainHq.x, mainHq.y);
      }
    }

    // =========================================================================
    // 4. WORKER TRAINING & BASE EXPANSION (100% Fair Rules & Costs)
    // =========================================================================
    const singleBushMode = resources.some((r) => Boolean(r.isSuperBerry)) || resources.length <= 4;
    const completedHqs = Math.max(1, hqs.filter((h) => h.isComplete).length);
    const desiredHarvestersTotal = singleBushMode
      ? difficulty === 'easy'
        ? 4
        : difficulty === 'normal'
        ? 9
        : difficulty === 'impossible'
        ? 15
        : 12
      : difficulty === 'impossible'
      ? race === 'insects'
        ? 36
        : 32
      : difficulty === 'hard'
      ? race === 'insects'
        ? 24
        : 19
      : difficulty === 'normal'
      ? 13
      : 4;
    const perHqHarvesters =
      difficulty === 'impossible' ? (race === 'insects' ? 13 : 12) : difficulty === 'hard' ? 9 : 8;
    const maxDesiredHarvesters = singleBushMode
      ? Math.min(desiredHarvestersTotal, Math.max(1, hqs.length) * HQ_MAX_WORKERS)
      : Math.min(desiredHarvestersTotal, completedHqs * perHqHarvesters + 2, Math.max(1, hqs.length) * HQ_MAX_WORKERS);
    const queuedHarvesters = myBuildings.reduce(
      (sum, b) => sum + b.queue.filter((q) => q.kind === 'unit' && q.defId === meta.workerId).length,
      0
    );
    const queuedBeavers = myBuildings.reduce(
      (sum, b) => sum + b.queue.filter((q) => q.kind === 'unit' && q.defId === 'm_beaver').length,
      0
    );

    const idleHqs = hqs.filter((h) => h.queue.length < (difficulty === 'impossible' ? 3 : 2));
    for (const hq of idleHqs) {
      if (race === 'mammals') {
        const beaverCount = myUnits.filter((u) => u.defId === 'm_beaver').length + queuedBeavers;
        const desiredBeavers =
          difficulty === 'impossible' ? (hqs.length >= 2 ? 3 : harvesters.length >= 7 ? 2 : 1) : 1;
        if (beaverCount === 0 || (beaverCount < desiredBeavers && harvesters.length >= 7)) {
          if (cb.tryQueueUnit(owner, hq, 'm_beaver')) break;
        }
      }
      if (harvesters.length + queuedHarvesters < maxDesiredHarvesters) {
        if (cb.tryQueueUnit(owner, hq, meta.workerId)) {
          if (difficulty === 'easy') break;
        }
      }
    }
    if (
      race === 'insects' &&
      (difficulty === 'hard' || difficulty === 'impossible') &&
      harvesters.length + queuedHarvesters < maxDesiredHarvesters &&
      aiPlayer.minerals >= (harvesters.length < 12 ? 50 : 90)
    ) {
      const larvaTrainers = myBuildings.filter((b) => b.defId === 'i_supply' && b.isComplete && b.queue.length < 2);
      let extraWorkersQueued = 0;
      for (const larvaTrainer of larvaTrainers) {
        if (harvesters.length + queuedHarvesters + extraWorkersQueued >= maxDesiredHarvesters) break;
        if (cb.tryQueueUnit(owner, larvaTrainer, meta.workerId)) {
          extraWorkersQueued++;
          if (difficulty !== 'impossible') break;
        }
      }
    }

    const nearBaseThreat =
      attackedWorkerThreat?.enemy ??
      enemyUnits.find((eu) =>
        myBuildings.some(
          (b) => Math.hypot(eu.x - b.x, eu.y - b.y) < (difficulty === 'easy' ? 230 : difficulty === 'normal' ? 320 : 410)
        )
      );

    // Strict completed-building & planned-building helpers (same rules as human player)
    const countOf = (id: string) =>
      myBuildings.filter((b) => b.defId === id).length +
      myUnits.filter((u) => u.pendingBuildSite?.defId === id).length +
      myUnits.reduce((sum, u) => sum + u.buildQueue.filter((q) => q.defId === id).length, 0);
    const doneOf = (id: string) => myBuildings.some((b) => b.defId === id && b.isComplete);
    const inProgressOf = (id: string) =>
      myBuildings.some((b) => b.defId === id && !b.isComplete) ||
      myUnits.some((u) => u.pendingBuildSite?.defId === id || u.buildQueue.some((q) => q.defId === id));
    const canBuildReq = (id: string) => {
      const req = BUILDING_DEFS[id]?.requires;
      return !req || doneOf(req);
    };

    const t1Id = race === 'mammals' ? 'm_barracks' : race === 'reptiles' ? 'r_sanctum' : 'i_warren';
    const t1bId = race === 'mammals' ? 'm_mole_hollow' : race === 'reptiles' ? 'r_grove' : 'i_pond';
    const specId = race === 'mammals' ? 'm_hazard_den' : race === 'reptiles' ? 'r_dracotree' : 'i_citadel';
    const t2Id = race === 'mammals' ? 'm_foundry' : race === 'reptiles' ? 'r_shrine' : 'i_citadel';
    const t3Id = race === 'mammals' ? 'm_elephant_grounds' : race === 'reptiles' ? 'r_citadel' : 'i_spire';
    const monId = race === 'mammals' ? 'm_iceberg' : race === 'reptiles' ? 'r_excavation' : 'i_amber';

    const targetHqCount = singleBushMode
      ? 1
      : difficulty === 'impossible'
      ? now >= 220 && combatUnits.length >= 12
        ? 4
        : now >= 125 && combatUnits.length >= 7
        ? 3
        : 2
      : difficulty === 'hard'
      ? now >= 310 && combatUnits.length >= 10
        ? 3
        : 2
      : difficulty === 'normal'
      ? 2
      : 1;
    const plannedHqs = countOf(meta.hqId);
    const hqSaturation = hqs.length > 0 && harvesters.length >= hqs.length * (HQ_MAX_WORKERS - 5);
    const berriesLowNearAllHqs =
      !singleBushMode &&
      (hqs.length === 0 ||
        hqs.every((h) => resources.filter((r) => r.amount > 0 && Math.hypot(r.x - h.x, r.y - h.y) <= 380).length <= 2));
    const hqCost = BUILDING_DEFS[meta.hqId]?.mineralCost ?? 400;
    const minArmyForExpand =
      plannedHqs === 0
        ? 0
        : difficulty === 'impossible'
        ? plannedHqs === 1
          ? 2
          : plannedHqs === 2
          ? 7
          : 12
        : plannedHqs === 1
        ? race === 'insects'
          ? 5
          : 4
        : 10;
    const expandTrigger =
      !singleBushMode &&
      (!nearBaseThreat || plannedHqs === 0) &&
      plannedHqs < targetHqCount &&
      (plannedHqs === 0 || doneOf(t1Id)) &&
      combatUnits.length >= minArmyForExpand &&
      (plannedHqs === 0 ||
        hqSaturation ||
        berriesLowNearAllHqs ||
        (difficulty === 'impossible' &&
          now >= (plannedHqs === 1 ? 46 : plannedHqs === 2 ? 125 : 220)) ||
        (difficulty === 'hard' && now >= (plannedHqs === 1 ? 110 : 310)) ||
        (difficulty === 'normal' && now >= 145));

    if (expandTrigger && aiPlayer.minerals >= hqCost) {
      const hqAnchors = hqs.length > 0 ? hqs : [mainHq];
      const expanded = this.tryExpandHqNearBerries(owner, meta.hqId, hqAnchors, myBuildings, resources, enemyBuildings, cb);
      if (!expanded && plannedHqs === 0) {
        this.tryBuildNear(owner, meta.hqId, mainHq, myBuildings, myUnits, resources, cb, 0, 0, 14);
      }
    }

    // =========================================================================
    // 5. SUPPLY BUILDINGS
    // =========================================================================
    const supplyBuffer = difficulty === 'impossible' ? 8 : difficulty === 'hard' ? 4 : 3;
    const supplyCapCeiling = difficulty === 'easy' ? 36 : difficulty === 'normal' ? 80 : 150;
    const supplyInProgressCount =
      myBuildings.filter((b) => b.defId === meta.supplyId && !b.isComplete).length +
      myUnits.filter(
        (u) =>
          u.pendingBuildSite?.defId === meta.supplyId || u.buildQueue.some((q) => q.defId === meta.supplyId)
      ).length;
    const maxSupplyInProgress =
      difficulty === 'impossible' && aiPlayer.supplyCap >= 36 && aiPlayer.minerals >= 220 ? 2 : 1;
    const needSupply =
      canBuildReq(meta.supplyId) &&
      ((race === 'insects' && countOf('i_supply') === 0) ||
        (aiPlayer.supplyUsed + supplyBuffer >= aiPlayer.supplyCap &&
          supplyInProgressCount < maxSupplyInProgress &&
          aiPlayer.supplyCap < supplyCapCeiling));

    if (needSupply) {
      const anchor = hqs.length > 0 ? hqs[Math.floor(Math.random() * hqs.length)] : mainHq;
      this.tryBuildNear(owner, meta.supplyId, anchor, myBuildings, myUnits, resources, cb, 0, 0, difficulty === 'easy' ? 14 : 12);
    }

    // =========================================================================
    // 6. PER-RACE & PER-DIFFICULTY TECH TREE, PRODUCTION SCALING & DEFENSES
    // =========================================================================
    this.runBuildOrder(
      difficulty,
      race,
      owner,
      aiPlayer,
      myUnits,
      myBuildings,
      hqs,
      mainHq,
      resources,
      combatUnits.length,
      enemyAnchor,
      expandTrigger,
      nearBaseThreat != null,
      countOf,
      doneOf,
      canBuildReq,
      cb
    );

    // =========================================================================
    // 7. GARRISON SIGHT POSTS (MAMMALS) & EMERGE LINKED TUNNEL (INSECTS)
    // =========================================================================
    if (race === 'insects' && cb.tryEmergeTunnel) {
      const originTunnel = myBuildings.find(
        (b) => b.defId === 'i_tunnel' && b.isComplete && !b.tunnelPairSpawned
      );
      if (originTunnel) {
        const anchorHq = hqs.length > 1 ? hqs[hqs.length - 1] : mainHq;
        let targetTx = anchorHq.tx + 6;
        let targetTy = anchorHq.ty + 6;
        if (hqs.length <= 1 && enemyAnchor) {
          targetTx = Math.round((mainHq.x * 0.45 + enemyAnchor.x * 0.55) / TILE_SIZE);
          targetTy = Math.round((mainHq.y * 0.45 + enemyAnchor.y * 0.55) / TILE_SIZE);
        }
        const defT = BUILDING_DEFS['i_tunnel'];
        const maxTx = mapTiles - (defT?.tileWidth ?? 2) - 2;
        const maxTy = mapTiles - (defT?.tileHeight ?? 2) - 2;
        let emerged = false;
        for (let r = 3; r <= 12 && !emerged; r += 2) {
          for (let attempt = 0; attempt < 12 && !emerged; attempt++) {
            const ang = (attempt / 12) * Math.PI * 2;
            const tx = Math.max(2, Math.min(maxTx, Math.round(targetTx + Math.cos(ang) * r)));
            const ty = Math.max(2, Math.min(maxTy, Math.round(targetTy + Math.sin(ang) * r)));
            if (cb.tryEmergeTunnel(owner, originTunnel.id, tx, ty)) {
              emerged = true;
            }
          }
        }
      }
    }

    if (race === 'mammals') {
      const openPost = myBuildings.find(
        (b) => b.defId === 'm_sightpost' && b.isComplete && b.garrisonUnitId == null
      );
      if (openPost) {
        const garrisonUnit = myUnits
          .filter(
            (u) =>
              (u.defId === 'm_porcupine' || u.defId === 'm_monkey') &&
              u.transportId == null &&
              !this.raidSquadIds.has(u.id) &&
              (u.order === 'idle' || u.order === 'hold')
          )
          .sort((a, b) => {
            const pA = a.defId === 'm_porcupine' ? 0 : 1;
            const pB = b.defId === 'm_porcupine' ? 0 : 1;
            if (pA !== pB) return pA - pB;
            return Math.hypot(a.x - openPost.x, a.y - openPost.y) - Math.hypot(b.x - openPost.x, b.y - openPost.y);
          })[0];
        if (garrisonUnit) {
          cb.boardSightPost(garrisonUnit, openPost);
        }
      }
    }

    // =========================================================================
    // 8. SMART NON-DEADLOCKING MINERAL RESERVES
    // =========================================================================
    let mineralReserve = 0;
    const minArmyBeforeReserves = difficulty === 'impossible' ? 5 : difficulty === 'hard' ? 5 : 4;
    if (needSupply) {
      mineralReserve = BUILDING_DEFS[meta.supplyId]?.mineralCost ?? 100;
    }
    if (difficulty !== 'easy' && !nearBaseThreat && combatUnits.length >= minArmyBeforeReserves) {
      if (expandTrigger && aiPlayer.minerals < hqCost && (plannedHqs === 1 || combatUnits.length >= 10)) {
        // Reserve for HQ expansion without completely stalling core army defense
        mineralReserve = Math.max(mineralReserve, Math.min(hqCost, plannedHqs === 1 ? 300 : 280));
      }
      // Reserve strictly for core tech tiers (T1 -> T2 -> T3) once prerequisites are COMPLETE
      const techCandidates = [t1Id, t2Id, t3Id];
      for (const techId of techCandidates) {
        if (countOf(techId) === 0 && canBuildReq(techId)) {
          const def = BUILDING_DEFS[techId];
          const minUnitsForTech = techId === t3Id ? 10 : techId === t2Id ? 4 : 0;
          if (def && combatUnits.length >= minUnitsForTech) {
            mineralReserve = Math.max(mineralReserve, Math.min(def.mineralCost, techId === t3Id ? 300 : 280));
          }
          break;
        }
      }
      // Monument save only when AI already has a strong army and healthy mineral bank
      const finalUnitId = BUILDING_DEFS[monId]?.spawnsUnitId;
      const hasFinalUnit = Boolean(finalUnitId && myUnits.some((u) => u.defId === finalUnitId));
      if (
        !hasFinalUnit &&
        countOf(monId) === 0 &&
        canBuildReq(monId) &&
        (hqs.length >= 2 || singleBushMode) &&
        combatUnits.length >= (difficulty === 'impossible' ? 14 : 13) &&
        aiPlayer.minerals >= 900
      ) {
        if (now >= this.monumentSaveCooldownAt && this.monumentSaveUntil < now) {
          this.monumentSaveUntil = now + 26;
          this.monumentSaveCooldownAt = this.monumentSaveUntil + 28;
        }
        if (now <= this.monumentSaveUntil) {
          mineralReserve = Math.max(mineralReserve, BUILDING_DEFS[monId]?.mineralCost ?? 1500);
        }
      }
    }

    // =========================================================================
    // 9. UPGRADE RESEARCH & HIGH-TIER-FIRST ARMY PRODUCTION
    // =========================================================================
    this.runProductionAndUpgrades(
      difficulty,
      race,
      owner,
      aiPlayer,
      myUnits,
      myBuildings,
      combatUnits,
      doneOf,
      mineralReserve,
      now,
      nearBaseThreat != null,
      cb
    );

    // =========================================================================
    // 10. BASE & EXPANSION DEFENSE + DEFENDER RECOVERY
    // =========================================================================
    if (nearBaseThreat) {
      if (this.baseThreatSince === 0) this.baseThreatSince = now;
      const rallyDelay = difficulty === 'easy' ? 3.5 : difficulty === 'normal' ? 1.8 : 0;
      if (now - this.baseThreatSince >= rallyDelay) {
        const rallyRadius = difficulty === 'impossible' || difficulty === 'hard' ? 880 : difficulty === 'normal' ? 480 : 340;
        const defenders = combatUnits.filter(
          (u) =>
            !this.raidSquadIds.has(u.id) &&
            !this.waveUnitIds.has(u.id) &&
            (u.order === 'idle' ||
              u.order === 'hold' ||
              u.order === 'attackMove' ||
              Math.hypot(u.x - nearBaseThreat.x, u.y - nearBaseThreat.y) <= rallyRadius)
        );
        if (defenders.length > 0) {
          for (const d of defenders) this.defendingUnitIds.add(d.id);
          this.defenderReleaseAt = now + (difficulty === 'easy' ? 6.0 : 4.5);
          cb.issueAttackMove(defenders, nearBaseThreat.x, nearBaseThreat.y);
        }
      }
    } else if (now >= this.defenderReleaseAt && this.defendingUnitIds.size > 0) {
      this.baseThreatSince = 0;
      const lingering = combatUnits.filter(
        (u) => this.defendingUnitIds.has(u.id) && (u.order === 'idle' || u.order === 'attackMove')
      );
      if (lingering.length > 0) {
        const frontSpot = this.getStagingPoint(mainHq, hqs, enemyAnchor, worldSize);
        const needRegroup = lingering.filter((u) => Math.hypot(u.x - frontSpot.x, u.y - frontSpot.y) > 220);
        if (needRegroup.length > 0) {
          cb.issueAttackMove(needRegroup, frontSpot.x, frontSpot.y);
        }
      }
      this.defendingUnitIds.clear();
    }

    // =========================================================================
    // 11. REALISTIC SCOUTING (Explores map legitimately via Fog of War!)
    // =========================================================================
    const scoutTargets = this.getUnexploredEnemyPoints(mainHq, cb.mapStarts, resources, fog, mapTiles, worldSize);
    if (enemyBuildings.length === 0 && this.scoutCooldown <= 0 && combatUnits.length >= 2 && !nearBaseThreat) {
      const scoutPool = combatUnits.filter(
        (u) =>
          !this.raidSquadIds.has(u.id) &&
          !this.defendingUnitIds.has(u.id) &&
          !this.waveUnitIds.has(u.id) &&
          u.transportId == null &&
          u.order === 'idle'
      );
      const fastScout =
        scoutPool.find((u) => UNIT_DEFS[u.defId]?.isFlyer || UNIT_DEFS[u.defId]?.speed >= 1.9) ?? scoutPool[0];
      const targetPt = scoutTargets[0];
      if (fastScout && targetPt) {
        cb.issueAttackMove([fastScout], targetPt.x, targetPt.y);
        this.scoutCooldown = difficulty === 'impossible' ? 16 : difficulty === 'hard' ? 22 : 30;
      }
    }

    // =========================================================================
    // 12. IMPOSSIBLE HARASSMENT / WORKER RAID SQUADS (Spotted targets only!)
    // =========================================================================
    if (difficulty === 'impossible') {
      this.manageImpossibleSneakyRaids(
        owner,
        race,
        worldSize,
        mainHq,
        myUnits,
        combatUnits,
        enemyUnits,
        enemyBuildings,
        scoutTargets,
        cb
      );
    }

    // =========================================================================
    // 13. MICRO ABILITIES & TACTICAL COMBAT MICRO (FOCUS FIRE + KITING)
    // =========================================================================
    if ((difficulty === 'hard' || difficulty === 'impossible') && this.abilityTimer <= 0) {
      this.abilityTimer = difficulty === 'impossible' ? 1.0 : 2.1;
      this.runCombatAbilities(
        difficulty,
        owner,
        aiPlayer,
        myUnits,
        myBuildings,
        enemyUnits,
        enemyBuildings,
        cb
      );
    }

    if ((difficulty === 'hard' || difficulty === 'impossible') && this.microTimer <= 0 && enemyUnits.length > 0) {
      this.microTimer = difficulty === 'impossible' ? 0.65 : 1.25;
      this.runCombatMicro(difficulty, now, combatUnits, enemyUnits, worldSize, cb);
    }

    // =========================================================================
    // 14. STAGED FORMATIONS, ACTIVE WAVE PURSUIT & TACTICAL REGROUPING
    // =========================================================================
    this.runAttackWaves(
      difficulty,
      race,
      now,
      mainHq,
      hqs,
      enemyAnchor,
      worldSize,
      combatUnits,
      myUnits,
      enemyUnits,
      enemyBuildings,
      scoutTargets,
      nearBaseThreat,
      cb
    );
  }

  private getUnexploredEnemyPoints(
    mainHq: Building,
    mapStarts: Record<PlayerSlot, { tx: number; ty: number }> | undefined,
    resources: ResourceNode[],
    fog: Uint8Array | undefined,
    mapTiles: number,
    worldSize: number
  ): Array<{ x: number; y: number }> {
    const pts: Array<{ x: number; y: number }> = [];
    if (mapStarts) {
      for (const st of Object.values(mapStarts)) {
        const sx = (st.tx + 1.5) * TILE_SIZE;
        const sy = (st.ty + 1.5) * TILE_SIZE;
        if (Math.hypot(sx - mainHq.x, sy - mainHq.y) < 380) continue;
        if (fog) {
          const cx = Math.max(0, Math.min(mapTiles - 1, Math.floor(sx / TILE_SIZE)));
          const cy = Math.max(0, Math.min(mapTiles - 1, Math.floor(sy / TILE_SIZE)));
          if (fog[cy * mapTiles + cx] > 0) continue;
        }
        pts.push({ x: sx, y: sy });
      }
    }
    if (pts.length === 0) {
      for (const r of resources) {
        if (r.amount <= 0) continue;
        if (Math.hypot(r.x - mainHq.x, r.y - mainHq.y) < 420) continue;
        if (fog) {
          const tx = Math.max(0, Math.min(mapTiles - 1, r.tx));
          const ty = Math.max(0, Math.min(mapTiles - 1, r.ty));
          if (fog[ty * mapTiles + tx] > 0) continue;
        }
        pts.push({ x: r.x, y: r.y });
      }
    }
    if (pts.length === 0) {
      pts.push({
        x: mainHq.x < worldSize * 0.5 ? worldSize * 0.82 : worldSize * 0.18,
        y: mainHq.y < worldSize * 0.5 ? worldSize * 0.82 : worldSize * 0.18,
      });
    }
    return pts.sort((a, b) => Math.hypot(a.x - mainHq.x, a.y - mainHq.y) - Math.hypot(b.x - mainHq.x, b.y - mainHq.y));
  }

  private runBuildOrder(
    difficulty: Difficulty,
    race: 'insects' | 'reptiles' | 'mammals',
    owner: PlayerSlot,
    aiPlayer: PlayerState,
    myUnits: Unit[],
    myBuildings: Building[],
    hqs: Building[],
    mainHq: Building,
    resources: ResourceNode[],
    combatCount: number,
    enemyAnchor: { x: number; y: number } | null,
    savingForExpand: boolean,
    underAttack: boolean,
    countOf: (id: string) => number,
    doneOf: (id: string) => boolean,
    canBuildReq: (id: string) => boolean,
    cb: AiEngineCallbacks
  ) {
    const t1Id = race === 'mammals' ? 'm_barracks' : race === 'reptiles' ? 'r_sanctum' : 'i_warren';
    const t1bId = race === 'mammals' ? 'm_mole_hollow' : race === 'reptiles' ? 'r_grove' : 'i_pond';
    const specId = race === 'mammals' ? 'm_hazard_den' : race === 'reptiles' ? 'r_dracotree' : 'i_citadel';
    const t2Id = race === 'mammals' ? 'm_foundry' : race === 'reptiles' ? 'r_shrine' : 'i_citadel';
    const t3Id = race === 'mammals' ? 'm_elephant_grounds' : race === 'reptiles' ? 'r_citadel' : 'i_spire';
    const monId = race === 'mammals' ? 'm_iceberg' : race === 'reptiles' ? 'r_excavation' : 'i_amber';
    const turretId = race === 'mammals' ? 'm_turret' : race === 'reptiles' ? 'r_turret' : 'i_turret';
    const insectTurretCount = countOf('i_turret') + countOf('i_flickweed');
    const getTurretCount = () => (race === 'insects' ? insectTurretCount : countOf(turretId));
    const pickNextTurretId = () =>
      race === 'insects' ? (insectTurretCount % 2 === 0 ? 'i_flickweed' : 'i_turret') : turretId;
    const utilityId = race === 'mammals' ? 'm_sightpost' : race === 'reptiles' ? 'r_heatlamp' : 'i_tunnel';
    const utilityCost = Math.max(180, BUILDING_DEFS[utilityId]?.mineralCost ?? 180);

    const finalUnitId = BUILDING_DEFS[monId]?.spawnsUnitId;
    const hasFinalUnit = Boolean(finalUnitId && myUnits.some((u) => u.defId === finalUnitId));

    const tryBuildChecked = (
      id: string,
      anchor: Building,
      biasDx = 0,
      biasDy = 0,
      maxRadius = 13
    ): boolean => {
      if (!canBuildReq(id)) return false;
      const cost = BUILDING_DEFS[id]?.mineralCost ?? 0;
      if (aiPlayer.minerals < cost) return false;
      return this.tryBuildNear(owner, id, anchor, myBuildings, myUnits, resources, cb, biasDx, biasDy, maxRadius);
    };

    let frontDx = 0;
    let frontDy = 5;
    if (enemyAnchor) {
      const ang = Math.atan2(enemyAnchor.y - mainHq.y, enemyAnchor.x - mainHq.x);
      frontDx = Math.round(Math.cos(ang) * 6);
      frontDy = Math.round(Math.sin(ang) * 6);
    }

    if (difficulty === 'easy') {
      // Easy AI progresses gently so new players have plenty of time to learn and build up
      const now = cb.timeElapsed;
      if (now < 45) return;
      const turretCap = this.easyFlavor === 'ranged_poke' ? 1 : 0;
      const larvasWanted = 1;
      const easyTurretId = race === 'insects' ? 'i_flickweed' : turretId;
      if (countOf(t1Id) === 0) {
        tryBuildChecked(t1Id, mainHq, 0, 0, 14);
      } else if (race === 'insects' && countOf('i_supply') < larvasWanted && doneOf(t1Id) && now >= 95) {
        tryBuildChecked('i_supply', mainHq, 0, 0, 14);
      } else if (this.easyFlavor === 'heavy_brawler' && countOf(t2Id) === 0 && now >= 220 && aiPlayer.minerals >= 360) {
        tryBuildChecked(t2Id, mainHq, 0, 0, 14);
      } else if (this.easyFlavor === 'ranged_poke' && countOf(specId) === 0 && now >= 210 && aiPlayer.minerals >= 340) {
        tryBuildChecked(specId, mainHq, 0, 0, 14);
      } else if (getTurretCount() < turretCap && now >= 150 && combatCount >= 5 && aiPlayer.minerals >= 260) {
        tryBuildChecked(easyTurretId, mainHq, frontDx, frontDy, 13);
      }
      return;
    }

    if (difficulty === 'normal') {
      const desiredProd = 2;
      if (countOf(t1Id) === 0) {
        tryBuildChecked(t1Id, mainHq);
      } else if (race === 'insects' && countOf('i_supply') < desiredProd && doneOf(t1Id)) {
        tryBuildChecked('i_supply', hqs[countOf('i_supply') % hqs.length] ?? mainHq);
      } else if (countOf(t2Id) === 0 && combatCount >= 3) {
        tryBuildChecked(t2Id, mainHq);
      } else if (savingForExpand) {
        return;
      } else if (getTurretCount() < 2 && doneOf(t2Id) && combatCount >= 5) {
        const anchor = hqs[getTurretCount() % hqs.length] ?? mainHq;
        tryBuildChecked(pickNextTurretId(), anchor, frontDx, frontDy);
      } else if (specId !== t2Id && countOf(specId) === 0 && doneOf(t1Id)) {
        tryBuildChecked(specId, mainHq);
      } else if (race === 'mammals' && countOf('m_trebuchet') === 0 && doneOf('m_foundry') && combatCount >= 6) {
        tryBuildChecked('m_trebuchet', mainHq, frontDx, frontDy);
      } else if (countOf(t1bId) === 0 && doneOf(t1Id)) {
        tryBuildChecked(t1bId, mainHq);
      } else if (countOf(t3Id) === 0 && doneOf(t2Id) && combatCount >= 6) {
        tryBuildChecked(t3Id, mainHq);
      } else if (countOf(utilityId) === 0 && doneOf(t2Id) && combatCount >= 6 && aiPlayer.minerals >= utilityCost) {
        tryBuildChecked(utilityId, mainHq, Math.round(frontDx * 0.7), Math.round(frontDy * 0.7));
      } else if (race !== 'insects' && countOf(t1Id) < 2 && doneOf(t2Id) && aiPlayer.minerals >= 260) {
        tryBuildChecked(t1Id, hqs[hqs.length - 1] ?? mainHq);
      } else if (!hasFinalUnit && countOf(monId) === 0 && doneOf(t3Id) && combatCount >= 10) {
        tryBuildChecked(monId, mainHq);
      }
      return;
    }

    // HARD & IMPOSSIBLE: Army-first crisp tech climb -> rapid 2nd HQ & dual production -> T3 & Monument
    const isImp = difficulty === 'impossible';
    const earlyLarvaGoal = doneOf(t2Id) ? (isImp ? 6 : 4) : 2;
    const maxLarvaGoal = isImp
      ? aiPlayer.minerals >= 650
        ? 9
        : aiPlayer.minerals >= 350
        ? 7
        : 5
      : 4;
    const desiredT1 =
      race === 'insects'
        ? 1
        : isImp
        ? aiPlayer.minerals >= 700
          ? 6
          : aiPlayer.minerals >= 420
          ? 5
          : doneOf(t3Id)
          ? 4
          : 3
        : 2;
    const turretCap = doneOf(t3Id) ? Math.min(isImp ? 4 : 3, Math.max(1, hqs.length) + 1) : doneOf(t2Id) ? 1 : 0;
    const desiredUtilities = 1;
    const nextTurret = pickNextTurretId();
    const hqPick = (idx: number) => (hqs.length > 0 ? hqs[idx % hqs.length] : mainHq);

    // 1. Essential Tier 1 barracks/warren/sanctum
    if (countOf(t1Id) === 0) {
      tryBuildChecked(t1Id, mainHq);
      return;
    }

    // Train initial core units before sinking berries into extra buildings
    if (combatCount < (underAttack ? 4 : isImp ? 2 : race === 'insects' ? 4 : 3)) {
      return;
    }

    // 2. Insects get 2nd Larva Nest early, then climb directly into T2 before spamming more nests
    if (race === 'insects' && countOf('i_supply') < earlyLarvaGoal) {
      if (tryBuildChecked('i_supply', hqPick(countOf('i_supply')))) return;
    }

    // 3. Tier 2 unlocked right after T1 completes
    if (countOf(t2Id) === 0) {
      if (tryBuildChecked(t2Id, mainHq)) return;
    }

    // 4. Pause optional side-buildings while saving for expansion HQ
    if (savingForExpand) {
      return;
    }

    // 5. Reptiles & Mammals add a 2nd core production building early so they match Insect unit volume
    if (race !== 'insects' && countOf(t1Id) < 2 && doneOf(t2Id) && combatCount >= (isImp ? 4 : 5)) {
      if (tryBuildChecked(t1Id, hqPick(hqs.length - 1))) return;
    }

    // 6. Specialist / Air / Stealth tech buildings once army & T2 are rolling
    if (specId !== t2Id && countOf(specId) === 0 && combatCount >= (isImp ? 5 : 6)) {
      if (tryBuildChecked(specId, mainHq)) return;
    }
    if (countOf(t1bId) === 0 && combatCount >= (race === 'insects' ? 5 : isImp ? 6 : 8)) {
      if (tryBuildChecked(t1bId, mainHq)) return;
    }

    // 7. Tier 3 unlocked once T2 & solid army are established
    if (countOf(t3Id) === 0 && doneOf(t2Id) && combatCount >= (isImp ? 7 : 9)) {
      if (tryBuildChecked(t3Id, mainHq)) return;
    }

    // 8. Forward defensive turrets & Mammal Trebuchet Towers once T2/T3 core is online
    const effectiveTurretCap = underAttack && doneOf(t1Id) ? Math.max(turretCap, 1) : turretCap;
    if (getTurretCount() < effectiveTurretCap && combatCount >= 6) {
      const targetHq = hqPick(getTurretCount());
      const offAngle = getTurretCount() % 2 === 0 ? 2 : -2;
      if (tryBuildChecked(nextTurret, targetHq, frontDx + offAngle, frontDy - offAngle, 13)) return;
    }
    const trebCap = race === 'mammals' && doneOf('m_foundry') ? (isImp && doneOf(t3Id) ? 2 : 1) : 0;
    if (countOf('m_trebuchet') < trebCap && combatCount >= 7) {
      const targetHq = hqPick(countOf('m_trebuchet'));
      if (tryBuildChecked('m_trebuchet', targetHq, Math.round(frontDx * 0.8), Math.round(frontDy * 0.8), 13)) return;
    }

    // 9. Additional production scaling once 2+ bases / higher tech are active (zero mineral float on Impossible)
    if (race === 'insects' && countOf('i_supply') < maxLarvaGoal && doneOf(t2Id)) {
      if (tryBuildChecked('i_supply', hqPick(countOf('i_supply')))) return;
    } else if (race !== 'insects' && countOf(t1Id) < desiredT1 && doneOf(t2Id) && aiPlayer.minerals >= (isImp ? 240 : 290)) {
      if (tryBuildChecked(t1Id, hqPick(countOf(t1Id)))) return;
    }

    if (isImp && race !== 'insects' && countOf(t2Id) < (aiPlayer.minerals >= 780 ? 3 : 2) && doneOf(t2Id) && aiPlayer.minerals >= 340) {
      if (tryBuildChecked(t2Id, hqPick(countOf(t2Id)))) return;
    }

    if (isImp && race !== 'insects' && countOf(t3Id) < 2 && doneOf(t3Id) && aiPlayer.minerals >= 540) {
      if (tryBuildChecked(t3Id, hqPick(countOf(t3Id)))) return;
    }

    // 10. Faction utility (Heat Lamp / Sight Post / Tunnel Mound) once well ahead
    if (countOf(utilityId) < desiredUtilities && doneOf(t3Id) && combatCount >= 10 && aiPlayer.minerals >= utilityCost + 140) {
      const targetHq = hqPick(countOf(utilityId));
      if (tryBuildChecked(utilityId, targetHq, Math.round(frontDx * 0.7), Math.round(frontDy * 0.7))) return;
    }

    // 11. Monument (Queen Bee / T-Rex / Colossal Mammoth) once army & T3 are established
    if (!hasFinalUnit && countOf(monId) === 0 && doneOf(t3Id) && combatCount >= (isImp ? 12 : 14)) {
      tryBuildChecked(monId, mainHq);
    }
  }

  private runProductionAndUpgrades(
    difficulty: Difficulty,
    race: 'insects' | 'reptiles' | 'mammals',
    owner: PlayerSlot,
    aiPlayer: PlayerState,
    myUnits: Unit[],
    myBuildings: Building[],
    combatUnits: Unit[],
    doneOf: (id: string) => boolean,
    mineralReserve: number,
    now: number,
    underAttack: boolean,
    cb: AiEngineCallbacks
  ) {
    // 1. UPGRADE RESEARCH (Never stalls army if under attack or army is tiny!)
    const researchBuildings = myBuildings.filter(
      (b) => b.isComplete && (BUILDING_DEFS[b.defId]?.upgrades?.length ?? 0) > 0
    );
    const minArmyBeforeUpgrades =
      difficulty === 'impossible' ? 5 : difficulty === 'hard' ? 6 : difficulty === 'normal' ? 8 : 12;
    const upgradeChance =
      difficulty === 'impossible' ? 1.0 : difficulty === 'hard' ? 0.92 : difficulty === 'normal' ? 0.5 : 0.06;
    const researchedCount = Object.values(aiPlayer.upgrades).reduce((a, c) => a + c, 0);

    const priorityOrder = [
      'i_scythes',
      'i_bastion',
      'i_silk',
      'i_quickness',
      'i_venom',
      'i_termite_range',
      'i_metamorphosis',
      'i_wings',
      'i_mass_prod',
      'i_splatter',
      'r_jaws',
      'r_shell',
      'r_coils',
      'r_barbs',
      'r_scales',
      'r_mamba',
      'r_camo',
      'r_glide',
      'r_stronger_skin',
      'm_hide',
      'm_porcupine_quills',
      'm_skunk_slow',
      'm_pack_bond',
      'm_howdah',
      'm_fangs',
      'm_hurl',
      'm_bat_heal',
      'm_periscope',
    ];

    let nextUpgradeReserve = 0;
    if (
      combatUnits.length >= minArmyBeforeUpgrades &&
      !(difficulty === 'easy' && researchedCount >= 1)
    ) {
      const researchingUpgs = new Set<string>();
      for (const b of myBuildings) {
        for (const q of b.upgradeQueue) {
          researchingUpgs.add(q.defId);
        }
      }
      const candidates: Array<{ b: Building; uid: string; prio: number; cost: number }> = [];
      const raceUpgMinArmy = difficulty === 'impossible' ? 10 : 14;
      for (const b of researchBuildings) {
        if (b.upgradeQueue.length > 0) continue;
        const upgs = (BUILDING_DEFS[b.defId].upgrades ?? []).filter(
          (uid) => (aiPlayer.upgrades[uid] ?? 0) < UPGRADE_DEFS[uid].maxLevel && !researchingUpgs.has(uid)
        );
        for (const uid of upgs) {
          // Wait for big lategame race upgrades (850+ berries) until army is strong
          const uCost = UPGRADE_DEFS[uid].mineralCost;
          if (UPGRADE_DEFS[uid].isRaceUpgrade && combatUnits.length < raceUpgMinArmy) continue;
          const pIdx = priorityOrder.indexOf(uid);
          candidates.push({
            b,
            uid,
            prio: pIdx < 0 ? 99 : pIdx,
            cost: uCost,
          });
        }
      }
      if (candidates.length > 0) {
        candidates.sort((a, b) => a.prio - b.prio);
        if (difficulty === 'impossible') {
          const startedBuildingIds = new Set<number>();
          for (const cand of candidates) {
            if (startedBuildingIds.has(cand.b.id) || researchingUpgs.has(cand.uid)) continue;
            const canSpendForUpg = aiPlayer.minerals - cand.cost >= Math.min(mineralReserve, 200);
            if (canSpendForUpg && cb.tryQueueUpgrade(owner, cand.b, cand.uid)) {
              startedBuildingIds.add(cand.b.id);
              researchingUpgs.add(cand.uid);
            } else if (!underAttack && cand.cost <= 550 && combatUnits.length >= 9 && nextUpgradeReserve === 0) {
              nextUpgradeReserve = Math.min(cand.cost, 320);
            }
          }
        } else {
          const top =
            difficulty === 'easy'
              ? candidates[Math.floor(Math.random() * candidates.length)]
              : candidates[0];
          if (Math.random() < upgradeChance) {
            const canSpendForUpg = aiPlayer.minerals - top.cost >= Math.min(mineralReserve, 200);
            if (canSpendForUpg && cb.tryQueueUpgrade(owner, top.b, top.uid)) {
              // Upgrade started
            } else if (difficulty !== 'easy' && !underAttack && top.cost <= 550 && combatUnits.length >= 9) {
              nextUpgradeReserve = Math.max(nextUpgradeReserve, Math.min(top.cost, 320));
            }
          }
        }
      }
    }

    // 2. TIER-ORDERED PRODUCTION (Highest tier buildings spend first!)
    const prodPriority: Record<string, number> = {
      r_citadel: 0,
      r_shrine: 1,
      r_grove: 2,
      r_dracotree: 2,
      r_sanctum: 3,
      m_elephant_grounds: 0,
      m_hazard_den: 1,
      m_foundry: 1,
      m_mole_hollow: 2,
      m_barracks: 3,
      i_supply: 0,
    };

    const prodIds = new Set(Object.keys(prodPriority));
    const prodBuildings = myBuildings
      .filter((b) => b.isComplete && prodIds.has(b.defId))
      .sort((a, b) => (prodPriority[a.defId] ?? 9) - (prodPriority[b.defId] ?? 9));
    const maxQueueLen = difficulty === 'impossible' ? (aiPlayer.minerals >= 400 ? 4 : aiPlayer.minerals >= 220 ? 3 : 2) : 1;

    const unitCounts = new Map<string, number>();
    for (const u of myUnits) {
      unitCounts.set(u.defId, (unitCounts.get(u.defId) ?? 0) + 1);
    }
    for (const b of myBuildings) {
      for (const q of b.queue) {
        if (q.kind === 'unit') {
          unitCounts.set(q.defId, (unitCounts.get(q.defId) ?? 0) + 1);
        }
      }
    }
    const countUnit = (id: string) => unitCounts.get(id) ?? 0;

    // Gentle temporary reserve for T2/T3 units only when army already has a solid backbone
    let highTierUnitReserve = 0;
    if (difficulty !== 'easy' && !underAttack && combatUnits.length >= 9) {
      if (race === 'reptiles') {
        if (doneOf('r_citadel') && countUnit('r_komodo') + countUnit('r_anaconda') < 2) {
          highTierUnitReserve = 240;
        } else if (doneOf('r_shrine') && countUnit('r_tortoise') + countUnit('r_devil') < 2) {
          highTierUnitReserve = 160;
        }
      } else if (race === 'mammals') {
        if (doneOf('m_elephant_grounds') && countUnit('m_elephant') < 1 && combatUnits.length >= 12) {
          highTierUnitReserve = 280;
        } else if (doneOf('m_foundry') && countUnit('m_rhino') < 2) {
          highTierUnitReserve = 180;
        }
      }
    }

    const passes = difficulty === 'impossible' ? maxQueueLen : 1;
    for (let pass = 0; pass < passes; pass++) {
      let queuedAny = false;
      for (const b of prodBuildings) {
        if (b.queue.length >= maxQueueLen) continue;
        const available = (BUILDING_DEFS[b.defId].trains ?? []).filter((uid) => {
          const udef = UNIT_DEFS[uid];
          if (!udef || udef.isWorker) return false;
          if (udef.attackDamage <= 0) {
            if ((difficulty === 'hard' || difficulty === 'impossible') && uid === 'i_caterpillar') {
              return !udef.requiredBuilding || doneOf(udef.requiredBuilding);
            }
            return false;
          }
          return !udef.requiredBuilding || doneOf(udef.requiredBuilding);
        });
        if (available.length === 0) continue;

        const pick = this.chooseUnitToTrain(
          difficulty,
          race,
          b.defId,
          available,
          countUnit,
          aiPlayer.upgrades,
          combatUnits.length,
          now
        );
        if (!pick) continue;

        const pickCost = UNIT_DEFS[pick]?.mineralCost ?? 50;
        const isT1Building = b.defId === 'r_sanctum' || b.defId === 'm_barracks';
        const activeReserve = Math.max(
          mineralReserve,
          nextUpgradeReserve,
          isT1Building ? highTierUnitReserve : 0
        );

        if (activeReserve > 0 && aiPlayer.minerals - pickCost < activeReserve) {
          continue;
        }

        if (difficulty === 'easy' && (now < 65 || now < this.nextEasyProdAt)) continue;

        if (cb.tryQueueUnit(owner, b, pick)) {
          unitCounts.set(pick, (unitCounts.get(pick) ?? 0) + 1);
          queuedAny = true;
          if (difficulty === 'easy') {
            this.nextEasyProdAt = now + 14;
            break;
          }
        }
      }
      if (!queuedAny || difficulty === 'easy') break;
    }
  }

  private chooseUnitToTrain(
    difficulty: Difficulty,
    race: 'insects' | 'reptiles' | 'mammals',
    buildingDefId: string,
    available: string[],
    countUnit: (id: string) => number,
    upgrades: Record<string, number>,
    totalCombat: number,
    now: number
  ): string {
    if (difficulty === 'easy') {
      if (race === 'insects') {
        if (this.easyFlavor === 'swarm_rush') {
          return Math.random() < 0.72 || !available.includes('i_wasp') ? 'i_swarmer' : 'i_wasp';
        }
        if (this.easyFlavor === 'ranged_poke') {
          const pref = available.filter((id) => id === 'i_termite' || id === 'i_wasp' || id === 'i_beetle');
          if (pref.length > 0 && Math.random() < 0.7) return pref[Math.floor(Math.random() * pref.length)];
        }
      }
      return available[Math.floor(Math.random() * available.length)];
    }

    if (race === 'insects') {
      const catCount = countUnit('i_caterpillar') + countUnit('i_butterfly');
      if (
        (difficulty === 'hard' || difficulty === 'impossible') &&
        available.includes('i_caterpillar') &&
        totalCombat >= 7 &&
        catCount < (difficulty === 'impossible' ? 2 : 1)
      ) {
        return 'i_caterpillar';
      }
      if (available.includes('i_scorpion') && countUnit('i_scorpion') < (difficulty === 'impossible' ? 4 : difficulty === 'hard' ? 3 : 2)) {
        return 'i_scorpion';
      }
      if (available.includes('i_tarantula') && countUnit('i_tarantula') < (difficulty === 'impossible' ? 4 : 2)) {
        return 'i_tarantula';
      }
      if (available.includes('i_beetle') && countUnit('i_beetle') < (difficulty === 'impossible' ? 5 : 3)) {
        return 'i_beetle';
      }
      if (available.includes('i_dragonfly') && countUnit('i_dragonfly') < (difficulty === 'impossible' ? 4 : 2)) {
        return 'i_dragonfly';
      }
      if (available.includes('i_mantis') && countUnit('i_mantis') < Math.max(2, Math.floor(totalCombat * 0.28))) {
        return 'i_mantis';
      }

      const roll = Math.random();
      const meleeHigh = ['i_scorpion', 'i_mantis'].filter((id) => available.includes(id));
      const rangedHigh = ['i_tarantula', 'i_beetle', 'i_termite'].filter((id) => available.includes(id));
      const flyers = ['i_dragonfly', 'i_wasp'].filter((id) => available.includes(id));
      if (now < 110 && roll < 0.45) return available.includes('i_swarmer') ? 'i_swarmer' : available[0];
      if (roll < 0.2) return available.includes('i_swarmer') ? 'i_swarmer' : available[0];
      if (roll < 0.56 && meleeHigh.length > 0) return meleeHigh[Math.floor(Math.random() * meleeHigh.length)];
      if (roll < 0.84 && rangedHigh.length > 0) return rangedHigh[Math.floor(Math.random() * rangedHigh.length)];
      if (flyers.length > 0 && (upgrades['i_wings'] || Math.random() < 0.65)) {
        return flyers[Math.floor(Math.random() * flyers.length)];
      }
      return available[Math.floor(Math.random() * available.length)];
    }

    if (race === 'reptiles') {
      if (buildingDefId === 'r_sanctum') {
        return countUnit('r_croc') <= countUnit('r_cobra') * 1.15 ? 'r_croc' : 'r_cobra';
      }
      if (buildingDefId === 'r_shrine') {
        if (available.includes('r_tortoise') && countUnit('r_tortoise') < Math.max(2, Math.floor(totalCombat * 0.25))) {
          return 'r_tortoise';
        }
        return available.includes('r_devil') ? 'r_devil' : 'r_tortoise';
      }
      if (buildingDefId === 'r_citadel') {
        if (available.includes('r_anaconda') && countUnit('r_anaconda') < (difficulty === 'impossible' ? 3 : 2)) {
          return 'r_anaconda';
        }
        return Math.random() < 0.65 && available.includes('r_komodo') ? 'r_komodo' : available[0];
      }
      if (buildingDefId === 'r_grove') {
        const cap = difficulty === 'impossible' ? 3 : difficulty === 'hard' ? 2 : 1;
        return countUnit('r_chameleon') < cap ? 'r_chameleon' : '';
      }
      if (buildingDefId === 'r_dracotree') {
        const cap = difficulty === 'impossible' ? 5 : 2;
        return countUnit('r_draco') < cap ? 'r_draco' : '';
      }
      return available[0];
    }

    // Mammals
    if (buildingDefId === 'm_barracks') {
      return countUnit('m_wolf') <= countUnit('m_monkey') * 1.15 ? 'm_wolf' : 'm_monkey';
    }
    if (buildingDefId === 'm_foundry') {
      if (available.includes('m_bat') && countUnit('m_bat') < Math.max(1, Math.floor(totalCombat / 5))) {
        return 'm_bat';
      }
      return available.includes('m_rhino') ? 'm_rhino' : available[0];
    }
    if (buildingDefId === 'm_hazard_den') {
      if (available.includes('m_skunk') && countUnit('m_skunk') < (difficulty === 'impossible' ? 3 : 2)) return 'm_skunk';
      return available.includes('m_porcupine') ? 'm_porcupine' : available[0];
    }
    if (buildingDefId === 'm_mole_hollow') {
      const cap = difficulty === 'impossible' ? 3 : 1;
      return countUnit('m_mole') < cap ? 'm_mole' : '';
    }
    if (buildingDefId === 'm_elephant_grounds') {
      const cap = difficulty === 'impossible' ? Math.max(4, Math.floor(totalCombat * 0.25)) : 2;
      return countUnit('m_elephant') < cap ? 'm_elephant' : '';
    }
    return available[0];
  }

  private manageImpossibleSneakyRaids(
    owner: PlayerSlot,
    race: 'insects' | 'reptiles' | 'mammals',
    worldSize: number,
    mainHq: Building,
    myUnits: Unit[],
    combatUnits: Unit[],
    enemyUnits: Unit[],
    enemyBuildings: Building[],
    scoutTargets: Array<{ x: number; y: number }>,
    cb: AiEngineCallbacks
  ) {
    const enemyHarvesters = enemyUnits.filter(
      (eu) => UNIT_DEFS[eu.defId]?.isWorker && !UNIT_DEFS[eu.defId]?.cannotGather
    );
    const enemyHqs = enemyBuildings.filter((eb) => BUILDING_DEFS[eb.defId]?.isHq);
    const raidTarget = enemyHarvesters[0] ?? enemyHqs[0] ?? enemyBuildings[0] ?? scoutTargets[0];
    if (!raidTarget) return;

    const sneakyTypes =
      race === 'reptiles'
        ? new Set(['r_chameleon', 'r_draco'])
        : race === 'mammals'
        ? new Set(['m_mole', 'm_wolf'])
        : new Set(['i_dragonfly', 'i_wasp']);

    if (this.raidSquadIds.size === 0 && this.raidCooldown <= 0 && combatUnits.length >= 7) {
      const candidates = myUnits
        .filter(
          (u) =>
            sneakyTypes.has(u.defId) &&
            u.transportId == null &&
            !this.defendingUnitIds.has(u.id) &&
            !this.waveUnitIds.has(u.id) &&
            (u.order === 'idle' || u.order === 'hold')
        )
        .slice(0, 3);
      if (candidates.length >= 2) {
        const anchorEnemy = enemyHqs[0] ?? raidTarget;
        const dx = anchorEnemy.x - mainHq.x;
        const dy = anchorEnemy.y - mainHq.y;
        const len = Math.max(1, Math.hypot(dx, dy));
        const side = Math.random() < 0.5 ? 1 : -1;
        const perpX = (-dy / len) * side;
        const perpY = (dx / len) * side;
        const midX = (mainHq.x + anchorEnemy.x) * 0.5 + perpX * 420;
        const midY = (mainHq.y + anchorEnemy.y) * 0.5 + perpY * 420;
        const flankX = Math.max(TILE_SIZE * 3, Math.min(worldSize - TILE_SIZE * 3, midX));
        const flankY = Math.max(TILE_SIZE * 3, Math.min(worldSize - TILE_SIZE * 3, midY));

        for (const r of candidates) {
          this.raidSquadIds.add(r.id);
          this.raidPhase.set(r.id, 'flank');
          if (r.defId === 'r_chameleon' && r.cloakTimer <= 0 && r.abilityTimer <= 0) {
            cb.triggerAbility(owner, [r.id]);
          } else if (r.defId === 'r_draco' && (r.flightTimer ?? 0) <= 0 && r.abilityTimer <= 0) {
            cb.triggerAbility(owner, [r.id]);
          }
        }
        cb.issueMove(candidates, flankX, flankY);
        this.raidCooldown = 44;
      }
    }

    for (const rId of this.raidSquadIds) {
      const ru = myUnits.find((u) => u.id === rId);
      if (!ru) continue;
      const phase = this.raidPhase.get(rId) ?? 'flank';
      if (phase === 'flank') {
        const nearestDefenderThreat = this.findNearestHostileUnit(ru.x, ru.y, 130, enemyUnits);
        if (ru.order === 'idle' || nearestDefenderThreat) {
          this.raidPhase.set(rId, 'strike');
        }
      }
      if (this.raidPhase.get(rId) === 'strike') {
        if (ru.defId === 'r_draco' && (ru.flightTimer ?? 0) <= 0 && ru.abilityTimer <= 0) {
          cb.triggerAbility(owner, [ru.id]);
        }
        const closestHarvester = [...enemyHarvesters].sort(
          (a, b) => Math.hypot(a.x - ru.x, a.y - ru.y) - Math.hypot(b.x - ru.x, b.y - ru.y)
        )[0];
        if (closestHarvester) {
          if (ru.defId === 'r_chameleon' && ru.cloakTimer > 0 && Math.hypot(closestHarvester.x - ru.x, closestHarvester.y - ru.y) < 90) {
            cb.triggerAbility(owner, [ru.id]);
          }
          if (ru.order !== 'attackTarget' || ru.targetEntityId !== closestHarvester.id) {
            cb.issueAttackTarget([ru], closestHarvester.id);
          }
        } else if (ru.order === 'idle') {
          cb.issueAttackMove([ru], raidTarget.x, raidTarget.y);
        }
      }
    }
  }

  private runCombatAbilities(
    difficulty: Difficulty,
    owner: PlayerSlot,
    aiPlayer: PlayerState,
    myUnits: Unit[],
    myBuildings: Building[],
    enemyUnits: Unit[],
    enemyBuildings: Building[],
    cb: AiEngineCallbacks
  ) {
    const isImp = difficulty === 'impossible';
    const hasMeta = (aiPlayer.upgrades['i_metamorphosis'] ?? 0) > 0;

    for (const u of myUnits) {
      if ((u.disabledTimer ?? 0) > 0 || u.transportId != null) continue;

      if (
        u.defId === 'i_queen' &&
        u.abilityTimer <= 0 &&
        aiPlayer.supplyUsed + UNIT_DEFS['i_wasp'].supplyCost <= aiPlayer.supplyCap
      ) {
        const threat = this.findNearestHostileUnit(u.x, u.y, 320, enemyUnits);
        if (threat || enemyBuildings.some((b) => Math.hypot(b.x - u.x, b.y - u.y) < 320)) {
          cb.triggerAbility(owner, [u.id]);
        }
      }

      if (u.defId === 'r_chameleon' && (u.ability2Timer ?? 0) <= 0) {
        const woundedOrRetreating = u.hp < u.maxHp * 0.48 || this.raidSquadIds.has(u.id);
        const nearbyAllies = myUnits.filter(
          (au) =>
            au.id !== u.id &&
            au.defId !== 'r_chameleon' &&
            au.transportId == null &&
            Math.hypot(au.x - u.x, au.y - u.y) <= 80
        ).length;
        const nearbyEnemy = this.findNearestHostileUnit(u.x, u.y, 200, enemyUnits);
        if (woundedOrRetreating && nearbyEnemy && nearbyAllies >= 1) {
          cb.triggerAbility(owner, [u.id], { abilitySlot: 2 });
        }
      }

      if (u.defId === 'r_trex' && u.abilityTimer <= 0) {
        const rearAng = u.facing + Math.PI;
        const nearbyRear = enemyUnits.filter((eu) => {
          const euDef = UNIT_DEFS[eu.defId];
          if (euDef?.isFlyer || (eu.flightTimer ?? 0) > 0 || (eu.leapTimer ?? 0) > 0) return false;
          const d = Math.hypot(eu.x - u.x, eu.y - u.y) - euDef.size;
          if (d > 140) return false;
          const angTo = Math.atan2(eu.y - u.y, eu.x - u.x);
          const diff = Math.abs(Math.atan2(Math.sin(angTo - rearAng), Math.cos(angTo - rearAng)));
          return diff <= (78 * Math.PI) / 180;
        });
        if (nearbyRear.length >= (isImp ? 1 : 2)) {
          cb.triggerAbility(owner, [u.id]);
        }
      }

      if (u.defId === 'm_mammoth' && u.abilityTimer <= 0) {
        const nearbyEnemies = enemyUnits.filter((eu) => Math.hypot(eu.x - u.x, eu.y - u.y) <= 210).length;
        const nearbyAllies = myUnits.filter((au) => au.id !== u.id && Math.hypot(au.x - u.x, au.y - u.y) <= 190).length;
        if (nearbyEnemies >= 2 && nearbyAllies >= 2) {
          cb.triggerAbility(owner, [u.id]);
        }
      }

      if (u.defId === 'm_skunk' && u.abilityTimer <= 0) {
        const target = enemyUnits
          .filter((eu) => Math.hypot(eu.x - u.x, eu.y - u.y) <= 195 && (eu.disabledTimer ?? 0) <= 0)
          .sort((a, b) => {
            const cA = enemyUnits.filter((x) => Math.hypot(x.x - a.x, x.y - a.y) <= 65).length;
            const cB = enemyUnits.filter((x) => Math.hypot(x.x - b.x, x.y - b.y) <= 65).length;
            return cB - cA;
          })[0];
        if (target) {
          const clusterSize = enemyUnits.filter((x) => Math.hypot(x.x - target.x, x.y - target.y) <= 65).length;
          if (clusterSize >= (isImp ? 2 : 3)) {
            cb.triggerAbility(owner, [u.id], { targetX: target.x, targetY: target.y });
          }
        }
      }

      if (u.defId === 'm_porcupine' && u.abilityTimer <= 0 && (u.spikes ?? 0) >= 6) {
        const closeCount = enemyUnits.filter((eu) => Math.hypot(eu.x - u.x, eu.y - u.y) <= 165).length;
        if (closeCount >= (isImp ? 2 : 3)) {
          cb.triggerAbility(owner, [u.id]);
        }
      }

      if (u.defId === 'm_mole') {
        if (!u.isBurrowed && u.abilityTimer <= 0 && u.hp < u.maxHp * 0.32 && this.findNearestHostileUnit(u.x, u.y, 180, enemyUnits)) {
          cb.triggerAbility(owner, [u.id]);
        } else if (u.isBurrowed && u.hp > u.maxHp * 0.7 && !this.findNearestHostileUnit(u.x, u.y, 160, enemyUnits)) {
          cb.triggerAbility(owner, [u.id]);
        }
      }

      if (u.defId === 'r_tortoise' && difficulty !== 'easy') {
        const sState = u.siegeState ?? 'none';
        const nearbyThreats = enemyUnits.filter((eu) => Math.hypot(eu.x - u.x, eu.y - u.y) <= 215).length;
        if (sState === 'none' && nearbyThreats >= 2 && u.shield <= u.maxShield * 0.35 && u.hp < u.maxHp * 0.92) {
          cb.triggerAbility(owner, [u.id]);
        } else if (sState === 'sieged' && enemyUnits.every((eu) => Math.hypot(eu.x - u.x, eu.y - u.y) > 260)) {
          cb.triggerAbility(owner, [u.id]);
        }
      }

      if (u.defId === 'r_anaconda' && u.abilityTimer <= 0) {
        const prey = enemyUnits
          .filter((eu) => {
            const d = Math.hypot(eu.x - u.x, eu.y - u.y);
            return d >= 75 && d <= 220 && (UNIT_DEFS[eu.defId]?.isRanged || UNIT_DEFS[eu.defId]?.isHealer);
          })
          .sort((a, b) => a.hp - b.hp)[0];
        if (prey) {
          cb.triggerAbility(owner, [u.id], { targetId: prey.id });
        }
      }

      if (u.defId === 'i_tarantula' && u.abilityTimer <= 0) {
        const fastPrey = enemyUnits.find(
          (eu) => Math.hypot(eu.x - u.x, eu.y - u.y) <= 225 && !UNIT_DEFS[eu.defId]?.isFlyer
        );
        if (fastPrey) {
          cb.triggerAbility(owner, [u.id], { targetX: fastPrey.x, targetY: fastPrey.y });
        }
      }

      if (u.defId === 'i_caterpillar' && !(u.cocoonTimer && u.cocoonTimer > 0)) {
        if (hasMeta && aiPlayer.minerals >= 220 && myUnits.filter((x) => x.defId === 'i_butterfly').length < 2) {
          cb.triggerAbility(owner, [u.id], { abilitySlot: 'morph' });
          continue;
        }
        if ((u.ability2Timer ?? 0) <= 0 && (u.order === 'idle' || u.order === 'attackMove')) {
          const rangedAlly = myUnits.find(
            (au) =>
              UNIT_DEFS[au.defId]?.isRanged &&
              !UNIT_DEFS[au.defId]?.isFlyer &&
              this.findNearestHostileUnit(au.x, au.y, 260, enemyUnits.filter((eu) => UNIT_DEFS[eu.defId]?.isRanged))
          );
          if (rangedAlly) {
            cb.triggerAbility(owner, [u.id], {
              abilitySlot: 2,
              targetX: rangedAlly.x,
              targetY: rangedAlly.y,
            });
            continue;
          }
        }
        if (isImp && u.abilityTimer <= 0 && u.order === 'idle') {
          const shieldTarget = myBuildings.find(
            (b) =>
              b.isComplete &&
              !b.silkShielded &&
              !BUILDING_DEFS[b.defId]?.isSilkTent &&
              (BUILDING_DEFS[b.defId]?.isHq ||
                b.defId === 'i_turret' ||
                b.defId === 'i_flickweed' ||
                b.defId === 'i_amber') &&
              Math.hypot(b.x - u.x, b.y - u.y) < 360
          );
          if (shieldTarget) {
            cb.triggerAbility(owner, [u.id], { abilitySlot: 1, targetId: shieldTarget.id });
          }
        }
      }

      if (u.defId === 'i_butterfly') {
        if (u.order === 'butterflyDaze' || u.order === 'powderNectar') continue;
        if ((u.ability2Timer ?? 0) <= 0) {
          const dazeTarget = enemyUnits
            .filter(
              (eu) =>
                eu.defId !== 'r_trex' &&
                eu.defId !== 'm_mammoth' &&
                eu.defId !== 'i_queen' &&
                !UNIT_DEFS[eu.defId]?.isWorker &&
                Math.hypot(eu.x - u.x, eu.y - u.y) - UNIT_DEFS[eu.defId].size <= 220
            )
            .sort((a, b) => b.maxHp - a.maxHp)[0];
          if (dazeTarget) {
            cb.triggerAbility(owner, [u.id], { abilitySlot: 2, targetId: dazeTarget.id });
            continue;
          }
        }
        if (u.abilityTimer <= 0) {
          const clusterAlly = myUnits.find(
            (au) =>
              au.id !== u.id &&
              au.defId !== 'i_butterfly' &&
              !au.nectarBuffed &&
              Math.hypot(au.x - u.x, au.y - u.y) <= 230 &&
              myUnits.filter((x) => !x.nectarBuffed && Math.hypot(x.x - au.x, x.y - au.y) <= 95).length >= 3
          );
          if (clusterAlly) {
            cb.triggerAbility(owner, [u.id], { abilitySlot: 1, targetX: clusterAlly.x, targetY: clusterAlly.y });
          }
        }
      }
    }
  }

  private runCombatMicro(
    difficulty: Difficulty,
    now: number,
    combatUnits: Unit[],
    enemyUnits: Unit[],
    worldSize: number,
    cb: AiEngineCallbacks
  ) {
    const isImp = difficulty === 'impossible';
    for (const u of combatUnits) {
      if ((u.disabledTimer ?? 0) > 0 || u.transportId != null) continue;
      if (u.defId === 'r_tortoise' && u.siegeState && u.siegeState !== 'none') continue;
      if (u.defId === 'i_butterfly' && (u.order === 'butterflyDaze' || u.order === 'powderNectar')) continue;
      const def = UNIT_DEFS[u.defId];
      if (!def || def.attackDamage <= 0 || def.isHealer) continue;

      const canHitAir = Boolean(def.isRanged || def.isFlyer || def.targetsAir);
      const effRange = def.attackRange + 55;

      // 1. Ranged Kiting on Impossible: backstep when enemy melee dives while shot is on cooldown
      if (isImp && def.isRanged && !def.isFlyer && u.attackTimer > 0.28 && now >= (this.kitingUntil.get(u.id) ?? 0)) {
        const meleeChaser = enemyUnits
          .filter(
            (eu) =>
              !UNIT_DEFS[eu.defId]?.isRanged &&
              !UNIT_DEFS[eu.defId]?.isFlyer &&
              Math.hypot(eu.x - u.x, eu.y - u.y) <= 68
          )
          .sort((a, b) => Math.hypot(a.x - u.x, a.y - u.y) - Math.hypot(b.x - u.x, b.y - u.y))[0];
        if (meleeChaser) {
          const dx = u.x - meleeChaser.x;
          const dy = u.y - meleeChaser.y;
          const len = Math.max(1, Math.hypot(dx, dy));
          const kx = Math.max(TILE_SIZE * 2, Math.min(worldSize - TILE_SIZE * 2, u.x + (dx / len) * 86));
          const ky = Math.max(TILE_SIZE * 2, Math.min(worldSize - TILE_SIZE * 2, u.y + (dy / len) * 86));
          cb.issueMove([u], kx, ky);
          this.kitingUntil.set(u.id, now + 0.9);
          continue;
        }
      }

      if (u.order === 'move' && now < (this.kitingUntil.get(u.id) ?? 0)) continue;

      // 2. Smart Focus Fire: pick off wounded enemies, healers, flyers, or high-DPS ranged
      if (u.order === 'attackMove' || u.order === 'idle') {
        let bestTarget: Unit | null = null;
        let bestScore = -Infinity;
        for (const eu of enemyUnits) {
          const euDef = UNIT_DEFS[eu.defId];
          const isAir = Boolean(euDef?.isFlyer || (eu.flightTimer ?? 0) > 0);
          if (isAir && !canHitAir) continue;
          const d = Math.hypot(eu.x - u.x, eu.y - u.y) - (euDef?.size ?? 12);
          if (d > effRange) continue;
          let score = 200 - d;
          if (eu.hp <= def.attackDamage * 2.5) score += 160;
          if (euDef?.isHealer) score += 110;
          if (isAir) score += 90;
          if (euDef?.isRanged && !euDef?.isWorker) score += 65;
          if (euDef?.isWorker) score -= 40;
          if (score > bestScore) {
            bestScore = score;
            bestTarget = eu;
          }
        }
        if (bestTarget && u.targetEntityId !== bestTarget.id) {
          cb.issueAttackTarget([u], bestTarget.id);
        }
      }
    }
  }

  private runAttackWaves(
    difficulty: Difficulty,
    race: 'insects' | 'reptiles' | 'mammals',
    now: number,
    mainHq: Building,
    hqs: Building[],
    enemyAnchor: { x: number; y: number } | null,
    worldSize: number,
    combatUnits: Unit[],
    myUnits: Unit[],
    enemyUnits: Unit[],
    enemyBuildings: Building[],
    scoutTargets: Array<{ x: number; y: number }>,
    nearBaseThreat: Unit | undefined,
    cb: AiEngineCallbacks
  ) {
    const avoidSupplyLines = difficulty === 'easy' || difficulty === 'normal';
    const isSupplyLineBuilding = (b: Building) => {
      const bdef = BUILDING_DEFS[b.defId];
      if (!bdef) return false;
      if (bdef.isSupply && b.defId !== 'i_supply') return true;
      return false;
    };
    const hqsAndProd = enemyBuildings.filter(
      (b) =>
        !BUILDING_DEFS[b.defId]?.isWall &&
        !BUILDING_DEFS[b.defId]?.isGate &&
        (!avoidSupplyLines || !isSupplyLineBuilding(b)) &&
        (BUILDING_DEFS[b.defId]?.isHq || (BUILDING_DEFS[b.defId]?.trains?.length ?? 0) > 0)
    );
    const nonWalls = enemyBuildings.filter(
      (b) => !BUILDING_DEFS[b.defId]?.isWall && (!avoidSupplyLines || !isSupplyLineBuilding(b))
    );
    const pool =
      (difficulty === 'hard' || difficulty === 'impossible') && hqsAndProd.length > 0
        ? hqsAndProd
        : avoidSupplyLines && hqsAndProd.length > 0
        ? hqsAndProd
        : nonWalls.length > 0
        ? nonWalls
        : enemyBuildings.filter((b) => !avoidSupplyLines || !isSupplyLineBuilding(b));
    const sortedTargets = [...pool].sort(
      (a, b) => Math.hypot(a.x - mainHq.x, a.y - mainHq.y) - Math.hypot(b.x - mainHq.x, b.y - mainHq.y)
    );
    const enemyTargetUnits = avoidSupplyLines
      ? enemyUnits.filter((eu) => !UNIT_DEFS[eu.defId]?.isWorker)
      : enemyUnits;
    const waveTarget = sortedTargets[0] ?? enemyTargetUnits[0] ?? scoutTargets[0];

    // Keep Easy & Normal AI off enemy supply lines: peel units off workers onto real combat/building targets
    if (avoidSupplyLines && enemyTargetUnits.length + sortedTargets.length > 0) {
      const enemyWorkerIds = new Set(
        enemyUnits.filter((eu) => UNIT_DEFS[eu.defId]?.isWorker).map((eu) => eu.id)
      );
      if (enemyWorkerIds.size > 0) {
        for (const u of combatUnits) {
          if (u.targetEntityId != null && enemyWorkerIds.has(u.targetEntityId)) {
            const altUnit = [...enemyTargetUnits].sort(
              (a, b) => Math.hypot(a.x - u.x, a.y - u.y) - Math.hypot(b.x - u.x, b.y - u.y)
            )[0];
            if (altUnit && Math.hypot(altUnit.x - u.x, altUnit.y - u.y) <= 280) {
              cb.issueAttackTarget([u], altUnit.id);
            } else if (waveTarget) {
              cb.issueAttackMove([u], waveTarget.x, waveTarget.y);
            }
          }
        }
      }
    }

    // Keep existing active wave pushing & tactically regrouping if outnumbered
    if (this.waveUnitIds.size > 0 && (difficulty === 'hard' || difficulty === 'impossible')) {
      const activeWave = combatUnits.filter((u) => this.waveUnitIds.has(u.id));
      const frontSpot = this.getStagingPoint(mainHq, hqs, enemyAnchor, worldSize);
      if (activeWave.length > 0) {
        const avgX = activeWave.reduce((s, u) => s + u.x, 0) / activeWave.length;
        const avgY = activeWave.reduce((s, u) => s + u.y, 0) / activeWave.length;
        const baseRefs = hqs.length > 0 ? hqs : [mainHq];
        const distHome = Math.min(...baseRefs.map((h) => Math.hypot(h.x - avgX, h.y - avgY)));
        const localEnemies = enemyUnits.filter((eu) => Math.hypot(eu.x - avgX, eu.y - avgY) <= 310);
        const allyHp = activeWave.reduce((s, u) => s + u.hp + u.shield, 0);
        const enemyHp = localEnemies.reduce((s, u) => s + u.hp + u.shield, 0);

        if (difficulty === 'impossible' && distHome > 420 && enemyHp > allyHp * 1.75 && now >= this.waveRetreatUntil) {
          this.waveRetreatUntil = now + 8;
          cb.issueMove(activeWave, frontSpot.x, frontSpot.y);
          for (const u of activeWave) this.waveUnitIds.delete(u.id);
          return;
        }

        const idleWave = activeWave.filter((u) => u.order === 'idle');
        if (idleWave.length > 0 && waveTarget) {
          cb.issueAttackMove(idleWave, waveTarget.x, waveTarget.y);
        }
      }
    }

    // Minimum time before first attack wave so new players aren't rushed early
    if (difficulty === 'easy' && now < 210) return;
    if (difficulty === 'normal' && now < 95) return;

    if (nearBaseThreat && difficulty !== 'easy') return;

    // Smart wave sizing: cohesive early punch on Impossible (11 Insects / 8 Reptiles&Mammals), scaling into massive 20-30 charges
    const baseThreshold =
      race === 'insects'
        ? difficulty === 'easy'
          ? 5
          : difficulty === 'normal'
          ? 8
          : difficulty === 'hard'
          ? 11
          : this.waveCount === 0
          ? 11
          : 16
        : difficulty === 'easy'
        ? 4
        : difficulty === 'normal'
        ? 6
        : difficulty === 'hard'
        ? 8
        : this.waveCount === 0
        ? 8
        : 12;

    const scaleBonus =
      difficulty === 'easy'
        ? Math.min(2, this.waveCount)
        : difficulty === 'normal'
        ? Math.min(5, this.waveCount * 2)
        : difficulty === 'hard'
        ? Math.min(10, this.waveCount * 3)
        : race === 'insects'
        ? Math.min(14, this.waveCount * 4)
        : Math.min(12, this.waveCount * 3);
    const waveSizeThreshold = Math.max(
      2,
      Math.round((baseThreshold + scaleBonus) * (difficulty === 'easy' ? this.easyAggressionScale : 1))
    );

    const readyArmy = combatUnits.filter(
      (u) =>
        !this.raidSquadIds.has(u.id) &&
        !this.defendingUnitIds.has(u.id) &&
        !this.waveUnitIds.has(u.id) &&
        u.transportId == null &&
        !(u.cocoonTimer && u.cocoonTimer > 0) &&
        !(u.defId === 'r_tortoise' && u.siegeState && u.siegeState !== 'none') &&
        (u.order === 'idle' || u.order === 'hold' || u.order === 'attackMove')
    );

    // Send ready reinforcements forward to join an already-pushing Impossible wave
    if (difficulty === 'impossible' && this.waveUnitIds.size >= 5 && readyArmy.length >= 6 && waveTarget) {
      for (const u of readyArmy) {
        this.waveUnitIds.add(u.id);
      }
      cb.issueAttackMove(readyArmy, waveTarget.x, waveTarget.y);
      return;
    }

    const frontSpot = this.getStagingPoint(mainHq, hqs, enemyAnchor, worldSize);
    if (readyArmy.length < waveSizeThreshold) {
      if (difficulty === 'hard' || difficulty === 'impossible') {
        const toStage = readyArmy.filter(
          (u) => u.order === 'idle' && Math.hypot(u.x - frontSpot.x, u.y - frontSpot.y) > 220
        );
        if (toStage.length > 0) {
          cb.issueAttackMove(toStage, frontSpot.x, frontSpot.y);
        }
      }
      return;
    }

    if (this.waveCooldown <= 0 && waveTarget) {
      const support =
        difficulty === 'hard' || difficulty === 'impossible'
          ? myUnits.filter(
              (u) =>
                (u.defId === 'i_butterfly' || u.defId === 'i_caterpillar') &&
                !(u.cocoonTimer && u.cocoonTimer > 0) &&
                !this.waveUnitIds.has(u.id) &&
                (u.order === 'idle' || u.order === 'hold')
            )
          : [];
      const pushGroup = [...readyArmy, ...support];

      for (const u of pushGroup) {
        this.waveUnitIds.add(u.id);
      }
      cb.issueAttackMove(pushGroup, waveTarget.x, waveTarget.y);
      this.waveCount++;
      this.waveCooldown =
        difficulty === 'impossible'
          ? 14
          : difficulty === 'hard'
          ? 22
          : difficulty === 'normal'
          ? 48
          : 85;
    }
  }

  private getStagingPoint(
    mainHq: Building,
    hqs: Building[],
    enemyAnchor: { x: number; y: number } | null,
    worldSize: number
  ): { x: number; y: number } {
    const anchor = hqs[hqs.length - 1] ?? mainHq;
    if (!enemyAnchor) return { x: anchor.x, y: anchor.y + 96 };
    const ang = Math.atan2(enemyAnchor.y - anchor.y, enemyAnchor.x - anchor.x);
    return {
      x: Math.max(TILE_SIZE * 3, Math.min(worldSize - TILE_SIZE * 3, anchor.x + Math.cos(ang) * 165)),
      y: Math.max(TILE_SIZE * 3, Math.min(worldSize - TILE_SIZE * 3, anchor.y + Math.sin(ang) * 165)),
    };
  }

  private findNearestHostileUnit(x: number, y: number, maxRange: number, enemyUnits: Unit[]): Unit | null {
    let best: Unit | null = null;
    let bestD = maxRange;
    for (const eu of enemyUnits) {
      const d = Math.hypot(eu.x - x, eu.y - y);
      if (d <= bestD) {
        bestD = d;
        best = eu;
      }
    }
    return best;
  }

  private findNearestHostileAnchor(
    mainHq: Building,
    enemyBuildings: Building[],
    enemyUnits: Unit[]
  ): { x: number; y: number } | null {
    const sorted = [...enemyBuildings].sort(
      (a, b) => Math.hypot(a.x - mainHq.x, a.y - mainHq.y) - Math.hypot(b.x - mainHq.x, b.y - mainHq.y)
    );
    if (sorted[0]) return { x: sorted[0].x, y: sorted[0].y };
    const u = enemyUnits[0];
    return u ? { x: u.x, y: u.y } : null;
  }

  private findNearestOpenBerry(
    x: number,
    y: number,
    resources: ResourceNode[],
    countBushWorkers: (resId: number) => number
  ): ResourceNode | null {
    let best: ResourceNode | null = null;
    let bestScore = Infinity;
    for (const r of resources) {
      if (r.amount <= 0) continue;
      const maxW = r.maxWorkers ?? BERRY_MAX_WORKERS;
      const cnt = countBushWorkers(r.id);
      if (cnt >= maxW) continue;
      const loadPenalty = (cnt / Math.max(2, maxW)) * 144;
      const score = Math.hypot(r.x - x, r.y - y) + loadPenalty;
      if (score < bestScore) {
        bestScore = score;
        best = r;
      }
    }
    return best;
  }

  private hasPlacementClearance(
    defId: string,
    tx: number,
    ty: number,
    myBuildings: Building[],
    myUnits: Unit[],
    resources: ResourceNode[],
    isHq: boolean
  ): boolean {
    const def = BUILDING_DEFS[defId];
    const w = def?.tileWidth ?? 2;
    const h = def?.tileHeight ?? 2;
    const bx1 = tx;
    const by1 = ty;
    const bx2 = tx + w - 1;
    const by2 = ty + h - 1;

    // Check clearance against existing friendly buildings and queued build sites so workers never get walled in
    const checkBox = (ox: number, oy: number, ow: number, oh: number, otherIsHq: boolean) => {
      const gap = isHq || otherIsHq ? 2 : 1;
      const ax1 = ox - gap;
      const ay1 = oy - gap;
      const ax2 = ox + ow - 1 + gap;
      const ay2 = oy + oh - 1 + gap;
      if (bx1 <= ax2 && bx2 >= ax1 && by1 <= ay2 && by2 >= ay1) {
        return false;
      }
      return true;
    };

    for (const b of myBuildings) {
      const od = BUILDING_DEFS[b.defId];
      if (!checkBox(b.tx, b.ty, od?.tileWidth ?? 2, od?.tileHeight ?? 2, Boolean(od?.isHq))) {
        return false;
      }
    }
    for (const u of myUnits) {
      if (u.pendingBuildSite) {
        const od = BUILDING_DEFS[u.pendingBuildSite.defId];
        if (
          !checkBox(
            u.pendingBuildSite.tx,
            u.pendingBuildSite.ty,
            od?.tileWidth ?? 2,
            od?.tileHeight ?? 2,
            Boolean(od?.isHq)
          )
        ) {
          return false;
        }
      }
    }

    // Keep berry bushes & worker harvest corridors clear
    const cx = tx + w * 0.5;
    const cy = ty + h * 0.5;
    const minBushDist = isHq ? 4.2 : 2.8;
    for (const r of resources) {
      if (r.amount <= 0) continue;
      if (Math.hypot(cx - (r.tx + 0.5), cy - (r.ty + 0.5)) < minBushDist) {
        return false;
      }
    }

    return true;
  }

  private tryExpandHqNearBerries(
    owner: PlayerSlot,
    hqDefId: string,
    existingHqs: Building[],
    myBuildings: Building[],
    resources: ResourceNode[],
    enemyBuildings: Building[],
    cb: AiEngineCallbacks
  ): boolean {
    const mainHq = existingHqs[0];
    if (!mainHq) return false;
    const hqDef = BUILDING_DEFS[hqDefId];
    const w = hqDef?.tileWidth ?? 3;
    const h = hqDef?.tileHeight ?? 3;

    const scoreCandidates = (minClusterSize: number) => {
      const list: Array<{ r: ResourceNode; score: number }> = [];
      for (const r of resources) {
        if (r.amount <= 0) continue;
        const minHqDist = Math.min(...existingHqs.map((hq) => Math.hypot(hq.x - r.x, hq.y - r.y)));
        if (minHqDist < 280) continue;
        const nearbyBerries = resources.filter(
          (other) => other.amount > 0 && Math.hypot(other.x - r.x, other.y - r.y) <= 230
        ).length;
        if (nearbyBerries < minClusterSize) continue;
        const distFromMain = Math.hypot(r.x - mainHq.x, r.y - mainHq.y);
        const minEnemyDist =
          enemyBuildings.length > 0
            ? Math.min(...enemyBuildings.map((eb) => Math.hypot(eb.x - r.x, eb.y - r.y)))
            : 900;
        if (minEnemyDist < 320) continue;
        const score = distFromMain - nearbyBerries * 115;
        list.push({ r, score });
      }
      list.sort((a, b) => a.score - b.score);
      return list;
    };

    let candidates = scoreCandidates(2);
    if (candidates.length === 0) candidates = scoreCandidates(1);

    const mapTiles = cb.mapTiles || MAP_TILES;
    const maxTx = mapTiles - w - 2;
    const maxTy = mapTiles - h - 2;
    for (const c of candidates.slice(0, 7)) {
      for (let rad = 5; rad <= 9; rad++) {
        for (let attempt = 0; attempt < 16; attempt++) {
          const ang = (attempt / 16) * Math.PI * 2;
          const tx = Math.max(2, Math.min(maxTx, Math.round(c.r.tx + Math.cos(ang) * rad - w * 0.5)));
          const ty = Math.max(2, Math.min(maxTy, Math.round(c.r.ty + Math.sin(ang) * rad - h * 0.5)));
          if (
            this.hasPlacementClearance(hqDefId, tx, ty, myBuildings, [], resources, true) &&
            cb.canPlaceAt(owner, hqDefId, tx, ty)
          ) {
            return cb.tryPlaceBuilding(owner, hqDefId, tx, ty);
          }
        }
      }
    }
    return false;
  }

  private tryBuildNear(
    owner: PlayerSlot,
    defId: string,
    anchor: Building,
    myBuildings: Building[],
    myUnits: Unit[],
    resources: ResourceNode[],
    cb: AiEngineCallbacks,
    biasDx = 0,
    biasDy = 0,
    maxRadius = 13
  ): boolean {
    const baseTx = anchor.tx + biasDx;
    const baseTy = anchor.ty + biasDy;
    const mapTiles = cb.mapTiles || MAP_TILES;
    const def = BUILDING_DEFS[defId];
    const maxTx = mapTiles - (def?.tileWidth ?? 3) - 2;
    const maxTy = mapTiles - (def?.tileHeight ?? 3) - 2;
    const angleOffset = Math.random() * Math.PI * 2;
    for (let r = 4; r <= maxRadius; r++) {
      for (let attempt = 0; attempt < 16; attempt++) {
        const ang = angleOffset + (attempt / 16) * Math.PI * 2;
        const tx = Math.max(2, Math.min(maxTx, Math.round(baseTx + Math.cos(ang) * r)));
        const ty = Math.max(2, Math.min(maxTy, Math.round(baseTy + Math.sin(ang) * r)));
        if (
          this.hasPlacementClearance(defId, tx, ty, myBuildings, myUnits, resources, Boolean(def?.isHq)) &&
          cb.canPlaceAt(owner, defId, tx, ty)
        ) {
          return cb.tryPlaceBuilding(owner, defId, tx, ty);
        }
      }
    }
    return false;
  }
}
