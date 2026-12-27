import * as React from "react";
import { describe, expect, it } from "vitest";
import { render } from "@react-email/components";
import { TEMPLATES } from "./registry";

describe("waitlist-confirmation email template", () => {
  it("is registered as a transactional template", () => {
    const entry = TEMPLATES["waitlist-confirmation"];
    expect(entry).toBeDefined();
    expect(entry.category).toBe("transactional");
  });

  it.each([
    ["pro", "Pro"],
    ["team", "Team"],
  ] as const)("renders confirmation content for %s tier", async (tier, label) => {
    const entry = TEMPLATES["waitlist-confirmation"];
    const subject = typeof entry.subject === "function" ? entry.subject({ tier }) : entry.subject;
    expect(subject).toBe(`You're on the satus.sh ${label} waitlist`);

    const element = React.createElement(entry.component, { tier });
    const html = await render(element);
    const text = await render(element, { plainText: true });

    expect(html).toContain(`${label} waitlist`);
    expect(html).toContain("npm i -g @passkeybridge/satus");
    expect(html).toContain("https://satus.sh/quickstart");
    expect(html).toContain("https://satus.sh/pricing");
    if (tier === "team") {
      expect(html).toContain("one email when the");
    } else {
      expect(html).toContain("this note is only a confirmation");
    }
    expect(html).toContain("nothing else");
    expect(html).toContain("marketing list");
    expect(html).toContain("PasskeyBridge LLC");
    expect(html).toContain("support@satus.sh");

    expect(text).toContain(`${label} waitlist`);
    expect(text).toContain("https://satus.sh/quickstart");
    expect(text).toContain("https://satus.sh/pricing");
    if (tier === "pro") {
      expect(html).not.toMatch(/ships|when it opens/i);
      expect(text).not.toMatch(/ships|when it opens/i);
      expect(text).toMatch(/pro is live today/i);
    } else {
      expect(text).toContain("when the Team tier ships");
    }
  });
});
