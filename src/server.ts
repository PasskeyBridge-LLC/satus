import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { withServerSentry } from "./instrument.server";
import { renderErrorPage } from "./lib/error-page";
import { isMachineEndpointRequest, jsonErrorResponse } from "./lib/machine-endpoints";
import { stripModulePreloads } from "./lib/strip-modulepreload";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m as { default?: ServerEntry }).default ?? (m as unknown as ServerEntry),
    );
  }
  return serverEntryPromise;
}

function brandedErrorResponse(): Response {
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isCatastrophicSsrErrorBody(body: string, responseStatus: number): boolean {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return false;
  }

  if (!payload || Array.isArray(payload) || typeof payload !== "object") {
    return false;
  }

  const fields = payload as Record<string, unknown>;
  const expectedKeys = new Set(["message", "status", "statusText", "unhandled", "stack"]);
  if (!Object.keys(fields).every((key) => expectedKeys.has(key))) {
    return false;
  }

  return (
    fields.unhandled === true &&
    fields.message === "HTTPError" &&
    (fields.status === undefined || fields.status === responseStatus)
  );
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"}—try/catch alone never fires for those.
// TanStack Start's requestHandler also turns non-Error throws into a plain-text
// 500 "Internal Server Error" response.
async function normalizeCatastrophicSsrResponse(
  response: Response,
  request: Request,
): Promise<Response> {
  if (response.status < 500) return response;
  const machineEndpoint = isMachineEndpointRequest(request);
  const contentType = response.headers.get("content-type") ?? "";

  if (contentType.includes("application/json")) {
    const body = await response.clone().text();
    if (!isCatastrophicSsrErrorBody(body, response.status)) {
      return response;
    }

    console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
    return machineEndpoint ? jsonErrorResponse() : brandedErrorResponse();
  }

  if (machineEndpoint && contentType.includes("text/plain") && response.status === 500) {
    const body = await response.clone().text();
    if (body === "Internal Server Error") {
      console.error(
        consumeLastCapturedError() ?? new Error("Unhandled non-Error thrown on machine endpoint"),
      );
      return jsonErrorResponse();
    }
  }

  if (machineEndpoint && contentType.includes("text/html")) {
    console.error(
      consumeLastCapturedError() ??
        new Error(`Unexpected HTML ${response.status} on machine endpoint`),
    );
    return jsonErrorResponse();
  }

  return response;
}

async function withoutModulePreload(response: Response): Promise<Response> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/html")) return response;
  const html = await response.text();
  const next = stripModulePreloads(html);
  if (next === html) return new Response(html, response);
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(next, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function handle(request: Request, env: unknown, ctx: unknown): Promise<Response> {
  try {
    const handler = await getServerEntry();
    const response = await handler.fetch(request, env, ctx);
    return await withoutModulePreload(await normalizeCatastrophicSsrResponse(response, request));
  } catch (error) {
    console.error(error);
    return isMachineEndpointRequest(request) ? jsonErrorResponse() : brandedErrorResponse();
  }
}

// Sentry wraps the handler only when SENTRY_DSN is set (see instrument.server.ts).
export default { fetch: withServerSentry(handle) };
