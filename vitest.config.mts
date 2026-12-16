import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["electron/native.ts", "electron/diagnostics.ts", "electron/pdf/**/*.ts", "src/features/document/layout.ts", "src/features/document/paragraph.ts",
        "src/features/document/caret.ts", "src/features/document/suggestions.ts", "shared/contracts.ts", "shared/column.ts", "shared/font-family.ts", "src/features/document/draft.ts"],
      thresholds: { lines: 80, statements: 80, branches: 80, functions: 80 },
    },
  },
});
