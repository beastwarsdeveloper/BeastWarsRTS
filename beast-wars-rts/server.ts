import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { WebSocket, WebSocketServer } from 'ws';
import {
  type ChatChannel,
  type ChatMessage,
  type ClientWsMessage,
  type LeaderboardEntry,
  type PartyMemberInfo,
  type PartyState,
  type PlayerCommand,
  type PresenceState,
  type PublicProfileStats,
  type QuickMatchMode,
  type QuickMatchPlayerInfo,
  type QuickMatchState,
  type QuickMatchStatus,
  type ServerWsMessage,
} from './src/game/partyTypes.ts';
import { GameSimulation } from './src/game/simulation.ts';
import type { Difficulty, MapId, PlayerSlot, RaceChoice, RaceId, TeamId } from './src/game/types.ts';

const PORT = Number(process.env.PORT) || 3000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RESOLVED_RACES: RaceId[] = ['insects', 'reptiles', 'mammals'];
const VALID_RACES = new Set<RaceChoice>(['insects', 'reptiles', 'mammals', 'random']);
const resolveRaceChoice = (r: RaceChoice): RaceId =>
  r === 'random' ? RESOLVED_RACES[Math.floor(Math.random() * RESOLVED_RACES.length)] : r;
const VALID_MAPS = new Set<MapId>([
  'green_meadow',
  'twin_rivers',
  'canyon_pass',
  'thorn_maze',
  'sunken_swamp',
  'sunlit_bowl',
  'split_isle',
  'ruined_grove',
  'crimson_quarry',
  'fastest_box',
]);
const VALID_DIFFICULTIES = new Set<Difficulty>(['easy', 'normal', 'hard', 'impossible']);
const VALID_TEAMS = new Set<TeamId>([1, 2, 3, 4]);
const ALL_SLOTS: PlayerSlot[] = [0, 1, 2, 3];

interface PartyMember {
  slot: PlayerSlot;
  profileId: string | null;
  name: string;
  elo: number;
  race: RaceChoice;
  team: TeamId;
  ready: boolean;
  connected: boolean;
  isHost: boolean;
  token: string;
  ws: WebSocket | null;
  disconnectTimer: ReturnType<typeof setTimeout> | null;
  leftRoom?: boolean;
}

interface PartyRoom {
  code: string;
  hostSlot: PlayerSlot;
  mapId: MapId;
  difficulty: Difficulty;
  fillWithAi: boolean;
  aiCount: number;
  aiRaces: RaceChoice[];
  aiTeams: TeamId[];
  status: 'LOBBY' | 'IN_GAME' | 'ENDED';
  members: PartyMember[];
  sim: GameSimulation | null;
  tickInterval: ReturnType<typeof setInterval> | null;
  lastActivityAt: number;
  outcomeRecorded: boolean;
}

const VALID_MAP_LIST: MapId[] = Array.from(VALID_MAPS);
const MATCH_FOUND_DURATION_MS = 5000;
const VOTE_DURATION_MS = 15 * 1000;
const REVEAL_DURATION_MS = 3800;

interface QueueEntry {
  token: string;
  profileId: string | null;
  mode: QuickMatchMode;
  name: string;
  elo: number;
  race: RaceChoice;
  ws: WebSocket;
  joinedAt: number;
}

interface QuickMatchMember {
  slot: PlayerSlot;
  profileId: string | null;
  name: string;
  elo: number;
  race: RaceChoice;
  team: TeamId;
  connected: boolean;
  vote: MapId | null;
  token: string;
  ws: WebSocket | null;
  disconnectTimer: ReturnType<typeof setTimeout> | null;
  leftRoom?: boolean;
}

interface QuickMatchRoom {
  sessionId: string;
  mode: QuickMatchMode;
  status: QuickMatchStatus;
  createdAt: number;
  matchFoundEndsAt: number | null;
  voteDeadlineAt: number | null;
  revealEndsAt: number | null;
  selectedMapId: MapId | null;
  voteReason: 'majority' | 'tie_random' | 'timeout_random' | null;
  members: QuickMatchMember[];
  matchFoundTimer: ReturnType<typeof setTimeout> | null;
  voteTimer: ReturnType<typeof setTimeout> | null;
  revealTimer: ReturnType<typeof setTimeout> | null;
  sim: GameSimulation | null;
  tickInterval: ReturnType<typeof setInterval> | null;
  lastActivityAt: number;
  outcomeRecorded: boolean;
}

type SocketMeta =
  | { kind: 'party'; code: string; slot: PlayerSlot }
  | { kind: 'queue'; mode: QuickMatchMode; token: string }
  | { kind: 'quickmatch'; sessionId: string; slot: PlayerSlot };

interface StoredProfile {
  profileId: string;
  secretHash: string;
  name: string;
  elo: number;
  onlineWins: number;
  onlineLosses: number;
  onlineFactionWins: Record<RaceId, number>;
  onlineFactionGames: Record<RaceId, number>;
  updatedAt: number;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const PROFILES_FILE = path.join(DATA_DIR, 'profiles.json');
const profiles = new Map<string, StoredProfile>();
let saveProfilesTimer: ReturnType<typeof setTimeout> | null = null;

const UPSTASH_HASH_KEY = 'claw_colony:profiles:v1';
const UPSTASH_TIMEOUT_MS = 5000;

function resolveUpstashConfig(): { url: string; token: string } | null {
  const rawUrl = typeof process.env.UPSTASH_REDIS_REST_URL === 'string'
    ? process.env.UPSTASH_REDIS_REST_URL.trim().replace(/^["']|["']$/g, '').replace(/\/+$/, '')
    : '';
  const rawToken = typeof process.env.UPSTASH_REDIS_REST_TOKEN === 'string'
    ? process.env.UPSTASH_REDIS_REST_TOKEN.trim().replace(/^["']|["']$/g, '')
    : '';
  if (!rawUrl || !rawToken) return null;
  try {
    const parsed = new URL(rawUrl);
    const isLocalHttp = parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (parsed.protocol !== 'https:' && !isLocalHttp) {
      console.error('UPSTASH_REDIS_REST_URL must use https:// — falling back to local storage.');
      return null;
    }
    return { url: rawUrl, token: rawToken };
  } catch {
    console.error('UPSTASH_REDIS_REST_URL is not a valid URL — falling back to local storage.');
    return null;
  }
}

const UPSTASH_CONFIG = resolveUpstashConfig();
const UPSTASH_ENABLED = UPSTASH_CONFIG !== null;
let upstashInitialLoadOk = !UPSTASH_ENABLED;
const dirtyProfileIds = new Set<string>();
const pendingNewProfileIds = new Set<string>();
let upstashFlushTimer: ReturnType<typeof setTimeout> | null = null;
let upstashFlushInFlight: Promise<void> | null = null;
let upstashRetryTimer: ReturnType<typeof setTimeout> | null = null;

async function upstashCommand<T = unknown>(command: string[]): Promise<T> {
  if (!UPSTASH_CONFIG) {
    throw new Error('Upstash is not configured');
  }
  const resp = await fetch(UPSTASH_CONFIG.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${UPSTASH_CONFIG.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
  });
  if (!resp.ok) {
    throw new Error(`Upstash REST HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as { result?: T; error?: string };
  if (data && typeof data.error === 'string' && data.error.length > 0) {
    throw new Error(`Upstash REST error: ${data.error}`);
  }
  return data.result as T;
}

async function upstashPipeline(commands: string[][]): Promise<Array<{ result?: unknown; error?: string }>> {
  if (!UPSTASH_CONFIG || commands.length === 0) return [];
  const resp = await fetch(`${UPSTASH_CONFIG.url}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${UPSTASH_CONFIG.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commands),
    signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
  });
  if (!resp.ok) {
    throw new Error(`Upstash pipeline HTTP ${resp.status}`);
  }
  const results = (await resp.json()) as Array<{ result?: unknown; error?: string }>;
  return Array.isArray(results) ? results : [];
}

function emptyFactionRecord(): Record<RaceId, number> {
  return { insects: 0, reptiles: 0, mammals: 0 };
}

function normalizeFactionRecord(raw: unknown): Record<RaceId, number> {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<RaceId, unknown>>;
  return {
    insects: typeof rec.insects === 'number' && Number.isFinite(rec.insects) ? Math.max(0, Math.floor(rec.insects)) : 0,
    reptiles: typeof rec.reptiles === 'number' && Number.isFinite(rec.reptiles) ? Math.max(0, Math.floor(rec.reptiles)) : 0,
    mammals: typeof rec.mammals === 'number' && Number.isFinite(rec.mammals) ? Math.max(0, Math.floor(rec.mammals)) : 0,
  };
}

function normalizeStoredProfile(id: string, raw: unknown): StoredProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Partial<StoredProfile>;
  if (typeof entry.secretHash !== 'string' || entry.secretHash.length === 0) return null;
  return {
    profileId: id,
    secretHash: entry.secretHash,
    name: sanitizeName(entry.name, 'Commander'),
    elo: typeof entry.elo === 'number' && Number.isFinite(entry.elo) ? Math.max(0, Math.round(entry.elo)) : 0,
    onlineWins: typeof entry.onlineWins === 'number' && Number.isFinite(entry.onlineWins) ? Math.max(0, Math.floor(entry.onlineWins)) : 0,
    onlineLosses: typeof entry.onlineLosses === 'number' && Number.isFinite(entry.onlineLosses) ? Math.max(0, Math.floor(entry.onlineLosses)) : 0,
    onlineFactionWins: normalizeFactionRecord(entry.onlineFactionWins),
    onlineFactionGames: normalizeFactionRecord(entry.onlineFactionGames),
    updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now(),
  };
}

function hydrateProfilesMap(rawEntries: Array<[string, unknown]>): string[] {
  const normalized: StoredProfile[] = [];
  for (const [id, raw] of rawEntries) {
    if (!id || typeof id !== 'string') continue;
    const prof = normalizeStoredProfile(id, raw);
    if (prof) normalized.push(prof);
  }
  normalized.sort((a, b) => {
    const eloDiff = b.elo - a.elo;
    if (eloDiff !== 0) return eloDiff;
    return a.updatedAt - b.updatedAt;
  });

  const seenNames = new Set<string>();
  const dedupedIds: string[] = [];
  for (const prof of normalized) {
    if (seenNames.has(normalizeNameKey(prof.name))) {
      prof.name = assignUniqueFallbackName(prof.name, prof.profileId);
      dedupedIds.push(prof.profileId);
    }
    seenNames.add(normalizeNameKey(prof.name));
    profiles.set(prof.profileId, prof);
  }
  return dedupedIds;
}

function hashSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

function verifySecret(secret: string, storedHash: string): boolean {
  const candidate = hashSecret(secret);
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(storedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseHashGetAllResult(result: unknown): Array<[string, unknown]> {
  const pairs: Array<[string, unknown]> = [];
  if (Array.isArray(result)) {
    for (let i = 0; i + 1 < result.length; i += 2) {
      const id = String(result[i]);
      const val = result[i + 1];
      if (typeof val === 'string') {
        try {
          pairs.push([id, JSON.parse(val)]);
        } catch {
          // Skip malformed record
        }
      }
    }
  } else if (result && typeof result === 'object') {
    for (const [id, val] of Object.entries(result as Record<string, unknown>)) {
      if (typeof val === 'string') {
        try {
          pairs.push([id, JSON.parse(val)]);
        } catch {
          // Skip malformed record
        }
      } else if (val && typeof val === 'object') {
        pairs.push([id, val]);
      }
    }
  }
  return pairs;
}

async function loadProfilesFromUpstash(): Promise<boolean> {
  if (!UPSTASH_ENABLED) return false;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const result = await upstashCommand<unknown>(['HGETALL', UPSTASH_HASH_KEY]);
      const pairs = parseHashGetAllResult(result);
      const dedupedIds = hydrateProfilesMap(pairs);
      upstashInitialLoadOk = true;
      console.log(`Loaded ${profiles.size} player profile(s) from Upstash Redis.`);
      if (dedupedIds.length > 0) {
        persistProfileIdsNow(dedupedIds);
      }
      return true;
    } catch (err) {
      console.error(`Failed to load profiles from Upstash (attempt ${attempt}/2):`, err instanceof Error ? err.message : err);
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  }
  return false;
}

function loadProfilesFromDisk(): void {
  try {
    if (!fs.existsSync(PROFILES_FILE)) return;
    const raw = fs.readFileSync(PROFILES_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return;
    const dedupedIds = hydrateProfilesMap(Object.entries(parsed));
    if (dedupedIds.length > 0) {
      scheduleSaveProfiles();
    }
  } catch (err) {
    console.error('Failed to load profiles from local disk:', err);
  }
}

async function loadProfilesFromStorage(): Promise<void> {
  if (UPSTASH_ENABLED) {
    const ok = await loadProfilesFromUpstash();
    if (!ok) {
      // Schedule a background retry so a transient boot blip still recovers saved profiles
      const retryLoad = () => {
        if (upstashInitialLoadOk) return;
        upstashRetryTimer = setTimeout(async () => {
          upstashRetryTimer = null;
          const loaded = await loadProfilesFromUpstash();
          if (!loaded) {
            retryLoad();
          } else {
            for (const pid of profiles.keys()) {
              pushProfileState(pid);
            }
          }
        }, 5000);
      };
      retryLoad();
    }
    return;
  }
  loadProfilesFromDisk();
}

function writeProfilesToDiskNow(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const obj: Record<string, StoredProfile> = {};
    for (const [id, prof] of profiles.entries()) {
      obj[id] = prof;
    }
    const tmpFile = `${PROFILES_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(obj), 'utf8');
    fs.renameSync(tmpFile, PROFILES_FILE);
  } catch (err) {
    console.error('Failed to persist profiles to local disk:', err);
  }
}

async function reconcileExistingProfileFromUpstash(profileId: string): Promise<void> {
  try {
    const raw = await upstashCommand<string | null>(['HGET', UPSTASH_HASH_KEY, profileId]);
    if (!raw) return;
    const parsed = normalizeStoredProfile(profileId, JSON.parse(raw));
    if (!parsed) return;
    const current = profiles.get(profileId);
    if (current && current.secretHash !== parsed.secretHash) return;
    if (isNameTakenByOther(parsed.name, profileId)) {
      parsed.name = assignUniqueFallbackName(parsed.name, profileId);
      dirtyProfileIds.add(profileId);
    }
    profiles.set(profileId, parsed);
    pushProfileState(profileId);
  } catch (err) {
    console.error('Failed to reconcile profile from Upstash:', err instanceof Error ? err.message : err);
  }
}

async function flushUpstashWrites(): Promise<void> {
  if (!UPSTASH_ENABLED) return;
  if (upstashFlushInFlight) {
    await upstashFlushInFlight;
    if (dirtyProfileIds.size === 0 && pendingNewProfileIds.size === 0) return;
  }
  const ids = new Set<string>([...dirtyProfileIds, ...pendingNewProfileIds]);
  if (ids.size === 0) return;

  const newIds = new Set<string>(pendingNewProfileIds);
  const commands: string[][] = [];
  const commandMeta: Array<{ id: string; isNew: boolean }> = [];

  for (const id of ids) {
    const prof = profiles.get(id);
    if (!prof) {
      dirtyProfileIds.delete(id);
      pendingNewProfileIds.delete(id);
      continue;
    }
    const isNew = newIds.has(id) && !dirtyProfileIds.has(id);
    commands.push([isNew ? 'HSETNX' : 'HSET', UPSTASH_HASH_KEY, id, JSON.stringify(prof)]);
    commandMeta.push({ id, isNew });
  }
  if (commands.length === 0) return;

  // Clear queued flags before awaiting so concurrent mutations stay queued
  for (const meta of commandMeta) {
    dirtyProfileIds.delete(meta.id);
    pendingNewProfileIds.delete(meta.id);
  }

  const run = (async () => {
    try {
      const results = await upstashPipeline(commands);
      const conflictIds: string[] = [];
      let hadItemError = false;
      for (let i = 0; i < commandMeta.length; i++) {
        const res = results[i];
        if (!res || (typeof res.error === 'string' && res.error.length > 0)) {
          const meta = commandMeta[i];
          if (meta.isNew) pendingNewProfileIds.add(meta.id);
          else dirtyProfileIds.add(meta.id);
          hadItemError = true;
          continue;
        }
        // HSETNX returned 0 => Redis already had an existing record for this profileId
        if (commandMeta[i].isNew && Number(res.result) === 0) {
          conflictIds.push(commandMeta[i].id);
        }
      }
      if (hadItemError) {
        scheduleUpstashFlush(1500);
      }
      for (const cid of conflictIds) {
        await reconcileExistingProfileFromUpstash(cid);
      }
    } catch (err) {
      console.error('Failed to persist profiles to Upstash:', err instanceof Error ? err.message : err);
      for (const meta of commandMeta) {
        if (meta.isNew) pendingNewProfileIds.add(meta.id);
        else dirtyProfileIds.add(meta.id);
      }
      scheduleUpstashFlush(1500);
    } finally {
      upstashFlushInFlight = null;
    }
  })();

  upstashFlushInFlight = run;
  await run;
}

function scheduleUpstashFlush(delayMs = 250): void {
  if (!UPSTASH_ENABLED || upstashFlushTimer) return;
  upstashFlushTimer = setTimeout(() => {
    upstashFlushTimer = null;
    void flushUpstashWrites();
  }, delayMs);
}

function persistProfileIdsNow(profileIds: string[], isNew = false): void {
  if (profileIds.length === 0) return;
  if (UPSTASH_ENABLED) {
    for (const id of profileIds) {
      if (isNew) {
        if (!dirtyProfileIds.has(id)) pendingNewProfileIds.add(id);
      } else {
        dirtyProfileIds.add(id);
        pendingNewProfileIds.delete(id);
      }
    }
    if (upstashFlushTimer) {
      clearTimeout(upstashFlushTimer);
      upstashFlushTimer = null;
    }
    void flushUpstashWrites();
    return;
  }
  writeProfilesToDiskNow();
}

function scheduleSaveProfiles(profileId?: string): void {
  if (UPSTASH_ENABLED) {
    if (profileId) {
      dirtyProfileIds.add(profileId);
      pendingNewProfileIds.delete(profileId);
    }
    scheduleUpstashFlush(250);
    return;
  }
  if (saveProfilesTimer) return;
  saveProfilesTimer = setTimeout(() => {
    saveProfilesTimer = null;
    writeProfilesToDiskNow();
  }, 400);
}

function toPublicProfileStats(prof: StoredProfile): PublicProfileStats {
  return {
    name: prof.name,
    elo: prof.elo,
    onlineWins: prof.onlineWins,
    onlineLosses: prof.onlineLosses,
    onlineFactionWins: { ...prof.onlineFactionWins },
    onlineFactionGames: { ...prof.onlineFactionGames },
  };
}

const parties = new Map<string, PartyRoom>();
const quickMatches = new Map<string, QuickMatchRoom>();
const matchQueues: Record<QuickMatchMode, QueueEntry[]> = {
  '1v1': [],
  '2v2': [],
};
const socketMeta = new WeakMap<WebSocket, SocketMeta>();
const socketProfiles = new WeakMap<WebSocket, string>();
const profileSockets = new Map<string, Set<WebSocket>>();
let activeWss: WebSocketServer | null = null;
let presenceBroadcastTimer: ReturnType<typeof setTimeout> | null = null;

function pruneQueueClosedSockets(mode: QuickMatchMode): void {
  const pool = matchQueues[mode];
  for (let i = pool.length - 1; i >= 0; i--) {
    if (pool[i].ws.readyState !== WebSocket.OPEN) {
      socketMeta.delete(pool[i].ws);
      pool.splice(i, 1);
    }
  }
}

function getPresenceState(): PresenceState {
  pruneQueueClosedSockets('1v1');
  pruneQueueClosedSockets('2v2');
  const seenProfiles = new Set<string>();
  let anonymousCount = 0;
  if (activeWss) {
    for (const client of activeWss.clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      const pid = socketProfiles.get(client);
      if (pid) {
        seenProfiles.add(pid);
      } else {
        anonymousCount += 1;
      }
    }
  }
  return {
    playersOnline: seenProfiles.size + anonymousCount,
    queues: {
      '1v1': matchQueues['1v1'].length,
      '2v2': matchQueues['2v2'].length,
    },
  };
}

function broadcastPresenceNow(): void {
  if (!activeWss) return;
  const payload: ServerWsMessage = {
    type: 'presence:state',
    presence: getPresenceState(),
  };
  const encoded = JSON.stringify(payload);
  for (const client of activeWss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(encoded);
    }
  }
}

function scheduleBroadcastPresence(): void {
  if (presenceBroadcastTimer) return;
  presenceBroadcastTimer = setTimeout(() => {
    presenceBroadcastTimer = null;
    broadcastPresenceNow();
  }, 100);
}

function bindSocketProfile(ws: WebSocket, profileId: string): void {
  const prev = socketProfiles.get(ws);
  if (prev && prev !== profileId) {
    profileSockets.get(prev)?.delete(ws);
  }
  socketProfiles.set(ws, profileId);
  let set = profileSockets.get(profileId);
  if (!set) {
    set = new Set<WebSocket>();
    profileSockets.set(profileId, set);
  }
  set.add(ws);
}

function unbindSocketProfile(ws: WebSocket): void {
  const prev = socketProfiles.get(ws);
  if (!prev) return;
  socketProfiles.delete(ws);
  const set = profileSockets.get(prev);
  if (set) {
    set.delete(ws);
    if (set.size === 0) profileSockets.delete(prev);
  }
}

function pushProfileState(profileId: string): void {
  const prof = profiles.get(profileId);
  if (!prof) return;
  const payload: ServerWsMessage = { type: 'profile:state', profile: toPublicProfileStats(prof) };
  const sockets = profileSockets.get(profileId);
  if (sockets) {
    for (const s of sockets) {
      sendMsg(s, payload);
    }
  }
}

function authenticateProfile(
  profileIdRaw: unknown,
  profileSecretRaw: unknown,
  fallbackName?: unknown
): StoredProfile | null {
  if (typeof profileIdRaw !== 'string' || typeof profileSecretRaw !== 'string') return null;
  const profileId = profileIdRaw.trim();
  if (profileId.length < 8 || profileId.length > 80) return null;
  if (profileSecretRaw.length < 16 || profileSecretRaw.length > 160) return null;

  const existing = profiles.get(profileId);
  if (existing) {
    if (!verifySecret(profileSecretRaw, existing.secretHash)) {
      return null;
    }
    return existing;
  }

  const created: StoredProfile = {
    profileId,
    secretHash: hashSecret(profileSecretRaw),
    name: assignUniqueFallbackName(sanitizeName(fallbackName, 'Commander'), profileId),
    elo: 0,
    onlineWins: 0,
    onlineLosses: 0,
    onlineFactionWins: emptyFactionRecord(),
    onlineFactionGames: emptyFactionRecord(),
    updatedAt: Date.now(),
  };
  profiles.set(profileId, created);
  persistProfileIdsNow([profileId], true);
  return created;
}

function resolveSocketOrPayloadProfile(
  ws: WebSocket,
  payloadId: unknown,
  payloadSecret: unknown,
  fallbackName?: unknown
): StoredProfile | null {
  const boundId = socketProfiles.get(ws);
  if (boundId) {
    const existing = profiles.get(boundId);
    if (existing) return existing;
  }
  const authed = authenticateProfile(payloadId, payloadSecret, fallbackName);
  if (authed) {
    bindSocketProfile(ws, authed.profileId);
  }
  return authed;
}

function generatePartyCode(): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    const bytes = crypto.randomBytes(6);
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    }
    if (!parties.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function sanitizeName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 18);
  return cleaned.length > 0 ? cleaned : fallback;
}

function normalizeNameKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

function isNameTakenByOther(name: string, excludeProfileId?: string | null): boolean {
  const key = normalizeNameKey(name);
  if (!key) return false;
  for (const p of profiles.values()) {
    if (excludeProfileId && p.profileId === excludeProfileId) continue;
    if (normalizeNameKey(p.name) === key) return true;
  }
  for (const room of parties.values()) {
    for (const m of room.members) {
      if (excludeProfileId && m.profileId === excludeProfileId) continue;
      if (normalizeNameKey(m.name) === key) return true;
    }
  }
  for (const mode of ['1v1', '2v2'] as const) {
    for (const q of matchQueues[mode]) {
      if (excludeProfileId && q.profileId === excludeProfileId) continue;
      if (normalizeNameKey(q.name) === key) return true;
    }
  }
  for (const qRoom of quickMatches.values()) {
    for (const m of qRoom.members) {
      if (excludeProfileId && m.profileId === excludeProfileId) continue;
      if (normalizeNameKey(m.name) === key) return true;
    }
  }
  return false;
}

function assignUniqueFallbackName(preferred: string, excludeProfileId?: string | null): string {
  const base = sanitizeName(preferred, 'Commander');
  if (!isNameTakenByOther(base, excludeProfileId)) return base;
  for (let i = 1; i <= 9999; i++) {
    const suffix = `#${i}`;
    const trimmedBase = base.slice(0, Math.max(1, 18 - suffix.length));
    const candidate = `${trimmedBase}${suffix}`;
    if (!isNameTakenByOther(candidate, excludeProfileId)) return candidate;
  }
  return `Beast_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

function sendMsg(ws: WebSocket | null, msg: ServerWsMessage): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(msg));
}

function toPartyState(room: PartyRoom): PartyState {
  const members: PartyMemberInfo[] = room.members
    .filter((m) => !m.leftRoom)
    .map((m) => ({
      slot: m.slot,
      name: m.name,
      elo: m.elo,
      race: m.race,
      team: m.team,
      ready: m.ready,
      connected: m.connected,
      isHost: m.isHost,
    }));
  return {
    code: room.code,
    hostSlot: room.hostSlot,
    mapId: room.mapId,
    difficulty: room.difficulty,
    fillWithAi: room.fillWithAi,
    aiCount: room.aiCount,
    aiRaces: [...room.aiRaces],
    aiTeams: [...room.aiTeams],
    status: room.status,
    members,
  };
}

function broadcastPartyState(room: PartyRoom): void {
  const state = toPartyState(room);
  for (const m of room.members) {
    if (!m.leftRoom) {
      sendMsg(m.ws, { type: 'party:state', party: state });
    }
  }
}

function stopRoomLoop(room: PartyRoom): void {
  if (room.tickInterval) {
    clearInterval(room.tickInterval);
    room.tickInterval = null;
  }
}

function cleanupRoom(room: PartyRoom): void {
  stopRoomLoop(room);
  for (const m of room.members) {
    if (m.disconnectTimer) {
      clearTimeout(m.disconnectTimer);
      m.disconnectTimer = null;
    }
    if (m.ws) {
      socketMeta.delete(m.ws);
    }
  }
  parties.delete(room.code);
}

function removeMemberFromRoom(room: PartyRoom, slot: PlayerSlot): void {
  if (room.status === 'IN_GAME' && room.sim) {
    const member = room.members.find((m) => m.slot === slot);
    if (!member) return;
    if (member.disconnectTimer) {
      clearTimeout(member.disconnectTimer);
      member.disconnectTimer = null;
    }
    if (member.ws) {
      socketMeta.delete(member.ws);
      member.ws = null;
    }
    member.connected = false;
    member.leftRoom = true;
    if (!room.sim.matchEnded) {
      room.sim.applyCommand(slot, { type: 'surrender' });
    }
    const remaining = room.members.filter((m) => !m.leftRoom);
    if (room.sim.matchEnded) {
      finalizePartyMatch(room);
    }
    if (remaining.length === 0) {
      cleanupRoom(room);
      return;
    }
    if (member.isHost) {
      member.isHost = false;
      const nextHost = remaining.find((m) => m.connected) ?? remaining[0];
      nextHost.isHost = true;
      nextHost.ready = true;
      room.hostSlot = nextHost.slot;
    }
    broadcastPartyState(room);
    return;
  }

  const idx = room.members.findIndex((m) => m.slot === slot);
  if (idx === -1) return;
  const [removed] = room.members.splice(idx, 1);
  if (removed.disconnectTimer) {
    clearTimeout(removed.disconnectTimer);
    removed.disconnectTimer = null;
  }
  if (removed.ws) {
    socketMeta.delete(removed.ws);
  }

  if (room.members.length === 0) {
    cleanupRoom(room);
    return;
  }

  if (removed.isHost) {
    const nextHost = room.members.find((m) => m.connected) ?? room.members[0];
    nextHost.isHost = true;
    nextHost.ready = true;
    room.hostSlot = nextHost.slot;
  }

  const maxAi = Math.max(0, 4 - room.members.length);
  if (room.aiCount > maxAi) {
    room.aiCount = maxAi;
  }
  broadcastPartyState(room);
}

function applyMatchOutcomeAndElo(
  members: Array<{ slot: PlayerSlot; profileId: string | null; elo: number; team: TeamId }>,
  sim: GameSimulation,
  allowEloUpdate: boolean
): {
  eloDeltas: Partial<Record<PlayerSlot, number>>;
  newElos: Partial<Record<PlayerSlot, number>>;
} {
  const eloDeltas: Partial<Record<PlayerSlot, number>> = {};
  const newElos: Partial<Record<PlayerSlot, number>> = {};

  // Always record win/loss and faction stats for authenticated human profiles
  for (const m of members) {
    const simPlayer = sim.getPlayer(m.slot);
    if (!simPlayer) continue;
    const team = simPlayer.team ?? m.team;
    const won = sim.winnerTeam != null ? team === sim.winnerTeam : m.slot === sim.winnerSlot;
    const prof = m.profileId ? profiles.get(m.profileId) : undefined;
    if (prof) {
      if (won) {
        prof.onlineWins += 1;
        prof.onlineFactionWins[simPlayer.race] = (prof.onlineFactionWins[simPlayer.race] ?? 0) + 1;
      } else {
        prof.onlineLosses += 1;
      }
      prof.onlineFactionGames[simPlayer.race] = (prof.onlineFactionGames[simPlayer.race] ?? 0) + 1;
      prof.updatedAt = Date.now();
    }
  }

  // Group human members by team to compute team-averaged Elo
  const teamBuckets = new Map<TeamId, Array<{ m: typeof members[number]; oldElo: number; won: boolean }>>();
  for (const m of members) {
    const simPlayer = sim.getPlayer(m.slot);
    const team = simPlayer?.team ?? m.team;
    const won = sim.winnerTeam != null ? team === sim.winnerTeam : m.slot === sim.winnerSlot;
    const prof = m.profileId ? profiles.get(m.profileId) : undefined;
    const oldElo = prof ? prof.elo : m.elo;
    const list = teamBuckets.get(team) ?? [];
    list.push({ m, oldElo, won });
    teamBuckets.set(team, list);
  }

  const canScoreElo = allowEloUpdate && sim.aiControllers.length === 0 && teamBuckets.size >= 2;
  if (canScoreElo) {
    const teamAvg = new Map<TeamId, { avg: number; won: boolean }>();
    for (const [team, entries] of teamBuckets.entries()) {
      const avg = entries.reduce((acc, e) => acc + e.oldElo, 0) / entries.length;
      teamAvg.set(team, { avg, won: entries.some((e) => e.won) });
    }

    const K_FACTOR = 32;
    for (const [team, entries] of teamBuckets.entries()) {
      const info = teamAvg.get(team)!;
      const oppTeams = Array.from(teamAvg.entries()).filter(([t]) => t !== team);
      const oppAvg = oppTeams.reduce((acc, [, v]) => acc + v.avg, 0) / oppTeams.length;

      const expected = 1 / (1 + Math.pow(10, (oppAvg - info.avg) / 400));
      const actualScore = info.won ? 1 : 0;
      const rawStep = Math.round(K_FACTOR * (actualScore - expected));
      const adjustedStep = info.won ? Math.max(1, rawStep) : Math.min(-1, rawStep);

      for (const entry of entries) {
        const nextElo = Math.max(0, entry.oldElo + adjustedStep);
        const actualDelta = nextElo - entry.oldElo;
        entry.m.elo = nextElo;
        eloDeltas[entry.m.slot] = actualDelta;
        newElos[entry.m.slot] = nextElo;
        if (entry.m.profileId) {
          const prof = profiles.get(entry.m.profileId);
          if (prof) {
            prof.elo = nextElo;
            prof.updatedAt = Date.now();
          }
        }
      }
    }
  } else {
    for (const m of members) {
      const prof = m.profileId ? profiles.get(m.profileId) : undefined;
      newElos[m.slot] = prof ? prof.elo : m.elo;
      eloDeltas[m.slot] = 0;
    }
  }

  const updatedProfileIds = Array.from(
    new Set(members.map((m) => m.profileId).filter((id): id is string => Boolean(id && profiles.has(id))))
  );
  persistProfileIdsNow(updatedProfileIds);
  for (const pid of updatedProfileIds) {
    pushProfileState(pid);
  }

  return { eloDeltas, newElos };
}

function finalizePartyMatch(room: PartyRoom): void {
  if (!room.sim || !room.sim.matchEnded || room.outcomeRecorded) return;
  room.outcomeRecorded = true;
  room.status = 'ENDED';
  // Party matches never award or deduct Elo (Quick Match only)
  const { eloDeltas, newElos } = applyMatchOutcomeAndElo(room.members, room.sim, false);
  for (const m of room.members) {
    if (m.leftRoom || !m.connected || !m.ws) continue;
    sendMsg(m.ws, {
      type: 'match:ended',
      winnerSlot: room.sim.winnerSlot,
      winnerTeam: room.sim.winnerTeam,
      snapshot: room.sim.getSnapshotFor(m.slot),
      eloDeltas,
      newElos,
    });
  }
  stopRoomLoop(room);
  broadcastPartyState(room);
}

function finalizeQuickMatch(room: QuickMatchRoom): void {
  if (!room.sim || !room.sim.matchEnded || room.outcomeRecorded) return;
  room.outcomeRecorded = true;
  room.status = 'ENDED';
  // Only Quick Match adjusts Elo ratings
  const { eloDeltas, newElos } = applyMatchOutcomeAndElo(room.members, room.sim, true);
  for (const m of room.members) {
    if (m.leftRoom || !m.connected || !m.ws) continue;
    sendMsg(m.ws, {
      type: 'match:ended',
      winnerSlot: room.sim.winnerSlot,
      winnerTeam: room.sim.winnerTeam,
      snapshot: room.sim.getSnapshotFor(m.slot),
      eloDeltas,
      newElos,
    });
  }
  stopQuickMatchTimers(room);
  broadcastQuickMatchState(room);
}

function startPartyMatch(room: PartyRoom): string | null {
  const maxAi = Math.max(0, 4 - room.members.length);
  const aiCount = room.fillWithAi ? Math.min(maxAi, Math.max(0, room.aiCount)) : 0;
  const totalPlayers = room.members.length + aiCount;
  if (totalPlayers < 2) {
    return 'Need at least 2 players (invite a friend or enable AI bots) to start.';
  }

  stopRoomLoop(room);
  const sim = new GameSimulation();
  const simSlots: Array<{ slot: PlayerSlot; race: RaceId; isHuman: boolean; team: TeamId }> = [];
  const playerNames: Partial<Record<PlayerSlot, string>> = {};
  const playerElos: Partial<Record<PlayerSlot, number>> = {};
  const usedSlots = new Set<PlayerSlot>();

  for (const m of room.members) {
    if (m.profileId && profiles.has(m.profileId)) {
      const prof = profiles.get(m.profileId)!;
      m.elo = prof.elo;
      m.name = prof.name;
    }
    usedSlots.add(m.slot);
    simSlots.push({ slot: m.slot, race: resolveRaceChoice(m.race), isHuman: true, team: m.team });
    playerNames[m.slot] = m.name;
    playerElos[m.slot] = m.elo;
  }

  let aiIdx = 0;
  for (const candidateSlot of ALL_SLOTS) {
    if (aiIdx >= aiCount) break;
    if (usedSlots.has(candidateSlot)) continue;
    const aiRace = resolveRaceChoice(room.aiRaces[aiIdx] ?? 'mammals');
    const fallbackTeam = ((candidateSlot + 1) as TeamId);
    const aiTeam = VALID_TEAMS.has(room.aiTeams[aiIdx]) ? room.aiTeams[aiIdx] : fallbackTeam;
    simSlots.push({ slot: candidateSlot, race: aiRace, isHuman: false, team: aiTeam });
    playerNames[candidateSlot] = `Computer (${room.difficulty})`;
    aiIdx++;
  }

  const distinctTeams = new Set(simSlots.map((s) => s.team));
  if (distinctTeams.size < 2) {
    return 'Assign players to at least 2 different teams before starting.';
  }

  sim.initMatch({
    mapId: room.mapId,
    difficulty: room.difficulty,
    slots: simSlots,
  });

  room.sim = sim;
  room.status = 'IN_GAME';
  room.outcomeRecorded = false;
  room.lastActivityAt = Date.now();

  for (const m of room.members) {
    sendMsg(m.ws, {
      type: 'match:started',
      mapId: room.mapId,
      difficulty: room.difficulty,
      mySlot: m.slot,
      playerNames,
      playerElos,
      snapshot: sim.getSnapshotFor(m.slot, true),
    });
  }

  broadcastPartyState(room);

  let tickCount = 0;
  room.tickInterval = setInterval(() => {
    if (!room.sim || room.status !== 'IN_GAME') return;

    // 1. Stop the loop immediately if all human players disconnected
    if (!room.members.some((m) => m.connected)) {
      cleanupRoom(room);
      return;
    }

    room.sim.update(0.05);
    room.lastActivityAt = Date.now();
    tickCount++;

    if (room.sim.matchEnded) {
      finalizePartyMatch(room);
      return;
    }

    // 2. Broadcast network snapshots every 2nd tick (10/sec = 50% less bandwidth, identical physics)
    if (tickCount % 2 === 0) {
      for (const m of room.members) {
        if (m.connected && m.ws) {
          sendMsg(m.ws, {
            type: 'match:state',
            snapshot: room.sim.getSnapshotFor(m.slot),
          });
        }
      }
    }
  }, 50);

  return null;
}

function toQuickMatchState(room: QuickMatchRoom): QuickMatchState {
  const players: QuickMatchPlayerInfo[] = room.members.map((m) => ({
    slot: m.slot,
    name: m.name,
    elo: m.elo,
    race: m.race,
    team: m.team,
    connected: m.connected,
    vote: m.vote,
  }));
  return {
    sessionId: room.sessionId,
    mode: room.mode,
    status: room.status,
    neededCount: room.mode === '1v1' ? 2 : 4,
    queuedCount: room.members.length,
    joinedAt: room.createdAt,
    matchFoundEndsAt: room.matchFoundEndsAt,
    voteDeadlineAt: room.voteDeadlineAt,
    revealEndsAt: room.revealEndsAt,
    players,
    selectedMapId: room.selectedMapId,
    voteReason: room.voteReason,
  };
}

function broadcastQuickMatchState(room: QuickMatchRoom, includeTokens = false): void {
  const state = toQuickMatchState(room);
  for (const m of room.members) {
    sendMsg(m.ws, {
      type: 'matchmaking:state',
      state,
      ...(includeTokens ? { token: m.token, mySlot: m.slot } : {}),
    });
  }
}

function broadcastQueueState(mode: QuickMatchMode): void {
  pruneQueueClosedSockets(mode);
  const pool = matchQueues[mode];
  const neededCount = mode === '1v1' ? 2 : 4;
  for (const entry of pool) {
    sendMsg(entry.ws, {
      type: 'matchmaking:state',
      state: {
        sessionId: null,
        mode,
        status: 'QUEUED',
        neededCount,
        queuedCount: pool.length,
        joinedAt: entry.joinedAt,
        matchFoundEndsAt: null,
        voteDeadlineAt: null,
        revealEndsAt: null,
        players: [],
        selectedMapId: null,
        voteReason: null,
      },
      mySlot: null,
    });
  }
  scheduleBroadcastPresence();
}

function stopQuickMatchTimers(room: QuickMatchRoom): void {
  if (room.matchFoundTimer) {
    clearTimeout(room.matchFoundTimer);
    room.matchFoundTimer = null;
  }
  if (room.voteTimer) {
    clearTimeout(room.voteTimer);
    room.voteTimer = null;
  }
  if (room.revealTimer) {
    clearTimeout(room.revealTimer);
    room.revealTimer = null;
  }
  if (room.tickInterval) {
    clearInterval(room.tickInterval);
    room.tickInterval = null;
  }
}

function cleanupQuickMatch(room: QuickMatchRoom): void {
  stopQuickMatchTimers(room);
  for (const m of room.members) {
    if (m.disconnectTimer) {
      clearTimeout(m.disconnectTimer);
      m.disconnectTimer = null;
    }
    if (m.ws) {
      socketMeta.delete(m.ws);
    }
  }
  quickMatches.delete(room.sessionId);
}

function removeFromQueue(ws: WebSocket): boolean {
  const meta = socketMeta.get(ws);
  if (!meta || meta.kind !== 'queue') return false;
  const pool = matchQueues[meta.mode];
  const idx = pool.findIndex((q) => q.token === meta.token || q.ws === ws);
  socketMeta.delete(ws);
  if (idx !== -1) {
    pool.splice(idx, 1);
    broadcastQueueState(meta.mode);
    return true;
  }
  return false;
}

function removeQuickMatchMember(room: QuickMatchRoom, slot: PlayerSlot): void {
  if ((room.status === 'IN_GAME' || room.status === 'ENDED') && room.sim) {
    const member = room.members.find((m) => m.slot === slot);
    if (!member) return;
    if (member.disconnectTimer) {
      clearTimeout(member.disconnectTimer);
      member.disconnectTimer = null;
    }
    if (member.ws) {
      socketMeta.delete(member.ws);
      member.ws = null;
    }
    member.connected = false;
    member.leftRoom = true;
    if (room.status === 'IN_GAME' && !room.sim.matchEnded) {
      room.sim.applyCommand(slot, { type: 'surrender' });
    }
    if (room.sim.matchEnded) {
      finalizeQuickMatch(room);
    }
    if (room.members.every((m) => m.leftRoom)) {
      cleanupQuickMatch(room);
      return;
    }
    if (room.status === 'IN_GAME') {
      broadcastQuickMatchState(room);
    }
    return;
  }

  const idx = room.members.findIndex((m) => m.slot === slot);
  if (idx === -1) return;
  const [removed] = room.members.splice(idx, 1);
  if (removed.disconnectTimer) {
    clearTimeout(removed.disconnectTimer);
    removed.disconnectTimer = null;
  }
  if (removed.ws) {
    socketMeta.delete(removed.ws);
  }
  if (room.members.length === 0) {
    cleanupQuickMatch(room);
    return;
  }
  if (room.status === 'MATCH_FOUND' || room.status === 'VOTING' || room.status === 'MAP_REVEAL') {
    const teamCount = new Set(room.members.map((m) => m.team)).size;
    if (room.members.length < 2 || teamCount < 2) {
      for (const m of room.members) {
        if (m.ws) socketMeta.delete(m.ws);
        sendMsg(m.ws, {
          type: 'party:error',
          message: 'A matched player disconnected before battle started. Matchmaking session closed.',
        });
        sendMsg(m.ws, { type: 'matchmaking:cancelled' });
      }
      cleanupQuickMatch(room);
      return;
    }
    broadcastQuickMatchState(room);
    return;
  }
  broadcastQuickMatchState(room);
}

function startQuickMatchVoting(room: QuickMatchRoom): void {
  if (room.status !== 'MATCH_FOUND') return;
  if (room.matchFoundTimer) {
    clearTimeout(room.matchFoundTimer);
    room.matchFoundTimer = null;
  }
  room.status = 'VOTING';
  room.matchFoundEndsAt = null;
  room.voteDeadlineAt = Date.now() + VOTE_DURATION_MS;
  room.lastActivityAt = Date.now();
  room.voteTimer = setTimeout(() => {
    resolveQuickMatchVotes(room, true);
  }, VOTE_DURATION_MS);
  broadcastQuickMatchState(room);
}

function resolveQuickMatchVotes(room: QuickMatchRoom, fromTimeout: boolean): void {
  if (room.status !== 'VOTING') return;
  if (room.voteTimer) {
    clearTimeout(room.voteTimer);
    room.voteTimer = null;
  }

  const tally = new Map<MapId, number>();
  for (const m of room.members) {
    if (m.vote && VALID_MAPS.has(m.vote)) {
      tally.set(m.vote, (tally.get(m.vote) ?? 0) + 1);
    }
  }

  let selectedMapId: MapId;
  let voteReason: 'majority' | 'tie_random' | 'timeout_random';

  if (tally.size === 0) {
    selectedMapId = VALID_MAP_LIST[Math.floor(Math.random() * VALID_MAP_LIST.length)];
    voteReason = 'timeout_random';
  } else {
    let maxVotes = 0;
    for (const count of tally.values()) {
      if (count > maxVotes) maxVotes = count;
    }
    const topMaps = Array.from(tally.entries())
      .filter(([, count]) => count === maxVotes)
      .map(([id]) => id);
    selectedMapId = topMaps[Math.floor(Math.random() * topMaps.length)];
    voteReason = topMaps.length === 1 ? 'majority' : fromTimeout ? 'tie_random' : 'tie_random';
  }

  room.selectedMapId = selectedMapId;
  room.voteReason = voteReason;
  room.status = 'MAP_REVEAL';
  room.revealEndsAt = Date.now() + REVEAL_DURATION_MS;
  room.lastActivityAt = Date.now();

  broadcastQuickMatchState(room);

  room.revealTimer = setTimeout(() => {
    startQuickMatchGame(room);
  }, REVEAL_DURATION_MS);
}

function startQuickMatchGame(room: QuickMatchRoom): void {
  if (room.status !== 'MAP_REVEAL') return;
  if (room.revealTimer) {
    clearTimeout(room.revealTimer);
    room.revealTimer = null;
  }

  const mapId = room.selectedMapId ?? 'green_meadow';
  const sim = new GameSimulation();
  const simSlots: Array<{ slot: PlayerSlot; race: RaceId; isHuman: boolean; team: TeamId }> = [];
  const playerNames: Partial<Record<PlayerSlot, string>> = {};
  const playerElos: Partial<Record<PlayerSlot, number>> = {};

  for (const m of room.members) {
    if (m.profileId && profiles.has(m.profileId)) {
      const prof = profiles.get(m.profileId)!;
      m.elo = prof.elo;
      m.name = prof.name;
    }
    simSlots.push({
      slot: m.slot,
      race: resolveRaceChoice(m.race),
      isHuman: true,
      team: m.team,
    });
    playerNames[m.slot] = m.name;
    playerElos[m.slot] = m.elo;
  }

  sim.initMatch({
    mapId,
    difficulty: 'normal',
    slots: simSlots,
  });

  room.sim = sim;
  room.status = 'IN_GAME';
  room.outcomeRecorded = false;
  room.lastActivityAt = Date.now();

  for (const m of room.members) {
    sendMsg(m.ws, {
      type: 'match:started',
      mapId,
      difficulty: 'normal',
      mySlot: m.slot,
      playerNames,
      playerElos,
      snapshot: sim.getSnapshotFor(m.slot, true),
      isQuickMatch: true,
    });
  }

  broadcastQuickMatchState(room);

let tickCount = 0;
  room.tickInterval = setInterval(() => {
    if (!room.sim || room.status !== 'IN_GAME') return;

    // 1. Stop the loop immediately if all players disconnected
    if (!room.members.some((m) => m.connected)) {
      cleanupQuickMatch(room);
      return;
    }

    room.sim.update(0.05);
    room.lastActivityAt = Date.now();
    tickCount++;

    if (room.sim.matchEnded) {
      finalizeQuickMatch(room);
      return;
    }

    // 2. Broadcast network snapshots every 2nd tick (10/sec = 50% less bandwidth)
    if (tickCount % 2 === 0) {
      for (const m of room.members) {
        if (m.connected && m.ws) {
          sendMsg(m.ws, {
            type: 'match:state',
            snapshot: room.sim.getSnapshotFor(m.slot),
          });
        }
      }
    }
  }, 50);
}

function getAllowedEloDiff(waitMs: number): number {
  if (waitMs >= 32000) return Infinity;
  if (waitMs >= 20000) return 350;
  if (waitMs >= 10000) return 180;
  return 80;
}

function pickBestEloGroup(pool: QueueEntry[], mode: QuickMatchMode, now: number): QueueEntry[] | null {
  if (mode === '1v1') {
    if (pool.length < 2) return null;
    let bestI = -1;
    let bestJ = -1;
    let bestScore = Infinity;

    for (let i = 0; i < pool.length; i++) {
      for (let j = i + 1; j < pool.length; j++) {
        if (pool[i].profileId && pool[i].profileId === pool[j].profileId) continue;
        const diff = Math.abs(pool[i].elo - pool[j].elo);
        const maxWait = Math.max(now - pool[i].joinedAt, now - pool[j].joinedAt);
        const limit = getAllowedEloDiff(maxWait);
        if (diff <= limit) {
          if (diff < bestScore) {
            bestScore = diff;
            bestI = i;
            bestJ = j;
          }
        }
      }
    }
    if (bestI === -1 || bestJ === -1) return null;
    // Remove highest index first so lower index stays valid
    const second = pool.splice(bestJ, 1)[0];
    const first = pool.splice(bestI, 1)[0];
    return [first, second];
  }

  // 2v2 mode: find 4 players whose Elo spread fits within the longest waiter's window, else fallback
  if (pool.length < 4) return null;
  const byElo = pool
    .map((entry, idx) => ({ entry, idx }))
    .sort((a, b) => a.entry.elo - b.entry.elo);

  let bestWindowIndices: number[] | null = null;
  let bestSpread = Infinity;

  const hasUniqueProfiles = (items: Array<{ entry: QueueEntry; idx: number }>): boolean => {
    const seen = new Set<string>();
    for (const item of items) {
      if (item.entry.profileId) {
        if (seen.has(item.entry.profileId)) return false;
        seen.add(item.entry.profileId);
      }
    }
    return true;
  };

  for (let start = 0; start <= byElo.length - 4; start++) {
    const win = byElo.slice(start, start + 4);
    if (!hasUniqueProfiles(win)) continue;
    const spread = win[3].entry.elo - win[0].entry.elo;
    const maxWait = Math.max(...win.map((w) => now - w.entry.joinedAt));
    if (spread <= getAllowedEloDiff(maxWait) && spread < bestSpread) {
      bestSpread = spread;
      bestWindowIndices = win.map((w) => w.idx);
    }
  }

  // Fallback: if anyone in queue waited >= 32s, pair the 4 oldest waiting players regardless of Elo
  if (!bestWindowIndices) {
    const oldestWait = Math.max(...pool.map((p) => now - p.joinedAt));
    if (oldestWait < 32000) return null;
    const oldestFour = pool
      .map((entry, idx) => ({ entry, idx }))
      .sort((a, b) => a.entry.joinedAt - b.entry.joinedAt)
      .slice(0, 4);
    bestWindowIndices = oldestFour.map((w) => w.idx);
  }

  const removeDesc = [...bestWindowIndices].sort((a, b) => b - a);
  const picked: QueueEntry[] = [];
  for (const idx of removeDesc) {
    picked.push(pool.splice(idx, 1)[0]);
  }
  return picked;
}

function tryPopMatchmakingQueue(mode: QuickMatchMode): void {
  const pool = matchQueues[mode];
  // Purge any stale/closed sockets
  for (let i = pool.length - 1; i >= 0; i--) {
    if (pool[i].ws.readyState !== WebSocket.OPEN) {
      socketMeta.delete(pool[i].ws);
      pool.splice(i, 1);
    }
  }
  const needed = mode === '1v1' ? 2 : 4;
  if (pool.length < needed) {
    broadcastQueueState(mode);
    return;
  }

  const now = Date.now();
  const matched = pickBestEloGroup(pool, mode, now);
  if (!matched) {
    broadcastQueueState(mode);
    return;
  }

  let ordered: QueueEntry[];
  if (mode === '2v2') {
    // Snake-draft by Elo so Team 1 avg ≈ Team 2 avg ([highest, lowest] vs [2nd, 3rd])
    const sorted = [...matched].sort((a, b) => b.elo - a.elo);
    ordered = [sorted[0], sorted[3], sorted[1], sorted[2]];
  } else {
    ordered = Math.random() < 0.5 ? [matched[0], matched[1]] : [matched[1], matched[0]];
  }

  let sessionId = crypto.randomBytes(6).toString('hex').toUpperCase();
  while (quickMatches.has(sessionId)) {
    sessionId = crypto.randomBytes(6).toString('hex').toUpperCase();
  }

  const teamsForMode: TeamId[] = mode === '1v1' ? [1, 2] : [1, 1, 2, 2];
  const members: QuickMatchMember[] = ordered.map((q, idx) => {
    const slot = ALL_SLOTS[idx];
    return {
      slot,
      profileId: q.profileId,
      name: q.name,
      elo: q.elo,
      race: q.race,
      team: teamsForMode[idx],
      connected: true,
      vote: null,
      token: q.token,
      ws: q.ws,
      disconnectTimer: null,
    };
  });

  const room: QuickMatchRoom = {
    sessionId,
    mode,
    status: 'MATCH_FOUND',
    createdAt: now,
    matchFoundEndsAt: now + MATCH_FOUND_DURATION_MS,
    voteDeadlineAt: null,
    revealEndsAt: null,
    selectedMapId: null,
    voteReason: null,
    members,
    matchFoundTimer: null,
    voteTimer: null,
    revealTimer: null,
    sim: null,
    tickInterval: null,
    lastActivityAt: now,
    outcomeRecorded: false,
  };

  room.matchFoundTimer = setTimeout(() => {
    startQuickMatchVoting(room);
  }, MATCH_FOUND_DURATION_MS);

  quickMatches.set(sessionId, room);
  for (const m of members) {
    if (m.ws) {
      socketMeta.set(m.ws, { kind: 'quickmatch', sessionId, slot: m.slot });
    }
  }

  broadcastQuickMatchState(room, true);
  broadcastQueueState(mode);
}

function handleMessage(ws: WebSocket, raw: string): void {
  let msg: ClientWsMessage;
  try {
    msg = JSON.parse(raw) as ClientWsMessage;
  } catch {
    sendMsg(ws, { type: 'party:error', message: 'Invalid message payload.' });
    return;
  }

  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
    sendMsg(ws, { type: 'party:error', message: 'Malformed message.' });
    return;
  }

  if (msg.type === 'profile:identify') {
    const prof = authenticateProfile(msg.profileId, msg.profileSecret, msg.name);
    if (!prof) {
      sendMsg(ws, { type: 'party:error', message: 'Profile authentication failed.' });
      return;
    }
    bindSocketProfile(ws, prof.profileId);
    sendMsg(ws, { type: 'profile:state', profile: toPublicProfileStats(prof) });
    scheduleBroadcastPresence();
    return;
  }

  if (msg.type === 'profile:update_name') {
    const prof = authenticateProfile(msg.profileId, msg.profileSecret, msg.name);
    if (!prof) {
      sendMsg(ws, { type: 'profile:error', message: 'Profile authentication failed.' });
      return;
    }
    bindSocketProfile(ws, prof.profileId);
    const updatedName = typeof msg.name === 'string' ? msg.name.trim().replace(/\s+/g, ' ').slice(0, 18) : '';
    if (!updatedName) {
      sendMsg(ws, { type: 'profile:error', message: 'Please enter a valid display name.' });
      return;
    }
    if (isNameTakenByOther(updatedName, prof.profileId)) {
      sendMsg(ws, {
        type: 'profile:error',
        message: `Name "${updatedName}" is already taken by another player.`,
      });
      return;
    }

    prof.name = updatedName;
    prof.updatedAt = Date.now();
    persistProfileIdsNow([prof.profileId]);

    // Sync active party/queue entries
    for (const room of parties.values()) {
      if (room.status === 'IN_GAME') continue;
      let changed = false;
      for (const m of room.members) {
        if (m.profileId === prof.profileId) {
          m.name = updatedName;
          changed = true;
        }
      }
      if (changed) broadcastPartyState(room);
    }
    for (const mode of ['1v1', '2v2'] as const) {
      for (const q of matchQueues[mode]) {
        if (q.profileId === prof.profileId) q.name = updatedName;
      }
    }
    for (const qRoom of quickMatches.values()) {
      if (qRoom.status === 'IN_GAME') continue;
      let changed = false;
      for (const m of qRoom.members) {
        if (m.profileId === prof.profileId) {
          m.name = updatedName;
          changed = true;
        }
      }
      if (changed) broadcastQuickMatchState(qRoom);
    }

    pushProfileState(prof.profileId);
    return;
  }

  const existingMeta = socketMeta.get(ws);

  if (msg.type === 'matchmaking:join') {
    if (existingMeta?.kind === 'quickmatch') {
      const prevRoom = quickMatches.get(existingMeta.sessionId);
      if (prevRoom && prevRoom.status !== 'ENDED') {
        sendMsg(ws, { type: 'party:error', message: 'Match already found!' });
        return;
      }
      if (prevRoom) {
        removeQuickMatchMember(prevRoom, existingMeta.slot);
      } else {
        socketMeta.delete(ws);
      }
    }

    const prof = resolveSocketOrPayloadProfile(ws, msg.profileId, msg.profileSecret, msg.playerName);
    const race: RaceChoice = VALID_RACES.has(msg.race) ? msg.race : 'insects';
    const requestedName =
      typeof msg.playerName === 'string' ? msg.playerName.trim().replace(/\s+/g, ' ').slice(0, 18) : '';
    const name = requestedName || (prof?.name ?? assignUniqueFallbackName('Commander'));
    if (isNameTakenByOther(name, prof?.profileId)) {
      sendMsg(ws, {
        type: 'party:error',
        message: `Display name "${name}" is already taken by another player. Choose a unique name.`,
      });
      if (prof) pushProfileState(prof.profileId);
      return;
    }

    const mode: QuickMatchMode = msg.mode === '2v2' ? '2v2' : '1v1';
    if (prof) {
      for (const qRoom of quickMatches.values()) {
        if (qRoom.status !== 'ENDED' && qRoom.members.some((m) => m.profileId === prof.profileId)) {
          sendMsg(ws, {
            type: 'party:error',
            message: 'Your profile is already in an active Ranked Quick Match session.',
          });
          return;
        }
      }
      for (const qMode of ['1v1', '2v2'] as const) {
        const qPool = matchQueues[qMode];
        for (let i = qPool.length - 1; i >= 0; i--) {
          if (qPool[i].profileId === prof.profileId && qPool[i].ws !== ws) {
            socketMeta.delete(qPool[i].ws);
            sendMsg(qPool[i].ws, { type: 'matchmaking:cancelled' });
            qPool.splice(i, 1);
            broadcastQueueState(qMode);
          }
        }
      }
    }
    if (existingMeta) {
      if (existingMeta.kind === 'party') {
        const oldRoom = parties.get(existingMeta.code);
        if (oldRoom) removeMemberFromRoom(oldRoom, existingMeta.slot);
      } else if (existingMeta.kind === 'queue') {
        removeFromQueue(ws);
      }
    }

    if (prof && name !== prof.name && requestedName.length > 0) {
      prof.name = name;
      prof.updatedAt = Date.now();
      persistProfileIdsNow([prof.profileId]);
    }
    if (prof) {
      pushProfileState(prof.profileId);
    }
    const token = crypto.randomBytes(16).toString('hex');
    const entry: QueueEntry = {
      token,
      profileId: prof?.profileId ?? null,
      mode,
      name,
      elo: prof?.elo ?? 0,
      race,
      ws,
      joinedAt: Date.now(),
    };
    matchQueues[mode].push(entry);
    socketMeta.set(ws, { kind: 'queue', mode, token });
    tryPopMatchmakingQueue(mode);
    return;
  }

  if (msg.type === 'matchmaking:cancel') {
    if (!existingMeta || existingMeta.kind !== 'queue') {
      if (existingMeta?.kind === 'quickmatch') {
        sendMsg(ws, {
          type: 'party:error',
          message: 'Match already found — cannot cancel matchmaking now.',
        });
      } else {
        sendMsg(ws, { type: 'matchmaking:cancelled' });
      }
      return;
    }
    removeFromQueue(ws);
    sendMsg(ws, { type: 'matchmaking:cancelled' });
    return;
  }

  if (msg.type === 'matchmaking:rejoin') {
    const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId.trim().toUpperCase() : '';
    const token = typeof msg.token === 'string' ? msg.token : '';
    const room = quickMatches.get(sessionId);
    if (!room || !token) {
      sendMsg(ws, { type: 'party:error', message: 'Matchmaking session expired.' });
      sendMsg(ws, { type: 'matchmaking:cancelled' });
      return;
    }
    const member = room.members.find((m) => m.token === token);
    if (!member) {
      sendMsg(ws, { type: 'party:error', message: 'Invalid matchmaking rejoin session.' });
      return;
    }
    if (member.disconnectTimer) {
      clearTimeout(member.disconnectTimer);
      member.disconnectTimer = null;
    }
    if (member.ws && member.ws !== ws) {
      socketMeta.delete(member.ws);
      member.ws.close();
    }
    member.ws = ws;
    member.connected = true;
    if (member.profileId) {
      bindSocketProfile(ws, member.profileId);
    }
    room.lastActivityAt = Date.now();
    socketMeta.set(ws, { kind: 'quickmatch', sessionId, slot: member.slot });

    sendMsg(ws, {
      type: 'matchmaking:state',
      state: toQuickMatchState(room),
      token: member.token,
      mySlot: member.slot,
    });

    if (room.status === 'IN_GAME' && room.sim) {
      const playerNames: Partial<Record<PlayerSlot, string>> = {};
      const playerElos: Partial<Record<PlayerSlot, number>> = {};
      for (const m of room.members) {
        playerNames[m.slot] = m.name;
        playerElos[m.slot] = m.elo;
      }
      sendMsg(ws, {
        type: 'match:started',
        mapId: room.selectedMapId ?? 'green_meadow',
        difficulty: 'normal',
        mySlot: member.slot,
        playerNames,
        playerElos,
        snapshot: room.sim.getSnapshotFor(member.slot, true),
        isQuickMatch: true,
      });
    }
    broadcastQuickMatchState(room);
    return;
  }

  if (msg.type === 'party:create') {
    const prof = resolveSocketOrPayloadProfile(ws, msg.profileId, msg.profileSecret, msg.playerName);
    const race: RaceChoice = VALID_RACES.has(msg.race) ? msg.race : 'insects';
    const requestedName =
      typeof msg.playerName === 'string' ? msg.playerName.trim().replace(/\s+/g, ' ').slice(0, 18) : '';
    const name = requestedName || (prof?.name ?? assignUniqueFallbackName('Host'));
    if (isNameTakenByOther(name, prof?.profileId)) {
      sendMsg(ws, {
        type: 'party:error',
        message: `Display name "${name}" is already taken by another player. Choose a unique name.`,
      });
      if (prof) pushProfileState(prof.profileId);
      return;
    }

    if (existingMeta) {
      if (existingMeta.kind === 'party') {
        const oldRoom = parties.get(existingMeta.code);
        if (oldRoom) removeMemberFromRoom(oldRoom, existingMeta.slot);
      } else if (existingMeta.kind === 'queue') {
        removeFromQueue(ws);
      } else if (existingMeta.kind === 'quickmatch') {
        const oldQuick = quickMatches.get(existingMeta.sessionId);
        if (oldQuick) removeQuickMatchMember(oldQuick, existingMeta.slot);
        else socketMeta.delete(ws);
      }
    }

    if (prof && name !== prof.name && requestedName.length > 0) {
      prof.name = name;
      prof.updatedAt = Date.now();
      scheduleSaveProfiles(prof.profileId);
    }
    if (prof) pushProfileState(prof.profileId);

    const code = generatePartyCode();
    const token = crypto.randomBytes(16).toString('hex');

    const hostMember: PartyMember = {
      slot: 0,
      profileId: prof?.profileId ?? null,
      name,
      elo: prof?.elo ?? 0,
      race,
      team: 1,
      ready: true,
      connected: true,
      isHost: true,
      token,
      ws,
      disconnectTimer: null,
    };

    const room: PartyRoom = {
      code,
      hostSlot: 0,
      mapId: 'green_meadow',
      difficulty: 'normal',
      fillWithAi: false,
      aiCount: 0,
      aiRaces: ['mammals', 'reptiles', 'insects'],
      aiTeams: [2, 3, 4],
      status: 'LOBBY',
      members: [hostMember],
      sim: null,
      tickInterval: null,
      lastActivityAt: Date.now(),
      outcomeRecorded: false,
    };

    parties.set(code, room);
    socketMeta.set(ws, { kind: 'party', code, slot: 0 });
    sendMsg(ws, {
      type: 'party:joined',
      code,
      slot: 0,
      token,
      party: toPartyState(room),
    });
    return;
  }

  if (msg.type === 'party:join') {
    const code = typeof msg.code === 'string' ? msg.code.trim().toUpperCase() : '';
    const room = parties.get(code);
    if (!room) {
      sendMsg(ws, {
        type: 'party:error',
        message: `Party "${code}" not found. Make sure both players opened the exact same published link.`,
      });
      return;
    }
    if (room.status === 'IN_GAME') {
      sendMsg(ws, { type: 'party:error', message: 'That party battle has already started.' });
      return;
    }
    if (room.members.length >= 4) {
      sendMsg(ws, { type: 'party:error', message: 'That party is full (4/4 players).' });
      return;
    }

    const usedSlots = new Set(room.members.map((m) => m.slot));
    const freeSlot = ALL_SLOTS.find((s) => !usedSlots.has(s));
    if (freeSlot === undefined) {
      sendMsg(ws, { type: 'party:error', message: 'No player slots available.' });
      return;
    }

    const prof = resolveSocketOrPayloadProfile(ws, msg.profileId, msg.profileSecret, msg.playerName);
    const race: RaceChoice = VALID_RACES.has(msg.race) ? msg.race : 'mammals';
    const requestedName =
      typeof msg.playerName === 'string' ? msg.playerName.trim().replace(/\s+/g, ' ').slice(0, 18) : '';
    const name = requestedName || (prof?.name ?? assignUniqueFallbackName(`Player ${freeSlot + 1}`));
    if (isNameTakenByOther(name, prof?.profileId)) {
      sendMsg(ws, {
        type: 'party:error',
        message: `Display name "${name}" is already taken by another player. Choose a unique name.`,
      });
      if (prof) pushProfileState(prof.profileId);
      return;
    }

    if (existingMeta) {
      if (existingMeta.kind === 'party') {
        const oldRoom = parties.get(existingMeta.code);
        if (oldRoom) removeMemberFromRoom(oldRoom, existingMeta.slot);
      } else if (existingMeta.kind === 'queue') {
        removeFromQueue(ws);
      } else if (existingMeta.kind === 'quickmatch') {
        const oldQuick = quickMatches.get(existingMeta.sessionId);
        if (oldQuick) removeQuickMatchMember(oldQuick, existingMeta.slot);
        else socketMeta.delete(ws);
      }
    }

    if (prof && name !== prof.name && requestedName.length > 0) {
      prof.name = name;
      prof.updatedAt = Date.now();
      scheduleSaveProfiles(prof.profileId);
    }
    if (prof) pushProfileState(prof.profileId);

    const token = crypto.randomBytes(16).toString('hex');

    const member: PartyMember = {
      slot: freeSlot,
      profileId: prof?.profileId ?? null,
      name,
      elo: prof?.elo ?? 0,
      race,
      team: ((freeSlot + 1) as TeamId),
      ready: false,
      connected: true,
      isHost: false,
      token,
      ws,
      disconnectTimer: null,
    };

    room.members.push(member);
    room.members.sort((a, b) => a.slot - b.slot);
    const maxAi = Math.max(0, 4 - room.members.length);
    if (room.aiCount > maxAi) room.aiCount = maxAi;
    room.lastActivityAt = Date.now();

    socketMeta.set(ws, { kind: 'party', code, slot: freeSlot });
    sendMsg(ws, {
      type: 'party:joined',
      code,
      slot: freeSlot,
      token,
      party: toPartyState(room),
    });
    broadcastPartyState(room);
    return;
  }

  if (msg.type === 'party:rejoin') {
    const code = typeof msg.code === 'string' ? msg.code.trim().toUpperCase() : '';
    const token = typeof msg.token === 'string' ? msg.token : '';
    const room = parties.get(code);
    if (!room || !token) {
      sendMsg(ws, { type: 'party:error', message: 'Party session expired.' });
      return;
    }
    const member = room.members.find((m) => m.token === token);
    if (!member) {
      sendMsg(ws, { type: 'party:error', message: 'Invalid rejoin session.' });
      return;
    }

    if (member.disconnectTimer) {
      clearTimeout(member.disconnectTimer);
      member.disconnectTimer = null;
    }
    if (member.ws && member.ws !== ws) {
      socketMeta.delete(member.ws);
      member.ws.close();
    }
    member.ws = ws;
    member.connected = true;
    if (member.profileId) {
      bindSocketProfile(ws, member.profileId);
    }
    room.lastActivityAt = Date.now();
    socketMeta.set(ws, { kind: 'party', code, slot: member.slot });

    sendMsg(ws, {
      type: 'party:joined',
      code,
      slot: member.slot,
      token: member.token,
      party: toPartyState(room),
    });

    if (room.status === 'IN_GAME' && room.sim) {
      const playerNames: Partial<Record<PlayerSlot, string>> = {};
      const playerElos: Partial<Record<PlayerSlot, number>> = {};
      for (const p of room.sim.players) {
        const hm = room.members.find((x) => x.slot === p.id);
        playerNames[p.id] = hm ? hm.name : `Computer (${room.difficulty})`;
        if (hm) playerElos[p.id] = hm.elo;
      }
      sendMsg(ws, {
        type: 'match:started',
        mapId: room.mapId,
        difficulty: room.difficulty,
        mySlot: member.slot,
        playerNames,
        playerElos,
        snapshot: room.sim.getSnapshotFor(member.slot, true),
      });
    }
    broadcastPartyState(room);
    return;
  }

  if (!existingMeta) {
    sendMsg(ws, { type: 'party:error', message: 'Not currently in an online session.' });
    return;
  }

  if (existingMeta.kind === 'quickmatch') {
    const qRoom = quickMatches.get(existingMeta.sessionId);
    if (!qRoom) {
      socketMeta.delete(ws);
      sendMsg(ws, { type: 'party:error', message: 'Matchmaking session no longer exists.' });
      return;
    }
    const qMember = qRoom.members.find((m) => m.slot === existingMeta.slot);
    if (!qMember) return;
    qRoom.lastActivityAt = Date.now();

    if (msg.type === 'matchmaking:vote') {
      if (qRoom.status !== 'VOTING') return;
      if (!VALID_MAPS.has(msg.mapId)) return;
      qMember.vote = msg.mapId;
      broadcastQuickMatchState(qRoom);
      return;
    }

    if (msg.type === 'matchmaking:leave') {
      removeQuickMatchMember(qRoom, qMember.slot);
      sendMsg(ws, { type: 'matchmaking:cancelled' });
      return;
    }

    if (msg.type === 'match:cmd') {
      if (qRoom.status !== 'IN_GAME' || !qRoom.sim) return;
      const cmd = msg.cmd as PlayerCommand;
      if (!cmd || typeof cmd !== 'object' || typeof cmd.type !== 'string') return;
      qRoom.sim.applyCommand(qMember.slot, cmd);
      return;
    }

    if (msg.type === 'match:chat') {
      if (qRoom.status !== 'IN_GAME' || !qRoom.sim) return;
      const channel: ChatChannel = msg.channel === 'team' ? 'team' : 'all';
      const rawText = typeof msg.text === 'string' ? msg.text.replace(/\s+/g, ' ').trim().slice(0, 180) : '';
      if (!rawText) return;
      const senderTeam = qRoom.sim.getPlayer(qMember.slot)?.team ?? qMember.team;
      const chatMsg: ChatMessage = {
        id: crypto.randomUUID(),
        senderSlot: qMember.slot,
        senderName: qMember.name,
        senderTeam,
        channel,
        text: rawText,
        timeElapsed: qRoom.sim.timeElapsed,
      };
      for (const m of qRoom.members) {
        if (!m.connected || !m.ws) continue;
        const recipientTeam = qRoom.sim.getPlayer(m.slot)?.team ?? m.team;
        if (channel === 'team' && recipientTeam !== senderTeam) continue;
        sendMsg(m.ws, { type: 'match:chat', message: chatMsg });
      }
      return;
    }

    return;
  }

  if (existingMeta.kind !== 'party') {
    sendMsg(ws, { type: 'party:error', message: 'Not currently in a party.' });
    return;
  }

  const room = parties.get(existingMeta.code);
  if (!room) {
    socketMeta.delete(ws);
    sendMsg(ws, { type: 'party:error', message: 'Party no longer exists.' });
    return;
  }

  const member = room.members.find((m) => m.slot === existingMeta.slot);
  if (!member) return;
  room.lastActivityAt = Date.now();

  if (msg.type === 'party:leave') {
    removeMemberFromRoom(room, member.slot);
    return;
  }

  if (msg.type === 'party:update_player') {
    if (room.status === 'IN_GAME') return;
    if (msg.race && VALID_RACES.has(msg.race)) {
      member.race = msg.race;
    }
    if (msg.team && VALID_TEAMS.has(msg.team)) {
      member.team = msg.team;
    }
    if (typeof msg.ready === 'boolean') {
      member.ready = member.isHost ? true : msg.ready;
    }
    if (typeof msg.name === 'string') {
      const candidate = msg.name.trim().replace(/\s+/g, ' ').slice(0, 18);
      if (!candidate) {
        sendMsg(ws, { type: 'party:error', message: 'Please enter a valid display name.' });
        return;
      }
      if (isNameTakenByOther(candidate, member.profileId)) {
        sendMsg(ws, {
          type: 'party:error',
          message: `Display name "${candidate}" is already taken by another player.`,
        });
        return;
      }
      member.name = candidate;
      if (member.profileId && profiles.has(member.profileId)) {
        const prof = profiles.get(member.profileId)!;
        prof.name = member.name;
        prof.updatedAt = Date.now();
        scheduleSaveProfiles(prof.profileId);
        pushProfileState(prof.profileId);
      }
    }
    broadcastPartyState(room);
    return;
  }

  if (msg.type === 'party:update_settings') {
    if (!member.isHost || room.status === 'IN_GAME') return;
    if (msg.mapId && VALID_MAPS.has(msg.mapId)) {
      room.mapId = msg.mapId;
    }
    if (msg.difficulty && VALID_DIFFICULTIES.has(msg.difficulty)) {
      room.difficulty = msg.difficulty;
    }
    if (typeof msg.fillWithAi === 'boolean') {
      room.fillWithAi = msg.fillWithAi;
      if (room.fillWithAi && room.aiCount === 0) {
        room.aiCount = Math.min(1, Math.max(0, 4 - room.members.length));
      }
    }
    if (typeof msg.aiCount === 'number' && Number.isInteger(msg.aiCount)) {
      const maxAi = Math.max(0, 4 - room.members.length);
      room.aiCount = Math.max(0, Math.min(maxAi, msg.aiCount));
    }
    if (Array.isArray(msg.aiRaces)) {
      room.aiRaces = msg.aiRaces.slice(0, 3).map((r) => (VALID_RACES.has(r) ? r : 'mammals'));
    }
    if (Array.isArray(msg.aiTeams)) {
      room.aiTeams = msg.aiTeams.slice(0, 3).map((t, idx) => (VALID_TEAMS.has(t) ? t : (((idx + 2) as TeamId))));
    }
    broadcastPartyState(room);
    return;
  }

  if (msg.type === 'party:start') {
    if (!member.isHost) {
      sendMsg(ws, { type: 'party:error', message: 'Only the host can start the battle.' });
      return;
    }
    if (room.status === 'IN_GAME') return;
    const err = startPartyMatch(room);
    if (err) {
      sendMsg(ws, { type: 'party:error', message: err });
    }
    return;
  }

  if (msg.type === 'party:return_lobby') {
    if (!member.isHost) return;
    stopRoomLoop(room);
    room.sim = null;
    room.status = 'LOBBY';
    room.outcomeRecorded = false;
    room.members = room.members.filter((m) => !m.leftRoom);
    if (room.members.length === 0) {
      cleanupRoom(room);
      return;
    }
    for (const m of room.members) {
      m.ready = m.isHost;
    }
    broadcastPartyState(room);
    return;
  }

  if (msg.type === 'match:cmd') {
    if (room.status !== 'IN_GAME' || !room.sim) return;
    const cmd = msg.cmd as PlayerCommand;
    if (!cmd || typeof cmd !== 'object' || typeof cmd.type !== 'string') return;
    room.sim.applyCommand(member.slot, cmd);
    return;
  }

  if (msg.type === 'match:chat') {
    if (room.status !== 'IN_GAME' || !room.sim) return;
    const channel: ChatChannel = msg.channel === 'team' ? 'team' : 'all';
    const rawText = typeof msg.text === 'string' ? msg.text.replace(/\s+/g, ' ').trim().slice(0, 180) : '';
    if (!rawText) return;
    const senderTeam = room.sim.getPlayer(member.slot)?.team ?? member.team;
    const chatMsg: ChatMessage = {
      id: crypto.randomUUID(),
      senderSlot: member.slot,
      senderName: member.name,
      senderTeam,
      channel,
      text: rawText,
      timeElapsed: room.sim.timeElapsed,
    };
    for (const m of room.members) {
      if (!m.connected || !m.ws) continue;
      const recipientTeam = room.sim.getPlayer(m.slot)?.team ?? m.team;
      if (channel === 'team' && recipientTeam !== senderTeam) continue;
      sendMsg(m.ws, { type: 'match:chat', message: chatMsg });
    }
  }
}

const ALLOWED_EXACT_ORIGINS = new Set<string>([
  'https://clawandcolony.com',
  'https://www.clawandcolony.com',
]);

if (process.env.APP_URL) {
  try {
    ALLOWED_EXACT_ORIGINS.add(new URL(process.env.APP_URL).origin);
  } catch {
    // Ignore malformed APP_URL
  }
}

function getRequestHost(headers: http.IncomingHttpHeaders): string {
  const forwarded = headers['x-forwarded-host'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded || headers.host || '';
  return raw.split(',')[0].trim().toLowerCase();
}

function isAllowedOrigin(origin: string | undefined, hostHeader: string): boolean {
  if (!origin) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  if (ALLOWED_EXACT_ORIGINS.has(parsed.origin)) return true;
  if (hostHeader && parsed.host.toLowerCase() === hostHeader) return true;
  const hostname = parsed.hostname.toLowerCase();
  if (parsed.protocol === 'https:' && hostname.endsWith('.run.app')) return true;
  if (hostname === 'localhost' || hostname === '127.0.0.1') return true;
  return false;
}

async function startServer() {
  await loadProfilesFromStorage();
  const app = express();
  app.use(express.json());

  app.use('/api', (req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const allowed = isAllowedOrigin(origin, getRequestHost(req.headers));
    if (origin) {
      res.setHeader('Vary', 'Origin');
      if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
      } else if (req.method === 'OPTIONS') {
        res.status(403).end();
        return;
      }
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    const presence = getPresenceState();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      storage: UPSTASH_ENABLED ? 'upstash' : 'local',
      storageHealthy: UPSTASH_ENABLED ? upstashInitialLoadOk : true,
      playersOnline: presence.playersOnline,
      parties: parties.size,
      quickMatches: quickMatches.size,
      queues: presence.queues,
    });
  });

  app.get('/api/presence', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getPresenceState());
  });

  app.get('/api/leaderboard', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const sorted = Array.from(profiles.values())
      .sort((a, b) => b.elo - a.elo || b.onlineWins - a.onlineWins || a.updatedAt - b.updatedAt)
      .slice(0, 20);
    const leaderboard: LeaderboardEntry[] = sorted.map((p, idx) => ({
      rank: idx + 1,
      name: p.name,
      elo: p.elo,
      wins: p.onlineWins,
      losses: p.onlineLosses,
    }));
    res.json({ leaderboard });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 });
  activeWss = wss;

  server.on('upgrade', (req, socket, head) => {
    const pathname = (req.url || '').split('?')[0];
    if (pathname === '/ws') {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      if (!isAllowedOrigin(origin, getRequestHost(req.headers))) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } else if (process.env.DISABLE_HMR === 'true') {
      socket.destroy();
    }
  });

  const distPath = path.resolve(process.cwd(), 'dist');
  const hasBuiltDist = fs.existsSync(path.join(distPath, 'index.html'));

  if (process.env.NODE_ENV === 'production' && hasBuiltDist) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: hmrDisabled ? false : { server, path: '/__vite_hmr' },
      },
      appType: 'spa',
    });

    if (hmrDisabled) {
      app.get('/@vite/client', async (_req, res, next) => {
        try {
          const result = await vite.transformRequest('/@vite/client');
          if (!result) return next();
          const code = result.code.replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR disabled */'
          );
          res.type('application/javascript').send(code);
        } catch (err) {
          next(err);
        }
      });
    }

    const aistudioAssetsDir = path.resolve(process.cwd(), 'public', 'assets', 'aistudio');
    if (fs.existsSync(aistudioAssetsDir)) {
      app.use('/assets/aistudio', express.static(aistudioAssetsDir, { acceptRanges: true }));
    }

    app.use(vite.middlewares);
  }

  wss.on('connection', (ws) => {
    sendMsg(ws, { type: 'presence:state', presence: getPresenceState() });
    scheduleBroadcastPresence();

    ws.on('message', (data) => {
      handleMessage(ws, data.toString());
    });

    ws.on('close', () => {
      unbindSocketProfile(ws);
      scheduleBroadcastPresence();
      const meta = socketMeta.get(ws);
      if (!meta) return;

      if (meta.kind === 'queue') {
        removeFromQueue(ws);
        return;
      }

      if (meta.kind === 'quickmatch') {
        const qRoom = quickMatches.get(meta.sessionId);
        if (!qRoom) return;
        const qMember = qRoom.members.find((m) => m.slot === meta.slot);
        if (!qMember) return;
        qMember.connected = false;
        qMember.ws = null;
        broadcastQuickMatchState(qRoom);

        const graceMs = qRoom.status === 'IN_GAME' ? 45000 : 25000;
        qMember.disconnectTimer = setTimeout(() => {
          const curRoom = quickMatches.get(meta.sessionId);
          if (!curRoom) return;
          const curMember = curRoom.members.find((m) => m.slot === meta.slot);
          if (curMember && !curMember.connected) {
            removeQuickMatchMember(curRoom, meta.slot);
          }
        }, graceMs);
        return;
      }

      const room = parties.get(meta.code);
      if (!room) return;
      const member = room.members.find((m) => m.slot === meta.slot);
      if (!member) return;

      member.connected = false;
      member.ws = null;
      broadcastPartyState(room);

      const graceMs = room.status === 'IN_GAME' ? 45000 : 60000;
      member.disconnectTimer = setTimeout(() => {
        const curRoom = parties.get(meta.code);
        if (!curRoom) return;
        const curMember = curRoom.members.find((m) => m.slot === meta.slot);
        if (curMember && !curMember.connected) {
          removeMemberFromRoom(curRoom, meta.slot);
        }
      }, graceMs);
    });
  });

  // Periodic matchmaking re-evaluation so wait-time Elo thresholds expand seamlessly
  setInterval(() => {
    if (matchQueues['1v1'].length >= 2) tryPopMatchmakingQueue('1v1');
    if (matchQueues['2v2'].length >= 4) tryPopMatchmakingQueue('2v2');
  }, 2000);

  // WebSocket keepalive ping every 20s so proxies/Cloud Run don't drop idle lobby connections
  setInterval(() => {
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.ping();
      }
    }
  }, 20000);

  // Periodic stale idle room sweep
  setInterval(() => {
    const now = Date.now();
    for (const room of parties.values()) {
      const anyConnected = room.members.some((m) => m.connected);
      const maxIdle = anyConnected ? 2 * 60 * 60 * 1000 : 2 * 60 * 1000;
      if (now - room.lastActivityAt > maxIdle) {
        cleanupRoom(room);
      }
    }
    for (const qRoom of quickMatches.values()) {
      const anyConnected = qRoom.members.some((m) => m.connected);
      const maxIdle = anyConnected ? 2 * 60 * 60 * 1000 : 2 * 60 * 1000;
      if (now - qRoom.lastActivityAt > maxIdle) {
        cleanupQuickMatch(qRoom);
      }
    }
  }, 60000);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Claw and Colony server listening on http://0.0.0.0:${PORT}`);
  });

  let shuttingDown = false;
  const flushAndExit = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (upstashRetryTimer) {
      clearTimeout(upstashRetryTimer);
      upstashRetryTimer = null;
    }
    if (upstashFlushTimer) {
      clearTimeout(upstashFlushTimer);
      upstashFlushTimer = null;
    }
    if (saveProfilesTimer) {
      clearTimeout(saveProfilesTimer);
      saveProfilesTimer = null;
      writeProfilesToDiskNow();
    }
    const finalize = () => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 1000).unref();
    };
    if (UPSTASH_ENABLED) {
      Promise.race([flushUpstashWrites(), new Promise((r) => setTimeout(r, 2500))]).finally(finalize);
    } else {
      finalize();
    }
  };
  process.once('SIGTERM', flushAndExit);
  process.once('SIGINT', flushAndExit);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});