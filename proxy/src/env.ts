import type { GitHubLogin } from "./github.ts";
import type { Session } from "./session.ts";

export interface Env {
  SESSIONS: DurableObjectNamespace<Session>;
  GITHUB_LOGIN: DurableObjectNamespace<GitHubLogin>;
  // Secrets
  CLAUDE_OAUTH_TOKEN: string;
  GITHUB_REFRESH_TOKEN: string;
  REVIEWS_KEY: string;
  // Settings, in wrangler.jsonc
  GITHUB_CLIENT_ID: string;
  OWNER_ID: string;
  REVIEWER: string;
  WORKFLOWS: string[];
  // Limits, which the dashboard may set. Use limit() to read them.
  MAX_REQUESTS?: unknown;
  SESSION_MINUTES?: unknown;
}
