import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script with no types; tests are not type-checked by tsc.
import { codeRuleFindings } from "../../scripts/code-rules.mjs";

const check = codeRuleFindings as (file: string, text: string) => string[];

describe("code rules in the pre-commit guard (spec v12 R3)", () => {
  it("refuses multi-line comments in src and allows one-line ones", () => {
    expect(check("src/a.ts", "/** one line */\nconst a = 1; // trailing\n// alone\nconst b = 2;\n")).toEqual([]);
    expect(check("src/a.ts", "const a = 1;\n/**\n * two\n */\nconst b = 2;\n")).toEqual([expect.stringMatching(/^src\/a\.ts:2: multi-line comment/)]);
    expect(check("src/a.ts", "// first\n// second\n// third\nconst a = 1;\n")).toEqual([expect.stringMatching(/^src\/a\.ts:1: multi-line comment/)]);
    expect(check("tests/a.test.ts", "// first\n// second\n")).toEqual([]); // only src is held to it
    expect(check("src\\win\\a.ts", "// first\n// second\n")).toHaveLength(1);
  });

  it("refuses vendor SDK imports outside src/providers", () => {
    expect(check("src/cloud/x.ts", 'import { OAuth2Client } from "google-auth-library";\n')).toEqual([expect.stringContaining("google-auth-library imported outside src/providers")]);
    expect(check("src/core/x.ts", 'const m = await import("@anthropic-ai/sdk");\n')).toHaveLength(1);
    expect(check("src/providers/x.ts", 'import Anthropic from "@anthropic-ai/sdk";\n')).toEqual([]);
    expect(check("src/db/x.ts", 'import { createClient } from "@libsql/client";\n')).toEqual([]);
  });
});
