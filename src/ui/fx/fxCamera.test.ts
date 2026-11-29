import { describe, expect, it } from 'vitest';
import { panOnly } from './fxCamera';

interface Call {
  nodeId: string;
  opts: { zoom?: number; ms?: number } | undefined;
}

function fakeMap(): { map: { focusNode(nodeId: string, opts?: { zoom?: number; ms?: number }): Promise<void> }; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    map: {
      focusNode(nodeId, opts) {
        calls.push({ nodeId, opts });
        return Promise.resolve();
      },
    },
  };
}

describe('F19 camera pan', () => {
  it('pans without a zoom so the land tiles never re-bucket', () => {
    const { map, calls } = fakeMap();
    expect(panOnly(map, 'c:paris', { ms: 350 })).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].nodeId).toBe('c:paris');
    expect(calls[0].opts).toEqual({ ms: 350 });
    expect('zoom' in (calls[0].opts ?? {})).toBe(false);
  });

  it('keeps the camera still at 4x (forced 控えめ)', () => {
    const { map, calls } = fakeMap();
    expect(panOnly(map, 'c:paris', { ms: 350, speed: 4 })).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('refuses an empty target or a missing map instead of throwing', () => {
    const { map, calls } = fakeMap();
    expect(panOnly(map, '', { ms: 350 })).toBe(false);
    expect(panOnly(null, 'c:paris', { ms: 350 })).toBe(false);
    expect(panOnly(undefined, 'c:paris', { ms: 350 })).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('floors the tween so a fast-forward pan is still visible', () => {
    const { map, calls } = fakeMap();
    expect(panOnly(map, 'c:paris', { ms: 20 })).toBe(true);
    expect(calls[0].opts?.ms).toBe(120);
  });
});
