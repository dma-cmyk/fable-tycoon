import { describe, expect, it } from 'vitest';
import {
  intensityRank,
  minFxIntensity,
  particleCap,
  resolveFxIntensity,
  resolveFxProfile,
} from './fxIntensity';

describe('fx intensity resolution', () => {
  it('defaults to 派手 with the plan budgets', () => {
    const profile = resolveFxProfile({});
    expect(profile.intensity).toBe('flashy');
    expect(profile.particles).toBe(24);
    expect(profile.sceneParticles).toBe(48);
    expect(profile.nodes).toBe(35);
    expect(profile.flash).toBe(true);
    expect(profile.shake).toBe(1);
    expect(profile.camera).toBe(true);
  });

  it('standard keeps motion but drops flashes and half the particles', () => {
    const profile = resolveFxProfile({ setting: 'standard' });
    expect(profile.intensity).toBe('standard');
    expect(profile.particles).toBe(12);
    expect(profile.sceneParticles).toBe(24);
    expect(profile.flash).toBe(false);
    expect(profile.shake).toBeCloseTo(0.4);
    expect(profile.camera).toBe(false);
  });

  it('calm zeroes particles, shake and camera', () => {
    const profile = resolveFxProfile({ setting: 'calm' });
    expect(profile.intensity).toBe('calm');
    expect(profile.particles).toBe(0);
    expect(profile.sceneParticles).toBe(0);
    expect(profile.shake).toBe(0);
    expect(profile.camera).toBe(false);
  });

  it('OS prefers-reduced-motion forces calm even when the setting is 派手', () => {
    expect(resolveFxIntensity({ setting: 'flashy', osReducedMotion: true })).toBe('calm');
  });

  it('the accessibility toggle forces calm', () => {
    expect(resolveFxIntensity({ setting: 'flashy', reducedMotion: true })).toBe('calm');
  });

  it('4x and 8x leave no time for animation; 1x/2x keep the setting', () => {
    expect(resolveFxIntensity({ setting: 'flashy', speed: 4 })).toBe('calm');
    expect(resolveFxIntensity({ setting: 'flashy', speed: 8 })).toBe('calm');
    expect(resolveFxIntensity({ setting: 'flashy', speed: 2 })).toBe('flashy');
    expect(resolveFxIntensity({ setting: 'flashy', speed: 1 })).toBe('flashy');
  });

  it('the condensed CPU tier can only lower the intensity', () => {
    expect(resolveFxIntensity({ setting: 'flashy', compact: true })).toBe('standard');
    expect(resolveFxIntensity({ setting: 'calm', compact: true })).toBe('calm');
    expect(resolveFxIntensity({ setting: 'flashy', compact: true, speed: 4 })).toBe('calm');
  });

  it('a low-memory phone halves particles but keeps the 派手 setting', () => {
    const profile = resolveFxProfile({ setting: 'flashy', lowMemory: true });
    expect(profile.intensity).toBe('flashy');
    expect(profile.setting).toBe('flashy');
    expect(profile.lowMemory).toBe(true);
    expect(profile.particles).toBe(12);
    expect(profile.sceneParticles).toBe(32);
  });

  it('particleCap() is the per-cue allowance', () => {
    expect(particleCap(resolveFxProfile({ setting: 'flashy' }))).toBe(24);
    expect(particleCap(resolveFxProfile({ setting: 'standard' }))).toBe(12);
    expect(particleCap(resolveFxProfile({ setting: 'calm' }))).toBe(0);
  });

  it('ranks and min stay ordered calm < standard < flashy', () => {
    expect(intensityRank('calm')).toBeLessThan(intensityRank('standard'));
    expect(intensityRank('standard')).toBeLessThan(intensityRank('flashy'));
    expect(minFxIntensity('flashy', 'standard')).toBe('standard');
    expect(minFxIntensity('calm', 'flashy')).toBe('calm');
  });
});