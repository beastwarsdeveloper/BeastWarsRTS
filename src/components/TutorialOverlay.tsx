import React, { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Check, CheckCircle2, Pause } from 'lucide-react';
import { HudSnapshot } from '../game/types';

interface TutorialOverlayProps {
  hud: HudSnapshot;
}

interface ArrowRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const TutorialOverlay: React.FC<TutorialOverlayProps> = ({ hud }) => {
  const tutorial = hud.tutorial;
  const targetKey = tutorial?.arrowTarget ?? null;
  const [targetRect, setTargetRect] = useState<ArrowRect | null>(null);

  useEffect(() => {
    if (!targetKey) {
      setTargetRect(null);
      return;
    }

    let rafId = 0;
    const measure = () => {
      const el = document.querySelector(`[data-tutorial-target="${targetKey}"]`);
      if (el instanceof HTMLElement) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          setTargetRect((prev) => {
            if (
              prev &&
              Math.abs(prev.left - r.left) < 1 &&
              Math.abs(prev.top - r.top) < 1 &&
              Math.abs(prev.width - r.width) < 1 &&
              Math.abs(prev.height - r.height) < 1
            ) {
              return prev;
            }
            return { left: r.left, top: r.top, width: r.width, height: r.height };
          });
        } else {
          setTargetRect(null);
        }
      } else {
        setTargetRect(null);
      }
      rafId = requestAnimationFrame(measure);
    };

    rafId = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(rafId);
  }, [targetKey]);

  if (!hud.isTutorial || !tutorial || hud.phase !== 'PLAYING') {
    return null;
  }

  const completed = tutorial.stepCompleted;
  const pointBelow = targetRect ? targetRect.top < 110 : false;

  return (
    <>
      {/* Top-Center Tutorial Objective Card (pointer-events-none so canvas edge scrolling & clicks are never blocked) */}
      <div className="pointer-events-none fixed top-[52px] left-1/2 -translate-x-1/2 z-40 w-[min(94vw,560px)] px-2">
        <div
          className={`rounded-xl border-2 px-4 py-3 shadow-[0_14px_38px_rgba(0,0,0,0.75)] backdrop-blur-xs transition-all duration-300 ${
            completed
              ? 'bg-emerald-950/95 border-emerald-400 text-emerald-50 shadow-[0_0_28px_rgba(52,211,153,0.45)]'
              : tutorial.isPausedForPrompt
              ? 'bg-[#2a170b]/95 border-[#fbd85d] text-stone-100 shadow-[0_0_26px_rgba(251,216,93,0.4)]'
              : 'bg-[#1c160d]/95 border-[#c89d46] text-stone-100'
          }`}
        >
          <div className="flex items-start gap-3">
            <div className="shrink-0 mt-0.5">
              {completed ? (
                <div className="w-8 h-8 rounded-full bg-emerald-500/25 border-2 border-emerald-400 flex items-center justify-center">
                  <CheckCircle2 className="w-5 h-5 text-emerald-300" />
                </div>
              ) : tutorial.isPausedForPrompt ? (
                <div className="w-8 h-8 rounded-full bg-amber-500/25 border-2 border-[#fbd85d] flex items-center justify-center animate-pulse">
                  <Pause className="w-4 h-4 text-[#fbd85d]" />
                </div>
              ) : (
                <div className="w-8 h-8 rounded-full bg-[#3b2e16] border border-[#c89d46] flex items-center justify-center text-xs font-data font-bold text-[#fbd85d]">
                  !
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-[10px] font-bold uppercase tracking-[0.18em] ${
                    completed ? 'text-emerald-300' : 'text-[#fbd85d]'
                  }`}
                >
                  {tutorial.title}
                </span>
                {typeof tutorial.enemyBuildingsLeft === 'number' && tutorial.step === 'attack_base' && (
                  <span className="text-[10px] font-data font-bold text-rose-300 bg-rose-950/80 border border-rose-500/60 rounded px-1.5 py-0.5">
                    {tutorial.enemyBuildingsLeft} Enemy {tutorial.enemyBuildingsLeft === 1 ? 'Building' : 'Buildings'} Left
                  </span>
                )}
              </div>

              <div className={`text-sm font-bold leading-snug mt-0.5 ${completed ? 'text-emerald-100' : 'text-stone-100'}`}>
                {tutorial.instruction}
              </div>

              {tutorial.subText && !completed && (
                <div className="text-[11px] text-[#d6c8a5] mt-1 leading-snug">
                  {tutorial.subText}
                </div>
              )}

              {/* Step 1: 4-Direction Scroll Indicators */}
              {tutorial.scrollDirs && (
                <div className="flex flex-wrap items-center gap-1.5 mt-2">
                  {(
                    [
                      { key: 'up', label: 'W / Up' },
                      { key: 'left', label: 'A / Left' },
                      { key: 'down', label: 'S / Down' },
                      { key: 'right', label: 'D / Right' },
                    ] as const
                  ).map((dir) => {
                    const done = tutorial.scrollDirs![dir.key];
                    return (
                      <div
                        key={dir.key}
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold font-data transition-colors ${
                          done
                            ? 'bg-emerald-800/80 border-emerald-400 text-emerald-100'
                            : 'bg-[#2a2113] border-[#6e562b] text-[#e5dcc5]'
                        }`}
                      >
                        {done && <Check className="w-3 h-3 text-emerald-300" />}
                        <span>{dir.label}</span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Step 7: Q -> F -> Click Indicators */}
              {tutorial.qfStage && (
                <div className="flex flex-wrap items-center gap-2 mt-2">
                  {(
                    [
                      { done: tutorial.qfStage.q, label: '1. Press Q (Army)' },
                      { done: tutorial.qfStage.f, label: '2. Press F (Attack-Move)' },
                      { done: tutorial.qfStage.click, label: '3. Click Ants' },
                    ] as const
                  ).map((item) => (
                    <div
                      key={item.label}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold font-data transition-colors ${
                        item.done
                          ? 'bg-emerald-800/80 border-emerald-400 text-emerald-100'
                          : 'bg-[#2a2113] border-[#c89d46] text-[#fbd85d]'
                      }`}
                    >
                      {item.done && <Check className="w-3 h-3 text-emerald-300" />}
                      <span>{item.label}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Live DOM-Anchored Highlight Ring & Bouncing Arrow Pointing at Required Button */}
      {targetRect && !completed && (
        <div className="pointer-events-none fixed inset-0 z-50">
          <div
            className="absolute rounded-lg border-[3px] border-[#fbd85d] shadow-[0_0_20px_rgba(251,216,93,0.85),inset_0_0_12px_rgba(251,216,93,0.35)] animate-pulse"
            style={{
              left: targetRect.left - 4,
              top: targetRect.top - 4,
              width: targetRect.width + 8,
              height: targetRect.height + 8,
            }}
          />
          <div
            className="absolute flex flex-col items-center animate-bounce"
            style={
              pointBelow
                ? {
                    left: targetRect.left + targetRect.width / 2 - 20,
                    top: targetRect.top + targetRect.height + 8,
                    width: 40,
                  }
                : {
                    left: targetRect.left + targetRect.width / 2 - 20,
                    top: Math.max(8, targetRect.top - 52),
                    width: 40,
                  }
            }
          >
            {pointBelow ? (
              <>
                <ArrowUp className="w-8 h-8 text-[#fbd85d] drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]" strokeWidth={3} />
                <span className="mt-0.5 rounded bg-[#141009]/95 border border-[#fbd85d] px-1.5 py-0.5 text-[9px] font-bold uppercase text-[#fbd85d] whitespace-nowrap shadow">
                  Click
                </span>
              </>
            ) : (
              <>
                <span className="mb-0.5 rounded bg-[#141009]/95 border border-[#fbd85d] px-1.5 py-0.5 text-[9px] font-bold uppercase text-[#fbd85d] whitespace-nowrap shadow">
                  Click
                </span>
                <ArrowDown className="w-8 h-8 text-[#fbd85d] drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]" strokeWidth={3} />
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
};
