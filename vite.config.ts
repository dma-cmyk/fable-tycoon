import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'vite';

function discoverCityTileIds(): string[] {
  const dir = join(process.cwd(), 'public/assets/tiles/cities');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.webp'))
    .map((name) => name.slice(0, -'.webp'.length))
    .sort();
}

export default defineConfig(({ mode }) => ({
  base: './',
  define: {
    __CITY_TILE_IDS__: JSON.stringify(discoverCityTileIds()),
    // QA seams (the `?debug` globals and probe handles): compiled into `vite dev` and
    // `npm run build:qa` only. The Pages build (`npm run build`, mode production) defines this
    // as `false`, so the bundler removes every hook from the distributed bundle.
    __QA_HOOKS__: JSON.stringify(mode === 'qa' || mode === 'development'),
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
}) as never);
