import React, { useEffect, useState } from 'react';
import { BookOpen, Film, Flag, Heart, Home, Play, RotateCcw, Settings, Users } from 'lucide-react';
import { MAPS, PLAYER_COLORS, RACES } from '../game/factions';
import { sound } from '../game/sound';
import { HudSnapshot } from '../game/types';

interface MatchModalProps {
  hud: HudSnapshot;
  isPartyHost?: boolean;
  onResume: () => void;
  onSurrender?: () => void;
  onPlayAgain: () => void;
  onWatchReplay?: () => void;
  onReturnToParty?: () => void;
  onMainMenu: () => void;
  onOpenGuide: () => void;
  onOpenSettings: () => void;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export const MatchModal: React.FC<MatchModalProps> = ({
  hud,
  isPartyHost,
  onResume,
  onSurrender,
  onPlayAgain,
  onWatchReplay,
  onReturnToParty,
  onMainMenu,
  onOpenGuide,
  onOpenSettings,
}) => {
  const [confirmSurrender, setConfirmSurrender] = useState(false);
  const [confirmLeaveOnline, setConfirmLeaveOnline] = useState(false);

  useEffect(() => {
    if (hud.phase !== 'PAUSED') {
      setConfirmSurrender(false);
      setConfirmLeaveOnline(false);
    }
  }, [hud.phase]);

  useEffect(() => {
    if (!confirmSurrender) return;
    const t = window.setTimeout(() => setConfirmSurrender(false), 3500);
    return () => window.clearTimeout(t);
  }, [confirmSurrender]);

  if (hud.phase !== 'PAUSED' && hud.phase !== 'VICTORY' && hud.phase !== 'DEFEAT') {
    return null;
  }

  const isVictory = hud.phase === 'VICTORY';
  const isDefeat = hud.phase === 'DEFEAT';
  const hasAllies = hud.rivals.some((r) => r.team === hud.myTeam);
  const title = isVictory
    ? hud.isTutorial
      ? 'Tutorial Complete!'
      : hasAllies || hud.winnerTeam != null
      ? `Victory! (Team ${hud.winnerTeam ?? hud.myTeam})`
      : 'Victory!'
    : isDefeat
    ? 'Defeat'
    : hud.isOnline
    ? 'Online Match Menu'
    : 'Game Paused';
  const titleColor = isVictory
    ? 'text-emerald-400'
    : isDefeat
    ? 'text-rose-400'
    : 'text-[#fbd85d]';
  const mapName = MAPS.find((m) => m.id === hud.mapId)?.name ?? 'Green Meadow';
  const canWatchReplay = Boolean((isVictory || isDefeat) && hud.hasReplay && onWatchReplay);

  return (
    <div className="fixed inset-0 z-40 bg-black/75 flex items-center justify-center p-5">
      <div className="bw-panel rounded-2xl w-full max-w-lg p-6 text-stone-100">
        <div className={`font-pixel text-2xl ${titleColor}`}>{title}</div>
        <div className="text-xs text-[#cbbd9b] mt-1.5 font-data leading-relaxed">
          {hud.isSandbox ? (
            <>Sandbox · {formatDuration(hud.timeElapsed)}</>
          ) : hud.isTutorial ? (
            <>Interactive Tutorial · Green Meadow · {formatDuration(hud.timeElapsed)}</>
          ) : (
            <>
              <span style={{ color: PLAYER_COLORS[hud.mySlot].lightHex }}>
                [T{hud.myTeam}] {hud.isOnline && hud.playerNames[hud.mySlot]
                  ? `${hud.playerNames[hud.mySlot]} (${RACES[hud.playerRace].name})${hud.playerElos?.[hud.mySlot] != null ? ` · ${hud.playerElos[hud.mySlot]} Elo` : ''}`
                  : RACES[hud.playerRace].name}
              </span>{' '}
              vs{' '}
              {hud.rivals.map((r, i) => {
                const diffLabel = r.difficulty
                  ? ` (${r.difficulty.charAt(0).toUpperCase() + r.difficulty.slice(1)})`
                  : '';
                const isAlly = r.team === hud.myTeam;
                return (
                  <span key={r.id}>
                    {i > 0 ? ', ' : ''}
                    <span style={{ color: PLAYER_COLORS[r.id].lightHex }}>
                      [T{r.team}]{' '}
                      {hud.isOnline && r.name
                        ? `${r.name} (${RACES[r.race].name})${r.elo != null ? ` · ${r.elo} Elo` : ''}`
                        : `${RACES[r.race].name}${diffLabel}`}
                      {isAlly ? ' Ally' : ''}
                    </span>
                  </span>
                );
              })}{' '}
              · {mapName} · {formatDuration(hud.timeElapsed)}
            </>
          )}
        </div>

        {hud.isOnline && hud.isQuickMatch && (isVictory || isDefeat) && hud.eloDelta != null && (
          <div className="mt-3 rounded-lg bg-[#17120b] border border-[#6e5629] px-3.5 py-2 flex items-center justify-between text-xs font-data">
            <span className="text-[#cbbd9b] uppercase tracking-wider font-bold text-[11px]">
              Updated Online Rating
            </span>
            <div className="flex items-center gap-2 font-bold">
              <span className="text-[#fbd85d]">
                {hud.playerElos?.[hud.mySlot] ?? 0} Elo
              </span>
              <span
                className={
                  hud.eloDelta > 0
                    ? 'text-emerald-300'
                    : hud.eloDelta < 0
                    ? 'text-rose-300'
                    : 'text-[#a99e82]'
                }
              >
                ({hud.eloDelta > 0 ? `+${hud.eloDelta}` : hud.eloDelta})
              </span>
            </div>
          </div>
        )}

        <div className="mt-5 grid grid-cols-2 gap-2.5 text-xs">
          <div className="bw-slot rounded-lg p-3">
            <div className="text-[#a99e82]">Berries Gathered</div>
            <div className="font-data text-lg font-bold text-rose-300 mt-0.5">
              {hud.stats.berriesGathered}
            </div>
          </div>
          <div className="bw-slot rounded-lg p-3">
            <div className="text-[#a99e82]">Creatures Raised</div>
            <div className="font-data text-lg font-bold text-[#fbd85d] mt-0.5">
              {hud.stats.unitsTrained}
            </div>
          </div>
          <div className="bw-slot rounded-lg p-3">
            <div className="text-[#a99e82]">Foes Defeated</div>
            <div className="font-data text-lg font-bold text-emerald-300 mt-0.5">
              {hud.stats.enemiesKilled}
            </div>
          </div>
          <div className="bw-slot rounded-lg p-3">
            <div className="text-[#a99e82]">Buildings Constructed</div>
            <div className="font-data text-lg font-bold text-amber-200 mt-0.5">
              {hud.stats.buildingsBuilt}
            </div>
          </div>
        </div>

        {(isVictory || isDefeat) && (
          <div className="mt-4 bw-slot rounded-xl px-4 py-3 flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="text-xs text-[#e7d8b1] text-center sm:text-left leading-relaxed">
              Enjoying Claw and Colony? If{' '}
              <span className="font-data font-bold text-[#fbd85d]">$500</span> gets donated,{' '}
              <span className="font-semibold text-[#fbd85d]">2 more Taxa</span> will be released!
            </div>
            <a
              href="https://ko-fi.com/beastwarsrtsdonation"
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.stopPropagation();
                sound.select('mammals');
              }}
              className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 font-bold text-xs cursor-pointer whitespace-nowrap shrink-0 transition-transform duration-150 hover:scale-[1.03] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fbd85d]"
            >
              <Heart className="w-3.5 h-3.5 text-[#fbd85d]" />
              <span>Support the Creator</span>
            </a>
          </div>
        )}

        {confirmLeaveOnline && hud.isOnline && !hud.isReplay && hud.phase === 'PAUSED' ? (
          <div className="mt-6 rounded-xl bg-[#341411]/90 border-2 border-rose-500/80 p-4 space-y-3">
            <div className="space-y-1">
              <div className="font-bold text-sm text-rose-200 flex items-center gap-2">
                <Flag className="w-4 h-4 text-rose-400 shrink-0" />
                <span>Return to Main Menu?</span>
              </div>
              <p className="text-xs text-[#fde8e4] leading-relaxed">
                Returning to the main menu counts as surrendering and you will lose this match. Do
                you still want to leave?
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmLeaveOnline(false)}
                className="bw-bronze-btn rounded-lg px-4 py-2 font-bold text-xs cursor-pointer whitespace-nowrap"
              >
                Stay in Match
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmLeaveOnline(false);
                  onMainMenu();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-700 hover:bg-rose-600 border border-rose-400 px-4 py-2 font-bold text-xs text-white cursor-pointer whitespace-nowrap"
              >
                <Flag className="w-3.5 h-3.5" />
                <span>Yes, Surrender &amp; Leave</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
            <div className="flex items-center gap-2 mr-auto">
              <button
                type="button"
                onClick={onOpenGuide}
                className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Beast Guide</span>
              </button>
              <button
                type="button"
                onClick={onOpenSettings}
                className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Settings className="w-3.5 h-3.5" />
                <span>Settings</span>
              </button>
            </div>

            {canWatchReplay && (
              <button
                type="button"
                onClick={onWatchReplay}
                className="bw-gold-btn inline-flex items-center gap-1.5 rounded-lg px-4 py-2 font-bold text-xs cursor-pointer whitespace-nowrap"
              >
                <Film className="w-3.5 h-3.5" />
                <span>Watch Replay</span>
              </button>
            )}

            {hud.phase === 'PAUSED' && (
              <>
                <button
                  type="button"
                  onClick={onResume}
                  className="bw-gold-btn inline-flex items-center gap-1.5 rounded-lg px-4 py-2 font-bold text-xs cursor-pointer whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Resume</span>
                </button>
                {hud.isOnline && !hud.isSandbox && !hud.isReplay && onSurrender && (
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
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 font-bold text-xs cursor-pointer whitespace-nowrap border ${
                      confirmSurrender
                        ? 'bg-rose-700 hover:bg-rose-600 border-rose-400 text-white'
                        : 'bg-[#4f221d] hover:bg-[#6a2d26] border-[#b85a4a] text-[#ffeae4]'
                    }`}
                  >
                    <Flag className="w-3.5 h-3.5" />
                    <span>{confirmSurrender ? 'Confirm Surrender?' : 'Surrender'}</span>
                  </button>
                )}
              </>
            )}

            {hud.isOnline ? (
              <>
                {(isVictory || isDefeat) && !hud.isQuickMatch && onReturnToParty && isPartyHost && (
                  <button
                    type="button"
                    onClick={onReturnToParty}
                    className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-lg px-4 py-2 font-bold text-xs cursor-pointer whitespace-nowrap"
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>Back to Lobby</span>
                  </button>
                )}
                {hud.phase === 'PAUSED' && !hud.isReplay ? (
                  <button
                    type="button"
                    onClick={() => setConfirmLeaveOnline(true)}
                    className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-lg px-4 py-2 font-bold text-xs cursor-pointer whitespace-nowrap"
                  >
                    <Home className="w-3.5 h-3.5" />
                    <span>Main Menu</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onMainMenu}
                    className="bw-bronze-btn rounded-lg px-4 py-2 font-bold text-xs cursor-pointer whitespace-nowrap"
                  >
                    {hud.isQuickMatch ? 'Return to Online Menu' : 'Leave Party'}
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onPlayAgain}
                  className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-lg px-4 py-2 font-bold text-xs cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Play Again</span>
                </button>
                <button
                  type="button"
                  onClick={onMainMenu}
                  className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-lg px-4 py-2 font-bold text-xs cursor-pointer whitespace-nowrap"
                >
                  <Home className="w-3.5 h-3.5" />
                  <span>Menu</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
