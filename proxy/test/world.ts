// Runs the real Worker in Cloudflare's runtime, with stand-ins for GitHub and
// Anthropic. Any request to another address fails.

import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import type { TestContext } from "node:test";

const { outputFiles } = await build({
  entryPoints: [new URL("../src/index.ts", import.meta.url).pathname],
  bundle: true,
  format: "esm",
  external: ["cloudflare:workers"],
  write: false,
});

const newKey = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const githubKey = newKey();
const reviewsKey = newKey();
export const strangerKey = newKey();

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);

export const WORKFLOW = "krelinga/krelbot/.github/workflows/review.yml@refs/tags/v1";

// An identity token like the ones GitHub Actions issues.
export function identity(claims: Record<string, unknown> = {}, { key = githubKey, alg = "RS256", kid = "key-1" } = {}) {
  const payload = {
    iss: "https://token.actions.githubusercontent.com",
    aud: "krelbot-proxy",
    iat: now(),
    nbf: now() - 300,
    exp: now() + 300,
    event_name: "pull_request",
    job_workflow_ref: WORKFLOW,
    ref: "refs/pull/7/merge",
    repository: "krelinga/example",
    repository_id: "42",
    repository_owner_id: "301524",
    run_id: "1000",
    run_attempt: "1",
    runner_environment: "github-hosted",
    ...claims,
  };
  const signed = `${encode({ alg, typ: "JWT", kid })}.${encode(payload)}`;
  return `${signed}.${alg === "none" ? "" : sign("sha256", Buffer.from(signed), key.privateKey).toString("base64url")}`;
}

// What a job sends when it has no identity token.
export const SECRET = "5ec4e7".padEnd(64, "0");
export const proof = ({ id = "42-1000-1", secret = SECRET, token = "job-token" } = {}) => ({
  authorization: `Bearer ${id}.${secret}`,
  ...(token && { "x-github-token": token }),
});

export interface Call {
  method: string;
  url: string;
  headers: Headers;
  body: string;
}

export async function createWorld(t: TestContext, settings: Record<string, unknown> = {}) {
  const world = {
    pull: {
      state: "open",
      user: { login: "krelinga" },
      head: { sha: "c0ffee", repo: { id: 42, owner: { login: "krelinga" } } as { id: number; owner?: { login: string } } | null },
      base: { ref: "main", sha: "ba5e", repo: { id: 42, default_branch: "main" } },
      requested_reviewers: [{ login: "someone" }, { login: "krelbot" }],
      assignees: [{ login: "someone" }, { login: "krelbot" }],
    },
    // What GitHub tells a job about itself. Tests replace parts of it.
    job: {
      viewer: "github-actions[bot]",
      repositories: [{ id: 42, full_name: "krelinga/example", owner: { id: 301524 } }],
      run: {
        status: "in_progress",
        event: "pull_request",
        run_attempt: 1,
        head_sha: "c0ffee",
        head_repository: { id: 42 } as { id: number } | null,
        referenced_workflows: [{ path: WORKFLOW.replace("refs/tags/", ""), ref: "refs/tags/v1" }] as object[] | undefined,
      },
      // The second one has not started yet.
      jobs: [{ runner_id: 5, runner_group_name: "GitHub Actions" }, { runner_id: null, runner_group_name: null }] as object[],
      artifacts: [{ name: `krelbot-${createHash("sha256").update(SECRET).digest("hex")}`, expired: false }],
      // The path that fails, and how.
      failure: undefined as [string, number] | undefined,
    },
    calls: [] as Call[],
    // GitHub accepts only the newest tokens, and each refresh replaces them.
    refreshToken: "refresh-0",
    accessToken: "none yet",
    accessLifetime: 28800,
    refreshes: 0,
    reviewStatuses: [] as number[],
    // Replies to the next checks. 0 drops the connection.
    checkStatuses: [] as number[],
    withdrawalLost: false,
    // Who GitHub says asked for each review and check.
    actors: [] as string[],
    unassigned: [] as string[],
    unassignStatus: 200,
    pullAvailable: true,
    keysAvailable: true,
    // Runs when GitHub receives a review.
    onReview: () => {},
    anthropic: async (_: Call) => new Response("reply"),
    to: (part: string) => world.calls.filter(({ url }) => url.includes(part)),
    // Every request to create or change a check, and the checks that result.
    checkCalls: () => world.to("/check-runs").map(({ method, body }) => ({ method, ...JSON.parse(body) })),
    checks: [] as Record<string, unknown>[],
    states: () => world.checkCalls().map(({ status, conclusion }) => (status === "completed" ? conclusion : status)),
    reviews: () => world.to("/reviews").map(({ body }) => JSON.parse(body)),
    send: (path: string, headers: Record<string, string>, body: unknown = {}) =>
      runtime.dispatchFetch(`https://proxy.test${path}`, { method: "POST", headers, body: JSON.stringify(body) }),
    post: (path: string, token?: string, body: unknown = {}) =>
      runtime.dispatchFetch(`https://proxy.test${path}`, {
        method: "POST",
        headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    start: async (claims = {}) => (await (await world.post("/v1/sessions", identity(claims))).json()) as Record<string, string>,
    setSettings: (changes: Record<string, unknown>) => runtime.setOptions(options({ ...settings, ...changes })),
    runtime: undefined as unknown as Miniflare,
  };

  // Drops the connection if reply() throws.
  async function outside(request: IncomingMessage, response: ServerResponse) {
    const call: Call = {
      method: request.method!,
      url: `https://${request.headers.host}${request.url}`,
      headers: new Headers(request.headers as Record<string, string>),
      body: await text(request),
    };
    world.calls.push(call);
    try {
      const { status, headers, body } = await reply(call);
      response.writeHead(status, Object.fromEntries(headers));
      if (body) Readable.fromWeb(body as never).on("error", () => response.destroy()).pipe(response);
      else response.end();
    } catch (error) {
      if ((error as Error).message !== "connection lost") console.error("The stand-in failed:", error);
      request.socket.destroy();
    }
  }

  async function reply(call: Call): Promise<Response> {
    const url = new URL(call.url);
    switch (url.origin) {
      case "https://token.actions.githubusercontent.com":
        if (!world.keysAvailable) return new Response("", { status: 500 });
        return Response.json({ keys: [{ ...githubKey.publicKey.export({ format: "jwk" }), kid: "key-1", alg: "RS256", use: "sig" }] });
      case "https://github.com": {
        const form = new URLSearchParams(call.body);
        if (form.get("refresh_token") !== world.refreshToken) return Response.json({ error: "bad_refresh_token" });
        // Leaves time for a second refresh to start, if anything would start one.
        await new Promise((resolve) => setTimeout(resolve, 50));
        world.refreshes++;
        world.refreshToken = `refresh-${world.refreshes}`;
        world.accessToken = `access-${world.refreshes}`;
        return Response.json({ access_token: world.accessToken, refresh_token: world.refreshToken, expires_in: world.accessLifetime });
      }
      case "https://api.github.com":
        if (call.headers.get("authorization") === "Bearer job-token") return answerJob(call, url);
        if (/^Bearer ey/.test(call.headers.get("authorization") ?? "")) return answerApp(call, url);
        const isApp = call.headers.get("authorization") === "Bearer app-token";
        if (isApp && call.method === "DELETE" && url.pathname === "/repos/krelinga/example/issues/7/assignees") {
          world.unassigned.push(...JSON.parse(call.body).assignees);
          return Response.json({}, { status: world.unassignStatus });
        }
        if (call.method !== "GET" && /reviews|check-runs/.test(url.pathname)) world.actors.push(isApp ? "app" : "krelbot");
        if (!isApp && call.headers.get("authorization") !== `Bearer ${world.accessToken}`) return new Response("{}", { status: 401 });
        if (!call.headers.get("user-agent")) return new Response("{}", { status: 403 });
        if (call.method === "GET" && url.pathname === "/repos/krelinga/example/pulls/7") return Response.json(world.pull, { status: world.pullAvailable ? 200 : 500 });
        if (call.method === "POST" && url.pathname === "/repos/krelinga/example/pulls/7/reviews") {
          if (world.withdrawalLost && call.body.includes("withdraws the approval")) throw new Error("connection lost");
          const status = world.reviewStatuses.shift() ?? 200;
          if (!status) throw new Error("connection lost");
          world.onReview();
          return Response.json({ html_url: "https://github.com/review" }, { status });
        }
        const [, id] = /^\/repos\/krelinga\/example\/check-runs(?:\/(\d+))?$/.exec(url.pathname) ?? [undefined, null];
        if (call.method === (id ? "PATCH" : "POST") && id !== null) {
          const status = world.checkStatuses.shift() ?? 200;
          if (!status) throw new Error("connection lost");
          if (status >= 400) return Response.json({}, { status });
          if (!id) world.checks.push({ id: world.checks.length + 1 });
          const check = world.checks[Number(id ?? world.checks.length) - 1];
          return Response.json(Object.assign(check, JSON.parse(call.body)), { status });
        }
        return new Response("{}", { status: 404 });
      case "https://api.anthropic.com":
        return world.anthropic(call);
    }
    return new Response(`unexpected request to ${call.url}`, { status: 599 });
  }

  // For a request that the app signed itself.
  function answerApp({ method, headers, body }: Call, { pathname }: URL): Response {
    const [header, payload, signature] = headers.get("authorization")!.slice(7).split(".");
    const { iss, iat, exp } = JSON.parse(Buffer.from(payload, "base64url").toString());
    const valid = verify("sha256", Buffer.from(`${header}.${payload}`), reviewsKey.publicKey, Buffer.from(signature, "base64url"));
    if (!valid || iss !== "client-id" || iat > now() || exp <= now() || exp > now() + 600) return Response.json({}, { status: 401 });
    if (method === "GET" && pathname === "/repos/krelinga/example/installation") return Response.json({ id: 9 });
    if (method !== "POST" || pathname !== "/app/installations/9/access_tokens") return Response.json({}, { status: 404 });
    const wanted = { repository_ids: [42], permissions: { checks: "write", pull_requests: "write" } };
    if (body !== JSON.stringify(wanted)) return Response.json({}, { status: 422 });
    return Response.json({ token: "app-token" }, { status: 201 });
  }

  function answerJob({ method, body }: Call, { pathname, searchParams }: URL): Response {
    const { viewer, repositories, run, jobs, artifacts, failure } = world.job;
    if (failure && pathname.endsWith(failure[0])) return Response.json({}, { status: failure[1] });
    switch (`${method} ${pathname}`) {
      case "POST /graphql":
        return Response.json(body.includes("viewer") ? { data: { viewer: { login: viewer } } } : {});
      case "GET /installation/repositories":
        return Response.json({ total_count: repositories.length, repositories });
      case "GET /repos/krelinga/example/actions/runs/1000":
        return Response.json(run);
      case "GET /repos/krelinga/example/actions/runs/1000/attempts/1/jobs":
        return Response.json({ total_count: jobs.length, jobs: jobs.slice(0, Number(searchParams.get("per_page"))) });
      case "GET /repos/krelinga/example/actions/runs/1000/artifacts": {
        const found = artifacts.filter(({ name }) => name === searchParams.get("name"));
        return Response.json({ total_count: found.length, artifacts: found });
      }
    }
    return Response.json({}, { status: 404 });
  }

  const options = (changes: Record<string, unknown>) =>
    convertV4MiniflareOptions({
      modules: true,
      script: outputFiles[0].text,
      compatibilityDate: "2026-12-01",
      bindings: {
        CLAUDE_OAUTH_TOKEN: "real-claude-token",
        GITHUB_REFRESH_TOKEN: "refresh-0",
        GITHUB_CLIENT_ID: "client-id",
        OWNER_ID: "301524",
        REVIEWER: "krelbot",
        WORKFLOWS: [WORKFLOW],
        REVIEWS_KEY: reviewsKey.privateKey.export({ type: "pkcs8", format: "pem" }),
        ...changes,
      },
      durableObjects: {
        SESSIONS: { className: "Session", useSQLite: true },
        GITHUB_LOGIN: { className: "GitHubLogin", useSQLite: true },
      },
      outboundService: { node: outside } as never,
    });
  const runtime = new Miniflare(options(settings));
  world.runtime = runtime;
  t.after(() => runtime.dispose());
  await runtime.ready;
  return world;
}
