const backend = process.env.INBOX_API_URL ?? 'http://127.0.0.1:3001';

export default {
  async rewrites() {
    return [{ source: '/inbox-api/:path*', destination: `${backend}/api/:path*` }];
  },
  async headers() {
    return [{ source: '/inbox-api/:path*', headers: [{ key: 'Cache-Control', value: 'private, no-store' }] }];
  }
};
