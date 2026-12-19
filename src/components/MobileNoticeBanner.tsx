import { useEffect, useState } from 'react';
import { Monitor, X } from 'lucide-react';

const DISMISS_KEY = 'claw_and_colony_mobile_notice_dismissed';

function detectMobileOrTouch(): boolean {
  if (typeof window === 'undefined') return false;
  const coarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const mobileUa = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
  const touchCompact =
    ('ontouchstart' in window || navigator.maxTouchPoints > 0) && window.innerWidth <= 1024;
  return coarsePointer || mobileUa || touchCompact;
}

export function MobileNoticeBanner() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (window.sessionStorage.getItem(DISMISS_KEY) === '1') return;
    } catch {
      // Ignore storage errors
    }
    const update = () => {
      setVisible(detectMobileOrTouch());
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  const handleDismiss = () => {
    setVisible(false);
    try {
      window.sessionStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // Ignore storage errors
    }
  };

  if (!visible) return null;

  return (
    <div
      role="status"
      className="fixed top-2 left-2 right-2 z-50 mx-auto max-w-xl flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg border-2 border-[#c89d46]/90 bg-[#1f180e]/95 text-[#f7e7bf] shadow-[0_6px_24px_rgba(0,0,0,0.65)] backdrop-blur-sm"
    >
      <Monitor className="w-4 h-4 shrink-0 text-[#fbd85d]" />
      <p className="flex-1 text-xs sm:text-sm leading-snug font-medium">
        Claw and Colony is designed for desktop mouse controls — bookmark clawandcolony.com to play on PC!
      </p>
      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Dismiss desktop notice"
        className="shrink-0 p-1 rounded border border-[#8e6d2f]/60 text-[#d9bd82] hover:text-[#fff3cc] hover:bg-[#3a2c19] transition-colors cursor-pointer"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
