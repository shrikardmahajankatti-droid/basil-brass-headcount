import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, ".") } },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    env: { PARSER: "rules", GEMINI_API_KEY: "", AUTO_APPROVE: "off" }, // manual-approval suites; auto-approve tests opt in
    testTimeout: 30000,
  },
});
