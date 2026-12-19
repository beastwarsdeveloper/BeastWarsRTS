import React, { useEffect, useState } from 'react';
import { Award, Check, Flame, Trophy, User, X } from 'lucide-react';
import { RACES } from '../game/factions';
import { getEntityIconUrl } from '../game/pixelSprites';
import { getProfileTotals, PlayerProfile, sanitizeProfileName } from '../game/profile';
import { RaceId } from '../game/types';

interface ProfileModalProps {
  open: boolean;
  profile: PlayerProfile;
  nameError: string | null;
  onClearNameError: () => void;
  onSaveName: (name: string) => void;
  onClose: () => void;
}

const RACE_LIST: RaceId[] = ['insects', 'reptiles', 'mammals'];

export const ProfileModal: React.FC<ProfileModalProps> = ({
  open,
  profile,
  nameError,
  onClearNameError,
  onSaveName,
  onClose,
}) => {
  const [draftName, setDraftName] = useState(profile.name);
  const [pendingSave, setPendingSave] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    if (open) {
      setDraftName(profile.name);
      setPendingSave(false);
      setSavedNotice(false);
    }
  }, [open, profile.name]);

  useEffect(() => {
    if (nameError) {
      setPendingSave(false);
      setSavedNotice(false);
    }
  }, [nameError]);

  useEffect(() => {
    if (pendingSave && !nameError && profile.name === sanitizeProfileName(draftName)) {
      setPendingSave(false);
      setSavedNotice(true);
      const t = window.setTimeout(() => setSavedNotice(false), 1800);
      return () => window.clearTimeout(t);
    }
  }, [pendingSave, nameError, profile.name, draftName]);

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

  const totals = getProfileTotals(profile);
  const winRate =
    totals.totalGames > 0 ? Math.round((totals.totalWins / totals.totalGames) * 100) : 0;

  const handleSubmitName = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = sanitizeProfileName(draftName);
    setDraftName(cleaned);
    onClearNameError();
    if (cleaned === profile.name) {
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 1800);
      return;
    }
    setPendingSave(true);
    onSaveName(cleaned);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bw-panel rounded-2xl w-full max-w-xl p-6 text-stone-100 relative max-h-[90vh] overflow-y-auto bw-scroll"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#4a3c22]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#2a2112] border border-[#8f743e] flex items-center justify-center shrink-0">
              <User className="w-5 h-5 text-[#fbd85d]" />
            </div>
            <div>
              <h2 className="font-pixel text-lg sm:text-xl text-[#fbd85d]">Commander Profile</h2>
              <p className="text-xs text-[#bdb194]">
                Remembered in this browser across matches and sessions
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Profile"
            className="bw-bronze-btn rounded-lg p-1.5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Unique Display Name Form */}
        <form onSubmit={handleSubmitName} className="mt-5 space-y-2">
          <label
            htmlFor="profile-display-name"
            className="block text-[11px] font-bold tracking-widest uppercase text-[#cbbd9b]"
          >
            Unique Online Display Name
          </label>
          <div className="flex items-center gap-2">
            <input
              id="profile-display-name"
              type="text"
              maxLength={18}
              value={draftName}
              onChange={(e) => {
                setDraftName(e.target.value);
                if (nameError) onClearNameError();
              }}
              placeholder="Commander"
              className="flex-1 rounded-lg bg-[#16120b] border border-[#5d4a26] focus:border-[#e8b43c] outline-none px-3.5 py-2 text-sm font-semibold text-stone-100 placeholder-[#756a52]"
            />
            <button
              type="submit"
              disabled={pendingSave}
              className="bw-gold-btn inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-60"
            >
              {savedNotice ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-900" />
                  <span>Saved</span>
                </>
              ) : pendingSave ? (
                <span>Checking...</span>
              ) : (
                <span>Save Name</span>
              )}
            </button>
          </div>
          {nameError && (
            <div className="rounded-lg bg-rose-950/75 border border-rose-500/70 px-3 py-1.5 text-xs text-rose-200 font-semibold">
              {nameError}
            </div>
          )}
        </form>

        {/* Top Summary Metrics: Elo, General Wins, Most Played Taxon */}
        <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="bw-slot rounded-xl p-3.5 border border-[#8f743e]/80">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-[#cbbd9b]">
              <span>Online Elo</span>
              <Trophy className="w-3.5 h-3.5 text-[#fbd85d]" />
            </div>
            <div className="font-data text-2xl font-extrabold text-[#fbd85d] mt-1 tabular-nums">
              {profile.elo}
            </div>
            <div className="text-[11px] text-[#a99e82] mt-0.5 font-data">
              {profile.onlineWins}W · {profile.onlineLosses}L ranked
            </div>
          </div>

          <div className="bw-slot rounded-xl p-3.5 border border-[#4b3e24]">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-[#cbbd9b]">
              <span>Total Wins</span>
              <Award className="w-3.5 h-3.5 text-emerald-300" />
            </div>
            <div className="font-data text-2xl font-extrabold text-emerald-300 mt-1 tabular-nums">
              {totals.totalWins}
            </div>
            <div className="text-[11px] text-[#a99e82] mt-0.5 font-data">
              {totals.totalGames > 0
                ? `${totals.totalGames} games (${winRate}% win rate)`
                : 'No completed games yet'}
            </div>
          </div>

          <div className="bw-slot rounded-xl p-3.5 border border-[#4b3e24]">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-[#cbbd9b]">
              <span>Most Played Taxon</span>
              <Flame className="w-3.5 h-3.5 text-amber-300" />
            </div>
            {totals.mostPlayedFaction ? (
              <div className="flex items-center gap-2 mt-1.5">
                <img
                  src={getEntityIconUrl(
                    'unit',
                    RACES[totals.mostPlayedFaction.race].workerId,
                    0
                  )}
                  alt={RACES[totals.mostPlayedFaction.race].name}
                  className="w-7 h-5 object-contain shrink-0 pixelated"
                />
                <div className="min-w-0">
                  <div className="font-bold text-sm text-stone-100 truncate">
                    {RACES[totals.mostPlayedFaction.race].name}
                  </div>
                  <div className="text-[11px] font-data text-[#a99e82]">
                    {totals.mostPlayedFaction.games}{' '}
                    {totals.mostPlayedFaction.games === 1 ? 'match' : 'matches'}
                  </div>
                </div>
              </div>
            ) : (
              <div className="mt-2 text-xs text-[#8f846b]">Play a match to track</div>
            )}
          </div>
        </div>

        {/* Wins By Taxon */}
        <div className="mt-5">
          <div className="text-[11px] font-bold tracking-widest uppercase text-[#cbbd9b] mb-2">
            Wins by Taxon
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {RACE_LIST.map((rId) => {
              const rMeta = RACES[rId];
              const wins = totals.factionWins[rId];
              const games = totals.factionGames[rId];
              const isFav = totals.mostPlayedFaction?.race === rId;
              return (
                <div
                  key={rId}
                  className={`rounded-xl p-3 border flex items-center gap-3 ${
                    isFav
                      ? 'bg-[#2a2112] border-[#c4973b]'
                      : 'bg-[#17130c] border-[#4b3e24]'
                  }`}
                >
                  <div className="w-10 h-10 rounded-lg bg-[#120e08] border border-[#5d4a26] flex items-center justify-center shrink-0">
                    <img
                      src={getEntityIconUrl('unit', rMeta.workerId, 0)}
                      alt={rMeta.name}
                      className="w-7 h-5 object-contain pixelated"
                    />
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-xs text-stone-100">{rMeta.name}</div>
                    <div className="font-data text-base font-bold text-[#fbd85d] leading-tight">
                      {wins} {wins === 1 ? 'Win' : 'Wins'}
                    </div>
                    <div className="text-[10px] font-data text-[#a99e82]">
                      {games} {games === 1 ? 'game' : 'games'}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
