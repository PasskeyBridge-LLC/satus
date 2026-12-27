import { describe, expect, it } from "vitest";
import { createSimulatedProvider } from "./simulate.js";

function batch(name: string, count: number) {
  return {
    system: "",
    user: "",
    jsonSchema: {
      name,
      schema: {
        type: "object",
        properties: {
          rows: {
            type: "array",
            minItems: count,
            maxItems: count,
            items: {
              type: "object",
              properties: {
                email: { type: "string", format: "email" },
              },
            },
          },
        },
      },
    },
  };
}

describe("createSimulatedProvider", () => {
  it("keeps generated values unique across batches of the same table", async () => {
    const provider = createSimulatedProvider();
    const first = await provider.generate<{ rows: Array<{ email: string }> }>(
      batch("users_rows", 2),
    );
    const second = await provider.generate<{ rows: Array<{ email: string }> }>(
      batch("users_rows", 2),
    );
    const emails = [...first.data.rows, ...second.data.rows].map((row) => row.email);
    expect(new Set(emails).size).toBe(emails.length);
  });
});
