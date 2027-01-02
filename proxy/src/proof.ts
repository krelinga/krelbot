// Proves which workflow run is calling. GitHub's own identity tokens cannot do that,
// because a pull request from a fork gets none. See "Recognizing a run" in docs/design.md.
//
// The job makes up a secret, and uploads an artifact that is named after its hash.
// GitHub records which run uploaded it. Each request then has:
//
//   Authorization: Bearer REPOSITORY_ID-RUN_ID-RUN_ATTEMPT.SECRET
//   X-GitHub-Token: the job's GITHUB_TOKEN
//
// Everything here is read with the job's own token, so strangers use up their own
// limits with GitHub, not krelbot's.

import type { Env } from "./env.ts";
import { github, type PullRequest } from "./github.ts";
import { bearer, HttpError, refuse, sha256 } from "./http.ts";
import { isObject } from "./review.ts";

export interface Run {
  // Unique to one attempt of one run.
  id: string;
  repository: string;
  repositoryId: number;
  private: boolean;
  // A review has only a pull request. Work on an issue has one if the owner's review of
  // it started the run.
  pull?: number;
  issue?: number;
  // What the run was started for.
  head: { commit: string; repositoryId?: number };
  // Digest of its secret.
  secret: string;
}

export interface Claim {
  id: string;
  repositoryId: number;
  runId: string;
  attempt: number;
  // Digest of the run's secret.
  secret: string;
  token: string;
}

interface RunRecord {
  status: string;
  event: string;
  run_attempt: number;
  actor: { id: number } | null;
  triggering_actor: { id: number } | null;
  head_sha: string;
  head_repository: { id: number } | null;
  referenced_workflows?: { path: string; ref?: string }[];
}

export const artifactName = (digest: string) => `krelbot-${digest}`;

export async function readClaim(request: Request): Promise<Claim> {
  // The ID names the run's session, so there must be only one way to write it.
  const match = /^(([1-9]\d*)-([1-9]\d*)-([1-9]\d*))\.([0-9a-f]{64})$/.exec(bearer(request) ?? "");
  if (!match) throw new HttpError(401, "authentication_error", "the request does not say which run it is from");
  const [, id, repositoryId, runId, attempt, secret] = match;
  const token = request.headers.get("x-github-token");
  if (!token || !/^[\w.-]+$/.test(token)) throw new HttpError(401, "authentication_error", "the job's GITHUB_TOKEN is missing");
  return { id, repositoryId: Number(repositoryId), runId, attempt: Number(attempt), secret: await sha256(secret), token };
}

const isNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

// Checks a run that the proxy does not know yet. The job says which pull request or issue
// it is for, because GitHub's record of the run may not. The caller has to compare a pull
// request with the head this returns.
export async function proveRun(claim: Claim, body: unknown, env: Env): Promise<Run> {
  const { pull, issue } = isObject(body) ? body : {};
  if (isNumber(pull) === isNumber(issue)) throw new HttpError(400, "invalid_request_error", "the request does not name one pull request or issue");

  const { total_count: count, repositories } = await read<{
    total_count: number;
    repositories: { id: number; full_name: string; private: boolean; owner: { id: number } }[];
  }>(claim, "/installation/repositories");
  const repository = repositories[0];
  if (count !== 1 || repository?.id !== claim.repositoryId) throw refuse("the GITHUB_TOKEN does not belong to this repository");
  if (String(repository.owner.id) !== env.OWNER_ID) throw refuse("this repository's owner does not use krelbot");

  const path = `/repos/${repository.full_name}/actions/runs/${claim.runId}`;
  const [actor, run, jobs, artifacts] = await Promise.all([
    read<{ data?: { viewer?: { login: string } } }>(claim, "/graphql", { query: "{viewer{login}}" }),
    read<RunRecord>(claim, path),
    read<{ total_count: number; jobs: { runner_id: number | null; runner_group_name: string | null }[] }>(
      claim,
      `${path}/attempts/${claim.attempt}/jobs?per_page=100`,
    ),
    read<{ artifacts: { name: string; expired: boolean }[] }>(claim, `${path}/artifacts?name=${artifactName(claim.secret)}`),
  ]);
  if (actor.data?.viewer?.login !== "github-actions[bot]") throw refuse("not a workflow's GITHUB_TOKEN");
  if (!artifacts.artifacts.some(({ name, expired }) => name === artifactName(claim.secret) && !expired)) {
    throw refuse("this run did not upload the artifact that proves its secret");
  }
  requireRunning(run, claim);
  const isReview = run.event === "pull_request";
  if (!(isNumber(pull) ? isReview || run.event === "pull_request_review" : run.event === "issues")) {
    throw refuse(`a run for the event ${run.event} cannot do this`);
  }
  const approved = isReview ? env.WORKFLOWS : env.ISSUE_WORKFLOWS;
  if (!(run.referenced_workflows ?? []).some((workflow) => approved.includes(fullName(workflow)))) {
    throw refuse("not an approved workflow");
  }
  // Nothing says which job is calling, so this goes for all that have a runner.
  const started = jobs.jobs.filter(({ runner_id }) => runner_id);
  if (!started.length || jobs.total_count > jobs.jobs.length || started.some(({ runner_group_name }) => runner_group_name !== "GitHub Actions")) {
    throw refuse("self-hosted runners are not supported");
  }
  const task = isReview ? { pull: pull as number } : await findWork(claim, run, `/repos/${repository.full_name}`, { pull, issue }, env);
  return {
    id: claim.id,
    repository: repository.full_name,
    repositoryId: repository.id,
    private: repository.private,
    ...task,
    head: { commit: run.head_sha, repositoryId: run.head_repository?.id },
    secret: claim.secret,
  };
}

// Only the owner can start work on an issue, by assigning it or by reviewing its pull
// request. When somebody else runs a job again, GitHub may still name the owner.
async function findWork(claim: Claim, run: RunRecord, repository: string, asked: { pull?: unknown; issue?: unknown }, env: Env): Promise<{ issue: number; pull?: number }> {
  if (run.run_attempt !== 1) throw refuse(`running a job again does not start work. Assign the issue to ${env.REVIEWER} again`);
  if ([run.actor, run.triggering_actor].some((actor) => String(actor?.id) !== env.OWNER_ID)) throw refuse("only the owner can start work on an issue");

  if (isNumber(asked.issue)) {
    const issue = await read<{ state: string; assignees: { login: string }[]; pull_request?: unknown }>(claim, `${repository}/issues/${asked.issue}`);
    if (issue.pull_request) throw refuse("this is a pull request, not an issue");
    if (issue.state !== "open") throw refuse("the issue is not open");
    if (!issue.assignees.some(({ login }) => login === env.REVIEWER)) throw refuse(`${env.REVIEWER} is not assigned`);
    return { issue: asked.issue };
  }
  const pull = await read<PullRequest>(claim, `${repository}/pulls/${asked.pull}`);
  const [, issue] = /^krelbot\/issue-([1-9]\d*)$/.exec(pull.head.ref) ?? [];
  if (pull.state !== "open") throw refuse("the pull request is not open");
  if (pull.user?.login !== env.REVIEWER || pull.head.repo?.owner?.login !== env.REVIEWER || !isNumber(Number(issue))) {
    throw refuse(`this pull request is not ${env.REVIEWER}'s work on an issue`);
  }
  if (pull.head.sha !== run.head_sha) throw refuse("this run is for another pull request, or for an earlier commit of this one");
  return { issue: Number(issue), pull: asked.pull as number };
}

// Returns the run if it has a session already.
export const findRun = async (claim: Claim, env: Env): Promise<Run | undefined> => env.SESSIONS.getByName(claim.id).recall(claim.secret);

// Recognizes a run that has proved itself before, until it ends.
export async function recallRun(claim: Claim, env: Env): Promise<Run> {
  const run = await findRun(claim, env);
  if (!run) throw new HttpError(401, "authentication_error", "this run has no session, or this is not its secret");
  requireRunning(await read<RunRecord>(claim, `/repos/${run.repository}/actions/runs/${claim.runId}`), claim);
  return run;
}

function requireRunning(run: RunRecord, claim: Claim): void {
  if (run.status !== "in_progress" || run.run_attempt !== claim.attempt) throw refuse("this run is not in progress");
}

// OWNER/REPOSITORY/PATH@refs/tags/TAG. GitHub's record has only the short name of the
// tag in the path, which a branch could share.
const fullName = ({ path, ref }: { path: string; ref?: string }) => `${path.split("@")[0]}@${ref}`;

async function read<T>(claim: Claim, path: string, body?: unknown): Promise<T> {
  const response = await github(claim.token, body ? "POST" : "GET", path, body);
  if (response.ok) return response.json();
  const what = `GitHub answered ${path.split("?")[0]} with HTTP ${response.status}`;
  if (response.status === 401) throw new HttpError(401, "authentication_error", "invalid or expired GITHUB_TOKEN");
  if (response.status < 500) throw refuse(what);
  throw new HttpError(502, "api_error", what);
}
