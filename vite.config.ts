import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

function discoverCityTileIds(): string[] {
  const dir = join(process.cwd(), 'public/assets/tiles/cities');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.webp'))
    .map((name) => name.slice(0, -'.webp'.length))
    .sort();
}

/**
 * The title's key art is declared as a `<link rel="preload">` in index.html. The screen draws
 * `assetUrl('assets/ui/keyart.webp')`, which appends `?v=<entry-bundle hash>` (assetVersion.ts),
 * so a bare href never matched: the browser warned "preloaded but not used" and downloaded the
 * painting twice. Stamp the same deploy id onto the preload at HTML-transform time; dev has no
 * hashed entry, and `deployVersion()` is `dev` there too.
 */
function versionedKeyartPreload(): Plugin {
  return {
    name: 'fable-versioned-keyart-preload',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const entry = Object.values(ctx.bundle ?? {}).find((item) => item.type === 'chunk' && item.isEntry);
        const fileName = entry && entry.type === 'chunk' ? entry.fileName : ctx.chunk?.fileName;
        const match = fileName ? /-([A-Za-z0-9_-]{8})\.m?js$/.exec(fileName) : null;
        const version = match ? match[1] : 'dev';
        return html.replace(
          /(<link[^>]*rel="preload"[^>]*as="image"[^>]*href=")([^"]*assets\/ui\/keyart\.webp)(?:\?[^"]*)?"/,
          `$1$2?v=${version}"`,
        );
      },
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [versionedKeyartPreload()],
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
