import type { NextConfig } from 'next';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  env: {
    SCHOOL_TIMEZONE: 'Europe/Lisbon',
    VIDEO_ROOM_URL: process.env.VIDEO_ROOM_URL,
    VIDEO_ROOM_SECRET: process.env.VIDEO_ROOM_SECRET,
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default nextConfig;
