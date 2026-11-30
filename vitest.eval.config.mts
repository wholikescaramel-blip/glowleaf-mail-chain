import { defineConfig } from "vitest/config";

export default defineConfig({ test: { include: ["tests/classify.eval.ts"], environment: "node" } });
