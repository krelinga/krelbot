// Krelbot's proxy: holds the Claude and GitHub credentials, so that review jobs
// never have them. See "Auth proxy" in docs/design.md.

import { forward } from "./anthropic.ts";
import type { Env } from "./env.ts";
import { getPullRequest, github, logIn, type PullRequest } from "./github.ts";
import { bearer, hex, HttpError, refuse, sha256 } from "./http.ts";
import { proveRun, readClaim, recallRun } from "./proof.ts";
import { parseSubmission, withdrawal, writeCheck, writeReview } from "./review.ts";
import { identifyRun } from "./run.ts";

export { GitHubLogin } from "./github.ts";
export { Session } from "./session.ts";

const ROUTES: Record<string, (request: Request, env: Env) => Promise<Response>> = {
  "/v1/sessions": startSession,
  "/anthropic/v1/messages": callClaude,
  "/v1/gh/reviews": postReview,
};

export default {
  async fetch(request, env) {
    try {
      const path = new URL(request.url).pathname;
      if (request.method !== "POST" || !Object.hasOwn(ROUTES, path)) {
        throw new HttpError(404, "not_found_error", "no such endpoint");
      }
      return await ROUTES[path](request, env);
    } catch (error) {
      if (error instanceof HttpError) return error.response();
      console.error({ event: "unexpected error", reason: String(error) });
      return new HttpError(500, "api_error", "unexpected error").response();
    }
  },
} satisfies ExportedHandler<Env>;

async function startSession(request: Request, env: Env): Promise<Response> {
  const claim = await readClaim(request);
  const run = claim
    ? await proveRun(claim, (await request.json<{ pull?: unknown } | null>().catch(() => null))?.pull, env)
    : await identifyRun(request, env);
  const pull = await getPullRequest(await logIn(env), run.repository, run.pull);
  if (pull.state !== "open") throw refuse("the pull request is not open");
  if (pull.base.repo.id !== run.repositoryId || pull.head.repo?.id !== run.repositoryId) {
    throw refuse("pull requests from forks are not supported");
  }
  if (run.head && (run.head.commit !== pull.head.sha || run.head.repositoryId !== pull.head.repo.id)) {
    throw refuse("this run is for another pull request, or for an earlier commit of this one");
  }
  if (!pull.requested_reviewers.some(({ login }) => login === env.REVIEWER)) {
    throw refuse(`${env.REVIEWER} is not a requested reviewer`);
  }

  const secret = hex(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = Date.now() + env.SESSION_MINUTES * 60_000;
  const started = await env.SESSIONS.getByName(run.id).start({
    token: await sha256(secret),
    commit: pull.head.sha,
    base: pull.base.ref,
    expiresAt,
    run,
  });
  if (!started) throw new HttpError(409, "invalid_request_error", "this run already has a session");
  console.log({ event: "session started", repository: run.repository, pull: run.pull, run: run.id });
  return Response.json({
    token: `${run.id}-${secret}`,
    commit: pull.head.sha,
    base: pull.base.sha,
    expires_at: new Date(expiresAt).toISOString(),
  });
}

async function callClaude(request: Request, env: Env): Promise<Response> {
  const [, id, secret] = /^(\d+-\d+-\d+)-([0-9a-f]{64})$/.exec(bearer(request) ?? "") ?? [];
  const result = id ? await env.SESSIONS.getByName(id).spend(await sha256(secret)) : "invalid";
  if (result === "exhausted") throw refuse("this review has used all of its model calls");
  if (result !== "ok") throw new HttpError(401, "authentication_error", `${result} session token`);
  return forward(request, env.CLAUDE_OAUTH_TOKEN);
}

async function postReview(request: Request, env: Env): Promise<Response> {
  const proof = await readClaim(request);
  const run = proof ? await recallRun(proof, env) : await identifyRun(request, env);
  const submission = parseSubmission(await request.json().catch(() => undefined));
  let token = await logIn(env);
  const pull = await getPullRequest(token, run.repository, run.pull);
  if (pull.state !== "open") throw refuse("the pull request is not open");

  const session = env.SESSIONS.getByName(run.id);
  const claim = await session.claimReview();
  if (claim === "missing") throw refuse("this run has no session");
  if (claim === "taken") throw new HttpError(409, "invalid_request_error", "this run's review was already sent to GitHub, but may not have been posted");

  const isOutdated = (pull: PullRequest) => pull.head.sha !== claim.commit || pull.base.ref !== claim.base;
  const about = { repository: run.repository, pull: run.pull, run: run.id };
  const send = (method: "POST" | "PATCH", path: string, body: unknown) => github(token, method, `/repos/${run.repository}/${path}`, body);
  // Another run may replace the token at any time.
  const renewToken = async () => (token = await logIn(env).catch(() => token));
  // For everything except the review itself. The owner needs to know if this fails,
  // because GitHub may then show something that is not true.
  const mustSend = async (what: string, method: "POST" | "PATCH", path: string, body: unknown): Promise<Response> => {
    await renewToken();
    const response = await send(method, path, body).catch((error) => String(error));
    if (typeof response !== "string" && response.ok) return response;
    const reason = typeof response === "string" ? response : `HTTP ${response.status}`;
    console.error({ event: `could not ${what}`, ...about, reason });
    throw new HttpError(502, "api_error", `could not ${what}: ${reason}`);
  };
  // Finishes the check it started, if there is one. An unfinished check would go stale
  // later, and might then count as the newest.
  let checkId: number | undefined;
  const setCheck = async (what: string, state: "pending" | "success" | "failure") => {
    const check = writeCheck(state, `https://github.com/${run.repository}/pull/${run.pull}`);
    const response = checkId
      ? await mustSend(what, "PATCH", `check-runs/${checkId}`, check)
      : await mustSend(what, "POST", "check-runs", { ...check, head_sha: claim.commit });
    checkId ??= (await response.json<{ id: number }>().catch(() => undefined))?.id;
  };

  const reviews = writeReview(submission, claim.commit, {
    outdated: isOutdated(pull),
    // Anyone may rewrite another branch, which can add changes to this pull request
    // that krelbot has not seen. See "Which pull requests can be approved" in
    // docs/design.md.
    approvable: pull.base.ref === pull.base.repo.default_branch,
    defaultBranch: pull.base.repo.default_branch,
  });
  let { event } = reviews[0];
  let cleared = true;
  if (event !== "COMMENT") {
    // The commit may have passed an earlier review. That must not outlast this one, so
    // it goes first, and a pass is set last. Whatever fails in between, none is left.
    await setCheck("clear the check", event === "APPROVE" ? "pending" : "failure").catch(async (error) => {
      cleared = false;
      // A request for changes blocks merging by itself, so it is still worth posting.
      if (event === "REQUEST_CHANGES") return;
      await session.releaseReview();
      throw error;
    });
  }

  let response: Response | undefined;
  for (const review of reviews) {
    response = await send("POST", `pulls/${run.pull}/reviews`, review);
    if (response.status !== 422) break;
  }
  if (!response?.ok) {
    // After a server error or no reply, the review may still have been posted, so the
    // claim stays and nothing is posted twice.
    if (response && response.status < 500) await session.releaseReview();
    throw new HttpError(502, "api_error", `GitHub did not accept the review: HTTP ${response?.status}`);
  }

  if (!cleared) await setCheck("mark the commit as not approved", "failure");
  if (event === "APPROVE") {
    // Repositories dismiss an approval when a push follows it. A push just before it,
    // after we last looked, would leave it standing.
    await renewToken();
    const current = await getPullRequest(token, run.repository, run.pull).catch(() => undefined);
    if (current && !isOutdated(current)) {
      await setCheck("mark the commit as approved", "success");
    } else {
      await mustSend("withdraw an outdated approval", "POST", `pulls/${run.pull}/reviews`, withdrawal(claim.commit));
      await setCheck("mark the commit as not approved", "failure");
      event = "REQUEST_CHANGES";
    }
  }
  console.log({ event: "review posted", ...about, verdict: event, requests: claim.requests });
  return Response.json({ event });
}
