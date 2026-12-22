import { describe, expect, it } from 'vitest';
import { clusterFallback, diagramFallback } from '../src/ai/fallback';
import { layoutDiagram } from '../src/ai/tasks';

describe('AI fallbacks and layout', () => {
  it('clusters notes by shared vocabulary, placing each note exactly once', () => {
    const items = [
      'login is sluggish', 'login page timeout', 'login on mobile hangs',
      'dark mode looks great', 'love the dark mode colors', 'dark theme is nice',
    ].map((text, i) => ({ id: `n${i}`, type: 'sticky', text, x: 0, y: 0, w: 1, h: 1 }));
    const { themes } = clusterFallback(items);
    const all = themes.flatMap((t) => t.ids).sort();
    expect(all).toEqual(items.map((i) => i.id).sort());
    const loginTheme = themes.find((t) => t.ids.includes('n0'))!;
    expect(loginTheme.ids).toEqual(expect.arrayContaining(['n1', 'n2']));
  });

  it('groups notes with no shared words through the concept lexicon', () => {
    const items = ['Standups ran over 30 minutes', 'Too many meetings on Wednesday', 'Flaky e2e tests blocked merges', 'Found a regression bug']
      .map((text, i) => ({ id: `n${i}`, type: 'sticky', text, x: 0, y: 0, w: 1, h: 1 }));
    const { themes } = clusterFallback(items);
    expect(themes.find((t) => t.ids.includes('n0'))!.ids.sort()).toEqual(['n0', 'n1']);
    expect(themes.find((t) => t.ids.includes('n2'))!.ids.sort()).toEqual(['n2', 'n3']);
  });

  it('parses "A -> B" prompts into a graph', () => {
    const spec = diagramFallback('Client -> API -> Postgres DB: sql');
    expect(spec.nodes.map((n) => n.label)).toEqual(['Client', 'API', 'Postgres DB']);
    expect(spec.edges).toHaveLength(2);
    expect(spec.nodes.find((n) => n.label === 'Postgres DB')!.kind).toBe('database');
  });

  it('lays out a diagram as a frame, shapes and connectors with real ids', () => {
    const edit = layoutDiagram(diagramFallback('draw the architecture of a URL shortener'), 0, 0);
    const shapes = edit.create.filter((o) => o.type !== 'connector' && o.type !== 'frame');
    const connectors = edit.create.filter((o) => o.type === 'connector');
    const ids = new Set(shapes.map((s) => s.id));
    expect(shapes.length).toBeGreaterThan(5);
    for (const c of connectors) { expect(ids.has(c.from as string)).toBe(true); expect(ids.has(c.to as string)).toBe(true); }
    // no two shapes overlap
    for (const a of shapes) for (const b of shapes) {
      if (a === b) continue;
      const overlap = (a.x as number) < (b.x as number) + (b.w as number) && (a.x as number) + (a.w as number) > (b.x as number)
        && (a.y as number) < (b.y as number) + (b.h as number) && (a.y as number) + (a.h as number) > (b.y as number);
      expect(overlap).toBe(false);
    }
  });
});
