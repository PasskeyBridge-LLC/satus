const SITE_URL = "https://satus.sh";
const FEED_URL = SITE_URL + "/blog/rss.xml";

export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Escape any literal `]]>` sequence inside a CDATA block so XML stays well-formed. */
export function cdataEscape(s: string): string {
  return s.replace(/]]>/g, "]]]]><![CDATA[>");
}

/* RFC 822 / RSS pubDate format. Posts only carry a date (no time), so we
 * pin them to 12:00 UTC; readers don't care about minute precision. */
export function toRfc822(isoDate: string, fallback: Date = new Date()): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? fallback.toUTCString() : d.toUTCString();
}

export interface RssPostItem {
  slug: string;
  title: string;
  date: string;
  description: string;
  html: string;
  tags: string[];
}

export function buildBlogRssXml(posts: RssPostItem[], now: Date = new Date()): string {
  const lastBuildDate = posts[0] ? toRfc822(posts[0].date, now) : now.toUTCString();

  const items = posts
    .map((p) => {
      const url = xmlEscape(`${SITE_URL}/blog/${p.slug}`);
      return [
        "    <item>",
        `      <title>${xmlEscape(p.title)}</title>`,
        `      <link>${url}</link>`,
        `      <guid isPermaLink="true">${url}</guid>`,
        `      <pubDate>${toRfc822(p.date, now)}</pubDate>`,
        `      <description>${xmlEscape(p.description)}</description>`,
        `      <content:encoded><![CDATA[${cdataEscape(p.html)}]]></content:encoded>`,
        ...p.tags.map((t) => `      <category>${xmlEscape(t)}</category>`),
        "    </item>",
      ].join("\n");
    })
    .join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">',
    "  <channel>",
    "    <title>satus.sh blog</title>",
    `    <link>${SITE_URL}/blog</link>`,
    `    <atom:link href="${FEED_URL}" rel="self" type="application/rss+xml"/>`,
    "    <description>Field notes on Postgres schemas, satus CLI changelogs, and seed-data post-mortems.</description>",
    "    <language>en-us</language>",
    `    <lastBuildDate>${lastBuildDate}</lastBuildDate>`,
    "    <generator>satus.sh</generator>",
    items,
    "  </channel>",
    "</rss>",
  ].join("\n");
}
