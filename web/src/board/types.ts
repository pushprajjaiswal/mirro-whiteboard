export type ObjType = 'sticky' | 'rect' | 'ellipse' | 'text' | 'connector' | 'frame' | 'draw';
export const OBJ_TYPES: ObjType[] = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame', 'draw'];
export type FontFamily = 'hand' | 'normal' | 'code';
export type TextAlign = 'left' | 'center' | 'right';

export interface Obj {
  id: string;
  type: ObjType;
  x: number; y: number; w: number; h: number;
  text: string;
  color?: string;
  z?: number;
  from?: string | null;
  to?: string | null;
  fontSize?: number;
  // Freehand ('draw') strokes: points are [x0,y0,x1,y1,...] as fractions of w/h, so
  // resizing the object rescales the stroke the same way it rescales any other shape.
  points?: number[];
  strokeWidth?: number;
  fontFamily?: FontFamily;
  textAlign?: TextAlign;
}

export interface Camera { x: number; y: number; zoom: number }

export interface AiRun {
  id: string; kind: string; label: string; by: string; byName: string; at: number;
  created: Obj[]; before: Record<string, Record<string, unknown>>; after: Record<string, Record<string, unknown>>;
  undone: boolean; commentsOnly?: boolean;
  // Comments live in Postgres, not the CRDT, so undo/redo for a commentsOnly run goes
  // through a REST call (see AIPanel.tsx) instead of a client-side Yjs transaction.
  comments?: { object_id: string | null; body: string }[]; commentIds?: string[];
}

export const DEFAULT_COLORS: Record<ObjType, string> = {
  sticky: '#FFE58A', rect: '#DCEBFF', ellipse: '#E3F7E8', text: 'transparent', connector: '#475569', frame: '#F8FAFC',
  draw: '#1E293B',
};
export const STICKY_COLORS = ['#FFE58A', '#FBCFE8', '#BFDBFE', '#BBF7D0', '#FED7AA', '#DDD6FE', '#F1F5F9'];
export const SHAPE_COLORS = ['#DCEBFF', '#E3F7E8', '#FEF3C7', '#FCE7F3', '#EDE9FE', '#F1F5F9', '#FFFFFF'];
export const DRAW_COLORS = ['#1E293B', '#DC2626', '#16A34A', '#2563EB', '#D97706'];
export const FONT_FAMILIES: { id: FontFamily; label: string; stack: string }[] = [
  { id: 'hand', label: 'Hand-drawn', stack: '"Segoe Print", "Bradley Hand", "Comic Sans MS", cursive' },
  { id: 'normal', label: 'Normal', stack: 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif' },
  { id: 'code', label: 'Code', stack: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' },
];
export const fontStack = (f?: FontFamily) => FONT_FAMILIES.find((x) => x.id === f)?.stack ?? FONT_FAMILIES[1].stack;
