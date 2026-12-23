import React, { useEffect, useState } from 'react';
import { Check, Clock, Copy, Crown, Eye, Link2, Loader2, LogOut, RefreshCw, Shuffle, Swords, Users, X } from 'lucide-react';
import { MAPS, PLAYER_COLORS, RACES } from '../game/factions';
import { PartyState, PresenceState, QuickMatchMode, QuickMatchState } from '../game/partyTypes';
import { getEntityIconUrl } from '../game/pixelSprites';
import { Difficulty, MapId, PlayerSlot, RaceChoice, RaceId, TeamId } from '../game/types';
import { getMapThumbnailUrl, MapPreviewModal } from './MapPreviewModal';
import { RaceCardButton } from './RaceCardButton';

interface OnlinePartyPanelProps {
  playerName: string;
  playerElo: number;
  playerRace: RaceChoice;
  party: PartyState | null;
  mySlot: PlayerSlot | null;
  quickMatch: QuickMatchState | null;
  quickMatchSlot: PlayerSlot | null;
  error: string | null;
  connectionStatus: 'disconnected' | 'connecting' | 'connected';
  presence?: PresenceState | null;
  initialJoinCode?: string;
  onOpenProfile: () => void;
  onChangePlayerName: (name: string) => void;
  onSelectLocalRace: (race: RaceChoice) => void;
  onJoinQuickMatch: (mode: QuickMatchMode) => void;
  onCancelQuickMatch: () => void;
  onVoteQuickMatchMap: (mapId: MapId) => void;
  onCreateParty: () => void;
  onJoinParty: (code: string) => void;
  onLeaveParty: () => void;
  onUpdateMyRace: (race: RaceChoice) => void;
  onUpdateMyTeam: (team: TeamId) => void;
  onToggleReady: () => void;
  onUpdateSettings: (updates: {
    mapId?: MapId;
    difficulty?: Difficulty;
    fillWithAi?: boolean;
    aiCount?: number;
    aiRaces?: RaceChoice[];
    aiTeams?: TeamId[];
  }) => void;
  onStartBattle: () => void;
  onOpenGuide: () => void;
}

const RACE_LIST: RaceId[] = ['insects', 'reptiles', 'mammals'];
const RACE_CHOICE_LIST: RaceChoice[] = ['insects', 'reptiles', 'mammals', 'random'];
const DIFFICULTY_LIST: Difficulty[] = ['easy', 'normal', 'hard', 'impossible'];
const TEAM_LIST: TeamId[] = [1, 2, 3, 4];

function formatClockMmSs(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const OnlinePartyPanel: React.FC<OnlinePartyPanelProps> = ({
  playerName,
  playerElo,
  playerRace,
  party,
  mySlot,
  quickMatch,
  quickMatchSlot,
  error,
  connectionStatus,
  presence,
  initialJoinCode,
  onOpenProfile,
  onChangePlayerName,
  onSelectLocalRace,
  onJoinQuickMatch,
  onCancelQuickMatch,
  onVoteQuickMatchMap,
  onCreateParty,
  onJoinParty,
  onLeaveParty,
  onUpdateMyRace,
  onUpdateMyTeam,
  onToggleReady,
  onUpdateSettings,
  onStartBattle,
  onOpenGuide,
}) => {
  const [joinCode, setJoinCode] = useState(initialJoinCode ?? '');
  const [copied, setCopied] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [previewMapId, setPreviewMapId] = useState<MapId | null>(null);
  const [fallbackPresence, setFallbackPresence] = useState<PresenceState | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isDevPreviewHost =
    typeof window !== 'undefined' && window.location.hostname.startsWith('ais-dev-');

  const livePresence = presence ?? fallbackPresence;

  useEffect(() => {
    if (party || quickMatch || connectionStatus === 'connected') return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch('/api/presence', { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as PresenceState;
        if (!cancelled && data && typeof data.playersOnline === 'number' && data.queues) {
          setFallbackPresence(data);
        }
      } catch {
        // Ignore transient offline errors
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 10000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [party, quickMatch, connectionStatus]);

  useEffect(() => {
    if (initialJoinCode) {
      setJoinCode(initialJoinCode);
    }
  }, [initialJoinCode]);

  useEffect(() => {
    if (!quickMatch) return;
    setNowMs(Date.now());
    const t = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(t);
  }, [quickMatch?.status, quickMatch?.sessionId]);

  const handleCopyCode = () => {
    if (!party) return;
    navigator.clipboard?.writeText(party.code).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleCopyInviteLink = () => {
    if (!party || typeof window === 'undefined') return;
    const url = `${window.location.origin}/?party=${party.code}`;
    navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1800);
  };

  // ==================== QUICK MATCHMAKING: QUEUE / VOTE / REVEAL ====================
  if (quickMatch && quickMatch.status === 'QUEUED') {
    const elapsedSec = Math.max(0, Math.floor((nowMs - quickMatch.joinedAt) / 1000));
    const raceDisplay = playerRace === 'random' ? 'Random' : RACES[playerRace].name;
    return (
      <div className="space-y-5 py-4">
        <div className="rounded-xl bg-[#18130c] border border-[#6e5629] px-6 py-8 flex flex-col items-center text-center gap-4 shadow-inner">
          <div className="w-16 h-16 rounded-full bg-[#2a2112] border-2 border-[#e8b43c]/80 flex items-center justify-center shadow-[0_0_24px_rgba(232,180,60,0.2)]">
            <Loader2 className="w-8 h-8 text-[#fbd85d] animate-spin" />
          </div>

          <div className="space-y-1.5">
            <h2 className="font-pixel text-lg sm:text-xl text-[#fbd85d]">
              Searching for {quickMatch.mode} Match...
            </h2>
            <p className="text-xs sm:text-sm text-[#e7dcc0]">
              Waiting for online opponents to join the {quickMatch.mode} queue.
            </p>
            <p className="text-[11px] sm:text-xs text-amber-300/90 max-w-md mx-auto pt-0.5">
              This is a new game, so don&apos;t expect to queue up into an online match very fast, if at all.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs font-data text-[#cbbd9b] bg-[#120e08] border border-[#4a3c22] rounded-lg px-4 py-2">
            <span>{playerName.trim() || 'Commander'}</span>
            <span aria-hidden="true">·</span>
            <span className="text-amber-300 font-bold">{playerElo} Elo</span>
            <span aria-hidden="true">·</span>
            <span className="text-[#fbd85d] font-bold">{raceDisplay}</span>
            <span aria-hidden="true">·</span>
            <span>
              {quickMatch.queuedCount}/{quickMatch.neededCount} in queue
            </span>
            <span aria-hidden="true">·</span>
            <span>Elapsed {formatClockMmSs(elapsedSec * 1000)}</span>
          </div>

          <button
            type="button"
            onClick={onCancelQuickMatch}
            className="mt-2 inline-flex items-center gap-2 rounded-lg bg-[#4f221d] hover:bg-[#6a2d26] border border-[#b85a4a] px-6 py-2.5 text-xs font-bold text-[#ffeae4] cursor-pointer whitespace-nowrap transition-colors"
          >
            <X className="w-4 h-4" />
            <span>Cancel Matchmaking</span>
          </button>
        </div>
      </div>
    );
  }

  if (quickMatch && quickMatch.status === 'MATCH_FOUND') {
    const matchFoundLeftSec = Math.max(
      1,
      Math.min(5, Math.ceil(((quickMatch.matchFoundEndsAt ?? nowMs) - nowMs) / 1000))
    );
    const team1Players = quickMatch.players.filter((p) => p.team === 1);
    const team2Players = quickMatch.players.filter((p) => p.team === 2);
    const vsHeadline =
      team1Players.map((p) => p.name).join(' & ') +
      ' vs ' +
      team2Players.map((p) => p.name).join(' & ');

    const renderVsPlayerCard = (p: (typeof quickMatch.players)[number]) => {
      const pColor = PLAYER_COLORS[p.slot];
      const isMe = p.slot === quickMatchSlot;
      const raceLabel = p.race === 'random' ? 'Random Taxon' : RACES[p.race].name;
      return (
        <div
          key={p.slot}
          className={`rounded-xl border px-4 py-3 flex items-center justify-between gap-3 ${
            isMe
              ? 'bg-[#2a2110] border-[#e8b43c] shadow-[0_0_16px_rgba(232,180,60,0.18)]'
              : 'bg-[#17120b] border-[#4b3e24]'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0 text-left">
            <span
              className="w-3 h-3 rounded-full shrink-0 ring-2 ring-black/50"
              style={{ backgroundColor: pColor.hex }}
            />
            <div className="min-w-0">
              <div className="text-sm font-extrabold text-stone-100 truncate">
                {p.name}
                {isMe ? ' (You)' : ''}
              </div>
              <div className="text-[11px] text-[#a99e82] font-data truncate">{raceLabel}</div>
            </div>
          </div>
          <div className="shrink-0 text-right">
            <div className="text-sm sm:text-base font-data font-extrabold text-[#fbd85d] tabular-nums">
              {p.elo} Elo
            </div>
            <div className="text-[10px] uppercase tracking-wider text-[#9e9275]">
              Team {p.team}
            </div>
          </div>
        </div>
      );
    };

    return (
      <div className="space-y-4 py-3">
        <div className="rounded-xl bg-[#18130c] border-2 border-[#e8b43c]/85 px-5 py-7 flex flex-col items-center text-center gap-5 shadow-[0_0_32px_rgba(232,180,60,0.18)]">
          <div className="space-y-1">
            <div className="text-[11px] font-bold uppercase tracking-[0.2em] text-emerald-300">
              {quickMatch.mode} Match Found
            </div>
            <h2 className="font-pixel text-lg sm:text-2xl text-[#fbd85d] leading-snug">
              {vsHeadline}
            </h2>
          </div>

          <div className="w-full grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] items-center gap-3">
            <div className="space-y-2">
              {team1Players.map((p) => renderVsPlayerCard(p))}
            </div>

            <div className="mx-auto my-1 w-12 h-12 rounded-full bg-[#2e2310] border-2 border-[#e8b43c] flex items-center justify-center shadow-[0_0_20px_rgba(232,180,60,0.28)] shrink-0">
              <span className="font-pixel text-sm text-[#fbd85d]">VS</span>
            </div>

            <div className="space-y-2">
              {team2Players.map((p) => renderVsPlayerCard(p))}
            </div>
          </div>

          <div className="inline-flex items-center gap-2 rounded-lg bg-[#120e08] border border-[#5d4a26] px-4 py-2 text-xs text-[#e7dcc0]">
            <Swords className="w-4 h-4 text-[#fbd85d]" />
            <span>
              Proceeding to map voting in{' '}
              <strong className="font-data text-[#fbd85d] tabular-nums">
                {matchFoundLeftSec}s
              </strong>
              ...
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (quickMatch && quickMatch.status === 'VOTING') {
    const me = quickMatch.players.find((p) => p.slot === quickMatchSlot);
    const myVote = me?.vote ?? null;
    const voteRemainingMs = Math.max(0, (quickMatch.voteDeadlineAt ?? nowMs) - nowMs);
    const votedCount = quickMatch.players.filter((p) => p.vote !== null).length;

    const voteCounts: Record<string, number> = {};
    for (const p of quickMatch.players) {
      if (p.vote) {
        voteCounts[p.vote] = (voteCounts[p.vote] ?? 0) + 1;
      }
    }

    return (
      <div className="space-y-4">
        {/* Match Found Locked Header */}
        <div className="bg-[#1b160d] border border-[#e8b43c]/70 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="font-pixel text-sm sm:text-base text-emerald-300">
              Match Found · {quickMatch.mode} Battle
            </div>
            <div className="text-xs text-[#cbbd9b] mt-0.5">
              Vote for the battleground below. Selection locks in when the 15s timer ends — matchmaking cannot be canceled.
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <div className="text-right">
              <div className="text-[10px] uppercase tracking-wider text-[#a99e82]">Votes Cast</div>
              <div className="font-data text-sm font-bold text-stone-100">
                {votedCount}/{quickMatch.players.length}
              </div>
            </div>
            <div className="rounded-lg bg-[#120e08] border border-[#5d4a26] px-3 py-1.5 flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#fbd85d]" />
              <div className="font-data text-base font-bold text-[#fbd85d] tabular-nums">
                {formatClockMmSs(voteRemainingMs)}
              </div>
            </div>
          </div>
        </div>

        {/* Matched Teams Roster */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {quickMatch.players.map((p) => {
            const pColor = PLAYER_COLORS[p.slot];
            const isMe = p.slot === quickMatchSlot;
            const raceLabel = p.race === 'random' ? 'Random' : RACES[p.race].name;
            const votedMapName = p.vote ? MAPS.find((m) => m.id === p.vote)?.name ?? p.vote : null;
            return (
              <div
                key={p.slot}
                className={`rounded-lg border px-3 py-2 flex items-center justify-between gap-2 text-xs ${
                  isMe ? 'bg-[#251d10] border-[#e8b43c]/70' : 'bg-[#17130c] border-[#42361f]'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: pColor.hex }}
                  />
                  <span className="font-bold text-stone-100 truncate">
                    {p.name}
                    {isMe ? ' (You)' : ''}
                  </span>
                  <span className="text-[#fbd85d] font-data font-bold shrink-0">
                    {p.elo} Elo
                  </span>
                  <span className="text-[#a99e82] font-data shrink-0">
                    T{p.team} · {raceLabel}
                  </span>
                </div>
                <span
                  className={`font-data text-[11px] font-semibold shrink-0 ${
                    votedMapName ? 'text-emerald-300' : 'text-[#9e9275]'
                  }`}
                >
                  {votedMapName ?? 'Choosing...'}
                </span>
              </div>
            );
          })}
        </div>

        {/* Map Vote Selection Grid */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <div className="text-[11px] font-bold tracking-widest uppercase text-[#cbbd9b]">
              Vote on a Map
            </div>
            <div className="text-[11px] text-[#a99e82]">
              You may change your vote until the timer ends · ties pick randomly
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {MAPS.map((m) => {
              const isSelected = myVote === m.id;
              const votes = voteCounts[m.id] ?? 0;
              return (
                <div
                  key={m.id}
                  onClick={() => onVoteQuickMatchMap(m.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onVoteQuickMatchMap(m.id);
                    }
                  }}
                  className={`group relative rounded-lg border overflow-hidden transition-all cursor-pointer flex flex-col ${
                    isSelected
                      ? 'border-[#e8b43c] ring-1 ring-[#fbd85d]/60 bg-[#3a2d15]'
                      : votes > 0
                      ? 'border-[#8f743e] bg-[#211b10] hover:border-[#e8b43c]'
                      : 'border-[#4b3e24] bg-[#18130c] hover:border-[#8f743e]'
                  }`}
                >
                  <div className="relative w-full aspect-[4/3] bg-[#0e160d] overflow-hidden">
                    <img
                      src={getMapThumbnailUrl(m.id)}
                      alt={m.name}
                      className="w-full h-full object-cover pixelated"
                    />
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPreviewMapId(m.id);
                      }}
                      title={`Inspect ${m.name}`}
                      className="absolute top-1 right-1 rounded bg-black/70 hover:bg-black/90 border border-stone-500/50 p-1 text-stone-200 cursor-pointer"
                    >
                      <Eye className="w-3 h-3" />
                    </button>
                    {votes > 0 && (
                      <div className="absolute top-1 left-1 rounded bg-[#141009]/90 border border-[#e8b43c]/80 px-1.5 py-0.5 text-[10px] font-data font-bold text-[#fbd85d]">
                        {votes} {votes === 1 ? 'vote' : 'votes'}
                      </div>
                    )}
                    {isSelected && (
                      <div className="absolute bottom-1 right-1 rounded bg-emerald-700/95 px-1.5 py-0.5 text-[9px] font-bold uppercase text-white flex items-center gap-0.5">
                        <Check className="w-2.5 h-2.5" />
                        <span>Voted</span>
                      </div>
                    )}
                  </div>
                  <div className="px-2 py-1.5 text-left">
                    <div className="text-xs font-bold text-stone-100 truncate">{m.name}</div>
                    <div className="text-[10px] text-[#a99e82] truncate">{m.subtitle}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {previewMapId && (
          <MapPreviewModal
            initialMapId={previewMapId}
            selectedMapId={myVote ?? 'green_meadow'}
            canSelect
            onSelectMap={(id) => onVoteQuickMatchMap(id)}
            onClose={() => setPreviewMapId(null)}
          />
        )}
      </div>
    );
  }

  if (quickMatch && quickMatch.status === 'MAP_REVEAL') {
    const selectedMap = MAPS.find((m) => m.id === quickMatch.selectedMapId) ?? MAPS[0];
    const revealLeftSec = Math.max(1, Math.ceil(((quickMatch.revealEndsAt ?? nowMs) - nowMs) / 1000));
    const reasonLabel =
      quickMatch.voteReason === 'majority'
        ? 'Selected by Map Vote Majority'
        : quickMatch.voteReason === 'tie_random'
        ? 'No Majority — Randomly Selected from Voted Maps'
        : 'Vote Timer Ended — Random Map Selected';

    return (
      <div className="space-y-4 py-2">
        <div className="rounded-xl bg-[#18130c] border-2 border-[#e8b43c]/80 p-5 flex flex-col items-center text-center gap-4 shadow-[0_0_32px_rgba(232,180,60,0.18)]">
          <div className="text-[11px] font-bold uppercase tracking-widest text-emerald-300">
            {reasonLabel}
          </div>

          <div className="flex flex-col sm:flex-row items-center gap-5 w-full max-w-xl bg-[#120e08] border border-[#4a3c22] rounded-xl p-4 text-left">
            <img
              src={getMapThumbnailUrl(selectedMap.id)}
              alt={selectedMap.name}
              className="w-40 h-32 rounded-lg border border-[#6e5629] object-cover pixelated shrink-0"
            />
            <div className="space-y-1.5 min-w-0">
              <div className="font-pixel text-lg sm:text-2xl text-[#fbd85d]">{selectedMap.name}</div>
              <div className="text-xs text-[#e7dcc0] leading-relaxed">{selectedMap.subtitle}</div>
              <div className="text-xs font-data text-[#cbbd9b] pt-1">
                Mode: <strong className="text-stone-100">{quickMatch.mode}</strong> · Launching in{' '}
                <strong className="text-[#fbd85d]">{revealLeftSec}s</strong>...
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 w-full max-w-xl">
            {quickMatch.players.map((p) => {
              const pColor = PLAYER_COLORS[p.slot];
              const raceLabel = p.race === 'random' ? 'Random' : RACES[p.race].name;
              return (
                <div
                  key={p.slot}
                  className="rounded-lg bg-[#1d170e] border border-[#4a3c22] px-3 py-1.5 text-xs flex items-center gap-2"
                >
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: pColor.hex }} />
                  <span className="font-bold text-stone-100">{p.name}</span>
                  <span className="text-[#fbd85d] font-data font-bold">{p.elo} Elo</span>
                  <span className="text-[#a99e82] font-data">
                    T{p.team} · {raceLabel}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // ==================== CREATE OR JOIN VIEW ====================
  if (!party || mySlot === null) {
    const onlineCount = livePresence?.playersOnline ?? null;
    const queue1v1Count = livePresence?.queues['1v1'] ?? 0;
    const queue2v2Count = livePresence?.queues['2v2'] ?? 0;

    return (
      <div className="space-y-4">
        {/* Live Players Online Indicator near top of Online Menu */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#16120b] border border-[#5d4a26]/80 px-3.5 py-2 text-xs">
          <div className="flex items-center gap-2 font-data font-bold text-[#f3e6c4]">
            <span
              className={`inline-block w-2 h-2 rounded-full ${
                onlineCount !== null && connectionStatus === 'connected'
                  ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]'
                  : onlineCount !== null
                  ? 'bg-emerald-400/80'
                  : 'bg-amber-400 animate-pulse'
              }`}
              aria-hidden="true"
            />
            <span>
              {onlineCount === null
                ? 'Checking players online...'
                : `${onlineCount} ${onlineCount === 1 ? 'player' : 'players'} online`}
            </span>
          </div>
          <span className="text-[11px] text-[#a99e82]">Live server status</span>
        </div>

        {isDevPreviewHost && (
          <div className="rounded-lg bg-amber-950/60 border border-amber-500/60 px-3 py-2 text-xs text-amber-200 leading-snug">
            You&apos;re in the private AI Studio editor preview. To play with friends, open your{' '}
            <strong>published URL</strong> in a browser tab and enter matchmaking or create a party there so all players connect to the same server.
          </div>
        )}
        {/* Player Name & Elo */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="w-full max-w-xs">
            <label
              htmlFor="party-player-name"
              className="block text-[11px] font-bold tracking-widest uppercase text-[#cbbd9b] mb-1.5"
            >
              Your Display Name
            </label>
            <input
              id="party-player-name"
              type="text"
              maxLength={18}
              value={playerName}
              onChange={(e) => onChangePlayerName(e.target.value)}
              placeholder="Commander"
              className="w-full rounded-lg bg-[#16120b] border border-[#5d4a26] focus:border-[#e8b43c] outline-none px-3 py-2 text-sm text-stone-100 placeholder-[#756a52]"
            />
          </div>

          <button
            type="button"
            onClick={onOpenProfile}
            className="rounded-lg bg-[#1b160d] hover:bg-[#2a2112] border border-[#7c612b] px-3.5 py-2 flex items-center gap-2.5 text-left cursor-pointer transition-colors"
          >
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#a99e82]">
                Your Online Rating
              </div>
              <div className="font-data text-sm font-bold text-[#fbd85d]">
                {playerElo} Elo · View Profile
              </div>
            </div>
          </button>
        </div>

        {/* YOUR TAXON */}
        <div>
          <div className="text-[11px] font-bold tracking-widest uppercase text-[#cbbd9b] mb-1.5">
            Starting Taxon
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {RACE_LIST.map((rId) => (
              <RaceCardButton
                key={rId}
                raceId={rId}
                active={playerRace === rId}
                onClick={() => onSelectLocalRace(rId)}
                compact
              />
            ))}
            <button
              type="button"
              onClick={() => onSelectLocalRace('random')}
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

        {error && (
          <div className="rounded-lg bg-rose-950/70 border border-rose-500/70 px-3 py-2 text-xs text-rose-200 font-semibold">
            {error}
          </div>
        )}

        {/* QUICK MATCHMAKING (1v1 & 2v2) */}
        <div className="bg-[#1b160d] border border-[#6e5629] rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-sm text-[#fbd85d]">Quick Matchmaking</div>
              <div className="text-xs text-[#cbbd9b]">
                Queue against random online opponents, then vote on a map together.
              </div>
            </div>
          </div>

          <div className="rounded-lg bg-amber-950/50 border border-amber-600/50 px-3 py-2 text-xs text-amber-200 leading-relaxed">
            This is a new game — please don&apos;t expect to queue up into an online match very fast, if at all. For an instant match, invite a friend with a Party Code or play Solo Skirmish.
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="flex flex-col gap-1.5">
              <button
                type="button"
                onClick={() => onJoinQuickMatch('1v1')}
                disabled={connectionStatus === 'connecting'}
                className="bw-gold-btn rounded-lg px-4 py-3 disabled:opacity-60 font-bold text-sm cursor-pointer whitespace-nowrap flex items-center justify-center gap-2"
              >
                <Swords className="w-4 h-4" />
                <span>Find 1v1 Match</span>
              </button>
              <div
                className={`text-center font-data text-[11px] font-semibold ${
                  queue1v1Count > 0 ? 'text-emerald-300' : 'text-[#a99e82]'
                }`}
              >
                {livePresence === null
                  ? 'Checking 1v1 queue...'
                  : `${queue1v1Count} waiting in 1v1 queue`}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <button
                type="button"
                onClick={() => onJoinQuickMatch('2v2')}
                disabled={connectionStatus === 'connecting'}
                className="bw-gold-btn rounded-lg px-4 py-3 disabled:opacity-60 font-bold text-sm cursor-pointer whitespace-nowrap flex items-center justify-center gap-2"
              >
                <Users className="w-4 h-4" />
                <span>Find 2v2 Match</span>
              </button>
              <div
                className={`text-center font-data text-[11px] font-semibold ${
                  queue2v2Count > 0 ? 'text-emerald-300' : 'text-[#a99e82]'
                }`}
              >
                {livePresence === null
                  ? 'Checking 2v2 queue...'
                  : `${queue2v2Count} waiting in 2v2 queue`}
              </div>
            </div>
          </div>
        </div>

        {/* CREATE vs JOIN CUSTOM PARTY */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="bg-[#1b160d] border border-[#4b3e24] rounded-xl p-4 flex flex-col justify-between">
            <div className="font-bold text-sm text-[#fbd85d]">Create Custom Party</div>
            <button
              type="button"
              onClick={onCreateParty}
              disabled={connectionStatus === 'connecting'}
              className="bw-bronze-btn mt-4 w-full rounded-lg px-4 py-2.5 disabled:opacity-60 font-bold text-sm cursor-pointer whitespace-nowrap"
            >
              {connectionStatus === 'connecting' ? 'Connecting...' : 'Create Party'}
            </button>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (joinCode.trim().length >= 4) {
                onJoinParty(joinCode.trim().toUpperCase());
              }
            }}
            className="bg-[#1b160d] border border-[#4b3e24] rounded-xl p-4 flex flex-col justify-between"
          >
            <div>
              <div className="font-bold text-sm text-stone-100">Join Party with Code</div>
              <input
                type="text"
                maxLength={8}
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                placeholder="K7M4PQ"
                className="mt-2.5 w-full rounded-lg bg-[#120f09] border border-[#5d4a26] focus:border-[#e8b43c] outline-none px-3 py-2 text-center font-data text-base font-bold tracking-[0.2em] text-[#fbd85d] placeholder-[#5e543f] uppercase"
              />
            </div>
            <button
              type="submit"
              disabled={joinCode.trim().length < 4 || connectionStatus === 'connecting'}
              className="bw-bronze-btn mt-3 w-full rounded-lg px-4 py-2.5 disabled:opacity-45 font-bold text-sm cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              Join Party
            </button>
          </form>
        </div>

        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={onOpenGuide}
            className="bw-bronze-btn rounded-lg px-6 py-2 font-bold text-xs cursor-pointer whitespace-nowrap"
          >
            Beast Guide
          </button>
        </div>
      </div>
    );
  }

  // ==================== LOBBY VIEW ====================
  const me = party.members.find((m) => m.slot === mySlot);
  const isHost = Boolean(me?.isHost);
  const maxAi = Math.max(0, 4 - party.members.length);
  const effectiveAi = party.fillWithAi ? Math.min(maxAi, party.aiCount) : 0;
  const totalPlayers = party.members.length + effectiveAi;
  const allGuestsReady = party.members.every((m) => m.isHost || m.ready);
  const activeTeamSet = new Set<TeamId>();
  for (const m of party.members) activeTeamSet.add(m.team ?? ((m.slot + 1) as TeamId));
  for (let i = 0; i < effectiveAi; i++) {
    activeTeamSet.add(party.aiTeams?.[i] ?? (((i + 2) as TeamId)));
  }
  const hasOpposingTeams = activeTeamSet.size >= 2;
  const canStart = isHost && totalPlayers >= 2 && allGuestsReady && hasOpposingTeams;

  const handleCycleAiRace = (idx: number) => {
    if (!isHost) return;
    const next = [...party.aiRaces];
    const cur = next[idx] ?? 'mammals';
    next[idx] = RACE_CHOICE_LIST[(RACE_CHOICE_LIST.indexOf(cur) + 1) % RACE_CHOICE_LIST.length];
    onUpdateSettings({ aiRaces: next });
  };

  const handleSetAiTeam = (idx: number, team: TeamId) => {
    if (!isHost) return;
    const next: TeamId[] = [...(party.aiTeams ?? [2, 3, 4])];
    next[idx] = team;
    onUpdateSettings({ aiTeams: next });
  };

  return (
    <div className="space-y-4">
      {/* CODE & STATUS HEADER */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[#1a150d] border border-[#5d4a26] rounded-lg px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 text-xs text-[#bdb194]">
            <Users className="w-4 h-4 text-[#fbd85d]" />
            <span>Party Code:</span>
          </div>
          <span className="font-data text-lg font-extrabold tracking-[0.22em] text-[#fbd85d] bg-[#2a2215] border border-[#7c612b] rounded px-2.5 py-0.5">
            {party.code}
          </span>
          <button
            type="button"
            onClick={handleCopyCode}
            className="inline-flex items-center gap-1 rounded px-2.5 py-1 bg-[#2e2516] hover:bg-[#3d311d] border border-[#6e562b] text-xs font-semibold text-stone-100 cursor-pointer whitespace-nowrap"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'Copied' : 'Copy Code'}</span>
          </button>
          <button
            type="button"
            onClick={handleCopyInviteLink}
            className="inline-flex items-center gap-1 rounded px-2.5 py-1 bg-[#2e2516] hover:bg-[#3d311d] border border-[#6e562b] text-xs font-semibold text-[#fbd85d] cursor-pointer whitespace-nowrap"
          >
            {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Link2 className="w-3.5 h-3.5" />}
            <span>{copiedLink ? 'Link Copied' : 'Copy Invite Link'}</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onLeaveParty}
          className="inline-flex items-center gap-1.5 rounded px-2.5 py-1 bg-rose-950/60 hover:bg-rose-900/70 border border-rose-700/70 text-xs font-semibold text-rose-200 cursor-pointer whitespace-nowrap"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Leave</span>
        </button>
      </div>

      {isDevPreviewHost && (
        <div className="rounded-lg bg-amber-950/60 border border-amber-500/60 px-3 py-2 text-xs text-amber-200 leading-snug">
          Note: This lobby was created in the private editor preview, so friends on the published URL won&apos;t see this code. Open the <strong>published URL</strong> in your browser to host for friends.
        </div>
      )}

      {error && (
        <div className="rounded-lg bg-rose-950/70 border border-rose-500/70 px-3 py-2 text-xs text-rose-200 font-semibold">
          {error}
        </div>
      )}

      {/* PLAYERS LIST */}
      <div>
        <div className="text-[11px] font-semibold tracking-widest uppercase text-[#a89c7c] mb-1.5">
          Players ({party.members.length}/4)
        </div>
        <div className="space-y-2">
          {party.members.map((m) => {
            const pColor = PLAYER_COLORS[m.slot];
            const isMe = m.slot === mySlot;
            const mTeam = m.team ?? ((m.slot + 1) as TeamId);
            const myTeam = me?.team ?? 1;
            const isAlly = !isMe && mTeam === myTeam;
            return (
              <div
                key={m.slot}
                className={`rounded-lg px-3 py-2 border flex flex-wrap items-center justify-between gap-2 ${
                  isMe
                    ? 'bg-[#342a18] border-[#b98d36]'
                    : isAlly
                    ? 'bg-[#1c2b1d] border-emerald-700/70'
                    : 'bg-[#261f13] border-[#4b3e24]'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <span
                    className="w-3.5 h-3.5 rounded-xs shrink-0"
                    style={{ backgroundColor: pColor.hex }}
                    title={pColor.name}
                  />
                  {m.race === 'random' ? (
                    <div className="w-6 h-6 shrink-0 rounded bg-[#141009] border border-[#5d4a26] flex items-center justify-center">
                      <Shuffle className="w-3.5 h-3.5 text-[#fbd85d]" />
                    </div>
                  ) : (
                    <img
                      src={getEntityIconUrl('unit', RACES[m.race].workerId, m.slot)}
                      alt={RACES[m.race].name}
                      className="w-6 h-6 shrink-0"
                    />
                  )}
                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-bold text-stone-100">
                      <span>{m.name}</span>
                      <span className="text-[11px] font-data font-bold text-[#fbd85d]">
                        ({m.elo} Elo)
                      </span>
                      {isMe && <span className="text-[10px] text-[#fbd85d]">(You)</span>}
                      {isAlly && <span className="text-[10px] text-emerald-300">(Ally)</span>}
                      {m.isHost && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-[#4b3a17] text-[#fbd85d] border border-[#96742b]">
                          <Crown className="w-2.5 h-2.5" /> Host
                        </span>
                      )}
                      {!m.connected && (
                        <span className="text-[10px] text-rose-300">(Reconnecting...)</span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#bdb194]">
                      {pColor.name} · {m.race === 'random' ? 'Random' : RACES[m.race].name} · Team {mTeam}
                    </div>
                  </div>
                </div>

                {isMe ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {RACE_CHOICE_LIST.map((rId) => (
                      <button
                        key={rId}
                        type="button"
                        onClick={() => onUpdateMyRace(rId)}
                        className={`rounded px-2.5 py-1 text-[11px] font-bold border cursor-pointer whitespace-nowrap ${
                          m.race === rId
                            ? 'bg-[#46371c] border-[#e8b43c] text-[#fbd85d]'
                            : 'bg-[#221c12] border-[#4b3e24] text-stone-300 hover:border-[#8f743e]'
                        }`}
                      >
                        {rId === 'random' ? 'Random' : RACES[rId].name}
                      </button>
                    ))}
                    <div className="flex items-center gap-0.5 pl-1 border-l border-[#4b3e24]">
                      {TEAM_LIST.map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => onUpdateMyTeam(t)}
                          className={`rounded px-1.5 py-1 text-[10px] font-data font-bold border cursor-pointer whitespace-nowrap ${
                            mTeam === t
                              ? 'bg-[#46371c] border-[#e8b43c] text-[#fbd85d]'
                              : 'bg-[#1a150c] border-[#4b3e24] text-[#cbbd9b] hover:border-[#8f743e]'
                          }`}
                        >
                          T{t}
                        </button>
                      ))}
                    </div>
                    {!m.isHost && (
                      <button
                        type="button"
                        onClick={onToggleReady}
                        className={`ml-1 rounded px-2.5 py-1 text-[11px] font-bold border cursor-pointer whitespace-nowrap ${
                          m.ready
                            ? 'bg-emerald-900/70 border-emerald-400 text-emerald-200'
                            : 'bg-[#2e2516] border-[#7c612b] text-stone-200 hover:border-[#e8b43c]'
                        }`}
                      >
                        {m.ready ? 'Ready ✓' : 'Ready'}
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`text-[11px] font-data font-bold px-2 py-0.5 rounded border ${
                        isAlly
                          ? 'bg-emerald-950/70 border-emerald-500/70 text-emerald-300'
                          : 'bg-[#1c170e] border-[#5d4a26] text-[#fbd85d]'
                      }`}
                    >
                      T{mTeam}
                    </span>
                    <span
                      className={`text-xs font-bold px-2 py-0.5 rounded border ${
                        m.isHost || m.ready
                          ? 'bg-emerald-950/60 border-emerald-600/60 text-emerald-300'
                          : 'bg-[#1c170e] border-[#4b3e24] text-[#9e9174]'
                      }`}
                    >
                      {m.isHost ? 'Host' : m.ready ? 'Ready' : 'Picking...'}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* MAP */}
      <div>
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <div className="text-[11px] font-semibold tracking-widest uppercase text-[#a89c7c]">
            Map {!isHost && <span className="text-[#8e8266] normal-case">(Host selects)</span>}
          </div>
          <button
            type="button"
            onClick={() => setPreviewMapId(party.mapId)}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 bg-[#2a2215] hover:bg-[#3b2f17] border border-[#6e562b] hover:border-[#e8b43c] text-[11px] font-bold text-[#fbd85d] cursor-pointer transition-colors whitespace-nowrap"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>View Maps</span>
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {MAPS.map((m) => {
            const active = party.mapId === m.id;
            return (
              <div
                key={m.id}
                onClick={() => {
                  if (isHost) onUpdateSettings({ mapId: m.id });
                }}
                role={isHost ? 'button' : undefined}
                tabIndex={isHost ? 0 : undefined}
                onKeyDown={(e) => {
                  if (isHost && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    onUpdateSettings({ mapId: m.id });
                  }
                }}
                className={`relative rounded-lg px-2 py-2 text-center transition-colors border flex flex-col items-center ${
                  isHost ? 'cursor-pointer' : 'cursor-default'
                } ${
                  active
                    ? 'bg-[#3b2f17] border-[#e8b43c] text-stone-100'
                    : 'bg-[#2a2215] border-[#4b3e24] text-stone-300'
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
                  className="absolute top-1.5 right-1.5 p-1 rounded bg-[#16120b]/85 hover:bg-[#3b2f17] border border-[#5d4a26] hover:border-[#e8b43c] text-[#d6cbb0] hover:text-[#fbd85d] cursor-pointer"
                >
                  <Eye className="w-3 h-3" />
                </button>
                <img
                  src={getMapThumbnailUrl(m.id)}
                  alt={m.name}
                  className="w-10 h-10 rounded border border-[#5d4a26] mb-1 object-cover"
                />
                <div className="font-bold text-xs leading-tight">{m.name}</div>
                <div className="text-[10px] text-[#bdb194] mt-0.5 leading-tight">{m.subtitle}</div>
              </div>
            );
          })}
        </div>
      </div>

      {/* OPTIONAL AI BOTS */}
      {maxAi > 0 && (
        <div className="bg-[#1b160e] border border-[#4b3e24] rounded-lg px-3.5 py-2.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-stone-200">Computer Rivals</span>
            <div className="flex items-center gap-1.5">
              {[0, 1, 2, 3].filter((n) => n <= maxAi).map((n) => {
                const active = effectiveAi === n;
                return (
                  <button
                    key={n}
                    type="button"
                    disabled={!isHost}
                    onClick={() => onUpdateSettings({ fillWithAi: n > 0, aiCount: n })}
                    className={`rounded px-2.5 py-1 text-xs font-bold border whitespace-nowrap ${
                      isHost ? 'cursor-pointer' : 'cursor-default'
                    } ${
                      active
                        ? 'bg-[#3b2f17] border-[#e8b43c] text-[#fbd85d]'
                        : 'bg-[#2a2215] border-[#4b3e24] text-stone-300'
                    }`}
                  >
                    {n === 0 ? 'None' : `${n} AI`}
                  </button>
                );
              })}
            </div>
          </div>

          {effectiveAi > 0 && (
            <div className="space-y-2 pt-1.5 border-t border-[#362c1a]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {Array.from({ length: effectiveAi }).map((_, idx) => {
                    const aiRace = party.aiRaces[idx] ?? 'mammals';
                    const aiTeam = party.aiTeams?.[idx] ?? (((idx + 2) as TeamId));
                    const isAllyAi = aiTeam === (me?.team ?? 1);
                    return (
                      <div
                        key={idx}
                        className={`inline-flex items-center gap-1.5 rounded px-2 py-1 border ${
                          isAllyAi ? 'bg-[#1a291b] border-emerald-700/70' : 'bg-[#2a2215] border-[#5d4a26]'
                        }`}
                      >
                        <button
                          type="button"
                          disabled={!isHost}
                          onClick={() => handleCycleAiRace(idx)}
                          className={`inline-flex items-center gap-1 text-[11px] font-semibold text-stone-200 whitespace-nowrap ${
                            isHost ? 'cursor-pointer hover:text-[#fbd85d]' : 'cursor-default'
                          }`}
                        >
                          <span>AI {idx + 1}: {aiRace === 'random' ? 'Random' : RACES[aiRace].name}</span>
                          {isHost && <RefreshCw className="w-2.5 h-2.5 text-[#a89c7c]" />}
                        </button>
                        <div className="flex items-center gap-0.5 pl-1 border-l border-[#4b3e24]">
                          {TEAM_LIST.map((t) => (
                            <button
                              key={t}
                              type="button"
                              disabled={!isHost}
                              onClick={() => handleSetAiTeam(idx, t)}
                              className={`rounded px-1.5 py-0.5 text-[10px] font-data font-bold border whitespace-nowrap ${
                                isHost ? 'cursor-pointer' : 'cursor-default'
                              } ${
                                aiTeam === t
                                  ? t === (me?.team ?? 1)
                                    ? 'bg-emerald-900/70 border-emerald-400 text-emerald-200'
                                    : 'bg-[#46371c] border-[#e8b43c] text-[#fbd85d]'
                                  : 'bg-[#1a150c] border-[#4b3e24] text-[#a89c7c]'
                              }`}
                            >
                              T{t}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {DIFFICULTY_LIST.map((d) => (
                    <button
                      key={d}
                      type="button"
                      disabled={!isHost}
                      onClick={() => onUpdateSettings({ difficulty: d })}
                      className={`rounded px-2.5 py-1 text-[11px] font-semibold capitalize border whitespace-nowrap ${
                        isHost ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        party.difficulty === d
                          ? 'bg-[#3b2f17] border-[#e8b43c] text-stone-100'
                          : 'bg-[#261f13] border-[#4b3e24] text-stone-300'
                      }`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* START / READY FOOTER */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <button
          type="button"
          onClick={onOpenGuide}
          className="bw-bronze-btn rounded-lg px-5 py-2.5 font-bold text-sm cursor-pointer whitespace-nowrap"
        >
          Beast Guide
        </button>

        {isHost ? (
          <div className="flex items-center gap-3">
            {totalPlayers < 2 && (
              <span className="text-xs text-[#bdb194]">
                Share code <strong className="text-[#fbd85d]">{party.code}</strong> or add 1 AI
              </span>
            )}
            {totalPlayers >= 2 && !hasOpposingTeams && (
              <span className="text-xs text-rose-300">Assign at least 2 opposing teams...</span>
            )}
            {totalPlayers >= 2 && hasOpposingTeams && !allGuestsReady && (
              <span className="text-xs text-amber-300">Waiting for friends to click Ready...</span>
            )}
            <button
              type="button"
              disabled={!canStart}
              onClick={onStartBattle}
              className="bw-gold-btn rounded-lg px-7 py-2.5 disabled:opacity-45 disabled:cursor-not-allowed font-bold text-sm cursor-pointer whitespace-nowrap"
            >
              Start Party Battle
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <span className="text-xs text-[#bdb194]">
              {me?.ready ? 'Ready! Waiting for host to start...' : 'Pick your taxon and click Ready'}
            </span>
            <button
              type="button"
              onClick={onToggleReady}
              className={`rounded-lg px-6 py-2.5 font-bold text-sm cursor-pointer shadow-md border whitespace-nowrap ${
                me?.ready
                  ? 'bg-emerald-700 hover:bg-emerald-600 border-emerald-400 text-white'
                  : 'bw-gold-btn'
              }`}
            >
              {me?.ready ? 'Ready ✓' : 'Ready Up'}
            </button>
          </div>
        )}
      </div>

      {previewMapId && (
        <MapPreviewModal
          initialMapId={previewMapId}
          selectedMapId={party.mapId}
          canSelect={isHost}
          onSelectMap={(id) => onUpdateSettings({ mapId: id })}
          onClose={() => setPreviewMapId(null)}
        />
      )}
    </div>
  );
};
