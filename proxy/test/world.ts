// Runs the real Worker in Cloudflare's runtime, with stand-ins for GitHub and
// Anthropic. Any request to another address fails.

import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import type { TestContext } from "node:test";

const { outputFiles } = await build({
  entryPoints: [new URL("../src/index.ts", import.meta.url).pathname],
  bundle: true,
  format: "esm",
  external: ["cloudflare:workers"],
  write: false,
});

const reviewsKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pushKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const authorKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const now = () => Math.floor(Date.now() / 1000);

export const WORKFLOW = "krelinga/krelbot/.github/workflows/review.yml@refs/tags/v2";
export const ISSUE_WORKFLOW = WORKFLOW.replace("review", "issue");

// What a job sends to prove which run it is.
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
      head: { ref: "a-branch", sha: "c0ffee", repo: { id: 42, owner: { login: "krelinga" } } as { id: number; owner?: { login: string } } | null },
      base: { ref: "main", sha: "ba5e", repo: { id: 42, default_branch: "main" } },
      assignees: [{ login: "someone" }, { login: "krelbot" }],
    },
    // What GitHub tells a job about itself. Tests replace parts of it.
    job: {
      viewer: "github-actions[bot]",
      repositories: [{ id: 42, full_name: "krelinga/example", private: false, owner: { id: 301524 } }],
      run: {
        status: "in_progress",
        event: "pull_request",
        run_attempt: 1,
        actor: { id: 301524 } as { id: number } | null,
        triggering_actor: { id: 301524 } as { id: number } | null,
        head_sha: "c0ffee",
        head_repository: { id: 42 } as { id: number } | null,
        referenced_workflows: [{ path: WORKFLOW.replace("refs/tags/", ""), ref: "refs/tags/v2" }] as object[] | undefined,
      },
      // The second one has not started yet.
      jobs: [{ runner_id: 5, runner_group_name: "GitHub Actions" }, { runner_id: null, runner_group_name: null }] as object[],
      artifacts: [{ name: `krelbot-${createHash("sha256").update(SECRET).digest("hex")}`, expired: false }],
      // The path that fails, and how.
      failure: undefined as [string, number] | undefined,
    },
    issue: { state: "open", assignees: [{ login: "krelbot" }] } as Record<string, unknown>,
    // krelbot's repositories by name, and whether Actions is on. Tests can answer
    // requests to create a fork, and git.
    forks: {} as Record<string, Record<string, unknown> & { actions: boolean }>,
    branch: async (_fork: string, _branch: string): Promise<string | undefined> => undefined,
    onFork: () => Response.json({}, { status: 500 }),
    actionsStatus: 204,
    git: async (_call: Call, _body: Buffer) => new Response("", { status: 404 }),
    // What krelbot-author and krelbot's login to it send. Tests answer it.
    onWrite: (_who: "author" | "krelbot", _request: string, _body: any): Response => Response.json({}, { status: 404 }),
    // GitHub accepts only the newest tokens, and each refresh replaces them.
    refreshToken: "refresh-0",
    accessToken: "none yet",
    accessLifetime: 28800,
    refreshes: 0,
    calls: [] as Call[],
    reviewStatuses: [] as number[],
    // Replies to the next checks. 0 drops the connection.
    checkStatuses: [] as number[],
    unassigned: [] as string[],
    unassignStatus: 200,
    pullAvailable: true,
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
    start: async () => (await (await world.send("/v1/sessions", proof(), { pull: 7 })).json()) as Record<string, string>,
    review: (submission: unknown) => world.send("/v1/gh/reviews", proof(), submission),
    setSettings: (changes: Record<string, unknown>) => runtime.setOptions(options({ ...settings, ...changes })),
    runtime: undefined as unknown as Miniflare,
  };

  // Drops the connection if reply() throws.
  async function outside(request: IncomingMessage, response: ServerResponse) {
    const raw = await buffer(request);
    const call: Call = {
      method: request.method!,
      url: `https://${request.headers.host}${request.url}`,
      headers: new Headers(request.headers as Record<string, string>),
      body: raw.toString(),
    };
    world.calls.push(call);
    try {
      const { status, headers, body } = call.url.startsWith("https://github.com/krelbot/") ? await world.git(call, raw) : await reply(call);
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
      case "https://github.com": {
        const form = new URLSearchParams(call.body);
        if (url.pathname !== "/login/oauth/access_token" || form.get("client_id") !== "author-id") return new Response("", { status: 404 });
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
        if (/^Bearer push-/.test(call.headers.get("authorization") ?? "")) return answerPush(call, url);
        for (const [who, token] of [["author", "author-token"], ["krelbot", world.accessToken]] as const) {
          if (call.headers.get("authorization") === `Bearer ${token}`) return world.onWrite(who, `${call.method} ${url.pathname}${url.search}`, call.body && JSON.parse(call.body));
        }
        if (call.headers.get("authorization") !== "Bearer app-token") return new Response("{}", { status: 401 });
        if (call.method === "DELETE" && url.pathname === "/repos/krelinga/example/issues/7/assignees") {
          world.unassigned.push(...JSON.parse(call.body).assignees);
          return Response.json({}, { status: world.unassignStatus });
        }
        if (!call.headers.get("user-agent")) return new Response("{}", { status: 403 });
        if (call.method === "GET" && url.pathname === "/repos/krelinga/example/pulls/7") return Response.json(world.pull, { status: world.pullAvailable ? 200 : 500 });
        if (call.method === "POST" && url.pathname === "/repos/krelinga/example/pulls/7/reviews") {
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
    const valid = verify("sha256", Buffer.from(`${header}.${payload}`), ({ "push-id": pushKey, "author-id": authorKey }[iss as string] ?? reviewsKey).publicKey, Buffer.from(signature, "base64url"));
    if (!valid || !["client-id", "push-id", "author-id"].includes(iss) || iat > now() || exp <= now() || exp > now() + 600) return Response.json({}, { status: 401 });
    if (iss === "push-id") {
      if (method === "GET" && pathname === "/users/krelbot/installation") return Response.json({ id: 10 });
      if (method !== "POST" || pathname !== "/app/installations/10/access_tokens") return Response.json({}, { status: 404 });
      return Response.json({ token: `push-${Buffer.from(body).toString("base64url")}` }, { status: 201 });
    }
    if (iss === "author-id") {
      if (method === "GET" && pathname === "/repos/krelinga/example/installation") return Response.json({ id: 11 });
      if (method !== "POST" || pathname !== "/app/installations/11/access_tokens") return Response.json({}, { status: 404 });
      const wanted = { repository_ids: [42], permissions: { issues: "write", pull_requests: "write" } };
      return body === JSON.stringify(wanted) ? Response.json({ token: "author-token" }, { status: 201 }) : Response.json({}, { status: 422 });
    }
    if (method === "GET" && pathname === "/repos/krelinga/example/installation") return Response.json({ id: 9 });
    if (method !== "POST" || pathname !== "/app/installations/9/access_tokens") return Response.json({}, { status: 404 });
    const wanted = { repository_ids: [42], permissions: { checks: "write", pull_requests: "write" } };
    if (body !== JSON.stringify(wanted)) return Response.json({}, { status: 422 });
    return Response.json({ token: "app-token" }, { status: 201 });
  }

  // The tokens of krelbot-push say what they are for.
  async function answerPush({ method, headers, body }: Call, { pathname }: URL): Promise<Response> {
    const { permissions, repository_ids } = JSON.parse(Buffer.from(headers.get("authorization")!.slice(12), "base64url").toString());
    if (method === "POST" && pathname === "/repos/krelinga/example/forks") {
      const enough = ["administration", "contents", "workflows"].every((name) => permissions[name] === "write");
      return enough && !repository_ids && body === '{"default_branch_only":true}' ? world.onFork() : Response.json({}, { status: 403 });
    }
    const [, name, rest = ""] = /^\/repos\/(krelbot\/[^/]+)(?:\/(.*))?$/.exec(pathname) ?? [];
    const fork = world.forks[name];
    if (!fork || (repository_ids && !repository_ids.includes(fork.id))) return Response.json({}, { status: 404 });
    if (method === "GET" && !rest) return Response.json({ full_name: name, owner: { login: "krelbot" }, default_branch: "main", ...fork });
    if (rest === "actions/permissions") {
      if (permissions.administration !== "write") return Response.json({}, { status: 403 });
      if (method === "GET") return Response.json({ enabled: fork.actions });
      if (method === "PUT" && world.actionsStatus === 204) fork.actions = JSON.parse(body).enabled;
      return new Response(null, { status: world.actionsStatus });
    }
    const [, branch] = /^git\/ref\/heads\/(.+)$/.exec(rest) ?? [];
    const sha = method === "GET" && branch && permissions.contents ? await world.branch(name, branch) : undefined;
    return sha ? Response.json({ object: { sha } }) : Response.json({}, { status: 404 });
  }

  function answerJob({ method, body }: Call, { pathname, searchParams }: URL): Response {
    const { viewer, repositories, run, jobs, artifacts, failure } = world.job;
    if (failure && pathname.endsWith(failure[0])) return Response.json({}, { status: failure[1] });
    switch (`${method} ${pathname.replace("/runs/2000", "/runs/1000").replace("/attempts/2/", "/attempts/1/")}`) {
      case "POST /graphql":
        return Response.json(body.includes("viewer") ? { data: { viewer: { login: viewer } } } : {});
      case "GET /installation/repositories":
        return Response.json({ total_count: repositories.length, repositories });
      case "GET /repos/krelinga/example/issues/12":
      case "GET /repos/krelinga/example/issues/13":
        return Response.json(world.issue);
      case "GET /repos/krelinga/example/pulls/7":
        return Response.json(world.pull);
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
        GITHUB_CLIENT_ID: "client-id",
        OWNER_ID: "301524",
        REVIEWER: "krelbot",
        WORKFLOWS: [WORKFLOW],
        ISSUE_WORKFLOWS: [ISSUE_WORKFLOW],
        PUSH_CLIENT_ID: "push-id",
        AUTHOR_CLIENT_ID: "author-id",
        AUTHOR_KEY: authorKey.privateKey.export({ type: "pkcs8", format: "pem" }),
        AUTHOR_REFRESH_TOKEN: "refresh-0",
        PUSH_KEY: pushKey.privateKey.export({ type: "pkcs8", format: "pem" }),
        REVIEWS_KEY: reviewsKey.privateKey.export({ type: "pkcs8", format: "pem" }),
        ...changes,
      },
      durableObjects: {
        SESSIONS: { className: "Session", useSQLite: true },
        ISSUES: { className: "Issue", useSQLite: true },
        AUTHOR_LOGIN: { className: "AuthorLogin", useSQLite: true },
      },
      outboundService: { node: outside } as never,
    });
  const runtime = new Miniflare(options(settings));
  world.runtime = runtime;
  t.after(() => runtime.dispose());
  await runtime.ready;
  return world;
}
