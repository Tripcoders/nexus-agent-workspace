// @tempo-owned: stylesheet-postcss-v1
import path from "node:path";
// Next runs PostCSS workers with the host project as their cwd. Turbopack
// relocates this module, so import.meta.url is not the on-disk host path.
const tempoStylesRoot = process.cwd();
export default {
  plugins: {
    [path.join(tempoStylesRoot, ".tempo-styles/host-styles.cjs")]: { base: tempoStylesRoot },
    "@tailwindcss/postcss": {},
  },
};
