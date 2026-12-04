import type { NextConfig } from "next";

// The demo deployment (on unless NEXT_PUBLIC_DEMO=0, lib/demo.ts) runs without Clerk: its imports resolve to stand-ins.
const demo = process.env.NEXT_PUBLIC_DEMO !== "0";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  ...(demo && {
    turbopack: {
      resolveAlias: {
        "@clerk/nextjs/server": "./lib/demo-clerk/server.ts",
        "@clerk/nextjs": "./lib/demo-clerk/client.tsx",
      },
    },
  }),
};

export default nextConfig;
