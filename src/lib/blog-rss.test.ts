import { describe, expect, it } from "vitest";
import { buildBlogRssXml, cdataEscape, toRfc822 } from "@/lib/blog-rss";

describe("blog RSS feed escaping and date safety", () => {
  it("escapes literal ]]> sequences inside CDATA blocks", () => {
    expect(cdataEscape("a]]>b")).toBe("a]]]]><![CDATA[>b");
  });

  it("escapes CDATA terminators and URLs in generated RSS XML", () => {
    const xml = buildBlogRssXml(
      [
        {
          slug: "test&post",
          title: "SQL <Tips> & Tricks",
          date: "2026-12-01",
          description: "Notes & examples",
          html: "<pre>arr[0]]>1</pre>",
          tags: ["postgres&sql"],
        },
      ],
      new Date("2026-12-20T00:00:00Z"),
    );
    expect(xml).toContain("<link>https://satus.sh/blog/test&amp;post</link>");
    expect(xml).toContain('<guid isPermaLink="true">https://satus.sh/blog/test&amp;post</guid>');
    expect(xml).toContain("<![CDATA[<pre>arr[0]]]]><![CDATA[>1</pre>]]>");
    expect(xml).not.toContain("Invalid Date");
  });

  it("falls back safely instead of emitting Invalid Date on malformed post dates", () => {
    const fallback = new Date("2026-12-20T12:00:00Z");
    expect(toRfc822("not-a-date", fallback)).toBe(fallback.toUTCString());
  });
});
