# Milestone 6: work on issues

Dec 28, 2026. Proposed, nothing is built yet. [What was decided](#what-was-decided) lists the choices the owner has made.

**Goal:** the owner assigns an issue to `krelbot`. Claude Code works on it in GitHub Actions, reports progress on the issue, and opens a pull request that krelbot has reviewed. When it needs the owner, it assigns the issue back.

This also gives agents their own GitHub identity, which is [issue #12](https://github.com/krelinga/krelbot/issues/12).

## Summary

1. **Assigning the issue to `krelbot` starts the work,** and continues it after a question. A review by the owner on the agent's pull request continues it too.
2. **The agent acts as a new GitHub App,** not as `krelbot`. GitHub does not let authors approve their own pull requests, so the author and the reviewer have to be different accounts.
3. **The agent gets no GitHub credentials.** It edits, tests and commits in the dev container. A script outside the container pushes, comments and requests reviews.
4. **The owner approves every pull request that an agent opens.** The owner becomes the code owner of every file, which GitHub can enforce once agents have their own identity.

## What the owner sees

1. The owner assigns an issue to `krelbot`.
2. A comment appears on the issue, with a link to the run. It is edited as the work goes on, so progress does not send notifications.
3. The agent works on the branch `krelbot/issue-N`, and opens a draft pull request that links to the issue. It requests `krelbot`, waits, and fixes what the review finds. It answers each review comment in its thread, saying what it changed or why it did not.
4. The run ends in one of three ways. Each posts a new comment, removes `krelbot` from the issue and assigns the owner:

| How it ends | What the comment says |
| --- | --- |
| **Ready** | krelbot approved. The pull request is no longer a draft, so GitHub asks the owner for a review. If the issue needed no change to the code, the comment has the answer instead |
| **Question** | What the agent needs to know, and what it has done so far |
| **Stopped** | Why: a failure, the time or usage limit, or five reviews without an approval. It links to the log |

To continue, the owner does one of these:

- **After a question:** reply on the issue, and assign it to `krelbot` again.
- **On the pull request:** submit a review that comments or requests changes. A single comment on a line counts too. The agent fixes the problems or answers, as it does for krelbot's reviews. An approval starts nothing, and neither does a comment outside a review, but the next run reads it.

A new run assigns the issue to `krelbot` while it works. It reads the branch, the issue and the reviews. Nothing else is carried over, so no job waits for a person and no session has to be stored.

To stop a run, the owner cancels it in GitHub Actions.

## Who does what

| Account | Role |
| --- | --- |
| `krelbot`, the user | Is assigned issues, because GitHub [allows only people with access](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/assigning-issues-and-pull-requests-to-other-github-users) as assignees. Reviews, as now |
| Krelbot's existing app | Posts reviews and the check, as now |
| **A second app, for authors** | Pushes branches, opens pull requests, requests reviews, comments on issues and changes their assignees |

**Why a second app?** The rulesets accept the `krelbot/review` check from the existing app. If agents used that app too, one mistake in its permissions would let an author pass its own review. It would also need permission to push, which `krelbot`'s login would then have as well.

**Permissions of the new app:** Contents, Pull requests, Issues and [Workflows](#changing-workflows), all write, and Checks and Actions, read, to see why tests failed. It does not get:

- **Administration,** so it cannot change rulesets. It is not on any bypass list either, so it cannot move `v1`.
- **Checks, write,** so it cannot pass `krelbot/review`.

### Changing workflows

An agent may change workflows **only for an issue that the owner has given the label `krelbot: workflows`.** The danger is that a workflow on a branch can run before anyone has reviewed it, and can give its own `GITHUB_TOKEN` write access to almost anything in the repository.

**Packages show why.** On December 28, 2026, seven of the owner's repositories published to GitHub's registry with that token, such as `linear-todoist-sync` and `claude-spool`. An agent that was taken over could add a workflow that replaces the `latest` image, and whatever pulls it would run code that nobody reviewed. No ruleset covers packages. All seven publish only from the default branch or when someone starts it by hand, so an agent that cannot write a workflow cannot do this.

- **Without the label, GitHub refuses the push.** The proxy leaves the Workflows permission out of the app's token. The agent finishes what it can, and ends with a question that says what it wants to change. The owner adds the label and assigns the issue again.
- **Only the owner's label counts.** The app can change labels too, so the proxy asks GitHub who added it, when it starts the session.

For an issue with the label, this limits the damage:

- **Secrets belong to an environment that only the default branch can use.** GitHub [compares the branch of the run](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) with the environment's rule, so a workflow on an agent's branch or in a pull request does not get them. In private repositories, this needs a paid plan.
- **The setup script checks this.** It does not turn on agents while a repository has secrets outside such an environment, or its own runners. It also warns about workflows that already run on any branch or pull request with write access, because those run an agent's code without the label. With `--check`, it finds secrets that were added later. On December 28, 2026, this repository, the demo, the sandbox and `linear-todoist-sync` had no repository secrets.
- **A workflow's own `GITHUB_TOKEN` is held back by [the rulesets](#keeping-the-owners-approval-real).** A workflow can give itself write access with that token, whatever the repository's default is. It still cannot push to other people's branches, merge, or pass `krelbot/review`. GitHub does not let it approve pull requests by default, and the setup script checks that too.
- **The owner approves the change** before it reaches the default branch.

**What remains, with the label:** an unreviewed workflow can write comments, and publish or delete this repository's packages in GitHub's registry. A repository can close that too, by giving itself [only read access to the package](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility) and publishing with a token from the environment. If another service trusts the repository's identity tokens, it has to accept only the default branch.

## Starting a run

Each repository adds a second workflow file:

```yaml
name: Krelbot issue
on:
  issues:
    types: [assigned]
  pull_request_review:
    types: [submitted]
jobs:
  work:
    # The proxy checks all of this again.
    if: >-
      github.actor == 'krelinga' && (github.event.assignee.login == 'krelbot' ||
      (startsWith(github.event.pull_request.head.ref, 'krelbot/issue-') &&
      github.event.review.state != 'approved'))
    permissions:
      contents: read
      id-token: write
    uses: krelinga/krelbot/.github/workflows/issue.yml@v1
```

The proxy starts a session if the identity token is valid, as for a review, and:

- It names `issue.yml` at an approved version, and the event `issues` or `pull_request_review`.
- **The owner started the run.** The token's `actor_id` says who assigned the issue or submitted the review. Nobody else can spend the subscription, and an agent cannot start another one by assigning issues.
- **It is the run's first attempt.** When someone else re-runs a job, GitHub still names the owner as `actor_id`. So the button to re-run does nothing, and the owner assigns the issue again.
- For an issue, GitHub confirms that it is open and assigned to `krelbot`. For a review, it confirms that the pull request is open, that the authors' app opened it, and that its branch is `krelbot/issue-N`.

**One difference from krelbot's reviews:** when an issue is assigned, the identity token has no issue number, so the job has to send it. This happens before anything from the repository runs. A job that lied could only name another issue in the same repository that is assigned to `krelbot` too.

Each issue has one run at a time. Different issues run at the same time, and share the subscription's usage limits.

### Which text the agent trusts

On a public repository, anyone can open an issue or comment on one, and the agent treats what it reads as its task. So a script picks the text, and tells the agent what it left out:

- **The issue, as it was when the owner assigned it.** That text is in the event. A stranger who edits their issue later does not change the task. A run that a review starts has to read the issue as it is now. If someone who cannot write to the repository has edited it since the owner last assigned it, the run stops and asks the owner to read it and assign it again.
- **Comments and reviews only from people who can write to the repository,** and the authors' app. GitHub marks these people as `OWNER` or `COLLABORATOR`. It also has a mark `CONTRIBUTOR`, which does not count: it is for anyone who ever had a change merged.

The agent has internet access, as reviews do, so it can still read misleading text elsewhere.

## The work

One job, on a GitHub-hosted runner. It uses the review job's scripts wherever it can:

1. Start the session, and post the progress comment.
2. Check out the issue's branch, or the default branch if there is none yet. If the default branch has moved on, the agent merges it in, and resolves any conflicts.
3. Start the dev container, and check how Claude Code behaves.
4. Repeat until the work is ready, or a limit is reached:
   1. **Run Claude Code.** It works, commits, and returns one of `review`, `answer` or `question`, with a text for the pull request or the issue, and a reply to each review comment.
   2. **Push the commits.** Open or update the pull request, and post the replies.
   3. **Request `krelbot`,** and wait for the review and the repository's own checks.
   4. **If there is something to fix,** continue the same Claude Code session with the findings and the failed checks.
5. Hand the issue back. This step also runs after a failure or a cancellation, and pushes any commits first.

**A script runs this loop, not the agent.** So the agent needs no tools for GitHub, and the limit of five reviews and the handing back do not depend on it following instructions.

**Progress comes from a file.** The agent keeps a short checklist in a file outside the repository. The script copies it to the comment when it changes.

### Claude Code and the dev container

As in a review, Claude Code runs on the runner as a user with no privileges, and its shell commands run in the container. Five things are different:

- **It can edit files,** so it has to share one checkout with the container instead of reading its own copy. The container's checkout is mounted at the same path on the runner, writable for both users. The mount ignores setuid files. Otherwise, a program that the container leaves there could give Claude Code's user root access. **This is the least certain part, so it is tried first.** If it does not work, the agent edits files with shell commands.
- **It is given the repository's `CLAUDE.md`,** from the checkout, as instructions and not only as context. Hooks, skills and MCP servers stay off, because they would run on the runner. The section about requesting krelbot does not apply here, and the prompt says so.
- **Some files need the shell.** Claude Code's own editing tools [refuse to change](https://code.claude.com/docs/en/permission-modes) `.git`, `.devcontainer`, `.claude` and a few others when nobody is there to approve it. The prompt tells the agent to change those with a command.
- **Commits leave the container as a git bundle,** which the script fetches into a clean copy. The script never runs git in a checkout that the container can change.
- **Claude Code sees a clean copy of `.git`,** mounted over the shared one. It runs git itself when it starts, on the runner, and settings that the container planted there could run a program. The check before each run plants such settings, and fails if they have any effect.

New scripts are in TypeScript. The existing ones stay in Bash until [#16](https://github.com/krelinga/krelbot/issues/16).

## The proxy

| Endpoint | What changes |
| --- | --- |
| `POST /v1/sessions` | Also accepts runs of `issue.yml`, with the rules above |
| `POST /anthropic/v1/messages` | Nothing |
| `POST /v1/gh/token` | **New.** Returns a token of the authors' app, for this repository only. It needs a new identity token from a run that has an issue session, and is given out only until the run hands the issue back |
| `POST /v1/gh/reviews` | Nothing. It keeps refusing runs of `issue.yml` |

### Limits on model calls

A session token for an issue is no stronger than one for a review: 60 minutes and 200 requests. A longer run gets a new one:

- **Each round of Claude Code starts with a new session token,** for which the script needs a new identity token. The token before it stops working. If a round runs out of time or requests, the next one continues the work.
- **A run gets at most six.** The proxy counts them.
- **The last one ends when the issue is handed back.**

A leaked token is therefore worth at most what one from a review is. Code that takes over the runner can get the rest of the run's six. The job may take 5 hours, and GitHub allows [6](https://docs.github.com/en/actions/reference/limits).

**The owner can change the limits in Cloudflare's dashboard,** without a pull request or `npm run deploy`: requests and minutes for each token, tokens for each run, reviews for each run, and the same for krelbot's reviews.

- The defaults are in the proxy's code. A setting in the dashboard replaces one, and a value that makes no sense is ignored and logged.
- They move out of `wrangler.jsonc`, and [`keep_vars`](https://developers.cloudflare.com/workers/wrangler/configuration/) is turned on, because a deployment would otherwise undo changes made in the dashboard.
- The proxy sends the limits along with the session, so the workflow has no copies. Only the 5 hours for the whole job stay in the workflow.

A separate endpoint for authors would not add anything: the proxy already knows from the token which run it belongs to, and what that run may do.

### The GitHub token

An app's token lasts [one hour](https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app), so the script asks for one each time it has something to do on GitHub, and revokes it right after.

**This goes against a rule of the current design,** that a job can do nothing on GitHub except post its review through the proxy. Pushing through the proxy would keep that rule, but the proxy would have to handle git's own protocol. GitHub's rules have to limit the app anyway, in case the proxy has a mistake.

## What could go wrong

| Risk | What limits it |
| --- | --- |
| Code in an ordinary container steals credentials | There are none in it |
| Code takes over the runner, for example through Docker-in-Docker | [Accepted for reviews](design.md#the-accepted-risk), but the prize is bigger here: it can request GitHub tokens for this repository. It cannot get at packages, unless the owner allowed [workflow changes](#changing-workflows). [The rulesets](#keeping-the-owners-approval-real) keep the tokens away from the default branch, tags and everyone else's branches. They cannot protect the branches of other issues, comments, or the files of existing releases |
| The agent fakes krelbot's approval | The faked review counts, as it does today. The owner's approval is still needed |
| The proxy is compromised | It could until now not push code. With the new app's key it can, and it can also approve. The same limits on the app still stand in the way of the default branch |
| The agent runs in circles and uses up the subscription | Five reviews, 1,200 requests and 5 hours. Extra usage stays off, so it cannot cost money |
| The runner disappears, and the issue stays assigned to `krelbot` | The owner removes `krelbot` and assigns it again. Commits since the last push are lost |

### Keeping the owner's approval real

Most of these rows depend on the owner's approval. Until now, code owner review [has done nothing](milestone-4.md#setting-up-this-repository), because every pull request came from the owner's account. So:

- `CODEOWNERS` gets a line `* @krelinga`, in each repository where agents work. A repository can relax this later by changing that file. GitHub does not ask for this on the owner's own pull requests, so those merge as before.
- The owner's bypass of code owner review is removed, as #12 asks.
- Neither app, nor `krelbot`, is a code owner.
- **A new ruleset lets only the owner create, change or delete branches,** except for `krelbot/issue-*`. Without it, the app's token could push to a pull request that the owner opened. GitHub does not ask for the owner's approval there, so a faked review would be enough to merge the change. The ruleset covers the default branch too, so only the owner can merge.
- **Another ruleset does the same for tags.** Otherwise, the token could push a version tag, and a repository that publishes from tags would release unreviewed code.
- **krelbot does not review a pull request from an agent's branch unless the agents' app opened it.** The app can push to `krelbot/issue-*`, so if the owner opened a pull request from there, the problem above would be back. The proxy refuses to start that review and comments why. Without krelbot's approval, nothing merges.

**What the branch ruleset gets in the way of:** Dependabot can be allowed to bypass it, since GitHub [accepts it on the bypass list](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository). GitHub Actions must not be, because agents can sometimes change workflows. So a workflow that pushes to a branch, for example to publish a website, needs an exception for that branch, and the setup script warns about it. The owner should not open pull requests from such a branch.

## What this leaves out

- **Agents on the owner's computer.** They keep using the owner's login, and can still do whatever the owner can. A job proves who it is with GitHub's identity token, and a dev container on a computer has nothing like it. That stays in [#26](https://github.com/krelinga/krelbot/issues/26), so **this closes #12 only for agents that work on issues.**
- **Starting work in other ways,** such as mentioning `krelbot`.
- **krelbot reading the agent's replies.** The owner can read them, but krelbot starts each review from nothing until [#23](https://github.com/krelinga/krelbot/issues/23).
- **Assignments and reviews by anyone except the owner** do not start a run.
- **Splitting an issue** into smaller ones, or one agent starting another.

## Build order

Each step is its own pull request. The first two can show that the plan does not work, so they come first.

1. **The identity.** The owner creates the app, which cannot be scripted. With its token, try everything in the sandbox by hand: push, open a draft, request `krelbot`, mark it ready, and change assignees. Turn on code owner review for every file and the two new rulesets, and go through the checklist in [#20](https://github.com/krelinga/krelbot/issues/20).
2. **The shared checkout.** Claude Code edits a file on the runner, and the container sees it and can change it too. The existing container cases in `workflow/test.sh` cover this without model calls.
3. **The proxy:** issue sessions, the token endpoint, and refusing reviews of other people's pull requests from agents' branches.
4. **The workflow:** the loop, its prompts, and handing back. Try it in the sandbox.
5. **The setup script and the guide:** the second workflow file, `CODEOWNERS`, the new rulesets, the check for secrets, the removed bypass, and access for the second app. Then turn it on in this repository.

**Done when:**

- [ ] An issue goes from assignment to a pull request that krelbot approved, and the owner did nothing in between.
- [ ] An issue with a gap in it comes back as a question, and continues after an answer.
- [ ] The owner submits a review with comments, and the agent fixes or answers each one.
- [ ] A run that fails, is cancelled or runs out of time hands the issue back.
- [ ] A comment from a stranger does not reach the agent, and an assignment or review by someone else starts nothing.
- [ ] An agent's pull request cannot merge without the owner's approval, and the agent's token can neither change the rulesets nor move `v1`.
- [ ] The agent's token cannot push to the branch of a pull request that the owner opened, and cannot merge any pull request or push a tag. The same goes for the `GITHUB_TOKEN` of a workflow on an agent's branch.
- [ ] Without the owner's label, a push that changes a workflow is refused, also when the agents' app added the label.
- [ ] A re-run of an issue's job starts nothing, and an issue that a stranger has edited is handed back.
- [ ] A limit changed in the dashboard applies without a deployment, and survives the next one.
- [ ] A workflow on an agent's branch does not get a secret from an environment that only the default branch can use.
- [ ] krelbot refuses to review a pull request that the owner opened from an agent's branch.

## Not proven yet

- A request for `krelbot` from an app starts the review workflow.
- krelbot can review a draft, and an app can mark one as ready.
- An app can assign and unassign `krelbot`.
- The identity token's `actor_id` is the person who assigned the issue or submitted the review.
- A review starts a run while the pull request has merge conflicts. If not, the owner assigns the issue instead.
- GitHub asks the owner for the code owner's review on an app's pull request, and blocks merging without it.
- The new ruleset stops the app from pushing to other branches and from merging, and the owner can still do both.
- A continued Claude Code session accepts `--json-schema`. If not, each round starts a new session that reads the branch and the findings.
- Claude Code's editing tools work with `--restricted`, in a checkout that another user owns.
- Six rounds of 200 requests, and 5 hours, are about right.

## What was decided

- **The owner approves every pull request from an agent,** through `CODEOWNERS`, so that a repository can relax it later.
- **Agents may change workflows,** with secrets kept in environments. The label is a later proposal, after the owner asked about packages.
- **The owner can change limits without a pull request.**
- **A review by the owner starts a run,** not only an assignment.
- **This closes #12.** Agents on the owner's computer are left to #26.
