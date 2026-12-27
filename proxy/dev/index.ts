// A stand-in for the proxy, for evaluating reviews outside GitHub Actions. One
// fixed session token replaces the real proxy's identity checks and limits.

import { forward } from "../src/anthropic.ts";
import { bearer, HttpError, sha256 } from "../src/http.ts";

export interface Env {
  SESSION_TOKEN: string;
  CLAUDE_OAUTH_TOKEN: string;
}

export async function handle(request: Request, env: Env, send: typeof fetch): Promise<Response> {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/anthropic/v1/messages") {
    return new HttpError(404, "not_found_error", "no such endpoint").response();
  }
  // Compares digests, so that timing reveals nothing about the secret.
  const token = bearer(request);
  if (!token || !env.SESSION_TOKEN || (await sha256(token)) !== (await sha256(env.SESSION_TOKEN))) {
    return new HttpError(401, "authentication_error", "invalid session token").response();
  }
  return forward(request, env.CLAUDE_OAUTH_TOKEN, send);
}

export default {
  fetch: (request, env) => handle(request, env, fetch),
} satisfies ExportedHandler<Env>;
