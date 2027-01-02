import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";
import type { PullRequest } from "./github.ts";
import { hex, sha256 } from "./http.ts";
import { limit } from "./limits.ts";
import type { Run } from "./run.ts";

export interface SessionDetails {
  // Digest of the session token.
  token: string;
  // The commit under review, and the branch it would merge into.
  commit: string;
  base: string;
  expiresAt: number;
  maxRequests: number;
  run: Run;
}

interface State extends SessionDetails {
  requests: number;
  reviewed: boolean;
  // The check that says whether this review passed, if it was there from the start.
  check?: number;
}

// Makes a session token. Returns what the proxy keeps, and what the job gets.
export async function newSession(env: Env, run: Run, pull: PullRequest) {
  const secret = hex(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = Date.now() + limit(env, "SESSION_MINUTES") * 60_000;
  const maxRequests = limit(env, "MAX_REQUESTS");
  const details: SessionDetails = { token: await sha256(secret), commit: pull.head.sha, base: pull.base.ref, expiresAt, maxRequests, run };
  const reply = { token: `${run.id}-${secret}`, commit: pull.head.sha, base: pull.base.sha, expires_at: new Date(expiresAt).toISOString() };
  return { details, reply };
}

// One review: what it covers, how many model calls it has made, and whether its
// result has been posted. There is one of these for each attempt of a workflow run.
export class Session extends DurableObject<Env> {
  // Returns false if this run already has a session.
  async start(details: SessionDetails): Promise<boolean> {
    if (await this.state()) return false;
    await this.save({ ...details, requests: 0, reviewed: false });
    // A job lasts at most six hours, so nothing can need this after a day.
    await this.ctx.storage.setAlarm(Date.now() + 24 * 60 * 60 * 1000);
    return true;
  }

  // Counts one model call, if it is allowed.
  async spend(token: string): Promise<"ok" | "invalid" | "expired" | "exhausted"> {
    const state = await this.state();
    if (!state || state.token !== token) return "invalid";
    if (state.expiresAt <= Date.now()) return "expired";
    if (state.requests >= state.maxRequests) return "exhausted";
    await this.save({ ...state, requests: state.requests + 1 });
    return "ok";
  }

  // Reserves the session's one review. Works after the token expires, so that a
  // review that ran out of time can still be reported.
  async claimReview(): Promise<Pick<State, "commit" | "base" | "requests" | "check"> | "missing" | "taken"> {
    const state = await this.state();
    if (!state) return "missing";
    if (state.reviewed) return "taken";
    await this.save({ ...state, reviewed: true });
    return { commit: state.commit, base: state.base, requests: state.requests, check: state.check };
  }

  // Returns the run that this secret stands for.
  async recall(secret: string): Promise<Run | undefined> {
    const run = (await this.state())?.run;
    return run?.secret === secret ? run : undefined;
  }

  async releaseReview(): Promise<void> {
    const state = await this.state();
    if (state) await this.save({ ...state, reviewed: false });
  }

  async setCheck(check: number): Promise<void> {
    const state = await this.state();
    if (state) await this.save({ ...state, check });
  }

  // For a review that could not start, so that the job can try again.
  async forget(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  private state = () => this.ctx.storage.get<State>("state");
  private save = (state: State) => this.ctx.storage.put("state", state);
}
