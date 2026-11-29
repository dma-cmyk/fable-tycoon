import { describe, expect, it } from 'vitest';

/**
 * The presentation layer must never touch voice: a skipped or overlapping effect cannot cut a
 * spoken line. This is the structural half of the 「声を切らない」 acceptance; the fx queue
 * itself also never shortens a `say` wait.
 */
const sources = import.meta.glob('./*.ts', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;

describe('fx layer voice safety', () => {
  it('has sources to check', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(5);
  });

  it('never references playVoice / stopVoice', () => {
    for (const [file, source] of Object.entries(sources)) {
      if (file.endsWith('.test.ts')) continue;
      expect(source, file).not.toMatch(/\b(playVoice|stopVoice)\b/);
    }
  });

  it('only uses the existing SE entry point', () => {
    for (const [file, source] of Object.entries(sources)) {
      if (file.endsWith('.test.ts')) continue;
      const audioImports = source.match(/from '\.\.\/\.\.\/audio\/audio'/g) ?? [];
      expect(audioImports.length, file).toBeLessThanOrEqual(1);
    }
  });
});
