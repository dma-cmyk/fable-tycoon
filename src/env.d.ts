/**
 * Build-time switch for the QA seams (see `vite.config.ts`).
 *
 * `true` for `npm run dev` and `npm run build:qa`; `false` in the production build that GitHub
 * Pages serves, where the bundler removes every `?debug` global and probe handle.
 */
declare const __QA_HOOKS__: boolean;