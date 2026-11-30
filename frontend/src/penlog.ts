// Pen input helpers: every pen sample the browser recorded, and the optional pen log.
//
// The pen log (Settings > Pen test > "Record a pen log") is off by default. When on, each pen stroke on a page
// sends one line of numbers to the back end (logs/pen.log): where the pen started and ended, the page's position
// at the start and end of the stroke, zoom, display scaling and window size. No document text is included.
import { api } from "./api";
import { pointerKind } from "./gestures";

/** All pen positions in this event. Browsers group fast pen movement into one event; the grouped points
 * (coalesced events) keep strokes smooth on slower engines such as WebKitGTK on Linux. */
export function samples(e: React.PointerEvent): { clientX: number; clientY: number }[] {
  const native = e.nativeEvent as PointerEvent;
  const list = typeof native.getCoalescedEvents === "function" ? native.getCoalescedEvents() : [];
  return list.length ? list : [native];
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
      });
    },
  };
}
