import { defineConfig } from "vitest/config";

// Plain Node environment: crypto.subtle and fetch exist, so pure-logic tests need no Workers runtime.
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });
