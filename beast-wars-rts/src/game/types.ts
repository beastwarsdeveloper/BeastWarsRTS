export type RaceId = 'mammals' | 'reptiles' | 'insects';

export type RaceChoice = RaceId | 'random';
export type RivalRaceChoice = RaceChoice;

export type MapId =
  | 'green_meadow'
  | 'twin_rivers'
  | 'canyon_pass'
  | 'thorn_maze'
  | 'sunken_swamp'
  | 'sunlit_bowl'
  | 'split_isle'
  | 'ruined_grove'
  | 'crimson_quarry'
  | 'fastest_box';

export type Difficulty = 'easy' | 'normal' | 'hard' | 'impossible';

export type PlayerSlot = 0 | 1 | 2 | 3;

export type TeamId = 1 | 2 | 3 | 4;

export type GamePhase = 'TITLE_MENU' | 'PLAYING' | 'PAUSED' | 'VICTORY' | 'DEFEAT';

export type UnitOrderType =
  | 'idle'
  | 'move'
  | 'attackMove'
  | 'attackTarget'
  | 'harvest'
  | 'returnCargo'
  | 'build'
  | 'repair'
  | 'hold'
  | 'stopped'
  | 'patrol'
  | 'excavate'
  | 'deconstruct'
  | 'enterTunnel'
  | 'boardElephant'
  | 'boardSightPost'
  | 'spinSilkShield'
  | 'spinSilkTent'
  | 'powderNectar'
  | 'butterflyDaze';

export type ProjectileStyle =
  | 'stone'
  | 'fire'
  | 'acid'
  | 'venom'
  | 'orb'
  | 'spine'
  | 'web'
  | 'dung'
  | 'log'
  | 'quill'
  | 'stink'
  | 'glue'
  | 'seed'
  | 'boulder'
  | 'blood';

export interface UnitDef {
  id: string;
  race: RaceId;
  name: string;
  role: string;
  shortRole: string;
  hotkey: string;
  mineralCost: number;
  supplyCost: number;
  spawnCount: number;
  buildTime: number;
  hp: number;
  shield: number;
  armor: number;
  speed: number; // world px/sec
  displaySpeed: number; // tile speed shown in Beast Guide
  attackDamage: number;
  poisonDps: number; // poison damage per second
  poisonDuration: number;
  attackRange: number; // world px
  displayRange: string; // 'melee' or tile range string
  attackCooldown: number;
  splashRadius: number;
  sightRange: number;
  carryCapacity?: number;
  isWorker?: boolean;
  cannotGather?: boolean;
  cannotBuild?: boolean;
  isRepairer?: boolean;
  isSwimmer?: boolean;
  isHealer?: boolean;
  isKamikaze?: boolean;
  isFlyer?: boolean;
  isCleave?: boolean;
  isStomp?: boolean;
  isCharge?: boolean;
  slowOnHit?: boolean;
  thornsDamage?: number;
  isRanged?: boolean;
  targetsAir?: boolean;
  projectileStyle?: ProjectileStyle;
  windupTime?: number;
  selfHpCost?: number;
  size: number;
  maxCount?: number;
  trainedAt: string;
  requiredBuilding?: string;
  upgradeId?: string;
  abilityKey?: string;
  abilityName?: string;
  abilityDesc?: string;
  abilityCooldown?: number;
  ability2Key?: string;
  ability2Name?: string;
  ability2Desc?: string;
  ability2Cooldown?: number;
  slowFactor?: number;
  morphedFrom?: string;
}

export interface BuildingDef {
  id: string;
  race: RaceId;
  name: string;
  role: string;
  hotkey: string;
  buildCategory?: 'general' | 'special';
  mineralCost: number;
  buildTime: number;
  hp: number;
  shield: number;
  armor: number;
  supplyProvided: number;
  tileWidth: number;
  tileHeight: number;
  sightRange: number;
  isHq?: boolean;
  isSupply?: boolean;
  isHeatLamp?: boolean;
  isTunnelMound?: boolean;
  isFlyTrap?: boolean;
  canSprout?: boolean;
  isMonument?: boolean;
  spawnsUnitId?: string;
  maxCount?: number;
  spreadsCreep?: boolean;
  shieldAuraRadius?: number;
  attackDamage?: number;
  buildingMult?: number;
  attackRange?: number;
  attackCooldown?: number;
  windupTime?: number;
  splashRadius?: number;
  lineCrush?: boolean;
  groundOnly?: boolean;
  projectileStyle?: ProjectileStyle;
  requires?: string;
  requiresBeaver?: boolean;
  isWall?: boolean;
  isGate?: boolean;
  isSilkTent?: boolean;
  walkable?: boolean;
  builtByAbilityOnly?: boolean;
  trains?: string[];
  upgrades?: string[];
}

export interface UpgradeDef {
  id: string;
  race: RaceId;
  name: string;
  description: string;
  hotkey: string;
  mineralCost: number;
  researchTime: number;
  maxLevel: number;
  buildingId: string;
  isRaceUpgrade?: boolean;
}

export interface ResourceNode {
  id: number;
  kind: 'berry';
  tx: number;
  ty: number;
  x: number;
  y: number;
  amount: number;
  maxAmount: number;
  variant: number;
  maxWorkers?: number;
  harvestTime?: number;
  carryMultiplier?: number;
  isSuperBerry?: boolean;
  isUnlimited?: boolean;
}

export type MapPropKind =
  | 'fallen_log'
  | 'lily_pad'
  | 'reeds'
  | 'wildflowers'
  | 'ruin_stone'
  | 'ruin_pillar'
  | 'mushrooms'
  | 'quarry_slate'
  | 'puddle'
  | 'clover_4leaf'
  | 'swamp_tree'
  | 'cactus'
  | 'dry_grass'
  | 'evergreen_tree';

export interface MapProp {
  x: number;
  y: number;
  kind: MapPropKind;
  rot: number;
  scale: number;
  variant: number;
}

export interface MapObstacle {
  id: number;
  kind: 'mossy_ruin';
  tx: number;
  ty: number;
  tileWidth: number;
  tileHeight: number;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  variant: number;
  hitFlashTimer?: number;
}

export interface MapHazard {
  id: number;
  kind: 'thorn_patch';
  x: number;
  y: number;
  radius: number;
  variant: number;
}

export interface MapWaterfall {
  x: number;
  y: number;
  dir: 'n' | 'e' | 's' | 'w';
  width: number;
}

export interface Unit {
  id: number;
  defId: string;
  owner: PlayerSlot;
  race: RaceId;
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: number;
  hp: number;
  maxHp: number;
  shield: number;
  maxShield: number;
  lastDamagedAt: number;
  lastCombatAt?: number;
  lastAttackerId: number | null;
  lastAttackedAt: number;
  poisonTimer: number;
  poisonDps: number;
  poisonSourceOwner: PlayerSlot | null;
  poisonSourceUnitId?: number;
  slowTimer: number;
  slowFactor?: number;
  order: UnitOrderType;
  attackFocused?: boolean;
  onlyAttackWorkers?: boolean;
  patrolStartX?: number;
  patrolStartY?: number;
  patrolEndX?: number;
  patrolEndY?: number;
  patrolToEnd?: boolean;
  targetX: number;
  targetY: number;
  targetEntityId: number | null;
  targetResourceId: number | null;
  assignedHqId?: number | null;
  buildQueue: Array<{ defId: string; tx: number; ty: number; cost?: number; orientation?: 'h' | 'v' }>;
  pendingBuildSite: { defId: string; tx: number; ty: number; cost: number; orientation?: 'h' | 'v' } | null;
  isWorking: boolean;
  bridgeTx: number;
  bridgeTy: number;
  tunnelDestId?: number | null;
  carryingAmount: number;
  harvestTimer: number;
  attackTimer: number;
  attackAnimTimer: number;
  attackAnimDuration: number;
  attackTargetX?: number;
  attackTargetY?: number;
  comboStep?: number;
  comboTargetId?: number | null;
  lastComboAttackTime?: number;
  lastAttackKind?: 'rclaw' | 'lclaw' | 'tail' | 'charge';
  healTimer: number;
  healActiveTimer: number;
  healRestTimer: number;
  healEnergy?: number;
  healAnimTimer?: number;
  healTargets?: Array<{ x: number; y: number }>;
  abilityTimer: number;
  ability2Timer?: number;
  cocoonTimer?: number;
  cocoonMaxTimer?: number;
  silkSpinTimer?: number;
  silkTentTask?: {
    tx: number;
    ty: number;
    x: number;
    y: number;
    spinTimer: number;
  };
  nectarTask?: {
    centerX: number;
    centerY: number;
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    radius: number;
    phase: 'approach' | 'sweep';
    sweepProgress: number;
    buffedUnitIds: number[];
  };
  dazeTask?: {
    targetUnitId: number;
    phase: 'approach' | 'channel';
    channelTimer: number;
  };
  dazeChannelTimer?: number;
  dazedTimer?: number;
  dazedOrigOwner?: PlayerSlot;
  nectarBuffed?: boolean;
  cloakTimer: number;
  cloakSourceId?: number;
  cloakMaxTimer?: number;
  isBurrowed: boolean;
  burrowState?: 'none' | 'burrowing' | 'burrowed';
  burrowTimer?: number;
  unburrowBoostTimer?: number;
  roarBuffTimer: number;
  roarAnimTimer?: number;
  chargeReady: boolean;
  isCharging?: boolean;
  cargoUnitIds: number[];
  transportId?: number | null;
  animTime: number;
  hitFlashTimer: number;
  shieldFlashTimer: number;
  kills: number;
  isVeteran?: boolean;
  path: { x: number; y: number }[];
  pathTimer: number;
  stuckTimer?: number;
  stuckCheckX?: number;
  stuckCheckY?: number;
  stuckGoalX?: number;
  stuckGoalY?: number;
  leapTimer?: number;
  leapDuration?: number;
  leapStartX?: number;
  leapStartY?: number;
  leapEndX?: number;
  leapEndY?: number;
  leapTargetId?: number | null;
  leapKind?: 'leap' | 'swoop' | 'knockback';
  flightTimer?: number;
  disabledTimer?: number;
  stunTimer?: number;
  spikes?: number;
  spikeRegenTimer?: number;
  sprayAnimTimer?: number;
  siegeState?: 'none' | 'entering' | 'sieged' | 'exiting';
  siegeTimer?: number;
  attackWindupTimer?: number;
  windupTargetX?: number;
  windupTargetY?: number;
  windupTargetId?: number | null;
  bloodAimEye?: number;
}

export interface ProductionItem {
  kind: 'unit' | 'upgrade';
  defId: string;
  totalTime: number;
  remainingTime: number;
}

export interface Building {
  id: number;
  defId: string;
  owner: PlayerSlot;
  race: RaceId;
  tx: number;
  ty: number;
  orientation?: 'h' | 'v';
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  shield: number;
  maxShield: number;
  lastDamagedAt: number;
  lastCombatAt?: number;
  isComplete: boolean;
  buildProgress: number;
  buildTime: number;
  excavateProgress: number;
  excavateComplete: boolean;
  heatPool: number;
  heatCooldown: number;
  sproutedCount: number;
  sproutTimer?: number;
  isSprout?: boolean;
  queue: ProductionItem[];
  upgradeQueue: ProductionItem[];
  rallyX: number;
  rallyY: number;
  attackTimer: number;
  attackAnimTimer?: number;
  attackWindupTimer?: number;
  windupTargetX?: number;
  windupTargetY?: number;
  windupTargetId?: number | null;
  attackTargetX?: number;
  attackTargetY?: number;
  hitFlashTimer: number;
  shieldFlashTimer: number;
  animTime: number;
  garrisonUnitId?: number | null;
  focusTargetId?: number | null;
  workerCount?: number;
  silkShielded?: boolean;
  selfConstructing?: boolean;
  tunnelPairSpawned?: boolean;
  linkedTunnelId?: number | null;
}

export interface Projectile {
  id: number;
  owner: PlayerSlot;
  attackerEntityId?: number;
  attackerDefId?: string;
  style: ProjectileStyle;
  x: number;
  y: number;
  startX: number;
  startY: number;
  targetId: number;
  targetX: number;
  targetY: number;
  speed: number;
  damage: number;
  buildingMult: number;
  poisonDps: number;
  poisonDuration: number;
  splashRadius: number;
  slowOnHit?: boolean;
  slowFactor?: number;
  scatterOnHit?: boolean;
  lineCrush?: boolean;
  isBigWeb?: boolean;
  upgraded?: boolean;
  flightTime?: number;
  hitBuildingIds?: number[];
  hitUnitIds?: number[];
  piercing?: boolean;
  disableDuration?: number;
  targetIsAirborne?: boolean;
  groundTargeted?: boolean;
  allowSelfTarget?: boolean;
  startLift?: number;
  progress: number;
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  alpha: number;
  life: number;
  maxLife: number;
  kind: 'spark' | 'smoke' | 'poison' | 'shield' | 'blood' | 'ring' | 'order';
}

export interface GroundScorch {
  x: number;
  y: number;
  radius: number;
  life: number;
  maxLife: number;
  kind?:
    | 'scorch'
    | 'yellow_splatter'
    | 'egg_splatter'
    | 'crimson_splatter'
    | 'dark_crimson_splatter'
    | 'dung_splatter'
    | 'dirt_debris'
    | 'amber_debris'
    | 'ice_debris';
  seed?: number;
}

export interface GroundEffect {
  id: number;
  owner: PlayerSlot;
  kind: 'honey' | 'web' | 'nectar';
  x: number;
  y: number;
  radius: number;
  life: number;
  maxLife: number;
}

export interface FloatingText {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
}

export interface PlayerState {
  id: PlayerSlot;
  race: RaceId;
  team: TeamId;
  difficulty?: Difficulty;
  alive: boolean;
  surrendered?: boolean;
  minerals: number;
  supplyUsed: number;
  supplyCap: number;
  upgrades: Record<string, number>;
  stats: {
    berriesGathered: number;
    unitsTrained: number;
    unitsLost: number;
    enemiesKilled: number;
    buildingsBuilt: number;
  };
}

export type TutorialStep =
  | 'scroll'
  | 'train_beaver'
  | 'build_warren'
  | 'build_wolf_den'
  | 'train_wolf'
  | 'incoming_raid'
  | 'press_qf'
  | 'watch_battle'
  | 'attack_base'
  | 'complete';

export interface TutorialSnapshot {
  step: TutorialStep;
  title: string;
  instruction: string;
  subText?: string;
  stepCompleted: boolean;
  isPausedForPrompt: boolean;
  scrollDirs?: { up: boolean; down: boolean; left: boolean; right: boolean };
  qfStage?: { q: boolean; f: boolean; click: boolean };
  arrowTarget?: string | null;
  enemyBuildingsLeft?: number;
}

export interface HudSnapshot {
  phase: GamePhase;
  timeElapsed: number;
  minerals: number;
  supplyUsed: number;
  supplyCap: number;
  playerRace: RaceId;
  mySlot: PlayerSlot;
  myTeam: TeamId;
  winnerTeam?: TeamId | null;
  isOnline: boolean;
  isQuickMatch?: boolean;
  playerNames: Partial<Record<PlayerSlot, string>>;
  playerElos?: Partial<Record<PlayerSlot, number>>;
  eloDelta?: number | null;
  rivals: Array<{
    id: PlayerSlot;
    race: RaceId;
    team: TeamId;
    alive: boolean;
    name?: string;
    elo?: number;
    difficulty?: Difficulty;
  }>;
  rivalCount: 1 | 2 | 3;
  mapId: MapId;
  difficulty: Difficulty;
  selectedUnitIds: number[];
  selectedBuildingId: number | null;
  selectedBuildingIds: number[];
  selectedBuildingCount: number;
  controlGroups?: Array<{ group: number; count: number; sampleDefId: string; owner: PlayerSlot }>;
  selectedUnitsSummary: Array<{
    id: number;
    owner: PlayerSlot;
    defId: string;
    name: string;
    hp: number;
    maxHp: number;
    shield: number;
    maxShield: number;
    armor: number;
    attackDamage: number;
    poisonDps: number;
    kills: number;
    order?: UnitOrderType;
    onlyAttackWorkers?: boolean;
    poisoned: boolean;
    isBurrowed: boolean;
    cloaked: boolean;
    cloakTimer: number;
    flightTimer: number;
    abilityTimer: number;
    ability2Timer?: number;
    cocoonTimer?: number;
    cocoonMaxTimer?: number;
    dazedTimer?: number;
    dazeChannelTimer?: number;
    nectarBuffed?: boolean;
    disabledTimer?: number;
    spikes?: number;
    maxSpikes?: number;
    spikeRegenTimer?: number;
    race: RaceId;
    cargo?: Array<{ id: number; defId: string; owner: PlayerSlot; name: string; hp: number; maxHp: number }>;
    cargoUsedSupply?: number;
    cargoCapacity?: number;
    siegeState?: 'none' | 'entering' | 'sieged' | 'exiting';
    siegeTimer?: number;
    burrowState?: 'none' | 'burrowing' | 'burrowed';
    burrowTimer?: number;
  }>;
  selectedBuildingSummary: {
    id: number;
    owner: PlayerSlot;
    team?: TeamId;
    isOwned?: boolean;
    isAlly?: boolean;
    ownerName?: string;
    defId: string;
    name: string;
    role: string;
    race: RaceId;
    hp: number;
    maxHp: number;
    shield: number;
    maxShield: number;
    supplyProvided: number;
    isComplete: boolean;
    buildProgress: number;
    excavateProgress: number;
    excavateComplete: boolean;
    queue: ProductionItem[];
    upgradeQueue: ProductionItem[];
    rallyX: number;
    rallyY: number;
    heatPool?: number;
    heatMaxPool?: number;
    heatCooldown?: number;
    focusTargetId?: number | null;
    focusTargetName?: string | null;
    hqWorkerCount?: number;
    hqMaxWorkers?: number;
    selfConstructing?: boolean;
    tunnelPairSpawned?: boolean;
    linkedTunnelId?: number | null;
    garrisonUnit?: {
      id: number;
      defId: string;
      owner: PlayerSlot;
      name: string;
      hp: number;
      maxHp: number;
      spikes?: number;
      maxSpikes?: number;
      spikeRegenTimer?: number;
    } | null;
  } | null;
  commandMode:
    | 'normal'
    | 'attackMove'
    | 'patrol'
    | 'buildMenu'
    | 'placeBuilding'
    | 'emergeTunnel'
    | 'deconstructBuilding'
    | 'bigWeb'
    | 'leapAttack'
    | 'stinkSpray'
    | 'silkShield'
    | 'silkTent'
    | 'powderNectar'
    | 'butterflyDaze'
    | 'sandboxSpawn';
  buildMenuCategory?: 'general' | 'special' | null;
  pendingBuildDefId: string | null;
  pendingTunnelOriginId?: number | null;
  wallOrientation?: 'h' | 'v';
  upgrades: Record<string, number>;
  researchingUpgrades?: string[];
  completedBuildingDefs: string[];
  alertMessage: string | null;
  announcement: string | null;
  startCountdown?: number;
  showGoBanner?: boolean;
  stats: PlayerState['stats'];
  muted: boolean;
  testMode?: boolean;
  isSandbox?: boolean;
  isTutorial?: boolean;
  tutorial?: TutorialSnapshot | null;
  sandboxSpawnTarget?: { kind: 'unit' | 'building'; defId: string; team: PlayerSlot } | null;
  hasReplay?: boolean;
  isReplay?: boolean;
  replayPlaying?: boolean;
  replaySpeed?: number;
  replayTime?: number;
  replayDuration?: number;
  replayPlayers?: Array<{
    id: PlayerSlot;
    race: RaceId;
    team?: TeamId;
    name?: string;
    elo?: number;
    difficulty?: Difficulty;
    alive: boolean;
    minerals: number;
    supplyUsed: number;
    supplyCap: number;
  }>;
}
