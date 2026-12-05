import { useEffect } from "react";
import type { InkStroke } from "./api";

export type PointerKind = "pen" | "touch" | "mouse";

/**
 * What touched the screen. Some systems (Linux in particular) report a pen as a mouse;
 * a real mouse press has pressure 0.5 and no tilt, a pen usually has other values.
 */
// Linux: the GrepLens window reports which device moved (pen, eraser, touch, mouse), because the web engine there
// reports a pen as a mouse. Elsewhere this stays null and the browser's own report is used.
let nativeInput: string | null = null;
(window as unknown as { __glInput?: (k: string) => void }).__glInput = (k: string) => {
  nativeInput = k;
  window.dispatchEvent(new CustomEvent("gl-input", { detail: k }));
};
let penSeen = false;
/** True once a pen has been used in this session: from then on the mouse no longer draws with the Pen tool. */
export const penWasSeen = () => penSeen;
/** The device the system last reported (Linux), or null. */
export const nativeInputKind = () => nativeInput;
/** True while the pen's eraser end is in use (Linux reports it as a separate device). */
export const nativeEraser = () => nativeInput === "eraser";

export function pointerKind(e: { pointerType: string; pressure: number; tiltX?: number; tiltY?: number }): PointerKind {
  if (e.pointerType === "pen" || (e.pointerType === "mouse" && (nativeInput === "pen" || nativeInput === "eraser"))) {
    penSeen = true;
    return "pen";
  }
  if (e.pointerType === "touch") return "touch";
  if ((e.pressure > 0 && Math.abs(e.pressure - 0.5) > 0.001) || e.tiltX || e.tiltY) {
    penSeen = true;
    return "pen";
  }
  return "mouse";
}

const toPx = (pts: number[][], w: number, h: number) => pts.map(([x, y]) => [x * w, y * h]);

/** A fairly straight stroke: one half of an X. Points are page fractions; w and h turn them into pixels. */
export function isLine(points: number[][], w: number, h: number): boolean {
  if (points.length < 2) return false;
  const px = toPx(points, w, h);
  let length = 0;
  for (let i = 1; i < px.length; i++) length += Math.hypot(px[i][0] - px[i - 1][0], px[i][1] - px[i - 1][1]);
  const span = Math.hypot(px[px.length - 1][0] - px[0][0], px[px.length - 1][1] - px[0][1]);
  return span >= 16 && span / length > 0.8;
}

function cross(a: number[], b: number[], c: number[], d: number[]): boolean {
  const o = (p: number[], q: number[], r: number[]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

function nearSegment(p: number[], a: number[], b: number[]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** Two straight strokes that cross at a clear angle: an X. */
export function makesX(a: number[][], b: number[][], w: number, h: number): boolean {
  const [a0, a1] = [a[0], a[a.length - 1]].map(([x, y]) => [x * w, y * h]);
  const [b0, b1] = [b[0], b[b.length - 1]].map(([x, y]) => [x * w, y * h]);
  if (!cross(a0, a1, b0, b1)) return false;
  const angle = Math.abs(Math.atan2(a1[1] - a0[1], a1[0] - a0[0]) - Math.atan2(b1[1] - b0[1], b1[0] - b0[0])) % Math.PI;
  return angle > 0.5 && angle < Math.PI - 0.5;
}

/** Which strokes an X crosses: any stroke with a segment crossing either line of the X (a dot: lying on it). */
export function strokesCrossed(strokes: InkStroke[], lines: number[][][], w: number, h: number): number[] {
  const segs = lines.map((l) => [l[0], l[l.length - 1]].map(([x, y]) => [x * w, y * h]));
  const hit: number[] = [];
  strokes.forEach((s, i) => {
    const px = toPx(s.points, w, h);
    const crossed = px.length < 2
      ? segs.some(([a, b]) => nearSegment(px[0], a, b) < 6)
      : px.some((p, k) => k > 0 && segs.some(([a, b]) => cross(px[k - 1], p, a, b)));
    if (crossed) hit.push(i);
  });
  return hit;
}

/** The same stroke, whether still waiting to be saved or already saved in a note. */
export const sameStroke = (a: number[][], b: number[][]) =>
  a.length === b.length && Math.abs(a[0][0] - b[0][0]) < 1e-3 && Math.abs(a[0][1] - b[0][1]) < 1e-3;

/**
 * Fingers scroll the document when the pages are set to take the pen (touch-action: none),
 * with a little glide after a swipe. A finger never draws.
 */
export function useFingerScroll(scroller: () => HTMLElement | null, active: () => boolean, minFingers: () => number = () => 1) {
  useEffect(() => {
    const el = scroller();
    if (!el) return;
    const fingers = new Map<number, [number, number]>();
    let vx = 0, vy = 0, last = 0, glide = 0;
    const centre = () => {
      let x = 0, y = 0;
      fingers.forEach(([a, b]) => { x += a; y += b; });
      return [x / fingers.size, y / fingers.size];
    };
    const down = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || !active()) return;
      const t = e.target as HTMLElement;
      if (!t.closest(".pdf-page") || t.closest(".sticky, .sticky-icon, .page-pop, button, textarea, input, select")) return;
      cancelAnimationFrame(glide);
      fingers.set(e.pointerId, [e.clientX, e.clientY]);
      vx = vy = 0; last = performance.now();
    };
    const move = (e: PointerEvent) => {
      if (!fingers.has(e.pointerId)) return;
      const [x0, y0] = centre();
      fingers.set(e.pointerId, [e.clientX, e.clientY]);
      // below the finger threshold the pointer is left to draw instead of scrolling (pen-seen-as-finger mode)
      if (fingers.size < minFingers()) { last = performance.now(); return; }
      const [x1, y1] = centre();
      const dx = x0 - x1, dy = y0 - y1, now = performance.now(), dt = Math.max(1, now - last);
      el.scrollBy(dx, dy);
      vx = 0.8 * (dx / dt) + 0.2 * vx; vy = 0.8 * (dy / dt) + 0.2 * vy; last = now;
    };
    const up = (e: PointerEvent) => {
      if (!fingers.delete(e.pointerId) || fingers.size) return;
      if (performance.now() - last > 80) return;
      let sx = vx * 16, sy = vy * 16;
      const step = () => {
        el.scrollBy(sx, sy); sx *= 0.94; sy *= 0.94;
        if (Math.abs(sx) + Math.abs(sy) > 0.4) glide = requestAnimationFrame(step);
      };
      glide = requestAnimationFrame(step);
    };
    el.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      cancelAnimationFrame(glide);
      el.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up);
    };
  }, [scroller, active, minFingers]);
}

/** Which strokes a scratch-out or eraser touches: any stroke with a point within `radius` pixels of the path. */
export function strokesHit(strokes: InkStroke[], path: number[][], w: number, h: number, radius = 8): number[] {
  const xs = path.map((p) => p[0] * w), ys = path.map((p) => p[1] * h);
  const box = [Math.min(...xs) - radius, Math.min(...ys) - radius, Math.max(...xs) + radius, Math.max(...ys) + radius];
  const hit: number[] = [];
  strokes.forEach((s, i) => {
    const near = s.points.some(([x, y]) => {
      const X = x * w, Y = y * h;
      if (X < box[0] || X > box[2] || Y < box[1] || Y > box[3]) return false;
      return path.length < 3 || xs.some((px, k) => Math.hypot(px - X, ys[k] - Y) <= radius * 2.5);
    });
    if (near) hit.push(i);
  });
  return hit;
}

/** Two-finger tap = undo, three-finger tap = redo, on touch screens. */
export function useTapGestures(target: () => HTMLElement | null, onUndo: () => void, onRedo: () => void) {
  useEffect(() => {
    const el = target();
    if (!el) return;
    let start = 0, most = 0, moved = false;
    const origin = new Map<number, [number, number]>();
    const down = (e: TouchEvent) => {
      if (!origin.size) { start = Date.now(); most = 0; moved = false; }
      for (const t of Array.from(e.changedTouches)) origin.set(t.identifier, [t.clientX, t.clientY]);
      most = Math.max(most, e.touches.length);
    };
    const move = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) {
        const o = origin.get(t.identifier);
        if (o && Math.hypot(t.clientX - o[0], t.clientY - o[1]) > 14) moved = true;
      }
    };
    const up = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) origin.delete(t.identifier);
      if (e.touches.length) return;
      origin.clear();
      if (moved || Date.now() - start > 400) return;
      if (most === 2) onUndo();
      else if (most === 3) onRedo();
    };
    el.addEventListener("touchstart", down, { passive: true });
    el.addEventListener("touchmove", move, { passive: true });
    el.addEventListener("touchend", up, { passive: true });
    el.addEventListener("touchcancel", up, { passive: true });
    return () => {
      el.removeEventListener("touchstart", down); el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", up); el.removeEventListener("touchcancel", up);
    };
  }, [target, onUndo, onRedo]);
}
