'use client';

import { useEffect, useRef, useState } from 'react';

type Scene = {
  render: (time: number, x: number, y: number) => void;
  dispose: () => void;
};
export function useFloatingModel(makeScene: (gl: WebGLRenderingContext) => Scene | undefined) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !('WebGLRenderingContext' in window)) return;
    const gl = canvas.getContext('webgl', { alpha: true, antialias: true });
    if (!gl) return;
    const cell = makeScene(gl);
    if (!cell) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let visible = true;
    let frame = 0;
    let last = -100;
    let x = 0,
      y = 0,
      tx = 0,
      ty = 0;
    const move = (event: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      tx = ((event.clientX - box.left) / box.width) * 2 - 1;
      ty = ((event.clientY - box.top) / box.height) * 2 - 1;
    };
    const reset = () => {
      tx = 0;
      ty = 0;
    };
    const paint = (now: number) => {
      if (now - last >= 32) {
        x += (tx - x) * 0.1;
        y += (ty - y) * 0.1;
        cell.render(now / 1000, x, y);
        last = now;
      }
      frame = requestAnimationFrame(paint);
    };
    const run = () => {
      cancelAnimationFrame(frame);
      if (!visible || document.hidden || gl.isContextLost()) return;
      if (reduced.matches) cell.render(0, 0, 0);
      else frame = requestAnimationFrame(paint);
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
      run();
    });
    observer.observe(canvas);
    const lost = () => {
      cancelAnimationFrame(frame);
      setReady(false);
    };
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerleave', reset);
    document.addEventListener('visibilitychange', run);
    reduced.addEventListener('change', run);
    cell.render(0, 0, 0);
    setReady(true);
    run();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerleave', reset);
      document.removeEventListener('visibilitychange', run);
      reduced.removeEventListener('change', run);
      cell.dispose();
    };
  }, [makeScene]);
  return { ref, ready };
}
