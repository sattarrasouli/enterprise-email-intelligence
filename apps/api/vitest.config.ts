import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Creating and migrating a database per test file is slower than the 10 s default allows on busy runners.
    hookTimeout: 60_000,
    // Queue tests wait up to 5 s for each step of a job.
    testTimeout: 30_000,
  },
});
