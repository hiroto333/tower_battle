import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@ably/pubsub-server"],
};

export default nextConfig;
