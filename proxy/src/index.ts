// Milestone 2 proxy: lets a review call Claude without holding the real token.
// One fixed session token stands in for the per-run sessions of milestone 3.

export interface Env {
  SESSION_TOKEN: string;
  CLAUDE_OAUTH_TOKEN: string;
}

const UPSTREAM = "https://api.anthropic.com";

// The caller's credentials, and headers that describe its connection to us.
const DROPPED_HEADERS = /^(authorization|x-api-key|cookie|host|x-forwarded-.*|x-real-ip|cf-.*)$/;

export async function handle(request: Request, env: Env, send: typeof fetch): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== "POST" || url.pathname !== "/anthropic/v1/messages") {
    return error(404, "not_found_error", "krelbot proxy: no such endpoint");
  }
  const caller = request.headers.get("authorization") ?? "";
  if (!env.SESSION_TOKEN || !(await sameSecret(caller, `Bearer ${env.SESSION_TOKEN}`))) {
    return error(401, "authentication_error", "krelbot proxy: invalid session token");
  }

  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (!DROPPED_HEADERS.test(name)) headers.set(name, value);
  }
  headers.set("authorization", `Bearer ${env.CLAUDE_OAUTH_TOKEN}`);

  // Both bodies are passed along as streams, never buffered or parsed.
  const response = await send(`${UPSTREAM}/v1/messages${url.search}`, {
    method: "POST",
    headers,
    body: request.body,
    redirect: "manual",
  });
  return new Response(response.body, response);
}

// Compares digests, so that timing reveals nothing about the secret.
async function sameSecret(a: string, b: string): Promise<boolean> {
  const digest = async (s: string) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  return x.every((byte, i) => byte === y[i]);
}

function error(status: number, type: string, message: string): Response {
  return Response.json({ type: "error", error: { type, message } }, { status });
}

export default {
  fetch: (request, env) => handle(request, env, fetch),
} satisfies ExportedHandler<Env>;
