// Krelbot's proxy: holds the Claude and GitHub credentials, so that review jobs
// never have them. See "Auth proxy" in docs/design.md.

import { forward } from "./anthropic.ts";
import type { Env } from "./env.ts";
import { getPullRequest, github, logIn, type PullRequest } from "./github.ts";
import { bearer, hex, HttpError, refuse, sha256 } from "./http.ts";
import { parseSubmission, withdrawal, writeReview, writeStatus } from "./review.ts";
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
  const run = await identifyRun(request, env);
  const pull = await getPullRequest(await logIn(env), run.repository, run.pull);
  if (pull.state !== "open") throw refuse("the pull request is not open");
  if (pull.base.repo.id !== run.repositoryId || pull.head.repo?.id !== run.repositoryId) {
    throw refuse("pull requests from forks are not supported");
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
  const run = await identifyRun(request, env);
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
  const post = (path: string, body: unknown) => github(token, "POST", `/repos/${run.repository}/${path}`, body);
  // Another run may replace the token at any time.
  const renewToken = async () => (token = await logIn(env).catch(() => token));
  // For what has to follow a review that is already posted. The owner needs to know if
  // it fails, because GitHub then shows something that is not true.
  const mustPost = async (what: string, path: string, body: unknown) => {
    await renewToken();
    const response = await post(path, body).catch((error) => String(error));
    if (typeof response !== "string" && response.ok) return response;
    const reason = typeof response === "string" ? response : `HTTP ${response.status}`;
    console.error({ event: `could not ${what}`, ...about, reason });
    throw new HttpError(502, "api_error", `posted a review, but could not ${what}: ${reason}`);
  };
  let response: Response | undefined;
  for (const review of writeReview(submission, claim.commit, isOutdated(pull))) {
    response = await post(`pulls/${run.pull}/reviews`, review);
    if (response.ok) {
      let event = review.event;
      // Repositories dismiss an approval when a push follows it. A push just before it,
      // after we last looked, would leave it standing.
      if (event === "APPROVE") {
        await renewToken();
        const current = await getPullRequest(token, run.repository, run.pull).catch(() => undefined);
        if (!current || isOutdated(current)) {
          response = await mustPost("withdraw an outdated approval", `pulls/${run.pull}/reviews`, withdrawal(claim.commit));
          event = "REQUEST_CHANGES";
        }
      }
      const { html_url: url } = await response.json<{ html_url: string }>();
      if (event !== "COMMENT") {
        await mustPost("set the commit status", `statuses/${claim.commit}`, writeStatus(event, url));
      }
      console.log({ event: "review posted", ...about, verdict: event, requests: claim.requests });
      return Response.json({ event, url });
    }
    if (response.status !== 422) break;
  }
  // After a server error or no reply, the review may still have been posted, so the
  // claim stays and nothing is posted twice.
  if (response && response.status < 500) await session.releaseReview();
  throw new HttpError(502, "api_error", `GitHub did not accept the review: HTTP ${response?.status}`);
}
