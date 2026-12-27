import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/run-insight.ts"],
  format: ["esm"],
  dts: false,
  clean: true,
  target: "es2023",
});
