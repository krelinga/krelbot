// Acts as a GitHub App itself, not on behalf of a user.
// https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app

import type { Env } from "./env.ts";
import { github } from "./github.ts";
import { base64url, HttpError } from "./http.ts";
import type { Run } from "./proof.ts";

const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

// Returns a token of krelbot-reviews for one repository, which can read and review its
// pull requests and set checks. It lasts an hour, so there is one for each request.
export async function logInAsApp(env: Env, { repository, repositoryId }: Run): Promise<string> {
  const identity = await signIdentity(env.GITHUB_CLIENT_ID, env.REVIEWS_KEY).catch((error) => {
    console.error({ event: "could not use REVIEWS_KEY", reason: String(error) });
    throw new HttpError(500, "api_error", "REVIEWS_KEY is not a private key in PKCS #8 format");
  });
  const ask = async <T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> => {
    const response = await github(identity, method, path, body);
    if (!response.ok) throw new HttpError(502, "api_error", `could not log in to GitHub as krelbot-reviews: HTTP ${response.status}`);
    return response.json();
  };
  const { id } = await ask<{ id: number }>("GET", `/repos/${repository}/installation`);
  const { token } = await ask<{ token: string }>("POST", `/app/installations/${id}/access_tokens`, {
    repository_ids: [repositoryId],
    permissions: { checks: "write", pull_requests: "write" },
  });
  return token;
}

async function signIdentity(clientId: string, pem: string): Promise<string> {
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, "")), (character) => character.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, ALGORITHM, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => base64url(new TextEncoder().encode(JSON.stringify(value)));
  // GitHub's clock may be slightly behind, and it accepts at most ten minutes.
  const signed = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iat: now - 60, exp: now + 540, iss: clientId })}`;
  const signature = await crypto.subtle.sign(ALGORITHM, key, new TextEncoder().encode(signed));
  return `${signed}.${base64url(new Uint8Array(signature))}`;
}
