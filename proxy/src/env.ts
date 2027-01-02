import type { Issue } from "./issue.ts";
import type { AuthorLogin } from "./login.ts";
import type { Session } from "./session.ts";

export interface Env {
  SESSIONS: DurableObjectNamespace<Session>;
  ISSUES: DurableObjectNamespace<Issue>;
  AUTHOR_LOGIN: DurableObjectNamespace<AuthorLogin>;
  // Secrets
  CLAUDE_OAUTH_TOKEN: string;
  REVIEWS_KEY: string;
  PUSH_KEY: string;
  AUTHOR_KEY: string;
  AUTHOR_REFRESH_TOKEN: string;
  // Settings, in wrangler.jsonc
  GITHUB_CLIENT_ID: string;
  PUSH_CLIENT_ID: string;
  AUTHOR_CLIENT_ID: string;
  OWNER_ID: string;
  REVIEWER: string;
  WORKFLOWS: string[];
  ISSUE_WORKFLOWS: string[];
  // Limits, which the dashboard may set. Use limit() to read them.
  MAX_REQUESTS?: unknown;
  SESSION_MINUTES?: unknown;
  ISSUE_REQUESTS?: unknown;
  ISSUE_MINUTES?: unknown;
  ISSUE_TOKENS?: unknown;
  ISSUE_REVIEWS?: unknown;
}
