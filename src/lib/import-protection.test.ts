// Regression test for Vite / TanStack Start client import protection.
//
// Setting `importProtection.client.files` in `vite.config.ts` replaces
// TanStack Start's default `["**/*.server.*"]` rather than merging with it.
// These tests exercise the real `tanstack-start-core:import-protection`
// plugin instantiated by `vite.config.ts` to ensure `*.server.*` modules,
// `**/server/**` paths, and server-only specifiers all fail a client build.
import path from "node:path";
import type { ConfigEnv, Plugin, PluginOption, ResolvedConfig, UserConfig } from "vite";
import { describe, expect, it } from "vitest";
import viteConfig from "../../vite.config";

const ROOT = process.cwd();

function flattenPlugins(options: PluginOption[] | undefined): Plugin[] {
  const out: Plugin[] = [];
  const visit = (item: PluginOption) => {
    if (!item || typeof item !== "object") return;
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }
    if ("then" in item) return;
    out.push(item);
  };
  for (const item of options ?? []) visit(item);
  return out;
}

function getHookFn<T extends (...args: never[]) => unknown>(
  hook: T | { handler: T } | undefined,
): T | undefined {
  if (!hook) return undefined;
  return typeof hook === "function" ? hook : hook.handler;
}

async function createImportProtectionPlugin(): Promise<Plugin> {
  const env: ConfigEnv = { mode: "production", command: "build" };
  const userConfig: UserConfig =
    typeof viteConfig === "function" ? await viteConfig(env) : await viteConfig;
  const plugins = flattenPlugins(userConfig.plugins);

  const startConfigPlugin = plugins.find((p) => p.name === "tanstack-start-core:config");
  const protectionPlugin = plugins.find((p) => p.name === "tanstack-start-core:import-protection");

  if (!startConfigPlugin || !protectionPlugin) {
    throw new Error("Expected TanStack Start config and import-protection plugins in vite.config");
  }

  const configHook = getHookFn(
    startConfigPlugin.config as
      | ((config: UserConfig, env: ConfigEnv) => unknown)
      | { handler: (config: UserConfig, env: ConfigEnv) => unknown }
      | undefined,
  );
  if (configHook) {
    await configHook.call({} as never, { root: ROOT }, env);
  }

  const resolvedConfig = {
    root: ROOT,
    command: "build",
    experimental: {},
  } as unknown as ResolvedConfig;

  const configResolvedHook = getHookFn(
    protectionPlugin.configResolved as
      | ((config: ResolvedConfig) => unknown)
      | { handler: (config: ResolvedConfig) => unknown }
      | undefined,
  );
  await configResolvedHook?.call({} as never, resolvedConfig);

  const buildStartHook = getHookFn(
    protectionPlugin.buildStart as (() => unknown) | { handler: () => unknown } | undefined,
  );
  await buildStartHook?.call({} as never);

  return protectionPlugin;
}

async function checkImportInBuild(
  plugin: Plugin,
  opts: { envName: "client" | "ssr"; importer: string; source: string; resolvedId: string },
): Promise<string[]> {
  const errors: string[] = [];
  const ctx = {
    environment: { name: opts.envName },
    resolve: async () => ({ id: opts.resolvedId }),
    warn: () => {},
    error: (msg: string | { message?: string }) => {
      errors.push(typeof msg === "string" ? msg : (msg.message ?? String(msg)));
    },
  };

  const resolveIdHook = getHookFn(
    plugin.resolveId as
      | ((
          this: typeof ctx,
          source: string,
          importer: string | undefined,
          options: Record<string, unknown>,
        ) => Promise<unknown>)
      | {
          handler: (
            this: typeof ctx,
            source: string,
            importer: string | undefined,
            options: Record<string, unknown>,
          ) => Promise<unknown>;
        }
      | undefined,
  );

  const generateBundleHook = getHookFn(
    plugin.generateBundle as
      | ((
          this: typeof ctx,
          options: Record<string, unknown>,
          bundle: Record<string, { type: "chunk"; modules: Record<string, unknown> }>,
        ) => Promise<unknown>)
      | {
          handler: (
            this: typeof ctx,
            options: Record<string, unknown>,
            bundle: Record<string, { type: "chunk"; modules: Record<string, unknown> }>,
          ) => Promise<unknown>;
        }
      | undefined,
  );

  const resolved = await resolveIdHook?.call(ctx, opts.source, opts.importer, {});
  const moduleId =
    typeof resolved === "string"
      ? resolved
      : resolved && typeof resolved === "object" && "id" in resolved
        ? String((resolved as { id: string }).id)
        : opts.resolvedId;

  await generateBundleHook?.call(
    ctx,
    {},
    {
      "entry.js": {
        type: "chunk",
        modules: {
          [opts.importer]: {},
          [moduleId]: {},
        },
      },
    },
  );

  return errors;
}

describe("vite client import protection", () => {
  const clientImporter = path.join(ROOT, "src/client.tsx");

  it("blocks *.server.* imports in the client build", async () => {
    const plugin = await createImportProtectionPlugin();

    const targets = [
      { source: "./lib/stripe.server", rel: "src/lib/stripe.server.ts" },
      {
        source: "./integrations/supabase/client.server",
        rel: "src/integrations/supabase/client.server.ts",
      },
      { source: "./instrument.server", rel: "src/instrument.server.ts" },
    ];

    for (const target of targets) {
      const errors = await checkImportInBuild(plugin, {
        envName: "client",
        importer: clientImporter,
        source: target.source,
        resolvedId: path.join(ROOT, target.rel),
      });
      expect(errors, `Expected client import of ${target.rel} to fail the build`).toHaveLength(1);
      expect(errors[0]).toContain("**/*.server.*");
    }
  });

  it("keeps **/server/** file protection in the client build", async () => {
    const plugin = await createImportProtectionPlugin();
    const errors = await checkImportInBuild(plugin, {
      envName: "client",
      importer: clientImporter,
      source: "./server/internal",
      resolvedId: path.join(ROOT, "src/server/internal.ts"),
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("**/server/**");
  });

  it("keeps server-only and TanStack Start server specifier protection in the client build", async () => {
    const plugin = await createImportProtectionPlugin();

    const serverOnlyErrors = await checkImportInBuild(plugin, {
      envName: "client",
      importer: clientImporter,
      source: "server-only",
      resolvedId: path.join(ROOT, "node_modules/server-only/index.js"),
    });
    expect(serverOnlyErrors).toHaveLength(1);
    expect(serverOnlyErrors[0]).toContain("server-only");

    const tanstackServerErrors = await checkImportInBuild(plugin, {
      envName: "client",
      importer: clientImporter,
      source: "@tanstack/react-start/server",
      resolvedId: path.join(ROOT, "node_modules/@tanstack/react-start/dist/esm/server.js"),
    });
    expect(tanstackServerErrors).toHaveLength(1);
    expect(tanstackServerErrors[0]).toContain("@tanstack/react-start/server");
  });

  it("allows normal client modules in the client build and *.server.* modules in the ssr build", async () => {
    const plugin = await createImportProtectionPlugin();

    const clientOk = await checkImportInBuild(plugin, {
      envName: "client",
      importer: clientImporter,
      source: "./lib/csp",
      resolvedId: path.join(ROOT, "src/lib/csp.ts"),
    });
    expect(clientOk).toEqual([]);

    const ssrOk = await checkImportInBuild(plugin, {
      envName: "ssr",
      importer: path.join(ROOT, "src/server.ts"),
      source: "./lib/stripe.server",
      resolvedId: path.join(ROOT, "src/lib/stripe.server.ts"),
    });
    expect(ssrOk).toEqual([]);
  });
});
