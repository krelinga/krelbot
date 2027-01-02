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
import { github } from "./github.ts";
import { bearer, HttpError, refuse, sha256 } from "./http.ts";

export interface Run {
  // Unique to one attempt of one run.
  id: string;
  repository: string;
  repositoryId: number;
  pull: number;
  // What the run was started for.
  head: { commit: string; repositoryId?: number };
  // Digest of its secret.
  secret: string;
}

interface Claim {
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

// Checks a run that the proxy does not know yet. The job says which pull request it is
// for, because GitHub's record of a run from a fork does not. The caller has to compare
// that pull request with the head this returns.
export async function proveRun(claim: Claim, pull: unknown, env: Env): Promise<Run> {
  if (!Number.isSafeInteger(pull) || (pull as number) < 1) throw new HttpError(400, "invalid_request_error", "the request does not name a pull request");

  const { total_count: count, repositories } = await read<{
    total_count: number;
    repositories: { id: number; full_name: string; owner: { id: number } }[];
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
  if (run.event !== "pull_request") throw refuse("not a pull request event");
  if (!(run.referenced_workflows ?? []).some((workflow) => env.WORKFLOWS.includes(fullName(workflow)))) {
    throw refuse("not an approved workflow");
  }
  // Nothing says which job is calling, so this goes for all that have a runner.
  const started = jobs.jobs.filter(({ runner_id }) => runner_id);
  if (!started.length || jobs.total_count > jobs.jobs.length || started.some(({ runner_group_name }) => runner_group_name !== "GitHub Actions")) {
    throw refuse("self-hosted runners are not supported");
  }
  return {
    id: claim.id,
    repository: repository.full_name,
    repositoryId: repository.id,
    pull: pull as number,
    head: { commit: run.head_sha, repositoryId: run.head_repository?.id },
    secret: claim.secret,
  };
}

// Recognizes a run that has proved itself before, until it ends.
export async function recallRun(claim: Claim, env: Env): Promise<Run> {
  const run = await env.SESSIONS.getByName(claim.id).recall(claim.secret);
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
