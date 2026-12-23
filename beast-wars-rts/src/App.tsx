import { useCallback, useEffect, useRef, useState } from 'react';
import { BeastGuideModal } from './components/BeastGuideModal';
import { DescriptionModal } from './components/DescriptionModal';
import { GameHud } from './components/GameHud';
import { LeaderboardModal } from './components/LeaderboardModal';
import { MatchModal } from './components/MatchModal';
import { MobileNoticeBanner } from './components/MobileNoticeBanner';
import { ProfileModal } from './components/ProfileModal';
import { SettingsModal } from './components/SettingsModal';
import { TitleMode, TitleScreen } from './components/TitleScreen';
import { GameEngine } from './game/engine';
import { PartyClient } from './game/partyClient';
import { ChatChannel, ChatMessage, PartyState, PresenceState, QuickMatchMode, QuickMatchState } from './game/partyTypes';
import {
  loadProfile,
  PlayerProfile,
  recordSoloMatchOutcome,
  sanitizeProfileName,
  saveProfile,
} from './game/profile';
import { DEFAULT_SETTINGS, GameSettings, loadSettings, saveSettings } from './game/settings';
import { sound } from './game/sound';
import { Difficulty, HudSnapshot, MapId, PlayerSlot, RaceChoice, RivalRaceChoice, TeamId } from './game/types';

const INITIAL_HUD: HudSnapshot = {
  phase: 'TITLE_MENU',
  timeElapsed: 0,
  minerals: 75,
  supplyUsed: 4,
  supplyCap: 10,
  playerRace: 'insects',
  mySlot: 0,
  myTeam: 1,
  winnerTeam: null,
  isOnline: false,
  playerNames: {},
  rivals: [{ id: 1, race: 'mammals', team: 2, alive: true, difficulty: 'normal' }],
  rivalCount: 1,
  mapId: 'green_meadow',
  difficulty: 'normal',
  selectedUnitIds: [],
  selectedBuildingId: null,
  selectedBuildingIds: [],
  selectedBuildingCount: 0,
  selectedUnitsSummary: [],
  selectedBuildingSummary: null,
  commandMode: 'normal',
  pendingBuildDefId: null,
  buildMenuCategory: null,
  upgrades: {},
  completedBuildingDefs: [],
  alertMessage: null,
  announcement: null,
  stats: {
    berriesGathered: 0,
    unitsTrained: 0,
    unitsLost: 0,
    enemiesKilled: 0,
    buildingsBuilt: 0,
  },
  muted: false,
  testMode: false,
  isSandbox: false,
  sandboxSpawnTarget: null,
  hasReplay: false,
  isReplay: false,
  replayPlaying: false,
  replaySpeed: 1,
  replayTime: 0,
  replayDuration: 0,
};

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const minimapRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const partyClientRef = useRef<PartyClient | null>(null);

  const [initialJoinCode] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    const param = new URLSearchParams(window.location.search).get('party') ?? '';
    return param.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  });
  const [titleMode, setTitleMode] = useState<TitleMode>(() =>
    initialJoinCode.length >= 4 ? 'online' : 'home'
  );
  const [playerRace, setPlayerRace] = useState<RaceChoice>('insects');
  const [rivalCount, setRivalCount] = useState<1 | 2 | 3>(1);
  const [rivalRaces, setRivalRaces] = useState<RivalRaceChoice[]>(['mammals', 'reptiles', 'insects']);
  const [mapId, setMapId] = useState<MapId>('green_meadow');
  const [rivalDifficulties, setRivalDifficulties] = useState<Difficulty[]>(['normal', 'normal', 'normal']);
  const [teams, setTeams] = useState<TeamId[]>([1, 2, 3, 4]);
  const [showGuide, setShowGuide] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [showLeaderboard, setShowLeaderboard] = useState(false);
  const [showDescription, setShowDescription] = useState(false);
  const [profileNameError, setProfileNameError] = useState<string | null>(null);
  const [profile, setProfile] = useState<PlayerProfile>(() => loadProfile());
  const soloOutcomeRecordedRef = useRef(false);
  const [settings, setSettings] = useState<GameSettings>(() => loadSettings());
  const pausedForModalRef = useRef(false);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);

  // Online Party & Quick Match state
  const [partyName, setPartyName] = useState(() => loadProfile().name);
  const [party, setParty] = useState<PartyState | null>(null);
  const [partySlot, setPartySlot] = useState<PlayerSlot | null>(null);
  const [quickMatch, setQuickMatch] = useState<QuickMatchState | null>(null);
  const [quickMatchSlot, setQuickMatchSlot] = useState<PlayerSlot | null>(null);
  const [partyError, setPartyError] = useState<string | null>(null);
  const [partyConnStatus, setPartyConnStatus] = useState<'disconnected' | 'connecting' | 'connected'>('disconnected');
  const [presence, setPresence] = useState<PresenceState | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new GameEngine(canvas, (snapshot) => {
      setHud(snapshot);
    });
    engineRef.current = engine;
    engine.startLoop();

    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    saveSettings(settings);
    sound.applySettings(settings);
    engineRef.current?.applySettings(settings);
  }, [settings]);

  useEffect(() => {
    const client = new PartyClient({
      onProfileState: (serverProf) => {
        setProfileNameError(null);
        setProfile((prev) => {
          const next: PlayerProfile = {
            ...prev,
            name: serverProf.name,
            elo: serverProf.elo,
            onlineWins: serverProf.onlineWins,
            onlineLosses: serverProf.onlineLosses,
            onlineFactionWins: { ...serverProf.onlineFactionWins },
            onlineFactionGames: { ...serverProf.onlineFactionGames },
          };
          saveProfile(next);
          return next;
        });
        setPartyName(serverProf.name);
      },
      onProfileError: (msg) => {
        setProfileNameError(msg);
      },
      onPresenceUpdate: (nextPresence) => {
        setPresence(nextPresence);
      },
      onPartyUpdate: (nextParty, slot) => {
        setParty(nextParty);
        setPartySlot(slot);
        if (nextParty) {
          setQuickMatch(null);
          setQuickMatchSlot(null);
        }
        setPartyError(null);
        // If host returned party to LOBBY while a client is on match end screen, bring them back to lobby
        if (nextParty && nextParty.status === 'LOBBY' && engineRef.current?.getPhase() !== 'TITLE_MENU') {
          engineRef.current?.leaveOnlineGame();
          setChatMessages([]);
          setTitleMode('online');
        }
      },
      onQuickMatchUpdate: (nextQm, slot) => {
        setQuickMatch(nextQm);
        setQuickMatchSlot(slot);
        if (nextQm) {
          setParty(null);
          setPartySlot(null);
        }
      },
      onError: (msg) => {
        setPartyError(msg);
      },
      onMatchStart: (payload) => {
        setShowGuide(false);
        setShowProfile(false);
        setShowLeaderboard(false);
        setShowDescription(false);
        setPartyError(null);
        setChatMessages([]);
        engineRef.current?.startOnlineGame({
          mapId: payload.mapId,
          difficulty: payload.difficulty,
          mySlot: payload.mySlot,
          playerNames: payload.playerNames,
          playerElos: payload.playerElos,
          snapshot: payload.snapshot,
          isQuickMatch: payload.isQuickMatch,
          onSendCommand: (cmd) => partyClientRef.current?.sendCommand(cmd),
        });
      },
      onMatchState: (snapshot) => {
        engineRef.current?.applyOnlineSnapshot(snapshot);
      },
      onMatchEnd: (_winner, snapshot, _winnerTeam, eloDeltas, newElos) => {
        engineRef.current?.applyOnlineSnapshot(snapshot);
        if (eloDeltas || newElos) {
          engineRef.current?.applyOnlineMatchElo(eloDeltas, newElos);
        }
      },
      onChatMessage: (msg) => {
        setChatMessages((prev) => [...prev.slice(-79), msg]);
      },
      onConnectionChange: (st) => {
        setPartyConnStatus(st);
      },
    });
    partyClientRef.current = client;
    client.identifyProfile(profile.profileId, profile.profileSecret, profile.name);

    return () => {
      client.disposeSession();
      partyClientRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (hud.phase === 'PLAYING' && !hud.isReplay) {
      soloOutcomeRecordedRef.current = false;
      return;
    }
    if (
      !hud.isOnline &&
      !hud.isSandbox &&
      !hud.isTutorial &&
      !hud.isReplay &&
      (hud.phase === 'VICTORY' || hud.phase === 'DEFEAT') &&
      !soloOutcomeRecordedRef.current
    ) {
      soloOutcomeRecordedRef.current = true;
      setProfile((prev) => recordSoloMatchOutcome(prev, hud.playerRace, hud.phase === 'VICTORY'));
    }
  }, [hud.phase, hud.isOnline, hud.isSandbox, hud.isTutorial, hud.isReplay, hud.playerRace]);

  useEffect(() => {
    if (engineRef.current) {
      engineRef.current.setMinimapCanvas(hud.phase === 'TITLE_MENU' ? null : minimapRef.current);
    }
  }, [hud.phase]);

  useEffect(() => {
    if (hud.phase === 'TITLE_MENU') {
      sound.stopBattleMusic();
      sound.startMenuMusic();
      return;
    }
    if (hud.phase === 'VICTORY' || hud.phase === 'DEFEAT') {
      sound.stopBattleMusic();
      const timer = window.setTimeout(() => {
        sound.startMenuMusic();
      }, 950);
      return () => window.clearTimeout(timer);
    }
  }, [hud.phase]);

  const handleSelectRivalRace = useCallback((idx: number, race: RivalRaceChoice) => {
    setRivalRaces((prev) => {
      const next = [...prev];
      next[idx] = race;
      return next;
    });
  }, []);

  const handleSelectRivalDifficulty = useCallback((idx: number, diff: Difficulty) => {
    setRivalDifficulties((prev) => {
      const next = [...prev];
      next[idx] = diff;
      return next;
    });
  }, []);

  const handleStart = useCallback(() => {
    setShowGuide(false);
    setChatMessages([]);
    engineRef.current?.startNewGame(playerRace, rivalRaces, rivalCount, mapId, rivalDifficulties, teams);
  }, [playerRace, rivalRaces, rivalCount, mapId, rivalDifficulties, teams]);

  const handleStartSandbox = useCallback(() => {
    setShowGuide(false);
    engineRef.current?.startSandboxGame();
  }, []);

  const handleStartTutorial = useCallback(() => {
    setShowGuide(false);
    setShowSettings(false);
    setShowProfile(false);
    setShowLeaderboard(false);
    setShowDescription(false);
    engineRef.current?.startTutorialGame();
  }, []);

  const handlePause = useCallback(() => {
    engineRef.current?.setPhase('PAUSED');
  }, []);

  const handleTogglePause = useCallback(() => {
    const cur = engineRef.current?.getPhase();
    if (cur === 'PLAYING') engineRef.current?.setPhase('PAUSED');
    else if (cur === 'PAUSED') engineRef.current?.setPhase('PLAYING');
  }, []);

  const handleResume = useCallback(() => {
    engineRef.current?.setPhase('PLAYING');
  }, []);

  const handleSurrender = useCallback(() => {
    setShowGuide(false);
    engineRef.current?.surrender();
  }, []);

  const handleMainMenu = useCallback(() => {
    setShowGuide(false);
    setShowSettings(false);
    pausedForModalRef.current = false;
    setChatMessages([]);
    if (hud.isOnline) {
      const wasActiveMatch =
        !hud.isReplay && (hud.phase === 'PLAYING' || hud.phase === 'PAUSED');
      if (wasActiveMatch) {
        engineRef.current?.surrender();
      }
      if (hud.isQuickMatch) {
        partyClientRef.current?.leaveQuickMatch();
      } else {
        partyClientRef.current?.leaveParty();
      }
      engineRef.current?.leaveOnlineGame();
      setParty(null);
      setPartySlot(null);
      setQuickMatch(null);
      setQuickMatchSlot(null);
      setTitleMode(wasActiveMatch ? 'home' : 'online');
    } else {
      engineRef.current?.setPhase('TITLE_MENU');
      setTitleMode('home');
    }
  }, [hud.isOnline, hud.isQuickMatch, hud.isReplay, hud.phase]);

  const handleOpenGuideInGame = useCallback(() => {
    if (!hud.isOnline && engineRef.current?.getPhase() === 'PLAYING') {
      engineRef.current.setPhase('PAUSED');
      pausedForModalRef.current = true;
    }
    setShowGuide(true);
  }, [hud.isOnline]);

  const handleCloseGuide = useCallback(() => {
    setShowGuide(false);
    if (!hud.isOnline && pausedForModalRef.current && engineRef.current?.getPhase() === 'PAUSED') {
      pausedForModalRef.current = false;
      engineRef.current.setPhase('PLAYING');
    }
  }, [hud.isOnline]);

  const handleOpenSettingsInGame = useCallback(() => {
    if (!hud.isOnline && engineRef.current?.getPhase() === 'PLAYING') {
      engineRef.current.setPhase('PAUSED');
      pausedForModalRef.current = true;
    }
    setShowSettings(true);
  }, [hud.isOnline]);

  const handleCloseSettings = useCallback(() => {
    setShowSettings(false);
    if (!hud.isOnline && pausedForModalRef.current && engineRef.current?.getPhase() === 'PAUSED') {
      pausedForModalRef.current = false;
      engineRef.current.setPhase('PLAYING');
    }
  }, [hud.isOnline]);

  const handleChangePartyName = useCallback((rawName: string) => {
    setPartyName(rawName);
    setPartyError(null);
  }, []);

  const handleSaveProfileName = useCallback(
    (rawName: string) => {
      const cleaned = sanitizeProfileName(rawName);
      setProfileNameError(null);
      partyClientRef.current?.updateProfileName(profile.profileId, profile.profileSecret, cleaned);
    },
    [profile.profileId, profile.profileSecret]
  );

  const handleJoinQuickMatch = useCallback(
    (mode: QuickMatchMode) => {
      setPartyError(null);
      const effectiveName = sanitizeProfileName(partyName);
      partyClientRef.current?.joinMatchmaking(mode, effectiveName, playerRace);
    },
    [partyName, playerRace]
  );

  const handleCancelQuickMatch = useCallback(() => {
    setPartyError(null);
    partyClientRef.current?.cancelMatchmaking();
    setQuickMatch(null);
    setQuickMatchSlot(null);
  }, []);

  const handleVoteQuickMatchMap = useCallback((votedMapId: MapId) => {
    setPartyError(null);
    partyClientRef.current?.voteMatchmakingMap(votedMapId);
  }, []);

  const handleCreateParty = useCallback(() => {
    setPartyError(null);
    partyClientRef.current?.createParty(partyName, playerRace);
  }, [partyName, playerRace]);

  const handleJoinParty = useCallback(
    (code: string) => {
      setPartyError(null);
      partyClientRef.current?.joinParty(code, partyName, playerRace);
    },
    [partyName, playerRace]
  );

  const handleLeaveParty = useCallback(() => {
    setPartyError(null);
    partyClientRef.current?.leaveParty();
    setParty(null);
    setPartySlot(null);
  }, []);

  const handleUpdatePartyRace = useCallback((race: RaceChoice) => {
    setPlayerRace(race);
    partyClientRef.current?.updatePlayer({ race });
  }, []);

  const handleUpdatePartyTeam = useCallback((team: TeamId) => {
    partyClientRef.current?.updatePlayer({ team });
  }, []);

  const handleTogglePartyReady = useCallback(() => {
    if (!party || partySlot === null) return;
    const me = party.members.find((m) => m.slot === partySlot);
    if (!me) return;
    partyClientRef.current?.updatePlayer({ ready: !me.ready });
  }, [party, partySlot]);

  const handleUpdatePartySettings = useCallback(
    (updates: {
      mapId?: MapId;
      difficulty?: Difficulty;
      fillWithAi?: boolean;
      aiCount?: number;
      aiRaces?: RaceChoice[];
      aiTeams?: TeamId[];
    }) => {
      partyClientRef.current?.updateSettings(updates);
    },
    []
  );

  const handleStartPartyBattle = useCallback(() => {
    setPartyError(null);
    partyClientRef.current?.startBattle();
  }, []);

  const handleReturnToParty = useCallback(() => {
    setChatMessages([]);
    partyClientRef.current?.returnToLobby();
  }, []);

  const handleSendChat = useCallback((channel: ChatChannel, text: string) => {
    partyClientRef.current?.sendChat(channel, text);
  }, []);

  const isPartyHost = Boolean(
    party && partySlot !== null && party.members.some((m) => m.slot === partySlot && m.isHost)
  );

  return (
    <main
      className="relative w-screen h-screen overflow-hidden bg-[#0b1c0e]"
      style={{
        filter:
          settings.contrast !== 100 || settings.brightness !== 100
            ? `contrast(${settings.contrast}%) brightness(${settings.brightness}%)`
            : undefined,
      }}
    >
      <MobileNoticeBanner />

      {/* Isolated Full-Viewport Game Canvas */}
      <div className="absolute inset-0">
        <canvas ref={canvasRef} className="block w-full h-full" />
      </div>

      {hud.phase === 'TITLE_MENU' && (
        <div className="relative z-30 w-full h-full">
          <TitleScreen
            mode={titleMode}
            onChangeMode={(m) => {
              setPartyError(null);
              setTitleMode(m);
            }}
            playerRace={playerRace}
            rivalRaces={rivalRaces}
            rivalCount={rivalCount}
            mapId={mapId}
            rivalDifficulties={rivalDifficulties}
            teams={teams}
            onSelectPlayerRace={setPlayerRace}
            onSelectRivalRace={handleSelectRivalRace}
            onSelectRivalCount={setRivalCount}
            onSelectMap={setMapId}
            onSelectRivalDifficulty={handleSelectRivalDifficulty}
            onSelectTeams={setTeams}
            onOpenGuide={() => setShowGuide(true)}
            onOpenSettings={() => setShowSettings(true)}
            onOpenProfile={() => {
              setProfileNameError(null);
              setShowProfile(true);
            }}
            onOpenLeaderboard={() => setShowLeaderboard(true)}
            onOpenDescription={() => setShowDescription(true)}
            playerElo={profile.elo}
            onStart={handleStart}
            onStartSandbox={handleStartSandbox}
            onStartTutorial={handleStartTutorial}
            partyName={partyName}
            party={party}
            partySlot={partySlot}
            quickMatch={quickMatch}
            quickMatchSlot={quickMatchSlot}
            partyError={partyError}
            partyConnStatus={partyConnStatus}
            presence={presence}
            initialJoinCode={initialJoinCode}
            onChangePartyName={handleChangePartyName}
            onJoinQuickMatch={handleJoinQuickMatch}
            onCancelQuickMatch={handleCancelQuickMatch}
            onVoteQuickMatchMap={handleVoteQuickMatchMap}
            onCreateParty={handleCreateParty}
            onJoinParty={handleJoinParty}
            onLeaveParty={handleLeaveParty}
            onUpdatePartyRace={handleUpdatePartyRace}
            onUpdatePartyTeam={handleUpdatePartyTeam}
            onTogglePartyReady={handleTogglePartyReady}
            onUpdatePartySettings={handleUpdatePartySettings}
            onStartPartyBattle={handleStartPartyBattle}
          />
        </div>
      )}

      {hud.phase !== 'TITLE_MENU' && (
        <GameHud
          hud={hud}
          engineRef={engineRef}
          minimapRef={minimapRef}
          chatMessages={chatMessages}
          onSendChat={handleSendChat}
          onOpenGuide={handleOpenGuideInGame}
          onOpenSettings={handleOpenSettingsInGame}
          onMenu={handlePause}
          onTogglePause={handleTogglePause}
          onSurrender={handleSurrender}
        />
      )}

      {!showGuide && !showSettings && !showProfile && !showLeaderboard && !showDescription && (
        <MatchModal
          hud={hud}
          isPartyHost={isPartyHost}
          onResume={handleResume}
          onSurrender={handleSurrender}
          onPlayAgain={
            hud.isSandbox ? handleStartSandbox : hud.isTutorial ? handleStartTutorial : handleStart
          }
          onWatchReplay={() => engineRef.current?.startReplay()}
          onReturnToParty={handleReturnToParty}
          onMainMenu={handleMainMenu}
          onOpenGuide={handleOpenGuideInGame}
          onOpenSettings={handleOpenSettingsInGame}
        />
      )}

      <BeastGuideModal
        open={showGuide}
        initialRace={
          hud.phase === 'TITLE_MENU'
            ? playerRace === 'random'
              ? 'insects'
              : playerRace
            : hud.playerRace
        }
        onClose={handleCloseGuide}
      />

      <SettingsModal
        open={showSettings}
        settings={settings}
        onChange={setSettings}
        onReset={() => setSettings({ ...DEFAULT_SETTINGS })}
        onClose={handleCloseSettings}
      />

      <ProfileModal
        open={showProfile}
        profile={profile}
        nameError={profileNameError}
        onClearNameError={() => setProfileNameError(null)}
        onSaveName={handleSaveProfileName}
        onClose={() => {
          setProfileNameError(null);
          setShowProfile(false);
        }}
      />

      <LeaderboardModal
        open={showLeaderboard}
        currentPlayerName={profile.name}
        onClose={() => setShowLeaderboard(false)}
      />

      <DescriptionModal
        open={showDescription}
        onClose={() => setShowDescription(false)}
      />
    </main>
  );
}
