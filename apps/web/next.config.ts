import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The browser walk-through (e2e/) runs its own web server beside a
  // developer's `npm run dev`. Next locks its build directory per server, so
  // the test server builds elsewhere. Unset, this is Next's default.
  distDir: process.env['HAEMOS_NEXT_DIST_DIR'] ?? '.next',
  reactStrictMode: true,
  typedRoutes: true,
  serverExternalPackages: [
    'fastify',
    'pino',
    'pino-pretty',
    '@fastify/cookie',
    '@fastify/helmet',
    '@fastify/cors',
    '@fastify/rate-limit',
    '@fastify/sensible',
  ],
};

export default nextConfig;
