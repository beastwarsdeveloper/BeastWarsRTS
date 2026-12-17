import type { RaceId } from './types';

export interface PlayerProfile {
  profileId: string;
  profileSecret: string;
  name: string;
  elo: number;
  onlineWins: number;
  onlineLosses: number;
  onlineFactionWins: Record<RaceId, number>;
  onlineFactionGames: Record<RaceId, number>;
  soloWins: number;
  soloLosses: number;
  soloFactionWins: Record<RaceId, number>;
  soloFactionGames: Record<RaceId, number>;
}

const PROFILE_STORAGE_KEY = 'beast_wars_player_profile_v1';

function emptyFactionRecord(): Record<RaceId, number> {
  return { insects: 0, reptiles: 0, mammals: 0 };
}

function generateHex(byteLen: number): string {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const bytes = new Uint8Array(byteLen);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let out = '';
  for (let i = 0; i < byteLen * 2; i++) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out;
}

function createDefaultProfile(): PlayerProfile {
  const profileId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : generateHex(16);
  return {
    profileId,
    profileSecret: generateHex(16),
    name: 'Commander',
    elo: 0,
    onlineWins: 0,
    onlineLosses: 0,
    onlineFactionWins: emptyFactionRecord(),
    onlineFactionGames: emptyFactionRecord(),
    soloWins: 0,
    soloLosses: 0,
    soloFactionWins: emptyFactionRecord(),
    soloFactionGames: emptyFactionRecord(),
  };
}

function normalizeFactionRecord(raw: unknown): Record<RaceId, number> {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<RaceId, unknown>>;
  return {
    insects: typeof rec.insects === 'number' && Number.isFinite(rec.insects) ? Math.max(0, Math.floor(rec.insects)) : 0,
    reptiles: typeof rec.reptiles === 'number' && Number.isFinite(rec.reptiles) ? Math.max(0, Math.floor(rec.reptiles)) : 0,
    mammals: typeof rec.mammals === 'number' && Number.isFinite(rec.mammals) ? Math.max(0, Math.floor(rec.mammals)) : 0,
  };
}

export function sanitizeProfileName(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 18);
  return cleaned.length > 0 ? cleaned : 'Commander';
}

export function loadProfile(): PlayerProfile {
  if (typeof window === 'undefined') {
    return createDefaultProfile();
  }
  try {
    const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) {
      const created = createDefaultProfile();
      saveProfile(created);
      return created;
    }
    const parsed = JSON.parse(raw) as Partial<PlayerProfile>;
    const def = createDefaultProfile();
    const loaded: PlayerProfile = {
      profileId: typeof parsed.profileId === 'string' && parsed.profileId.length >= 8 ? parsed.profileId : def.profileId,
      profileSecret:
        typeof parsed.profileSecret === 'string' && parsed.profileSecret.length >= 16
          ? parsed.profileSecret
          : def.profileSecret,
      name: typeof parsed.name === 'string' && parsed.name.trim().length > 0 ? sanitizeProfileName(parsed.name) : def.name,
      elo: typeof parsed.elo === 'number' && Number.isFinite(parsed.elo) ? Math.max(0, Math.round(parsed.elo)) : 0,
      onlineWins: typeof parsed.onlineWins === 'number' ? Math.max(0, Math.floor(parsed.onlineWins)) : 0,
      onlineLosses: typeof parsed.onlineLosses === 'number' ? Math.max(0, Math.floor(parsed.onlineLosses)) : 0,
      onlineFactionWins: normalizeFactionRecord(parsed.onlineFactionWins),
      onlineFactionGames: normalizeFactionRecord(parsed.onlineFactionGames),
      soloWins: typeof parsed.soloWins === 'number' ? Math.max(0, Math.floor(parsed.soloWins)) : 0,
      soloLosses: typeof parsed.soloLosses === 'number' ? Math.max(0, Math.floor(parsed.soloLosses)) : 0,
      soloFactionWins: normalizeFactionRecord(parsed.soloFactionWins),
      soloFactionGames: normalizeFactionRecord(parsed.soloFactionGames),
    };
    saveProfile(loaded);
    return loaded;
  } catch {
    const created = createDefaultProfile();
    saveProfile(created);
    return created;
  }
}

export function saveProfile(profile: PlayerProfile): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // ignore storage quota errors
  }
}

export function recordSoloMatchOutcome(profile: PlayerProfile, race: RaceId, won: boolean): PlayerProfile {
  const next: PlayerProfile = {
    ...profile,
    soloWins: profile.soloWins + (won ? 1 : 0),
    soloLosses: profile.soloLosses + (won ? 0 : 1),
    soloFactionWins: {
      ...profile.soloFactionWins,
      [race]: (profile.soloFactionWins[race] ?? 0) + (won ? 1 : 0),
    },
    soloFactionGames: {
      ...profile.soloFactionGames,
      [race]: (profile.soloFactionGames[race] ?? 0) + 1,
    },
  };
  saveProfile(next);
  return next;
}

export function getProfileTotals(profile: PlayerProfile): {
  totalWins: number;
  totalLosses: number;
  totalGames: number;
  factionWins: Record<RaceId, number>;
  factionGames: Record<RaceId, number>;
  mostPlayedFaction: { race: RaceId; games: number } | null;
} {
  const factionWins: Record<RaceId, number> = {
    insects: profile.onlineFactionWins.insects + profile.soloFactionWins.insects,
    reptiles: profile.onlineFactionWins.reptiles + profile.soloFactionWins.reptiles,
    mammals: profile.onlineFactionWins.mammals + profile.soloFactionWins.mammals,
  };
  const factionGames: Record<RaceId, number> = {
    insects: profile.onlineFactionGames.insects + profile.soloFactionGames.insects,
    reptiles: profile.onlineFactionGames.reptiles + profile.soloFactionGames.reptiles,
    mammals: profile.onlineFactionGames.mammals + profile.soloFactionGames.mammals,
  };
  const races: RaceId[] = ['insects', 'reptiles', 'mammals'];
  let bestRace: RaceId | null = null;
  let bestGames = 0;
  let bestWins = -1;
  for (const r of races) {
    const g = factionGames[r];
    const w = factionWins[r];
    if (g > 0 && (g > bestGames || (g === bestGames && w > bestWins))) {
      bestRace = r;
      bestGames = g;
      bestWins = w;
    }
  }
  const totalWins = profile.onlineWins + profile.soloWins;
  const totalLosses = profile.onlineLosses + profile.soloLosses;
  return {
    totalWins,
    totalLosses,
    totalGames: totalWins + totalLosses,
    factionWins,
    factionGames,
    mostPlayedFaction: bestRace ? { race: bestRace, games: bestGames } : null,
  };
}
