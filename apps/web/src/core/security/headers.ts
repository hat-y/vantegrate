/**
 * Headers of every response, applied by `next.config.ts` (relative imports only). Next lets these
 * win over a route's own header of the same name, so routes with a stricter value are listed here.
 * Among entries matching a path, the last one wins.
 */

const PERMISSIONS_POLICY = [
  'camera=()',
  'microphone=(self)', // VantiOS voice notes
  'geolocation=()',
  'display-capture=()',
  'payment=()',
  'usb=()',
  'serial=()',
  'hid=()',
  'midi=()',
  'magnetometer=()',
  'gyroscope=()',
  'accelerometer=()',
].join(', ');

const header = (key: string, value: string) => ({ key, value });

export function securityHeaders(production: boolean) {
  const noReferrer = [header('Referrer-Policy', 'no-referrer')];
  return [
    {
      source: '/:path*',
      headers: [
        header('X-Content-Type-Options', 'nosniff'),
        header('X-Frame-Options', 'SAMEORIGIN'),
        header('Content-Security-Policy', "frame-ancestors 'self'; base-uri 'self'"),
        header('Referrer-Policy', 'strict-origin-when-cross-origin'),
        header('Permissions-Policy', PERMISSIONS_POLICY),
        ...(production ? [header('Strict-Transport-Security', 'max-age=31536000')] : []),
      ],
    },
    {
      source: '/api/auth/logout',
      headers: [
        header('X-Frame-Options', 'DENY'),
        header('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'self'"),
      ],
    },
    { source: '/api/auth/password/token/:token', headers: noReferrer },
    { source: '/api/auth/email-change/token/:token', headers: noReferrer },
  ];
}
