// What a repository needs before krelbot is safe there. Everything that the setup
// script writes or checks is defined here.

import { readFileSync } from "node:fs";

// The proxy reviews only this account's repositories.
export const OWNER = "krelinga";
// Assigning this user starts a review.
export const REVIEWER = "krelbot";
// The GitHub App that posts the reviews and the check.
export const REVIEW_APP = "krelbot-reviews[bot]";
const APP_ID = 6412986;
export const APP_SETTINGS = "https://github.com/settings/installations/197955949";

export const WORKFLOW_PATH = ".github/workflows/krelbot.yml";
// This repository calls krelbot in the same way, so there is only one copy.
export const WORKFLOW = readFileSync(new URL(`../${WORKFLOW_PATH}`, import.meta.url), "utf8");

// These control krelbot, and what its container may do on the runner. GitHub reads CODEOWNERS from
// the first of three places, so a new one could replace the file that is in use.
export const PROTECTED_PATHS = ["/.github/", "/.devcontainer/", "/.devcontainer.json", "/CODEOWNERS", "/docs/CODEOWNERS"];

export interface Rule {
  type: string;
  parameters?: Record<string, unknown>;
}

export interface Ruleset {
  name: string;
  target: string;
  enforcement: string;
  conditions: { ref_name: { include: string[]; exclude: string[] } };
  rules: Rule[];
  bypass_actors: { actor_id: number | null; actor_type: string; bypass_mode: string }[];
}

const onDefaultBranch = {
  target: "branch",
  enforcement: "active",
  conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
};

const pullRequest = (approvals: number, codeOwner: boolean): Rule => ({
  type: "pull_request",
  parameters: {
    required_approving_review_count: approvals,
    dismiss_stale_reviews_on_push: true,
    require_code_owner_review: codeOwner,
    require_last_push_approval: false,
    required_review_thread_resolution: false,
  },
});

// Two rulesets, because a bypass covers everything in one.
export const RULESETS: Ruleset[] = [
  {
    ...onDefaultBranch,
    name: "Require krelbot",
    rules: [
      // GitHub does not count the app's approvals, because it cannot write code. The
      // check decides instead.
      pullRequest(0, false),
      {
        type: "required_status_checks",
        parameters: {
          strict_required_status_checks_policy: false,
          required_status_checks: [{ context: "krelbot/review", integration_id: APP_ID }],
        },
      },
      { type: "non_fast_forward" },
      { type: "deletion" },
    ],
    bypass_actors: [],
  },
  {
    ...onDefaultBranch,
    name: "Require code owner review",
    rules: [pullRequest(0, true)],
    // Role 5 is an administrator of the repository.
    bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "pull_request" }],
  },
];

// Only the instructions from before krelbot was assigned have this.
export const OLD_INSTRUCTIONS = "requested_reviewers";
export const INSTRUCTIONS_MARK = "<!-- krelbot instructions -->";
export const INSTRUCTIONS = readFileSync(new URL("instructions.md", import.meta.url), "utf8");
