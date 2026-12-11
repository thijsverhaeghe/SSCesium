// next.config.js
const fs = require("fs");
const path = require("path");
const CopyWebpackPlugin = require("copy-webpack-plugin");

const fromRoot = (subpath) => path.join(process.cwd(), subpath);

// Download time of the catalogue committed to public/, so /api/get-tle can tell
// whether it is newer than the latest download stored in Vercel Blob.
function bundledCatalogGenerated() {
  try {
    const meta = JSON.parse(fs.readFileSync(fromRoot("public/new_tle_meta.json"), "utf8"));
    return typeof meta.generated === "string" ? meta.generated : "";
  } catch {
    return "";
  }
}

// Cesium needs its static Workers/Assets/Widgets/ThirdParty served from /cesium.
// Every copy pattern must carry `info: { minimized: true }` (see README).
const cesiumCopies = ["Workers", "ThirdParty", "Assets", "Widgets"].map((dir) => ({
  from: fromRoot(`node_modules/cesium/Build/Cesium/${dir}`),
  to: `../public/cesium/${dir}`,
  info: { minimized: true },
}));

/** @type {import('next').NextConfig} */
const nextConfig = {
  env: { BUNDLED_CATALOG_GENERATED: bundledCatalogGenerated() },
  webpack: (config, { webpack }) => {
    // Cesium's Gaussian-splat decoder breaks the minified bundle and is unused here.
    config.resolve.alias = {
      ...config.resolve.alias,
      "@spz-loader/core$": fromRoot("lib/stubs/spz-loader.js"),
    };
    config.plugins.push(
      new CopyWebpackPlugin({ patterns: cesiumCopies }),
      new webpack.DefinePlugin({ CESIUM_BASE_URL: JSON.stringify("/cesium") }),
      // Stand-alone sgp4.gl benchmark page served at /lightweight
      new CopyWebpackPlugin({
        patterns: [
          {
            from: fromRoot("node_modules/sgp4.gl/dist/browser/sgp4.iife.js"),
            to: "../public/lightweight/sgp4.iife.js",
            info: { minimized: true },
          },
          {
            from: fromRoot("node_modules/sgp4.gl/pkg/sgp4_bg.wasm"),
            to: "../public/lightweight/sgp4_bg.wasm",
            info: { minimized: true },
          },
        ],
      })
    );
    return config;
  },

  async rewrites() {
    return [
      { source: "/lightweight", destination: "/lightweight/index.html" },
      { source: "/lightweight/", destination: "/lightweight/index.html" },
    ];
  },

  async headers() {
    return [
      {
        source: "/:path*\\.wasm",
        headers: [{ key: "Content-Type", value: "application/wasm" }],
      },
    ];
  },

  output: "standalone",
};

module.exports = nextConfig;
