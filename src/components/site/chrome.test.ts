import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface RecordedLinkCall {
  to: string;
  reloadDocument?: boolean;
  className?: string;
}

const linkCalls: RecordedLinkCall[] = [];

vi.mock("@tanstack/react-router", () => ({
  Link: (props: {
    to: string;
    reloadDocument?: boolean;
    className?: string;
    children?: React.ReactNode;
  }) => {
    linkCalls.push({
      to: props.to,
      reloadDocument: props.reloadDocument,
      className: props.className,
    });
    return React.createElement(
      "a",
      {
        href: props.to,
        className: props.className,
        "data-router-link": "true",
        ...(props.reloadDocument ? { "data-reload-document": "true" } : {}),
      },
      props.children,
    );
  },
  useRouterState: vi.fn(() => "/"),
}));

const { Footer, FooterCol } = await import("./chrome");

const FOOTER_LINK_CLASS = "text-[var(--ink)]/85 transition-colors hover:text-[var(--signal)]";

beforeEach(() => {
  linkCalls.length = 0;
});

describe("Footer navigation links", () => {
  it("renders /blog/rss.xml as a full-document link rather than a client-side SPA Link", () => {
    const html = renderToStaticMarkup(React.createElement(Footer));

    const rssLinkCall = linkCalls.find((call) => call.to === "/blog/rss.xml");
    expect(rssLinkCall === undefined || rssLinkCall.reloadDocument === true).toBe(true);

    expect(html).toContain(`<a href="/blog/rss.xml" class="${FOOTER_LINK_CLASS}">rss</a>`);
  });

  it("keeps client-side TanStack Link for true SPA routes and native anchors for external links", () => {
    const html = renderToStaticMarkup(React.createElement(Footer));

    const expectedSpaRoutes = [
      "/",
      "/docs/how-it-works",
      "/docs/github-action",
      "/profiles",
      "/compare",
      "/pricing",
      "/docs",
      "/quickstart",
      "/cli",
      "/recipes",
      "/docs/troubleshooting",
      "/blog",
      "/security",
      "/terms",
      "/privacy",
    ];

    expect(linkCalls.map((call) => call.to)).toEqual(expectedSpaRoutes);
    for (const call of linkCalls) {
      expect(call.reloadDocument).toBeFalsy();
      expect(call.className).toBe(FOOTER_LINK_CLASS);
    }

    expect(html).toContain(`<a href="https://satus.sh" class="${FOOTER_LINK_CLASS}">satus</a>`);
    expect(html).toContain(
      `<a href="mailto:support@satus.sh" class="${FOOTER_LINK_CLASS}">support@satus.sh</a>`,
    );
  });

  it("renders other static file, feed, API, and protocol-relative footer paths as native anchors", () => {
    const html = renderToStaticMarkup(
      React.createElement(FooterCol, {
        title: "feeds",
        links: [
          ["rss", "/blog/rss.xml"],
          ["rss query", "/blog/rss.xml?v=1"],
          ["sitemap", "/sitemap.xml"],
          ["llms", "/llms.txt"],
          ["robots", "/robots.txt"],
          ["security txt", "/.well-known/security.txt"],
          ["api", "/api/public/waitlist"],
          ["proto-relative", "//satus.sh/blog"],
          ["pricing section", "/pricing#waitlist"],
          ["docs", "/docs/how-it-works"],
        ],
      }),
    );

    expect(linkCalls.map((call) => call.to)).toEqual(["/pricing#waitlist", "/docs/how-it-works"]);
    expect(html).toContain(`<a href="/blog/rss.xml" class="${FOOTER_LINK_CLASS}">rss</a>`);
    expect(html).toContain(
      `<a href="/blog/rss.xml?v=1" class="${FOOTER_LINK_CLASS}">rss query</a>`,
    );
    expect(html).toContain(`<a href="/sitemap.xml" class="${FOOTER_LINK_CLASS}">sitemap</a>`);
    expect(html).toContain(`<a href="/llms.txt" class="${FOOTER_LINK_CLASS}">llms</a>`);
    expect(html).toContain(`<a href="/robots.txt" class="${FOOTER_LINK_CLASS}">robots</a>`);
    expect(html).toContain(
      `<a href="/.well-known/security.txt" class="${FOOTER_LINK_CLASS}">security txt</a>`,
    );
    expect(html).toContain(`<a href="/api/public/waitlist" class="${FOOTER_LINK_CLASS}">api</a>`);
    expect(html).toContain(
      `<a href="//satus.sh/blog" class="${FOOTER_LINK_CLASS}">proto-relative</a>`,
    );
  });
});
