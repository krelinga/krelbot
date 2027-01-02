// Proves which workflow run is calling, from the identity token GitHub signs for it.
// https://docs.github.com/en/actions/reference/security/oidc

import type { Env } from "./env.ts";
import { bearer, HttpError, refuse } from "./http.ts";

const ISSUER = "https://token.actions.githubusercontent.com";
const AUDIENCE = "krelbot-proxy";
const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

export interface Run {
  // Unique to one attempt of one run.
  id: string;
  repository: string;
  repositoryId: number;
  pull: number;
  // Only for runs that prove themselves without an identity token: what they were
  // started for, and the digest of their secret.
  head?: { commit: string; repositoryId?: number };
  secret?: string;
}

export async function identifyRun(request: Request, env: Env): Promise<Run> {
  const claims = await verify(bearer(request) ?? "");
  if (claims.repository_owner_id !== env.OWNER_ID) throw refuse("this repository's owner does not use krelbot");
  if (!env.WORKFLOWS.includes(String(claims.job_workflow_ref))) throw refuse("not an approved workflow");
  if (claims.event_name !== "pull_request") throw refuse("not a pull request event");
  if (claims.runner_environment !== "github-hosted") throw refuse("self-hosted runners are not supported");
  const pull = /^refs\/pull\/([1-9]\d*)\/merge$/.exec(String(claims.ref))?.[1];
  const id = `${claims.repository_id}-${claims.run_id}-${claims.run_attempt}`;
  if (!pull || !/^\d+-\d+-\d+$/.test(id)) throw refuse("the identity token does not describe a pull request run");
  return { id, repository: String(claims.repository), repositoryId: Number(claims.repository_id), pull: Number(pull) };
}

async function verify(token: string): Promise<Record<string, unknown>> {
  const invalid = new HttpError(401, "authentication_error", "invalid or expired identity token");
  let header, claims, signature, signed;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) throw invalid;
    header = JSON.parse(new TextDecoder().decode(decode(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(decode(parts[1])));
    signature = decode(parts[2]);
    signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  } catch {
    throw invalid;
  }
  const key = header?.alg === "RS256" && (await signingKey(header.kid));
  if (!key || !(await crypto.subtle.verify(ALGORITHM, key, signature, signed))) throw invalid;

  const now = Date.now() / 1000;
  if (claims.iss !== ISSUER || claims.aud !== AUDIENCE) throw invalid;
  if (typeof claims.exp !== "number" || claims.exp <= now) throw invalid;
  // GitHub's clock may be slightly ahead.
  if (typeof claims.nbf === "number" && claims.nbf > now + 60) throw invalid;
  return claims;
}

function decode(base64url: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64url.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

let keys = new Map<string, CryptoKey>();
let lastAttempt = 0;

// GitHub's keys are kept for an hour. An unknown key ID fetches them again, but at
// most once a minute, because anyone can send one. If GitHub is unavailable, the old
// keys stay in use. Until there are any keys, every request may try to fetch them.
async function signingKey(id: unknown): Promise<CryptoKey | undefined> {
  const age = Date.now() - lastAttempt;
  let failed = false;
  if (!keys.size || age > 3_600_000 || (!keys.has(String(id)) && age > 60_000)) {
    lastAttempt = Date.now();
    keys = await fetchKeys().catch((error) => {
      console.error({ event: "could not fetch signing keys", reason: String(error) });
      failed = true;
      return keys;
    });
    if (!keys.size) throw new HttpError(502, "api_error", "could not fetch GitHub's signing keys");
  }
  const key = keys.get(String(id));
  // The key may be new, and not fetched yet.
  if (!key && (failed || age <= 60_000)) throw new HttpError(503, "overloaded_error", "unknown signing key; try again in a minute");
  return key;
}

async function fetchKeys(): Promise<Map<string, CryptoKey>> {
  const response = await fetch(`${ISSUER}/.well-known/jwks`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { keys: published } = await response.json<{ keys: (JsonWebKey & { kid: string })[] }>();
  const imported = published
    .filter((key) => key.kty === "RSA")
    .map(async (key) => [key.kid, await crypto.subtle.importKey("jwk", key, ALGORITHM, false, ["verify"])] as const);
  return new Map(await Promise.all(imported));
}
