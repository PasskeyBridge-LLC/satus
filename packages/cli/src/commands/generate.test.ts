import { describe, expect, it, vi, afterEach } from "vitest";
import { Command } from "commander";
import { registerGenerate } from "./generate.js";

describe("satus generate --json early exit contract", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("emits a single JSON failure payload and restores stdout when no DSN is configured", async () => {
    const program = new Command();
    registerGenerate(program);

    const prevDsn = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;

    const capturedStdout: string[] = [];
    const origStdoutWrite = process.stdout.write;
    const origConsoleLog = console.log;

    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      capturedStdout.push(typeof chunk === "string" ? chunk : chunk.toString());
      return true;
    }) as typeof process.stdout.write);
    vi.spyOn(process.stderr, "write").mockImplementation(
      (() => true) as typeof process.stderr.write,
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const exitError = new Error("EXIT_1");
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw Object.assign(exitError, { code });
    });

    try {
      await expect(program.parseAsync(["node", "satus", "generate", "--json"])).rejects.toThrow(
        "EXIT_1",
      );

      const out = capturedStdout.join("");
      const parsed = JSON.parse(out.trim());
      expect(parsed.status).toBe("failed");
      expect(parsed.exit_code).toBe(1);
      expect(parsed.error_message).toMatch(/No database connection configured/i);
      expect(process.stdout.write).toBe(stdoutSpy);
      expect(console.log).toBe(origConsoleLog);
    } finally {
      if (prevDsn !== undefined) process.env.DATABASE_URL = prevDsn;
      stdoutSpy.mockRestore();
      expect(process.stdout.write).toBe(origStdoutWrite);
    }
  });
});
