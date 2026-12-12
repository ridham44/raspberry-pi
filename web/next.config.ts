import type { NextConfig } from "next";

// The backend is the NestJS API (../api). The browser keeps calling /api/... on the website's own address and
// Next.js forwards it there, so cookies and links stay the same. API_URL is read at BUILD time.
// On Vercel (no API_URL) the API runs inside the site instead: pages/api/[...__nest_route].ts.
const API_URL = (process.env.API_URL || (process.env.VERCEL ? "" : "http://127.0.0.1:4000")).replace(/\/$/, "");

const nextConfig: NextConfig = {
  // "standalone" = a self-contained server in .next/standalone (used by the Dockerfile)
  output: "standalone",
  // the Nest packages load at run time from node_modules (they have optional parts that must not be bundled)
  serverExternalPackages: ["@nestjs/core", "@nestjs/common", "@nestjs/platform-express", "reflect-metadata", "nodemailer"],
  async rewrites() {
    return API_URL ? [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }] : [];
  },
  async redirects() {
    return [
      { source: "/tabel", destination: "/table", permanent: false },
      { source: "/live-pc", destination: "/live", permanent: true },
      { source: "/live-pi", destination: "/live", permanent: true },
      { source: "/heatmap", destination: "/", permanent: true },
      { source: "/history", destination: "/", permanent: true },
      { source: "/companies", destination: "/admin/companies", permanent: false },
    ];
  },
};

export default nextConfig;
