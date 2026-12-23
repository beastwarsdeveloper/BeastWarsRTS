import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, ChevronDown, ChevronUp, Film, Flag, LogOut, MessageSquare, Pause, PawPrint, Play, Send, Settings, Volume2, VolumeX } from 'lucide-react';
import {
  BUILDING_DEFS,
  getBuildingsForRace,
  isVeteranUnit,
  MAPS,
  PLAYER_COLORS,
  RACES,
  UNIT_DEFS,
  UPGRADE_DEFS,
} from '../game/factions';
import { GameEngine } from '../game/engine';
import { ChatChannel, ChatMessage } from '../game/partyTypes';
import { getBuildCategoryIconUrl, getEntityIconUrl } from '../game/pixelSprites';
import { HudSnapshot } from '../game/types';
import { SandboxSidebar } from './SandboxSidebar';
import { TutorialOverlay } from './TutorialOverlay';

interface GameHudProps {
  hud: HudSnapshot;
  engineRef: React.MutableRefObject<GameEngine | null>;
  minimapRef: React.MutableRefObject<HTMLCanvasElement | null>;
  onOpenGuide: () => void;
  onOpenSettings: () => void;
  onMenu: () => void;
  onTogglePause: () => void;
  onSurrender?: () => void;
  chatMessages?: ChatMessage[];
  onSendChat?: (channel: ChatChannel, text: string) => void;
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const GameHud: React.FC<GameHudProps> = ({
  hud,
  engineRef,
  minimapRef,
  onOpenGuide,
  onOpenSettings,
  onMenu,
  onTogglePause,
  onSurrender,
  chatMessages = [],
  onSendChat,
}) => {
  const [hoverTip, setHoverTip] = useState<string | null>(null);
  const [pickedCargoIds, setPickedCargoIds] = useState<number[]>([]);
  const [confirmSurrender, setConfirmSurrender] = useState(false);
  const [chatChannel, setChatChannel] = useState<ChatChannel>('team');
  const [chatDraft, setChatDraft] = useState('');
  const [chatExpanded, setChatExpanded] = useState(true);
  const draggingMinimapRef = useRef<'left' | 'right' | null>(null);
  const chatInputRef = useRef<HTMLInputElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!confirmSurrender) return;
    const timer = window.setTimeout(() => setConfirmSurrender(false), 3500);
    return () => window.clearTimeout(timer);
  }, [confirmSurrender]);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [chatMessages.length, chatExpanded]);

  useEffect(() => {
    if (!hud.isOnline || hud.isReplay || hud.phase !== 'PLAYING') return;
    const onWinKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      setChatExpanded(true);
      requestAnimationFrame(() => {
        chatInputRef.current?.focus();
      });
    };
    window.addEventListener('keydown', onWinKeyDown);
    return () => window.removeEventListener('keydown', onWinKeyDown);
  }, [hud.isOnline, hud.isReplay, hud.phase]);

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = chatDraft.trim();
    if (!trimmed) {
      chatInputRef.current?.blur();
      return;
    }
    onSendChat?.(chatChannel, trimmed);
    setChatDraft('');
  };

  const raceMeta = RACES[hud.playerRace];
  const mapName = MAPS.find((m) => m.id === hud.mapId)?.name ?? 'Green Meadow';
  const berryIconUrl = getEntityIconUrl('berry', 'berry');
  const activeWorkerRace = useMemo(() => {
    if (!hud.isSandbox) return hud.playerRace;
    const worker =
      hud.selectedUnitsSummary.find((u) => UNIT_DEFS[u.defId]?.isWorker && !UNIT_DEFS[u.defId]?.cannotBuild) ??
      hud.selectedUnitsSummary.find((u) => UNIT_DEFS[u.defId]?.isWorker);
    return worker ? UNIT_DEFS[worker.defId].race : hud.playerRace;
  }, [hud.isSandbox, hud.playerRace, hud.selectedUnitsSummary]);
  const raceBuildings = useMemo(
    () => getBuildingsForRace(activeWorkerRace).filter((b) => !b.builtByAbilityOnly),
    [activeWorkerRace]
  );
  const generalBuildings = useMemo(
    () => raceBuildings.filter((b) => (b.buildCategory ?? 'general') === 'general'),
    [raceBuildings]
  );
  const specialBuildings = useMemo(
    () => raceBuildings.filter((b) => (b.buildCategory ?? 'general') === 'special'),
    [raceBuildings]
  );

  const hasHarvestersSelected = useMemo(
    () => hud.selectedUnitsSummary.some((u) => UNIT_DEFS[u.defId]?.isWorker && !UNIT_DEFS[u.defId]?.cannotGather),
    [hud.selectedUnitsSummary]
  );
  const hasBuildersSelected = useMemo(
    () => hud.selectedUnitsSummary.some((u) => UNIT_DEFS[u.defId]?.isWorker && !UNIT_DEFS[u.defId]?.cannotBuild),
    [hud.selectedUnitsSummary]
  );
  const hasBeaverSelected = useMemo(
    () => hud.selectedUnitsSummary.some((u) => u.defId === 'm_beaver'),
    [hud.selectedUnitsSummary]
  );
  const allUnitsStopped = useMemo(
    () =>
      hud.selectedUnitsSummary.length > 0 &&
      hud.selectedUnitsSummary.every((u) => u.order === 'stopped'),
    [hud.selectedUnitsSummary]
  );
  const anyUnitStopped = useMemo(
    () => hud.selectedUnitsSummary.some((u) => u.order === 'stopped'),
    [hud.selectedUnitsSummary]
  );
  const loadedElephants = useMemo(
    () =>
      hud.selectedUnitsSummary.filter(
        (u) => u.defId === 'm_elephant' && (u.cargo?.length ?? 0) > 0
      ),
    [hud.selectedUnitsSummary]
  );
  const allLoadedCargo = useMemo(
    () =>
      loadedElephants.flatMap((el) =>
        (el.cargo ?? []).map((cu) => ({ ...cu, elephantId: el.id }))
      ),
    [loadedElephants]
  );
  const loadedCargoIdSet = useMemo(
    () => new Set(allLoadedCargo.map((c) => c.id)),
    [allLoadedCargo]
  );
  const activePickedCargoIds = useMemo(
    () => pickedCargoIds.filter((id) => loadedCargoIdSet.has(id)),
    [pickedCargoIds, loadedCargoIdSet]
  );
  const catsSelected = useMemo(
    () => hud.selectedUnitsSummary.filter((u) => u.defId === 'i_caterpillar'),
    [hud.selectedUnitsSummary]
  );
  const abilityUnits = useMemo(() => {
    const byDef = new Map<
      string,
      { summary: (typeof hud.selectedUnitsSummary)[number]; def: (typeof UNIT_DEFS)[string] }
    >();
    const ordered = [
      ...catsSelected,
      ...hud.selectedUnitsSummary.filter((u) => u.defId !== 'i_caterpillar'),
    ];
    for (const u of ordered) {
      const def = UNIT_DEFS[u.defId];
      if (def?.abilityKey && !byDef.has(u.defId)) {
        byDef.set(u.defId, { summary: u, def });
      }
    }
    return Array.from(byDef.values());
  }, [hud.selectedUnitsSummary, catsSelected]);

  const handleMinimapPointer = (e: React.MouseEvent<HTMLCanvasElement>, button: number): boolean => {
    const canvas = minimapRef.current;
    const engine = engineRef.current;
    if (!canvas || !engine) return false;
    const rect = canvas.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    if (button === 2) {
      if (hud.isReplay) return false;
      engine.commandMinimapRightClick(nx, ny);
      return false;
    } else {
      return engine.commandMinimapLeftClick(nx, ny);
    }
  };

  const singleUnit = hud.selectedUnitsSummary.length === 1 ? hud.selectedUnitsSummary[0] : null;
  const singleUnitDef = singleUnit ? UNIT_DEFS[singleUnit.defId] : null;
  const selBuilding = hud.selectedBuildingSummary;
  const selBuildingDef = selBuilding ? BUILDING_DEFS[selBuilding.defId] : null;
  const isOwnedBuilding = selBuilding ? (selBuilding.isOwned !== false || hud.isSandbox) : false;

  const supplyNearCap = hud.supplyUsed >= hud.supplyCap;
  const completedSet = useMemo(() => new Set(hud.completedBuildingDefs), [hud.completedBuildingDefs]);

  const isWallOrGateMode =
    (hud.commandMode === 'placeBuilding' &&
      (hud.pendingBuildDefId === 'm_wall' || hud.pendingBuildDefId === 'm_gate')) ||
    (hud.commandMode === 'sandboxSpawn' &&
      hud.sandboxSpawnTarget?.kind === 'building' &&
      (hud.sandboxSpawnTarget.defId === 'm_wall' || hud.sandboxSpawnTarget.defId === 'm_gate'));
  const wallDirLabel = hud.wallOrientation === 'v' ? 'Vertical (N-S)' : 'Horizontal (W-E)';

  const modeBanner =
    hud.commandMode === 'attackMove'
      ? 'Attack / Focus (F): Click target to focus, or ground to Attack-Move · Right-click/Esc cancels'
      : hud.commandMode === 'patrol'
      ? 'Patrol (P): Click destination to patrol & engage · Right-click/Esc cancels'
      : hud.commandMode === 'bigWeb'
      ? 'Big Web (G): Click inside circle to shoot web · Right-click/Esc cancels'
      : hud.commandMode === 'leapAttack'
      ? 'Leap Strike (R): Click enemy unit or building in range · Right-click/Esc cancels'
      : hud.commandMode === 'stinkSpray'
      ? 'Stink Spray (G): Click inside green circle to spray · Right-click/Esc cancels'
      : hud.commandMode === 'silkShield'
      ? 'Silk Shield (R): Click your unshielded building (+200 shield) · Right-click/Esc cancels'
      : hud.commandMode === 'silkTent'
      ? 'Silk Tent (T): Click open ground to pitch shelter · Right-click/Esc cancels'
      : hud.commandMode === 'powderNectar'
      ? 'Powder Nectar (R): Click inside circle (+20% ally HP) · Right-click/Esc cancels'
      : hud.commandMode === 'butterflyDaze'
      ? 'Butterfly Daze (T): Click non-boss enemy to convert 8s · Right-click/Esc cancels'
      : hud.commandMode === 'emergeTunnel'
      ? 'Emerge Exit (R): Click walkable map spot to sprout exit (30s) · Right-click/Esc cancels'
      : hud.commandMode === 'placeBuilding'
      ? isWallOrGateMode
        ? `Place ${BUILDING_DEFS[hud.pendingBuildDefId ?? '']?.name ?? 'Wall'} [${wallDirLabel}] · Drag line · [Tab/B] Rotate · Right-click/Esc cancels`
        : `Place ${BUILDING_DEFS[hud.pendingBuildDefId ?? '']?.name ?? 'Building'} · Shift queues · Right-click/Esc cancels`
      : hud.commandMode === 'deconstructBuilding'
      ? 'Take Apart (+80% berries): Click your building · Right-click/Esc cancels'
      : hud.commandMode === 'sandboxSpawn' && hud.sandboxSpawnTarget
      ? `Sandbox (${hud.sandboxSpawnTarget.team === 0 ? 'Your Team' : 'Enemy Team'}): ${
          isWallOrGateMode ? `Drag line [${wallDirLabel}] · [Tab/B] Rotate` : 'Click ground'
        } for ${(
          hud.sandboxSpawnTarget.kind === 'unit'
            ? UNIT_DEFS[hud.sandboxSpawnTarget.defId]?.name
            : BUILDING_DEFS[hud.sandboxSpawnTarget.defId]?.name
        ) ?? ''} · Right-click/Esc cancels`
      : null;

  return (
    <div className="fixed inset-0 pointer-events-none flex flex-col justify-between z-20 font-sans">
      {/* FLOATING TOP BAR */}
      <div className="flex flex-col items-center pt-2 px-3 gap-1.5">
        {hud.isReplay ? (
          <div className="pointer-events-auto bg-[#211b11]/95 border-2 border-[#c8963c] rounded-lg px-3 py-1.5 flex flex-wrap items-center justify-center gap-2.5 text-xs shadow-xl max-w-full">
            <div className="flex items-center gap-1.5 pr-2 border-r border-[#4e3f23]">
              <Film className="w-3.5 h-3.5 text-[#fbd85d]" />
              <span className="font-bold text-[#fbd85d] tracking-wide whitespace-nowrap">
                REPLAY
              </span>
            </div>

            <button
              type="button"
              onClick={() => engineRef.current?.toggleReplayPlay()}
              className="rounded px-2.5 py-0.5 bg-[#6b471e] hover:bg-[#845826] border border-[#b97d32] text-[#fff6df] text-[11px] font-bold cursor-pointer whitespace-nowrap flex items-center gap-1"
              title="Play / Pause Replay (Space)"
            >
              {hud.replayPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
              {hud.replayPlaying ? 'Pause' : 'Play'}
            </button>

            <div className="flex items-center gap-1 bg-[#14100a] border border-[#4e3f23] rounded p-0.5">
              {[1, 2, 4].map((spd) => {
                const active = (hud.replaySpeed ?? 1) === spd;
                return (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => engineRef.current?.setReplaySpeed(spd)}
                    className={`px-2 py-0.5 rounded text-[11px] font-data font-bold cursor-pointer ${
                      active
                        ? 'bg-[#e8b43c] text-[#1c1306]'
                        : 'text-[#cbbd9b] hover:text-stone-100 hover:bg-[#2a2114]'
                    }`}
                  >
                    {spd}x
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 min-w-[190px] sm:min-w-[260px]">
              <input
                type="range"
                min={0}
                max={Math.max(0.1, hud.replayDuration ?? 0)}
                step={0.1}
                value={Math.min(hud.replayTime ?? 0, Math.max(0.1, hud.replayDuration ?? 0))}
                onChange={(e) => engineRef.current?.seekReplay(Number(e.target.value))}
                className="flex-1 accent-[#e8b43c] cursor-pointer h-1.5"
                title="Scrub Replay Timeline"
              />
              <span className="font-data text-[11px] text-stone-200 whitespace-nowrap">
                {formatTime(hud.replayTime ?? 0)} / {formatTime(hud.replayDuration ?? 0)}
              </span>
            </div>

            <div className="flex items-center gap-1.5 pl-1 border-l border-[#4e3f23]">
              <button
                type="button"
                onClick={onOpenGuide}
                className="text-[#fbd85d] hover:text-amber-200 cursor-pointer"
                title="Beast Guide"
              >
                <BookOpen className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onOpenSettings}
                className="text-[#d6cbb0] hover:text-[#fbd85d] cursor-pointer"
                title="Settings"
              >
                <Settings className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.toggleMute()}
                className="text-[#d6cbb0] hover:text-stone-100 cursor-pointer"
                title={hud.muted ? 'Unmute Audio' : 'Mute Audio'}
              >
                {hud.muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.exitReplay()}
                className="ml-1 rounded px-2.5 py-0.5 bg-[#4f221d] hover:bg-[#6a2d26] border border-[#b85a4a] text-[#ffeae4] text-[11px] font-bold cursor-pointer whitespace-nowrap flex items-center gap-1"
                title="Return to Match Summary (Esc)"
              >
                <LogOut className="w-3 h-3" />
                Exit Replay
              </button>
            </div>
          </div>
        ) : (
          <div className="pointer-events-auto bg-[#211b11]/95 border border-[#7c612b] rounded-lg px-2.5 py-1 flex flex-wrap items-center justify-center gap-2.5 text-xs shadow-lg max-w-full">
            {/* Menu, Pause, Army buttons */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onMenu}
                className="rounded px-2.5 py-0.5 bg-[#6b471e] hover:bg-[#845826] border border-[#b97d32] text-[#fff6df] text-[11px] font-bold cursor-pointer whitespace-nowrap"
                title="Open Match Menu"
              >
                Menu
              </button>
              {!hud.isOnline && (
                <button
                  type="button"
                  onClick={onTogglePause}
                  className="rounded px-2.5 py-0.5 bg-[#6b471e] hover:bg-[#845826] border border-[#b97d32] text-[#fff6df] text-[11px] font-bold cursor-pointer whitespace-nowrap"
                  title="Pause / Resume (Esc)"
                >
                  {hud.phase === 'PAUSED' ? 'Resume' : 'Pause'}
                </button>
              )}
              <button
                type="button"
                data-tutorial-target="btn:army"
                onClick={() => engineRef.current?.uiSelectAllArmy()}
                className="rounded px-2.5 py-0.5 bg-[#6b471e] hover:bg-[#845826] border border-[#b97d32] text-[#fff6df] text-[11px] font-bold cursor-pointer whitespace-nowrap"
                title="Select All Combat Beasts (Q)"
              >
                Army
              </button>
              {hud.isOnline && !hud.isSandbox && !hud.isReplay && onSurrender && (hud.phase === 'PLAYING' || hud.phase === 'PAUSED') && (
                <button
                  type="button"
                  onClick={() => {
                    if (!confirmSurrender) {
                      setConfirmSurrender(true);
                    } else {
                      setConfirmSurrender(false);
                      onSurrender();
                    }
                  }}
                  className={`rounded px-2 py-0.5 border text-[11px] font-bold cursor-pointer whitespace-nowrap inline-flex items-center gap-1 ${
                    confirmSurrender
                      ? 'bg-rose-700 hover:bg-rose-600 border-rose-400 text-white'
                      : 'bg-[#4f221d] hover:bg-[#6a2d26] border-[#b85a4a] text-[#ffeae4]'
                  }`}
                  title={confirmSurrender ? 'Click again to forfeit this match' : 'Surrender Match'}
                >
                  <Flag className="w-3 h-3" />
                  <span>{confirmSurrender ? 'Confirm?' : 'Surrender'}</span>
                </button>
              )}
            </div>

            {/* Player Race */}
            {!hud.isSandbox && (
              <div className="flex items-center gap-1.5 whitespace-nowrap">
                <img
                  src={getEntityIconUrl('unit', raceMeta.workerId, hud.mySlot)}
                  alt={raceMeta.name}
                  className="w-6 h-4 object-contain"
                />
                <span className="font-bold text-stone-100" style={{ color: PLAYER_COLORS[hud.mySlot].lightHex }}>
                  {hud.isOnline && hud.playerNames[hud.mySlot]
                    ? `${hud.playerNames[hud.mySlot]} (${raceMeta.name})`
                    : raceMeta.name}
                </span>
                {hud.isOnline && hud.playerElos?.[hud.mySlot] != null && (
                  <span className="text-[10px] font-data font-bold text-amber-300">
                    {hud.playerElos[hud.mySlot]} Elo
                  </span>
                )}
                <span className="px-1 py-0.2 rounded-xs bg-[#2c2313] border border-[#6b542a] text-[10px] font-data font-bold text-[#fbd85d]">
                  T{hud.myTeam ?? 1}
                </span>
              </div>
            )}

            {/* Berries */}
            <div className="flex items-center gap-1 whitespace-nowrap" title="Berries">
              <img src={berryIconUrl} alt="Berries" className="w-4 h-4" />
              <span className="font-data font-bold text-stone-100">{hud.minerals}</span>
            </div>

            {/* Supply */}
            <div className="flex items-center gap-1 whitespace-nowrap" title="Supply">
              <PawPrint className="w-3.5 h-3.5 text-[#d6cbb0]" />
              <span className={`font-data font-bold ${supplyNearCap ? 'text-rose-400' : 'text-stone-100'}`}>
                {hud.supplyUsed}/{hud.supplyCap}
              </span>
            </div>

            {hud.testMode && (
              <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400 text-[#fbd85d] font-bold text-[10px] tracking-wide whitespace-nowrap">
                TEST MODE
              </span>
            )}

            {hud.isSandbox && (
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400 text-emerald-300 font-bold text-[10px] tracking-wide whitespace-nowrap">
                SANDBOX
              </span>
            )}

            {/* Rivals, Map & Timer */}
            <div className="flex items-center gap-1.5 text-[11px] whitespace-nowrap">
              {hud.isSandbox ? (
                <span className="hidden md:inline text-[#d6cbb0] font-semibold">Open Arena</span>
              ) : (
                <>
                  <span className="text-[#a89c7c]">
                    {hud.rivals.some((r) => r.team === (hud.myTeam ?? 1)) ? '·' : 'vs'}
                  </span>
                  {hud.rivals.map((r, idx) => {
                    const rDiff = r.difficulty ?? hud.difficulty;
                    const rDiffLabel = rDiff.charAt(0).toUpperCase() + rDiff.slice(1);
                    const rAlly = r.team === (hud.myTeam ?? 1);
                    return (
                      <span
                        key={r.id}
                        className={`inline-flex items-center gap-1 font-bold ${!r.alive ? 'line-through opacity-50' : ''}`}
                        style={{ color: PLAYER_COLORS[r.id].lightHex }}
                      >
                        {idx > 0 && <span className="text-[#8e8266]">,</span>}
                        <img
                          src={getEntityIconUrl('unit', RACES[r.race].workerId, r.id)}
                          alt={RACES[r.race].name}
                          className="w-5 h-3.5 object-contain"
                        />
                        <span>
                          {hud.isOnline
                            ? `${r.name ?? PLAYER_COLORS[r.id].name} (${RACES[r.race].name})${r.elo != null ? ` · ${r.elo} Elo` : ''}`
                            : `${RACES[r.race].name} (${rDiffLabel})`}
                        </span>
                        <span
                          className={`px-1 rounded-xs text-[9px] font-data border ${
                            rAlly
                              ? 'bg-emerald-950/80 border-emerald-500/70 text-emerald-300'
                              : 'bg-[#211b11] border-[#5d4a26] text-[#d6cbb0]'
                          }`}
                        >
                          {rAlly ? `T${r.team} Ally` : `T${r.team ?? r.id + 1}`}
                        </span>
                      </span>
                    );
                  })}
                  <span className="text-[#8e8266] hidden md:inline">·</span>
                  <span className="hidden md:inline text-[#d6cbb0] font-semibold">{mapName}</span>
                </>
              )}
              <span className="text-[#8e8266]">·</span>
              <span className="font-data font-semibold text-stone-200">{formatTime(hud.timeElapsed)}</span>
            </div>

            {/* Guide, Settings & Sound */}
            <div className="flex items-center gap-1.5 pl-1 border-l border-[#4e3f23]">
              <button
                type="button"
                onClick={onOpenGuide}
                className="text-[#fbd85d] hover:text-amber-200 cursor-pointer"
                title="Beast Guide"
              >
                <BookOpen className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onOpenSettings}
                className="text-[#d6cbb0] hover:text-[#fbd85d] cursor-pointer"
                title="Settings"
              >
                <Settings className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.toggleMute()}
                className="text-[#d6cbb0] hover:text-stone-100 cursor-pointer"
                title={hud.muted ? 'Unmute Audio' : 'Mute Audio'}
              >
                {hud.muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>
        )}

        {hud.announcement && (
          <div className="bg-gradient-to-r from-[#2c1907]/95 via-[#43260b]/95 to-[#2c1907]/95 border-2 border-[#facc15] rounded-md px-6 py-2 text-base sm:text-lg font-extrabold tracking-wide text-[#fef08a] uppercase shadow-[0_0_24px_rgba(250,204,21,0.45)] animate-pulse">
            {hud.announcement}
          </div>
        )}

        {hud.alertMessage && (
          <div
            className={
              hud.alertMessage.includes('HQ is under attack')
                ? 'bg-[#450a0a]/95 border-2 border-rose-400 rounded px-4 py-1.5 text-sm font-extrabold tracking-wide text-rose-100 uppercase shadow-[0_0_20px_rgba(244,63,94,0.45)] animate-pulse'
                : 'bg-[#231710]/95 border border-[#e8b43c] rounded px-3.5 py-1 text-xs font-bold text-[#fbd85d] shadow-lg'
            }
          >
            {hud.alertMessage}
          </div>
        )}
      </div>

      {/* MATCH START COUNTDOWN (3... 2... 1...) */}
      {hud.phase === 'PLAYING' && !hud.isReplay && ((hud.startCountdown ?? 0) > 0 || hud.showGoBanner) && (
        <div className="pointer-events-none fixed inset-x-0 top-[26%] z-40 flex flex-col items-center justify-center">
          {(hud.startCountdown ?? 0) > 0 ? (
            <div className="flex flex-col items-center px-8 py-4 rounded-xl bg-[#18130b]/90 border-2 border-[#e8b43c] shadow-[0_0_32px_rgba(0,0,0,0.75)]">
              <span className="text-[11px] font-bold uppercase tracking-[0.22em] text-[#cbbd9b] mb-1">
                Battle Starts In
              </span>
              <span className="font-data text-6xl font-extrabold text-[#fef08a] leading-none drop-shadow-[0_3px_10px_rgba(250,204,21,0.45)]">
                {Math.max(1, Math.ceil(hud.startCountdown ?? 0))}
              </span>
            </div>
          ) : (
            <div className="px-8 py-3 rounded-xl bg-[#1c2612]/90 border-2 border-emerald-400 shadow-[0_0_28px_rgba(74,222,128,0.45)]">
              <span className="font-data text-4xl font-extrabold tracking-widest text-emerald-300 uppercase">
                GO!
              </span>
            </div>
          )}
        </div>
      )}

      {hud.isSandbox && !hud.isReplay && hud.phase === 'PLAYING' && (
        <SandboxSidebar hud={hud} engineRef={engineRef} />
      )}

      {/* ONLINE IN-GAME TACTICAL CHAT */}
      {hud.isOnline && !hud.isReplay && hud.phase === 'PLAYING' && (
        <div className="pointer-events-auto fixed left-3 bottom-[158px] w-[310px] sm:w-[356px] z-30 flex flex-col bg-[#1b160d]/92 border border-[#7c612b] rounded-md shadow-xl overflow-hidden">
          <div className="flex items-center justify-between px-2.5 py-1 bg-[#251e12] border-b border-[#4e3f23]">
            <div className="flex items-center gap-1.5">
              <MessageSquare className="w-3.5 h-3.5 text-[#fbd85d]" />
              <span className="text-[11px] font-bold text-[#fbd85d] tracking-wide">
                Tactical Chat
              </span>
              <span className="text-[9px] font-data text-[#b5a98c]">
                (T{hud.myTeam ?? 1})
              </span>
            </div>
            <button
              type="button"
              onClick={() => setChatExpanded((prev) => !prev)}
              className="text-[10px] text-[#cbbd9b] hover:text-stone-100 flex items-center gap-0.5 cursor-pointer"
              title={chatExpanded ? 'Minimize Chat' : 'Expand Chat'}
            >
              {!chatExpanded && chatMessages.length > 0 && (
                <span className="mr-1 px-1 rounded-xs bg-[#3a2f1a] text-[#fbd85d] font-data">
                  {chatMessages.length}
                </span>
              )}
              {chatExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
          </div>

          {chatExpanded && (
            <>
              <div
                ref={chatScrollRef}
                className="max-h-[132px] min-h-[54px] overflow-y-auto px-2.5 py-1.5 space-y-1 text-[11px]"
              >
                {chatMessages.length === 0 ? (
                  <div className="text-[10px] text-[#9e9174] italic">
                    Press Enter to message allies or all players. Tab switches Team / All.
                  </div>
                ) : (
                  chatMessages.map((msg) => {
                    const senderCol = PLAYER_COLORS[msg.senderSlot] ?? PLAYER_COLORS[0];
                    const isTeamMsg = msg.channel === 'team';
                    return (
                      <div key={msg.id} className="leading-snug break-words">
                        <span
                          className={`inline-block mr-1 px-1 rounded-xs text-[9px] font-bold uppercase border ${
                            isTeamMsg
                              ? 'bg-emerald-950/85 border-emerald-500/70 text-emerald-300'
                              : 'bg-amber-950/85 border-amber-500/70 text-amber-300'
                          }`}
                        >
                          {isTeamMsg ? 'Team' : 'All'}
                        </span>
                        <span className="font-bold mr-1" style={{ color: senderCol.lightHex }}>
                          {msg.senderName}
                          {!isTeamMsg ? ` [T${msg.senderTeam}]` : ''}:
                        </span>
                        <span className="text-stone-100">{msg.text}</span>
                      </div>
                    );
                  })
                )}
              </div>

              <form
                onSubmit={handleChatSubmit}
                className="flex items-center gap-1 px-1.5 py-1.5 bg-[#15110a] border-t border-[#3b2f1c]"
              >
                <button
                  type="button"
                  onClick={() => setChatChannel((c) => (c === 'team' ? 'all' : 'team'))}
                  className={`shrink-0 px-1.5 py-1 rounded-xs text-[10px] font-bold uppercase border cursor-pointer ${
                    chatChannel === 'team'
                      ? 'bg-emerald-950 border-emerald-500/80 text-emerald-300 hover:bg-emerald-900/70'
                      : 'bg-amber-950 border-amber-500/80 text-amber-300 hover:bg-amber-900/70'
                  }`}
                  title="Switch chat channel (Tab)"
                >
                  {chatChannel === 'team' ? 'Team' : 'All'}
                </button>
                <input
                  ref={chatInputRef}
                  type="text"
                  maxLength={240}
                  value={chatDraft}
                  onChange={(e) => setChatDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Tab') {
                      e.preventDefault();
                      setChatChannel((c) => (c === 'team' ? 'all' : 'team'));
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setChatDraft('');
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder={chatChannel === 'team' ? 'Message teammates... (Enter)' : 'Message all players... (Enter)'}
                  className="flex-1 min-w-0 bg-[#211b11] border border-[#4e3f23] focus:border-[#e8b43c] rounded-xs px-2 py-1 text-[11px] text-stone-100 placeholder-[#8e8266] outline-none"
                />
                <button
                  type="submit"
                  className="shrink-0 px-2 py-1 rounded-xs bg-[#6b471e] hover:bg-[#845826] border border-[#b97d32] text-[#fff6df] cursor-pointer"
                  title="Send message"
                >
                  <Send className="w-3 h-3" />
                </button>
              </form>
            </>
          )}
        </div>
      )}

      {/* BOTTOM FULL-WIDTH CONSOLE */}
      <div className="pointer-events-auto relative h-[168px] bg-[#211b11] border-t-2 border-[#b88e3d] flex items-stretch gap-2.5 px-2.5 py-2">
        {hud.controlGroups && hud.controlGroups.length > 0 && !hud.isReplay && (
          <div className="absolute bottom-full mb-1.5 left-2.5 flex items-center gap-1 pointer-events-auto">
            {hud.controlGroups.map((cg) => (
              <button
                key={cg.group}
                type="button"
                onClick={() => engineRef.current?.uiSelectControlGroup(cg.group)}
                onDoubleClick={() => engineRef.current?.uiSelectControlGroup(cg.group, true)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  engineRef.current?.uiClearControlGroup(cg.group);
                }}
                className="flex items-center gap-1 px-1.5 py-0.5 bg-[#1d1a10]/95 hover:bg-[#2c2516] border border-[#9c7a36] rounded text-[11px] font-bold text-[#fbd85d] shadow cursor-pointer"
                title={`Group ${cg.group} (${cg.count} unit${cg.count === 1 ? '' : 's'}) · Press ${cg.group} or click to select · Double-click to center · Ctrl/Cmd+${cg.group} to reassign · Right-click to clear`}
              >
                <span className="font-data text-stone-100">{cg.group}</span>
                <img
                  src={getEntityIconUrl('unit', cg.sampleDefId, cg.owner)}
                  alt=""
                  className="w-4 h-3.5 object-contain"
                />
                <span className="font-data text-[10px] text-[#bdb194]">{cg.count}</span>
              </button>
            ))}
          </div>
        )}

        {hoverTip && (
          <div className="absolute bottom-full mb-1.5 right-3 bg-[#1d1a10]/95 border border-[#9c7a36] rounded px-3 py-1 text-xs text-stone-100 shadow-lg pointer-events-none max-w-[min(92vw,760px)] leading-snug">
            {hoverTip}
          </div>
        )}

        {modeBanner && (
          <div className="absolute bottom-full mb-1.5 left-1/2 -translate-x-1/2 bg-[#231d11]/95 border border-[#e8b43c] rounded px-3.5 py-1 text-xs font-bold text-[#fbd85d] pointer-events-none max-w-[min(94vw,860px)] text-center leading-snug shadow-lg">
            {modeBanner}
          </div>
        )}

        {/* 1. LEFT: MINIMAP */}
        <div className="w-[144px] shrink-0 bg-[#120f09] border border-[#4e3f23] rounded p-0.5 flex items-center justify-center">
          <canvas
            ref={minimapRef}
            width={138}
            height={138}
            onContextMenu={(e) => e.preventDefault()}
            onMouseDown={(e) => {
              const consumed = handleMinimapPointer(e, e.button);
              draggingMinimapRef.current = consumed ? null : e.button === 2 ? 'right' : 'left';
            }}
            onMouseMove={(e) => {
              if (draggingMinimapRef.current === 'left') {
                handleMinimapPointer(e, 0);
              }
            }}
            onMouseUp={() => {
              draggingMinimapRef.current = null;
            }}
            onMouseLeave={() => {
              draggingMinimapRef.current = null;
            }}
            className="w-full h-full cursor-crosshair bg-[#0a0f0a] rounded-xs"
          />
        </div>

        {/* 2. CENTER: SELECTION INSPECTOR */}
        <div className="w-[268px] lg:w-[300px] shrink-0 flex flex-col justify-start overflow-y-auto overflow-x-hidden bw-scroll pr-1">
          {singleUnit && singleUnitDef ? (
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <img
                  src={getEntityIconUrl('unit', singleUnit.defId, singleUnit.owner)}
                  alt={singleUnit.name}
                  className="w-9 h-6 object-contain shrink-0"
                />
                <span className="font-bold text-sm text-stone-100 truncate flex items-center gap-1.5">
                  {(hud.isSandbox || hud.isReplay) && (
                    <span
                      className="inline-block w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: PLAYER_COLORS[singleUnit.owner].hex }}
                    />
                  )}
                  <span className="truncate">{singleUnit.name}</span>
                </span>
                {singleUnit.poisoned && (
                  <span className="text-[9px] font-bold px-1 bg-lime-950 text-lime-300 border border-lime-700 rounded">
                    POISON
                  </span>
                )}
                {singleUnit.cloaked && (
                  <span className="text-[9px] font-bold px-1 bg-teal-950 text-teal-300 border border-teal-700 rounded">
                    CLOAK {singleUnit.cloakTimer}s
                  </span>
                )}
                {singleUnit.isBurrowed && (
                  <span className="text-[9px] font-bold px-1 bg-amber-950 text-amber-300 border border-amber-700 rounded">
                    BURROW
                  </span>
                )}
                {singleUnit.defId === 'm_mole' && singleUnit.burrowState === 'burrowing' && (
                  <span className="text-[9px] font-bold px-1 bg-amber-950 text-amber-200 border border-amber-400 rounded">
                    BURROWING {(singleUnit.burrowTimer ?? 0).toFixed(1)}s
                  </span>
                )}
                {(singleUnit.disabledTimer ?? 0) > 0 && (
                  <span className="text-[9px] font-bold px-1 bg-lime-950 text-lime-300 border border-lime-500 rounded">
                    DISABLED {singleUnit.disabledTimer}s
                  </span>
                )}
                {(singleUnit.cocoonTimer ?? 0) > 0 && (
                  <span className="text-[9px] font-bold px-1 bg-amber-950 text-amber-200 border border-amber-400 rounded">
                    COCOON {singleUnit.cocoonTimer}s
                  </span>
                )}
                {(singleUnit.dazedTimer ?? 0) > 0 && (
                  <span className="text-[9px] font-bold px-1 bg-pink-950 text-pink-300 border border-pink-500 rounded">
                    DAZED {singleUnit.dazedTimer}s
                  </span>
                )}
                {(singleUnit.dazeChannelTimer ?? 0) > 0 && (
                  <span className="text-[9px] font-bold px-1 bg-pink-950 text-pink-200 border border-pink-400 rounded">
                    DAZING {(singleUnit.dazeChannelTimer ?? 0).toFixed(1)}s
                  </span>
                )}
                {singleUnit.defId === 'r_tortoise' && singleUnit.siegeState === 'sieged' && (
                  <span className="text-[9px] font-bold px-1 bg-emerald-950 text-emerald-300 border border-emerald-500 rounded-xs">
                    SIEGED (10 ARMOR)
                  </span>
                )}
                {singleUnit.defId === 'r_tortoise' &&
                  (singleUnit.siegeState === 'entering' || singleUnit.siegeState === 'exiting') && (
                    <span className="text-[9px] font-bold px-1 bg-amber-950 text-amber-200 border border-amber-400 rounded-xs">
                      {singleUnit.siegeState === 'entering' ? 'SIEGING' : 'EMERGING'} {(singleUnit.siegeTimer ?? 0).toFixed(1)}s
                    </span>
                  )}
                {isVeteranUnit(singleUnit.defId, singleUnit.kills) && (
                  <span className="text-[9px] font-bold px-1.5 bg-amber-950/90 text-amber-300 border border-amber-400 rounded">
                    👑 VETERAN +15%
                  </span>
                )}
                {singleUnit.nectarBuffed && (
                  <span className="text-[9px] font-bold px-1 bg-yellow-950 text-yellow-300 border border-yellow-600 rounded">
                    +20% HP
                  </span>
                )}
                {singleUnit.order === 'stopped' && (
                  <span className="text-[9px] font-bold px-1 bg-rose-950 text-rose-200 border border-rose-600 rounded">
                    STOPPED
                  </span>
                )}
                {singleUnit.order === 'patrol' && (
                  <span className="text-[9px] font-bold px-1 bg-sky-950 text-sky-200 border border-sky-600 rounded">
                    PATROL
                  </span>
                )}
                {singleUnit.onlyAttackWorkers && (
                  <span className="text-[9px] font-bold px-1 bg-orange-950 text-orange-200 border border-orange-500 rounded">
                    WORKERS ONLY
                  </span>
                )}
              </div>

              <div className="text-xs font-data text-stone-100 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="text-rose-400">
                  ♥ <span className="text-stone-100 font-semibold">{singleUnit.hp}/{singleUnit.maxHp}</span>
                </span>
                {singleUnit.maxShield > 0 && (
                  <span className="text-sky-300">
                    🛡 shield {singleUnit.shield}
                  </span>
                )}
                <span className="text-amber-300">
                  ⚔ <span className="text-stone-100">{singleUnit.attackDamage} {singleUnitDef.displayRange}</span>
                </span>
                {singleUnit.defId === 'r_tortoise' && singleUnit.siegeState === 'sieged' && singleUnit.armor > 0 && (
                  <span className="text-emerald-300 font-bold">
                    · {singleUnit.armor} armor
                  </span>
                )}
                <span className="text-[#cfc4a4]">
                  · speed{' '}
                  {singleUnit.defId === 'r_draco' &&
                  singleUnit.flightTimer > 0 &&
                  (hud.upgrades['r_glide'] ?? 0) > 0
                    ? 3.4
                    : singleUnitDef.displaySpeed}
                </span>
                <span className={isVeteranUnit(singleUnit.defId, singleUnit.kills) ? 'text-amber-300 font-bold' : 'text-rose-200 font-semibold'}>
                  · {isVeteranUnit(singleUnit.defId, singleUnit.kills) ? '👑' : '☠'} {singleUnit.kills}{' '}
                  {singleUnit.kills === 1 ? 'kill' : 'kills'}
                </span>
              </div>

              {singleUnit.defId === 'm_elephant' ? (
                <div className="text-[11px] text-[#b5a98c] leading-snug space-y-0.5">
                  <div className="text-[#fbd85d] font-bold">
                    Platform: {singleUnit.cargoUsedSupply ?? singleUnit.cargo?.length ?? 0}/
                    {singleUnit.cargoCapacity ?? 4} supply
                  </div>
                  <div className="line-clamp-1">{singleUnitDef.shortRole}</div>
                </div>
              ) : singleUnit.defId === 'm_porcupine' ? (
                <div className="text-[11px] text-[#b5a98c] leading-snug space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-amber-200 font-bold">
                      Spikes: {singleUnit.spikes ?? 16}/{singleUnit.maxSpikes ?? 16}
                    </span>
                    {(singleUnit.spikes ?? 16) < (singleUnit.maxSpikes ?? 16) && (
                      <span className="text-[10px] text-lime-300">
                        +1 in{' '}
                        {Math.max(
                          0.1,
                          ((hud.upgrades['m_porcupine_quills'] ?? 0) > 0 ? 5 : 8) -
                            (singleUnit.spikeRegenTimer ?? 0)
                        ).toFixed(1)}
                        s
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-0.5">
                    {Array.from({ length: singleUnit.maxSpikes ?? 16 }).map((_, idx) => (
                      <span
                        key={idx}
                        className={`h-1.5 flex-1 rounded-xs ${
                          idx < (singleUnit.spikes ?? 16) ? 'bg-amber-200' : 'bg-[#3b2f1c]'
                        }`}
                      />
                    ))}
                  </div>
                </div>
              ) : singleUnit.defId === 'i_caterpillar' && (singleUnit.cocoonTimer ?? 0) > 0 ? (
                <div className="pt-0.5 space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-amber-200 font-bold">Metamorphosis Cocoon</span>
                    <span className="font-data text-[#fbd85d]">{singleUnit.cocoonTimer}s</span>
                  </div>
                  <div className="w-full h-2 bg-[#120f09] border border-[#4e3f23]">
                    <div
                      className="h-full bg-amber-300"
                      style={{
                        width: `${Math.max(
                          2,
                          Math.min(
                            100,
                            ((Math.max(1, singleUnit.cocoonMaxTimer ?? 30) - (singleUnit.cocoonTimer ?? 0)) /
                              Math.max(1, singleUnit.cocoonMaxTimer ?? 30)) *
                              100
                          )
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              ) : singleUnit.defId === 'r_tortoise' &&
                (singleUnit.siegeState === 'entering' || singleUnit.siegeState === 'exiting') ? (
                <div className="pt-0.5 space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-emerald-300 font-bold">
                      {singleUnit.siegeState === 'entering' ? 'Entering Shell Siege...' : 'Emerging from Shell...'}
                    </span>
                    <span className="font-data text-[#fbd85d]">{(singleUnit.siegeTimer ?? 0).toFixed(1)}s</span>
                  </div>
                  <div className="w-full h-2 bg-[#120f09] border border-[#4e3f23]">
                    <div
                      className={singleUnit.siegeState === 'entering' ? 'h-full bg-emerald-400' : 'h-full bg-sky-400'}
                      style={{
                        width: `${Math.max(
                          3,
                          Math.min(
                            100,
                            singleUnit.siegeState === 'entering'
                              ? ((2.5 - (singleUnit.siegeTimer ?? 0)) / 2.5) * 100
                              : ((singleUnit.siegeTimer ?? 0) / 2.5) * 100
                          )
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              ) : singleUnit.defId === 'r_tortoise' && singleUnit.siegeState === 'sieged' ? (
                <div className="text-[11px] text-emerald-300 leading-snug line-clamp-1 font-semibold">
                  Shell Siege active: 10 armor, cannot move or attack
                </div>
              ) : singleUnit.defId === 'm_mole' && singleUnit.burrowState === 'burrowing' ? (
                <div className="pt-0.5 space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-amber-300 font-bold">Burrowing underground...</span>
                    <span className="font-data text-[#fbd85d]">{(singleUnit.burrowTimer ?? 0).toFixed(1)}s</span>
                  </div>
                  <div className="w-full h-2 bg-[#120f09] border border-[#4e3f23]">
                    <div
                      className="h-full bg-amber-400"
                      style={{
                        width: `${Math.max(
                          3,
                          Math.min(100, ((3.0 - (singleUnit.burrowTimer ?? 0)) / 3.0) * 100)
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              ) : singleUnit.defId === 'm_mole' && singleUnit.isBurrowed ? (
                <div className="text-[11px] text-amber-300 leading-snug line-clamp-1 font-semibold">
                  Hidden underground — press B to emerge (1.5x ATK)
                </div>
              ) : (
                <div className="text-[11px] text-[#b5a98c] leading-snug line-clamp-1">
                  {singleUnitDef.shortRole}
                </div>
              )}
            </div>
          ) : hud.selectedUnitsSummary.length > 1 ? (
            <div className="h-full flex flex-col gap-1 min-h-0">
              <div className="flex items-center justify-between text-xs shrink-0">
                <span className="font-bold text-stone-100">
                  Selected ({hud.selectedUnitsSummary.length})
                </span>
                <span className="text-[10px] text-[#b5a98c]">Click icon to focus</span>
              </div>
              <div className="grid grid-cols-7 lg:grid-cols-8 gap-1 overflow-y-auto bw-scroll pr-0.5 min-h-0 flex-1 content-start">
                {hud.selectedUnitsSummary.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => engineRef.current?.uiSelectSingleUnit(u.id)}
                    className="bw-slot rounded-xs p-0.5 flex flex-col items-center cursor-pointer"
                    title={`${u.name} (${u.hp}/${u.maxHp})`}
                  >
                    <img
                      src={getEntityIconUrl('unit', u.defId, u.owner)}
                      alt={u.name}
                      className="w-full h-5 object-contain"
                    />
                    <div className="w-full h-1 bg-black mt-0.5">
                      <div className="h-full bg-emerald-500" style={{ width: `${(u.hp / u.maxHp) * 100}%` }} />
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : selBuilding && selBuildingDef ? (
            (() => {
              const ownerCol = PLAYER_COLORS[selBuilding.owner] ?? PLAYER_COLORS[0];
              const hpPct = Math.max(0, Math.min(100, (selBuilding.hp / Math.max(1, selBuilding.maxHp)) * 100));
              const hpBarColor =
                hpPct > 55 ? 'bg-emerald-500' : hpPct > 25 ? 'bg-amber-400' : 'bg-rose-500';
              const shieldPct =
                selBuilding.maxShield > 0
                  ? Math.max(0, Math.min(100, (selBuilding.shield / selBuilding.maxShield) * 100))
                  : 0;
              return (
            <div className="space-y-1">
              <div className="flex items-center gap-1.5">
                <img
                  src={getEntityIconUrl('building', selBuilding.defId, selBuilding.owner, selBuildingDef.tileWidth, selBuildingDef.tileHeight)}
                  alt={selBuilding.name}
                  className="w-6 h-6 object-contain shrink-0"
                />
                {(hud.isSandbox || hud.isReplay || !isOwnedBuilding) && (
                  <span
                    className="w-2.5 h-2.5 rounded-xs shrink-0 border border-black/40"
                    style={{ backgroundColor: ownerCol.hex }}
                    title={selBuilding.ownerName ?? ownerCol.name}
                  />
                )}
                <span className="font-bold text-sm text-stone-100 truncate">
                  {selBuilding.name}
                  {hud.selectedBuildingCount > 1 ? ` (${hud.selectedBuildingCount})` : ''}
                </span>
                {!isOwnedBuilding && (
                  <span
                    className={`ml-auto shrink-0 px-1.5 py-0.2 rounded-xs text-[9px] font-bold uppercase border ${
                      selBuilding.isAlly
                        ? 'bg-emerald-950/90 border-emerald-500/80 text-emerald-300'
                        : 'bg-rose-950/90 border-rose-500/80 text-rose-300'
                    }`}
                  >
                    {selBuilding.isAlly ? `Ally T${selBuilding.team ?? 1}` : `Enemy T${selBuilding.team ?? 1}`}
                  </span>
                )}
              </div>

              <div className="space-y-1">
                <div className="text-xs font-data flex flex-wrap items-center gap-x-2 text-stone-100">
                  <span className="text-rose-400">
                    ♥ <span className="text-stone-100 font-semibold">{selBuilding.hp}/{selBuilding.maxHp}</span>
                  </span>
                  {selBuilding.maxShield > 0 && (
                    <span className="text-sky-300">
                      🛡 {selBuilding.shield}/{selBuilding.maxShield}
                    </span>
                  )}
                  {(isOwnedBuilding || hud.isReplay) && selBuilding.supplyProvided > 0 && (
                    <span className="text-[#cfc4a4]">· +{selBuilding.supplyProvided} supply</span>
                  )}
                  {(isOwnedBuilding || hud.isReplay) && selBuilding.hqWorkerCount !== undefined && (
                    <span
                      className={
                        selBuilding.hqWorkerCount >= (selBuilding.hqMaxWorkers ?? 12)
                          ? 'text-amber-300 font-semibold'
                          : 'text-emerald-300 font-semibold'
                      }
                    >
                      · Workers {selBuilding.hqWorkerCount}/{selBuilding.hqMaxWorkers ?? 12}
                    </span>
                  )}
                </div>

                {/* Building Health & Shield Bar */}
                <div className="space-y-0.5">
                  {selBuilding.maxShield > 0 && (
                    <div className="w-full h-1 bg-[#120f09] border border-[#2c4e5c] rounded-xs overflow-hidden">
                      <div
                        className="h-full bg-sky-400 transition-all duration-150"
                        style={{ width: `${shieldPct}%` }}
                      />
                    </div>
                  )}
                  <div className="w-full h-2 bg-[#120f09] border border-[#4e3f23] rounded-xs overflow-hidden">
                    <div
                      className={`h-full ${hpBarColor} transition-all duration-150`}
                      style={{ width: `${hpPct}%` }}
                    />
                  </div>
                </div>
              </div>

              {!selBuilding.isComplete ? (
                <div className="pt-0.5">
                  <div className="text-[11px] text-[#fbd85d] mb-1">
                    {selBuilding.selfConstructing
                      ? `Emerging Tunnel... ${Math.floor(selBuilding.buildProgress * 100)}% (30s)`
                      : `Building... ${Math.floor(selBuilding.buildProgress * 100)}%`}
                  </div>
                  <div className="w-full h-1.5 bg-[#120f09] border border-[#4e3f23]">
                    <div
                      className={`h-full ${selBuilding.selfConstructing ? 'bg-orange-400' : 'bg-[#e8b43c]'}`}
                      style={{ width: `${selBuilding.buildProgress * 100}%` }}
                    />
                  </div>
                </div>
              ) : !isOwnedBuilding && !hud.isReplay ? (
                <div className="text-[11px] text-[#b5a98c] line-clamp-2 leading-snug pt-0.5">
                  {selBuilding.role}
                </div>
              ) : selBuildingDef.isMonument && !selBuilding.excavateComplete ? (
                <div className="pt-1">
                  <div className="text-[11px] text-[#fbd85d] mb-1">
                    {selBuilding.defId === 'i_amber'
                      ? `Mining Amber... ${Math.floor(selBuilding.excavateProgress * 100)}% (send Workers)`
                      : selBuilding.defId === 'r_excavation'
                      ? `Digging Out... ${Math.floor(selBuilding.excavateProgress * 100)}% (send Geckos)`
                      : `Melting... ${Math.floor(selBuilding.excavateProgress * 100)}%`}
                  </div>
                  <div className="w-full h-2 bg-[#120f09] border border-[#4e3f23]">
                    <div
                      className={`h-full ${selBuilding.defId === 'm_iceberg' ? 'bg-sky-400' : 'bg-amber-400'}`}
                      style={{ width: `${selBuilding.excavateProgress * 100}%` }}
                    />
                  </div>
                </div>
              ) : selBuilding.queue.length > 0 || selBuilding.upgradeQueue.length > 0 ? (
                <div
                  className={
                    selBuilding.queue.length > 0 && selBuilding.upgradeQueue.length > 0
                      ? 'grid grid-cols-2 gap-1.5 items-start pt-0.5'
                      : 'space-y-1 pt-0.5'
                  }
                >
                  {selBuilding.queue.length > 0 && (
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center justify-between gap-1 text-[10px] text-stone-200">
                        <span className="truncate font-semibold">
                          {UNIT_DEFS[selBuilding.queue[0].defId].name}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="font-data text-[#cfc4a4]">
                            {selBuilding.queue[0].remainingTime.toFixed(1)}s
                          </span>
                          {!hud.isReplay && (
                            <button
                              type="button"
                              onClick={() =>
                                engineRef.current?.uiCancelQueueItem(0, 'unit', selBuilding.id)
                              }
                              className="px-1 py-0.2 rounded bg-rose-950/90 hover:bg-rose-800 border border-rose-500/70 text-[9px] font-bold text-rose-200 leading-none cursor-pointer"
                              title={`Cancel ${UNIT_DEFS[selBuilding.queue[0].defId].name} & Refund`}
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="w-full h-1.5 bg-[#120f09] border border-[#4e3f23]">
                        <div
                          className="h-full bg-[#e8b43c]"
                          style={{
                            width: `${
                              ((selBuilding.queue[0].totalTime - selBuilding.queue[0].remainingTime) /
                                selBuilding.queue[0].totalTime) *
                              100
                            }%`,
                          }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {selBuilding.queue.map((item, idx) => (
                          <button
                            key={`u-${idx}`}
                            type="button"
                            disabled={hud.isReplay}
                            onClick={() => {
                              if (!hud.isReplay)
                                engineRef.current?.uiCancelQueueItem(idx, 'unit', selBuilding.id);
                            }}
                            className="px-1.5 py-0.5 bg-[#2e2516] border border-[#5c4926] rounded text-[9px] text-stone-200 hover:border-rose-400 hover:text-rose-200 cursor-pointer disabled:cursor-default shrink-0 leading-tight"
                            title={hud.isReplay ? UNIT_DEFS[item.defId].name : 'Click to Cancel & Refund'}
                          >
                            {idx + 1}. {UNIT_DEFS[item.defId].name.split(' ')[0]}
                            {!hud.isReplay ? ' ×' : ''}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {selBuilding.upgradeQueue.length > 0 && (
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center justify-between gap-1 text-[10px] text-sky-200">
                        <span className="truncate font-semibold">
                          {UPGRADE_DEFS[selBuilding.upgradeQueue[0].defId].name}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="font-data text-sky-300">
                            {selBuilding.upgradeQueue[0].remainingTime.toFixed(1)}s
                          </span>
                          {!hud.isReplay && (
                            <button
                              type="button"
                              onClick={() =>
                                engineRef.current?.uiCancelQueueItem(0, 'upgrade', selBuilding.id)
                              }
                              className="px-1 py-0.2 rounded bg-rose-950/90 hover:bg-rose-800 border border-rose-500/70 text-[9px] font-bold text-rose-200 leading-none cursor-pointer"
                              title={`Cancel ${UPGRADE_DEFS[selBuilding.upgradeQueue[0].defId].name} & Refund`}
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="w-full h-1.5 bg-[#120f09] border border-[#2c4e5c]">
                        <div
                          className="h-full bg-sky-400"
                          style={{
                            width: `${
                              ((selBuilding.upgradeQueue[0].totalTime -
                                selBuilding.upgradeQueue[0].remainingTime) /
                                selBuilding.upgradeQueue[0].totalTime) *
                              100
                            }%`,
                          }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {selBuilding.upgradeQueue.map((item, idx) => (
                          <button
                            key={`g-${idx}`}
                            type="button"
                            disabled={hud.isReplay}
                            onClick={() => {
                              if (!hud.isReplay)
                                engineRef.current?.uiCancelQueueItem(idx, 'upgrade', selBuilding.id);
                            }}
                            className="px-1.5 py-0.5 bg-[#19282e] border border-[#3a6273] rounded text-[9px] text-sky-200 hover:border-rose-400 hover:text-rose-200 cursor-pointer disabled:cursor-default shrink-0 leading-tight"
                            title={
                              hud.isReplay ? UPGRADE_DEFS[item.defId].name : 'Click to Cancel & Refund'
                            }
                          >
                            {idx + 1}. {UPGRADE_DEFS[item.defId].name.split(' ')[0]}
                            {!hud.isReplay ? ' ×' : ''}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : selBuilding.defId === 'r_heatlamp' ? (
                <div className="pt-1 space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className={(selBuilding.heatCooldown ?? 0) > 0 ? 'text-slate-300' : 'text-amber-300'}>
                      {(selBuilding.heatCooldown ?? 0) > 0
                        ? `Recharging (${selBuilding.heatCooldown}s): ${selBuilding.heatPool ?? 0}/${selBuilding.heatMaxPool ?? 200}`
                        : `Heat Reserve: ${selBuilding.heatPool ?? 200}/${selBuilding.heatMaxPool ?? 200}`}
                    </span>
                    <span className="text-[10px] text-[#9e9174]">10/s · +5/s charge</span>
                  </div>
                  <div className="w-full h-2 bg-[#120f09] border border-[#4e3f23]">
                    <div
                      className={`h-full transition-all ${(selBuilding.heatCooldown ?? 0) > 0 ? 'bg-slate-400' : 'bg-amber-400'}`}
                      style={{
                        width: `${((selBuilding.heatPool ?? 200) / (selBuilding.heatMaxPool ?? 200)) * 100}%`,
                      }}
                    />
                  </div>
                </div>
              ) : selBuilding.defId === 'm_sightpost' ? (
                <div className="pt-0.5 space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[#fbd85d] font-bold">
                      Lookout Post ({selBuilding.garrisonUnit ? '1/1' : '0/1'})
                    </span>
                    <span className="text-[10px] text-[#9e9174]">+2.25 range</span>
                  </div>
                  {selBuilding.garrisonUnit ? (
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5 bg-[#261f13] border border-[#5d4a26] rounded px-1.5 py-1">
                        <img
                          src={getEntityIconUrl(
                            'unit',
                            selBuilding.garrisonUnit.defId,
                            selBuilding.garrisonUnit.owner
                          )}
                          alt={selBuilding.garrisonUnit.name}
                          className="w-6 h-5 object-contain shrink-0"
                        />
                        <span className="text-[11px] font-bold text-stone-100 truncate">
                          {selBuilding.garrisonUnit.name}
                        </span>
                        <span className="ml-auto text-[10px] font-data text-emerald-300 shrink-0">
                          {selBuilding.garrisonUnit.hp}/{selBuilding.garrisonUnit.maxHp}
                        </span>
                      </div>
                      {selBuilding.garrisonUnit.defId === 'm_porcupine' && (
                        <div className="flex items-center justify-between text-[10px] text-amber-200 px-0.5">
                          <span className="font-bold">
                            Quills: {selBuilding.garrisonUnit.spikes ?? 16}/{selBuilding.garrisonUnit.maxSpikes ?? 16}
                          </span>
                          {(selBuilding.garrisonUnit.spikes ?? 16) < (selBuilding.garrisonUnit.maxSpikes ?? 16) && (
                            <span className="text-[9px] text-lime-300 font-data">
                              Regrowing ({(hud.upgrades['m_porcupine_quills'] ?? 0) > 0 ? '5s' : '8s'}/quill)
                            </span>
                          )}
                        </div>
                      )}
                      {selBuilding.focusTargetName && (
                        <div className="text-[10px] text-rose-300 font-semibold truncate px-0.5">
                          Focus Target: {selBuilding.focusTargetName} (X to clear)
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-[10px] text-[#b5a98c]">
                      Garrison Monkey/Porcupine to shoot. Right-click enemies to focus.
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-[11px] text-[#b5a98c]">
                  {selBuildingDef.trains && selBuildingDef.trains.length > 0
                    ? `Press 1-${selBuildingDef.trains.length} to queue a unit.`
                    : selBuilding.role}
                </div>
              )}
            </div>
              );
            })()
          ) : (
            <div className="space-y-1">
              <div className="font-bold text-sm text-stone-100">Nothing selected</div>
              <div className="text-[11px] text-[#b5a98c] leading-snug">
                {hud.isReplay
                  ? 'WASD / arrows / minimap: camera · Click to inspect'
                  : 'Drag to select · Right-click: move / attack / gather · F: attack-move · Q: army · E: idle worker · H: base'}
              </div>
            </div>
          )}
        </div>

        {/* 3. RIGHT: COMMAND CARDS OR REPLAY SPECTATOR OVERVIEW */}
        <div className="flex-1 min-w-0 flex items-stretch overflow-y-auto overflow-x-hidden bw-scroll">
          {hud.isReplay ? (
            <div className="w-full flex flex-col justify-between gap-1.5">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2 flex-1">
                {(hud.replayPlayers ?? []).map((rp) => {
                  const rMeta = RACES[rp.race];
                  const col = PLAYER_COLORS[rp.id] ?? PLAYER_COLORS[0];
                  const diffLabel = rp.difficulty
                    ? `${rp.difficulty.charAt(0).toUpperCase()}${rp.difficulty.slice(1)}`
                    : null;
                  const cleanName =
                    rp.name && diffLabel && rp.name.toLowerCase().includes(diffLabel.toLowerCase())
                      ? rp.name.replace(/\s*\([^)]*\)\s*/g, '').trim()
                      : rp.name;
                  return (
                    <button
                      key={rp.id}
                      type="button"
                      onClick={() => engineRef.current?.uiJumpToPlayer(rp.id)}
                      onMouseEnter={() =>
                        setHoverTip(
                          `Click to center camera on ${cleanName ?? col.name} (${rMeta.name}${diffLabel ? ` · ${diffLabel} AI` : ''})`
                        )
                      }
                      onMouseLeave={() => setHoverTip(null)}
                      className={`bw-slot rounded-md px-2.5 py-1.5 flex flex-col justify-between text-left border cursor-pointer hover:border-[#e8b43c] transition-colors ${
                        !rp.alive ? 'opacity-50' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/50"
                            style={{ backgroundColor: col.hex }}
                          />
                          <img
                            src={getEntityIconUrl('unit', rMeta.workerId, rp.id)}
                            alt={rMeta.name}
                            className="w-5 h-3.5 object-contain shrink-0"
                          />
                          <span className="text-[11px] font-bold truncate" style={{ color: col.lightHex }}>
                            {cleanName ?? (diffLabel ? `${col.name} AI` : col.name)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {diffLabel && (
                            <span
                              className={`text-[9px] font-bold uppercase ${
                                rp.difficulty === 'impossible'
                                  ? 'text-rose-300'
                                  : rp.difficulty === 'hard'
                                  ? 'text-amber-300'
                                  : rp.difficulty === 'normal'
                                  ? 'text-sky-300'
                                  : 'text-emerald-300'
                              }`}
                            >
                              {diffLabel}
                            </span>
                          )}
                          {!rp.alive && (
                            <span className="text-[9px] font-bold text-rose-400 uppercase">Out</span>
                          )}
                        </div>
                      </div>
                      <div className="text-[10px] text-[#cbbd9b] truncate">
                        {rMeta.name}
                        {rp.elo != null ? ` · ${rp.elo} Elo` : diffLabel ? ` · ${diffLabel} AI` : ''}
                      </div>
                      <div className="flex items-center justify-between text-[11px] font-data text-stone-100">
                        <span className="flex items-center gap-1">
                          <img src={berryIconUrl} alt="b" className="w-3 h-3" />
                          {rp.minerals}
                        </span>
                        <span className="flex items-center gap-1 text-[#d6cbb0]">
                          <PawPrint className="w-3 h-3" />
                          {rp.supplyUsed}/{rp.supplyCap}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
              <div className="text-[10px] text-[#a89c7c] flex items-center justify-end px-0.5">
                <span>Click player to jump camera · Space: Play/Pause · Esc: Exit</span>
              </div>
            </div>
          ) : hasHarvestersSelected && !hasBuildersSelected ? (
            <div className="w-full flex items-stretch gap-2 min-w-0">
              <button
                type="button"
                onClick={() => engineRef.current?.uiUnitOrder('gatherNearest')}
                onMouseEnter={() => setHoverTip('[G] Gather nearest berries')}
                onMouseLeave={() => setHoverTip(null)}
                className="relative w-32 min-h-0 overflow-hidden bg-[#342a18] hover:bg-[#42351f] border border-[#6e562b] rounded-md px-2 py-2 flex flex-col items-center justify-center text-center cursor-pointer"
              >
                <span className="absolute top-1 right-1.5 text-[9px] font-data font-bold text-[#fbd85d]">
                  G
                </span>
                <div className="text-xs font-bold text-stone-100 leading-tight">Gather</div>
                <div className="text-[10px] text-[#b5a98c] leading-tight mt-0.5">Nearest berries</div>
              </button>

              <button
                type="button"
                onClick={() => engineRef.current?.uiUnitOrder('patrol')}
                onMouseEnter={() => setHoverTip('[P] Patrol between current spot and destination')}
                onMouseLeave={() => setHoverTip(null)}
                className={`relative w-32 min-h-0 overflow-hidden border rounded-md px-2 py-2 flex flex-col items-center justify-center text-center cursor-pointer ${
                  hud.commandMode === 'patrol'
                    ? 'bg-[#46371c] border-[#fbd85d]'
                    : 'bg-[#342a18] hover:bg-[#42351f] border-[#6e562b]'
                }`}
              >
                <span className="absolute top-1 right-1.5 text-[9px] font-data font-bold text-[#fbd85d]">
                  P
                </span>
                <div className="text-xs font-bold text-sky-200 leading-tight">Patrol</div>
                <div className="text-[10px] text-[#b5a98c] leading-tight mt-0.5">Guard route</div>
              </button>

              <button
                type="button"
                onClick={() => engineRef.current?.uiUnitOrder('stop')}
                onMouseEnter={() =>
                  setHoverTip(
                    allUnitsStopped
                      ? '[X] Resume standing guard'
                      : '[X] Stop & stand still until ordered'
                  )
                }
                onMouseLeave={() => setHoverTip(null)}
                className={`relative w-32 min-h-0 overflow-hidden border rounded-md px-2 py-2 flex flex-col items-center justify-center text-center cursor-pointer ${
                  allUnitsStopped
                    ? 'bg-[#472121] hover:bg-[#592929] border-rose-400'
                    : anyUnitStopped
                    ? 'bg-[#3d251d] hover:bg-[#4a2d23] border-amber-400'
                    : 'bg-[#342a18] hover:bg-[#42351f] border-[#6e562b]'
                }`}
              >
                <span className="absolute top-1 right-1.5 text-[9px] font-data font-bold text-[#fbd85d]">
                  X
                </span>
                <div className="text-xs font-bold text-stone-100 leading-tight">
                  {allUnitsStopped ? 'Stopped' : 'Stop'}
                </div>
                <div className="text-[10px] text-[#b5a98c] leading-tight mt-0.5">
                  {allUnitsStopped ? 'Halted' : 'Halt orders'}
                </div>
              </button>
            </div>
          ) : hasBuildersSelected ? (
            (() => {
              const activeBuildOwner = hud.isSandbox
                ? (hud.selectedUnitsSummary[0]?.owner ?? hud.mySlot)
                : hud.mySlot;
              const buildMenuCategory = hud.buildMenuCategory ?? null;

              if (buildMenuCategory === null) {
                return (
                  <div className="w-full h-full flex items-stretch gap-2 min-w-0">
                    {/* Gather Card (only shown when a harvester unit is also in selection) */}
                    {hasHarvestersSelected && (
                      <button
                        type="button"
                        onClick={() => engineRef.current?.uiUnitOrder('gatherNearest')}
                        onMouseEnter={() => setHoverTip('[G] Gather nearest berries')}
                        onMouseLeave={() => setHoverTip(null)}
                        className="relative flex-1 min-w-0 max-w-[140px] min-h-0 h-full overflow-hidden bg-[#342a18] hover:bg-[#42351f] border border-[#6e562b] rounded-md px-2 py-1.5 flex flex-col items-center justify-center text-center cursor-pointer"
                      >
                        <span className="absolute top-1 right-1.5 text-[9px] font-data font-bold text-[#fbd85d]">
                          G
                        </span>
                        <div className="text-xs font-bold text-stone-100 leading-tight">Gather</div>
                        <div className="text-[10px] text-[#b5a98c] leading-tight mt-0.5">Nearest</div>
                      </button>
                    )}

                    {/* Patrol Card */}
                    <button
                      type="button"
                      onClick={() => engineRef.current?.uiUnitOrder('patrol')}
                      onMouseEnter={() => setHoverTip('[P] Patrol between current spot and destination')}
                      onMouseLeave={() => setHoverTip(null)}
                      className={`relative flex-1 min-w-0 max-w-[140px] min-h-0 h-full overflow-hidden border rounded-md px-2 py-1.5 flex flex-col items-center justify-center text-center cursor-pointer ${
                        hud.commandMode === 'patrol'
                          ? 'bg-[#46371c] border-[#fbd85d]'
                          : 'bg-[#342a18] hover:bg-[#42351f] border-[#6e562b]'
                      }`}
                    >
                      <span className="absolute top-1 right-1.5 text-[9px] font-data font-bold text-[#fbd85d]">
                        P
                      </span>
                      <div className="text-xs font-bold text-sky-200 leading-tight">Patrol</div>
                      <div className="text-[10px] text-[#b5a98c] leading-tight mt-0.5">Guard</div>
                    </button>

                    {/* Stop Card */}
                    <button
                      type="button"
                      onClick={() => engineRef.current?.uiUnitOrder('stop')}
                      onMouseEnter={() =>
                        setHoverTip(
                          allUnitsStopped
                            ? '[X] Resume standing guard'
                            : '[X] Stop & stand still until ordered'
                        )
                      }
                      onMouseLeave={() => setHoverTip(null)}
                      className={`relative flex-1 min-w-0 max-w-[140px] min-h-0 h-full overflow-hidden border rounded-md px-2 py-1.5 flex flex-col items-center justify-center text-center cursor-pointer ${
                        allUnitsStopped
                          ? 'bg-[#472121] hover:bg-[#592929] border-rose-400'
                          : anyUnitStopped
                          ? 'bg-[#3d251d] hover:bg-[#4a2d23] border-amber-400'
                          : 'bg-[#342a18] hover:bg-[#42351f] border-[#6e562b]'
                      }`}
                    >
                      <span className="absolute top-1 right-1.5 text-[9px] font-data font-bold text-[#fbd85d]">
                        X
                      </span>
                      <div className="text-xs font-bold text-stone-100 leading-tight">
                        {allUnitsStopped ? 'Stopped' : 'Stop'}
                      </div>
                      <div className="text-[10px] text-[#b5a98c] leading-tight mt-0.5">
                        {allUnitsStopped ? 'Halted' : 'Halt'}
                      </div>
                    </button>

                    {/* General Buildings Button */}
                    <button
                      type="button"
                      data-tutorial-target="menu:general"
                      onClick={() => engineRef.current?.uiOpenBuildMenu('general')}
                      onMouseEnter={() => setHoverTip('[B] General Buildings')}
                      onMouseLeave={() => setHoverTip(null)}
                      className="relative flex-1 min-w-0 max-w-[152px] min-h-0 h-full overflow-hidden bg-[#2e2516] hover:bg-[#3e311d] border border-[#7c612b] hover:border-[#e8b43c] rounded-md px-2 py-1.5 flex flex-col items-center justify-center text-center cursor-pointer transition-colors"
                    >
                      <span className="absolute top-1 right-1.5 text-[9px] font-data font-bold text-[#fbd85d]">
                        B
                      </span>
                      <img
                        src={getBuildCategoryIconUrl(activeWorkerRace, 'general', activeBuildOwner)}
                        alt="General Buildings"
                        className="w-10 h-10 object-contain shrink-0"
                      />
                      <div className="text-[11px] font-bold text-[#fef3c7] leading-tight mt-0.5 truncate w-full">
                        General
                      </div>
                      <div className="text-[9px] text-[#cbbd9b] leading-tight truncate w-full">
                        Buildings
                      </div>
                    </button>

                    {/* Special Buildings Button */}
                    <button
                      type="button"
                      onClick={() => engineRef.current?.uiOpenBuildMenu('special')}
                      onMouseEnter={() => setHoverTip('[V] Special Buildings')}
                      onMouseLeave={() => setHoverTip(null)}
                      className="relative flex-1 min-w-0 max-w-[152px] min-h-0 h-full overflow-hidden bg-[#282115] hover:bg-[#382d1b] border border-[#8e6d2c] hover:border-[#fbd85d] rounded-md px-2 py-1.5 flex flex-col items-center justify-center text-center cursor-pointer transition-colors"
                    >
                      <span className="absolute top-1 right-1.5 text-[9px] font-data font-bold text-[#fbd85d]">
                        V
                      </span>
                      <img
                        src={getBuildCategoryIconUrl(activeWorkerRace, 'special', activeBuildOwner)}
                        alt="Special Buildings"
                        className="w-10 h-10 object-contain shrink-0"
                      />
                      <div className="text-[11px] font-bold text-[#fde68a] leading-tight mt-0.5 truncate w-full">
                        Special
                      </div>
                      <div className="text-[9px] text-[#cbbd9b] leading-tight truncate w-full">
                        Buildings
                      </div>
                    </button>

                    {/* Beaver Special Button */}
                    {hasBeaverSelected && (
                      <button
                        type="button"
                        onClick={() => engineRef.current?.uiSetCommandMode('deconstructBuilding')}
                        onMouseEnter={() => setHoverTip('[N] Take apart a building (+80% berries)')}
                        onMouseLeave={() => setHoverTip(null)}
                        className={`relative flex-1 min-w-0 max-w-[140px] min-h-0 h-full overflow-hidden rounded-md px-2 py-1.5 flex flex-col items-center justify-center text-center border cursor-pointer ${
                          hud.commandMode === 'deconstructBuilding'
                            ? 'bg-[#46371c] border-[#fbd85d]'
                            : 'bg-[#2e2516] hover:bg-[#3c301c] border-[#5d4a26]'
                        }`}
                      >
                        <span className="absolute top-1 right-1.5 text-[9px] font-data font-bold text-[#fbd85d]">
                          N
                        </span>
                        <div className="text-xs font-bold text-stone-100 leading-tight">Take Apart</div>
                        <div className="text-[10px] text-[#b5a98c] leading-tight mt-0.5">80% back</div>
                      </button>
                    )}
                  </div>
                );
              }

              const categoryBuildings =
                buildMenuCategory === 'general' ? generalBuildings : specialBuildings;
              const totalSubCards = 1 + categoryBuildings.length;
              const subGridClass =
                totalSubCards <= 5
                  ? 'grid-cols-5 grid-rows-1 gap-2'
                  : totalSubCards <= 8
                  ? 'grid-cols-4 grid-rows-2 auto-rows-fr gap-1.5'
                  : 'grid-cols-5 grid-rows-2 auto-rows-fr gap-1.5';

              return (
                <div className={`w-full h-full grid ${subGridClass}`}>
                  {/* Back Button */}
                  <button
                    type="button"
                    onClick={() => engineRef.current?.uiOpenBuildMenu(null)}
                    onMouseEnter={() => setHoverTip('[Esc] Back to worker commands')}
                    onMouseLeave={() => setHoverTip(null)}
                    className="relative min-h-0 h-full overflow-hidden bg-[#261e12] hover:bg-[#352a19] border border-[#6e562b] hover:border-[#e8b43c] rounded-md px-1.5 py-1 flex flex-col items-center justify-center text-center cursor-pointer"
                  >
                    <span className="absolute top-0.5 right-1 text-[8px] font-data font-bold text-[#cbbd9b]">
                      Esc
                    </span>
                    <ArrowLeft className="w-4 h-4 text-[#fbd85d] shrink-0" />
                    <div className="text-[11px] font-bold text-[#fef3c7] leading-tight mt-0.5">Back</div>
                    <div className="text-[9px] text-[#b5a98c] leading-tight">
                      {buildMenuCategory === 'general' ? 'General' : 'Special'}
                    </div>
                  </button>

                  {/* Filtered Race Buildings */}
                  {categoryBuildings.map((bdef) => {
                    const missingReq = bdef.requires && !completedSet.has(bdef.requires);
                    const missingBeaver = Boolean(bdef.requiresBeaver && !hasBeaverSelected);
                    const tooPoor = hud.minerals < bdef.mineralCost;
                    const disabled = Boolean(missingReq || missingBeaver);
                    const selectedBuild =
                      hud.commandMode === 'placeBuilding' && hud.pendingBuildDefId === bdef.id;
                    return (
                      <button
                        key={bdef.id}
                        type="button"
                        data-tutorial-target={`build:${bdef.id}`}
                        disabled={disabled}
                        onClick={() => engineRef.current?.uiSetCommandMode('placeBuilding', bdef.id)}
                        onMouseEnter={() =>
                          setHoverTip(
                            `[${bdef.hotkey}] ${bdef.name} (${bdef.mineralCost}b) — ${bdef.role}${
                              missingReq ? ` · Needs ${BUILDING_DEFS[bdef.requires!].name}` : ''
                            }${missingBeaver ? ' · Needs Beaver' : ''}`
                          )
                        }
                        onMouseLeave={() => setHoverTip(null)}
                        className={`relative min-h-0 h-full overflow-hidden rounded-md px-1 py-0.5 flex flex-col items-center justify-center text-center border cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                          selectedBuild
                            ? 'bg-[#46371c] border-[#fbd85d]'
                            : 'bg-[#2e2516] hover:bg-[#3c301c] border-[#5d4a26]'
                        }`}
                      >
                        <span className="absolute top-0.5 right-1 text-[8px] font-data font-bold text-[#fbd85d]">
                          {bdef.hotkey}
                        </span>
                        <img
                          src={getEntityIconUrl(
                            'building',
                            bdef.id,
                            activeBuildOwner,
                            bdef.tileWidth,
                            bdef.tileHeight
                          )}
                          alt={bdef.name}
                          className="w-7 h-5 object-contain shrink-0"
                        />
                        <div className="text-[10px] font-bold text-stone-100 truncate w-full leading-tight mt-0.5">
                          {bdef.name}
                        </div>
                        {missingReq ? (
                          <div className="text-[8px] text-[#b5a98c] truncate w-full leading-tight">
                            needs {BUILDING_DEFS[bdef.requires!].name}
                          </div>
                        ) : (
                          <div
                            className={`text-[10px] font-data leading-tight ${
                              tooPoor ? 'text-rose-300' : 'text-[#e5dcc5]'
                            }`}
                          >
                            {bdef.mineralCost}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              );
            })()
          ) : hud.selectedUnitsSummary.length > 0 ? (
            (() => {
              const canAnySelectedAttack = hud.selectedUnitsSummary.some(
                (u) => UNIT_DEFS[u.defId]?.attackDamage > 0
              );
              const abilityCardCount = abilityUnits.reduce(
                (sum, item) => sum + 1 + (item.def.ability2Key && item.def.ability2Name ? 1 : 0),
                0
              );
              const totalUnitCards =
                (canAnySelectedAttack ? 1 : 0) +
                3 +
                abilityCardCount +
                (catsSelected.length > 0 ? 1 : 0);
              const useTwoRowGrid = loadedElephants.length === 0 && totalUnitCards >= 5;
              const unitGridColsClass =
                totalUnitCards > 8 ? 'grid-cols-5' : totalUnitCards > 6 ? 'grid-cols-4' : 'grid-cols-3';
              const readyMorphCat = catsSelected.find((u) => (u.cocoonTimer ?? 0) <= 0);
              const cocooningCat = catsSelected.find((u) => (u.cocoonTimer ?? 0) > 0);
              const hasMorphUpgrade = hud.isSandbox || (hud.upgrades['i_metamorphosis'] ?? 0) > 0;
              const morphTooPoor = !hud.isSandbox && hud.minerals < 80;
              const orderBtnClass = useTwoRowGrid
                ? 'px-2 py-1'
                : loadedElephants.length > 0
                ? 'px-1.5 py-1'
                : 'flex-1 min-w-0 max-w-[122px] px-2 py-2';

              const orderButtons = (
                <>
                  {canAnySelectedAttack && (
                    <button
                      type="button"
                      data-tutorial-target="btn:attackMove"
                      onClick={() => engineRef.current?.uiUnitOrder('attackMove')}
                      onMouseEnter={() =>
                        setHoverTip('[F] Click target to focus (incl. own), or ground to Attack-Move')
                      }
                      onMouseLeave={() => setHoverTip(null)}
                      className={`${orderBtnClass} overflow-hidden rounded-md flex flex-col items-center justify-center text-center border cursor-pointer ${
                        hud.commandMode === 'attackMove'
                          ? 'bg-[#46371c] border-[#fbd85d]'
                          : 'bg-[#2e2516] hover:bg-[#3c301c] border-[#5d4a26]'
                      }`}
                    >
                      <span className="text-xs font-bold text-rose-300 leading-tight truncate w-full">Attack-Move</span>
                      <span className="text-[10px] text-[#b5a98c] mt-0.5 leading-tight truncate w-full">Hotkey: F</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => engineRef.current?.uiUnitOrder('patrol')}
                    onMouseEnter={() =>
                      setHoverTip('[P] Patrol & engage enemies along route')
                    }
                    onMouseLeave={() => setHoverTip(null)}
                    className={`${orderBtnClass} overflow-hidden rounded-md flex flex-col items-center justify-center text-center border cursor-pointer ${
                      hud.commandMode === 'patrol'
                        ? 'bg-[#46371c] border-[#fbd85d]'
                        : 'bg-[#2e2516] hover:bg-[#3c301c] border-[#5d4a26]'
                    }`}
                  >
                    <span className="text-xs font-bold text-sky-300 leading-tight truncate w-full">Patrol</span>
                    <span className="text-[10px] text-[#b5a98c] mt-0.5 leading-tight truncate w-full">Hotkey: P</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => engineRef.current?.uiUnitOrder('hold')}
                    onMouseEnter={() => setHoverTip('[V] Hold position & guard spot')}
                    onMouseLeave={() => setHoverTip(null)}
                    className={`${orderBtnClass} overflow-hidden rounded-md bg-[#2e2516] hover:bg-[#3c301c] border border-[#5d4a26] flex flex-col items-center justify-center text-center cursor-pointer`}
                  >
                    <span className="text-xs font-bold text-[#fbd85d] leading-tight truncate w-full">Hold</span>
                    <span className="text-[10px] text-[#b5a98c] mt-0.5 leading-tight truncate w-full">Hotkey: V</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => engineRef.current?.uiUnitOrder('stop')}
                    onMouseEnter={() =>
                      setHoverTip(
                        allUnitsStopped
                          ? '[X] Resume auto-attack'
                          : '[X] Stop & stand still (no auto-attack)'
                      )
                    }
                    onMouseLeave={() => setHoverTip(null)}
                    className={`${orderBtnClass} overflow-hidden rounded-md border flex flex-col items-center justify-center text-center cursor-pointer ${
                      allUnitsStopped
                        ? 'bg-[#472121] hover:bg-[#592929] border-rose-400'
                        : anyUnitStopped
                        ? 'bg-[#3d251d] hover:bg-[#4a2d23] border-amber-400'
                        : 'bg-[#2e2516] hover:bg-[#3c301c] border-[#5d4a26]'
                    }`}
                  >
                    <span className="text-xs font-bold text-stone-100 leading-tight truncate w-full">
                      {allUnitsStopped ? 'Stopped' : 'Stop'}
                    </span>
                    <span className="text-[10px] text-[#b5a98c] mt-0.5 leading-tight truncate w-full">Hotkey: X</span>
                  </button>
                </>
              );

              return (
                <div
                  className={
                    useTwoRowGrid
                      ? `w-full grid ${unitGridColsClass} ${
                          totalUnitCards > 8 ? 'auto-rows-min' : 'grid-rows-2'
                        } gap-1.5 min-w-0`
                      : 'w-full flex items-stretch gap-2 min-w-0'
                  }
                >
                  {loadedElephants.length > 0 ? (
                    <div className="grid grid-cols-2 grid-rows-2 gap-1 w-44 shrink-0">
                      {orderButtons}
                    </div>
                  ) : (
                    orderButtons
                  )}

                  {loadedElephants.length > 0 && (
                    <div className="flex items-stretch gap-2 flex-1 min-w-0">
                      <div className="flex flex-col gap-1 shrink-0 w-32">
                        <button
                          type="button"
                          onClick={() => {
                            const elIds = loadedElephants.map((e) => e.id);
                            if (activePickedCargoIds.length > 0) {
                              engineRef.current?.uiUnloadElephant(elIds, activePickedCargoIds);
                              setPickedCargoIds([]);
                            } else {
                              engineRef.current?.uiUnloadElephant(elIds);
                            }
                          }}
                          onMouseEnter={() =>
                            setHoverTip(
                              activePickedCargoIds.length > 0
                                ? `Unload Selected (${activePickedCargoIds.length}) off War Elephant platform`
                                : 'Unload All (U): Drop all riding units off War Elephant platform'
                            )
                          }
                          onMouseLeave={() => setHoverTip(null)}
                          className="flex-1 rounded-md px-2 py-1 bg-[#3b2a14] hover:bg-[#4e381a] border border-[#e8b43c] flex flex-col items-center justify-center text-center cursor-pointer"
                        >
                          <span className="text-xs font-bold text-[#fbd85d] leading-tight">
                            {activePickedCargoIds.length > 0
                              ? `Unload (${activePickedCargoIds.length})`
                              : 'Unload All (U)'}
                          </span>
                          <span className="text-[9px] text-[#d6cbb0] leading-tight mt-0.5">
                            {activePickedCargoIds.length > 0
                              ? 'Selected riders'
                              : `${allLoadedCargo.length} on platform`}
                          </span>
                        </button>
                        {activePickedCargoIds.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              engineRef.current?.uiUnloadElephant(loadedElephants.map((e) => e.id));
                              setPickedCargoIds([]);
                            }}
                            className="rounded px-2 py-0.5 bg-[#2a2012] hover:bg-[#3a2c19] border border-[#7c612b] text-[10px] font-bold text-stone-200 cursor-pointer"
                          >
                            Unload All (U)
                          </button>
                        )}
                      </div>

                      <div className="flex-1 min-w-0 bg-[#17130c] border border-[#5d4a26] rounded-md p-1.5 flex flex-col gap-1 overflow-hidden">
                        <div className="flex items-center justify-between text-[10px] leading-none shrink-0">
                          <span className="font-bold text-[#fbd85d]">
                            Platform (
                            {loadedElephants.length === 1
                              ? `${loadedElephants[0].cargoUsedSupply ?? allLoadedCargo.length}/${loadedElephants[0].cargoCapacity ?? 4} supply`
                              : `${allLoadedCargo.length} riders`}
                            )
                          </span>
                          <div className="flex items-center gap-1.5 text-[9px]">
                            <button
                              type="button"
                              onClick={() => setPickedCargoIds(allLoadedCargo.map((c) => c.id))}
                              className="text-[#d6cbb0] hover:text-[#fbd85d] cursor-pointer"
                            >
                              All
                            </button>
                            <span className="text-[#5d4a26]">·</span>
                            <button
                              type="button"
                              onClick={() => setPickedCargoIds([])}
                              className="text-[#d6cbb0] hover:text-[#fbd85d] cursor-pointer"
                            >
                              Clear
                            </button>
                            <span className="hidden xl:inline text-[#9e9174]">· Click pick / 2x drop</span>
                          </div>
                        </div>
                        <div
                          className={`grid gap-1 overflow-y-auto bw-scroll min-h-0 flex-1 content-start ${
                            allLoadedCargo.length > 10 ? 'grid-cols-8' : 'grid-cols-5'
                          }`}
                        >
                          {allLoadedCargo.map((cu) => {
                            const isPicked = activePickedCargoIds.includes(cu.id);
                            return (
                              <button
                                key={cu.id}
                                type="button"
                                onClick={() =>
                                  setPickedCargoIds((prev) =>
                                    prev.includes(cu.id)
                                      ? prev.filter((id) => id !== cu.id)
                                      : [...prev, cu.id]
                                  )
                                }
                                onDoubleClick={() => {
                                  engineRef.current?.uiUnloadElephant([cu.elephantId], [cu.id]);
                                  setPickedCargoIds((prev) => prev.filter((id) => id !== cu.id));
                                }}
                                onMouseEnter={() =>
                                  setHoverTip(
                                    `${cu.name} (${cu.hp}/${cu.maxHp}) — Click to pick for unload, double-click to drop immediately`
                                  )
                                }
                                onMouseLeave={() => setHoverTip(null)}
                                className={`rounded-xs p-0.5 flex flex-col items-center cursor-pointer border transition-colors ${
                                  isPicked
                                    ? 'bg-[#46371c] border-[#fbd85d]'
                                    : 'bg-[#261e12] hover:bg-[#342919] border-[#4e3f23]'
                                }`}
                              >
                                <img
                                  src={getEntityIconUrl('unit', cu.defId, cu.owner)}
                                  alt={cu.name}
                                  className="w-full h-5 object-contain"
                                />
                                <div className="w-full h-1 bg-black mt-0.5">
                                  <div
                                    className="h-full bg-emerald-500"
                                    style={{ width: `${(cu.hp / cu.maxHp) * 100}%` }}
                                  />
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}

                  {abilityUnits.map((abilityUnit) => {
                    const hasSecondAbility = Boolean(
                      abilityUnit.def.ability2Key && abilityUnit.def.ability2Name
                    );
                    const sameTypeUnits = hud.selectedUnitsSummary.filter(
                      (u) => u.defId === abilityUnit.def.id
                    );
                    const cloakedChameleons =
                      abilityUnit.def.id === 'r_chameleon'
                        ? sameTypeUnits.filter((u) => u.cloaked)
                        : [];
                    const isCloakedChameleon = cloakedChameleons.length > 0;
                    const maxCloak = (hud.upgrades['r_camo'] ?? 0) > 0 ? 26 : 14;
                    const cloakLeft = isCloakedChameleon
                      ? Math.max(...cloakedChameleons.map((u) => u.cloakTimer))
                      : 0;
                    const cloakPct = Math.max(0, Math.min(100, (cloakLeft / maxCloak) * 100));

                    const flyingDracos =
                      abilityUnit.def.id === 'r_draco'
                        ? sameTypeUnits.filter((u) => u.flightTimer > 0)
                        : [];
                    const isFlyingDraco = flyingDracos.length > 0;
                    const flightLeft = isFlyingDraco
                      ? Math.max(...flyingDracos.map((u) => u.flightTimer))
                      : 0;
                    const flightPct = Math.max(0, Math.min(100, (flightLeft / 10) * 100));

                    const burrowedMoles =
                      abilityUnit.def.id === 'm_mole'
                        ? sameTypeUnits.filter((u) => u.isBurrowed)
                        : [];
                    const burrowingMoles =
                      abilityUnit.def.id === 'm_mole'
                        ? sameTypeUnits.filter((u) => u.burrowState === 'burrowing')
                        : [];
                    const isBurrowedMole = burrowedMoles.length > 0;
                    const isBurrowingMole = !isBurrowedMole && burrowingMoles.length > 0;
                    const moleBurrowLeft = isBurrowingMole
                      ? Math.max(...burrowingMoles.map((u) => u.burrowTimer ?? 0))
                      : 0;
                    const tortoises =
                      abilityUnit.def.id === 'r_tortoise' ? sameTypeUnits : [];
                    const isTortoiseUnit = tortoises.length > 0;
                    const anyTortoiseUnsieged = tortoises.some(
                      (u) => !u.siegeState || u.siegeState === 'none' || u.siegeState === 'exiting'
                    );
                    const tortoiseSieged =
                      isTortoiseUnit &&
                      !anyTortoiseUnsieged &&
                      tortoises.some((u) => u.siegeState === 'sieged');
                    const tortoiseEntering =
                      isTortoiseUnit &&
                      !anyTortoiseUnsieged &&
                      tortoises.some((u) => u.siegeState === 'entering');
                    const tortoiseExiting =
                      isTortoiseUnit && tortoises.some((u) => u.siegeState === 'exiting');
                    const tortoiseTimerLeft = isTortoiseUnit
                      ? Math.max(...tortoises.map((u) => u.siegeTimer ?? 0))
                      : 0;
                    const isDisabled = (abilityUnit.summary.disabledTimer ?? 0) > 0;
                    const isCocoon = (abilityUnit.summary.cocoonTimer ?? 0) > 0;
                    const porcSpikes =
                      abilityUnit.def.id === 'm_porcupine' ? (abilityUnit.summary.spikes ?? 16) : null;

                    return (
                      <React.Fragment key={abilityUnit.def.id}>
                        <button
                          type="button"
                          disabled={isCocoon}
                          onClick={() => engineRef.current?.uiTriggerAbility(`Key${abilityUnit.def.abilityKey}`)}
                          onMouseEnter={() =>
                            setHoverTip(
                              isCocoon
                                ? `In cocoon (${abilityUnit.summary.cocoonTimer}s left)`
                                : isDisabled
                                ? `Disabled (${abilityUnit.summary.disabledTimer}s)`
                                : isCloakedChameleon
                                ? '[C] Reappear & fight immediately'
                                : isBurrowedMole
                                ? '[B] Emerge above ground (10s CD)'
                                : isBurrowingMole
                                ? `Burrowing (${moleBurrowLeft.toFixed(1)}s) — [B] to cancel`
                                : isFlyingDraco
                                ? 'Gliding: target an enemy to swoop for 2x dmg'
                                : tortoiseSieged
                                ? '[R] Emerge from shell (2.5s)'
                                : tortoiseEntering
                                ? `Sieging (${tortoiseTimerLeft.toFixed(1)}s) — [R] to cancel`
                                : `${abilityUnit.def.abilityName}: ${abilityUnit.def.abilityDesc}`
                            )
                          }
                          onMouseLeave={() => setHoverTip(null)}
                          className={`${
                            useTwoRowGrid ? 'px-2 py-1' : 'flex-1 min-w-0 max-w-[152px] px-2 py-2'
                          } overflow-hidden rounded-md border flex flex-col items-center justify-center text-center cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                            isDisabled || isCocoon
                              ? 'bg-[#202a14] border-lime-600/80 opacity-80'
                              : isCloakedChameleon
                              ? 'bg-[#193038] hover:bg-[#23434e] border-sky-400'
                              : tortoiseSieged
                              ? 'bg-[#193828] hover:bg-[#214a35] border-emerald-400'
                              : isFlyingDraco || isBurrowedMole || isBurrowingMole || tortoiseEntering || tortoiseExiting
                              ? 'bg-[#362812] hover:bg-[#443317] border-amber-400'
                              : hud.commandMode === 'silkShield' || hud.commandMode === 'powderNectar'
                              ? 'bg-[#46371c] border-[#fbd85d]'
                              : 'bg-[#342a18] hover:bg-[#42351f] border-[#b88e3d]'
                          }`}
                        >
                          <span
                            className={`text-xs font-bold leading-tight truncate w-full ${
                              isDisabled || isCocoon
                                ? 'text-lime-300'
                                : isCloakedChameleon
                                ? 'text-sky-300'
                                : tortoiseSieged
                                ? 'text-emerald-300'
                                : isFlyingDraco || isBurrowedMole || isBurrowingMole || tortoiseEntering || tortoiseExiting
                                ? 'text-amber-300'
                                : 'text-emerald-300'
                            }`}
                          >
                            {isCloakedChameleon
                              ? `Reappear (${abilityUnit.def.abilityKey})`
                              : isBurrowedMole
                              ? `Unburrow (${abilityUnit.def.abilityKey})`
                              : isBurrowingMole
                              ? `Cancel Burrow (${abilityUnit.def.abilityKey})`
                              : isFlyingDraco
                              ? 'Gliding'
                              : tortoiseSieged
                              ? `Emerge (${abilityUnit.def.abilityKey})`
                              : tortoiseEntering
                              ? `Cancel Siege (${abilityUnit.def.abilityKey})`
                              : tortoiseExiting
                              ? `Re-Siege (${abilityUnit.def.abilityKey})`
                              : `${abilityUnit.def.abilityName} (${abilityUnit.def.abilityKey})`}
                          </span>
                          {isCocoon ? (
                            <span className="text-[10px] font-data text-amber-200 mt-0.5 leading-tight truncate w-full">
                              Cocooning ({abilityUnit.summary.cocoonTimer}s)
                            </span>
                          ) : isDisabled ? (
                            <span className="text-[10px] font-data text-lime-300 mt-0.5 leading-tight truncate w-full">
                              Disabled ({abilityUnit.summary.disabledTimer}s)
                            </span>
                          ) : isCloakedChameleon ? (
                            <div className="w-24 h-1.5 bg-[#0f172a] border border-teal-800 mt-1 overflow-hidden">
                              <div className="h-full bg-[#2dd4bf]" style={{ width: `${cloakPct}%` }} />
                            </div>
                          ) : isFlyingDraco ? (
                            <div className="w-24 h-1.5 bg-[#0f172a] border border-amber-800 mt-1 overflow-hidden">
                              <div className="h-full bg-[#fbbf24]" style={{ width: `${flightPct}%` }} />
                            </div>
                          ) : isBurrowingMole ? (
                            <div className="w-24 h-1.5 bg-[#0f172a] border border-amber-800 mt-1 overflow-hidden">
                              <div
                                className="h-full bg-amber-400"
                                style={{
                                  width: `${Math.max(
                                    5,
                                    Math.min(100, ((3.0 - moleBurrowLeft) / 3.0) * 100)
                                  )}%`,
                                }}
                              />
                            </div>
                          ) : tortoiseEntering || tortoiseExiting ? (
                            <div className="w-24 h-1.5 bg-[#0f172a] border border-amber-800 mt-1 overflow-hidden">
                              <div
                                className={tortoiseEntering ? 'h-full bg-emerald-400' : 'h-full bg-sky-400'}
                                style={{
                                  width: `${Math.max(
                                    5,
                                    Math.min(
                                      100,
                                      tortoiseEntering
                                        ? ((2.5 - tortoiseTimerLeft) / 2.5) * 100
                                        : (tortoiseTimerLeft / 2.5) * 100
                                    )
                                  )}%`,
                                }}
                              />
                            </div>
                          ) : (
                            <span className="text-[10px] font-data text-[#fbd85d] mt-0.5 leading-tight truncate w-full">
                              {isBurrowedMole
                                ? 'Ready to emerge!'
                                : abilityUnit.def.id === 'm_mole'
                                ? abilityUnit.summary.abilityTimer > 0
                                  ? `Cooldown: ${abilityUnit.summary.abilityTimer}s`
                                  : 'Ready! (3s dig)'
                                : tortoiseSieged
                                ? '10 Armor · 2.5s out'
                                : isTortoiseUnit
                                ? 'Ready! (2.5s · No CD)'
                                : abilityUnit.summary.abilityTimer > 0
                                ? `Cooldown: ${abilityUnit.summary.abilityTimer}s`
                                : porcSpikes !== null
                                ? porcSpikes > 0
                                  ? `Ready (${porcSpikes}/16 quills)`
                                  : 'No spikes (0/16)'
                                : 'Ready!'}
                            </span>
                          )}
                        </button>

                        {hasSecondAbility && (
                          <button
                            type="button"
                            disabled={isCocoon}
                            onClick={() => engineRef.current?.uiTriggerAbility(`Key${abilityUnit.def.ability2Key}`)}
                            onMouseEnter={() =>
                              setHoverTip(`${abilityUnit.def.ability2Name}: ${abilityUnit.def.ability2Desc ?? ''}`)
                            }
                            onMouseLeave={() => setHoverTip(null)}
                            className={`${
                              useTwoRowGrid ? 'px-2 py-1' : 'flex-1 min-w-0 max-w-[152px] px-2 py-2'
                            } overflow-hidden rounded-md border flex flex-col items-center justify-center text-center cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                              (abilityUnit.summary.dazeChannelTimer ?? 0) > 0
                                ? 'bg-[#3d1d2d] border-pink-400'
                                : hud.commandMode === 'silkTent' || hud.commandMode === 'butterflyDaze'
                                ? 'bg-[#46371c] border-[#fbd85d]'
                                : 'bg-[#342a18] hover:bg-[#42351f] border-[#b88e3d]'
                            }`}
                          >
                            <span className="text-xs font-bold leading-tight text-sky-300 truncate w-full">
                              {abilityUnit.def.ability2Name} ({abilityUnit.def.ability2Key})
                            </span>
                            <span className="text-[10px] font-data text-[#fbd85d] mt-0.5 leading-tight truncate w-full">
                              {isCocoon
                                ? 'In cocoon'
                                : (abilityUnit.summary.dazeChannelTimer ?? 0) > 0
                                ? `Releasing (${(abilityUnit.summary.dazeChannelTimer ?? 0).toFixed(1)}s)`
                                : (abilityUnit.summary.ability2Timer ?? 0) > 0
                                ? `Cooldown: ${abilityUnit.summary.ability2Timer}s`
                                : 'Ready!'}
                            </span>
                          </button>
                        )}
                      </React.Fragment>
                    );
                  })}

                  {catsSelected.length > 0 && (
                    <button
                      type="button"
                      disabled={!readyMorphCat || !hasMorphUpgrade}
                      onClick={() => engineRef.current?.uiTriggerMorph()}
                      onMouseEnter={() =>
                        setHoverTip(
                          !hasMorphUpgrade
                            ? 'Research Metamorphosis at Dragonfly Pond first'
                            : cocooningCat && !readyMorphCat
                            ? `Cocoon in progress (${cocooningCat.cocoonTimer}s)`
                            : '[M] Morph into Butterfly (80b, 30s cocoon)'
                        )
                      }
                      onMouseLeave={() => setHoverTip(null)}
                      className={`${
                        useTwoRowGrid ? 'px-2 py-1' : 'flex-1 min-w-0 max-w-[164px] px-2 py-1.5'
                      } overflow-hidden rounded-md border flex flex-col items-center justify-center text-center cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                        cocooningCat && !readyMorphCat
                          ? 'bg-[#3b2f17] border-amber-400'
                          : 'bg-[#2b2a17] hover:bg-[#3a381e] border-amber-500/80'
                      }`}
                    >
                      <span className="text-xs font-bold leading-tight text-amber-300 truncate w-full">
                        Metamorphosis (M)
                      </span>
                      {cocooningCat && !readyMorphCat ? (
                        <span className="text-[10px] font-data text-amber-200 mt-0.5 leading-tight">
                          Cocoon: {cocooningCat.cocoonTimer}s
                        </span>
                      ) : !hasMorphUpgrade ? (
                        <span className="text-[9px] text-[#b5a98c] mt-0.5 leading-tight">
                          Needs Dragonfly Pond upg
                        </span>
                      ) : (
                        <span className="text-[10px] font-data flex items-center gap-1 mt-0.5 leading-tight">
                          <img src={berryIconUrl} alt="b" className="w-3 h-3" />
                          <span className={morphTooPoor ? 'text-rose-300' : 'text-stone-100'}>
                            {hud.isSandbox ? 'Free' : 80}
                          </span>
                          <span className="text-[#a89c7c]">· 30s</span>
                        </span>
                      )}
                    </button>
                  )}
                </div>
              );
            })()
          ) : selBuilding && selBuildingDef && selBuilding.isComplete && isOwnedBuilding ? (
            (() => {
              const upgrades = selBuildingDef.upgrades ?? [];
              const trains = selBuildingDef.trains ?? [];
              const totalItems =
                upgrades.length +
                trains.length +
                (selBuildingDef.isTunnelMound ? 1 : 0) +
                (selBuilding.defId === 'm_sightpost' ? 1 : 0);
              const isMultiRow = totalItems > 4;
              const gridColsClass =
                totalItems > 10
                  ? 'grid-cols-6'
                  : totalItems > 8
                  ? 'grid-cols-5'
                  : totalItems > 6
                  ? 'grid-cols-4'
                  : 'grid-cols-3';
              const containerClass = isMultiRow
                ? `w-full grid ${totalItems > 10 ? 'auto-rows-min' : 'grid-rows-2 auto-rows-fr'} gap-1.5 ${gridColsClass}`
                : 'w-full flex items-stretch gap-2';

              return (
                <div className={containerClass}>
                  {/* Trainable Units first (left to right) */}
                  {trains.map((uid, idx) => {
                    const udef = UNIT_DEFS[uid];
                    const missingReq = Boolean(
                      udef.requiredBuilding && !completedSet.has(udef.requiredBuilding)
                    );
                    const lockedMonument = Boolean(selBuildingDef.isMonument && !selBuilding.excavateComplete);
                    const reqName = udef.requiredBuilding
                      ? BUILDING_DEFS[udef.requiredBuilding]?.name
                      : null;
                    const tooPoor = hud.minerals < udef.mineralCost;
                    return (
                      <button
                        key={uid}
                        type="button"
                        data-tutorial-target={`train:${uid}`}
                        disabled={missingReq || lockedMonument}
                        onClick={() => engineRef.current?.uiTrainUnit(uid)}
                        onMouseEnter={() =>
                          setHoverTip(
                            `[${idx + 1}] ${udef.name}${udef.spawnCount > 1 ? ' (x2)' : ''} (${
                              udef.mineralCost
                            }b, ${udef.supplyCost}s) — ${udef.role}${
                              missingReq && reqName ? ` · Needs ${reqName}` : ''
                            }`
                          )
                        }
                        onMouseLeave={() => setHoverTip(null)}
                        className={`${
                          isMultiRow
                            ? 'min-h-[58px] px-1.5 py-0.5'
                            : 'flex-1 min-w-0 max-w-[145px] px-2 py-1.5'
                        } overflow-hidden rounded-md bg-[#2e2516] hover:bg-[#3c301c] border border-[#5d4a26] flex flex-col items-center justify-center text-center cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed`}
                      >
                        <img
                          src={getEntityIconUrl('unit', udef.id, selBuilding.owner)}
                          alt={udef.name}
                          className={`${
                            isMultiRow ? 'w-11 h-5' : 'w-12 h-7'
                          } object-contain shrink-0`}
                        />
                        <div className="text-[10px] font-bold text-stone-100 truncate w-full leading-tight mt-0.5">
                          [{(idx + 1) % 10}] {udef.name}
                        </div>
                        {lockedMonument ? (
                          <div className="text-[9px] text-amber-300 truncate w-full leading-tight">
                            excavating...
                          </div>
                        ) : missingReq && reqName ? (
                          <div className="text-[9px] text-[#b5a98c] truncate w-full leading-tight">
                            needs {reqName}
                          </div>
                        ) : (
                          <div
                            className={`text-[10px] font-data flex items-center gap-1 leading-tight ${
                              tooPoor ? 'text-rose-300' : 'text-stone-100'
                            }`}
                          >
                            <img src={berryIconUrl} alt="b" className="w-3 h-3" />
                            <span>{udef.mineralCost}</span>
                            <span className="text-[#a89c7c]">·</span>
                            <PawPrint className="w-2.5 h-2.5 text-[#a89c7c]" />
                            <span>{udef.supplyCost}</span>
                          </div>
                        )}
                      </button>
                    );
                  })}

                  {/* Upgrades after units (left to right) */}
                  {upgrades.map((upgId) => {
                    const upg = UPGRADE_DEFS[upgId];
                    const lvl = hud.upgrades[upgId] ?? 0;
                    const maxed = lvl >= upg.maxLevel;
                    const queuedIdx = selBuilding.upgradeQueue.findIndex((q) => q.defId === upgId);
                    const isQueuedHere = queuedIdx >= 0;
                    const isResearchingOther =
                      !isQueuedHere && (hud.researchingUpgrades ?? []).includes(upgId);
                    const tooPoor = hud.minerals < upg.mineralCost;
                    return (
                      <button
                        key={upgId}
                        type="button"
                        disabled={maxed || isResearchingOther || (isQueuedHere && hud.isReplay)}
                        onClick={() => {
                          if (isQueuedHere) {
                            if (!hud.isReplay) {
                              engineRef.current?.uiCancelQueueItem(
                                queuedIdx,
                                'upgrade',
                                selBuilding.id
                              );
                            }
                          } else {
                            engineRef.current?.uiResearchUpgrade(upgId);
                          }
                        }}
                        onMouseEnter={() =>
                          setHoverTip(
                            isQueuedHere
                              ? `${upg.name} researching — click to cancel (+${upg.mineralCost}b)`
                              : isResearchingOther
                              ? `${upg.name} already researching elsewhere`
                              : `${upg.name} (${upg.mineralCost}b) — ${upg.description}`
                          )
                        }
                        onMouseLeave={() => setHoverTip(null)}
                        className={`${
                          isMultiRow
                            ? 'min-h-[58px] px-1.5 py-0.5'
                            : 'flex-1 min-w-0 max-w-[155px] px-2 py-2'
                        } overflow-hidden rounded-md border flex flex-col items-center justify-center text-center cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                          isQueuedHere
                            ? 'bg-[#19282e] hover:bg-[#3a1f24] border-sky-400 hover:border-rose-400'
                            : 'bg-[#2e2516] hover:bg-[#3c301c] border-[#5d4a26]'
                        }`}
                      >
                        <div className="text-[11px] font-bold text-[#fde68a] leading-tight truncate w-full">
                          {upg.name}
                        </div>
                        <div className="text-[10px] font-data flex items-center gap-1 mt-0.5">
                          {maxed ? (
                            <span className="text-emerald-400">Researched</span>
                          ) : isQueuedHere ? (
                            <span className="text-sky-300">Researching...</span>
                          ) : isResearchingOther ? (
                            <span className="text-amber-300">In Progress</span>
                          ) : (
                            <>
                              <img src={berryIconUrl} alt="b" className="w-3 h-3" />
                              <span className={tooPoor ? 'text-rose-300' : 'text-stone-100'}>
                                {upg.mineralCost}
                              </span>
                              <span className="text-[#a89c7c]">
                                · {hud.isSandbox ? 'Instant' : `${upg.researchTime}s`}
                              </span>
                            </>
                          )}
                        </div>
                        <div className="text-[9px] text-[#b5a98c] leading-tight mt-0.5 truncate w-full">
                          {isQueuedHere && !hud.isReplay ? 'Click to Cancel ×' : `Hotkey: ${upg.hotkey}`}
                        </div>
                      </button>
                    );
                  })}

                  {selBuildingDef.isTunnelMound &&
                    (!selBuilding.tunnelPairSpawned ? (
                      <button
                        type="button"
                        disabled={hud.isReplay}
                        onClick={() => engineRef.current?.uiStartEmergeTunnel(selBuilding.id)}
                        onMouseEnter={() =>
                          setHoverTip('[R] Emerge free linked exit Tunnel Mound anywhere (30s)')
                        }
                        onMouseLeave={() => setHoverTip(null)}
                        className={`relative ${
                          isMultiRow ? 'px-2 py-1' : 'flex-1 min-w-0 max-w-[215px] px-3 py-2'
                        } overflow-hidden rounded-md border flex flex-col items-center justify-center text-center cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                          hud.commandMode === 'emergeTunnel' &&
                          hud.pendingTunnelOriginId === selBuilding.id
                            ? 'bg-[#46371c] border-[#fbd85d]'
                            : 'bg-[#342a18] hover:bg-[#42351f] border-[#b88e3d]'
                        }`}
                      >
                        <span className="absolute top-1 right-1.5 text-[9px] font-data font-bold text-[#fbd85d]">
                          R
                        </span>
                        <span className="text-xs font-bold text-[#fbd85d] leading-tight truncate w-full">
                          Emerge Exit Tunnel
                        </span>
                        <span className="text-[10px] text-emerald-300 mt-0.5 leading-tight truncate w-full">
                          Free · 30s anywhere
                        </span>
                      </button>
                    ) : (
                      <div
                        className={`${
                          isMultiRow
                            ? 'px-2 py-1'
                            : 'flex-1 min-w-0 max-w-[230px] px-3 py-2'
                        } overflow-hidden rounded-md border bg-[#261f13]/90 border-[#5d4a26] flex flex-col justify-center text-left`}
                      >
                        <span className="text-[11px] font-bold text-emerald-300 leading-tight truncate w-full">
                          Exit Mound Linked
                        </span>
                        <span className="text-[10px] text-[#cbbd9b] mt-0.5 leading-snug">
                          Right-click mound with ground bugs to warp.
                        </span>
                      </div>
                    ))}

                  {selBuilding.defId === 'm_sightpost' && (
                    <button
                      type="button"
                      disabled={!selBuilding.garrisonUnit}
                      onClick={() => engineRef.current?.uiUnloadSightPost(selBuilding.id)}
                      onMouseEnter={() =>
                        setHoverTip(
                          selBuilding.garrisonUnit
                            ? `[U] Unload ${selBuilding.garrisonUnit.name}`
                            : 'Right-click with Rock Monkey or Porcupine to garrison (1/1)'
                        )
                      }
                      onMouseLeave={() => setHoverTip(null)}
                      className="relative flex-1 min-w-0 max-w-[185px] px-2.5 py-2 overflow-hidden rounded-md bg-[#2e2516] hover:bg-[#3c301c] border border-[#5d4a26] flex flex-col items-center justify-center text-center cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <span className="absolute top-1 right-1.5 text-[9px] font-data font-bold text-[#fbd85d]">
                        U
                      </span>
                      {selBuilding.garrisonUnit ? (
                        <>
                          <img
                            src={getEntityIconUrl(
                              'unit',
                              selBuilding.garrisonUnit.defId,
                              selBuilding.garrisonUnit.owner
                            )}
                            alt={selBuilding.garrisonUnit.name}
                            className="w-10 h-6 object-contain shrink-0"
                          />
                          <div className="text-[11px] font-bold text-[#fde68a] leading-tight mt-0.5 truncate w-full">
                            Unload {selBuilding.garrisonUnit.name}
                          </div>
                          <div className="text-[9px] text-emerald-300 leading-tight truncate w-full">
                            {selBuilding.garrisonUnit.defId === 'm_porcupine'
                              ? `1/1 · ${selBuilding.garrisonUnit.spikes ?? 16}/${selBuilding.garrisonUnit.maxSpikes ?? 16} quills`
                              : '1/1 · shooting'}
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="text-[11px] font-bold text-stone-200 leading-tight truncate w-full">
                            Unload Unit
                          </div>
                          <div className="text-[9px] text-[#b5a98c] leading-tight mt-1 truncate w-full">
                            Empty (0/1) · Monkey / Porcupine
                          </div>
                        </>
                      )}
                    </button>
                  )}
                </div>
              );
            })()
          ) : selBuilding && selBuildingDef && !selBuilding.isComplete && isOwnedBuilding ? (
            <div className="flex items-stretch gap-2">
              <button
                type="button"
                onClick={() => engineRef.current?.uiCancelBuilding()}
                onMouseEnter={() =>
                  setHoverTip(
                    selBuilding.selfConstructing
                      ? `Cancel [Del]: Destroy emerging ${selBuilding.name}`
                      : `Cancel [Del]: Refund ${selBuildingDef.mineralCost} berries`
                  )
                }
                onMouseLeave={() => setHoverTip(null)}
                className="w-44 rounded-md px-3 py-2 bg-[#3d1c1c] hover:bg-[#522424] border border-rose-500/80 flex flex-col items-center justify-center text-center cursor-pointer"
              >
                <span className="text-xs font-bold text-rose-200 leading-tight">
                  {selBuilding.selfConstructing ? 'Cancel Emergence' : 'Cancel Construction'}
                </span>
                {selBuilding.selfConstructing ? (
                  <span className="text-[11px] font-data text-[#b5a98c] mt-1">
                    Self-built · +0 berries
                  </span>
                ) : (
                  <span className="text-[11px] font-data text-emerald-300 mt-1 flex items-center gap-1">
                    <img src={berryIconUrl} alt="b" className="w-3 h-3" />+{selBuildingDef.mineralCost} berries
                  </span>
                )}
                <span className="text-[9px] text-rose-200/70 mt-0.5">Hotkey: Del / Backspace</span>
              </button>
            </div>
          ) : selBuilding && selBuildingDef && !isOwnedBuilding ? (
            (() => {
              const ownerCol = PLAYER_COLORS[selBuilding.owner] ?? PLAYER_COLORS[0];
              const hpPct = Math.max(0, Math.min(100, (selBuilding.hp / Math.max(1, selBuilding.maxHp)) * 100));
              return (
                <div className="w-full max-w-[440px] rounded-md bg-[#261f13] border border-[#5d4a26] px-3.5 py-2.5 flex flex-col justify-between">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-xs shrink-0 border border-black/50"
                        style={{ backgroundColor: ownerCol.hex }}
                      />
                      <span className="text-xs font-bold truncate" style={{ color: ownerCol.lightHex }}>
                        {selBuilding.ownerName ?? ownerCol.name}
                      </span>
                      <span className="text-[10px] font-data text-[#cbbd9b]">
                        ({RACES[selBuildingDef.race].name})
                      </span>
                    </div>
                    <span
                      className={`px-1.5 py-0.5 rounded-xs text-[10px] font-bold uppercase border shrink-0 ${
                        selBuilding.isAlly
                          ? 'bg-emerald-950/90 border-emerald-500/80 text-emerald-300'
                          : 'bg-rose-950/90 border-rose-500/80 text-rose-300'
                      }`}
                    >
                      {selBuilding.isAlly ? `Ally · Team ${selBuilding.team ?? 1}` : `Enemy · Team ${selBuilding.team ?? 1}`}
                    </span>
                  </div>

                  <div className="flex items-center gap-4 text-xs font-data text-stone-100 my-1">
                    <span>
                      HP: <strong className="text-emerald-300">{selBuilding.hp}/{selBuilding.maxHp}</strong> ({Math.round(hpPct)}%)
                    </span>
                    {selBuilding.maxShield > 0 && (
                      <span className="text-sky-300">
                        Shield: <strong>{selBuilding.shield}/{selBuilding.maxShield}</strong>
                      </span>
                    )}
                  </div>

                  <div className="text-[11px] text-[#b5a98c] leading-snug line-clamp-2">
                    {selBuilding.role}
                  </div>
                </div>
              );
            })()
          ) : null}
        </div>
      </div>

      <TutorialOverlay hud={hud} />
    </div>
  );
};
