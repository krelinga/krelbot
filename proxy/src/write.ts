// What a run for an issue may do on GitHub: a few things, and only on its own issue and
// pull request. See "Writing on GitHub" in docs/milestone-6.md.

import { logInAsAuthor } from "./app.ts";
import type { Env } from "./env.ts";
import { branchOf } from "./fork.ts";
import { github, type PullRequest } from "./github.ts";
import { HttpError, refuse } from "./http.ts";
import { limit } from "./limits.ts";
import { logInAsKrelbot } from "./login.ts";
import { readClaim, recallRun, type Run } from "./proof.ts";
import { isObject, MAX_BODY, shorten } from "./review.ts";
import type { Work } from "./session.ts";
import { issueOf } from "./work.ts";

interface Context {
  env: Env;
  run: Run;
  work: Work;
  // The path of the repository in GitHub's API.
  repository: string;
  // Of krelbot-author.
  token: string;
  input: Record<string, unknown>;
}

const ACTIONS: Record<string, (context: Context) => Promise<object>> = {
  progress: showProgress,
  pull: writePull,
  reply: replyToComment,
  review: requestReview,
  finish: handBack,
};

const MAX_TITLE = 250;

export async function postWork(request: Request, env: Env): Promise<Response> {
  const run = await recallRun(await readClaim(request), env);
  if (!run.issue) throw refuse("this run does not work on an issue");
  const input: unknown = await request.json().catch(() => undefined);
  if (!isObject(input) || typeof input.action !== "string" || !Object.hasOwn(ACTIONS, input.action)) throw invalid("no such action");
  const [work, isCurrent] = await Promise.all([session(env, run).work(), issueOf(env, run).belongsTo(run.id)]);
  if (!work) throw refuse("this run has handed its issue back");
  if (!isCurrent) throw refuse("a newer run works on this issue");
  const token = await logInAsAuthor(env, run);
  const reply = await ACTIONS[input.action]({ env, run, work, repository: `/repos/${run.repository}`, token, input });
  console.log({ event: "work", action: input.action, repository: run.repository, issue: run.issue, run: run.id });
  return Response.json(reply);
}

// Edits the run's comment, which does not send notifications. Input: text.
async function showProgress({ env, run, work, repository, token, input }: Context): Promise<object> {
  const body = text(input.text);
  if (work.comment) {
    const response = await github(token, "PATCH", `${repository}/issues/comments/${work.comment}`, { body });
    if (response.ok) return {};
    // Somebody deleted it.
    if (response.status !== 404) throw await failure("could not edit the comment", response);
  }
  const { id } = await send<{ id: number }>("could not comment", token, "POST", `${repository}/issues/${run.issue}/comments`, { body });
  await session(env, run).recordWork({ comment: id });
  return {};
}

// Opens the pull request as a draft, or changes its text. Input: title and text.
async function writePull(context: Context): Promise<object> {
  const { env, run, repository, token, input } = context;
  const title = text(input.title).replace(/\s+/g, " ").slice(0, MAX_TITLE);
  const body = `${text(input.text)}\n\nCloses #${run.issue}`;
  const found = await findPull(context);
  if (found) {
    await send("could not change the pull request", token, "PATCH", `${repository}/pulls/${found.number}`, { title, body });
    return { pull: found.number };
  }
  const { default_branch: base } = await send<{ default_branch: string }>("could not read the repository", token, "GET", repository);
  // An app cannot open a pull request from a private fork, but krelbot can.
  const pull = await send<PullRequest>("could not open the pull request", await logInAsKrelbot(env), "POST", `${repository}/pulls`, {
    title,
    body,
    head: `${env.REVIEWER}:${branchOf(run.issue!)}`,
    base,
    draft: true,
  });
  return { pull: pull.number };
}

// Answers a comment on a line, in its thread. Input: comment, the number of the first
// one in the thread, and text.
async function replyToComment(context: Context): Promise<object> {
  const { repository, token, input } = context;
  const body = text(input.text);
  if (!Number.isSafeInteger(input.comment) || (input.comment as number) < 1) throw invalid("no comment to reply to");
  const { number } = await requirePull(context);
  // GitHub refuses this for a comment on another pull request.
  await send("could not reply", token, "POST", `${repository}/pulls/${number}/comments/${input.comment}/replies`, { body });
  return {};
}

async function requestReview(context: Context): Promise<object> {
  const { env, run, repository, token } = context;
  const { number } = await requirePull(context);
  const path = `${repository}/issues/${number}/assignees`;
  const assignees = [env.REVIEWER];
  // Assigning does nothing while krelbot is still assigned from before.
  await send("could not unassign krelbot", token, "DELETE", path, { assignees });
  if (!(await session(env, run).countReview(limit(env, "ISSUE_REVIEWS")))) throw refuse("this run has used all of its reviews");
  const response = await github(token, "POST", path, { assignees });
  if (!response.ok) {
    await session(env, run).uncountReview();
    throw await failure("could not assign krelbot", response);
  }
  return { pull: number };
}

// Ends the work: posts a comment, and assigns the issue to the owner. Input: text, and
// whether the pull request is ready for the owner. If a part fails, the job can ask
// again, and only what is missing is done.
async function handBack(context: Context): Promise<object> {
  const { env, run, repository, token, input } = context;
  const body = text(input.text);
  if (input.ready !== undefined && typeof input.ready !== "boolean") throw invalid("ready is not true or false");
  if (input.ready) await markReady(env, await requirePull(context));

  // Noted before it is sent. Without a reply from GitHub, it may have been posted, and it
  // is not sent twice.
  if (await session(env, run).claimEnd()) {
    const response = await github(token, "POST", `${repository}/issues/${run.issue}/comments`, { body });
    if (!response.ok) {
      if (response.status < 500) await session(env, run).recordWork({ end: undefined });
      throw await failure("could not comment", response);
    }
  }
  const path = `${repository}/issues/${run.issue}/assignees`;
  const [owner] = run.repository.split("/");
  // In this order, so that the issue always belongs to somebody.
  await send("could not assign the owner", token, "POST", path, { assignees: [owner] });
  await send("could not unassign krelbot", token, "DELETE", path, { assignees: [env.REVIEWER] });
  await session(env, run).recordWork({ end: "done" });
  return {};
}

async function markReady(env: Env, pull: PullRequest): Promise<void> {
  if (!pull.draft) return;
  const query = "mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{isDraft}}}";
  const response = await github(await logInAsKrelbot(env), "POST", "/graphql", { query, variables: { id: pull.node_id } });
  // GitHub reports refusals with status 200.
  const reply = await response.json<any>().catch(() => undefined);
  if (reply?.data?.markPullRequestReadyForReview?.pullRequest?.isDraft !== false) {
    throw new HttpError(502, "api_error", `could not mark the pull request as ready: HTTP ${response.status} ${reply?.errors?.[0]?.message ?? ""}`);
  }
}

// The open pull request from the issue's branch in krelbot's fork. GitHub allows one.
async function findPull({ env, run, repository, token }: Context): Promise<PullRequest | undefined> {
  const branch = branchOf(run.issue!);
  const head = encodeURIComponent(`${env.REVIEWER}:${branch}`);
  const pulls = await send<PullRequest[]>("could not look for the pull request", token, "GET", `${repository}/pulls?state=open&head=${head}`);
  return pulls.find(({ user, head }) => user?.login === env.REVIEWER && head.ref === branch && head.repo?.owner?.login === env.REVIEWER);
}

async function requirePull(context: Context): Promise<PullRequest> {
  const pull = await findPull(context);
  if (!pull) throw refuse("there is no open pull request for this issue");
  return pull;
}

const session = (env: Env, run: Run) => env.SESSIONS.getByName(run.id);

const invalid = (message: string) => new HttpError(400, "invalid_request_error", message);

function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw invalid("a text is missing");
  return shorten(value.trim(), MAX_BODY);
}

async function send<T>(problem: string, ...request: Parameters<typeof github>): Promise<T> {
  const response = await github(...request);
  if (!response.ok) throw await failure(problem, response);
  return response.json();
}

// Says what GitHub did not like, so that the job can tell the owner.
async function failure(problem: string, response: Response): Promise<HttpError> {
  const reply = await response.json<any>().catch(() => undefined);
  const details = [reply?.message, ...(Array.isArray(reply?.errors) ? reply.errors.map((error: any) => error?.message) : [])];
  return new HttpError(502, "api_error", `${problem}: HTTP ${response.status} ${details.filter((detail) => typeof detail === "string").join(". ")}`);
}
