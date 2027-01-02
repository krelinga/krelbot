// Acts as a GitHub App itself, not on behalf of a user.
// https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app

import type { Env } from "./env.ts";
import { github } from "./github.ts";
import { base64url, HttpError } from "./http.ts";
import type { Run } from "./proof.ts";

const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

const APPS = {
  "krelbot-reviews": { clientId: "GITHUB_CLIENT_ID", key: "REVIEWS_KEY" },
  "krelbot-author": { clientId: "AUTHOR_CLIENT_ID", key: "AUTHOR_KEY" },
  "krelbot-push": { clientId: "PUSH_CLIENT_ID", key: "PUSH_KEY" },
} as const;

type Permissions = Record<string, "read" | "write">;

// Returns a token of krelbot-reviews for one repository, which can read and review its
// pull requests and set checks.
export const logInAsApp = (env: Env, { repository, repositoryId }: Run) =>
  logIn(env, "krelbot-reviews", `/repos/${repository}/installation`, { checks: "write", pull_requests: "write" }, repositoryId);

// Returns a token of krelbot-author for the run's repository, which can write on its
// issues and pull requests.
export const logInAsAuthor = (env: Env, { repository, repositoryId }: Run) =>
  logIn(env, "krelbot-author", `/repos/${repository}/installation`, { issues: "write", pull_requests: "write" }, repositoryId);

// Returns a token of krelbot-push, which is installed only on krelbot's own account. It
// is for one fork, or for all of them to find or create one.
export const logInToPush = (env: Env, permissions: Permissions, fork?: { id: number }) =>
  logIn(env, "krelbot-push", `/users/${env.REVIEWER}/installation`, permissions, fork?.id);

// A token lasts an hour, so there is one for each request.
async function logIn(env: Env, app: keyof typeof APPS, installation: string, permissions: Permissions, repositoryId?: number): Promise<string> {
  const { clientId, key } = APPS[app];
  const identity = await signIdentity(env[clientId], env[key]).catch((error) => {
    console.error({ event: `could not use ${key}`, reason: String(error) });
    throw new HttpError(500, "api_error", `${key} is not a private key in PKCS #8 format`);
  });
  const ask = async <T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> => {
    const response = await github(identity, method, path, body);
    if (!response.ok) throw new HttpError(502, "api_error", `could not log in to GitHub as ${app}: HTTP ${response.status}`);
    return response.json();
  };
  const { id } = await ask<{ id: number }>("GET", installation);
  const { token } = await ask<{ token: string }>("POST", `/app/installations/${id}/access_tokens`, {
    ...(repositoryId && { repository_ids: [repositoryId] }),
    permissions,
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
