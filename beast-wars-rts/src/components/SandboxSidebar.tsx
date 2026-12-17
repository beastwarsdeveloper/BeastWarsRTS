import React, { useMemo, useState } from 'react';
import { ChevronRight, ChevronLeft, Swords, Trash2, X } from 'lucide-react';
import {
  getBuildingsForRace,
  getUnitsForRace,
  PLAYER_COLORS,
  RACES,
} from '../game/factions';
import { GameEngine } from '../game/engine';
import { getEntityIconUrl } from '../game/pixelSprites';
import { HudSnapshot, PlayerSlot, RaceId } from '../game/types';

interface SandboxSidebarProps {
  hud: HudSnapshot;
  engineRef: React.MutableRefObject<GameEngine | null>;
}

const RACE_LIST: RaceId[] = ['insects', 'reptiles', 'mammals'];

export const SandboxSidebar: React.FC<SandboxSidebarProps> = ({ hud, engineRef }) => {
  const [selectedTeam, setSelectedTeam] = useState<PlayerSlot>(0);
  const [selectedRace, setSelectedRace] = useState<RaceId>(hud.playerRace);
  const [collapsed, setCollapsed] = useState(false);

  const units = useMemo(() => getUnitsForRace(selectedRace), [selectedRace]);
  const buildings = useMemo(
    () => getBuildingsForRace(selectedRace).filter((b) => !b.builtByAbilityOnly),
    [selectedRace]
  );

  const activeTarget = hud.commandMode === 'sandboxSpawn' ? hud.sandboxSpawnTarget : null;

  const handleSelectTeam = (team: PlayerSlot) => {
    setSelectedTeam(team);
    if (activeTarget) {
      engineRef.current?.uiSetSandboxSpawn({ ...activeTarget, team });
    }
  };

  const handlePickItem = (kind: 'unit' | 'building', defId: string) => {
    if (
      activeTarget &&
      activeTarget.kind === kind &&
      activeTarget.defId === defId &&
      activeTarget.team === selectedTeam
    ) {
      engineRef.current?.uiSetSandboxSpawn(null);
      return;
    }
    engineRef.current?.uiSetSandboxSpawn({ kind, defId, team: selectedTeam });
  };

  if (collapsed) {
    return (
      <div className="fixed top-14 right-2 z-20 pointer-events-auto">
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          className="bg-[#1e1810]/95 hover:bg-[#2d2417] border-2 border-[#7c612b] rounded-lg px-2.5 py-2 text-xs font-bold text-[#fbd85d] shadow-xl flex items-center gap-1 cursor-pointer"
          title="Open Sandbox Spawner"
        >
          <ChevronLeft className="w-4 h-4" />
          <span>Spawner</span>
        </button>
      </div>
    );
  }

  return (
    <aside className="fixed top-12 bottom-[158px] right-2 w-[264px] z-20 pointer-events-auto bg-[#1e1810]/95 border-2 border-[#7c612b] rounded-xl shadow-2xl flex flex-col overflow-hidden font-sans text-stone-100">
      {/* Header */}
      <div className="px-3 py-2 bg-[#16120b] border-b border-[#4e3f23] flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-extrabold text-[#fbd85d] tracking-wide uppercase">
            Sandbox Spawner
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {activeTarget && (
            <button
              type="button"
              onClick={() => engineRef.current?.uiSetSandboxSpawn(null)}
              className="p-1 rounded bg-[#3d1c1c] hover:bg-[#522424] border border-rose-500/70 text-rose-200 cursor-pointer"
              title="Stop Placing (Esc)"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            className="p-1 rounded bg-[#2a2215] hover:bg-[#3b2f17] border border-[#5d4a26] text-[#d6cbb0] cursor-pointer"
            title="Collapse Spawner"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Team Toggle */}
      <div className="px-2.5 pt-2 pb-1.5 border-b border-[#3a2f1b]">
        <div className="grid grid-cols-2 gap-1.5">
          {([
            { slot: 0 as PlayerSlot, label: 'Your Team' },
            { slot: 1 as PlayerSlot, label: 'Enemy Team' },
          ]).map(({ slot, label }) => {
            const active = selectedTeam === slot;
            const col = PLAYER_COLORS[slot];
            return (
              <button
                key={slot}
                type="button"
                onClick={() => handleSelectTeam(slot)}
                className={`rounded-md px-2 py-1.5 text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer border transition-colors whitespace-nowrap overflow-hidden ${
                  active
                    ? 'bg-[#3b2f17] border-[#e8b43c] text-stone-100 shadow-[inset_0_0_0_1px_rgba(251,216,93,0.3)]'
                    : 'bg-[#261f13] border-[#4b3e24] text-[#bdb194] hover:border-[#8f743e]'
                }`}
              >
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/40"
                  style={{ backgroundColor: col.hex }}
                />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {/* Race Tabs */}
        <div className="grid grid-cols-3 gap-1 mt-1.5">
          {RACE_LIST.map((rId) => {
            const active = selectedRace === rId;
            return (
              <button
                key={rId}
                type="button"
                onClick={() => setSelectedRace(rId)}
                className={`rounded-md px-1.5 py-1 text-[11px] font-bold cursor-pointer border flex items-center justify-center gap-1 transition-colors ${
                  active
                    ? 'bg-[#3b2f17] border-[#e8b43c] text-[#fbd85d]'
                    : 'bg-[#261f13] border-[#4b3e24] text-[#bdb194] hover:border-[#8f743e] hover:text-stone-100'
                }`}
              >
                <img
                  src={getEntityIconUrl('unit', RACES[rId].workerId, selectedTeam)}
                  alt={RACES[rId].name}
                  className="w-3.5 h-3.5 object-contain shrink-0"
                />
                <span className="truncate">{RACES[rId].name}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Units & Buildings List */}
      <div className="flex-1 overflow-y-auto px-2.5 py-2 space-y-3">
        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-[#a89c7c] mb-1">
            Units
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {units.map((u) => {
              const isSelected =
                activeTarget?.kind === 'unit' &&
                activeTarget.defId === u.id &&
                activeTarget.team === selectedTeam;
              return (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => handlePickItem('unit', u.id)}
                  title={u.role}
                  className={`rounded-md p-1.5 border text-left flex items-center gap-1.5 cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-[#463619] border-[#fbd85d] text-stone-100 shadow-[0_0_0_1px_rgba(251,216,93,0.4)]'
                      : 'bg-[#261f13] border-[#4b3e24] text-stone-200 hover:border-[#8f743e] hover:bg-[#2f2618]'
                  }`}
                >
                  <img
                    src={getEntityIconUrl('unit', u.id, selectedTeam)}
                    alt={u.name}
                    className="w-7 h-7 object-contain shrink-0"
                  />
                  <span className="text-[11px] font-semibold leading-tight line-clamp-2">
                    {u.name}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-[#a89c7c] mb-1">
            Buildings
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {buildings.map((b) => {
              const isSelected =
                activeTarget?.kind === 'building' &&
                activeTarget.defId === b.id &&
                activeTarget.team === selectedTeam;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => handlePickItem('building', b.id)}
                  title={b.role}
                  className={`rounded-md p-1.5 border text-left flex items-center gap-1.5 cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-[#463619] border-[#fbd85d] text-stone-100 shadow-[0_0_0_1px_rgba(251,216,93,0.4)]'
                      : 'bg-[#261f13] border-[#4b3e24] text-stone-200 hover:border-[#8f743e] hover:bg-[#2f2618]'
                  }`}
                >
                  <img
                    src={getEntityIconUrl('building', b.id, selectedTeam, b.tileWidth, b.tileHeight)}
                    alt={b.name}
                    className="w-7 h-7 object-contain shrink-0"
                  />
                  <span className="text-[11px] font-semibold leading-tight line-clamp-2">
                    {b.name}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Arena Quick Actions */}
      <div className="p-2 bg-[#16120b] border-t border-[#4e3f23] grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => engineRef.current?.uiSandboxEnemyAttack()}
          className="rounded-md px-1.5 py-1.5 bg-[#522424] hover:bg-[#692d2d] border border-rose-500/70 text-rose-100 text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap overflow-hidden"
          title="Order all Enemy Team units to attack"
        >
          <Swords className="w-3.5 h-3.5 shrink-0" />
          <span>Enemy Attack</span>
        </button>
        <button
          type="button"
          onClick={() => engineRef.current?.uiSandboxClearArena()}
          className="rounded-md px-1.5 py-1.5 bg-[#2a2215] hover:bg-[#3a2f1d] border border-[#6e562b] text-[#fbd85d] text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap overflow-hidden"
          title="Remove all units and buildings from the arena"
        >
          <Trash2 className="w-3.5 h-3.5 shrink-0" />
          <span>Clear Arena</span>
        </button>
      </div>
    </aside>
  );
};
