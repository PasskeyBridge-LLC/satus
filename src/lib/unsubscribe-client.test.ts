import { describe, expect, it, vi } from "vitest";
import { submitUnsubscribe, validateUnsubscribeToken } from "./unsubscribe-client";

describe("validateUnsubscribeToken", () => {
  it("requests JSON explicitly and returns 'ready' for a valid token", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ valid: true }, { status: 200 }));

    const state = await validateUnsubscribeToken("tok 123", fetchMock);

    expect(state).toBe("ready");
    expect(fetchMock).toHaveBeenCalledWith("/email/unsubscribe?token=tok%20123", {
      headers: { Accept: "application/json" },
    });
  });

  it("returns 'already' when the token was previously used", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ valid: false, reason: "already_unsubscribed" }, { status: 200 }),
      );

    expect(await validateUnsubscribeToken("tok_used", fetchMock)).toBe("already");
  });

  it("returns 'invalid' on 404 or 400", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ error: "Invalid or expired token" }, { status: 404 }));

    expect(await validateUnsubscribeToken("tok_bad", fetchMock)).toBe("invalid");
  });

  it("returns 'check_error' on network failure or 5xx so the user can retry", async () => {
    const netFail = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await validateUnsubscribeToken("tok_net", netFail)).toBe("check_error");

    const serverFail = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ error: "Server error" }, { status: 500 }));
    expect(await validateUnsubscribeToken("tok_500", serverFail)).toBe("check_error");
  });
});

describe("submitUnsubscribe", () => {
  it("returns 'done' when confirmation succeeds", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ success: true }, { status: 200 }));

    const state = await submitUnsubscribe("tok_ok", fetchMock);

    expect(state).toBe("done");
    expect(fetchMock).toHaveBeenCalledWith("/email/unsubscribe", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ token: "tok_ok" }),
    });
  });

  it("catches network errors without throwing and returns 'error' so retry can succeed", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("NetworkError"))
      .mockResolvedValueOnce(Response.json({ success: true }, { status: 200 }));

    expect(await submitUnsubscribe("tok_retry", fetchMock)).toBe("error");
    expect(await submitUnsubscribe("tok_retry", fetchMock)).toBe("done");
  });

  it("returns 'error' on transient 500 and 'done' on retry", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ error: "Failed to process unsubscribe" }, { status: 500 }),
      )
      .mockResolvedValueOnce(Response.json({ success: true }, { status: 200 }));

    expect(await submitUnsubscribe("tok_500", fetchMock)).toBe("error");
    expect(await submitUnsubscribe("tok_500", fetchMock)).toBe("done");
  });

  it("returns 'already' when the token was already unsubscribed", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ success: false, reason: "already_unsubscribed" }, { status: 200 }),
      );

    expect(await submitUnsubscribe("tok_already", fetchMock)).toBe("already");
  });

  it("returns 'invalid' on 404", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ error: "Invalid or expired token" }, { status: 404 }));

    expect(await submitUnsubscribe("tok_missing", fetchMock)).toBe("invalid");
  });
});
