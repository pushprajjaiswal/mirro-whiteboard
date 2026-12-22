export interface BoardItem { id: string; type: string; text: string; x: number; y: number; w: number; h: number; from?: string; to?: string }
export interface ClusterResult { themes: { label: string; ids: string[] }[] }
export interface DiagramNode { id: string; label: string; kind: 'client' | 'service' | 'database' | 'cache' | 'queue' | 'external' | 'note' }
export interface DiagramSpec { title: string; nodes: DiagramNode[]; edges: { from: string; to: string; label: string }[] }
export interface SummaryResult { summary: string; themes: string[]; action_items: { text: string; owner: string }[] }
export interface CritiqueResult { overall: string; comments: { object_id: string; body: string }[] }

/** What an AI job wants to change on the board. Applied as one CRDT transaction. */
export interface AiEdit {
  label: string;
  create: Record<string, unknown>[]; // full objects incl. id
  update: { id: string; fields: Record<string, unknown> }[];
  comments?: { object_id: string | null; body: string }[];
}
