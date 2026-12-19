export interface GameSettings {
  masterVolume: number; // 0-100
  sfxVolume: number; // 0-100
  musicVolume: number; // 0-100
  sfxMuted: boolean;
  musicMuted: boolean;
  contrast: number; // 75-135 (%)
  brightness: number; // 80-125 (%)
  cameraSpeed: number; // 50-200 (%)
  screenShake: boolean;
  alwaysShowHealthBars: boolean;
  voiceAnnouncer: boolean;
}

export const DEFAULT_SETTINGS: GameSettings = {
  masterVolume: 85,
  sfxVolume: 100,
  musicVolume: 30,
  sfxMuted: false,
  musicMuted: false,
  contrast: 100,
  brightness: 100,
  cameraSpeed: 100,
  screenShake: true,
  alwaysShowHealthBars: false,
  voiceAnnouncer: false,
};

const STORAGE_KEY = 'beast_wars_rts_settings_v1';

function clamp(n: number, min: number, max: number, fallback: number): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function normalizeSettings(raw: Partial<GameSettings> | null | undefined): GameSettings {
  const r = raw ?? {};
  return {
    masterVolume: clamp(r.masterVolume ?? DEFAULT_SETTINGS.masterVolume, 0, 100, DEFAULT_SETTINGS.masterVolume),
    sfxVolume: clamp(r.sfxVolume ?? DEFAULT_SETTINGS.sfxVolume, 0, 100, DEFAULT_SETTINGS.sfxVolume),
    musicVolume: clamp(r.musicVolume ?? DEFAULT_SETTINGS.musicVolume, 0, 100, DEFAULT_SETTINGS.musicVolume),
    sfxMuted: typeof r.sfxMuted === 'boolean' ? r.sfxMuted : DEFAULT_SETTINGS.sfxMuted,
    musicMuted: typeof r.musicMuted === 'boolean' ? r.musicMuted : DEFAULT_SETTINGS.musicMuted,
    contrast: clamp(r.contrast ?? DEFAULT_SETTINGS.contrast, 75, 135, DEFAULT_SETTINGS.contrast),
    brightness: clamp(r.brightness ?? DEFAULT_SETTINGS.brightness, 80, 125, DEFAULT_SETTINGS.brightness),
    cameraSpeed: clamp(r.cameraSpeed ?? DEFAULT_SETTINGS.cameraSpeed, 50, 200, DEFAULT_SETTINGS.cameraSpeed),
    screenShake: typeof r.screenShake === 'boolean' ? r.screenShake : DEFAULT_SETTINGS.screenShake,
    alwaysShowHealthBars:
      typeof r.alwaysShowHealthBars === 'boolean'
        ? r.alwaysShowHealthBars
        : DEFAULT_SETTINGS.alwaysShowHealthBars,
    voiceAnnouncer:
      typeof r.voiceAnnouncer === 'boolean'
        ? r.voiceAnnouncer
        : DEFAULT_SETTINGS.voiceAnnouncer,
  };
}

export function loadSettings(): GameSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_SETTINGS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<GameSettings>;
    return normalizeSettings(parsed);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: GameSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}
