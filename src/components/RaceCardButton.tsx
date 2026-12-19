import React, { useMemo } from 'react';
import { RACES } from '../game/factions';
import { RaceId } from '../game/types';

interface RaceCardButtonProps {
  raceId: RaceId;
  active: boolean;
  onClick: () => void;
  compact?: boolean;
}

const TAXON_THEMES: Record<
  RaceId,
  {
    fallbackBg: string;
    borderIdle: string;
    borderActive: string;
    titleColor: string;
    glowColor: string;
    medallionBg: string;
    medallionBorder: string;
  }
> = {
  insects: {
    fallbackBg: '#1c240e',
    borderIdle: '#615d26',
    borderActive: '#facc15',
    titleColor: 'text-[#fef08a]',
    glowColor: 'rgba(250, 204, 21, 0.28)',
    medallionBg: 'rgba(20, 26, 10, 0.72)',
    medallionBorder: 'rgba(250, 204, 21, 0.48)',
  },
  reptiles: {
    fallbackBg: '#132018',
    borderIdle: '#3a6246',
    borderActive: '#4ade80',
    titleColor: 'text-[#bbf7d0]',
    glowColor: 'rgba(74, 222, 128, 0.28)',
    medallionBg: 'rgba(11, 22, 15, 0.74)',
    medallionBorder: 'rgba(74, 222, 128, 0.48)',
  },
  mammals: {
    fallbackBg: '#2b190d',
    borderIdle: '#784e2d',
    borderActive: '#fb923c',
    titleColor: 'text-[#fed7aa]',
    glowColor: 'rgba(251, 146, 60, 0.28)',
    medallionBg: 'rgba(28, 15, 7, 0.72)',
    medallionBorder: 'rgba(251, 146, 60, 0.48)',
  },
};

const textureCache = new Map<RaceId, string>();

function hash01(a: number, b: number, salt = 0): number {
  const h = Math.sin(a * 127.1 + b * 311.7 + salt * 74.7) * 43758.5453;
  return h - Math.floor(h);
}

function getTaxonTextureUrl(raceId: RaceId): string {
  const cached = textureCache.get(raceId);
  if (cached) return cached;
  if (typeof document === 'undefined') return '';

  const W = 320;
  const H = 180;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  if (!g) return '';

  if (raceId === 'mammals') {
    // Rich carved oak/walnut wood planks with organic grain rings & knots
    const grad = g.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#5a361c');
    grad.addColorStop(0.5, '#482913');
    grad.addColorStop(1, '#361e0d');
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);

    // Subtle horizontal plank bands with warm/dark tone variation
    const plankH = 36;
    for (let py = 0; py < H; py += plankH) {
      const pIdx = Math.floor(py / plankH);
      g.fillStyle = pIdx % 2 === 0 ? 'rgba(130, 82, 40, 0.16)' : 'rgba(22, 10, 4, 0.16)';
      g.fillRect(0, py, W, plankH);

      // Horizontal wood grain fibers waving around knots
      const knotX = 65 + hash01(pIdx, 2, 19) * (W - 130);
      const knotY = py + plankH * (0.35 + hash01(pIdx, 5, 29) * 0.3);

      for (let line = 0; line < 13; line++) {
        const baseY = py + (line + 0.5) * (plankH / 13);
        const isDark = line % 3 === 0;
        g.strokeStyle = isDark ? 'rgba(24, 11, 4, 0.42)' : 'rgba(196, 134, 72, 0.18)';
        g.lineWidth = isDark ? 1.35 : 0.9;
        g.beginPath();
        for (let x = 0; x <= W; x += 8) {
          const dx = x - knotX;
          const dy = baseY - knotY;
          const dist = Math.hypot(dx * 0.55, dy);
          const push = dist < 34 ? Math.sign(dy || 1) * (1 - dist / 34) * 7 : 0;
          const wave = Math.sin(x * 0.045 + pIdx * 1.9 + line * 0.6) * 1.8;
          const y = baseY + wave + push;
          if (x === 0) g.moveTo(x, y);
          else g.lineTo(x, y);
        }
        g.stroke();
      }

      // Concentric wood knot
      for (let r = 10; r >= 2; r -= 3) {
        g.strokeStyle = r <= 4 ? 'rgba(22, 10, 3, 0.65)' : 'rgba(38, 18, 6, 0.45)';
        g.lineWidth = 1.2;
        g.beginPath();
        g.ellipse(knotX, knotY, r * 1.6, r * 0.72, 0.08, 0, Math.PI * 2);
        g.stroke();
      }

      // Plank seam
      if (py > 0) {
        g.fillStyle = 'rgba(16, 7, 2, 0.72)';
        g.fillRect(0, py - 1, W, 2);
        g.fillStyle = 'rgba(210, 152, 90, 0.18)';
        g.fillRect(0, py + 1, W, 1);
      }
    }

    // Fine wood speckles
    for (let i = 0; i < 140; i++) {
      const sx = hash01(i, 1, 7) * W;
      const sy = hash01(i, 3, 13) * H;
      g.fillStyle = i % 2 === 0 ? 'rgba(24, 10, 3, 0.22)' : 'rgba(224, 168, 102, 0.12)';
      g.fillRect(sx, sy, 3 + hash01(i, 4, 2) * 5, 1);
    }
  } else if (raceId === 'reptiles') {
    // Cracked granite rock slabs overgrown with velvety green moss
    const baseGrad = g.createLinearGradient(0, 0, W, H);
    baseGrad.addColorStop(0, '#3a423d');
    baseGrad.addColorStop(0.5, '#2d3530');
    baseGrad.addColorStop(1, '#232a26');
    g.fillStyle = baseGrad;
    g.fillRect(0, 0, W, H);

    // Stone slab patches & mineral grain
    for (let i = 0; i < 28; i++) {
      const sx = hash01(i, 1, 41) * W;
      const sy = hash01(i, 2, 43) * H;
      const rw = 26 + hash01(i, 3, 47) * 56;
      const rh = 18 + hash01(i, 4, 53) * 34;
      g.fillStyle = i % 2 === 0 ? 'rgba(98, 112, 102, 0.18)' : 'rgba(20, 26, 22, 0.25)';
      g.beginPath();
      g.ellipse(sx, sy, rw, rh, hash01(i, 5, 59) * Math.PI, 0, Math.PI * 2);
      g.fill();
    }

    // Granite mineral speckles
    for (let i = 0; i < 240; i++) {
      const x = hash01(i, 7, 61) * W;
      const y = hash01(i, 8, 67) * H;
      const sz = 1 + hash01(i, 9, 71) * 2;
      g.fillStyle = i % 3 === 0 ? 'rgba(165, 180, 168, 0.16)' : 'rgba(16, 20, 18, 0.35)';
      g.fillRect(x, y, sz, sz);
    }

    // Angular rock fissure cracks
    const cracks: Array<Array<[number, number]>> = [
      [
        [18, 0],
        [46, 38],
        [38, 86],
        [72, 134],
        [62, 180],
      ],
      [
        [152, 0],
        [142, 48],
        [176, 84],
        [160, 138],
        [184, 180],
      ],
      [
        [274, 0],
        [252, 54],
        [282, 102],
        [244, 152],
        [258, 180],
      ],
      [
        [0, 92],
        [38, 86],
        [98, 106],
        [176, 84],
        [252, 98],
        [320, 82],
      ],
    ];
    for (const pts of cracks) {
      g.strokeStyle = 'rgba(12, 16, 14, 0.78)';
      g.lineWidth = 2.6;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.beginPath();
      pts.forEach(([x, y], idx) => (idx === 0 ? g.moveTo(x, y) : g.lineTo(x, y)));
      g.stroke();

      g.strokeStyle = 'rgba(148, 168, 152, 0.22)';
      g.lineWidth = 1;
      g.beginPath();
      pts.forEach(([x, y], idx) => (idx === 0 ? g.moveTo(x + 1.5, y + 1.5) : g.lineTo(x + 1.5, y + 1.5)));
      g.stroke();
    }

    // Moss clumps along cracks and corners
    const mossCenters: Array<[number, number, number]> = [
      [24, 24, 24],
      [42, 84, 22],
      [148, 44, 20],
      [178, 88, 26],
      [268, 22, 24],
      [284, 114, 28],
      [70, 148, 24],
      [234, 154, 24],
      [12, 150, 22],
      [304, 48, 20],
    ];
    for (let m = 0; m < mossCenters.length; m++) {
      const [mx, my, rad] = mossCenters[m];
      for (let tuft = 0; tuft < 22; tuft++) {
        const ang = hash01(m, tuft, 83) * Math.PI * 2;
        const dist = hash01(m, tuft, 89) * rad;
        const tx = mx + Math.cos(ang) * dist;
        const ty = my + Math.sin(ang) * dist;
        const r = 3 + hash01(m, tuft, 97) * 6;
        g.fillStyle =
          tuft % 3 === 0
            ? 'rgba(34, 96, 46, 0.65)'
            : tuft % 3 === 1
            ? 'rgba(74, 148, 68, 0.55)'
            : 'rgba(132, 204, 92, 0.38)';
        g.beginPath();
        g.arc(tx, ty, r, 0, Math.PI * 2);
        g.fill();
      }
    }
  } else {
    // Insects: lush plant leaf veins + shimmering gossamer silk webbing
    const leafGrad = g.createLinearGradient(0, 0, W, H);
    leafGrad.addColorStop(0, '#223819');
    leafGrad.addColorStop(0.55, '#192b13');
    leafGrad.addColorStop(1, '#263414');
    g.fillStyle = leafGrad;
    g.fillRect(0, 0, W, H);

    // Organic overlapping botanical leaves & midrib veins
    const leaves = [
      { cx: 52, cy: 48, rx: 78, ry: 34, rot: 0.42, col: 'rgba(66, 116, 40, 0.34)' },
      { cx: 266, cy: 42, rx: 84, ry: 36, rot: -0.38, col: 'rgba(74, 126, 44, 0.32)' },
      { cx: 162, cy: 138, rx: 94, ry: 40, rot: 0.12, col: 'rgba(54, 102, 34, 0.34)' },
      { cx: 34, cy: 152, rx: 72, ry: 30, rot: -0.46, col: 'rgba(84, 134, 42, 0.26)' },
      { cx: 288, cy: 148, rx: 76, ry: 32, rot: 0.48, col: 'rgba(84, 134, 42, 0.26)' },
    ];
    for (const lf of leaves) {
      g.save();
      g.translate(lf.cx, lf.cy);
      g.rotate(lf.rot);
      g.fillStyle = lf.col;
      g.beginPath();
      g.moveTo(-lf.rx, 0);
      g.quadraticCurveTo(0, -lf.ry, lf.rx, 0);
      g.quadraticCurveTo(0, lf.ry, -lf.rx, 0);
      g.fill();

      // Leaf central vein & lateral ribs
      g.strokeStyle = 'rgba(163, 218, 98, 0.32)';
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(-lf.rx * 0.9, 0);
      g.lineTo(lf.rx * 0.9, 0);
      g.stroke();

      g.lineWidth = 0.9;
      for (let vx = -lf.rx * 0.65; vx <= lf.rx * 0.65; vx += 18) {
        g.beginPath();
        g.moveTo(vx, 0);
        g.quadraticCurveTo(vx + 8, -lf.ry * 0.35, vx + 16, -lf.ry * 0.56);
        g.moveTo(vx, 0);
        g.quadraticCurveTo(vx + 8, lf.ry * 0.35, vx + 16, lf.ry * 0.56);
        g.stroke();
      }
      g.restore();
    }

    // Gossamer silk web anchors at upper corners & delicate woven silk strands across foliage
    const anchors: Array<[number, number, number]> = [
      [0, 0, 1],
      [W, 0, -1],
    ];
    for (const [ax, ay, dir] of anchors) {
      g.strokeStyle = 'rgba(254, 243, 199, 0.32)';
      g.lineWidth = 1;
      for (let r = 0; r < 6; r++) {
        const ang = (r / 5) * (Math.PI * 0.46);
        const len = 148;
        g.beginPath();
        g.moveTo(ax, ay);
        g.lineTo(ax + dir * Math.cos(ang) * len, ay + Math.sin(ang) * len);
        g.stroke();
      }
      for (let ring = 26; ring <= 122; ring += 24) {
        g.beginPath();
        for (let r = 0; r < 6; r++) {
          const ang = (r / 5) * (Math.PI * 0.46);
          const px = ax + dir * Math.cos(ang) * ring;
          const py = ay + Math.sin(ang) * ring;
          if (r === 0) g.moveTo(px, py);
          else {
            const prevAng = ((r - 1) / 5) * (Math.PI * 0.46);
            const midAng = (ang + prevAng) * 0.5;
            const sag = ring * 0.9;
            g.quadraticCurveTo(
              ax + dir * Math.cos(midAng) * sag,
              ay + Math.sin(midAng) * sag,
              px,
              py
            );
          }
        }
        g.stroke();
      }
    }

    // Fine crisscrossing silk filaments
    g.strokeStyle = 'rgba(255, 250, 220, 0.16)';
    g.lineWidth = 0.85;
    for (let s = 0; s < 10; s++) {
      const y1 = hash01(s, 2, 121) * H;
      const y2 = hash01(s, 4, 131) * H;
      g.beginPath();
      g.moveTo(0, y1);
      g.quadraticCurveTo(W * 0.5, (y1 + y2) * 0.5 + (s % 2 === 0 ? 16 : -16), W, y2);
      g.stroke();
    }
  }

  // Dark contrast vignette so emblem and Taxon title stay crisp
  const vig = g.createRadialGradient(W * 0.5, H * 0.48, W * 0.14, W * 0.5, H * 0.5, W * 0.65);
  vig.addColorStop(0, 'rgba(8, 8, 6, 0.24)');
  vig.addColorStop(1, 'rgba(6, 6, 4, 0.62)');
  g.fillStyle = vig;
  g.fillRect(0, 0, W, H);

  const url = canvas.toDataURL();
  textureCache.set(raceId, url);
  return url;
}

export const TaxonSymbol: React.FC<{ raceId: RaceId; className?: string }> = ({
  raceId,
  className = 'w-12 h-12',
}) => {
  if (raceId === 'insects') {
    // Unique Insecta Crest: Horned Scarab / Hornet & Hexagonal Hive Emblem
    return (
      <svg viewBox="0 0 64 64" aria-hidden="true" className={className}>
        {/* Outer hexagonal hive ring */}
        <polygon
          points="32,4 56,18 56,46 32,60 8,46 8,18"
          fill="rgba(250, 204, 21, 0.1)"
          stroke="#facc15"
          strokeWidth="2.2"
        />
        {/* Sweeping antennae */}
        <path
          d="M27 17 C24 10, 17 8, 13 11 M37 17 C40 10, 47 8, 51 11"
          fill="none"
          stroke="#fde047"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        {/* Spread gossamer wings */}
        <path
          d="M27 25 C17 20, 10 26, 12 36 C16 39, 23 36, 27 32 Z"
          fill="rgba(163, 230, 53, 0.28)"
          stroke="#bef264"
          strokeWidth="1.8"
        />
        <path
          d="M37 25 C47 20, 54 26, 52 36 C48 39, 41 36, 37 32 Z"
          fill="rgba(163, 230, 53, 0.28)"
          stroke="#bef264"
          strokeWidth="1.8"
        />
        {/* Head & mandibles */}
        <path
          d="M26 19 C24 15, 27 12, 29 15 M38 19 C40 15, 37 12, 35 15"
          fill="none"
          stroke="#fef08a"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <circle cx="32" cy="21" r="4.5" fill="#facc15" stroke="#422006" strokeWidth="1.2" />
        {/* Segmented thorax & abdomen with stinger */}
        <ellipse cx="32" cy="30" rx="5.5" ry="6" fill="#eab308" stroke="#fef08a" strokeWidth="1.4" />
        <path
          d="M26 37 C26 45, 29 51, 32 54 C35 51, 38 45, 38 37 Z"
          fill="#ca8a04"
          stroke="#fef08a"
          strokeWidth="1.5"
        />
        <line x1="27.5" y1="42" x2="36.5" y2="42" stroke="#422006" strokeWidth="1.6" />
        <line x1="28.8" y1="46.5" x2="35.2" y2="46.5" stroke="#422006" strokeWidth="1.5" />
      </svg>
    );
  }

  if (raceId === 'reptiles') {
    // Unique Reptilia Crest: Diamond Scale Medallion, Twin Curved Fangs & Slit Eye
    return (
      <svg viewBox="0 0 64 64" aria-hidden="true" className={className}>
        {/* Angular reptilian scale crest */}
        <path
          d="M32 5 L55 24 L46 53 L32 59 L18 53 L9 24 Z"
          fill="rgba(34, 197, 94, 0.14)"
          stroke="#4ade80"
          strokeWidth="2.3"
          strokeLinejoin="round"
        />
        {/* Serrated dorsal ridge */}
        <path
          d="M22 14 L26 8 L32 13 L38 8 L42 14"
          fill="none"
          stroke="#86efac"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Piercing vertical-slit reptile eye */}
        <path
          d="M17 27 Q32 16 47 27 Q32 38 17 27 Z"
          fill="#14532d"
          stroke="#bbf7d0"
          strokeWidth="1.9"
        />
        <ellipse cx="32" cy="27" rx="2.6" ry="7.2" fill="#bef264" />
        {/* Twin curved ivory fangs */}
        <path
          d="M21 34 C19 42, 22 49, 27 52 C25 46, 25 40, 26 35 Z"
          fill="#f7fee7"
          stroke="#14532d"
          strokeWidth="1.3"
        />
        <path
          d="M43 34 C45 42, 42 49, 37 52 C39 46, 39 40, 38 35 Z"
          fill="#f7fee7"
          stroke="#14532d"
          strokeWidth="1.3"
        />
        {/* Forked venom tongue */}
        <path
          d="M32 39 L32 49 L29 54 M32 49 L35 54"
          fill="none"
          stroke="#4ade80"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // Unique Mammalia Crest: Sweeping Mammoth Tusks & Clawed Primal Emblem
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={className}>
      {/* Circular timber/horn shield ring */}
      <circle
        cx="32"
        cy="32"
        r="26"
        fill="rgba(251, 146, 60, 0.12)"
        stroke="#fb923c"
        strokeWidth="2.3"
      />
      {/* Left & Right sweeping mammoth tusks */}
      <path
        d="M26 42 C14 43, 8 33, 12 19 C13 28, 18 34, 27 36 Z"
        fill="#fef3c7"
        stroke="#7c2d12"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path
        d="M38 42 C50 43, 56 33, 52 19 C51 28, 46 34, 37 36 Z"
        fill="#fef3c7"
        stroke="#7c2d12"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      {/* Bold beast paw / claw totem center */}
      <ellipse cx="32" cy="36" rx="8.5" ry="7" fill="#ea580c" stroke="#fed7aa" strokeWidth="1.6" />
      <ellipse cx="22.5" cy="24" rx="3" ry="4.2" transform="rotate(-18 22.5 24)" fill="#fdba74" stroke="#7c2d12" strokeWidth="1.1" />
      <ellipse cx="28.8" cy="20" rx="2.9" ry="4.5" transform="rotate(-6 28.8 20)" fill="#fed7aa" stroke="#7c2d12" strokeWidth="1.1" />
      <ellipse cx="35.2" cy="20" rx="2.9" ry="4.5" transform="rotate(6 35.2 20)" fill="#fed7aa" stroke="#7c2d12" strokeWidth="1.1" />
      <ellipse cx="41.5" cy="24" rx="3" ry="4.2" transform="rotate(18 41.5 24)" fill="#fdba74" stroke="#7c2d12" strokeWidth="1.1" />
    </svg>
  );
};

export const RaceCardButton: React.FC<RaceCardButtonProps> = ({
  raceId,
  active,
  onClick,
  compact = false,
}) => {
  const meta = RACES[raceId];
  const theme = TAXON_THEMES[raceId];
  const textureUrl = useMemo(() => getTaxonTextureUrl(raceId), [raceId]);

  return (
    <button
      type="button"
      onClick={onClick}
      className={`group relative rounded-xl px-4 ${
        compact ? 'py-5' : 'py-6'
      } text-center transition-[transform,box-shadow,border-color,opacity] duration-150 cursor-pointer border-2 flex flex-col items-center justify-center gap-2.5 overflow-hidden select-none min-h-[126px] ${
        active
          ? '-translate-y-0.5'
          : 'hover:-translate-y-0.5 opacity-95 hover:opacity-100'
      }`}
      style={{
        backgroundColor: theme.fallbackBg,
        backgroundImage: textureUrl ? `url("${textureUrl}")` : undefined,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        borderColor: active ? theme.borderActive : theme.borderIdle,
        boxShadow: active
          ? `0 0 22px ${theme.glowColor}, inset 0 0 0 1px rgba(255,250,220,0.28)`
          : '0 6px 16px rgba(0,0,0,0.45)',
      }}
    >
      <div
        className="w-16 h-16 rounded-full border flex items-center justify-center shadow-lg transition-transform duration-150 group-hover:scale-105"
        style={{
          backgroundColor: theme.medallionBg,
          borderColor: active ? theme.borderActive : theme.medallionBorder,
        }}
      >
        <TaxonSymbol raceId={raceId} className="w-11 h-11" />
      </div>

      <div
        className={`font-pixel text-sm sm:text-base tracking-tight drop-shadow-[0_2px_4px_rgba(0,0,0,0.95)] ${
          active ? theme.titleColor : 'text-stone-100'
        }`}
      >
        {meta.name}
      </div>
    </button>
  );
};
