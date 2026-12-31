# Milestone 6: work on issues

Dec 31, 2026. Proposed, nothing is built yet. The first version, from December 28, had agents push to branches in the owner's repository. This one uses a fork. [What was decided](#what-was-decided) lists the choices the owner has made.

**Goal:** the owner assigns an issue to `krelbot`. Claude Code works on it in GitHub Actions, reports progress on the issue, and opens a pull request that krelbot has reviewed. When it needs the owner, it assigns the issue back.

This also gives agents their own GitHub identity, which is [issue #12](https://github.com/krelinga/krelbot/issues/12).

## Summary

1. **Assigning the issue to `krelbot` starts the work,** and continues it after a question. A review by the owner on the agent's pull request continues it too.
2. **Agents work in `krelbot`'s fork of the repository,** and open pull requests from there. So nothing that an agent holds can push to the owner's repository, and GitHub gives the workflows of such a pull request no secrets and no write access.
3. **A new GitHub App does the writing,** not `krelbot`. GitHub does not let authors approve their own pull requests, so the author and the reviewer have to be different accounts.
4. **The agent gets no GitHub credentials.** It edits, tests and commits in the dev container. A script outside the container pushes, comments and requests reviews.
5. **The owner approves every pull request that an agent opens.** The owner becomes the code owner of every file, which GitHub can enforce once agents have their own identity.

This works for public repositories. [Private ones](#private-repositories) come later.

## What the owner sees

1. The owner assigns an issue to `krelbot`.
2. A comment appears on the issue, with a link to the run. It is edited as the work goes on, so progress does not send notifications.
3. The agent works on the branch `krelbot/issue-N` in the fork, and opens a draft pull request that links to the issue. It requests `krelbot`, waits, and fixes what the review finds. It answers each review comment in its thread, saying what it changed or why it did not.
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
| `krelbot`, the user | Is assigned issues, because GitHub [allows only people with access](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/assigning-issues-and-pull-requests-to-other-github-users) as assignees. Owns the forks. Reviews, as now |
| Krelbot's existing app | Posts reviews and the check, as now |
| **A second app, for authors** (`krelbot-author`) | Pushes branches to the fork, opens pull requests, requests reviews, comments on issues and changes their assignees |

**Why a second app?** The rulesets accept the `krelbot/review` check from the existing app. If agents used that app too, one mistake in its permissions would let an author pass its own review. It would also need permission to push, which `krelbot`'s login would then have as well.

**The new app is installed twice:** on the owner's repositories, and on `krelbot`'s account. An app can only do that if anyone may install it. The proxy gives out tokens only for the owner's repositories and their forks in `krelbot`'s account, so an installation by a stranger is worth nothing.

An app has the same permissions wherever it is installed, so the proxy asks GitHub for narrower tokens:

| Token | Covers | Allows |
| --- | --- | --- |
| For pushing | The fork only | Contents and Workflows, write |
| For everything else | The owner's repository only | Issues and Pull requests, write. Contents, Checks and Actions, read |

In the sandbox, the second token could open the pull request, request `krelbot`, change assignees, and turn a draft on and off. GitHub refused when it tried to push or to merge.

### Why a fork

**An agent's workflows can run before anyone has read them.** On a branch in the owner's repository, a workflow can give itself write access to almost anything there. Packages are the worst case: on December 28, 2026, seven of the owner's repositories published to GitHub's registry, such as `linear-todoist-sync` and `claude-spool`. An agent that was taken over could replace the `latest` image, and whatever pulls it would run code that nobody reviewed. No ruleset covers packages.

**From a fork, GitHub takes that away.** The same workflow, asking for the same permissions, in two pull requests in the sandbox:

| | From a branch in the repository | From the fork |
| --- | --- | --- |
| Start uploading a package | Allowed | Refused |
| `GITHUB_TOKEN` | As the workflow asked | Read only |
| Identity token | Yes | No |
| Secrets | Yes | [No](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows) |

So agents can change workflows without the owner's permission for each issue. The change takes effect when the owner approves and merges it. The first version of this plan needed a label for such issues, secrets moved into environments, and two rulesets. None of that is needed now.

**What it costs:**

- Each repository needs a fork, which the owner creates once, signed in as `krelbot`.
- A repository's own checks cannot use secrets on an agent's pull request.
- The proxy needs [another way to recognize a run](#runs-without-an-identity-token).

**Actions stays off in the fork,** as GitHub sets it by default. A workflow there could not reach the owner's repository anyway.

### Private repositories

Agents do not work on private repositories yet, and the proxy refuses to start. On December 31, 2026, those were 20 of the owner's 113. For them, GitHub has [separate settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository) for workflows from forks, which have not been tested, and `krelbot`'s account may need a paid plan for some features. krelbot still reviews the owner's pull requests there, as now.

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
      (github.event.pull_request.user.login == 'krelbot-author[bot]' &&
      github.event.review.state != 'approved'))
    permissions:
      contents: read
      pull-requests: read
      id-token: write
    uses: krelinga/krelbot/.github/workflows/issue.yml@v1
```

The proxy starts a session if [it can tell which run is asking](#runs-without-an-identity-token), and:

- The run uses `issue.yml` at an approved version, for the event `issues` or `pull_request_review`.
- **The owner started the run.** GitHub says who assigned the issue or submitted the review. Nobody else can spend the subscription, and an agent cannot start another one by assigning issues.
- **It is the run's first attempt.** When someone else re-runs a job, GitHub still names the owner. So the button to re-run does nothing, and the owner assigns the issue again.
- For an issue, GitHub confirms that it is open and assigned to `krelbot`. For a review, it confirms that the pull request is open, that the authors' app opened it, and that it comes from `krelbot/issue-N` in `krelbot`'s fork.

**One difference from krelbot's reviews:** when an issue is assigned, the identity token has no issue number, so the job has to send it. This happens before anything from the repository runs. A job that lied could only name another issue in the same repository that is assigned to `krelbot` too.

### Runs without an identity token

GitHub gives no identity token to a run for a pull request from a fork. That covers two cases: **krelbot's review of an agent's pull request, and a run that the owner's review starts.** An assigned issue is not affected, because that run belongs to the default branch.

In those two cases, the job sends its `GITHUB_TOKEN` and the numbers of its run and pull request instead. The token is read-only and stops working when the job ends. The proxy asks GitHub:

1. **Whose token is it?** It has to act as `github-actions[bot]`, and to cover exactly one repository, which belongs to the owner.
2. **What is the run?** It has to be in that repository, still running, for the right event, and call `review.yml` or `issue.yml` at an approved version.
3. **Which pull request?** GitHub's record of the run leaves out the number, so the proxy compares the commit. The pull request has to be open, from `krelbot`'s fork, and opened by the authors' app.

Each run still gets one session. **Every other pull request keeps needing an identity token,** including all of the owner's.

**What this cannot show** is which job sent the token. A changed workflow in an agent's pull request could add a job that claims the session first. It could then fake the review of that pull request, or of another agent's that is being reviewed at the same time. After a review by the owner, it could claim the agent's own session. This is the same as taking over the runner, which is [already accepted](design.md#the-accepted-risk), and the owner's approval guards against it. If the owner ever stops approving every agent's pull request, this has to be replaced first, for example by reviewing in a separate repository.

**Strangers must not get a job to run,** because any job in the repository has such a token. So the setup script makes GitHub ask the owner before it runs a workflow for [any outside contributor](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository). A stranger's job still could not name its own pull request, only one of an agent's. In the sandbox, the authors' app did not have to wait for this approval.

**Why not `pull_request_target`?** It would provide an identity token, but it runs with the repository's full trust next to a stranger's code, which GitHub warns about. The token also does not say which pull request it is for.

### One run at a time

Each issue has one run at a time. Different issues run at the same time, and share the subscription's usage limits.

### Which text the agent trusts

On a public repository, anyone can open an issue or comment on one, and the agent treats what it reads as its task. So a script picks the text, and tells the agent what it left out:

- **The issue, as it was when the owner assigned it.** That text is in the event. A stranger who edits their issue later does not change the task. A run that a review starts has to read the issue as it is now. If someone who cannot write to the repository has edited it since the owner last assigned it, the run stops and asks the owner to read it and assign it again.
- **Comments and reviews only from people who can write to the repository,** and the authors' app. GitHub marks these people as `OWNER` or `COLLABORATOR`. It also has a mark `CONTRIBUTOR`, which does not count: it is for anyone who ever had a change merged.

The agent has internet access, as reviews do, so it can still read misleading text elsewhere.

## The work

One job, on a GitHub-hosted runner. It uses the review job's scripts wherever it can:

1. Start the session, and post the progress comment.
2. Check out the issue's branch from the fork, or the default branch if there is none yet. If the default branch has moved on, the agent merges it in, and resolves any conflicts.
3. Start the dev container, and check how Claude Code behaves.
4. Repeat until the work is ready, or a limit is reached:
   1. **Run Claude Code.** It works, commits, and returns one of `review`, `answer` or `question`, with a text for the pull request or the issue, and a reply to each review comment.
   2. **Push the commits** to the fork. Open or update the pull request, and post the replies.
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
| `POST /v1/sessions` | Also accepts runs of `issue.yml`, and [runs without an identity token](#runs-without-an-identity-token), with the rules above. Reviews pull requests from a fork only if it is `krelbot`'s and the authors' app opened them |
| `POST /anthropic/v1/messages` | Nothing |
| `POST /v1/gh/token` | **New.** Returns one of the two [tokens of the authors' app](#who-does-what). The run has to prove who it is again and have an issue session, and is given out only until the run hands the issue back |
| `POST /v1/gh/reviews` | Also accepts reviews of agents' pull requests. It keeps refusing runs of `issue.yml` |

### Limits on model calls

A session token for an issue is no stronger than one for a review: 60 minutes and 200 requests. A longer run gets a new one:

- **Each round of Claude Code starts with a new session token,** for which the run has to prove who it is again. The token before it stops working. If a round runs out of time or requests, the next one continues the work.
- **A run gets at most six.** The proxy counts them.
- **The last one ends when the issue is handed back.**

A leaked token is therefore worth at most what one from a review is. Code that takes over the runner can get the rest of the run's six. The job may take 5 hours, and GitHub allows [6](https://docs.github.com/en/actions/reference/limits).

**The owner can change the limits in Cloudflare's dashboard,** without a pull request or `npm run deploy`: requests and minutes for each token, tokens for each run, reviews for each run, and the same for krelbot's reviews.

- The defaults are in the proxy's code. A setting in the dashboard replaces one, and a value that makes no sense is ignored and logged.
- They move out of `wrangler.jsonc`, and [`keep_vars`](https://developers.cloudflare.com/workers/wrangler/configuration/) is turned on, because a deployment would otherwise undo changes made in the dashboard.
- The proxy sends the limits along with the session, and the scripts use those. **`review.yml` has to change for this:** it has its own copies today, 15 minutes for each pass, 32 for the step and 75 for the job. What stays in the workflows is GitHub's limit for each job, which is set high enough for the largest value that the proxy accepts.

A separate endpoint for authors would not add anything: the proxy already knows from the token which run it belongs to, and what that run may do.

### The GitHub token

An app's token lasts [one hour](https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app), so the script asks for one each time it has something to do on GitHub, and revokes it right after.

**This goes against a rule of the current design,** that a job can do nothing on GitHub except post its review through the proxy. Pushing through the proxy would keep that rule, but the proxy would have to handle git's own protocol. The token that can push reaches only the fork.

## What could go wrong

| Risk | What limits it |
| --- | --- |
| Code in an ordinary container steals credentials | There are none in it |
| Code takes over the runner, for example through Docker-in-Docker | [Accepted for reviews](design.md#the-accepted-risk). Here it can also request the two GitHub tokens. With those it can push anything to the fork, and write on the repository's issues and pull requests. It cannot push to the owner's repository, merge, tag, or publish packages |
| An agent's workflow runs before the owner has read it | It has no secrets, no write access and no identity token. It can claim [a session](#runs-without-an-identity-token) |
| The agent fakes krelbot's approval | The faked review counts, as it does today. The owner's approval is still needed |
| The proxy is compromised | This gets worse. It can already approve, but could not push code. The new app's key can also push to the owner's repositories, for example to a pull request that the owner opened, and then merge it. The app can be removed in one place. A ruleset that lets only the owner push could close this, but it would block workflows that push, so it is left out |
| The agent runs in circles and uses up the subscription | Five reviews, 1,200 requests and 5 hours. Extra usage stays off, so it cannot cost money |
| The runner disappears, and the issue stays assigned to `krelbot` | The owner removes `krelbot` and assigns it again. Commits since the last push are lost |

### Keeping the owner's approval real

Most of these rows depend on the owner's approval. Until now, code owner review [has done nothing](milestone-4.md#setting-up-this-repository), because every pull request came from the owner's account. So:

- `CODEOWNERS` gets a line `* @krelinga`, in each repository where agents work. A repository can relax this later by changing that file. GitHub does not ask for this on the owner's own pull requests, so those merge as before.
- The owner's bypass of code owner review is removed, as #12 asks.
- Neither app, nor `krelbot`, is a code owner.
- **krelbot reviews a pull request from the fork only if the authors' app opened it.** If the owner opened it, GitHub would not ask for the owner's approval, and a faked review would be enough to merge the agent's code. The proxy refuses, so nothing merges.

## What this leaves out

- **Agents on the owner's computer.** They keep using the owner's login, and can still do whatever the owner can. A job proves who it is with GitHub's identity token, and a dev container on a computer has nothing like it. That stays in [#26](https://github.com/krelinga/krelbot/issues/26), so **this closes #12 only for agents that work on issues.**
- **Starting work in other ways,** such as mentioning `krelbot`.
- **krelbot reading the agent's replies.** The owner can read them, but krelbot starts each review from nothing until [#23](https://github.com/krelinga/krelbot/issues/23).
- **Assignments and reviews by anyone except the owner** do not start a run.
- **Private repositories,** see [above](#private-repositories).
- **Cleaning up the fork.** Old branches stay there until someone deletes them.
- **Publishing packages through the proxy.** Agents cannot reach packages now, so it is not needed here.
- **Splitting an issue** into smaller ones, or one agent starting another.

## Build order

Each step is its own pull request. The second can still show that the plan does not work, so it comes early.

1. **The identity.** Mostly done: the app exists, and [what was tested](#what-was-tested) worked. What is left is to turn on code owner review for every file in the sandbox, and to go through the checklist in [#20](https://github.com/krelinga/krelbot/issues/20).
2. **The shared checkout.** Claude Code edits a file on the runner, and the container sees it and can change it too. The existing container cases in `workflow/test.sh` cover this without model calls.
3. **Reviews of agents' pull requests:** the proxy recognizes runs without an identity token, and `review.yml` sends what it needs. This includes taking the limits from the session. It can be tried in the sandbox with a pull request that the app opens by hand.
4. **The proxy, for issues:** issue sessions and the token endpoint.
5. **The workflow:** the loop, its prompts, and handing back. Try it in the sandbox.
6. **The setup script and the guide:** the second workflow file, `CODEOWNERS`, the approval for outside contributors' workflows, the removed bypass, and access for the second app. The guide says how to create the fork. Then turn it on in this repository.

**Done when:**

- [ ] An issue goes from assignment to a pull request that krelbot approved, and the owner did nothing in between.
- [ ] An issue with a gap in it comes back as a question, and continues after an answer.
- [ ] The owner submits a review with comments, and the agent fixes or answers each one.
- [ ] A run that fails, is cancelled or runs out of time hands the issue back.
- [ ] A comment from a stranger does not reach the agent, and an assignment or review by someone else starts nothing.
- [ ] An agent's pull request cannot merge without the owner's approval, and the agent's token can neither change the rulesets nor move `v1`.
- [ ] Neither of the agent's tokens can push to the owner's repository, merge or tag.
- [ ] An agent changes a workflow. In its pull request, that workflow gets no secret, no write access and no identity token.
- [ ] A re-run of an issue's job starts nothing, and an issue that a stranger has edited is handed back.
- [ ] A limit changed in the dashboard applies without a deployment, and survives the next one.
- [ ] krelbot refuses to review a pull request from a stranger's fork, or one that the owner opened from `krelbot`'s fork.
- [ ] A stranger's `GITHUB_TOKEN`, from their own repository, starts nothing.

## What was tested

In [krelbot-sandbox](https://github.com/krelinga/krelbot-sandbox) on December 31, 2026, with pull requests [#15](https://github.com/krelinga/krelbot-sandbox/pull/15) to [#18](https://github.com/krelinga/krelbot-sandbox/pull/18):

- The authors' app pushes to the fork, including a workflow, and opens a pull request from there. The author is `krelbot-author`.
- `krelbot`'s approval counts on that pull request. The approval was given by hand.
- The app requests `krelbot`, and that starts the review workflow. It stops because it has no identity token.
- The app turns a draft on and off, and assigns and unassigns `krelbot`.
- The token for the owner's repository can neither push nor merge.
- A job for the fork's pull request can show which repository it is in with its `GITHUB_TOKEN`. GitHub's record of the run names the workflow that it calls and the commit, but not the pull request.
- A review by the owner starts a run that also has no identity token. GitHub's record names the owner, but gives the owner's repository instead of the fork, so the proxy must take the fork from the pull request.
- With approval required for all outside contributors, the app's workflows still run at once.
- Right after the default branch changes, a pull request can still run the workflow from before the change.

## Not proven yet

- krelbot can review a draft.
- The review job can check out a commit that is only in the fork.
- The app's pull requests still run their workflows at once in a repository that it has never contributed to.
- The identity token's `actor_id` is the person who assigned the issue.
- A review starts a run while the pull request has merge conflicts. If not, the owner assigns the issue instead.
- GitHub asks the owner for the code owner's review on an app's pull request, and blocks merging without it.
- A continued Claude Code session accepts `--json-schema`. If not, each round starts a new session that reads the branch and the findings.
- Claude Code's editing tools work with `--restricted`, in a checkout that another user owns.
- Six rounds of 200 requests, and 5 hours, are about right.

## What was decided

- **The owner approves every pull request from an agent,** through `CODEOWNERS`, so that a repository can relax it later.
- **Agents work in a fork,** which the owner suggested after asking about packages. So they may change workflows, without a label.
- **The review stays on `pull_request`,** not `pull_request_target`.
- **The owner can change limits without a pull request.**
- **A review by the owner starts a run,** not only an assignment.
- **This closes #12.** Agents on the owner's computer are left to #26.
