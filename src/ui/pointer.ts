/**
 * The primary pointer's wording. Touch screens say タップ; a mouse or trackpad
 * says クリック. Read at render time so a hybrid device follows its current
 * primary pointer.
 */
export function finePointer(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(hover: hover) and (pointer: fine)').matches
    : false;
}

/** The verb for the primary input. */
export function tapWord(): string {
  return finePointer() ? 'クリック' : 'タップ';
}