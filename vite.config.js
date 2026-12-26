import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Privy's SDK also contains Solana code that imports optional packages. SC22 only uses Base, so
// those packages are not installed; an empty module stands in for them or the build fails.
function skipSolana() {
  const id = "\0no-solana";
  return {
    name: "skip-solana",
    apply: "build",
    enforce: "pre",
    resolveId: (source) => (/^@solana(-program)?\//.test(source) ? id : null),
    load: (loaded) =>
      loaded === id ? { code: "export const __stub = {}; export default {};", syntheticNamedExports: "__stub" } : null,
  };
}

export default defineConfig({
  plugins: [skipSolana(), react()],
  build: {
    rollupOptions: {
      onwarn(warning, warn) {
        // Harmless comment-placement notices from Privy's dependencies.
        if (warning.code === "INVALID_ANNOTATION" && /node_modules/.test(warning.id || "")) return;
        warn(warning);
      },
    },
  },
});
