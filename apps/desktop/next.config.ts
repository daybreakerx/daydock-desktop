import path from 'node:path'
import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../..'),
  transpilePackages: ['@daydock/core', '@daydock/ui'],
  // Keep PGlite and native/WASM server packages external so Node resolves
  // PGlite's WASM & postgres.data assets cleanly in dev, build, and start.
  serverExternalPackages: ['@electric-sql/pglite', 'archiver', 'unpdf', 'css-tree'],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ]
  },
}

export default nextConfig
