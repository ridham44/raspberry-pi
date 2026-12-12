import type { NextConfig } from "next";

// The backend is the NestJS API (../api). The browser keeps calling /api/... on the website's own address and
// Next.js forwards it there, so cookies and links stay the same. API_URL is read at BUILD time.
const API_URL = (process.env.API_URL || "http://127.0.0.1:4000").replace(/\/$/, "");

const nextConfig: NextConfig = {
  // "standalone" = a self-contained server in .next/standalone (used by the Dockerfile)
  output: "standalone",
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }];
  },
  async redirects() {
    return [
      { source: "/tabel", destination: "/table", permanent: false },
      { source: "/live-pc", destination: "/live", permanent: true },
      { source: "/live-pi", destination: "/live", permanent: true },
      { source: "/heatmap", destination: "/", permanent: true },
      { source: "/history", destination: "/", permanent: true },
    ];
  },
};

export default nextConfig;
