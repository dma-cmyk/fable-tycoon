// Shared 億円 formatter (2026-11-26 Sol playtest: a CPU toast read `22.950000000000003 億`).
//
// Money in the engine is a float (prices, 5% tariffs, 1.5x buyouts), so any text that prints a
// raw number leaks binary-fraction noise. Engines and UI both build player-facing strings, so
// the single implementation lives below the UI layer and `src/ui/format.ts` re-exports it.

/** Integer 億円 display. 12480 -> 1兆2,480億円; -30 -> ▲30億円. */
export function formatOku(n: number): string {
  const total = Math.round(n);
  const abs = Math.abs(total);
  const sign = total < 0 ? '▲' : '';
  if (abs >= 10000) {
    const cho = Math.floor(abs / 10000);
    const rest = abs % 10000;
    return rest > 0
      ? `${sign}${cho.toLocaleString('ja-JP')}兆${rest.toLocaleString('ja-JP')}億円`
      : `${sign}${cho.toLocaleString('ja-JP')}兆円`;
  }
  return `${sign}${abs.toLocaleString('ja-JP')}億円`;
}

/** Same as formatOku but without 円, for compact chips: 1兆2,480億. */
export function formatOkuShort(n: number): string {
  return formatOku(n).replace(/円$/, '');
}

/**
 * HUD variant of `formatOku` that is guaranteed to stay within 7 characters, so a header
 * slot never has to truncate or shrink a number.
 *
 * - 兆 keeps one or two decimals instead of the whole `1兆2,345億` tail.
 * - The 億 range keeps full precision (it already fits at 13px).
 * - 円 is dropped only when the string would otherwise pass 7 characters (the sign pushes
 *   the widest negatives over); 億/兆 already carry the unit.
 *
 * 9999 -> 9,999億円 / 12480 -> 1.25兆円 / 123456 -> 12.3兆円 / 1234567 -> 123兆円 /
 * -1234 -> ▲1,234億 / -123456 -> ▲12.3兆 / 0 -> 0億円
 */
export function formatOkuCompact(n: number): string {
  const total = Math.round(n);
  const abs = Math.abs(total);
  const sign = total < 0 ? '▲' : '';
  let core: string;
  if (abs < 10000) {
    core = `${abs.toLocaleString('ja-JP')}億`;
  } else {
    const cho = abs / 10000;
    const decimals = cho < 10 ? 2 : cho < 100 ? 1 : 0;
    core = `${cho
      .toFixed(decimals)
      .replace(/\.0+$/, '')
      .replace(/(\.\d)0$/, '$1')}兆`;
  }
  const withYen = `${sign}${core}円`;
  return withYen.length <= 7 ? withYen : `${sign}${core}`;
}

/** Same as formatOkuCompact but without 円, for chips: 1.25兆. */
export function formatOkuCompactShort(n: number): string {
  return formatOkuCompact(n).replace(/円$/, '');
}

/** '+12億' / '▲12億' for floating cash text. */
export function formatDelta(n: number): string {
  const total = Math.round(n);
  if (total > 0) return `+${formatOkuShort(total)}`;
  if (total < 0) return formatOkuShort(total);
  return '±0億';
}