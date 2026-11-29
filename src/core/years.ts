// Game length contract (2026-11-29): fixed lengths plus 無制限 (years = 0).
//
// A fixed game ends after exactly `config.years` fiscal years. The 1-year game keeps its special
// "最後の3か月 = 最終盤" rule. `years = 0` is 無制限: the game never ends by itself. A human can
// declare the current (or, in the last month, next) fiscal year final, or end immediately, through
// the deterministic `end_game` engine action. `GameState.finalYear` pins that final fiscal year, so
// the rest of the engine, the CPU and the HUD read one number instead of special-casing the mode.
//
// Pure and dependency-free: every layer (engine, CPU, UI) imports these predicates, and the host
// and every client therefore agree about when the final year starts.

/** `years = 0` in GameConfig / RoomSettings means 無制限. */
export const UNLIMITED_YEARS = 0;

/** Selectable lengths. Keep 0 last: the pickers read the list inline. */
export const ALLOWED_YEARS = [1, 3, 5, 10, 20, 30, 50, 99, UNLIMITED_YEARS] as const;

export type AllowedYearsValue = (typeof ALLOWED_YEARS)[number];

/** How many years ahead an unlimited-game CPU plans (it cannot see a final year yet). */
export const UNLIMITED_PLANNING_YEARS = 3;

/** Minimum view needed to answer "when does this game end?". GameState and PublicState both fit. */
export interface YearPlanView {
  year: number;
  month: number;
  config: { years: number };
  /** Set by the `end_game` action ('final_year'). Overrides `config.years` when present. */
  finalYear?: number | null;
}

export function isUnlimitedYears(years: number): boolean {
  return years === UNLIMITED_YEARS;
}

/** The fiscal year this game ends after, or null while an unlimited game has no announced end. */
export function plannedFinalYear(view: YearPlanView): number | null {
  if (view.finalYear !== undefined && view.finalYear !== null) return view.finalYear;
  return view.config.years > 0 ? view.config.years : null;
}

/**
 * Is the final-year ruleset active (destination bonus ×2, final-year events, blue +50%)?
 * - 1-year game: 1月〜3月 (最終盤). The rule predates unlimited and is unchanged.
 * - otherwise: from the first month of the planned final year.
 * - unlimited without an announced end: never.
 */
export function isFinalYearActive(view: YearPlanView): boolean {
  if (view.config.years === 1) return view.year === 1 && view.month >= 1 && view.month <= 3;
  const finalYear = plannedFinalYear(view);
  return finalYear !== null && view.year >= finalYear;
}

/** 1-year games call their last three months 最終盤 instead of 最終年. */
export function isFinalStretch(view: YearPlanView): boolean {
  return view.config.years === 1;
}

/** True exactly at the moment the final-year opening banner should be shown (once). */
export function isFinalYearOpening(view: YearPlanView): boolean {
  if (view.config.years === 1) return view.year === 1 && view.month === 1;
  const finalYear = plannedFinalYear(view);
  return finalYear !== null && view.year === finalYear && view.month === 4;
}

/**
 * Fiscal year that `end_game` mode 'final_year' pins.
 * In the last month the current year is already over, so the next year becomes final.
 */
export function endGameFinalYear(view: Pick<YearPlanView, 'year' | 'month'>): number {
  return view.month === 3 ? view.year + 1 : view.year;
}

/**
 * Remaining settlements for CPU purchase scoring. Unlimited games use a fixed planning horizon so
 * the value of an asset never becomes 1 or negative just because there is no end year.
 */
export function settlementsRemaining(view: YearPlanView): number {
  const finalYear = plannedFinalYear(view);
  if (finalYear === null) return UNLIMITED_PLANNING_YEARS;
  return Math.max(1, finalYear - view.year + 1);
}

/** 「無制限」 / 「20年」. Shared by the lobby, setup, HUD and result screens. */
export function yearsLabel(years: number): string {
  return isUnlimitedYears(years) ? '無制限' : `${years}年`;
}
