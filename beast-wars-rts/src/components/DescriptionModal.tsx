import React, { useEffect } from 'react';
import { Crown, ScrollText, Shield, Swords, Users, X } from 'lucide-react';
import { TaxonSymbol } from './RaceCardButton';

interface DescriptionModalProps {
  open: boolean;
  onClose: () => void;
}

export const DescriptionModal: React.FC<DescriptionModalProps> = ({ open, onClose }) => {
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

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bw-panel rounded-2xl w-full max-w-2xl p-6 text-stone-100 relative max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#4a3c22] shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#2a2112] border border-[#8f743e] flex items-center justify-center shrink-0">
              <ScrollText className="w-5 h-5 text-[#fbd85d]" />
            </div>
            <div>
              <h2 className="font-pixel text-lg sm:text-xl text-[#fbd85d]">
                About Claw and Colony
              </h2>
              <p className="text-xs text-[#bdb194]">Origins, Taxa, and battlefield rules</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Description"
            className="bw-bronze-btn rounded-lg p-1.5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4 overflow-y-auto bw-scroll pr-1 text-sm text-[#e7dcc0] leading-relaxed">
          <div className="rounded-xl bg-[#18130c] border border-[#6e5629] p-4 space-y-2.5 shadow-inner">
            <p className="text-stone-100">
              Claw and Colony was created by{' '}
              <strong className="text-[#fbd85d]">Logan Polinsky Palmer</strong> with the help of
              Google AI Studio. The game was heavily inspired by the famous{' '}
              <strong className="text-[#fbd85d]">StarCraft</strong> franchise, trading sci-fi
              factions for three asymmetric biological Taxa competing for berries, territory, and
              dominance across handcrafted battlegrounds.
            </p>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-bold tracking-widest uppercase text-[#cbbd9b]">
              How Claw and Colony Is Played
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
              <div className="bw-slot rounded-xl p-3.5 border border-[#4b3e24] space-y-1">
                <div className="flex items-center gap-1.5 font-bold text-[#fbd85d]">
                  <Crown className="w-3.5 h-3.5" />
                  <span>Economy &amp; Expansion</span>
                </div>
                <p className="text-[#d6cbb0] leading-relaxed">
                  Command workers to harvest wild berry patches, construct supply buildings to raise
                  your population limit (up to a 150 cap), and expand to natural mineral bases as
                  patches run dry.
                </p>
              </div>

              <div className="bw-slot rounded-xl p-3.5 border border-[#4b3e24] space-y-1">
                <div className="flex items-center gap-1.5 font-bold text-[#fbd85d]">
                  <Swords className="w-3.5 h-3.5" />
                  <span>Tech, Micro &amp; Victory</span>
                </div>
                <p className="text-[#d6cbb0] leading-relaxed">
                  Research Taxon-wide upgrades, use active abilities like Chameleon cloaking or
                  Elephant transport, and win by destroying all completed enemy structures larger
                  than 1×1.
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-bold tracking-widest uppercase text-[#cbbd9b]">
              The Three Playable Taxa
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              <div className="rounded-xl bg-[#1a2210] border border-[#5f5d28] p-3 space-y-1.5">
                <div className="flex items-center gap-2 font-bold text-[#fef08a]">
                  <TaxonSymbol raceId="insects" className="w-6 h-6 shrink-0" />
                  <span>Insects</span>
                </div>
                <p className="text-[#d6cbb0] leading-relaxed">
                  Overwhelm foes with rapid swarms and aerial raids led by Kamikaze Wasps,
                  Razor Mantises, and the towering Queen Bee.
                </p>
              </div>

              <div className="rounded-xl bg-[#112117] border border-[#3a6246] p-3 space-y-1.5">
                <div className="flex items-center gap-2 font-bold text-[#bbf7d0]">
                  <TaxonSymbol raceId="reptiles" className="w-6 h-6 shrink-0" />
                  <span>Reptiles</span>
                </div>
                <p className="text-[#d6cbb0] leading-relaxed">
                  Control territory through stealth ambushes and heavy armor using cloaking
                  Chameleons, fortified Ancient Tortoises, and the apex T-Rex.
                </p>
              </div>

              <div className="rounded-xl bg-[#26170c] border border-[#784e2d] p-3 space-y-1.5">
                <div className="flex items-center gap-2 font-bold text-[#fed7aa]">
                  <TaxonSymbol raceId="mammals" className="w-6 h-6 shrink-0" />
                  <span>Mammals</span>
                </div>
                <p className="text-[#d6cbb0] leading-relaxed">
                  Break enemy lines with pack synergy and brute endurance using Grey Wolves,
                  mobile War Elephants, and the Colossal Mammoth.
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <div className="bw-slot rounded-xl p-3.5 border border-[#4b3e24] space-y-1">
              <div className="flex items-center gap-1.5 font-bold text-emerald-300">
                <Users className="w-3.5 h-3.5" />
                <span>Online Ranked &amp; Parties</span>
              </div>
              <p className="text-[#d6cbb0] leading-relaxed">
                Queue into ranked 1v1 or 2v2 matchmaking with live map voting and Elo ratings,
                climb the Top 20 Leaderboard, or share a party code to play with friends.
              </p>
            </div>

            <div className="bw-slot rounded-xl p-3.5 border border-[#4b3e24] space-y-1">
              <div className="flex items-center gap-1.5 font-bold text-amber-300">
                <Shield className="w-3.5 h-3.5" />
                <span>Skirmish, Replays &amp; Sandbox</span>
              </div>
              <p className="text-[#d6cbb0] leading-relaxed">
                Battle Easy through Impossible AI commanders across 10 maps, study matches in
                Replay mode, or experiment freely inside the open Sandbox arena.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
