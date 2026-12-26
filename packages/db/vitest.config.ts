import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Creating and migrating a database per test file is slower than the 10 s default allows on busy runners.
    hookTimeout: 60_000,
  },
});
