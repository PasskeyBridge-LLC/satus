/**
 * Standard 405 Method Not Allowed JSON response for server routes that only
 * accept specific HTTP methods. Paired with TanStack Start's `ANY` handler
 * so unsupported methods (GET, HEAD, PUT, PATCH, DELETE, etc.) return 405
 * instead of falling through to SSR HTML.
 */
export function methodNotAllowed(allow: string, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify({ error: "method_not_allowed" }), {
    status: 405,
    headers: {
      "Content-Type": "application/json",
      Allow: allow,
      ...extraHeaders,
    },
  });
}
