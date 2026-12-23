'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';

import { Kicker } from '@/components/layout/page-header';

import { type Palette, ParticleField } from './particle-field';
import { buildCloud, fitArt, type HeadingLine, loadPixels, type Rect } from './particle-forms';

/**
 * The overview's hero: "Donate blood, save a life", and the donation
 * illustration, drawn in particles that condense into place, scatter like a
 * liquid under the pointer, and keep moving — the picture swaying in 3D, the
 * blood in the bag, light along the line from the wrist to the bag, the heart
 * beating.
 *
 * It sits on the page, not in a card. The canvas reaches past the hero's own
 * box and fades out at its edges, so scattered particles thin away instead of
 * meeting a hard edge; any that drift down pass under the cards below.
 *
 * Decoration with one job: to say "blood bank" at the top of the first screen.
 * It holds no figure and no state. The heading is a real `<h1>`, laid out
 * by CSS; the particles are drawn over its own glyphs and its ink is turned
 * transparent while they are live, so selection, zoom and screen readers all
 * meet ordinary text. The canvas is `aria-hidden` and takes no pointer events.
 *
 * Colour. The artwork keeps its own colours, red blood included, by George's
 * choice. That is an exception to "red is reserved for blocked" and it is
 * confined to this panel: nothing in it is a state, a badge or a number, and
 * it sits above the working area rather than among it. `palette="light"`
 * renders the same picture in the app's cyan and violet with no red at all.
 *
 * Falls back to the still artwork when WebGL 2 is unavailable; under reduced
 * motion the particles are drawn once, settled, and never move.
 */

const COLOUR_SRC = '/hero/blood-donation.webp';
const REGIONS_SRC = '/hero/blood-donation-regions.png';

/** Particle ink per heading line, matched to the CSS colour of each. */
const INK: Record<string, readonly [number, number, number]> = {
  // The brand crimson (#c81e3c), a touch lifted to hold on graphite.
  crimson: [0.86, 0.16, 0.27],
  grey: [0.66, 0.66, 0.7],
  navy: [0.13, 0.24, 0.34],
};

type Mode = 'pending' | 'live' | 'still';

function relativeRect(el: Element, to: DOMRect): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left - to.left, y: r.top - to.top, w: r.width, h: r.height };
}

/** Reads each heading line's font and baseline from the laid-out DOM. */
function measureHeading(heading: HTMLElement, frame: DOMRect): HeadingLine[] {
  const lines: HeadingLine[] = [];
  for (const span of heading.querySelectorAll<HTMLElement>('[data-hero-ink]')) {
    const style = getComputedStyle(span);
    const light = document.documentElement.classList.contains('light');
    const key = light && span.dataset.heroInk === 'grey' ? 'navy' : span.dataset.heroInk;
    const ink = INK[key ?? ''] ?? INK.grey;
    if (ink === undefined) continue;
    const raw = span.dataset.heroText ?? span.textContent;
    const text = style.textTransform === 'uppercase' ? raw.toUpperCase() : raw;
    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;

    // CSS centres the font's ascent + descent in the line box; the baseline
    // sits one ascent below the top of that.
    const probe = document.createElement('canvas').getContext('2d');
    if (probe === null) continue;
    probe.font = font;
    const metrics = probe.measureText(text);
    const ascent = metrics.fontBoundingBoxAscent;
    const descent = metrics.fontBoundingBoxDescent;
    const rect = relativeRect(span, frame);
    const lineHeight = Number.parseFloat(style.lineHeight) || rect.h;

    lines.push({
      text,
      font,
      letterSpacing: style.letterSpacing === 'normal' ? '0px' : style.letterSpacing,
      x: rect.x,
      baseline: rect.y + (lineHeight - (ascent + descent)) / 2 + ascent,
      colour: ink,
    });
  }
  return lines;
}

export function BloodHero({
  kicker,
  meta,
  actions,
  palette = 'image',
}: {
  readonly kicker: string;
  /** One line under the heading, in mono: the date and when the shelf was read. */
  readonly meta: string;
  readonly actions?: ReactNode;
  readonly palette?: Palette;
}) {
  const rootRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const artRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<Mode>('pending');

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    const heading = headingRef.current;
    const slot = artRef.current;
    if (root === null || canvas === null || heading === null || slot === null) return;

    // An object, not a `let`: cleanup can run while the loader is awaiting,
    // and narrowing cannot see a write made from another closure.
    const life = { cancelled: false };
    let field: ParticleField | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let themeObserver: MutationObserver | null = null;
    let viewObserver: IntersectionObserver | null = null;
    let resizeTimer = 0;
    let lastSize = '';
    let inView = true;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const coarse = matchMedia('(pointer: coarse)').matches;
    const lowPower = coarse || (navigator.hardwareConcurrency || 4) <= 4;

    const fail = () => {
      if (!life.cancelled) setMode('still');
    };

    const run = () => {
      if (field === null) return;
      if (inView && !document.hidden) field.start();
      else field.stop();
    };

    const onVisibility = () => {
      run();
    };
    // The wake follows the pointer anywhere over the canvas — which reaches
    // past the hero — so listen on the window and place it on the canvas.
    let inside = false;
    const onMove = (event: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      const x = event.clientX - r.left;
      const y = event.clientY - r.top;
      const within = x >= 0 && y >= 0 && x <= r.width && y <= r.height;
      if (within) field?.pointerMove(x, y);
      else if (inside) field?.pointerLeave();
      inside = within;
    };
    const onLeave = () => {
      inside = false;
      field?.pointerLeave();
    };
    const onDown = (event: PointerEvent) => {
      // A click on a button is the button's; the ring is for the picture.
      if (event.target instanceof Element && event.target.closest('a, button') !== null) return;
      const r = canvas.getBoundingClientRect();
      field?.pulse(event.clientX - r.left, event.clientY - r.top);
    };
    let lastScroll = window.scrollY;
    const onScroll = () => {
      field?.scrolled(window.scrollY - lastScroll);
      lastScroll = window.scrollY;
    };

    void (async () => {
      try {
        const [colour, regions] = await Promise.all([
          loadPixels(COLOUR_SRC),
          loadPixels(REGIONS_SRC),
          // Inside a promise, so a browser without the Font Loading API
          // rejects here rather than throwing before the image loads have
          // a handler — which would leave their rejections unhandled.
          Promise.resolve().then(() => document.fonts.ready),
        ]);
        if (life.cancelled) return;

        field = ParticleField.create(canvas, { still, palette, onLost: fail });
        if (field === null) {
          fail();
          return;
        }

        const build = () => {
          if (field === null) return;
          const frame = canvas.getBoundingClientRect();
          const size = `${String(Math.round(frame.width))}x${String(Math.round(frame.height))}`;
          if (size === lastSize) return;
          lastSize = size;

          const art = fitArt(relativeRect(slot, frame), colour.width, colour.height, 0.62);
          const spacing = lowPower ? 1.6 : 1.2;
          const cloud = buildCloud({
            colour,
            regions,
            art,
            heading: measureHeading(heading, frame),
            width: frame.width,
            height: frame.height,
            spacing,
            textSpacing: lowPower ? 1.35 : 1.05,
            dust: lowPower ? 140 : 320,
          });
          field.setCloud(cloud, {
            width: frame.width,
            height: frame.height,
            dpr: Math.min(2, window.devicePixelRatio || 1),
            // Slightly larger than the pitch, so neighbours overlap and the
            // picture reads solid at rest, with the grain still visible.
            pointSize: spacing * 1.6,
          });
        };

        build();
        setMode('live');
        run();

        resizeObserver = new ResizeObserver(() => {
          window.clearTimeout(resizeTimer);
          resizeTimer = window.setTimeout(build, 140);
        });
        resizeObserver.observe(root);
        themeObserver = new MutationObserver(() => {
          lastSize = '';
          build();
        });
        themeObserver.observe(document.documentElement, { attributeFilter: ['class'] });

        viewObserver = new IntersectionObserver(([entry]) => {
          inView = entry?.isIntersecting ?? true;
          run();
        });
        viewObserver.observe(root);

        document.addEventListener('visibilitychange', onVisibility);
        if (!still) {
          window.addEventListener('pointermove', onMove, { passive: true });
          document.documentElement.addEventListener('pointerleave', onLeave);
          root.addEventListener('pointerdown', onDown);
          window.addEventListener('scroll', onScroll, { passive: true });
        }
      } catch {
        fail();
      }
    })();

    return () => {
      life.cancelled = true;
      window.clearTimeout(resizeTimer);
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      viewObserver?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      root.removeEventListener('pointerdown', onDown);
      window.removeEventListener('scroll', onScroll);
      field?.destroy();
    };
  }, [palette]);

  return (
    <section
      ref={rootRef}
      data-particles={mode}
      aria-labelledby="haemos-hero-title"
      className="group/hero relative isolate"
    >
      {/* The canvas reaches past the hero on every side and fades out toward
          its edges, so particles thrown off the picture thin away rather
          than meeting a cut. Decoration. */}
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none absolute -inset-x-16 -inset-y-28 h-[calc(100%+14rem)] w-[calc(100%+8rem)] [mask-composite:intersect] [mask-image:linear-gradient(to_bottom,transparent,#000_96px,#000_calc(100%_-_96px),transparent),linear-gradient(to_right,transparent,#000_56px,#000_calc(100%_-_56px),transparent)]"
      />

      <div className="relative grid grid-cols-1 gap-4 py-2 md:min-h-[380px] md:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] md:gap-6 lg:min-h-[400px]">
        <div className="@container flex flex-col justify-center">
          <Kicker>{kicker}</Kicker>

          <h1
            ref={headingRef}
            id="haemos-hero-title"
            // One sentence to a screen reader; two lines on screen.
            aria-label="Donate blood, save a life"
            className="mt-4 text-[min(11.6cqi,5.75rem)] leading-[0.92] tracking-[-0.02em] uppercase"
          >
            <span
              data-hero-ink="crimson"
              data-hero-text="Donate blood"
              className="block font-extrabold whitespace-nowrap text-[var(--hero-red,#dc2a45)] transition-colors duration-300 group-data-[particles=live]/hero:text-transparent"
            >
              Donate blood
            </span>{' '}
            <span
              data-hero-ink="grey"
              data-hero-text="Save a life"
              className="block font-semibold tracking-tight whitespace-nowrap text-[var(--hero-ink)] italic transition-colors duration-300 group-data-[particles=live]/hero:text-transparent"
            >
              Save a life
            </span>
          </h1>

          <p className="mt-5 max-w-[52ch] text-sm leading-relaxed text-muted-foreground">
            Every unit, from the donor&rsquo;s arm to the shelf — collected, tested and released
            through a gate that refuses by default.
          </p>
          <p className="mt-2 font-mono text-xs text-muted-foreground/80">{meta}</p>

          {actions !== undefined && (
            <div className="hero-actions mt-5 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
              {actions}
            </div>
          )}
        </div>

        {/* The picture's slot. Particles are drawn into it from the canvas;
            the still artwork appears only if they cannot be. A dark pool
            behind it quiets the background grid. */}
        <div
          ref={artRef}
          aria-hidden="true"
          className="relative h-[clamp(210px,64vw,320px)] md:h-auto"
        >
          <span className="pointer-events-none absolute -inset-16 -z-10 rounded-full bg-[radial-gradient(closest-side,var(--hero-halo),transparent)]" />
          <span className="pointer-events-none absolute -inset-8 -z-10 rounded-full bg-[radial-gradient(closest-side,rgba(24,206,242,0.07),transparent_70%)]" />
          {mode === 'still' && (
            <img
              src={COLOUR_SRC}
              alt=""
              className="absolute inset-0 m-auto size-full max-h-[380px] object-contain"
            />
          )}
        </div>
      </div>
    </section>
  );
}
