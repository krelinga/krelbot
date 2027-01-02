import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";

interface State {
  // The run that works on the issue now. Starting another one takes over from it.
  run: string;
  // The commits that the issue's branch may be at: the last one that is known to have
  // arrived, and the one after it. GitHub's reply to a push does not settle whether it
  // arrived, and the connection can break before the reply does.
  last?: string;
  next?: string;
  // The run that found the branch somewhere else.
  surprised?: string;
}

// What the proxy remembers about an issue between its runs. There is one of these for
// each issue, and it stays. See "Which commits the proxy knows" in docs/milestone-6.md.
export class Issue extends DurableObject<Env> {
  async takeOver(run: string): Promise<void> {
    await this.save({ ...(await this.state()), run });
  }

  async belongsTo(run: string): Promise<boolean> {
    return (await this.state())?.run === run;
  }

  // Whether a run may go on from this commit, or from no branch. The owner accepts a
  // commit that the proxy does not know by assigning the issue again.
  async accept(run: string, commit: string | undefined, assigned: boolean): Promise<"ok" | "replaced" | "moved"> {
    const state = await this.state();
    if (state?.run !== run) return "replaced";
    if (commit && commit !== state.last && commit !== state.next) {
      if (!assigned || !state.surprised || state.surprised === run) {
        await this.save({ ...state, surprised: state.surprised ?? run });
        return "moved";
      }
      await this.save({ run, last: commit });
      return "ok";
    }
    // Keeps both commits, because GitHub may not show a new one right away.
    await this.save({ ...state, surprised: undefined });
    return "ok";
  }

  // Whether a run may push. Remembers the new commit if so.
  async push(run: string, commit: string | undefined, from: string | undefined, to: string): Promise<"ok" | "replaced" | "moved" | "outdated"> {
    const allowed = await this.accept(run, commit, false);
    if (allowed !== "ok") return allowed;
    if (from !== commit) return "outdated";
    await this.save({ run, last: commit, next: to });
    return "ok";
  }

  private state = () => this.ctx.storage.get<State>("state");
  private save = (state: State) => this.ctx.storage.put("state", state);
}
