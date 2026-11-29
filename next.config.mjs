/** @type {import('next').NextConfig} */
const nextConfig = {
  serverExternalPackages: ["exceljs"],
  outputFileTracingIncludes: { "/api/**": ["./fixtures/**/*"] },
};
export default nextConfig;
