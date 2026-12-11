/** @type {import('next').NextConfig} */
const nextConfig = process.env.ACF_STANDALONE_BUILD === "1" ? { output: /** @type {const} */ ("standalone") } : {};

export default nextConfig;
