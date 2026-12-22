import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildDemoCliCommand,
  DEMO_CLI_PACKAGE,
  DEMO_MAX_TABLES,
  DEMO_ROWS_PER_TABLE,
  type DemoProfile,
} from "./demo-cli";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("buildDemoCliCommand", () => {
  it("builds the exact npx generate command for each demo profile", () => {
    const profiles: DemoProfile[] = ["ecommerce", "saas", "b2b"];
    for (const profile of profiles) {
      expect(buildDemoCliCommand({ profile, rows: DEMO_ROWS_PER_TABLE })).toBe(
        `npx @passkeybridge/satus generate --profile ${profile} --rows 5`,
      );
    }
  });

  it("normalizes fractional or non-positive row counts", () => {
    expect(buildDemoCliCommand({ profile: "saas", rows: 12.9 })).toBe(
      "npx @passkeybridge/satus generate --profile saas --rows 12",
    );
    expect(buildDemoCliCommand({ profile: "b2b", rows: 0 })).toBe(
      "npx @passkeybridge/satus generate --profile b2b --rows 1",
    );
  });

  it("matches the published CLI package name and real generate flags", () => {
    const pkg = JSON.parse(read("packages/cli/package.json")) as { name: string };
    expect(DEMO_CLI_PACKAGE).toBe(pkg.name);

    const generateSrc = read("packages/cli/src/commands/generate.ts");
    const realFlags = new Set([...generateSrc.matchAll(/['"](--[a-z-]+)/g)].map((m) => m[1]));

    const cmd = buildDemoCliCommand({ profile: "ecommerce", rows: DEMO_ROWS_PER_TABLE });
    const emittedFlags = [...cmd.matchAll(/(--[a-z-]+)/g)].map((m) => m[1]);
    expect(emittedFlags.length).toBeGreaterThan(0);
    for (const flag of emittedFlags) {
      expect(realFlags.has(flag), `flag ${flag} must exist in packages/cli`).toBe(true);
    }
  });
});

describe("/demo install and Pro handoff", () => {
  it("keeps demo caps aligned with /api/public/demo/generate limits", () => {
    const apiSrc = read("src/routes/api/public/demo/generate.ts");
    expect(apiSrc).toContain(`rows: z.number().int().min(1).max(${DEMO_ROWS_PER_TABLE})`);
    expect(apiSrc).toContain(`tables: z.array(Table).min(1).max(${DEMO_MAX_TABLES})`);
  });

  it("shows the npx command, Pro caps line, and analytics hooks on /demo", () => {
    const demoSrc = read("src/routes/demo.tsx");
    const generateSrc = read("packages/cli/src/commands/generate.ts");
    const freeRows = Number(/FREE_MAX_ROWS\s*=\s*(\d+)/.exec(generateSrc)?.[1]);
    const freeTables = Number(/FREE_MAX_TABLES\s*=\s*(\d+)/.exec(generateSrc)?.[1]);

    expect(demoSrc).toContain("buildDemoCliCommand");
    expect(demoSrc).toContain("<CopyCommand");
    expect(demoSrc).toContain(
      `The free CLI is capped at ${freeRows} rows per table across ${freeTables} tables.`,
    );
    expect(demoSrc).toContain('to="/pricing"');
    expect(demoSrc).toContain('track("demo_run"');
    expect(demoSrc).toContain('track("install_copy"');
    expect(demoSrc).toContain('track("demo_install_click"');
  });
});
