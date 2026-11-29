import { describe, expect, it } from 'vitest';
import { clampParticleCount } from './fxParticles';

describe('particle budget', () => {
  it('clamps to the per-cue cap', () => {
    expect(clampParticleCount(30, 24, 0, 48)).toBe(24);
    expect(clampParticleCount(8, 24, 0, 48)).toBe(8);
  });

  it('clamps to the remaining scene budget', () => {
    expect(clampParticleCount(14, 24, 40, 48)).toBe(8);
    expect(clampParticleCount(14, 24, 48, 48)).toBe(0);
    expect(clampParticleCount(14, 24, 60, 48)).toBe(0);
  });

  it('calm / exhausted budgets spawn nothing', () => {
    expect(clampParticleCount(12, 0, 0, 0)).toBe(0);
    expect(clampParticleCount(0, 24, 0, 48)).toBe(0);
  });

  it('ignores non-finite and negative input', () => {
    expect(clampParticleCount(Number.NaN, 24, 0, 48)).toBe(0);
    expect(clampParticleCount(10, Number.NaN, 0, 48)).toBe(0);
    expect(clampParticleCount(10, 24, Number.NaN, 48)).toBe(10);
    expect(clampParticleCount(-5, 24, 0, 48)).toBe(0);
    expect(clampParticleCount(10, 24, -3, 48)).toBe(10);
  });
});