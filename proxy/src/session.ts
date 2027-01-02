import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";
import type { Run } from "./run.ts";

export interface SessionDetails {
  // Digest of the session token.
  token: string;
  // The commit under review, and the branch it would merge into.
  commit: string;
  base: string;
  expiresAt: number;
  run: Run;
}

interface State extends SessionDetails {
  requests: number;
  reviewed: boolean;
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
    if (state.requests >= this.env.MAX_REQUESTS) return "exhausted";
    await this.save({ ...state, requests: state.requests + 1 });
    return "ok";
  }

  // Reserves the session's one review. Works after the token expires, so that a
  // review that ran out of time can still be reported.
  async claimReview(): Promise<{ commit: string; base: string; requests: number } | "missing" | "taken"> {
    const state = await this.state();
    if (!state) return "missing";
    if (state.reviewed) return "taken";
    await this.save({ ...state, reviewed: true });
    return { commit: state.commit, base: state.base, requests: state.requests };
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

  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  private state = () => this.ctx.storage.get<State>("state");
  private save = (state: State) => this.ctx.storage.put("state", state);
}
