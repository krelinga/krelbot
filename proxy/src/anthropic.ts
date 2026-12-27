// The caller's credentials, and headers that describe its connection to us.
const DROPPED_HEADERS = /^(authorization|x-api-key|cookie|host|x-forwarded-.*|x-real-ip|cf-.*)$/;

// Sends a model call on with the real token. Both bodies are passed along as
// streams, never buffered or parsed, to stay within the CPU limit.
export async function forward(request: Request, claudeToken: string, send: typeof fetch = fetch): Promise<Response> {
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (!DROPPED_HEADERS.test(name)) headers.set(name, value);
  }
  headers.set("authorization", `Bearer ${claudeToken}`);
  const response = await send(`https://api.anthropic.com/v1/messages${new URL(request.url).search}`, {
    method: "POST",
    headers,
    body: request.body,
    redirect: "manual",
  });
  return new Response(response.body, response);
}
