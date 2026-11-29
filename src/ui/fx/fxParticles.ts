/**
 * Budgeted DOM particles for the presentation layer.
 *
 * One `<span>` is one particle. Positions are set once; only `transform` / `opacity` animate.
 * The scene-wide counter is owned here, so a burst that would cross the cap is *dropped*,
 * never queued (plan §9.3): a long chain of purchases cannot pile up DOM.
 */

export interface ParticleLimits {
  /** Max particles this one burst may add. */
  readonly cue: number;
  /** Max particles alive across all cues. */
  readonly scene: number;
  /** How many are alive right now. */
  readonly live: number;
}

export interface ParticleOrigin {
  x: number;
  y: number;
}

export interface ParticleBurstOptions {
  /** Requested count; clamped by {@link ParticleLimits}. */
  count: number;
  limits: ParticleLimits;
  /** Paper chips are rectangles; glyphs are the existing emoji (🪙 / 📄). */
  kind?: 'paper' | 'coin' | 'bill';
  colors?: readonly string[];
  spreadPx?: number;
  risePx?: number;
  durationMs?: number;
  sizePx?: number;
  className?: string;
  /** Starts the flight later without a JS timer (keeps the effect frame-scrubbable). */
  delayMs?: number;
  /**
   * Self-remove after the flight. The director passes false and schedules the release
   * itself, so a QA freeze can hold the burst on screen.
   */
  autoRelease?: boolean;
}

/**
 * How many particles a burst may actually spawn. Pure, so the cap can be unit-tested
 * without a DOM: `min(requested, per-cue, scene - live)`.
 */
export function clampParticleCount(requested: number, cueCap: number, live: number, sceneCap: number): number {
  const want = Number.isFinite(requested) ? Math.floor(requested) : 0;
  const cue = Number.isFinite(cueCap) ? Math.floor(cueCap) : 0;
  const scene = Number.isFinite(sceneCap) ? Math.floor(sceneCap) : 0;
  const alive = Number.isFinite(live) ? Math.max(0, Math.floor(live)) : 0;
  return Math.max(0, Math.min(want, cue, scene - alive));
}

const PAPER_COLORS = ['#d9a62e', '#d2412f', '#c4623f', '#3f9a9a', '#7d9a55', '#c98a8a'] as const;

/** Scene-wide live counter. Module scope on purpose: caps are per screen, not per cue. */
let liveParticles = 0;

export function activeParticleCount(): number {
  return liveParticles;
}

/**
 * Spawns a burst inside `host`. Returns the elements actually created (empty when the budget
 * is exhausted). Callers never need to clean up: each burst removes itself.
 */
export function spawnParticles(host: HTMLElement, origin: ParticleOrigin, options: ParticleBurstOptions): HTMLElement[] {
  const count = clampParticleCount(options.count, options.limits.cue, liveParticles, options.limits.scene);
  if (count <= 0 || typeof document === 'undefined') return [];
  const kind = options.kind ?? 'paper';
  const spread = options.spreadPx ?? 54;
  const rise = options.risePx ?? 26;
  const baseDuration = options.durationMs ?? 520;
  const delayMs = Math.max(0, options.delayMs ?? 0);
  const size = options.sizePx ?? (kind === 'paper' ? 7 : 15);
  const colors = options.colors && options.colors.length > 0 ? options.colors : PAPER_COLORS;
  const nodes: HTMLElement[] = [];
  for (let index = 0; index < count; index++) {
    const angle = Math.random() * Math.PI * 2;
    const distance = spread * (0.35 + Math.random() * 0.65);
    const dx = Math.cos(angle) * distance;
    const dy = Math.sin(angle) * distance - rise;
    const duration = baseDuration * (0.75 + Math.random() * 0.5);
    const spin = Math.round((Math.random() - 0.5) * 540);
    const tone = colors[index % colors.length];
    const el = document.createElement('span');
    el.className = `fx-particle fx-particle-${kind}${kind === 'paper' ? '' : ' fx-particle-glyph'}${
      options.className ? ` ${options.className}` : ''
    }`;
    el.style.left = `${origin.x}px`;
    el.style.top = `${origin.y}px`;
    el.style.setProperty('--fx-dx', `${dx.toFixed(1)}px`);
    el.style.setProperty('--fx-dy', `${dy.toFixed(1)}px`);
    el.style.setProperty('--fx-rot', `${spin}deg`);
    el.style.setProperty('--fx-dur', `${Math.round(duration)}ms`);
    el.style.animationDelay = `${delayMs}ms`;
    el.style.setProperty('--fx-size', `${size}px`);
    if (kind === 'paper') {
      el.style.setProperty('--fx-color', tone);
      el.style.setProperty('--fx-h', `${Math.round(size * 1.5)}px`);
    } else {
      el.textContent = kind === 'coin' ? '🪙' : '📄';
      el.style.fontSize = `${size}px`;
    }
    host.append(el);
    nodes.push(el);
  }
  liveParticles += nodes.length;
  if (options.autoRelease !== false) {
    // One timer per burst (not per particle) keeps the cleanup cheap and the counter exact.
    window.setTimeout(() => removeParticles(nodes), Math.round(baseDuration * 1.4) + delayMs + 60);
  }
  return nodes;
}

/** Removes a burst and frees its slots. Call at most once per burst. */
export function removeParticles(nodes: readonly HTMLElement[]): void {
  for (const node of nodes) {
    if (node.isConnected) node.remove();
  }
  // Count every slot of the burst, even ones removed early by clearAll(): the burst was
  // charged as a whole, and `clearParticles` already zeroed the counter in that case.
  liveParticles = Math.max(0, liveParticles - nodes.length);
}

/** Drops every particle immediately (skip / reset / screen teardown). */
export function clearParticles(): void {
  if (typeof document === 'undefined') return;
  for (const el of document.querySelectorAll('.fx-particle')) el.remove();
  liveParticles = 0;
}