'use client';

import { type ReactNode, useEffect, useRef } from 'react';

import { cn } from '@/lib/utils';

/**
 * A light that runs along the edge of one card at a time — the sidebar's
 * shooting star, brought to the overview's cards.
 *
 * There is exactly one star. It is a single SVG laid over whichever card it
 * visits, so two cards can never be lit at once by construction rather than
 * by bookkeeping. It picks a card in view at random — never the one it just
 * left — runs from the top-left corner across the top edge and down the
 * right, fades, rests, and moves on.
 *
 * Cards are found by the `surface` class, the one recipe every panel uses; a
 * card can opt out with `data-no-star`. Decoration: cyan, never a state
 * colour; `aria-hidden`; no pointer events; nothing runs under reduced motion
 * or while the tab is hidden.
 */

/** Tail segments, head first: length (px), stroke width, opacity, colour. */
const LAYERS = [
  { length: 10, width: 2.4, opacity: 1, colour: '#f2fdff' },
  { length: 42, width: 1.9, opacity: 0.9, colour: '#5ce1f9' },
  { length: 110, width: 1.5, opacity: 0.45, colour: '#18cef2' },
  { length: 200, width: 1.1, opacity: 0.18, colour: '#18cef2' },
] as const;

/** Pixels per second along the edge. */
const SPEED = 620;

function perimeter(w: number, h: number, r: number): number {
  return 2 * (w - 2 * r) + 2 * (h - 2 * r) + 2 * Math.PI * r;
}

export function ShootingStars({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    const svg = svgRef.current;
    if (root === null || svg === null) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    let timer = 0;
    let running: Animation[] = [];
    let last: Element | null = null;
    let stopped = false;

    const later = (ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(launch, ms);
    };

    function launch() {
      if (stopped || root === null || svg === null) return;
      if (document.hidden) {
        later(1500);
        return;
      }

      const cards = [...root.querySelectorAll<HTMLElement>('.surface')].filter((card) => {
        if (card.closest('[data-no-star]') !== null) return false;
        const r = card.getBoundingClientRect();
        return r.width > 80 && r.height > 60 && r.bottom > 40 && r.top < window.innerHeight - 40;
      });
      const choices = cards.length > 1 ? cards.filter((c) => c !== last) : cards;
      const card = choices[Math.floor(Math.random() * choices.length)];
      if (card === undefined) {
        later(2000);
        return;
      }
      last = card;

      const frame = root.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      const radius = Number.parseFloat(getComputedStyle(card).borderTopLeftRadius) || 16;
      const w = box.width;
      const h = box.height;
      const r = Math.max(0, Math.min(radius - 0.5, w / 2, h / 2));
      const total = perimeter(w - 1, h - 1, r);
      // Across the top and down the right side — and a little beyond on a
      // short card, so a small tile still gets a visible pass.
      const travel = Math.min(total * 0.72, Math.max(w + h * 0.9, total * 0.5));
      const duration = Math.min(2600, Math.max(1200, (travel / SPEED) * 1000));

      svg.style.left = `${String(box.left - frame.left)}px`;
      svg.style.top = `${String(box.top - frame.top)}px`;
      svg.setAttribute('width', String(w));
      svg.setAttribute('height', String(h));
      svg.setAttribute('viewBox', `0 0 ${String(w)} ${String(h)}`);

      running = [];
      svg.querySelectorAll('rect').forEach((rect) => {
        const layer = LAYERS[Number(rect.dataset.layer)];
        if (layer === undefined) return;
        rect.setAttribute('width', String(w - 1));
        rect.setAttribute('height', String(h - 1));
        rect.setAttribute('rx', String(r));
        rect.style.strokeDasharray = `${String(layer.length)} ${String(total + layer.length)}`;
        // The dash covers [d - length, d]; its head is at distance d.
        running.push(
          rect.animate(
            [
              { strokeDashoffset: `${String(layer.length)}` },
              { strokeDashoffset: `${String(layer.length - travel)}` },
            ],
            { duration, easing: 'cubic-bezier(0.42, 0, 0.3, 1)', fill: 'both' },
          ),
        );
      });
      const fade = svg.animate(
        [{ opacity: 0 }, { opacity: 1, offset: 0.08 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }],
        { duration, easing: 'linear', fill: 'both' },
      );
      running.push(fade);
      svg.style.visibility = 'visible';

      fade.onfinish = () => {
        svg.style.visibility = 'hidden';
        // A pause between stars, so the light reads as an event, not a loop.
        later(900 + Math.random() * 1600);
      };
    }

    later(1600);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      running.forEach((a) => {
        a.cancel();
      });
    };
  }, []);

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      {children}
      <svg
        ref={svgRef}
        aria-hidden="true"
        focusable="false"
        className="card-edge-light pointer-events-none invisible absolute z-20 overflow-visible [filter:drop-shadow(0_0_3px_rgba(24,206,242,0.9))_drop-shadow(0_0_10px_rgba(24,206,242,0.45))] motion-reduce:hidden"
        style={{ left: 0, top: 0 }}
      >
        {/* Tail first, so the head is painted on top. */}
        {LAYERS.map((layer, index) => ({ layer, index }))
          .reverse()
          .map(({ layer, index }) => (
            <rect
              key={layer.length}
              data-layer={index}
              x={0.5}
              y={0.5}
              fill="none"
              stroke={layer.colour}
              strokeWidth={layer.width}
              strokeOpacity={layer.opacity}
              strokeLinecap="round"
            />
          ))}
      </svg>
    </div>
  );
}
