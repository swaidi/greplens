// Pen input helpers: every pen sample the browser recorded, and the optional pen log.
//
// The pen log (Settings > Pen test > "Record a pen log") is off by default. When on, each pen stroke on a page
// sends one line of numbers to the back end (logs/pen.log): where the pen started and ended, the page's position
// at the start and end of the stroke, zoom, display scaling and window size. No document text is included.
import { api } from "./api";
import { nativeInputKind, pointerKind } from "./gestures";

/** All pen positions in this event. Browsers group fast pen movement into one event; the grouped points
 * (coalesced events) keep strokes smooth on slower engines such as WebKitGTK on Linux. */
export function samples(e: React.PointerEvent): { clientX: number; clientY: number }[] {
  const native = e.nativeEvent as PointerEvent;
  const list = typeof native.getCoalescedEvents === "function" ? native.getCoalescedEvents() : [];
  let points = (list.length ? list : [native]).map((p) => ({ clientX: p.clientX, clientY: p.clientY }));
  // The last grouped point is the event itself. Some engines (WebKitGTK) place the grouped points wrongly once the
  // page has scrolled; when they disagree with the event, move them back by the difference.
  const last = points[points.length - 1];
  const dx = native.clientX - last.clientX, dy = native.clientY - last.clientY;
  if (Math.hypot(dx, dy) > 1) {
    points = points.map((p) => ({ clientX: p.clientX + dx, clientY: p.clientY + dy }));
    fixSeen = Math.max(fixSeen, Math.round(Math.hypot(dx, dy)));
  }
  return pointerKind(e) === "pen" && calibration ? points.map((p) => calibrate(p.clientX, p.clientY)) : points;
}

// ---------- pen calibration (Pen test > Calibrate pen): x' = a·x + b·y + c, y' = d·x + e·y + f
let calibration: number[] | null = null;
let calibrationLoaded = false;
let fixSeen = 0;

function calibrate(x: number, y: number) {
  const [a, b, c, d, e, f] = calibration!;
  return { clientX: a * x + b * y + c, clientY: d * x + e * y + f };
}

/** Load the saved pen calibration once (called when the app starts and after it changes). */
export function loadCalibration(value?: number[] | null) {
  if (value !== undefined) { calibration = value && value.length === 6 ? value : null; calibrationLoaded = true; return; }
  if (calibrationLoaded) return;
  calibrationLoaded = true;
  api.get<{ pen_calibration?: number[] | null }>("/api/settings")
    .then((s) => { calibration = s.pen_calibration && s.pen_calibration.length === 6 ? s.pen_calibration : null; }).catch(() => {});
}
export const hasCalibration = () => !!calibration;

/** Where the pointer is, in screen coordinates, with the pen calibration applied to the pen. */
export function penXY(e: { clientX: number; clientY: number; pointerType: string; pressure: number; tiltX?: number; tiltY?: number }): [number, number] {
  if (calibration && pointerKind(e) === "pen") {
    const p = calibrate(e.clientX, e.clientY);
    return [p.clientX, p.clientY];
  }
  return [e.clientX, e.clientY];
}

/** Fit the calibration from taps: measured points (where the pen reported) and target points (where it should be). */
export function fitCalibration(measured: number[][], target: number[][]): { matrix: number[]; error: number } | null {
  const solve = (k: number) => {
    // least squares for [p, q, r] in target[k] = p·x + q·y + r
    let sxx = 0, sxy = 0, sx = 0, syy = 0, sy = 0, n = 0, bx = 0, by = 0, b1 = 0;
    measured.forEach(([x, y], i) => {
      const v = target[i][k];
      sxx += x * x; sxy += x * y; sx += x; syy += y * y; sy += y; n += 1; bx += x * v; by += y * v; b1 += v;
    });
    const m = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], b = [bx, by, b1];
    const det = (a: number[][]) => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
      + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
    const d = det(m);
    if (Math.abs(d) < 1e-9) return null;
    return [0, 1, 2].map((c) => det(m.map((row, i) => row.map((v, j) => (j === c ? b[i] : v)))) / d);
  };
  const rx = solve(0), ry = solve(1);
  if (!rx || !ry) return null;
  const matrix = [...rx, ...ry];
  const error = Math.max(...measured.map(([x, y], i) =>
    Math.hypot(matrix[0] * x + matrix[1] * y + matrix[2] - target[i][0], matrix[3] * x + matrix[4] * y + matrix[5] - target[i][1])));
  return { matrix: matrix.map((v) => Math.round(v * 100000) / 100000), error };
}

let enabled: boolean | null = null;
let queue: Record<string, unknown>[] = [];
let timer: number | null = null;

export function setPenLog(on: boolean) {
  enabled = on;
}

function penLogOn(): boolean {
  if (enabled === null) {
    enabled = false;
    api.get<{ pen_log?: boolean }>("/api/settings").then((s) => { enabled = !!s.pen_log; }).catch(() => {});
  }
  return enabled;
}

function send(entry: Record<string, unknown>) {
  queue.push(entry);
  if (timer !== null) return;
  timer = window.setTimeout(() => {
    const entries = queue;
    queue = [];
    timer = null;
    api.post("/api/pen-log", { entries }).catch(() => {});
  }, 2000);
}

const box = (r: DOMRect) => [r.left, r.top, r.width, r.height];

export type StrokeLog = { move: (e: React.PointerEvent, count: number) => void; end: (e?: React.PointerEvent) => void };

/** Start logging one stroke on `el` (a PDF page or its pen layer); returns null when the pen log is off. */
export function trackStroke(e: React.PointerEvent, el: Element, tool: string, page: number, zoom: number): StrokeLog | null {
  if (!penLogOn()) return null;
  const start = el.getBoundingClientRect();
  const kind = pointerKind(e), reported = e.pointerType || "none";
  const first = [e.clientX - start.left, e.clientY - start.top];
  const t0 = performance.now();
  fixSeen = 0;
  let count = 1, coalesced = 0, pressure = e.pressure, events = 1;
  let last = [e.clientX, e.clientY];
  return {
    move(ev, n) {
      count += n; coalesced += Math.max(0, n - 1); pressure += ev.pressure; events += 1;
      last = [ev.clientX, ev.clientY];
    },
    end(ev) {
      if (ev) last = [ev.clientX, ev.clientY];
      const now = el.getBoundingClientRect(), vv = window.visualViewport;
      send({
        kind, reported, tool, page, zoom, samples: count, coalesced, ms: performance.now() - t0,
        dpr: window.devicePixelRatio || 1, win: [window.innerWidth, window.innerHeight],
        vv: vv ? [vv.scale, vv.offsetLeft, vv.offsetTop] : [1, 0, 0],
        rect: box(start), rect_end: box(now), first, last: [last[0] - now.left, last[1] - now.top],
        moved: Math.hypot(now.left - start.left, now.top - start.top), // the page moved under the pen during the stroke
        pressure: pressure / events,
        grouped_fix: fixSeen, // how far the grouped points were moved back to the pen (0 = no correction needed)
        calibrated: !!calibration, native: nativeInputKind(),
      });
    },
  };
}
