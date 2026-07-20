import { defineConfig } from "tsup";

export default defineConfig([
  // Executables: CLI checker + LSP server (shebang, no type declarations).
  {
    entry: {
      cli: "src/cli/main.ts",
      server: "src/server/main.ts",
    },
    format: ["esm"],
    target: "node20",
    clean: true,
    sourcemap: true,
    banner: {
      js: "#!/usr/bin/env node",
    },
  },
  // Library entry: public API for embedding (consumed by era_rt), with .d.ts.
  {
    entry: {
      index: "src/index.ts",
    },
    format: ["esm"],
    target: "node20",
    sourcemap: true,
    dts: true,
  },
]);
