import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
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
      {
        source: '/oauth/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
        ],
      },
      {
        source: '/login',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
        ],
      },
    ]
  },
}

export default nextConfig
