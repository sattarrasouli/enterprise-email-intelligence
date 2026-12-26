import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/config.ts", "src/ingest-worker.ts", "src/log.ts", "src/queues.ts", "src/sync.ts"],
  format: ["esm"],
  dts: false,
  clean: true,
  target: "es2023",
});
