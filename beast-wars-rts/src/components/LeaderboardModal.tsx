import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw, Trophy, X } from 'lucide-react';
import { LeaderboardEntry } from '../game/partyTypes';

interface LeaderboardModalProps {
  open: boolean;
  currentPlayerName: string;
  onClose: () => void;
}

export const LeaderboardModal: React.FC<LeaderboardModalProps> = ({
  open,
  currentPlayerName,
  onClose,
}) => {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchLeaderboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/leaderboard', { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as { leaderboard?: LeaderboardEntry[] };
      setEntries(Array.isArray(data.leaderboard) ? data.leaderboard.slice(0, 20) : []);
    } catch {
      setError('Unable to load the leaderboard right now.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void fetchLeaderboard();
    }
  }, [open, fetchLeaderboard]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const myKey = currentPlayerName.trim().toLowerCase();

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bw-panel rounded-2xl w-full max-w-xl p-6 text-stone-100 relative max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#4a3c22] shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#2a2112] border border-[#8f743e] flex items-center justify-center shrink-0">
              <Trophy className="w-5 h-5 text-[#fbd85d]" />
            </div>
            <div>
              <h2 className="font-pixel text-lg sm:text-xl text-[#fbd85d]">Top 20 Leaderboard</h2>
              <p className="text-xs text-[#bdb194]">Highest ranked commanders by Elo (online &amp; offline)</p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void fetchLeaderboard()}
              disabled={loading}
              title="Refresh Leaderboard"
              aria-label="Refresh Leaderboard"
              className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Leaderboard"
              className="bw-bronze-btn rounded-lg p-1.5 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="mt-4 overflow-y-auto bw-scroll pr-1 flex-1 min-h-0">
          {loading && entries.length === 0 ? (
            <div className="py-14 flex flex-col items-center justify-center gap-2.5 text-xs text-[#cbbd9b]">
              <Loader2 className="w-6 h-6 text-[#fbd85d] animate-spin" />
              <span>Loading top commanders...</span>
            </div>
          ) : error ? (
            <div className="rounded-xl bg-rose-950/70 border border-rose-500/70 px-4 py-6 text-center text-xs text-rose-200 font-semibold">
              {error}
            </div>
          ) : entries.length === 0 ? (
            <div className="rounded-xl bg-[#16120b] border border-[#4b3e24] px-4 py-10 text-center space-y-1.5">
              <div className="text-sm font-bold text-[#fbd85d]">No Ranked Commanders Yet</div>
              <p className="text-xs text-[#bdb194]">
                Open Online Play and complete a 1v1 or 2v2 match to claim #1 on the leaderboard.
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="grid grid-cols-[52px_1fr_92px_84px] items-center px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-[#9d9072]">
                <span>Rank</span>
                <span>Commander</span>
                <span className="text-right">Record</span>
                <span className="text-right">Elo</span>
              </div>

              {entries.map((entry) => {
                const isMe = entry.name.trim().toLowerCase() === myKey;
                const rankBadge =
                  entry.rank === 1
                    ? 'text-[#fbd85d] bg-[#3f2e10] border-[#e8b43c]'
                    : entry.rank === 2
                    ? 'text-stone-200 bg-[#2a2b2f] border-stone-400/70'
                    : entry.rank === 3
                    ? 'text-amber-300 bg-[#322014] border-amber-600/80'
                    : 'text-[#cbbd9b] bg-[#16120b] border-[#4b3e24]';

                return (
                  <div
                    key={`${entry.rank}-${entry.name}`}
                    className={`grid grid-cols-[52px_1fr_92px_84px] items-center rounded-xl border px-3 py-2.5 text-sm ${
                      isMe
                        ? 'bg-[#2e2412] border-[#e8b43c]/85'
                        : 'bg-[#17130c] border-[#443720]'
                    }`}
                  >
                    <div>
                      <span
                        className={`inline-flex items-center justify-center min-w-[34px] rounded-md border px-1.5 py-0.5 font-data text-xs font-extrabold tabular-nums ${rankBadge}`}
                      >
                        #{entry.rank}
                      </span>
                    </div>

                    <div className="min-w-0 pr-2 flex items-center gap-2">
                      <span className="font-bold text-stone-100 truncate">{entry.name}</span>
                      {isMe && (
                        <span className="text-[10px] font-bold text-[#fbd85d] shrink-0">(You)</span>
                      )}
                    </div>

                    <div className="text-right font-data text-xs text-[#a99e82] tabular-nums">
                      {entry.wins}W · {entry.losses}L
                    </div>

                    <div className="text-right font-data text-base font-extrabold text-[#fbd85d] tabular-nums">
                      {entry.elo}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
