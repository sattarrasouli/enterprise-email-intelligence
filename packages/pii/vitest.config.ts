import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // CI runners are slower and test several packages at once.
    testTimeout: 30_000,
    typecheck: { enabled: true, include: ["src/**/*.test-d.ts"] },
  },
});
