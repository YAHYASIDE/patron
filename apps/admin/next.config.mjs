/**
 * Headers every page carries: no framing by other sites (clickjacking), no
 * MIME sniffing, no full URLs leaked to other sites, HTTPS only.
 * سياسة أمان المحتوى (CSP) بمفتاح لكل طلب تضعها middleware.ts، لا هنا.
 */
const SECURITY_HEADERS = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }];
  },
  // Emit a self-contained server bundle so the Docker runtime image
  // ships only what it needs.
  output: 'standalone',
  // This app builds from its own directory as the Docker context; pin the
  // file-tracing root here so standalone tracing ignores the monorepo root
  // (and to silence the multi-lockfile warning during local builds).
  outputFileTracingRoot: import.meta.dirname,
};

export default nextConfig;
