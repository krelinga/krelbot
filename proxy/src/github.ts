import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";
import { HttpError, sha256 } from "./http.ts";

const DAY = 24 * 60 * 60 * 1000;
const EXPIRY_MARGIN = 10 * 60 * 1000;

interface Login {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  // Digest of the GITHUB_REFRESH_TOKEN secret that this login started from.
  origin: string;
}

// Keeps krelbot logged in through the GitHub App. There is only one of these,
// because each refresh replaces both tokens and disables the old ones.
//
// The GITHUB_REFRESH_TOKEN secret only starts the login. GitHub accepts it once,
// and the tokens that follow live here. A new secret starts a new login.
export class GitHubLogin extends DurableObject<Env> {
  private refreshing?: Promise<string | null>;

  // Returns null if krelbot has to be authorized again, or GitHub is unavailable.
  async accessToken(): Promise<string | null> {
    const login = await this.current();
    if (login && login.expiresAt > Date.now() + EXPIRY_MARGIN) return login.accessToken;
    return (await this.refresh()) ?? (login && login.expiresAt > Date.now() ? login.accessToken : null);
  }

  // GitHub drops a refresh token that goes unused for six months.
  override async alarm(): Promise<void> {
    if (!(await this.refresh())) await this.ctx.storage.setAlarm(Date.now() + DAY);
  }

  private async current(): Promise<Login | undefined> {
    const login = await this.ctx.storage.get<Login>("login");
    return login?.origin === (await sha256(this.env.GITHUB_REFRESH_TOKEN)) ? login : undefined;
  }

  private refresh(): Promise<string | null> {
    this.refreshing ??= this.requestTokens()
      .catch((error) => {
        console.error({ event: "github login failed", reason: String(error) });
        return null;
      })
      .finally(() => (this.refreshing = undefined));
    return this.refreshing;
  }

  private async requestTokens(): Promise<string> {
    const refreshToken = (await this.current())?.refreshToken ?? this.env.GITHUB_REFRESH_TOKEN;
    const response = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "user-agent": "krelbot" },
      body: new URLSearchParams({
        client_id: this.env.GITHUB_CLIENT_ID,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const reply = await response.json<Record<string, unknown>>();
    const { access_token: accessToken, refresh_token: nextRefreshToken, expires_in: lifetime } = reply;
    if (typeof accessToken !== "string" || typeof nextRefreshToken !== "string" || typeof lifetime !== "number") {
      // GitHub reports refusals with status 200.
      throw new Error(String(reply.error ?? "unexpected reply"));
    }
    const login: Login = {
      accessToken,
      refreshToken: nextRefreshToken,
      expiresAt: Date.now() + lifetime * 1000,
      origin: await sha256(this.env.GITHUB_REFRESH_TOKEN),
    };
    await this.ctx.storage.put("login", login);
    await this.ctx.storage.setAlarm(Date.now() + 30 * DAY);
    return accessToken;
  }
}

// Returns a token that acts as krelbot.
export async function logIn(env: Env): Promise<string> {
  const token = await env.GITHUB_LOGIN.getByName("krelbot").accessToken();
  if (!token) throw new HttpError(502, "api_error", "could not log in to GitHub; krelbot may need to authorize the app again");
  return token;
}

export async function github(token: string, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<Response> {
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
  state: string;
  user: { login: string } | null;
  head: { sha: string; repo: { id: number; owner: { login: string } } | null };
  base: { ref: string; sha: string; repo: { id: number; default_branch: string } };
  requested_reviewers: { login: string }[];
  assignees: { login: string }[];
}

export async function getPullRequest(token: string, repository: string, pull: number): Promise<PullRequest> {
  const response = await github(token, "GET", `/repos/${repository}/pulls/${pull}`);
  if (!response.ok) throw new HttpError(502, "api_error", `could not read the pull request: HTTP ${response.status}`);
  return response.json();
}
