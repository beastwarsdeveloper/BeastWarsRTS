import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import {
  BUILDING_DEFS,
  getBuildingsForRace,
  getUnitsForRace,
  RACES,
  UPGRADE_DEFS,
} from '../game/factions';
import { getEntityIconUrl } from '../game/pixelSprites';
import { RaceId } from '../game/types';

interface BeastGuideModalProps {
  open: boolean;
  initialRace?: RaceId;
  onClose: () => void;
}

const RACE_TABS: RaceId[] = ['insects', 'reptiles', 'mammals'];

function getUnitPortraitPx(size: number): number {
  if (size <= 11) return 38;
  if (size <= 15) return 44;
  if (size <= 20) return 50;
  if (size <= 24) return 56;
  return 62;
}

export const BeastGuideModal: React.FC<BeastGuideModalProps> = ({
  open,
  initialRace = 'insects',
  onClose,
}) => {
  const [activeRace, setActiveRace] = useState<RaceId>(initialRace);

  useEffect(() => {
    setActiveRace(initialRace);
  }, [initialRace, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const meta = RACES[activeRace];
  const units = getUnitsForRace(activeRace);
  const buildings = getBuildingsForRace(activeRace).filter((b) => !b.builtByAbilityOnly);
  const berryIconUrl = getEntityIconUrl('berry', 'berry');
  const raceUpgrade = Object.values(UPGRADE_DEFS).find((u) => u.race === activeRace && u.isRaceUpgrade);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 bw-bg flex items-center justify-center p-3 md:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-6xl max-h-[92vh] flex flex-col bw-panel rounded-2xl text-stone-100 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Bar */}
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-[#4a3c22] bg-[#18130b] shrink-0">
          <div className="flex items-center gap-3">
            <img
              src={getEntityIconUrl('unit', meta.heroIconUnitId, 0)}
              alt={meta.name}
              className="w-10 h-9 object-contain pixelated"
            />
            <div>
              <h2 className="font-pixel text-lg text-[#fbd85d]">Beast Guide</h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Beast Guide"
            className="bw-bronze-btn rounded-lg p-2 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto bw-scroll px-6 py-5 space-y-5">
          {/* Race Tabs + Race Overview */}
          <div className="flex flex-col md:flex-row md:items-stretch gap-3">
            <div className="flex items-center gap-2.5 shrink-0">
              {RACE_TABS.map((rId) => {
                const rMeta = RACES[rId];
                const isSelected = activeRace === rId;
                return (
                  <button
                    key={rId}
                    type="button"
                    onClick={() => setActiveRace(rId)}
                    className={`w-28 py-2.5 px-3 rounded-xl border-2 flex flex-col items-center gap-1.5 text-xs font-bold transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-gradient-to-b from-[#443518] to-[#2b210f] text-stone-100 shadow-md'
                        : 'bg-[#1c160d] border-[#4b3e24] text-[#cfc4a4] hover:border-[#8f743e]'
                    }`}
                    style={{
                      borderColor: isSelected ? rMeta.accentHex : undefined,
                    }}
                  >
                    <img
                      src={getEntityIconUrl('unit', rMeta.heroIconUnitId, 0)}
                      alt={rMeta.name}
                      className="w-10 h-9 object-contain pixelated"
                    />
                    <span className={isSelected ? rMeta.accentText : undefined}>{rMeta.name}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex-1 rounded-xl bg-[#18130b] border border-[#4b3e24] px-4 py-3 flex flex-col justify-center gap-1.5">
              <div className="text-xs text-[#e5dcc5] leading-relaxed">
                <strong style={{ color: meta.accentHex }}>{meta.name} Strength:</strong>{' '}
                {meta.strategySummary}
              </div>
              {raceUpgrade && (
                <div className="text-xs text-[#cfc4a4] flex flex-wrap items-center gap-1.5">
                  <strong className="text-[#fde68a]">Base Upgrade ({BUILDING_DEFS[raceUpgrade.buildingId]?.name}):</strong>
                  <span>{raceUpgrade.name}</span>
                  <span className="inline-flex items-center gap-0.5 font-data text-stone-100">
                    (<img src={berryIconUrl} alt="berries" className="w-3 h-3" />
                    {raceUpgrade.mineralCost} · {raceUpgrade.researchTime}s)
                  </span>
                  <span className="text-[#b5a98c]">— {raceUpgrade.description}</span>
                </div>
              )}
            </div>
          </div>

          {/* UNITS TABLE */}
          <section className="rounded-xl bg-[#17120a] border border-[#4a3c22] overflow-hidden">
            <div className="px-4 py-2.5 bg-[#1e180e] border-b border-[#4a3c22]">
              <h3 className="font-bold text-sm text-[#fbd85d]">Units</h3>
            </div>
            <div className="overflow-x-auto bw-scroll">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="text-[#cbbd9b] bg-[#1b150c] border-b border-[#4a3c22] text-[11px] font-bold">
                    <th className="py-2.5 pr-2 pl-4">Unit</th>
                    <th className="py-2.5 px-2.5">Health</th>
                    <th className="py-2.5 px-2.5">Damage</th>
                    <th className="py-2.5 px-2.5">Range</th>
                    <th className="py-2.5 px-2.5">Speed</th>
                    <th className="py-2.5 px-2.5">Atk Speed</th>
                    <th className="py-2.5 px-2.5">Cost</th>
                    <th className="py-2.5 px-2.5">Supply</th>
                    <th className="py-2.5 px-2.5">Trained At</th>
                    <th className="py-2.5 pl-2.5 pr-4">Upgrade</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2f2515]">
                  {units.map((u) => {
                    const upg = u.upgradeId ? UPGRADE_DEFS[u.upgradeId] : null;
                    const madeAt = BUILDING_DEFS[u.trainedAt];
                    const isFinal = u.id === 'i_queen' || u.id === 'r_trex' || u.id === 'm_mammoth';
                    const pxSize = getUnitPortraitPx(u.size);
                    const rangeLabel =
                      u.displayRange === 'None'
                        ? '—'
                        : u.displayRange === 'melee'
                        ? 'Melee'
                        : u.displayRange;

                    return (
                      <tr
                        key={u.id}
                        className={`transition-colors ${
                          isFinal ? 'bg-[#2a2011]/75 hover:bg-[#342815]' : 'hover:bg-[#241d12]'
                        }`}
                      >
                        <td className="py-2.5 pr-2 pl-4 min-w-[260px]">
                          <div className="flex items-center gap-3">
                            <div className="w-[68px] h-[56px] rounded-lg bg-[#110e08] border border-[#4e3f23] flex items-center justify-center shrink-0 p-1">
                              <img
                                src={getEntityIconUrl('unit', u.id, 0)}
                                alt={u.name}
                                style={{ width: `${pxSize}px`, height: `${pxSize}px` }}
                                className="object-contain pixelated"
                              />
                            </div>
                            <div className="min-w-0">
                              <div className={`font-bold leading-tight ${isFinal ? 'text-[#fbd85d]' : 'text-stone-100'}`}>
                                {u.name}
                                {u.spawnCount > 1 && (
                                  <span className="text-[#fbd85d] text-[11px] font-normal ml-1">
                                    ({u.spawnCount} per egg)
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-[#b5a98c] leading-snug mt-0.5">
                                {u.role}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 px-2.5 whitespace-nowrap font-data text-stone-100">
                          <span>{u.hp}</span>
                          {u.shield > 0 && (
                            <span className="text-sky-300 text-[10px] block">+{u.shield} shield</span>
                          )}
                        </td>
                        <td className="py-2.5 px-2.5 whitespace-nowrap font-data text-stone-100">
                          {u.attackDamage > 0 ? (
                            <>
                              <span>{u.attackDamage}</span>
                              {u.poisonDps > 0 && (
                                <span className="text-lime-400 text-[10px] block">
                                  +{u.poisonDps}/s poison
                                </span>
                              )}
                            </>
                          ) : (
                            <span className="text-[#8e8266]">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-2.5 font-data text-stone-200 whitespace-nowrap">
                          {rangeLabel}
                        </td>
                        <td className="py-2.5 px-2.5 font-data text-stone-200">{u.displaySpeed}</td>
                        <td className="py-2.5 px-2.5 font-data text-stone-200 whitespace-nowrap">
                          {u.attackDamage > 0 ? `${u.attackCooldown}s` : '—'}
                        </td>
                        <td className="py-2.5 px-2.5 whitespace-nowrap font-data">
                          {isFinal ? (
                            <span className="text-[#fbd85d] text-[11px]">Monument</span>
                          ) : u.mineralCost > 0 ? (
                            <span className="inline-flex items-center gap-1 text-stone-100">
                              <img src={berryIconUrl} alt="berries" className="w-3.5 h-3.5" />
                              <span>{u.mineralCost}</span>
                            </span>
                          ) : u.morphedFrom ? (
                            <span className="inline-flex items-center gap-1 text-amber-200 text-[11px]">
                              <img src={berryIconUrl} alt="berries" className="w-3.5 h-3.5" />
                              <span>80</span>
                            </span>
                          ) : (
                            <span className="text-[#e5dcc5] text-[11px]">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-2.5 font-data text-stone-200">{u.supplyCost}</td>
                        <td className="py-2.5 px-2.5 text-stone-200 min-w-[115px]">
                          <span>{u.morphedFrom ? 'Caterpillar Cocoon' : (madeAt?.name ?? '—')}</span>
                          {u.id === 'i_worker' ? (
                            <span className="block text-[10px] text-[#b5a98c]">or Larva Nest</span>
                          ) : u.requiredBuilding &&
                            u.requiredBuilding !== u.trainedAt &&
                            BUILDING_DEFS[u.requiredBuilding] ? (
                            <span className="block text-[10px] text-[#b5a98c]">
                              needs {BUILDING_DEFS[u.requiredBuilding].name}
                            </span>
                          ) : null}
                        </td>
                        <td className="py-2.5 pl-2.5 pr-4 min-w-[200px]">
                          {upg ? (
                            <div>
                              <div className="text-[#fde68a] font-bold leading-tight flex items-center gap-1.5 flex-wrap">
                                <span>{upg.name}</span>
                                <span className="inline-flex items-center gap-0.5 font-data text-[11px] font-semibold text-stone-200">
                                  <img src={berryIconUrl} alt="berries" className="w-3 h-3" />
                                  {upg.mineralCost} · {upg.researchTime}s
                                </span>
                              </div>
                              <div className="text-[11px] text-[#b5a98c] leading-snug mt-0.5">
                                {upg.description}
                              </div>
                            </div>
                          ) : (
                            <span className="text-[#786b51]">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* BUILDINGS TABLE */}
          <section className="rounded-xl bg-[#17120a] border border-[#4a3c22] overflow-hidden">
            <div className="px-4 py-2.5 bg-[#1e180e] border-b border-[#4a3c22]">
              <h3 className="font-bold text-sm text-[#fbd85d]">Buildings</h3>
            </div>
            <div className="overflow-x-auto bw-scroll">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="text-[#cbbd9b] bg-[#1b150c] border-b border-[#4a3c22] text-[11px] font-bold">
                    <th className="py-2.5 pr-2 pl-4">Building</th>
                    <th className="py-2.5 px-2.5">Cost</th>
                    <th className="py-2.5 px-2.5">Health</th>
                    <th className="py-2.5 px-2.5">Build Time</th>
                    <th className="py-2.5 px-2.5">Requires</th>
                    <th className="py-2.5 pl-2.5 pr-4">Purpose</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2f2515]">
                  {buildings.map((b) => {
                    const req = b.requires ? BUILDING_DEFS[b.requires] : null;
                    return (
                      <tr
                        key={b.id}
                        className={`transition-colors ${
                          b.isMonument ? 'bg-[#2a2011]/75 hover:bg-[#342815]' : 'hover:bg-[#241d12]'
                        }`}
                      >
                        <td className="py-2.5 pr-2 pl-4 min-w-[205px]">
                          <div className="flex items-center gap-3">
                            <div className="w-13 h-13 rounded-lg bg-[#110e08] border border-[#4e3f23] flex items-center justify-center shrink-0 p-1">
                              <img
                                src={getEntityIconUrl('building', b.id, 0, b.tileWidth, b.tileHeight)}
                                alt={b.name}
                                className="w-11 h-11 object-contain pixelated"
                              />
                            </div>
                            <span className={`font-bold ${b.isMonument ? 'text-[#fbd85d]' : 'text-stone-100'}`}>
                              {b.name}
                            </span>
                          </div>
                        </td>
                        <td className="py-2.5 px-2.5 whitespace-nowrap font-data">
                          <span className="inline-flex items-center gap-1 text-stone-100">
                            <img src={berryIconUrl} alt="berries" className="w-3.5 h-3.5" />
                            <span>{b.mineralCost}</span>
                          </span>
                        </td>
                        <td className="py-2.5 px-2.5 whitespace-nowrap font-data text-stone-100">
                          <span>{b.hp}</span>
                          {b.shield > 0 && (
                            <span className="text-sky-300 text-[10px] ml-1">+{b.shield} shield</span>
                          )}
                        </td>
                        <td className="py-2.5 px-2.5 font-data text-stone-200">{b.buildTime}s</td>
                        <td className="py-2.5 px-2.5 text-stone-200 whitespace-nowrap">
                          {req ? req.name : '—'}
                        </td>
                        <td className="py-2.5 pl-2.5 pr-4 text-[#e5dcc5] leading-snug">{b.role}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-[#4a3c22] bg-[#18130b] flex justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="bw-gold-btn rounded-lg px-7 py-2 font-bold text-sm cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
