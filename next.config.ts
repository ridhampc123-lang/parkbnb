import type { NextConfig } from "next";

const customDistDir = process.env.NEXT_DIST_DIR?.trim();

const nextConfig: NextConfig = {
  ...(customDistDir ? { distDir: customDistDir } : {}),
  reactStrictMode: true,
  // Treat all backend Supabase libraries as external server packages.
  // Instructs Next.js webpack to resolve them natively from node_modules,
  // preventing synthetic ./vendor-chunks/@supabase.js generation errors.
  serverExternalPackages: [
    "@supabase/server",
    "@supabase/ssr",
    "@supabase/supabase-js",
  ],
  experimental: {
    optimizePackageImports: ["lucide-react"],
  },
  images: {
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 300,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "**",
      },
    ],
  },
};

export default nextConfig;
