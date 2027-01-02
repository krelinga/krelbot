// Sets a repository up for krelbot, one safe step at a time. It is made to be run
// again: each run looks at what is there, and does what can be done next.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inspect } from "./files.ts";
import { type GitHub, GitHubError } from "./github.ts";
import { repaired, shortfalls } from "./rulesets.ts";
import { APP_SETTINGS, OWNER, REVIEW_APP, REVIEWER, RULESETS, type Ruleset } from "./settings.ts";

export interface Tools {
  github: GitHub;
  // Where to clone from and push to.
  gitUrl: string;
  // Only look, and change nothing.
  checkOnly: boolean;
  confirm(question: string): Promise<boolean>;
  say(line: string): void;
}

// The repository cannot be set up as it is.
export class CannotSetUp extends Error {}

const BRANCH = "krelbot-setup";

// Returns whether everything is in place.
export async function setUp(repository: string, tools: Tools): Promise<boolean> {
  const { github, say } = tools;
  const api = `/repos/${repository}`;
  const left: string[] = [];

  // Offers one change. Returns whether it was made.
  async function change(what: string, details: string, make: () => Promise<string | void>): Promise<boolean> {
    say(`missing  ${what}`);
    if (details) say(details.trimEnd().replace(/^/gm, "         "));
    if (tools.checkOnly || !(await tools.confirm("Do this now?"))) {
      left.push(`${what} (run this script to do it)`);
      return false;
    }
    say(`done     ${(await make()) ?? what}`);
    return true;
  }

  const { default_branch: branch } = await checkRepository(repository, github);
  const checkout = mkdtempSync(join(tmpdir(), "krelbot-setup-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    git("clone", "--quiet", "--depth=1", "--branch", branch, tools.gitUrl, ".");
    const { changes, problems, byHand, notes } = inspect(checkout);
    for (const note of notes) say(`note     ${note}`);
    if (problems.length) throw new CannotSetUp(problems.join("\n"));

    // The collaborator
    const joined = Boolean(await github.find(`${api}/collaborators/${REVIEWER}`));
    if (joined) say(`ok       ${REVIEWER} is a collaborator`);
    else await invite();

    // Only an approval by the app shows whether it has access. One by the user
    // krelbot is from before the app posted its own reviews, and says nothing.
    const works = await hasApproved(repository, github);
    if (works) say(`ok       ${REVIEWER} has approved a pull request here`);
    else left.push(`Give the app access to the repository, under "Repository access": ${APP_SETTINGS}`);

    // The files
    const filesReady = !changes.length;
    if (filesReady) say(`ok       The workflow file${byHand.length ? " and CODEOWNERS" : ", CODEOWNERS and the instructions for agents"} are in place`);
    else await proposeFiles();

    for (const task of byHand) say(`missing  ${task}`);
    left.push(...byHand);

    // The rulesets come last, once krelbot is known to work here. Nobody can bypass the
    // first one, so without krelbot nothing could be merged.
    if (!works && filesReady) left.push(`Assign ${REVIEWER} to any pull request to ${branch}, to show that it works here`);
    await setRulesets(joined && works, filesReady);

    if (left.length) say(["", "Left to do:", ...left.map((item, index) => `${index + 1}. ${item}`)].join("\n"));
    if (left.length && !tools.checkOnly) say("\nThen run this script again.");
    return !left.length;

    async function invite() {
      const accept = `Accept the invitation, signed in as ${REVIEWER}: https://github.com/${repository}/invitations`;
      const invitations = await github.list(`${api}/invitations`);
      const sent = invitations.find(({ invitee }) => invitee?.login.toLowerCase() === REVIEWER);
      if (sent && !sent.expired) {
        say(`waiting  ${REVIEWER} has been invited`);
        left.push(accept);
        return;
      }
      const invited = await change(`Invite ${REVIEWER} as a collaborator${sent ? ", because the last invitation has expired" : ""}`, "", async () => {
        if (sent) await github.send("DELETE", `${api}/invitations/${sent.id}`);
        await github.send("PUT", `${api}/collaborators/${REVIEWER}`, { permission: "push" });
      });
      if (invited) left.push(accept);
    }

    async function proposeFiles() {
      const review = (url: string) =>
        works ? `Merge ${url}, once ${REVIEWER} has approved it` : `Assign ${REVIEWER} to ${url}. Once it is approved, run this script again before you merge it, in case a ruleset has to change first`;
      const pulls = await github.list(`${api}/pulls?state=open`);
      const open = pulls.find(({ head }) => head.ref.startsWith(BRANCH) && head.repo?.full_name.toLowerCase() === repository.toLowerCase());
      if (open) {
        say(`waiting  A pull request has the files: ${open.html_url}`);
        left.push(review(open.html_url));
        return;
      }
      for (const { path, content } of changes) {
        mkdirSync(dirname(join(checkout, path)), { recursive: true });
        writeFileSync(join(checkout, path), content);
      }
      const paths = changes.map(({ path }) => path);
      git("add", "--force", "--", ...paths);
      await change(`Open a pull request that changes ${paths.join(", ")}`, git("diff", "--cached", "--no-color", "--no-ext-diff"), async () => {
        git("commit", "--quiet", "--message", "Set up krelbot");
        const name = `${BRANCH}-${git("rev-parse", "--short", "HEAD")}`;
        git("push", "--quiet", "origin", `HEAD:refs/heads/${name}`);
        const pull = await github.send("POST", `${api}/pulls`, { title: "Set up krelbot", head: name, base: branch, body: DESCRIPTION });
        left.push(review(pull.html_url));
        return `Opened ${pull.html_url}`;
      });
    }

    async function setRulesets(krelbotWorks: boolean, filesReady: boolean) {
      const summaries = await github.list(`${api}/rulesets?includes_parents=false`);
      for (const wanted of RULESETS) {
        const summary = summaries.find(({ name, target }) => name === wanted.name && target === wanted.target);
        if (!summary) {
          const what = `Turn on the ruleset "${wanted.name}"`;
          if (krelbotWorks && filesReady) await change(what, describe(wanted), () => github.send("POST", `${api}/rulesets`, wanted).then(() => {}));
          else say(`later    ${what}, once everything else is done`);
          continue;
        }
        const live: Ruleset = await github.get(`${api}/rulesets/${summary.id}`);
        const wrong = shortfalls(wanted, live, branch);
        if (!wrong.length) say(`ok       The ruleset "${wanted.name}" is on`);
        else if (!krelbotWorks) {
          // A repair can be as risky as creating it.
          say(`later    Repair the ruleset "${wanted.name}", once ${REVIEWER} works here`);
        } else {
          await change(`Repair the ruleset "${wanted.name}"`, wrong.map((problem) => `- ${problem}`).join("\n"), () =>
            github.send("PUT", `${api}/rulesets/${summary.id}`, repaired(wanted, live, branch)).then(() => {}));
        }
      }
    }
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
}

async function checkRepository(repository: string, github: GitHub) {
  const found = await github.find(`/repos/${repository}`);
  if (!found) throw new CannotSetUp(`There is no repository ${repository}, or your login cannot see it.`);
  if (found.owner.login.toLowerCase() !== OWNER) throw new CannotSetUp(`Krelbot reviews only repositories that ${OWNER} owns.`);
  if (!found.permissions?.admin) throw new CannotSetUp("Your login is not an administrator of this repository.");
  if (found.archived) throw new CannotSetUp("The repository is archived.");
  if (!found.size && !(await github.find(`/repos/${repository}/branches/${encodeURIComponent(found.default_branch)}`))) {
    throw new CannotSetUp("The repository is empty. Push a first commit, with a dev container config.");
  }
  try {
    await github.get(`/repos/${repository}/rulesets`);
  } catch (error) {
    if (!(error instanceof GitHubError) || error.status !== 403) throw error;
    throw new CannotSetUp(`GitHub does not offer rulesets for this repository, so krelbot could review but not block anything. Private repositories need a paid plan. ${error.message}`);
  }
  return found;
}

// An approval shows that all the parts work: the app's access, the workflow, and the dev
// container.
async function hasApproved(repository: string, github: GitHub): Promise<boolean> {
  const [owner, name] = repository.split("/");
  const { repository: found } = await github.query(
    `query($owner: String!, $name: String!, $reviewer: String!) {
      repository(owner: $owner, name: $name) {
        pullRequests(last: 50) { nodes { reviews(author: $reviewer, states: [APPROVED], first: 1) { totalCount } } }
      }
    }`,
    { owner, name, reviewer: REVIEW_APP },
  );
  return found.pullRequests.nodes.some((pull: any) => pull.reviews.totalCount > 0);
}

const describe = ({ rules, bypass_actors }: Ruleset) =>
  [
    ...rules.map(({ type, parameters }) => {
      const on = Object.entries(parameters ?? {}).filter(([, value]) => value);
      return `- ${type}${on.length ? `: ${on.map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(", ")}` : ""}`;
    }),
    bypass_actors.length ? "- Administrators may bypass it, on pull requests only" : "- Nobody can bypass it",
  ].join("\n");

const DESCRIPTION = `Sets this repository up for [krelbot](https://github.com/${OWNER}/krelbot), which reviews pull requests.

- The workflow starts a review when \`${REVIEWER}\` is assigned to a pull request.
- \`CODEOWNERS\` makes @${OWNER} responsible for the files that control krelbot, and what its container may do on the runner. It does not cover what runs inside the container, such as package scripts, because krelbot never trusts that.
- \`CLAUDE.md\` tells author agents how to get a pull request reviewed. The number of rounds before they stop and ask is only a default. If older instructions were replaced, check that nothing of your own is lost.

Assign \`${REVIEWER}\` here before merging this. That shows that it works in this repository.
`;
