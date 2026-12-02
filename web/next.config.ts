import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async redirects() {
    return [{ source: "/tabel", destination: "/table", permanent: false }];
  },
};

export default nextConfig;
