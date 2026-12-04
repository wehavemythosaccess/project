import type { NextConfig } from "next";

// The demo deployment (NEXT_PUBLIC_DEMO=1, lib/demo.ts) runs without Clerk: its imports resolve to stand-ins.
const demo = process.env.NEXT_PUBLIC_DEMO === "1";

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
