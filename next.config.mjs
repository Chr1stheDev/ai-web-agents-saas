/** @type {import('next').NextConfig} */
const nextConfig = {
  serverExternalPackages: ['pg', 'playwright-core', 'bcryptjs'],
  poweredByHeader: false,
};
export default nextConfig;
