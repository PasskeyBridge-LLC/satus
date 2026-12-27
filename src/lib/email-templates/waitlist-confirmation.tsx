/**
 * Waitlist confirmation email.
 *
 * Sent once when a new (email, tier) row is inserted into `waitlist_signups`.
 * Confirms the requested tier, points to the free-tier quickstart and Pro,
 * and reiterates the pricing-page promise for Team signups.
 *
 * Visual system mirrors license-delivery: Swiss-Red on paper.
 */

import * as React from "react";
import {
  Body,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Link,
  Preview,
  Section,
  Text,
} from "@react-email/components";
import type { TemplateEntry } from "./registry";

const SITE_NAME = "satus.sh";
const SITE_URL = "https://satus.sh";

interface WaitlistConfirmationProps {
  /** Waitlist tier submitted ("pro" or "team"). */
  tier?: string;
}

function formatTier(tier?: string): "Pro" | "Team" {
  return tier?.trim().toLowerCase() === "pro" ? "Pro" : "Team";
}

const WaitlistConfirmationEmail = ({ tier = "team" }: WaitlistConfirmationProps) => {
  const tierLabel = formatTier(tier);
  const isTeam = tierLabel === "Team";

  return (
    <Html lang="en" dir="ltr">
      <Head />
      <Preview>
        You&rsquo;re on the {SITE_NAME} {tierLabel} waitlist.{" "}
        {isTeam ? "One email when it ships. Nothing else." : "Pro is live today."}
      </Preview>
      <Body style={main}>
        <Container style={container}>
          <Section style={brandRow}>
            <Text style={wordmark}>
              <span>satus</span>
              <span style={wordmarkDot}>.</span>
            </Text>
          </Section>

          <Text style={label}>
            <span style={signal}>§WAITLIST</span>
            <span style={pipe}> | </span>
            <span>{tierLabel} tier</span>
          </Text>

          <Heading as="h1" style={h1}>
            you&rsquo;re on the {tierLabel.toLowerCase()} waitlist.
          </Heading>

          <Hr style={hr} />

          <Text style={paragraph}>
            We recorded your address for the {SITE_NAME} {tierLabel} waitlist.{" "}
            {isTeam
              ? "You will receive one email when the Team tier ships and nothing else"
              : "Pro is live today, so this note is only a confirmation and nothing else"}
            —you have not been added to any marketing list.
          </Text>

          <Section style={metaTable}>
            <Text style={metaRow}>
              <span style={metaKey}>tier</span>
              <span style={metaValue}>{tierLabel}</span>
            </Text>
            <Text style={metaRow}>
              <span style={metaKey}>cadence</span>
              <span style={metaValue}>
                {isTeam ? "one email when it ships" : "confirmation only"}
              </span>
            </Text>
          </Section>

          <Heading as="h2" style={h2}>
            try the free tier now
          </Heading>
          <Text style={paragraph}>
            The Free tier runs locally with no account or license key (up to 25 rows per table
            across 5 tables):
          </Text>
          <Section style={codeBlock}>
            <Text style={codeLine}>npm i -g @passkeybridge/satus</Text>
            <Text style={codeLine}>satus init</Text>
          </Section>
          <Section style={{ margin: "4px 0 16px" }}>
            <Link href={`${SITE_URL}/quickstart`} style={linkStyle}>
              → quickstart guide ({SITE_NAME}/quickstart)
            </Link>
          </Section>

          <Heading as="h2" style={h2}>
            pro is live today
          </Heading>
          <Text style={paragraph}>
            If you need the row and table caps lifted now, Pro ($19/mo or $190/yr) is available
            immediately:
          </Text>
          <Section style={{ margin: "4px 0 16px" }}>
            <Link href={`${SITE_URL}/pricing`} style={linkStyle}>
              → view Pro on {SITE_NAME}/pricing
            </Link>
          </Section>

          <Text style={paragraph}>
            Questions or want to be removed from the waitlist? Reply to this email or write to{" "}
            <Link href="mailto:support@satus.sh" style={linkStyle}>
              support@satus.sh
            </Link>
            .
          </Text>

          <Hr style={hr} />

          <Text style={footer}>
            {SITE_NAME} · A{" "}
            <Link href="https://passkeybridge.io" style={footerLink}>
              PasskeyBridge LLC
            </Link>{" "}
            service ·{" "}
            <Link href="mailto:support@satus.sh" style={footerLink}>
              support@satus.sh
            </Link>
          </Text>
        </Container>
      </Body>
    </Html>
  );
};

export const template = {
  component: WaitlistConfirmationEmail,
  subject: (data) => `You're on the satus.sh ${formatTier(data.tier)} waitlist`,
  displayName: "Waitlist confirmation",
  previewData: {
    tier: "team",
  },
  category: "transactional",
} satisfies TemplateEntry;

/* ----- styles (kept in sync with license-delivery.tsx) ----- */

const monoStack = '"JetBrains Mono", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';
const sansStack =
  '"Work Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif';

const main = { backgroundColor: "#ffffff", fontFamily: sansStack, padding: "24px 0" };
const container = {
  maxWidth: "640px",
  margin: "0 auto",
  padding: "32px 28px",
  backgroundColor: "#fafaf7",
  border: "1px solid #e5e5e0",
};
const brandRow = { margin: "0 0 28px", paddingBottom: "20px", borderBottom: "1px solid #e5e5e0" };
const wordmark = {
  fontFamily: monoStack,
  fontSize: "20px",
  fontWeight: 500,
  letterSpacing: "-0.01em",
  color: "#0a0a0a",
  margin: 0,
  lineHeight: 1,
};
const wordmarkDot = { color: "#dc2626" };
const label = {
  fontFamily: monoStack,
  fontSize: "11px",
  letterSpacing: "0.22em",
  textTransform: "uppercase" as const,
  color: "#525252",
  margin: "0 0 20px",
};
const signal = { color: "#dc2626" };
const pipe = { color: "#e5e5e0", margin: "0 8px" };
const h1 = {
  fontFamily: monoStack,
  fontSize: "24px",
  fontWeight: 500,
  lineHeight: 1.2,
  color: "#0a0a0a",
  margin: "0 0 16px",
};
const h2 = {
  fontFamily: monoStack,
  fontSize: "13px",
  fontWeight: 500,
  letterSpacing: "0.04em",
  textTransform: "lowercase" as const,
  color: "#0a0a0a",
  margin: "32px 0 12px",
};
const hr = { border: "none", borderTop: "1px solid #0a0a0a", margin: "20px 0" };
const paragraph = {
  fontFamily: sansStack,
  fontSize: "14px",
  lineHeight: 1.65,
  color: "#0a0a0a",
  margin: "0 0 16px",
};
const metaTable = {
  borderTop: "1px solid #e5e5e0",
  borderBottom: "1px solid #e5e5e0",
  padding: "12px 0",
  margin: "20px 0 28px",
};
const metaRow = {
  fontFamily: monoStack,
  fontSize: "12px",
  color: "#0a0a0a",
  margin: "4px 0",
  display: "flex",
  justifyContent: "space-between" as const,
};
const metaKey = { color: "#525252" };
const metaValue = { color: "#0a0a0a" };
const codeBlock = {
  backgroundColor: "#0a0a0a",
  color: "#fafaf7",
  padding: "14px 16px",
  margin: "12px 0 20px",
};
const codeLine = {
  fontFamily: monoStack,
  fontSize: "12.5px",
  color: "#fafaf7",
  margin: "2px 0",
  wordBreak: "break-all" as const,
};
const linkStyle = {
  color: "#dc2626",
  fontFamily: monoStack,
  fontSize: "13px",
  textDecoration: "none",
};
const footer = { fontFamily: monoStack, fontSize: "11px", color: "#525252", margin: "24px 0 0" };
const footerLink = { color: "#525252", textDecoration: "underline" };
