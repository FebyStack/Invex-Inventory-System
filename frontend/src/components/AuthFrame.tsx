import type { PointerEvent, ReactNode } from 'react';
import { motion, useMotionValue, useReducedMotion, useSpring, useTransform, type MotionValue } from 'motion/react';
import { useMediaQuery } from '@/lib/useMediaQuery';
import '@/styles/login.css';

/**
 * Scene for the sign-in pages: a blurred stockroom photo with soft light, the things Invex tracks as cut-out photos
 * (lab flasks, a stock box, a cafeteria cup), and a frosted-glass card for the form. Presentational only.
 * On a desktop pointer the objects drift a little with the cursor (springs, no bounce); never with reduced motion.
 */
export default function AuthFrame({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  const reduceMotion = useReducedMotion();
  const finePointer = useMediaQuery('(hover: hover) and (pointer: fine)');
  const parallax = finePointer && !reduceMotion;
  const px = useMotionValue(0);
  const py = useMotionValue(0);
  const sx = useSpring(px, { stiffness: 70, damping: 20, mass: 0.8 });
  const sy = useSpring(py, { stiffness: 70, damping: 20, mass: 0.8 });

  function track(e: PointerEvent) {
    if (!parallax) return;
    px.set(e.clientX / window.innerWidth - 0.5);
    py.set(e.clientY / window.innerHeight - 0.5);
  }

  return (
    <div className="auth-page" onPointerMove={track} onPointerLeave={() => { px.set(0); py.set(0); }}>
      <div className="auth-scene" aria-hidden="true">
        <Layer className="auth-photo" sx={sx} sy={sy} depth={-14} />
        <div className="auth-light" />
        <div className="auth-grain" />
      </div>

      <section className="auth-hero">
        <div className="auth-brand"><img src="/assets/logo.png" alt="" /><span>Invex</span></div>
        <h2 className="auth-headline">{title}</h2>
        <p className="auth-lede">{text}</p>

        <div className="auth-stage" aria-hidden="true">
          <Layer className="auth-obj auth-flasks" sx={sx} sy={sy} depth={22}><img src="/assets/auth/flasks.webp" alt="" /></Layer>
          <Layer className="auth-obj auth-box" sx={sx} sy={sy} depth={34}><img src="/assets/auth/box.webp" alt="" /></Layer>
          <Layer className="auth-obj auth-cup" sx={sx} sy={sy} depth={14}><img src="/assets/auth/cup.webp" alt="" /></Layer>
          <Layer className="auth-chip chip-in" sx={sx} sy={sy} depth={46}><Icon name="in" /><span>Stock in</span></Layer>
          <Layer className="auth-chip chip-low" sx={sx} sy={sy} depth={40}><Icon name="bell" /><span>Low stock alert</span></Layer>
          <Layer className="auth-chip chip-xfer" sx={sx} sy={sy} depth={30}><Icon name="xfer" /><span>Transfer</span></Layer>
        </div>
      </section>

      <main className="auth-card">{children}</main>
    </div>
  );
}

function Layer({ className, sx, sy, depth, children }: {
  className: string; sx: MotionValue<number>; sy: MotionValue<number>; depth: number; children?: ReactNode;
}) {
  const x = useTransform(sx, (v) => v * depth);
  const y = useTransform(sy, (v) => v * depth);
  return <motion.div className={className} style={{ x, y }}>{children}</motion.div>;
}

const PATHS = {
  in: <><path d="M12 3v11" /><path d="m7.5 9.5 4.5 4.5 4.5-4.5" /><path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15" /></>,
  bell: <><path d="M18 9a6 6 0 1 0-12 0c0 6.5-2.5 8-2.5 8h17S18 15.5 18 9" /><path d="M10.3 20.5a2 2 0 0 0 3.4 0" /></>,
  xfer: <><path d="M4 8h14" /><path d="m14.5 4.5 3.5 3.5-3.5 3.5" /><path d="M20 16H6" /><path d="m9.5 12.5-3.5 3.5 3.5 3.5" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" /></>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="m4 7 8 6 8-6" /></>,
  lock: <><rect x="4.5" y="10.5" width="15" height="10" rx="2.5" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" /></>,
  at: <><circle cx="12" cy="12" r="4" /><path d="M16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1" /></>,
  arrow: <><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>,
  alert: <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5" /><path d="M12 16.5h.01" /></>,
  check: <><circle cx="12" cy="12" r="9" /><path d="m8 12.5 2.8 2.8L16.5 9.5" /></>,
} as const;

/** One stroke family for every icon on these pages (SF Symbols-like, 1.8px rounded). */
export function Icon({ name, size = 18 }: { name: keyof typeof PATHS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}
