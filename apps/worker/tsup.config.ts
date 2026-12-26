import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/config.ts", "src/sync.ts"],
  format: ["esm"],
  dts: false,
  clean: true,
  target: "es2023",
});
