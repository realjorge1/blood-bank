'use client';

import { type ReactNode, useCallback, useEffect, useRef } from 'react';

import { cn } from '@/lib/utils';

/**
 * The interactive background grid.
 *
 * Ported from the reference implementation with two changes:
 *
 *  1. The per-frame grid is built in flat `Float64Array`s rather than nested
 *     `Point[][]`. This repo compiles with `noUncheckedIndexedAccess`, under
 *     which every `pts[row][col]` is `Point | undefined` and needs a guard —
 *     and a typed array indexes as `number` with no guard at all. It also
 *     stops allocating two arrays-of-arrays sixty times a second.
 *
 *  2. It is `aria-hidden` and `pointer-events-none`, and it respects
 *     `prefers-reduced-motion` by painting once and never starting the loop.
 *     This sits behind clinical data; it must never cost a frame that the data
 *     needs, nor move while someone is reading a release gate.
 */

interface Point {
  x: number;
  y: number;
}

/**
 * Dispatched on `window` with `{ x, y }` in viewport pixels when a scan has
 * been accepted and is opening its record. The grid answers with a ripple from
 * that point, the same one a click makes.
 *
 * Decoration only: the navigation is the confirmation. Under reduced motion
 * nothing listens, so the event is simply dropped.
 */
export const SCAN_ACCEPTED_EVENT = 'haemos:scan-accepted';

interface Ripple {
  x: number;
  y: number;
  radius: number;
  opacity: number;
  born: number;
}

type GridTheme = 'default' | 'monochrome' | 'cyber' | 'graphite';

const CELL_SIZE = 55;
const INFLUENCE_RADIUS = 260;
const MAX_WARP = 24;
const DOT_SPACING = 28;
const LERP_SPEED = 0.08;

const NODE_BASE_RADIUS = 1.8;
const NODE_ACTIVE_RADIUS = 3.2;

// Resting ink for lines, nodes and the dot texture. The original themes keep
// the reference's values; graphite is quieter, because it sits behind calm
// surfaces and must never compete with the data on them.
const RESTING = {
  standard: {
    line: { r: 255, g: 255, b: 255, a: 0.13 },
    node: { r: 255, g: 255, b: 255, a: 0.2 },
    dots: 'rgba(255,255,255,0.05)',
  },
  quiet: {
    line: { r: 255, g: 255, b: 255, a: 0.045 },
    node: { r: 255, g: 255, b: 255, a: 0.08 },
    dots: 'rgba(255,255,255,0.03)',
  },
} as const;

const DAYLIGHT = {
  resting: {
    line: { r: 32, g: 104, b: 149, a: 0.095 },
    node: { r: 10, g: 112, b: 161, a: 0.22 },
    dots: 'rgba(25,96,145,0.055)',
  },
  bg: '#f2f6fa',
  lineActive: { r: 0, g: 147, b: 203, a: 0.66 },
  nodeActive: { r: 0, g: 119, b: 179, a: 0.95 },
  glow: '15,185,232',
  ripple: '0,133,194',
};

const THEMES = {
  default: {
    resting: RESTING.standard,
    bg: '#161618',
    lineActive: { r: 74, g: 158, b: 255, a: 0.9 },
    nodeActive: { r: 74, g: 158, b: 255, a: 1.0 },
    glow: '74,158,255',
    ripple: '100,180,255',
  },
  monochrome: {
    resting: RESTING.standard,
    bg: '#000000',
    lineActive: { r: 255, g: 255, b: 255, a: 0.9 },
    nodeActive: { r: 255, g: 255, b: 255, a: 1.0 },
    glow: '255,255,255',
    ripple: '255,255,255',
  },
  // Tuned to the app's tokens: --cyber-dark #0a0c14, --cyber-blue-bright #18cef2.
  cyber: {
    resting: RESTING.standard,
    bg: '#0a0c14',
    lineActive: { r: 24, g: 206, b: 242, a: 0.9 },
    nodeActive: { r: 24, g: 206, b: 242, a: 1.0 },
    glow: '24,206,242',
    ripple: '24,206,242',
  },
  // The app's graphite background (--background #0e0e10), quiet at rest, with
  // the brand cyan only where the cursor is.
  graphite: {
    resting: RESTING.quiet,
    bg: '#0e0e10',
    lineActive: { r: 24, g: 206, b: 242, a: 0.7 },
    nodeActive: { r: 24, g: 206, b: 242, a: 0.9 },
    glow: '24,206,242',
    ripple: '24,206,242',
  },
} as const satisfies Record<GridTheme, unknown>;

const WRAPPER_BG: Readonly<Record<GridTheme, string>> = {
  default: 'bg-[#161618]',
  monochrome: 'bg-[#000000]',
  cyber: 'bg-[#0a0c14]',
  graphite: 'bg-[#0e0e10]',
};

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/**
 * Read one slot of a grid buffer.
 *
 * `noUncheckedIndexedAccess` widens every `arr[i]` to `number | undefined`,
 * typed arrays and index signatures alike, so a buffer read needs a default
 * somewhere. Every index in the draw loop is `row * cols + col` with both
 * bounds derived from the same `cols`/`rows` that sized the buffer, so the
 * default is unreachable — but putting it in one accessor keeps the per-frame
 * loops readable and avoids the non-null assertion this repo forbids.
 */
function nth(buffer: Float64Array, index: number): number {
  return buffer[index] ?? 0;
}

function lerpN(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpColor(base: Rgba, active: Rgba, t: number): string {
  const r = Math.round(lerpN(base.r, active.r, t));
  const g = Math.round(lerpN(base.g, active.g, t));
  const b = Math.round(lerpN(base.b, active.b, t));
  const a = lerpN(base.a, active.a, t);
  return `rgba(${r},${g},${b},${a.toFixed(3)})`;
}

const OFFSCREEN: Point = { x: -9999, y: -9999 };

export default function KineticGrid({
  children,
  className,
  globalColor = 'cyber',
}: {
  readonly children?: ReactNode;
  readonly className?: string;
  readonly globalColor?: GridTheme;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const mouseRef = useRef<Point>({ ...OFFSCREEN });
  const targetMouseRef = useRef<Point>({ ...OFFSCREEN });
  const ripplesRef = useRef<Ripple[]>([]);
  const rafRef = useRef<number>(0);
  const sizeRef = useRef<{ w: number; h: number; dpr: number }>({ w: 0, h: 0, dpr: 1 });
  const dirtyRef = useRef(true);

  // Reused across frames; re-allocated only when the grid dimensions change.
  const gridRef = useRef<{
    cols: number;
    rows: number;
    xs: Float64Array;
    ys: Float64Array;
    prox: Float64Array;
  } | null>(null);

  const draw = useCallback(
    (now: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const { w: W, h: H, dpr } = sizeRef.current;
      const mouse = mouseRef.current;
      const ripples = ripplesRef.current;
      const theme =
        globalColor === 'graphite' && document.documentElement.classList.contains('light')
          ? DAYLIGHT
          : THEMES[globalColor];

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      ctx.fillStyle = theme.bg;
      ctx.fillRect(0, 0, W, H);

      // Static dot texture.
      ctx.fillStyle = theme.resting.dots;
      for (let x = DOT_SPACING / 2; x < W; x += DOT_SPACING) {
        for (let y = DOT_SPACING / 2; y < H; y += DOT_SPACING) {
          ctx.beginPath();
          ctx.arc(x, y, 0.7, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Age the ripples.
      for (let i = ripples.length - 1; i >= 0; i--) {
        const ripple = ripples[i];
        if (ripple === undefined) continue;
        const age = (now - ripple.born) / 1000;
        ripple.radius = Math.max(0, age * 400);
        ripple.opacity = Math.max(0, 1 - age * 1.2);
        if (ripple.opacity <= 0) ripples.splice(i, 1);
      }

      const cols = Math.max(2, Math.ceil(W / CELL_SIZE)) + 1;
      const rows = Math.max(2, Math.ceil(H / CELL_SIZE)) + 1;
      const cellW = W / (cols - 1);
      const cellH = H / (rows - 1);

      let grid = gridRef.current;
      if (grid === null || grid.cols !== cols || grid.rows !== rows) {
        const count = cols * rows;
        grid = {
          cols,
          rows,
          xs: new Float64Array(count),
          ys: new Float64Array(count),
          prox: new Float64Array(count),
        };
        gridRef.current = grid;
      }
      const { xs, ys, prox } = grid;

      const edgeMargin = 1.5;

      for (let row = 0; row < rows; row++) {
        // Smoothly pin the boundary rows and columns so the grid does not
        // peel away from the edges of the viewport.
        const rowPin = Math.min(row / edgeMargin, (rows - 1 - row) / edgeMargin, 1);

        for (let col = 0; col < cols; col++) {
          const colPin = Math.min(col / edgeMargin, (cols - 1 - col) / edgeMargin, 1);
          const pinFactor = colPin * colPin * rowPin * rowPin;

          const gx = col * cellW;
          const gy = row * cellH;

          const dx = gx - mouse.x;
          const dy = gy - mouse.y;
          const dist = Math.sqrt(dx * dx + dy * dy);

          let px = gx;
          let py = gy;

          // Ripple displacement.
          for (const ripple of ripples) {
            const rdx = gx - ripple.x;
            const rdy = gy - ripple.y;
            const rdist = Math.sqrt(rdx * rdx + rdy * rdy);
            const waveWidth = 55;
            const diff = rdist - ripple.radius;
            if (Math.abs(diff) < waveWidth) {
              const strength = (1 - Math.abs(diff) / waveWidth) * ripple.opacity * 18 * pinFactor;
              const angle = Math.atan2(rdy, rdx);
              const sign = diff < 0 ? -1 : 1;
              px -= Math.cos(angle) * strength * sign;
              py -= Math.sin(angle) * strength * sign;
            }
          }

          // Cursor warp, with a bell falloff.
          if (dist < INFLUENCE_RADIUS && dist > 0 && pinFactor > 0) {
            const t = dist / INFLUENCE_RADIUS;
            const eased = t < 0.01 ? 0 : (1 - t) * (1 - t) * Math.min(1, dist / 60);
            const warpAmt = eased * MAX_WARP * pinFactor;
            const angle = Math.atan2(dy, dx);
            px -= Math.cos(angle) * warpAmt;
            py -= Math.sin(angle) * warpAmt;
          }

          const index = row * cols + col;
          xs[index] = px;
          ys[index] = py;
          prox[index] = Math.max(0, 1 - dist / INFLUENCE_RADIUS) * pinFactor;
        }
      }

      // --- Grid lines ---
      ctx.lineCap = 'butt';

      const drawSeg = (i1: number, i2: number): void => {
        const avg = (nth(prox, i1) + nth(prox, i2)) / 2;
        const t = avg * avg * (3 - 2 * avg); // smoothstep
        ctx.beginPath();
        ctx.moveTo(nth(xs, i1), nth(ys, i1));
        ctx.lineTo(nth(xs, i2), nth(ys, i2));
        ctx.strokeStyle = lerpColor(theme.resting.line, theme.lineActive, t);
        ctx.lineWidth = lerpN(0.8, 1.5, t);
        ctx.stroke();
      };

      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols - 1; col++) {
          drawSeg(row * cols + col, row * cols + col + 1);
        }
      }
      for (let col = 0; col < cols; col++) {
        for (let row = 0; row < rows - 1; row++) {
          drawSeg(row * cols + col, (row + 1) * cols + col);
        }
      }

      // --- Intersection nodes ---
      for (let index = 0; index < cols * rows; index++) {
        const pr = nth(prox, index);
        const t = pr * pr * (3 - 2 * pr);
        const radius = lerpN(NODE_BASE_RADIUS, NODE_ACTIVE_RADIUS, t);
        const x = nth(xs, index);
        const y = nth(ys, index);

        if (t > 0.3) {
          const glowR = radius + lerpN(0, 6, (t - 0.3) / 0.7);
          const grd = ctx.createRadialGradient(x, y, radius * 0.5, x, y, glowR);
          grd.addColorStop(0, `rgba(${theme.glow},${(t * 0.3).toFixed(3)})`);
          grd.addColorStop(1, `rgba(${theme.glow},0)`);
          ctx.beginPath();
          ctx.arc(x, y, glowR, 0, Math.PI * 2);
          ctx.fillStyle = grd;
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fillStyle = lerpColor(theme.resting.node, theme.nodeActive, t);
        ctx.fill();
      }

      // --- Ripple rings ---
      for (const ripple of ripples) {
        ctx.beginPath();
        ctx.arc(ripple.x, ripple.y, Math.max(0, ripple.radius), 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${theme.ripple},${(ripple.opacity * 0.28).toFixed(3)})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    },
    [globalColor],
  );

  const animate = useCallback(
    (now: number) => {
      rafRef.current = requestAnimationFrame(animate);

      const m = mouseRef.current;
      const t = targetMouseRef.current;

      // Skip the frame once the cursor has settled and every ripple has
      // decayed. An always-on full-screen canvas otherwise burns a core to
      // redraw an identical image.
      const settled = Math.abs(m.x - t.x) < 0.05 && Math.abs(m.y - t.y) < 0.05;
      if (settled && ripplesRef.current.length === 0 && !dirtyRef.current) return;

      if (settled) {
        m.x = t.x;
        m.y = t.y;
        dirtyRef.current = false;
      } else {
        m.x = lerpN(m.x, t.x, LERP_SPEED);
        m.y = lerpN(m.y, t.y, LERP_SPEED);
      }

      draw(now);
    },
    [draw],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const setSize = (): void => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      // Cap DPR at 2: beyond that the pixel cost quadruples for no visible
      // gain on a background element.
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      sizeRef.current = { w, h, dpr };
      dirtyRef.current = true;
    };

    setSize();
    window.addEventListener('resize', setSize);
    const themeObserver = new MutationObserver(() => draw(performance.now()));
    themeObserver.observe(document.documentElement, { attributeFilter: ['class'] });

    if (reduceMotion) {
      mouseRef.current = { ...OFFSCREEN };
      targetMouseRef.current = { ...OFFSCREEN };
      const paintStatic = (): void => {
        draw(performance.now());
      };
      paintStatic();
      window.addEventListener('resize', paintStatic);
      return () => {
        window.removeEventListener('resize', setSize);
        window.removeEventListener('resize', paintStatic);
        themeObserver.disconnect();
      };
    }

    const onMouseMove = (event: MouseEvent): void => {
      targetMouseRef.current = { x: event.clientX, y: event.clientY };
    };

    const onClick = (event: MouseEvent): void => {
      ripplesRef.current.push({
        x: event.clientX,
        y: event.clientY,
        radius: 0,
        opacity: 1,
        born: performance.now(),
      });
    };

    const onScanAccepted = (event: Event): void => {
      if (!(event instanceof CustomEvent)) return;
      const detail: unknown = event.detail;
      if (
        typeof detail !== 'object' ||
        detail === null ||
        !('x' in detail) ||
        !('y' in detail) ||
        typeof detail.x !== 'number' ||
        typeof detail.y !== 'number'
      ) {
        return;
      }
      ripplesRef.current.push({
        x: detail.x,
        y: detail.y,
        radius: 0,
        opacity: 1,
        born: performance.now(),
      });
    };

    // A pointer leaving the window should release the warp, not freeze it.
    const onMouseOut = (event: MouseEvent): void => {
      if (!event.relatedTarget) targetMouseRef.current = { ...OFFSCREEN };
    };

    const onVisibility = (): void => {
      if (document.hidden) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      } else if (!rafRef.current) {
        // Ripples are timestamp-driven; drop any that aged out while hidden.
        ripplesRef.current = [];
        dirtyRef.current = true;
        rafRef.current = requestAnimationFrame(animate);
      }
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('click', onClick);
    window.addEventListener('mouseout', onMouseOut);
    window.addEventListener(SCAN_ACCEPTED_EVENT, onScanAccepted);
    document.addEventListener('visibilitychange', onVisibility);
    rafRef.current = requestAnimationFrame(animate);

    return () => {
      window.removeEventListener('resize', setSize);
      window.removeEventListener('mousemove', onMouseMove);
      themeObserver.disconnect();
      window.removeEventListener('click', onClick);
      window.removeEventListener('mouseout', onMouseOut);
      window.removeEventListener(SCAN_ACCEPTED_EVENT, onScanAccepted);
      document.removeEventListener('visibilitychange', onVisibility);
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [animate, draw]);

  return (
    <div
      className={cn(
        'relative min-h-screen w-full overflow-x-clip',
        WRAPPER_BG[globalColor],
        className,
      )}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 h-full w-full"
      />
      <div className="relative z-10 h-full w-full">{children}</div>
    </div>
  );
}
