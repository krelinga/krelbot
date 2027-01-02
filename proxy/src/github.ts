import { HttpError } from "./http.ts";

export async function github(token: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<Response> {
  return fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "user-agent": "krelbot",
      "x-github-api-version": "2022-11-28",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
}

export interface PullRequest {
  number: number;
  node_id: string;
  html_url: string;
  draft: boolean;
  state: string;
  user: { login: string } | null;
  head: { ref: string; sha: string; repo: { id: number; owner: { login: string } } | null };
  base: { ref: string; sha: string; repo: { id: number; default_branch: string } };
  assignees: { login: string }[];
}

export async function getPullRequest(token: string, repository: string, pull: number): Promise<PullRequest> {
  const response = await github(token, "GET", `/repos/${repository}/pulls/${pull}`);
  if (!response.ok) throw new HttpError(502, "api_error", `could not read the pull request: HTTP ${response.status}`);
  return response.json();
}
