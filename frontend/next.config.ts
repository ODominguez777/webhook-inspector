import type { NextConfig } from "next";

const nextConfig: NextConfig = {
    output: "standalone",
    poweredByHeader: false,
    async headers() {
        return [
            {
                source: "/:path*",
                headers: [
                    { key: "X-Content-Type-Options", value: "nosniff" },
                    { key: "X-Frame-Options", value: "DENY" },
                    {
                        key: "Content-Security-Policy",
                        value: "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
                    },
                    { key: "Referrer-Policy", value: "no-referrer" },
                ],
            },
            {
                source: "/:path((?!_next/static/).*)",
                headers: [{ key: "Cache-Control", value: "no-store" }],
            },
        ];
    },
};

export default nextConfig;
