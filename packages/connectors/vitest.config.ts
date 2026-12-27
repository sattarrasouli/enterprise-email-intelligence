import { defineConfig } from "vitest/config";

export default defineConfig({
  // CI runners are slower and test several packages at once.
  test: { testTimeout: 30_000 },
});
