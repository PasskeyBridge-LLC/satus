import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { Route } from "./pricing";

vi.mock("@/components/site/chrome", () => ({
  PageShell: ({ children }: { children: React.ReactNode }) => children,
}));

afterEach(() => vi.unstubAllGlobals());

it("selects Team at the pricing waitlist destination", () => {
  vi.stubGlobal("React", React);
  const html = renderToStaticMarkup(React.createElement(Route.options.component!));
  expect(html).toMatch(/href="#waitlist"[^>]*>join the waitlist<\/a>/);
  expect(html).toMatch(/aria-pressed="true"[^>]*>team<\/button>/);
  expect(html).toMatch(/aria-pressed="false"[^>]*>pro<\/button>/);
});
