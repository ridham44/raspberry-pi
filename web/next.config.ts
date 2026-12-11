import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // "standalone" = a self-contained server in .next/standalone (used by the Dockerfile for the company server).
  // Vercel ignores it, so the Vercel deploy keeps working.
  output: "standalone",
  async redirects() {
    return [{ source: "/tabel", destination: "/table", permanent: false }];
  },
};

export default nextConfig;
