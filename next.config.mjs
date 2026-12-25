// SamSpy — Next.js config
//
// Version history:
//   v0.1.0 (2026-11-17) — Allow remote images from Virlo's public storage so
//                         thumbnails render via next/image. Virlo stores
//                         thumbnails itself, so these links don't expire.
//   v0.2.0 (2026-12-25) — ffmpeg-static stays outside the bundle and its binary is shipped with
//                         the «Совет по сценам» routes.

/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    serverComponentsExternalPackages: ['ffmpeg-static'],
    outputFileTracingIncludes: {
      '/api/council/**': ['./node_modules/ffmpeg-static/ffmpeg'],
      '/api/mcp/**': ['./node_modules/ffmpeg-static/ffmpeg'],
    },
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'auth.virlo.ai',
        pathname: '/storage/v1/object/public/**',
      },
    ],
  },
};

export default nextConfig;
