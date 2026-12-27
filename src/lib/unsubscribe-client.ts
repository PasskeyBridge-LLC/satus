export type UnsubscribePageState =
  "checking" | "ready" | "submitting" | "done" | "already" | "invalid" | "check_error" | "error";

export async function validateUnsubscribeToken(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<"ready" | "already" | "invalid" | "check_error"> {
  try {
    const r = await fetchImpl(`/email/unsubscribe?token=${encodeURIComponent(token)}`, {
      headers: { Accept: "application/json" },
    });
    const body = (await r.json().catch(() => ({}))) as {
      valid?: boolean;
      reason?: string;
    };
    if (r.status >= 500) return "check_error";
    if (!r.ok) return "invalid";
    if (body.valid === true) return "ready";
    if (body.reason === "already_unsubscribed") return "already";
    return "invalid";
  } catch {
    return "check_error";
  }
}

export async function submitUnsubscribe(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<"done" | "already" | "invalid" | "error"> {
  try {
    const r = await fetchImpl("/email/unsubscribe", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ token }),
    });
    const body = (await r.json().catch(() => ({}))) as {
      success?: boolean;
      reason?: string;
    };
    if (r.ok && body.success) return "done";
    if (body.reason === "already_unsubscribed") return "already";
    if (r.status >= 500) return "error";
    return "invalid";
  } catch {
    return "error";
  }
}
