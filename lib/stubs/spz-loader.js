// Stand-in for @spz-loader/core, which Cesium imports to decode Gaussian-splat
// (SPZ) tilesets. This app never loads those. The real package embeds its
// WebAssembly as a string literal that Next's SWC minifier turns into an invalid
// template literal ("Octal escape sequences are not allowed"), which breaks the
// production bundle. next.config.js aliases the package to this file.
export async function loadSpz() {
  throw new Error("Gaussian-splat (SPZ) decoding is not included in this build.");
}
