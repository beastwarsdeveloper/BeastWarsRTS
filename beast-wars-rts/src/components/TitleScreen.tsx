import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, ChevronDown, Eye, Heart, Pause, Play, ScrollText, Settings, Shuffle, Swords, Trophy, User, Users } from 'lucide-react';
import heroBannerImg from '../assets/images/beast_wars_cover_art_1797359713072.jpg';
import { MAPS, PLAYER_COLORS, RACES } from '../game/factions';
import { PartyState, PresenceState, QuickMatchMode, QuickMatchState } from '../game/partyTypes';
import { getEntityIconUrl } from '../game/pixelSprites';
import { sound } from '../game/sound';
import { Difficulty, MapId, PlayerSlot, RaceChoice, RaceId, RivalRaceChoice, TeamId } from '../game/types';
import { getMapThumbnailUrl, MapPreviewModal } from './MapPreviewModal';
import { OnlinePartyPanel } from './OnlinePartyPanel';
import { RaceCardButton } from './RaceCardButton';

export type TitleMode = 'home' | 'solo' | 'online' | 'sandbox';

interface TitleScreenProps {
  mode: TitleMode;
  onChangeMode: (mode: TitleMode) => void;
  playerRace: RaceChoice;
  rivalRaces: RivalRaceChoice[];
  rivalCount: 1 | 2 | 3;
  mapId: MapId;
  rivalDifficulties: Difficulty[];
  teams: TeamId[];
  onSelectPlayerRace: (race: RaceChoice) => void;
  onSelectRivalRace: (index: number, race: RivalRaceChoice) => void;
  onSelectRivalCount: (count: 1 | 2 | 3) => void;
  onSelectMap: (mapId: MapId) => void;
  onSelectRivalDifficulty: (index: number, diff: Difficulty) => void;
  onSelectTeams: (teams: TeamId[]) => void;
  onOpenGuide: () => void;
  onOpenSettings: () => void;
  onOpenProfile: () => void;
  onOpenLeaderboard: () => void;
  onOpenDescription: () => void;
  playerElo: number;
  onStart: () => void;
  onStartSandbox: () => void;
  onStartTutorial: () => void;
  // Online Party & Quick Match props
  partyName: string;
  party: PartyState | null;
  partySlot: PlayerSlot | null;
  quickMatch: QuickMatchState | null;
  quickMatchSlot: PlayerSlot | null;
  partyError: string | null;
  partyConnStatus: 'disconnected' | 'connecting' | 'connected';
  presence?: PresenceState | null;
  initialJoinCode?: string;
  onChangePartyName: (name: string) => void;
  onJoinQuickMatch: (mode: QuickMatchMode) => void;
  onCancelQuickMatch: () => void;
  onVoteQuickMatchMap: (mapId: MapId) => void;
  onCreateParty: () => void;
  onJoinParty: (code: string) => void;
  onLeaveParty: () => void;
  onUpdatePartyRace: (race: RaceChoice) => void;
  onUpdatePartyTeam: (team: TeamId) => void;
  onTogglePartyReady: () => void;
  onUpdatePartySettings: (updates: {
    mapId?: MapId;
    difficulty?: Difficulty;
    fillWithAi?: boolean;
    aiCount?: number;
    aiRaces?: RaceChoice[];
    aiTeams?: TeamId[];
  }) => void;
  onStartPartyBattle: () => void;
}

const RACE_LIST: RaceId[] = ['insects', 'reptiles', 'mammals'];
const DIFFICULTY_LIST: Difficulty[] = ['easy', 'normal', 'hard', 'impossible'];
const TEAM_LIST: TeamId[] = [1, 2, 3, 4];

export const TitleScreen: React.FC<TitleScreenProps> = ({
  mode,
  onChangeMode,
  playerRace,
  rivalRaces,
  rivalCount,
  mapId,
  rivalDifficulties,
  teams,
  onSelectPlayerRace,
  onSelectRivalRace,
  onSelectRivalCount,
  onSelectMap,
  onSelectRivalDifficulty,
  onSelectTeams,
  onOpenGuide,
  onOpenSettings,
  onOpenProfile,
  onOpenLeaderboard,
  onOpenDescription,
  playerElo,
  onStart,
  onStartSandbox,
  onStartTutorial,
  partyName,
  party,
  partySlot,
  quickMatch,
  quickMatchSlot,
  partyError,
  partyConnStatus,
  presence,
  initialJoinCode,
  onChangePartyName,
  onJoinQuickMatch,
  onCancelQuickMatch,
  onVoteQuickMatchMap,
  onCreateParty,
  onJoinParty,
  onLeaveParty,
  onUpdatePartyRace,
  onUpdatePartyTeam,
  onTogglePartyReady,
  onUpdatePartySettings,
  onStartPartyBattle,
}) => {
  const [previewMapId, setPreviewMapId] = useState<MapId | null>(null);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [isVideoPaused, setIsVideoPaused] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const menuSectionRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const activeTeams = teams.slice(0, rivalCount + 1);
  const hasOpposingTeams = new Set(activeTeams).size >= 2;

  const setSlotTeam = (slotIndex: number, team: TeamId) => {
    const next: TeamId[] = [teams[0] ?? 1, teams[1] ?? 2, teams[2] ?? 3, teams[3] ?? 4];
    next[slotIndex] = team;
    onSelectTeams(next);
  };

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
    if (mode !== 'home') return;
    const v = videoRef.current;
    if (!v) return;
    // React does not reliably sync the muted HTML attribute on initial mount,
    // which can cause browsers to block autoplay.
    v.defaultMuted = true;
    v.muted = true;
    v.setAttribute('muted', '');
    v.setAttribute('playsinline', '');
    const tryPlay = () => {
      const p = v.play();
      if (p && typeof p.then === 'function') {
        p.then(() => setIsVideoPaused(false)).catch(() => setIsVideoPaused(v.paused));
      }
    };
    tryPlay();
    v.addEventListener('loadeddata', tryPlay);
    v.addEventListener('canplay', tryPlay);
    return () => {
      v.removeEventListener('loadeddata', tryPlay);
      v.removeEventListener('canplay', tryPlay);
    };
  }, [mode]);

  const toggleVideoPlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.muted = true;
      v.play().then(() => setIsVideoPaused(false)).catch(() => {});
    } else {
      v.pause();
      setIsVideoPaused(true);
    }
  };

  const scrollToButtons = () => {
    menuSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  useEffect(() => {
    if ((mode !== 'solo' && mode !== 'sandbox') || previewMapId !== null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Enter') {
        e.preventDefault();
        if (mode === 'sandbox') onStartSandbox();
        else if (hasOpposingTeams) onStart();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, previewMapId, onStart, onStartSandbox, hasOpposingTeams]);

  const modeTitle =
    mode === 'solo' ? 'Solo Skirmish' : mode === 'online' ? 'Online Play' : 'Sandbox';

  return (
    <div
      ref={scrollRef}
      className="relative w-full h-full overflow-y-auto bw-scroll bw-bg text-stone-100 flex flex-col items-center p-3 md:p-6"
    >
      <div
        className={`w-full ${
          mode === 'home'
            ? 'max-w-[1000px] bw-panel rounded-2xl overflow-hidden relative shadow-[0_24px_60px_rgba(0,0,0,0.8)] my-0'
            : 'max-w-[1020px] bw-panel rounded-2xl px-5 py-6 md:px-9 md:py-8 relative my-auto'
        } shrink-0`}
      >
        {/* Subtle brass corner framing */}
        <div className="pointer-events-none absolute top-2.5 left-2.5 z-20 w-4 h-4 border-t-2 border-l-2 border-[#fbd85d]/55" />
        <div className="pointer-events-none absolute top-2.5 right-2.5 z-20 w-4 h-4 border-t-2 border-r-2 border-[#fbd85d]/55" />
        <div className="pointer-events-none absolute bottom-2.5 left-2.5 z-20 w-4 h-4 border-b-2 border-l-2 border-[#fbd85d]/55" />
        <div className="pointer-events-none absolute bottom-2.5 right-2.5 z-20 w-4 h-4 border-b-2 border-r-2 border-[#fbd85d]/55" />

        {mode === 'home' ? (
          <div className="relative w-full flex flex-col bg-gradient-to-b from-[#1e2d17] via-[#171d10] to-[#100c07]">
            {/* Full-bleed background art subtly framed behind both the video showcase & buttons */}
            {!heroImgFailed ? (
              <img
                src={heroBannerImg}
                alt="Claw and Colony — Wild animal armies clashing across sunlit valleys and ruins"
                referrerPolicy="no-referrer"
                onError={() => setHeroImgFailed(true)}
                className="pointer-events-none absolute inset-0 w-full h-full object-cover object-[50%_22%] select-none opacity-45"
              />
            ) : (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-gradient-to-b from-[#233319] via-[#1a2213] to-[#100c07]">
                <Swords className="w-16 h-16 text-[#fbd85d]/40" />
              </div>
            )}

            {/* Vertical scrim for crisp contrast */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'linear-gradient(180deg, rgba(12,10,6,0.58) 0%, rgba(12,10,6,0.42) 32%, rgba(14,11,6,0.78) 62%, rgba(12,9,5,0.95) 100%)',
              }}
            />

            {/* FIRST SCREEN: Title & Auto-Playing Video Showcase Box */}
            <div className="relative z-10 min-h-[calc(100vh-3rem)] px-4 py-6 sm:px-8 sm:py-7 flex flex-col items-center justify-center text-center gap-4 sm:gap-5">
              <div className="space-y-1.5 max-w-2xl">
                <h1 className="font-title font-extrabold text-4xl sm:text-5xl md:text-6xl text-[#fbd85d] tracking-wide drop-shadow-[0_4px_12px_rgba(0,0,0,0.95)]">
                  Claw and Colony
                </h1>
                <p className="text-xs sm:text-sm md:text-base text-[#f5ecd4] leading-relaxed text-balance drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]">
                  Gather wild berries, fortify your territory, and command fierce animal armies across classic real-time strategy battlegrounds.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[11px] sm:text-xs text-[#d6c8a5] drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                  <span>3 Playable Taxa</span>
                  <span aria-hidden="true">·</span>
                  <span>10 Handcrafted Maps</span>
                  <span aria-hidden="true">·</span>
                  <span>1v1 &amp; 2v2 Matchmaking &amp; Online Co-Op</span>
                </div>
              </div>

              {/* Brass-Framed Auto-Playing Gameplay Video Box */}
              <div className="relative w-full max-w-[760px] aspect-[1994/1080] rounded-xl overflow-hidden border-2 border-[#c89d46] bg-black shadow-[0_18px_46px_rgba(0,0,0,0.9),0_0_0_1px_rgba(251,216,93,0.22)]">
                <video
                  ref={videoRef}
                  poster="/assets/aistudio/claw_and_colony_poster.jpg"
                  autoPlay
                  loop
                  muted
                  playsInline
                  preload="auto"
                  onClick={toggleVideoPlay}
                  onPlay={() => setIsVideoPaused(false)}
                  onPause={() => setIsVideoPaused(true)}
                  className="w-full h-full object-contain bg-black cursor-pointer"
                >
                  <source src="/assets/aistudio/claw_and_colony_trailer.mp4" type="video/mp4" />
                </video>
                <div className="absolute bottom-2.5 right-2.5 flex items-center gap-1.5 z-10">
                  <button
                    type="button"
                    onClick={toggleVideoPlay}
                    aria-label={isVideoPaused ? 'Play trailer' : 'Pause trailer'}
                    title={isVideoPaused ? 'Play video' : 'Pause video'}
                    className="rounded-lg bg-[#141009]/85 hover:bg-[#2b2112] border border-[#a8843b] p-2 text-[#fbd85d] cursor-pointer transition-colors"
                  >
                    {isVideoPaused ? <Play className="w-4 h-4 fill-current" /> : <Pause className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Play Tutorial? Button Directly Under Video */}
              <div className="flex flex-col items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={onStartTutorial}
                  className="bw-gold-btn inline-flex items-center justify-center gap-2 rounded-xl px-7 py-2.5 font-bold text-sm sm:text-base cursor-pointer whitespace-nowrap shadow-[0_10px_28px_rgba(0,0,0,0.8)] transition-transform duration-150 hover:scale-[1.03] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fbd85d]"
                >
                  <BookOpen className="w-4 h-4 shrink-0" />
                  <span>Play Tutorial?</span>
                </button>

                {/* Scroll Down Prompt */}
                <button
                  type="button"
                  onClick={scrollToButtons}
                  className="group inline-flex flex-col items-center gap-0.5 pt-0.5 text-xs font-bold uppercase tracking-widest text-[#fbd85d] hover:text-[#fef08a] cursor-pointer transition-colors"
                >
                  <span className="drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]">Scroll down to play</span>
                  <ChevronDown className="w-5 h-5 animate-bounce drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]" />
                </button>
              </div>
            </div>

            {/* SECOND SECTION (BELOW THE FOLD): Play & Menu Buttons */}
            <div
              ref={menuSectionRef}
              className="relative z-10 px-5 py-10 sm:px-9 sm:py-12 border-t border-[#5d4a26]/70 bg-[#120e08]/85 backdrop-blur-[2px] flex flex-col items-center text-center gap-4"
            >
              <div className="text-[11px] font-bold tracking-[0.22em] uppercase text-[#d6c8a5]">
                Choose Your Battle
              </div>

              {/* Embedded Navigation Controls */}
              <div className="w-full flex flex-col items-center gap-3.5 pt-1">
                {/* Primary Play CTAs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full max-w-[540px]">
                  <button
                    type="button"
                    onClick={() => onChangeMode('solo')}
                    className="bw-gold-btn w-full inline-flex items-center justify-center gap-2.5 rounded-xl px-6 py-3.5 font-bold text-base cursor-pointer whitespace-nowrap shadow-[0_10px_28px_rgba(0,0,0,0.75)] transition-transform duration-150 hover:scale-[1.02] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fbd85d]"
                  >
                    <Swords className="w-5 h-5 shrink-0" />
                    <span>Solo Skirmish</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onChangeMode('online')}
                    className="bw-gold-btn w-full inline-flex items-center justify-center gap-2.5 rounded-xl px-6 py-3.5 font-bold text-base cursor-pointer whitespace-nowrap shadow-[0_10px_28px_rgba(0,0,0,0.75)] transition-transform duration-150 hover:scale-[1.02] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fbd85d]"
                  >
                    <Users className="w-5 h-5 shrink-0" />
                    <span>Play Online{party ? ` (${party.members.length}/4)` : ''}</span>
                  </button>
                </div>

                {/* Balanced 3x2 Secondary Navigation Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 w-full max-w-[640px]">
                  <button
                    type="button"
                    onClick={() => onChangeMode('sandbox')}
                    className="bw-bronze-btn w-full inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 font-bold text-sm cursor-pointer whitespace-nowrap shadow-[0_6px_18px_rgba(0,0,0,0.65)] backdrop-blur-[2px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fbd85d]"
                  >
                    <Play className="w-4 h-4 shrink-0" />
                    <span>Sandbox</span>
                  </button>

                  <button
                    type="button"
                    onClick={onOpenLeaderboard}
                    className="bw-bronze-btn w-full inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 font-bold text-sm cursor-pointer whitespace-nowrap shadow-[0_6px_18px_rgba(0,0,0,0.65)] backdrop-blur-[2px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fbd85d]"
                  >
                    <Trophy className="w-4 h-4 shrink-0" />
                    <span>Leaderboard</span>
                  </button>

                  <button
                    type="button"
                    onClick={onOpenGuide}
                    className="bw-bronze-btn w-full inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 font-bold text-sm cursor-pointer whitespace-nowrap shadow-[0_6px_18px_rgba(0,0,0,0.65)] backdrop-blur-[2px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fbd85d]"
                  >
                    <BookOpen className="w-4 h-4 shrink-0" />
                    <span>Beast Guide</span>
                  </button>

                  <button
                    type="button"
                    onClick={onOpenDescription}
                    className="bw-bronze-btn w-full inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 font-bold text-sm cursor-pointer whitespace-nowrap shadow-[0_6px_18px_rgba(0,0,0,0.65)] backdrop-blur-[2px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fbd85d]"
                  >
                    <ScrollText className="w-4 h-4 shrink-0" />
                    <span>Description</span>
                  </button>

                  <button
                    type="button"
                    onClick={onOpenProfile}
                    className="bw-bronze-btn w-full inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 font-bold text-sm cursor-pointer whitespace-nowrap shadow-[0_6px_18px_rgba(0,0,0,0.65)] backdrop-blur-[2px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fbd85d]"
                  >
                    <User className="w-4 h-4 shrink-0" />
                    <span>Profile ({playerElo})</span>
                  </button>

                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="bw-bronze-btn w-full inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 font-bold text-sm cursor-pointer whitespace-nowrap shadow-[0_6px_18px_rgba(0,0,0,0.65)] backdrop-blur-[2px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fbd85d]"
                  >
                    <Settings className="w-4 h-4 shrink-0" />
                    <span>Settings</span>
                  </button>
                </div>

                {/* Creator Support & $500 Milestone */}
                <div className="pt-0.5 flex flex-col items-center gap-1.5">
                  <a
                    href="https://ko-fi.com/beastwarsrtsdonation"
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => {
                      e.stopPropagation();
                      sound.select('mammals');
                    }}
                    className="bw-bronze-btn inline-flex items-center gap-2 rounded-lg px-5 py-2 font-bold text-xs sm:text-sm cursor-pointer whitespace-nowrap shadow-[0_6px_18px_rgba(0,0,0,0.65)] transition-transform duration-150 hover:scale-[1.03] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fbd85d]"
                  >
                    <Heart className="w-4 h-4 text-[#fbd85d] shrink-0" />
                    <span>Support the Creator</span>
                  </a>
                  <p className="text-[11px] sm:text-xs text-[#e7d8b1] drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                    If <span className="font-data font-bold text-[#fbd85d]">$500</span> gets donated,{' '}
                    <span className="font-semibold text-[#fbd85d]">2 more Taxa</span> will be released!
                  </p>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Sub-Screen Top Navigation Header */}
            <div className="flex items-center justify-between gap-3 mb-5 pb-4 border-b border-[#4a3c22]/80">
              {mode === 'online' && quickMatch ? (
                <div className="w-[96px] shrink-0" aria-hidden="true" />
              ) : (
                <button
                  type="button"
                  onClick={() => onChangeMode('home')}
                  className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Main Menu</span>
                </button>
              )}

              <h1 className="font-pixel text-xl sm:text-2xl text-[#fbd85d] tracking-tight text-center">
                {modeTitle}
              </h1>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={onOpenLeaderboard}
                  aria-label="Leaderboard"
                  title="Top 20 Elo Leaderboard"
                  className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  <Trophy className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">Leaderboard</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenProfile}
                  aria-label="Profile"
                  title="Commander Profile"
                  className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  <User className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Profile ({playerElo})</span>
                  <span className="sm:hidden">{playerElo}</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenGuide}
                  className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Beast Guide</span>
                  <span className="sm:hidden">Guide</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  aria-label="Settings"
                  title="Settings"
                  className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Settings</span>
                </button>
              </div>
            </div>

            {mode === 'online' ? (
              <OnlinePartyPanel
                playerName={partyName}
                playerElo={playerElo}
                playerRace={playerRace}
                party={party}
                mySlot={partySlot}
                quickMatch={quickMatch}
                quickMatchSlot={quickMatchSlot}
                error={partyError}
                connectionStatus={partyConnStatus}
                presence={presence}
                initialJoinCode={initialJoinCode}
                onOpenProfile={onOpenProfile}
                onChangePlayerName={onChangePartyName}
                onSelectLocalRace={onSelectPlayerRace}
                onJoinQuickMatch={onJoinQuickMatch}
                onCancelQuickMatch={onCancelQuickMatch}
                onVoteQuickMatchMap={onVoteQuickMatchMap}
                onCreateParty={onCreateParty}
                onJoinParty={onJoinParty}
                onLeaveParty={onLeaveParty}
                onUpdateMyRace={onUpdatePartyRace}
                onUpdateMyTeam={onUpdatePartyTeam}
                onToggleReady={onTogglePartyReady}
                onUpdateSettings={onUpdatePartySettings}
                onStartBattle={onStartPartyBattle}
                onOpenGuide={onOpenGuide}
              />
            ) : mode === 'sandbox' ? (
              <div className="space-y-5 py-3">
                <div className="rounded-xl bg-[#18130c] border border-[#5d4a26] p-5 text-center space-y-1.5 shadow-inner">
                  <div className="font-pixel text-base text-[#fbd85d]">Open Arena</div>
                  <p className="text-xs sm:text-sm text-[#d6cbb0] max-w-lg mx-auto leading-relaxed">
                    Spawn any unit or building for either team from any taxon with full map vision.
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={onStartSandbox}
                    className="bw-gold-btn inline-flex items-center gap-2 rounded-lg px-8 py-3 font-bold text-sm cursor-pointer whitespace-nowrap"
                  >
                    <Play className="w-4 h-4 fill-current" />
                    <span>Enter Sandbox</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* YOUR TAXON */}
                <div className="mb-5">
                  <div className="text-[11px] font-bold tracking-widest uppercase text-[#cbbd9b] mb-2">
                    Choose Your Taxon
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {RACE_LIST.map((rId) => (
                      <RaceCardButton
                        key={rId}
                        raceId={rId}
                        active={playerRace === rId}
                        onClick={() => onSelectPlayerRace(rId)}
                        compact
                      />
                    ))}
                    <button
                      type="button"
                      onClick={() => onSelectPlayerRace('random')}
                      className={`rounded-xl border-2 px-4 py-5 text-center transition-[transform,box-shadow,border-color] duration-150 cursor-pointer flex flex-col items-center justify-center gap-2.5 min-h-[126px] ${
                        playerRace === 'random'
                          ? '-translate-y-0.5 bg-gradient-to-b from-[#443518] to-[#2b210f] border-[#e8b43c] shadow-[0_0_20px_rgba(232,180,60,0.24),inset_0_0_0_1px_rgba(251,216,93,0.35)] text-[#fbd85d]'
                          : 'bg-[#1b160e] border-[#4b3e24] text-stone-100 hover:border-[#8f743e] hover:-translate-y-0.5'
                      }`}
                    >
                      <div className="w-16 h-16 rounded-full bg-[#141009] border border-[#6e5629] flex items-center justify-center shadow-lg">
                        <Shuffle className="w-8 h-8 text-[#fbd85d]" />
                      </div>
                      <div className="font-pixel text-sm sm:text-base tracking-tight">Random</div>
                    </button>
                  </div>
                </div>

                {/* MAP */}
                <div className="mb-5">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="text-[11px] font-bold tracking-widest uppercase text-[#cbbd9b]">
                      Battleground Map
                    </div>
                    <button
                      type="button"
                      onClick={() => setPreviewMapId(mapId)}
                      className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Inspect Maps</span>
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    {MAPS.map((m) => {
                      const active = mapId === m.id;
                      return (
                        <div
                          key={m.id}
                          onClick={() => onSelectMap(m.id)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onSelectMap(m.id);
                            }
                          }}
                          className={`relative rounded-lg px-2.5 py-2.5 text-center transition-all cursor-pointer border-2 flex flex-col items-center ${
                            active
                              ? 'bg-gradient-to-b from-[#443518] to-[#2b210f] border-[#e8b43c] shadow-[inset_0_0_0_1px_rgba(251,216,93,0.35)] text-stone-100'
                              : 'bg-[#1f190f] border-[#4b3e24] text-stone-200 hover:border-[#8f743e]'
                          }`}
                        >
                          <button
                            type="button"
                            title={`View ${m.name}`}
                            aria-label={`View ${m.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setPreviewMapId(m.id);
                            }}
                            className="absolute top-1.5 right-1.5 p-1 rounded bg-[#141009]/90 hover:bg-[#3b2f17] border border-[#5d4a26] hover:border-[#e8b43c] text-[#d6cbb0] hover:text-[#fbd85d] cursor-pointer"
                          >
                            <Eye className="w-3 h-3" />
                          </button>
                          <img
                            src={getMapThumbnailUrl(m.id)}
                            alt={m.name}
                            className="w-12 h-12 rounded border border-[#6e562b] mb-1.5 object-cover shadow-sm"
                          />
                          <div className="font-bold text-xs leading-tight">{m.name}</div>
                          <div className="text-[10px] text-[#bdb194] mt-0.5 leading-tight">{m.subtitle}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* RIVALS + TEAMS GROUP */}
                <div className="mb-6 bg-[#17130b] border border-[#4a3c22] rounded-xl p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[11px] font-bold tracking-widest uppercase text-[#cbbd9b]">
                      Match Size &amp; Teams
                    </div>
                    {rivalCount >= 2 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onSelectTeams([1, 2, 3, 4])}
                          className="rounded px-2 py-0.5 text-[10px] font-bold bg-[#241d12] hover:bg-[#342a18] border border-[#5d4a26] text-[#d6cbb0] cursor-pointer whitespace-nowrap"
                        >
                          FFA
                        </button>
                        {rivalCount === 3 && (
                          <button
                            type="button"
                            onClick={() => onSelectTeams([1, 1, 2, 2])}
                            className="rounded px-2 py-0.5 text-[10px] font-bold bg-[#241d12] hover:bg-[#342a18] border border-[#5d4a26] text-[#fbd85d] cursor-pointer whitespace-nowrap"
                          >
                            2v2
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onSelectTeams([1, 1, 2, 2])}
                          className="rounded px-2 py-0.5 text-[10px] font-bold bg-[#241d12] hover:bg-[#342a18] border border-[#5d4a26] text-emerald-300 cursor-pointer whitespace-nowrap"
                        >
                          {rivalCount === 2 ? '2v1' : 'You+Ally vs AI'}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    {([1, 2, 3] as const).map((cnt) => {
                      const active = rivalCount === cnt;
                      return (
                        <button
                          key={cnt}
                          type="button"
                          onClick={() => onSelectRivalCount(cnt)}
                          className={`rounded-lg px-3 py-2 text-center transition-colors cursor-pointer border-2 whitespace-nowrap ${
                            active
                              ? 'bg-gradient-to-b from-[#443518] to-[#2b210f] border-[#e8b43c] text-stone-100'
                              : 'bg-[#221c11] border-[#4b3e24] text-stone-300 hover:border-[#8f743e]'
                          }`}
                        >
                          <div className="font-bold text-xs">
                            {cnt === 1 ? '1v1 Skirmish' : `${cnt + 1} Players`}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div>
                    <div className="text-[11px] font-bold tracking-widest uppercase text-[#cbbd9b] mb-1.5">
                      Commanders &amp; Teams
                    </div>
                    <div className="space-y-2">
                      {/* Player Slot 0 */}
                      <div className="rounded-lg bg-[#2a2113] border border-[#9c7a36] px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-[106px] shrink-0">
                          <span
                            className="w-3 h-3 rounded-xs inline-block shrink-0 border border-black/40"
                            style={{ backgroundColor: PLAYER_COLORS[0].hex }}
                          />
                          <span className="text-xs font-bold text-[#fbd85d]">You</span>
                          <span className="text-[11px] text-[#d6cbb0]">
                            · {playerRace === 'random' ? 'Random' : RACES[playerRace].name}
                          </span>
                        </div>
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] text-[#a89c7c] mr-1 font-semibold">Team:</span>
                          {TEAM_LIST.map((t) => (
                            <button
                              key={t}
                              type="button"
                              onClick={() => setSlotTeam(0, t)}
                              className={`rounded px-2 py-0.5 text-[11px] font-data font-bold border cursor-pointer whitespace-nowrap ${
                                (teams[0] ?? 1) === t
                                  ? 'bg-[#46371c] border-[#e8b43c] text-[#fbd85d]'
                                  : 'bg-[#1a150c] border-[#4b3e24] text-[#cbbd9b] hover:border-[#8f743e]'
                              }`}
                            >
                              T{t}
                            </button>
                          ))}
                        </div>
                      </div>

                      {Array.from({ length: rivalCount }).map((_, idx) => {
                        const slot = (idx + 1) as PlayerSlot;
                        const pColor = PLAYER_COLORS[slot];
                        const rRace = rivalRaces[idx] ?? 'mammals';
                        const rDiff = rivalDifficulties[idx] ?? 'normal';
                        const rTeam = teams[slot] ?? ((slot + 1) as TeamId);
                        const isAlly = rTeam === (teams[0] ?? 1);
                        return (
                          <div
                            key={slot}
                            className={`rounded-lg border px-3 py-2 flex flex-col lg:flex-row lg:items-center justify-between gap-2 ${
                              isAlly ? 'bg-[#1b291c] border-emerald-700/70' : 'bg-[#241d12] border-[#4b3e24]'
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-[116px] shrink-0">
                              <span
                                className="w-3 h-3 rounded-xs inline-block shrink-0 border border-black/40"
                                style={{ backgroundColor: pColor.hex }}
                              />
                              <span className="text-xs font-bold text-stone-100">
                                {pColor.name} CPU
                              </span>
                              {isAlly && (
                                <span className="text-[10px] font-bold text-emerald-300">(Ally)</span>
                              )}
                            </div>

                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 flex-1 min-w-0">
                              {RACE_LIST.map((raceId) => {
                                const active = rRace === raceId;
                                return (
                                  <button
                                    key={raceId}
                                    type="button"
                                    onClick={() => onSelectRivalRace(idx, raceId)}
                                    className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer border flex items-center justify-center gap-1 whitespace-nowrap ${
                                      active
                                        ? 'bg-[#3d3017] border-[#e8b43c] text-stone-100'
                                        : 'bg-[#1a150c] border-[#4b3e24] text-[#cbbd9b] hover:border-[#8f743e] hover:text-stone-100'
                                    }`}
                                  >
                                    <img
                                      src={getEntityIconUrl('unit', RACES[raceId].workerId, slot)}
                                      alt={RACES[raceId].name}
                                      className="w-3.5 h-3 object-contain shrink-0 pixelated"
                                    />
                                    <span>{RACES[raceId].name}</span>
                                  </button>
                                );
                              })}
                              <button
                                type="button"
                                onClick={() => onSelectRivalRace(idx, 'random')}
                                className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer border flex items-center justify-center gap-1 whitespace-nowrap ${
                                  rRace === 'random'
                                    ? 'bg-[#3d3017] border-[#e8b43c] text-stone-100'
                                    : 'bg-[#1a150c] border-[#4b3e24] text-[#cbbd9b] hover:border-[#8f743e] hover:text-stone-100'
                                }`}
                              >
                                <Shuffle className="w-3 h-3 shrink-0 text-[#fbd85d]" />
                                <span>Random</span>
                              </button>
                            </div>

                            <div className="flex flex-wrap items-center justify-between lg:justify-end gap-1.5 shrink-0">
                              <div className="flex flex-wrap items-center gap-1 shrink-0">
                                {DIFFICULTY_LIST.map((d) => {
                                  const active = rDiff === d;
                                  return (
                                    <button
                                      key={d}
                                      type="button"
                                      onClick={() => onSelectRivalDifficulty(idx, d)}
                                      className={`rounded-md px-2.5 py-1 text-[11px] font-semibold capitalize transition-colors cursor-pointer border text-center whitespace-nowrap ${
                                        active
                                          ? 'bg-[#3d3017] border-[#e8b43c] text-stone-100'
                                          : 'bg-[#1a150c] border-[#4b3e24] text-[#cbbd9b] hover:border-[#8f743e] hover:text-stone-100'
                                      }`}
                                    >
                                      {d}
                                    </button>
                                  );
                                })}
                              </div>
                              <div className="flex items-center gap-0.5 shrink-0">
                                {TEAM_LIST.map((t) => (
                                  <button
                                    key={t}
                                    type="button"
                                    onClick={() => setSlotTeam(slot, t)}
                                    className={`rounded px-1.5 py-1 text-[10px] font-data font-bold border cursor-pointer whitespace-nowrap ${
                                      rTeam === t
                                        ? t === (teams[0] ?? 1)
                                          ? 'bg-emerald-900/70 border-emerald-400 text-emerald-200'
                                          : 'bg-[#46371c] border-[#e8b43c] text-[#fbd85d]'
                                        : 'bg-[#1a150c] border-[#4b3e24] text-[#a89c7c] hover:border-[#8f743e]'
                                    }`}
                                  >
                                    T{t}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {!hasOpposingTeams && (
                  <div className="mb-3 rounded-lg bg-rose-950/70 border border-rose-500/70 px-3 py-2 text-xs text-rose-200 text-center font-semibold">
                    Assign at least 2 different teams to start a battle.
                  </div>
                )}

                {/* START ACTION */}
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    disabled={!hasOpposingTeams}
                    onClick={onStart}
                    className="bw-gold-btn inline-flex items-center gap-2 rounded-lg px-9 py-2.5 disabled:opacity-45 disabled:cursor-not-allowed font-bold text-sm cursor-pointer whitespace-nowrap"
                  >
                    <Swords className="w-4 h-4" />
                    <span>Start Battle</span>
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>

      {previewMapId && (
        <MapPreviewModal
          initialMapId={previewMapId}
          selectedMapId={mapId}
          canSelect
          onSelectMap={onSelectMap}
          onClose={() => setPreviewMapId(null)}
        />
      )}
    </div>
  );
};
