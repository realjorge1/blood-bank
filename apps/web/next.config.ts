import type { NextConfig } from 'next';

/**
 * The app is deliberately self-contained at this stage: it reads from an
 * in-memory demo store (`src/lib/data`) rather than the API, so it runs with
 * `npm run dev:web` and nothing else — no database, no server, no login.
 *
 * `API_BASE_URL` is the seam. When the API modules land, `src/lib/data/gateway.ts`
 * is the only file that changes.
 */
const nextConfig: NextConfig = {
  // The browser walk-through (e2e/) runs its own web server beside a
  // developer's `npm run dev`. Next locks its build directory per server, so
  // the test server builds elsewhere. Unset, this is Next's default.
  distDir: process.env['HAEMOS_NEXT_DIST_DIR'] ?? '.next',
  reactStrictMode: true,
  typedRoutes: true,
  env: {
    HAEMOS_DATA_SOURCE: process.env.HAEMOS_DATA_SOURCE ?? 'demo',
  },
};

export default nextConfig;
