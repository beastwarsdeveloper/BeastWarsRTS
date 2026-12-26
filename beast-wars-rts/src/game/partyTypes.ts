import type {
  Building,
  Difficulty,
  FloatingText,
  GamePhase,
  GroundEffect,
  GroundScorch,
  MapId,
  Particle,
  PlayerSlot,
  PlayerState,
  Projectile,
  RaceChoice,
  RaceId,
  TeamId,
  UnitOrderType,
} from './types.ts';

export type ChatChannel = 'team' | 'all';

export interface ChatMessage {
  id: string;
  senderSlot: PlayerSlot;
  senderName: string;
  senderTeam: TeamId;
  channel: ChatChannel;
  text: string;
  timeElapsed: number;
}

export interface PartyMemberInfo {
  slot: PlayerSlot;
  name: string;
  elo: number;
  race: RaceChoice;
  team: TeamId;
  ready: boolean;
  connected: boolean;
  isHost: boolean;
}

export interface PartyState {
  code: string;
  hostSlot: PlayerSlot;
  mapId: MapId;
  difficulty: Difficulty;
  fillWithAi: boolean;
  aiCount: number;
  aiRaces: RaceChoice[];
  aiTeams: TeamId[];
  status: 'LOBBY' | 'IN_GAME' | 'ENDED';
  members: PartyMemberInfo[];
}

export type QuickMatchMode = '1v1' | '2v2';

export type QuickMatchStatus = 'QUEUED' | 'MATCH_FOUND' | 'VOTING' | 'MAP_REVEAL' | 'IN_GAME' | 'ENDED';

export interface QuickMatchPlayerInfo {
  slot: PlayerSlot;
  name: string;
  elo: number;
  race: RaceChoice;
  team: TeamId;
  connected: boolean;
  vote: MapId | null;
}

export interface QuickMatchState {
  sessionId: string | null;
  mode: QuickMatchMode;
  status: QuickMatchStatus;
  neededCount: number;
  queuedCount: number;
  joinedAt: number;
  matchFoundEndsAt: number | null;
  voteDeadlineAt: number | null;
  revealEndsAt: number | null;
  players: QuickMatchPlayerInfo[];
  selectedMapId: MapId | null;
  voteReason?: 'majority' | 'tie_random' | 'timeout_random' | null;
}

export interface PublicProfileStats {
  name: string;
  elo: number;
  onlineWins: number;
  onlineLosses: number;
  onlineFactionWins: Record<RaceId, number>;
  onlineFactionGames: Record<RaceId, number>;
}

export interface LeaderboardEntry {
  rank: number;
  name: string;
  elo: number;
  wins: number;
  losses: number;
}

export interface PresenceState {
  playersOnline: number;
  queues: {
    '1v1': number;
    '2v2': number;
  };
}

export interface SimSoundEvent {
  kind:
    | 'attack'
    | 'unitAttack'
    | 'unitProduce'
    | 'unitDeath'
    | 'explosion'
    | 'buildComplete'
    | 'buildPlace'
    | 'researchStart'
    | 'researchComplete'
    | 'alert'
    | 'victory'
    | 'order'
    | 'error';
  style?: string;
  defId?: string;
  heavy?: boolean;
  race?: RaceId;
  won?: boolean;
  orderKind?: 'move' | 'attack' | 'harvest';
  x?: number;
  y?: number;
}

export type PlayerCommand =
  | { type: 'move'; unitIds: number[]; x: number; y: number }
  | { type: 'attackMove'; unitIds: number[]; x: number; y: number }
  | { type: 'patrol'; unitIds: number[]; x: number; y: number }
  | { type: 'attackTarget'; unitIds: number[]; targetId: number; focused?: boolean }
  | { type: 'harvest'; unitIds: number[]; resourceId: number }
  | { type: 'gatherNearest'; unitIds: number[] }
  | { type: 'stop'; unitIds: number[] }
  | { type: 'hold'; unitIds: number[] }
  | { type: 'interactBuilding'; unitIds: number[]; buildingId: number }
  | { type: 'joinQueuedBuild'; unitIds: number[]; defId: string; tx: number; ty: number }
  | { type: 'placeBuilding'; defId: string; tx: number; ty: number; workerIds: number[]; queue?: boolean; orientation?: 'h' | 'v' }
  | { type: 'emergeTunnel'; originBuildingId: number; tx: number; ty: number }
  | { type: 'deconstructBuilding'; unitIds: number[]; buildingId: number }
  | { type: 'tunnelTeleport'; originBuildingId: number | null; destBuildingId: number; selectedUnitIds: number[] }
  | { type: 'enterTunnel'; unitIds: number[]; originBuildingId: number; destBuildingId: number }
  | { type: 'trainUnit'; buildingId: number; unitDefId: string }
  | { type: 'researchUpgrade'; buildingId: number; upgradeId: string }
  | { type: 'cancelQueue'; buildingId: number; index: number; queueKind?: 'unit' | 'upgrade' }
  | { type: 'cancelBuilding'; buildingId: number }
  | { type: 'setRally'; buildingId: number; x: number; y: number }
  | {
      type: 'triggerAbility';
      unitIds: number[];
      targetX?: number;
      targetY?: number;
      targetId?: number;
      abilitySlot?: 1 | 2 | 'morph';
    }
  | { type: 'boardElephant'; unitIds: number[]; elephantId: number }
  | { type: 'unloadElephant'; elephantIds: number[]; unitIds?: number[] }
  | { type: 'boardSightPost'; unitIds: number[]; buildingId: number }
  | { type: 'unloadSightPost'; buildingId: number }
  | { type: 'focusBuildingTarget'; buildingIds: number[]; targetId: number | null }
  | { type: 'surrender' };

export interface OnlineUnitDto {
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
  onlyAttackWorkers?: boolean;
  carryingAmount: number;
  abilityTimer: number;
  ability2Timer?: number;
  cocoonTimer?: number;
  cocoonMaxTimer?: number;
  dazedTimer?: number;
  dazeChannelTimer?: number;
  nectarBuffed?: boolean;
  cloakTimer: number;
  cloakMaxTimer?: number;
  isBurrowed: boolean;
  roarBuffTimer: number;
  animTime: number;
  attackAnimTimer: number;
  attackAnimDuration: number;
  attackTimer?: number;
  lastAttackKind?: 'rclaw' | 'lclaw' | 'tail' | 'charge';
  isCharging?: boolean;
  healEnergy?: number;
  healAnimTimer?: number;
  healTargets?: Array<{ x: number; y: number }>;
  leapTimer?: number;
  leapDuration?: number;
  leapKind?: 'leap' | 'swoop' | 'knockback';
  flightTimer?: number;
  pendingBuildSite?: { defId: string; tx: number; ty: number; orientation?: 'h' | 'v' } | null;
  buildQueue?: Array<{ defId: string; tx: number; ty: number; orientation?: 'h' | 'v' }>;
  isWorking: boolean;
  hitFlashTimer: number;
  shieldFlashTimer: number;
  kills: number;
  transportId?: number | null;
  cargoUnitIds?: number[];
  disabledTimer?: number;
  spikes?: number;
  spikeRegenTimer?: number;
  sprayAnimTimer?: number;
  roarAnimTimer?: number;
  attackWindupTimer?: number;
  siegeState?: 'none' | 'entering' | 'sieged' | 'exiting';
  siegeTimer?: number;
  burrowState?: 'none' | 'burrowing' | 'burrowed';
  burrowTimer?: number;
}

export interface OnlineStateSnapshot {
  timeElapsed: number;
  phase: GamePhase;
  winnerSlot: PlayerSlot | null;
  winnerTeam?: TeamId | null;
  players: PlayerState[];
  units: OnlineUnitDto[];
  buildings: Building[];
  projectiles: Projectile[];
  resources: Array<[number, number]>;
  obstacles?: Array<[number, number, number]>;
  fogB64: string;
  creepB64?: string;
  playerBuiltBridges: number[];
  particles: Particle[];
  scorches: GroundScorch[];
  groundEffects?: GroundEffect[];
  floatingTexts: FloatingText[];
  sounds: SimSoundEvent[];
  alert?: { message: string; x?: number; y?: number };
  announcement?: string;
  shake?: { duration: number; intensity: number };
  startCountdown?: number;
}

export type ClientWsMessage =
  | { type: 'profile:identify'; profileId: string; profileSecret: string; name?: string }
  | { type: 'profile:update_name'; profileId: string; profileSecret: string; name: string }
  | { type: 'party:create'; playerName: string; race: RaceChoice; profileId?: string; profileSecret?: string }
  | { type: 'party:join'; code: string; playerName: string; race: RaceChoice; profileId?: string; profileSecret?: string }
  | { type: 'party:rejoin'; code: string; token: string }
  | { type: 'party:leave' }
  | { type: 'party:update_player'; race?: RaceChoice; team?: TeamId; ready?: boolean; name?: string }
  | {
      type: 'party:update_settings';
      mapId?: MapId;
      difficulty?: Difficulty;
      fillWithAi?: boolean;
      aiCount?: number;
      aiRaces?: RaceChoice[];
      aiTeams?: TeamId[];
    }
  | { type: 'party:start' }
  | { type: 'party:return_lobby' }
  | { type: 'matchmaking:join'; mode: QuickMatchMode; playerName: string; race: RaceChoice; profileId?: string; profileSecret?: string }
  | { type: 'matchmaking:cancel' }
  | { type: 'matchmaking:vote'; mapId: MapId }
  | { type: 'matchmaking:leave' }
  | { type: 'matchmaking:rejoin'; sessionId: string; token: string }
  | { type: 'match:cmd'; cmd: PlayerCommand }
  | { type: 'match:chat'; channel: ChatChannel; text: string };

export type ServerWsMessage =
  | { type: 'profile:state'; profile: PublicProfileStats }
  | { type: 'profile:error'; message: string }
  | { type: 'presence:state'; presence: PresenceState }
  | { type: 'party:joined'; code: string; slot: PlayerSlot; token: string; party: PartyState }
  | { type: 'party:state'; party: PartyState }
  | { type: 'party:error'; message: string }
  | {
      type: 'matchmaking:state';
      state: QuickMatchState;
      token?: string;
      mySlot?: PlayerSlot | null;
    }
  | { type: 'matchmaking:cancelled' }
  | {
      type: 'match:started';
      mapId: MapId;
      difficulty: Difficulty;
      mySlot: PlayerSlot;
      playerNames: Partial<Record<PlayerSlot, string>>;
      playerElos?: Partial<Record<PlayerSlot, number>>;
      snapshot: OnlineStateSnapshot;
      isQuickMatch?: boolean;
    }
  | { type: 'match:state'; snapshot: OnlineStateSnapshot }
  | { type: 'match:chat'; message: ChatMessage }
  | {
      type: 'match:ended';
      winnerSlot: PlayerSlot | null;
      winnerTeam?: TeamId | null;
      snapshot: OnlineStateSnapshot;
      eloDeltas?: Partial<Record<PlayerSlot, number>>;
      newElos?: Partial<Record<PlayerSlot, number>>;
    };

export function encodeUint8Base64(arr: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < arr.length; i++) {
    bin += String.fromCharCode(arr[i]);
  }
  return btoa(bin);
}

export function decodeUint8Base64(b64: string, target: Uint8Array): void {
  const bin = atob(b64);
  const len = Math.min(bin.length, target.length);
  for (let i = 0; i < len; i++) {
    target[i] = bin.charCodeAt(i);
  }
}
