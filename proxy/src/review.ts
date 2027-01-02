// Turns the reviewer's findings into the review that krelbot posts. The verdict
// follows from fixed rules here, and nothing in the submission can set it.

import { HttpError } from "./http.ts";

export interface Finding {
  title: string;
  path: string;
  // A line in the pull request's diff, or null if there is no such line.
  line: number | null;
  blocking: boolean;
  scenario: string;
  evidence: string;
  resolution: string;
}

export type Submission = { failed: string } | { checked: string; findings: Finding[] };

export interface Review {
  event: "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
  body: string;
  commit_id?: string;
  comments?: { path: string; line: number; side: "RIGHT"; body: string }[];
}

export interface Target {
  // The pull request changed since the review started.
  outdated: boolean;
  // It targets the default branch. Others get no approval.
  approvable: boolean;
  defaultBranch: string;
  // How to get another review: by assigning krelbot, or by requesting a review.
  byAssigning: boolean;
}

const MAX_FINDINGS = 100;
// GitHub's limit is 65,536 characters.
const MAX_BODY = 60_000;
const MAX_TEXT = 4_000;

export function parseSubmission(input: unknown): Submission {
  const invalid = (what: string) => new HttpError(400, "invalid_request_error", `invalid review: ${what}`);
  if (!isObject(input)) throw invalid("not an object");
  if ("failed" in input) {
    if (typeof input.failed !== "string" || !input.failed) throw invalid("failed must say why");
    return { failed: input.failed };
  }
  if (typeof input.checked !== "string" || !Array.isArray(input.findings)) throw invalid("checked or findings is missing");
  if (input.findings.length > MAX_FINDINGS) throw invalid("too many findings");
  const findings = input.findings.map((finding: unknown, index): Finding => {
    const texts = ["title", "path", "scenario", "evidence", "resolution"];
    if (
      !isObject(finding) ||
      texts.some((name) => typeof finding[name] !== "string") ||
      typeof finding.blocking !== "boolean" ||
      !(finding.line === null || (Number.isInteger(finding.line) && Number(finding.line) > 0))
    ) {
      throw invalid(`finding ${index} is incomplete`);
    }
    return finding as unknown as Finding;
  });
  return { checked: input.checked, findings };
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Returns the review to post, and one to try if GitHub does not accept its comments.
// One comment on a line outside the diff makes GitHub reject the whole review.
export function writeReview(submission: Submission, commit: string, { outdated, approvable, defaultBranch, byAssigning }: Target): Review[] {
  const again = `${byAssigning ? "Assign" : "Request"} \`krelbot\` again`;
  if ("failed" in submission) {
    const body = `Krelbot could not finish this review: ${submission.failed}\n\nThis is not a verdict. ${again} to retry.`;
    return [{ event: "COMMENT", body: shorten(body) }];
  }
  const { checked } = submission;
  // Blocking findings go first, so that they are the last to be cut off.
  const findings = submission.findings.toSorted((a, b) => Number(b.blocking) - Number(a.blocking));
  const blocking = findings.filter((finding) => finding.blocking).length;
  const event = outdated ? "COMMENT" : blocking ? "REQUEST_CHANGES" : approvable ? "APPROVE" : "COMMENT";
  const summary = [
    outdated && `**This is not a verdict.** The pull request changed during the review, which covers only ${commit}. ${again} to review the current version.`,
    blocking ? `Found ${blocking} blocking ${blocking === 1 ? "problem" : "problems"}.` : "Found no blocking problems.",
    !outdated && !blocking && !approvable &&
      `**This is not an approval.** Krelbot approves only pull requests that target \`${defaultBranch}\`. Once this one does, ${again.toLowerCase()}.${byAssigning ? "" : " An earlier request for changes from krelbot stays until krelbot approves."}`,
    `**Checked:** ${shorten(checked, MAX_TEXT)}`,
  ];

  const isInline = (finding: Finding) => finding.line !== null;
  const write = (inSummary: Finding[]) =>
    shorten([...summary, ...inSummary.map((finding) => `---\n\n\`${place(finding)}\`\n\n${describe(finding)}`)].filter(Boolean).join("\n\n"));
  const comments = findings.filter(isInline).map((finding) => ({
    path: finding.path,
    line: finding.line as number,
    side: "RIGHT" as const,
    body: describe(finding),
  }));

  const review: Review = { event, commit_id: commit, comments, body: write(findings.filter((finding) => !isInline(finding))) };
  // A commit that was replaced by a force push may be gone. The text still names it.
  const fallback: Review = { event, body: write(findings), ...(outdated ? {} : { commit_id: commit }) };
  return comments.length || outdated ? [review, fallback] : [review];
}

// Replaces an approval that no longer covers the pull request. Only a request for
// changes does that; a comment would leave the approval standing.
export const withdrawal = (commit: string): Review => ({
  event: "REQUEST_CHANGES",
  body: `Krelbot approved ${commit}, but the pull request changed at the same moment, or its state could not be confirmed. This withdraws the approval. Request \`krelbot\` again to review the current version.`,
});

// A check belongs to one commit, so a repository that requires this one cannot merge
// a commit that krelbot has not passed.
//
// The newest check with this name counts. GitHub credits checks to the app, which it
// does not do for commit statuses.
export const writeCheck = (state: "pending" | "success" | "failure", url: string) => {
  const title = { pending: "Posting the review. If this stays, request krelbot again", success: "Found no blocking problems", failure: "Not approved; see the review" }[state];
  return {
    name: "krelbot/review",
    details_url: url,
    output: { title, summary: `See [the pull request](${url}).` },
    ...(state === "pending" ? { status: "in_progress" } : { status: "completed", conclusion: state }),
  };
};

export type CheckState = "in_progress" | "success" | "failure" | "cancelled";

// The same check for a review that was started by assigning krelbot. It is there from
// the start. "cancelled" does not count as a pass, while "neutral" would.
export const writeAssignedCheck = (state: CheckState, url: string) => ({
  name: "krelbot/review",
  details_url: url,
  output: {
    title: {
      in_progress: "Reviewing. If this stays, assign krelbot again",
      success: "Found no blocking problems",
      failure: "Found blocking problems",
      cancelled: "No verdict; see the pull request",
    }[state],
    summary: `See [the pull request](${url}).`,
  },
  ...(state === "in_progress" ? { status: state } : { status: "completed", conclusion: state }),
});

const place = ({ path, line }: Finding) => shorten(line === null ? path : `${path}:${line}`, MAX_TEXT);

const describe = ({ title, blocking, scenario, evidence, resolution }: Finding) =>
  [`**${blocking ? "Blocking" : "Minor"}: ${shorten(title, MAX_TEXT)}**`, shorten(scenario, MAX_TEXT), `**Evidence:** ${shorten(evidence, MAX_TEXT)}`, `**To resolve:** ${shorten(resolution, MAX_TEXT)}`].join("\n\n");

const shorten = (text: string, limit = MAX_BODY) =>
  text.length > limit ? `${text.slice(0, limit).toWellFormed()}\n\n(Cut off because it is too long.)` : text;
