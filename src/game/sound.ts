import { DEFAULT_SETTINGS, GameSettings, loadSettings } from './settings';
import { RaceId } from './types';

const BATTLE_SONG_URL = '/assets/aistudio/Kingdom_Clash_ed8dadbe.mp3';
const MENU_SONG_URL = '/assets/aistudio/Realm_of_Beasts_d466fc39.mp3';

class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  public muted = false; // Master quick-mute (top HUD icon)
  private settings: GameSettings = loadSettings();
  private lastPlayed: Record<string, number> = {};

  // Music playback state (Realm of Beasts on menu/non-battle screens; Kingdom Clash during battle)
  private battleAudio: HTMLAudioElement | null = null;
  private battleMediaSource: MediaElementAudioSourceNode | null = null;
  private battleAudioRoutedToWebAudio = false;
  private menuAudio: HTMLAudioElement | null = null;
  private menuMediaSource: MediaElementAudioSourceNode | null = null;
  private menuAudioRoutedToWebAudio = false;
  private activeTrack: 'none' | 'menu' | 'battle' = 'menu';
  private musicWanted = true;
  private musicPaused = false;
  private unlockHookBound = false;
  private lastSpokenText = '';
  private lastSpokenAt = 0;

  constructor() {
    this.bindAutoplayUnlock();
    this.startMenuMusic();
  }

  private bindAutoplayUnlock() {
    if (this.unlockHookBound || typeof window === 'undefined') return;
    this.unlockHookBound = true;
    const unlock = (ev?: Event) => {
      const isStrongActivation =
        !ev ||
        ev.type === 'pointerdown' ||
        ev.type === 'pointerup' ||
        ev.type === 'mousedown' ||
        ev.type === 'click' ||
        ev.type === 'touchstart' ||
        ev.type === 'keydown';
      if (isStrongActivation) {
        if (!this.ctx) {
          this.ensureGraph();
        }
        if (this.ctx && this.ctx.state === 'suspended') {
          this.ctx.resume().then(() => {
            if (this.musicWanted && !this.musicPaused) {
              this.playCurrentMusicAudio();
            }
          }).catch(() => {});
        } else if (this.musicWanted && !this.musicPaused) {
          this.playCurrentMusicAudio();
        }
      } else if (this.musicWanted && !this.musicPaused) {
        this.playCurrentMusicAudio();
      }
    };
    for (const evt of [
      'pointerdown',
      'pointerup',
      'mousedown',
      'click',
      'touchstart',
      'keydown',
      'pointermove',
      'mousemove',
      'wheel',
      'focus',
    ] as const) {
      window.addEventListener(evt, unlock, { passive: true });
    }
  }

  public applySettings(next: GameSettings) {
    this.settings = { ...next };
    this.syncGains();
    if (
      (!this.settings.voiceAnnouncer ||
        this.muted ||
        this.settings.sfxMuted ||
        this.settings.masterVolume <= 0 ||
        this.settings.sfxVolume <= 0) &&
      typeof window !== 'undefined' &&
      'speechSynthesis' in window
    ) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore speech cancel failures
      }
    }
  }

  public getSettings(): GameSettings {
    return { ...this.settings };
  }

  public setMasterMuted(muted: boolean) {
    this.muted = muted;
    this.syncGains();
    if (muted && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore speech cancel failures
      }
    }
  }

  private computeMasterLevel(): number {
    if (this.muted) return 0;
    return Math.max(0, Math.min(1, (this.settings.masterVolume ?? DEFAULT_SETTINGS.masterVolume) / 100));
  }

  private computeSfxLevel(): number {
    if (this.muted || this.settings.sfxMuted) return 0;
    return Math.max(0, Math.min(1, (this.settings.sfxVolume ?? DEFAULT_SETTINGS.sfxVolume) / 100)) * 1.45;
  }

  private computeMusicLevel(): number {
    if (this.muted || this.settings.musicMuted) return 0;
    // Balanced quietly beneath gameplay SFX
    return Math.max(0, Math.min(1, (this.settings.musicVolume ?? DEFAULT_SETTINGS.musicVolume) / 100)) * 0.34;
  }

  private syncGains() {
    const musicActive = this.musicWanted && !this.musicPaused && this.activeTrack !== 'none';
    if (this.ctx && this.masterGain && this.sfxGain && this.musicGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(this.computeMasterLevel(), now, 0.02);
      this.sfxGain.gain.setTargetAtTime(this.computeSfxLevel(), now, 0.02);
      this.musicGain.gain.setTargetAtTime(
        musicActive ? this.computeMusicLevel() : 0,
        now,
        0.04
      );
    }
    const directVol = musicActive
      ? Math.max(0, Math.min(1, this.computeMusicLevel() * this.computeMasterLevel()))
      : 0;
    if (this.battleAudio && !this.battleAudioRoutedToWebAudio) {
      this.battleAudio.volume = this.activeTrack === 'battle' ? directVol : 0;
    }
    if (this.menuAudio && !this.menuAudioRoutedToWebAudio) {
      this.menuAudio.volume = this.activeTrack === 'menu' ? directVol : 0;
    }
  }

  private ensureGraph(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();
      this.musicGain = this.ctx.createGain();

      // Gentle master compressor keeps dense battles crisp & prevents clipping
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 18;
      comp.ratio.value = 3.5;
      comp.attack.value = 0.005;
      comp.release.value = 0.16;

      this.sfxGain.connect(this.masterGain);
      this.musicGain.connect(this.masterGain);
      this.masterGain.connect(comp);
      comp.connect(this.ctx.destination);
      this.syncGains();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private ensureSfxContext(): AudioContext | null {
    if (this.muted || this.settings.sfxMuted || this.settings.masterVolume <= 0 || this.settings.sfxVolume <= 0) {
      return null;
    }
    const ctx = this.ensureGraph();
    if (!ctx || ctx.state === 'suspended') return ctx;
    return ctx;
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const len = ctx.sampleRate;
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  private throttle(key: string, minMs: number): boolean {
    const now = performance.now();
    if (this.lastPlayed[key] && now - this.lastPlayed[key] < minMs) {
      return false;
    }
    this.lastPlayed[key] = now;
    return true;
  }

  // ==================== LOW-LEVEL ORGANIC SYNTHESIS PRIMITIVES ====================
  private playTone(
    freq: number,
    endFreq: number,
    duration: number,
    type: OscillatorType,
    gainVal: number,
    delay = 0,
    _targetBus: 'sfx' = 'sfx',
    filterFreq?: number,
    attackTime?: number
  ) {
    const ctx = this.ensureSfxContext();
    if (!ctx || !this.sfxGain) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), now);
    if (endFreq !== freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    }
    const atk = attackTime ?? Math.min(0.015, duration * 0.22);
    gain.gain.setValueAtTime(0.0006, now);
    gain.gain.linearRampToValueAtTime(Math.max(0.001, gainVal), now + atk);
    gain.gain.exponentialRampToValueAtTime(0.0006, now + duration);

    if (filterFreq) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(filterFreq, now);
      osc.connect(filter);
      filter.connect(gain);
    } else {
      osc.connect(gain);
    }
    gain.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + duration + 0.025);
  }

  private playNoise(
    duration: number,
    filterFreq: number,
    gainVal: number,
    delay = 0,
    filterType: BiquadFilterType = 'lowpass',
    q = 1,
    _targetBus: 'sfx' = 'sfx',
    endFilterFreq?: number
  ) {
    const ctx = this.ensureSfxContext();
    if (!ctx || !this.sfxGain) return;

    const now = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.getNoiseBuffer(ctx);

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(Math.max(40, filterFreq), now);
    if (endFilterFreq && endFilterFreq !== filterFreq) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, endFilterFreq), now + duration);
    }
    filter.Q.setValueAtTime(q, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0006, now);
    gain.gain.linearRampToValueAtTime(Math.max(0.001, gainVal), now + Math.min(0.012, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0006, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);
    src.start(now);
    src.stop(now + duration + 0.025);
  }

  /**
   * Vocal-tract formant animal synthesizer: shapes a rich modulated source
   * through two parallel biological resonance chambers (F1 & F2) plus optional FM flutter.
   */
  private playFormantCall(opts: {
    fStart: number;
    fMid?: number;
    fEnd: number;
    duration: number;
    gain: number;
    formant1: number;
    formant2: number;
    formantQ?: number;
    wave?: OscillatorType;
    vibratoHz?: number;
    vibratoDepth?: number;
    amHz?: number;
    amDepth?: number;
    breathGain?: number;
    breathFreq?: number;
    delay?: number;
    attack?: number;
  }) {
    const ctx = this.ensureSfxContext();
    if (!ctx || !this.sfxGain) return;
    const dest = this.sfxGain;

    const now = ctx.currentTime + (opts.delay ?? 0);
    const dur = Math.max(0.03, opts.duration);

    const osc = ctx.createOscillator();
    osc.type = opts.wave ?? 'sawtooth';
    osc.frequency.setValueAtTime(Math.max(25, opts.fStart), now);
    if (opts.fMid !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(25, opts.fMid), now + dur * 0.35);
      osc.frequency.exponentialRampToValueAtTime(Math.max(25, opts.fEnd), now + dur);
    } else if (opts.fEnd !== opts.fStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(25, opts.fEnd), now + dur);
    }

    // Optional pitch vibrato / throat growl FM
    let lfo: OscillatorNode | null = null;
    if (opts.vibratoHz && opts.vibratoDepth) {
      lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(opts.vibratoHz, now);
      const lfoGain = ctx.createGain();
      lfoGain.gain.setValueAtTime(opts.vibratoDepth, now);
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);
      lfo.start(now);
      lfo.stop(now + dur + 0.03);
    }

    // Dual parallel vocal formants
    const bp1 = ctx.createBiquadFilter();
    bp1.type = 'bandpass';
    bp1.frequency.setValueAtTime(opts.formant1, now);
    bp1.Q.setValueAtTime(opts.formantQ ?? 3.2, now);

    const bp2 = ctx.createBiquadFilter();
    bp2.type = 'bandpass';
    bp2.frequency.setValueAtTime(opts.formant2, now);
    bp2.Q.setValueAtTime((opts.formantQ ?? 3.2) * 1.15, now);

    const g1 = ctx.createGain();
    g1.gain.value = 0.72;
    const g2 = ctx.createGain();
    g2.gain.value = 0.48;

    const env = ctx.createGain();
    const atk = opts.attack ?? Math.min(0.025, dur * 0.22);
    env.gain.setValueAtTime(0.0008, now);
    env.gain.linearRampToValueAtTime(Math.max(0.001, opts.gain), now + atk);
    env.gain.exponentialRampToValueAtTime(0.0008, now + dur);

    // Optional amplitude modulation (e.g. insect wing buzz or animal trill)
    let amOsc: OscillatorNode | null = null;
    const amGate = ctx.createGain();
    amGate.gain.setValueAtTime(1.0, now);
    if (opts.amHz && opts.amDepth) {
      amOsc = ctx.createOscillator();
      amOsc.type = 'sine';
      amOsc.frequency.setValueAtTime(opts.amHz, now);
      const amScale = ctx.createGain();
      amScale.gain.setValueAtTime(opts.amDepth, now);
      amOsc.connect(amScale);
      amScale.connect(amGate.gain);
      amOsc.start(now);
      amOsc.stop(now + dur + 0.03);
    }

    osc.connect(bp1);
    osc.connect(bp2);
    bp1.connect(g1);
    bp2.connect(g2);
    g1.connect(amGate);
    g2.connect(amGate);
    amGate.connect(env);

    // Optional glottal breath turbulence mixed cleanly inside the same vocal tract
    if (opts.breathGain && opts.breathGain > 0) {
      const breath = ctx.createBufferSource();
      breath.buffer = this.getNoiseBuffer(ctx);
      const bFilter = ctx.createBiquadFilter();
      bFilter.type = 'bandpass';
      bFilter.frequency.setValueAtTime(opts.breathFreq ?? opts.formant2, now);
      bFilter.Q.setValueAtTime(1.6, now);
      const bGain = ctx.createGain();
      bGain.gain.setValueAtTime(opts.breathGain, now);
      breath.connect(bFilter);
      bFilter.connect(bGain);
      bGain.connect(env);
      breath.start(now);
      breath.stop(now + dur + 0.03);
    }

    env.connect(dest);
    osc.start(now);
    osc.stop(now + dur + 0.03);
  }

  /**
   * High-rate wingbeat / chitter insect buzz with organic AM flutter
   */
  private playInsectBuzz(
    wingHz: number,
    buzzPitch: number,
    endBuzzPitch: number,
    duration: number,
    gainVal: number,
    delay = 0
  ) {
    this.playFormantCall({
      fStart: buzzPitch,
      fEnd: endBuzzPitch,
      duration,
      gain: gainVal,
      formant1: Math.max(320, buzzPitch * 1.4),
      formant2: Math.max(950, buzzPitch * 3.1),
      formantQ: 2.2,
      wave: 'sawtooth',
      amHz: wingHz,
      amDepth: 0.48,
      breathGain: 0.25,
      breathFreq: 2600,
      delay,
      attack: 0.012,
    });
  }

  // ==================== MUSIC PLAYERS (MENU & BATTLE) ====================
  private ensureBattleAudio(): HTMLAudioElement | null {
    if (typeof window === 'undefined') return null;
    if (!this.battleAudio) {
      const audio = new Audio(BATTLE_SONG_URL);
      audio.loop = true;
      audio.preload = 'auto';
      audio.addEventListener('ended', () => {
        if (this.musicWanted && !this.musicPaused && this.activeTrack === 'battle') {
          audio.currentTime = 0;
          audio.play().catch(() => {});
        }
      });
      this.battleAudio = audio;
    }
    if (this.ctx && this.musicGain && !this.battleMediaSource) {
      try {
        this.battleMediaSource = this.ctx.createMediaElementSource(this.battleAudio);
        this.battleMediaSource.connect(this.musicGain);
        this.battleAudioRoutedToWebAudio = true;
        this.battleAudio.volume = 1;
      } catch {
        this.battleAudioRoutedToWebAudio = false;
      }
    }
    return this.battleAudio;
  }

  private ensureMenuAudio(): HTMLAudioElement | null {
    if (typeof window === 'undefined') return null;
    if (!this.menuAudio) {
      const audio = new Audio(MENU_SONG_URL);
      audio.loop = true;
      audio.preload = 'auto';
      audio.autoplay = true;
      audio.addEventListener('canplay', () => {
        if (this.musicWanted && !this.musicPaused && this.activeTrack === 'menu' && audio.paused) {
          this.syncGains();
          audio.play().catch(() => {});
        }
      });
      audio.addEventListener('ended', () => {
        if (this.musicWanted && !this.musicPaused && this.activeTrack === 'menu') {
          audio.currentTime = 0;
          audio.play().catch(() => {});
        }
      });
      this.menuAudio = audio;
    }
    if (this.ctx && this.ctx.state === 'running' && this.musicGain && !this.menuMediaSource) {
      try {
        this.menuMediaSource = this.ctx.createMediaElementSource(this.menuAudio);
        this.menuMediaSource.connect(this.musicGain);
        this.menuAudioRoutedToWebAudio = true;
        this.menuAudio.volume = 1;
      } catch {
        this.menuAudioRoutedToWebAudio = false;
      }
    }
    return this.menuAudio;
  }

  private playCurrentMusicAudio() {
    if (!this.musicWanted || this.musicPaused || this.activeTrack === 'none') return;
    if (this.activeTrack === 'battle') {
      if (this.menuAudio && !this.menuAudio.paused) this.menuAudio.pause();
      const audio = this.ensureBattleAudio();
      if (!audio) return;
      this.syncGains();
      if (audio.paused) audio.play().catch(() => {});
    } else if (this.activeTrack === 'menu') {
      if (this.battleAudio && !this.battleAudio.paused) this.battleAudio.pause();
      const audio = this.ensureMenuAudio();
      if (!audio) return;
      this.syncGains();
      if (audio.paused) audio.play().catch(() => {});
    }
  }

  public startMenuMusic() {
    const alreadyMenu = this.activeTrack === 'menu' && this.musicWanted && !this.musicPaused;
    this.activeTrack = 'menu';
    this.musicWanted = true;
    this.musicPaused = false;
    if (this.battleAudio) {
      if (!this.battleAudio.paused) this.battleAudio.pause();
      try {
        this.battleAudio.currentTime = 0;
      } catch {
        // Ignore seek errors before metadata loads
      }
    }
    const audio = this.ensureMenuAudio();
    if (!alreadyMenu && audio) {
      try {
        audio.currentTime = 0;
      } catch {
        // Ignore seek errors before metadata loads
      }
    }
    this.syncGains();
    this.playCurrentMusicAudio();
  }

  public stopMenuMusic() {
    if (this.menuAudio) {
      if (!this.menuAudio.paused) this.menuAudio.pause();
      try {
        this.menuAudio.currentTime = 0;
      } catch {
        // Ignore seek errors before metadata loads
      }
    }
    if (this.activeTrack === 'menu') {
      this.activeTrack = 'none';
      this.musicWanted = false;
    }
    this.syncGains();
  }

  public startBattleMusic() {
    this.activeTrack = 'battle';
    this.musicWanted = true;
    this.musicPaused = false;
    if (this.menuAudio) {
      if (!this.menuAudio.paused) this.menuAudio.pause();
    }
    this.ensureGraph();
    const audio = this.ensureBattleAudio();
    if (audio) {
      try {
        audio.currentTime = 0;
      } catch {
        // Ignore seek errors before metadata loads
      }
    }
    this.syncGains();
    this.playCurrentMusicAudio();
  }

  public setBattleMusicPaused(paused: boolean) {
    this.musicPaused = paused;
    this.syncGains();
    if (paused) {
      if (this.battleAudio && !this.battleAudio.paused) {
        this.battleAudio.pause();
      }
      if (this.menuAudio && !this.menuAudio.paused) {
        this.menuAudio.pause();
      }
    } else if (this.musicWanted && this.activeTrack !== 'none') {
      this.ensureGraph();
      this.playCurrentMusicAudio();
    }
  }

  public stopBattleMusic() {
    if (this.activeTrack === 'battle') {
      this.musicWanted = false;
      this.activeTrack = 'none';
    }
    this.musicPaused = false;
    if (this.battleAudio) {
      if (!this.battleAudio.paused) {
        this.battleAudio.pause();
      }
      try {
        this.battleAudio.currentTime = 0;
      } catch {
        // Ignore seek errors before metadata loads
      }
    }
    this.syncGains();
  }

  // ==================== FACTION-DISTINCT VOICE ANNOUNCER ====================
  private prepareAnnouncementSpeech(raw: string): string {
    return raw
      .replace(/->/g, ' to ')
      .replace(/1\s*[×x]\s*1/gi, 'one by one')
      .replace(/\bHQ\b/g, 'Headquarters')
      .replace(/\bCD\b/g, 'cooldown')
      .replace(/&/g, ' and ')
      .replace(/[•·]/g, ', ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private pickVoiceForRace(race: RaceId): SpeechSynthesisVoice | null {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
    const voices = window.speechSynthesis.getVoices();
    if (!voices || voices.length === 0) return null;
    const enVoices = voices.filter((v) => v.lang.toLowerCase().startsWith('en'));
    const pool = enVoices.length > 0 ? enVoices : voices;

    const findByPattern = (re: RegExp) => pool.find((v) => re.test(`${v.name} ${v.voiceURI}`));
    if (race === 'reptiles') {
      return (
        findByPattern(/\b(rishi|aaron|fred|albert|junior|whisper|zarvox|male|daniel|david)\b/i) ??
        pool[0]
      );
    }
    if (race === 'mammals') {
      return (
        findByPattern(/\b(daniel|alex|david|mark|george|ryan|guy|google uk english male|male)\b/i) ??
        pool[0]
      );
    }
    return (
      findByPattern(/\b(trinoids|zarvox|samantha|victoria|karen|zira|aria|jenny|female)\b/i) ??
      pool[0]
    );
  }

  private playVoiceTexture(race: RaceId, approxDurationSec: number) {
    const dur = Math.max(0.55, Math.min(2.4, approxDurationSec));
    if (race === 'reptiles') {
      // Dark venomous snake-like hiss + low cold-blooded vocal rasp
      this.playNoise(dur, 3200, 0.036, 0, 'bandpass', 2.4, 'sfx', 1550);
      this.playFormantCall({
        fStart: 108,
        fMid: 92,
        fEnd: 68,
        duration: Math.min(0.65, dur * 0.65),
        gain: 0.038,
        formant1: 260,
        formant2: 980,
        formantQ: 3.0,
        wave: 'sawtooth',
        vibratoHz: 24,
        vibratoDepth: 8,
        breathGain: 0.35,
        breathFreq: 2600,
      });
    } else if (race === 'mammals') {
      // Strong, resonant commanding war-horn / baritone chest undertone
      this.playFormantCall({
        fStart: 146,
        fMid: 132,
        fEnd: 112,
        duration: Math.min(0.5, dur * 0.55),
        gain: 0.044,
        formant1: 310,
        formant2: 760,
        formantQ: 2.2,
        wave: 'triangle',
        breathGain: 0.14,
      });
    } else {
      // Insectoid hive-mind chittering swarm buzz underneath speech
      this.playInsectBuzz(44, 340, 410, Math.min(0.75, dur * 0.72), 0.034, 0);
      this.playInsectBuzz(58, 520, 450, Math.min(0.55, dur * 0.5), 0.024, 0.09);
    }
  }

  public announce(message: string, race: RaceId, major = false) {
    if (typeof window === 'undefined') return;
    if (
      !this.settings.voiceAnnouncer ||
      this.muted ||
      this.settings.sfxMuted ||
      this.settings.masterVolume <= 0 ||
      this.settings.sfxVolume <= 0
    ) {
      return;
    }
    const clean = this.prepareAnnouncementSpeech(message);
    if (!clean) return;

    const nowMs = performance.now();
    if (clean === this.lastSpokenText && nowMs - this.lastSpokenAt < 3400) {
      return;
    }
    if (!major && nowMs - this.lastSpokenAt < 850) {
      return;
    }
    this.lastSpokenText = clean;
    this.lastSpokenAt = nowMs;

    const approxSec = Math.max(0.65, Math.min(2.6, clean.length * 0.055));
    this.playVoiceTexture(race, approxSec);

    if (!('speechSynthesis' in window)) return;
    try {
      const synth = window.speechSynthesis;
      synth.cancel();

      const spokenText =
        race === 'reptiles'
          ? clean.replace(/s(?=[a-z])/gi, (m) => (m === 'S' ? 'Sh' : 'ss'))
          : clean;

      const utter = new SpeechSynthesisUtterance(spokenText);
      const voice = this.pickVoiceForRace(race);
      if (voice) utter.voice = voice;

      const volScale = Math.min(1, this.computeMasterLevel() * (this.settings.sfxVolume / 100));
      utter.volume = Math.max(0.18, Math.min(1, volScale));

      if (race === 'reptiles') {
        utter.pitch = 0.48;
        utter.rate = 0.84;
      } else if (race === 'mammals') {
        utter.pitch = 0.72;
        utter.rate = 0.96;
      } else {
        utter.pitch = 1.54;
        utter.rate = 1.15;
      }
      synth.speak(utter);
    } catch {
      // Ignore Web Speech errors in restricted browsers
    }
  }

  // ==================== UI, ALCHEMY & COMMAND SOUNDS ====================
  public select(race: RaceId) {
    if (!this.throttle('select', 70)) return;
    if (race === 'mammals') {
      this.playFormantCall({
        fStart: 195,
        fEnd: 245,
        duration: 0.085,
        gain: 0.06,
        formant1: 420,
        formant2: 920,
        formantQ: 2.5,
        wave: 'sawtooth',
        breathGain: 0.18,
      });
    } else if (race === 'reptiles') {
      // Gecko chirp acknowledgment
      this.playFormantCall({
        fStart: 780,
        fEnd: 1120,
        duration: 0.065,
        gain: 0.05,
        formant1: 1100,
        formant2: 2200,
        formantQ: 3.5,
        wave: 'triangle',
      });
    } else {
      // Crisp insect antenna click + tiny wing flick
      this.playNoise(0.035, 2900, 0.04, 0, 'bandpass', 2.4);
      this.playInsectBuzz(68, 320, 410, 0.055, 0.045);
    }
  }

  public order(kind: 'move' | 'attack' | 'harvest', race: RaceId) {
    if (!this.throttle('order', 80)) return;
    if (kind === 'attack') {
      if (race === 'mammals') {
        this.playFormantCall({
          fStart: 240,
          fEnd: 165,
          duration: 0.11,
          gain: 0.065,
          formant1: 460,
          formant2: 1150,
          wave: 'sawtooth',
          vibratoHz: 26,
          vibratoDepth: 12,
        });
      } else if (race === 'reptiles') {
        this.playNoise(0.11, 3600, 0.055, 0, 'highpass', 1.5, 'sfx', 2100);
        this.playTone(390, 210, 0.08, 'sawtooth', 0.035, 0, 'sfx', 1100);
      } else {
        this.playInsectBuzz(72, 420, 290, 0.095, 0.055);
      }
    } else if (kind === 'harvest') {
      this.playFormantCall({
        fStart: 560,
        fEnd: 780,
        duration: 0.07,
        gain: 0.045,
        formant1: 900,
        formant2: 1850,
        wave: 'triangle',
      });
    } else {
      if (race === 'mammals') {
        this.playFormantCall({
          fStart: 220,
          fEnd: 290,
          duration: 0.075,
          gain: 0.048,
          formant1: 440,
          formant2: 980,
          wave: 'triangle',
        });
      } else if (race === 'reptiles') {
        this.playTone(640, 860, 0.065, 'sine', 0.042);
        this.playNoise(0.04, 2400, 0.025, 0.02, 'bandpass', 2);
      } else {
        this.playInsectBuzz(62, 340, 460, 0.075, 0.045);
      }
    }
  }

  /**
   * Alchemy lab potion bubbling when starting an upgrade
   */
  public researchStart(_race?: RaceId) {
    if (!this.throttle('research_start', 120)) return;
    // Glass flask clink + warm liquid cauldron simmer
    this.playTone(1880, 1840, 0.065, 'sine', 0.045, 0, 'sfx', undefined, 0.003);
    this.playNoise(0.62, 540, 0.032, 0.02, 'bandpass', 2.4, 'sfx', 820);

    // Organic rising potion bubbles ("bloop, bloop-bloop, pop!")
    const bubbles = [
      { t: 0.02, f: 210, mult: 2.7, dur: 0.055, g: 0.075 },
      { t: 0.09, f: 340, mult: 2.5, dur: 0.046, g: 0.065 },
      { t: 0.14, f: 250, mult: 2.9, dur: 0.06, g: 0.08 },
      { t: 0.22, f: 430, mult: 2.4, dur: 0.042, g: 0.06 },
      { t: 0.28, f: 290, mult: 2.8, dur: 0.054, g: 0.075 },
      { t: 0.35, f: 520, mult: 2.3, dur: 0.038, g: 0.055 },
      { t: 0.41, f: 240, mult: 3.1, dur: 0.064, g: 0.082 },
      { t: 0.49, f: 390, mult: 2.6, dur: 0.046, g: 0.065 },
      { t: 0.56, f: 470, mult: 2.4, dur: 0.044, g: 0.06 },
      { t: 0.63, f: 320, mult: 2.9, dur: 0.058, g: 0.07 },
    ];
    for (const b of bubbles) {
      const jitter = (Math.random() - 0.5) * 35;
      const startF = Math.max(140, b.f + jitter);
      this.playTone(startF, startF * b.mult, b.dur, 'sine', b.g, b.t, 'sfx', undefined, 0.006);
    }
  }

  /**
   * Alchemy completion: effervescent flask bubbles + crisp crystalline discovery chime
   */
  public researchComplete(_race?: RaceId) {
    if (!this.throttle('research_done', 180)) return;
    const fizz = [
      { t: 0.0, f: 280, mult: 2.8, dur: 0.05, g: 0.065 },
      { t: 0.055, f: 410, mult: 2.6, dur: 0.044, g: 0.06 },
      { t: 0.11, f: 330, mult: 3.0, dur: 0.052, g: 0.07 },
      { t: 0.17, f: 510, mult: 2.5, dur: 0.04, g: 0.055 },
    ];
    for (const b of fizz) {
      this.playTone(b.f, b.f * b.mult, b.dur, 'sine', b.g, b.t, 'sfx', undefined, 0.005);
    }
    this.playNoise(0.24, 1400, 0.025, 0.02, 'bandpass', 1.8, 'sfx', 2400);
    // Warm elixir chord chime
    this.playTone(587.33, 587.33, 0.14, 'triangle', 0.065, 0.14, 'sfx');
    this.playTone(880.0, 880.0, 0.22, 'sine', 0.07, 0.22, 'sfx');
    this.playTone(1174.66, 1174.66, 0.28, 'sine', 0.05, 0.28, 'sfx');
  }

  // ==================== BUILDING / FALLBACK ATTACKS ====================
  public attack(style: string, defId?: string) {
    if (defId && this.throttle(`atk_b_${defId}`, 65)) {
      switch (defId) {
        case 'm_trebuchet':
          // Wooden counterweight creak + sling snap + heavy boulder whoosh
          this.playTone(135, 195, 0.13, 'sawtooth', 0.055, 0, 'sfx', 560);
          this.playNoise(0.26, 420, 0.11, 0.04, 'lowpass', 1, 'sfx', 220);
          this.playTone(92, 34, 0.25, 'triangle', 0.095, 0.04);
          return;
        case 'm_turret':
          // Log Roller wooden thump-roll
          this.playNoise(0.18, 420, 0.095);
          this.playTone(115, 58, 0.18, 'triangle', 0.08);
          return;
        case 'i_turret':
          // Venus Fly Trap wet snap-chomp
          this.playNoise(0.08, 1700, 0.075, 0, 'bandpass', 1.8);
          this.playTone(260, 84, 0.11, 'sawtooth', 0.065, 0, 'sfx', 900);
          return;
        case 'i_flickweed':
          // Crisp botanical seed pop
          this.playTone(240, 680, 0.045, 'sine', 0.055);
          this.playNoise(0.04, 2400, 0.04, 0.01, 'bandpass', 2);
          return;
        case 'r_turret':
          // Egg Launcher hollow mortar pop + hiss
          this.playTone(340, 155, 0.12, 'sine', 0.068);
          this.playNoise(0.08, 1300, 0.045, 0.02);
          return;
        case 'i_bee_tower':
          this.playInsectBuzz(64, 480, 290, 0.1, 0.055);
          return;
      }
    }

    if (!this.throttle(`atk_${style}`, 55)) return;
    switch (style) {
      case 'spine':
      case 'quill':
      case 'web':
        this.playNoise(0.06, 2000, 0.045);
        this.playTone(360, 150, 0.06, 'triangle', 0.035);
        break;
      case 'seed':
        this.playNoise(0.05, 2400, 0.045);
        this.playTone(260, 560, 0.055, 'triangle', 0.04);
        break;
      case 'boulder':
        this.playNoise(0.22, 340, 0.1);
        this.playTone(95, 36, 0.22, 'triangle', 0.085);
        break;
      case 'stone':
      case 'dung':
        this.playNoise(0.16, 520, 0.09);
        this.playTone(125, 42, 0.15, 'triangle', 0.07);
        break;
      case 'fire':
        this.playNoise(0.18, 950, 0.08);
        this.playTone(240, 90, 0.16, 'sawtooth', 0.05);
        break;
      case 'venom':
      case 'orb':
        this.playTone(510, 250, 0.1, 'sine', 0.045);
        this.playNoise(0.07, 1500, 0.035);
        break;
      case 'stink':
        this.playNoise(0.2, 2200, 0.065, 0, 'bandpass', 1.4, 'sfx', 900);
        break;
      case 'acid':
        this.playNoise(0.09, 2400, 0.05, 0, 'bandpass', 2.2, 'sfx', 950);
        break;
      case 'heal':
        this.playTone(620, 880, 0.12, 'sine', 0.038);
        break;
      default:
        this.playNoise(0.06, 1200, 0.05);
        this.playTone(165, 80, 0.06, 'triangle', 0.045);
        break;
    }
  }

  // ==================== FULL REALISTIC ANIMAL ATTACK SOUNDS ====================
  public unitAttack(defId: string, style?: string) {
    if (!this.throttle(`u_atk_${defId}`, 65)) return;

    switch (defId) {
      // --- INSECTS ---
      case 'i_worker':
        // Ant mandible snip + chitin click
        this.playNoise(0.03, 3400, 0.048, 0, 'bandpass', 2.6);
        this.playTone(520, 210, 0.035, 'triangle', 0.035);
        break;
      case 'i_swarmer':
        // Beetle/termite biting snap + quick leg skitter
        this.playNoise(0.035, 3000, 0.055, 0, 'bandpass', 2.2);
        this.playTone(430, 170, 0.045, 'sawtooth', 0.04, 0, 'sfx', 1500);
        break;
      case 'i_termite':
        // Wet sticky resin squirt + bubbling pop
        this.playNoise(0.075, 2200, 0.045, 0, 'bandpass', 2.4, 'sfx', 880);
        this.playTone(640, 230, 0.065, 'sine', 0.052);
        this.playTone(260, 520, 0.045, 'sine', 0.04, 0.035);
        break;
      case 'i_wasp':
        // Aggressive real wasp dive-buzz + sharp stinger jab
        this.playInsectBuzz(82, 340, 490, 0.12, 0.07);
        this.playNoise(0.04, 3400, 0.045, 0.05, 'highpass', 1.4);
        break;
      case 'i_dragonfly':
        // Fluttering dragonfly wing-whirr + crisp spit dart
        this.playInsectBuzz(68, 290, 250, 0.09, 0.055);
        this.playNoise(0.045, 2900, 0.038, 0.02, 'bandpass', 2);
        break;
      case 'i_caterpillar':
        // Soft leaf/mandible nibble
        this.playNoise(0.045, 1900, 0.04, 0, 'bandpass', 2);
        this.playTone(280, 210, 0.045, 'sine', 0.035);
        break;
      case 'i_butterfly':
        // Gentle wing-flutter puff + soft healing shimmer
        this.playNoise(0.09, 1400, 0.032, 0, 'bandpass', 1.6);
        this.playTone(740, 980, 0.11, 'sine', 0.038, 0.02);
        break;
      case 'i_mantis':
        // Razor scythe slash + dry insect stridulation rasp
        this.playNoise(0.11, 2900, 0.068, 0, 'bandpass', 1.9, 'sfx', 1500);
        this.playInsectBuzz(48, 520, 190, 0.095, 0.05);
        break;
      case 'i_beetle':
        // Heavy horned beetle rumble + dung projectile launch splat
        this.playNoise(0.15, 540, 0.09, 0, 'lowpass', 1, 'sfx', 240);
        this.playTone(135, 52, 0.14, 'triangle', 0.075);
        this.playNoise(0.05, 1700, 0.045, 0.04, 'bandpass', 2.2);
        break;
      case 'i_tarantula':
        if (style === 'web') {
          // Silk spinneret spray hiss + snap
          this.playNoise(0.14, 3200, 0.065, 0, 'bandpass', 2.2, 'sfx', 1300);
          this.playTone(460, 220, 0.09, 'triangle', 0.045);
        } else {
          // Hairy leg skitter + fang bite crunch
          this.playNoise(0.055, 2400, 0.055, 0, 'bandpass', 2);
          this.playFormantCall({
            fStart: 320,
            fEnd: 145,
            duration: 0.075,
            gain: 0.055,
            formant1: 580,
            formant2: 1450,
            amHz: 44,
            amDepth: 0.4,
          });
        }
        break;
      case 'i_scorpion':
        if (style === 'tail') {
          // Tail whip crack + venomous spit hiss
          this.playNoise(0.1, 3400, 0.065, 0, 'bandpass', 2.4, 'sfx', 1400);
          this.playTone(580, 165, 0.11, 'sawtooth', 0.05, 0, 'sfx', 1400);
        } else {
          // Hard chitin claw snap
          this.playNoise(0.04, 2100, 0.065, 0, 'bandpass', 2.6);
          this.playTone(230, 88, 0.075, 'triangle', 0.06);
        }
        break;
      case 'i_queen':
        // Deep heavy bee-queen wingbeat buzz + royal sting
        this.playInsectBuzz(52, 230, 175, 0.16, 0.08);
        this.playTone(540, 310, 0.09, 'triangle', 0.042, 0.03);
        break;

      // --- REPTILES ---
      case 'r_worker':
        // Little lizard snap + quick gecko chirp
        this.playFormantCall({
          fStart: 780,
          fEnd: 540,
          duration: 0.055,
          gain: 0.048,
          formant1: 980,
          formant2: 1950,
          wave: 'triangle',
        });
        break;
      case 'r_croc':
        // Heavy wet jaw slam + deep throat growl
        this.playNoise(0.055, 1450, 0.085, 0, 'bandpass', 1.7);
        this.playFormantCall({
          fStart: 120,
          fEnd: 62,
          duration: 0.13,
          gain: 0.08,
          formant1: 185,
          formant2: 520,
          vibratoHz: 26,
          vibratoDepth: 11,
        });
        break;
      case 'r_cobra':
        // Authentic sharp venomous snake hiss + spit snap
        this.playNoise(0.14, 4200, 0.07, 0, 'highpass', 1.6, 'sfx', 2300);
        this.playTone(680, 310, 0.06, 'sine', 0.035);
        break;
      case 'r_draco':
        // Gliding lizard screech-chirp + leathery wing flick
        this.playFormantCall({
          fStart: 690,
          fMid: 960,
          fEnd: 520,
          duration: 0.09,
          gain: 0.055,
          formant1: 880,
          formant2: 1900,
          wave: 'sawtooth',
          breathGain: 0.25,
        });
        break;
      case 'r_chameleon':
        // Elastic wet tongue whip + pop
        this.playTone(230, 820, 0.045, 'sine', 0.055);
        this.playTone(790, 210, 0.06, 'triangle', 0.05, 0.038);
        this.playNoise(0.03, 2500, 0.038, 0.04, 'bandpass', 2.4);
        break;
      case 'r_tortoise':
        // Hollow bony shell slam + tortoise exhale grunt
        this.playFormantCall({
          fStart: 190,
          fEnd: 95,
          duration: 0.11,
          gain: 0.075,
          formant1: 260,
          formant2: 560,
          formantQ: 4.2,
          wave: 'triangle',
          breathGain: 0.35,
          breathFreq: 950,
        });
        break;
      case 'r_devil':
        // Spiky desert lizard hiss-rasp
        this.playNoise(0.09, 2700, 0.055, 0, 'bandpass', 1.9);
        this.playFormantCall({
          fStart: 360,
          fEnd: 210,
          duration: 0.085,
          gain: 0.05,
          formant1: 640,
          formant2: 1450,
          vibratoHz: 32,
          vibratoDepth: 16,
        });
        break;
      case 'r_komodo':
        // Menacing heavy lizard hiss + venomous bite crunch
        this.playNoise(0.14, 2400, 0.068, 0, 'bandpass', 1.6, 'sfx', 1100);
        this.playFormantCall({
          fStart: 155,
          fEnd: 78,
          duration: 0.14,
          gain: 0.075,
          formant1: 280,
          formant2: 720,
          vibratoHz: 28,
          vibratoDepth: 14,
          breathGain: 0.3,
        });
        break;
      case 'r_anaconda':
        // Deep constrictor exhale hiss + heavy coil lunge
        this.playNoise(0.18, 2800, 0.065, 0, 'bandpass', 1.5, 'sfx', 1200);
        this.playTone(135, 62, 0.15, 'triangle', 0.068);
        break;
      case 'r_trex':
        if (style === 'tail') {
          // Earth-shaking tail sweep roar & shockwave
          this.playNoise(0.28, 620, 0.125, 0, 'lowpass', 1, 'sfx', 190);
          this.playFormantCall({
            fStart: 125,
            fMid: 96,
            fEnd: 46,
            duration: 0.28,
            gain: 0.11,
            formant1: 210,
            formant2: 590,
            vibratoHz: 30,
            vibratoDepth: 12,
            breathGain: 0.45,
          });
        } else {
          // Bone-crushing T-Rex jaw chomp + guttural snarl
          this.playNoise(0.11, 1100, 0.105, 0, 'bandpass', 1.4);
          this.playFormantCall({
            fStart: 155,
            fEnd: 58,
            duration: 0.22,
            gain: 0.095,
            formant1: 260,
            formant2: 720,
            vibratoHz: 34,
            vibratoDepth: 16,
            breathGain: 0.35,
          });
        }
        break;

      // --- MAMMALS ---
      case 'm_worker':
        // Quick mouse squeak-nip
        this.playFormantCall({
          fStart: 1850,
          fMid: 2350,
          fEnd: 1550,
          duration: 0.055,
          gain: 0.042,
          formant1: 1950,
          formant2: 3200,
          formantQ: 3.4,
          wave: 'sine',
        });
        break;
      case 'm_beaver':
        // Sharp wooden incisor gnaw + wet tail-whack
        this.playNoise(0.045, 1900, 0.05, 0, 'bandpass', 2.4);
        this.playTone(290, 145, 0.055, 'triangle', 0.05);
        break;
      case 'm_wolf':
        // Realistic wolf snap-bark & throat snarl
        this.playNoise(0.06, 1750, 0.06, 0, 'bandpass', 1.7);
        this.playFormantCall({
          fStart: 280,
          fMid: 390,
          fEnd: 135,
          duration: 0.12,
          gain: 0.072,
          formant1: 420,
          formant2: 1120,
          vibratoHz: 34,
          vibratoDepth: 16,
          breathGain: 0.32,
          breathFreq: 1300,
        });
        break;
      case 'm_monkey':
        // Primate whoop + sling-throw whoosh
        this.playFormantCall({
          fStart: 420,
          fMid: 680,
          fEnd: 460,
          duration: 0.09,
          gain: 0.058,
          formant1: 720,
          formant2: 1550,
          vibratoHz: 18,
          vibratoDepth: 28,
        });
        this.playNoise(0.08, 1200, 0.048, 0.02, 'bandpass', 1.4);
        break;
      case 'm_mole':
        // Scratchy dirt-claw dig + earthy mole snuff
        this.playNoise(0.085, 1050, 0.062, 0, 'bandpass', 1.5);
        this.playFormantCall({
          fStart: 250,
          fEnd: 130,
          duration: 0.075,
          gain: 0.052,
          formant1: 420,
          formant2: 960,
          breathGain: 0.28,
        });
        break;
      case 'm_skunk':
        if (style === 'stink') {
          // Pressurized skunk mist spray hiss
          this.playNoise(0.28, 3200, 0.082, 0, 'bandpass', 1.4, 'sfx', 980);
          this.playFormantCall({
            fStart: 420,
            fEnd: 240,
            duration: 0.12,
            gain: 0.045,
            formant1: 680,
            formant2: 1600,
          });
        } else {
          this.playFormantCall({
            fStart: 480,
            fEnd: 290,
            duration: 0.07,
            gain: 0.045,
            formant1: 760,
            formant2: 1650,
          });
        }
        break;
      case 'm_porcupine':
        // Dry quill-snap flick + tiny nasal grunt
        this.playNoise(0.035, 3100, 0.055, 0, 'bandpass', 2.8);
        this.playNoise(0.03, 2500, 0.042, 0.025, 'bandpass', 2.6);
        this.playTone(340, 170, 0.055, 'triangle', 0.04);
        break;
      case 'm_rhino':
        if (style === 'charge') {
          // Heavy rhinosnort + thunderous hoof charge impact
          this.playNoise(0.24, 580, 0.115, 0, 'lowpass', 1, 'sfx', 240);
          this.playFormantCall({
            fStart: 130,
            fEnd: 54,
            duration: 0.24,
            gain: 0.1,
            formant1: 210,
            formant2: 640,
            vibratoHz: 24,
            vibratoDepth: 11,
            breathGain: 0.55,
            breathFreq: 680,
          });
        } else {
          // Heavy nasal rhino huff + horn bash
          this.playNoise(0.11, 740, 0.075);
          this.playFormantCall({
            fStart: 145,
            fEnd: 72,
            duration: 0.13,
            gain: 0.075,
            formant1: 240,
            formant2: 680,
            breathGain: 0.45,
            breathFreq: 750,
          });
        }
        break;
      case 'm_bat':
        // Authentic double ultrasonic echolocation chirps + leathery wing puff
        this.playFormantCall({
          fStart: 2450,
          fEnd: 1450,
          duration: 0.032,
          gain: 0.046,
          formant1: 1900,
          formant2: 3400,
          wave: 'sine',
        });
        this.playFormantCall({
          fStart: 2650,
          fEnd: 1620,
          duration: 0.032,
          gain: 0.042,
          formant1: 2100,
          formant2: 3600,
          wave: 'sine',
          delay: 0.04,
        });
        this.playNoise(0.055, 950, 0.025, 0.01);
        break;
      case 'm_elephant':
        // Massive earth stomp + short tusk-trumpet punch
        this.playTone(95, 34, 0.17, 'triangle', 0.09);
        this.playNoise(0.15, 420, 0.085);
        this.playFormantCall({
          fStart: 250,
          fMid: 340,
          fEnd: 210,
          duration: 0.16,
          gain: 0.068,
          formant1: 540,
          formant2: 1280,
          vibratoHz: 18,
          vibratoDepth: 9,
          breathGain: 0.22,
        });
        break;
      case 'm_mammoth':
        if (style === 'roar') {
          // Colossal woolly mammoth war-trumpet
          this.playFormantCall({
            fStart: 145,
            fMid: 265,
            fEnd: 155,
            duration: 0.48,
            gain: 0.115,
            formant1: 420,
            formant2: 1050,
            formantQ: 2.6,
            vibratoHz: 15,
            vibratoDepth: 11,
            breathGain: 0.35,
            breathFreq: 750,
            attack: 0.045,
          });
          this.playTone(82, 42, 0.38, 'triangle', 0.09, 0.02);
        } else {
          // Earth-shattering stomp + tusk slam
          this.playNoise(0.22, 360, 0.115);
          this.playTone(88, 30, 0.22, 'triangle', 0.1);
        }
        break;
      default:
        this.attack(style ?? 'melee');
        break;
    }
  }

  // ==================== FULL REALISTIC ANIMAL PRODUCTION SOUNDS ====================
  public unitProduce(defId: string, race?: RaceId) {
    if (!this.throttle(`u_prod_${defId}`, 120)) return;

    switch (defId) {
      // --- INSECTS ---
      case 'i_worker':
      case 'i_swarmer':
      case 'i_termite':
        // Crisp cocoon hatch pop + rapid tiny mandible clicks
        this.playTone(280, 520, 0.045, 'sine', 0.045);
        this.playNoise(0.03, 3100, 0.04, 0.04, 'bandpass', 2.4);
        this.playNoise(0.03, 3300, 0.035, 0.08, 'bandpass', 2.5);
        break;
      case 'i_wasp':
        // Unmistakable wasp swarm takeoff rev
        this.playInsectBuzz(84, 240, 440, 0.2, 0.072);
        break;
      case 'i_dragonfly':
        // Double-wing dragonfly hover buzz
        this.playInsectBuzz(68, 220, 350, 0.19, 0.065);
        break;
      case 'i_caterpillar':
        // Soft damp caterpillar munch & squish
        this.playTone(210, 340, 0.09, 'sine', 0.05);
        this.playNoise(0.06, 1500, 0.032, 0.05, 'bandpass', 2);
        break;
      case 'i_butterfly':
        // Airy butterfly wing flaps + bright metamorphosis shimmer
        this.playNoise(0.11, 1350, 0.038, 0, 'bandpass', 1.6);
        this.playTone(587.33, 659.25, 0.13, 'sine', 0.055, 0.02);
        this.playTone(880, 1046.5, 0.2, 'sine', 0.05, 0.1);
        break;
      case 'i_mantis':
        // Double scythe-blade sharpening click + insect buzz
        this.playNoise(0.055, 2900, 0.055, 0, 'bandpass', 2.2);
        this.playNoise(0.055, 3200, 0.05, 0.06, 'bandpass', 2.3);
        this.playInsectBuzz(46, 360, 250, 0.12, 0.048, 0.04);
        break;
      case 'i_beetle':
        // Heavy armored shell clack + low beetle rumble
        this.playTone(150, 220, 0.11, 'triangle', 0.065);
        this.playInsectBuzz(42, 165, 195, 0.14, 0.055, 0.05);
        break;
      case 'i_tarantula':
        // Multi-leg arachnid skitter burst + dry hiss
        for (let k = 0; k < 4; k++) {
          this.playNoise(0.028, 2200 + k * 250, 0.042, k * 0.032, 'bandpass', 2.4);
        }
        this.playFormantCall({
          fStart: 320,
          fEnd: 210,
          duration: 0.1,
          gain: 0.045,
          formant1: 580,
          formant2: 1400,
          delay: 0.07,
        });
        break;
      case 'i_scorpion':
        // Double pincer snap + dry desert tail rattle
        this.playNoise(0.04, 2100, 0.06, 0, 'bandpass', 2.4);
        this.playNoise(0.11, 3500, 0.048, 0.06, 'bandpass', 3.2);
        this.playTone(210, 145, 0.09, 'triangle', 0.05, 0.02);
        break;
      case 'i_queen':
        // Deep majestic hive-queen drone buzz
        this.playInsectBuzz(48, 185, 275, 0.34, 0.09);
        this.playTone(370, 440, 0.22, 'triangle', 0.045, 0.08);
        break;

      // --- REPTILES ---
      case 'r_worker':
        // Two-note real gecko chirp ("gek-ko!")
        this.playFormantCall({
          fStart: 780,
          fEnd: 1140,
          duration: 0.055,
          gain: 0.052,
          formant1: 1050,
          formant2: 2150,
          wave: 'triangle',
        });
        this.playFormantCall({
          fStart: 920,
          fEnd: 620,
          duration: 0.07,
          gain: 0.052,
          formant1: 980,
          formant2: 1950,
          wave: 'triangle',
          delay: 0.075,
        });
        break;
      case 'r_croc':
        // Deep water-rippling alligator bellow + jaw click
        this.playFormantCall({
          fStart: 95,
          fMid: 130,
          fEnd: 78,
          duration: 0.24,
          gain: 0.085,
          formant1: 165,
          formant2: 460,
          vibratoHz: 24,
          vibratoDepth: 10,
          breathGain: 0.25,
        });
        this.playNoise(0.04, 1500, 0.055, 0.16, 'bandpass', 2);
        break;
      case 'r_cobra':
        // Long unmistakable sibilant cobra hiss
        this.playNoise(0.24, 4600, 0.072, 0, 'highpass', 1.6, 'sfx', 2400);
        this.playFormantCall({
          fStart: 540,
          fEnd: 410,
          duration: 0.12,
          gain: 0.032,
          formant1: 1100,
          formant2: 2600,
          amHz: 26,
          amDepth: 0.4,
          delay: 0.02,
        });
        break;
      case 'r_draco':
        // Agile gliding lizard chirp + wing-membrane snap
        this.playFormantCall({
          fStart: 620,
          fMid: 980,
          fEnd: 640,
          duration: 0.11,
          gain: 0.055,
          formant1: 950,
          formant2: 2050,
          wave: 'triangle',
        });
        this.playNoise(0.07, 1700, 0.038, 0.04, 'bandpass', 1.6);
        break;
      case 'r_chameleon':
        // Subtle stealth shimmer + elastic tongue flick
        this.playTone(320, 740, 0.06, 'sine', 0.045);
        this.playTone(680, 380, 0.075, 'sine', 0.04, 0.06);
        this.playNoise(0.035, 2200, 0.03, 0.05, 'bandpass', 2.2);
        break;
      case 'r_tortoise':
        // Hollow double shell knock + slow tortoise breath
        this.playFormantCall({
          fStart: 220,
          fEnd: 175,
          duration: 0.09,
          gain: 0.07,
          formant1: 280,
          formant2: 640,
          formantQ: 5.0,
          wave: 'triangle',
        });
        this.playFormantCall({
          fStart: 185,
          fEnd: 145,
          duration: 0.11,
          gain: 0.075,
          formant1: 240,
          formant2: 560,
          formantQ: 5.0,
          wave: 'triangle',
          delay: 0.095,
        });
        break;
      case 'r_devil':
        // Thorny lizard hiss-chirp rasp
        this.playFormantCall({
          fStart: 320,
          fEnd: 460,
          duration: 0.12,
          gain: 0.055,
          formant1: 680,
          formant2: 1550,
          vibratoHz: 32,
          vibratoDepth: 15,
          breathGain: 0.35,
        });
        break;
      case 'r_komodo':
        // Heavy forked-tongue komodo snarl-hiss
        this.playNoise(0.18, 2800, 0.065, 0, 'bandpass', 1.5, 'sfx', 1100);
        this.playFormantCall({
          fStart: 145,
          fEnd: 195,
          duration: 0.18,
          gain: 0.07,
          formant1: 260,
          formant2: 690,
          vibratoHz: 26,
          vibratoDepth: 13,
          delay: 0.03,
        });
        break;
      case 'r_anaconda':
        // Deep constrictor slither hiss + low exhale
        this.playNoise(0.26, 2600, 0.065, 0, 'bandpass', 1.4, 'sfx', 1100);
        this.playTone(150, 95, 0.18, 'triangle', 0.05, 0.04);
        break;
      case 'r_trex':
        // Cinematic booming T-Rex multi-formant roar
        this.playTone(72, 46, 0.48, 'triangle', 0.095, 0.02);
        this.playFormantCall({
          fStart: 115,
          fMid: 185,
          fEnd: 74,
          duration: 0.52,
          gain: 0.115,
          formant1: 240,
          formant2: 680,
          formantQ: 2.6,
          vibratoHz: 29,
          vibratoDepth: 15,
          breathGain: 0.45,
          breathFreq: 680,
          attack: 0.05,
        });
        break;

      // --- MAMMALS ---
      case 'm_worker':
        // Real double mouse squeak ("squeak-squeak!")
        this.playFormantCall({
          fStart: 1750,
          fMid: 2450,
          fEnd: 1650,
          duration: 0.055,
          gain: 0.045,
          formant1: 1900,
          formant2: 3300,
          formantQ: 3.5,
          wave: 'sine',
        });
        this.playFormantCall({
          fStart: 1900,
          fMid: 2650,
          fEnd: 1850,
          duration: 0.05,
          gain: 0.042,
          formant1: 2050,
          formant2: 3450,
          formantQ: 3.5,
          wave: 'sine',
          delay: 0.075,
        });
        break;
      case 'm_beaver':
        // Woody teeth gnaw + crisp wet tail slap
        this.playNoise(0.04, 1700, 0.05, 0, 'bandpass', 2.4);
        this.playNoise(0.08, 950, 0.075, 0.065, 'lowpass', 1.2);
        this.playTone(230, 92, 0.08, 'triangle', 0.065, 0.065);
        break;
      case 'm_wolf':
        // Realistic wolf call: rising howl/bark contour through canine formants
        this.playFormantCall({
          fStart: 250,
          fMid: 430,
          fEnd: 310,
          duration: 0.28,
          gain: 0.08,
          formant1: 420,
          formant2: 1080,
          formantQ: 3.0,
          vibratoHz: 5.5,
          vibratoDepth: 9,
          breathGain: 0.18,
          breathFreq: 1200,
          attack: 0.035,
        });
        break;
      case 'm_monkey':
        // Genuine primate excited chatter ("ooh-ooh-aah!")
        this.playFormantCall({
          fStart: 380,
          fEnd: 620,
          duration: 0.075,
          gain: 0.058,
          formant1: 720,
          formant2: 1450,
          vibratoHz: 18,
          vibratoDepth: 22,
        });
        this.playFormantCall({
          fStart: 440,
          fEnd: 740,
          duration: 0.08,
          gain: 0.06,
          formant1: 780,
          formant2: 1620,
          vibratoHz: 18,
          vibratoDepth: 24,
          delay: 0.09,
        });
        this.playFormantCall({
          fStart: 690,
          fEnd: 460,
          duration: 0.1,
          gain: 0.062,
          formant1: 860,
          formant2: 1780,
          vibratoHz: 16,
          vibratoDepth: 20,
          delay: 0.185,
        });
        break;
      case 'm_mole':
        // Dirt burst out of burrow + cute snuffly mole squeak
        this.playNoise(0.11, 880, 0.065, 0, 'bandpass', 1.4);
        this.playFormantCall({
          fStart: 540,
          fEnd: 780,
          duration: 0.075,
          gain: 0.048,
          formant1: 860,
          formant2: 1950,
          wave: 'triangle',
          delay: 0.04,
        });
        break;
      case 'm_skunk':
        // Short skunk hiss-puff + quick squeak
        this.playFormantCall({
          fStart: 540,
          fEnd: 720,
          duration: 0.08,
          gain: 0.048,
          formant1: 880,
          formant2: 1850,
        });
        this.playNoise(0.08, 2200, 0.042, 0.04, 'bandpass', 1.8);
        break;
      case 'm_porcupine':
        // Dry cascading quill shake + low porcupine grunt
        for (let q = 0; q < 5; q++) {
          this.playNoise(0.025, 2500 + q * 220, 0.042, q * 0.024, 'bandpass', 3.0);
        }
        this.playFormantCall({
          fStart: 240,
          fEnd: 175,
          duration: 0.11,
          gain: 0.052,
          formant1: 380,
          formant2: 880,
          delay: 0.04,
        });
        break;
      case 'm_rhino':
        // Powerful nasal rhino snort + heavy earth stomp
        this.playNoise(0.15, 620, 0.082, 0, 'bandpass', 1.3);
        this.playFormantCall({
          fStart: 135,
          fEnd: 78,
          duration: 0.18,
          gain: 0.08,
          formant1: 210,
          formant2: 590,
          vibratoHz: 26,
          vibratoDepth: 11,
          breathGain: 0.42,
        });
        break;
      case 'm_bat':
        // Triple ultrasonic bat echolocation squeaks + leathery flap
        for (let b = 0; b < 3; b++) {
          this.playFormantCall({
            fStart: 2300 + b * 240,
            fEnd: 1450 + b * 120,
            duration: 0.032,
            gain: 0.045,
            formant1: 1850,
            formant2: 3300,
            wave: 'sine',
            delay: b * 0.055,
          });
        }
        this.playNoise(0.08, 920, 0.03, 0.02);
        break;
      case 'm_elephant':
        // Bold unmistakable brassy elephant trumpet!
        this.playFormantCall({
          fStart: 225,
          fMid: 415,
          fEnd: 265,
          duration: 0.36,
          gain: 0.105,
          formant1: 560,
          formant2: 1380,
          formantQ: 2.8,
          vibratoHz: 18,
          vibratoDepth: 12,
          breathGain: 0.28,
          breathFreq: 1100,
          attack: 0.032,
        });
        this.playTone(115, 65, 0.22, 'triangle', 0.06, 0.02);
        break;
      case 'm_mammoth':
        // Colossal dual-octave woolly mammoth war-trumpet
        this.playFormantCall({
          fStart: 155,
          fMid: 290,
          fEnd: 165,
          duration: 0.48,
          gain: 0.115,
          formant1: 420,
          formant2: 1080,
          formantQ: 2.6,
          vibratoHz: 15,
          vibratoDepth: 11,
          breathGain: 0.36,
          breathFreq: 800,
          attack: 0.045,
        });
        this.playTone(84, 42, 0.36, 'triangle', 0.095, 0.02);
        break;
      default:
        this.buildComplete(race ?? 'mammals');
        break;
    }
  }

  // ==================== REALISTIC DEATH & WASP LITTLE-EXPLOSION SOUNDS ====================
  public unitDeath(defId: string, race?: RaceId) {
    if (!this.throttle(`u_die_${defId}`, 75)) return;

    switch (defId) {
      // --- WASP: Dedicated "little explosion" ---
      case 'i_wasp':
        // Brief cut-off buzz -> punchy miniature pop-boom + brisk ember crackle
        this.playInsectBuzz(80, 440, 180, 0.045, 0.045);
        this.playTone(175, 40, 0.15, 'triangle', 0.09, 0.015);
        this.playTone(120, 34, 0.13, 'sine', 0.08, 0.015);
        this.playNoise(0.14, 2400, 0.085, 0.015, 'bandpass', 1.3, 'sfx', 540);
        this.playNoise(0.055, 3600, 0.048, 0.045, 'highpass', 1.2);
        break;

      // --- OTHER INSECTS ---
      case 'i_worker':
      case 'i_swarmer':
      case 'i_termite':
      case 'i_caterpillar':
        // Crisp chitin crunch + brief bug buzz drop
        this.playNoise(0.075, 1950, 0.055, 0, 'bandpass', 1.8);
        this.playInsectBuzz(62, 360, 115, 0.09, 0.048);
        break;
      case 'i_dragonfly':
      case 'i_butterfly':
        // Wing-flutter drop + gentle pop
        this.playNoise(0.11, 2100, 0.045, 0, 'bandpass', 1.8);
        this.playInsectBuzz(56, defId === 'i_butterfly' ? 490 : 380, 130, 0.12, 0.045);
        break;
      case 'i_mantis':
      case 'i_beetle':
      case 'i_tarantula':
      case 'i_scorpion':
        // Heavy armored exoskeleton crunch + low buzz fade
        this.playNoise(0.16, 1150, 0.075, 0, 'bandpass', 1.6);
        this.playFormantCall({
          fStart: 250,
          fEnd: 74,
          duration: 0.15,
          gain: 0.068,
          formant1: 380,
          formant2: 960,
          amHz: 42,
          amDepth: 0.42,
        });
        break;
      case 'i_queen':
        // Royal hive wail + heavy chitin collapse
        this.playNoise(0.24, 820, 0.09);
        this.playInsectBuzz(44, 340, 82, 0.34, 0.095);
        this.playTone(125, 42, 0.24, 'triangle', 0.08, 0.05);
        break;

      // --- REPTILES ---
      case 'r_worker':
      case 'r_draco':
      case 'r_cobra':
      case 'r_chameleon':
        // Descending scaly hiss + tiny lizard squeak drop
        this.playNoise(0.14, 2900, 0.055, 0, 'bandpass', 1.5, 'sfx', 1100);
        this.playFormantCall({
          fStart: 440,
          fEnd: 165,
          duration: 0.11,
          gain: 0.048,
          formant1: 680,
          formant2: 1550,
        });
        break;
      case 'r_croc':
      case 'r_devil':
      case 'r_komodo':
      case 'r_anaconda':
        // Heavy reptile groan-hiss + scaly thud
        this.playNoise(0.18, 1200, 0.075, 0, 'bandpass', 1.4, 'sfx', 540);
        this.playFormantCall({
          fStart: 185,
          fEnd: 64,
          duration: 0.2,
          gain: 0.078,
          formant1: 240,
          formant2: 680,
          vibratoHz: 24,
          vibratoDepth: 11,
        });
        break;
      case 'r_tortoise':
        // Hollow shell clunk + long exhale hiss
        this.playFormantCall({
          fStart: 190,
          fEnd: 78,
          duration: 0.18,
          gain: 0.078,
          formant1: 250,
          formant2: 560,
          formantQ: 4.8,
          wave: 'triangle',
        });
        this.playNoise(0.16, 1100, 0.055, 0.03, 'bandpass', 1.5);
        break;
      case 'r_trex':
        // Massive descending T-Rex roar & earth collapse
        this.playFormantCall({
          fStart: 185,
          fEnd: 52,
          duration: 0.44,
          gain: 0.11,
          formant1: 240,
          formant2: 640,
          vibratoHz: 28,
          vibratoDepth: 14,
          breathGain: 0.4,
        });
        this.playNoise(0.32, 420, 0.105, 0.08);
        break;

      // --- MAMMALS ---
      case 'm_worker':
        // Short descending mouse squeak
        this.playFormantCall({
          fStart: 2100,
          fEnd: 820,
          duration: 0.085,
          gain: 0.048,
          formant1: 1800,
          formant2: 2950,
          wave: 'sine',
        });
        break;
      case 'm_beaver':
      case 'm_skunk':
      case 'm_mole':
        // Small furry critter squeak-grunt drop + light thud
        this.playFormantCall({
          fStart: 560,
          fEnd: 185,
          duration: 0.11,
          gain: 0.052,
          formant1: 720,
          formant2: 1550,
        });
        this.playNoise(0.08, 920, 0.04, 0.02);
        break;
      case 'm_bat':
        // High ultrasonic bat screech drop
        this.playFormantCall({
          fStart: 2400,
          fEnd: 680,
          duration: 0.11,
          gain: 0.048,
          formant1: 1650,
          formant2: 2900,
          wave: 'sine',
        });
        this.playNoise(0.07, 1900, 0.028, 0.02);
        break;
      case 'm_wolf':
        // Authentic descending canine whimper-yelp
        this.playFormantCall({
          fStart: 540,
          fMid: 420,
          fEnd: 165,
          duration: 0.2,
          gain: 0.072,
          formant1: 480,
          formant2: 1220,
          vibratoHz: 9,
          vibratoDepth: 12,
          breathGain: 0.2,
        });
        this.playNoise(0.09, 780, 0.045, 0.04);
        break;
      case 'm_monkey':
        // Descending monkey cry
        this.playFormantCall({
          fStart: 690,
          fEnd: 210,
          duration: 0.18,
          gain: 0.068,
          formant1: 760,
          formant2: 1620,
          vibratoHz: 15,
          vibratoDepth: 18,
        });
        this.playNoise(0.08, 920, 0.04, 0.03);
        break;
      case 'm_porcupine':
        // Cascading quill clatter + low grunt
        this.playNoise(0.14, 2400, 0.055, 0, 'bandpass', 2.4);
        this.playFormantCall({
          fStart: 245,
          fEnd: 92,
          duration: 0.14,
          gain: 0.058,
          formant1: 360,
          formant2: 860,
        });
        break;
      case 'm_rhino':
        // Heavy groan + earth thud
        this.playFormantCall({
          fStart: 150,
          fEnd: 52,
          duration: 0.24,
          gain: 0.085,
          formant1: 210,
          formant2: 560,
          breathGain: 0.35,
        });
        this.playNoise(0.2, 480, 0.085, 0.04);
        break;
      case 'm_elephant':
      case 'm_mammoth':
        // Descending trunk trumpet + massive earth collapse
        this.playFormantCall({
          fStart: 310,
          fEnd: 92,
          duration: 0.34,
          gain: 0.095,
          formant1: 480,
          formant2: 1180,
          vibratoHz: 15,
          vibratoDepth: 10,
          breathGain: 0.3,
        });
        this.playNoise(0.3, 380, 0.105, 0.06);
        this.playTone(95, 32, 0.26, 'triangle', 0.09, 0.08);
        break;
      default:
        this.explosion(race !== 'insects');
        break;
    }
  }

  public explosion(heavy = false) {
    if (!this.throttle('boom', 70)) return;
    this.playNoise(heavy ? 0.28 : 0.16, heavy ? 480 : 900, heavy ? 0.1 : 0.06);
    this.playTone(heavy ? 95 : 150, 32, heavy ? 0.24 : 0.14, 'triangle', heavy ? 0.08 : 0.045);
  }

  public buildPlace() {
    this.playTone(180, 120, 0.09, 'triangle', 0.06);
    this.playTone(280, 380, 0.09, 'triangle', 0.045, 0.05);
  }

  public buildComplete(race: RaceId) {
    if (!this.throttle('complete', 250)) return;
    if (race === 'mammals') {
      this.playTone(261, 261, 0.1, 'triangle', 0.06);
      this.playTone(392, 392, 0.15, 'triangle', 0.06, 0.09);
    } else if (race === 'reptiles') {
      this.playTone(523, 659, 0.12, 'sine', 0.06);
      this.playTone(784, 987, 0.18, 'sine', 0.05, 0.09);
    } else {
      this.playTone(220, 330, 0.11, 'sawtooth', 0.045, 0, 'sfx', 1400);
      this.playTone(330, 440, 0.14, 'triangle', 0.05, 0.08);
    }
  }

  public error() {
    if (!this.throttle('err', 300)) return;
    this.playTone(180, 140, 0.1, 'triangle', 0.055);
    this.playTone(140, 110, 0.12, 'triangle', 0.055, 0.09);
  }

  public alert() {
    if (!this.throttle('alert', 1800)) return;
    this.playTone(520, 420, 0.1, 'triangle', 0.06);
    this.playTone(520, 420, 0.12, 'triangle', 0.06, 0.14);
  }

  public victory(won: boolean) {
    this.stopBattleMusic();
    if (won) {
      this.playTone(392, 392, 0.14, 'triangle', 0.08, 0);
      this.playTone(494, 494, 0.14, 'triangle', 0.08, 0.14);
      this.playTone(587, 587, 0.14, 'triangle', 0.08, 0.28);
      this.playTone(784, 784, 0.35, 'triangle', 0.09, 0.42);
    } else {
      this.playTone(330, 311, 0.2, 'triangle', 0.07, 0);
      this.playTone(293, 277, 0.2, 'triangle', 0.07, 0.2);
      this.playTone(246, 185, 0.4, 'triangle', 0.08, 0.4);
    }
  }

  public countdownTick(step: number) {
    const freq = step === 1 ? 520 : step === 2 ? 440 : 380;
    this.playTone(freq, freq, 0.09, 'triangle', 0.065);
  }

  public countdownGo() {
    this.playTone(587, 587, 0.1, 'triangle', 0.075, 0);
    this.playTone(880, 880, 0.22, 'triangle', 0.085, 0.08);
  }
}

export const sound = new SoundEngine();
