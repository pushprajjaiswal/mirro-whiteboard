import type { Camera } from './types';
import { boundsOf, type Box } from './render';

/** Camera + viewport size, shared by the canvas and the panels (e.g. "insert at centre"). */
export class ViewState {
  cam: Camera = { x: -200, y: -150, zoom: 1 };
  width = 800;
  height = 600;
  private listeners = new Set<() => void>();

  /** Multiple subscribers: the canvas redraws itself, and BoardPage's zoom label/toolbar
   * re-render too -- a single-slot listener here previously meant only one of them (whichever
   * called setListener last) ever found out the camera changed. */
  subscribe(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  changed() { this.listeners.forEach((l) => l()); }

  toWorld(sx: number, sy: number) { return { x: sx / this.cam.zoom + this.cam.x, y: sy / this.cam.zoom + this.cam.y }; }
  toScreen(wx: number, wy: number) { return { x: (wx - this.cam.x) * this.cam.zoom, y: (wy - this.cam.y) * this.cam.zoom }; }
  center() { return this.toWorld(this.width / 2, this.height / 2); }

  zoomAt(sx: number, sy: number, factor: number) {
    const w = this.toWorld(sx, sy);
    const z = Math.min(4, Math.max(0.05, this.cam.zoom * factor));
    this.cam = { zoom: z, x: w.x - sx / z, y: w.y - sy / z };
    this.changed();
  }

  fit(boxes: Box[], maxZoom = 1.2) {
    const b = boundsOf(boxes);
    if (!b) return;
    const pad = 80;
    const z = Math.min(maxZoom, Math.max(0.05, Math.min((this.width - pad * 2) / Math.max(b.w, 1), (this.height - pad * 2) / Math.max(b.h, 1))));
    this.cam = { zoom: z, x: b.x + b.w / 2 - this.width / 2 / z, y: b.y + b.h / 2 - this.height / 2 / z };
    this.changed();
  }

  centerOn(b: Box) {
    this.cam = { ...this.cam, x: b.x + b.w / 2 - this.width / 2 / this.cam.zoom, y: b.y + b.h / 2 - this.height / 2 / this.cam.zoom };
    this.changed();
  }
}
