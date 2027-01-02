import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";
import type { Fork } from "./fork.ts";
import type { PullRequest } from "./github.ts";
import { hex, sha256 } from "./http.ts";
import { limit } from "./limits.ts";
import type { Run } from "./proof.ts";

interface TokenDetails {
  // Digest of the session token.
  token: string;
  expiresAt: number;
  maxRequests: number;
}

export interface ReviewDetails extends TokenDetails {
  // The commit under review, and the branch it would merge into.
  commit: string;
  base: string;
  run: Run;
}

interface State extends Partial<ReviewDetails> {
  run: Run;
  // Model calls with the current token.
  requests: number;
  // For work on an issue: how many tokens it has had, and where it pushes.
  tokens?: number;
  fork?: Fork;
  work?: Work;
  reviewed?: boolean;
  // The check that says whether this review passed.
  check?: number;
}

// What a run has done on GitHub for its issue.
export interface Work {
  // The progress comment.
  comment?: number;
  reviews: number;
  // Whether the closing comment was sent, and whether the issue has been handed back.
  end?: "commented" | "done";
}

// Makes a session token. Returns what the proxy keeps, and what the job gets.
export async function newToken(run: Run, minutes: number, maxRequests: number) {
  const secret = hex(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = Date.now() + minutes * 60_000;
  const details: TokenDetails = { token: await sha256(secret), expiresAt, maxRequests };
  return { details, token: `${run.id}-${secret}`, expires_at: new Date(expiresAt).toISOString() };
}

export async function newSession(env: Env, run: Run, pull: PullRequest) {
  const { details, ...reply } = await newToken(run, limit(env, "SESSION_MINUTES"), limit(env, "MAX_REQUESTS"));
  return {
    details: { ...details, commit: pull.head.sha, base: pull.base.ref, run },
    reply: { ...reply, commit: pull.head.sha, base: pull.base.sha },
  };
}

// One review: what it covers, how many model calls it has made, and whether its result
// has been posted. Or one run for an issue. There is one of these for each attempt of a
// workflow run.
export class Session extends DurableObject<Env> {
  // Returns false if this run already has a session.
  async start(details: ReviewDetails): Promise<boolean> {
    return this.create({ ...details, requests: 0, reviewed: false });
  }

  // The same for work on an issue, which gets its tokens later.
  async startWork(run: Run): Promise<boolean> {
    return this.create({ run, requests: 0, tokens: 0, work: { reviews: 0 } });
  }

  // Replaces the token. Returns false if the run has had as many as it may.
  async renew(details: TokenDetails, fork: Fork, most: number): Promise<boolean> {
    const state = await this.state();
    if (state?.tokens === undefined || state.tokens >= most || state.work?.end === "done") return false;
    await this.save({ ...state, ...details, fork, requests: 0, tokens: state.tokens + 1 });
    return true;
  }

  async fork(): Promise<Fork | undefined> {
    return (await this.state())?.fork;
  }

  // Returns undefined for a review, and once the issue has been handed back.
  async work(): Promise<Work | undefined> {
    const work = (await this.state())?.work;
    return work?.end === "done" ? undefined : work;
  }

  // Ending the work also ends the session token, and pushing.
  async recordWork(changes: Partial<Work>): Promise<void> {
    const state = await this.state();
    if (!state?.work) return;
    const work = { ...state.work, ...changes };
    await this.save({ ...state, work, ...(work.end === "done" && { token: undefined, fork: undefined }) });
  }

  // Reserves the closing comment. Returns false if it was sent before.
  async claimEnd(): Promise<boolean> {
    const state = await this.state();
    if (!state?.work || state.work.end) return false;
    await this.save({ ...state, work: { ...state.work, end: "commented" } });
    return true;
  }

  // Counts one review of the run's pull request, if it is allowed.
  async countReview(most: number): Promise<boolean> {
    const state = await this.state();
    if (!state?.work || state.work.reviews >= most) return false;
    await this.save({ ...state, work: { ...state.work, reviews: state.work.reviews + 1 } });
    return true;
  }

  async uncountReview(): Promise<void> {
    const state = await this.state();
    if (state?.work) await this.save({ ...state, work: { ...state.work, reviews: state.work.reviews - 1 } });
  }

  // Counts one model call, if it is allowed.
  async spend(token: string): Promise<"ok" | "invalid" | "expired" | "exhausted"> {
    const state = await this.state();
    if (!state?.token || state.token !== token || !state.expiresAt || !state.maxRequests) return "invalid";
    if (state.expiresAt <= Date.now()) return "expired";
    if (state.requests >= state.maxRequests) return "exhausted";
    await this.save({ ...state, requests: state.requests + 1 });
    return "ok";
  }

  // Reserves the session's one review. Works after the token expires, so that a
  // review that ran out of time can still be reported.
  async claimReview(): Promise<{ commit: string; base: string; requests: number; check?: number } | "missing" | "taken"> {
    const state = await this.state();
    if (!state?.commit || !state.base) return "missing";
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

  // For a run that could not start, so that the job can try again.
  async forget(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  private async create(state: State): Promise<boolean> {
    if (await this.state()) return false;
    await this.save(state);
    // A job lasts at most six hours, so nothing can need this after a day.
    await this.ctx.storage.setAlarm(Date.now() + 24 * 60 * 60 * 1000);
    return true;
  }

  private state = () => this.ctx.storage.get<State>("state");
  private save = (state: State) => this.ctx.storage.put("state", state);
}
