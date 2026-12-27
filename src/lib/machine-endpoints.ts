const MACHINE_ENDPOINT_PREFIXES = ["/api", "/email/unsubscribe", "/_serverFn"] as const;

export function isMachineEndpoint(pathname: string): boolean {
  return MACHINE_ENDPOINT_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function isMachineEndpointRequest(request: Request): boolean {
  try {
    return isMachineEndpoint(new URL(request.url).pathname);
  } catch {
    return false;
  }
}

export function jsonErrorResponse(): Response {
  return new Response(JSON.stringify({ error: "Internal server error" }), {
    status: 500,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}
