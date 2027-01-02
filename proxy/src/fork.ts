// Krelbot's forks, where agents work. See "Why a fork" in docs/milestone-6.md.

import { logInToPush } from "./app.ts";
import type { Env } from "./env.ts";
import { github } from "./github.ts";
import { HttpError } from "./http.ts";
import type { Run } from "./proof.ts";

export interface Fork {
  id: number;
  name: string;
}

interface Repository {
  id: number;
  full_name: string;
  fork: boolean;
  default_branch: string;
  owner: { login: string };
  parent?: { id: number };
}

// What keeps a run from working in a fork. The owner has to solve it.
export interface Problem {
  problem: string;
  link?: string;
}

export const branchOf = (issue: number) => `krelbot/issue-${issue}`;

// Finds the run's fork, or creates it, and turns Actions off in it. Returns undefined
// if GitHub is not done creating it. The job then asks again.
export async function prepareFork(env: Env, run: Run): Promise<Fork | Problem | undefined> {
  const token = await logInToPush(env, { administration: "write", contents: "read" });
  const expected = `${env.REVIEWER}/${run.repository.split("/")[1]}`;
  let found = await readRepository(token, expected);
  if (!found) {
    if (run.private) {
      return {
        problem: `${env.REVIEWER} has no fork of this repository, and GitHub does not let an app create one of a private repository. Create it, signed in as ${env.REVIEWER}, with the name ${expected}.`,
        link: `https://github.com/${run.repository}/fork`,
      };
    }
    // GitHub answers with the fork that exists, if it has another name.
    const created = await createFork(env, run);
    found = await readRepository(token, created);
    if (!found) return undefined;
  }
  if (!found.fork || found.parent?.id !== run.repositoryId || found.owner.login !== env.REVIEWER) {
    return { problem: `${found.full_name} is not ${env.REVIEWER}'s fork of this repository. Rename or delete it.` };
  }
  const fork = { id: found.id, name: found.full_name };
  await keepActionsOff(token, fork);
  // The branch appears once GitHub has copied everything.
  return (await readBranch(token, fork, found.default_branch)) ? fork : undefined;
}

async function createFork(env: Env, run: Run): Promise<string> {
  // GitHub refuses to copy a repository that has workflows without these three.
  const token = await logInToPush(env, { administration: "write", contents: "write", workflows: "write" });
  const response = await github(token, "POST", `/repos/${run.repository}/forks`, { default_branch_only: true });
  const reply = await response.json<{ full_name?: string; message?: string }>().catch(() => undefined);
  if (!response.ok || !reply?.full_name) {
    throw new HttpError(502, "api_error", `could not create a fork: HTTP ${response.status} ${reply?.message ?? ""}`);
  }
  console.log({ event: "fork created", repository: run.repository, fork: reply.full_name });
  return reply.full_name;
}

async function readRepository(token: string, name: string): Promise<Repository | undefined> {
  const response = await github(token, "GET", `/repos/${name}`);
  if (response.ok) return response.json();
  // 301 is for a repository that has another name now.
  if (response.status === 404 || response.status === 301) return undefined;
  throw new HttpError(502, "api_error", `could not read ${name}: HTTP ${response.status}`);
}

// In a fork that has Actions, an agent's workflow could run as soon as it is pushed.
export async function keepActionsOff(token: string, { name }: Fork): Promise<void> {
  const path = `/repos/${name}/actions/permissions`;
  const response = await github(token, "GET", path);
  if (!response.ok) throw new HttpError(502, "api_error", `could not see whether Actions is off in ${name}: HTTP ${response.status}`);
  if ((await response.json<{ enabled: boolean }>()).enabled === false) return;
  const change = await github(token, "PUT", path, { enabled: false });
  if (!change.ok) throw new HttpError(502, "api_error", `could not turn Actions off in ${name}: HTTP ${change.status}`);
  console.log({ event: "turned Actions off", fork: name });
}

// Returns the commit that a branch is at, or undefined if there is no such branch.
export async function readBranch(token: string, { name }: Fork, branch: string): Promise<string | undefined> {
  const response = await github(token, "GET", `/repos/${name}/git/ref/heads/${branch}`);
  if (response.ok) return (await response.json<{ object: { sha: string } }>()).object.sha;
  // 409 is for a repository that is still empty.
  if (response.status === 404 || response.status === 409) return undefined;
  throw new HttpError(502, "api_error", `could not read the branch ${branch}: HTTP ${response.status}`);
}
