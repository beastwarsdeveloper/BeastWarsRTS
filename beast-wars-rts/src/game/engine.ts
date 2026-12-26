import { BUILDING_DEFS, canUnitBoardElephant, HQ_MAX_WORKERS, isVeteranUnit, PLAYER_COLORS, RACES, UNIT_DEFS, UPGRADE_DEFS } from './factions';
import { createSkirmishMap, GameMap, MAP_TILES, recomputeBuildingGrid, recomputeGateMasks, TILE_SIZE } from './map';
import {
  decodeUint8Base64,
  OnlineStateSnapshot,
  PlayerCommand,
  SimSoundEvent,
} from './partyTypes';
import { getBuildingSprite, getTerrainTile, getUnitSprite, scale2xGrid, SpriteDir } from './pixelSprites';
import { GameSettings, loadSettings } from './settings';
import { GameSimulation, SimMatchConfig } from './simulation';
import { sound } from './sound';
import {
  Building,
  Difficulty,
  FloatingText,
  GamePhase,
  GroundEffect,
  GroundScorch,
  HudSnapshot,
  MapId,
  MapObstacle,
  Particle,
  PlayerSlot,
  Projectile,
  RaceChoice,
  RaceId,
  RivalRaceChoice,
  TeamId,
  TutorialSnapshot,
  TutorialStep,
  Unit,
  UnitOrderType,
} from './types';

export interface OnlineGameConfig {
  mapId: MapId;
  difficulty: Difficulty;
  mySlot: PlayerSlot;
  playerNames: Partial<Record<PlayerSlot, string>>;
  playerElos?: Partial<Record<PlayerSlot, number>>;
  snapshot: OnlineStateSnapshot;
  onSendCommand: (cmd: PlayerCommand) => void;
  isQuickMatch?: boolean;
}

interface ReplayUnitSnap {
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
  poisonTimer: number;
  poisonDps: number;
  slowTimer: number;
  order: UnitOrderType;
  isWorking: boolean;
  carryingAmount: number;
  attackTimer: number;
  attackAnimTimer: number;
  attackAnimDuration: number;
  attackTargetX?: number;
  attackTargetY?: number;
  lastAttackKind?: 'rclaw' | 'lclaw' | 'tail' | 'charge';
  isCharging: boolean;
  healEnergy: number;
  healAnimTimer: number;
  healTargets?: Array<{ x: number; y: number }>;
  leapTimer: number;
  leapDuration: number;
  leapKind?: 'leap' | 'swoop' | 'knockback';
  abilityTimer: number;
  ability2Timer: number;
  cocoonTimer: number;
  cocoonMaxTimer: number;
  dazedTimer: number;
  dazeChannelTimer?: number;
  nectarBuffed: boolean;
  cloakTimer: number;
  cloakMaxTimer?: number;
  flightTimer: number;
  isBurrowed: boolean;
  burrowState?: 'none' | 'burrowing' | 'burrowed';
  burrowTimer?: number;
  siegeState?: 'none' | 'entering' | 'sieged' | 'exiting';
  siegeTimer?: number;
  roarBuffTimer: number;
  roarAnimTimer: number;
  attackWindupTimer: number;
  disabledTimer: number;
  spikes: number;
  spikeRegenTimer: number;
  sprayAnimTimer: number;
  cargoUnitIds: number[];
  transportId?: number | null;
  animTime: number;
  hitFlashTimer: number;
  shieldFlashTimer: number;
  kills: number;
}

interface ReplayFrame {
  time: number;
  playerStats: Partial<
    Record<PlayerSlot, { alive: boolean; minerals: number; supplyUsed: number; supplyCap: number }>
  >;
  playerUpgrades: Partial<Record<PlayerSlot, Record<string, number>>>;
  units: ReplayUnitSnap[];
  buildings: Building[];
  projectiles: Projectile[];
  scorches: GroundScorch[];
  groundEffects: GroundEffect[];
  resourceAmounts: Array<[number, number]>;
  obstacleHps?: Array<[number, number]>;
  playerBuiltBridges: number[];
  announcement: string | null;
}

export class GameEngine {
  private mainCanvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private minimapCanvas: HTMLCanvasElement | null = null;
  private minimapCtx: CanvasRenderingContext2D | null = null;

  private sim: GameSimulation;
  private map: GameMap;
  private mapId: MapId = 'green_meadow';
  private rivalCount: 1 | 2 | 3 = 1;
  private difficulty: Difficulty = 'normal';

  private isOnline = false;
  private isQuickMatch = false;
  private mySlot: PlayerSlot = 0;
  private playerNames: Partial<Record<PlayerSlot, string>> = {};
  private playerElos: Partial<Record<PlayerSlot, number>> = {};
  private eloDelta: number | null = null;
  private onSendCommand: ((cmd: PlayerCommand) => void) | null = null;
  private onlineUnitTargets = new Map<number, { x: number; y: number }>();

  private particles: Particle[] = [];
  private floatingTexts: FloatingText[] = [];
  private paintedBridges = new Set<number>();
  private initialMapObstacles: MapObstacle[] = [];
  private unitVisualFacing = new Map<number, number>();
  private knownWasps = new Map<number, { x: number; y: number; facing: number; owner: PlayerSlot }>();
  private waspExplosions: Array<{
    x: number;
    y: number;
    facing: number;
    owner: PlayerSlot;
    life: number;
    maxLife: number;
  }> = [];
  private splatterCache = new Map<number, { canvas: HTMLCanvasElement; w: number; h: number; ox: number; oy: number }>();
  private exploredEnemyBuildings = new Map<number, Building>();
  private silkOverlayCache = new Map<string, HTMLCanvasElement>();
  private goldenTintCache = new Map<string, HTMLCanvasElement>();
  private veteranCrownCanvas: HTMLCanvasElement | null = null;

  private phase: GamePhase = 'TITLE_MENU';

  // Post-match replay state (no fog of war)
  private isReplayMode = false;
  private replayFrames: ReplayFrame[] = [];
  private replayCaptureTimer = 0;
  private replayCaptureInterval = 0.33;
  private replayTime = 0;
  private replayPlaying = false;
  private replaySpeed = 1;
  private replayPrePhase: GamePhase = 'VICTORY';
  private replayCurrentUpgrades: Partial<Record<PlayerSlot, Record<string, number>>> = {};
  private replayPreLiveSnapshot: ReplayFrame | null = null;
  private replayHudSyncTimer = 0;

  // Camera & User Settings
  private camX = 0;
  private camY = 0;
  private zoom = 1.25;
  private shakeTime = 0;
  private shakeIntensity = 0;
  private cameraSpeedMultiplier = 1;
  private screenShakeEnabled = true;
  private alwaysShowHealthBars = false;

  // Input state
  private heldKeys = new Set<string>();
  private mouseScreenX = 0;
  private mouseScreenY = 0;
  private mouseWorldX = 0;
  private mouseWorldY = 0;
  private mouseInsideViewport = false;
  private mouseOverHud = false;
  private isBoxSelecting = false;
  private boxStartX = 0;
  private boxStartY = 0;
  private isMiddlePanning = false;
  private panStartX = 0;
  private panStartY = 0;
  private lastClickTime = 0;
  private lastClickedUnitId: number | null = null;
  private lastBuildingTap: {
    time: number;
    buildingId: number | null;
    queuedKey: string | null;
    workerIds: number[];
    unitIds: number[];
  } = { time: 0, buildingId: null, queuedKey: null, workerIds: [], unitIds: [] };
  private idleWorkerCycleIdx = 0;
  private cheatBuffer = '';

  // Selection & Command state
  private selectedUnitIds: number[] = [];
  private selectedBuildingIds: number[] = [];
  private controlGroups: Record<number, number[]> = {};
  private lastGroupTap: { group: number; time: number } = { group: -1, time: 0 };
  private commandMode:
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
    | 'sandboxSpawn' = 'normal';
  private pendingBuildDefId: string | null = null;
  private buildMenuCategory: 'general' | 'special' | null = null;
  private pendingTunnelOriginId: number | null = null;
  private wallBuildOrientation: 'h' | 'v' = 'h';
  private wallOrientationManual = false;
  private isWallDragging = false;
  private wallDragTiles: Array<{ tx: number; ty: number; orientation: 'h' | 'v' }> = [];
  private lastWallDragTile: { tx: number; ty: number } | null = null;
  private sandboxSpawnTarget: { kind: 'unit' | 'building'; defId: string; team: PlayerSlot } | null = null;

  // Alerts & HUD throttling
  private alertMessage: string | null = null;
  private alertTimer = 0;
  private announcementMessage: string | null = null;
  private announcementTimer = 0;
  private lastAlertLocation: { x: number; y: number } | null = null;
  private prevCountdownDigit = 0;
  private goBannerTimer = 0;
  private hudSyncTimer = 0;
  private onHudUpdate: (snapshot: HudSnapshot) => void;

  // Interactive Tutorial state
  private tutorialStep: TutorialStep = 'scroll';
  private tutorialStepCompleted = false;
  private tutorialAdvanceTimer = 0;
  private tutorialPaused = false;
  private tutorialScrollDirs = { up: false, down: false, left: false, right: false };
  private tutorialRaidAntIds: number[] = [];
  private tutorialQfStage = { q: false, f: false, click: false };
  private tutorialBaseAnimTime = 0;
  private tutorialHasBeaverAtStepStart = false;
  private tutorialHasWolfAtStepStart = false;
  private tutorialPrevCamX = 0;
  private tutorialPrevCamY = 0;

  // RAF loop
  private rafId: number | null = null;
  private lastFrameTime = 0;

  // Offscreen static terrain cache
  private terrainCacheCanvas: HTMLCanvasElement | null = null;

  constructor(canvas: HTMLCanvasElement, onHudUpdate: (snapshot: HudSnapshot) => void) {
    this.mainCanvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = 'high';
    this.onHudUpdate = onHudUpdate;

    this.sim = new GameSimulation();
    this.sim.initMatch({
      mapId: 'green_meadow',
      difficulty: 'normal',
      slots: [
        { slot: 0, race: 'reptiles', isHuman: true },
        { slot: 1, race: 'mammals', isHuman: false },
      ],
    });
    this.map = this.sim.map;
    this.applySettings(loadSettings());
    this.bindEvents();
  }

  public applySettings(settings: GameSettings) {
    this.cameraSpeedMultiplier = Math.max(0.5, Math.min(2.0, settings.cameraSpeed / 100));
    this.screenShakeEnabled = settings.screenShake;
    this.alwaysShowHealthBars = settings.alwaysShowHealthBars;
    if (!this.screenShakeEnabled) {
      this.shakeTime = 0;
    }
    sound.applySettings(settings);
  }

  private get mapTiles(): number {
    return this.map.mapTiles || MAP_TILES;
  }

  private get worldSize(): number {
    return this.map.worldSize || this.mapTiles * TILE_SIZE;
  }

  private get noFog(): boolean {
    return this.sim.isSandbox || this.isReplayMode;
  }

  public setMinimapCanvas(canvas: HTMLCanvasElement | null) {
    this.minimapCanvas = canvas;
    if (canvas) {
      this.minimapCtx = canvas.getContext('2d');
      if (this.minimapCtx) this.minimapCtx.imageSmoothingEnabled = false;
    } else {
      this.minimapCtx = null;
    }
  }

  public startNewGame(
    playerRace: RaceChoice,
    rivalRaces: RivalRaceChoice[],
    rivalCount: 1 | 2 | 3,
    mapId: MapId,
    rivalDifficulties: Difficulty[],
    teams?: TeamId[]
  ) {
    this.resetReplayBuffer();
    this.isOnline = false;
    this.isQuickMatch = false;
    this.mySlot = 0;
    this.playerNames = {};
    this.playerElos = {};
    this.eloDelta = null;
    this.onSendCommand = null;
    this.onlineUnitTargets.clear();
    this.resetTutorialState();

    const baseDifficulty = rivalDifficulties[0] ?? 'normal';
    this.mapId = mapId;
    this.difficulty = baseDifficulty;
    this.rivalCount = rivalCount;

    const allRaces: RaceId[] = ['insects', 'reptiles', 'mammals'];
    const resolvedPlayerRace: RaceId =
      playerRace === 'random' ? allRaces[Math.floor(Math.random() * allRaces.length)] : playerRace;
    const slots: SimMatchConfig['slots'] = [
      { slot: 0, race: resolvedPlayerRace, isHuman: true, team: teams?.[0] ?? 1 },
    ];
    for (let i = 1; i <= rivalCount; i++) {
      const slot = i as PlayerSlot;
      const choice = rivalRaces[i - 1] ?? 'random';
      const rRace: RaceId =
        choice === 'random' ? allRaces[Math.floor(Math.random() * allRaces.length)] : choice;
      const rDiff = rivalDifficulties[i - 1] ?? baseDifficulty;
      const rTeam = teams?.[i] ?? ((i + 1) as TeamId);
      slots.push({ slot, race: rRace, isHuman: false, difficulty: rDiff, team: rTeam });
    }

    this.sim.initMatch({ mapId, difficulty: baseDifficulty, slots });
    this.map = this.sim.map;
    this.initialMapObstacles = (this.map.obstacles ?? []).map((o) => ({ ...o }));
    this.paintedBridges.clear();
    this.bakeTerrainCache();

    this.particles = [];
    this.floatingTexts = [];
    this.unitVisualFacing.clear();
    this.knownWasps.clear();
    this.waspExplosions = [];
    this.splatterCache.clear();
    this.exploredEnemyBuildings.clear();
    this.selectedUnitIds = [];
    this.selectedBuildingIds = [];
    this.controlGroups = {};
    this.lastGroupTap = { group: -1, time: 0 };
    this.commandMode = 'normal';
    this.pendingBuildDefId = null;
    this.buildMenuCategory = null;
    this.sandboxSpawnTarget = null;
    this.alertMessage = null;
    this.alertTimer = 0;
    this.announcementMessage = null;
    this.announcementTimer = 0;
    this.lastAlertLocation = null;
    this.prevCountdownDigit = 3;
    this.goBannerTimer = 0;
    this.cheatBuffer = '';
    this.zoom = 1.25;

    const hq = this.sim.buildings.find((b) => b.owner === this.mySlot);
    if (hq) {
      this.centerCameraOn(hq.x, hq.y);
    }

    this.phase = 'PLAYING';
    sound.countdownTick(3);
    sound.startBattleMusic();
    this.recordReplayFrame(true);
    this.emitHud();
  }

  public startTutorialGame() {
    this.resetReplayBuffer();
    this.isOnline = false;
    this.isQuickMatch = false;
    this.mySlot = 0;
    this.playerNames = {};
    this.playerElos = {};
    this.eloDelta = null;
    this.onSendCommand = null;
    this.onlineUnitTargets.clear();

    this.mapId = 'green_meadow';
    this.difficulty = 'easy';
    this.rivalCount = 1;

    this.sim.initMatch({
      mapId: 'green_meadow',
      difficulty: 'easy',
      isTutorial: true,
      slots: [
        { slot: 0, race: 'mammals', isHuman: true, team: 1 },
        { slot: 1, race: 'insects', isHuman: false, difficulty: 'easy', team: 2 },
      ],
    });
    this.map = this.sim.map;
    this.initialMapObstacles = (this.map.obstacles ?? []).map((o) => ({ ...o }));
    this.paintedBridges.clear();
    this.bakeTerrainCache();

    this.particles = [];
    this.floatingTexts = [];
    this.unitVisualFacing.clear();
    this.knownWasps.clear();
    this.waspExplosions = [];
    this.splatterCache.clear();
    this.exploredEnemyBuildings.clear();
    this.selectedUnitIds = [];
    this.selectedBuildingIds = [];
    this.controlGroups = {};
    this.lastGroupTap = { group: -1, time: 0 };
    this.commandMode = 'normal';
    this.pendingBuildDefId = null;
    this.buildMenuCategory = null;
    this.sandboxSpawnTarget = null;
    this.alertMessage = null;
    this.alertTimer = 0;
    this.announcementMessage = null;
    this.announcementTimer = 0;
    this.lastAlertLocation = null;
    this.prevCountdownDigit = 0;
    this.goBannerTimer = 0;
    this.cheatBuffer = '';
    this.zoom = 1.25;

    this.resetTutorialState();
    this.tutorialStep = 'scroll';

    const hq = this.sim.buildings.find((b) => b.owner === 0 && BUILDING_DEFS[b.defId]?.isHq);
    if (hq) {
      this.centerCameraOn(hq.x + 120, hq.y + 90);
    }
    this.tutorialPrevCamX = this.camX;
    this.tutorialPrevCamY = this.camY;

    this.phase = 'PLAYING';
    sound.startBattleMusic();
    this.recordReplayFrame(true);
    this.emitHud();
  }

  private resetTutorialState() {
    this.tutorialStep = 'scroll';
    this.tutorialStepCompleted = false;
    this.tutorialAdvanceTimer = 0;
    this.tutorialPaused = false;
    this.tutorialScrollDirs = { up: false, down: false, left: false, right: false };
    this.tutorialRaidAntIds = [];
    this.tutorialQfStage = { q: false, f: false, click: false };
    this.tutorialBaseAnimTime = 0;
    this.tutorialHasBeaverAtStepStart = false;
    this.tutorialHasWolfAtStepStart = false;
  }

  private isTutorialActive(): boolean {
    return !this.isOnline && !this.isReplayMode && this.sim.isTutorial;
  }

  private isTutorialFreePlay(): boolean {
    return !this.isTutorialActive() || this.tutorialStep === 'attack_base' || this.tutorialStep === 'complete';
  }

  private warnTutorialLocked(msg?: string) {
    this.showAlert(msg ?? 'Follow the tutorial step first!');
    sound.error();
    this.emitHud();
  }

  private completeTutorialStep(delay = 1.15) {
    if (this.tutorialStepCompleted) return;
    this.tutorialStepCompleted = true;
    this.tutorialAdvanceTimer = delay;
    sound.select('mammals');
    this.emitHud();
  }

  private advanceTutorialStep() {
    this.tutorialStepCompleted = false;
    this.tutorialAdvanceTimer = 0;
    if (this.tutorialStep === 'scroll') {
      this.tutorialStep = 'train_beaver';
      this.tutorialHasBeaverAtStepStart = this.sim.units.some((u) => u.owner === 0 && u.defId === 'm_beaver');
    } else if (this.tutorialStep === 'train_beaver') {
      this.tutorialStep = 'build_warren';
    } else if (this.tutorialStep === 'build_warren') {
      this.tutorialStep = 'build_wolf_den';
    } else if (this.tutorialStep === 'build_wolf_den') {
      this.tutorialStep = 'train_wolf';
      this.tutorialHasWolfAtStepStart = this.sim.units.some((u) => u.owner === 0 && u.defId === 'm_wolf');
    } else if (this.tutorialStep === 'train_wolf') {
      this.tutorialStep = 'incoming_raid';
      this.tutorialRaidAntIds = this.sim.spawnTutorialRaidAnts();
      this.showAlert('Enemy Soldier Ants approaching!');
    } else if (this.tutorialStep === 'incoming_raid') {
      this.tutorialStep = 'press_qf';
      this.tutorialPaused = true;
      this.tutorialQfStage = { q: false, f: false, click: false };
      this.commandMode = 'normal';
      this.selectedUnitIds = [];
      this.selectedBuildingIds = [];
      this.buildMenuCategory = null;
    } else if (this.tutorialStep === 'press_qf') {
      this.tutorialStep = 'watch_battle';
      this.tutorialPaused = false;
    } else if (this.tutorialStep === 'watch_battle') {
      this.tutorialStep = 'attack_base';
      this.showAlert('Build your army and destroy the Insect base in the top-right!');
    } else if (this.tutorialStep === 'attack_base') {
      this.tutorialStep = 'complete';
    }
    this.emitHud();
  }

  private buildTutorialSnapshot(): TutorialSnapshot | null {
    if (!this.isTutorialActive()) return null;
    const myUnits = this.sim.units.filter((u) => u.owner === 0 && u.hp > 0);
    const myBuildings = this.sim.buildings.filter((b) => b.owner === 0);
    const selB = this.getPrimarySelectedBuilding();
    const selUnits = this.getSelectedOwnedUnits();
    const hasHqSel = selB?.defId === 'm_hq' && selB.isComplete;
    const hasBeaverSel = selUnits.some((u) => u.defId === 'm_beaver');
    const hasWolfDenSel = selB?.defId === 'm_barracks' && selB.isComplete;
    const beaverTraining = myBuildings.some(
      (b) => b.defId === 'm_hq' && b.queue.some((q) => q.kind === 'unit' && q.defId === 'm_beaver')
    );
    const wolfTraining = myBuildings.some(
      (b) => b.defId === 'm_barracks' && b.queue.some((q) => q.kind === 'unit' && q.defId === 'm_wolf')
    );
    const warrenInProgress =
      myBuildings.some((b) => b.defId === 'm_supply' && !b.isComplete) ||
      myUnits.some(
        (u) =>
          u.defId === 'm_beaver' &&
          (u.pendingBuildSite?.defId === 'm_supply' || u.buildQueue.some((q) => q.defId === 'm_supply'))
      );
    const denInProgress =
      myBuildings.some((b) => b.defId === 'm_barracks' && !b.isComplete) ||
      myUnits.some(
        (u) =>
          u.defId === 'm_beaver' &&
          (u.pendingBuildSite?.defId === 'm_barracks' || u.buildQueue.some((q) => q.defId === 'm_barracks'))
      );
    const enemyBuildingsLeft = this.sim.buildings.filter((b) => b.owner === 1 && b.hp > 0).length;

    switch (this.tutorialStep) {
      case 'scroll': {
        const d = this.tutorialScrollDirs;
        const doneCount = Number(d.up) + Number(d.down) + Number(d.left) + Number(d.right);
        return {
          step: 'scroll',
          title: 'Step 1 · Camera Movement',
          instruction: this.tutorialStepCompleted
            ? 'Great job! Camera scrolling mastered.'
            : 'Scroll in all 4 directions using W, A, S, D or move your cursor to the screen edges/corners.',
          subText: this.tutorialStepCompleted ? undefined : `${doneCount}/4 directions scrolled`,
          stepCompleted: this.tutorialStepCompleted,
          isPausedForPrompt: false,
          scrollDirs: { ...d },
          arrowTarget: null,
        };
      }
      case 'train_beaver': {
        const instruction = this.tutorialStepCompleted
          ? 'Beaver trained! Beavers build all your structures.'
          : beaverTraining
          ? 'Training your Beaver... (2× speed!)'
          : hasHqSel
          ? 'Click the Beaver button [2] to train a Beaver.'
          : 'Click your Great Burrow (base) in the center of your camp.';
        return {
          step: 'train_beaver',
          title: 'Step 2 · Train a Beaver',
          instruction,
          subText: this.tutorialStepCompleted ? undefined : 'Beavers construct buildings. Field Mice gather berries.',
          stepCompleted: this.tutorialStepCompleted,
          isPausedForPrompt: false,
          arrowTarget: !this.tutorialStepCompleted && !beaverTraining && hasHqSel ? 'train:m_beaver' : null,
        };
      }
      case 'build_warren': {
        let arrowTarget: string | null = null;
        let instruction = 'Select your Beaver to build a Warren.';
        if (this.tutorialStepCompleted) {
          instruction = 'Warren complete! Your supply cap increased by +8.';
        } else if (warrenInProgress) {
          instruction = 'Your Beaver is building the Warren... (2× speed!)';
        } else if (this.commandMode === 'placeBuilding' && this.pendingBuildDefId === 'm_supply') {
          instruction = 'Click an open green patch of grass near your base to place the Warren.';
        } else if (hasBeaverSel) {
          if (this.buildMenuCategory === 'general') {
            instruction = 'Click Warren [C] to place it.';
            arrowTarget = 'build:m_supply';
          } else {
            instruction = 'Click General Buildings [B] to open the build menu.';
            arrowTarget = 'menu:general';
          }
        }
        return {
          step: 'build_warren',
          title: 'Step 3 · Build a Warren',
          instruction,
          subText: this.tutorialStepCompleted ? undefined : 'Warrens add supply so you can train a larger army.',
          stepCompleted: this.tutorialStepCompleted,
          isPausedForPrompt: false,
          arrowTarget,
        };
      }
      case 'build_wolf_den': {
        let arrowTarget: string | null = null;
        let instruction = 'Select your Beaver to build a Wolf Den.';
        if (this.tutorialStepCompleted) {
          instruction = 'Wolf Den complete! Now you can train fighters.';
        } else if (denInProgress) {
          instruction = 'Your Beaver is building the Wolf Den... (2× speed!)';
        } else if (this.commandMode === 'placeBuilding' && this.pendingBuildDefId === 'm_barracks') {
          instruction = 'Click open grass near your base to place the Wolf Den.';
        } else if (hasBeaverSel) {
          if (this.buildMenuCategory === 'general') {
            instruction = 'Click Wolf Den [R] to place it.';
            arrowTarget = 'build:m_barracks';
          } else {
            instruction = 'Click General Buildings [B] to open the build menu.';
            arrowTarget = 'menu:general';
          }
        }
        return {
          step: 'build_wolf_den',
          title: 'Step 4 · Build a Wolf Den',
          instruction,
          subText: this.tutorialStepCompleted ? undefined : 'The Wolf Den trains Grey Wolves and Rock Monkeys.',
          stepCompleted: this.tutorialStepCompleted,
          isPausedForPrompt: false,
          arrowTarget,
        };
      }
      case 'train_wolf': {
        const instruction = this.tutorialStepCompleted
          ? 'Grey Wolf ready for battle!'
          : wolfTraining
          ? 'Training your Grey Wolf... (2× speed!)'
          : hasWolfDenSel
          ? 'Click Grey Wolf [1] to train a defender.'
          : 'Click your new Wolf Den.';
        return {
          step: 'train_wolf',
          title: 'Step 5 · Train a Grey Wolf',
          instruction,
          subText: this.tutorialStepCompleted ? undefined : 'Prepare to defend against an incoming scout raid.',
          stepCompleted: this.tutorialStepCompleted,
          isPausedForPrompt: false,
          arrowTarget: !this.tutorialStepCompleted && !wolfTraining && hasWolfDenSel ? 'train:m_wolf' : null,
        };
      }
      case 'incoming_raid': {
        return {
          step: 'incoming_raid',
          title: 'Step 6 · Enemy Spotted Soon',
          instruction: 'Watch out! 2 Insect Soldier Ants are marching toward your base!',
          subText: 'Wait a moment until they enter your view...',
          stepCompleted: false,
          isPausedForPrompt: false,
          arrowTarget: null,
        };
      }
      case 'press_qf': {
        let instruction = 'Paused! Press [Q] to select all your combat units.';
        let arrowTarget: string | null = 'btn:army';
        if (this.tutorialStepCompleted) {
          instruction = 'Charge! Attack-Move ordered!';
          arrowTarget = null;
        } else if (this.tutorialQfStage.q && !this.tutorialQfStage.f) {
          instruction = 'Now press [F] to activate Attack-Move.';
          arrowTarget = 'btn:attackMove';
        } else if (this.tutorialQfStage.q && this.tutorialQfStage.f) {
          instruction = 'Click toward the Soldier Ants to attack!';
          arrowTarget = null;
        }
        return {
          step: 'press_qf',
          title: 'Step 7 · Attack-Move (Q + F)',
          instruction,
          subText: 'Units using Attack-Move automatically fight enemies along their path.',
          stepCompleted: this.tutorialStepCompleted,
          isPausedForPrompt: true,
          qfStage: { ...this.tutorialQfStage },
          arrowTarget,
        };
      }
      case 'watch_battle': {
        const instruction = this.tutorialStepCompleted
          ? 'Raiders defeated! Well defended!'
          : 'Let the battle play out — your Grey Wolf is fighting off the Soldier Ants!';
        return {
          step: 'watch_battle',
          title: 'Step 8 · Defend Your Base',
          instruction,
          subText: this.tutorialStepCompleted ? undefined : 'Attack-Move keeps your army fighting automatically.',
          stepCompleted: this.tutorialStepCompleted,
          isPausedForPrompt: false,
          arrowTarget: null,
        };
      }
      case 'attack_base': {
        return {
          step: 'attack_base',
          title: 'Final Step · Destroy the Insect Base',
          instruction: 'Build up an army and destroy the Insect base in the top-right corner!',
          subText: '2× berries, 2× training & build speed active · Enemy buildings are half health.',
          stepCompleted: false,
          isPausedForPrompt: false,
          enemyBuildingsLeft,
          arrowTarget: null,
        };
      }
      case 'complete': {
        return {
          step: 'complete',
          title: 'Tutorial Complete!',
          instruction: 'You destroyed the Insect base and mastered Claw and Colony!',
          stepCompleted: true,
          isPausedForPrompt: false,
          enemyBuildingsLeft: 0,
          arrowTarget: null,
        };
      }
    }
  }

  private getTutorialWorldTarget(): { x: number; y: number; label: string; color?: string; isDirectionOnly?: boolean } | null {
    if (!this.isTutorialActive() || this.tutorialStepCompleted) return null;
    if (this.tutorialStep === 'train_beaver') {
      const hq = this.sim.buildings.find((b) => b.owner === 0 && BUILDING_DEFS[b.defId]?.isHq);
      const selB = this.getPrimarySelectedBuilding();
      if (hq && selB?.id !== hq.id && !hq.queue.some((q) => q.defId === 'm_beaver')) {
        return { x: hq.x, y: hq.y - 44, label: 'CLICK BASE' };
      }
    } else if (this.tutorialStep === 'build_warren' || this.tutorialStep === 'build_wolf_den') {
      const beaver = this.sim.units.find((u) => u.owner === 0 && u.defId === 'm_beaver' && u.hp > 0);
      const selHasBeaver = this.getSelectedOwnedUnits().some((u) => u.defId === 'm_beaver');
      const targetDef = this.tutorialStep === 'build_warren' ? 'm_supply' : 'm_barracks';
      const inProg =
        this.sim.buildings.some((b) => b.owner === 0 && b.defId === targetDef && !b.isComplete) ||
        this.sim.units.some(
          (u) =>
            u.owner === 0 &&
            (u.pendingBuildSite?.defId === targetDef || u.buildQueue.some((q) => q.defId === targetDef))
        );
      if (beaver && !selHasBeaver && !inProg) {
        return { x: beaver.x, y: beaver.y - 26, label: 'SELECT BEAVER' };
      }
    } else if (this.tutorialStep === 'train_wolf') {
      const den = this.sim.buildings.find((b) => b.owner === 0 && b.defId === 'm_barracks' && b.isComplete);
      const selB = this.getPrimarySelectedBuilding();
      if (den && selB?.id !== den.id && !den.queue.some((q) => q.defId === 'm_wolf')) {
        return { x: den.x, y: den.y - 38, label: 'CLICK WOLF DEN' };
      }
    } else if (this.tutorialStep === 'press_qf') {
      const ants = this.sim.units.filter((u) => this.tutorialRaidAntIds.includes(u.id) && u.hp > 0);
      if (ants.length > 0) {
        const ax = ants.reduce((s, a) => s + a.x, 0) / ants.length;
        const ay = ants.reduce((s, a) => s + a.y, 0) / ants.length;
        return {
          x: ax,
          y: ay - 28,
          label: this.tutorialQfStage.f ? 'CLICK HERE' : 'ENEMY ANTS',
          color: '#f87171',
        };
      }
    } else if (this.tutorialStep === 'attack_base') {
      const enemyB = this.sim.buildings.find((b) => b.owner === 1 && b.hp > 0);
      if (enemyB) {
        return { x: enemyB.x, y: enemyB.y - 38, label: 'INSECT BASE', color: '#f87171', isDirectionOnly: true };
      }
    }
    return null;
  }

  public startSandboxGame(playerRace: RaceChoice = 'reptiles') {
    this.resetReplayBuffer();
    this.isOnline = false;
    this.isQuickMatch = false;
    this.mySlot = 0;
    this.playerNames = {};
    this.playerElos = {};
    this.eloDelta = null;
    this.onSendCommand = null;
    this.onlineUnitTargets.clear();
    this.resetTutorialState();

    this.mapId = 'green_meadow';
    this.difficulty = 'normal';
    this.rivalCount = 1;

    const allRaces: RaceId[] = ['insects', 'reptiles', 'mammals'];
    const resolvedRace: RaceId =
      playerRace === 'random' ? allRaces[Math.floor(Math.random() * allRaces.length)] : playerRace;

    this.sim.initMatch({
      mapId: 'green_meadow',
      difficulty: 'normal',
      isSandbox: true,
      slots: [
        { slot: 0, race: resolvedRace, isHuman: true },
        { slot: 1, race: 'mammals', isHuman: false },
      ],
    });
    this.map = this.sim.map;
    this.initialMapObstacles = (this.map.obstacles ?? []).map((o) => ({ ...o }));
    this.paintedBridges.clear();
    this.bakeTerrainCache();

    this.particles = [];
    this.floatingTexts = [];
    this.unitVisualFacing.clear();
    this.knownWasps.clear();
    this.waspExplosions = [];
    this.splatterCache.clear();
    this.exploredEnemyBuildings.clear();
    this.selectedUnitIds = [];
    this.selectedBuildingIds = [];
    this.controlGroups = {};
    this.lastGroupTap = { group: -1, time: 0 };
    this.commandMode = 'normal';
    this.pendingBuildDefId = null;
    this.buildMenuCategory = null;
    this.sandboxSpawnTarget = null;
    this.alertMessage = null;
    this.alertTimer = 0;
    this.announcementMessage = null;
    this.announcementTimer = 0;
    this.lastAlertLocation = null;
    this.prevCountdownDigit = 0;
    this.goBannerTimer = 0;
    this.cheatBuffer = '';
    this.zoom = 1.1;

    this.centerCameraOn(this.worldSize * 0.5, this.worldSize * 0.5);
    this.phase = 'PLAYING';
    sound.startBattleMusic();
    this.recordReplayFrame(true);
    this.emitHud();
  }

  public startOnlineGame(config: OnlineGameConfig) {
    this.resetReplayBuffer();
    this.isOnline = true;
    this.isQuickMatch = Boolean(config.isQuickMatch);
    this.mySlot = config.mySlot;
    this.playerNames = { ...config.playerNames };
    this.playerElos = { ...(config.playerElos ?? {}) };
    this.eloDelta = null;
    this.onSendCommand = config.onSendCommand;
    this.onlineUnitTargets.clear();

    this.mapId = config.mapId;
    this.difficulty = config.difficulty;
    this.sim = new GameSimulation();
    this.sim.map = createSkirmishMap(config.mapId);
    this.sim.mapId = config.mapId;
    this.sim.difficulty = config.difficulty;
    this.map = this.sim.map;
    this.initialMapObstacles = (this.map.obstacles ?? []).map((o) => ({ ...o }));
    this.paintedBridges.clear();
    this.bakeTerrainCache();

    this.particles = [];
    this.floatingTexts = [];
    this.unitVisualFacing.clear();
    this.knownWasps.clear();
    this.waspExplosions = [];
    this.splatterCache.clear();
    this.exploredEnemyBuildings.clear();
    this.selectedUnitIds = [];
    this.selectedBuildingIds = [];
    this.controlGroups = {};
    this.lastGroupTap = { group: -1, time: 0 };
    this.commandMode = 'normal';
    this.pendingBuildDefId = null;
    this.buildMenuCategory = null;
    this.sandboxSpawnTarget = null;
    this.alertMessage = null;
    this.alertTimer = 0;
    this.announcementMessage = null;
    this.announcementTimer = 0;
    this.lastAlertLocation = null;
    this.prevCountdownDigit = 0;
    this.goBannerTimer = 0;
    this.cheatBuffer = '';
    this.zoom = 1.25;
    this.phase = 'PLAYING';
    sound.startBattleMusic();

    this.applyOnlineSnapshot(config.snapshot);
    this.recordReplayFrame(true);
    this.rivalCount = Math.max(1, Math.min(3, this.sim.players.length - 1)) as 1 | 2 | 3;

    const hq = this.sim.buildings.find((b) => b.owner === this.mySlot);
    if (hq) {
      this.centerCameraOn(hq.x, hq.y);
    }
    this.emitHud();
  }

  public applyOnlineMatchElo(
    eloDeltas?: Partial<Record<PlayerSlot, number>>,
    newElos?: Partial<Record<PlayerSlot, number>>
  ) {
    if (newElos) {
      this.playerElos = { ...this.playerElos, ...newElos };
    }
    if (eloDeltas && typeof eloDeltas[this.mySlot] === 'number') {
      this.eloDelta = eloDeltas[this.mySlot] ?? null;
    }
    this.emitHud();
  }

  public leaveOnlineGame() {
    this.resetReplayBuffer();
    this.isOnline = false;
    this.isQuickMatch = false;
    this.playerElos = {};
    this.eloDelta = null;
    this.onSendCommand = null;
    this.onlineUnitTargets.clear();
    this.unitVisualFacing.clear();
    this.knownWasps.clear();
    this.waspExplosions = [];
    this.phase = 'TITLE_MENU';
    sound.stopBattleMusic();
    this.emitHud();
  }

  // ==================== REPLAY SYSTEM (NO FOG OF WAR) ====================
  private resetReplayBuffer() {
    this.isReplayMode = false;
    this.replayFrames = [];
    this.replayCaptureTimer = 0;
    this.replayCaptureInterval = 0.33;
    this.replayTime = 0;
    this.replayPlaying = false;
    this.replaySpeed = 1;
    this.replayCurrentUpgrades = {};
    this.replayPreLiveSnapshot = null;
    this.replayHudSyncTimer = 0;
  }

  private captureCurrentFrame(): ReplayFrame {
    const playerStats: ReplayFrame['playerStats'] = {};
    const playerUpgrades: ReplayFrame['playerUpgrades'] = {};
    for (const pl of this.sim.players) {
      playerStats[pl.id] = {
        alive: pl.alive,
        minerals: Math.floor(pl.minerals),
        supplyUsed: pl.supplyUsed,
        supplyCap: pl.supplyCap,
      };
      playerUpgrades[pl.id] = { ...pl.upgrades };
    }
    return {
      time: this.sim.timeElapsed,
      playerStats,
      playerUpgrades,
      units: this.sim.units.map((u) => ({
        id: u.id,
        defId: u.defId,
        owner: u.owner,
        race: u.race,
        x: u.x,
        y: u.y,
        vx: u.vx,
        vy: u.vy,
        facing: u.facing,
        hp: u.hp,
        maxHp: u.maxHp,
        shield: u.shield,
        maxShield: u.maxShield,
        poisonTimer: u.poisonTimer,
        poisonDps: u.poisonDps,
        slowTimer: u.slowTimer,
        order: u.order,
        isWorking: u.isWorking,
        carryingAmount: u.carryingAmount,
        attackTimer: u.attackTimer,
        attackAnimTimer: u.attackAnimTimer,
        attackAnimDuration: u.attackAnimDuration,
        attackTargetX: u.attackTargetX,
        attackTargetY: u.attackTargetY,
        lastAttackKind: u.lastAttackKind,
        isCharging: Boolean(u.isCharging),
        healEnergy: u.healEnergy ?? 100,
        healAnimTimer: u.healAnimTimer ?? 0,
        healTargets: u.healTargets ? u.healTargets.map((t) => ({ ...t })) : undefined,
        leapTimer: u.leapTimer ?? 0,
        leapDuration: u.leapDuration ?? 0.44,
        leapKind: u.leapKind,
        abilityTimer: u.abilityTimer,
        ability2Timer: u.ability2Timer ?? 0,
        cocoonTimer: u.cocoonTimer ?? 0,
        cocoonMaxTimer: u.cocoonMaxTimer ?? 0,
        dazedTimer: u.dazedTimer ?? 0,
        dazeChannelTimer: u.dazeChannelTimer ?? 0,
        nectarBuffed: Boolean(u.nectarBuffed),
        cloakTimer: u.cloakTimer,
        cloakMaxTimer: u.cloakMaxTimer,
        flightTimer: u.flightTimer ?? 0,
        isBurrowed: u.isBurrowed,
        burrowState: u.burrowState,
        burrowTimer: u.burrowTimer ?? 0,
        siegeState: u.siegeState,
        siegeTimer: u.siegeTimer ?? 0,
        roarBuffTimer: u.roarBuffTimer,
        roarAnimTimer: u.roarAnimTimer ?? 0,
        attackWindupTimer: u.attackWindupTimer ?? 0,
        disabledTimer: u.disabledTimer ?? 0,
        spikes: u.spikes ?? 16,
        spikeRegenTimer: u.spikeRegenTimer ?? 0,
        sprayAnimTimer: u.sprayAnimTimer ?? 0,
        cargoUnitIds: [...u.cargoUnitIds],
        transportId: u.transportId ?? null,
        animTime: u.animTime,
        hitFlashTimer: u.hitFlashTimer,
        shieldFlashTimer: u.shieldFlashTimer,
        kills: u.kills,
      })),
      buildings: this.sim.buildings.map((b) => ({
        ...b,
        queue: b.queue.map((q) => ({ ...q })),
        upgradeQueue: b.upgradeQueue.map((q) => ({ ...q })),
      })),
      projectiles: this.sim.projectiles.map((p) => ({
        ...p,
        hitBuildingIds: p.hitBuildingIds ? [...p.hitBuildingIds] : undefined,
      })),
      scorches: this.sim.scorches.map((s) => ({ ...s })),
      groundEffects: this.sim.groundEffects.map((ge) => ({ ...ge })),
      resourceAmounts: this.map.resources.map((r) => [r.id, r.amount]),
      obstacleHps: (this.map.obstacles ?? []).map((o) => [o.id, o.hp]),
      playerBuiltBridges: Array.from(this.map.playerBuiltBridges),
      announcement: this.announcementMessage,
    };
  }

  private maybeRecordReplayFrame(dt: number) {
    if (this.phase !== 'PLAYING' || this.isReplayMode) return;
    this.replayCaptureTimer += dt;
    if (this.replayCaptureTimer >= this.replayCaptureInterval) {
      this.replayCaptureTimer = 0;
      this.recordReplayFrame(false);
    }
  }

  private recordReplayFrame(force: boolean) {
    if (this.isReplayMode) return;
    const t = this.sim.timeElapsed;
    const last = this.replayFrames[this.replayFrames.length - 1];
    if (last && Math.abs(last.time - t) < 0.04) {
      if (force) {
        this.replayFrames[this.replayFrames.length - 1] = this.captureCurrentFrame();
      }
      return;
    }
    this.replayFrames.push(this.captureCurrentFrame());
    if (this.replayFrames.length > 4800) {
      const compacted: ReplayFrame[] = [this.replayFrames[0]];
      for (let i = 1; i < this.replayFrames.length - 1; i += 2) {
        compacted.push(this.replayFrames[i]);
      }
      compacted.push(this.replayFrames[this.replayFrames.length - 1]);
      this.replayFrames = compacted;
      this.replayCaptureInterval = Math.min(2.0, this.replayCaptureInterval * 1.6);
    }
  }

  public getReplayDuration(): number {
    if (this.replayFrames.length === 0) return 0;
    return this.replayFrames[this.replayFrames.length - 1].time;
  }

  private buildSimUnitFromReplaySnap(
    snap: ReplayUnitSnap,
    nextSnap?: ReplayUnitSnap,
    alpha = 0
  ): Unit {
    let x = snap.x;
    let y = snap.y;
    let facing = snap.facing;
    let vx = snap.vx;
    let vy = snap.vy;
    let animTime = snap.animTime;
    if (nextSnap && alpha > 0 && Math.hypot(nextSnap.x - snap.x, nextSnap.y - snap.y) < 120) {
      x = snap.x + (nextSnap.x - snap.x) * alpha;
      y = snap.y + (nextSnap.y - snap.y) * alpha;
      vx = snap.vx + (nextSnap.vx - snap.vx) * alpha;
      vy = snap.vy + (nextSnap.vy - snap.vy) * alpha;
      animTime = snap.animTime + (nextSnap.animTime - snap.animTime) * alpha;
      const dAng = Math.atan2(Math.sin(nextSnap.facing - snap.facing), Math.cos(nextSnap.facing - snap.facing));
      facing = snap.facing + dAng * alpha;
    }
    return {
      id: snap.id,
      defId: snap.defId,
      owner: snap.owner,
      race: snap.race,
      x,
      y,
      vx,
      vy,
      facing,
      hp: snap.hp,
      maxHp: snap.maxHp,
      shield: snap.shield,
      maxShield: snap.maxShield,
      lastDamagedAt: 0,
      lastAttackerId: null,
      lastAttackedAt: 0,
      poisonTimer: snap.poisonTimer,
      poisonDps: snap.poisonDps,
      poisonSourceOwner: null,
      slowTimer: snap.slowTimer,
      order: snap.order,
      targetX: x,
      targetY: y,
      targetEntityId: null,
      targetResourceId: null,
      buildQueue: [],
      pendingBuildSite: null,
      isWorking: snap.isWorking,
      bridgeTx: 0,
      bridgeTy: 0,
      carryingAmount: snap.carryingAmount,
      harvestTimer: 0,
      attackTimer: snap.attackTimer,
      attackAnimTimer: snap.attackAnimTimer,
      attackAnimDuration: snap.attackAnimDuration || 0.24,
      attackTargetX: snap.attackTargetX,
      attackTargetY: snap.attackTargetY,
      lastAttackKind: snap.lastAttackKind,
      healTimer: 0,
      healActiveTimer: 0,
      healRestTimer: 0,
      healEnergy: snap.healEnergy,
      healAnimTimer: snap.healAnimTimer,
      healTargets: snap.healTargets ? snap.healTargets.map((t) => ({ ...t })) : undefined,
      abilityTimer: snap.abilityTimer,
      ability2Timer: snap.ability2Timer,
      cocoonTimer: snap.cocoonTimer,
      cocoonMaxTimer: snap.cocoonMaxTimer,
      dazedTimer: snap.dazedTimer,
      dazeChannelTimer: snap.dazeChannelTimer ?? 0,
      nectarBuffed: snap.nectarBuffed,
      cloakTimer: snap.cloakTimer,
      cloakMaxTimer: snap.cloakMaxTimer,
      flightTimer: snap.flightTimer,
      isBurrowed: snap.isBurrowed,
      burrowState: snap.burrowState ?? (snap.isBurrowed ? 'burrowed' : 'none'),
      burrowTimer: snap.burrowTimer ?? 0,
      siegeState: snap.siegeState ?? 'none',
      siegeTimer: snap.siegeTimer ?? 0,
      roarBuffTimer: snap.roarBuffTimer,
      roarAnimTimer: snap.roarAnimTimer,
      attackWindupTimer: snap.attackWindupTimer,
      chargeReady: false,
      isCharging: snap.isCharging,
      cargoUnitIds: [...snap.cargoUnitIds],
      transportId: snap.transportId ?? null,
      animTime,
      hitFlashTimer: snap.hitFlashTimer,
      shieldFlashTimer: snap.shieldFlashTimer,
      kills: snap.kills,
      path: [],
      pathTimer: 0,
      leapTimer: snap.leapTimer,
      leapDuration: snap.leapDuration,
      leapKind: snap.leapKind,
      disabledTimer: snap.disabledTimer,
      spikes: snap.spikes,
      spikeRegenTimer: snap.spikeRegenTimer,
      sprayAnimTimer: snap.sprayAnimTimer,
    };
  }

  private applyReplayFrameData(f0: ReplayFrame, f1?: ReplayFrame, alpha = 0) {
    const nextUnitMap = new Map<number, ReplayUnitSnap>();
    if (f1 && alpha > 0) {
      for (const u of f1.units) nextUnitMap.set(u.id, u);
    }
    this.sim.units = f0.units.map((u) =>
      this.buildSimUnitFromReplaySnap(u, nextUnitMap.get(u.id), alpha)
    );
    this.sim.buildings = f0.buildings.map((b) => ({
      ...b,
      queue: b.queue.map((q) => ({ ...q })),
      upgradeQueue: b.upgradeQueue.map((q) => ({ ...q })),
    }));
    const nextProjMap = new Map<number, Projectile>();
    if (f1 && alpha > 0) {
      for (const p of f1.projectiles) nextProjMap.set(p.id, p);
    }
    this.sim.projectiles = f0.projectiles.map((p) => {
      const np = nextProjMap.get(p.id);
      if (np && alpha > 0) {
        return {
          ...p,
          x: p.x + (np.x - p.x) * alpha,
          y: p.y + (np.y - p.y) * alpha,
          progress: p.progress + (np.progress - p.progress) * alpha,
          hitBuildingIds: p.hitBuildingIds ? [...p.hitBuildingIds] : undefined,
        };
      }
      return {
        ...p,
        hitBuildingIds: p.hitBuildingIds ? [...p.hitBuildingIds] : undefined,
      };
    });
    this.sim.scorches = f0.scorches.map((s) => ({ ...s }));
    this.sim.groundEffects = f0.groundEffects.map((ge) => ({ ...ge }));

    const amountMap = new Map<number, number>(f0.resourceAmounts);
    for (const r of this.map.resources) {
      const amt = amountMap.get(r.id);
      if (amt !== undefined) {
        r.amount = amt;
        const idx = r.ty * this.mapTiles + r.tx;
        if (r.amount <= 0) {
          this.map.blocked[idx] = 0;
          this.map.buildingBlocked[idx] = 0;
        }
      }
    }

    if (f0.obstacleHps) {
      const obsHpMap = new Map<number, number>(f0.obstacleHps);
      const restored: MapObstacle[] = [];
      for (const baseObs of this.initialMapObstacles) {
        const hp = obsHpMap.get(baseObs.id) ?? 0;
        const alive = hp > 0;
        for (let dy = 0; dy < baseObs.tileHeight; dy++) {
          for (let dx = 0; dx < baseObs.tileWidth; dx++) {
            const idx = (baseObs.ty + dy) * this.mapTiles + (baseObs.tx + dx);
            if (alive) {
              this.map.blocked[idx] = 1;
              this.map.buildingBlocked[idx] = 1;
            } else {
              const tile = this.map.tiles[idx];
              this.map.blocked[idx] = tile === 2 || tile === 3 ? 1 : 0;
              this.map.buildingBlocked[idx] = tile === 2 ? 1 : 0;
            }
          }
        }
        if (alive) {
          restored.push({ ...baseObs, hp, hitFlashTimer: 0 });
        }
      }
      this.map.obstacles = restored;
    }

    const frameBridges = new Set(f0.playerBuiltBridges);
    for (const idx of frameBridges) {
      if (!this.map.playerBuiltBridges.has(idx)) {
        this.map.tiles[idx] = 4;
        this.map.blocked[idx] = 0;
        this.map.buildingBlocked[idx] = 0;
        this.map.playerBuiltBridges.add(idx);
      }
    }
    for (const idx of [...this.map.playerBuiltBridges]) {
      if (!frameBridges.has(idx)) {
        this.map.tiles[idx] = 3;
        this.map.blocked[idx] = 1;
        this.map.buildingBlocked[idx] = 0;
        this.map.playerBuiltBridges.delete(idx);
      }
    }
    this.syncBridgesToTerrain();

    recomputeGateMasks(this.map, this.sim.buildings, this.mapTiles);
    recomputeBuildingGrid(
      this.map,
      this.sim.buildings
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

    this.replayCurrentUpgrades = {};
    for (const pl of this.sim.players) {
      const st = f0.playerStats[pl.id];
      if (st) {
        pl.alive = st.alive;
        pl.minerals = st.minerals;
        pl.supplyUsed = st.supplyUsed;
        pl.supplyCap = st.supplyCap;
      }
      const upgs = f0.playerUpgrades[pl.id];
      if (upgs) {
        pl.upgrades = { ...upgs };
        this.replayCurrentUpgrades[pl.id] = { ...upgs };
      }
    }
    this.sim.timeElapsed = f1 ? f0.time + (f1.time - f0.time) * alpha : f0.time;
    this.announcementMessage = f0.announcement;

    const aliveUnitSet = new Set(this.sim.units.filter((u) => !u.transportId).map((u) => u.id));
    this.selectedUnitIds = this.selectedUnitIds.filter((id) => aliveUnitSet.has(id));
    const aliveBuildingSet = new Set(this.sim.buildings.map((b) => b.id));
    this.selectedBuildingIds = this.selectedBuildingIds.filter((id) => aliveBuildingSet.has(id));
  }

  private applyReplayAt(targetSec: number) {
    const frames = this.replayFrames;
    if (frames.length === 0) return;
    const t = Math.max(0, Math.min(frames[frames.length - 1].time, targetSec));
    let lo = 0;
    let hi = frames.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (frames[mid].time <= t) lo = mid;
      else hi = mid - 1;
    }
    const f0 = frames[lo];
    const f1 = frames[lo + 1];
    if (!f1 || f1.time <= f0.time) {
      this.applyReplayFrameData(f0);
      return;
    }
    const alpha = Math.max(0, Math.min(1, (t - f0.time) / (f1.time - f0.time)));
    this.applyReplayFrameData(f0, f1, alpha);
  }

  public startReplay() {
    if (this.replayFrames.length < 2) return;
    this.replayPrePhase = this.phase === 'VICTORY' || this.phase === 'DEFEAT' ? this.phase : 'VICTORY';
    this.replayPreLiveSnapshot = this.captureCurrentFrame();
    this.isReplayMode = true;
    this.replayPlaying = true;
    this.replaySpeed = 1;
    this.replayTime = 0;
    this.replayHudSyncTimer = 0;
    this.commandMode = 'normal';
    this.pendingBuildDefId = null;
    this.buildMenuCategory = null;
    this.sandboxSpawnTarget = null;
    this.alertMessage = null;
    this.alertTimer = 0;
    this.particles = [];
    this.floatingTexts = [];
    this.unitVisualFacing.clear();
    this.knownWasps.clear();
    this.waspExplosions = [];
    this.selectedUnitIds = [];
    this.selectedBuildingIds = [];
    this.applyReplayAt(0);
    const hq = this.sim.buildings.find((b) => b.owner === this.mySlot && BUILDING_DEFS[b.defId]?.isHq) ?? this.sim.buildings[0];
    if (hq) {
      this.centerCameraOn(hq.x, hq.y);
    }
    this.phase = 'PLAYING';
    this.emitHud();
  }

  public exitReplay() {
    if (!this.isReplayMode) return;
    this.isReplayMode = false;
    this.replayPlaying = false;
    this.replayCurrentUpgrades = {};
    this.particles = [];
    this.floatingTexts = [];
    this.unitVisualFacing.clear();
    this.knownWasps.clear();
    this.waspExplosions = [];
    this.selectedUnitIds = [];
    this.selectedBuildingIds = [];
    if (this.replayPreLiveSnapshot) {
      this.applyReplayFrameData(this.replayPreLiveSnapshot);
      this.replayPreLiveSnapshot = null;
    }
    this.phase = this.replayPrePhase;
    this.emitHud();
  }

  public toggleReplayPlay() {
    if (!this.isReplayMode) return;
    const dur = this.getReplayDuration();
    if (!this.replayPlaying && this.replayTime >= dur - 0.05) {
      this.replayTime = 0;
      this.applyReplayAt(0);
    }
    this.replayPlaying = !this.replayPlaying;
    this.emitHud();
  }

  public setReplaySpeed(speed: number) {
    if (!this.isReplayMode) return;
    this.replaySpeed = speed;
    this.emitHud();
  }

  public seekReplay(sec: number) {
    if (!this.isReplayMode) return;
    const dur = this.getReplayDuration();
    this.replayTime = Math.max(0, Math.min(dur, sec));
    this.applyReplayAt(this.replayTime);
    this.updateUnitVisuals(0.016);
    this.emitHud();
  }

  public uiJumpToPlayer(slot: PlayerSlot) {
    if (!this.noFog) return;
    const targetB =
      this.sim.buildings.find((b) => b.owner === slot && BUILDING_DEFS[b.defId]?.isHq) ??
      this.sim.buildings.find((b) => b.owner === slot);
    if (targetB) {
      this.centerCameraOn(targetB.x, targetB.y);
      return;
    }
    const targetU = this.sim.units.find((u) => u.owner === slot && u.hp > 0);
    if (targetU) {
      this.centerCameraOn(targetU.x, targetU.y);
    }
  }

  public applyOnlineSnapshot(snap: OnlineStateSnapshot) {
    if (!this.isOnline) return;
    this.sim.timeElapsed = snap.timeElapsed;
    this.sim.winnerSlot = snap.winnerSlot;
    this.sim.winnerTeam = snap.winnerTeam ?? null;
    this.sim.matchEnded = snap.phase === 'VICTORY' || snap.phase === 'DEFEAT';
    this.sim.players = snap.players;
    this.rivalCount = Math.max(1, Math.min(3, snap.players.length - 1)) as 1 | 2 | 3;

    const existingUnits = new Map<number, Unit>();
    for (const u of this.sim.units) {
      existingUnits.set(u.id, u);
    }

    const nextTargets = new Map<number, { x: number; y: number }>();
    const nextUnits: Unit[] = [];
    for (const dto of snap.units) {
      const prev = existingUnits.get(dto.id);
      const jumpDist = prev ? Math.hypot(dto.x - prev.x, dto.y - prev.y) : 999;
      const keepPos = prev && jumpDist < 72;
      nextTargets.set(dto.id, { x: dto.x, y: dto.y });

      nextUnits.push({
        id: dto.id,
        defId: dto.defId,
        owner: dto.owner,
        race: dto.race,
        x: keepPos ? prev.x : dto.x,
        y: keepPos ? prev.y : dto.y,
        vx: dto.vx,
        vy: dto.vy,
        facing: dto.facing,
        hp: dto.hp,
        maxHp: dto.maxHp,
        shield: dto.shield,
        maxShield: dto.maxShield,
        lastDamagedAt: 0,
        lastAttackerId: null,
        lastAttackedAt: 0,
        poisonTimer: dto.poisonTimer,
        poisonDps: dto.poisonDps,
        poisonSourceOwner: null,
        slowTimer: dto.slowTimer,
        order: dto.order,
        onlyAttackWorkers: dto.onlyAttackWorkers ? true : undefined,
        targetX: dto.x,
        targetY: dto.y,
        targetEntityId: null,
        targetResourceId: null,
        buildQueue: dto.buildQueue ? dto.buildQueue.map((q) => ({ ...q })) : [],
        pendingBuildSite: dto.pendingBuildSite ? { ...dto.pendingBuildSite, cost: 0 } : null,
        isWorking: dto.isWorking,
        bridgeTx: 0,
        bridgeTy: 0,
        carryingAmount: dto.carryingAmount,
        harvestTimer: 0,
        attackTimer: dto.attackTimer ?? Math.max(0, (prev?.attackTimer ?? 0) - 0.05),
        attackAnimTimer:
          dto.attackAnimTimer > (prev?.attackAnimTimer ?? 0) + 0.04
            ? dto.attackAnimTimer
            : prev && prev.attackAnimTimer > 0
            ? prev.attackAnimTimer
            : dto.attackAnimTimer,
        attackAnimDuration: dto.attackAnimDuration || 0.24,
        lastAttackKind: dto.lastAttackKind,
        isCharging: Boolean(dto.isCharging),
        healEnergy: dto.healEnergy ?? 100,
        healAnimTimer: dto.healAnimTimer ?? 0,
        healTargets: dto.healTargets,
        leapTimer: dto.leapTimer ?? 0,
        leapDuration: dto.leapDuration ?? 0.44,
        leapKind: dto.leapKind,
        healTimer: 0,
        healActiveTimer: 0,
        healRestTimer: 0,
        abilityTimer: dto.abilityTimer,
        ability2Timer: dto.ability2Timer ?? 0,
        cocoonTimer: dto.cocoonTimer ?? 0,
        cocoonMaxTimer: dto.cocoonMaxTimer ?? 0,
        dazedTimer: dto.dazedTimer ?? 0,
        dazeChannelTimer: dto.dazeChannelTimer ?? 0,
        nectarBuffed: Boolean(dto.nectarBuffed),
        cloakTimer: dto.cloakTimer,
        cloakMaxTimer: dto.cloakMaxTimer,
        flightTimer: dto.flightTimer ?? 0,
        isBurrowed: dto.isBurrowed,
        burrowState: dto.burrowState ?? (dto.isBurrowed ? 'burrowed' : 'none'),
        burrowTimer: dto.burrowTimer ?? 0,
        siegeState: dto.siegeState ?? 'none',
        siegeTimer: dto.siegeTimer ?? 0,
        roarBuffTimer: dto.roarBuffTimer,
        roarAnimTimer: dto.roarAnimTimer ?? 0,
        attackWindupTimer: dto.attackWindupTimer ?? 0,
        disabledTimer: dto.disabledTimer ?? 0,
        spikes: dto.spikes ?? 16,
        spikeRegenTimer: dto.spikeRegenTimer ?? 0,
        sprayAnimTimer: dto.sprayAnimTimer ?? 0,
        cargoUnitIds: dto.cargoUnitIds ? [...dto.cargoUnitIds] : [],
        transportId: dto.transportId ?? null,
        chargeReady: false,
        animTime: prev ? prev.animTime : dto.animTime,
        hitFlashTimer: dto.hitFlashTimer,
        shieldFlashTimer: dto.shieldFlashTimer,
        kills: dto.kills,
        path: [],
        pathTimer: 0,
      });
    }
    const prevBuildings = new Map<number, Building>();
    for (const pb of this.sim.buildings) prevBuildings.set(pb.id, pb);
    this.onlineUnitTargets = nextTargets;
    this.sim.units = nextUnits;
    this.sim.buildings = snap.buildings.map((sb) => {
      const prevB = prevBuildings.get(sb.id);
      const srvAtk = sb.attackAnimTimer ?? 0;
      const prevAtk = prevB?.attackAnimTimer ?? 0;
      const srvWind = sb.attackWindupTimer ?? 0;
      const prevWind = prevB?.attackWindupTimer ?? 0;
      return {
        ...sb,
        upgradeQueue: (sb.upgradeQueue ?? []).map((q) => ({ ...q })),
        attackAnimTimer: srvAtk > prevAtk + 0.04 ? srvAtk : prevAtk > 0 ? prevAtk : srvAtk,
        attackWindupTimer: srvWind > prevWind + 0.04 ? srvWind : srvWind > 0 ? Math.min(srvWind, prevWind || srvWind) : 0,
      };
    });
    this.sim.projectiles = snap.projectiles;
    this.sim.scorches = snap.scorches;
    this.sim.groundEffects = snap.groundEffects ?? [];

    const amountMap = new Map<number, number>(snap.resources);
    for (const r of this.map.resources) {
      const amt = amountMap.get(r.id);
      if (amt !== undefined) {
        r.amount = amt;
        const idx = r.ty * this.mapTiles + r.tx;
        if (r.amount <= 0) {
          this.map.blocked[idx] = 0;
          this.map.buildingBlocked[idx] = 0;
        }
      }
    }

    if (snap.obstacles) {
      const obsMap = new Map<number, { hp: number; flash: number }>();
      for (const [id, hp, flash] of snap.obstacles) {
        obsMap.set(id, { hp, flash });
      }
      const nextObstacles: MapObstacle[] = [];
      for (const obs of this.map.obstacles ?? []) {
        const st = obsMap.get(obs.id);
        if (!st || st.hp <= 0) {
          for (let dy = 0; dy < obs.tileHeight; dy++) {
            for (let dx = 0; dx < obs.tileWidth; dx++) {
              const idx = (obs.ty + dy) * this.mapTiles + (obs.tx + dx);
              const tile = this.map.tiles[idx];
              this.map.blocked[idx] = tile === 2 || tile === 3 ? 1 : 0;
              this.map.buildingBlocked[idx] = tile === 2 ? 1 : 0;
            }
          }
          for (let k = 0; k < 14; k++) {
            if (this.particles.length < 240) {
              this.particles.push({
                x: obs.x + (Math.random() - 0.5) * 26,
                y: obs.y + (Math.random() - 0.5) * 26,
                vx: (Math.random() - 0.5) * 140,
                vy: (Math.random() - 0.5) * 140 - 10,
                size: 3.4 + Math.random() * 3.0,
                color: k % 3 === 0 ? '#78716c' : k % 3 === 1 ? '#a8a29e' : '#4d7c0f',
                alpha: 0.95,
                life: 0.45 + Math.random() * 0.25,
                maxLife: 0.7,
                kind: 'smoke',
              });
            }
          }
        } else {
          obs.hp = st.hp;
          obs.hitFlashTimer = st.flash;
          nextObstacles.push(obs);
        }
      }
      this.map.obstacles = nextObstacles;
    }

    // Rebuild building collision tiles for client-side placement ghost accuracy
    // (Keep terrain blocks intact; sync player bridges first)
    const serverBridges = new Set(snap.playerBuiltBridges);
    for (const idx of serverBridges) {
      if (!this.map.playerBuiltBridges.has(idx)) {
        this.map.tiles[idx] = 4;
        this.map.blocked[idx] = 0;
        this.map.buildingBlocked[idx] = 0;
        this.map.playerBuiltBridges.add(idx);
      }
    }
    for (const idx of [...this.map.playerBuiltBridges]) {
      if (!serverBridges.has(idx)) {
        this.map.tiles[idx] = 3;
        this.map.blocked[idx] = 1;
        this.map.buildingBlocked[idx] = 0;
        this.map.playerBuiltBridges.delete(idx);
      }
    }
    this.syncBridgesToTerrain();

    recomputeGateMasks(this.map, this.sim.buildings, this.mapTiles);
    recomputeBuildingGrid(
      this.map,
      this.sim.buildings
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

    decodeUint8Base64(snap.fogB64, this.map.fog);
    if (snap.creepB64) {
      decodeUint8Base64(snap.creepB64, this.map.creep);
    }

    const nextCountdown = snap.startCountdown ?? 0;
    this.sim.startCountdown = nextCountdown;
    const nextCdDigit = Math.ceil(nextCountdown);
    if (nextCdDigit !== this.prevCountdownDigit) {
      if (nextCdDigit > 0) {
        sound.countdownTick(nextCdDigit);
      } else if (this.prevCountdownDigit > 0) {
        sound.countdownGo();
        this.goBannerTimer = 0.75;
      }
      this.prevCountdownDigit = nextCdDigit;
    }

    for (const pt of snap.particles) {
      if (this.particles.length < 240) this.particles.push(pt);
    }
    for (const ft of snap.floatingTexts) {
      this.floatingTexts.push(ft);
    }
    this.playSoundEvents(snap.sounds);
    if (snap.alert) {
      this.showAlert(snap.alert.message);
      if (snap.alert.x !== undefined && snap.alert.y !== undefined) {
        this.lastAlertLocation = { x: snap.alert.x, y: snap.alert.y };
      }
    }
    if (snap.announcement) {
      this.showAnnouncement(snap.announcement);
    }
    if (snap.shake) {
      this.triggerShake(snap.shake.duration, snap.shake.intensity);
    }

    const aliveUnitSet = new Set(this.sim.units.filter((u) => !u.transportId).map((u) => u.id));
    this.selectedUnitIds = this.selectedUnitIds.filter((id) => aliveUnitSet.has(id));
    const aliveBuildingSet = new Set(this.sim.buildings.map((b) => b.id));
    this.selectedBuildingIds = this.selectedBuildingIds.filter((id) => aliveBuildingSet.has(id));

    if (snap.phase === 'VICTORY' || snap.phase === 'DEFEAT') {
      if (!this.isReplayMode) {
        this.recordReplayFrame(true);
        this.phase = snap.phase;
        sound.stopBattleMusic();
      }
    } else if (!this.isReplayMode && this.phase !== 'PAUSED' && this.phase !== 'TITLE_MENU') {
      this.phase = 'PLAYING';
    }

    this.emitHud();
  }

  private playSoundEvents(sounds: SimSoundEvent[]) {
    for (const s of sounds) {
      switch (s.kind) {
        case 'attack':
          sound.attack(s.style ?? 'melee', s.defId);
          break;
        case 'unitAttack':
          if (s.defId) {
            sound.unitAttack(s.defId, s.style);
          } else {
            sound.attack(s.style ?? 'melee');
          }
          break;
        case 'unitProduce':
          if (s.defId) {
            sound.unitProduce(s.defId, s.race);
          } else {
            sound.buildComplete(s.race ?? 'mammals');
          }
          break;
        case 'unitDeath':
          if (s.defId) {
            sound.unitDeath(s.defId, s.race);
          } else {
            sound.explosion(Boolean(s.heavy));
          }
          break;
        case 'explosion':
          sound.explosion(Boolean(s.heavy));
          break;
        case 'buildComplete':
          sound.buildComplete(s.race ?? 'mammals');
          break;
        case 'buildPlace':
          sound.buildPlace();
          break;
        case 'researchStart':
          sound.researchStart(s.race ?? 'mammals');
          break;
        case 'researchComplete':
          sound.researchComplete(s.race ?? 'mammals');
          break;
        case 'alert':
          sound.alert();
          break;
        case 'victory':
          sound.victory(Boolean(s.won));
          break;
        case 'order':
          sound.order(s.orderKind ?? 'move', s.race ?? 'mammals');
          break;
        case 'error':
          sound.error();
          break;
      }
    }
  }

  private drainActiveEvents() {
    if (this.sim.isSandbox) {
      for (const pl of this.sim.players) {
        this.consumeEvents(this.sim.drainEventsFor(pl.id));
      }
      return;
    }
    this.consumeEvents(this.sim.drainEventsFor(this.mySlot));
  }

  private dispatchCommand(cmd: PlayerCommand) {
    if (!this.isReplayMode && this.sim.startCountdown > 0 && cmd.type !== 'surrender') return;
    if (this.isTutorialActive() && !this.isTutorialFreePlay() && cmd.type !== 'surrender') {
      if (this.tutorialStep === 'build_warren' && cmd.type === 'placeBuilding' && cmd.defId === 'm_supply') {
        // allowed
      } else if (this.tutorialStep === 'build_wolf_den' && cmd.type === 'placeBuilding' && cmd.defId === 'm_barracks') {
        // allowed
      } else if (this.tutorialStep === 'press_qf' && (cmd.type === 'attackMove' || cmd.type === 'attackTarget')) {
        // allowed
      } else if (this.tutorialStep === 'train_beaver' && cmd.type === 'trainUnit' && cmd.unitDefId === 'm_beaver') {
        // allowed
      } else if (this.tutorialStep === 'train_wolf' && cmd.type === 'trainUnit' && cmd.unitDefId === 'm_wolf') {
        // allowed
      } else {
        this.warnTutorialLocked();
        return;
      }
    }
    if (this.isOnline) {
      this.onSendCommand?.(cmd);
      return;
    }
    if (this.sim.isSandbox) {
      if (cmd.type === 'boardElephant') {
        const el = this.sim.units.find((x) => x.id === cmd.elephantId);
        if (el) {
          const sameTeamIds = cmd.unitIds.filter((id) =>
            this.sim.units.some((u) => u.id === id && u.owner === el.owner)
          );
          if (sameTeamIds.length > 0) {
            this.sim.applyCommand(el.owner, { ...cmd, unitIds: sameTeamIds });
          }
        }
      } else if (cmd.type === 'unloadElephant') {
        const byOwner = new Map<PlayerSlot, number[]>();
        for (const eid of cmd.elephantIds) {
          const el = this.sim.units.find((x) => x.id === eid && x.defId === 'm_elephant');
          if (!el) continue;
          const arr = byOwner.get(el.owner) ?? [];
          arr.push(eid);
          byOwner.set(el.owner, arr);
        }
        for (const [owner, elephantIds] of byOwner) {
          this.sim.applyCommand(owner, { ...cmd, elephantIds });
        }
      } else if (cmd.type === 'boardSightPost') {
        const sp = this.sim.buildings.find((b) => b.id === cmd.buildingId);
        if (sp) {
          const sameTeamIds = cmd.unitIds.filter((id) =>
            this.sim.units.some((u) => u.id === id && u.owner === sp.owner)
          );
          if (sameTeamIds.length > 0) {
            this.sim.applyCommand(sp.owner, { ...cmd, unitIds: sameTeamIds });
          }
        }
      } else if ('unitIds' in cmd && Array.isArray(cmd.unitIds)) {
        const byOwner = new Map<PlayerSlot, number[]>();
        for (const id of cmd.unitIds) {
          const u = this.sim.units.find((x) => x.id === id);
          if (!u) continue;
          const arr = byOwner.get(u.owner) ?? [];
          arr.push(id);
          byOwner.set(u.owner, arr);
        }
        for (const [owner, unitIds] of byOwner) {
          this.sim.applyCommand(owner, { ...cmd, unitIds });
        }
      } else if (cmd.type === 'placeBuilding') {
        const w = this.sim.units.find((u) => cmd.workerIds.includes(u.id));
        this.sim.applyCommand(w?.owner ?? this.mySlot, cmd);
      } else if (cmd.type === 'deconstructBuilding') {
        const b = this.sim.buildings.find((x) => x.id === cmd.buildingId);
        const byOwner = new Map<PlayerSlot, number[]>();
        for (const id of cmd.unitIds) {
          const u = this.sim.units.find((x) => x.id === id);
          if (!u) continue;
          const arr = byOwner.get(u.owner) ?? [];
          arr.push(id);
          byOwner.set(u.owner, arr);
        }
        const targetOwner = b?.owner ?? byOwner.keys().next().value ?? this.mySlot;
        const unitIdsForOwner = byOwner.get(targetOwner) ?? cmd.unitIds;
        this.sim.applyCommand(targetOwner, { ...cmd, unitIds: unitIdsForOwner });
      } else if ('buildingId' in cmd && typeof cmd.buildingId === 'number') {
        const b = this.sim.buildings.find((x) => x.id === cmd.buildingId);
        this.sim.applyCommand(b?.owner ?? this.mySlot, cmd);
      } else if (cmd.type === 'tunnelTeleport') {
        const b = this.sim.buildings.find((x) => x.id === cmd.destBuildingId);
        this.sim.applyCommand(b?.owner ?? this.mySlot, cmd);
      } else {
        this.sim.applyCommand(this.mySlot, cmd);
      }
      this.drainActiveEvents();
      this.syncBridgesToTerrain();
      return;
    }
    this.sim.applyCommand(this.mySlot, cmd);
    this.drainActiveEvents();
    this.syncBridgesToTerrain();
  }

  private consumeEvents(ev: ReturnType<GameSimulation['drainEventsFor']>) {
    for (const pt of ev.particles) {
      if (this.particles.length < 240) this.particles.push(pt);
    }
    for (const ft of ev.floatingTexts) {
      this.floatingTexts.push(ft);
    }
    this.playSoundEvents(ev.sounds);
    if (ev.alert) {
      this.showAlert(ev.alert.message);
      if (ev.alert.x !== undefined && ev.alert.y !== undefined) {
        this.lastAlertLocation = { x: ev.alert.x, y: ev.alert.y };
      }
    }
    if (ev.announcement) {
      this.showAnnouncement(ev.announcement);
    }
    if (ev.shake) {
      this.triggerShake(ev.shake.duration, ev.shake.intensity);
    }
  }

  private getMyPlayer() {
    return this.sim.getPlayer(this.mySlot) ?? this.sim.players[0];
  }

  private syncBridgesToTerrain() {
    const tiles = this.mapTiles;
    for (const idx of this.map.playerBuiltBridges) {
      if (!this.paintedBridges.has(idx)) {
        this.paintedBridges.add(idx);
        this.repaintTerrainTile(idx % tiles, Math.floor(idx / tiles));
      }
    }
    for (const idx of [...this.paintedBridges]) {
      if (!this.map.playerBuiltBridges.has(idx)) {
        this.paintedBridges.delete(idx);
        this.repaintTerrainTile(idx % tiles, Math.floor(idx / tiles));
      }
    }
  }

  private bakeTerrainCache() {
    const scale = 1.5;
    const tiles = this.mapTiles;
    const worldPx = this.worldSize;
    const areaScale = (tiles * tiles) / (MAP_TILES * MAP_TILES);
    const c = document.createElement('canvas');
    c.width = worldPx * scale;
    c.height = worldPx * scale;
    const g = c.getContext('2d')!;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';

    const S = TILE_SIZE * scale; // 48px at 1.5x
    const isDesert = this.mapId === 'canyon_pass';
    const isSnow = this.mapId === 'crimson_quarry';
    const isMidDarkGrass = this.mapId === 'split_isle';
    const isDarkGrass = this.mapId === 'ruined_grove' || this.mapId === 'sunken_swamp';

    // 1. Seamless continuous sunlit base (desert sand, winter snow, mid-dark Four Falls grass, deep woodland grass, or meadow grass)
    g.fillStyle = isDesert
      ? '#dfbe84'
      : isSnow
      ? '#e2edf5'
      : isMidDarkGrass
      ? '#61a455'
      : isDarkGrass
      ? '#538e4a'
      : '#6eb861';
    g.fillRect(0, 0, c.width, c.height);

    // 2. Smooth multi-tile organic turf / dune / snow drift swales across t === 1 cells
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        const idx = ty * tiles + tx;
        if (this.map.tiles[idx] === 1) {
          const cx = (tx + 0.5) * S;
          const cy = (ty + 0.5) * S;
          const rad = S * 1.18;
          const grad = g.createRadialGradient(cx, cy, S * 0.12, cx, cy, rad);
          if (isDesert) {
            grad.addColorStop(0, 'rgba(186, 134, 72, 0.36)');
            grad.addColorStop(0.55, 'rgba(198, 148, 84, 0.17)');
            grad.addColorStop(1, 'rgba(198, 148, 84, 0)');
          } else if (isSnow) {
            grad.addColorStop(0, 'rgba(164, 196, 224, 0.36)');
            grad.addColorStop(0.55, 'rgba(182, 210, 234, 0.18)');
            grad.addColorStop(1, 'rgba(182, 210, 234, 0)');
          } else if (isMidDarkGrass) {
            grad.addColorStop(0, 'rgba(58, 118, 48, 0.36)');
            grad.addColorStop(0.55, 'rgba(66, 128, 56, 0.18)');
            grad.addColorStop(1, 'rgba(66, 128, 56, 0)');
          } else if (isDarkGrass) {
            grad.addColorStop(0, 'rgba(46, 94, 38, 0.40)');
            grad.addColorStop(0.55, 'rgba(54, 106, 46, 0.20)');
            grad.addColorStop(1, 'rgba(54, 106, 46, 0)');
          } else {
            grad.addColorStop(0, 'rgba(72, 138, 60, 0.34)');
            grad.addColorStop(0.55, 'rgba(78, 146, 66, 0.16)');
            grad.addColorStop(1, 'rgba(78, 146, 66, 0)');
          }
          g.fillStyle = grad;
          g.beginPath();
          g.arc(cx, cy, rad, 0, Math.PI * 2);
          g.fill();
        }
      }
    }

    // Broad organic sunlit & dappled patches across continuous world coordinates
    const hash01 = (a: number, b: number, salt = 0) => {
      const h = Math.sin(a * 127.1 + b * 311.7 + salt * 74.7) * 43758.5453;
      return h - Math.floor(h);
    };
    const swaleCount = Math.round(420 * areaScale);
    for (let i = 0; i < swaleCount; i++) {
      const wx = hash01(i, 1, 11) * c.width;
      const wy = hash01(i, 2, 23) * c.height;
      const rx = 38 + hash01(i, 3, 31) * 78;
      const ry = rx * (isDesert ? 0.34 + hash01(i, 4, 41) * 0.22 : isSnow ? 0.48 + hash01(i, 4, 41) * 0.26 : 0.58 + hash01(i, 4, 41) * 0.3);
      const rot = isDesert ? (hash01(i, 5, 53) - 0.5) * 0.45 : isSnow ? (hash01(i, 5, 53) - 0.5) * 0.7 : hash01(i, 5, 53) * Math.PI;
      const light = i % 2 === 0;
      const grad = g.createRadialGradient(wx, wy, 4, wx, wy, rx);
      if (isDesert) {
        grad.addColorStop(0, light ? 'rgba(247, 226, 182, 0.24)' : 'rgba(168, 116, 58, 0.15)');
        grad.addColorStop(1, light ? 'rgba(247, 226, 182, 0)' : 'rgba(168, 116, 58, 0)');
      } else if (isSnow) {
        grad.addColorStop(0, light ? 'rgba(255, 255, 255, 0.42)' : 'rgba(176, 206, 232, 0.22)');
        grad.addColorStop(1, light ? 'rgba(255, 255, 255, 0)' : 'rgba(176, 206, 232, 0)');
      } else if (isMidDarkGrass) {
        grad.addColorStop(0, light ? 'rgba(132, 204, 114, 0.15)' : 'rgba(52, 108, 44, 0.16)');
        grad.addColorStop(1, light ? 'rgba(132, 204, 114, 0)' : 'rgba(52, 108, 44, 0)');
      } else if (isDarkGrass) {
        grad.addColorStop(0, light ? 'rgba(110, 174, 94, 0.15)' : 'rgba(40, 84, 34, 0.18)');
        grad.addColorStop(1, light ? 'rgba(110, 174, 94, 0)' : 'rgba(40, 84, 34, 0)');
      } else {
        grad.addColorStop(0, light ? 'rgba(154, 230, 133, 0.16)' : 'rgba(66, 132, 56, 0.14)');
        grad.addColorStop(1, light ? 'rgba(154, 230, 133, 0)' : 'rgba(66, 132, 56, 0)');
      }
      g.save();
      g.translate(wx, wy);
      g.rotate(rot);
      g.scale(1, ry / rx);
      g.fillStyle = grad;
      g.beginPath();
      g.arc(0, 0, rx, 0, Math.PI * 2);
      g.fill();
      g.restore();
    }

    // Subtle wind-carved sand ripple bands across Canyon Pass
    if (isDesert) {
      const rippleCount = Math.round(520 * areaScale);
      g.lineCap = 'round';
      for (let i = 0; i < rippleCount; i++) {
        const rx = 20 + hash01(i, 12, 71) * (c.width - 40);
        const ry = 20 + hash01(i, 13, 73) * (c.height - 40);
        const tx = Math.floor(rx / S);
        const ty = Math.floor(ry / S);
        if (tx < 0 || ty < 0 || tx >= tiles || ty >= tiles) continue;
        const t = this.map.tiles[ty * tiles + tx];
        if (t !== 0 && t !== 1) continue;
        const len = 24 + hash01(i, 14, 79) * 34;
        const arch = (hash01(i, 15, 83) - 0.5) * 9;
        g.strokeStyle = 'rgba(162, 110, 56, 0.18)';
        g.lineWidth = 2.0;
        g.beginPath();
        g.moveTo(rx - len * 0.5, ry + 1.2);
        g.quadraticCurveTo(rx, ry + arch + 1.2, rx + len * 0.5, ry + 1.2);
        g.stroke();
        g.strokeStyle = 'rgba(252, 236, 198, 0.28)';
        g.lineWidth = 1.4;
        g.beginPath();
        g.moveTo(rx - len * 0.5, ry - 0.5);
        g.quadraticCurveTo(rx, ry + arch - 0.5, rx + len * 0.5, ry - 0.5);
        g.stroke();
      }
    }

    // 3. Smooth Organic Non-Squared Water & Bridges (rounded bends + concave shoreline fillets, zero boxy grid corners)
    const isWater = (tx: number, ty: number) => {
      if (tx < 0 || ty < 0 || tx >= tiles || ty >= tiles) {
        // Let waterfall river mouths continue seamlessly to the map rim
        if (this.mapId === 'split_isle') {
          const nearNorth = ty < 0 && tx >= 34 && tx <= 37;
          const nearSouth = ty >= tiles && tx >= 34 && tx <= 37;
          const nearWest = tx < 0 && ty >= 34 && ty <= 37;
          const nearEast = tx >= tiles && ty >= 34 && ty <= 37;
          return nearNorth || nearSouth || nearWest || nearEast;
        }
        return false;
      }
      const t = this.map.tiles[ty * tiles + tx];
      return t === 3 || t === 4;
    };

    const drawUnifiedWaterShape = (tx: number, ty: number, inset: number, cornerRad: number) => {
      const hasN = isWater(tx, ty - 1);
      const hasS = isWater(tx, ty + 1);
      const hasW = isWater(tx - 1, ty);
      const hasE = isWater(tx + 1, ty);

      const x0 = tx * S + (hasW ? -0.6 : inset);
      const y0 = ty * S + (hasN ? -0.6 : inset);
      const x1 = (tx + 1) * S + (hasE ? 0.6 : -inset);
      const y1 = (ty + 1) * S + (hasS ? 0.6 : -inset);
      const rNW = !hasN && !hasW ? Math.max(0, cornerRad) : 0;
      const rNE = !hasN && !hasE ? Math.max(0, cornerRad) : 0;
      const rSE = !hasS && !hasE ? Math.max(0, cornerRad) : 0;
      const rSW = !hasS && !hasW ? Math.max(0, cornerRad) : 0;

      g.beginPath();
      g.moveTo(x0 + rNW, y0);
      g.lineTo(x1 - rNE, y0);
      if (rNE > 0) g.quadraticCurveTo(x1, y0, x1, y0 + rNE);
      g.lineTo(x1, y1 - rSE);
      if (rSE > 0) g.quadraticCurveTo(x1, y1, x1 - rSE, y1);
      g.lineTo(x0 + rSW, y1);
      if (rSW > 0) g.quadraticCurveTo(x0, y1, x0, y1 - rSW);
      g.lineTo(x0, y0 + rNW);
      if (rNW > 0) g.quadraticCurveTo(x0, y0, x0 + rNW, y0);
      g.closePath();
      g.fill();
    };

    // Concave shoreline fillets on land corners bordered by 2 orthogonal water cells
    const drawWaterConcaveFillets = (filletRad: number) => {
      if (filletRad <= 1) return;
      for (let ty = 0; ty < tiles; ty++) {
        for (let tx = 0; tx < tiles; tx++) {
          if (isWater(tx, ty)) continue;
          if (this.map.tiles[ty * tiles + tx] === 2) continue;
          const hasN = isWater(tx, ty - 1);
          const hasS = isWater(tx, ty + 1);
          const hasW = isWater(tx - 1, ty);
          const hasE = isWater(tx + 1, ty);
          const x0 = tx * S;
          const y0 = ty * S;
          const x1 = (tx + 1) * S;
          const y1 = (ty + 1) * S;
          if (hasN && hasW) {
            g.beginPath();
            g.moveTo(x0 - 0.5, y0 - 0.5);
            g.lineTo(x0 + filletRad, y0 - 0.5);
            g.quadraticCurveTo(x0, y0, x0 - 0.5, y0 + filletRad);
            g.closePath();
            g.fill();
          }
          if (hasN && hasE) {
            g.beginPath();
            g.moveTo(x1 + 0.5, y0 - 0.5);
            g.lineTo(x1 - filletRad, y0 - 0.5);
            g.quadraticCurveTo(x1, y0, x1 + 0.5, y0 + filletRad);
            g.closePath();
            g.fill();
          }
          if (hasS && hasE) {
            g.beginPath();
            g.moveTo(x1 + 0.5, y1 + 0.5);
            g.lineTo(x1 - filletRad, y1 + 0.5);
            g.quadraticCurveTo(x1, y1, x1 + 0.5, y1 - filletRad);
            g.closePath();
            g.fill();
          }
          if (hasS && hasW) {
            g.beginPath();
            g.moveTo(x0 - 0.5, y1 + 0.5);
            g.lineTo(x0 + filletRad, y1 + 0.5);
            g.quadraticCurveTo(x0, y1, x0 - 0.5, y1 - filletRad);
            g.closePath();
            g.fill();
          }
        }
      }
    };

    // Pass A: Moist earthen shoreline bank rim (crisp icy frost bank on Frost Isle)
    g.fillStyle = isSnow ? '#bdd7e8' : this.mapId === 'sunken_swamp' ? '#495b36' : '#5b6f41';
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        if (!isWater(tx, ty)) continue;
        drawUnifiedWaterShape(tx, ty, -3.5, 23);
      }
    }
    drawWaterConcaveFillets(21);

    // Organic gentle bank undulations along exposed water shorelines
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        if (!isWater(tx, ty)) continue;
        const h1 = hash01(tx, ty, 307);
        const h2 = hash01(tx, ty, 313);
        const hasN = isWater(tx, ty - 1);
        const hasS = isWater(tx, ty + 1);
        const hasW = isWater(tx - 1, ty);
        const hasE = isWater(tx + 1, ty);
        if (hasN && hasS && hasW && hasE) continue;
        const ox = (tx + 0.5) * S + (h1 - 0.5) * 14;
        const oy = (ty + 0.5) * S + (h2 - 0.5) * 14;
        g.fillStyle = isSnow ? '#b0e6f5' : this.mapId === 'sunken_swamp' ? '#2475a8' : '#2c93d9';
        g.beginPath();
        g.ellipse(ox, oy, S * 0.44, S * 0.36, h1 * Math.PI, 0, Math.PI * 2);
        g.fill();
      }
    }

    // Pass B: Shallow luminous turquoise edge
    g.fillStyle = isSnow ? '#a4e1f3' : this.mapId === 'sunken_swamp' ? '#217bb3' : '#2c93d9';
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        if (!isWater(tx, ty)) continue;
        drawUnifiedWaterShape(tx, ty, 2.5, 19);
      }
    }
    drawWaterConcaveFillets(15);

    // Pass C: Unified continuous water sheet
    g.fillStyle = isSnow ? '#7cd0ea' : this.mapId === 'sunken_swamp' ? '#175a8d' : '#1e63c4';
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        if (!isWater(tx, ty)) continue;
        drawUnifiedWaterShape(tx, ty, 6, 15);
      }
    }
    drawWaterConcaveFillets(11);

    // Pass D: Deep center channel & world-space water ripples inside water cells
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        if (!isWater(tx, ty)) continue;
        const hasN = isWater(tx, ty - 1);
        const hasS = isWater(tx, ty + 1);
        const hasW = isWater(tx - 1, ty);
        const hasE = isWater(tx + 1, ty);
        if (hasN && hasS && hasW && hasE) {
          g.fillStyle = isSnow ? '#64bfdc' : this.mapId === 'sunken_swamp' ? '#114772' : '#15499a';
          drawUnifiedWaterShape(tx, ty, 9, 12);
        }
        // Soft sunlit shoreline foam contour + world-space water ripple arcs
        const h1 = hash01(tx, ty, 331);
        const h2 = hash01(tx, ty, 337);
        if (!hasN && h1 > 0.25) {
          g.strokeStyle = isSnow ? 'rgba(240, 251, 255, 0.72)' : 'rgba(186, 230, 253, 0.36)';
          g.lineWidth = isSnow ? 2.0 : 1.6;
          g.beginPath();
          g.moveTo(tx * S + (hasW ? 4 : 15), ty * S + 7);
          g.quadraticCurveTo(tx * S + S * 0.5, ty * S + 5.5, (tx + 1) * S - (hasE ? 4 : 15), ty * S + 7);
          g.stroke();
        }
        if ((tx + ty * 2) % 3 === 0) {
          const rx = (tx + 0.26 + h1 * 0.48) * S;
          const ry = (ty + 0.28 + h2 * 0.44) * S;
          g.strokeStyle = isSnow ? 'rgba(224, 247, 255, 0.58)' : 'rgba(147, 197, 253, 0.28)';
          g.lineWidth = 1.5;
          g.lineCap = 'round';
          g.beginPath();
          g.moveTo(rx - 9, ry);
          g.quadraticCurveTo(rx, ry - 2.2, rx + 9, ry);
          g.stroke();
        }
      }
    }

    // Pass E: Wooden bridges over continuous river water
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        const idx = ty * tiles + tx;
        if (this.map.tiles[idx] === 4) {
          const tileImg = getTerrainTile('bridge', this.map.variants[idx]);
          g.drawImage(tileImg, tx * S, ty * S, S, S);
        }
      }
    }

    // 3.5. Water-surface lily pads from map.props
    if (this.map.props) {
      for (const prop of this.map.props) {
        if (prop.kind !== 'lily_pad') continue;
        const px = prop.x * scale;
        const py = prop.y * scale;
        const r = 7.5 * scale * prop.scale;
        g.save();
        g.translate(px, py);
        g.rotate(prop.rot);
        g.fillStyle = 'rgba(12, 74, 110, 0.32)';
        g.beginPath();
        g.arc(1.5, 2.2, r * 1.02, 0.28, Math.PI * 2 - 0.22);
        g.lineTo(1.5, 2.2);
        g.closePath();
        g.fill();
        g.fillStyle = prop.variant % 2 === 0 ? '#2e8b43' : '#3ca353';
        g.beginPath();
        g.arc(0, 0, r, 0.25, Math.PI * 2 - 0.25);
        g.lineTo(0, 0);
        g.closePath();
        g.fill();
        g.strokeStyle = '#1f5c2d';
        g.lineWidth = 1.2;
        g.stroke();
        g.strokeStyle = 'rgba(167, 243, 208, 0.45)';
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(0, 0);
        g.lineTo(-r * 0.65, -r * 0.32);
        g.moveTo(0, 0);
        g.lineTo(-r * 0.62, r * 0.35);
        g.stroke();
        if (prop.variant === 0) {
          // Tiny pink-white lotus blossom
          g.fillStyle = '#fbcfe8';
          g.beginPath();
          g.arc(-r * 0.25, -r * 0.12, r * 0.34, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = '#fde047';
          g.beginPath();
          g.arc(-r * 0.25, -r * 0.12, r * 0.14, 0, Math.PI * 2);
          g.fill();
        }
        g.restore();
      }
    }

    // 3.8. Mossy Ruins sparse weathered sunken temple flagstones scattered across courtyard ground
    if (this.mapId === 'ruined_grove') {
      for (let ty = 3; ty < tiles - 3; ty++) {
        for (let tx = 3; tx < tiles - 3; tx++) {
          if (tx >= 32 && tx <= 51 && ty >= 32 && ty <= 51) continue;
          const idx = ty * tiles + tx;
          const t = this.map.tiles[idx];
          if (t !== 0 && t !== 1) continue;
          const h1 = hash01(tx, ty, 401);
          const h2 = hash01(tx, ty, 409);
          if (t === 1 ? h1 < 0.88 : h1 < 0.94) continue;
          const nearRes = this.map.resources.some((r) => Math.hypot(r.tx - tx, r.ty - ty) < 1.5);
          if (nearRes) continue;
          const fx = (tx + 0.18 + h2 * 0.34) * S;
          const fy = (ty + 0.18 + ((h1 * 7) % 1) * 0.34) * S;
          const fw = (0.34 + h2 * 0.26) * S;
          const fh = (0.28 + h1 * 0.22) * S;
          g.save();
          g.translate(fx + fw * 0.5, fy + fh * 0.5);
          g.rotate((h2 - 0.5) * 0.25);
          g.fillStyle = 'rgba(20, 28, 18, 0.24)';
          g.fillRect(-fw * 0.5 + 1.5, -fh * 0.5 + 2, fw, fh);
          g.fillStyle = h2 > 0.5 ? '#75796e' : '#656b5e';
          g.fillRect(-fw * 0.5, -fh * 0.5, fw, fh);
          g.fillStyle = '#929788';
          g.fillRect(-fw * 0.5 + 1, -fh * 0.5 + 1, fw - 2, fh * 0.36);
          g.strokeStyle = '#3f4539';
          g.lineWidth = 1.1;
          g.strokeRect(-fw * 0.5, -fh * 0.5, fw, fh);
          if (h1 > 0.92) {
            g.fillStyle = 'rgba(77, 124, 15, 0.68)';
            g.beginPath();
            g.ellipse(-fw * 0.22, -fh * 0.18, fw * 0.24, fh * 0.22, 0.2, 0, Math.PI * 2);
            g.fill();
          }
          g.restore();
        }
      }
    }

    // 3.6. Thorn Maze: purely cosmetic brown thorny briar bushes hugging every rock-to-grass edge (no damage or collision)
    if (this.mapId === 'thorn_maze') {
      const drawThornBush = (cx: number, cy: number, ox: number, oy: number, seed: number) => {
        const len = Math.max(8, S * 0.44);
        const thick = Math.max(5.5, S * 0.28);
        const hA = hash01(seed, 17, 503);
        const hB = hash01(seed, 29, 509);
        const ang = Math.atan2(oy, ox);
        g.save();
        g.translate(cx, cy);
        g.rotate(ang);

        // Dark earthy shadow tucked at base of the briar cluster
        g.fillStyle = 'rgba(20, 12, 6, 0.46)';
        g.beginPath();
        g.ellipse(thick * 0.35, 0, thick * 0.72, len * 1.15, 0, 0, Math.PI * 2);
        g.fill();

        // Tangled woody brown bramble body
        g.fillStyle = '#3b2110';
        g.beginPath();
        g.ellipse(thick * 0.12, -len * 0.45, thick * 0.62, len * 0.62, 0.15, 0, Math.PI * 2);
        g.ellipse(thick * 0.22, 0, thick * 0.68, len * 0.7, -0.1, 0, Math.PI * 2);
        g.ellipse(thick * 0.12, len * 0.45, thick * 0.58, len * 0.6, 0.12, 0, Math.PI * 2);
        g.fill();

        g.fillStyle = hA > 0.5 ? '#5c3317' : '#6b3a1b';
        g.beginPath();
        g.ellipse(thick * 0.06, -len * 0.38, thick * 0.46, len * 0.48, -0.15, 0, Math.PI * 2);
        g.ellipse(thick * 0.14, len * 0.05, thick * 0.5, len * 0.54, 0.12, 0, Math.PI * 2);
        g.ellipse(thick * 0.04, len * 0.42, thick * 0.42, len * 0.44, -0.1, 0, Math.PI * 2);
        g.fill();

        // Warm bark highlight curve
        g.strokeStyle = '#8b572a';
        g.lineWidth = Math.max(1.1, 1.3 * scale);
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(-thick * 0.08, -len * 0.8);
        g.quadraticCurveTo(thick * 0.46, -len * 0.2 + (hB - 0.5) * 4, -thick * 0.02, len * 0.75);
        g.stroke();

        // Intertwined dark twig spikes / thorns poking outward slightly
        for (let k = -1; k <= 1; k++) {
          const tyOff = k * len * 0.58 + (hA - 0.5) * 3;
          const tipLen = thick * (0.95 + ((k + 2) % 2) * 0.28 + hB * 0.2);
          g.fillStyle = '#4a2511';
          g.beginPath();
          g.moveTo(0, tyOff - 2.2 * scale);
          g.lineTo(tipLen, tyOff + (k * 1.4) * scale);
          g.lineTo(0, tyOff + 2.2 * scale);
          g.closePath();
          g.fill();

          g.fillStyle = '#c8a27a';
          g.beginPath();
          g.moveTo(tipLen * 0.55, tyOff - 0.9 * scale);
          g.lineTo(tipLen, tyOff + (k * 1.4) * scale);
          g.lineTo(tipLen * 0.55, tyOff + 0.9 * scale);
          g.closePath();
          g.fill();
        }
        g.restore();
      };

      const edgeDirs: Array<[number, number]> = [
        [0, -1],
        [0, 1],
        [-1, 0],
        [1, 0],
      ];
      for (let ty = 1; ty < tiles - 1; ty++) {
        for (let tx = 1; tx < tiles - 1; tx++) {
          if (this.map.tiles[ty * tiles + tx] !== 2) continue;
          for (let d = 0; d < edgeDirs.length; d++) {
            const [dx, dy] = edgeDirs[d];
            const nx = tx + dx;
            const ny = ty + dy;
            if (nx < 0 || ny < 0 || nx >= tiles || ny >= tiles) continue;
            const nt = this.map.tiles[ny * tiles + nx];
            if (nt === 2) continue;
            // Draw two overlapping briar clumps along every exposed rock edge so it reads as a continuous thorn hedge
            const ex = (tx + 0.5 + dx * 0.48) * S;
            const ey = (ty + 0.5 + dy * 0.48) * S;
            const px = -dy * S * 0.26;
            const py = dx * S * 0.26;
            const baseSeed = ty * 97 + tx * 31 + d * 13;
            drawThornBush(ex - px, ey - py, dx, dy, baseSeed);
            drawThornBush(ex + px, ey + py, dx, dy, baseSeed + 7);
          }
        }
      }
    }

    // 4. Non-grid grass blade tufts (or beige dry desert scrub), clovers/flowers & scattered pebbles on dry walkable turf
    const drawWorldTuft = (gx: number, gy: number, sc: number, isDarkTurf: boolean) => {
      g.lineCap = 'round';
      const shCol = isDesert
        ? isDarkTurf ? '#785e36' : '#8c7042'
        : isMidDarkGrass
        ? isDarkTurf ? '#255020' : '#336b2c'
        : isDarkGrass
        ? isDarkTurf ? '#1e421b' : '#2a5a25'
        : isDarkTurf ? '#2c5c26' : '#3c7a35';
      const midCol = isDesert
        ? isDarkTurf ? '#a88c58' : '#bda16a'
        : isMidDarkGrass
        ? isDarkTurf ? '#387231' : '#4a8f41'
        : isDarkGrass
        ? isDarkTurf ? '#2f6129' : '#3e7b36'
        : isDarkTurf ? '#428339' : '#55a14c';
      const tipCol = isDesert
        ? isDarkTurf ? '#cfb582' : '#e2cc9c'
        : isMidDarkGrass
        ? isDarkTurf ? '#6ab25c' : '#84ce74'
        : isDarkGrass
        ? isDarkTurf ? '#549649' : '#6cb35e'
        : isDarkTurf ? '#7ac76c' : '#9be18a';
      const blades = [
        { dx: -4.2, h: isDesert ? 6.5 : 7.5, lean: -3.5 },
        { dx: -1.0, h: isDesert ? 8.2 : 9.8, lean: -1.1 },
        { dx: 2.2, h: isDesert ? 7.6 : 9.0, lean: 2.5 },
        { dx: 4.8, h: isDesert ? 5.8 : 6.8, lean: 4.4 },
      ];
      for (let i = 0; i < blades.length; i++) {
        const b = blades[i];
        const bx = gx + b.dx * sc;
        const btx = gx + b.lean * sc;
        const bty = gy - b.h * sc;
        g.strokeStyle = shCol;
        g.lineWidth = 1.9 * sc;
        g.beginPath();
        g.moveTo(bx + 0.6, gy + 0.6);
        g.quadraticCurveTo(bx, gy - b.h * 0.45 * sc, btx + 0.5, bty + 0.9);
        g.stroke();
        g.strokeStyle = i % 2 === 0 ? midCol : tipCol;
        g.lineWidth = 1.35 * sc;
        g.beginPath();
        g.moveTo(bx, gy);
        g.quadraticCurveTo(bx + (btx - bx) * 0.35, gy - b.h * 0.55 * sc, btx, bty);
        g.stroke();
      }
    };

    const tuftCount = Math.round((isDesert ? 820 : isSnow ? 920 : 2400) * areaScale);
    for (let i = 0; i < tuftCount; i++) {
      const wx = 12 + hash01(i, 7, 101) * (c.width - 24);
      const wy = 14 + hash01(i, 8, 109) * (c.height - 24);
      const tx = Math.floor(wx / S);
      const ty = Math.floor(wy / S);
      if (tx < 0 || ty < 0 || tx >= tiles || ty >= tiles) continue;
      const t = this.map.tiles[ty * tiles + tx];
      if (t !== 0 && t !== 1) continue;
      const sc = 0.72 + hash01(i, 9, 127) * 0.48;
      if (isSnow) {
        // Subtle crisp snow mounds & sparkling ice crystals (no grass/pebbles)
        if (i % 2 === 0) {
          g.fillStyle = 'rgba(174, 204, 228, 0.28)';
          g.beginPath();
          g.ellipse(wx + 1, wy + 2, 11 * sc, 4.5 * sc, 0, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = 'rgba(255, 255, 255, 0.58)';
          g.beginPath();
          g.ellipse(wx - 0.5, wy, 9 * sc, 3.6 * sc, 0, 0, Math.PI * 2);
          g.fill();
        } else {
          g.fillStyle = i % 3 === 0 ? 'rgba(255, 255, 255, 0.85)' : 'rgba(186, 230, 253, 0.65)';
          g.beginPath();
          g.arc(wx, wy, 1.5 + (i % 3) * 0.45, 0, Math.PI * 2);
          g.fill();
        }
        continue;
      }
      if (!isDesert || i % 3 !== 0) {
        drawWorldTuft(wx, wy, sc, t === 1);
      }

      if (isDesert) {
        if (i % 4 === 0) {
          // Warm sandstone pebbles & grit scattered across the sand
          const rad = 2.2 + (i % 4) * 0.95;
          g.fillStyle = 'rgba(58, 34, 14, 0.28)';
          g.beginPath();
          g.ellipse(wx + 1.2, wy + 1.6, rad + 0.9, rad * 0.68, 0, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = i % 2 === 0 ? '#8c6642' : '#aa7e54';
          g.beginPath();
          g.ellipse(wx, wy, rad, rad * 0.7, (i % 5) * 0.4, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = '#d8b78c';
          g.beginPath();
          g.ellipse(wx - rad * 0.24, wy - rad * 0.2, rad * 0.48, rad * 0.34, 0, 0, Math.PI * 2);
          g.fill();
        }
      } else if (i % 7 === 0) {
        const leaves = this.mapId === 'sunlit_bowl' && i % 14 === 0 ? 4 : 3;
        for (let k = 0; k < leaves; k++) {
          const a = (k / leaves) * Math.PI * 2 + i * 0.4;
          g.fillStyle = leaves === 4 ? '#16a34a' : '#47943f';
          g.beginPath();
          g.arc(wx + 8 + Math.cos(a) * 2.5, wy + 2 + Math.sin(a) * 2.1, 2.0, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = leaves === 4 ? '#86efac' : '#84d875';
          g.beginPath();
          g.arc(wx + 7.5 + Math.cos(a) * 2.1, wy + 1.5 + Math.sin(a) * 1.8, 1.0, 0, Math.PI * 2);
          g.fill();
        }
      } else if (i % 19 === 3) {
        const petalCol = i % 2 === 0 ? '#fef9c3' : '#fde047';
        for (let k = 0; k < 4; k++) {
          const a = (k / 4) * Math.PI * 2;
          g.fillStyle = petalCol;
          g.beginPath();
          g.arc(wx - 5 + Math.cos(a) * 1.9, wy - 3 + Math.sin(a) * 1.9, 1.4, 0, Math.PI * 2);
          g.fill();
        }
        g.fillStyle = '#ca8a04';
        g.beginPath();
        g.arc(wx - 5, wy - 3, 1.0, 0, Math.PI * 2);
        g.fill();
      } else if (i % 13 === 5) {
        const rad = 2.6 + (i % 4) * 1.0;
        g.fillStyle = 'rgba(14, 24, 14, 0.32)';
        g.beginPath();
        g.ellipse(wx + 1.4, wy + 1.8, rad + 1.0, rad * 0.72, 0, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = i % 2 === 0 ? '#556153' : '#657061';
        g.beginPath();
        g.ellipse(wx, wy, rad, rad * 0.72, (i % 5) * 0.4, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#8b9787';
        g.beginPath();
        g.ellipse(wx - rad * 0.24, wy - rad * 0.22, rad * 0.5, rad * 0.35, 0, 0, Math.PI * 2);
        g.fill();
      }
    }

    // 4.5. Benign Decorative Map Props (logs, ruins, pillars, 4-leaf clovers, slates, reeds, mushrooms, wildflowers, puddles)
    if (this.map.props) {
      for (const prop of this.map.props) {
        if (prop.kind === 'lily_pad' || prop.kind === 'swamp_tree' || prop.kind === 'evergreen_tree') continue;
        const px = prop.x * scale;
        const py = prop.y * scale;
        const sc = scale * prop.scale;
        g.save();
        g.translate(px, py);
        if (prop.kind === 'puddle') {
          g.rotate(prop.rot);
          g.fillStyle = 'rgba(29, 78, 216, 0.34)';
          g.beginPath();
          g.ellipse(0, 0, 12 * sc, 7.5 * sc, 0, 0, Math.PI * 2);
          g.fill();
          g.strokeStyle = 'rgba(147, 197, 253, 0.48)';
          g.lineWidth = 1.2;
          g.beginPath();
          g.ellipse(-1.5 * sc, -1 * sc, 8 * sc, 4.5 * sc, 0, 0.2, Math.PI * 1.4);
          g.stroke();
        } else if (prop.kind === 'quarry_slate') {
          g.rotate(prop.rot);
          g.fillStyle = isDesert ? 'rgba(54, 30, 12, 0.3)' : 'rgba(14, 22, 14, 0.28)';
          g.beginPath();
          g.ellipse(1.5, 2.2, 10 * sc, 6.2 * sc, 0, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = isDesert
            ? prop.variant % 2 === 0 ? '#9c6e46' : '#ae7e52'
            : prop.variant % 2 === 0 ? '#57534e' : '#64748b';
          g.beginPath();
          g.moveTo(-9 * sc, -2 * sc);
          g.lineTo(-2 * sc, -6 * sc);
          g.lineTo(8 * sc, -3 * sc);
          g.lineTo(9 * sc, 4 * sc);
          g.lineTo(-5 * sc, 5 * sc);
          g.closePath();
          g.fill();
          g.fillStyle = isDesert ? '#d3aa7d' : '#94a3b8';
          g.beginPath();
          g.moveTo(-6 * sc, -2 * sc);
          g.lineTo(-1 * sc, -4.5 * sc);
          g.lineTo(5 * sc, -2 * sc);
          g.lineTo(0, 1 * sc);
          g.closePath();
          g.fill();
        } else if (prop.kind === 'ruin_stone') {
          g.rotate(prop.rot);
          g.fillStyle = 'rgba(12, 20, 12, 0.34)';
          g.fillRect(-9 * sc + 2, -5 * sc + 3, 18 * sc, 10 * sc);
          g.fillStyle = '#78716c';
          g.fillRect(-9 * sc, -5 * sc, 18 * sc, 10 * sc);
          g.fillStyle = '#a8a29e';
          g.fillRect(-8 * sc, -4.5 * sc, 16 * sc, 4 * sc);
          g.strokeStyle = '#44403c';
          g.lineWidth = 1.4;
          g.strokeRect(-9 * sc, -5 * sc, 18 * sc, 10 * sc);
          g.fillStyle = '#4d7c0f';
          g.beginPath();
          g.ellipse(-4 * sc, -3 * sc, 4.5 * sc, 2.6 * sc, 0.2, 0, Math.PI * 2);
          g.fill();
        } else if (prop.kind === 'ruin_pillar') {
          g.rotate(prop.rot);
          g.fillStyle = 'rgba(12, 20, 12, 0.36)';
          g.beginPath();
          g.ellipse(2, 3, 11 * sc, 5 * sc, 0, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = '#78716c';
          g.beginPath();
          g.roundRect(-10 * sc, -4 * sc, 20 * sc, 8 * sc, 2.5 * sc);
          g.fill();
          g.fillStyle = '#a8a29e';
          g.fillRect(-8.5 * sc, -3 * sc, 17 * sc, 2.4 * sc);
          g.strokeStyle = '#44403c';
          g.lineWidth = 1.2;
          g.beginPath();
          g.moveTo(-4 * sc, -4 * sc);
          g.lineTo(-4 * sc, 4 * sc);
          g.moveTo(2 * sc, -4 * sc);
          g.lineTo(2 * sc, 4 * sc);
          g.stroke();
          g.fillStyle = '#d6d3d1';
          g.beginPath();
          g.ellipse(9.5 * sc, 0, 2.2 * sc, 3.8 * sc, 0, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = '#65a30d';
          g.beginPath();
          g.ellipse(-2 * sc, -2.5 * sc, 4.8 * sc, 2.2 * sc, 0.15, 0, Math.PI * 2);
          g.fill();
        } else if (prop.kind === 'clover_4leaf') {
          g.rotate(prop.rot);
          const leafDist = 4.6 * sc;
          const leafRad = 3.5 * sc;
          // Soft shadow
          g.fillStyle = 'rgba(10, 24, 12, 0.24)';
          g.beginPath();
          g.ellipse(1.2, 2.0, leafDist * 1.65, leafDist * 1.4, 0, 0, Math.PI * 2);
          g.fill();
          // Curved stem
          g.strokeStyle = '#15803d';
          g.lineWidth = 1.6 * sc;
          g.lineCap = 'round';
          g.beginPath();
          g.moveTo(0, 0);
          g.quadraticCurveTo(2.5 * sc, 5 * sc, 5 * sc, 8 * sc);
          g.stroke();
          // Four lush heart-lobed clover leaves
          const baseCol = prop.variant % 2 === 0 ? '#16a34a' : '#22c55e';
          const hiCol = prop.variant % 2 === 0 ? '#86efac' : '#bef264';
          for (let l = 0; l < 4; l++) {
            const ang = (l * Math.PI) / 2;
            const lx = Math.cos(ang) * leafDist;
            const ly = Math.sin(ang) * leafDist;
            g.save();
            g.translate(lx, ly);
            g.rotate(ang);
            g.fillStyle = '#14532d';
            g.beginPath();
            g.arc(0.4, -leafRad * 0.34, leafRad * 0.68, 0, Math.PI * 2);
            g.arc(0.4, leafRad * 0.34, leafRad * 0.68, 0, Math.PI * 2);
            g.fill();
            g.fillStyle = baseCol;
            g.beginPath();
            g.arc(0, -leafRad * 0.34, leafRad * 0.64, 0, Math.PI * 2);
            g.arc(0, leafRad * 0.34, leafRad * 0.64, 0, Math.PI * 2);
            g.moveTo(-leafDist * 0.5, 0);
            g.lineTo(leafRad * 0.35, -leafRad * 0.55);
            g.lineTo(leafRad * 0.35, leafRad * 0.55);
            g.closePath();
            g.fill();
            g.fillStyle = hiCol;
            g.beginPath();
            g.ellipse(0.3, -leafRad * 0.16, leafRad * 0.36, leafRad * 0.22, 0, 0, Math.PI * 2);
            g.fill();
            g.restore();
          }
          g.fillStyle = '#dcfce7';
          g.beginPath();
          g.arc(0, 0, 1.3 * sc, 0, Math.PI * 2);
          g.fill();
        } else if (prop.kind === 'fallen_log') {
          g.rotate(prop.rot);
          g.fillStyle = 'rgba(10, 18, 10, 0.32)';
          g.beginPath();
          g.ellipse(1.5, 2.5, 13 * sc, 4.8 * sc, 0, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = '#6b4226';
          g.beginPath();
          g.roundRect(-12 * sc, -3.5 * sc, 24 * sc, 7 * sc, 3.2 * sc);
          g.fill();
          g.fillStyle = '#925e38';
          g.fillRect(-10 * sc, -2.4 * sc, 20 * sc, 2.4 * sc);
          g.fillStyle = '#d6b48c';
          g.beginPath();
          g.ellipse(11.5 * sc, 0, 2.4 * sc, 3.4 * sc, 0, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = '#4d7c0f';
          g.beginPath();
          g.ellipse(-3 * sc, -2.5 * sc, 4.6 * sc, 2 * sc, 0, 0, Math.PI * 2);
          g.fill();
        } else if (prop.kind === 'mushrooms') {
          const capCol = prop.variant % 2 === 0 ? '#ef4444' : '#f59e0b';
          const spots = prop.variant % 2 === 0 ? '#fef2f2' : '#fef3c7';
          const offsets = [
            [-4, 1, 1.0],
            [3.5, -2, 0.85],
            [1, 3.5, 0.7],
          ];
          for (const [ox, oy, ms] of offsets) {
            const mx = ox * sc;
            const my = oy * sc;
            const mr = 3.8 * ms * sc;
            g.fillStyle = 'rgba(0,0,0,0.22)';
            g.beginPath();
            g.ellipse(mx + 0.8, my + 1.5, mr, mr * 0.55, 0, 0, Math.PI * 2);
            g.fill();
            g.fillStyle = '#f5f5f4';
            g.fillRect(mx - mr * 0.28, my - mr * 0.6, mr * 0.56, mr * 0.9);
            g.fillStyle = capCol;
            g.beginPath();
            g.arc(mx, my - mr * 0.65, mr, Math.PI, 0);
            g.closePath();
            g.fill();
            g.fillStyle = spots;
            g.beginPath();
            g.arc(mx - mr * 0.35, my - mr * 1.0, mr * 0.18, 0, Math.PI * 2);
            g.arc(mx + mr * 0.25, my - mr * 0.95, mr * 0.15, 0, Math.PI * 2);
            g.fill();
          }
        } else if (prop.kind === 'reeds') {
          for (let r = -2; r <= 2; r++) {
            const rx = r * 2.7 * sc;
            const lean = (r * 1.2 + Math.sin(prop.variant + r) * 1.5) * sc;
            const rh = (11 + ((r + prop.variant) % 3) * 2.5) * sc;
            g.strokeStyle = '#3f6212';
            g.lineWidth = 1.6;
            g.beginPath();
            g.moveTo(rx, 3 * sc);
            g.quadraticCurveTo(rx + lean * 0.4, -rh * 0.5, rx + lean, -rh);
            g.stroke();
            if (r === -1 || r === 1) {
              g.fillStyle = '#713f12';
              g.beginPath();
              g.ellipse(rx + lean * 0.85, -rh * 0.78, 1.5 * sc, 3.2 * sc, lean * 0.04, 0, Math.PI * 2);
              g.fill();
            }
          }
        } else if (prop.kind === 'cactus') {
          const v = prop.variant % 2;
          g.fillStyle = 'rgba(54, 30, 12, 0.30)';
          g.beginPath();
          g.ellipse(2.6 * sc, 2.4 * sc, (v === 0 ? 7.5 : 6.2) * sc, 3.6 * sc, 0, 0, Math.PI * 2);
          g.fill();
          if (v === 0) {
            // Classic small saguaro cactus with one or two curved arms
            g.strokeStyle = '#1b4328';
            g.lineWidth = 5.4 * sc;
            g.lineCap = 'round';
            g.beginPath();
            g.moveTo(0, 1.5 * sc);
            g.lineTo(0, -11 * sc);
            g.moveTo(0, -4.5 * sc);
            g.quadraticCurveTo(-5.2 * sc, -4.5 * sc, -5.2 * sc, -8.5 * sc);
            g.moveTo(0, -6.5 * sc);
            g.quadraticCurveTo(4.8 * sc, -6.5 * sc, 4.8 * sc, -10.0 * sc);
            g.stroke();

            g.strokeStyle = '#3f8a4b';
            g.lineWidth = 3.5 * sc;
            g.beginPath();
            g.moveTo(0, 1.0 * sc);
            g.lineTo(0, -11 * sc);
            g.moveTo(0, -4.5 * sc);
            g.quadraticCurveTo(-5.2 * sc, -4.5 * sc, -5.2 * sc, -8.5 * sc);
            g.moveTo(0, -6.5 * sc);
            g.quadraticCurveTo(4.8 * sc, -6.5 * sc, 4.8 * sc, -10.0 * sc);
            g.stroke();

            g.strokeStyle = '#76b86f';
            g.lineWidth = 1.2 * sc;
            g.beginPath();
            g.moveTo(-0.7 * sc, 0.2 * sc);
            g.lineTo(-0.7 * sc, -10.4 * sc);
            g.stroke();
          } else {
            // Compact ribbed desert barrel cactus
            g.fillStyle = '#1b4328';
            g.beginPath();
            g.ellipse(0, -2.2 * sc, 5.8 * sc, 5.0 * sc, 0, 0, Math.PI * 2);
            g.fill();
            g.fillStyle = '#3e8446';
            g.beginPath();
            g.ellipse(-0.4 * sc, -2.6 * sc, 4.7 * sc, 4.1 * sc, 0, 0, Math.PI * 2);
            g.fill();
            g.strokeStyle = '#6db366';
            g.lineWidth = 1.1 * sc;
            for (const ox of [-2.0, 0, 2.0]) {
              g.beginPath();
              g.moveTo(ox * sc, -6.2 * sc);
              g.quadraticCurveTo(ox * 1.25 * sc, -2.4 * sc, ox * sc, 1.1 * sc);
              g.stroke();
            }
            // Tiny cream blossom bud on top
            g.fillStyle = '#fde68a';
            g.beginPath();
            g.arc(-0.4 * sc, -5.6 * sc, 1.4 * sc, 0, Math.PI * 2);
            g.fill();
          }
        } else if (prop.kind === 'dry_grass') {
          g.lineCap = 'round';
          const blades: Array<[number, number, number]> = [
            [-6.0, -4.5, 6.2],
            [-3.2, -2.5, 8.8],
            [-0.4, -0.8, 10.2],
            [2.4, 2.2, 8.4],
            [5.4, 5.2, 6.5],
          ];
          for (let b = 0; b < blades.length; b++) {
            const [bx, lean, bh] = blades[b];
            g.strokeStyle = '#7e6339';
            g.lineWidth = 2.0 * sc;
            g.beginPath();
            g.moveTo(bx * sc + 0.6, 1.5 * sc);
            g.quadraticCurveTo(bx * sc, -bh * 0.45 * sc, (bx + lean * 0.55) * sc, -bh * sc);
            g.stroke();
            g.strokeStyle = b % 2 === 0 ? '#c4a870' : '#e6d2a4';
            g.lineWidth = 1.3 * sc;
            g.beginPath();
            g.moveTo(bx * sc, 1.2 * sc);
            g.quadraticCurveTo(bx * sc, -bh * 0.5 * sc, (bx + lean * 0.55) * sc, -bh * sc);
            g.stroke();
          }
        } else if (prop.kind === 'wildflowers') {
          const palette = ['#fef08a', '#f9a8d4', '#e0f2fe', '#fdba74'];
          const pCol = palette[prop.variant % palette.length];
          const spots = [
            [-5, -2],
            [4, -3],
            [0, 3],
            [-3, 4],
            [5, 2],
          ];
          for (const [fx, fy] of spots) {
            const x = fx * sc;
            const y = fy * sc;
            g.fillStyle = pCol;
            for (let p = 0; p < 4; p++) {
              const pa = (p / 4) * Math.PI * 2;
              g.beginPath();
              g.arc(x + Math.cos(pa) * 1.9 * sc, y + Math.sin(pa) * 1.9 * sc, 1.4 * sc, 0, Math.PI * 2);
              g.fill();
            }
            g.fillStyle = '#ca8a04';
            g.beginPath();
            g.arc(x, y, 1.1 * sc, 0, Math.PI * 2);
            g.fill();
          }
        }
        g.restore();
      }
    }

    // 5. Unified Connected Rock Formations (contoured multi-tile stone massifs with zero tile seams!)
    const isCliff = (tx: number, ty: number) => {
      if (tx < 0 || ty < 0 || tx >= tiles || ty >= tiles) return true;
      return this.map.tiles[ty * tiles + tx] === 2;
    };

    const appendUnifiedRockPath = (
      target: CanvasRenderingContext2D | Path2D,
      tx: number,
      ty: number,
      insetW: number,
      insetN: number,
      insetE: number,
      insetS: number,
      padOuter: number,
      cornerRad: number
    ) => {
      const hasN = isCliff(tx, ty - 1);
      const hasS = isCliff(tx, ty + 1);
      const hasW = isCliff(tx - 1, ty);
      const hasE = isCliff(tx + 1, ty);

      const x0 = tx * S + (hasW ? -0.5 : insetW - padOuter);
      const y0 = ty * S + (hasN ? -0.5 : insetN - padOuter);
      const x1 = (tx + 1) * S + (hasE ? 0.5 : -insetE + padOuter);
      const y1 = (ty + 1) * S + (hasS ? 0.5 : -insetS + padOuter);
      const rNW = !hasN && !hasW ? cornerRad : 0;
      const rNE = !hasN && !hasE ? cornerRad : 0;
      const rSE = !hasS && !hasE ? cornerRad : 0;
      const rSW = !hasS && !hasW ? cornerRad : 0;

      target.moveTo(x0 + rNW, y0);
      target.lineTo(x1 - rNE, y0);
      if (rNE > 0) target.quadraticCurveTo(x1, y0, x1, y0 + rNE);
      target.lineTo(x1, y1 - rSE);
      if (rSE > 0) target.quadraticCurveTo(x1, y1, x1 - rSE, y1);
      target.lineTo(x0 + rSW, y1);
      if (rSW > 0) target.quadraticCurveTo(x0, y1, x0, y1 - rSW);
      target.lineTo(x0, y0 + rNW);
      if (rNW > 0) target.quadraticCurveTo(x0, y0, x0 + rNW, y0);
      target.closePath();
    };

    const drawUnifiedRockShape = (
      tx: number,
      ty: number,
      insetW: number,
      insetN: number,
      insetE: number,
      insetS: number,
      padOuter: number,
      cornerRad: number
    ) => {
      g.beginPath();
      appendUnifiedRockPath(g, tx, ty, insetW, insetN, insetE, insetS, padOuter, cornerRad);
      g.fill();
    };

    // Pass A: Soft unified ground drop shadow beneath rock formations
    g.fillStyle = isDesert ? 'rgba(48, 28, 12, 0.36)' : 'rgba(12, 22, 12, 0.34)';
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        if (!isCliff(tx, ty)) continue;
        g.save();
        g.translate(4, 7);
        drawUnifiedRockShape(tx, ty, 2, 2, 2, 2, 3, 14);
        g.restore();
      }
    }

    // Pass B: Outer dark rock massif base
    g.fillStyle = isDesert ? '#5b3a24' : '#333d32';
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        if (!isCliff(tx, ty)) continue;
        drawUnifiedRockShape(tx, ty, 2, 2, 2, 2, 2, 13);
      }
    }

    // Pass C: Vertical southern cliff face along exposed southern walls
    g.fillStyle = isDesert ? '#4a2d1b' : '#252d24';
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        if (!isCliff(tx, ty) || isCliff(tx, ty + 1)) continue;
        const hasW = isCliff(tx - 1, ty);
        const hasE = isCliff(tx + 1, ty);
        const sx0 = tx * S + (hasW ? 0 : 4);
        const sx1 = (tx + 1) * S - (hasE ? 0 : 4);
        g.fillRect(sx0, (ty + 1) * S - 10, sx1 - sx0, 10);
        if (isDesert) {
          // Sedimentary sandstone stripe along the cliff face
          g.fillStyle = '#6d4327';
          g.fillRect(sx0, (ty + 1) * S - 7, sx1 - sx0, 2.2);
          g.fillStyle = '#4a2d1b';
        }
        g.strokeStyle = isDesert ? '#341e11' : '#1b221a';
        g.lineWidth = 2;
        for (let st = sx0 + 7; st < sx1 - 4; st += 11) {
          g.beginPath();
          g.moveTo(st, (ty + 1) * S - 10);
          g.lineTo(st + 2, (ty + 1) * S);
          g.stroke();
        }
      }
    }

    // Pass D: Elevated stone plateau body & sunlit upper table (also build clip Path2D so Pass E never bleeds outside!)
    const plateauBodyPath = new Path2D();
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        if (!isCliff(tx, ty)) continue;
        appendUnifiedRockPath(plateauBodyPath, tx, ty, 4, 3, 5, 9, 0, 11);
      }
    }
    g.fillStyle = isDesert ? '#9e653c' : '#546151';
    g.fill(plateauBodyPath);

    const plateauTopPath = new Path2D();
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        if (!isCliff(tx, ty)) continue;
        appendUnifiedRockPath(plateauTopPath, tx, ty, 7, 5, 9, 14, 0, 9);
      }
    }
    g.fillStyle = isDesert ? '#be8152' : '#6b7866';
    g.fill(plateauTopPath);

    // Pass E: Multi-tile organic boulder crests, fracture cracks, sunlit top rims & perimeter moss
    // Strictly clipped inside plateauBodyPath so no detail oval or highlight can ever poke outside the rock!
    g.save();
    g.clip(plateauBodyPath);
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        if (!isCliff(tx, ty)) continue;
        const hasN = isCliff(tx, ty - 1);
        const hasS = isCliff(tx, ty + 1);
        const hasW = isCliff(tx - 1, ty);
        const hasE = isCliff(tx + 1, ty);
        const hasSE = isCliff(tx + 1, ty + 1);
        const h1 = hash01(tx, ty, 201);
        const h2 = hash01(tx, ty, 211);
        const cx = (tx + 0.5) * S + (h1 - 0.5) * 10;
        const cy = (ty + 0.45) * S + (h2 - 0.5) * 10;

        // Large overlapping sculpted stone facets spanning neighboring interior rock cells only
        if (hasE && hasS && hasSE && (tx + ty) % 2 === 0) {
          g.fillStyle = isDesert ? '#cf9464' : '#7a8775';
          g.beginPath();
          g.ellipse(tx * S + S * 0.92, ty * S + S * 0.85, 22, 16, h1 * Math.PI, 0, Math.PI * 2);
          g.fill();
          g.strokeStyle = isDesert ? '#663d22' : '#313a30';
          g.lineWidth = 2;
          g.beginPath();
          g.moveTo(tx * S + S * 0.65, ty * S + S * 0.68);
          g.lineTo(tx * S + S * 1.12, ty * S + S * 0.96);
          g.stroke();
        }

        // Exposed ridge highlights & chiseled rock crevices
        if (!hasN) {
          g.strokeStyle = isDesert ? '#e5b98b' : '#9aa896';
          g.lineWidth = 2.4;
          g.beginPath();
          g.moveTo(tx * S + (hasW ? 2 : 9), ty * S + 5);
          g.lineTo((tx + 1) * S - (hasE ? 2 : 9), ty * S + 5);
          g.stroke();

          // Creeping moss cap on grass maps, warm wind-blown sand drift on desert Canyon Pass
          if (h1 > 0.35) {
            g.fillStyle = isDesert ? '#d7ae78' : '#49863f';
            g.beginPath();
            g.ellipse(cx, ty * S + 8, 13 + h2 * 8, 4.8, 0, 0, Math.PI * 2);
            g.fill();
            g.fillStyle = isDesert ? '#edd0a2' : '#6db85c';
            g.beginPath();
            g.ellipse(cx - 2, ty * S + 6.5, 8 + h2 * 5, 2.8, 0, 0, Math.PI * 2);
            g.fill();
          }
        }
        if (!isDesert && !hasW && !hasS && h2 > 0.45) {
          g.fillStyle = '#4a853f';
          g.beginPath();
          g.ellipse(tx * S + 8, cy, 4.5, 9, 0.2, 0, Math.PI * 2);
          g.fill();
        }
        if (h1 > 0.45) {
          g.strokeStyle = isDesert ? '#6d4124' : '#394338';
          g.lineWidth = 1.8;
          g.beginPath();
          g.moveTo(cx - 10, cy - 4);
          g.lineTo(cx, cy + 3);
          g.lineTo(cx + 9, cy - 2);
          g.stroke();
        }
      }
    }
    g.restore();

    // 5.5. Mossy Ruins Giant Central Temple Terrace (tile 5) & Four Outward Stairways (tile 6)
    if (this.mapId === 'ruined_grove') {
      // Upper raised temple stone sanctuary slabs
      for (let ty = 0; ty < tiles; ty++) {
        for (let tx = 0; tx < tiles; tx++) {
          const idx = ty * tiles + tx;
          if (this.map.tiles[idx] !== 5) continue;
          const px = tx * S;
          const py = ty * S;
          const h1 = hash01(tx, ty, 503);
          const h2 = hash01(tx, ty, 521);

          g.fillStyle = (tx + ty) % 2 === 0 ? '#7d8373' : '#73796a';
          g.fillRect(px, py, S + 0.5, S + 0.5);

          // 2x2 carved sandstone-limestone floor blocks per tile
          const half = S * 0.5;
          for (let qy = 0; qy < 2; qy++) {
            for (let qx = 0; qx < 2; qx++) {
              const bx = px + qx * half + 1;
              const by = py + qy * half + 1;
              const bw = half - 2;
              const bh = half - 2;
              const shade = (tx + ty + qx + qy) % 2 === 0 ? '#8c9281' : '#7f8575';
              g.fillStyle = shade;
              g.fillRect(bx, by, bw, bh);
              g.fillStyle = '#a3aa97';
              g.fillRect(bx, by, bw, 2.2);
              g.fillRect(bx, by, 2.0, bh);
              g.fillStyle = '#4c5244';
              g.fillRect(bx, by + bh - 2, bw, 2);
              g.fillRect(bx + bw - 2, by, 2, bh);
            }
          }

          // Subtle crack lines & creeping temple moss
          if (h1 > 0.62) {
            g.strokeStyle = '#3f4537';
            g.lineWidth = 1.4;
            g.beginPath();
            g.moveTo(px + 6, py + S * 0.35);
            g.lineTo(px + S * 0.45, py + S * 0.55);
            g.lineTo(px + S - 8, py + S * 0.48);
            g.stroke();
          }
          if (h2 > 0.48) {
            g.fillStyle = h1 > 0.5 ? 'rgba(77, 124, 15, 0.58)' : 'rgba(101, 163, 13, 0.46)';
            g.beginPath();
            g.ellipse(px + half, py + half, 7 + h1 * 6, 4.5 + h2 * 3, h2 * Math.PI, 0, Math.PI * 2);
            g.fill();
          }

          // Inner ledge shadow where retaining rock cliffs border the deck
          if (this.map.tiles[ty * tiles + tx - 1] === 2) {
            g.fillStyle = 'rgba(20, 28, 18, 0.3)';
            g.fillRect(px, py, 6, S);
          }
          if (this.map.tiles[(ty - 1) * tiles + tx] === 2) {
            g.fillStyle = 'rgba(20, 28, 18, 0.35)';
            g.fillRect(px, py, S, 7);
          }
          if (this.map.tiles[ty * tiles + tx + 1] === 2) {
            g.fillStyle = 'rgba(220, 232, 200, 0.22)';
            g.fillRect(px + S - 4, py, 4, S);
          }
          if (this.map.tiles[(ty + 1) * tiles + tx] === 2) {
            g.fillStyle = 'rgba(220, 232, 200, 0.22)';
            g.fillRect(px, py + S - 4, S, 4);
          }
        }
      }

      // Grand Central Temple Sun-Crest Mosaic Medallion at temple summit center (42, 42)
      const tcx = 42 * S;
      const tcy = 42 * S;
      g.save();
      g.translate(tcx, tcy);
      g.fillStyle = 'rgba(28, 34, 24, 0.35)';
      g.beginPath();
      g.arc(0, 2, S * 2.18, 0, Math.PI * 2);
      g.fill();

      g.fillStyle = '#6c7263';
      g.beginPath();
      g.arc(0, 0, S * 2.1, 0, Math.PI * 2);
      g.fill();

      g.strokeStyle = '#a18c4a';
      g.lineWidth = 4;
      g.beginPath();
      g.arc(0, 0, S * 1.92, 0, Math.PI * 2);
      g.stroke();

      g.fillStyle = '#8b917f';
      g.beginPath();
      g.arc(0, 0, S * 1.56, 0, Math.PI * 2);
      g.fill();

      // 8-point ancient temple compass rays
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2;
        g.save();
        g.rotate(ang);
        g.fillStyle = i % 2 === 0 ? '#b0964c' : '#65a30d';
        g.beginPath();
        g.moveTo(S * 0.45, -7);
        g.lineTo(S * 1.48, 0);
        g.lineTo(S * 0.45, 7);
        g.closePath();
        g.fill();
        g.restore();
      }
      g.fillStyle = '#4d5345';
      g.beginPath();
      g.arc(0, 0, S * 0.56, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#ca8a04';
      g.beginPath();
      g.arc(0, 0, S * 0.32, 0, Math.PI * 2);
      g.fill();
      g.restore();

      // Four broad stone staircases leading out in N, S, W, E directions (tile === 6)
      for (let ty = 0; ty < tiles; ty++) {
        for (let tx = 0; tx < tiles; tx++) {
          const idx = ty * tiles + tx;
          if (this.map.tiles[idx] !== 6) continue;
          const px = tx * S;
          const py = ty * S;

          // Determine orientation: North (ty < 39), South (ty > 44), West (tx < 39), East (tx > 44)
          const isNS = ty < 39 || ty > 44;
          const isNorth = ty < 39;
          const isWest = tx < 39;

          g.fillStyle = '#676d5f';
          g.fillRect(px, py, S + 0.5, S + 0.5);

          const steps = 4;
          if (isNS) {
            const stepH = S / steps;
            for (let st = 0; st < steps; st++) {
              const sy = py + st * stepH;
              // Steps are brighter/higher closer to center; shaded vertical riser facing outward
              const treadCol = isNorth
                ? ['#6f7567', '#7b8172', '#878d7d', '#939988'][st]
                : ['#939988', '#878d7d', '#7b8172', '#6f7567'][st];
              g.fillStyle = treadCol;
              g.fillRect(px + 1, sy, S - 2, stepH);
              const riserY = isNorth ? sy : sy + stepH - 4.5;
              g.fillStyle = '#3b4134';
              g.fillRect(px + 1, riserY, S - 2, 4.5);
              g.fillStyle = '#aeb5a2';
              g.fillRect(px + 2, isNorth ? sy + 4.5 : sy + 1, S - 4, 2);
            }
            // Carved stone stair side balustrades on outer rails (tx === 40 left, tx === 43 right)
            if (tx === 40) {
              g.fillStyle = '#4f5547';
              g.fillRect(px, py, 9, S + 0.5);
              g.fillStyle = '#9aa18e';
              g.fillRect(px + 1.5, py, 5, S + 0.5);
              g.fillStyle = 'rgba(77, 124, 15, 0.72)';
              g.beginPath();
              g.ellipse(px + 4.5, py + S * 0.5, 4.5, 9, 0, 0, Math.PI * 2);
              g.fill();
            } else if (tx === 43) {
              g.fillStyle = '#4f5547';
              g.fillRect(px + S - 9, py, 9, S + 0.5);
              g.fillStyle = '#9aa18e';
              g.fillRect(px + S - 6.5, py, 5, S + 0.5);
              g.fillStyle = 'rgba(77, 124, 15, 0.72)';
              g.beginPath();
              g.ellipse(px + S - 4.5, py + S * 0.5, 4.5, 9, 0, 0, Math.PI * 2);
              g.fill();
            }
          } else {
            const stepW = S / steps;
            for (let st = 0; st < steps; st++) {
              const sx = px + st * stepW;
              const treadCol = isWest
                ? ['#6f7567', '#7b8172', '#878d7d', '#939988'][st]
                : ['#939988', '#878d7d', '#7b8172', '#6f7567'][st];
              g.fillStyle = treadCol;
              g.fillRect(sx, py + 1, stepW, S - 2);
              const riserX = isWest ? sx : sx + stepW - 4.5;
              g.fillStyle = '#3b4134';
              g.fillRect(riserX, py + 1, 4.5, S - 2);
              g.fillStyle = '#aeb5a2';
              g.fillRect(isWest ? sx + 4.5 : sx + 1, py + 2, 2, S - 4);
            }
            if (ty === 40) {
              g.fillStyle = '#4f5547';
              g.fillRect(px, py, S + 0.5, 9);
              g.fillStyle = '#9aa18e';
              g.fillRect(px, py + 1.5, S + 0.5, 5);
              g.fillStyle = 'rgba(77, 124, 15, 0.72)';
              g.beginPath();
              g.ellipse(px + S * 0.5, py + 4.5, 9, 4.5, 0, 0, Math.PI * 2);
              g.fill();
            } else if (ty === 43) {
              g.fillStyle = '#4f5547';
              g.fillRect(px, py + S - 9, S + 0.5, 9);
              g.fillStyle = '#9aa18e';
              g.fillRect(px, py + S - 6.5, S + 0.5, 5);
              g.fillStyle = 'rgba(77, 124, 15, 0.72)';
              g.beginPath();
              g.ellipse(px + S * 0.5, py + S - 4.5, 9, 4.5, 0, 0, Math.PI * 2);
              g.fill();
            }
          }
        }
      }
    }

    this.terrainCacheCanvas = c;
  }

  private repaintTerrainTile(tx: number, ty: number) {
    if (!this.terrainCacheCanvas) return;
    const scale = 1.5;
    const S = TILE_SIZE * scale;
    const g = this.terrainCacheCanvas.getContext('2d')!;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    const idx = ty * this.mapTiles + tx;
    const t = this.map.tiles[idx];
    const v = this.map.variants[idx];
    const isSnow = this.mapId === 'crimson_quarry';
    const isMidDarkGrass = this.mapId === 'split_isle';
    const isDarkGrass = this.mapId === 'ruined_grove' || this.mapId === 'sunken_swamp';
    if (t === 3) {
      g.fillStyle = isSnow ? '#7cd0ea' : this.mapId === 'sunken_swamp' ? '#175a8d' : '#1e63c4';
      g.fillRect(tx * S, ty * S, S, S);
    } else if (t === 4) {
      g.fillStyle = isSnow ? '#7cd0ea' : this.mapId === 'sunken_swamp' ? '#175a8d' : '#1e63c4';
      g.fillRect(tx * S, ty * S, S, S);
      g.drawImage(getTerrainTile('bridge', v), tx * S, ty * S, S, S);
    } else if (t === 5 || t === 6) {
      g.fillStyle = '#828878';
      g.fillRect(tx * S, ty * S, S, S);
    } else {
      g.fillStyle =
        this.mapId === 'canyon_pass'
          ? '#dfbe84'
          : isSnow
          ? '#e2edf5'
          : isMidDarkGrass
          ? '#61a455'
          : isDarkGrass
          ? '#538e4a'
          : '#6eb861';
      g.fillRect(tx * S, ty * S, S, S);
    }
  }

  private pickObstacleAt(wx: number, wy: number, pad = 4): MapObstacle | null {
    for (const obs of this.map.obstacles ?? []) {
      if (obs.hp <= 0) continue;
      const x0 = obs.tx * TILE_SIZE - pad;
      const y0 = obs.ty * TILE_SIZE - pad;
      const x1 = (obs.tx + obs.tileWidth) * TILE_SIZE + pad;
      const y1 = (obs.ty + obs.tileHeight) * TILE_SIZE + pad;
      if (wx >= x0 && wx <= x1 && wy >= y0 && wy <= y1) {
        return obs;
      }
    }
    return null;
  }

  private renderWaterfalls(ctx: CanvasRenderingContext2D) {
    const waterfalls = this.map.waterfalls;
    if (!waterfalls || waterfalls.length === 0) return;
    const t = this.sim.timeElapsed;

    for (const wf of waterfalls) {
      const halfW = wf.width * 0.5;
      ctx.save();
      ctx.translate(wf.x, wf.y);
      // Flow INTO the map from the outer cliff edge (+x in local coords points toward map interior)
      const rot = wf.dir === 'w' ? 0 : wf.dir === 'n' ? Math.PI * 0.5 : wf.dir === 'e' ? Math.PI : -Math.PI * 0.5;
      ctx.rotate(rot);

      // Flanking cliff canyon gorge walls at the border entrance
      ctx.fillStyle = '#333d32';
      ctx.beginPath();
      ctx.roundRect(-34, -halfW - 14, 72, 18, 6);
      ctx.roundRect(-34, halfW - 4, 72, 18, 6);
      ctx.fill();
      ctx.fillStyle = '#5c6b58';
      ctx.beginPath();
      ctx.roundRect(-32, -halfW - 11, 66, 12, 5);
      ctx.roundRect(-32, halfW - 1, 66, 12, 5);
      ctx.fill();

      // Mossy crest caps atop the gorge walls
      ctx.fillStyle = '#4d7c0f';
      ctx.beginPath();
      ctx.ellipse(-8, -halfW - 5, 18, 5, 0, 0, Math.PI * 2);
      ctx.ellipse(-8, halfW + 5, 18, 5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Feeder cliff lip stream pouring INTO the river basin along +x
      const plungeGrad = ctx.createLinearGradient(-30, 0, 44, 0);
      plungeGrad.addColorStop(0, '#0f172a');
      plungeGrad.addColorStop(0.28, '#1d4ed8');
      plungeGrad.addColorStop(0.62, '#38bdf8');
      plungeGrad.addColorStop(1, 'rgba(186, 230, 253, 0.25)');
      ctx.fillStyle = plungeGrad;
      ctx.fillRect(-28, -halfW + 2, 72, wf.width - 4);

      // Animated cascading turquoise & white water jets rushing INTO the map
      const streamCount = 11;
      for (let i = 0; i < streamCount; i++) {
        const yOff = -halfW + 7 + (i / (streamCount - 1)) * (wf.width - 14);
        const speed = 64 + (i % 3) * 18;
        const phase = (t * speed + i * 19) % 56;
        ctx.strokeStyle = i % 2 === 0 ? 'rgba(240, 249, 255, 0.86)' : 'rgba(125, 211, 252, 0.78)';
        ctx.lineWidth = i % 3 === 0 ? 3.5 : 2.3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-22 + phase * 0.55, yOff);
        ctx.lineTo(Math.min(44, -22 + phase + 18), yOff);
        ctx.stroke();
      }

      // Frothy arched crest where external mountain stream plunges over the cliff edge
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(-6, -halfW + 4);
      ctx.quadraticCurveTo(2, 0, -6, halfW - 4);
      ctx.stroke();

      // Churning splash foam rings & rising mist spilling INTO the river
      for (let p = 0; p < 7; p++) {
        const py = -halfW + 10 + (p / 6) * (wf.width - 20);
        const bob = Math.sin(t * 4.8 + p * 1.4);
        const r = 9 + ((p + 1) % 3) * 3 + bob * 1.8;
        ctx.fillStyle = 'rgba(240, 249, 255, 0.58)';
        ctx.beginPath();
        ctx.arc(34 + bob * 2.5, py, r, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }
  }

  private renderThornHazards(ctx: CanvasRenderingContext2D, viewLeft: number, viewTop: number, viewRight: number, viewBottom: number) {
    const hazards = this.map.hazards;
    if (!hazards || hazards.length === 0) return;
    const minX = (viewLeft - 2) * TILE_SIZE;
    const maxX = (viewRight + 2) * TILE_SIZE;
    const minY = (viewTop - 2) * TILE_SIZE;
    const maxY = (viewBottom + 2) * TILE_SIZE;

    for (const hz of hazards) {
      if (hz.x < minX || hz.x > maxX || hz.y < minY || hz.y > maxY) continue;
      const htx = Math.floor(hz.x / TILE_SIZE);
      const hty = Math.floor(hz.y / TILE_SIZE);
      const hasN = hty > 0 && this.map.tiles[(hty - 1) * this.mapTiles + htx] === 2;
      const hasS = hty < this.mapTiles - 1 && this.map.tiles[(hty + 1) * this.mapTiles + htx] === 2;
      const hasW = htx > 0 && this.map.tiles[hty * this.mapTiles + (htx - 1)] === 2;
      const hasE = htx < this.mapTiles - 1 && this.map.tiles[hty * this.mapTiles + (htx + 1)] === 2;

      // Outward brace direction away from adjacent rock wall
      let outX = (hasW ? 1 : 0) - (hasE ? 1 : 0);
      let outY = (hasN ? 1 : 0) - (hasS ? 1 : 0);
      if (outX === 0 && outY === 0) {
        outX = Math.cos(hz.variant * 1.6);
        outY = Math.sin(hz.variant * 1.6);
      }
      const baseAngle = Math.atan2(outY, outX);

      ctx.save();
      ctx.translate(hz.x, hz.y);

      // Subtle danger soil bed & dark mud earth around the braced stake barricade
      ctx.fillStyle = 'rgba(41, 24, 14, 0.72)';
      ctx.beginPath();
      ctx.ellipse(0, 3, hz.radius * 0.96, hz.radius * 0.68, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(153, 27, 27, 0.34)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(0, 2, hz.radius + 1.5, (hz.radius + 1.5) * 0.76, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Bracing cross-log pressed toward the rock cliff
      ctx.save();
      ctx.rotate(baseAngle + Math.PI * 0.5);
      ctx.fillStyle = '#3b2110';
      ctx.beginPath();
      ctx.roundRect(-14, -2.5, 28, 6.5, 2.5);
      ctx.fill();
      ctx.fillStyle = '#6b3e1f';
      ctx.fillRect(-13, -1.5, 26, 3);
      ctx.restore();

      // Sharp brown wooden briar stakes jutting outward & upward from the rock wall
      const stakeSpecs = [
        { ox: -7, oy: 4, dAng: -0.58, len: 18, w: 3.1 },
        { ox: 6, oy: 4, dAng: 0.58, len: 18, w: 3.1 },
        { ox: -4, oy: 1, dAng: -0.28, len: 22, w: 3.5 },
        { ox: 4, oy: 1, dAng: 0.28, len: 22, w: 3.5 },
        { ox: 0, oy: 0, dAng: 0.0, len: 24, w: 3.8 },
        { ox: -9, oy: -2, dAng: -0.82, len: 15, w: 2.8 },
        { ox: 9, oy: -2, dAng: 0.82, len: 15, w: 2.8 },
      ];

      for (let i = 0; i < stakeSpecs.length; i++) {
        const sp = stakeSpecs[i];
        const ang = baseAngle + sp.dAng + ((hz.variant + i) % 3 - 1) * 0.06;
        const bx = sp.ox - Math.cos(baseAngle) * 5;
        const by = sp.oy - Math.sin(baseAngle) * 5;
        const tipX = bx + Math.cos(ang) * sp.len;
        const tipY = by + Math.sin(ang) * sp.len - 5; // slight 2.5D upward spike pitch
        const px = -Math.sin(ang) * sp.w;
        const py = Math.cos(ang) * sp.w;

        // Ground shadow under each stake
        ctx.strokeStyle = 'rgba(12, 8, 5, 0.42)';
        ctx.lineWidth = sp.w * 1.45;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(bx + 1, by + 3);
        ctx.lineTo(tipX + 2, tipY + 6);
        ctx.stroke();

        // Dark bark wooden stake body
        ctx.fillStyle = '#4a2511';
        ctx.beginPath();
        ctx.moveTo(bx + px, by + py);
        ctx.lineTo(tipX, tipY);
        ctx.lineTo(bx - px, by - py);
        ctx.closePath();
        ctx.fill();

        // Warm brown timber grain facet
        ctx.fillStyle = i % 2 === 0 ? '#7c4521' : '#6b3a1b';
        ctx.beginPath();
        ctx.moveTo(bx + px * 0.65, by + py * 0.65);
        ctx.lineTo(tipX, tipY);
        ctx.lineTo(bx - px * 0.25, by - py * 0.25);
        ctx.closePath();
        ctx.fill();

        // Whittle-sharpened pale wood tip
        ctx.fillStyle = '#d6b48c';
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - (tipX - bx) * 0.28 + px * 0.42, tipY - (tipY - by) * 0.28 + py * 0.42);
        ctx.lineTo(tipX - (tipX - bx) * 0.28 - px * 0.32, tipY - (tipY - by) * 0.28 - py * 0.32);
        ctx.closePath();
        ctx.fill();

        // Tiny side thorn barb along stake shaft
        if (i % 2 === 0) {
          const midX = (bx + tipX) * 0.52;
          const midY = (by + tipY) * 0.52;
          const sideSign = i % 4 === 0 ? 1 : -1;
          ctx.strokeStyle = '#3f1e0c';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(midX, midY);
          ctx.lineTo(midX + px * 1.45 * sideSign, midY + py * 1.45 * sideSign - 1.5);
          ctx.stroke();
        }
      }

      // Woven rope lashing & briar moss at stake base
      ctx.strokeStyle = '#a16207';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(-Math.cos(baseAngle) * 3, -Math.sin(baseAngle) * 3, 5.5, baseAngle - 1.1, baseAngle + 1.1);
      ctx.stroke();
      ctx.fillStyle = '#4d7c0f';
      ctx.beginPath();
      ctx.ellipse(-Math.cos(baseAngle) * 6, -Math.sin(baseAngle) * 6 + 2, 6, 3.5, baseAngle + 1.4, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }

  private renderDestructibleObstacle(
    ctx: CanvasRenderingContext2D,
    obs: MapObstacle,
    hoveredObsId: number | null,
    hasSelectedAttackers: boolean
  ) {
    const x0 = obs.tx * TILE_SIZE;
    const y0 = obs.ty * TILE_SIZE;
    const w = obs.tileWidth * TILE_SIZE;
    const h = obs.tileHeight * TILE_SIZE;
    const isHovered = hoveredObsId === obs.id;
    const damageRatio = Math.max(0, 1 - obs.hp / obs.maxHp);
    const kind = obs.variant % 4;

    const drawStandingColumn = (cx: number, cy: number, radius: number, height: number, brokenTop: boolean) => {
      // Drop shadow
      ctx.fillStyle = 'rgba(10, 16, 10, 0.36)';
      ctx.beginPath();
      ctx.ellipse(cx + 4, cy + 4, radius * 1.32, radius * 0.72, 0, 0, Math.PI * 2);
      ctx.fill();
      // Plinth base
      ctx.fillStyle = '#57534e';
      ctx.beginPath();
      ctx.roundRect(cx - radius * 1.18, cy - radius * 0.45, radius * 2.36, radius * 1.1, 3);
      ctx.fill();
      ctx.fillStyle = '#78716c';
      ctx.fillRect(cx - radius * 1.05, cy - radius * 0.35, radius * 2.1, radius * 0.45);
      // Column shaft
      const grad = ctx.createLinearGradient(cx - radius, 0, cx + radius, 0);
      grad.addColorStop(0, '#57534e');
      grad.addColorStop(0.38, '#d6d3d1');
      grad.addColorStop(0.75, '#a8a29e');
      grad.addColorStop(1, '#44403c');
      ctx.fillStyle = grad;
      ctx.fillRect(cx - radius, cy - height, radius * 2, height);
      // Vertical fluting grooves
      ctx.strokeStyle = '#57534e';
      ctx.lineWidth = 1.1;
      for (let f = -1; f <= 1; f++) {
        ctx.beginPath();
        ctx.moveTo(cx + f * (radius * 0.48), cy - height + 3);
        ctx.lineTo(cx + f * (radius * 0.48), cy - 1);
        ctx.stroke();
      }
      // Jagged fractured crown or carved capital ring
      if (brokenTop) {
        ctx.fillStyle = '#a8a29e';
        ctx.beginPath();
        ctx.moveTo(cx - radius, cy - height);
        ctx.lineTo(cx - radius * 0.4, cy - height - 5);
        ctx.lineTo(cx + radius * 0.2, cy - height - 1);
        ctx.lineTo(cx + radius * 0.75, cy - height - 6);
        ctx.lineTo(cx + radius, cy - height + 1);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = '#292524';
        ctx.lineWidth = 1.1;
        ctx.stroke();
      } else {
        ctx.fillStyle = '#d6d3d1';
        ctx.beginPath();
        ctx.roundRect(cx - radius * 1.25, cy - height - 5, radius * 2.5, 6, 2);
        ctx.fill();
        ctx.strokeStyle = '#44403c';
        ctx.stroke();
      }
      // Hanging moss
      ctx.fillStyle = '#4d7c0f';
      ctx.beginPath();
      ctx.ellipse(cx - radius * 0.35, cy - height * 0.45, radius * 0.6, 3.8, 0.2, 0, Math.PI * 2);
      ctx.fill();
    };

    const drawFallenDrum = (cx: number, cy: number, angle: number, len: number, thick: number) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);
      ctx.fillStyle = 'rgba(10, 16, 10, 0.32)';
      ctx.beginPath();
      ctx.roundRect(-len * 0.5 + 2, -thick * 0.5 + 3, len, thick, 4);
      ctx.fill();
      ctx.fillStyle = '#78716c';
      ctx.beginPath();
      ctx.roundRect(-len * 0.5, -thick * 0.5, len, thick, 4);
      ctx.fill();
      ctx.fillStyle = '#d6d3d1';
      ctx.fillRect(-len * 0.44, -thick * 0.4, len * 0.88, thick * 0.36);
      ctx.strokeStyle = '#44403c';
      ctx.lineWidth = 1.1;
      for (let g = -1; g <= 1; g += 2) {
        ctx.beginPath();
        ctx.moveTo(-len * 0.4, g * thick * 0.16);
        ctx.lineTo(len * 0.4, g * thick * 0.16);
        ctx.stroke();
      }
      ctx.strokeStyle = '#292524';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(-len * 0.5, -thick * 0.5, len, thick, 4);
      ctx.stroke();
      ctx.restore();
    };

    ctx.save();
    ctx.translate(x0, y0);

    // Soft natural ground shadow beneath broken stones (no grey background box!)
    ctx.fillStyle = 'rgba(10, 18, 10, 0.22)';
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.58, w * 0.43, h * 0.34, 0, 0, Math.PI * 2);
    ctx.fill();

    if (kind === 0) {
      // Variant 0: Shattered Twin Fluted Pillars + Toppled Column Drum
      drawFallenDrum(w * 0.54, h * 0.66, 0.28, 36, 13);
      drawStandingColumn(w * 0.29, h * 0.58, 9.8, 26, true);
      drawStandingColumn(w * 0.72, h * 0.43, 8.8, 21, true);
    } else if (kind === 1) {
      // Variant 1: Crumbled Jagged Temple Rock Bastion & Carved Wall Blocks
      const rocks = [
        { cx: w * 0.32, cy: h * 0.42, rx: 16, ry: 12, dark: '#57534e', top: '#a8a29e' },
        { cx: w * 0.66, cy: h * 0.38, rx: 15, ry: 13, dark: '#4b5563', top: '#9ca3af' },
        { cx: w * 0.46, cy: h * 0.66, rx: 18, ry: 11, dark: '#57534e', top: '#b8b2a8' },
        { cx: w * 0.74, cy: h * 0.68, rx: 11, ry: 8, dark: '#44403c', top: '#78716c' },
      ];
      for (const r of rocks) {
        ctx.fillStyle = 'rgba(10, 16, 10, 0.28)';
        ctx.beginPath();
        ctx.ellipse(r.cx + 2, r.cy + 3, r.rx * 1.05, r.ry * 0.9, 0.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = r.dark;
        ctx.beginPath();
        ctx.ellipse(r.cx, r.cy, r.rx, r.ry, 0.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = r.top;
        ctx.beginPath();
        ctx.ellipse(r.cx - 1.5, r.cy - 2.5, r.rx * 0.78, r.ry * 0.68, 0.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#292524';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.ellipse(r.cx, r.cy, r.rx, r.ry, 0.15, 0, Math.PI * 2);
        ctx.stroke();
      }
      // Carved golden-moss rune strip on upper bastion stone
      ctx.strokeStyle = '#84cc16';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(w * 0.24, h * 0.38);
      ctx.lineTo(w * 0.38, h * 0.38);
      ctx.lineTo(w * 0.34, h * 0.45);
      ctx.stroke();
    } else if (kind === 2) {
      // Variant 2: Collapsed Stone Archway & Fallen Keystone Lintels
      drawFallenDrum(w * 0.5, h * 0.58, -0.22, 36, 12);
      drawStandingColumn(w * 0.25, h * 0.55, 8.5, 22, false);
      drawStandingColumn(w * 0.76, h * 0.55, 8.5, 19, true);
      // Fallen carved arch lintel slab on front right
      ctx.fillStyle = '#a8a29e';
      ctx.beginPath();
      ctx.roundRect(w * 0.36, h * 0.66, w * 0.42, 13, 3);
      ctx.fill();
      ctx.strokeStyle = '#292524';
      ctx.lineWidth = 1.3;
      ctx.stroke();
    } else {
      // Variant 3: Fractured Runed Obelisk & Mossy Cairn
      const cairn = [
        [w * 0.28, h * 0.64, 12, 9],
        [w * 0.72, h * 0.64, 13, 9],
        [w * 0.52, h * 0.72, 14, 8],
      ];
      for (const [bx, by, rx, ry] of cairn) {
        ctx.fillStyle = 'rgba(10, 16, 10, 0.28)';
        ctx.beginPath();
        ctx.ellipse(bx + 2, by + 2.5, rx * 1.05, ry * 0.9, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#57534e';
        ctx.beginPath();
        ctx.ellipse(bx, by, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#a8a29e';
        ctx.beginPath();
        ctx.ellipse(bx - 1, by - 2, rx * 0.75, ry * 0.65, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      // Tall tapered broken stone obelisk in center
      ctx.fillStyle = '#44403c';
      ctx.beginPath();
      ctx.moveTo(w * 0.36, h * 0.6);
      ctx.lineTo(w * 0.41, h * 0.14);
      ctx.lineTo(w * 0.54, h * 0.08);
      ctx.lineTo(w * 0.61, h * 0.18);
      ctx.lineTo(w * 0.64, h * 0.6);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#9ca3af';
      ctx.beginPath();
      ctx.moveTo(w * 0.39, h * 0.58);
      ctx.lineTo(w * 0.43, h * 0.16);
      ctx.lineTo(w * 0.52, h * 0.11);
      ctx.lineTo(w * 0.52, h * 0.58);
      ctx.closePath();
      ctx.fill();
      // Carved glowing jade glyph ring
      ctx.strokeStyle = '#a3e635';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(w * 0.45, h * 0.31, w * 0.1, w * 0.12);
    }

    // Lush creeping moss cushions, hanging vines & tiny ruin ferns
    const mossPatches = [
      { mx: w * 0.24, my: h * 0.28, rx: 10, ry: 5.5, col: '#4d7c0f' },
      { mx: w * 0.7, my: h * 0.52, rx: 11, ry: 6, col: '#3f6212' },
      { mx: w * 0.36, my: h * 0.72, rx: 10, ry: 5, col: '#65a30d' },
      { mx: w * 0.58, my: h * 0.24, rx: 8, ry: 4.5, col: '#84cc16' },
    ];
    for (const mp of mossPatches) {
      ctx.fillStyle = mp.col;
      ctx.beginPath();
      ctx.ellipse(mp.mx, mp.my, mp.rx, mp.ry, 0.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Progressive structural fracture cracks when chipped
    if (damageRatio > 0.08) {
      ctx.strokeStyle = '#1c1917';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(w * 0.25, h * 0.25);
      ctx.lineTo(w * 0.44, h * 0.48);
      ctx.lineTo(w * 0.36, h * 0.74);
      if (damageRatio > 0.45) {
        ctx.moveTo(w * 0.72, h * 0.24);
        ctx.lineTo(w * 0.54, h * 0.52);
        ctx.lineTo(w * 0.74, h * 0.74);
      }
      ctx.stroke();
    }

    if ((obs.hitFlashTimer ?? 0) > 0) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.38)';
      ctx.beginPath();
      ctx.ellipse(w * 0.5, h * 0.5, w * 0.42, h * 0.36, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    if (isHovered) {
      ctx.strokeStyle = hasSelectedAttackers ? '#fbbf24' : '#cbd5e1';
      ctx.lineWidth = 2.0;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.ellipse(w * 0.5, h * 0.52, w * 0.47, h * 0.42, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (obs.hp < obs.maxHp || isHovered) {
      this.drawEntityBars(ctx, w * 0.5, -6, 54, obs.hp, obs.maxHp, 0, 0, false, false);
      if (isHovered) {
        ctx.font = 'bold 10px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#fef08a';
        ctx.fillText(
          hasSelectedAttackers ? `Attack Ruin (${Math.ceil(obs.hp)}/${obs.maxHp})` : `Mossy Ruin (${Math.ceil(obs.hp)}/${obs.maxHp})`,
          w * 0.5,
          -14
        );
      }
    }

    ctx.restore();
  }

  private renderEvergreenTreeStump(ctx: CanvasRenderingContext2D, tx: number, ty: number, sc: number) {
    ctx.save();
    ctx.translate(tx, ty);
    // Crisp cool cast shadow on snow
    ctx.fillStyle = 'rgba(26, 54, 78, 0.24)';
    ctx.beginPath();
    ctx.ellipse(9 * sc, 5 * sc, 24 * sc, 11 * sc, 0.14, 0, Math.PI * 2);
    ctx.fill();
    // Stump & bark roots anchored firmly on the impassable tile
    ctx.fillStyle = '#472c18';
    ctx.beginPath();
    ctx.ellipse(0, 3 * sc, 8.8 * sc, 5.2 * sc, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#5c3a21';
    ctx.beginPath();
    ctx.roundRect(-5.6 * sc, -16 * sc, 11.2 * sc, 20 * sc, 3.2 * sc);
    ctx.fill();
    ctx.fillStyle = '#7c5132';
    ctx.fillRect(-3.6 * sc, -15 * sc, 3.2 * sc, 17 * sc);
    // Little ring of settled snow around the stump base
    ctx.fillStyle = 'rgba(241, 248, 253, 0.85)';
    ctx.beginPath();
    ctx.ellipse(-4.5 * sc, 3.8 * sc, 5.0 * sc, 2.2 * sc, -0.15, 0, Math.PI * 2);
    ctx.ellipse(4.8 * sc, 4.2 * sc, 4.5 * sc, 2.0 * sc, 0.12, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private renderEvergreenTreeCanopy(ctx: CanvasRenderingContext2D, tx: number, ty: number, sc: number, variant: number) {
    ctx.save();
    ctx.translate(tx, ty);
    const sway = Math.sin(this.sim.timeElapsed * 0.9 + tx * 0.02 + ty * 0.017) * 1.1;
    const tiers = [
      { y: -12, rx: 28, ry: 20, dark: '#0f2e24', mid: '#1b4a3a', snow: '#d9ecf8' },
      { y: -27, rx: 23, ry: 17, dark: '#12382c', mid: '#215946', snow: '#e6f3fb' },
      { y: -41, rx: 16.5, ry: 13.5, dark: '#164234', mid: '#286b54', snow: '#f4fafe' },
      { y: -53, rx: 9.5, ry: 8.5, dark: '#1c4f3e', mid: '#317d63', snow: '#ffffff' },
    ];
    for (let i = 0; i < tiers.length; i++) {
      const tr = tiers[i];
      const ox = sway * (i * 0.35);
      const y = tr.y * sc;
      const rx = tr.rx * sc;
      const ry = tr.ry * sc;
      // Scalloped pine bough tier
      ctx.fillStyle = tr.dark;
      ctx.beginPath();
      const spikes = 7 + (variant % 2);
      for (let s = 0; s < spikes * 2; s++) {
        const a = (s / (spikes * 2)) * Math.PI * 2 - Math.PI * 0.5;
        const radMul = s % 2 === 0 ? 1.0 : 0.72;
        const px = ox + Math.cos(a) * rx * radMul;
        const py = y + Math.sin(a) * ry * radMul;
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();

      // Lit upper evergreen needles
      ctx.fillStyle = tr.mid;
      ctx.beginPath();
      for (let s = 0; s < spikes * 2; s++) {
        const a = (s / (spikes * 2)) * Math.PI * 2 - Math.PI * 0.5;
        const radMul = s % 2 === 0 ? 0.84 : 0.58;
        const px = ox - 1.2 * sc + Math.cos(a) * rx * radMul;
        const py = y - 2.2 * sc + Math.sin(a) * ry * radMul;
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();

      // Crisp frosted snow resting on the top bough tips
      ctx.fillStyle = tr.snow;
      ctx.beginPath();
      ctx.ellipse(ox - 1.8 * sc, y - ry * 0.28, rx * 0.48, ry * 0.30, -0.1, 0, Math.PI * 2);
      ctx.ellipse(ox + 3.2 * sc, y - ry * 0.14, rx * 0.28, ry * 0.18, 0.25, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private renderSwampTreeBase(ctx: CanvasRenderingContext2D, treeX: number, treeY: number) {
    ctx.save();
    ctx.translate(treeX, treeY);

    // Wide dappled canopy shadow on the central swamp island
    ctx.fillStyle = 'rgba(8, 18, 10, 0.34)';
    ctx.beginPath();
    ctx.ellipse(4, 8, 108, 76, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(8, 18, 10, 0.38)';
    ctx.beginPath();
    ctx.ellipse(0, 5, 48, 30, 0, 0, Math.PI * 2);
    ctx.fill();

    // Rich moss mound ring surrounding the trunk flare
    ctx.fillStyle = '#365314';
    ctx.beginPath();
    ctx.ellipse(0, 4, 42, 26, 0, 0, Math.PI * 2);
    ctx.fill();

    // Spreading gnarled buttress roots gripping the muddy turf
    const roots = [
      { ang: -2.4, len: 52, w: 12 },
      { ang: -1.65, len: 42, w: 10 },
      { ang: -0.7, len: 50, w: 11 },
      { ang: 0.15, len: 58, w: 13 },
      { ang: 0.95, len: 56, w: 14 },
      { ang: 1.78, len: 50, w: 13 },
      { ang: 2.55, len: 55, w: 13 },
    ];
    for (let i = 0; i < roots.length; i++) {
      const r = roots[i];
      const rx = Math.cos(r.ang) * r.len;
      const ry = Math.sin(r.ang) * r.len * 0.72 + 4;
      const mx = rx * 0.55 + Math.sin(i * 1.9) * 6;
      const my = ry * 0.55 - 4;

      ctx.lineCap = 'round';
      ctx.strokeStyle = '#29170b';
      ctx.lineWidth = r.w + 3;
      ctx.beginPath();
      ctx.moveTo(Math.cos(r.ang) * 14, Math.sin(r.ang) * 9);
      ctx.quadraticCurveTo(mx, my, rx, ry);
      ctx.stroke();

      ctx.strokeStyle = '#5c381f';
      ctx.lineWidth = r.w - 1;
      ctx.beginPath();
      ctx.moveTo(Math.cos(r.ang) * 14, Math.sin(r.ang) * 9 - 1);
      ctx.quadraticCurveTo(mx, my - 2, rx, ry);
      ctx.stroke();

      // Velvety emerald moss strip growing along upper ridge of each root
      ctx.strokeStyle = i % 2 === 0 ? '#4d7c0f' : '#65a30d';
      ctx.lineWidth = Math.max(3, r.w * 0.45);
      ctx.beginPath();
      ctx.moveTo(Math.cos(r.ang) * 16, Math.sin(r.ang) * 10 - 3);
      ctx.quadraticCurveTo(mx, my - 4, rx * 0.78, ry * 0.78 - 2);
      ctx.stroke();
    }

    // Cypress root knees & emerald ferns emerging around the root perimeter
    const knees = [
      [-48, -18],
      [46, -16],
      [-52, 22],
      [50, 20],
      [-18, 34],
      [22, 32],
    ];
    for (const [kx, ky] of knees) {
      ctx.fillStyle = '#4a2c17';
      ctx.beginPath();
      ctx.ellipse(kx, ky, 5, 7.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#65a30d';
      ctx.beginPath();
      ctx.ellipse(kx - 1, ky - 3, 4.2, 3.2, 0.2, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  private renderSwampTreeTrunk(ctx: CanvasRenderingContext2D, treeX: number, treeY: number) {
    ctx.save();
    ctx.translate(treeX, treeY);

    // Massive ancient cypress trunk flared smoothly into the root collar
    const barkGrad = ctx.createLinearGradient(-32, 0, 32, 0);
    barkGrad.addColorStop(0, '#27150a');
    barkGrad.addColorStop(0.28, '#4a2d18');
    barkGrad.addColorStop(0.54, '#6b4426');
    barkGrad.addColorStop(0.82, '#3d2413');
    barkGrad.addColorStop(1, '#1e1007');

    ctx.fillStyle = barkGrad;
    ctx.beginPath();
    ctx.moveTo(-34, 14);
    ctx.quadraticCurveTo(-24, -12, -22, -48);
    ctx.quadraticCurveTo(-26, -74, -44, -92);
    ctx.lineTo(-28, -98);
    ctx.quadraticCurveTo(-12, -78, -6, -68);
    ctx.quadraticCurveTo(2, -82, 26, -98);
    ctx.lineTo(44, -90);
    ctx.quadraticCurveTo(25, -72, 22, -46);
    ctx.quadraticCurveTo(24, -10, 35, 14);
    ctx.quadraticCurveTo(0, 24, -34, 14);
    ctx.closePath();
    ctx.fill();

    // Deep vertical bark furrows & twisted ancient timber grain
    ctx.strokeStyle = '#1b0e06';
    ctx.lineWidth = 2.0;
    ctx.lineCap = 'round';
    for (const fx of [-18, -9, 1, 10, 19]) {
      ctx.beginPath();
      ctx.moveTo(fx * 1.15, 14);
      ctx.quadraticCurveTo(fx + (fx < 0 ? 3 : -3), -24, fx * 0.85, -66);
      ctx.stroke();
    }
    ctx.strokeStyle = '#855836';
    ctx.lineWidth = 1.4;
    for (const hx of [-12, -3, 7]) {
      ctx.beginPath();
      ctx.moveTo(hx, 8);
      ctx.quadraticCurveTo(hx - 2, -22, hx + 1, -56);
      ctx.stroke();
    }

    // Dark hollow knot midway up the trunk
    ctx.fillStyle = '#140a04';
    ctx.beginPath();
    ctx.ellipse(-4, -28, 6.5, 9.5, 0.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#65a30d';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(-4, -28, 8.5, 0.15, Math.PI * 0.9);
    ctx.stroke();

    // Climbing moss patches & warm golden shelf-fungi brackets along bark
    const mossSpots = [
      { x: -16, y: -10, rx: 8, ry: 5, col: '#4d7c0f' },
      { x: 14, y: -22, rx: 9, ry: 5.5, col: '#3f6212' },
      { x: -8, y: -52, rx: 10, ry: 5, col: '#65a30d' },
      { x: 11, y: -62, rx: 8, ry: 4.5, col: '#4d7c0f' },
    ];
    for (const ms of mossSpots) {
      ctx.fillStyle = ms.col;
      ctx.beginPath();
      ctx.ellipse(ms.x, ms.y, ms.rx, ms.ry, 0.15, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const [fx, fy, fw] of [
      [-19, -36, 9],
      [-16, -42, 7],
      [18, -8, 10],
    ]) {
      ctx.fillStyle = '#d97706';
      ctx.beginPath();
      ctx.ellipse(fx, fy, fw, 3.4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fde68a';
      ctx.beginPath();
      ctx.ellipse(fx, fy - 1, fw * 0.72, 1.8, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  private renderSwampTreeCanopy(ctx: CanvasRenderingContext2D, treeX: number, treeY: number) {
    const t = this.sim.timeElapsed;
    // Fade canopy gently when any visible ground unit passes under the upper boughs so units remain clearly visible
    const unitBehindCanopy = this.sim.units.some((u) => {
      if (u.hp <= 0 || u.transportId != null) return false;
      const def = UNIT_DEFS[u.defId];
      if (!def || def.isFlyer) return false;
      return u.y < treeY + 8 && Math.hypot(u.x - treeX, u.y - (treeY - 46)) < 108;
    });

    ctx.save();
    ctx.translate(treeX, treeY - 82);
    ctx.globalAlpha = unitBehindCanopy ? 0.54 : 0.95;

    // Spreading primary wooden limbs supporting the crown
    ctx.strokeStyle = '#3d2413';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    for (const [lx, ly] of [
      [-58, -16],
      [62, -14],
      [-34, -44],
      [38, -42],
      [0, -52],
    ]) {
      ctx.beginPath();
      ctx.moveTo(0, 12);
      ctx.lineTo(lx, ly);
      ctx.stroke();
    }

    // Deep outer shadow foliage crown
    const shadowLobes = [
      [-64, 6, 44, 34],
      [66, 8, 46, 34],
      [-46, -26, 48, 36],
      [48, -24, 48, 36],
      [0, -38, 54, 40],
      [-18, 12, 46, 32],
      [22, 12, 44, 32],
    ];
    ctx.fillStyle = '#143318';
    for (const [cx, cy, rx, ry] of shadowLobes) {
      ctx.beginPath();
      ctx.ellipse(cx, cy + 5, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Mid-layer rich swamp moss canopy clusters
    const midLobes = [
      { cx: -62, cy: 2, rx: 40, ry: 30, col: '#245222' },
      { cx: 64, cy: 4, rx: 42, ry: 30, col: '#245222' },
      { cx: -42, cy: -28, rx: 44, ry: 33, col: '#2d6629' },
      { cx: 44, cy: -26, rx: 44, ry: 33, col: '#2d6629' },
      { cx: -16, cy: 8, rx: 42, ry: 28, col: '#2e6b27' },
      { cx: 20, cy: 8, rx: 40, ry: 28, col: '#295e23' },
      { cx: 0, cy: -40, rx: 50, ry: 36, col: '#34742d' },
    ];
    for (const l of midLobes) {
      ctx.fillStyle = l.col;
      ctx.beginPath();
      ctx.ellipse(l.cx, l.cy, l.rx, l.ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Sunlit upper chartreuse & velvety moss foliage crowns
    const topLobes = [
      { cx: -54, cy: -6, rx: 24, ry: 17, col: '#4d7c0f' },
      { cx: 56, cy: -4, rx: 25, ry: 17, col: '#4d7c0f' },
      { cx: -32, cy: -34, rx: 28, ry: 20, col: '#65a30d' },
      { cx: 34, cy: -32, rx: 28, ry: 20, col: '#65a30d' },
      { cx: 0, cy: -46, rx: 32, ry: 22, col: '#65a30d' },
      { cx: -6, cy: -52, rx: 18, ry: 12, col: '#84cc16' },
      { cx: 26, cy: -38, rx: 14, ry: 10, col: '#84cc16' },
      { cx: -36, cy: -40, rx: 14, ry: 10, col: '#84cc16' },
    ];
    for (const l of topLobes) {
      ctx.fillStyle = l.col;
      ctx.beginPath();
      ctx.ellipse(l.cx, l.cy, l.rx, l.ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Draping Spanish moss curtains swaying gently in the swamp breeze
    const mossVines = [
      { x: -84, y: 12, len: 30 },
      { x: -66, y: 20, len: 36 },
      { x: -46, y: 22, len: 28 },
      { x: -24, y: 26, len: 34 },
      { x: 24, y: 26, len: 32 },
      { x: 46, y: 22, len: 36 },
      { x: 68, y: 20, len: 28 },
      { x: 86, y: 12, len: 32 },
    ];
    ctx.lineCap = 'round';
    for (let i = 0; i < mossVines.length; i++) {
      const mv = mossVines[i];
      const sway = Math.sin(t * 1.55 + i * 0.85) * 3.4;
      ctx.strokeStyle = i % 2 === 0 ? '#a3e635' : '#86efac';
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.moveTo(mv.x, mv.y);
      ctx.quadraticCurveTo(mv.x + sway * 0.4, mv.y + mv.len * 0.55, mv.x + sway, mv.y + mv.len);
      ctx.stroke();

      ctx.strokeStyle = '#65a30d';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(mv.x + 3, mv.y - 2);
      ctx.quadraticCurveTo(mv.x + 3 + sway * 0.4, mv.y + mv.len * 0.45, mv.x + 2 + sway * 0.85, mv.y + mv.len * 0.82);
      ctx.stroke();
    }

    // Gentle glowing golden swamp fireflies drifting around the canopy
    for (let f = 0; f < 6; f++) {
      const fa = t * 0.65 + f * 1.1;
      const fx = Math.cos(fa * 1.3 + f) * (46 + (f % 3) * 18);
      const fy = Math.sin(fa + f * 2) * 34 - 8;
      const glow = 0.45 + 0.55 * Math.sin(t * 4.2 + f * 1.9);
      ctx.fillStyle = `rgba(254, 240, 138, ${glow.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(fx, fy, 2.0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  public startLoop() {
    if (this.rafId !== null) return;
    this.lastFrameTime = performance.now();
    const tick = (now: number) => {
      const rawDt = (now - this.lastFrameTime) / 1000;
      this.lastFrameTime = now;
      const dt = Math.min(rawDt, 0.05);

      this.resizeCanvasIfNeeded();
      if (this.phase === 'PLAYING' || (this.isOnline && this.phase === 'PAUSED')) {
        this.update(dt);
      }
      this.render();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public destroy() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    sound.stopBattleMusic();
    this.unbindEvents();
  }

  public setPhase(phase: GamePhase) {
    this.phase = phase;
    this.heldKeys.clear();
    if (phase === 'TITLE_MENU' || phase === 'VICTORY' || phase === 'DEFEAT') {
      sound.stopBattleMusic();
    } else if (phase === 'PAUSED') {
      sound.setBattleMusicPaused(true);
    } else if (phase === 'PLAYING') {
      sound.setBattleMusicPaused(false);
    }
    this.emitHud();
  }

  public surrender() {
    if (this.isReplayMode || this.sim.isSandbox) return;
    if (this.phase !== 'PLAYING' && this.phase !== 'PAUSED') return;
    if (!this.isOnline && this.phase === 'PAUSED') {
      this.phase = 'PLAYING';
    }
    this.commandMode = 'normal';
    this.pendingBuildDefId = null;
    this.pendingTunnelOriginId = null;
    this.dispatchCommand({ type: 'surrender' });
    if (!this.isOnline) {
      this.drainActiveEvents();
      const myPlayer = this.getMyPlayer();
      if (this.sim.matchEnded || (myPlayer && !myPlayer.alive)) {
        this.recordReplayFrame(true);
        this.phase = 'DEFEAT';
        sound.stopBattleMusic();
        this.emitHud();
      }
    }
  }

  public toggleMute(): boolean {
    sound.setMasterMuted(!sound.muted);
    this.emitHud();
    return sound.muted;
  }

  public getPhase(): GamePhase {
    return this.phase;
  }

  private clampCamera() {
    const viewW = this.mainCanvas.width / this.zoom;
    const viewH = Math.max(120, this.mainCanvas.height - 168) / this.zoom;
    if (this.worldSize <= viewW) {
      this.camX = (this.worldSize - viewW) * 0.5;
    } else {
      this.camX = Math.max(0, Math.min(this.worldSize - viewW, this.camX));
    }
    if (this.worldSize <= viewH) {
      this.camY = (this.worldSize - viewH) * 0.5;
    } else {
      this.camY = Math.max(0, Math.min(this.worldSize - viewH, this.camY));
    }
  }

  public centerCameraOn(wx: number, wy: number) {
    const viewW = this.mainCanvas.width / this.zoom;
    const viewH = (this.mainCanvas.height - 168) / this.zoom;
    this.camX = wx - viewW / 2;
    this.camY = wy - viewH / 2;
    this.clampCamera();
  }

  public centerOnMinimapPoint(normX: number, normY: number) {
    this.centerCameraOn(normX * this.worldSize, normY * this.worldSize);
  }

  public commandMinimapLeftClick(normX: number, normY: number): boolean {
    if (
      !this.isReplayMode &&
      this.phase === 'PLAYING' &&
      (this.commandMode === 'attackMove' || this.commandMode === 'patrol')
    ) {
      const wx = Math.max(TILE_SIZE * 2, Math.min(this.worldSize - TILE_SIZE * 2, normX * this.worldSize));
      const wy = Math.max(TILE_SIZE * 2, Math.min(this.worldSize - TILE_SIZE * 2, normY * this.worldSize));
      const myUnits = this.getSelectedOwnedUnits();
      if (myUnits.length > 0) {
        this.dispatchCommand({
          type: this.commandMode === 'patrol' ? 'patrol' : 'attackMove',
          unitIds: myUnits.map((u) => u.id),
          x: wx,
          y: wy,
        });
      }
      this.commandMode = 'normal';
      this.emitHud();
      return true;
    }
    this.centerOnMinimapPoint(normX, normY);
    return false;
  }

  public commandMinimapRightClick(normX: number, normY: number) {
    if (this.phase !== 'PLAYING' || this.isReplayMode) return;
    const wx = Math.max(TILE_SIZE * 2, Math.min(this.worldSize - TILE_SIZE * 2, normX * this.worldSize));
    const wy = Math.max(TILE_SIZE * 2, Math.min(this.worldSize - TILE_SIZE * 2, normY * this.worldSize));
    const myUnits = this.getSelectedOwnedUnits();
    if (myUnits.length > 0) {
      const unitIds = myUnits.map((u) => u.id);
      if (this.commandMode === 'attackMove' || this.commandMode === 'patrol') {
        this.dispatchCommand({
          type: this.commandMode === 'patrol' ? 'patrol' : 'attackMove',
          unitIds,
          x: wx,
          y: wy,
        });
        this.commandMode = 'normal';
      } else {
        this.dispatchCommand({ type: 'move', unitIds, x: wx, y: wy });
      }
      this.emitHud();
    }
  }

  public uiSetSandboxSpawn(target: { kind: 'unit' | 'building'; defId: string; team: PlayerSlot } | null) {
    if (this.phase !== 'PLAYING' || !this.sim.isSandbox) return;
    this.sandboxSpawnTarget = target;
    this.pendingBuildDefId = null;
    this.commandMode = target ? 'sandboxSpawn' : 'normal';
    this.emitHud();
  }

  public uiSandboxClearArena() {
    if (this.phase !== 'PLAYING' || !this.sim.isSandbox) return;
    this.sim.sandboxClearArena();
    this.map = this.sim.map;
    this.selectedUnitIds = [];
    this.selectedBuildingIds = [];
    this.buildMenuCategory = null;
    this.particles = [];
    this.floatingTexts = [];
    this.splatterCache.clear();
    sound.order('move', this.getMyPlayer().race);
    this.emitHud();
  }

  public uiSandboxEnemyAttack() {
    if (this.phase !== 'PLAYING' || !this.sim.isSandbox) return;
    this.sim.sandboxOrderEnemiesAttack();
    this.drainActiveEvents();
    this.emitHud();
  }

  // ==================== UI COMMANDS ====================
  public uiSetCommandMode(
    mode:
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
      | 'butterflyDaze',
    buildDefId?: string
  ) {
    if (this.phase !== 'PLAYING' || (!this.isReplayMode && this.sim.startCountdown > 0)) return;
    this.isWallDragging = false;
    this.wallDragTiles = [];
    this.lastWallDragTile = null;
    if (mode !== 'emergeTunnel') {
      this.pendingTunnelOriginId = null;
    }
    const selectedOwned = this.getSelectedOwnedUnits();
    const builders = selectedOwned.filter(
      (u) => UNIT_DEFS[u.defId]?.isWorker && !UNIT_DEFS[u.defId]?.cannotBuild
    );
    const activeOwner = this.sim.isSandbox
      ? (builders[0]?.owner ?? selectedOwned[0]?.owner ?? this.mySlot)
      : this.mySlot;
    const myPlayer = this.sim.getPlayer(activeOwner) ?? this.getMyPlayer();
    if (!myPlayer) return;

    if (mode === 'placeBuilding' && buildDefId) {
      if (this.isTutorialActive() && !this.isTutorialFreePlay()) {
        const expected =
          this.tutorialStep === 'build_warren'
            ? 'm_supply'
            : this.tutorialStep === 'build_wolf_den'
            ? 'm_barracks'
            : null;
        if (buildDefId !== expected) {
          this.warnTutorialLocked(
            expected === 'm_supply'
              ? 'Build a Warren [C] first!'
              : expected === 'm_barracks'
              ? 'Build a Wolf Den [R] first!'
              : 'Follow the tutorial step first!'
          );
          return;
        }
      }
      const def = BUILDING_DEFS[buildDefId];
      if (!def) return;
      if (builders.length === 0 && selectedOwned.some((u) => UNIT_DEFS[u.defId]?.cannotBuild)) {
        this.showAlert('Field Mice cannot build — select a Beaver!');
        sound.error();
        return;
      }
      if (def.requiresBeaver && !builders.some((u) => u.defId === 'm_beaver')) {
        this.showAlert('Only Beavers can build that!');
        sound.error();
        return;
      }
      if (def.requires && !this.sim.hasCompletedBuilding(activeOwner, def.requires)) {
        this.showAlert(`Needs ${BUILDING_DEFS[def.requires].name}`);
        sound.error();
        return;
      }
      const existingCount =
        this.sim.buildings.filter((b) => b.owner === activeOwner && b.defId === def.id).length +
        this.sim.units.reduce(
          (sum, u) =>
            u.owner !== activeOwner
              ? sum
              : sum +
                (u.pendingBuildSite?.defId === def.id ? 1 : 0) +
                u.buildQueue.filter((q) => q.defId === def.id).length,
          0
        );
      if (def.maxCount && existingCount >= def.maxCount) {
        this.showAlert(`Max ${def.maxCount} ${def.name} allowed`);
        sound.error();
        return;
      }
      const minNeeded = def.id === 'm_gate' ? 20 : def.mineralCost;
      if (myPlayer.minerals < minNeeded) {
        this.showAlert('Not enough berries');
        sound.error();
        return;
      }
      this.pendingBuildDefId = buildDefId;
      this.wallOrientationManual = false;
      this.commandMode = 'placeBuilding';
    } else if (mode === 'deconstructBuilding') {
      if (!selectedOwned.some((u) => u.defId === 'm_beaver')) {
        this.showAlert('Select a Beaver to take apart buildings');
        sound.error();
        return;
      }
      this.pendingBuildDefId = null;
      this.buildMenuCategory = null;
      this.commandMode = 'deconstructBuilding';
    } else {
      this.pendingBuildDefId = null;
      this.buildMenuCategory = null;
      this.commandMode = mode;
    }
    this.emitHud();
  }

  public uiOpenBuildMenu(category: 'general' | 'special' | null) {
    if (this.phase !== 'PLAYING' || (!this.isReplayMode && this.sim.startCountdown > 0)) return;
    if (this.isTutorialActive() && !this.isTutorialFreePlay() && category !== null) {
      const allowGeneral =
        this.tutorialStep === 'build_warren' || this.tutorialStep === 'build_wolf_den';
      if (!allowGeneral || category !== 'general') {
        this.warnTutorialLocked(
          allowGeneral ? 'Open General Buildings [B]!' : 'Follow the tutorial step first!'
        );
        return;
      }
    }
    if (category !== null) {
      const builders = this.getSelectedOwnedUnits().filter(
        (u) => UNIT_DEFS[u.defId]?.isWorker && !UNIT_DEFS[u.defId]?.cannotBuild
      );
      if (builders.length === 0) return;
    }
    this.isWallDragging = false;
    this.wallDragTiles = [];
    this.lastWallDragTile = null;
    this.commandMode = 'normal';
    this.pendingBuildDefId = null;
    this.pendingTunnelOriginId = null;
    this.buildMenuCategory = category;
    this.emitHud();
  }

  public uiStartEmergeTunnel(originBuildingId?: number) {
    if (this.phase !== 'PLAYING' || this.isReplayMode || this.sim.startCountdown > 0) return;
    const owned = this.getSelectedOwnedBuildings();
    const candidates =
      originBuildingId !== undefined
        ? this.sim.buildings.filter(
            (b) =>
              b.id === originBuildingId &&
              (this.noFog || b.owner === this.mySlot) &&
              BUILDING_DEFS[b.defId]?.isTunnelMound
          )
        : owned.filter((b) => BUILDING_DEFS[b.defId]?.isTunnelMound);
    const readyOrigin = candidates.find((b) => b.isComplete && !b.tunnelPairSpawned);
    if (!readyOrigin) {
      if (candidates.some((b) => !b.isComplete)) {
        this.showAlert('Tunnel Mound must finish building first!');
      } else if (candidates.length > 0) {
        this.showAlert('This Tunnel Mound already spawned its linked exit!');
      }
      sound.error();
      return;
    }
    this.pendingBuildDefId = null;
    this.pendingTunnelOriginId = readyOrigin.id;
    this.commandMode = 'emergeTunnel';
    this.emitHud();
  }

  public uiUnitOrder(order: 'stop' | 'hold' | 'attackMove' | 'patrol' | 'gatherNearest') {
    if (!this.isReplayMode && this.sim.startCountdown > 0) return;
    if (this.isTutorialActive() && !this.isTutorialFreePlay()) {
      if (this.tutorialStep === 'press_qf' && order === 'attackMove' && this.tutorialQfStage.q) {
        this.tutorialQfStage.f = true;
      } else {
        this.warnTutorialLocked(
          this.tutorialStep === 'press_qf'
            ? this.tutorialQfStage.q
              ? 'Press [F] to Attack-Move!'
              : 'Press [Q] first to select your army!'
            : 'Follow the tutorial step first!'
        );
        return;
      }
    }
    const units = this.getSelectedOwnedUnits();
    if (units.length === 0) return;
    this.pendingBuildDefId = null;
    this.pendingTunnelOriginId = null;
    if (order === 'attackMove') {
      if (!units.some((u) => UNIT_DEFS[u.defId]?.attackDamage > 0)) return;
      this.commandMode = 'attackMove';
      this.emitHud();
      return;
    }
    if (order === 'patrol') {
      this.commandMode = 'patrol';
      this.emitHud();
      return;
    }
    this.commandMode = 'normal';
    this.buildMenuCategory = null;
    this.dispatchCommand({ type: order, unitIds: units.map((u) => u.id) });
    this.emitHud();
  }

  public uiSelectAllArmy() {
    if (this.phase !== 'PLAYING') return;
    if (this.isTutorialActive() && !this.isTutorialFreePlay() && this.tutorialStep !== 'press_qf') {
      this.warnTutorialLocked('Follow the tutorial step first!');
      return;
    }
    const activeTeam = this.sim.isSandbox
      ? (this.getSelectedOwnedUnits()[0]?.owner ?? this.getSelectedOwnedBuildings()[0]?.owner ?? this.mySlot)
      : this.mySlot;
    const army = this.sim.units.filter(
      (u) =>
        u.owner === activeTeam &&
        u.hp > 0 &&
        !u.transportId &&
        !UNIT_DEFS[u.defId]?.isWorker
    );
    if (army.length === 0) {
      this.showAlert('No combat beasts trained yet');
      return;
    }
    this.selectedUnitIds = army.map((u) => u.id);
    this.selectedBuildingIds = [];
    this.commandMode = 'normal';
    this.buildMenuCategory = null;
    if (this.isTutorialActive() && this.tutorialStep === 'press_qf' && !this.tutorialStepCompleted) {
      this.tutorialQfStage.q = true;
    }
    sound.select(this.getMyPlayer().race);
    this.emitHud();
  }

  private getControlGroupUnits(group: number): Unit[] {
    const rawIds = this.controlGroups[group];
    if (!rawIds || rawIds.length === 0) return [];
    const seen = new Set<number>();
    const alive: Unit[] = [];
    for (const id of rawIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const u = this.sim.units.find(
        (cand) =>
          cand.id === id &&
          cand.hp > 0 &&
          !cand.transportId &&
          (this.sim.isSandbox || cand.owner === this.mySlot)
      );
      if (u) alive.push(u);
    }
    if (alive.length === 0) {
      delete this.controlGroups[group];
    } else if (alive.length !== rawIds.length) {
      this.controlGroups[group] = alive.map((u) => u.id);
    }
    return alive;
  }

  public uiAssignControlGroup(group: number): boolean {
    if (this.phase !== 'PLAYING' || this.isReplayMode) return false;
    if (!Number.isInteger(group) || group < 0 || group > 9) return false;
    const assignable = this.sim.isSandbox
      ? this.sim.units.filter((u) => this.selectedUnitIds.includes(u.id) && u.hp > 0 && !u.transportId)
      : this.getSelectedOwnedUnits().filter((u) => u.hp > 0 && !u.transportId);
    if (assignable.length === 0) {
      return false;
    }
    this.controlGroups[group] = assignable.map((u) => u.id);
    this.showAlert(`Group ${group} set (${assignable.length} unit${assignable.length === 1 ? '' : 's'})`);
    sound.select(this.getMyPlayer().race);
    this.emitHud();
    return true;
  }

  public uiSelectControlGroup(group: number, centerCamera = false): boolean {
    if (this.phase !== 'PLAYING' || this.isReplayMode) return false;
    if (!Number.isInteger(group) || group < 0 || group > 9) return false;
    const grp = this.getControlGroupUnits(group);
    if (grp.length === 0) return false;
    this.selectedUnitIds = grp.map((u) => u.id);
    this.selectedBuildingIds = [];
    this.commandMode = 'normal';
    this.buildMenuCategory = null;
    const now = performance.now();
    const shouldCenter =
      centerCamera || (this.lastGroupTap.group === group && now - this.lastGroupTap.time < 350);
    if (shouldCenter) {
      const avgX = grp.reduce((acc, u) => acc + u.x, 0) / grp.length;
      const avgY = grp.reduce((acc, u) => acc + u.y, 0) / grp.length;
      this.centerCameraOn(avgX, avgY);
    }
    this.lastGroupTap = { group, time: now };
    sound.select(this.getMyPlayer().race);
    this.emitHud();
    return true;
  }

  public uiClearControlGroup(group: number): void {
    if (this.controlGroups[group]) {
      delete this.controlGroups[group];
      this.emitHud();
    }
  }

  private buildControlGroupsSummary(): Array<{ group: number; count: number; sampleDefId: string; owner: PlayerSlot }> {
    const order = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0];
    const summary: Array<{ group: number; count: number; sampleDefId: string; owner: PlayerSlot }> = [];
    for (const group of order) {
      const units = this.getControlGroupUnits(group);
      if (units.length > 0) {
        summary.push({
          group,
          count: units.length,
          sampleDefId: units[0].defId,
          owner: units[0].owner,
        });
      }
    }
    return summary;
  }

  public uiSelectIdleWorker() {
    if (this.phase !== 'PLAYING') return;
    const activeTeam = this.sim.isSandbox
      ? (this.getSelectedOwnedUnits()[0]?.owner ?? this.getSelectedOwnedBuildings()[0]?.owner)
      : this.mySlot;
    let workers = this.sim.units.filter(
      (u) =>
        (activeTeam !== undefined ? u.owner === activeTeam : true) &&
        u.hp > 0 &&
        !u.transportId &&
        UNIT_DEFS[u.defId]?.isWorker
    );
    if (workers.length === 0 && this.sim.isSandbox) {
      workers = this.sim.units.filter((u) => u.hp > 0 && !u.transportId && UNIT_DEFS[u.defId]?.isWorker);
    }
    if (workers.length === 0) return;
    const idle = workers.filter((w) => w.order === 'idle');
    const pool = idle.length > 0 ? idle : workers;
    const picked = pool[this.idleWorkerCycleIdx % pool.length];
    this.idleWorkerCycleIdx++;
    this.selectedUnitIds = [picked.id];
    this.selectedBuildingIds = [];
    this.commandMode = 'normal';
    this.buildMenuCategory = null;
    this.centerCameraOn(picked.x, picked.y);
    sound.select(this.getMyPlayer().race);
    this.emitHud();
  }

  public uiCenterHome() {
    const hq = this.sim.buildings.find((b) => b.owner === this.mySlot && BUILDING_DEFS[b.defId].isHq);
    if (hq) {
      this.centerCameraOn(hq.x, hq.y);
      this.selectedBuildingIds = [hq.id];
      this.selectedUnitIds = [];
      this.buildMenuCategory = null;
      this.emitHud();
    }
  }

  public uiTriggerAbility(preferredKey?: string) {
    if (!this.isReplayMode && this.sim.startCountdown > 0) return;
    const selected = this.getSelectedOwnedUnits();
    if (selected.length === 0) return;
    const keyFiltered = preferredKey
      ? selected.filter((u) => {
          const def = UNIT_DEFS[u.defId];
          return `Key${def?.abilityKey ?? ''}` === preferredKey || `Key${def?.ability2Key ?? ''}` === preferredKey;
        })
      : [];
    const activeSel = keyFiltered.length > 0 ? keyFiltered : selected;

    // Ability 2 hotkeys / triggers (Caterpillar T -> Silk Tent, Butterfly T -> Butterfly Daze, Chameleon T -> Cloak Field)
    if (preferredKey === 'KeyT') {
      const readyCats = activeSel.filter(
        (u) =>
          u.defId === 'i_caterpillar' &&
          (u.ability2Timer ?? 0) <= 0 &&
          !(u.cocoonTimer && u.cocoonTimer > 0) &&
          (u.disabledTimer ?? 0) <= 0
      );
      if (readyCats.length > 0) {
        this.commandMode = 'silkTent';
        this.pendingBuildDefId = null;
        this.emitHud();
        return;
      }
      const readyButterflies = activeSel.filter(
        (u) =>
          u.defId === 'i_butterfly' &&
          (u.ability2Timer ?? 0) <= 0 &&
          (u.disabledTimer ?? 0) <= 0 &&
          !this.sim.isButterflyDazeLocked(u)
      );
      if (readyButterflies.length > 0) {
        this.commandMode = 'butterflyDaze';
        this.pendingBuildDefId = null;
        this.emitHud();
        return;
      }
      const readyChameleons = activeSel.filter(
        (u) =>
          u.defId === 'r_chameleon' &&
          (u.ability2Timer ?? 0) <= 0 &&
          (u.disabledTimer ?? 0) <= 0
      );
      if (readyChameleons.length > 0) {
        this.dispatchCommand({
          type: 'triggerAbility',
          unitIds: readyChameleons.map((u) => u.id),
          abilitySlot: 2,
        });
        this.emitHud();
        return;
      }
      if (activeSel.some((u) => (u.disabledTimer ?? 0) > 0)) {
        this.showAlert('Attacks & abilities disabled!');
      } else if (activeSel.some((u) => this.sim.isButterflyDazeLocked(u))) {
        this.showAlert('Butterfly is releasing daze powder!');
      } else if (activeSel.some((u) => u.defId === 'i_caterpillar')) {
        this.showAlert('Silk Tent cooling down');
      } else if (activeSel.some((u) => u.defId === 'i_butterfly')) {
        this.showAlert('Butterfly Daze cooling down');
      } else if (activeSel.some((u) => u.defId === 'r_chameleon')) {
        this.showAlert('Cloak Field cooling down');
      }
      sound.error();
      this.emitHud();
      return;
    }

    const readyTarantulas = activeSel.filter(
      (u) => u.defId === 'i_tarantula' && u.abilityTimer <= 0 && (u.disabledTimer ?? 0) <= 0
    );
    if (readyTarantulas.length > 0) {
      this.commandMode = 'bigWeb';
      this.pendingBuildDefId = null;
      this.emitHud();
      return;
    }
    const readyAnacondas = activeSel.filter(
      (u) =>
        u.defId === 'r_anaconda' &&
        u.abilityTimer <= 0 &&
        !(u.leapTimer && u.leapTimer > 0) &&
        (u.disabledTimer ?? 0) <= 0
    );
    if (readyAnacondas.length > 0) {
      this.commandMode = 'leapAttack';
      this.pendingBuildDefId = null;
      this.emitHud();
      return;
    }
    const readySkunks = activeSel.filter(
      (u) => u.defId === 'm_skunk' && u.abilityTimer <= 0 && (u.disabledTimer ?? 0) <= 0
    );
    if (readySkunks.length > 0) {
      this.commandMode = 'stinkSpray';
      this.pendingBuildDefId = null;
      this.emitHud();
      return;
    }
    const readyCaterpillars = activeSel.filter(
      (u) =>
        u.defId === 'i_caterpillar' &&
        u.abilityTimer <= 0 &&
        !(u.cocoonTimer && u.cocoonTimer > 0) &&
        (u.disabledTimer ?? 0) <= 0
    );
    if (readyCaterpillars.length > 0) {
      this.commandMode = 'silkShield';
      this.pendingBuildDefId = null;
      this.emitHud();
      return;
    }
    const readyButterflies = activeSel.filter(
      (u) => u.defId === 'i_butterfly' && u.abilityTimer <= 0 && (u.disabledTimer ?? 0) <= 0
    );
    if (readyButterflies.length > 0) {
      this.commandMode = 'powderNectar';
      this.pendingBuildDefId = null;
      this.emitHud();
      return;
    }

    const hasOtherReady = activeSel.some(
      (u) =>
        (u.disabledTimer ?? 0) <= 0 &&
        ((u.defId !== 'i_tarantula' &&
          u.defId !== 'r_anaconda' &&
          u.defId !== 'm_skunk' &&
          u.defId !== 'i_caterpillar' &&
          u.defId !== 'i_butterfly' &&
          Boolean(UNIT_DEFS[u.defId]?.abilityKey) &&
          (u.defId !== 'm_porcupine' || (u.spikes ?? 0) > 0) &&
          u.abilityTimer <= 0) ||
          (u.defId === 'r_chameleon' && u.cloakTimer > 0) ||
          (u.defId === 'm_mole' && (u.isBurrowed || u.burrowState === 'burrowing')))
    );
    if (!hasOtherReady) {
      if (activeSel.some((u) => UNIT_DEFS[u.defId]?.abilityKey && (u.disabledTimer ?? 0) > 0)) {
        this.showAlert('Attacks & abilities disabled!');
      } else if (activeSel.some((u) => u.defId === 'i_tarantula')) {
        this.showAlert('Big Web cooling down');
      } else if (activeSel.some((u) => u.defId === 'r_anaconda')) {
        this.showAlert('Leap Strike cooling down');
      } else if (activeSel.some((u) => u.defId === 'm_skunk')) {
        this.showAlert('Stink Spray cooling down');
      } else if (activeSel.some((u) => u.defId === 'i_caterpillar')) {
        this.showAlert('Silk Shield cooling down');
      } else if (activeSel.some((u) => u.defId === 'i_butterfly')) {
        this.showAlert('Powder Nectar cooling down');
      } else if (
        activeSel.some((u) => u.defId === 'm_porcupine' && u.abilityTimer <= 0 && (u.spikes ?? 0) <= 0)
      ) {
        const qSec = (this.sim.getPlayer(this.mySlot)?.upgrades['m_porcupine_quills'] ?? 0) > 0 ? 5 : 8;
        this.showAlert(`No spikes ready yet (regrowing 1 every ${qSec}s)`);
      } else {
        this.showAlert('Ability cooling down');
      }
      sound.error();
      this.emitHud();
      return;
    }
    this.dispatchCommand({ type: 'triggerAbility', unitIds: activeSel.map((u) => u.id) });
    this.emitHud();
  }

  public uiTriggerMorph() {
    if (!this.isReplayMode && this.sim.startCountdown > 0) return;
    const cats = this.getSelectedOwnedUnits().filter(
      (u) => u.defId === 'i_caterpillar' && !(u.cocoonTimer && u.cocoonTimer > 0)
    );
    if (cats.length === 0) return;
    const ownerP = this.sim.getPlayer(cats[0].owner);
    if (!this.sim.isSandbox && (ownerP?.upgrades['i_metamorphosis'] ?? 0) <= 0) {
      this.showAlert('Research Metamorphosis at Dragonfly Pond first!');
      sound.error();
      this.emitHud();
      return;
    }
    if (!this.sim.isSandbox && (ownerP?.minerals ?? 0) < 80) {
      this.showAlert('Need 80 berries for Metamorphosis!');
      sound.error();
      this.emitHud();
      return;
    }
    this.dispatchCommand({
      type: 'triggerAbility',
      unitIds: cats.map((u) => u.id),
      abilitySlot: 'morph',
    });
    this.emitHud();
  }

  public uiUnloadElephant(elephantIds: number[], unitIds?: number[]) {
    if (!this.isReplayMode && this.sim.startCountdown > 0) return;
    const validElephants = this.sim.units.filter(
      (u) =>
        elephantIds.includes(u.id) &&
        u.defId === 'm_elephant' &&
        u.hp > 0 &&
        (this.sim.isSandbox || u.owner === this.mySlot) &&
        u.cargoUnitIds.length > 0
    );
    if (validElephants.length === 0) return;
    sound.order('move', validElephants[0].race);
    this.dispatchCommand({
      type: 'unloadElephant',
      elephantIds: validElephants.map((e) => e.id),
      unitIds,
    });
    this.emitHud();
  }

  public uiUnloadSightPost(buildingId?: number) {
    if (!this.isReplayMode && this.sim.startCountdown > 0) return;
    const target =
      buildingId !== undefined
        ? this.sim.buildings.find(
            (b) =>
              b.id === buildingId &&
              b.defId === 'm_sightpost' &&
              b.hp > 0 &&
              (this.sim.isSandbox || b.owner === this.mySlot) &&
              b.garrisonUnitId != null
          )
        : this.getSelectedOwnedBuildings().find(
            (b) => b.defId === 'm_sightpost' && b.hp > 0 && b.garrisonUnitId != null
          );
    if (!target) return;
    sound.order('move', target.race);
    this.dispatchCommand({
      type: 'unloadSightPost',
      buildingId: target.id,
    });
    this.emitHud();
  }

  public uiTrainUnit(unitDefId: string) {
    if (!this.isReplayMode && this.sim.startCountdown > 0) return;
    if (this.isTutorialActive() && !this.isTutorialFreePlay()) {
      const expected =
        this.tutorialStep === 'train_beaver'
          ? 'm_beaver'
          : this.tutorialStep === 'train_wolf'
          ? 'm_wolf'
          : null;
      if (unitDefId !== expected) {
        this.warnTutorialLocked(
          expected === 'm_beaver'
            ? 'Train a Beaver [2] — not that unit!'
            : expected === 'm_wolf'
            ? 'Train a Grey Wolf [1]!'
            : 'Follow the tutorial step first!'
        );
        return;
      }
      // Prevent queuing extras during the single-unit tutorial steps
      const alreadyHas =
        this.sim.units.some((u) => u.owner === 0 && u.defId === unitDefId && u.hp > 0) ||
        this.sim.buildings.some(
          (b) => b.owner === 0 && b.queue.some((q) => q.kind === 'unit' && q.defId === unitDefId)
        );
      if (alreadyHas) return;
    }
    const candidates = this.getSelectedOwnedBuildings().filter(
      (b) => b.isComplete && (BUILDING_DEFS[b.defId].trains ?? []).includes(unitDefId)
    );
    if (candidates.length === 0) return;
    candidates.sort((a, b) => a.queue.length - b.queue.length);
    const b = candidates.find((x) => x.queue.length < 5) ?? candidates[0];
    const udef = UNIT_DEFS[unitDefId];
    if (udef?.requiredBuilding && !this.sim.hasCompletedBuilding(b.owner, udef.requiredBuilding)) {
      this.showAlert(`Needs ${BUILDING_DEFS[udef.requiredBuilding]?.name ?? udef.requiredBuilding}`);
      sound.error();
      this.emitHud();
      return;
    }
    if (this.isOnline) {
      sound.select(this.getMyPlayer().race);
      this.dispatchCommand({ type: 'trainUnit', buildingId: b.id, unitDefId });
      return;
    }
    if (!this.sim.tryQueueUnit(b.owner, b, unitDefId, true)) {
      sound.error();
    } else {
      sound.select(b.race);
    }
    this.drainActiveEvents();
    this.emitHud();
  }

  public uiResearchUpgrade(upgradeId: string) {
    if (!this.isReplayMode && this.sim.startCountdown > 0) return;
    if (this.isTutorialActive() && !this.isTutorialFreePlay()) {
      this.warnTutorialLocked('Follow the tutorial step first!');
      return;
    }
    const candidates = this.getSelectedOwnedBuildings().filter(
      (b) => b.isComplete && (BUILDING_DEFS[b.defId].upgrades ?? []).includes(upgradeId)
    );
    if (candidates.length === 0) return;
    const ownerSlot = candidates[0].owner;
    const alreadyResearching = this.sim.buildings.some(
      (ob) =>
        ob.owner === ownerSlot &&
        ob.hp > 0 &&
        ob.upgradeQueue.some((q) => q.defId === upgradeId)
    );
    if (alreadyResearching) {
      this.showAlert(`${UPGRADE_DEFS[upgradeId]?.name ?? upgradeId} is already being researched!`);
      sound.error();
      this.emitHud();
      return;
    }
    candidates.sort((a, b) => a.upgradeQueue.length - b.upgradeQueue.length);
    const b = candidates[0];
    if (this.isOnline) {
      sound.select(this.getMyPlayer().race);
      this.dispatchCommand({ type: 'researchUpgrade', buildingId: b.id, upgradeId });
      return;
    }
    if (!this.sim.tryQueueUpgrade(b.owner, b, upgradeId, true)) {
      sound.error();
    } else {
      sound.select(b.race);
    }
    this.drainActiveEvents();
    this.emitHud();
  }

  public uiCancelQueueItem(index: number, queueKind: 'unit' | 'upgrade' = 'unit', buildingId?: number) {
    if (!this.isReplayMode && this.sim.startCountdown > 0) return;
    if (this.isTutorialActive() && !this.isTutorialFreePlay()) return;
    const b =
      buildingId !== undefined
        ? this.getSelectedOwnedBuildings().find((x) => x.id === buildingId)
        : this.getPrimarySelectedBuilding();
    if (!b) return;
    const targetQueue = queueKind === 'upgrade' ? b.upgradeQueue : b.queue;
    if (index < 0 || index >= targetQueue.length) return;
    this.dispatchCommand({ type: 'cancelQueue', buildingId: b.id, index, queueKind });
    this.emitHud();
  }

  public uiCancelBuilding() {
    if (!this.isReplayMode && this.sim.startCountdown > 0) return;
    if (this.isTutorialActive() && !this.isTutorialFreePlay()) return;
    const incomplete = this.getSelectedOwnedBuildings().filter((b) => !b.isComplete);
    if (incomplete.length === 0) return;
    const cancelledIds = new Set<number>();
    for (const b of incomplete) {
      this.dispatchCommand({ type: 'cancelBuilding', buildingId: b.id });
      cancelledIds.add(b.id);
    }
    this.selectedBuildingIds = this.selectedBuildingIds.filter((id) => !cancelledIds.has(id));
    sound.select(this.getMyPlayer().race);
    this.emitHud();
  }

  public uiSelectSingleUnit(unitId: number) {
    const u = this.sim.units.find((x) => x.id === unitId && (this.noFog || x.owner === this.mySlot));
    if (u) {
      this.selectedUnitIds = [u.id];
      this.selectedBuildingIds = [];
      this.buildMenuCategory = null;
      this.emitHud();
    }
  }

  // ==================== UPDATE ====================
  private update(dt: number) {
    this.updateCamera(dt);

    if (this.alertTimer > 0) {
      this.alertTimer -= dt;
      if (this.alertTimer <= 0) this.alertMessage = null;
    }
    if (this.announcementTimer > 0 && !this.isReplayMode) {
      this.announcementTimer -= dt;
      if (this.announcementTimer <= 0) this.announcementMessage = null;
    }
    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
    }
    if (this.goBannerTimer > 0) {
      this.goBannerTimer = Math.max(0, this.goBannerTimer - dt);
      if (this.goBannerTimer <= 0) {
        this.emitHud();
      }
    }

    if (this.isReplayMode) {
      if (this.replayPlaying) {
        const dur = this.getReplayDuration();
        this.replayTime += dt * this.replaySpeed;
        let hitEnd = false;
        if (this.replayTime >= dur) {
          this.replayTime = dur;
          this.replayPlaying = false;
          hitEnd = true;
        }
        this.applyReplayAt(this.replayTime);
        this.replayHudSyncTimer -= dt;
        if (hitEnd || this.replayHudSyncTimer <= 0) {
          this.replayHudSyncTimer = 0.14;
          this.emitHud();
        }
      }
      this.updateUnitVisuals(dt);
      this.updateParticles(dt);
      return;
    }

    if (this.isOnline) {
      // Smoothly animate & interpolate units + projectiles between server snapshots
      const blend = Math.min(1, dt * 18);
      for (const u of this.sim.units) {
        u.animTime += dt;
        if (u.attackAnimTimer > 0) u.attackAnimTimer = Math.max(0, u.attackAnimTimer - dt);
        if ((u.healAnimTimer ?? 0) > 0) u.healAnimTimer = Math.max(0, (u.healAnimTimer ?? 0) - dt);
        if ((u.leapTimer ?? 0) > 0) u.leapTimer = Math.max(0, (u.leapTimer ?? 0) - dt);
        if ((u.flightTimer ?? 0) > 0) u.flightTimer = Math.max(0, (u.flightTimer ?? 0) - dt);
        if ((u.disabledTimer ?? 0) > 0) u.disabledTimer = Math.max(0, (u.disabledTimer ?? 0) - dt);
        if ((u.sprayAnimTimer ?? 0) > 0) u.sprayAnimTimer = Math.max(0, (u.sprayAnimTimer ?? 0) - dt);
        if ((u.roarAnimTimer ?? 0) > 0) u.roarAnimTimer = Math.max(0, (u.roarAnimTimer ?? 0) - dt);
        if ((u.attackWindupTimer ?? 0) > 0) u.attackWindupTimer = Math.max(0, (u.attackWindupTimer ?? 0) - dt);
        const tgt = this.onlineUnitTargets.get(u.id);
        if (tgt) {
          u.x += (tgt.x - u.x) * blend;
          u.y += (tgt.y - u.y) * blend;
        }
      }
      for (const b of this.sim.buildings) {
        b.animTime += dt;
        if ((b.attackAnimTimer ?? 0) > 0) {
          b.attackAnimTimer = Math.max(0, (b.attackAnimTimer ?? 0) - dt);
        }
        if ((b.attackWindupTimer ?? 0) > 0) {
          b.attackWindupTimer = Math.max(0, (b.attackWindupTimer ?? 0) - dt);
        }
      }
      for (const p of this.sim.projectiles) {
        const totalDist = Math.max(1, Math.hypot(p.targetX - p.startX, p.targetY - p.startY));
        const stepProgress =
          p.flightTime && p.flightTime > 0 ? dt / p.flightTime : (p.speed * dt) / totalDist;
        p.progress = Math.min(1, p.progress + stepProgress);
        p.x = p.startX + (p.targetX - p.startX) * p.progress;
        p.y = p.startY + (p.targetY - p.startY) * p.progress;
      }
      this.updateUnitVisuals(dt);
      this.updateParticles(dt);
      this.maybeRecordReplayFrame(dt);
      return;
    }

    // Solo mode runs GameSimulation locally at 60fps
    this.tutorialBaseAnimTime += dt;
    if (this.isTutorialActive() && this.tutorialPaused) {
      this.updateTutorial(dt);
      this.hudSyncTimer -= dt;
      if (this.hudSyncTimer <= 0) {
        this.hudSyncTimer = 0.1;
        this.emitHud();
      }
      return;
    }

    const prevCdDigit = Math.ceil(this.sim.startCountdown);
    this.sim.update(dt);
    const nextCdDigit = Math.ceil(this.sim.startCountdown);
    if (!this.sim.isSandbox && !this.sim.isTutorial && prevCdDigit > 0 && nextCdDigit !== prevCdDigit) {
      if (nextCdDigit > 0) {
        sound.countdownTick(nextCdDigit);
      } else {
        sound.countdownGo();
        this.goBannerTimer = 0.75;
      }
      this.prevCountdownDigit = nextCdDigit;
      this.emitHud();
    }
    this.drainActiveEvents();
    this.syncBridgesToTerrain();

    const aliveSet = new Set(this.sim.units.filter((u) => !u.transportId).map((u) => u.id));
    this.selectedUnitIds = this.selectedUnitIds.filter((id) => aliveSet.has(id));
    const aliveBuildingSet = new Set(this.sim.buildings.map((b) => b.id));
    this.selectedBuildingIds = this.selectedBuildingIds.filter((id) => aliveBuildingSet.has(id));

    this.updateUnitVisuals(dt);
    this.updateParticles(dt);
    this.maybeRecordReplayFrame(dt);

    if (this.isTutorialActive()) {
      this.updateTutorial(dt);
    }

    const myPlayer = this.getMyPlayer();
    if (this.sim.matchEnded) {
      if (this.isTutorialActive() && myPlayer && this.sim.winnerTeam != null && myPlayer.team === this.sim.winnerTeam) {
        this.tutorialStep = 'complete';
        this.tutorialStepCompleted = true;
      }
      this.recordReplayFrame(true);
      this.phase =
        myPlayer && this.sim.winnerTeam != null && myPlayer.team === this.sim.winnerTeam
          ? 'VICTORY'
          : 'DEFEAT';
      sound.stopBattleMusic();
      this.emitHud();
      return;
    }
    if (myPlayer && !myPlayer.alive) {
      this.recordReplayFrame(true);
      this.phase = 'DEFEAT';
      sound.stopBattleMusic();
      this.emitHud();
      return;
    }

    this.hudSyncTimer -= dt;
    if (this.hudSyncTimer <= 0) {
      this.hudSyncTimer = 0.12;
      this.emitHud();
    }
  }

  private updateTutorial(dt: number) {
    if (this.tutorialStepCompleted) {
      this.tutorialAdvanceTimer -= dt;
      if (this.tutorialAdvanceTimer <= 0) {
        this.advanceTutorialStep();
      }
      return;
    }

    if (this.tutorialStep === 'scroll') {
      const movedX = this.camX - this.tutorialPrevCamX;
      const movedY = this.camY - this.tutorialPrevCamY;
      if (movedX < -1.5) this.tutorialScrollDirs.left = true;
      if (movedX > 1.5) this.tutorialScrollDirs.right = true;
      if (movedY < -1.5) this.tutorialScrollDirs.up = true;
      if (movedY > 1.5) this.tutorialScrollDirs.down = true;
      this.tutorialPrevCamX = this.camX;
      this.tutorialPrevCamY = this.camY;
      const d = this.tutorialScrollDirs;
      if (d.up && d.down && d.left && d.right) {
        this.completeTutorialStep(1.15);
      }
    } else if (this.tutorialStep === 'train_beaver') {
      const hasBeaver = this.sim.units.some((u) => u.owner === 0 && u.defId === 'm_beaver' && u.hp > 0);
      if (hasBeaver && (!this.tutorialHasBeaverAtStepStart || hasBeaver)) {
        this.completeTutorialStep(1.1);
      }
    } else if (this.tutorialStep === 'build_warren') {
      const hasWarren = this.sim.buildings.some((b) => b.owner === 0 && b.defId === 'm_supply' && b.isComplete);
      if (hasWarren) {
        this.completeTutorialStep(1.1);
      }
    } else if (this.tutorialStep === 'build_wolf_den') {
      const hasDen = this.sim.buildings.some((b) => b.owner === 0 && b.defId === 'm_barracks' && b.isComplete);
      if (hasDen) {
        this.completeTutorialStep(1.1);
      }
    } else if (this.tutorialStep === 'train_wolf') {
      const hasWolf = this.sim.units.some((u) => u.owner === 0 && u.defId === 'm_wolf' && u.hp > 0);
      if (hasWolf && (!this.tutorialHasWolfAtStepStart || hasWolf)) {
        this.completeTutorialStep(1.1);
      }
    } else if (this.tutorialStep === 'incoming_raid') {
      const ants = this.sim.units.filter((u) => this.tutorialRaidAntIds.includes(u.id) && u.hp > 0);
      if (ants.length === 0) {
        this.tutorialStep = 'watch_battle';
        this.completeTutorialStep(0.9);
        return;
      }
      // Pause as soon as any attacking ant enters the player's visible frame (fog + camera rect),
      // or auto-frame them if they have already walked right into the player's vision offscreen.
      const rect = this.mainCanvas.getBoundingClientRect();
      const viewW = rect.width / this.zoom;
      const viewH = Math.max(120, (rect.height - 168) / this.zoom);
      const visibleAnt = ants.find((ant) => this.sim.isPointVisibleToSlot(0, ant.x, ant.y));
      const anyInFrame = ants.some((ant) => {
        const visibleInFog = this.sim.isPointVisibleToSlot(0, ant.x, ant.y);
        const inCamera =
          ant.x >= this.camX + 24 &&
          ant.x <= this.camX + viewW - 24 &&
          ant.y >= this.camY + 60 &&
          ant.y <= this.camY + viewH - 16;
        return visibleInFog && inCamera;
      });
      if (anyInFrame) {
        this.advanceTutorialStep();
      } else if (visibleAnt) {
        const playerHq = this.sim.buildings.find((b) => b.owner === 0 && BUILDING_DEFS[b.defId]?.isHq);
        const distToHq = playerHq ? Math.hypot(visibleAnt.x - playerHq.x, visibleAnt.y - playerHq.y) : 0;
        if (distToHq <= 240) {
          this.centerCameraOn(visibleAnt.x, visibleAnt.y);
          this.advanceTutorialStep();
        }
      }
    } else if (this.tutorialStep === 'watch_battle') {
      const antsAlive = this.sim.units.filter((u) => this.tutorialRaidAntIds.includes(u.id) && u.hp > 0);
      if (antsAlive.length === 0) {
        this.completeTutorialStep(1.2);
      }
    } else if (this.tutorialStep === 'attack_base') {
      const enemyLeft = this.sim.buildings.filter((b) => b.owner === 1 && b.hp > 0).length;
      if (enemyLeft === 0) {
        this.completeTutorialStep(1.0);
      }
    }
  }

  private updateCamera(dt: number) {
    if (this.phase !== 'PLAYING' || this.tutorialPaused) return;
    const panSpeed = (620 * this.cameraSpeedMultiplier) / this.zoom;
    let dx = 0;
    let dy = 0;
    if (this.heldKeys.has('KeyA') || this.heldKeys.has('ArrowLeft')) dx -= 1;
    if (this.heldKeys.has('KeyD') || this.heldKeys.has('ArrowRight')) dx += 1;
    if (this.heldKeys.has('KeyW') || this.heldKeys.has('ArrowUp')) dy -= 1;
    if (this.heldKeys.has('KeyS') || this.heldKeys.has('ArrowDown')) dy += 1;

    // Screen edge & corner cursor scrolling (never fires when hovering over hotbar, minimap, top bar, or modals)
    if (this.mouseInsideViewport && !this.mouseOverHud && !this.isMiddlePanning && !this.isBoxSelecting) {
      const rect = this.mainCanvas.getBoundingClientRect();
      if (rect.width > 120 && rect.height > 120) {
        const edgeMargin = 32;
        const cornerMargin = 72;
        const hudBottom = this.isReplayMode ? 0 : 168;
        const playBottom = rect.height - hudBottom;
        const sx = this.mouseScreenX;
        const sy = this.mouseScreenY;

        if (sx >= 0 && sx <= rect.width && sy >= 0 && sy <= playBottom) {
          const nearLeftEdge = sx <= edgeMargin;
          const nearRightEdge = sx >= rect.width - edgeMargin;
          const nearTopEdge = sy <= edgeMargin;
          const nearBottomEdge = sy >= playBottom - edgeMargin;

          const inTopLeftCorner = sx <= cornerMargin && sy <= cornerMargin;
          const inTopRightCorner = sx >= rect.width - cornerMargin && sy <= cornerMargin;
          const inBottomLeftCorner = sx <= cornerMargin && sy >= playBottom - cornerMargin;
          const inBottomRightCorner = sx >= rect.width - cornerMargin && sy >= playBottom - cornerMargin;

          if (nearLeftEdge || inTopLeftCorner || inBottomLeftCorner) dx -= 1;
          if (nearRightEdge || inTopRightCorner || inBottomRightCorner) dx += 1;
          if (nearTopEdge || inTopLeftCorner || inTopRightCorner) dy -= 1;
          if (nearBottomEdge || inBottomLeftCorner || inBottomRightCorner) dy += 1;
        }
      }
    }

    if (dx !== 0 || dy !== 0) {
      if (this.isTutorialActive() && this.tutorialStep === 'scroll' && !this.tutorialStepCompleted) {
        if (dx < 0) this.tutorialScrollDirs.left = true;
        if (dx > 0) this.tutorialScrollDirs.right = true;
        if (dy < 0) this.tutorialScrollDirs.up = true;
        if (dy > 0) this.tutorialScrollDirs.down = true;
      }
      const len = Math.hypot(dx, dy);
      this.camX += (dx / len) * panSpeed * dt;
      this.camY += (dy / len) * panSpeed * dt;
      this.clampCamera();
    }
  }

  private updateUnitVisuals(dt: number) {
    const aliveIds = new Set<number>();
    const currentWasps = new Set<number>();
    const turnBlend = Math.min(1, dt * 14);

    for (const u of this.sim.units) {
      aliveIds.add(u.id);
      const prev = this.unitVisualFacing.get(u.id);
      if (prev === undefined) {
        this.unitVisualFacing.set(u.id, u.facing);
      } else {
        const diff = Math.atan2(Math.sin(u.facing - prev), Math.cos(u.facing - prev));
        this.unitVisualFacing.set(u.id, prev + diff * turnBlend);
      }

      if (u.defId === 'i_wasp') {
        currentWasps.add(u.id);
        this.knownWasps.set(u.id, {
          x: u.x,
          y: u.y,
          facing: u.facing,
          owner: u.owner,
        });
      }
    }

    for (const id of this.unitVisualFacing.keys()) {
      if (!aliveIds.has(id)) {
        this.unitVisualFacing.delete(id);
      }
    }

    for (const [id, info] of this.knownWasps.entries()) {
      if (!currentWasps.has(id)) {
        this.waspExplosions.push({
          x: info.x,
          y: info.y,
          facing: info.facing,
          owner: info.owner,
          life: 0.48,
          maxLife: 0.48,
        });
        this.knownWasps.delete(id);
      }
    }

    if (this.waspExplosions.length > 0) {
      const active: typeof this.waspExplosions = [];
      for (const we of this.waspExplosions) {
        we.life -= dt;
        if (we.life > 0) active.push(we);
      }
      this.waspExplosions = active;
    }
  }

  private updateParticles(dt: number) {
    const alive: Particle[] = [];
    for (const pt of this.particles) {
      pt.life -= dt;
      if (pt.life <= 0) continue;
      if (pt.kind === 'blood') {
        const drag = Math.pow(0.08, dt);
        pt.vx *= drag;
        pt.vy = pt.vy * drag + 75 * dt;
      }
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.alpha = Math.max(0, pt.life / pt.maxLife);
      alive.push(pt);
    }
    this.particles = alive;

    this.floatingTexts = this.floatingTexts.filter((ft) => {
      ft.life -= dt;
      ft.y -= 18 * dt;
      return ft.life > 0;
    });
  }

  private triggerShake(duration: number, intensity: number) {
    if (!this.screenShakeEnabled) return;
    this.shakeTime = Math.max(this.shakeTime, duration);
    this.shakeIntensity = Math.max(this.shakeIntensity, intensity);
  }

  private showAlert(msg: string) {
    this.alertMessage = msg;
    this.alertTimer = 3.0;
    if (!this.isReplayMode && (this.phase === 'PLAYING' || this.phase === 'PAUSED')) {
      const major = /under attack|has been born|Complete/i.test(msg);
      sound.announce(msg, this.getMyPlayer()?.race ?? 'mammals', major);
    }
  }

  private showAnnouncement(msg: string) {
    this.announcementMessage = msg;
    this.announcementTimer = 5.0;
    if (!this.isReplayMode && (this.phase === 'PLAYING' || this.phase === 'PAUSED')) {
      sound.announce(msg, this.getMyPlayer()?.race ?? 'mammals', true);
    }
  }

  // ==================== RENDERING ====================
  private resizeCanvasIfNeeded() {
    const parent = this.mainCanvas.parentElement;
    if (!parent) return;
    const w = parent.clientWidth;
    const h = parent.clientHeight;
    if (this.mainCanvas.width !== w || this.mainCanvas.height !== h) {
      this.mainCanvas.width = w;
      this.mainCanvas.height = h;
      this.ctx.imageSmoothingEnabled = true;
      this.ctx.imageSmoothingQuality = 'high';
    }
  }

  private render() {
    const ctx = this.ctx;
    const w = this.mainCanvas.width;
    const h = this.mainCanvas.height;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#080d07';
    ctx.fillRect(0, 0, w, h);

    if (!this.terrainCacheCanvas) return;

    ctx.save();
    let sx = 0;
    let sy = 0;
    if (this.shakeTime > 0) {
      sx = (Math.random() - 0.5) * this.shakeIntensity * 2;
      sy = (Math.random() - 0.5) * this.shakeIntensity * 2;
    }
    ctx.scale(this.zoom, this.zoom);
    ctx.translate(-(this.camX + sx), -(this.camY + sy));

    const viewLeft = Math.max(0, Math.floor(this.camX / TILE_SIZE) - 1);
    const viewTop = Math.max(0, Math.floor(this.camY / TILE_SIZE) - 1);
    const viewRight = Math.min(this.mapTiles - 1, Math.ceil((this.camX + w / this.zoom) / TILE_SIZE) + 1);
    const viewBottom = Math.min(this.mapTiles - 1, Math.ceil((this.camY + h / this.zoom) / TILE_SIZE) + 1);

    // 1. Pre-baked Terrain slice
    const srcX = viewLeft * TILE_SIZE;
    const srcY = viewTop * TILE_SIZE;
    const srcW = (viewRight - viewLeft + 1) * TILE_SIZE;
    const srcH = (viewBottom - viewTop + 1) * TILE_SIZE;
    if (srcW > 0 && srcH > 0) {
      const tScale = 1.5;
      ctx.drawImage(
        this.terrainCacheCanvas,
        srcX * tScale,
        srcY * tScale,
        srcW * tScale,
        srcH * tScale,
        srcX,
        srcY,
        srcW,
        srcH
      );
    }

    // 1.5. Animated cliffside waterfalls (Four Falls)
    this.renderWaterfalls(ctx);

    // 2. Scorch Marks & Animated Blood/Egg Splatters
    for (const s of this.sim.scorches) {
      if (!this.noFog) {
        const stx = Math.max(0, Math.min(this.mapTiles - 1, Math.floor(s.x / TILE_SIZE)));
        const sty = Math.max(0, Math.min(this.mapTiles - 1, Math.floor(s.y / TILE_SIZE)));
        if (this.map.fog[sty * this.mapTiles + stx] === 0) continue;
      }
      if (s.kind === 'yellow_splatter') {
        this.drawBloodSplatter(ctx, s, 'yellow');
      } else if (s.kind === 'crimson_splatter') {
        this.drawBloodSplatter(ctx, s, 'crimson');
      } else if (s.kind === 'dark_crimson_splatter') {
        this.drawBloodSplatter(ctx, s, 'dark_crimson');
      } else if (s.kind === 'dung_splatter') {
        this.drawBloodSplatter(ctx, s, 'dung');
      } else if (s.kind === 'egg_splatter') {
        this.drawEggSplatter(ctx, s);
      } else if (s.kind === 'dirt_debris' || s.kind === 'amber_debris' || s.kind === 'ice_debris') {
        this.drawDebrisCluster(ctx, s, s.kind);
      } else {
        ctx.fillStyle = `rgba(10, 10, 12, ${Math.min(0.65, (s.life / s.maxLife) * 0.7)})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 2.5. Map Ground Hazards (Thorn Maze razor thorn patches)
    this.renderThornHazards(ctx, viewLeft, viewTop, viewRight, viewBottom);

    // 3. Persistent Ground Effects (Queen Bee Honey Trap, Tarantula Big Web)
    for (const ge of this.sim.groundEffects) {
      if (!this.noFog && ge.owner !== this.mySlot && !this.sim.isPointVisibleToSlot(this.mySlot, ge.x, ge.y)) continue;
      const fade = Math.min(1, ge.life / 1.8);
      ctx.save();
      ctx.globalAlpha = fade;
      if (ge.kind === 'honey') {
        // Golden amber honey puddle with organic lobes & honeycomb sheen
        ctx.fillStyle = 'rgba(217, 119, 6, 0.52)';
        ctx.beginPath();
        ctx.ellipse(ge.x, ge.y, ge.radius, ge.radius * 0.72, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(250, 204, 21, 0.65)';
        ctx.beginPath();
        ctx.ellipse(ge.x - 4, ge.y - 2, ge.radius * 0.78, ge.radius * 0.54, 0.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(254, 240, 138, 0.72)';
        ctx.beginPath();
        ctx.ellipse(ge.x - 8, ge.y - 5, ge.radius * 0.42, ge.radius * 0.28, -0.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(180, 83, 9, 0.75)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.ellipse(ge.x, ge.y, ge.radius, ge.radius * 0.72, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (ge.kind === 'web') {
        // Chunky pixelated spiderweb ground snare
        const pxSize = 4;
        const snap = (v: number) => Math.round(v / pxSize) * pxSize;
        const drawPixelLine = (x0: number, y0: number, x1: number, y1: number) => {
          let ix0 = Math.round(x0 / pxSize);
          let iy0 = Math.round(y0 / pxSize);
          const ix1 = Math.round(x1 / pxSize);
          const iy1 = Math.round(y1 / pxSize);
          const dx = Math.abs(ix1 - ix0);
          const dy = Math.abs(iy1 - iy0);
          const sx = ix0 < ix1 ? 1 : -1;
          const sy = iy0 < iy1 ? 1 : -1;
          let err = dx - dy;
          while (true) {
            ctx.fillRect(ix0 * pxSize, iy0 * pxSize, pxSize, pxSize);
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
        };
        const spokes = 8;
        ctx.fillStyle = 'rgba(248, 250, 252, 0.88)';
        ctx.fillRect(snap(ge.x) - pxSize / 2, snap(ge.y) - pxSize / 2, pxSize, pxSize);
        for (let s = 0; s < spokes; s++) {
          const ang = (s / spokes) * Math.PI * 2;
          drawPixelLine(ge.x, ge.y, ge.x + Math.cos(ang) * ge.radius, ge.y + Math.sin(ang) * ge.radius * 0.82);
        }
        for (const ringFrac of [0.38, 0.72, 1.0]) {
          const r = ge.radius * ringFrac;
          for (let s = 0; s < spokes; s++) {
            const a0 = (s / spokes) * Math.PI * 2;
            const a1 = ((s + 1) / spokes) * Math.PI * 2;
            drawPixelLine(
              ge.x + Math.cos(a0) * r,
              ge.y + Math.sin(a0) * r * 0.82,
              ge.x + Math.cos(a1) * r,
              ge.y + Math.sin(a1) * r * 0.82
            );
          }
        }
      } else if (ge.kind === 'nectar') {
        // Golden-rose glistening Powder Nectar floral cloud
        const pulse = 0.88 + 0.12 * Math.sin(this.sim.timeElapsed * 4.2 + ge.id);
        const grad = ctx.createRadialGradient(ge.x, ge.y, 6, ge.x, ge.y, ge.radius * pulse);
        grad.addColorStop(0, 'rgba(254, 240, 138, 0.36)');
        grad.addColorStop(0.55, 'rgba(244, 114, 182, 0.22)');
        grad.addColorStop(1, 'rgba(250, 204, 21, 0.02)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(ge.x, ge.y, ge.radius, ge.radius * 0.78, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(253, 224, 71, 0.65)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.ellipse(ge.x, ge.y, ge.radius, ge.radius * 0.78, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        for (let k = 0; k < 12; k++) {
          const ang = (k / 12) * Math.PI * 2 + this.sim.timeElapsed * 0.9;
          const r = ge.radius * (0.28 + ((k * 17) % 60) / 100);
          const px = ge.x + Math.cos(ang) * r;
          const py = ge.y + Math.sin(ang) * r * 0.78 - ((this.sim.timeElapsed * 14 + k * 5) % 10);
          ctx.fillStyle = k % 2 === 0 ? '#fef08a' : '#f472b6';
          ctx.fillRect(Math.round(px), Math.round(py), 2.5, 2.5);
        }
      }
      ctx.restore();
    }

    // 4. Berry Bushes (always show on map layout even in unexplored fog)
    for (const res of this.map.resources) {
      if (res.tx < viewLeft - 2 || res.tx > viewRight + 2 || res.ty < viewTop - 2 || res.ty > viewBottom + 2) continue;

      if (res.amount <= 0) continue;
      const berryTile = getTerrainTile('berry', res.variant);
      const baseScale = res.isUnlimited ? 1 : 0.72 + 0.28 * (res.amount / res.maxAmount);
      const scale = res.isSuperBerry ? baseScale * 1.28 : baseScale;
      const sz = Math.round(TILE_SIZE * scale);
      if (res.isSuperBerry) {
        const pulse = 0.5 + 0.5 * Math.sin(this.sim.timeElapsed * 3.1 + res.id);
        ctx.save();
        const aura = ctx.createRadialGradient(res.x, res.y, 4, res.x, res.y, sz * 0.72);
        aura.addColorStop(0, `rgba(251, 191, 36, ${(0.28 + pulse * 0.14).toFixed(2)})`);
        aura.addColorStop(0.65, `rgba(245, 158, 11, ${(0.14 + pulse * 0.08).toFixed(2)})`);
        aura.addColorStop(1, 'rgba(245, 158, 11, 0)');
        ctx.fillStyle = aura;
        ctx.beginPath();
        ctx.arc(res.x, res.y, sz * 0.72, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(253, 224, 71, ${(0.42 + pulse * 0.26).toFixed(2)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.ellipse(res.x, res.y + 3, sz * 0.52, sz * 0.4, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      ctx.drawImage(berryTile, Math.round(res.x - sz / 2), Math.round(res.y - sz / 2), sz, sz);
    }

    // 4.5. Pending & Queued Worker Build Sites (ordered, awaiting worker arrival)
    for (const u of this.sim.units) {
      if (this.isReplayMode || (!this.sim.isSandbox && u.owner !== this.mySlot)) continue;
      const sites = [
        ...(u.pendingBuildSite ? [u.pendingBuildSite] : []),
        ...u.buildQueue,
      ];
      if (sites.length === 0) continue;
      let prevX = u.x;
      let prevY = u.y;
      sites.forEach((site, idx) => {
        const sdef = BUILDING_DEFS[site.defId];
        if (!sdef) return;
        const sx = site.tx * TILE_SIZE;
        const sy = site.ty * TILE_SIZE;
        const sw = sdef.tileWidth * TILE_SIZE;
        const sh = sdef.tileHeight * TILE_SIZE;
        const sitePose =
          site.defId === 'm_wall'
            ? this.getWallAutoPose(u.owner, site.tx, site.ty, site.orientation ?? 'h')
            : site.defId === 'm_gate'
            ? this.getGatePose(
                u.owner,
                site.tx,
                site.ty,
                this.getGateOrientation(u.owner, site.tx, site.ty, site.orientation),
                ''
              )
            : 'idle';
        const sprite = getBuildingSprite(site.defId, u.owner, sdef.tileWidth, sdef.tileHeight, sitePose);
        const cx = sx + sw / 2;
        const cy = sy + sh / 2;

        ctx.save();
        ctx.globalAlpha = idx === 0 ? 0.44 : 0.32;
        ctx.drawImage(sprite.canvas, sx, sy, sw, sh);
        ctx.globalAlpha = idx === 0 ? 0.9 : 0.72;
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = idx === 0 ? '#facc15' : '#38bdf8';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sx + 0.5, sy + 0.5, sw - 1, sh - 1);
        ctx.beginPath();
        ctx.moveTo(prevX, prevY);
        ctx.lineTo(cx, cy);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
        prevX = cx;
        prevY = cy;
      });
    }

    // 5. Buildings & Silk Tent ground stakes/mats (Silk Tent canopies render over ground units in Pass 6)
    this.syncExploredEnemyBuildings();
    const visibleBuildings: Building[] = [];
    const visibleSilkTents: Building[] = [];
    for (const b of this.getRenderBuildings()) {
      visibleBuildings.push(b);
      if (b.defId === 'i_silk_tent') {
        visibleSilkTents.push(b);
      }
    }
    visibleBuildings.sort((a, b) => {
      const da = BUILDING_DEFS[a.defId];
      const db = BUILDING_DEFS[b.defId];
      return (a.ty + da.tileHeight) * TILE_SIZE - (b.ty + db.tileHeight) * TILE_SIZE;
    });

    const drawSilkTentGround = (b: Building) => {
      const prog = b.isComplete ? 1 : Math.max(0.18, b.buildProgress);
      const radius = 50;
      const teamColor = PLAYER_COLORS[b.owner]?.hex ?? '#facc15';
      const isSelectedB = this.selectedBuildingIds.includes(b.id);
      ctx.save();
      ctx.globalAlpha = b.isComplete ? 1 : 0.65 + 0.35 * b.buildProgress;

      // Subtle shaded turf / silk ground floor inside tent perimeter
      const floorGrad = ctx.createRadialGradient(b.x, b.y + 4, 8, b.x, b.y + 4, radius);
      floorGrad.addColorStop(0, 'rgba(15, 23, 42, 0.20)');
      floorGrad.addColorStop(0.82, 'rgba(30, 41, 59, 0.14)');
      floorGrad.addColorStop(1, 'rgba(248, 250, 252, 0.04)');
      ctx.fillStyle = floorGrad;
      ctx.beginPath();
      ctx.ellipse(b.x, b.y + 4, radius, radius * 0.86, 0, 0, Math.PI * 2);
      ctx.fill();

      // Perimeter protection boundary ring so player clearly sees who stands under ranged cover
      ctx.strokeStyle = isSelectedB ? 'rgba(255, 255, 255, 0.82)' : 'rgba(241, 245, 249, 0.42)';
      ctx.lineWidth = isSelectedB ? 1.8 : 1.2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.ellipse(b.x, b.y + 4, radius * prog, radius * 0.86 * prog, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // 6 wooden / twig anchor stakes around the tent rim with silk anchor loops
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2 + 0.28;
        const sx = b.x + Math.cos(ang) * (radius - 2) * prog;
        const sy = b.y + 4 + Math.sin(ang) * (radius * 0.86 - 2) * prog;
        ctx.strokeStyle = 'rgba(248, 250, 252, 0.72)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + Math.cos(ang) * 5, sy + Math.sin(ang) * 4 + 2);
        ctx.stroke();
        ctx.fillStyle = '#57361a';
        ctx.beginPath();
        ctx.arc(sx + Math.cos(ang) * 5, sy + Math.sin(ang) * 4 + 2, 2.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = teamColor;
        ctx.beginPath();
        ctx.arc(sx, sy, 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };

    const drawRegularBuilding = (b: Building) => {
      if (b.defId === 'i_silk_tent') {
        drawSilkTentGround(b);
        return;
      }
      const def = BUILDING_DEFS[b.defId];
      if ((this.noFog || this.sim.areAllies(this.mySlot, b.owner)) && b.isComplete && def.shieldAuraRadius) {
        const isCooling = Boolean(def.isHeatLamp && b.heatCooldown > 0);
        if (isCooling) {
          ctx.save();
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.34)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(b.x, b.y, def.shieldAuraRadius, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else {
          const grad = ctx.createRadialGradient(b.x, b.y, 12, b.x, b.y, def.shieldAuraRadius);
          grad.addColorStop(0, 'rgba(253, 224, 71, 0.17)');
          grad.addColorStop(0.75, 'rgba(250, 204, 21, 0.08)');
          grad.addColorStop(1, 'rgba(250, 204, 21, 0.02)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(b.x, b.y, def.shieldAuraRadius, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = 'rgba(250, 204, 21, 0.38)';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(b.x, b.y, def.shieldAuraRadius, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      const bAtk = b.attackAnimTimer ?? 0;
      let flyTrapPose = 'idle';
      let flyTrapLeanX = 0;
      let flyTrapLeanY = 0;
      const isFlickweed = b.defId === 'i_flickweed';
      if (def.isFlyTrap && b.isComplete && bAtk > 0) {
        const prog = Math.max(0, Math.min(1, 1 - bAtk / 0.36));
        flyTrapPose = prog < 0.28 ? 'open' : prog < 0.68 ? 'snap' : 'mid';
        if (b.attackTargetX !== undefined && b.attackTargetY !== undefined) {
          const ang = Math.atan2(b.attackTargetY - b.y, b.attackTargetX - b.x);
          const lunge = prog < 0.28 ? -(prog / 0.28) * 1.5 : prog < 0.68 ? Math.sin(((prog - 0.28) / 0.4) * Math.PI) * 5.5 : 0;
          flyTrapLeanX = Math.cos(ang) * lunge;
          flyTrapLeanY = Math.sin(ang) * lunge;
        }
      } else if (isFlickweed && b.isComplete && bAtk > 0) {
        const prog = Math.max(0, Math.min(1, 1 - bAtk / 0.38));
        flyTrapPose = prog < 0.24 ? 'windup' : prog < 0.58 ? 'snap' : 'recoil';
        if (b.attackTargetX !== undefined && b.attackTargetY !== undefined) {
          const ang = Math.atan2(b.attackTargetY - b.y, b.attackTargetX - b.x);
          const whip =
            prog < 0.24
              ? -(prog / 0.24) * 3.0
              : prog < 0.58
              ? Math.sin(((prog - 0.24) / 0.34) * Math.PI) * 4.5
              : -Math.sin(((prog - 0.58) / 0.42) * Math.PI) * 1.5;
          flyTrapLeanX = Math.cos(ang) * whip;
          flyTrapLeanY = Math.sin(ang) * whip;
        }
      }

      const buildingPose =
        b.defId === 'm_wall'
          ? this.getWallAutoPose(b.owner, b.tx, b.ty, b.orientation ?? 'h')
          : b.defId === 'm_gate'
          ? this.getGatePose(
              b.owner,
              b.tx,
              b.ty,
              this.getGateOrientation(b.owner, b.tx, b.ty, b.orientation),
              '_base'
            )
          : def.isHeatLamp && b.isComplete && b.heatCooldown > 0
          ? 'cooldown'
          : def.isMonument && b.isComplete && !b.excavateComplete
          ? `stage_${Math.min(7, Math.floor(b.excavateProgress * 8))}`
          : b.defId === 'm_trebuchet' && b.isComplete
          ? '_base'
          : (b.defId === 'r_turret' || b.defId === 'm_turret') && b.isComplete && bAtk > 0
          ? 'firing'
          : flyTrapPose;
      const sprite = getBuildingSprite(b.defId, b.owner, def.tileWidth, def.tileHeight, buildingPose);
      const sproutScale = def.canSprout && b.isSprout ? 0.7 : 1.0;
      const drawW = def.tileWidth * TILE_SIZE * sproutScale;
      const drawH = def.tileHeight * TILE_SIZE * sproutScale;
      const bx = b.x - drawW / 2;
      const by = b.y - drawH / 2 + (sproutScale < 1 ? 3 : 0);

      // Soft natural ground contact shadow directly on terrain (no box around building)
      ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
      ctx.beginPath();
      ctx.ellipse(
        b.x,
        b.y + drawH * 0.28 + (sproutScale < 1 ? 2 : 0),
        drawW * 0.42,
        drawH * 0.24,
        0,
        0,
        Math.PI * 2
      );
      ctx.fill();

      // Ice Berg: shimmering expanding meltwater ring & frost shimmer as it melts
      if (b.defId === 'm_iceberg' && b.isComplete && !b.excavateComplete) {
        const meltP = Math.max(0.08, b.excavateProgress);
        const poolRx = drawW * (0.38 + meltP * 0.19);
        const poolRy = drawH * (0.21 + meltP * 0.11);
        const wg = ctx.createRadialGradient(b.x, b.y + drawH * 0.27, poolRx * 0.35, b.x, b.y + drawH * 0.27, poolRx);
        wg.addColorStop(0, 'rgba(56, 189, 248, 0.14)');
        wg.addColorStop(0.75, `rgba(14, 165, 233, ${(0.22 + meltP * 0.22).toFixed(2)})`);
        wg.addColorStop(1, 'rgba(186, 230, 253, 0)');
        ctx.fillStyle = wg;
        ctx.beginPath();
        ctx.ellipse(b.x, b.y + drawH * 0.27, poolRx, poolRy, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(224, 242, 254, ${(0.35 + 0.25 * Math.sin(this.sim.timeElapsed * 3.4)).toFixed(2)})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.ellipse(b.x, b.y + drawH * 0.27, poolRx * 0.88, poolRy * 0.88, 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      const silkWrap =
        b.silkShielded && b.shield > 0
          ? this.getSilkShieldOverlay(sprite.canvas, `${b.defId}:${b.owner}:${buildingPose}`)
          : null;

      if (!b.isComplete) {
        if (b.selfConstructing) {
          const pulse = 0.55 + 0.35 * Math.sin(this.sim.timeElapsed * 5.2);
          ctx.save();
          ctx.strokeStyle = `rgba(251, 146, 60, ${pulse.toFixed(2)})`;
          ctx.lineWidth = 2;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.ellipse(b.x, b.y + drawH * 0.22, drawW * 0.52, drawH * 0.28, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
        ctx.globalAlpha = 0.52 + b.buildProgress * 0.48;
        ctx.drawImage(sprite.canvas, bx, by, drawW, drawH);
        if (silkWrap) ctx.drawImage(silkWrap, bx, by, drawW, drawH);
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#18181b';
        ctx.fillRect(bx + 2, by + drawH - 5, drawW - 4, 4);
        ctx.fillStyle = b.selfConstructing ? '#fb923c' : '#facc15';
        ctx.fillRect(bx + 3, by + drawH - 4, (drawW - 6) * b.buildProgress, 2);
      } else {
        const bPulse = bAtk > 0 ? Math.sin((1 - bAtk / 0.36) * Math.PI) : 0;
        if (def.isFlyTrap && bAtk > 0) {
          const prog = Math.max(0, Math.min(1, 1 - bAtk / 0.36));
          const chompScaleX = prog >= 0.28 && prog <= 0.64 ? 1.08 : 1.0;
          const chompScaleY = prog >= 0.28 && prog <= 0.64 ? 0.94 : 1.04;
          ctx.save();
          ctx.translate(b.x + flyTrapLeanX, b.y + (sproutScale < 1 ? 3 : 0) + flyTrapLeanY);
          ctx.scale(chompScaleX, chompScaleY);
          ctx.drawImage(sprite.canvas, -drawW / 2, -drawH / 2, drawW, drawH);
          if (silkWrap) ctx.drawImage(silkWrap, -drawW / 2, -drawH / 2, drawW, drawH);
          ctx.restore();
        } else if (isFlickweed && bAtk > 0) {
          const prog = Math.max(0, Math.min(1, 1 - bAtk / 0.38));
          const squashX = prog < 0.24 ? 0.93 : prog < 0.58 ? 1.09 : 0.98;
          const squashY = prog < 0.24 ? 1.07 : prog < 0.58 ? 0.91 : 1.02;
          ctx.save();
          ctx.translate(b.x + flyTrapLeanX, b.y + (sproutScale < 1 ? 3 : 0) + flyTrapLeanY);
          ctx.scale(squashX, squashY);
          ctx.drawImage(sprite.canvas, -drawW / 2, -drawH / 2, drawW, drawH);
          if (silkWrap) ctx.drawImage(silkWrap, -drawW / 2, -drawH / 2, drawW, drawH);
          ctx.restore();
        } else if (bPulse > 0 && def.attackDamage) {
          ctx.save();
          ctx.translate(b.x, b.y + (sproutScale < 1 ? 3 : 0));
          const sc = 1 + bPulse * 0.1;
          ctx.scale(sc, 1 - bPulse * 0.06);
          ctx.drawImage(sprite.canvas, -drawW / 2, -drawH / 2, drawW, drawH);
          if (silkWrap) ctx.drawImage(silkWrap, -drawW / 2, -drawH / 2, drawW, drawH);
          ctx.restore();
        } else {
          ctx.drawImage(sprite.canvas, bx, by, drawW, drawH);
          if (silkWrap) ctx.drawImage(silkWrap, bx, by, drawW, drawH);
        }

        if (bAtk > 0 && !def.isFlyTrap && b.attackTargetX !== undefined && b.attackTargetY !== undefined) {
          const dur = isFlickweed ? 0.38 : 0.34;
          const prog = Math.max(0, Math.min(1, 1 - bAtk / dur));
          const ang = Math.atan2(b.attackTargetY - b.y, b.attackTargetX - b.x);
          if (def.projectileStyle === 'orb') {
            const armProg = Math.min(1, prog * 1.75);
            const armAng = -1.9 + armProg * 2.55;
            const tipX = -4 + Math.cos(armAng) * 16;
            const tipY = Math.sin(armAng) * 11 - 5;
            ctx.save();
            ctx.translate(b.x, b.y - 2);
            ctx.rotate(ang);
            ctx.lineCap = 'round';
            ctx.strokeStyle = '#291509';
            ctx.lineWidth = 5.2;
            ctx.beginPath();
            ctx.moveTo(-4, 0);
            ctx.lineTo(tipX, tipY);
            ctx.stroke();
            ctx.strokeStyle = '#92400e';
            ctx.lineWidth = 3.2;
            ctx.beginPath();
            ctx.moveTo(-4, 0);
            ctx.lineTo(tipX, tipY);
            ctx.stroke();
            ctx.fillStyle = '#451a03';
            ctx.beginPath();
            ctx.arc(tipX, tipY, 3.6, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#d97706';
            ctx.beginPath();
            ctx.arc(tipX, tipY, 2.2, 0, Math.PI * 2);
            ctx.fill();
            if (prog < 0.45) {
              ctx.fillStyle = `rgba(254, 240, 138, ${(1 - prog / 0.45) * 0.55})`;
              ctx.beginPath();
              ctx.arc(tipX + 2, tipY - 2, 4 + prog * 8, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.restore();
          } else if (def.projectileStyle === 'log') {
            ctx.save();
            ctx.translate(b.x, b.y);
            ctx.rotate(ang);
            ctx.fillStyle = `rgba(253, 230, 138, ${(0.55 * (1 - prog)).toFixed(2)})`;
            ctx.beginPath();
            ctx.ellipse(10 + prog * 8, 0, 6 + prog * 4, 10, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = `rgba(180, 83, 9, ${(0.85 * (1 - prog)).toFixed(2)})`;
            ctx.lineWidth = 2.6;
            ctx.beginPath();
            ctx.arc(9 + prog * 11, 0, 10, -0.9, 0.9);
            ctx.stroke();
            ctx.restore();
          } else if (def.projectileStyle === 'seed') {
            // Flickweed catapult botanical snap wave + directional pollen puff
            ctx.save();
            ctx.translate(b.x, b.y - 5 * sproutScale);
            ctx.rotate(ang);
            const whipFade = Math.max(0, 1 - Math.abs(prog - 0.36) * 2.1);
            if (whipFade > 0.05) {
              ctx.strokeStyle = `rgba(190, 242, 100, ${(whipFade * 0.85).toFixed(2)})`;
              ctx.lineWidth = 2.4 * sproutScale;
              ctx.beginPath();
              ctx.arc(4 * sproutScale, 0, (11 + prog * 12) * sproutScale, -0.78, 0.78);
              ctx.stroke();
              ctx.strokeStyle = `rgba(253, 224, 71, ${(whipFade * 0.9).toFixed(2)})`;
              ctx.lineWidth = 1.6 * sproutScale;
              ctx.beginPath();
              ctx.arc(7 * sproutScale, 0, (7 + prog * 14) * sproutScale, -0.45, 0.45);
              ctx.stroke();
            }
            if (prog >= 0.22 && prog <= 0.72) {
              const pFade = 1 - (prog - 0.22) / 0.5;
              ctx.fillStyle = `rgba(254, 240, 138, ${(pFade * 0.78).toFixed(2)})`;
              for (let s = -1; s <= 1; s++) {
                ctx.beginPath();
                ctx.arc((9 + prog * 14) * sproutScale, s * 4.5 * (0.4 + prog) * sproutScale, 1.9 * sproutScale, 0, Math.PI * 2);
                ctx.fill();
              }
            }
            ctx.restore();
          }
        }

        // Trebuchet Tower live articulated throwing arm, counterweight hopper & sling
        if (b.defId === 'm_trebuchet') {
          const windupTimer = b.attackWindupTimer ?? 0;
          const windupMax = def.windupTime ?? 0.9;
          const aimX = b.windupTargetX ?? b.attackTargetX ?? b.x + 120;
          const aimY = b.windupTargetY ?? b.attackTargetY ?? b.y - 36;
          const aimAng = Math.atan2(aimY - b.y, aimX - b.x);
          const dirX = Math.cos(aimAng) >= 0 ? 1 : -1;
          const pivotX = b.x;
          const pivotY = b.y - 8;

          // Compute arm throw angle relative to horizontal direction `dirX`:
          // negative angle = long throwing end cocked back/down, positive = snapped overhead forward
          let armTilt = -0.36; // rest cocked angle relative to horizontal back
          let hasBoulderLoaded = true;
          let fireProg = 0;

          if (bAtk > 0) {
            fireProg = Math.max(0, Math.min(1, 1 - bAtk / 0.56));
            if (fireProg < 0.36) {
              const whip = fireProg / 0.36;
              const eased = whip * whip * (3 - 2 * whip);
              armTilt = -0.38 + eased * 2.55; // fast upward snap overhead
              hasBoulderLoaded = fireProg < 0.24;
            } else {
              const settle = (fireProg - 0.36) / 0.64;
              armTilt = 2.17 - Math.sin(settle * Math.PI) * 0.28 - settle * 0.45;
              hasBoulderLoaded = false;
            }
          } else if (windupTimer > 0) {
            const wProg = Math.max(0, Math.min(1, 1 - windupTimer / windupMax));
            const tremor = wProg > 0.65 ? Math.sin(this.sim.timeElapsed * 44) * 0.035 : 0;
            armTilt = -0.36 - wProg * 0.14 + tremor;
            hasBoulderLoaded = true;
          } else if (b.attackTimer > 0.55) {
            const cdTotal = Math.max(1, (def.attackCooldown ?? 4.5) - 0.55);
            const reloadProg = Math.max(0, Math.min(1, 1 - (b.attackTimer - 0.55) / cdTotal));
            armTilt = 1.72 - reloadProg * 2.08;
            hasBoulderLoaded = reloadProg > 0.72;
          }

          ctx.save();
          ctx.translate(pivotX, pivotY);
          // Slight perspective tilt toward vertical aim component so N/S targets feel aimed
          const elevSkew = Math.sin(aimAng) * 0.14;
          const beamWorldAng = dirX > 0 ? Math.PI + armTilt + elevSkew : -armTilt + elevSkew;
          const longLen = 24;
          const shortLen = 11.5;
          const longX = Math.cos(beamWorldAng) * longLen;
          const longY = Math.sin(beamWorldAng) * longLen;
          const shortX = -Math.cos(beamWorldAng) * shortLen;
          const shortY = -Math.sin(beamWorldAng) * shortLen;

          // Long timber throwing beam with iron collar
          ctx.lineCap = 'round';
          ctx.strokeStyle = '#1c1008';
          ctx.lineWidth = 6.2;
          ctx.beginPath();
          ctx.moveTo(shortX, shortY);
          ctx.lineTo(longX, longY);
          ctx.stroke();

          ctx.strokeStyle = '#92400e';
          ctx.lineWidth = 3.8;
          ctx.beginPath();
          ctx.moveTo(shortX, shortY);
          ctx.lineTo(longX, longY);
          ctx.stroke();

          ctx.strokeStyle = '#d97706';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(shortX, shortY - 0.7);
          ctx.lineTo(longX, longY - 0.7);
          ctx.stroke();

          // Hanging counterweight hopper (gravity always pulls straight down from short end!)
          const cwDropY = shortY + 3.2;
          ctx.strokeStyle = '#334155';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(shortX, shortY);
          ctx.lineTo(shortX, cwDropY);
          ctx.stroke();

          ctx.fillStyle = '#475569';
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(shortX - 4.8, cwDropY);
          ctx.lineTo(shortX + 4.8, cwDropY);
          ctx.lineTo(shortX + 5.8, cwDropY + 8.5);
          ctx.lineTo(shortX - 5.8, cwDropY + 8.5);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#cbd5e1';
          ctx.fillRect(shortX - 4.5, cwDropY + 3.2, 9, 1.6);

          // Sling rope & loaded boulder on long arm tip
          if (hasBoulderLoaded) {
            const sagY = windupTimer > 0 ? 7.5 : bAtk > 0 ? 5.5 : 8.5;
            const rockX = longX + (bAtk > 0 ? Math.cos(aimAng) * fireProg * 28 : dirX * 5);
            const rockY = longY + (bAtk > 0 ? -fireProg * 16 : sagY);
            ctx.strokeStyle = '#e7e5e4';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(longX, longY);
            ctx.lineTo(rockX, rockY);
            ctx.stroke();

            ctx.fillStyle = '#57534e';
            ctx.strokeStyle = '#1c1917';
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.arc(rockX, rockY, 4.4, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#a8a29e';
            ctx.beginPath();
            ctx.arc(rockX - 1.2, rockY - 1.2, 1.7, 0, Math.PI * 2);
            ctx.fill();
          } else if (bAtk > 0 && fireProg < 0.72) {
            // Whipped sling snapping through the air after boulder release
            const whipX = longX + Math.cos(aimAng) * 10;
            const whipY = longY + Math.sin(aimAng) * 10 - 3;
            ctx.strokeStyle = `rgba(231, 229, 228, ${(1 - fireProg / 0.72).toFixed(2)})`;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(longX, longY);
            ctx.quadraticCurveTo(longX + dirX * 5, longY - 7, whipX, whipY);
            ctx.stroke();
          }

          // Release shock arc when boulder leaves sling
          if (bAtk > 0 && fireProg >= 0.16 && fireProg <= 0.65) {
            const arcFade = 1 - Math.abs(fireProg - 0.36) / 0.29;
            ctx.strokeStyle = `rgba(254, 243, 199, ${(arcFade * 0.72).toFixed(2)})`;
            ctx.lineWidth = 2.2;
            ctx.beginPath();
            ctx.arc(0, -4, 24 + fireProg * 8, aimAng - 0.65, aimAng + 0.65);
            ctx.stroke();
          }

          // Pivot trunnion axle cap
          ctx.fillStyle = '#334155';
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(0, 0, 3.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#e2e8f0';
          ctx.beginPath();
          ctx.arc(-0.8, -0.8, 1.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();

          // Owner-visible subtle ground lock-in target indicator while winding up a shot
          const isOwnedTreb = this.noFog || b.owner === this.mySlot;
          if (isOwnedTreb && windupTimer > 0 && b.windupTargetX !== undefined && b.windupTargetY !== undefined) {
            const wFrac = Math.max(0, Math.min(1, 1 - windupTimer / windupMax));
            const splashR = def.splashRadius ?? 44;
            ctx.save();
            ctx.strokeStyle = `rgba(251, 146, 60, ${(0.28 + wFrac * 0.45).toFixed(2)})`;
            ctx.lineWidth = 1.4;
            ctx.setLineDash([5, 4]);
            ctx.beginPath();
            ctx.arc(b.windupTargetX, b.windupTargetY, splashR * (1.06 - wFrac * 0.14), 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.arc(b.windupTargetX, b.windupTargetY, 4 + (1 - wFrac) * 6, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }
        }

        if (def.isMonument && !b.excavateComplete) {
          ctx.fillStyle = '#18181b';
          ctx.fillRect(bx + 2, by + drawH - 5, drawW - 4, 4);
          ctx.fillStyle = '#38bdf8';
          ctx.fillRect(bx + 3, by + drawH - 4, (drawW - 6) * b.excavateProgress, 2);
        }

        if (b.defId === 'm_sightpost' && b.garrisonUnitId != null) {
          const gm = this.sim.units.find((u) => u.id === b.garrisonUnitId && u.hp > 0);
          if (gm) {
            const normAngle = Math.atan2(Math.sin(gm.facing), Math.cos(gm.facing));
            const flipX = Math.abs(normAngle) > Math.PI * 0.505;
            const ma = flipX ? Math.atan2(Math.sin(normAngle), -Math.cos(normAngle)) : normAngle;
            let dir: SpriteDir = 'E';
            let baseMa = 0;
            if (ma < -Math.PI * 0.375) {
              dir = 'N';
              baseMa = -Math.PI * 0.5;
            } else if (ma < -Math.PI * 0.125) {
              dir = 'NE';
              baseMa = -Math.PI * 0.25;
            } else if (ma <= Math.PI * 0.125) {
              dir = 'E';
              baseMa = 0;
            } else if (ma <= Math.PI * 0.375) {
              dir = 'SE';
              baseMa = Math.PI * 0.25;
            } else {
              dir = 'S';
              baseMa = Math.PI * 0.5;
            }
            const residualTilt = (ma - baseMa) * 0.35;
            const isAtk = gm.attackAnimTimer > 0;
            const atkDur = Math.max(0.14, gm.attackAnimDuration || 0.34);
            const atkProg = isAtk ? Math.max(0, Math.min(1, 1 - gm.attackAnimTimer / atkDur)) : 0;
            const isPorc = gm.defId === 'm_porcupine';
            const spk = isPorc ? Math.max(0, Math.min(16, gm.spikes ?? 16)) : 16;
            const pose = isPorc
              ? isAtk
                ? `shoot_${spk}`
                : `quills_${spk}`
              : isAtk
              ? `throw_${atkProg < 0.26 ? 0 : atkProg < 0.64 ? 1 : 2}`
              : 'idle';
            const gmSprite = getUnitSprite(gm.defId, gm.owner, 0, dir, pose);
            const mScale = isPorc ? 1.56 : 1.48;
            const dw = Math.round(gmSprite.w * mScale);
            const dh = Math.round(gmSprite.h * mScale);
            const deckX = b.x;
            const deckY = b.y - drawH * 0.27;
            ctx.save();
            ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
            ctx.beginPath();
            ctx.ellipse(deckX, deckY + 6, dw * 0.26, dw * 0.13, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.translate(deckX, deckY);
            if (flipX) ctx.scale(-1, 1);
            if (residualTilt !== 0) ctx.rotate(residualTilt);
            if (isAtk) {
              const swing = Math.pow(Math.sin(atkProg * Math.PI), 0.78);
              const throwTilt =
                atkProg < 0.34
                  ? -Math.sin((atkProg / 0.34) * Math.PI * 0.5) * 0.28
                  : 0.22 * Math.sin(((1 - atkProg) / 0.66) * Math.PI * 0.5);
              ctx.rotate(throwTilt);
              ctx.scale(1 + swing * 0.08, 1 - swing * 0.05);
            }
            ctx.drawImage(gmSprite.canvas, -dw / 2, -dh / 2, dw, dh);
            ctx.restore();

            if (isPorc && (spk < 14 || this.selectedBuildingIds.includes(b.id))) {
              const slots = 14;
              const cellW = 2;
              const gap = 1;
              const totalW = slots * (cellW + gap) - gap;
              const qx0 = Math.round(b.x - totalW / 2);
              const qBar = by - 10;
              const maxRegen = (this.sim.getPlayer(gm.owner)?.upgrades['m_porcupine_quills'] ?? 0) > 0 ? 5 : 8;
              const regenFrac = spk < 14 ? Math.max(0, Math.min(1, (gm.spikeRegenTimer ?? 0) / maxRegen)) : 0;
              ctx.fillStyle = '#0f172a';
              ctx.fillRect(qx0 - 1, qBar, totalW + 2, 4);
              for (let q = 0; q < slots; q++) {
                const qx = qx0 + q * (cellW + gap);
                if (q < spk) {
                  ctx.fillStyle = '#fef3c7';
                  ctx.fillRect(qx, qBar + 1, cellW, 2);
                } else if (q === spk && regenFrac > 0) {
                  ctx.fillStyle = '#44403c';
                  ctx.fillRect(qx, qBar + 1, cellW, 2);
                  ctx.fillStyle = '#a3e635';
                  ctx.fillRect(qx, qBar + 1, cellW, 2 * regenFrac);
                } else {
                  ctx.fillStyle = '#292524';
                  ctx.fillRect(qx, qBar + 1, cellW, 2);
                }
              }
            }
          }
        }
      }

      const isSelectedB = this.selectedBuildingIds.includes(b.id);
      const isOwnedB = this.noFog || b.owner === this.mySlot;
      const isAllyB = !isOwnedB && this.sim.areAllies(this.mySlot, b.owner);
      if (isSelectedB) {
        ctx.strokeStyle = isOwnedB ? '#ffffff' : isAllyB ? '#4ade80' : '#ef4444';
        ctx.lineWidth = isOwnedB ? 1.5 : 2;
        ctx.strokeRect(bx - 1, by - 1, drawW + 2, drawH + 2);

        if (isOwnedB && b.isComplete && def.attackRange && def.attackRange > 0) {
          ctx.save();
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.34)';
          ctx.lineWidth = 1.4;
          ctx.setLineDash([6, 5]);
          ctx.beginPath();
          ctx.arc(b.x, b.y, def.attackRange, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        if (isOwnedB && b.defId === 'm_sightpost' && b.isComplete && b.focusTargetId != null) {
          const ftUnit = this.sim.units.find(
            (u) => u.id === b.focusTargetId && u.hp > 0 && u.transportId == null && !u.isBurrowed
          );
          const ftBld = !ftUnit
            ? this.sim.buildings.find((tb) => tb.id === b.focusTargetId && tb.hp > 0)
            : undefined;
          const ftX = ftUnit ? ftUnit.x : ftBld ? ftBld.x : null;
          const ftY = ftUnit ? ftUnit.y : ftBld ? ftBld.y : null;
          const ftR = ftUnit
            ? UNIT_DEFS[ftUnit.defId].size + 5
            : ftBld
            ? BUILDING_DEFS[ftBld.defId].tileWidth * TILE_SIZE * 0.48
            : 14;
          if (ftX !== null && ftY !== null) {
            ctx.save();
            ctx.setLineDash([5, 4]);
            ctx.strokeStyle = 'rgba(248, 113, 113, 0.88)';
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.moveTo(b.x, b.y - drawH * 0.25);
            ctx.lineTo(ftX, ftY);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.strokeStyle = '#ef4444';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(ftX, ftY, ftR, 0, Math.PI * 2);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(ftX - ftR - 3, ftY);
            ctx.lineTo(ftX - ftR + 3, ftY);
            ctx.moveTo(ftX + ftR - 3, ftY);
            ctx.lineTo(ftX + ftR + 3, ftY);
            ctx.moveTo(ftX, ftY - ftR - 3);
            ctx.lineTo(ftX, ftY - ftR + 3);
            ctx.moveTo(ftX, ftY + ftR - 3);
            ctx.lineTo(ftX, ftY + ftR + 3);
            ctx.stroke();
            ctx.restore();
          }
        }

        if (isOwnedB && def.trains && (Math.abs(b.rallyX - b.x) > 10 || Math.abs(b.rallyY - b.y) > 10)) {
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = 'rgba(250, 204, 21, 0.7)';
          ctx.beginPath();
          ctx.moveTo(b.x, b.y);
          ctx.lineTo(b.rallyX, b.rallyY);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = '#facc15';
          ctx.fillRect(b.rallyX - 3, b.rallyY - 3, 6, 6);
        }
      }

      if (b.silkShielded && b.shield > 0) {
        ctx.save();
        ctx.strokeStyle = 'rgba(241, 245, 249, 0.58)';
        ctx.lineWidth = 1.1;
        const leftX = bx + drawW * 0.16;
        const rightX = bx + drawW * 0.84;
        const topY = by + drawH * 0.32;
        const botY = by + drawH * 0.88;
        ctx.beginPath();
        ctx.moveTo(leftX + 4, topY);
        ctx.lineTo(bx - 3, botY);
        ctx.moveTo(rightX - 4, topY);
        ctx.lineTo(bx + drawW + 3, botY);
        ctx.moveTo(b.x - drawW * 0.14, by + drawH * 0.2);
        ctx.lineTo(bx + 2, botY - 4);
        ctx.moveTo(b.x + drawW * 0.14, by + drawH * 0.2);
        ctx.lineTo(bx + drawW - 2, botY - 4);
        ctx.stroke();
        ctx.restore();
      }

      if (b.shieldFlashTimer > 0) {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(b.x, b.y, drawW * 0.52, 0, Math.PI * 2);
        ctx.stroke();
      } else if (b.hitFlashTimer > 0) {
        ctx.fillStyle = 'rgba(255,255,255,0.4)';
        ctx.fillRect(bx, by, drawW, drawH);
      }

      if (this.alwaysShowHealthBars || def.isHq || isSelectedB || b.hp < b.maxHp || b.shield < b.maxShield || !b.isComplete || (def.isHeatLamp && (b.heatCooldown > 0 || b.heatPool < 200))) {
        this.drawEntityBars(
          ctx,
          b.x,
          by - 5,
          drawW * 0.9,
          b.hp,
          b.maxHp,
          b.shield,
          b.maxShield,
          false,
          b.owner === this.mySlot
        );
        if (def.isHeatLamp && b.isComplete && (isSelectedB || b.heatCooldown > 0 || b.heatPool < 200)) {
          const bw = drawW * 0.9;
          const bxBar = Math.round(b.x - bw / 2);
          const byBar = by - 9;
          const ratio = Math.max(0, Math.min(1, b.heatPool / 200));
          ctx.fillStyle = '#141a14';
          ctx.fillRect(bxBar - 1, byBar - 1, bw + 2, 4);
          ctx.fillStyle = b.heatCooldown > 0 ? '#94a3b8' : '#facc15';
          ctx.fillRect(bxBar, byBar, bw * ratio, 2);
        }
        if (def.isHq && b.isComplete) {
          const workerCount = this.isOnline ? (b.workerCount ?? 0) : this.sim.getHqWorkerCount(b.id);
          const isFull = workerCount >= HQ_MAX_WORKERS;
          const label = `${workerCount}/${HQ_MAX_WORKERS}`;
          const barTop = b.maxShield > 0 ? by - 10 : by - 6;
          ctx.save();
          ctx.font = 'bold 10px monospace';
          const tw = Math.ceil(ctx.measureText(label).width);
          const boxW = tw + 8;
          const boxH = 13;
          const boxX = Math.round(b.x - boxW * 0.5);
          const boxY = Math.round(barTop - boxH - 2);
          ctx.fillStyle = 'rgba(14, 18, 14, 0.86)';
          ctx.fillRect(boxX, boxY, boxW, boxH);
          ctx.strokeStyle = isFull ? 'rgba(251, 191, 36, 0.92)' : 'rgba(134, 239, 172, 0.6)';
          ctx.lineWidth = 1;
          ctx.strokeRect(boxX + 0.5, boxY + 0.5, boxW - 1, boxH - 1);
          ctx.fillStyle = isFull ? '#fde047' : workerCount > 0 ? '#dcfce7' : '#cbd5e1';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, b.x, boxY + boxH * 0.5 + 0.5);
          ctx.restore();
        }
      }
    };

    for (const b of visibleBuildings) {
      drawRegularBuilding(b);
    }

    // 5.5. Destructible Mossy Ruins (Mossy Ruins stone barriers)
    if (this.map.obstacles && this.map.obstacles.length > 0) {
      const hoveredObs = this.pickObstacleAt(this.mouseWorldX, this.mouseWorldY, 4);
      const hasAttackers = this.getSelectedOwnedUnits().some((u) => UNIT_DEFS[u.defId]?.attackDamage > 0);
      for (const obs of this.map.obstacles) {
        if (obs.hp <= 0) continue;
        if (
          obs.tx + obs.tileWidth < viewLeft - 1 ||
          obs.tx > viewRight + 1 ||
          obs.ty + obs.tileHeight < viewTop - 1 ||
          obs.ty > viewBottom + 1
        ) {
          continue;
        }
        this.renderDestructibleObstacle(ctx, obs, hoveredObs?.id ?? null, hasAttackers);
      }
    }

    const drawSilkTentCanopies = () => {
      for (const b of visibleSilkTents) {
        const prog = b.isComplete ? 1 : Math.max(0.18, b.buildProgress);
        const radius = 50 * prog;
        const apexX = b.x;
        const apexY = b.y - 26 * prog;
        const baseY = b.y + 4;
        const teamColor = PLAYER_COLORS[b.owner]?.hex ?? '#facc15';
        const isSelectedB = this.selectedBuildingIds.includes(b.id);
        const hitFlash = b.hitFlashTimer > 0;
        const shieldFlash = b.shieldFlashTimer > 0;

        ctx.save();
        ctx.globalAlpha = b.isComplete ? 1 : 0.72 + 0.28 * b.buildProgress;

        // Translucent silky canopy dome so ground units walking inside remain visible underneath!
        const domeGrad = ctx.createRadialGradient(apexX, apexY + 6, 4, b.x, b.y - 4, radius + 6);
        if (hitFlash) {
          domeGrad.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
          domeGrad.addColorStop(1, 'rgba(226, 232, 240, 0.60)');
        } else {
          domeGrad.addColorStop(0, 'rgba(255, 255, 255, 0.62)');
          domeGrad.addColorStop(0.55, 'rgba(241, 245, 249, 0.44)');
          domeGrad.addColorStop(1, 'rgba(203, 213, 225, 0.28)');
        }
        ctx.fillStyle = domeGrad;
        ctx.beginPath();
        ctx.ellipse(b.x, b.y - 6 * prog, radius, radius * 0.74, 0, Math.PI, Math.PI * 2);
        ctx.ellipse(b.x, baseY, radius, radius * 0.42, 0, 0, Math.PI);
        ctx.closePath();
        ctx.fill();

        // Woven silk ribs from peak to anchor points
        ctx.strokeStyle = hitFlash ? '#ffffff' : 'rgba(248, 250, 252, 0.76)';
        ctx.lineWidth = 1.3;
        for (let i = 0; i < 6; i++) {
          const ang = (i / 6) * Math.PI * 2 + 0.28;
          const rimX = b.x + Math.cos(ang) * radius;
          const rimY = baseY + Math.sin(ang) * radius * 0.66;
          ctx.beginPath();
          ctx.moveTo(apexX, apexY);
          ctx.quadraticCurveTo((apexX + rimX) * 0.5, (apexY + rimY) * 0.5 - 6, rimX, rimY);
          ctx.stroke();
        }

        // Cross-woven concentric silk rings across canopy
        for (const f of [0.38, 0.68, 0.96]) {
          ctx.strokeStyle = f > 0.9 ? 'rgba(226, 232, 240, 0.84)' : 'rgba(248, 250, 252, 0.48)';
          ctx.lineWidth = f > 0.9 ? 1.7 : 0.95;
          ctx.beginPath();
          ctx.ellipse(
            b.x,
            apexY + (baseY - apexY) * f,
            radius * (0.28 + 0.72 * f),
            radius * 0.52 * (0.28 + 0.72 * f),
            0,
            0,
            Math.PI * 2
          );
          ctx.stroke();
        }

        // Ranged-intercept shimmer when blocking incoming arrows/quills/venom
        if (shieldFlash) {
          ctx.strokeStyle = 'rgba(125, 211, 252, 0.92)';
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.ellipse(b.x, b.y - 2, radius + 3, radius * 0.82 + 3, 0, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Peak silk tuft + team flag ribbon
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(apexX, apexY, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#57361a';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(apexX, apexY);
        ctx.lineTo(apexX, apexY - 8);
        ctx.stroke();
        ctx.fillStyle = teamColor;
        ctx.beginPath();
        ctx.moveTo(apexX, apexY - 8);
        ctx.lineTo(apexX + 8, apexY - 5);
        ctx.lineTo(apexX, apexY - 2.5);
        ctx.closePath();
        ctx.fill();

        if (!b.isComplete) {
          const bw = 64;
          ctx.fillStyle = '#18181b';
          ctx.fillRect(b.x - bw * 0.5, baseY + radius * 0.55, bw, 4);
          ctx.fillStyle = '#facc15';
          ctx.fillRect(b.x - bw * 0.5 + 1, baseY + radius * 0.55 + 1, (bw - 2) * b.buildProgress, 2);
        } else if (this.alwaysShowHealthBars || isSelectedB || b.hp < b.maxHp) {
          this.drawEntityBars(
            ctx,
            b.x,
            apexY - 14,
            66,
            b.hp,
            b.maxHp,
            b.shield,
            b.maxShield,
            false,
            b.owner === this.mySlot
          );
        }
        ctx.restore();
      }
    };

    // 5.75. Giant Mossy Swamp Tree Roots & Frost Isle Evergreen Tree Stumps (underneath units)
    const swampTree = this.map.props?.find((p) => p.kind === 'swamp_tree') ?? null;
    if (
      swampTree &&
      swampTree.x >= (viewLeft - 4) * TILE_SIZE &&
      swampTree.x <= (viewRight + 4) * TILE_SIZE &&
      swampTree.y >= (viewTop - 4) * TILE_SIZE &&
      swampTree.y <= (viewBottom + 5) * TILE_SIZE
    ) {
      this.renderSwampTreeBase(ctx, swampTree.x, swampTree.y);
    }
    const visibleEvergreens = (this.map.props ?? []).filter(
      (p) =>
        p.kind === 'evergreen_tree' &&
        p.x >= (viewLeft - 3) * TILE_SIZE &&
        p.x <= (viewRight + 3) * TILE_SIZE &&
        p.y >= (viewTop - 3) * TILE_SIZE &&
        p.y <= (viewBottom + 4) * TILE_SIZE
    );
    visibleEvergreens.sort((a, b) => a.y - b.y);
    for (const tree of visibleEvergreens) {
      this.renderEvergreenTreeStump(ctx, tree.x, tree.y, tree.scale);
    }

    // 6. Units
    let drewSilkTentCanopies = false;
    let drewSwampTreeTrunk = !swampTree;
    let drewSwampTreeCanopy = !swampTree;
    let drewEvergreenCanopies = visibleEvergreens.length === 0;
    const sortedUnits = [...this.sim.units].sort((a, b) => {
      const fa = UNIT_DEFS[a.defId].isFlyer || (a.flightTimer ?? 0) > 0 ? 5000 : (a.leapTimer ?? 0) > 0 ? 2500 : 0;
      const fb = UNIT_DEFS[b.defId].isFlyer || (b.flightTimer ?? 0) > 0 ? 5000 : (b.leapTimer ?? 0) > 0 ? 2500 : 0;
      return a.y + fa - (b.y + fb);
    });
    for (const u of sortedUnits) {
      const isFlyerUnit = Boolean(UNIT_DEFS[u.defId].isFlyer || (u.flightTimer ?? 0) > 0);
      if (!drewSwampTreeTrunk && swampTree && (isFlyerUnit || u.y >= swampTree.y)) {
        this.renderSwampTreeTrunk(ctx, swampTree.x, swampTree.y);
        drewSwampTreeTrunk = true;
      }
      if (!drewSilkTentCanopies && isFlyerUnit) {
        if (!drewEvergreenCanopies) {
          for (const tree of visibleEvergreens) {
            this.renderEvergreenTreeCanopy(ctx, tree.x, tree.y, tree.scale, tree.variant);
          }
          drewEvergreenCanopies = true;
        }
        if (!drewSwampTreeCanopy && swampTree) {
          this.renderSwampTreeCanopy(ctx, swampTree.x, swampTree.y);
          drewSwampTreeCanopy = true;
        }
        drawSilkTentCanopies();
        drewSilkTentCanopies = true;
      }
      if (u.transportId != null) continue;
      if (
        u.x < (viewLeft - 2) * TILE_SIZE ||
        u.x > (viewRight + 2) * TILE_SIZE ||
        u.y < (viewTop - 2) * TILE_SIZE ||
        u.y > (viewBottom + 2) * TILE_SIZE
      ) {
        continue;
      }
      if (!this.noFog && !this.sim.areAllies(this.mySlot, u.owner)) {
        if (!this.sim.isPointVisibleToSlot(this.mySlot, u.x, u.y)) continue;
        if (u.isBurrowed || u.cloakTimer > 0) continue;
      }

      const def = UNIT_DEFS[u.defId];
      const isSelected = this.selectedUnitIds.includes(u.id);
      const isFastFlapper = u.defId === 'i_wasp' || u.defId === 'i_dragonfly';
      const isFlyingDraco = (u.flightTimer ?? 0) > 0;
      const isAirborne = Boolean(def.isFlyer) || isFlyingDraco;
      const isLeaping = (u.leapTimer ?? 0) > 0;
      const isSwoop = isLeaping && u.leapKind === 'swoop';
      const isKnockback = isLeaping && u.leapKind === 'knockback';
      const leapDur = Math.max(0.1, u.leapDuration ?? (isSwoop ? 0.28 : isKnockback ? 0.42 : 0.44));
      const leapProgress = isLeaping ? Math.max(0, Math.min(1, 1 - (u.leapTimer ?? 0) / leapDur)) : 0;
      const leapLift = isLeaping
        ? isSwoop
          ? Math.max(0, 1 - leapProgress) * 16
          : isKnockback
          ? Math.sin(leapProgress * Math.PI) * 38
          : Math.sin(leapProgress * Math.PI) * 36
        : 0;
      const groundLift = this.getTempleElevationLift(u.x, u.y);
      const flyLift =
        (def.isFlyer
          ? 8 + Math.sin(u.animTime * (isFastFlapper ? 7.5 : 5)) * 2.3
          : isFlyingDraco
          ? 16 + Math.sin(u.animTime * 4.6 + u.id) * 2.0
          : 0) + leapLift;

      const mTx = Math.floor(u.x / TILE_SIZE);
      const mTy = Math.floor(u.y / TILE_SIZE);
      const isInWater =
        mTx >= 0 &&
        mTy >= 0 &&
        mTx < this.mapTiles &&
        mTy < this.mapTiles &&
        this.map.tiles[mTy * this.mapTiles + mTx] === 3;
      const isSwimmerInWater = Boolean(def.isSwimmer) && isInWater && !isAirborne && !isLeaping && !u.isBurrowed;
      const spd = Math.hypot(u.vx, u.vy);
      const isSubmergedStillAnaconda =
        u.defId === 'r_anaconda' && isSwimmerInWater && u.attackAnimTimer <= 0 && spd <= 6;

      if (isSelected) {
        ctx.strokeStyle = '#4ade80';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.ellipse(u.x, u.y - groundLift + 4, def.size + 4, (def.size + 4) * 0.62, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (!isSubmergedStillAnaconda) {
        const shadowScale = isSwoop
          ? 0.68 + leapProgress * 0.32
          : isLeaping
          ? 1 - Math.sin(leapProgress * Math.PI) * (isKnockback ? 0.36 : 0.32)
          : isFlyingDraco
          ? 0.68
          : 1;
        ctx.fillStyle = isAirborne || isLeaping ? 'rgba(0, 0, 0, 0.24)' : 'rgba(0, 0, 0, 0.28)';
        ctx.beginPath();
        ctx.ellipse(
          u.x,
          u.y - groundLift + (isAirborne ? 10 : 5),
          def.size * 0.85 * shadowScale,
          def.size * 0.42 * shadowScale,
          0,
          0,
          Math.PI * 2
        );
        ctx.fill();
      }

      if (u.isBurrowed) {
        const uy = u.y - groundLift;
        // Textured dirt molehill with dark tunnel opening
        ctx.fillStyle = '#451a03';
        ctx.beginPath();
        ctx.ellipse(u.x, uy + 4, 12, 7, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#78350f';
        ctx.beginPath();
        ctx.ellipse(u.x, uy + 2, 10, 5.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#a16207';
        ctx.fillRect(u.x - 6, uy - 1, 12, 4);
        ctx.fillStyle = '#1c1917';
        ctx.beginPath();
        ctx.ellipse(u.x, uy - 1, 3.5, 2.2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#92400e';
        ctx.fillRect(u.x - 9, uy + 4, 3, 2);
        ctx.fillRect(u.x + 6, uy + 3, 3, 2);
        if ((this.getEffectiveUpgrades(u.owner)['m_periscope'] ?? 0) > 0) {
          // Brass & pink-lens Mole Periscope rotating gently above burrow mound + faint sonar ring
          const lookDir = Math.sin(u.animTime * 2.2 + u.id) >= 0 ? 1 : -1;
          ctx.strokeStyle = '#451a03';
          ctx.lineWidth = 4;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(u.x, uy - 1);
          ctx.lineTo(u.x, uy - 11);
          ctx.lineTo(u.x + lookDir * 5, uy - 11);
          ctx.stroke();
          ctx.strokeStyle = '#d97706';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(u.x, uy - 1);
          ctx.lineTo(u.x, uy - 11);
          ctx.lineTo(u.x + lookDir * 5, uy - 11);
          ctx.stroke();
          ctx.fillStyle = '#38bdf8';
          ctx.beginPath();
          ctx.arc(u.x + lookDir * 5.2, uy - 11, 1.5, 0, Math.PI * 2);
          ctx.fill();
          const sonarP = (u.animTime * 0.7 + u.id * 0.2) % 1;
          ctx.strokeStyle = `rgba(125, 211, 252, ${((1 - sonarP) * 0.48).toFixed(2)})`;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.ellipse(u.x, uy + 1, 10 + sonarP * 14, 6 + sonarP * 8, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else if (isSubmergedStillAnaconda) {
        // Stationary Anaconda lurking in water: only its subtle snout nostrils show above the surface!
        const visAngle = this.unitVisualFacing.get(u.id) ?? u.facing;
        const cos = Math.cos(visAngle);
        const sin = Math.sin(visAngle);
        const perpX = -sin;
        const perpY = cos;
        const nx = u.x + cos * 3.2;
        const ny = u.y + sin * 2.4 + 1.5;

        const ripple = (u.animTime * 0.8 + u.id * 0.3) % 1;
        ctx.save();
        ctx.strokeStyle = `rgba(186, 230, 253, ${(0.24 * (1 - ripple)).toFixed(2)})`;
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.ellipse(nx, ny, 4 + ripple * 5, 2.2 + ripple * 2.8, 0, 0, Math.PI * 2);
        ctx.stroke();

        // Subtle barely-visible olive-brown nostril bumps & two dark nostril openings
        for (const side of [-1, 1] as const) {
          const px = nx + perpX * side * 2.2;
          const py = ny + perpY * side * 1.5;
          ctx.fillStyle = '#4a3e22';
          ctx.beginPath();
          ctx.arc(px, py, 1.55, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#09090b';
          ctx.beginPath();
          ctx.arc(px + cos * 0.3, py + sin * 0.2, 0.8, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
        if (
          isSelected ||
          u.hp < u.maxHp ||
          u.shield < u.maxShield ||
          (this.alwaysShowHealthBars && this.sim.areAllies(this.mySlot, u.owner))
        ) {
          this.drawEntityBars(
            ctx,
            u.x,
            u.y - 14,
            Math.max(22, def.size * 2),
            u.hp,
            u.maxHp,
            u.shield,
            u.maxShield,
            u.poisonTimer > 0,
            false
          );
        }
      } else {
        const isMoving = spd > 6 || isAirborne;
        const animRate = isFastFlapper ? 24 : u.defId === 'r_chameleon' || u.defId === 'm_bat' ? 22 : u.defId === 'r_komodo' || u.defId === 'm_wolf' ? 16 : 12;
        const frame = isFlyingDraco || isSwoop ? ((Math.floor(u.animTime * 8) % 8) + 1) : (isMoving || isSwimmerInWater) ? (Math.floor(u.animTime * (isMoving ? animRate : 6)) % 8) + 1 : 0;

        // Smooth 8-directional body orientation for insects, reptiles, and mammals
        const visAngle = this.unitVisualFacing.get(u.id) ?? u.facing;
        const normAngle = Math.atan2(Math.sin(visAngle), Math.cos(visAngle));
        const flipX = Math.abs(normAngle) > Math.PI * 0.505;
        let dir: SpriteDir = 'E';
        let residualTilt = 0;
        if (u.defId.startsWith('i_') || u.defId.startsWith('r_') || u.defId.startsWith('m_')) {
          const ma = flipX ? Math.atan2(Math.sin(normAngle), -Math.cos(normAngle)) : normAngle;
          let baseMa = 0;
          if (ma < -Math.PI * 0.375) {
            dir = 'N';
            baseMa = -Math.PI * 0.5;
          } else if (ma < -Math.PI * 0.125) {
            dir = 'NE';
            baseMa = -Math.PI * 0.25;
          } else if (ma <= Math.PI * 0.125) {
            dir = 'E';
            baseMa = 0;
          } else if (ma <= Math.PI * 0.375) {
            dir = 'SE';
            baseMa = Math.PI * 0.25;
          } else {
            dir = 'S';
            baseMa = Math.PI * 0.5;
          }
          residualTilt = (ma - baseMa) * 0.35;
        }

        const isAttacking = u.attackAnimTimer > 0;
        const atkDur = Math.max(0.14, u.attackAnimDuration || 0.24);
        const atkProgress = isAttacking ? Math.max(0, Math.min(1, 1 - u.attackAnimTimer / atkDur)) : 0;

        let unitPose = 'idle';
        if (u.defId === 'i_scorpion' && isAttacking) {
          const atkKind = u.lastAttackKind ?? 'rclaw';
          const stage = atkProgress < 0.28 ? 0 : atkProgress < 0.72 ? 1 : 2;
          unitPose = `${atkKind}_${stage}`;
        } else if (u.defId === 'i_mantis' && isAttacking) {
          const atkKind = u.lastAttackKind === 'lclaw' ? 'lslash' : 'rslash';
          const stage = atkProgress < 0.22 ? 0 : atkProgress < 0.65 ? 1 : 2;
          unitPose = `${atkKind}_${stage}`;
        } else if (u.defId === 'i_beetle') {
          if (isAttacking) {
            unitPose = 'dung_0';
          } else if (u.attackTimer > 0) {
            const growTotal = Math.max(0.5, def.attackCooldown - 0.34);
            const growRatio = Math.max(0, Math.min(1, 1 - u.attackTimer / growTotal));
            unitPose =
              growRatio < 0.2
                ? 'dung_1'
                : growRatio < 0.4
                ? 'dung_2'
                : growRatio < 0.6
                ? 'dung_3'
                : growRatio < 0.8
                ? 'dung_4'
                : growRatio < 0.94
                ? 'dung_5'
                : 'idle';
          }
        } else if (u.defId === 'm_worker') {
          if (isAttacking) {
            const stage = atkProgress < 0.28 ? 0 : atkProgress < 0.7 ? 1 : 2;
            unitPose = `bite_${stage}`;
          } else if (u.isWorking) {
            unitPose = Math.sin(u.animTime * 16) > 0 ? 'pinch_0' : 'pinch_1';
          } else if (u.carryingAmount > 0) {
            unitPose = 'pinch_1';
          }
        } else if (u.defId === 'i_worker' || u.defId === 'r_worker') {
          if (u.isWorking) {
            unitPose = Math.sin(u.animTime * 16) > 0 ? 'pinch_0' : 'pinch_1';
          } else if (u.carryingAmount > 0) {
            unitPose = 'pinch_1';
          }
        } else if (u.defId === 'm_beaver') {
          if (isAttacking) {
            const stage = atkProgress < 0.28 ? 0 : atkProgress < 0.7 ? 1 : 2;
            unitPose = `bite_${stage}`;
          } else if (u.isWorking) {
            unitPose = Math.sin(u.animTime * 15) > 0 ? 'pinch_0' : 'pinch_1';
          }
        } else if (u.defId === 'm_wolf' && isAttacking) {
          const stage = atkProgress < 0.24 ? 0 : atkProgress < 0.72 ? 1 : 2;
          unitPose = `bite_${stage}`;
        } else if (u.defId === 'm_monkey' && isAttacking) {
          const stage = atkProgress < 0.26 ? 0 : atkProgress < 0.64 ? 1 : 2;
          unitPose = `throw_${stage}`;
        } else if (u.defId === 'm_mole') {
          if (u.burrowState === 'burrowing') {
            const digStage = Math.floor(u.animTime * 10) % 4;
            unitPose = `dig_${digStage}`;
          } else if (isAttacking) {
            const stage = atkProgress < 0.26 ? 0 : atkProgress < 0.72 ? 1 : 2;
            const clawKind = u.lastAttackKind === 'lclaw' ? 'lclaw' : 'rclaw';
            unitPose = `${clawKind}_${stage}`;
          }
        } else if (u.defId === 'm_skunk') {
          if ((u.sprayAnimTimer ?? 0) > 0) {
            const sp = 1 - Math.max(0, Math.min(1, (u.sprayAnimTimer ?? 0) / 0.55));
            const stage = sp < 0.22 ? 0 : sp < 0.72 ? 1 : 2;
            unitPose = `spray_${stage}`;
          } else if (isAttacking) {
            const stage = atkProgress < 0.28 ? 0 : atkProgress < 0.72 ? 1 : 2;
            const clawKind = u.lastAttackKind === 'lclaw' ? 'lclaw' : 'rclaw';
            unitPose = `${clawKind}_${stage}`;
          }
        } else if (u.defId === 'm_porcupine') {
          const spk = Math.max(0, Math.min(16, u.spikes ?? 16));
          unitPose = isAttacking ? `shoot_${spk}` : `quills_${spk}`;
        } else if (u.defId === 'm_bat') {
          if (isAttacking) {
            const stage = atkProgress < 0.26 ? 0 : atkProgress < 0.72 ? 1 : 2;
            unitPose = `bite_${stage}`;
          } else if ((u.healAnimTimer ?? 0) > 0) {
            unitPose = Math.sin(u.animTime * 18) > 0 ? 'heal_0' : 'heal_1';
          }
        } else if (u.defId === 'm_rhino') {
          if (isAttacking) {
            const stage = atkProgress < 0.22 ? 0 : atkProgress < 0.72 ? 1 : 2;
            unitPose = `gore_${stage}`;
          } else if (u.isCharging && spd > 6) {
            unitPose = 'charge';
          }
        } else if (u.defId === 'm_mammoth' && (u.roarAnimTimer ?? 0) > 0) {
          const rt = u.roarAnimTimer ?? 0;
          unitPose = rt > 0.8 ? 'roar_0' : rt > 0.25 ? 'roar_1' : 'roar_2';
        } else if ((u.defId === 'm_elephant' || u.defId === 'm_mammoth') && isAttacking) {
          const stage = atkProgress < 0.40 ? 0 : atkProgress < 0.70 ? 1 : 2;
          unitPose = `stomp_${stage}`;
        } else if (u.defId === 'r_trex' && isAttacking) {
          if (u.lastAttackKind === 'tail') {
            const tStage =
              atkProgress < 0.18
                ? 0
                : atkProgress < 0.38
                ? 1
                : atkProgress < 0.64
                ? 2
                : atkProgress < 0.84
                ? 3
                : 4;
            unitPose = `tail_${tStage}`;
          } else {
            const bStage =
              atkProgress < 0.32 ? 0 : atkProgress < 0.48 ? 1 : atkProgress < 0.78 ? 2 : 3;
            unitPose = `bite_${bStage}`;
          }
        } else if (u.defId === 'r_draco' && (isFlyingDraco || isSwoop)) {
          unitPose = 'glide';
        } else if (u.defId === 'r_anaconda' && isLeaping) {
          unitPose = leapProgress < 0.16 ? 'leap_0' : leapProgress < 0.80 ? 'leap_1' : 'leap_2';
        } else if (
          (u.defId === 'r_croc' ||
            u.defId === 'r_komodo' ||
            u.defId === 'r_anaconda' ||
            u.defId === 'r_draco' ||
            (u.defId === 'r_tortoise' && (!u.siegeState || u.siegeState === 'none'))) &&
          isAttacking
        ) {
          const stage = atkProgress < 0.28 ? 0 : atkProgress < 0.72 ? 1 : 2;
          unitPose = `bite_${stage}`;
        } else if (u.defId === 'r_cobra' && isAttacking) {
          unitPose = 'spit_1';
        } else if (u.defId === 'r_chameleon' && isAttacking) {
          unitPose = 'tongue_1';
        } else if (u.defId === 'r_tortoise' && u.siegeState && u.siegeState !== 'none') {
          if (u.siegeState === 'sieged') {
            unitPose = 'sieged';
          } else if (u.siegeState === 'entering') {
            const p = 1 - Math.min(1, (u.siegeTimer ?? 0) / 2.5);
            unitPose = p < 0.45 ? 'siege_0' : 'siege_1';
          } else {
            const p = Math.min(1, (u.siegeTimer ?? 0) / 2.5);
            unitPose = p < 0.45 ? 'siege_0' : 'siege_1';
          }
        }
        const isCocoon = u.defId === 'i_caterpillar' && (u.cocoonTimer ?? 0) > 0;
        if (isCocoon) {
          unitPose = 'cocoon';
          dir = 'E';
        } else if (isSwimmerInWater && def.isSwimmer && !(u.defId === 'r_anaconda' && isLeaping)) {
          unitPose = unitPose === 'idle' ? 'swim' : `swim_${unitPose}`;
        }
        const isTortoiseSieged = u.defId === 'r_tortoise' && Boolean(u.siegeState && u.siegeState !== 'none');

        const isMoleDigging = u.defId === 'm_mole' && u.burrowState === 'burrowing';
        const upgMask = this.getUnitUpgMask(u.owner, def);
        const sprite = getUnitSprite(
          u.defId,
          u.owner,
          isCocoon ? Math.floor(u.animTime * 3) : isTortoiseSieged || isMoleDigging ? 0 : frame,
          dir,
          unitPose,
          upgMask
        );
        const scale =
          def.race === 'reptiles'
            ? u.defId === 'r_trex'
              ? 3.90
              : u.defId === 'r_komodo'
              ? 2.28
              : u.defId === 'r_tortoise'
              ? 2.18
              : u.defId === 'r_anaconda'
              ? 2.24
              : u.defId === 'r_devil'
              ? 1.64
              : u.defId === 'r_croc'
              ? 1.82
              : u.defId === 'r_chameleon'
              ? 1.90
              : u.defId === 'r_cobra'
              ? 1.44
              : 1.34
            : def.race === 'mammals'
            ? u.defId === 'm_mammoth'
              ? 4.16
              : u.defId === 'm_elephant'
              ? 2.86
              : u.defId === 'm_rhino'
              ? 2.70
              : u.defId === 'm_porcupine'
              ? 2.14
              : u.defId === 'm_wolf'
              ? 2.02
              : u.defId === 'm_monkey'
              ? 1.92
              : u.defId === 'm_skunk'
              ? 1.82
              : u.defId === 'm_mole'
              ? 1.64
              : u.defId === 'm_bat'
              ? 1.64
              : u.defId === 'm_beaver'
              ? 1.58
              : 1.44
            : u.defId === 'i_queen'
            ? 2.95
            : u.defId === 'i_caterpillar'
            ? 1.72
            : def.size >= 24
            ? 2.44
            : def.size >= 22
            ? 2.02
            : def.size >= 21
            ? 1.94
            : def.size >= 19
            ? 1.76
            : def.size >= 18
            ? 1.64
            : def.size >= 17
            ? 1.54
            : def.size >= 14
            ? 1.34
            : 1.15;
        const dw = Math.round(sprite.w * scale);
        const dh = Math.round(sprite.h * scale);

        // Smooth ease-in-out bell curve for strikes & recoil
        const swing = isAttacking ? Math.pow(Math.sin(atkProgress * Math.PI), 0.78) : 0;
        const strikeSnap = isAttacking
          ? atkProgress < 0.28
            ? -(atkProgress / 0.28) * 0.25
            : Math.sin(((atkProgress - 0.28) / 0.72) * Math.PI)
          : 0;

        // Subtle locomotion bob & stride (Cobra & Anaconda glide smoothly while slithering)
        const isGlider = u.defId === 'r_cobra' || u.defId === 'r_anaconda';
        const gaitPhase = u.animTime * (isAirborne ? 9.5 : 13.5) + u.id * 0.6;
        const walkBob = !isAirborne && !isGlider && !isLeaping && spd > 6 ? Math.abs(Math.sin(gaitPhase)) * 1.1 : 0;
        const walkTilt =
          !isAirborne && !isGlider && !isLeaping && spd > 6
            ? Math.sin(gaitPhase) * 0.012
            : isFlyingDraco
            ? Math.sin(u.animTime * 3.6 + u.id) * 0.045
            : def.isFlyer
            ? Math.sin(gaitPhase * 0.65) * 0.016
            : 0;
        const walkSquashX = !isAirborne && !isLeaping && spd > 6 ? 1 + Math.cos(gaitPhase * 2) * 0.014 : 1;
        const walkSquashY = !isAirborne && !isLeaping && spd > 6 ? 1 - Math.cos(gaitPhase * 2) * 0.014 : 1;

        const isStomper = u.defId === 'm_elephant' || u.defId === 'm_mammoth';
        const isCharger = u.defId === 'm_rhino';
        let lungeDist = 0;
        let stompLift = 0;
        if (isAttacking && !isLeaping) {
          if (isCharger) {
            const chargeMult = u.lastAttackKind === 'charge' ? 1.4 : 1.0;
            lungeDist =
              atkProgress < 0.22
                ? -(atkProgress / 0.22) * 3.5 * chargeMult
                : Math.sin(((atkProgress - 0.22) / 0.78) * Math.PI) * 12.5 * chargeMult;
          } else if (isStomper) {
            stompLift =
              atkProgress < 0.40
                ? Math.sin((atkProgress / 0.40) * Math.PI * 0.5) * 8.0
                : atkProgress < 0.70
                ? Math.cos(((atkProgress - 0.40) / 0.30) * Math.PI * 0.5) * 8.0
                : 0;
            lungeDist = strikeSnap * 4.5;
          } else if (def.isRanged) {
            lungeDist = u.defId === 'r_chameleon' ? 0 : u.defId === 'i_beetle' || u.defId === 'm_monkey' ? strikeSnap * 3.5 : -swing * 3;
          } else if (u.defId === 'm_wolf') {
            lungeDist =
              atkProgress < 0.24
                ? -(atkProgress / 0.24) * 3.8
                : Math.sin(((atkProgress - 0.24) / 0.76) * Math.PI) * 12.0;
          } else if (u.defId === 'm_bat') {
            lungeDist = strikeSnap * 9.5;
          } else if (u.defId === 'm_mole') {
            lungeDist = strikeSnap * 8.5;
          } else if (u.defId === 'i_scorpion') {
            lungeDist = u.lastAttackKind === 'tail' ? strikeSnap * 6.5 : strikeSnap * 4.5;
          } else if (u.defId === 'r_trex') {
            if (u.lastAttackKind === 'tail') {
              lungeDist = 0;
            } else {
              lungeDist =
                atkProgress < 0.30
                  ? -Math.sin((atkProgress / 0.30) * Math.PI * 0.5) * 3.5
                  : atkProgress < 0.54
                  ? -3.5 + ((atkProgress - 0.30) / 0.24) * 14.0
                  : 10.5 * Math.max(0, 1 - (atkProgress - 0.54) / 0.46);
            }
          } else {
            lungeDist = strikeSnap * 7.5;
          }
        } else if ((u.defId === 'i_worker' || u.defId === 'r_worker' || u.defId === 'm_worker' || u.defId === 'm_beaver') && u.isWorking) {
          lungeDist = Math.sin(u.animTime * 16) * 2.0;
        }
        const isMoleBurrowing = u.defId === 'm_mole' && u.burrowState === 'burrowing';
        const moleDigPct = isMoleBurrowing ? Math.max(0, Math.min(1, (3 - (u.burrowTimer ?? 0)) / 3)) : 0;
        const drawX = Math.round(u.x + Math.cos(u.facing) * lungeDist);
        const drawY = Math.round(u.y - groundLift - flyLift - walkBob - stompLift + Math.sin(u.facing) * lungeDist + moleDigPct * 5);

        if (isMoleBurrowing) {
          ctx.fillStyle = '#451a03';
          ctx.beginPath();
          ctx.ellipse(u.x, u.y - groundLift + 4, 8 + moleDigPct * 4, 4.5 + moleDigPct * 2.5, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#78350f';
          ctx.beginPath();
          ctx.ellipse(u.x, u.y - groundLift + 3, 6 + moleDigPct * 3.5, 3 + moleDigPct * 2, 0, 0, Math.PI * 2);
          ctx.fill();
        }

        // Swimmer water splashing rings (Beaver, Alligator, Komodo Dragon, Anaconda, War Elephant)
        if (isSwimmerInWater) {
          const rScale = Math.max(1, def.size / 11);
          const wakeP = (u.animTime * 2.1) % 1;
          ctx.save();
          ctx.strokeStyle = `rgba(224, 242, 254, ${(0.76 * (1 - wakeP)).toFixed(2)})`;
          ctx.lineWidth = Math.min(2.6, 1.45 * Math.sqrt(rScale));
          ctx.beginPath();
          ctx.ellipse(
            u.x,
            u.y + 4,
            (9.5 + wakeP * 11.5) * rScale,
            (4.8 + wakeP * 5.8) * rScale,
            0,
            0,
            Math.PI * 2
          );
          ctx.stroke();
          if (spd > 6) {
            const splashP = (u.animTime * 2.1 + 0.5) % 1;
            ctx.strokeStyle = `rgba(186, 230, 253, ${(0.62 * (1 - splashP)).toFixed(2)})`;
            ctx.lineWidth = Math.min(2.2, 1.2 * Math.sqrt(rScale));
            ctx.beginPath();
            ctx.ellipse(
              u.x,
              u.y + 4,
              (8 + splashP * 13) * rScale,
              (4 + splashP * 6.5) * rScale,
              0,
              0,
              Math.PI * 2
            );
            ctx.stroke();
          }
          ctx.restore();
        }

        // Charging War Rhino hoof dust puffs & speed streaks while actively charging!
        if (u.defId === 'm_rhino' && u.isCharging && spd > 10 && !isAttacking) {
          ctx.save();
          for (let d = 0; d < 2; d++) {
            const pOff = ((u.animTime * 4.2 + d * 0.5) % 1);
            ctx.fillStyle = `rgba(214, 211, 209, ${(0.62 * (1 - pOff)).toFixed(2)})`;
            ctx.beginPath();
            ctx.arc(
              u.x - Math.cos(visAngle) * (10 + pOff * 16) + (d === 0 ? -4 : 4),
              u.y + 5 - pOff * 6,
              2.4 + pOff * 3.4,
              0,
              Math.PI * 2
            );
            ctx.fill();
          }
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.62)';
          ctx.lineWidth = 1.8;
          ctx.lineCap = 'round';
          const perp = visAngle + Math.PI * 0.5;
          for (const s of [-1, 1]) {
            const sx = drawX + Math.cos(perp) * s * 11;
            const sy = drawY + Math.sin(perp) * s * 8;
            ctx.beginPath();
            ctx.moveTo(sx - Math.cos(visAngle) * 6, sy - Math.sin(visAngle) * 6);
            ctx.lineTo(sx - Math.cos(visAngle) * 24, sy - Math.sin(visAngle) * 24);
            ctx.stroke();
          }
          ctx.restore();
        }

        if (isLeaping) {
          ctx.save();
          ctx.strokeStyle = isKnockback
            ? 'rgba(226, 232, 240, 0.52)'
            : isSwoop
            ? 'rgba(251, 191, 36, 0.65)'
            : 'rgba(163, 230, 53, 0.55)';
          ctx.lineWidth = isKnockback ? 2.2 : isSwoop ? 2.5 : 4;
          ctx.lineCap = 'round';
          for (let s = -1; s <= 1; s++) {
            const perp = u.facing + Math.PI * 0.5;
            const bx = drawX + Math.cos(perp) * s * (isSwoop || isKnockback ? 9 : 7);
            const by = drawY + Math.sin(perp) * s * (isSwoop || isKnockback ? 6 : 5);
            ctx.beginPath();
            ctx.moveTo(bx - Math.cos(u.facing) * 6, by - Math.sin(u.facing) * 6 + 2);
            ctx.lineTo(
              bx - Math.cos(u.facing) * (isSwoop || isKnockback ? 22 : 28),
              by - Math.sin(u.facing) * (isSwoop || isKnockback ? 20 : 24) - (isSwoop ? 10 : -10)
            );
            ctx.stroke();
          }
          ctx.restore();
        }

        ctx.save();
        if (u.cloakTimer > 0) ctx.globalAlpha = 0.45;
        ctx.translate(drawX, drawY);
        if (!isCocoon) {
          if (flipX) {
            ctx.scale(-1, 1);
          }
          if (residualTilt !== 0) {
            ctx.rotate(residualTilt);
          }
        }
        if (walkTilt !== 0 || walkSquashX !== 1) {
          ctx.rotate(walkTilt);
          ctx.scale(walkSquashX, walkSquashY);
        }
        if (isLeaping) {
          if (isKnockback) {
            ctx.rotate(Math.sin(leapProgress * Math.PI * 2) * 0.34);
          } else {
            const pitch = isSwoop
              ? 0.24 * (1 - leapProgress) + 0.08
              : leapProgress < 0.5
              ? -0.26 * (1 - leapProgress * 2)
              : 0.24 * ((leapProgress - 0.5) * 2);
            ctx.rotate(pitch);
            ctx.scale(1.12, 0.92);
          }
        } else if (u.defId === 'm_mammoth' && (u.roarAnimTimer ?? 0) > 0) {
          const rProg = 1 - Math.max(0, Math.min(1, (u.roarAnimTimer ?? 0) / 1.05));
          const rearEnv =
            rProg < 0.24
              ? Math.sin((rProg / 0.24) * Math.PI * 0.5) * 0.42
              : rProg < 0.74
              ? 0.42 + 0.58 * Math.sin(((rProg - 0.24) / 0.5) * Math.PI)
              : 0.42 * (1 - (rProg - 0.74) / 0.26);
          ctx.rotate(-0.18 * rearEnv);
          ctx.scale(1 + 0.08 * rearEnv, 1 + 0.12 * rearEnv);
        } else if (u.defId === 'r_devil' && (u.attackWindupTimer ?? 0) > 0) {
          // Horned Lizard holds still while blood pressure builds up behind its eyes
          const wDur = UNIT_DEFS[u.defId]?.windupTime ?? 0.65;
          const wp = Math.max(0, Math.min(1, 1 - (u.attackWindupTimer ?? 0) / wDur));
          if (wp > 0.65) {
            const tremor = Math.sin(u.animTime * 42) * ((wp - 0.65) * 1.6);
            ctx.translate(tremor, 0);
          }
        } else if (isAttacking) {
          if (isStomper) {
            const rearTilt =
              atkProgress < 0.40
                ? -0.24 * Math.sin((atkProgress / 0.40) * Math.PI * 0.5)
                : 0.14 * Math.sin(((atkProgress - 0.40) / 0.60) * Math.PI);
            ctx.rotate(rearTilt);
          } else if (isCharger) {
            // Dip low on windup (+0.14), then violently uppercut nose/horn UPWARD (-0.28 / -0.36 on charge)!
            const isChargeHit = u.lastAttackKind === 'charge';
            const goreTilt =
              atkProgress < 0.22
                ? 0.14 * (atkProgress / 0.22)
                : Math.sin(((atkProgress - 0.22) / 0.78) * Math.PI) * (isChargeHit ? -0.34 : -0.24);
            ctx.rotate(goreTilt);
            ctx.scale(1 + swing * (isChargeHit ? 0.18 : 0.12), 1 - swing * 0.06);
          } else if (u.defId === 'i_beetle' || u.defId === 'm_monkey') {
            const throwTilt =
              atkProgress < 0.34
                ? -Math.sin((atkProgress / 0.34) * Math.PI * 0.5) * 0.28
                : 0.22 * Math.sin(((1 - atkProgress) / 0.66) * Math.PI * 0.5);
            ctx.rotate(throwTilt);
            ctx.scale(1 + swing * 0.08, 1 - swing * 0.05);
          } else if (u.defId === 'm_mole' || u.defId === 'm_skunk') {
            const slashDir = (u.lastAttackKind === 'lclaw' ? -1 : 1) * (flipX ? -1 : 1);
            const clawTilt =
              atkProgress < 0.24
                ? -slashDir * 0.14 * (atkProgress / 0.24)
                : slashDir * Math.sin(((atkProgress - 0.24) / 0.76) * Math.PI) * 0.20;
            ctx.rotate(clawTilt);
            ctx.scale(1 + swing * 0.1, 1 - swing * 0.05);
          } else if (u.defId === 'm_porcupine') {
            ctx.rotate(-swing * 0.1);
            ctx.scale(1 + swing * 0.08, 1 - swing * 0.04);
          } else if (u.defId === 'm_wolf') {
            const wolfTilt =
              atkProgress < 0.24
                ? -0.18 * (atkProgress / 0.24)
                : Math.sin(((atkProgress - 0.24) / 0.76) * Math.PI) * 0.26;
            ctx.rotate(wolfTilt);
            ctx.scale(1 + swing * 0.16, 1 - swing * 0.07);
          } else if (u.defId === 'm_bat') {
            ctx.rotate(strikeSnap * 0.24);
            ctx.scale(1 + swing * 0.14, 1 - swing * 0.06);
          } else if (u.defId === 'r_cobra' || u.defId === 'i_queen') {
            const launchTilt = atkProgress < 0.25 ? -0.18 * (atkProgress / 0.25) : -0.14 * (1 - atkProgress);
            ctx.rotate(launchTilt);
            ctx.scale(1 + swing * 0.1, 1 - swing * 0.05);
          } else if (def.isRanged) {
            ctx.rotate(u.defId === 'r_chameleon' ? 0 : -swing * 0.14);
          } else if (u.defId === 'i_mantis') {
            const slashDir = (u.lastAttackKind === 'lclaw' ? -1 : 1) * (flipX ? -1 : 1);
            const twist =
              atkProgress < 0.22
                ? -slashDir * 0.22 * (atkProgress / 0.22)
                : atkProgress < 0.65
                ? slashDir * (-0.22 + ((atkProgress - 0.22) / 0.43) * 0.5)
                : slashDir * 0.28 * Math.max(0, 1 - (atkProgress - 0.65) / 0.35);
            ctx.rotate(twist);
            ctx.scale(1 + swing * 0.12, 1 - swing * 0.05);
          } else if (u.defId === 'i_scorpion') {
            if (u.lastAttackKind === 'tail') {
              ctx.rotate(strikeSnap * 0.08);
              ctx.scale(1 + swing * 0.05, 1 - swing * 0.03);
            } else {
              const clawTilt = u.lastAttackKind === 'rclaw' ? strikeSnap * 0.06 : -strikeSnap * 0.06;
              ctx.rotate(clawTilt);
              ctx.scale(1 + swing * 0.04, 1 - swing * 0.02);
            }
          } else if (u.defId === 'r_trex' && u.lastAttackKind === 'tail') {
            // Head and body stay planted in the same space while only the tail whips around!
            ctx.scale(1.02, 0.99);
          } else if (u.defId === 'r_trex') {
            const rexTilt =
              atkProgress < 0.30
                ? -0.07 * Math.sin((atkProgress / 0.30) * Math.PI * 0.5)
                : atkProgress < 0.54
                ? -0.07 + ((atkProgress - 0.30) / 0.24) * 0.17
                : 0.10 * Math.max(0, 1 - (atkProgress - 0.54) / 0.46);
            ctx.rotate(rexTilt);
            ctx.scale(1 + swing * 0.06, 1 - swing * 0.03);
          } else {
            ctx.rotate(strikeSnap * 0.2);
            ctx.scale(1 + swing * 0.12, 1 - swing * 0.05);
          }
        }
        ctx.drawImage(sprite.canvas, -dw / 2, -dh / 2, dw, dh);
        if (u.nectarBuffed) {
          const goldenOverlay = this.getGoldenTintOverlay(
            sprite.canvas,
            `${u.defId}:${u.owner}:${dir}:${unitPose}:${frame}:${upgMask}`
          );
          ctx.drawImage(goldenOverlay, -dw / 2, -dh / 2, dw, dh);
        }
        // Render boarded units standing smaller on top of the War Elephant's wooden platform
        if (u.defId === 'm_elephant' && u.cargoUnitIds.length > 0) {
          const riders = u.cargoUnitIds
            .map((cid) => this.sim.units.find((x) => x.id === cid && x.hp > 0))
            .filter((x): x is Unit => Boolean(x));
          if (riders.length > 0) {
            const dirAng =
              dir === 'E'
                ? 0
                : dir === 'N'
                ? -Math.PI / 2
                : dir === 'S'
                ? Math.PI / 2
                : dir === 'NE'
                ? -Math.PI * 0.25
                : Math.PI * 0.25;
            const dCos = Math.cos(dirAng);
            const dSin = Math.sin(dirAng);
            const k = scale * 0.5;
            const cxOff = dir === 'E' ? 4 : 0;
            const cyOff = dir === 'S' ? 11 : dir === 'N' ? 14 : 12;
            const isEleSwim = unitPose === 'swim' || unitPose.startsWith('swim_');
            const stompP = !isEleSwim && unitPose === 'stomp_0' ? 6.4 : !isEleSwim && unitPose === 'stomp_1' ? 0.6 : 0;
            const swimU = isEleSwim ? -5.6 : 0;
            const platU = 20.8 + swimU + stompP * 0.45;
            const totalR = riders.length;
            const slots5: Array<[number, number]> = [
              [-1.4, 0],
              [2.6, -2.8],
              [2.6, 2.8],
              [-5.6, -2.8],
              [-5.6, 2.8],
            ];
            const slots8: Array<[number, number]> = [
              [3.2, -3.4],
              [3.2, 0],
              [3.2, 3.4],
              [-1.4, -3.8],
              [-1.4, 3.8],
              [-5.8, -3.4],
              [-5.8, 0],
              [-5.8, 3.4],
            ];
            const positioned = riders.map((cu, idx) => {
              let f = 0;
              let s = 0;
              if (totalR <= 5) {
                [f, s] = slots5[idx];
              } else if (totalR <= 8) {
                [f, s] = slots8[idx];
              } else {
                const row = Math.floor(idx / 5);
                const col = idx % 5;
                f = -6.8 + row * 5.3 + (col % 2 === 0 ? 0.4 : -0.4);
                s = -4.6 + col * 2.3;
              }
              const gxPos = dCos * f - dSin * s;
              const gyPos = dSin * f + dCos * s;
              return {
                cu,
                lx: (cxOff + gxPos) * k,
                ly: (cyOff + gyPos * 0.90 - platU * 0.68) * k,
                depth: gyPos * 0.90,
              };
            });
            positioned.sort((a, b) => a.depth - b.depth);
            for (const item of positioned) {
              const { cu, lx, ly } = item;
              const cdef = UNIT_DEFS[cu.defId];
              const cUpgMask = this.getUnitUpgMask(cu.owner, cdef);
              const cNormAngle = Math.atan2(Math.sin(cu.facing), Math.cos(cu.facing));
              const cFlipX = Math.abs(cNormAngle) > Math.PI * 0.505;
              let cDir: SpriteDir = dir;
              if (cu.defId.startsWith('i_') || cu.defId.startsWith('r_') || cu.defId.startsWith('m_')) {
                const cMa = cFlipX ? Math.atan2(Math.sin(cNormAngle), -Math.cos(cNormAngle)) : cNormAngle;
                cDir =
                  cMa < -Math.PI * 0.375
                    ? 'N'
                    : cMa < -Math.PI * 0.125
                    ? 'NE'
                    : cMa <= Math.PI * 0.125
                    ? 'E'
                    : cMa <= Math.PI * 0.375
                    ? 'SE'
                    : 'S';
              }
              const cIsAttacking = cu.attackAnimTimer > 0;
              const cAtkDur = Math.max(0.14, cu.attackAnimDuration || 0.24);
              const cAtkProg = cIsAttacking ? Math.max(0, Math.min(1, 1 - cu.attackAnimTimer / cAtkDur)) : 0;
              let cPose = 'idle';
              if (cu.defId === 'm_monkey' && cIsAttacking) {
                cPose = `throw_${cAtkProg < 0.26 ? 0 : cAtkProg < 0.64 ? 1 : 2}`;
              } else if (cu.defId === 'm_porcupine') {
                const spk = Math.max(0, Math.min(16, cu.spikes ?? 16));
                cPose = cIsAttacking ? `shoot_${spk}` : `quills_${spk}`;
              } else if (cu.defId === 'r_cobra' && cIsAttacking) {
                cPose = 'spit_1';
              }
              const cSprite = getUnitSprite(cu.defId, cu.owner, 0, cDir, cPose, cUpgMask);
              const cNormalScale =
                cdef.race === 'reptiles'
                  ? cu.defId === 'r_komodo'
                    ? 2.28
                    : cu.defId === 'r_tortoise'
                    ? 2.18
                    : cu.defId === 'r_anaconda'
                    ? 2.24
                    : cu.defId === 'r_devil'
                    ? 1.64
                    : cu.defId === 'r_croc'
                    ? 1.82
                    : cu.defId === 'r_chameleon'
                    ? 1.9
                    : cu.defId === 'r_cobra'
                    ? 1.44
                    : 1.34
                  : cdef.race === 'mammals'
                  ? cu.defId === 'm_porcupine'
                    ? 2.14
                    : cu.defId === 'm_wolf'
                    ? 2.02
                    : cu.defId === 'm_monkey'
                    ? 1.92
                    : cu.defId === 'm_skunk'
                    ? 1.82
                    : cu.defId === 'm_mole'
                    ? 1.64
                    : cu.defId === 'm_beaver'
                    ? 1.58
                    : 1.44
                  : cdef.size >= 22
                  ? 2.02
                  : cdef.size >= 19
                  ? 1.76
                  : cdef.size >= 17
                  ? 1.54
                  : cdef.size >= 14
                  ? 1.34
                  : 1.15;
              const cScale =
                totalR > 5
                  ? Math.max(0.46, Math.min(0.74, cNormalScale * 0.35))
                  : Math.max(0.56, Math.min(0.92, cNormalScale * 0.43));
              const cw = Math.round(cSprite.w * cScale);
              const ch = Math.round(cSprite.h * cScale);
              ctx.save();
              ctx.translate(Math.round(lx), Math.round(ly));
              if (flipX !== cFlipX) {
                ctx.scale(-1, 1);
              }
              ctx.drawImage(cSprite.canvas, Math.round(-cw * 0.5), Math.round(-ch * 0.56), cw, ch);
              ctx.restore();
              if (isVeteranUnit(cu.defId, cu.kills)) {
                this.drawVeteranCrown(ctx, lx, ly - ch * 0.34, Math.max(0.55, cScale * 0.52), 1);
              }
            }
          }
        }
        ctx.restore();

        if (!isCocoon && !u.isBurrowed && isVeteranUnit(u.defId, u.kills)) {
          const { hx, hy, crownScale } = this.getUnitCrownAnchor(u, def.size, drawX, drawY, dw, dh, visAngle);
          this.drawVeteranCrown(ctx, hx, hy, crownScale, u.cloakTimer > 0 ? 0.45 : 1);
        }

        // Charging War Rhino horn gleam while actively charging!
        if (u.defId === 'm_rhino' && u.isCharging && !isAttacking) {
          const hx = drawX + Math.cos(visAngle) * 24;
          const hy = drawY + Math.sin(visAngle) * 16 - 3;
          ctx.fillStyle = `rgba(254, 240, 138, ${(0.65 + 0.35 * Math.sin(u.animTime * 10)).toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(hx, hy, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }

        // Vampire Bat: crimson RED healing beam & pulse rings to 1 healed ally at a time!
        if (u.defId === 'm_bat' && (u.healAnimTimer ?? 0) > 0 && u.healTargets?.length) {
          const hp = Math.max(0, Math.min(1, (u.healAnimTimer ?? 0) / 0.45));
          ctx.save();
          ctx.lineCap = 'round';
          for (const tgt of u.healTargets.slice(0, 1)) {
            const grad = ctx.createLinearGradient(drawX, drawY, tgt.x, tgt.y - 4);
            grad.addColorStop(0, `rgba(220, 38, 38, ${(0.92 * hp).toFixed(2)})`);
            grad.addColorStop(1, `rgba(254, 202, 202, ${(0.95 * hp).toFixed(2)})`);
            ctx.strokeStyle = grad;
            ctx.lineWidth = 2.9;
            ctx.beginPath();
            ctx.moveTo(drawX, drawY - 1);
            ctx.lineTo(tgt.x, tgt.y - 5);
            ctx.stroke();

            // Traveling crimson blood-infusion pulse ring along beam
            const waveFrac = (1 - hp) % 1;
            const wx = drawX + (tgt.x - drawX) * waveFrac;
            const wy = drawY - 1 + (tgt.y - 5 - (drawY - 1)) * waveFrac;
            ctx.strokeStyle = `rgba(248, 113, 113, ${(0.98 * hp).toFixed(2)})`;
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.arc(wx, wy, 4.8, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.restore();
        }

        // Horned Lizard build-up: eyes gradually turn deeper, brighter red until it shoots
        if (u.defId === 'r_devil' && (u.attackWindupTimer ?? 0) > 0) {
          const wDur = UNIT_DEFS[u.defId]?.windupTime ?? 0.65;
          const wp = Math.max(0, Math.min(1, 1 - (u.attackWindupTimer ?? 0) / wDur));
          const fwdX = Math.cos(visAngle);
          const fwdY = Math.sin(visAngle);
          const perpX = -fwdY;
          const perpY = fwdX;
          const upgEyes = (this.getEffectiveUpgrades(u.owner)['r_barbs'] ?? 0) > 0;
          const red = Math.round(135 + wp * 120);
          const green = Math.round(upgEyes ? 16 + wp * 52 : 12 + wp * 18);
          const blue = Math.round(upgEyes ? 22 + wp * 78 : 16 + wp * 12);
          ctx.save();
          for (const side of [-1, 1]) {
            const ex = drawX + fwdX * 8.4 + perpX * side * 3.4;
            const ey = drawY + fwdY * 8.4 + perpY * side * 3.4 - 4.2;
            const eyeR = 1.9 + wp * 1.1;
            const g = ctx.createRadialGradient(ex, ey, 0.3, ex, ey, eyeR + 1.4);
            g.addColorStop(0, `rgba(${Math.min(255, red + 25)}, ${Math.min(255, green + 30)}, ${Math.min(255, blue + 25)}, ${(0.35 + wp * 0.65).toFixed(2)})`);
            g.addColorStop(0.55, `rgba(${red}, ${green}, ${blue}, ${(0.28 + wp * 0.68).toFixed(2)})`);
            g.addColorStop(1, `rgba(110, 8, 8, 0)`);
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(ex, ey, eyeR + 1.4, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = `rgba(${red}, ${green}, ${blue}, ${(0.4 + wp * 0.6).toFixed(2)})`;
            ctx.beginPath();
            ctx.arc(ex, ey, eyeR * 0.78, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }

        // Colossal Mammoth Pack Roar multi-wave trumpet bellows & golden war-surge shockwaves
        if (u.defId === 'm_mammoth' && (u.roarAnimTimer ?? 0) > 0) {
          const rp = 1 - Math.max(0, Math.min(1, (u.roarAnimTimer ?? 0) / 1.05));
          const fadeR = Math.max(0, 1 - rp);
          const hornX = drawX + Math.cos(visAngle) * 20;
          const hornY = drawY - 17;
          ctx.save();
          // Ground war-stomp seismic ring
          ctx.strokeStyle = `rgba(245, 158, 11, ${(0.55 * fadeR).toFixed(2)})`;
          ctx.lineWidth = 4.2 * fadeR + 1;
          ctx.beginPath();
          ctx.ellipse(drawX, drawY + 6, 30 + rp * 120, (30 + rp * 120) * 0.62, 0, 0, Math.PI * 2);
          ctx.stroke();

          // Three staggered supersonic trumpet rings
          for (let w = 0; w < 3; w++) {
            const wp = Math.max(0, rp - w * 0.14);
            if (wp <= 0) continue;
            const wf = Math.max(0, 1 - wp / (1 - w * 0.14));
            ctx.strokeStyle =
              w === 0
                ? `rgba(254, 240, 138, ${(0.95 * wf).toFixed(2)})`
                : w === 1
                ? `rgba(251, 191, 36, ${(0.88 * wf).toFixed(2)})`
                : `rgba(249, 115, 22, ${(0.76 * wf).toFixed(2)})`;
            ctx.lineWidth = (3.8 - w * 0.8) * wf + 0.8;
            ctx.beginPath();
            ctx.arc(hornX, hornY, 10 + wp * (86 - w * 14), 0, Math.PI * 2);
            ctx.stroke();
          }

          // Radiant sonic flare around lifted trunk & 8 outward energy streaks
          const flareGrad = ctx.createRadialGradient(hornX, hornY, 1, hornX, hornY, 18 + rp * 22);
          flareGrad.addColorStop(0, `rgba(254, 249, 195, ${(0.82 * fadeR).toFixed(2)})`);
          flareGrad.addColorStop(0.55, `rgba(251, 191, 36, ${(0.42 * fadeR).toFixed(2)})`);
          flareGrad.addColorStop(1, 'rgba(251, 191, 36, 0)');
          ctx.fillStyle = flareGrad;
          ctx.beginPath();
          ctx.arc(hornX, hornY, 18 + rp * 22, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = `rgba(254, 240, 138, ${(0.9 * fadeR).toFixed(2)})`;
          ctx.lineWidth = 2;
          for (let k = 0; k < 8; k++) {
            const ka = visAngle + (k / 8) * Math.PI * 2;
            const r1 = 14 + rp * 44;
            const r2 = r1 + 10 + fadeR * 8;
            ctx.beginPath();
            ctx.moveTo(hornX + Math.cos(ka) * r1, hornY + Math.sin(ka) * r1 * 0.72);
            ctx.lineTo(hornX + Math.cos(ka) * r2, hornY + Math.sin(ka) * r2 * 0.72);
            ctx.stroke();
          }
          ctx.restore();
        } else if (u.defId === 'm_skunk' && (u.sprayAnimTimer ?? 0) > 0) {
          const sp = 1 - Math.max(0, Math.min(1, (u.sprayAnimTimer ?? 0) / 0.55));
          const fadeS = Math.max(0, 1 - sp);
          const rearAng = u.facing + Math.PI;
          const tailX = drawX + Math.cos(rearAng) * 11;
          const tailY = drawY + Math.sin(rearAng) * 8 - 3;
          ctx.save();
          ctx.fillStyle = `rgba(163, 230, 53, ${(0.34 * fadeS).toFixed(2)})`;
          ctx.beginPath();
          ctx.moveTo(tailX, tailY);
          ctx.arc(tailX, tailY, 16 + sp * 28, rearAng - 0.55, rearAng + 0.55);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }

        if (u.cloakTimer > 0) {
          ctx.save();
          ctx.strokeStyle = 'rgba(74, 222, 128, 0.75)';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.arc(drawX, drawY, def.size + 4, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        if (isAttacking) {
          this.drawAttackEffect(ctx, u, def, drawX, drawY, atkProgress, swing);
        }

        if (u.isWorking) {
          if (u.defId === 'i_worker' || u.defId === 'r_worker' || u.defId === 'm_worker' || u.defId === 'm_beaver') {
            // Subtle chomp / gnaw / pincer snip glint lines right at snout / mandible tips
            if (Math.sin(u.animTime * 16) <= 0) {
              const reach = u.defId === 'r_worker' ? 16 : u.defId === 'm_worker' ? 13.5 : u.defId === 'm_beaver' ? 16.5 : 14;
              const mx = drawX + Math.cos(visAngle) * reach;
              const my = drawY + Math.sin(visAngle) * 10 - 1;
              ctx.strokeStyle = u.order === 'harvest' ? '#fda4af' : '#fef08a';
              ctx.lineWidth = 1.4;
              ctx.beginPath();
              ctx.moveTo(mx - 2, my - 3);
              ctx.lineTo(mx + 2, my);
              ctx.moveTo(mx - 2, my + 3);
              ctx.lineTo(mx + 2, my);
              ctx.stroke();
            }
          } else if (u.defId === 'i_caterpillar') {
            // Delicate silk strand spooling from the Caterpillar's spinneret (never a hammer!)
            const mouthX = drawX + Math.cos(visAngle) * 12;
            const mouthY = drawY + Math.sin(visAngle) * 8 - 1;
            const sway = Math.sin(u.animTime * 12) * 3.5;
            ctx.save();
            ctx.strokeStyle = 'rgba(248, 250, 252, 0.88)';
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.moveTo(mouthX, mouthY);
            ctx.quadraticCurveTo(
              mouthX + Math.cos(visAngle) * 5 + sway * 0.4,
              mouthY + Math.sin(visAngle) * 4 - 3,
              mouthX + Math.cos(visAngle) * 9,
              mouthY + Math.sin(visAngle) * 6 + sway * 0.5
            );
            ctx.stroke();
            ctx.restore();
          } else if (u.order !== 'harvest') {
            const hSwing = Math.sin(u.animTime * 11) * 0.45;
            ctx.save();
            ctx.translate(Math.round(u.x - 4), Math.round(u.y - 12));
            ctx.rotate(hSwing);
            ctx.fillStyle = '#1c1917';
            ctx.fillRect(-2, -8, 4, 11);
            ctx.fillRect(-5, -11, 10, 6);
            ctx.fillStyle = '#92400e';
            ctx.fillRect(-1, -7, 2, 9);
            ctx.fillStyle = '#d6d3d1';
            ctx.fillRect(-4, -10, 8, 4);
            ctx.restore();
          }
        }

        if (u.carryingAmount > 0) {
          const isSnoutCarrier = u.defId === 'i_worker' || u.defId === 'r_worker' || u.defId === 'm_worker';
          const carryReach = u.defId === 'm_worker' ? 11.5 : 13.5;
          const bx = isSnoutCarrier ? drawX + Math.cos(visAngle) * carryReach : u.x;
          const by = isSnoutCarrier ? drawY + Math.sin(visAngle) * 8.5 - 1 : u.y - groundLift - flyLift - 8;
          ctx.fillStyle = '#4c0519';
          ctx.beginPath();
          ctx.arc(bx, by, 3.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#e11d48';
          ctx.beginPath();
          ctx.arc(bx, by, 2.7, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#ffe4e6';
          ctx.beginPath();
          ctx.arc(bx - 1, by - 1, 1, 0, Math.PI * 2);
          ctx.fill();
          if (u.defId === 'i_worker') {
            const px = -Math.sin(visAngle) * 2.8;
            const py = Math.cos(visAngle) * 2.4;
            ctx.strokeStyle = '#fde68a';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(bx + px - Math.cos(visAngle) * 3.5, by + py - Math.sin(visAngle) * 2.5);
            ctx.lineTo(bx + px * 0.7, by + py * 0.7);
            ctx.moveTo(bx - px - Math.cos(visAngle) * 3.5, by - py - Math.sin(visAngle) * 2.5);
            ctx.lineTo(bx - px * 0.7, by - py * 0.7);
            ctx.stroke();
          }
        }

        if (u.roarBuffTimer > 0) {
          const pulse = 0.65 + 0.35 * Math.sin(u.animTime * 9);
          ctx.save();
          ctx.strokeStyle = `rgba(251, 191, 36, ${(0.82 * pulse).toFixed(2)})`;
          ctx.lineWidth = 1.9;
          ctx.beginPath();
          ctx.arc(u.x, u.y - groundLift - flyLift, def.size + 3, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = `rgba(254, 240, 138, ${(0.55 * pulse).toFixed(2)})`;
          ctx.lineWidth = 1.2;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.arc(u.x, u.y - groundLift - flyLift, def.size + 6, u.animTime * 2, u.animTime * 2 + Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }

        const inEnemyWeb =
          !u.isBurrowed &&
          this.sim.groundEffects.some(
            (ge) =>
              ge.kind === 'web' &&
              ge.owner !== u.owner &&
              Math.hypot(u.x - ge.x, u.y - ge.y) <= ge.radius + def.size
          );
        if (u.slowTimer > 0 || inEnemyWeb) {
          ctx.strokeStyle = inEnemyWeb ? 'rgba(248, 250, 252, 0.92)' : 'rgba(226, 232, 240, 0.7)';
          ctx.lineWidth = inEnemyWeb ? 2.0 : 1.5;
          ctx.beginPath();
          ctx.arc(u.x, u.y - groundLift - flyLift, def.size + 1, 0, Math.PI * 2);
          ctx.stroke();
        }

        if (u.nectarBuffed) {
          const uy = u.y - groundLift - flyLift;
          const shinePulse = 0.55 + 0.45 * Math.sin(this.sim.timeElapsed * 5.2 + u.id * 1.7);
          ctx.save();
          // Subtle warm golden aura ring & radiant shine halo
          const glowGrad = ctx.createRadialGradient(u.x, uy - 2, 1, u.x, uy - 2, def.size + 8);
          glowGrad.addColorStop(0, `rgba(254, 240, 138, ${(0.22 * shinePulse).toFixed(2)})`);
          glowGrad.addColorStop(0.65, `rgba(250, 204, 21, ${(0.12 * shinePulse).toFixed(2)})`);
          glowGrad.addColorStop(1, 'rgba(250, 204, 21, 0)');
          ctx.fillStyle = glowGrad;
          ctx.beginPath();
          ctx.arc(u.x, uy - 2, def.size + 8, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = `rgba(253, 224, 71, ${(0.42 + 0.25 * shinePulse).toFixed(2)})`;
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.ellipse(u.x, u.y - groundLift + 3, def.size + 2.5, (def.size + 2.5) * 0.58, 0, 0, Math.PI * 2);
          ctx.stroke();

          // Twinkling four-point golden shine sparkles around the nectared unit
          for (let s = 0; s < 3; s++) {
            const ang = this.sim.timeElapsed * 1.8 + u.id * 1.3 + (s * Math.PI * 2) / 3;
            const tw = Math.max(0, Math.sin(this.sim.timeElapsed * 6.5 + s * 2.1 + u.id));
            if (tw <= 0.15) continue;
            const rX = def.size * 0.85;
            const rY = def.size * 0.55;
            const sx = u.x + Math.cos(ang) * rX;
            const sy = uy - 4 + Math.sin(ang) * rY - tw * 4;
            const arm = 2.2 + tw * 2.6;
            ctx.strokeStyle = `rgba(254, 249, 195, ${(0.95 * tw).toFixed(2)})`;
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            ctx.moveTo(sx - arm, sy);
            ctx.lineTo(sx + arm, sy);
            ctx.moveTo(sx, sy - arm);
            ctx.lineTo(sx, sy + arm);
            ctx.stroke();
          }
          ctx.restore();
        }

        if ((u.dazedTimer ?? 0) > 0) {
          const spin = u.animTime * 5;
          ctx.save();
          ctx.strokeStyle = '#f472b6';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.ellipse(u.x, u.y - groundLift - flyLift - dh * 0.55, 8.5, 4.0, 0, spin, spin + Math.PI * 1.45);
          ctx.stroke();
          ctx.strokeStyle = '#fde047';
          ctx.beginPath();
          ctx.ellipse(u.x, u.y - groundLift - flyLift - dh * 0.55, 5.2, 2.5, 0, -spin, -spin + Math.PI * 1.3);
          ctx.stroke();
          ctx.restore();
        }

        if ((u.disabledTimer ?? 0) > 0) {
          const pulse = 0.5 + 0.35 * Math.sin(u.animTime * 8);
          ctx.save();
          ctx.strokeStyle = `rgba(163, 230, 53, ${pulse.toFixed(2)})`;
          ctx.lineWidth = 2.0;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.arc(u.x, u.y - groundLift - flyLift, def.size + 4, u.animTime * 1.6, u.animTime * 1.6 + Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          const dy = u.y - groundLift - flyLift - dh / 2 - 14;
          ctx.strokeStyle = '#bef264';
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.moveTo(u.x - 4, dy - 4);
          ctx.lineTo(u.x + 4, dy + 4);
          ctx.moveTo(u.x + 4, dy - 4);
          ctx.lineTo(u.x - 4, dy + 4);
          ctx.stroke();
          ctx.restore();
        }

        if (u.shieldFlashTimer > 0) {
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(u.x, u.y - groundLift - flyLift, def.size + 3, 0, Math.PI * 2);
          ctx.stroke();
        } else if (u.hitFlashTimer > 0) {
          ctx.fillStyle = 'rgba(255,255,255,0.45)';
          ctx.beginPath();
          ctx.arc(u.x, u.y - groundLift - flyLift, def.size * 0.75, 0, Math.PI * 2);
          ctx.fill();
        }

        const showBars =
          !(isSubmergedStillAnaconda && !isSelected && !this.sim.areAllies(this.mySlot, u.owner) && u.hp >= u.maxHp && u.shield >= u.maxShield && u.poisonTimer <= 0) &&
          (this.alwaysShowHealthBars ||
            isSelected ||
            u.hp < u.maxHp ||
            u.shield < u.maxShield ||
            u.poisonTimer > 0 ||
            u.cloakTimer > 0 ||
            (u.disabledTimer ?? 0) > 0 ||
            (u.flightTimer ?? 0) > 0 ||
            (u.cocoonTimer ?? 0) > 0 ||
            (u.dazedTimer ?? 0) > 0 ||
            (u.dazeChannelTimer ?? 0) > 0 ||
            (u.defId === 'm_mole' && u.burrowState === 'burrowing') ||
            (u.defId === 'r_tortoise' && (u.siegeState ?? 'none') !== 'none') ||
            (u.defId === 'm_bat' && (u.healEnergy ?? 100) < 99.5) ||
            (u.defId === 'm_porcupine' && (u.spikes ?? 16) < 16));
        const barY = isSubmergedStillAnaconda ? u.y - 16 : u.y - groundLift - flyLift - dh / 2 - 5;
        if (showBars) {
          this.drawEntityBars(
            ctx,
            u.x,
            barY,
            Math.max(22, def.size * 2),
            u.hp,
            u.maxHp,
            u.shield,
            u.maxShield,
            u.poisonTimer > 0,
            false
          );
        }
        if (u.cloakTimer > 0) {
          const maxCloak =
            u.cloakMaxTimer ??
            (u.defId === 'r_chameleon'
              ? (this.sim.getPlayer(u.owner)?.upgrades['r_camo'] ?? 0) > 0
                ? 26
                : 14
              : 5);
          const barW = Math.max(22, def.size * 2);
          const bx = Math.round(u.x - barW / 2);
          const cyBar = barY - (u.maxShield > 0 ? 8 : 4);
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(bx - 1, cyBar, barW + 2, 4);
          ctx.fillStyle = '#2dd4bf';
          ctx.fillRect(bx, cyBar + 1, Math.max(0, Math.min(1, u.cloakTimer / maxCloak)) * barW, 2);
        } else if (u.defId === 'r_draco' && (u.flightTimer ?? 0) > 0) {
          const barW = Math.max(22, def.size * 2);
          const bx = Math.round(u.x - barW / 2);
          const gyBar = barY - (u.maxShield > 0 ? 8 : 4);
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(bx - 1, gyBar, barW + 2, 4);
          ctx.fillStyle = '#fbbf24';
          ctx.fillRect(bx, gyBar + 1, Math.max(0, Math.min(1, (u.flightTimer ?? 0) / 10)) * barW, 2);
        } else if (u.defId === 'm_bat' && ((u.healEnergy ?? 100) < 99.5 || isSelected)) {
          const barW = Math.max(22, def.size * 2);
          const bx = Math.round(u.x - barW / 2);
          const rBar = barY - (u.maxShield > 0 ? 8 : 4);
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(bx - 1, rBar, barW + 2, 4);
          ctx.fillStyle = (u.healEnergy ?? 100) >= 8 ? '#ef4444' : '#7f1d1d';
          ctx.fillRect(bx, rBar + 1, Math.max(0, Math.min(1, (u.healEnergy ?? 100) / 100)) * barW, 2);
        } else if (u.defId === 'm_porcupine' && ((u.spikes ?? 16) < 16 || isSelected)) {
          const spk = Math.max(0, Math.min(16, u.spikes ?? 16));
          const slots = 16;
          const cellW = 2;
          const gap = 1;
          const totalW = slots * (cellW + gap) - gap;
          const bx = Math.round(u.x - totalW / 2);
          const pBar = barY - (u.maxShield > 0 ? 9 : 5);
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(bx - 1, pBar, totalW + 2, 4);
          const maxRegen = (this.sim.getPlayer(u.owner)?.upgrades['m_porcupine_quills'] ?? 0) > 0 ? 5 : 8;
          const regenFrac = spk < 16 ? Math.max(0, Math.min(1, (u.spikeRegenTimer ?? 0) / maxRegen)) : 0;
          for (let q = 0; q < slots; q++) {
            const qx = bx + q * (cellW + gap);
            if (q < spk) {
              ctx.fillStyle = '#fef3c7';
              ctx.fillRect(qx, pBar + 1, cellW, 2);
            } else if (q === spk && regenFrac > 0) {
              ctx.fillStyle = '#44403c';
              ctx.fillRect(qx, pBar + 1, cellW, 2);
              ctx.fillStyle = '#a3e635';
              ctx.fillRect(qx, pBar + 1, cellW, 2 * regenFrac);
            } else {
              ctx.fillStyle = '#292524';
              ctx.fillRect(qx, pBar + 1, cellW, 2);
            }
          }
        } else if (u.defId === 'i_caterpillar' && (u.cocoonTimer ?? 0) > 0) {
          const barW = 28;
          const bx = Math.round(u.x - barW / 2);
          const cBar = barY - (u.maxShield > 0 ? 8 : 4);
          const maxT = Math.max(1, u.cocoonMaxTimer ?? 60);
          const pct = Math.max(0, Math.min(1, (maxT - (u.cocoonTimer ?? 0)) / maxT));
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(bx - 1, cBar, barW + 2, 4);
          ctx.fillStyle = '#fde047';
          ctx.fillRect(bx, cBar + 1, pct * barW, 2);
        } else if (u.defId === 'r_tortoise' && (u.siegeState ?? 'none') !== 'none') {
          const barW = Math.max(24, def.size * 2);
          const bx = Math.round(u.x - barW / 2);
          const sBar = barY - (u.maxShield > 0 ? 8 : 4);
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(bx - 1, sBar, barW + 2, 4);
          if (u.siegeState === 'sieged') {
            ctx.fillStyle = '#4ade80';
            ctx.fillRect(bx, sBar + 1, barW, 2);
          } else if (u.siegeState === 'entering') {
            const pct = Math.max(0.04, Math.min(1, (2.5 - (u.siegeTimer ?? 0)) / 2.5));
            ctx.fillStyle = '#fbbf24';
            ctx.fillRect(bx, sBar + 1, pct * barW, 2);
          } else {
            const pct = Math.max(0.04, Math.min(1, (u.siegeTimer ?? 0) / 2.5));
            ctx.fillStyle = '#38bdf8';
            ctx.fillRect(bx, sBar + 1, pct * barW, 2);
          }
        } else if ((u.dazedTimer ?? 0) > 0) {
          const barW = Math.max(22, def.size * 2);
          const bx = Math.round(u.x - barW / 2);
          const dBar = barY - (u.maxShield > 0 ? 8 : 4);
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(bx - 1, dBar, barW + 2, 4);
          ctx.fillStyle = '#f472b6';
          ctx.fillRect(bx, dBar + 1, Math.max(0, Math.min(1, (u.dazedTimer ?? 0) / 8)) * barW, 2);
        } else if (u.defId === 'i_butterfly' && (u.dazeChannelTimer ?? 0) > 0) {
          const barW = Math.max(24, def.size * 2);
          const bx = Math.round(u.x - barW / 2);
          const cBar = barY - (u.maxShield > 0 ? 8 : 4);
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(bx - 1, cBar, barW + 2, 4);
          ctx.fillStyle = '#f9a8d4';
          ctx.fillRect(bx, cBar + 1, Math.max(0.05, Math.min(1, (u.dazeChannelTimer ?? 0) / 1.0)) * barW, 2);
        } else if (u.defId === 'm_mole' && u.burrowState === 'burrowing') {
          const barW = Math.max(22, def.size * 2);
          const bx = Math.round(u.x - barW / 2);
          const mBar = barY - (u.maxShield > 0 ? 8 : 4);
          const pct = Math.max(0.04, Math.min(1, (3.0 - (u.burrowTimer ?? 0)) / 3.0));
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(bx - 1, mBar, barW + 2, 4);
          ctx.fillStyle = '#fbbf24';
          ctx.fillRect(bx, mBar + 1, pct * barW, 2);
        }
      }
    }
    if (!drewSwampTreeTrunk && swampTree) {
      this.renderSwampTreeTrunk(ctx, swampTree.x, swampTree.y);
      drewSwampTreeTrunk = true;
    }
    if (!drewEvergreenCanopies) {
      for (const tree of visibleEvergreens) {
        this.renderEvergreenTreeCanopy(ctx, tree.x, tree.y, tree.scale, tree.variant);
      }
      drewEvergreenCanopies = true;
    }
    if (!drewSwampTreeCanopy && swampTree) {
      this.renderSwampTreeCanopy(ctx, swampTree.x, swampTree.y);
      drewSwampTreeCanopy = true;
    }
    if (!drewSilkTentCanopies) {
      drawSilkTentCanopies();
    }

    // 6.5. Gate Overhead Crossbars (drawn OVER units so beasts walk visibly underneath!)
    for (const b of this.getRenderBuildings()) {
      if (b.defId !== 'm_gate') continue;
      const def = BUILDING_DEFS[b.defId];
      const ori = this.getGateOrientation(b.owner, b.tx, b.ty, b.orientation);
      const topSprite = getBuildingSprite(
        'm_gate',
        b.owner,
        def.tileWidth,
        def.tileHeight,
        this.getGatePose(b.owner, b.tx, b.ty, ori, '_top')
      );
      const drawW = def.tileWidth * TILE_SIZE;
      const drawH = def.tileHeight * TILE_SIZE;
      const bx = b.x - drawW / 2;
      const by = b.y - drawH / 2;
      ctx.save();
      if (!b.isComplete) {
        ctx.globalAlpha = 0.52 + b.buildProgress * 0.48;
      }
      ctx.drawImage(topSprite.canvas, bx, by, drawW, drawH);
      ctx.restore();
    }

    // 6b. Animated dying Kamikaze Wasp explosions (swelling burst -> fireball + tumbling detached wings/abdomen)
    for (const we of this.waspExplosions) {
      if (!this.noFog && we.owner !== this.mySlot && !this.sim.isPointVisibleToSlot(this.mySlot, we.x, we.y)) continue;
      const p = Math.max(0, Math.min(1, 1 - we.life / we.maxLife));
      const baseY = we.y - 11;
      ctx.save();
      if (p < 0.28) {
        // Dying wasp swells & flashes fiery orange before bursting apart
        const sp = p / 0.28;
        const spr = getUnitSprite('i_wasp', we.owner, 1, 'E', 'idle');
        const sc = 1.2 + sp * 0.72;
        ctx.save();
        ctx.translate(we.x, baseY - sp * 4);
        if (Math.cos(we.facing) < 0) ctx.scale(-1, 1);
        ctx.scale(sc, sc * (1 - sp * 0.14));
        ctx.globalAlpha = 1 - sp * 0.35;
        ctx.drawImage(spr.canvas, -spr.w / 2, -spr.h / 2, spr.w, spr.h);
        ctx.fillStyle = `rgba(255, 140, 20, ${0.4 + sp * 0.5})`;
        ctx.beginPath();
        ctx.arc(0, 0, 12 + sp * 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      if (p >= 0.16) {
        const bp = (p - 0.16) / 0.84;
        const ease = 1 - Math.pow(1 - bp, 2);
        const fade = Math.max(0, 1 - bp);
        // Dark smoke cloud expanding behind fireball
        for (let i = 0; i < 6; i++) {
          const ang = (i / 6) * Math.PI * 2 + 0.3;
          const dist = ease * (18 + (i % 2) * 8);
          ctx.fillStyle = `rgba(41, 37, 36, ${fade * 0.55})`;
          ctx.beginPath();
          ctx.arc(we.x + Math.cos(ang) * dist, baseY - bp * 12 + Math.sin(ang) * dist * 0.7, 7 + ease * 9, 0, Math.PI * 2);
          ctx.fill();
        }
        // Layered orange-yellow-white fireball blast
        ctx.fillStyle = `rgba(234, 88, 12, ${fade * 0.78})`;
        ctx.beginPath();
        ctx.arc(we.x, baseY, 10 + ease * 26, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(250, 204, 21, ${fade * 0.88})`;
        ctx.beginPath();
        ctx.arc(we.x, baseY, 6 + ease * 17, 0, Math.PI * 2);
        ctx.fill();
        if (bp < 0.45) {
          ctx.fillStyle = `rgba(255, 255, 255, ${(1 - bp / 0.45) * 0.9})`;
          ctx.beginPath();
          ctx.arc(we.x, baseY, 4 + (bp / 0.45) * 9, 0, Math.PI * 2);
          ctx.fill();
        }
        // Spinning detached translucent wings + yellow/black wasp thorax/abdomen chunks!
        for (let side = -1; side <= 1; side += 2) {
          ctx.save();
          ctx.translate(we.x + side * (6 + ease * 22), baseY - ease * 14 + bp * bp * 10);
          ctx.rotate(side * bp * 5.2);
          ctx.globalAlpha = fade;
          ctx.fillStyle = 'rgba(241, 245, 249, 0.85)';
          ctx.beginPath();
          ctx.ellipse(0, 0, 7, 2.6, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#64748b';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.restore();
        }
        // Striped abdomen & stinger fragment tumbling out
        ctx.save();
        ctx.translate(we.x - Math.cos(we.facing) * (4 + ease * 18), baseY + ease * 8);
        ctx.rotate(bp * -6.4);
        ctx.globalAlpha = fade;
        ctx.fillStyle = '#facc15';
        ctx.beginPath();
        ctx.ellipse(0, 0, 5.5, 3.6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#18181b';
        ctx.fillRect(-2, -3.2, 2.2, 6.4);
        ctx.restore();
      }
      ctx.restore();
    }

    // 7. Projectiles (every individual unit & turret has a distinct projectile)
    for (const p of this.sim.projectiles) {
      if (!this.noFog && p.owner !== this.mySlot && !this.sim.isPointVisibleToSlot(this.mySlot, p.x, p.y)) continue;
      const startLift = p.startLift ?? 0;
      const liftY = startLift * (1 - p.progress);
      const py = p.y - liftY;
      const ang = Math.atan2(p.targetY - (p.startY - startLift), p.targetX - p.startX);

      if (p.style === 'boulder') {
        // Trebuchet Tower: massive high-arcing faceted granite siege boulder with trailing grit & ground shadow
        const totalDist = Math.max(1, Math.hypot(p.targetX - p.startX, p.targetY - p.startY));
        const arcPeak = Math.min(112, Math.max(66, totalDist * 0.44));
        const arcSin = Math.sin(p.progress * Math.PI);
        const arcLift = arcSin * arcPeak;
        const rockY = py - arcLift;
        const scale = 1 + arcSin * 0.56;
        ctx.save();

        const shadowScale = 1 - arcSin * 0.34;
        ctx.fillStyle = `rgba(0, 0, 0, ${(0.38 - arcSin * 0.16).toFixed(2)})`;
        ctx.beginPath();
        ctx.ellipse(p.x, p.y + 4, 10.5 * shadowScale, 5.2 * shadowScale, 0, 0, Math.PI * 2);
        ctx.fill();

        for (let tStep = 1; tStep <= 3; tStep++) {
          const tp = p.progress - tStep * 0.045;
          if (tp <= 0) continue;
          const tx = p.startX + (p.targetX - p.startX) * tp;
          const ty =
            p.startY + (p.targetY - p.startY) * tp - startLift * (1 - tp) - Math.sin(tp * Math.PI) * arcPeak;
          ctx.fillStyle = `rgba(168, 162, 158, ${(0.42 - tStep * 0.1).toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(tx, ty, 4.4 - tStep * 0.9, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.translate(p.x, rockY);
        ctx.rotate(p.progress * Math.PI * 4.2);
        ctx.scale(scale, scale);

        // Faceted granite crag rock silhouette
        ctx.fillStyle = '#44403c';
        ctx.strokeStyle = '#1c1917';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(-8.2, 2.0);
        ctx.lineTo(-5.8, -6.6);
        ctx.lineTo(2.4, -8.2);
        ctx.lineTo(8.4, -2.5);
        ctx.lineTo(6.8, 6.2);
        ctx.lineTo(-2.6, 7.6);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Sunlit upper mineral facet
        ctx.fillStyle = '#a8a29e';
        ctx.beginPath();
        ctx.moveTo(-5.0, -5.2);
        ctx.lineTo(2.0, -6.8);
        ctx.lineTo(5.6, -2.0);
        ctx.lineTo(-0.4, 0.2);
        ctx.lineTo(-5.8, -0.8);
        ctx.closePath();
        ctx.fill();

        // Crag shadow crevice
        ctx.strokeStyle = '#292524';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(-1.2, 0.2);
        ctx.lineTo(4.2, 3.8);
        ctx.moveTo(-3.4, 2.6);
        ctx.lineTo(0.8, 5.2);
        ctx.stroke();
        ctx.restore();
      } else if (p.style === 'log') {
        // Log Roller: rolling shaded 3D iron-banded oak timber log with bark rotation & ground dust
        const rollStripe = ((p.progress * 32) % 7) - 3.5;
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.34)';
        ctx.beginPath();
        ctx.ellipse(p.x, p.y + 4.5, 13, 5.5, ang + Math.PI / 2, 0, Math.PI * 2);
        ctx.fill();

        // Trailing dust specks behind rolling log
        for (let t = 1; t <= 2; t++) {
          ctx.fillStyle = `rgba(180, 140, 90, ${(0.42 - t * 0.14).toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(p.x - Math.cos(ang) * (t * 8), p.y - Math.sin(ang) * (t * 8) + 2, 3.2 - t * 0.7, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.translate(p.x, p.y);
        ctx.rotate(ang + Math.PI / 2);
        // Dark timber outline + cylinder gradient
        ctx.fillStyle = '#1c1008';
        ctx.beginPath();
        ctx.roundRect(-13.5, -6.5, 27, 13, 4);
        ctx.fill();

        const lg = ctx.createLinearGradient(0, -5.5, 0, 5.5);
        lg.addColorStop(0, '#d97706');
        lg.addColorStop(0.45, '#92400e');
        lg.addColorStop(1, '#451a03');
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.roundRect(-12, -5.2, 24, 10.4, 3);
        ctx.fill();

        // Rotating bark highlight & furrow grooves
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(-10.5, rollStripe - 1.1, 21, 2.2);
        ctx.fillStyle = '#3b2110';
        ctx.fillRect(-10.5, ((rollStripe + 3.5) % 7) - 3.5, 21, 1.4);

        // Twin riveted iron bands
        for (const hx of [-7, 5]) {
          ctx.fillStyle = '#334155';
          ctx.fillRect(hx, -5.6, 2.6, 11.2);
          ctx.fillStyle = '#cbd5e1';
          ctx.fillRect(hx + 0.5, rollStripe - 0.8, 1.5, 1.5);
        }

        // Pale cut-wood grain circles at both ends
        for (const ex of [-11.8, 11.8]) {
          ctx.fillStyle = '#fef3c7';
          ctx.strokeStyle = '#451a03';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.ellipse(ex, 0, 2.4, 4.8, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#d97706';
          ctx.beginPath();
          ctx.arc(ex, 0, 1.0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      } else if (p.style === 'orb') {
        // Egg Launcher: high-arching spotted explosive reptile egg (fixed flight duration, steep lob at close range)
        const totalDist = Math.max(1, Math.hypot(p.targetX - p.startX, p.targetY - p.startY));
        const arcPeak = Math.min(86, Math.max(54, totalDist * 0.35));
        const arcSin = Math.sin(p.progress * Math.PI);
        const arcLift = arcSin * arcPeak;
        const eggY = py - arcLift;
        const scale = 1 + arcSin * 0.44;
        ctx.save();

        // Ground shadow shrinking smoothly with altitude
        const shadowScale = 1 - arcSin * 0.36;
        ctx.fillStyle = `rgba(0, 0, 0, ${(0.34 - arcSin * 0.14).toFixed(2)})`;
        ctx.beginPath();
        ctx.ellipse(p.x, p.y + 3, 6.2 * shadowScale, 3.1 * shadowScale, 0, 0, Math.PI * 2);
        ctx.fill();

        // Subtle arc trail specks behind the soaring egg
        for (let tStep = 1; tStep <= 3; tStep++) {
          const tp = p.progress - tStep * 0.055;
          if (tp <= 0) continue;
          const tx = p.startX + (p.targetX - p.startX) * tp;
          const ty =
            p.startY + (p.targetY - p.startY) * tp - startLift * (1 - tp) - Math.sin(tp * Math.PI) * arcPeak;
          ctx.fillStyle = `rgba(253, 224, 71, ${(0.32 - tStep * 0.08).toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(tx, ty, 3.0 - tStep * 0.55, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.translate(p.x, eggY);
        ctx.rotate(p.progress * Math.PI * 3.2);
        ctx.scale(scale, scale);

        // Ovoid egg shell path (wider bottom, slightly tapered top)
        const drawEggPath = () => {
          ctx.beginPath();
          ctx.moveTo(0, -7.2);
          ctx.bezierCurveTo(3.8, -7.0, 5.5, -1.6, 5.1, 2.2);
          ctx.bezierCurveTo(4.7, 5.6, 2.5, 6.8, 0, 6.8);
          ctx.bezierCurveTo(-2.5, 6.8, -4.7, 5.6, -5.1, 2.2);
          ctx.bezierCurveTo(-5.5, -1.6, -3.8, -7.0, 0, -7.2);
          ctx.closePath();
        };

        // 3D warm ivory-to-ochre eggshell shading
        const shellGrad = ctx.createRadialGradient(-1.8, -2.8, 0.8, 0, 0.5, 8.2);
        shellGrad.addColorStop(0, '#fffbeb');
        shellGrad.addColorStop(0.55, '#f5e2ba');
        shellGrad.addColorStop(1, '#c29b61');
        drawEggPath();
        ctx.fillStyle = shellGrad;
        ctx.fill();

        // Natural reptile spots & volatile hairline glow clipped neatly inside shell
        ctx.save();
        drawEggPath();
        ctx.clip();

        const spots: Array<[number, number, number, number, number, string]> = [
          [-2.2, -3.1, 1.45, 1.05, 0.35, '#7c2d12'],
          [2.0, -2.4, 1.25, 0.95, -0.4, '#4d7c0f'],
          [-2.8, 1.5, 1.7, 1.25, 0.2, '#9a3412'],
          [0.2, 0.2, 1.5, 1.15, -0.25, '#78350f'],
          [2.5, 2.6, 1.55, 1.1, 0.45, '#b45309'],
          [-0.6, 4.3, 1.3, 0.95, -0.15, '#4d7c0f'],
          [0.6, -4.8, 1.0, 0.8, 0.1, '#7c2d12'],
        ];
        for (const [sx, sy, srx, sry, srot, scol] of spots) {
          ctx.fillStyle = scol;
          ctx.beginPath();
          ctx.ellipse(sx, sy, srx, sry, srot, 0, Math.PI * 2);
          ctx.fill();
        }

        // Subtle explosive ember fissure & glossy shell highlight
        ctx.strokeStyle = 'rgba(249, 115, 22, 0.72)';
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.moveTo(-1.3, -0.8);
        ctx.lineTo(0.4, 0.5);
        ctx.lineTo(1.7, -0.3);
        ctx.stroke();

        ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.beginPath();
        ctx.ellipse(-1.9, -3.8, 1.1, 1.7, -0.35, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // Crisp dark outline
        drawEggPath();
        ctx.strokeStyle = '#431407';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.restore();
      } else if (p.style === 'spine') {
        // Chameleon: snappy elastic magenta-pink tongue dart with bulbous sticky tip
        ctx.save();
        ctx.translate(p.x, py);
        ctx.rotate(ang);
        ctx.strokeStyle = '#be185d';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.moveTo(-12, 0);
        ctx.lineTo(4, 0);
        ctx.stroke();
        ctx.strokeStyle = '#fb7185';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-10, 0);
        ctx.lineTo(4, 0);
        ctx.stroke();
        ctx.fillStyle = '#fecdd3';
        ctx.beginPath();
        ctx.arc(5, 0, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (p.style === 'dung') {
        const isSplatterPiece = p.attackerDefId === 'i_beetle_splatter';
        const totalDist = Math.max(1, Math.hypot(p.targetX - p.startX, p.targetY - p.startY));
        const arcLift = isSplatterPiece
          ? Math.sin(p.progress * Math.PI) * Math.min(34, Math.max(18, totalDist * 0.3))
          : Math.sin(p.progress * Math.PI) * Math.min(78, Math.max(58, 52 + totalDist * 0.1));
        const dungY = py - arcLift;
        const sizeScale = isSplatterPiece ? 0.58 : 1.0;
        const scale = (1 + Math.sin(p.progress * Math.PI) * 0.35) * sizeScale;
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.3)';
        ctx.beginPath();
        ctx.ellipse(p.x, p.y + 3, 6.8 * sizeScale, 3.3 * sizeScale, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.translate(p.x, dungY);
        ctx.rotate(p.progress * (isSplatterPiece ? 14 : 8));
        ctx.scale(scale, scale);
        ctx.fillStyle = '#5c3c09';
        ctx.beginPath();
        ctx.arc(0, 0, 5.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#854d0e';
        ctx.beginPath();
        ctx.arc(-1, -1, 4.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ca8a04';
        ctx.beginPath();
        ctx.arc(-1.8, -1.8, 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (p.style === 'stone') {
        // Rock Monkey: thrown jagged grey boulder flying in a crisp arc with spin & shadow
        const totalDist = Math.max(1, Math.hypot(p.targetX - p.startX, p.targetY - p.startY));
        const arcLift = Math.sin(p.progress * Math.PI) * Math.min(36, Math.max(12, totalDist * 0.17));
        const rockY = py - arcLift;
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.26)';
        ctx.beginPath();
        ctx.ellipse(p.x, p.y + 3, 5.4, 2.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.translate(p.x, rockY);
        ctx.rotate(p.progress * 13);
        ctx.fillStyle = '#1c1917';
        ctx.beginPath();
        ctx.moveTo(-6, -2.5);
        ctx.lineTo(-1.5, -6);
        ctx.lineTo(5.5, -3);
        ctx.lineTo(5, 4);
        ctx.lineTo(-2.5, 5.5);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#6b7280';
        ctx.beginPath();
        ctx.moveTo(-4.8, -2);
        ctx.lineTo(-1.2, -4.8);
        ctx.lineTo(4.4, -2.4);
        ctx.lineTo(4, 3.2);
        ctx.lineTo(-2, 4.4);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#d1d5db';
        ctx.beginPath();
        ctx.moveTo(-3.4, -1.6);
        ctx.lineTo(-0.4, -3.8);
        ctx.lineTo(2.8, -1.4);
        ctx.lineTo(0.4, 1.4);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      } else if (p.style === 'fire') {
        // Fire Drake: blazing directional fireball comet with flickering flame tail
        ctx.save();
        ctx.translate(p.x, py);
        ctx.rotate(ang);
        ctx.fillStyle = 'rgba(239, 68, 68, 0.72)';
        ctx.beginPath();
        ctx.moveTo(-14, 0);
        ctx.lineTo(-2, -5.5);
        ctx.lineTo(5, 0);
        ctx.lineTo(-2, 5.5);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#f97316';
        ctx.beginPath();
        ctx.arc(1, 0, 5.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(2.2, 0, 2.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (p.style === 'web') {
        if (p.isBigWeb) {
          const totalDist = Math.max(1, Math.hypot(p.targetX - p.startX, p.targetY - p.startY));
          const arcLift = Math.sin(p.progress * Math.PI) * Math.min(54, Math.max(16, totalDist * 0.25));
          const wy = py - arcLift;
          ctx.fillStyle = 'rgba(0,0,0,0.28)';
          ctx.fillRect(Math.round(p.x / 3) * 3 - 4, Math.round(p.y / 3) * 3, 9, 3);
          const bx = Math.round(p.x / 3) * 3;
          const by = Math.round(wy / 3) * 3;
          ctx.fillStyle = '#e2e8f0';
          ctx.fillRect(bx - 6, by - 3, 12, 6);
          ctx.fillRect(bx - 3, by - 6, 6, 12);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(bx - 3, by - 3, 6, 6);
        } else {
          // Tarantula: spinning crisp white silk web star
          ctx.save();
          ctx.translate(p.x, py);
          ctx.rotate(p.progress * 10);
          ctx.strokeStyle = '#f8fafc';
          ctx.lineWidth = 1.6;
          for (let s = 0; s < 3; s++) {
            const sa = (s * Math.PI) / 3;
            ctx.beginPath();
            ctx.moveTo(-Math.cos(sa) * 5, -Math.sin(sa) * 5);
            ctx.lineTo(Math.cos(sa) * 5, Math.sin(sa) * 5);
            ctx.stroke();
          }
          ctx.beginPath();
          ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      } else if (p.style === 'venom') {
        // Spitting Cobra: directional venomous teardrop glob + trailing toxic droplets
        ctx.save();
        ctx.translate(p.x, py);
        ctx.rotate(ang);
        ctx.fillStyle = '#4d7c0f';
        ctx.beginPath();
        ctx.moveTo(-9, 0);
        ctx.quadraticCurveTo(-1, -4.8, 4.5, 0);
        ctx.quadraticCurveTo(-1, 4.8, -9, 0);
        ctx.fill();
        ctx.fillStyle = '#a3e635';
        ctx.beginPath();
        ctx.arc(1, 0, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ecfccb';
        ctx.beginPath();
        ctx.arc(2, -0.6, 1.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#84cc16';
        ctx.beginPath();
        ctx.arc(-8, -1.5, 1.4, 0, Math.PI * 2);
        ctx.arc(-11, 1.2, 1.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (p.style === 'blood') {
        // Horned Lizard: organic arcing splatter of blood droplets that spreads & drops onto the ground
        const prog = Math.max(0, Math.min(1, p.progress));
        const arcLift = Math.sin(prog * Math.PI) * 14;
        const bloodY = py - arcLift;
        const spread = 0.75 + prog * 1.15;
        const stretch = 1.35 - prog * 0.55;
        const seed = p.id * 17.3;
        const darkCol = '#450a0a';
        const mainCol = '#881313';
        const brightCol = '#b91c1c';

        ctx.save();
        // Faint ground shadow converging with the arcing blood so landing point is crystal clear
        const shadowAlpha = 0.16 + prog * 0.18;
        ctx.fillStyle = `rgba(38, 6, 8, ${shadowAlpha.toFixed(2)})`;
        ctx.beginPath();
        ctx.ellipse(p.x - Math.cos(ang) * 4, p.y + 2, 7.5 + prog * 2.5, 3.0 + prog * 1.2, ang, 0, Math.PI * 2);
        ctx.fill();

        ctx.translate(p.x, bloodY);
        ctx.rotate(ang);

        // Scattered lagging blood spray & trailing globs (breaks apart more as it slows down)
        const blobs: Array<[number, number, number, number, string]> = [
          [-18 * stretch, Math.sin(seed + 1.1) * 4.5 * spread, 2.2, 1.5, darkCol],
          [-13 * stretch, Math.sin(seed + 2.4) * 3.8 * spread, 2.6, 1.9, mainCol],
          [-10 * stretch, -Math.cos(seed + 0.7) * 4.2 * spread, 1.7, 1.3, darkCol],
          [-6 * stretch, Math.sin(seed + 3.9) * 2.6 * spread, 3.3, 2.3, mainCol],
          [-3 * stretch, Math.cos(seed + 1.8) * 3.4 * spread, 2.0, 1.6, brightCol],
          [-15 * stretch, Math.cos(seed + 4.3) * 5.2 * spread, 1.4, 1.1, mainCol],
          [-22 * stretch, Math.sin(seed + 5.1) * 5.6 * spread, 1.3, 1.0, darkCol],
        ];
        for (const [bx, by, rx, ry, col] of blobs) {
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.ellipse(bx, by, rx * (1 + (1 - prog) * 0.35), ry, (bx + by) * 0.08, 0, Math.PI * 2);
          ctx.fill();
        }

        // Irregular leading liquid blood glob (dark rim, crimson body, tiny wet sheen)
        ctx.fillStyle = darkCol;
        ctx.beginPath();
        ctx.ellipse(1.2, 0, 4.4 * (1 + (1 - prog) * 0.2), 3.3, Math.sin(seed) * 0.25, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = mainCol;
        ctx.beginPath();
        ctx.ellipse(1.6, -0.2, 3.5 * (1 + (1 - prog) * 0.15), 2.5, Math.sin(seed) * 0.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = brightCol;
        ctx.beginPath();
        ctx.ellipse(0.6, 1.0, 2.2, 1.5, 0.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(254, 202, 202, 0.35)';
        ctx.beginPath();
        ctx.ellipse(2.4, -1.0, 1.2, 0.7, -0.25, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (p.style === 'quill') {
        // Porcupine: razor banded brown-ivory-black quill needle dart aligned with flight path
        ctx.save();
        ctx.translate(p.x, py);
        ctx.rotate(ang);
        ctx.strokeStyle = '#18181b';
        ctx.lineWidth = 3.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-7, 0);
        ctx.lineTo(7, 0);
        ctx.stroke();
        ctx.strokeStyle = '#fef3c7';
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(-5, 0);
        ctx.lineTo(3, 0);
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(4, 0);
        ctx.lineTo(8, 0);
        ctx.stroke();
        ctx.restore();
      } else if (p.style === 'stink') {
        // Skunk: wide billowing multi-lobed gas cloud swirling lazily in air (noticeably greener when upgraded)
        const puffScale = 0.9 + p.progress * 0.78;
        const wob = Math.sin(p.progress * 9 + p.id) * 3.2;
        const wob2 = Math.cos(p.progress * 7 + p.id) * 2.8;
        ctx.save();
        ctx.translate(p.x, py - Math.sin(p.progress * Math.PI) * 8);
        ctx.scale(puffScale, puffScale);
        // Broad soft translucent outer stink halo
        ctx.fillStyle = p.upgraded ? 'rgba(34, 197, 94, 0.28)' : 'rgba(74, 222, 128, 0.22)';
        ctx.beginPath();
        ctx.arc(0, 0, 26, 0, Math.PI * 2);
        ctx.fill();
        // Outer billowing vapor lobes
        ctx.fillStyle = p.upgraded ? 'rgba(22, 163, 74, 0.56)' : 'rgba(101, 163, 13, 0.52)';
        ctx.beginPath();
        ctx.arc(-10, -2 + wob * 0.45, 11.5, 0, Math.PI * 2);
        ctx.arc(10, 2 - wob * 0.45, 11.0, 0, Math.PI * 2);
        ctx.arc(wob2 * 0.5, -9, 10.5, 0, Math.PI * 2);
        ctx.arc(-wob2 * 0.5, 8, 10.0, 0, Math.PI * 2);
        ctx.fill();
        // Mid gas billows
        ctx.fillStyle = p.upgraded ? 'rgba(34, 197, 94, 0.68)' : 'rgba(132, 204, 22, 0.64)';
        ctx.beginPath();
        ctx.arc(-5, -3 + wob * 0.35, 9.5, 0, Math.PI * 2);
        ctx.arc(6, 2 - wob * 0.35, 9.2, 0, Math.PI * 2);
        ctx.arc(0, 0, 10.2, 0, Math.PI * 2);
        ctx.fill();
        // Bright toxic cloud core wisps
        ctx.fillStyle = p.upgraded ? 'rgba(134, 239, 172, 0.72)' : 'rgba(217, 249, 157, 0.68)';
        ctx.beginPath();
        ctx.arc(-3, -2 + wob2 * 0.25, 5.8, 0, Math.PI * 2);
        ctx.arc(4, 1 - wob2 * 0.25, 5.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (p.attackerDefId === 'i_queen') {
        // Queen Bee: royal golden-and-black barbed stinger lance with amber glow
        ctx.save();
        ctx.translate(p.x, py);
        ctx.rotate(ang);
        ctx.fillStyle = 'rgba(250, 204, 21, 0.35)';
        ctx.beginPath();
        ctx.ellipse(0, 0, 9, 4.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#1c1917';
        ctx.beginPath();
        ctx.moveTo(-7, -2.5);
        ctx.lineTo(8, 0);
        ctx.lineTo(-7, 2.5);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#facc15';
        ctx.beginPath();
        ctx.moveTo(-5, -1.6);
        ctx.lineTo(6, 0);
        ctx.lineTo(-5, 1.6);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#fef9c3';
        ctx.fillRect(3, -0.8, 4, 1.6);
        ctx.restore();
      } else if (p.style === 'glue') {
        // Termite sticky cream-amber glue glob
        ctx.save();
        ctx.translate(p.x, py);
        ctx.rotate(ang);
        ctx.fillStyle = '#92400e';
        ctx.beginPath();
        ctx.moveTo(-7, 0);
        ctx.quadraticCurveTo(-1, -4.2, 4.2, 0);
        ctx.quadraticCurveTo(-1, 4.2, -7, 0);
        ctx.fill();
        ctx.fillStyle = '#fef3c7';
        ctx.beginPath();
        ctx.arc(1.2, 0, 2.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(2.0, -0.7, 1.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (p.style === 'seed') {
        // Flickweed: spinning winged seed hull arcing crisply through the air
        const totalDist = Math.max(1, Math.hypot(p.targetX - p.startX, p.targetY - p.startY));
        const arcLift = Math.sin(p.progress * Math.PI) * Math.min(26, Math.max(10, totalDist * 0.14));
        const sy = py - arcLift;
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.beginPath();
        ctx.ellipse(p.x, p.y + 3, 4.2, 2.0, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.translate(p.x, sy);
        ctx.rotate(ang + Math.sin(p.progress * 18) * 0.25);
        // Fluttering pale-lime seed wing tail
        ctx.fillStyle = 'rgba(190, 242, 100, 0.72)';
        ctx.beginPath();
        ctx.moveTo(-10, -2.6);
        ctx.quadraticCurveTo(-4, -0.8, 0, 0);
        ctx.quadraticCurveTo(-4, 0.8, -10, 2.6);
        ctx.closePath();
        ctx.fill();
        // Almond-shaped dark-russet & gold seed kernel
        ctx.fillStyle = '#713f12';
        ctx.beginPath();
        ctx.ellipse(1, 0, 5.2, 3.0, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ca8a04';
        ctx.beginPath();
        ctx.ellipse(1.4, -0.4, 3.8, 2.0, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.ellipse(2.6, -0.7, 1.6, 0.9, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else {
        // Dragonfly: fast shimmering teal-cyan winged needle bolt
        ctx.save();
        ctx.translate(p.x, py);
        ctx.rotate(ang);
        ctx.strokeStyle = 'rgba(45, 212, 191, 0.55)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-10, 0);
        ctx.lineTo(3, 0);
        ctx.stroke();
        ctx.fillStyle = '#2dd4bf';
        ctx.beginPath();
        ctx.moveTo(-4, -2.5);
        ctx.lineTo(6, 0);
        ctx.lineTo(-4, 2.5);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#ccfbf1';
        ctx.beginPath();
        ctx.arc(2, 0, 1.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // 8. Particles & Floating Popups
    for (const pt of this.particles) {
      ctx.globalAlpha = pt.alpha;
      if (pt.kind === 'ring' || pt.kind === 'order') {
        ctx.strokeStyle = pt.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.kind === 'order' ? pt.size * pt.alpha : pt.size * (1.2 - pt.alpha * 0.6), 0, Math.PI * 2);
        ctx.stroke();
      } else if (pt.kind === 'blood') {
        const r = Math.max(1.4, pt.size * 0.42);
        const cx = Math.round(pt.x);
        const cy = Math.round(pt.y);
        if (r >= 2.1) {
          // Pixel-rounded octagon droplet (crossed bars so corners are always stepped/rounded)
          const d = Math.round(r * 2);
          const inset = Math.max(1, Math.round(r * 0.55));
          ctx.fillStyle = '#92400e';
          ctx.fillRect(cx - d * 0.5, cy - (d - inset) * 0.5 + 0.8, d, d - inset);
          ctx.fillRect(cx - (d - inset) * 0.5, cy - d * 0.5 + 0.8, d - inset, d);
          ctx.fillStyle = pt.color;
          ctx.fillRect(cx - d * 0.5, cy - (d - inset) * 0.5, d, d - inset);
          ctx.fillRect(cx - (d - inset) * 0.5, cy - d * 0.5, d - inset, d);
        } else {
          ctx.fillStyle = '#92400e';
          ctx.beginPath();
          ctx.arc(cx, cy + 0.7, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = pt.color;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.size * 0.55, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    for (const ft of this.floatingTexts) {
      ctx.globalAlpha = Math.min(1, (ft.life / ft.maxLife) * 1.4);
      ctx.font = 'bold 11px Silkscreen, monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#1c1917';
      ctx.fillText(ft.text, Math.round(ft.x) + 1, Math.round(ft.y) + 1);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, Math.round(ft.x), Math.round(ft.y));
    }
    ctx.globalAlpha = 1;

    // 9. Fog of War Shading (map layout remains visible under fog, hiding only enemy units/unseen buildings)
    if (!this.noFog) {
      for (let ty = viewTop; ty <= viewBottom; ty++) {
        for (let tx = viewLeft; tx <= viewRight; tx++) {
          const f = this.map.fog[ty * this.mapTiles + tx];
          if (f === 0) {
            ctx.fillStyle = 'rgba(8, 13, 7, 0.62)';
            ctx.fillRect(tx * TILE_SIZE, ty * TILE_SIZE, TILE_SIZE, TILE_SIZE);
          } else if (f === 1) {
            ctx.fillStyle = 'rgba(10, 18, 10, 0.36)';
            ctx.fillRect(tx * TILE_SIZE, ty * TILE_SIZE, TILE_SIZE, TILE_SIZE);
          }
        }
      }
    }

    // 10. Placement Ghosts
    if (this.commandMode === 'placeBuilding' && this.pendingBuildDefId) {
      const def = BUILDING_DEFS[this.pendingBuildDefId];
      if (def) {
        const selectedOwned = this.getSelectedOwnedUnits();
        const builders = selectedOwned.filter(
          (u) => UNIT_DEFS[u.defId]?.isWorker && !UNIT_DEFS[u.defId]?.cannotBuild
        );
        const activeOwner = this.sim.isSandbox
          ? (builders[0]?.owner ?? selectedOwned[0]?.owner ?? this.mySlot)
          : this.mySlot;
        const activePlayer = this.sim.getPlayer(activeOwner) ?? this.getMyPlayer();

        if (this.isWallOrGate(def.id)) {
          const curTx = Math.max(0, Math.min(this.mapTiles - 1, Math.floor(this.mouseWorldX / TILE_SIZE)));
          const curTy = Math.max(0, Math.min(this.mapTiles - 1, Math.floor(this.mouseWorldY / TILE_SIZE)));
          const tilesToRender =
            this.isWallDragging && this.wallDragTiles.length > 0
              ? this.wallDragTiles
              : [{ tx: curTx, ty: curTy, orientation: this.getPreviewWallOrientation(activeOwner, def.id, curTx, curTy) }];
          let remainingBerries = activePlayer ? activePlayer.minerals : 0;
          let totalCost = 0;
          let validCount = 0;

          for (const tile of tilesToRender) {
            const tileValid = this.canPlaceBuildingAtClient(def.id, tile.tx, tile.ty);
            const tileCost = this.sim.getEffectiveBuildingCost(activeOwner, def.id, tile.tx, tile.ty);
            const affordable = remainingBerries >= tileCost;
            const isGreen = tileValid && affordable;
            if (isGreen) {
              remainingBerries -= tileCost;
              totalCost += tileCost;
              validCount++;
            }

            const sx = tile.tx * TILE_SIZE;
            const sy = tile.ty * TILE_SIZE;
            const pose =
              def.id === 'm_wall'
                ? this.getWallAutoPose(activeOwner, tile.tx, tile.ty, tile.orientation, tilesToRender)
                : this.getGatePose(activeOwner, tile.tx, tile.ty, tile.orientation, '', tilesToRender);
            const sprite = getBuildingSprite(def.id, activeOwner, def.tileWidth, def.tileHeight, pose);
            ctx.save();
            ctx.globalAlpha = isGreen ? 0.68 : 0.42;
            ctx.drawImage(sprite.canvas, sx, sy, TILE_SIZE, TILE_SIZE);
            ctx.globalAlpha = 1;
            ctx.fillStyle = isGreen ? 'rgba(34, 197, 94, 0.24)' : 'rgba(239, 68, 68, 0.30)';
            ctx.strokeStyle = isGreen ? '#4ade80' : '#ef4444';
            ctx.lineWidth = 2.5;
            ctx.fillRect(sx, sy, TILE_SIZE, TILE_SIZE);
            ctx.strokeRect(sx + 0.5, sy + 0.5, TILE_SIZE - 1, TILE_SIZE - 1);

            // Subtle axis pass-through ticks on green/red outline
            ctx.strokeStyle = isGreen ? '#86efac' : '#fca5a5';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            if (tile.orientation === 'h') {
              ctx.moveTo(sx + 5, sy + TILE_SIZE / 2);
              ctx.lineTo(sx + 10, sy + TILE_SIZE / 2);
              ctx.moveTo(sx + TILE_SIZE - 10, sy + TILE_SIZE / 2);
              ctx.lineTo(sx + TILE_SIZE - 5, sy + TILE_SIZE / 2);
            } else {
              ctx.moveTo(sx + TILE_SIZE / 2, sy + 5);
              ctx.lineTo(sx + TILE_SIZE / 2, sy + 10);
              ctx.moveTo(sx + TILE_SIZE / 2, sy + TILE_SIZE - 10);
              ctx.lineTo(sx + TILE_SIZE / 2, sy + TILE_SIZE - 5);
            }
            ctx.stroke();

            if (def.id === 'm_gate' && this.sim.getFriendlyWallAt(activeOwner, tile.tx, tile.ty)) {
              ctx.font = 'bold 9px sans-serif';
              ctx.textAlign = 'center';
              ctx.fillStyle = '#fde047';
              ctx.fillText('20', sx + TILE_SIZE / 2, sy - 3);
            }
            ctx.restore();
          }

          if (tilesToRender.length > 1) {
            const last = tilesToRender[tilesToRender.length - 1];
            const bx = last.tx * TILE_SIZE + TILE_SIZE / 2;
            const by = last.ty * TILE_SIZE - 10;
            const label = `${validCount}× (${totalCost})`;
            ctx.save();
            ctx.font = 'bold 11px sans-serif';
            const tw = ctx.measureText(label).width + 12;
            ctx.fillStyle = 'rgba(9, 14, 10, 0.88)';
            ctx.strokeStyle = validCount > 0 ? '#4ade80' : '#ef4444';
            ctx.lineWidth = 1.2;
            ctx.fillRect(bx - tw / 2, by - 12, tw, 16);
            ctx.strokeRect(bx - tw / 2, by - 12, tw, 16);
            ctx.fillStyle = validCount > 0 ? '#dcfce7' : '#fecaca';
            ctx.textAlign = 'center';
            ctx.fillText(label, bx, by);
            ctx.restore();
          }
        } else {
          const tx = Math.floor(this.mouseWorldX / TILE_SIZE - def.tileWidth / 2 + 0.5);
          const ty = Math.floor(this.mouseWorldY / TILE_SIZE - def.tileHeight / 2 + 0.5);
          const valid = this.canPlaceBuildingAtClient(def.id, tx, ty);
          ctx.fillStyle = valid ? 'rgba(34, 197, 94, 0.28)' : 'rgba(239, 68, 68, 0.32)';
          ctx.strokeStyle = valid ? '#22c55e' : '#ef4444';
          ctx.lineWidth = 2;
          ctx.fillRect(tx * TILE_SIZE, ty * TILE_SIZE, def.tileWidth * TILE_SIZE, def.tileHeight * TILE_SIZE);
          ctx.strokeRect(tx * TILE_SIZE, ty * TILE_SIZE, def.tileWidth * TILE_SIZE, def.tileHeight * TILE_SIZE);
          if (def.attackRange && def.attackRange > 0) {
            const cx = (tx + def.tileWidth / 2) * TILE_SIZE;
            const cy = (ty + def.tileHeight / 2) * TILE_SIZE;
            ctx.save();
            ctx.strokeStyle = valid ? 'rgba(251, 191, 36, 0.5)' : 'rgba(239, 68, 68, 0.45)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([6, 5]);
            ctx.beginPath();
            ctx.arc(cx, cy, def.attackRange, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }
        }
      }
    } else if (this.commandMode === 'emergeTunnel') {
      const def = BUILDING_DEFS['i_tunnel'];
      const originB = this.sim.buildings.find((b) => b.id === this.pendingTunnelOriginId);
      const owner = originB?.owner ?? this.mySlot;
      if (def) {
        const tx = Math.floor(this.mouseWorldX / TILE_SIZE - def.tileWidth / 2 + 0.5);
        const ty = Math.floor(this.mouseWorldY / TILE_SIZE - def.tileHeight / 2 + 0.5);
        const valid = this.canPlaceBuildingAtClient('i_tunnel', tx, ty, true);
        const sx = tx * TILE_SIZE;
        const sy = ty * TILE_SIZE;
        const sw = def.tileWidth * TILE_SIZE;
        const sh = def.tileHeight * TILE_SIZE;
        const sprite = getBuildingSprite(def.id, owner, def.tileWidth, def.tileHeight);
        ctx.save();
        ctx.globalAlpha = valid ? 0.72 : 0.42;
        ctx.drawImage(sprite.canvas, sx, sy, sw, sh);
        ctx.globalAlpha = 1;
        ctx.fillStyle = valid ? 'rgba(34, 197, 94, 0.25)' : 'rgba(239, 68, 68, 0.30)';
        ctx.strokeStyle = valid ? '#4ade80' : '#ef4444';
        ctx.lineWidth = 2.2;
        ctx.fillRect(sx, sy, sw, sh);
        ctx.strokeRect(sx, sy, sw, sh);
        ctx.font = 'bold 11px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = valid ? '#fde68a' : '#fca5a5';
        ctx.fillText(valid ? 'Emerge Exit (30s)' : 'Blocked', sx + sw / 2, sy - 6);
        ctx.restore();
      }
    } else if (this.commandMode === 'deconstructBuilding') {
      const selectedBeavers = this.getSelectedOwnedUnits().filter((u) => u.defId === 'm_beaver');
      const activeOwner = this.sim.isSandbox
        ? (selectedBeavers[0]?.owner ?? this.mySlot)
        : this.mySlot;
      const hoverB = this.sim.buildings.find((b) => {
        if (b.owner !== activeOwner) return false;
        return this.buildingContainsPoint(b, this.mouseWorldX, this.mouseWorldY);
      });
      if (hoverB) {
        const bdef = BUILDING_DEFS[hoverB.defId];
        const isLastHq =
          !this.sim.isSandbox &&
          Boolean(bdef?.isHq) &&
          this.sim.buildings.filter((x) => x.owner === activeOwner && BUILDING_DEFS[x.defId]?.isHq).length <= 1;
        const sx = hoverB.tx * TILE_SIZE;
        const sy = hoverB.ty * TILE_SIZE;
        const sw = bdef.tileWidth * TILE_SIZE;
        const sh = bdef.tileHeight * TILE_SIZE;
        ctx.save();
        ctx.fillStyle = isLastHq ? 'rgba(239, 68, 68, 0.35)' : 'rgba(250, 204, 21, 0.3)';
        ctx.strokeStyle = isLastHq ? '#ef4444' : '#facc15';
        ctx.lineWidth = 2.2;
        ctx.fillRect(sx, sy, sw, sh);
        ctx.strokeRect(sx, sy, sw, sh);
        if (!isLastHq && !this.sim.isSandbox) {
          const refund = hoverB.isComplete ? Math.round(bdef.mineralCost * 0.8) : bdef.mineralCost;
          ctx.font = 'bold 11px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillStyle = '#fde047';
          ctx.fillText(`+${refund}`, hoverB.x, sy - 5);
        }
        ctx.restore();
      }
    } else if (this.commandMode === 'bigWeb') {
      const readySpiders = this.getSelectedOwnedUnits().filter(
        (u) => u.defId === 'i_tarantula' && u.abilityTimer <= 0
      );
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.55)';
      ctx.lineWidth = 1.5;
      for (const sp of readySpiders) {
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 220, 0, Math.PI * 2);
        ctx.stroke();
      }
      const inRange = readySpiders.some(
        (sp) => Math.hypot(sp.x - this.mouseWorldX, sp.y - this.mouseWorldY) <= 220
      );
      ctx.setLineDash([]);
      ctx.fillStyle = inRange ? 'rgba(248, 250, 252, 0.16)' : 'rgba(239, 68, 68, 0.18)';
      ctx.strokeStyle = inRange ? '#f8fafc' : '#ef4444';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(this.mouseWorldX, this.mouseWorldY, 58, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else if (this.commandMode === 'stinkSpray') {
      const readySkunks = this.getSelectedOwnedUnits().filter(
        (u) => u.defId === 'm_skunk' && u.abilityTimer <= 0 && (u.disabledTimer ?? 0) <= 0
      );
      const sprayRange = 205;
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = 'rgba(132, 204, 22, 0.65)';
      ctx.lineWidth = 1.6;
      for (const sk of readySkunks) {
        ctx.beginPath();
        ctx.arc(sk.x, sk.y, sprayRange, 0, Math.PI * 2);
        ctx.stroke();
      }
      const inRange = readySkunks.some(
        (sk) => Math.hypot(sk.x - this.mouseWorldX, sk.y - this.mouseWorldY) <= sprayRange
      );
      ctx.setLineDash([]);
      ctx.fillStyle = inRange ? 'rgba(132, 204, 22, 0.22)' : 'rgba(239, 68, 68, 0.18)';
      ctx.strokeStyle = inRange ? '#a3e635' : '#ef4444';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(this.mouseWorldX, this.mouseWorldY, 66, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else if (this.commandMode === 'leapAttack') {
      const readyAnacondas = this.getSelectedOwnedUnits().filter(
        (u) => u.defId === 'r_anaconda' && u.abilityTimer <= 0 && !(u.leapTimer && u.leapTimer > 0)
      );
      const leapRange = 230;
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = 'rgba(163, 230, 53, 0.65)';
      ctx.lineWidth = 1.6;
      for (const ac of readyAnacondas) {
        ctx.beginPath();
        ctx.arc(ac.x, ac.y, leapRange, 0, Math.PI * 2);
        ctx.stroke();
      }
      const activeTeam = readyAnacondas[0]?.owner ?? this.mySlot;
      const hoverUnit = this.pickUnitAt(
        this.mouseWorldX,
        this.mouseWorldY,
        (u) =>
          !this.sim.areAllies(activeTeam, u.owner) &&
          u.hp > 0 &&
          !u.isBurrowed &&
          (this.sim.isSandbox || u.cloakTimer <= 0) &&
          (this.sim.isSandbox || this.sim.isPointVisibleToSlot(this.mySlot, u.x, u.y)),
        14
      );
      const hoverB = !hoverUnit
        ? this.getRenderBuildings().find((b) => {
            if (this.sim.areAllies(activeTeam, b.owner)) return false;
            const bdef = BUILDING_DEFS[b.defId];
            return (
              this.mouseWorldX >= b.tx * TILE_SIZE - 8 &&
              this.mouseWorldX <= (b.tx + bdef.tileWidth) * TILE_SIZE + 8 &&
              this.mouseWorldY >= b.ty * TILE_SIZE - 8 &&
              this.mouseWorldY <= (b.ty + bdef.tileHeight) * TILE_SIZE + 8
            );
          })
        : null;
      const hoverTarget = hoverUnit ?? hoverB;
      const inRangeConda = hoverTarget
        ? readyAnacondas.find((ac) => {
            if (hoverUnit) {
              return Math.hypot(hoverUnit.x - ac.x, hoverUnit.y - ac.y) - UNIT_DEFS[hoverUnit.defId].size <= leapRange;
            }
            const bdef = BUILDING_DEFS[hoverB!.defId];
            const px = Math.max(hoverB!.tx * TILE_SIZE, Math.min((hoverB!.tx + bdef.tileWidth) * TILE_SIZE, ac.x));
            const py = Math.max(hoverB!.ty * TILE_SIZE, Math.min((hoverB!.ty + bdef.tileHeight) * TILE_SIZE, ac.y));
            return Math.hypot(ac.x - px, ac.y - py) <= leapRange;
          })
        : null;

      ctx.setLineDash([]);
      if (hoverTarget) {
        const valid = Boolean(inRangeConda);
        const hoverY = hoverUnit ? this.getUnitVisualCenter(hoverUnit).y : hoverTarget.y;
        ctx.strokeStyle = valid ? '#a3e635' : '#ef4444';
        ctx.fillStyle = valid ? 'rgba(163, 230, 53, 0.22)' : 'rgba(239, 68, 68, 0.22)';
        ctx.lineWidth = 2.2;
        if (hoverUnit) {
          const r = UNIT_DEFS[hoverUnit.defId].size + 7;
          ctx.beginPath();
          ctx.arc(hoverUnit.x, hoverY, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else if (hoverB) {
          const bdef = BUILDING_DEFS[hoverB.defId];
          ctx.fillRect(hoverB.tx * TILE_SIZE - 4, hoverB.ty * TILE_SIZE - 4, bdef.tileWidth * TILE_SIZE + 8, bdef.tileHeight * TILE_SIZE + 8);
          ctx.strokeRect(hoverB.tx * TILE_SIZE - 4, hoverB.ty * TILE_SIZE - 4, bdef.tileWidth * TILE_SIZE + 8, bdef.tileHeight * TILE_SIZE + 8);
        }
        if (valid && inRangeConda) {
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(inRangeConda.x, inRangeConda.y);
          ctx.quadraticCurveTo(
            (inRangeConda.x + hoverTarget.x) * 0.5,
            (inRangeConda.y + hoverY) * 0.5 - 38,
            hoverTarget.x,
            hoverY
          );
          ctx.stroke();
        }
      } else {
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.75)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(this.mouseWorldX, this.mouseWorldY, 14, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    } else if (this.commandMode === 'silkShield') {
      const readyCats = this.getSelectedOwnedUnits().filter(
        (u) => u.defId === 'i_caterpillar' && u.abilityTimer <= 0 && !(u.cocoonTimer && u.cocoonTimer > 0)
      );
      const activeTeam = readyCats[0]?.owner ?? this.mySlot;
      ctx.save();
      const hoverB = this.sim.buildings.find((b) => {
        if (b.owner !== activeTeam) return false;
        const bdef = BUILDING_DEFS[b.defId];
        return (
          this.mouseWorldX >= b.tx * TILE_SIZE &&
          this.mouseWorldX <= (b.tx + bdef.tileWidth) * TILE_SIZE &&
          this.mouseWorldY >= b.ty * TILE_SIZE &&
          this.mouseWorldY <= (b.ty + bdef.tileHeight) * TILE_SIZE
        );
      });
      if (hoverB) {
        const bdef = BUILDING_DEFS[hoverB.defId];
        const invalidTarget = Boolean(bdef.isSilkTent) || (hoverB.silkShielded && hoverB.shield > 0);
        ctx.fillStyle = invalidTarget ? 'rgba(239, 68, 68, 0.22)' : 'rgba(248, 250, 252, 0.24)';
        ctx.strokeStyle = invalidTarget ? '#ef4444' : '#f8fafc';
        ctx.lineWidth = 2.2;
        ctx.fillRect(hoverB.tx * TILE_SIZE, hoverB.ty * TILE_SIZE, bdef.tileWidth * TILE_SIZE, bdef.tileHeight * TILE_SIZE);
        ctx.strokeRect(hoverB.tx * TILE_SIZE, hoverB.ty * TILE_SIZE, bdef.tileWidth * TILE_SIZE, bdef.tileHeight * TILE_SIZE);
        ctx.font = 'bold 11px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = invalidTarget ? '#fca5a5' : '#f8fafc';
        ctx.fillText(
          bdef.isSilkTent
            ? 'Cannot shield Silk Tent'
            : hoverB.silkShielded && hoverB.shield > 0
            ? 'Already Silk-Shielded!'
            : '+200 Silk Shield (Walks to spin)',
          hoverB.x,
          hoverB.ty * TILE_SIZE - 6
        );
      }
      ctx.restore();
    } else if (this.commandMode === 'silkTent') {
      const readyCats = this.getSelectedOwnedUnits().filter(
        (u) => u.defId === 'i_caterpillar' && (u.ability2Timer ?? 0) <= 0 && !(u.cocoonTimer && u.cocoonTimer > 0)
      );
      const activeTeam = readyCats[0]?.owner ?? this.mySlot;
      const tx = Math.floor(this.mouseWorldX / TILE_SIZE - 1);
      const ty = Math.floor(this.mouseWorldY / TILE_SIZE - 1);
      const cx = (tx + 1.5) * TILE_SIZE;
      const cy = (ty + 1.5) * TILE_SIZE;
      const check = this.sim.canPlaceSilkTentAt(activeTeam, tx, ty);

      ctx.save();
      ctx.fillStyle = check.valid ? 'rgba(248, 250, 252, 0.22)' : 'rgba(239, 68, 68, 0.22)';
      ctx.strokeStyle = check.valid ? '#f8fafc' : '#ef4444';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy + 4, 50, 50 * 0.86, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = check.valid ? 'rgba(134, 239, 172, 0.72)' : 'rgba(252, 165, 165, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(tx * TILE_SIZE, ty * TILE_SIZE, TILE_SIZE * 3, TILE_SIZE * 3);
      ctx.setLineDash([]);

      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = check.valid ? '#f8fafc' : '#fca5a5';
      ctx.fillText(
        check.valid
          ? 'Silk Tent: shields ground allies inside from ranged fire'
          : (check.reason ?? 'Cannot pitch Silk Tent here'),
        cx,
        ty * TILE_SIZE - 10
      );
      ctx.restore();
    } else if (this.commandMode === 'powderNectar') {
      const readyBfs = this.getSelectedOwnedUnits().filter(
        (u) => u.defId === 'i_butterfly' && u.abilityTimer <= 0 && (u.disabledTimer ?? 0) <= 0
      );
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.65)';
      ctx.lineWidth = 1.6;
      for (const bf of readyBfs) {
        ctx.beginPath();
        ctx.arc(bf.x, bf.y, 240, 0, Math.PI * 2);
        ctx.stroke();
      }
      const inRange = readyBfs.some(
        (bf) => Math.hypot(bf.x - this.mouseWorldX, bf.y - this.mouseWorldY) <= 240
      );
      ctx.setLineDash([]);
      ctx.fillStyle = inRange ? 'rgba(250, 204, 21, 0.20)' : 'rgba(239, 68, 68, 0.18)';
      ctx.strokeStyle = inRange ? '#fde047' : '#ef4444';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(this.mouseWorldX, this.mouseWorldY, 95, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else if (this.commandMode === 'butterflyDaze') {
      const readyBfs = this.getSelectedOwnedUnits().filter(
        (u) =>
          u.defId === 'i_butterfly' &&
          (u.ability2Timer ?? 0) <= 0 &&
          (u.disabledTimer ?? 0) <= 0 &&
          !this.sim.isButterflyDazeLocked(u)
      );
      const activeTeam = readyBfs[0]?.owner ?? this.mySlot;
      ctx.save();
      const hoverUnit = this.pickUnitAt(
        this.mouseWorldX,
        this.mouseWorldY,
        (u) =>
          !this.sim.areAllies(activeTeam, u.owner) &&
          u.hp > 0 &&
          !u.isBurrowed &&
          (this.sim.isSandbox || u.cloakTimer <= 0) &&
          (this.sim.isSandbox || this.sim.isPointVisibleToSlot(this.mySlot, u.x, u.y)),
        14
      );
      if (hoverUnit) {
        const isImmune =
          hoverUnit.defId === 'r_trex' || hoverUnit.defId === 'm_mammoth' || hoverUnit.defId === 'i_queen';
        const canDaze = !isImmune && readyBfs.length > 0;
        const hy = this.getUnitVisualCenter(hoverUnit).y;
        const r = UNIT_DEFS[hoverUnit.defId].size + 8;
        ctx.fillStyle = canDaze ? 'rgba(244, 114, 182, 0.25)' : 'rgba(239, 68, 68, 0.25)';
        ctx.strokeStyle = canDaze ? '#f472b6' : '#ef4444';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(hoverUnit.x, hy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.font = 'bold 11px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = canDaze ? '#f9a8d4' : '#fca5a5';
        ctx.fillText(isImmune ? 'Immune' : 'Daze (8s)', hoverUnit.x, hy - r - 6);
      } else {
        ctx.strokeStyle = 'rgba(244, 114, 182, 0.75)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(this.mouseWorldX, this.mouseWorldY, 14, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    } else if (this.commandMode === 'sandboxSpawn' && this.sandboxSpawnTarget) {
      const target = this.sandboxSpawnTarget;
      const teamCol = PLAYER_COLORS[target.team].hex;
      if (target.kind === 'building') {
        const def = BUILDING_DEFS[target.defId];
        if (def) {
          if (this.isWallOrGate(def.id)) {
            const curTx = Math.max(0, Math.min(this.mapTiles - 1, Math.floor(this.mouseWorldX / TILE_SIZE)));
            const curTy = Math.max(0, Math.min(this.mapTiles - 1, Math.floor(this.mouseWorldY / TILE_SIZE)));
            const tilesToRender =
              this.isWallDragging && this.wallDragTiles.length > 0
                ? this.wallDragTiles
                : [{ tx: curTx, ty: curTy, orientation: this.getPreviewWallOrientation(target.team, def.id, curTx, curTy) }];
            for (const tile of tilesToRender) {
              const valid = this.sim.canSandboxPlaceBuilding(def.id, tile.tx, tile.ty, target.team);
              const sx = tile.tx * TILE_SIZE;
              const sy = tile.ty * TILE_SIZE;
              const pose =
                def.id === 'm_wall'
                  ? this.getWallAutoPose(target.team, tile.tx, tile.ty, tile.orientation, tilesToRender)
                  : tile.orientation === 'v'
                  ? 'gate_v'
                  : 'gate_h';
              const sprite = getBuildingSprite(def.id, target.team, def.tileWidth, def.tileHeight, pose);
              ctx.save();
              ctx.globalAlpha = 0.68;
              ctx.drawImage(sprite.canvas, sx, sy, TILE_SIZE, TILE_SIZE);
              ctx.globalAlpha = 1;
              ctx.fillStyle = valid ? 'rgba(34, 197, 94, 0.24)' : 'rgba(239, 68, 68, 0.28)';
              ctx.strokeStyle = valid ? '#4ade80' : '#ef4444';
              ctx.lineWidth = 2.4;
              ctx.fillRect(sx, sy, TILE_SIZE, TILE_SIZE);
              ctx.strokeRect(sx + 0.5, sy + 0.5, TILE_SIZE - 1, TILE_SIZE - 1);
              ctx.restore();
            }
          } else {
            const tx = Math.floor(this.mouseWorldX / TILE_SIZE - def.tileWidth / 2 + 0.5);
            const ty = Math.floor(this.mouseWorldY / TILE_SIZE - def.tileHeight / 2 + 0.5);
            const valid = this.sim.canSandboxPlaceBuilding(def.id, tx, ty, target.team);
            const sx = tx * TILE_SIZE;
            const sy = ty * TILE_SIZE;
            const sw = def.tileWidth * TILE_SIZE;
            const sh = def.tileHeight * TILE_SIZE;
            const sprite = getBuildingSprite(def.id, target.team, def.tileWidth, def.tileHeight);
            ctx.save();
            ctx.globalAlpha = 0.65;
            ctx.drawImage(sprite.canvas, sx, sy, sw, sh);
            ctx.globalAlpha = 1;
            ctx.fillStyle = valid ? 'rgba(34, 197, 94, 0.18)' : 'rgba(239, 68, 68, 0.28)';
            ctx.strokeStyle = valid ? teamCol : '#ef4444';
            ctx.lineWidth = 2;
            ctx.fillRect(sx, sy, sw, sh);
            ctx.strokeRect(sx, sy, sw, sh);
            ctx.restore();
          }
        }
      } else {
        const def = UNIT_DEFS[target.defId];
        if (def) {
          const sprite = getUnitSprite(def.id, target.team, 0, 'S');
          const previewScale =
            def.race === 'reptiles'
              ? def.id === 'r_trex'
                ? 3.45
                : def.id === 'r_komodo'
                ? 2.28
                : def.id === 'r_tortoise'
                ? 2.18
                : def.id === 'r_anaconda'
                ? 2.24
                : def.id === 'r_devil'
                ? 1.88
                : def.id === 'r_croc'
                ? 1.82
                : def.id === 'r_chameleon'
                ? 1.90
                : def.id === 'r_cobra'
                ? 1.44
                : 1.34
              : def.race === 'mammals'
              ? def.id === 'm_mammoth'
                ? 3.68
                : def.id === 'm_elephant'
                ? 2.52
                : def.id === 'm_rhino'
                ? 2.42
                : def.id === 'm_porcupine'
                ? 2.14
                : def.id === 'm_wolf'
                ? 2.02
                : def.id === 'm_monkey'
                ? 1.92
                : def.id === 'm_skunk'
                ? 1.82
                : def.id === 'm_mole'
                ? 1.64
                : def.id === 'm_bat'
                ? 1.64
                : def.id === 'm_beaver'
                ? 1.58
                : 1.44
              : 2.0;
          const pw = Math.round(sprite.w * previewScale);
          const ph = Math.round(sprite.h * previewScale);
          ctx.save();
          ctx.globalAlpha = 0.72;
          ctx.drawImage(
            sprite.canvas,
            Math.round(this.mouseWorldX - pw / 2),
            Math.round(this.mouseWorldY - ph / 2 - (def.isFlyer ? 10 : 0)),
            pw,
            ph
          );
          ctx.globalAlpha = 0.95;
          ctx.strokeStyle = teamCol;
          ctx.lineWidth = 2;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.ellipse(this.mouseWorldX, this.mouseWorldY + 3, def.size + 4, (def.size + 4) * 0.65, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    ctx.restore();

    // 11. Screen-space Box Selection Marquee
    if (this.isBoxSelecting) {
      const x = Math.min(this.boxStartX, this.mouseScreenX);
      const y = Math.min(this.boxStartY, this.mouseScreenY);
      const bw = Math.abs(this.mouseScreenX - this.boxStartX);
      const bh = Math.abs(this.mouseScreenY - this.boxStartY);
      ctx.fillStyle = 'rgba(34, 197, 94, 0.14)';
      ctx.strokeStyle = '#4ade80';
      ctx.lineWidth = 1.5;
      ctx.fillRect(x, y, bw, bh);
      ctx.strokeRect(x, y, bw, bh);
    }

    // 11b. Animated Tutorial World-Space Arrow / Direction Beacon
    const tutTarget = this.getTutorialWorldTarget();
    if (tutTarget) {
      const rect = this.mainCanvas.getBoundingClientRect();
      const sx = (tutTarget.x - this.camX) * this.zoom;
      const sy = (tutTarget.y - this.camY) * this.zoom;
      const bob = Math.sin(this.tutorialBaseAnimTime * 5.2) * 8;
      const accent = tutTarget.color ?? '#fbd85d';
      const maxPlayY = rect.height - 180;
      const onScreen = sx >= 28 && sx <= rect.width - 28 && sy >= 56 && sy <= maxPlayY;

      ctx.save();
      if (onScreen) {
        const ax = sx;
        const ay = sy - 14 + bob;
        // Glowing pulsing ring around target spot
        ctx.strokeStyle = accent;
        ctx.globalAlpha = 0.6 + 0.3 * Math.sin(this.tutorialBaseAnimTime * 6);
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(sx, sy + 28 * this.zoom * 0.55, 18 + Math.sin(this.tutorialBaseAnimTime * 5) * 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;

        // Bold downward arrow pointer
        ctx.fillStyle = accent;
        ctx.strokeStyle = '#1b1408';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(ax, ay + 18);
        ctx.lineTo(ax - 15, ay - 2);
        ctx.lineTo(ax - 6, ay - 2);
        ctx.lineTo(ax - 6, ay - 26);
        ctx.lineTo(ax + 6, ay - 26);
        ctx.lineTo(ax + 6, ay - 2);
        ctx.lineTo(ax + 15, ay - 2);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Crisp pill label above arrow
        ctx.font = 'bold 12px sans-serif';
        const tw = ctx.measureText(tutTarget.label).width;
        const lw = tw + 16;
        const lx = ax - lw / 2;
        const ly = ay - 52;
        ctx.fillStyle = 'rgba(20,16,9,0.94)';
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(lx, ly, lw, 22, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = accent;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tutTarget.label, ax, ly + 11.5);
      } else if (tutTarget.isDirectionOnly) {
        // Clamp directional indicator to screen edge pointing toward top-right Insect base
        const cx = rect.width * 0.5;
        const cy = Math.max(90, maxPlayY * 0.5);
        const angle = Math.atan2(sy - cy, sx - cx);
        const padX = Math.max(60, rect.width * 0.5 - 64);
        const padY = Math.max(60, maxPlayY * 0.5 - 72);
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const scale = Math.min(
          Math.abs(cos) > 0.001 ? padX / Math.abs(cos) : Infinity,
          Math.abs(sin) > 0.001 ? padY / Math.abs(sin) : Infinity
        );
        const ex = cx + cos * scale;
        const ey = cy + sin * scale;

        ctx.translate(ex, ey);
        ctx.rotate(angle);
        ctx.fillStyle = accent;
        ctx.strokeStyle = '#1b1408';
        ctx.lineWidth = 2.5;
        const push = Math.sin(this.tutorialBaseAnimTime * 5) * 4;
        ctx.beginPath();
        ctx.moveTo(18 + push, 0);
        ctx.lineTo(-8 + push, -12);
        ctx.lineTo(-4 + push, 0);
        ctx.lineTo(-8 + push, 12);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.rotate(-angle);
        ctx.font = 'bold 11px sans-serif';
        ctx.fillStyle = '#fecaca';
        ctx.strokeStyle = '#000';
        ctx.lineWidth = 3;
        ctx.textAlign = 'center';
        ctx.strokeText('ENEMY BASE', 0, 22);
        ctx.fillText('ENEMY BASE', 0, 22);
      }
      ctx.restore();
    }

    // 12. Render Pixel Minimap
    this.renderMinimap();
  }

  private isWallOrGate(defId: string | null): boolean {
    return defId === 'm_wall' || defId === 'm_gate';
  }

  private hasWallOrGateAt(
    owner: PlayerSlot,
    tx: number,
    ty: number,
    extraTiles?: Array<{ tx: number; ty: number }>
  ): boolean {
    if (
      this.sim.buildings.some(
        (b) => b.owner === owner && (b.defId === 'm_wall' || b.defId === 'm_gate') && b.tx === tx && b.ty === ty
      )
    ) {
      return true;
    }
    for (const u of this.sim.units) {
      if (u.owner !== owner || u.hp <= 0) continue;
      if (
        u.pendingBuildSite &&
        (u.pendingBuildSite.defId === 'm_wall' || u.pendingBuildSite.defId === 'm_gate') &&
        u.pendingBuildSite.tx === tx &&
        u.pendingBuildSite.ty === ty
      ) {
        return true;
      }
      if (
        u.buildQueue.some(
          (q) => (q.defId === 'm_wall' || q.defId === 'm_gate') && q.tx === tx && q.ty === ty
        )
      ) {
        return true;
      }
    }
    if (extraTiles?.some((t) => t.tx === tx && t.ty === ty)) {
      return true;
    }
    return false;
  }

  private getSilkShieldOverlay(spriteCanvas: HTMLCanvasElement, key: string): HTMLCanvasElement {
    const cached = this.silkOverlayCache.get(key);
    if (cached) return cached;
    const c = document.createElement('canvas');
    c.width = spriteCanvas.width;
    c.height = spriteCanvas.height;
    const sctx = c.getContext('2d')!;
    sctx.drawImage(spriteCanvas, 0, 0);
    sctx.globalCompositeOperation = 'source-atop';

    // Milky translucent silk cocoon coating locked to the exact building pixels
    sctx.fillStyle = 'rgba(241, 245, 249, 0.48)';
    sctx.fillRect(0, 0, c.width, c.height);

    // Tightly woven criss-cross silk threads following building contours
    const step = Math.max(5, Math.round(Math.min(c.width, c.height) * 0.085));
    sctx.lineCap = 'round';
    sctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    sctx.lineWidth = Math.max(1.2, c.width * 0.015);
    for (let i = -c.height; i < c.width + c.height; i += step) {
      sctx.beginPath();
      sctx.moveTo(i, 0);
      sctx.quadraticCurveTo(i + c.height * 0.42, c.height * 0.48, i + c.height * 0.82, c.height);
      sctx.stroke();
    }
    sctx.strokeStyle = 'rgba(226, 232, 240, 0.62)';
    sctx.lineWidth = Math.max(1.0, c.width * 0.012);
    for (let i = -c.height; i < c.width + c.height; i += step) {
      sctx.beginPath();
      sctx.moveTo(i + c.height * 0.82, 0);
      sctx.quadraticCurveTo(i + c.height * 0.4, c.height * 0.52, i, c.height);
      sctx.stroke();
    }

    // Horizontal silk binding bands across structure body
    sctx.strokeStyle = 'rgba(248, 250, 252, 0.65)';
    sctx.lineWidth = Math.max(1.1, c.height * 0.014);
    for (let y = Math.round(c.height * 0.2); y < c.height * 0.9; y += Math.max(6, Math.round(c.height * 0.16))) {
      sctx.beginPath();
      sctx.moveTo(0, y);
      sctx.quadraticCurveTo(c.width * 0.5, y + 3, c.width, y);
      sctx.stroke();
    }

    sctx.globalCompositeOperation = 'source-over';
    this.silkOverlayCache.set(key, c);
    return c;
  }

  private getGoldenTintOverlay(spriteCanvas: HTMLCanvasElement, key: string): HTMLCanvasElement {
    const cached = this.goldenTintCache.get(key);
    if (cached) return cached;
    if (this.goldenTintCache.size >= 600) {
      this.goldenTintCache.clear();
    }
    const c = document.createElement('canvas');
    c.width = spriteCanvas.width;
    c.height = spriteCanvas.height;
    const gctx = c.getContext('2d')!;
    gctx.drawImage(spriteCanvas, 0, 0);
    gctx.globalCompositeOperation = 'source-atop';

    // Slight golden Powder Nectar tint strictly locked to the unit's sprite silhouette
    gctx.fillStyle = 'rgba(253, 224, 71, 0.28)';
    gctx.fillRect(0, 0, c.width, c.height);

    // Subtle sunlit golden diagonal gleam across the body
    const gleam = gctx.createLinearGradient(0, 0, c.width, c.height);
    gleam.addColorStop(0, 'rgba(254, 249, 195, 0)');
    gleam.addColorStop(0.42, 'rgba(254, 249, 195, 0.36)');
    gleam.addColorStop(0.58, 'rgba(253, 224, 71, 0.18)');
    gleam.addColorStop(1, 'rgba(254, 249, 195, 0)');
    gctx.fillStyle = gleam;
    gctx.fillRect(0, 0, c.width, c.height);

    gctx.globalCompositeOperation = 'source-over';
    this.goldenTintCache.set(key, c);
    return c;
  }

  private getVeteranCrownCanvas(): HTMLCanvasElement {
    if (this.veteranCrownCanvas) return this.veteranCrownCanvas;
    const c = document.createElement('canvas');
    c.width = 13;
    c.height = 9;
    const cctx = c.getContext('2d')!;
    const px = (x: number, y: number, w: number, h: number, color: string) => {
      cctx.fillStyle = color;
      cctx.fillRect(x, y, w, h);
    };
    // Dark outline silhouette
    px(0, 2, 3, 6, '#1c1917');
    px(5, 0, 3, 5, '#1c1917');
    px(10, 2, 3, 6, '#1c1917');
    px(1, 3, 11, 6, '#1c1917');
    // Prongs & golden band
    px(1, 3, 1, 2, '#fde047');
    px(6, 1, 1, 3, '#fde047');
    px(11, 3, 1, 2, '#fde047');
    px(2, 4, 2, 3, '#facc15');
    px(4, 3, 5, 4, '#facc15');
    px(9, 4, 2, 3, '#facc15');
    px(1, 5, 11, 3, '#eab308');
    px(2, 7, 9, 1, '#ca8a04');
    // Bright gold highlights & jewels
    px(1, 2, 1, 1, '#fef9c3');
    px(6, 0, 1, 1, '#fef9c3');
    px(11, 2, 1, 1, '#fef9c3');
    px(6, 5, 1, 2, '#ef4444');
    px(3, 6, 1, 1, '#fef08a');
    px(9, 6, 1, 1, '#fef08a');
    this.veteranCrownCanvas = c;
    return c;
  }

  private getUnitCrownAnchor(
    u: Unit,
    unitSize: number,
    drawX: number,
    drawY: number,
    dw: number,
    dh: number,
    visAngle: number
  ): { hx: number; hy: number; crownScale: number } {
    const cosA = Math.cos(visAngle);
    const sinA = Math.sin(visAngle);
    const isSiegedTortoise = u.defId === 'r_tortoise' && u.siegeState === 'sieged';
    const isQuadrupedOrLong =
      u.defId === 'i_scorpion' ||
      u.defId === 'i_centipede' ||
      u.defId === 'r_croc' ||
      u.defId === 'r_komodo' ||
      u.defId === 'r_devil' ||
      u.defId === 'r_tortoise' ||
      u.defId === 'r_anaconda' ||
      u.defId === 'm_beaver' ||
      u.defId === 'm_mole' ||
      u.defId === 'm_skunk' ||
      u.defId === 'm_wolf' ||
      u.defId === 'm_rhino' ||
      u.defId === 'm_elephant';

    let hx = drawX;
    let hy = drawY - dh * 0.31;
    if (isSiegedTortoise) {
      hx = drawX;
      hy = drawY - dh * 0.28;
    } else if (isQuadrupedOrLong) {
      const fwd =
        u.defId === 'r_croc' || u.defId === 'r_komodo' || u.defId === 'm_wolf' || u.defId === 'm_rhino'
          ? 0.23
          : u.defId === 'm_elephant'
          ? 0.21
          : 0.18;
      hx = drawX + cosA * dw * fwd;
      hy = drawY - dh * (0.26 - sinA * 0.08);
    } else {
      const fwd = u.defId === 'i_mantis' ? 0.14 : u.defId === 'r_cobra' ? 0.08 : 0.06;
      const up = u.defId === 'r_cobra' ? 0.34 : u.defId === 'm_bat' ? 0.28 : 0.31;
      hx = drawX + cosA * dw * fwd;
      hy = drawY - dh * up + sinA * dh * 0.05;
    }

    const crownScale = Math.max(0.72, Math.min(1.22, 0.66 + unitSize * 0.022));
    return { hx, hy, crownScale };
  }

  private drawVeteranCrown(
    ctx: CanvasRenderingContext2D,
    hx: number,
    hy: number,
    crownScale: number,
    alpha: number
  ) {
    const crown = this.getVeteranCrownCanvas();
    const cw = Math.max(8, Math.round(crown.width * crownScale));
    const ch = Math.max(6, Math.round(crown.height * crownScale));
    ctx.save();
    if (alpha < 1) ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(crown, Math.round(hx - cw * 0.5), Math.round(hy - ch), cw, ch);
    ctx.restore();
  }

  private buildingContainsPoint(b: Building, wx: number, wy: number, pad = 0): boolean {
    if (b.defId === 'i_silk_tent') {
      return Math.hypot(wx - b.x, wy - b.y) <= 50 + pad;
    }
    const def = BUILDING_DEFS[b.defId];
    return (
      wx >= b.tx * TILE_SIZE - pad &&
      wx <= (b.tx + def.tileWidth) * TILE_SIZE + pad &&
      wy >= b.ty * TILE_SIZE - pad &&
      wy <= (b.ty + def.tileHeight) * TILE_SIZE + pad
    );
  }

  private getWallAutoPose(
    owner: PlayerSlot,
    tx: number,
    ty: number,
    fallbackOri: 'h' | 'v' = 'h',
    extraTiles?: Array<{ tx: number; ty: number }>
  ): string {
    const n = this.hasWallOrGateAt(owner, tx, ty - 1, extraTiles) ? '1' : '0';
    const e = this.hasWallOrGateAt(owner, tx + 1, ty, extraTiles) ? '1' : '0';
    const s = this.hasWallOrGateAt(owner, tx, ty + 1, extraTiles) ? '1' : '0';
    const w = this.hasWallOrGateAt(owner, tx - 1, ty, extraTiles) ? '1' : '0';
    const mask = `${n}${e}${s}${w}`;
    if (mask === '0000') {
      return fallbackOri === 'v' ? 'wall_1010' : 'wall_0101';
    }
    return `wall_${mask}`;
  }

  private hasGateAt(
    owner: PlayerSlot,
    tx: number,
    ty: number,
    ori: 'h' | 'v',
    extraGateTiles?: Array<{ tx: number; ty: number; orientation?: 'h' | 'v' }>
  ): boolean {
    if (
      this.sim.buildings.some(
        (b) =>
          b.owner === owner &&
          b.defId === 'm_gate' &&
          b.tx === tx &&
          b.ty === ty &&
          this.getGateOrientation(owner, b.tx, b.ty, b.orientation, extraGateTiles) === ori
      )
    ) {
      return true;
    }
    for (const u of this.sim.units) {
      if (u.owner !== owner || u.hp <= 0) continue;
      if (
        u.pendingBuildSite &&
        u.pendingBuildSite.defId === 'm_gate' &&
        u.pendingBuildSite.tx === tx &&
        u.pendingBuildSite.ty === ty &&
        this.getGateOrientation(owner, tx, ty, u.pendingBuildSite.orientation, extraGateTiles) === ori
      ) {
        return true;
      }
      if (
        u.buildQueue.some(
          (q) =>
            q.defId === 'm_gate' &&
            q.tx === tx &&
            q.ty === ty &&
            this.getGateOrientation(owner, tx, ty, q.orientation, extraGateTiles) === ori
        )
      ) {
        return true;
      }
    }
    if (
      extraGateTiles?.some(
        (t) => t.tx === tx && t.ty === ty && (t.orientation ?? ori) === ori
      )
    ) {
      return true;
    }
    return false;
  }

  private getGatePose(
    owner: PlayerSlot,
    tx: number,
    ty: number,
    ori: 'h' | 'v',
    suffix: '' | '_base' | '_top',
    extraGateTiles?: Array<{ tx: number; ty: number; orientation?: 'h' | 'v' }>
  ): string {
    const prev =
      ori === 'h'
        ? this.hasGateAt(owner, tx - 1, ty, 'h', extraGateTiles)
        : this.hasGateAt(owner, tx, ty - 1, 'v', extraGateTiles);
    const next =
      ori === 'h'
        ? this.hasGateAt(owner, tx + 1, ty, 'h', extraGateTiles)
        : this.hasGateAt(owner, tx, ty + 1, 'v', extraGateTiles);
    return `gate_${ori}_${prev ? '1' : '0'}${next ? '1' : '0'}${suffix}`;
  }

  private getGateOrientation(
    owner: PlayerSlot,
    tx: number,
    ty: number,
    explicitOri?: 'h' | 'v',
    extraTiles?: Array<{ tx: number; ty: number }>
  ): 'h' | 'v' {
    if (explicitOri === 'h' || explicitOri === 'v') return explicitOri;
    const hasNS =
      this.hasWallOrGateAt(owner, tx, ty - 1, extraTiles) ||
      this.hasWallOrGateAt(owner, tx, ty + 1, extraTiles);
    const hasEW =
      this.hasWallOrGateAt(owner, tx - 1, ty, extraTiles) ||
      this.hasWallOrGateAt(owner, tx + 1, ty, extraTiles);
    if (hasNS && !hasEW) return 'v';
    if (hasEW && !hasNS) return 'h';
    return this.wallBuildOrientation;
  }

  private getPreviewWallOrientation(
    owner: PlayerSlot,
    defId: string,
    tx: number,
    ty: number
  ): 'h' | 'v' {
    if (!this.wallOrientationManual) {
      if (defId === 'm_gate') {
        const existingWall = this.sim.getFriendlyWallAt(owner, tx, ty);
        if (existingWall?.orientation) return existingWall.orientation;
      }
      const hasNS =
        this.hasWallOrGateAt(owner, tx, ty - 1) || this.hasWallOrGateAt(owner, tx, ty + 1);
      const hasEW =
        this.hasWallOrGateAt(owner, tx - 1, ty) || this.hasWallOrGateAt(owner, tx + 1, ty);
      if (hasNS && !hasEW) return 'v';
      if (hasEW && !hasNS) return 'h';
    }
    return this.wallBuildOrientation;
  }

  private canPlaceBuildingAtClient(
    defId: string,
    tx: number,
    ty: number,
    ignoreUnits = false
  ): boolean {
    if (!this.isOnline) {
      const selectedOwned = this.getSelectedOwnedUnits();
      const builders = selectedOwned.filter(
        (u) => UNIT_DEFS[u.defId]?.isWorker && !UNIT_DEFS[u.defId]?.cannotBuild
      );
      const originOwner =
        ignoreUnits && this.pendingTunnelOriginId != null
          ? this.sim.buildings.find((b) => b.id === this.pendingTunnelOriginId)?.owner
          : undefined;
      const owner = originOwner ?? (this.sim.isSandbox ? (builders[0]?.owner ?? this.mySlot) : this.mySlot);
      const ignoreIds = new Set(
        builders.filter((w) => w.owner === owner).map((w) => w.id)
      );
      return this.sim.canPlaceBuildingAt(
        owner,
        defId,
        tx,
        ty,
        ignoreIds.size > 0 ? ignoreIds : undefined,
        false,
        undefined,
        ignoreUnits
      );
    }
    const def = BUILDING_DEFS[defId];
    if (!def) return false;
    const existingCount =
      this.sim.buildings.filter((b) => b.owner === this.mySlot && b.defId === def.id).length +
      this.sim.units.reduce(
        (sum, u) =>
          u.owner !== this.mySlot
            ? sum
            : sum +
              (u.pendingBuildSite?.defId === def.id ? 1 : 0) +
              u.buildQueue.filter((q) => q.defId === def.id).length,
        0
      );
    if (def.maxCount && existingCount >= def.maxCount) {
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
            defId === 'm_gate' && Boolean(this.sim.getFriendlyWallAt(this.mySlot, tx + dx, ty + dy));
          if (!canConvertWall) return false;
        }
        for (const b of this.sim.buildings) {
          if (defId === 'm_gate' && b.owner === this.mySlot && b.defId === 'm_wall') continue;
          const bdef = BUILDING_DEFS[b.defId];
          if (
            tx + dx >= b.tx &&
            tx + dx < b.tx + bdef.tileWidth &&
            ty + dy >= b.ty &&
            ty + dy < b.ty + bdef.tileHeight
          ) {
            return false;
          }
        }
      }
    }
    if (this.sim.isHqTooCloseToBerries(defId, tx, ty)) {
      return false;
    }
    for (const u of this.sim.units) {
      if (u.owner !== this.mySlot) continue;
      const sites = [
        ...(u.pendingBuildSite ? [u.pendingBuildSite] : []),
        ...u.buildQueue,
      ];
      for (const site of sites) {
        const sdef = BUILDING_DEFS[site.defId];
        if (!sdef) continue;
        const overlapX = tx < site.tx + sdef.tileWidth && tx + def.tileWidth > site.tx;
        const overlapY = ty < site.ty + sdef.tileHeight && ty + def.tileHeight > site.ty;
        if (overlapX && overlapY) return false;
      }
    }
    return true;
  }

  private canSplatterOnTilePixel(worldX: number, worldY: number, wavyRock = false): 'ground' | 'wall' | 'hidden' {
    const tx = Math.floor(worldX / TILE_SIZE);
    const ty = Math.floor(worldY / TILE_SIZE);
    const tiles = this.mapTiles;
    if (tx < 0 || ty < 0 || tx >= tiles || ty >= tiles) return 'hidden';
    if (this.map.tiles[ty * tiles + tx] !== 2) return 'ground';

    const lx = worldX - tx * TILE_SIZE;
    const ly = worldY - ty * TILE_SIZE;
    const hasN = ty > 0 && this.map.tiles[(ty - 1) * tiles + tx] === 2;
    const hasS = ty < tiles - 1 && this.map.tiles[(ty + 1) * tiles + tx] === 2;
    const hasW = tx > 0 && this.map.tiles[ty * tiles + (tx - 1)] === 2;
    const hasE = tx < tiles - 1 && this.map.tiles[ty * tiles + (tx + 1)] === 2;

    const jitter = wavyRock ? Math.sin(worldX * 0.42 + worldY * 0.31) * 1.4 : 0;
    if (!hasS && ly >= TILE_SIZE - 10 + jitter) return 'wall';
    if (!hasW && lx <= 5 + jitter) return 'wall';
    if (!hasE && lx >= TILE_SIZE - 5 - jitter) return 'wall';
    if (!hasN && ly <= 3 + jitter) return 'wall';
    return 'hidden';
  }

  private drawBloodSplatter(
    ctx: CanvasRenderingContext2D,
    s: GroundScorch,
    palette: 'yellow' | 'crimson' | 'dark_crimson' | 'dung' = 'yellow'
  ) {
    const age = Math.max(0, s.maxLife - s.life);
    const burst = Math.min(1, age / 0.24);
    const grow = 1 - Math.pow(1 - burst, 3);
    const fade = Math.min(1, s.life / 1.5);
    if (fade <= 0.01) return;

    const cell = 1.5;
    const ox = Math.round(s.x / cell) * cell;
    const oy = Math.round(s.y / cell) * cell;
    const baseSeed = s.seed ?? (Math.floor(s.x * 97 + s.y * 53) || 1);
    const cacheKey =
      palette === 'crimson'
        ? (baseSeed ^ 0x51a7f3) >>> 0
        : palette === 'dark_crimson'
        ? (baseSeed ^ 0x9e3779) >>> 0
        : palette === 'dung'
        ? (baseSeed ^ 0x3d7c1b) >>> 0
        : baseSeed;

    let cached = this.splatterCache.get(cacheKey);
    if (!cached) {
      cached = this.buildBloodSplatter(ox, oy, s.radius, baseSeed, palette);
      if (this.splatterCache.size > 180) {
        const activeSeeds = new Set<number>();
        for (const sc of this.sim.scorches) {
          if (sc.seed) {
            activeSeeds.add(sc.seed);
            activeSeeds.add((sc.seed ^ 0x51a7f3) >>> 0);
            activeSeeds.add((sc.seed ^ 0x9e3779) >>> 0);
            activeSeeds.add((sc.seed ^ 0x3d7c1b) >>> 0);
          }
        }
        for (const k of this.splatterCache.keys()) {
          if (!activeSeeds.has(k)) this.splatterCache.delete(k);
        }
      }
      this.splatterCache.set(cacheKey, cached);
    }

    ctx.save();
    ctx.globalAlpha = fade;
    if (grow >= 0.999) {
      ctx.drawImage(cached.canvas, cached.ox, cached.oy, cached.w, cached.h);
    } else {
      const sc = 0.42 + 0.58 * grow;
      ctx.translate(ox, oy);
      ctx.scale(sc, sc);
      ctx.drawImage(cached.canvas, cached.ox - ox, cached.oy - oy, cached.w, cached.h);
    }
    ctx.restore();
  }

  private drawEggSplatter(ctx: CanvasRenderingContext2D, s: GroundScorch) {
    const age = Math.max(0, s.maxLife - s.life);
    const burst = Math.min(1, age / 0.16);
    const grow = 1 - Math.pow(1 - burst, 3);
    const fade = Math.min(1, s.life / 1.5);
    if (fade <= 0.01) return;

    let state = ((s.seed ?? Math.floor(s.x * 73 + s.y * 41)) >>> 0) || 1;
    const rand = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };

    const r = s.radius;
    const sc = 0.45 + 0.55 * grow;

    ctx.save();
    ctx.globalAlpha = fade;
    ctx.translate(s.x, s.y);
    ctx.scale(sc, sc);

    // Subtle blast scorch halo underneath
    ctx.fillStyle = 'rgba(41, 21, 9, 0.28)';
    ctx.beginPath();
    ctx.ellipse(0, 1, r * 1.05, r * 0.74, 0, 0, Math.PI * 2);
    ctx.fill();

    // Irregular translucent egg-white (albumen) puddle + radiating splatter drops
    ctx.fillStyle = 'rgba(255, 251, 235, 0.80)';
    ctx.strokeStyle = 'rgba(214, 211, 209, 0.65)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2 + rand() * 0.6;
      const dist = r * (0.18 + rand() * 0.34);
      const rx = r * (0.34 + rand() * 0.24);
      const ry = rx * (0.62 + rand() * 0.2);
      ctx.beginPath();
      ctx.ellipse(Math.cos(ang) * dist, Math.sin(ang) * dist * 0.72, rx, ry, ang, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 0.62, r * 0.44, 0.15, 0, Math.PI * 2);
    ctx.fill();

    // Outward albumen & yolk droplets
    for (let i = 0; i < 8; i++) {
      const ang = rand() * Math.PI * 2;
      const dist = r * (0.68 + rand() * 0.42);
      const dr = 1.6 + rand() * 2.2;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 251, 235, 0.85)' : 'rgba(250, 204, 21, 0.88)';
      ctx.beginPath();
      ctx.ellipse(Math.cos(ang) * dist, Math.sin(ang) * dist * 0.72, dr, dr * 0.75, ang, 0, Math.PI * 2);
      ctx.fill();
    }

    // Bright golden-amber yolk pool & splattered streaks in center
    ctx.fillStyle = 'rgba(245, 158, 11, 0.92)';
    for (let i = 0; i < 4; i++) {
      const ang = rand() * Math.PI * 2;
      const dist = r * (0.14 + rand() * 0.22);
      ctx.beginPath();
      ctx.ellipse(
        Math.cos(ang) * dist,
        Math.sin(ang) * dist * 0.72,
        r * (0.22 + rand() * 0.14),
        r * 0.12,
        ang,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
    const yolkGrad = ctx.createRadialGradient(-2, -1.5, 1, 0, 0, r * 0.42);
    yolkGrad.addColorStop(0, '#fef08a');
    yolkGrad.addColorStop(0.55, '#facc15');
    yolkGrad.addColorStop(1, '#d97706');
    ctx.fillStyle = yolkGrad;
    ctx.beginPath();
    ctx.ellipse(-1, 0.5, r * 0.42, r * 0.29, -0.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(180, 83, 9, 0.6)';
    ctx.lineWidth = 0.9;
    ctx.stroke();

    // Glossy yolk highlight
    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.beginPath();
    ctx.ellipse(-r * 0.14, -r * 0.08, r * 0.11, r * 0.06, -0.25, 0, Math.PI * 2);
    ctx.fill();

    // Helper for drawing a cracked spotted eggshell cup resting in the splat
    const drawShellHalf = (sx: number, sy: number, srot: number, scaleShell: number, flipInner: boolean) => {
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(srot);
      ctx.scale(scaleShell, scaleShell);

      // Hollow inner rim if upturned
      if (flipInner) {
        ctx.fillStyle = '#d6d3d1';
        ctx.beginPath();
        ctx.moveTo(-6.2, -1.2);
        ctx.lineTo(-3.2, 0.8);
        ctx.lineTo(0.2, -1.4);
        ctx.lineTo(3.4, 0.9);
        ctx.lineTo(6.2, -1.0);
        ctx.quadraticCurveTo(0, -3.8, -6.2, -1.2);
        ctx.closePath();
        ctx.fill();
      }

      // Cracked spotted outer bowl
      ctx.beginPath();
      ctx.moveTo(-6.2, -1.0);
      ctx.lineTo(-3.0, 1.0);
      ctx.lineTo(0.2, -1.2);
      ctx.lineTo(3.4, 1.1);
      ctx.lineTo(6.2, -0.8);
      ctx.bezierCurveTo(6.0, 4.6, 3.0, 6.2, 0, 6.2);
      ctx.bezierCurveTo(-3.0, 6.2, -6.0, 4.6, -6.2, -1.0);
      ctx.closePath();
      ctx.fillStyle = '#f5e2ba';
      ctx.fill();

      // Spots on shell half
      ctx.save();
      ctx.clip();
      ctx.fillStyle = '#fffbeb';
      ctx.beginPath();
      ctx.ellipse(-2.0, 2.2, 3.5, 2.5, 0, 0, Math.PI * 2);
      ctx.fill();
      for (const [bx, by, br, bc] of [
        [-2.8, 2.6, 1.2, '#7c2d12'],
        [2.2, 2.8, 1.1, '#4d7c0f'],
        [0.1, 4.4, 1.0, '#9a3412'],
      ] as const) {
        ctx.fillStyle = bc;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      ctx.strokeStyle = '#291509';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.restore();
    };

    const aBase = rand() * Math.PI * 2;
    const shellScale = Math.max(0.5, Math.min(0.85, r / 20));
    drawShellHalf(Math.cos(aBase) * r * 0.34, Math.sin(aBase) * r * 0.24, aBase * 0.4 - 0.35, shellScale, true);
    drawShellHalf(
      Math.cos(aBase + 2.5) * r * 0.4,
      Math.sin(aBase + 2.5) * r * 0.28,
      aBase + 1.8,
      shellScale * 0.84,
      false
    );

    // Jagged scattered spotted shell shards
    for (let i = 0; i < 4; i++) {
      const ang = aBase + 0.9 + i * 1.4 + rand() * 0.5;
      const dist = r * (0.48 + rand() * 0.34);
      const px = Math.cos(ang) * dist;
      const py = Math.sin(ang) * dist * 0.74;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(rand() * Math.PI * 2);
      ctx.scale(shellScale, shellScale);
      ctx.beginPath();
      ctx.moveTo(-2.8, -1.2);
      ctx.lineTo(2.4, -2.0);
      ctx.lineTo(1.8, 2.2);
      ctx.lineTo(-1.8, 1.4);
      ctx.closePath();
      ctx.fillStyle = i % 2 === 0 ? '#fffbeb' : '#f5e2ba';
      ctx.fill();
      ctx.fillStyle = i % 2 === 0 ? '#9a3412' : '#4d7c0f';
      ctx.fillRect(-0.8, -0.6, 1.5, 1.3);
      ctx.strokeStyle = '#291509';
      ctx.lineWidth = 0.85;
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  private drawDebrisCluster(
    ctx: CanvasRenderingContext2D,
    s: GroundScorch,
    kind: 'dirt_debris' | 'amber_debris' | 'ice_debris'
  ) {
    const age = Math.max(0, s.maxLife - s.life);
    const scatter = Math.min(1, age / 0.28);
    const ease = 1 - Math.pow(1 - scatter, 3);
    const fade = Math.min(1, s.life / 1.35);
    if (fade <= 0.01) return;

    let state = ((s.seed ?? Math.floor(s.x * 59 + s.y * 83)) >>> 0) || 1;
    const rand = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };

    const colors =
      kind === 'dirt_debris'
        ? ['#78350f', '#92400e', '#57534e', '#a8a29e', '#6b4423']
        : kind === 'amber_debris'
        ? ['#44403c', '#57534e', '#d97706', '#f59e0b', '#fbbf24']
        : ['#bae6fd', '#38bdf8', '#e0f2fe', '#7dd3fc', '#ffffff'];
    const strokeCol =
      kind === 'dirt_debris' ? '#291509' : kind === 'amber_debris' ? '#1c1917' : '#0369a1';

    ctx.save();
    ctx.globalAlpha = fade;
    ctx.translate(s.x, s.y);

    if (kind === 'ice_debris') {
      ctx.fillStyle = 'rgba(14, 165, 233, 0.22)';
      ctx.beginPath();
      ctx.ellipse(0, 6, s.radius * 0.72, s.radius * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'dirt_debris') {
      ctx.fillStyle = 'rgba(69, 26, 3, 0.22)';
      ctx.beginPath();
      ctx.ellipse(0, 4, s.radius * 0.65, s.radius * 0.38, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    for (let i = 0; i < 24; i++) {
      const ang = (i / 24) * Math.PI * 2 + (rand() - 0.5) * 0.45;
      const maxDist = 14 + rand() * (s.radius * 0.92);
      const dist = maxDist * (0.18 + 0.82 * ease);
      const px = Math.cos(ang) * dist;
      const py = Math.sin(ang) * dist * 0.72;
      const sz = 4.2 + rand() * 5.8;
      const rot = rand() * Math.PI * 2 + (1 - ease) * 3.5;

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(rot);
      ctx.fillStyle = colors[Math.floor(rand() * colors.length)];
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(-sz * 0.6, -sz * 0.4);
      ctx.lineTo(sz * 0.3, -sz * 0.65);
      ctx.lineTo(sz * 0.7, sz * 0.15);
      ctx.lineTo(-sz * 0.2, sz * 0.55);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  private buildBloodSplatter(
    ox: number,
    oy: number,
    radius: number,
    cacheKey: number,
    palette: 'yellow' | 'crimson' | 'dark_crimson' | 'dung' = 'yellow'
  ): { canvas: HTMLCanvasElement; w: number; h: number; ox: number; oy: number } {
    const cell = 1.5;
    let state = (cacheKey >>> 0) || 1;
    const rand = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };

    // Detect nearby rock wall so splatter stretches organically along the rock flank & drips down cliff
    const maxRockDist = radius + 11;
    const tiles = this.mapTiles;
    const btx0 = Math.max(0, Math.floor((ox - maxRockDist) / TILE_SIZE));
    const btx1 = Math.min(tiles - 1, Math.floor((ox + maxRockDist) / TILE_SIZE));
    const bty0 = Math.max(0, Math.floor((oy - maxRockDist) / TILE_SIZE));
    const bty1 = Math.min(tiles - 1, Math.floor((oy + maxRockDist) / TILE_SIZE));
    let bestRockDist = Infinity;
    let bestRx = ox;
    let bestRy = oy;
    for (let ty = bty0; ty <= bty1; ty++) {
      for (let tx = btx0; tx <= btx1; tx++) {
        if (this.map.tiles[ty * tiles + tx] !== 2) continue;
        const x0 = tx * TILE_SIZE;
        const y0 = ty * TILE_SIZE;
        const cx = Math.max(x0, Math.min(x0 + TILE_SIZE, ox));
        const cy = Math.max(y0, Math.min(y0 + TILE_SIZE, oy));
        const d = Math.hypot(ox - cx, oy - cy);
        if (d < bestRockDist) {
          bestRockDist = d;
          bestRx = cx;
          bestRy = cy;
        }
      }
    }

    const hasRock = bestRockDist <= maxRockDist;
    let nx = 0;
    let ny = 1;
    if (hasRock) {
      if (bestRockDist > 0.5) {
        nx = (ox - bestRx) / bestRockDist;
        ny = (oy - bestRy) / bestRockDist;
      } else {
        const rtx = Math.floor(ox / TILE_SIZE);
        const rty = Math.floor(oy / TILE_SIZE);
        let sumX = 0;
        let sumY = 0;
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const ntx = rtx + dx;
          const nty = rty + dy;
          if (ntx >= 0 && nty >= 0 && ntx < tiles && nty < tiles && this.map.tiles[nty * tiles + ntx] !== 2) {
            sumX += dx;
            sumY += dy;
          }
        }
        const len = Math.hypot(sumX, sumY) || 1;
        nx = sumX / len;
        ny = sumY / len;
      }
    }
    const tangX = -ny;
    const tangY = nx;

    // Gentle shift away from solid rock plateau so the main puddle pools beside the rock instead of getting cut flat
    const centerShift = hasRock && bestRockDist < 5 ? (5 - bestRockDist) * 0.55 : 0;
    const cx0 = nx * centerShift;
    const cy0 = ny * centerShift;

    interface Metaball {
      x: number;
      y: number;
      rx: number;
      ry: number;
      cos: number;
      sin: number;
      strength: number;
    }
    const blobs: Metaball[] = [];
    const addBlob = (x: number, y: number, rx: number, ry: number, rot: number, strength: number) => {
      blobs.push({
        x,
        y,
        rx: Math.max(2.1, rx),
        ry: Math.max(1.8, ry),
        cos: Math.cos(-rot),
        sin: Math.sin(-rot),
        strength,
      });
    };

    // 1. Irregular organic core made of overlapping asymmetric ellipses (never 4-fold or square)
    const coreRx = radius * (0.62 + rand() * 0.14);
    const coreRy = coreRx * (0.72 + rand() * 0.12);
    addBlob(cx0 + (rand() - 0.5) * 0.14 * radius, cy0 + (rand() - 0.5) * 0.1 * radius, coreRx, coreRy, (rand() - 0.5) * 0.6, 1.15);

    const lobeCount = 3;
    const lobeBaseAng = rand() * Math.PI * 2;
    for (let i = 0; i < lobeCount; i++) {
      const ang = lobeBaseAng + i * 2.08 + (rand() - 0.5) * 0.85;
      let dx = Math.cos(ang) * radius * (0.26 + rand() * 0.22);
      let dy = Math.sin(ang) * radius * (0.2 + rand() * 0.18);
      if (hasRock) {
        const along = dx * tangX + dy * tangY;
        const away = dx * nx + dy * ny;
        const deflectedAway = away < 0 ? away * 0.35 : away * 0.85;
        dx = tangX * along * 1.2 + nx * deflectedAway;
        dy = tangY * along * 1.2 + ny * deflectedAway;
      }
      const lr = radius * (0.36 + rand() * 0.18);
      addBlob(cx0 + dx, cy0 + dy, lr, lr * (0.74 + rand() * 0.14), ang, 0.92);
    }

    // 2. Unevenly spaced fluid splash tendrils with pinched necks and rounded tip bulbs
    const armCount = (radius >= 22 ? 6 : radius >= 14 ? 5 : 4) + Math.floor(rand() * 2);
    let curAng = rand() * Math.PI * 2;
    const armDirs: number[] = [];
    for (let i = 0; i < armCount; i++) {
      curAng += ((Math.PI * 2) / armCount) * (0.52 + rand() * 0.96);
      let dirX = Math.cos(curAng);
      let dirY = Math.sin(curAng);
      if (hasRock) {
        const dotN = dirX * nx + dirY * ny;
        if (dotN < -0.2) {
          // Deflect rockward spray along the stone face
          const tSign = dirX * tangX + dirY * tangY >= 0 ? 1 : -1;
          dirX = tangX * tSign * 0.9 + nx * (0.2 + rand() * 0.3);
          dirY = tangY * tSign * 0.9 + ny * (0.2 + rand() * 0.3);
          const nLen = Math.hypot(dirX, dirY) || 1;
          dirX /= nLen;
          dirY /= nLen;
        }
      }
      const effAng = Math.atan2(dirY, dirX);
      armDirs.push(effAng);
      const reach = radius * (0.72 + rand() * 0.56);
      const ySquish = hasRock ? 0.84 : 0.74;
      const sx = dirX * reach;
      const sy = dirY * reach * ySquish;
      const rNeck = radius * (0.22 + rand() * 0.08);
      const rMid = radius * (0.14 + rand() * 0.06);
      const rTip = radius * (0.19 + rand() * 0.11);
      addBlob(cx0 + sx * 0.38, cy0 + sy * 0.38, rNeck, rNeck * 0.84, effAng, 0.72);
      addBlob(cx0 + sx * 0.7, cy0 + sy * 0.7, rMid, rMid * 0.84, effAng, 0.62);
      addBlob(cx0 + sx, cy0 + sy, rTip, rTip * 0.82, effAng, 0.78);
    }

    // 3. Detached rounded satellite puddles & droplets
    interface SatOval {
      x: number;
      y: number;
      rx: number;
      ry: number;
      cos: number;
      sin: number;
    }
    const sats: SatOval[] = [];
    const subCount = radius >= 22 ? 3 : radius >= 14 ? 2 : 1;
    for (let b = 0; b < subCount; b++) {
      const ang = armDirs[b % armDirs.length] + (rand() - 0.5) * 0.55;
      const dist = radius * (1.08 + rand() * 0.42);
      let bx = cx0 + Math.cos(ang) * dist;
      let by = cy0 + Math.sin(ang) * dist * (hasRock ? 0.84 : 0.74);
      if (hasRock) {
        const sign = b % 2 === 0 ? 1 : -1;
        const alongOff = sign * radius * (1.05 + rand() * 0.45);
        const awayOff = (0.08 + rand() * 0.4) * radius;
        bx = cx0 + tangX * alongOff + nx * awayOff;
        by = cy0 + tangY * alongOff + ny * awayOff;
      }
      const rx = Math.max(3.1, radius * (0.18 + rand() * 0.1));
      const ry = Math.max(2.6, rx * (0.76 + rand() * 0.14));
      sats.push({ x: bx, y: by, rx, ry, cos: Math.cos(-ang), sin: Math.sin(-ang) });
    }

    interface Droplet {
      x: number;
      y: number;
      kind: 'dot' | 'streak' | 'plus';
      dx: number;
      dy: number;
    }
    const droplets: Droplet[] = [];
    const dropCount = Math.round(6 + radius * 0.42);
    for (let d = 0; d < dropCount; d++) {
      const baseDir = armDirs[d % armDirs.length];
      const dAng = baseDir + (rand() - 0.5) * 0.75;
      let dx: number;
      let dy: number;
      if (hasRock) {
        const sideSign = rand() > 0.5 ? 1 : -1;
        const alongOff = sideSign * radius * (0.78 + rand() * 1.15);
        const awayOff = (-0.1 + rand() * 0.95) * radius;
        dx = cx0 + tangX * alongOff + nx * awayOff;
        dy = cy0 + tangY * alongOff + ny * awayOff;
      } else {
        const dDist = radius * (1.02 + rand() * 0.78);
        dx = cx0 + Math.cos(dAng) * dDist;
        dy = cy0 + Math.sin(dAng) * dDist * 0.74;
      }
      const roll = rand();
      const kind: Droplet['kind'] = roll < 0.36 ? 'plus' : roll < 0.72 ? 'streak' : 'dot';
      droplets.push({
        x: dx,
        y: dy,
        kind,
        dx: Math.round(Math.cos(dAng)),
        dy: Math.round(Math.sin(dAng)),
      });
    }

    // Compute exact non-clipping bounding box across all blobs, satellites, and droplets
    let minX = cx0 - radius;
    let maxX = cx0 + radius;
    let minY = cy0 - radius;
    let maxY = cy0 + radius;
    for (const b of blobs) {
      const pad = Math.max(b.rx, b.ry) * 1.5;
      minX = Math.min(minX, b.x - pad);
      maxX = Math.max(maxX, b.x + pad);
      minY = Math.min(minY, b.y - pad);
      maxY = Math.max(maxY, b.y + pad);
    }
    for (const st of sats) {
      const pad = Math.max(st.rx, st.ry) + 3;
      minX = Math.min(minX, st.x - pad);
      maxX = Math.max(maxX, st.x + pad);
      minY = Math.min(minY, st.y - pad);
      maxY = Math.max(maxY, st.y + pad);
    }
    for (const dr of droplets) {
      minX = Math.min(minX, dr.x - 5);
      maxX = Math.max(maxX, dr.x + 5);
      minY = Math.min(minY, dr.y - 5);
      maxY = Math.max(maxY, dr.y + 5);
    }

    const marginCells = 4;
    const gxMin = Math.floor(minX / cell) - marginCells;
    const gxMax = Math.ceil(maxX / cell) + marginCells;
    const gyMin = Math.floor(minY / cell) - marginCells;
    const gyMax = Math.ceil(maxY / cell) + marginCells;
    const gw = gxMax - gxMin + 1;
    const gh = gyMax - gyMin + 1;

    // 0 = empty, 1 = ground blood, 2 = rock-wall blood
    const surfGrid = new Uint8Array(gw * gh);
    const valGrid = new Float32Array(gw * gh);

    for (let iy = 0; iy < gh; iy++) {
      const ly = (gyMin + iy) * cell;
      const worldY = oy + ly;
      for (let ix = 0; ix < gw; ix++) {
        const lx = (gxMin + ix) * cell;
        const worldX = ox + lx;
        const surface = hasRock ? this.canSplatterOnTilePixel(worldX, worldY, true) : 'ground';
        if (surface === 'hidden') continue;

        let val = 0;
        for (let bi = 0; bi < blobs.length; bi++) {
          const b = blobs[bi];
          const dx = lx - b.x;
          const dy = ly - b.y;
          const rx = b.cos * dx + b.sin * dy;
          const ry = -b.sin * dx + b.cos * dy;
          const q = (rx * rx) / (b.rx * b.rx) + (ry * ry) / (b.ry * b.ry);
          if (q < 2.1) {
            const w = 1 - q / 2.1;
            val += b.strength * w * w;
          }
        }
        const idx = iy * gw + ix;
        valGrid[idx] = val;
        if (val >= 0.42) {
          surfGrid[idx] = surface === 'wall' ? 2 : 1;
        }
      }
    }

    // Stamp rounded satellite ovals
    for (const st of sats) {
      const pad = Math.ceil((Math.max(st.rx, st.ry) + cell) / cell);
      const scx = Math.round(st.x / cell) - gxMin;
      const scy = Math.round(st.y / cell) - gyMin;
      for (let dy = -pad; dy <= pad; dy++) {
        const iy = scy + dy;
        if (iy < 1 || iy >= gh - 1) continue;
        const ly = (gyMin + iy) * cell;
        for (let dx = -pad; dx <= pad; dx++) {
          const ix = scx + dx;
          if (ix < 1 || ix >= gw - 1) continue;
          const lx = (gxMin + ix) * cell;
          const rx = st.cos * (lx - st.x) + st.sin * (ly - st.y);
          const ry = -st.sin * (lx - st.x) + st.cos * (ly - st.y);
          if ((rx * rx) / (st.rx * st.rx) + (ry * ry) / (st.ry * st.ry) <= 1.0) {
            const surface = hasRock ? this.canSplatterOnTilePixel(ox + lx, oy + ly, true) : 'ground';
            if (surface !== 'hidden') {
              surfGrid[iy * gw + ix] = surface === 'wall' ? 2 : 1;
            }
          }
        }
      }
    }

    // Stamp rounded droplets (plus-crosses, directional 2-cell streaks, 1-cell drops that Scale2x rounds into circles)
    const stampCell = (ix: number, iy: number) => {
      if (ix < 1 || ix >= gw - 1 || iy < 1 || iy >= gh - 1) return;
      const worldX = ox + (gxMin + ix) * cell;
      const worldY = oy + (gyMin + iy) * cell;
      const surface = hasRock ? this.canSplatterOnTilePixel(worldX, worldY, true) : 'ground';
      if (surface !== 'hidden') {
        surfGrid[iy * gw + ix] = surface === 'wall' ? 2 : 1;
      }
    };
    for (const dr of droplets) {
      const ix = Math.round(dr.x / cell) - gxMin;
      const iy = Math.round(dr.y / cell) - gyMin;
      if (dr.kind === 'plus') {
        stampCell(ix, iy);
        stampCell(ix - 1, iy);
        stampCell(ix + 1, iy);
        stampCell(ix, iy - 1);
        stampCell(ix, iy + 1);
      } else if (dr.kind === 'streak') {
        stampCell(ix, iy);
        stampCell(ix + dr.dx, iy + dr.dy);
      } else {
        stampCell(ix, iy);
      }
    }

    // Vertical cliff drips along exposed rock walls
    if (hasRock) {
      const dripCount = Math.round(4 + radius * 0.2);
      for (let k = 0; k < dripCount; k++) {
        const alongOff = (rand() - 0.5) * radius * 1.8;
        const wallDepth = -(1 + rand() * 5.2);
        const dix = Math.round((cx0 + tangX * alongOff + nx * wallDepth) / cell) - gxMin;
        const diy = Math.round((cy0 + tangY * alongOff + ny * wallDepth) / cell) - gyMin;
        const len = 2 + Math.floor(rand() * 3);
        for (let s = 0; s < len; s++) {
          const yy = diy + s;
          if (dix < 1 || dix >= gw - 1 || yy < 1 || yy >= gh - 1) continue;
          const worldX = ox + (gxMin + dix) * cell;
          const worldY = oy + (gyMin + yy) * cell;
          if (this.canSplatterOnTilePixel(worldX, worldY, true) === 'wall') {
            surfGrid[yy * gw + dix] = 2;
          }
        }
      }
    }

    // Assign pixel colors (rim only on larger connected shapes so tiny droplets stay vivid yellow)
    const sheenX = cx0 - radius * 0.22;
    const sheenY = cy0 - radius * 0.22;
    const sheenR = radius * 0.36;
    const colorGrid = new Array<string | null>(gw * gh).fill(null);

    const neighborCount8 = (ix: number, iy: number) => {
      let c = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx2 = ix + dx;
          const ny2 = iy + dy;
          if (nx2 >= 0 && nx2 < gw && ny2 >= 0 && ny2 < gh && surfGrid[ny2 * gw + nx2] !== 0) c++;
        }
      }
      return c;
    };

    for (let iy = 0; iy < gh; iy++) {
      const ly = (gyMin + iy) * cell;
      for (let ix = 0; ix < gw; ix++) {
        const surf = surfGrid[iy * gw + ix];
        if (surf === 0) continue;
        const lx = (gxMin + ix) * cell;
        const hasEmpty4 =
          iy === 0 ||
          surfGrid[(iy - 1) * gw + ix] === 0 ||
          iy === gh - 1 ||
          surfGrid[(iy + 1) * gw + ix] === 0 ||
          ix === 0 ||
          surfGrid[iy * gw + (ix - 1)] === 0 ||
          ix === gw - 1 ||
          surfGrid[iy * gw + (ix + 1)] === 0;
        const n8 = neighborCount8(ix, iy);
        const isRim = hasEmpty4 && n8 >= 4;

        if (palette === 'crimson') {
          if (surf === 2) {
            colorGrid[iy * gw + ix] = isRim ? '#450a0a' : '#b91c1c';
          } else if (isRim) {
            colorGrid[iy * gw + ix] = '#7f1d1d';
          } else {
            const sheenDist = Math.hypot(lx - sheenX, ly - sheenY);
            const isSheen = sheenDist < sheenR && valGrid[iy * gw + ix] >= 0.72;
            const isDeep = !isSheen && valGrid[iy * gw + ix] < 0.56 && ((ix + iy) & 1) === 0;
            colorGrid[iy * gw + ix] = isSheen ? '#fca5a5' : isDeep ? '#991b1b' : '#dc2626';
          }
        } else if (palette === 'dark_crimson') {
          if (surf === 2) {
            colorGrid[iy * gw + ix] = isRim ? '#280404' : '#7f1d1d';
          } else if (isRim) {
            colorGrid[iy * gw + ix] = '#450a0a';
          } else {
            const sheenDist = Math.hypot(lx - sheenX, ly - sheenY);
            const isSheen = sheenDist < sheenR && valGrid[iy * gw + ix] >= 0.72;
            const isDeep = !isSheen && valGrid[iy * gw + ix] < 0.56 && ((ix + iy) & 1) === 0;
            colorGrid[iy * gw + ix] = isSheen ? '#b91c1c' : isDeep ? '#5c0a0a' : '#881313';
          }
        } else if (palette === 'dung') {
          if (surf === 2) {
            colorGrid[iy * gw + ix] = isRim ? '#291504' : '#5c3c09';
          } else if (isRim) {
            colorGrid[iy * gw + ix] = '#3f2305';
          } else {
            const sheenDist = Math.hypot(lx - sheenX, ly - sheenY);
            const isSheen = sheenDist < sheenR && valGrid[iy * gw + ix] >= 0.74;
            const isSpeck = !isSheen && ((ix * 7 + iy * 13 + cacheKey) & 7) === 0;
            const isDeep = !isSheen && !isSpeck && valGrid[iy * gw + ix] < 0.58 && ((ix + iy) & 1) === 0;
            colorGrid[iy * gw + ix] = isSheen
              ? '#ca8a04'
              : isSpeck
              ? '#a16207'
              : isDeep
              ? '#4c2c06'
              : '#713f12';
          }
        } else {
          if (surf === 2) {
            colorGrid[iy * gw + ix] = isRim ? '#92400e' : '#d99f0a';
          } else if (isRim) {
            colorGrid[iy * gw + ix] = '#a16207';
          } else {
            const sheenDist = Math.hypot(lx - sheenX, ly - sheenY);
            const isSheen = sheenDist < sheenR && valGrid[iy * gw + ix] >= 0.72;
            const isDeep = !isSheen && valGrid[iy * gw + ix] < 0.56 && ((ix + iy) & 1) === 0;
            colorGrid[iy * gw + ix] = isSheen ? '#fef08a' : isDeep ? '#eab308' : '#facc15';
          }
        }
      }
    }

    // Two passes of Scale2x bevel every pixel corner into smooth pixel-rounded edges
    const g2 = scale2xGrid(colorGrid, gw, gh);
    const g4 = scale2xGrid(g2, gw * 2, gh * 2);
    const w4 = gw * 4;
    const h4 = gh * 4;

    const hiCanvas = document.createElement('canvas');
    hiCanvas.width = w4;
    hiCanvas.height = h4;
    const hctx = hiCanvas.getContext('2d')!;
    for (let y = 0; y < h4; y++) {
      for (let x = 0; x < w4; x++) {
        const c = g4[y * w4 + x];
        if (!c) continue;
        hctx.fillStyle = c;
        hctx.fillRect(x, y, 1, 1);
      }
    }

    const bakeW = Math.ceil(gw * 3);
    const bakeH = Math.ceil(gh * 3);
    const bakeCanvas = document.createElement('canvas');
    bakeCanvas.width = bakeW;
    bakeCanvas.height = bakeH;
    const bctx = bakeCanvas.getContext('2d')!;
    bctx.imageSmoothingEnabled = true;
    bctx.imageSmoothingQuality = 'high';
    bctx.drawImage(hiCanvas, 0, 0, bakeW, bakeH);

    return {
      canvas: bakeCanvas,
      w: gw * cell,
      h: gh * cell,
      ox: ox + gxMin * cell,
      oy: oy + gyMin * cell,
    };
  }

  private drawAttackEffect(
    ctx: CanvasRenderingContext2D,
    u: Unit,
    def: (typeof UNIT_DEFS)[string],
    ux: number,
    uy: number,
    progress: number,
    swing: number
  ) {
    const reach = def.size * 0.95 + swing * 5;
    const fx = ux + Math.cos(u.facing) * reach;
    const fy = uy + Math.sin(u.facing) * reach;

    ctx.save();
    const fadeAlpha = Math.max(0.25, 1 - Math.max(0, progress - 0.55) * 1.6);
    ctx.globalAlpha = fadeAlpha;

    // --- RANGED UNIT ATTACK ANIMATIONS ---
    if (u.defId === 'r_chameleon') {
      // Snappy elastic chameleon tongue: shoots to the exact enemy contact point, sticks briefly, and retracts cleanly
      const mx = ux + Math.cos(u.facing) * (def.size * 0.72);
      const my = uy + Math.sin(u.facing) * (def.size * 0.5) - 3;
      let tx = u.attackTargetX ?? mx + Math.cos(u.facing) * (def.attackRange * 0.75);
      let ty = u.attackTargetY ?? my + Math.sin(u.facing) * (def.attackRange * 0.75);
      if (u.targetEntityId != null) {
        const liveUnit = this.sim.units.find((t) => t.id === u.targetEntityId && t.hp > 0);
        if (liveUnit) {
          const liveDef = UNIT_DEFS[liveUnit.defId];
          const targetSize = liveDef?.size ?? 12;
          const liveY = liveDef?.isFlyer || (liveUnit.flightTimer ?? 0) > 0 ? liveUnit.y - 10 : liveUnit.y;
          const dLive = Math.hypot(liveUnit.x - mx, liveY - my);
          if (dLive > 1 && dLive <= def.attackRange + 36) {
            const contactDist = Math.max(4, dLive - Math.min(targetSize * 0.42, dLive * 0.25));
            tx = mx + ((liveUnit.x - mx) / dLive) * contactDist;
            ty = my + ((liveY - my) / dLive) * contactDist;
          }
        }
      }
      const dx = tx - mx;
      const dy = ty - my;
      const dist = Math.max(4, Math.hypot(dx, dy));
      const maxReach = def.attackRange + 40;
      if (dist > maxReach) {
        tx = mx + (dx / dist) * maxReach;
        ty = my + (dy / dist) * maxReach;
      }

      const ext =
        progress < 0.34
          ? Math.sin((progress / 0.34) * Math.PI * 0.5)
          : progress < 0.52
          ? 1
          : Math.cos(((progress - 0.52) / 0.48) * Math.PI * 0.5);

      const tipX = mx + (tx - mx) * ext;
      const tipY = my + (ty - my) * ext;

      ctx.lineCap = 'round';
      ctx.strokeStyle = '#9d174d';
      ctx.lineWidth = 3.6;
      ctx.beginPath();
      ctx.moveTo(mx, my);
      ctx.lineTo(tipX, tipY);
      ctx.stroke();

      ctx.strokeStyle = '#fb7185';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(mx, my);
      ctx.lineTo(tipX, tipY);
      ctx.stroke();

      // Bulbous sticky tip right at tipX, tipY (stops on enemy surface)
      ctx.fillStyle = '#f43f5e';
      ctx.beginPath();
      ctx.arc(tipX, tipY, 3.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fecdd3';
      ctx.beginPath();
      ctx.arc(tipX - 0.7, tipY - 0.7, 1.5, 0, Math.PI * 2);
      ctx.fill();

      // Subtle sticky impact ring while striking target
      if (progress >= 0.30 && progress <= 0.58) {
        const hitAlpha = 1 - Math.abs(progress - 0.44) / 0.14;
        ctx.strokeStyle = `rgba(251, 113, 133, ${Math.max(0, hitAlpha * 0.9)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(tx, ty, 4 + (progress - 0.30) * 18, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.restore();
      return;
    }

    if (u.defId === 'r_cobra') {
      // Toxic green venom spray droplets fan
      ctx.translate(fx, fy - 2);
      ctx.rotate(u.facing);
      for (let i = -2; i <= 2; i++) {
        const dist = 4 + progress * 18 + (Math.abs(i) % 2) * 3;
        const spread = i * (2.2 + progress * 2.5);
        ctx.fillStyle = i === 0 ? '#ecfccb' : '#a3e635';
        ctx.fillRect(dist - 1, spread - 1, 3, 3);
      }
      ctx.restore();
      return;
    }

    if (u.defId === 'i_tarantula') {
      // Crisp white silk web burst strands
      ctx.translate(fx, fy);
      ctx.rotate(u.facing);
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 1.5;
      for (const a of [-0.45, -0.15, 0.15, 0.45]) {
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * (10 + swing * 10), Math.sin(a) * (10 + swing * 10));
        ctx.stroke();
      }
      ctx.strokeRect(4 + swing * 4, -4, 6, 8);
      ctx.restore();
      return;
    }

    if (u.defId === 'i_beetle') {
      // Overhead catapult throw: dung ball whips from behind the beetle up over its shell and launches forward
      const fx = Math.cos(u.facing);
      const fy = Math.sin(u.facing);
      const startX = ux - fx * def.size * 0.82;
      const startY = uy - fy * def.size * 0.82 - 3;
      const fwd = (-0.82 + progress * 1.82) * def.size;
      const lift = Math.sin(progress * Math.PI) * (def.size * 1.05) + progress * 4;
      const ballX = ux + fx * fwd;
      const ballY = uy + fy * fwd - 3 - lift;
      const midX = ux + fx * (-0.15 * def.size);
      const midY = uy + fy * (-0.15 * def.size) - 3 - def.size * 1.15;

      ctx.strokeStyle = 'rgba(202, 138, 4, 0.75)';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.quadraticCurveTo(midX, midY, ballX, ballY);
      ctx.stroke();

      const ballR = Math.max(2.6, 5.2 * (1 - progress * 0.22));
      ctx.fillStyle = '#6b4226';
      ctx.beginPath();
      ctx.arc(ballX, ballY, ballR, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#4a2b17';
      ctx.beginPath();
      ctx.arc(ballX - ballR * 0.28, ballY + ballR * 0.2, ballR * 0.42, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#a16207';
      ctx.beginPath();
      ctx.arc(ballX + ballR * 0.25, ballY - ballR * 0.3, ballR * 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    if (u.defId === 'm_monkey') {
      // Crisp curved overhead kinetic whip trail matching the Monkey sprite's throwing arm
      if (progress >= 0.16 && progress <= 0.85) {
        const tp = Math.max(0, Math.min(1, (progress - 0.16) / 0.69));
        const fade = Math.sin(tp * Math.PI);
        ctx.translate(ux, uy - 7);
        ctx.rotate(u.facing);
        ctx.lineCap = 'round';
        ctx.strokeStyle = `rgba(241, 245, 249, ${(0.72 * fade).toFixed(2)})`;
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.arc(2, 0, def.size * 1.15, -2.1 + tp * 0.6, -0.3 + tp * 1.15);
        ctx.stroke();
        ctx.strokeStyle = `rgba(254, 240, 138, ${(0.55 * fade).toFixed(2)})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(2, 0, def.size * 0.9, -1.7 + tp * 0.5, -0.1 + tp * 1.1);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (u.defId === 'i_queen') {
      // Royal gold stinger launch burst & glowing bee sting ring
      ctx.translate(fx, fy);
      ctx.rotate(u.facing);
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(3, 0, 5 + swing * 7, -0.8, 0.8);
      ctx.stroke();
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.moveTo(0, -3);
      ctx.lineTo(12 + swing * 6, 0);
      ctx.lineTo(0, 3);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      return;
    }

    if (def.isRanged) {
      // Dragonfly rapid cyan/teal needle muzzle flash
      ctx.translate(fx, fy);
      ctx.rotate(u.facing);
      ctx.fillStyle = '#2dd4bf';
      ctx.beginPath();
      ctx.moveTo(-1, -3);
      ctx.lineTo(11 + swing * 5, 0);
      ctx.lineTo(-1, 3);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ccfbf1';
      ctx.fillRect(2, -1, 6, 2);
      ctx.restore();
      return;
    }

    // --- MELEE UNIT ATTACK ANIMATIONS ---
    if (u.defId === 'm_elephant' || u.defId === 'm_mammoth') {
      // Heavy tusk/trunk sweep during rear-up -> crushing ground stomp shockwave on slam
      const isMam = u.defId === 'm_mammoth';
      const sweepFade = Math.sin(progress * Math.PI);
      ctx.save();
      ctx.translate(fx, fy - (isMam ? 6 : 3));
      ctx.rotate(u.facing);
      ctx.lineCap = 'round';
      ctx.strokeStyle = `rgba(254, 243, 199, ${(0.88 * sweepFade).toFixed(2)})`;
      ctx.lineWidth = isMam ? 3.8 : 3.0;
      ctx.beginPath();
      ctx.arc(-4, 0, def.size * (isMam ? 1.15 : 0.98), -0.9 + progress * 0.7, 0.9 + progress * 0.7);
      ctx.stroke();
      ctx.strokeStyle = `rgba(251, 191, 36, ${(0.62 * sweepFade).toFixed(2)})`;
      ctx.lineWidth = isMam ? 2.2 : 1.7;
      ctx.beginPath();
      ctx.arc(-2, 0, def.size * (isMam ? 0.88 : 0.75), -0.6 + progress * 0.8, 0.6 + progress * 0.8);
      ctx.stroke();
      ctx.restore();
      if (progress >= 0.36) {
        const stompP = (progress - 0.36) / 0.64;
        const maxR = def.splashRadius > 0 ? Math.min(60, def.splashRadius * 0.76) : def.size * 1.5;
        const curR = def.size * 0.55 + stompP * maxR;
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 2.8 - stompP * 1.5;
        ctx.beginPath();
        ctx.ellipse(ux + Math.cos(u.facing) * 8, uy + 5, curR, curR * 0.56, 0, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.ellipse(ux + Math.cos(u.facing) * 8, uy + 5, curR * 0.65, curR * 0.36, 0, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = '#92400e';
        for (let i = 0; i < 6; i++) {
          const ang = (i / 6) * Math.PI * 2 + u.facing;
          ctx.fillRect(
            ux + Math.cos(ang) * curR * 0.7 - 1.5,
            uy + 4 + Math.sin(ang) * curR * 0.4 - stompP * 9,
            3.2,
            3.2
          );
        }
      }
      ctx.restore();
      return;
    }

    if (u.defId === 'm_rhino') {
      // Dramatic upward horn-uppercut arc! (Larger blazing amber-white burst on 2x Charge hit!)
      const isChargeHit = u.lastAttackKind === 'charge';
      if (progress >= 0.16) {
        const gp = Math.min(1, (progress - 0.16) / 0.84);
        const fade = Math.max(0, 1 - Math.max(0, gp - 0.45) / 0.55);
        const faceSign = Math.cos(u.facing) < -0.15 ? -1 : 1;
        const hx = ux + Math.cos(u.facing) * (def.size * 0.95);
        const hy = uy + Math.sin(u.facing) * (def.size * 0.72) - 4;
        ctx.translate(hx, hy);
        ctx.lineCap = 'round';
        // Upward crescent scoop from low forward -> high skyward!
        const r = isChargeHit ? 22 + gp * 10 : 16 + gp * 6;
        const aStart = faceSign > 0 ? 0.55 : Math.PI - 0.55;
        const aEnd = faceSign > 0 ? -1.25 : Math.PI + 1.25;
        const anti = faceSign > 0;
        ctx.strokeStyle = isChargeHit
          ? `rgba(251, 191, 36, ${(0.95 * fade).toFixed(2)})`
          : `rgba(254, 240, 138, ${(0.88 * fade).toFixed(2)})`;
        ctx.lineWidth = isChargeHit ? 4.8 : 3.2;
        ctx.beginPath();
        ctx.arc(0, -4, r, aStart, aEnd, anti);
        ctx.stroke();

        ctx.strokeStyle = `rgba(255, 255, 255, ${(0.96 * fade).toFixed(2)})`;
        ctx.lineWidth = isChargeHit ? 2.4 : 1.7;
        ctx.beginPath();
        ctx.arc(0, -4, r - 3, aStart, aEnd, anti);
        ctx.stroke();

        if (isChargeHit) {
          ctx.strokeStyle = `rgba(254, 240, 138, ${(0.75 * fade).toFixed(2)})`;
          ctx.lineWidth = 2.0;
          for (const off of [-6, 0, 6]) {
            ctx.beginPath();
            ctx.moveTo(off - faceSign * 4, 6);
            ctx.lineTo(off + faceSign * 10, -18 - gp * 10);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
      return;
    }

    if (u.defId === 'r_trex' && u.lastAttackKind === 'tail') {
      // Rapid T-Rex tail-whip sweep strictly inside a 160-degree cone behind it!
      ctx.translate(ux, uy + 4);
      const baseAng = u.facing + Math.PI;
      const halfCone = (80 * Math.PI) / 180; // 160 deg cone behind T-Rex
      const tailOffsetAt = (p: number): number => {
        if (p < 0.16) {
          const t = p / 0.16;
          return -halfCone * Math.sin(t * Math.PI * 0.5);
        }
        if (p < 0.68) {
          const t = (p - 0.16) / 0.52;
          const ease = 1 - Math.pow(1 - t, 2.1);
          return -halfCone + ease * (halfCone * 2);
        }
        const t = (p - 0.68) / 0.32;
        return halfCone * (1 - t * t);
      };

      const curOff = tailOffsetAt(progress);
      const midOff = tailOffsetAt(Math.max(0, progress - 0.05));
      const trailOff = tailOffsetAt(Math.max(0.16, progress - 0.22));
      const fade = Math.max(0, 1 - Math.max(0, progress - 0.72) / 0.28);

      // Faint 160-degree cone outline behind T-Rex
      ctx.strokeStyle = `rgba(134, 239, 172, ${0.28 * fade})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, 142, baseAng - halfCone, baseAng + halfCone);
      ctx.closePath();
      ctx.stroke();

      // Glowing emerald/gold/white crescent slash sweeping across the 160-degree cone behind T-Rex
      if (progress >= 0.16 && curOff > trailOff + 0.04) {
        const a0 = baseAng + Math.max(-halfCone, trailOff);
        const a1 = baseAng + Math.min(halfCone, curOff);
        const steps = 16;
        ctx.fillStyle = `rgba(74, 222, 128, ${0.34 * fade})`;
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const a = a0 + (a1 - a0) * (i / steps);
          const px = Math.cos(a) * 140;
          const py = Math.sin(a) * 140;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        for (let i = steps; i >= 0; i--) {
          const t = i / steps;
          const a = a0 + (a1 - a0) * t;
          const rad = 140 - 26 * Math.sin(t * Math.PI * 0.8);
          ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
        }
        ctx.closePath();
        ctx.fill();

        for (const [rad, lw, col] of [
          [140, 6.5, `rgba(134, 239, 172, ${0.66 * fade})`],
          [135, 4.0, `rgba(250, 204, 21, ${0.92 * fade})`],
          [131, 2.0, `rgba(255, 255, 255, ${0.98 * fade})`],
        ] as const) {
          ctx.strokeStyle = col;
          ctx.lineWidth = lw;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.arc(0, 0, rad, a0, a1);
          ctx.stroke();
        }
      }

      // Tapered, dark-outlined, striped T-Rex tail curving out from pelvis root inside the cone
      const rootX = Math.cos(baseAng) * 15;
      const rootY = Math.sin(baseAng) * 15 - 8;
      const midAng = baseAng + curOff * 0.58;
      const tipAng = baseAng + midOff;
      const ctrlX = Math.cos(midAng) * 52;
      const ctrlY = Math.sin(midAng) * 52 - 4;
      const tipX = Math.cos(tipAng) * 92;
      const tipY = Math.sin(tipAng) * 92;

      const segs = 10;
      const pts: Array<{ x: number; y: number; r: number }> = [];
      for (let i = 0; i <= segs; i++) {
        const t = i / segs;
        const inv = 1 - t;
        pts.push({
          x: inv * inv * rootX + 2 * inv * t * ctrlX + t * t * tipX,
          y: inv * inv * rootY + 2 * inv * t * ctrlY + t * t * tipY,
          r: 7.2 * (1 - t * 0.82),
        });
      }
      ctx.lineCap = 'round';
      for (let i = 0; i < segs; i++) {
        const p0 = pts[i];
        const p1 = pts[i + 1];
        ctx.strokeStyle = '#211a10';
        ctx.lineWidth = p0.r * 2 + 2.4;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      }
      for (let i = 0; i < segs; i++) {
        const p0 = pts[i];
        const p1 = pts[i + 1];
        ctx.strokeStyle = i % 2 === 1 ? '#322819' : '#594b34';
        ctx.lineWidth = p0.r * 2;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (u.defId === 'r_devil') {
      // Horned Lizard quick wet blood droplet burst from both eyes
      ctx.translate(fx, fy);
      ctx.rotate(u.facing);
      for (const side of [-1, 1]) {
        const ey = side * 3.8;
        const spread = 5 + swing * 12;
        ctx.fillStyle = 'rgba(107, 15, 19, 0.85)';
        ctx.beginPath();
        ctx.ellipse(6 + spread * 0.45, ey + side * swing * 2.2, 3.0, 2.0, side * 0.25, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#b91c1c';
        ctx.beginPath();
        ctx.arc(7 + spread * 0.85, ey + side * swing * 3.6, 2.0 * (1 - swing * 0.25), 0, Math.PI * 2);
        ctx.arc(6 + spread * 0.65, ey - side * (1.2 + swing * 1.4), 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    if (u.defId === 'm_wolf') {
      // Grey Wolf pounce lunge: twin fang snap + triple claw rend slash & kinetic gleam
      ctx.translate(fx, fy);
      ctx.rotate(u.facing);
      ctx.lineCap = 'round';
      for (const offset of [-6.5, 0, 6.5]) {
        const len = 6 + swing * 13;
        ctx.strokeStyle = offset === 0 ? '#ffffff' : '#e2e8f0';
        ctx.lineWidth = offset === 0 ? 2.6 : 2.0;
        ctx.beginPath();
        ctx.moveTo(-4, offset - 4);
        ctx.lineTo(-4 + len, offset + 4);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(253, 224, 71, 0.78)';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(0, 0, 10 + swing * 5.5, -0.75, 0.75);
      ctx.stroke();
      ctx.fillStyle = '#fde68a';
      ctx.beginPath();
      ctx.moveTo(3, -6.5);
      ctx.lineTo(10.5, -1);
      ctx.lineTo(5, -1);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(3, 6.5);
      ctx.lineTo(10.5, 1);
      ctx.lineTo(5, 1);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      return;
    }

    if (u.defId === 'i_scorpion') {
      // 3-Hit Combo impact accents: articulated sprite handles arm & tail motion; draw crisp strike impact sparks/venom splash!
      const kind = u.lastAttackKind ?? 'rclaw';
      ctx.translate(fx, fy);
      ctx.rotate(u.facing);
      if (kind === 'tail') {
        if (progress > 0.25) {
          const sp = (progress - 0.25) / 0.75;
          ctx.strokeStyle = `rgba(163, 230, 53, ${Math.max(0, 1 - sp)})`;
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          ctx.arc(6, 0, 5 + sp * 17, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fillStyle = `rgba(236, 252, 203, ${Math.max(0, 1 - sp)})`;
          for (let d = 0; d < 5; d++) {
            const a = (d / 5) * Math.PI * 2 + 0.4;
            ctx.beginPath();
            ctx.arc(6 + Math.cos(a) * (4 + sp * 12), Math.sin(a) * (4 + sp * 12), 2.1, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else {
        const side = kind === 'rclaw' ? 1 : -1;
        if (progress > 0.22) {
          const sp = (progress - 0.22) / 0.78;
          ctx.strokeStyle = `rgba(253, 230, 138, ${Math.max(0, 1 - sp)})`;
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.arc(6, side * 5, 6 + sp * 9, -0.9, 0.9);
          ctx.stroke();
        }
      }
      ctx.restore();
      return;
    }

    if (u.defId === 'i_mantis') {
      // Progressive one-side-to-other scythe slash sweeping across the front of Giant Mantis
      ctx.translate(ux + Math.cos(u.facing) * 10, uy + Math.sin(u.facing) * 10);
      ctx.rotate(u.facing);
      const dir = u.lastAttackKind === 'lclaw' ? -1 : 1;
      const startAng = -1.35 * dir;
      const endAng = 1.35 * dir;
      const span = endAng - startAng;
      const rOuter = 44;

      if (progress < 0.16) {
        // Brief charge glint on the starting side right before the sweep begins
        const gp = progress / 0.16;
        const gx = Math.cos(startAng) * 28;
        const gy = Math.sin(startAng) * 28;
        ctx.strokeStyle = `rgba(187, 247, 208, ${0.4 + gp * 0.6})`;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(gx - 5, gy);
        ctx.lineTo(gx + 5, gy);
        ctx.moveTo(gx, gy - 5);
        ctx.lineTo(gx, gy + 5);
        ctx.stroke();
      } else {
        const p = (progress - 0.16) / 0.84;
        const rawHead = Math.min(1, p / 0.56);
        const headT = 1 - Math.pow(1 - rawHead, 2.7);
        const rawTail = Math.max(0, Math.min(1, (p - 0.14) / 0.86));
        const tailT = Math.pow(rawTail, 1.45);
        const headAng = startAng + span * headT;
        const tailAng = startAng + span * tailT;
        const fade = Math.max(0, Math.min(1, 1 - Math.max(0, (p - 0.65) / 0.35)));

        if (Math.abs(headAng - tailAng) > 0.03) {
          // Tapered crescent trail ribbon (0 width at tailAng -> wide razor edge at headAng)
          const steps = 16;
          ctx.fillStyle = `rgba(74, 222, 128, ${0.38 * fade})`;
          ctx.beginPath();
          for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const a = tailAng + (headAng - tailAng) * t;
            const rad = rOuter;
            const px = Math.cos(a) * rad;
            const py = Math.sin(a) * rad;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          for (let i = steps; i >= 0; i--) {
            const t = i / steps;
            const a = tailAng + (headAng - tailAng) * t;
            const thickness = 16 * Math.sin(t * Math.PI * 0.72);
            const rad = rOuter - thickness;
            ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
          }
          ctx.closePath();
          ctx.fill();

          // Outer bright emerald arc edge
          const anticlockwise = dir < 0;
          ctx.lineCap = 'round';
          ctx.strokeStyle = `rgba(74, 222, 128, ${0.92 * fade})`;
          ctx.lineWidth = 4.2;
          ctx.beginPath();
          ctx.arc(0, 0, rOuter, tailAng, headAng, anticlockwise);
          ctx.stroke();

          // Inner blazing white leading razor arc (front 55% of the active sweep)
          const hotTailAng = tailAng + (headAng - tailAng) * 0.45;
          ctx.strokeStyle = `rgba(240, 253, 244, ${0.95 * fade})`;
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.arc(0, 0, rOuter - 2.5, hotTailAng, headAng, anticlockwise);
          ctx.stroke();
        }

        // Physical curved scythe blade tip cutting cleanly through headAng during active stroke
        if (rawHead < 0.98) {
          const tipCos = Math.cos(headAng);
          const tipSin = Math.sin(headAng);
          const perpX = -tipSin * dir;
          const perpY = tipCos * dir;
          ctx.strokeStyle = `rgba(255, 255, 255, ${0.98 * fade})`;
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.moveTo(tipCos * 14, tipSin * 14);
          ctx.quadraticCurveTo(
            tipCos * 30 - perpX * 6,
            tipSin * 30 - perpY * 6,
            tipCos * (rOuter + 3),
            tipSin * (rOuter + 3)
          );
          ctx.stroke();
        }
      }
      ctx.restore();
      return;
    }

    if (u.defId === 'm_bat') {
      // Vampire Bat close melee fang bite & crimson blood-siphon droplets!
      if (progress >= 0.18) {
        const bp = Math.min(1, (progress - 0.18) / 0.82);
        const fade = Math.max(0, 1 - Math.max(0, bp - 0.5) / 0.5);
        ctx.translate(fx, fy);
        ctx.rotate(u.facing);
        ctx.fillStyle = `rgba(255, 255, 255, ${(0.95 * fade).toFixed(2)})`;
        ctx.beginPath();
        ctx.moveTo(1, -6.5);
        ctx.lineTo(9.5, -1.5);
        ctx.lineTo(3.5, -1.5);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(1, 6.5);
        ctx.lineTo(9.5, 1.5);
        ctx.lineTo(3.5, 1.5);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = `rgba(239, 68, 68, ${(0.92 * fade).toFixed(2)})`;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(4, 0, 5 + bp * 7, -0.9, 0.9);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (u.defId === 'm_mole' || u.defId === 'm_beaver' || u.defId === 'm_worker' || u.defId === 'm_skunk') {
      ctx.translate(fx, fy);
      ctx.rotate(u.facing);
      ctx.lineCap = 'round';
      if (u.defId === 'm_mole') {
        // Directional 4-claw excavator sweep matching alternating left/right shovel paws
        const side = u.lastAttackKind === 'lclaw' ? -1 : 1;
        const mp = Math.min(1, Math.max(0, (progress - 0.18) / 0.82));
        const fade = Math.max(0, 1 - Math.max(0, mp - 0.55) / 0.45);
        for (const offset of [-5.5, -1.8, 1.8, 5.5]) {
          ctx.strokeStyle = `rgba(245, 245, 244, ${(0.94 * fade).toFixed(2)})`;
          ctx.lineWidth = Math.abs(offset) < 3 ? 2.6 : 2.0;
          ctx.beginPath();
          ctx.moveTo(-4, offset - 3.5 * side);
          ctx.quadraticCurveTo(5 + mp * 4, offset, 8 + mp * 8, offset + 4.0 * side);
          ctx.stroke();
        }
      } else if (u.defId === 'm_skunk') {
        // Quick modest 3-claw scratch swipe
        const side = u.lastAttackKind === 'lclaw' ? -1 : 1;
        const sp = Math.min(1, Math.max(0, (progress - 0.18) / 0.82));
        const fade = Math.max(0, 1 - Math.max(0, sp - 0.5) / 0.5);
        for (const offset of [-3.6, 0, 3.6]) {
          ctx.strokeStyle = `rgba(226, 232, 240, ${(0.88 * fade).toFixed(2)})`;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(-2, offset - 2.5 * side);
          ctx.lineTo(5 + sp * 6, offset + 2.5 * side);
          ctx.stroke();
        }
      } else if (u.defId === 'm_beaver') {
        // Twin ivory chisel buck-tooth chomp flash
        const bp = Math.min(1, Math.max(0, (progress - 0.18) / 0.82));
        const fade = Math.max(0, 1 - Math.max(0, bp - 0.55) / 0.45);
        ctx.fillStyle = `rgba(254, 249, 195, ${(0.95 * fade).toFixed(2)})`;
        ctx.fillRect(1, -4.5 + bp * 1.4, 5.5, 2.8);
        ctx.fillRect(1, 1.7 - bp * 1.4, 5.5, 2.8);
        ctx.strokeStyle = `rgba(251, 191, 36, ${(0.88 * fade).toFixed(2)})`;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.arc(3, 0, 5 + bp * 5, -0.8, 0.8);
        ctx.stroke();
      } else {
        // Field Mouse rapid twin-incisor nibble
        ctx.strokeStyle = '#fef9c3';
        ctx.lineWidth = 2.0;
        for (const offset of [-2.4, 2.4]) {
          ctx.beginPath();
          ctx.moveTo(-3, offset - 2);
          ctx.lineTo(2 + swing * 7.5, offset + 1.5);
          ctx.stroke();
        }
      }
      ctx.restore();
      return;
    }

    if (u.defId === 'm_porcupine') {
      // Crisp needle-quill launch puff
      const fade = Math.max(0, 1 - progress);
      ctx.translate(ux + Math.cos(u.facing) * 12, uy + Math.sin(u.facing) * 12 - 4);
      ctx.rotate(u.facing);
      ctx.strokeStyle = `rgba(254, 243, 199, ${(0.9 * fade).toFixed(2)})`;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(0, -3.5);
      ctx.lineTo(8 + progress * 5, 0);
      ctx.lineTo(0, 3.5);
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (u.defId === 'r_trex') {
      // Let T-Rex's articulated sprite jaws show the wide gape & snap; draw crisp bone-crunch shock impact on clamp!
      if (progress >= 0.36) {
        const sp = Math.min(1, (progress - 0.36) / 0.64);
        const biteX = ux + Math.cos(u.facing) * (def.size * 1.15);
        const biteY = uy + Math.sin(u.facing) * (def.size * 0.95) - 6;
        ctx.translate(biteX, biteY);
        ctx.rotate(u.facing);
        const fade = Math.max(0, 1 - sp);
        ctx.strokeStyle = `rgba(254, 240, 138, ${0.95 * fade})`;
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.arc(0, 0, 7 + sp * 18, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = `rgba(255, 255, 255, ${0.98 * fade})`;
        ctx.lineWidth = 2.4;
        for (const ang of [-0.65, 0.65, -2.4, 2.4]) {
          ctx.beginPath();
          ctx.moveTo(Math.cos(ang) * 4, Math.sin(ang) * 4);
          ctx.lineTo(Math.cos(ang) * (10 + sp * 14), Math.sin(ang) * (10 + sp * 14));
          ctx.stroke();
        }
      }
      ctx.restore();
      return;
    }

    // Bite / Jaw Chomp (Alligator, Komodo, Anaconda, Gecko, Worker Ant, Soldier Ant)
    const liveBiteTarget =
      u.defId === 'r_anaconda' && u.targetEntityId != null
        ? this.sim.units.find((t) => t.id === u.targetEntityId && t.hp > 0)
        : null;
    const biteAirLift =
      liveBiteTarget &&
      (UNIT_DEFS[liveBiteTarget.defId]?.isFlyer || (liveBiteTarget.flightTimer ?? 0) > 0)
        ? -8
        : 0;
    ctx.translate(fx, fy + biteAirLift);
    ctx.rotate(u.facing);
    const isBigBite =
      u.defId === 'r_komodo' || u.defId === 'r_croc' || u.defId === 'r_anaconda' || u.defId === 'r_tortoise';
    const jawSpan = isBigBite ? 11 : 6;
    const jawLen = isBigBite ? 12 : 7;
    const openAmt = progress < 0.35 ? 0.4 + (progress / 0.35) * 0.6 : Math.max(0.08, 1 - (progress - 0.35) * 1.8);
    const gap = jawSpan * openAmt;

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(-3, -gap);
    ctx.lineTo(jawLen, -gap * 0.25);
    ctx.lineTo(1, -gap * 0.15);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(-3, gap);
    ctx.lineTo(jawLen, gap * 0.25);
    ctx.lineTo(1, gap * 0.15);
    ctx.closePath();
    ctx.fill();

    if (progress >= 0.45) {
      ctx.strokeStyle = u.defId === 'r_komodo' || u.defId === 'r_anaconda' ? '#a3e635' : '#fde047';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(2, -5);
      ctx.lineTo(jawLen * 0.8, 5);
      ctx.moveTo(2, 5);
      ctx.lineTo(jawLen * 0.8, -5);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawEntityBars(
    ctx: CanvasRenderingContext2D,
    cx: number,
    y: number,
    width: number,
    hp: number,
    maxHp: number,
    shield: number,
    maxShield: number,
    poisoned: boolean,
    isBlueTeamBar = false
  ) {
    const x = Math.round(cx - width / 2);
    if (maxShield > 0) {
      ctx.fillStyle = '#141a14';
      ctx.fillRect(x - 1, y - 4, width + 2, 3);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(x, y - 3, Math.max(0, (shield / maxShield) * width), 2);
    }
    ctx.fillStyle = '#141a14';
    ctx.fillRect(x - 1, y, width + 2, 4);
    const ratio = Math.max(0, hp / maxHp);
    ctx.fillStyle = poisoned
      ? '#a3e635'
      : isBlueTeamBar && ratio > 0.5
      ? '#60a5fa'
      : ratio > 0.5
      ? '#4ade80'
      : ratio > 0.25
      ? '#eab308'
      : '#ef4444';
    ctx.fillRect(x, y + 1, ratio * width, 2);
  }

  private getEffectiveUpgrades(owner: PlayerSlot): Record<string, number> {
    if (this.isReplayMode && this.replayCurrentUpgrades[owner]) {
      return this.replayCurrentUpgrades[owner]!;
    }
    return this.sim.getPlayer(owner)?.upgrades ?? {};
  }

  private getUnitUpgMask(owner: PlayerSlot, def: (typeof UNIT_DEFS)[string]): number {
    const upgs = this.getEffectiveUpgrades(owner);
    const hasUnitUpg = Boolean(def.upgradeId && (upgs[def.upgradeId] ?? 0) > 0);
    const hasRaceUpg =
      (def.race === 'insects' && (upgs['i_mass_prod'] ?? 0) > 0) ||
      (def.race === 'reptiles' && (upgs['r_stronger_skin'] ?? 0) > 0) ||
      (def.race === 'mammals' && (upgs['m_pack_bond'] ?? 0) > 0);
    return (hasUnitUpg ? 1 : 0) | (hasRaceUpg ? 2 : 0);
  }

  private renderMinimap() {
    if (!this.minimapCanvas || !this.minimapCtx) return;
    const mctx = this.minimapCtx;
    const mw = this.minimapCanvas.width;
    const mh = this.minimapCanvas.height;
    const tiles = this.mapTiles;
    const worldPx = this.worldSize;
    const scaleX = mw / tiles;
    const scaleY = mh / tiles;

    mctx.fillStyle = '#070b06';
    mctx.fillRect(0, 0, mw, mh);

    const isDesert = this.mapId === 'canyon_pass';
    const isSnow = this.mapId === 'crimson_quarry';
    const isMidDarkGrass = this.mapId === 'split_isle';
    const isDarkGrass = this.mapId === 'ruined_grove' || this.mapId === 'sunken_swamp';
    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        const idx = ty * tiles + tx;
        const fog = this.noFog ? 2 : this.map.fog[idx];
        const tile = this.map.tiles[idx];
        if (tile === 2) {
          mctx.fillStyle = isDesert
            ? fog === 2 ? '#8c5531' : fog === 1 ? '#57341e' : '#382113'
            : fog === 2 ? '#4d5d4a' : fog === 1 ? '#2b3629' : '#1b221a';
        } else if (tile === 3) {
          mctx.fillStyle = isSnow
            ? fog === 2 ? '#7ad0ea' : fog === 1 ? '#4a8599' : '#2d5360'
            : fog === 2 ? '#2563eb' : fog === 1 ? '#1e3a8a' : '#142659';
        } else if (tile === 4) {
          mctx.fillStyle = fog === 2 ? '#92400e' : fog === 1 ? '#451a03' : '#2d1102';
        } else if (tile === 5) {
          mctx.fillStyle = fog === 2 ? '#9ba08e' : fog === 1 ? '#585c4f' : '#383b32';
        } else if (tile === 6) {
          mctx.fillStyle = fog === 2 ? '#b8bda9' : fog === 1 ? '#686c5e' : '#43463c';
        } else {
          mctx.fillStyle = isDesert
            ? fog === 2 ? '#d4af72' : fog === 1 ? '#876d44' : '#524229'
            : isSnow
            ? fog === 2 ? '#dce9f2' : fog === 1 ? '#8fa0ad' : '#58646d'
            : isMidDarkGrass
            ? fog === 2 ? '#4f8b45' : fog === 1 ? '#2c5026' : '#1a3117'
            : isDarkGrass
            ? fog === 2 ? '#44793c' : fog === 1 ? '#264622' : '#162b14'
            : fog === 2 ? '#599b4f' : fog === 1 ? '#32592c' : '#1e371a';
        }
        mctx.fillRect(tx * scaleX, ty * scaleY, Math.ceil(scaleX), Math.ceil(scaleY));
        if (this.mapId === 'thorn_maze' && tile === 2) {
          const topOpen = ty > 0 && this.map.tiles[(ty - 1) * tiles + tx] !== 2;
          const botOpen = ty < tiles - 1 && this.map.tiles[(ty + 1) * tiles + tx] !== 2;
          const leftOpen = tx > 0 && this.map.tiles[ty * tiles + (tx - 1)] !== 2;
          const rightOpen = tx < tiles - 1 && this.map.tiles[ty * tiles + (tx + 1)] !== 2;
          if (topOpen || botOpen || leftOpen || rightOpen) {
            mctx.fillStyle = fog === 2 ? '#7c4521' : fog === 1 ? '#5c3317' : '#3b2110';
            if (topOpen) mctx.fillRect(tx * scaleX, ty * scaleY, Math.ceil(scaleX), 1);
            if (botOpen) mctx.fillRect(tx * scaleX, (ty + 1) * scaleY - 1, Math.ceil(scaleX), 1);
            if (leftOpen) mctx.fillRect(tx * scaleX, ty * scaleY, 1, Math.ceil(scaleY));
            if (rightOpen) mctx.fillRect((tx + 1) * scaleX - 1, ty * scaleY, 1, Math.ceil(scaleY));
          }
        }
      }
    }

    for (const hz of this.map.hazards ?? []) {
      const htx = Math.floor(hz.x / TILE_SIZE);
      const hty = Math.floor(hz.y / TILE_SIZE);
      if (htx < 0 || hty < 0 || htx >= tiles || hty >= tiles) continue;
      const fog = this.noFog ? 2 : this.map.fog[hty * tiles + htx];
      mctx.fillStyle = fog === 2 ? '#b45309' : fog === 1 ? '#78350f' : '#451a03';
      mctx.fillRect(htx * scaleX, hty * scaleY, Math.max(2, scaleX), Math.max(2, scaleY));
    }

    for (const r of this.map.resources) {
      if (r.amount <= 0) continue;
      const fog = this.noFog ? 2 : this.map.fog[r.ty * tiles + r.tx];
      mctx.fillStyle = fog === 0 ? '#9f1239' : '#f43f5e';
      mctx.fillRect(r.tx * scaleX, r.ty * scaleY, Math.max(2, scaleX), Math.max(2, scaleY));
    }

    for (const obs of this.map.obstacles ?? []) {
      if (obs.hp <= 0) continue;
      const fog = this.noFog ? 2 : this.map.fog[obs.ty * tiles + obs.tx];
      mctx.fillStyle = fog === 0 ? '#4b5563' : '#a8a29e';
      mctx.fillRect(
        obs.tx * scaleX,
        obs.ty * scaleY,
        Math.max(2, obs.tileWidth * scaleX),
        Math.max(2, obs.tileHeight * scaleY)
      );
    }

    const treeProp = this.map.props?.find((p) => p.kind === 'swamp_tree');
    if (treeProp) {
      const ttx = treeProp.x / TILE_SIZE;
      const tty = treeProp.y / TILE_SIZE;
      mctx.fillStyle = '#365314';
      mctx.beginPath();
      mctx.arc(ttx * scaleX, tty * scaleY, Math.max(4, scaleX * 2.6), 0, Math.PI * 2);
      mctx.fill();
      mctx.fillStyle = '#65a30d';
      mctx.beginPath();
      mctx.arc(ttx * scaleX, tty * scaleY, Math.max(2.5, scaleX * 1.8), 0, Math.PI * 2);
      mctx.fill();
      mctx.fillStyle = '#5c381f';
      mctx.beginPath();
      mctx.arc(ttx * scaleX, tty * scaleY, Math.max(1.5, scaleX * 0.75), 0, Math.PI * 2);
      mctx.fill();
    }

    if (isSnow && this.map.props) {
      for (const p of this.map.props) {
        if (p.kind !== 'evergreen_tree') continue;
        const ptx = p.x / TILE_SIZE;
        const pty = p.y / TILE_SIZE;
        const f = this.noFog ? 2 : this.map.fog[Math.floor(pty) * tiles + Math.floor(ptx)];
        mctx.fillStyle = f === 2 ? '#1f5342' : f === 1 ? '#193b30' : '#0f241e';
        mctx.fillRect(ptx * scaleX - 1, pty * scaleY - 1, Math.max(2, scaleX * 1.1), Math.max(2, scaleY * 1.1));
      }
    }

    for (const b of this.getRenderBuildings()) {
      const def = BUILDING_DEFS[b.defId];
      mctx.fillStyle = PLAYER_COLORS[b.owner].hex;
      mctx.fillRect(
        b.tx * scaleX,
        b.ty * scaleY,
        Math.max(2, def.tileWidth * scaleX),
        Math.max(2, def.tileHeight * scaleY)
      );
    }

    for (const u of this.sim.units) {
      if (u.transportId != null) continue;
      const tx = Math.floor(u.x / TILE_SIZE);
      const ty = Math.floor(u.y / TILE_SIZE);
      if (
        !this.noFog &&
        !this.sim.areAllies(this.mySlot, u.owner) &&
        (u.isBurrowed || u.cloakTimer > 0 || this.map.fog[ty * tiles + tx] !== 2)
      ) {
        continue;
      }
      mctx.fillStyle = PLAYER_COLORS[u.owner].lightHex;
      mctx.fillRect(tx * scaleX - 0.5, ty * scaleY - 0.5, 2.2, 2.2);
    }

    const vx = Math.max(0, (this.camX / worldPx) * mw);
    const vy = Math.max(0, (this.camY / worldPx) * mh);
    const vw = Math.min(mw - vx, (this.mainCanvas.width / this.zoom / worldPx) * mw);
    const vh = Math.min(mh - vy, ((this.mainCanvas.height - 168) / this.zoom / worldPx) * mh);
    mctx.strokeStyle = '#f8fafc';
    mctx.lineWidth = 1;
    mctx.strokeRect(vx, vy, Math.max(4, vw), Math.max(4, vh));
  }

  // ==================== INPUT EVENTS ====================
  private screenToWorld(sx: number, sy: number) {
    return {
      x: this.camX + sx / this.zoom,
      y: this.camY + sy / this.zoom,
    };
  }

  private handleMouseDown = (e: MouseEvent) => {
    if (this.phase !== 'PLAYING') return;
    const rect = this.mainCanvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    this.mouseScreenX = sx;
    this.mouseScreenY = sy;
    const wpos = this.screenToWorld(sx, sy);
    this.mouseWorldX = wpos.x;
    this.mouseWorldY = wpos.y;

    if (e.button === 1) {
      e.preventDefault();
      this.isMiddlePanning = true;
      this.panStartX = sx;
      this.panStartY = sy;
      return;
    }

    if (this.isReplayMode) {
      if (e.button === 0) {
        this.isBoxSelecting = true;
        this.boxStartX = sx;
        this.boxStartY = sy;
      }
      return;
    }

    if (e.button === 0) {
      const myPlayer = this.getMyPlayer();

      if (this.commandMode === 'placeBuilding' && this.pendingBuildDefId) {
        const def = BUILDING_DEFS[this.pendingBuildDefId];
        const allSelected = this.getSelectedOwnedUnits();
        const buildCapable = allSelected.filter(
          (u) => UNIT_DEFS[u.defId]?.isWorker && !UNIT_DEFS[u.defId]?.cannotBuild
        );
        const workers = def.requiresBeaver ? buildCapable.filter((u) => u.defId === 'm_beaver') : buildCapable;
        const activeOwner =
          this.sim.isSandbox && workers[0]
            ? workers[0].owner
            : this.mySlot;
        const activePlayer = this.sim.getPlayer(activeOwner) ?? myPlayer;

        if (workers.length === 0) {
          if (def.requiresBeaver) {
            this.showAlert('Only Beavers can build that!');
          } else if (allSelected.some((u) => UNIT_DEFS[u.defId]?.cannotBuild)) {
            this.showAlert('Field Mice cannot build — select a Beaver!');
          } else {
            this.showAlert('Select a builder first!');
          }
          sound.error();
          this.emitHud();
          return;
        }

        if (this.isWallOrGate(def.id)) {
          const tx = Math.max(0, Math.min(this.mapTiles - 1, Math.floor(wpos.x / TILE_SIZE)));
          const ty = Math.max(0, Math.min(this.mapTiles - 1, Math.floor(wpos.y / TILE_SIZE)));
          const ori = this.getPreviewWallOrientation(activeOwner, def.id, tx, ty);
          this.isWallDragging = true;
          this.wallDragTiles = [{ tx, ty, orientation: ori }];
          this.lastWallDragTile = { tx, ty };
          return;
        }

        const tx = Math.floor(wpos.x / TILE_SIZE - def.tileWidth / 2 + 0.5);
        const ty = Math.floor(wpos.y / TILE_SIZE - def.tileHeight / 2 + 0.5);
        const effectiveCost = this.sim.getEffectiveBuildingCost(activeOwner, def.id, tx, ty);

        if (activePlayer && activePlayer.minerals < effectiveCost) {
          this.showAlert('Not enough berries!');
          sound.error();
          this.emitHud();
          return;
        }

        const willQueue = Boolean(
          e.shiftKey || (workers.length > 0 && workers.every((w) => w.order === 'build'))
        );
        if (!this.canPlaceBuildingAtClient(def.id, tx, ty)) {
          const tooClose = this.sim.isHqTooCloseToBerries(def.id, tx, ty);
          this.showAlert(
            tooClose
              ? 'Base must stay at least 5 tiles from berry bushes!'
              : willQueue
              ? 'Cannot queue building there'
              : 'Cannot build there'
          );
          sound.error();
          this.emitHud();
          return;
        }

        this.dispatchCommand({
          type: 'placeBuilding',
          defId: def.id,
          tx,
          ty,
          workerIds: workers.map((w) => w.id),
          queue: willQueue,
        });

        if (!e.shiftKey) {
          this.commandMode = 'normal';
          this.pendingBuildDefId = null;
        }
        this.emitHud();
        return;
      }

      if (this.commandMode === 'sandboxSpawn' && this.sandboxSpawnTarget) {
        const target = this.sandboxSpawnTarget;
        if (target.kind === 'building') {
          const def = BUILDING_DEFS[target.defId];
          if (def) {
            if (this.isWallOrGate(def.id)) {
              const tx = Math.max(0, Math.min(this.mapTiles - 1, Math.floor(wpos.x / TILE_SIZE)));
              const ty = Math.max(0, Math.min(this.mapTiles - 1, Math.floor(wpos.y / TILE_SIZE)));
              const ori = this.getPreviewWallOrientation(target.team, def.id, tx, ty);
              this.isWallDragging = true;
              this.wallDragTiles = [{ tx, ty, orientation: ori }];
              this.lastWallDragTile = { tx, ty };
              return;
            }
            const tx = Math.floor(wpos.x / TILE_SIZE - def.tileWidth / 2 + 0.5);
            const ty = Math.floor(wpos.y / TILE_SIZE - def.tileHeight / 2 + 0.5);
            const spawned = this.sim.sandboxSpawnBuilding(target.team, def.id, tx, ty);
            if (!spawned) {
              this.showAlert('Cannot place building there');
              sound.error();
            } else {
              this.drainActiveEvents();
            }
          }
        } else {
          const spawned = this.sim.sandboxSpawnUnit(target.team, target.defId, wpos.x, wpos.y);
          if (spawned.length > 0) {
            this.drainActiveEvents();
          }
        }
        this.emitHud();
        return;
      }

      if (this.commandMode === 'deconstructBuilding') {
        const beavers = this.getSelectedOwnedUnits().filter((u) => u.defId === 'm_beaver');
        if (beavers.length === 0) {
          this.showAlert('Select a Beaver to take apart buildings');
          sound.error();
          this.commandMode = 'normal';
          this.emitHud();
          return;
        }
        const activeOwner = this.sim.isSandbox ? beavers[0].owner : this.mySlot;
        const targetB = this.sim.buildings.find((b) => {
          if (b.owner !== activeOwner) return false;
          return this.buildingContainsPoint(b, wpos.x, wpos.y);
        });
        if (!targetB) {
          this.showAlert('Click one of your buildings to take apart');
          sound.error();
          this.emitHud();
          return;
        }
        const tdef = BUILDING_DEFS[targetB.defId];
        if (
          !this.sim.isSandbox &&
          tdef?.isHq &&
          this.sim.buildings.filter((x) => x.owner === activeOwner && BUILDING_DEFS[x.defId]?.isHq).length <= 1
        ) {
          this.showAlert('Cannot take apart your last HQ!');
          sound.error();
          this.emitHud();
          return;
        }
        this.dispatchCommand({
          type: 'deconstructBuilding',
          unitIds: beavers.map((b) => b.id),
          buildingId: targetB.id,
        });
        if (!e.shiftKey) {
          this.commandMode = 'normal';
        }
        this.emitHud();
        return;
      }

      if (this.commandMode === 'bigWeb') {
        const selected = this.getSelectedOwnedUnits();
        const readySpiders = selected.filter((u) => u.defId === 'i_tarantula' && u.abilityTimer <= 0);
        if (readySpiders.length === 0) {
          this.commandMode = 'normal';
          this.emitHud();
          return;
        }
        const inRange = readySpiders.some((u) => Math.hypot(u.x - wpos.x, u.y - wpos.y) <= 220);
        if (!inRange) {
          this.showAlert('Target must be within Big Web range!');
          sound.error();
          this.emitHud();
          return;
        }
        this.dispatchCommand({
          type: 'triggerAbility',
          unitIds: selected.map((u) => u.id),
          targetX: wpos.x,
          targetY: wpos.y,
        });
        this.commandMode = 'normal';
        this.emitHud();
        return;
      }

      if (this.commandMode === 'stinkSpray') {
        const selected = this.getSelectedOwnedUnits();
        const readySkunks = selected.filter(
          (u) => u.defId === 'm_skunk' && u.abilityTimer <= 0 && (u.disabledTimer ?? 0) <= 0
        );
        if (readySkunks.length === 0) {
          this.commandMode = 'normal';
          this.emitHud();
          return;
        }
        const inRange = readySkunks.some((u) => Math.hypot(u.x - wpos.x, u.y - wpos.y) <= 205);
        if (!inRange) {
          this.showAlert('Target must be within Stink Spray range!');
          sound.error();
          this.emitHud();
          return;
        }
        this.dispatchCommand({
          type: 'triggerAbility',
          unitIds: readySkunks.map((u) => u.id),
          targetX: wpos.x,
          targetY: wpos.y,
        });
        this.commandMode = 'normal';
        this.emitHud();
        return;
      }

      if (this.commandMode === 'leapAttack') {
        const selected = this.getSelectedOwnedUnits();
        const readyAnacondas = selected.filter(
          (u) => u.defId === 'r_anaconda' && u.abilityTimer <= 0 && !(u.leapTimer && u.leapTimer > 0)
        );
        if (readyAnacondas.length === 0) {
          this.commandMode = 'normal';
          this.emitHud();
          return;
        }
        const activeTeam = readyAnacondas[0].owner;
        const targetUnit = this.pickUnitAt(
          wpos.x,
          wpos.y,
          (u) =>
            !this.sim.areAllies(activeTeam, u.owner) &&
            u.hp > 0 &&
            !u.isBurrowed &&
            (this.sim.isSandbox || u.cloakTimer <= 0) &&
            (this.sim.isSandbox || this.sim.isPointVisibleToSlot(this.mySlot, u.x, u.y)),
          14
        );
        const targetB = !targetUnit
          ? this.getRenderBuildings().find((b) => {
              if (this.sim.areAllies(activeTeam, b.owner)) return false;
              const def = BUILDING_DEFS[b.defId];
              return (
                wpos.x >= b.tx * TILE_SIZE - 8 &&
                wpos.x <= (b.tx + def.tileWidth) * TILE_SIZE + 8 &&
                wpos.y >= b.ty * TILE_SIZE - 8 &&
                wpos.y <= (b.ty + def.tileHeight) * TILE_SIZE + 8
              );
            })
          : null;
        const target = targetUnit ?? targetB;
        if (!target) {
          this.showAlert('Leap Strike must target an enemy unit or building!');
          sound.error();
          this.emitHud();
          return;
        }
        const leapRange = 230;
        const inRange = readyAnacondas.some((ac) => {
          if (targetUnit) {
            return Math.hypot(targetUnit.x - ac.x, targetUnit.y - ac.y) - UNIT_DEFS[targetUnit.defId].size <= leapRange;
          }
          const bdef = BUILDING_DEFS[targetB!.defId];
          const px = Math.max(targetB!.tx * TILE_SIZE, Math.min((targetB!.tx + bdef.tileWidth) * TILE_SIZE, ac.x));
          const py = Math.max(targetB!.ty * TILE_SIZE, Math.min((targetB!.ty + bdef.tileHeight) * TILE_SIZE, ac.y));
          return Math.hypot(ac.x - px, ac.y - py) <= leapRange;
        });
        if (!inRange) {
          this.showAlert('Target must be within Leap Strike range!');
          sound.error();
          this.emitHud();
          return;
        }
        this.dispatchCommand({
          type: 'triggerAbility',
          unitIds: selected.map((u) => u.id),
          targetId: target.id,
        });
        this.commandMode = 'normal';
        this.emitHud();
        return;
      }

      if (this.commandMode === 'silkShield') {
        const selected = this.getSelectedOwnedUnits();
        const readyCats = selected.filter(
          (u) => u.defId === 'i_caterpillar' && u.abilityTimer <= 0 && !(u.cocoonTimer && u.cocoonTimer > 0)
        );
        if (readyCats.length === 0) {
          this.commandMode = 'normal';
          this.emitHud();
          return;
        }
        const activeTeam = readyCats[0].owner;
        const targetB = this.sim.buildings.find((b) => {
          if (b.owner !== activeTeam) return false;
          const bdef = BUILDING_DEFS[b.defId];
          return (
            wpos.x >= b.tx * TILE_SIZE &&
            wpos.x <= (b.tx + bdef.tileWidth) * TILE_SIZE &&
            wpos.y >= b.ty * TILE_SIZE &&
            wpos.y <= (b.ty + bdef.tileHeight) * TILE_SIZE
          );
        });
        if (!targetB) {
          this.showAlert('Click one of your buildings to shield with silk!');
          sound.error();
          this.emitHud();
          return;
        }
        if (BUILDING_DEFS[targetB.defId].isSilkTent) {
          this.showAlert('Cannot spin Silk Shield onto a Silk Tent!');
          sound.error();
          this.emitHud();
          return;
        }
        if (targetB.silkShielded && targetB.shield > 0) {
          this.showAlert('Silk Shield does not stack on an already shielded building!');
          sound.error();
          this.emitHud();
          return;
        }
        this.dispatchCommand({
          type: 'triggerAbility',
          unitIds: readyCats.map((u) => u.id),
          targetId: targetB.id,
          abilitySlot: 1,
        });
        this.commandMode = 'normal';
        this.emitHud();
        return;
      }

      if (this.commandMode === 'silkTent') {
        const selected = this.getSelectedOwnedUnits();
        const readyCats = selected.filter(
          (u) => u.defId === 'i_caterpillar' && (u.ability2Timer ?? 0) <= 0 && !(u.cocoonTimer && u.cocoonTimer > 0)
        );
        if (readyCats.length === 0) {
          this.commandMode = 'normal';
          this.emitHud();
          return;
        }
        const activeTeam = readyCats[0].owner;
        const tx = Math.floor(wpos.x / TILE_SIZE - 1);
        const ty = Math.floor(wpos.y / TILE_SIZE - 1);
        const check = this.sim.canPlaceSilkTentAt(activeTeam, tx, ty);
        if (!check.valid) {
          this.showAlert(check.reason ?? 'Cannot pitch Silk Tent here!');
          sound.error();
          this.emitHud();
          return;
        }
        this.dispatchCommand({
          type: 'triggerAbility',
          unitIds: readyCats.map((u) => u.id),
          targetX: (tx + 1.5) * TILE_SIZE,
          targetY: (ty + 1.5) * TILE_SIZE,
          abilitySlot: 2,
        });
        this.commandMode = 'normal';
        this.emitHud();
        return;
      }

      if (this.commandMode === 'powderNectar') {
        const selected = this.getSelectedOwnedUnits();
        const readyBfs = selected.filter(
          (u) => u.defId === 'i_butterfly' && u.abilityTimer <= 0 && (u.disabledTimer ?? 0) <= 0
        );
        if (readyBfs.length === 0) {
          this.commandMode = 'normal';
          this.emitHud();
          return;
        }
        if (!readyBfs.some((u) => Math.hypot(u.x - wpos.x, u.y - wpos.y) <= 240)) {
          this.showAlert('Target must be within Powder Nectar range!');
          sound.error();
          this.emitHud();
          return;
        }
        this.dispatchCommand({
          type: 'triggerAbility',
          unitIds: readyBfs.map((u) => u.id),
          targetX: wpos.x,
          targetY: wpos.y,
          abilitySlot: 1,
        });
        this.commandMode = 'normal';
        this.emitHud();
        return;
      }

      if (this.commandMode === 'butterflyDaze') {
        const selected = this.getSelectedOwnedUnits();
        const readyBfs = selected.filter(
          (u) =>
            u.defId === 'i_butterfly' &&
            (u.ability2Timer ?? 0) <= 0 &&
            (u.disabledTimer ?? 0) <= 0 &&
            !this.sim.isButterflyDazeLocked(u)
        );
        if (readyBfs.length === 0) {
          this.commandMode = 'normal';
          this.emitHud();
          return;
        }
        const activeTeam = readyBfs[0].owner;
        const targetUnit = this.pickUnitAt(
          wpos.x,
          wpos.y,
          (u) =>
            !this.sim.areAllies(activeTeam, u.owner) &&
            u.hp > 0 &&
            !u.isBurrowed &&
            (this.sim.isSandbox || u.cloakTimer <= 0) &&
            (this.sim.isSandbox || this.sim.isPointVisibleToSlot(this.mySlot, u.x, u.y)),
          14
        );
        if (!targetUnit) {
          this.showAlert('Click a visible enemy unit to daze!');
          sound.error();
          this.emitHud();
          return;
        }
        if (
          targetUnit.defId === 'r_trex' ||
          targetUnit.defId === 'm_mammoth' ||
          targetUnit.defId === 'i_queen'
        ) {
          this.showAlert('Cannot daze T-Rex, Colossal Mammoth, or Queen Bee!');
          sound.error();
          this.emitHud();
          return;
        }
        this.dispatchCommand({
          type: 'triggerAbility',
          unitIds: readyBfs.map((u) => u.id),
          targetId: targetUnit.id,
          abilitySlot: 2,
        });
        this.commandMode = 'normal';
        this.emitHud();
        return;
      }

      if (this.commandMode === 'attackMove') {
        const units = this.getSelectedOwnedUnits();
        if (units.length > 0) {
          if (this.isTutorialActive() && this.tutorialStep === 'press_qf' && !this.tutorialStepCompleted) {
            const ants = this.sim.units.filter((u) => this.tutorialRaidAntIds.includes(u.id) && u.hp > 0);
            let clickOk = true;
            if (ants.length > 0) {
              const ax = ants.reduce((s, a) => s + a.x, 0) / ants.length;
              const ay = ants.reduce((s, a) => s + a.y, 0) / ants.length;
              // Allow clicking anywhere in the general direction of the ants (generous 280px radius)
              clickOk = Math.hypot(wpos.x - ax, wpos.y - ay) <= 320 || wpos.x >= this.camX + 120;
            }
            if (!clickOk) {
              this.warnTutorialLocked('Click in the general direction of the enemy Soldier Ants!');
              return;
            }
            this.tutorialQfStage.click = true;
            this.dispatchCommand({
              type: 'attackMove',
              unitIds: units.map((u) => u.id),
              x: wpos.x,
              y: wpos.y,
            });
            this.commandMode = 'normal';
            this.tutorialPaused = false;
            this.completeTutorialStep(1.1);
            this.emitHud();
            return;
          }
          const canTargetOwner = (attackerOwner: PlayerSlot, targetOwner: PlayerSlot) =>
            attackerOwner === targetOwner || !this.sim.areAllies(attackerOwner, targetOwner);
          const targetUnit = this.pickUnitAt(
            wpos.x,
            wpos.y,
            (u) =>
              u.hp > 0 &&
              !u.isBurrowed &&
              units.some((sel) => sel.id !== u.id && canTargetOwner(sel.owner, u.owner)) &&
              (this.sim.isSandbox || u.cloakTimer <= 0 || units.some((sel) => sel.owner === u.owner)) &&
              (this.sim.isSandbox || this.sim.isPointVisibleToSlot(this.mySlot, u.x, u.y)),
            12
          );
          if (targetUnit) {
            const attackerIds = units
              .filter((sel) => sel.id !== targetUnit.id && canTargetOwner(sel.owner, targetUnit.owner))
              .map((u) => u.id);
            if (attackerIds.length > 0) {
              this.dispatchCommand({ type: 'attackTarget', unitIds: attackerIds, targetId: targetUnit.id, focused: true });
            }
          } else {
            const targetB = this.getRenderBuildings().find((b) => {
              if (b.hp <= 0 || !units.some((sel) => canTargetOwner(sel.owner, b.owner))) return false;
              return this.buildingContainsPoint(b, wpos.x, wpos.y, 6);
            });
            if (targetB) {
              const attackerIds = units
                .filter((sel) => canTargetOwner(sel.owner, targetB.owner))
                .map((u) => u.id);
              if (attackerIds.length > 0) {
                this.dispatchCommand({ type: 'attackTarget', unitIds: attackerIds, targetId: targetB.id, focused: true });
              }
            } else {
              const targetObs = this.pickObstacleAt(wpos.x, wpos.y, 6);
              const attackerIds = targetObs
                ? units.filter((sel) => UNIT_DEFS[sel.defId]?.attackDamage > 0).map((u) => u.id)
                : [];
              if (targetObs && attackerIds.length > 0) {
                this.dispatchCommand({ type: 'attackTarget', unitIds: attackerIds, targetId: targetObs.id, focused: true });
              } else {
                this.dispatchCommand({
                  type: 'attackMove',
                  unitIds: units.map((u) => u.id),
                  x: wpos.x,
                  y: wpos.y,
                });
              }
            }
          }
        }
        this.commandMode = 'normal';
        this.emitHud();
        return;
      }

      if (this.commandMode === 'emergeTunnel') {
        const origin = this.sim.buildings.find(
          (b) =>
            b.id === this.pendingTunnelOriginId &&
            (this.noFog || b.owner === this.mySlot) &&
            b.isComplete &&
            BUILDING_DEFS[b.defId]?.isTunnelMound &&
            !b.tunnelPairSpawned
        );
        if (!origin) {
          this.showAlert('Origin Tunnel Mound is no longer available!');
          sound.error();
          this.commandMode = 'normal';
          this.pendingTunnelOriginId = null;
          this.emitHud();
          return;
        }
        const def = BUILDING_DEFS['i_tunnel'];
        const tx = Math.floor(wpos.x / TILE_SIZE - def.tileWidth / 2 + 0.5);
        const ty = Math.floor(wpos.y / TILE_SIZE - def.tileHeight / 2 + 0.5);
        if (!this.canPlaceBuildingAtClient('i_tunnel', tx, ty, true)) {
          this.showAlert('Cannot emerge exit Tunnel Mound there!');
          sound.error();
          this.emitHud();
          return;
        }
        this.dispatchCommand({
          type: 'emergeTunnel',
          originBuildingId: origin.id,
          tx,
          ty,
        });
        this.commandMode = 'normal';
        this.pendingTunnelOriginId = null;
        this.emitHud();
        return;
      }

      if (this.commandMode === 'patrol') {
        const units = this.getSelectedOwnedUnits();
        if (units.length > 0) {
          this.dispatchCommand({
            type: 'patrol',
            unitIds: units.map((u) => u.id),
            x: wpos.x,
            y: wpos.y,
          });
        }
        this.commandMode = 'normal';
        this.emitHud();
        return;
      }

      this.isBoxSelecting = true;
      this.boxStartX = sx;
      this.boxStartY = sy;
      return;
    }

    if (e.button === 2) {
      e.preventDefault();
      if (this.isWallDragging) {
        this.isWallDragging = false;
        this.wallDragTiles = [];
        this.lastWallDragTile = null;
        this.emitHud();
        return;
      }
      if (this.commandMode !== 'normal') {
        this.commandMode = 'normal';
        this.pendingBuildDefId = null;
        this.pendingTunnelOriginId = null;
        this.sandboxSpawnTarget = null;
        this.emitHud();
        return;
      }
      this.handleRightClick(wpos.x, wpos.y);
    }
  };

  private handleMouseMove = (e: MouseEvent) => {
    const rect = this.mainCanvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    this.mouseInsideViewport =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    this.mouseOverHud = e.target !== this.mainCanvas;
    if (this.isMiddlePanning) {
      this.camX -= (sx - this.panStartX) / this.zoom;
      this.camY -= (sy - this.panStartY) / this.zoom;
      this.panStartX = sx;
      this.panStartY = sy;
      this.clampCamera();
    }
    this.mouseScreenX = sx;
    this.mouseScreenY = sy;
    const wpos = this.screenToWorld(sx, sy);
    this.mouseWorldX = wpos.x;
    this.mouseWorldY = wpos.y;

    if (this.isWallDragging && this.lastWallDragTile) {
      const tx = Math.max(0, Math.min(this.mapTiles - 1, Math.floor(wpos.x / TILE_SIZE)));
      const ty = Math.max(0, Math.min(this.mapTiles - 1, Math.floor(wpos.y / TILE_SIZE)));
      let lx = this.lastWallDragTile.tx;
      let ly = this.lastWallDragTile.ty;
      let guard = 0;
      while ((lx !== tx || ly !== ty) && guard < 64) {
        guard++;
        const dx = tx - lx;
        const dy = ty - ly;
        let stepOri: 'h' | 'v';
        if (Math.abs(dx) >= Math.abs(dy)) {
          lx += Math.sign(dx);
          stepOri = 'h';
        } else {
          ly += Math.sign(dy);
          stepOri = 'v';
        }
        if (this.wallDragTiles.length === 1) {
          this.wallDragTiles[0].orientation = stepOri;
        }
        if (
          this.wallDragTiles.length >= 2 &&
          this.wallDragTiles[this.wallDragTiles.length - 2].tx === lx &&
          this.wallDragTiles[this.wallDragTiles.length - 2].ty === ly
        ) {
          this.wallDragTiles.pop();
        } else if (!this.wallDragTiles.some((t) => t.tx === lx && t.ty === ly) && this.wallDragTiles.length < 60) {
          this.wallDragTiles.push({ tx: lx, ty: ly, orientation: stepOri });
        }
        this.wallBuildOrientation = stepOri;
      }
      this.lastWallDragTile = { tx: lx, ty: ly };
    }
  };

  private handleMouseUp = (e: MouseEvent) => {
    if (e.button === 1) {
      this.isMiddlePanning = false;
      return;
    }
    if (e.button === 0 && this.isWallDragging) {
      const tiles = [...this.wallDragTiles];
      this.isWallDragging = false;
      this.wallDragTiles = [];
      this.lastWallDragTile = null;

      if (this.commandMode === 'sandboxSpawn' && this.sandboxSpawnTarget?.kind === 'building') {
        const target = this.sandboxSpawnTarget;
        let anyPlaced = false;
        for (const tile of tiles) {
          const spawned = this.sim.sandboxSpawnBuilding(target.team, target.defId, tile.tx, tile.ty, tile.orientation);
          if (spawned) anyPlaced = true;
        }
        if (!anyPlaced) {
          this.showAlert('Cannot place there');
          sound.error();
        } else {
          this.drainActiveEvents();
        }
        this.emitHud();
        return;
      }

      if (this.commandMode === 'placeBuilding' && this.pendingBuildDefId) {
        const def = BUILDING_DEFS[this.pendingBuildDefId];
        if (def) {
          const allSelected = this.getSelectedOwnedUnits();
          const buildCapable = allSelected.filter(
            (u) => UNIT_DEFS[u.defId]?.isWorker && !UNIT_DEFS[u.defId]?.cannotBuild
          );
          const workers = def.requiresBeaver ? buildCapable.filter((u) => u.defId === 'm_beaver') : buildCapable;
          const activeOwner = this.sim.isSandbox && workers[0] ? workers[0].owner : this.mySlot;
          const activePlayer = this.sim.getPlayer(activeOwner) ?? this.getMyPlayer();

          if (workers.length > 0 && activePlayer) {
            const baseQueue = Boolean(e.shiftKey || workers.every((w) => w.order === 'build'));
            let remaining = activePlayer.minerals;
            const validTiles: Array<{ tx: number; ty: number; orientation: 'h' | 'v' }> = [];
            let blockedReason: 'berries' | 'blocked' | null = null;
            for (const tile of tiles) {
              if (!this.canPlaceBuildingAtClient(def.id, tile.tx, tile.ty)) {
                blockedReason = blockedReason ?? 'blocked';
                continue;
              }
              const cost = this.sim.getEffectiveBuildingCost(activeOwner, def.id, tile.tx, tile.ty);
              if (remaining < cost) {
                blockedReason = 'berries';
                continue;
              }
              remaining -= cost;
              validTiles.push(tile);
            }

            if (validTiles.length > 0) {
              const workerIds = workers.map((w) => w.id);
              validTiles.forEach((tile, idx) => {
                this.dispatchCommand({
                  type: 'placeBuilding',
                  defId: def.id,
                  tx: tile.tx,
                  ty: tile.ty,
                  workerIds,
                  queue: idx > 0 || baseQueue,
                  orientation: tile.orientation,
                });
              });
              if (!e.shiftKey) {
                this.commandMode = 'normal';
                this.pendingBuildDefId = null;
              }
            } else {
              this.showAlert(blockedReason === 'berries' ? 'Not enough berries!' : 'Cannot build there');
              sound.error();
            }
          }
        }
        this.emitHud();
        return;
      }
    }
    if (e.button === 0 && this.isBoxSelecting) {
      this.isBoxSelecting = false;
      const dist = Math.hypot(this.mouseScreenX - this.boxStartX, this.mouseScreenY - this.boxStartY);
      if (dist < 6) {
        this.handleSingleClickSelect(this.mouseWorldX, this.mouseWorldY, e.shiftKey);
      } else {
        this.handleBoxSelect(this.boxStartX, this.boxStartY, this.mouseScreenX, this.mouseScreenY, e.shiftKey);
      }
    }
  };

  private findQueuedBuildAt(
    wx: number,
    wy: number,
    owner?: PlayerSlot
  ): { defId: string; tx: number; ty: number } | null {
    for (const u of this.sim.units) {
      if (owner !== undefined) {
        if (u.owner !== owner) continue;
      } else if (!this.sim.isSandbox && u.owner !== this.mySlot) {
        continue;
      }
      const sites = [
        ...(u.pendingBuildSite ? [u.pendingBuildSite] : []),
        ...u.buildQueue,
      ];
      for (const site of sites) {
        const sdef = BUILDING_DEFS[site.defId];
        if (!sdef) continue;
        const minX = site.tx * TILE_SIZE - 6;
        const maxX = (site.tx + sdef.tileWidth) * TILE_SIZE + 6;
        const minY = site.ty * TILE_SIZE - 6;
        const maxY = (site.ty + sdef.tileHeight) * TILE_SIZE + 6;
        if (wx >= minX && wx <= maxX && wy >= minY && wy <= maxY) {
          return { defId: site.defId, tx: site.tx, ty: site.ty };
        }
      }
    }
    return null;
  }

  private getTempleElevationLift(wx: number, wy: number): number {
    if (this.mapId !== 'ruined_grove') return 0;
    const fx = wx / TILE_SIZE;
    const fy = wy / TILE_SIZE;
    const tx = Math.floor(fx);
    const ty = Math.floor(fy);
    if (tx < 0 || ty < 0 || tx >= this.mapTiles || ty >= this.mapTiles) return 0;
    const t = this.map.tiles[ty * this.mapTiles + tx];
    if (t === 5) return 9;
    if (t === 6) {
      if (ty < 39) return Math.max(0, Math.min(1, (fy - 33) / 5)) * 9;
      if (ty > 44) return Math.max(0, Math.min(1, (51 - fy) / 5)) * 9;
      if (tx < 39) return Math.max(0, Math.min(1, (fx - 33) / 5)) * 9;
      if (tx > 44) return Math.max(0, Math.min(1, (51 - fx) / 5)) * 9;
    }
    return 0;
  }

  private getUnitVisualCenter(u: Unit): { x: number; y: number; airborne: boolean } {
    const def = UNIT_DEFS[u.defId];
    const isFastFlapper = u.defId === 'i_wasp' || u.defId === 'i_dragonfly';
    const isFlyingDraco = (u.flightTimer ?? 0) > 0;
    const isAirborne = Boolean(def.isFlyer) || isFlyingDraco;
    const isLeaping = (u.leapTimer ?? 0) > 0;
    const isSwoop = isLeaping && u.leapKind === 'swoop';
    const isKnockback = isLeaping && u.leapKind === 'knockback';
    const leapDur = Math.max(0.1, u.leapDuration ?? (isSwoop ? 0.28 : isKnockback ? 0.42 : 0.44));
    const leapProgress = isLeaping ? Math.max(0, Math.min(1, 1 - (u.leapTimer ?? 0) / leapDur)) : 0;
    const leapLift = isLeaping
      ? isSwoop
        ? Math.max(0, 1 - leapProgress) * 16
        : isKnockback
        ? Math.sin(leapProgress * Math.PI) * 38
        : Math.sin(leapProgress * Math.PI) * 36
      : 0;
    const groundLift = this.getTempleElevationLift(u.x, u.y);
    const flyLift =
      (def.isFlyer
        ? 8 + Math.sin(u.animTime * (isFastFlapper ? 7.5 : 5)) * 2.3
        : isFlyingDraco
        ? 16 + Math.sin(u.animTime * 4.6 + u.id) * 2.0
        : 0) + leapLift;
    return { x: u.x, y: u.y - groundLift - flyLift, airborne: isAirborne || isLeaping };
  }

  private pickUnitAt(
    wx: number,
    wy: number,
    predicate: (u: Unit) => boolean,
    hitPad = 8,
    mode: 'all' | 'airborneOnly' | 'groundOnly' = 'all'
  ): Unit | null {
    let bestAir: Unit | null = null;
    let bestAirScore = Infinity;
    let bestAirY = -Infinity;
    let bestGround: Unit | null = null;
    let bestGroundScore = Infinity;
    let bestGroundY = -Infinity;

    for (const u of this.sim.units) {
      if (u.transportId != null) continue;
      if (!predicate(u)) continue;
      const udef = UNIT_DEFS[u.defId];
      if (!udef) continue;
      const vis = this.getUnitVisualCenter(u);
      if (vis.airborne) {
        if (mode === 'groundOnly') continue;
        const r = Math.max(15, udef.size + hitPad);
        const dist = Math.hypot(vis.x - wx, vis.y - wy);
        if (dist <= r) {
          const score = dist / r;
          if (score < bestAirScore - 1e-4 || (Math.abs(score - bestAirScore) <= 1e-4 && u.y > bestAirY)) {
            bestAir = u;
            bestAirScore = score;
            bestAirY = u.y;
          }
        }
      } else {
        if (mode === 'airborneOnly') continue;
        const r = udef.size + hitPad;
        const dist = Math.hypot(vis.x - wx, vis.y - wy);
        if (dist <= r) {
          const score = dist / r;
          if (score < bestGroundScore - 1e-4 || (Math.abs(score - bestGroundScore) <= 1e-4 && u.y > bestGroundY)) {
            bestGround = u;
            bestGroundScore = score;
            bestGroundY = u.y;
          }
        }
      }
    }

    return bestAir ?? bestGround;
  }

  private handleSingleClickSelect(wx: number, wy: number, shift: boolean) {
    const now = performance.now();
    const currentUnitIds = this.getSelectedOwnedUnits().map((u) => u.id);
    const currentWorkerIds = this.getSelectedOwnedUnits()
      .filter((u) => UNIT_DEFS[u.defId]?.isWorker && !UNIT_DEFS[u.defId]?.cannotBuild)
      .map((u) => u.id);

    const canSelectUnit = (u: Unit) => this.noFog || u.owner === this.mySlot;
    const clickedAirborneUnit = this.pickUnitAt(wx, wy, canSelectUnit, 8, 'airborneOnly');
    if (clickedAirborneUnit) {
      if (this.lastClickedUnitId === clickedAirborneUnit.id && now - this.lastClickTime < 350) {
        const viewLeft = this.camX;
        const viewTop = this.camY;
        const viewRight = this.camX + this.mainCanvas.width / this.zoom;
        const viewBottom = this.camY + (this.mainCanvas.height - 168) / this.zoom;
        this.selectedUnitIds = this.sim.units
          .filter(
            (u) =>
              u.transportId == null &&
              u.owner === clickedAirborneUnit.owner &&
              u.defId === clickedAirborneUnit.defId &&
              u.x >= viewLeft &&
              u.x <= viewRight &&
              u.y >= viewTop &&
              u.y <= viewBottom
          )
          .map((u) => u.id);
      } else if (shift) {
        if (this.selectedUnitIds.includes(clickedAirborneUnit.id)) {
          this.selectedUnitIds = this.selectedUnitIds.filter((id) => id !== clickedAirborneUnit.id);
        } else {
          this.selectedUnitIds = [...this.selectedUnitIds, clickedAirborneUnit.id];
        }
      } else {
        this.selectedUnitIds = [clickedAirborneUnit.id];
      }
      this.selectedBuildingIds = [];
      this.commandMode = 'normal';
      this.buildMenuCategory = null;
      this.lastClickTime = now;
      this.lastClickedUnitId = clickedAirborneUnit.id;
      this.lastBuildingTap = { time: 0, buildingId: null, queuedKey: null, workerIds: [], unitIds: [] };
      sound.select(clickedAirborneUnit.race);
      this.emitHud();
      return;
    }

    const selectedHarvesters = this.getSelectedOwnedUnits().filter(
      (u) => UNIT_DEFS[u.defId]?.isWorker && !UNIT_DEFS[u.defId]?.cannotGather
    );
    if (!this.isReplayMode && selectedHarvesters.length > 0 && !shift) {
      const berry = this.map.resources.find((r) => r.amount > 0 && Math.hypot(r.x - wx, r.y - wy) <= 22);
      if (berry) {
        this.dispatchCommand({
          type: 'harvest',
          unitIds: selectedHarvesters.map((w) => w.id),
          resourceId: berry.id,
        });
        this.emitHud();
        return;
      }
    }

    // Check double-tap on a queued building blueprint with worker(s) selected
    const queuedSite = this.isReplayMode ? null : this.findQueuedBuildAt(wx, wy);
    const queuedKey = queuedSite ? `${queuedSite.defId}:${queuedSite.tx}:${queuedSite.ty}` : null;
    if (
      !this.isReplayMode &&
      queuedSite &&
      queuedKey &&
      !shift &&
      this.lastBuildingTap.queuedKey === queuedKey &&
      now - this.lastBuildingTap.time < 450
    ) {
      const workerIds = currentWorkerIds.length > 0 ? currentWorkerIds : this.lastBuildingTap.workerIds;
      if (workerIds.length > 0) {
        this.selectedUnitIds = workerIds;
        this.selectedBuildingIds = [];
        this.commandMode = 'normal';
        this.buildMenuCategory = null;
        this.lastBuildingTap = { time: 0, buildingId: null, queuedKey: null, workerIds: [], unitIds: [] };
        this.dispatchCommand({
          type: 'joinQueuedBuild',
          unitIds: workerIds,
          defId: queuedSite.defId,
          tx: queuedSite.tx,
          ty: queuedSite.ty,
        });
        this.emitHud();
        return;
      }
    }

    // Check double-tap on a controllable building, or single click on any visible/last-seen explored building
    const clickedBuilding = this.getRenderBuildings().find((b) => this.buildingContainsPoint(b, wx, wy));
    const clickedOwnedBuilding =
      clickedBuilding && (this.noFog || clickedBuilding.owner === this.mySlot);
    if (
      clickedBuilding &&
      clickedOwnedBuilding &&
      !shift &&
      this.lastBuildingTap.buildingId === clickedBuilding.id &&
      now - this.lastBuildingTap.time < 450
    ) {
      const bdef = BUILDING_DEFS[clickedBuilding.defId];
      if (!this.isReplayMode && this.lastBuildingTap.workerIds.length > 0) {
        const tapWorkers = this.sim.units.filter(
          (u) => u.owner === clickedBuilding.owner && this.lastBuildingTap.workerIds.includes(u.id)
        );
        const hasCarriers = tapWorkers.some((w) => w.carryingAmount > 0);
        const canHelp =
          !clickedBuilding.isComplete ||
          (bdef.isHq && hasCarriers) ||
          (bdef.isMonument && clickedBuilding.defId !== 'm_iceberg' && !clickedBuilding.excavateComplete) ||
          (clickedBuilding.isComplete &&
            clickedBuilding.hp < clickedBuilding.maxHp &&
            tapWorkers.some((w) => UNIT_DEFS[w.defId]?.isRepairer));
        if (canHelp && tapWorkers.length > 0) {
          this.selectedUnitIds = tapWorkers.map((w) => w.id);
          this.selectedBuildingIds = [];
          this.commandMode = 'normal';
          this.buildMenuCategory = null;
          this.lastBuildingTap = { time: 0, buildingId: null, queuedKey: null, workerIds: [], unitIds: [] };
          this.dispatchCommand({
            type: 'interactBuilding',
            unitIds: tapWorkers.map((w) => w.id),
            buildingId: clickedBuilding.id,
          });
          this.emitHud();
          return;
        }
      }
      const viewLeft = this.camX;
      const viewTop = this.camY;
      const viewRight = this.camX + this.mainCanvas.width / this.zoom;
      const viewBottom = this.camY + (this.mainCanvas.height - 168) / this.zoom;
      const allSameType = this.sim.buildings
        .filter(
          (b) =>
            b.owner === clickedBuilding.owner &&
            b.defId === clickedBuilding.defId &&
            (b.id === clickedBuilding.id ||
              (b.x >= viewLeft && b.x <= viewRight && b.y >= viewTop && b.y <= viewBottom))
        )
        .map((b) => b.id);
      this.selectedBuildingIds = allSameType.length > 0 ? allSameType : [clickedBuilding.id];
      this.selectedUnitIds = [];
      this.commandMode = 'normal';
      this.buildMenuCategory = null;
      this.lastBuildingTap = { time: 0, buildingId: null, queuedKey: null, workerIds: [], unitIds: [] };
      sound.select(clickedBuilding.race);
      this.emitHud();
      return;
    }

    const clickedUnit = this.pickUnitAt(wx, wy, canSelectUnit, 8, 'groundOnly');
    if (clickedUnit) {
      if (this.lastClickedUnitId === clickedUnit.id && now - this.lastClickTime < 350) {
        const viewLeft = this.camX;
        const viewTop = this.camY;
        const viewRight = this.camX + this.mainCanvas.width / this.zoom;
        const viewBottom = this.camY + (this.mainCanvas.height - 168) / this.zoom;
        this.selectedUnitIds = this.sim.units
          .filter(
            (u) =>
              u.transportId == null &&
              u.owner === clickedUnit.owner &&
              u.defId === clickedUnit.defId &&
              u.x >= viewLeft &&
              u.x <= viewRight &&
              u.y >= viewTop &&
              u.y <= viewBottom
          )
          .map((u) => u.id);
      } else if (shift) {
        if (this.selectedUnitIds.includes(clickedUnit.id)) {
          this.selectedUnitIds = this.selectedUnitIds.filter((id) => id !== clickedUnit.id);
        } else {
          this.selectedUnitIds = [...this.selectedUnitIds, clickedUnit.id];
        }
      } else {
        this.selectedUnitIds = [clickedUnit.id];
      }
      this.selectedBuildingIds = [];
      this.commandMode = 'normal';
      this.buildMenuCategory = null;
      this.lastClickTime = now;
      this.lastClickedUnitId = clickedUnit.id;
      this.lastBuildingTap = { time: 0, buildingId: null, queuedKey: null, workerIds: [], unitIds: [] };
      sound.select(clickedUnit.race);
      this.emitHud();
      return;
    }

    if (clickedBuilding) {
      if (!clickedOwnedBuilding) {
        this.lastBuildingTap = { time: 0, buildingId: null, queuedKey: null, workerIds: [], unitIds: [] };
        this.selectedBuildingIds = [clickedBuilding.id];
        this.selectedUnitIds = [];
        this.commandMode = 'normal';
        this.buildMenuCategory = null;
        sound.select(clickedBuilding.race);
        this.emitHud();
        return;
      }
      this.lastBuildingTap = {
        time: now,
        buildingId: clickedBuilding.id,
        queuedKey: null,
        workerIds: currentWorkerIds,
        unitIds: currentUnitIds,
      };
      const clickIds = [clickedBuilding.id];
      if (shift) {
        const ownedSelected = this.selectedBuildingIds.filter((id) => {
          const sb = this.sim.buildings.find((x) => x.id === id);
          return Boolean(sb && (this.noFog || sb.owner === this.mySlot));
        });
        const allIncluded = clickIds.every((id) => ownedSelected.includes(id));
        if (allIncluded) {
          this.selectedBuildingIds = ownedSelected.filter((id) => !clickIds.includes(id));
        } else {
          this.selectedBuildingIds = Array.from(new Set([...ownedSelected, ...clickIds]));
        }
      } else {
        this.selectedBuildingIds = clickIds;
      }
      this.selectedUnitIds = [];
      this.commandMode = 'normal';
      this.buildMenuCategory = null;
      sound.select(clickedBuilding.race);
      this.emitHud();
      return;
    }

    if (queuedSite && queuedKey && currentWorkerIds.length > 0 && !shift) {
      // Keep workers selected on first tap of a queued blueprint so second tap immediately starts building
      this.lastBuildingTap = {
        time: now,
        buildingId: null,
        queuedKey,
        workerIds: currentWorkerIds,
        unitIds: currentUnitIds,
      };
      this.commandMode = 'normal';
      this.buildMenuCategory = null;
      this.emitHud();
      return;
    }

    if (!shift) {
      this.lastBuildingTap = { time: 0, buildingId: null, queuedKey: null, workerIds: [], unitIds: [] };
      this.selectedUnitIds = [];
      this.selectedBuildingIds = [];
      this.commandMode = 'normal';
      this.buildMenuCategory = null;
      this.emitHud();
    }
  }

  private handleBoxSelect(sx0: number, sy0: number, sx1: number, sy1: number, shift: boolean) {
    const w0 = this.screenToWorld(Math.min(sx0, sx1), Math.min(sy0, sy1));
    const w1 = this.screenToWorld(Math.max(sx0, sx1), Math.max(sy0, sy1));
    const hits = this.sim.units.filter((u) => {
      if (u.transportId != null) return false;
      if (!this.noFog && u.owner !== this.mySlot) return false;
      const def = UNIT_DEFS[u.defId];
      const r = def.size * 0.75;
      const vis = this.getUnitVisualCenter(u);
      return (
        vis.x + r >= w0.x &&
        vis.x - r <= w1.x &&
        (u.y + r >= w0.y || vis.y + r >= w0.y) &&
        (u.y - r <= w1.y || vis.y - r <= w1.y)
      );
    });
    if (hits.length === 0) return;

    const chosen = hits.map((u) => u.id);

    if (shift) {
      const merged = Array.from(new Set([...this.selectedUnitIds, ...chosen]));
      this.selectedUnitIds = merged;
    } else {
      this.selectedUnitIds = chosen;
    }
    this.selectedBuildingIds = [];
    this.commandMode = 'normal';
    this.buildMenuCategory = null;
    sound.select(hits[0].race);
    this.emitHud();
  }

  private handleRightClick(wx: number, wy: number) {
    if (this.isTutorialActive() && !this.isTutorialFreePlay()) {
      this.warnTutorialLocked('Follow the tutorial step first!');
      return;
    }
    if (this.isReplayMode || this.sim.startCountdown > 0) return;
    const selBs = this.getSelectedOwnedBuildings();
    if (selBs.length > 0) {
      const sightPosts = selBs.filter((b) => b.defId === 'm_sightpost' && b.isComplete);
      if (sightPosts.length > 0) {
        const enemyUnit = this.pickUnitAt(
          wx,
          wy,
          (u) =>
            sightPosts.some((b) => !this.sim.areAllies(b.owner, u.owner)) &&
            !u.isBurrowed &&
            (this.sim.isSandbox || u.cloakTimer <= 0) &&
            (this.sim.isSandbox || this.sim.isPointVisibleToSlot(this.mySlot, u.x, u.y)),
          10
        );
        if (enemyUnit) {
          const matching = sightPosts.filter((b) => !this.sim.areAllies(b.owner, enemyUnit.owner));
          this.dispatchCommand({
            type: 'focusBuildingTarget',
            buildingIds: matching.map((b) => b.id),
            targetId: enemyUnit.id,
          });
          sound.order('attack', matching[0].race);
          this.emitHud();
          return;
        }

        const enemyB = this.getRenderBuildings().find((b) => {
          if (!sightPosts.some((sb) => !this.sim.areAllies(sb.owner, b.owner))) return false;
          return this.buildingContainsPoint(b, wx, wy);
        });
        if (enemyB) {
          const matching = sightPosts.filter((b) => !this.sim.areAllies(b.owner, enemyB.owner));
          this.dispatchCommand({
            type: 'focusBuildingTarget',
            buildingIds: matching.map((b) => b.id),
            targetId: enemyB.id,
          });
          sound.order('attack', matching[0].race);
          this.emitHud();
          return;
        }

        if (!selBs.some((b) => BUILDING_DEFS[b.defId].trains) && sightPosts.some((b) => b.focusTargetId != null)) {
          this.dispatchCommand({
            type: 'focusBuildingTarget',
            buildingIds: sightPosts.map((b) => b.id),
            targetId: null,
          });
          this.emitHud();
          return;
        }
      }

      let updated = false;
      for (const b of selBs) {
        if (BUILDING_DEFS[b.defId].trains) {
          this.dispatchCommand({ type: 'setRally', buildingId: b.id, x: wx, y: wy });
          updated = true;
        }
      }
      if (updated) this.emitHud();
      return;
    }

    const units = this.getSelectedOwnedUnits();
    if (units.length === 0) return;
    const activeTeam = units[0].owner;
    const unitIds = units.map((u) => u.id);

    const enemyUnit = this.pickUnitAt(
      wx,
      wy,
      (u) =>
        units.some((sel) => !this.sim.areAllies(sel.owner, u.owner)) &&
        !u.isBurrowed &&
        (this.sim.isSandbox || u.cloakTimer <= 0) &&
        (this.sim.isSandbox || this.sim.isPointVisibleToSlot(this.mySlot, u.x, u.y)),
      10
    );
    if (enemyUnit) {
      const attackerIds = units
        .filter((sel) => !this.sim.areAllies(sel.owner, enemyUnit.owner) && UNIT_DEFS[sel.defId]?.attackDamage > 0)
        .map((u) => u.id);
      if (attackerIds.length > 0) {
        this.dispatchCommand({ type: 'attackTarget', unitIds: attackerIds, targetId: enemyUnit.id, focused: false });
        return;
      }
    }

    const enemyB = this.sim.buildings.find((b) => {
      if (!units.some((sel) => !this.sim.areAllies(sel.owner, b.owner))) return false;
      return this.buildingContainsPoint(b, wx, wy);
    });
    if (enemyB) {
      const attackerIds = units
        .filter((sel) => !this.sim.areAllies(sel.owner, enemyB.owner) && UNIT_DEFS[sel.defId]?.attackDamage > 0)
        .map((u) => u.id);
      if (attackerIds.length > 0) {
        this.dispatchCommand({ type: 'attackTarget', unitIds: attackerIds, targetId: enemyB.id, focused: false });
        return;
      }
    }

    const targetObs = this.pickObstacleAt(wx, wy, 4);
    if (targetObs) {
      const attackerIds = units
        .filter((sel) => UNIT_DEFS[sel.defId]?.attackDamage > 0)
        .map((u) => u.id);
      if (attackerIds.length > 0) {
        this.dispatchCommand({ type: 'attackTarget', unitIds: attackerIds, targetId: targetObs.id, focused: false });
        return;
      }
    }

    const friendlyElephant = this.sim.units.find((u) => {
      if (u.defId !== 'm_elephant' || u.hp <= 0 || u.transportId != null) return false;
      if (!units.some((sel) => sel.owner === u.owner && sel.id !== u.id)) return false;
      const udef = UNIT_DEFS[u.defId];
      return Math.hypot(u.x - wx, u.y - wy) <= udef.size + 12;
    });
    if (friendlyElephant) {
      const candidates = units.filter(
        (sel) => sel.owner === friendlyElephant.owner && sel.id !== friendlyElephant.id
      );
      const eligible = candidates.filter(
        (sel) =>
          !sel.isBurrowed &&
          !(sel.flightTimer && sel.flightTimer > 0) &&
          canUnitBoardElephant(UNIT_DEFS[sel.defId])
      );
      if (eligible.length === 0) {
        this.showAlert('War Rhinos, Vampire Bats & giant beasts cannot board War Elephants!');
        sound.error();
        return;
      }
      const cap = this.sim.getElephantCapacity(friendlyElephant);
      const usedSupply = this.sim.getElephantUsedSupply(friendlyElephant);
      if (usedSupply >= cap) {
        this.showAlert(`Elephant platform full (${usedSupply}/${cap} supply)`);
        sound.error();
        return;
      }
      const fitting = eligible.filter(
        (sel) => this.sim.getUnitBoardingSupplyCost(UNIT_DEFS[sel.defId]) <= cap - usedSupply
      );
      if (fitting.length === 0) {
        this.showAlert(`Not enough Elephant platform space (${usedSupply}/${cap} supply)`);
        sound.error();
        return;
      }
      this.dispatchCommand({
        type: 'boardElephant',
        unitIds: fitting.map((u) => u.id),
        elephantId: friendlyElephant.id,
      });
      this.emitHud();
      return;
    }

    const friendlyTunnel = this.sim.buildings.find((b) => {
      if (b.owner !== activeTeam || !b.isComplete) return false;
      const def = BUILDING_DEFS[b.defId];
      if (!def.isTunnelMound) return false;
      return (
        wx >= b.tx * TILE_SIZE &&
        wx <= (b.tx + def.tileWidth) * TILE_SIZE &&
        wy >= b.ty * TILE_SIZE &&
        wy <= (b.ty + def.tileHeight) * TILE_SIZE
      );
    });
    if (friendlyTunnel) {
      const groundUnits = units.filter((u) => !UNIT_DEFS[u.defId].isFlyer && !(u.flightTimer && u.flightTimer > 0));
      const flyers = units.filter((u) => UNIT_DEFS[u.defId].isFlyer || (u.flightTimer ?? 0) > 0);
      const otherMounds = this.sim.buildings
        .filter(
          (b) =>
            b.owner === activeTeam &&
            b.isComplete &&
            BUILDING_DEFS[b.defId].isTunnelMound &&
            b.id !== friendlyTunnel.id
        )
        .sort((a, b) => a.id - b.id);
      if (groundUnits.length === 0) {
        this.showAlert('Only ground units can travel through Tunnel Mounds');
        sound.error();
        if (flyers.length > 0) {
          this.dispatchCommand({ type: 'move', unitIds: flyers.map((u) => u.id), x: wx, y: wy });
        }
        return;
      }
      if (otherMounds.length === 0) {
        this.showAlert('Click this Tunnel Mound and press R to emerge its linked exit!');
        sound.error();
        this.dispatchCommand({ type: 'move', unitIds, x: wx, y: wy });
        return;
      }
      const destTunnel =
        (friendlyTunnel.linkedTunnelId != null
          ? otherMounds.find((b) => b.id === friendlyTunnel.linkedTunnelId)
          : undefined) ??
        otherMounds.find((b) => b.id > friendlyTunnel.id) ??
        otherMounds[0];
      this.dispatchCommand({
        type: 'enterTunnel',
        unitIds: groundUnits.map((u) => u.id),
        originBuildingId: friendlyTunnel.id,
        destBuildingId: destTunnel.id,
      });
      if (flyers.length > 0) {
        this.dispatchCommand({ type: 'move', unitIds: flyers.map((u) => u.id), x: wx, y: wy });
      }
      return;
    }

    const friendlySightPost = this.sim.buildings.find((b) => {
      if (b.defId !== 'm_sightpost' || !b.isComplete) return false;
      if (!units.some((sel) => sel.owner === b.owner)) return false;
      const def = BUILDING_DEFS[b.defId];
      return (
        wx >= b.tx * TILE_SIZE &&
        wx <= (b.tx + def.tileWidth) * TILE_SIZE &&
        wy >= b.ty * TILE_SIZE &&
        wy <= (b.ty + def.tileHeight) * TILE_SIZE
      );
    });
    if (friendlySightPost) {
      const sameOwnerUnits = units.filter((sel) => sel.owner === friendlySightPost.owner);
      const garrisonables = sameOwnerUnits.filter(
        (sel) => (sel.defId === 'm_monkey' || sel.defId === 'm_porcupine') && !sel.isBurrowed
      );
      const onlyWorkers = sameOwnerUnits.every(
        (sel) => UNIT_DEFS[sel.defId]?.isWorker || UNIT_DEFS[sel.defId]?.isRepairer
      );
      if (garrisonables.length > 0) {
        const hasAliveGarrison =
          friendlySightPost.garrisonUnitId != null &&
          this.sim.units.some((u) => u.id === friendlySightPost.garrisonUnitId && u.hp > 0);
        if (hasAliveGarrison) {
          this.showAlert('Sight Post already holds 1 lookout unit (1/1)!');
          sound.error();
          return;
        }
        this.dispatchCommand({
          type: 'boardSightPost',
          unitIds: garrisonables.map((m) => m.id),
          buildingId: friendlySightPost.id,
        });
        this.emitHud();
        return;
      }
      if (!onlyWorkers || friendlySightPost.hp >= friendlySightPost.maxHp) {
        this.showAlert('Only 1 Rock Monkey or Porcupine can be placed in a Sight Post!');
        sound.error();
        return;
      }
    }

    const workers = units.filter((u) => UNIT_DEFS[u.defId]?.isWorker || UNIT_DEFS[u.defId]?.isRepairer);
    if (workers.length > 0) {
      const workerIds = workers.map((w) => w.id);
      const queuedSite = this.findQueuedBuildAt(wx, wy, activeTeam);
      if (queuedSite) {
        const builders = workers.filter((w) => !UNIT_DEFS[w.defId]?.cannotBuild);
        if (builders.length > 0) {
          this.dispatchCommand({
            type: 'joinQueuedBuild',
            unitIds: builders.map((w) => w.id),
            defId: queuedSite.defId,
            tx: queuedSite.tx,
            ty: queuedSite.ty,
          });
          this.emitHud();
          return;
        }
      }
      const res = this.map.resources.find((r) => r.amount > 0 && Math.hypot(r.x - wx, r.y - wy) <= 22);
      if (res) {
        const harvesters = workers.filter((w) => !UNIT_DEFS[w.defId]?.cannotGather);
        if (harvesters.length > 0) {
          this.dispatchCommand({ type: 'harvest', unitIds: harvesters.map((w) => w.id), resourceId: res.id });
        } else {
          this.showAlert('Beavers are pure builders and cannot collect berries!');
          sound.error();
        }
        return;
      }

      const friendlyB = this.sim.buildings.find((b) => {
        if (b.owner !== activeTeam) return false;
        const def = BUILDING_DEFS[b.defId];
        return (
          wx >= b.tx * TILE_SIZE &&
          wx <= (b.tx + def.tileWidth) * TILE_SIZE &&
          wy >= b.ty * TILE_SIZE &&
          wy <= (b.ty + def.tileHeight) * TILE_SIZE
        );
      });
      if (friendlyB) {
        this.dispatchCommand({ type: 'interactBuilding', unitIds: workerIds, buildingId: friendlyB.id });
        return;
      }
    }

    this.dispatchCommand({ type: 'move', unitIds, x: wx, y: wy });
  }

  private handleWheel = (e: WheelEvent) => {
    if (this.phase !== 'PLAYING') return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.91;
    const newZoom = Math.max(0.85, Math.min(1.85, this.zoom * factor));
    const worldBefore = this.screenToWorld(this.mouseScreenX, this.mouseScreenY);
    this.zoom = newZoom;
    this.camX = worldBefore.x - this.mouseScreenX / this.zoom;
    this.camY = worldBefore.y - this.mouseScreenY / this.zoom;
    this.clampCamera();
  };

  private isTypingInField(target: EventTarget | null): boolean {
    if (!target || !(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  private handleKeyDown = (e: KeyboardEvent) => {
    if (this.isTypingInField(e.target)) {
      if (e.code === 'Escape' && e.target instanceof HTMLElement) {
        e.target.blur();
      }
      return;
    }
    this.heldKeys.add(e.code);

    if (this.phase === 'PLAYING') {
      if (this.isReplayMode) {
        if (e.code === 'Escape') {
          this.exitReplay();
        } else if (e.code === 'Space') {
          e.preventDefault();
          this.toggleReplayPlay();
        } else if (e.code === 'KeyH') {
          this.uiCenterHome();
        }
        return;
      }
      if (!this.isOnline && !e.ctrlKey && !e.metaKey && !e.altKey && /^[a-zA-Z]$/.test(e.key)) {
        this.cheatBuffer = (this.cheatBuffer + e.key.toLowerCase()).slice(-15);
        if (this.cheatBuffer === 'loganloganlogan') {
          this.cheatBuffer = '';
          this.sim.activateTestMode(this.mySlot);
          const ev = this.sim.drainEventsFor(this.mySlot);
          this.consumeEvents(ev);
          this.emitHud();
          return;
        }
      }

      if (e.code === 'Escape') {
        if (this.isTutorialActive() && this.tutorialPaused) {
          return;
        }
        if (this.isWallDragging) {
          this.isWallDragging = false;
          this.wallDragTiles = [];
          this.lastWallDragTile = null;
          this.emitHud();
        } else if (this.commandMode !== 'normal') {
          this.commandMode = 'normal';
          this.pendingBuildDefId = null;
          this.pendingTunnelOriginId = null;
          this.sandboxSpawnTarget = null;
          this.emitHud();
        } else if (this.buildMenuCategory !== null) {
          this.buildMenuCategory = null;
          this.emitHud();
        } else {
          this.setPhase('PAUSED');
        }
        return;
      }

      if (
        (e.code === 'Tab' || e.code === 'KeyB') &&
        ((this.commandMode === 'placeBuilding' && this.isWallOrGate(this.pendingBuildDefId)) ||
          (this.commandMode === 'sandboxSpawn' &&
            this.sandboxSpawnTarget?.kind === 'building' &&
            this.isWallOrGate(this.sandboxSpawnTarget.defId)))
      ) {
        e.preventDefault();
        this.wallOrientationManual = true;
        this.wallBuildOrientation = this.wallBuildOrientation === 'h' ? 'v' : 'h';
        if (this.isWallDragging && this.wallDragTiles.length === 1) {
          this.wallDragTiles[0].orientation = this.wallBuildOrientation;
        }
        this.emitHud();
        return;
      }

      if (this.isTutorialActive() && this.tutorialPaused && this.tutorialStep === 'press_qf') {
        if (e.code === 'KeyQ') {
          this.uiSelectAllArmy();
        } else if (e.code === 'KeyF') {
          this.uiUnitOrder('attackMove');
        }
        return;
      }

      if (e.code === 'KeyQ') {
        this.uiSelectAllArmy();
        return;
      }
      if (e.code === 'KeyE') {
        this.uiSelectIdleWorker();
        return;
      }
      if (e.code === 'KeyH') {
        this.uiCenterHome();
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (this.lastAlertLocation) {
          this.centerCameraOn(this.lastAlertLocation.x, this.lastAlertLocation.y);
          this.lastAlertLocation = null;
        } else {
          this.uiCenterHome();
        }
        return;
      }

      let digitNum: number | null = null;
      if (e.code.startsWith('Digit') && e.code.length === 6) {
        const parsed = Number(e.code.slice(5));
        if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 9) digitNum = parsed;
      } else if (e.code.startsWith('Numpad') && e.code.length === 7) {
        const parsed = Number(e.code.slice(6));
        if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 9) digitNum = parsed;
      } else if (/^[0-9]$/.test(e.key)) {
        digitNum = Number(e.key);
      }

      if (digitNum !== null && !e.altKey) {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          e.stopPropagation();
          this.uiAssignControlGroup(digitNum);
          return;
        }

        if (this.selectedBuildingIds.length > 0) {
          const completed = this.getSelectedOwnedBuildings().filter((x) => x.isComplete);
          if (digitNum === 0) {
            for (const b of completed) {
              const trainList = BUILDING_DEFS[b.defId].trains ?? [];
              if (trainList.length >= 10) {
                this.uiTrainUnit(trainList[9]);
                return;
              }
            }
          } else if (digitNum >= 1 && digitNum <= 9) {
            for (const b of completed) {
              const def = BUILDING_DEFS[b.defId];
              const trainList = def.trains ?? [];
              const upgList = def.upgrades ?? [];
              if (digitNum <= trainList.length) {
                this.uiTrainUnit(trainList[digitNum - 1]);
                return;
              }
              const uIdx = digitNum - trainList.length - 1;
              if (uIdx >= 0 && uIdx < upgList.length) {
                this.uiResearchUpgrade(upgList[uIdx]);
                return;
              }
            }
          }
        }

        this.uiSelectControlGroup(digitNum);
        return;
      }

      const selectedUnits = this.getSelectedOwnedUnits();
      if (selectedUnits.length > 0) {
        const hasHarvesters = selectedUnits.some(
          (u) => UNIT_DEFS[u.defId]?.isWorker && !UNIT_DEFS[u.defId]?.cannotGather
        );
        const builders = selectedUnits.filter(
          (u) => UNIT_DEFS[u.defId]?.isWorker && !UNIT_DEFS[u.defId]?.cannotBuild
        );
        const hasBuilders = builders.length > 0;
        const hasCombat = selectedUnits.some((u) => !UNIT_DEFS[u.defId]?.isWorker);
        const hasBeaver = selectedUnits.some((u) => u.defId === 'm_beaver');

        if (e.code === 'KeyX') {
          this.uiUnitOrder('stop');
          return;
        }
        if (e.code === 'KeyP') {
          this.uiUnitOrder('patrol');
          return;
        }
        if (e.code === 'KeyF' && selectedUnits.some((u) => UNIT_DEFS[u.defId]?.attackDamage > 0)) {
          this.uiUnitOrder('attackMove');
          return;
        }
        if (hasBuilders && !hasCombat && e.code === 'KeyV') {
          this.uiOpenBuildMenu('special');
          return;
        }
        if ((hasCombat || this.sim.isSandbox) && e.code === 'KeyV') {
          this.uiUnitOrder('hold');
          return;
        }
        if (e.code === 'KeyU') {
          const loadedElephants = selectedUnits.filter(
            (u) => u.defId === 'm_elephant' && u.cargoUnitIds.length > 0
          );
          if (loadedElephants.length > 0) {
            this.uiUnloadElephant(loadedElephants.map((el) => el.id));
            return;
          }
        }
        if (e.code === 'KeyM') {
          if (selectedUnits.some((u) => u.defId === 'i_caterpillar' && !(u.cocoonTimer && u.cocoonTimer > 0))) {
            this.uiTriggerMorph();
            return;
          }
        }
        if (e.code === 'KeyR' || e.code === 'KeyT' || e.code === 'KeyC' || e.code === 'KeyB' || e.code === 'KeyG') {
          const hasMatchingAbility = selectedUnits.some((u) => {
            const def = UNIT_DEFS[u.defId];
            return `Key${def.abilityKey ?? ''}` === e.code || `Key${def.ability2Key ?? ''}` === e.code;
          });
          if (hasMatchingAbility) {
            this.uiTriggerAbility(e.code);
            return;
          }
        }
        if (hasHarvesters && e.code === 'KeyG') {
          this.uiUnitOrder('gatherNearest');
          return;
        }
        if (hasBuilders && this.buildMenuCategory !== null) {
          const firstBuilder = builders[0];
          const myRace =
            this.sim.isSandbox && firstBuilder
              ? UNIT_DEFS[firstBuilder.defId].race
              : this.getMyPlayer().race;
          const matchCategoryBuilding = Object.values(BUILDING_DEFS).find(
            (b) => b.race === myRace && b.buildCategory === this.buildMenuCategory && `Key${b.hotkey}` === e.code
          );
          if (matchCategoryBuilding) {
            this.uiSetCommandMode('placeBuilding', matchCategoryBuilding.id);
            return;
          }
        }
        if (hasBeaver && e.code === 'KeyN') {
          this.uiSetCommandMode('deconstructBuilding');
          return;
        }
        if (hasBuilders) {
          if (e.code === 'KeyB') {
            this.uiOpenBuildMenu('general');
            return;
          }
          if (e.code === 'KeyV') {
            this.uiOpenBuildMenu('special');
            return;
          }
          const firstBuilder = builders[0];
          const myRace =
            this.sim.isSandbox && firstBuilder
              ? UNIT_DEFS[firstBuilder.defId].race
              : this.getMyPlayer().race;
          const matchBuilding = Object.values(BUILDING_DEFS).find(
            (b) => b.race === myRace && `Key${b.hotkey}` === e.code
          );
          if (matchBuilding) {
            this.uiSetCommandMode('placeBuilding', matchBuilding.id);
            return;
          }
        }
      }

      if (this.selectedBuildingIds.length > 0) {
        if (e.code === 'Backspace' || e.code === 'Delete') {
          const hasIncomplete = this.getSelectedOwnedBuildings().some((b) => !b.isComplete);
          if (hasIncomplete) {
            e.preventDefault();
            this.uiCancelBuilding();
            return;
          }
        }
        if (e.code === 'KeyR') {
          const unlinkedTunnel = this.getSelectedOwnedBuildings().find(
            (b) => BUILDING_DEFS[b.defId]?.isTunnelMound && b.isComplete && !b.tunnelPairSpawned
          );
          if (unlinkedTunnel) {
            e.preventDefault();
            this.uiStartEmergeTunnel(unlinkedTunnel.id);
            return;
          }
        }
        if (e.code === 'KeyU') {
          const sp = this.getSelectedOwnedBuildings().find(
            (b) => b.defId === 'm_sightpost' && b.isComplete && b.garrisonUnitId != null
          );
          if (sp) {
            e.preventDefault();
            this.uiUnloadSightPost(sp.id);
            return;
          }
        }
        if (e.code === 'KeyX') {
          const sightPosts = this.getSelectedOwnedBuildings().filter(
            (b) => b.defId === 'm_sightpost' && b.isComplete && b.focusTargetId != null
          );
          if (sightPosts.length > 0) {
            this.dispatchCommand({
              type: 'focusBuildingTarget',
              buildingIds: sightPosts.map((b) => b.id),
              targetId: null,
            });
            this.emitHud();
            return;
          }
        }
        for (const b of this.getSelectedOwnedBuildings()) {
          if (!b.isComplete) continue;
          const def = BUILDING_DEFS[b.defId];
          for (const upgId of def.upgrades ?? []) {
            if (`Key${UPGRADE_DEFS[upgId].hotkey}` === e.code) {
              this.uiResearchUpgrade(upgId);
              return;
            }
          }
        }
      }
    } else if (this.phase === 'PAUSED' && e.code === 'Escape') {
      this.setPhase('PLAYING');
    }
  };

  private handleKeyUp = (e: KeyboardEvent) => {
    this.heldKeys.delete(e.code);
  };

  private handleMouseLeaveDoc = () => {
    this.mouseInsideViewport = false;
    this.mouseOverHud = true;
  };

  private handleBlur = () => {
    this.heldKeys.clear();
    this.mouseInsideViewport = false;
    this.mouseOverHud = true;
    this.isBoxSelecting = false;
    this.isMiddlePanning = false;
    this.isWallDragging = false;
    this.wallDragTiles = [];
    this.lastWallDragTile = null;
  };

  private handleContextMenu = (e: MouseEvent) => {
    e.preventDefault();
  };

  private bindEvents() {
    this.mainCanvas.addEventListener('mousedown', this.handleMouseDown);
    window.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('mouseup', this.handleMouseUp);
    document.documentElement.addEventListener('mouseleave', this.handleMouseLeaveDoc);
    this.mainCanvas.addEventListener('wheel', this.handleWheel, { passive: false });
    this.mainCanvas.addEventListener('contextmenu', this.handleContextMenu);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
  }

  private unbindEvents() {
    this.mainCanvas.removeEventListener('mousedown', this.handleMouseDown);
    window.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('mouseup', this.handleMouseUp);
    document.documentElement.removeEventListener('mouseleave', this.handleMouseLeaveDoc);
    this.mainCanvas.removeEventListener('wheel', this.handleWheel);
    this.mainCanvas.removeEventListener('contextmenu', this.handleContextMenu);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
  }

  private getSelectedOwnedUnits(): Unit[] {
    return this.sim.units.filter(
      (u) => !u.transportId && (this.noFog || u.owner === this.mySlot) && this.selectedUnitIds.includes(u.id)
    );
  }

  private getSelectedOwnedBuildings(): Building[] {
    return this.sim.buildings.filter(
      (b) => (this.noFog || b.owner === this.mySlot) && this.selectedBuildingIds.includes(b.id)
    );
  }

  private isBuildingExplored(b: Building): boolean {
    const def = BUILDING_DEFS[b.defId];
    const w = def?.tileWidth ?? 1;
    const h = def?.tileHeight ?? 1;
    const tiles = this.mapTiles;
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const tx = b.tx + dx;
        const ty = b.ty + dy;
        if (tx >= 0 && ty >= 0 && tx < tiles && ty < tiles && this.map.fog[ty * tiles + tx] > 0) {
          return true;
        }
      }
    }
    return false;
  }

  private isBuildingVisible(b: Building): boolean {
    const def = BUILDING_DEFS[b.defId];
    const w = def?.tileWidth ?? 1;
    const h = def?.tileHeight ?? 1;
    const tiles = this.mapTiles;
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const tx = b.tx + dx;
        const ty = b.ty + dy;
        if (tx >= 0 && ty >= 0 && tx < tiles && ty < tiles && this.map.fog[ty * tiles + tx] === 2) {
          return true;
        }
      }
    }
    return false;
  }

  private syncExploredEnemyBuildings(): void {
    if (this.noFog) return;
    const liveIds = new Set<number>();
    for (const b of this.sim.buildings) {
      if (b.hp <= 0 || this.sim.areAllies(this.mySlot, b.owner)) continue;
      liveIds.add(b.id);
      if (this.isBuildingVisible(b)) {
        this.exploredEnemyBuildings.set(b.id, {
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
    for (const [id, snap] of this.exploredEnemyBuildings.entries()) {
      if (!liveIds.has(id) && this.isBuildingVisible(snap)) {
        this.exploredEnemyBuildings.delete(id);
      }
    }
  }

  private getRenderBuildings(): Building[] {
    if (this.noFog) return this.sim.buildings;
    const result: Building[] = [];
    const seenIds = new Set<number>();
    for (const b of this.sim.buildings) {
      if (this.sim.areAllies(this.mySlot, b.owner) || this.isBuildingVisible(b)) {
        result.push(b);
        seenIds.add(b.id);
      }
    }
    for (const snap of this.exploredEnemyBuildings.values()) {
      if (!seenIds.has(snap.id)) {
        result.push(snap);
      }
    }
    return result;
  }

  private getPrimarySelectedBuilding(): Building | null {
    const sel = this.getSelectedOwnedBuildings();
    return sel.find((b) => b.isComplete) ?? sel[0] ?? null;
  }

  private getInspectedBuilding(): Building | null {
    const owned = this.getPrimarySelectedBuilding();
    if (owned) return owned;
    return this.getRenderBuildings().find((b) => this.selectedBuildingIds.includes(b.id)) ?? null;
  }

  private emitHud() {
    const p = this.getMyPlayer();
    const selectedUnits = this.getSelectedOwnedUnits();
    const hasBuildersSelected = selectedUnits.some(
      (u) => UNIT_DEFS[u.defId]?.isWorker && !UNIT_DEFS[u.defId]?.cannotBuild
    );
    if (!hasBuildersSelected && this.buildMenuCategory !== null) {
      this.buildMenuCategory = null;
    }
    const selBs = this.getSelectedOwnedBuildings();
    const selB = this.getInspectedBuilding();
    const activeSlot = this.noFog ? (selectedUnits[0]?.owner ?? selB?.owner ?? this.mySlot) : this.mySlot;
    const activePlayer = this.sim.getPlayer(activeSlot) ?? p;

    const completedBuildingDefs = Array.from(
      new Set(this.sim.buildings.filter((b) => b.owner === activeSlot && b.isComplete).map((b) => b.defId))
    );

    this.onHudUpdate({
      phase: this.phase,
      timeElapsed: this.sim.timeElapsed,
      minerals: Math.floor(p.minerals),
      supplyUsed: p.supplyUsed,
      supplyCap: p.supplyCap,
      playerRace: p.race,
      mySlot: this.mySlot,
      myTeam: p.team ?? ((this.mySlot + 1) as TeamId),
      winnerTeam: this.sim.winnerTeam,
      isOnline: this.isOnline,
      isQuickMatch: this.isQuickMatch,
      playerNames: { ...this.playerNames },
      playerElos: { ...this.playerElos },
      eloDelta: this.eloDelta,
      rivals: this.sim.players
        .filter((other) => other.id !== this.mySlot)
        .map((other) => ({
          id: other.id,
          race: other.race,
          team: other.team ?? ((other.id + 1) as TeamId),
          alive: other.alive,
          name: this.playerNames[other.id],
          elo: this.isOnline ? this.playerElos[other.id] : undefined,
          difficulty: this.sim.aiControllers.find((a) => a.slot === other.id)?.difficulty ?? this.difficulty,
        })),
      rivalCount: this.rivalCount,
      mapId: this.mapId,
      difficulty: this.difficulty,
      selectedUnitIds: selectedUnits.map((u) => u.id),
      selectedBuildingId: selB ? selB.id : null,
      selectedBuildingIds: selBs.map((b) => b.id),
      selectedBuildingCount: selBs.length,
      selectedUnitsSummary: selectedUnits.map((u) => {
        const def = UNIT_DEFS[u.defId];
        const upgMap = this.getEffectiveUpgrades(u.owner);
        let atk = def.attackDamage;
        let psn = def.poisonDps;
        if (u.defId === 'i_wasp' && (upgMap['i_venom'] ?? 0) > 0) atk += 20;
        if (u.defId === 'r_cobra' && (upgMap['r_mamba'] ?? 0) > 0) psn = 5;
        if (u.defId === 'r_komodo' && (upgMap['r_jaws'] ?? 0) > 0) {
          atk += 14;
          psn += 4;
        }
        if (u.defId === 'm_wolf' && (upgMap['m_fangs'] ?? 0) > 0) atk += 3;
        if (isVeteranUnit(u.defId, u.kills)) atk = Math.round(atk * 1.15);
        const cargo =
          u.defId === 'm_elephant'
            ? u.cargoUnitIds
                .map((cid) => this.sim.units.find((x) => x.id === cid && x.hp > 0))
                .filter((x): x is Unit => Boolean(x))
                .map((cu) => ({
                  id: cu.id,
                  defId: cu.defId,
                  owner: cu.owner,
                  name: UNIT_DEFS[cu.defId].name,
                  hp: Math.ceil(cu.hp),
                  maxHp: cu.maxHp,
                }))
            : undefined;
        return {
          id: u.id,
          owner: u.owner,
          defId: u.defId,
          name: def.name,
          hp: Math.ceil(u.hp),
          maxHp: u.maxHp,
          shield: Math.ceil(u.shield),
          maxShield: u.maxShield,
          armor: this.sim.getUnitArmor(u),
          attackDamage: atk,
          poisonDps: psn,
          kills: u.kills,
          order: u.order,
          onlyAttackWorkers: u.onlyAttackWorkers || undefined,
          poisoned: u.poisonTimer > 0,
          isBurrowed: u.isBurrowed,
          burrowState: u.burrowState ?? (u.isBurrowed ? 'burrowed' : 'none'),
          burrowTimer: (u.burrowTimer ?? 0) > 0 ? Math.round((u.burrowTimer ?? 0) * 10) / 10 : 0,
          cloaked: u.cloakTimer > 0,
          cloakTimer: Math.ceil(u.cloakTimer),
          flightTimer: Math.round((u.flightTimer ?? 0) * 10) / 10,
          abilityTimer: Math.ceil(u.abilityTimer),
          ability2Timer: Math.ceil(u.ability2Timer ?? 0),
          cocoonTimer: Math.ceil(u.cocoonTimer ?? 0),
          cocoonMaxTimer: u.cocoonMaxTimer ?? 0,
          dazedTimer: Math.ceil(u.dazedTimer ?? 0),
          dazeChannelTimer: (u.dazeChannelTimer ?? 0) > 0 ? Math.round((u.dazeChannelTimer ?? 0) * 10) / 10 : 0,
          nectarBuffed: Boolean(u.nectarBuffed),
          disabledTimer: Math.ceil(u.disabledTimer ?? 0),
          spikes: u.defId === 'm_porcupine' ? Math.max(0, Math.min(16, u.spikes ?? 16)) : undefined,
          maxSpikes: u.defId === 'm_porcupine' ? 16 : undefined,
          spikeRegenTimer: u.defId === 'm_porcupine' ? Math.round((u.spikeRegenTimer ?? 0) * 10) / 10 : undefined,
          race: u.race,
          cargo,
          cargoUsedSupply: u.defId === 'm_elephant' ? this.sim.getElephantUsedSupply(u) : undefined,
          cargoCapacity: u.defId === 'm_elephant' ? this.sim.getElephantCapacity(u) : undefined,
          siegeState: u.siegeState ?? 'none',
          siegeTimer: (u.siegeTimer ?? 0) > 0 ? Math.round((u.siegeTimer ?? 0) * 10) / 10 : 0,
        };
      }),
      selectedBuildingSummary: selB
        ? (() => {
            const isOwned = this.noFog || selB.owner === this.mySlot;
            const isAlly = !isOwned && this.sim.areAllies(this.mySlot, selB.owner);
            const ownerPlayer = this.sim.getPlayer(selB.owner);
            const ownerTeam = ownerPlayer?.team ?? ((selB.owner + 1) as TeamId);
            const ownerName =
              this.playerNames[selB.owner] ??
              (selB.owner === this.mySlot ? 'You' : PLAYER_COLORS[selB.owner]?.name);
            const gUnit =
              isOwned && selB.defId === 'm_sightpost' && selB.garrisonUnitId != null
                ? this.sim.units.find((u) => u.id === selB.garrisonUnitId && u.hp > 0) ?? null
                : null;
            const fUnit =
              isOwned && selB.defId === 'm_sightpost' && selB.focusTargetId != null
                ? this.sim.units.find((u) => u.id === selB.focusTargetId && u.hp > 0) ?? null
                : null;
            const fBld =
              isOwned && selB.defId === 'm_sightpost' && selB.focusTargetId != null && !fUnit
                ? this.sim.buildings.find((b) => b.id === selB.focusTargetId && b.hp > 0) ?? null
                : null;
            const focusTargetName = fUnit
              ? UNIT_DEFS[fUnit.defId]?.name
              : fBld
              ? BUILDING_DEFS[fBld.defId]?.name
              : null;
            return {
              id: selB.id,
              owner: selB.owner,
              team: ownerTeam,
              isOwned,
              isAlly,
              ownerName,
              defId: selB.defId,
              name: BUILDING_DEFS[selB.defId].name,
              role: BUILDING_DEFS[selB.defId].role,
              race: selB.race,
              hp: Math.ceil(selB.hp),
              maxHp: selB.maxHp,
              shield: Math.ceil(selB.shield),
              maxShield: selB.maxShield,
              supplyProvided: BUILDING_DEFS[selB.defId].supplyProvided,
              isComplete: selB.isComplete,
              buildProgress: selB.buildProgress,
              excavateProgress: selB.excavateProgress,
              excavateComplete: selB.excavateComplete,
              queue: isOwned ? selB.queue.map((q) => ({ ...q })) : [],
              upgradeQueue: isOwned ? selB.upgradeQueue.map((q) => ({ ...q })) : [],
              rallyX: isOwned ? selB.rallyX : selB.x,
              rallyY: isOwned ? selB.rallyY : selB.y,
              heatPool:
                isOwned && BUILDING_DEFS[selB.defId].isHeatLamp ? Math.ceil(selB.heatPool) : undefined,
              heatMaxPool: isOwned && BUILDING_DEFS[selB.defId].isHeatLamp ? 200 : undefined,
              heatCooldown:
                isOwned && BUILDING_DEFS[selB.defId].isHeatLamp ? Math.ceil(selB.heatCooldown) : undefined,
              focusTargetId: isOwned && focusTargetName ? selB.focusTargetId : null,
              focusTargetName: isOwned ? focusTargetName : null,
              hqWorkerCount:
                isOwned && BUILDING_DEFS[selB.defId].isHq && selB.isComplete
                  ? this.isOnline
                    ? (selB.workerCount ?? 0)
                    : this.sim.getHqWorkerCount(selB.id)
                  : undefined,
              hqMaxWorkers:
                isOwned && BUILDING_DEFS[selB.defId].isHq && selB.isComplete ? HQ_MAX_WORKERS : undefined,
              selfConstructing: selB.selfConstructing,
              tunnelPairSpawned: selB.tunnelPairSpawned,
              linkedTunnelId: selB.linkedTunnelId,
              garrisonUnit: gUnit
                ? {
                    id: gUnit.id,
                    defId: gUnit.defId,
                    owner: gUnit.owner,
                    name: UNIT_DEFS[gUnit.defId].name,
                    hp: Math.ceil(gUnit.hp),
                    maxHp: gUnit.maxHp,
                    spikes:
                      gUnit.defId === 'm_porcupine'
                        ? Math.max(0, Math.min(16, gUnit.spikes ?? 16))
                        : undefined,
                    maxSpikes: gUnit.defId === 'm_porcupine' ? 16 : undefined,
                    spikeRegenTimer:
                      gUnit.defId === 'm_porcupine'
                        ? Math.round((gUnit.spikeRegenTimer ?? 0) * 10) / 10
                        : undefined,
                  }
                : null,
            };
          })()
        : null,
      commandMode: this.commandMode,
      pendingBuildDefId: this.pendingBuildDefId,
      buildMenuCategory: this.buildMenuCategory,
      pendingTunnelOriginId: this.pendingTunnelOriginId,
      wallOrientation: this.wallBuildOrientation,
      sandboxSpawnTarget: this.sandboxSpawnTarget,
      upgrades: { ...this.getEffectiveUpgrades(activeSlot) },
      researchingUpgrades: Array.from(
        new Set(
          this.sim.buildings
            .filter((b) => b.owner === activeSlot && b.hp > 0)
            .flatMap((b) => b.upgradeQueue.map((q) => q.defId))
        )
      ),
      completedBuildingDefs,
      alertMessage: this.alertMessage,
      announcement: this.announcementMessage,
      startCountdown: this.sim.startCountdown > 0 ? this.sim.startCountdown : 0,
      showGoBanner: this.goBannerTimer > 0,
      stats: { ...p.stats },
      muted: sound.muted,
      testMode: !this.isOnline && this.sim.testMode,
      isSandbox: !this.isOnline && this.sim.isSandbox,
      isTutorial: this.isTutorialActive(),
      tutorial: this.buildTutorialSnapshot(),
      controlGroups: this.isReplayMode ? undefined : this.buildControlGroupsSummary(),
      hasReplay: this.replayFrames.length > 1,
      isReplay: this.isReplayMode,
      replayPlaying: this.replayPlaying,
      replaySpeed: this.replaySpeed,
      replayTime: this.replayTime,
      replayDuration: this.getReplayDuration(),
      replayPlayers: this.isReplayMode
        ? this.sim.players.map((pl) => ({
            id: pl.id,
            race: pl.race,
            team: pl.team ?? ((pl.id + 1) as TeamId),
            name: this.playerNames[pl.id] ?? (pl.id === this.mySlot ? 'You' : undefined),
            elo: this.isOnline ? this.playerElos[pl.id] : undefined,
            difficulty:
              pl.difficulty ?? this.sim.aiControllers.find((a) => a.slot === pl.id)?.difficulty,
            alive: pl.alive,
            minerals: Math.floor(pl.minerals),
            supplyUsed: pl.supplyUsed,
            supplyCap: pl.supplyCap,
          }))
        : undefined,
    });
  }
}
