# Milestone 6: work on issues

Dec 28, 2026. Proposed, nothing is built yet. [For the owner to decide](#for-the-owner-to-decide) lists the choices to confirm.

**Goal:** the owner assigns an issue to `krelbot`. Claude Code works on it in GitHub Actions, reports progress on the issue, and opens a pull request that krelbot has reviewed. When it needs the owner, it assigns the issue back.

This also gives agents their own GitHub identity, which is [issue #12](https://github.com/krelinga/krelbot/issues/12).

## Summary

1. **Assigning the issue to `krelbot` is the only trigger.** It starts the work, and it also continues it after a question or the owner's review.
2. **The agent acts as a new GitHub App,** not as `krelbot`. GitHub does not let authors approve their own pull requests, so the author and the reviewer have to be different accounts.
3. **The agent gets no GitHub credentials.** It edits, tests and commits in the dev container. A script outside the container pushes, comments and requests reviews.
4. **The owner approves every pull request that an agent opens.** The owner becomes the code owner of every file, which GitHub can enforce once agents have their own identity.

## What the owner sees

1. The owner assigns an issue to `krelbot`.
2. A comment appears on the issue, with a link to the run. It is edited as the work goes on, so progress does not send notifications.
3. The agent works on the branch `krelbot/issue-N`, and opens a draft pull request that links to the issue. It requests `krelbot`, waits, and fixes what the review finds.
4. The run ends in one of three ways. Each posts a new comment, removes `krelbot` from the issue and assigns the owner:

| How it ends | What the comment says |
| --- | --- |
| **Ready** | krelbot approved. The pull request is no longer a draft, so GitHub asks the owner for a review. If the issue needed no change to the code, the comment has the answer instead |
| **Question** | What the agent needs to know, and what it has done so far |
| **Stopped** | Why: a failure, the time or usage limit, or five reviews without an approval. It links to the log |

To continue, the owner replies on the issue, or reviews the pull request, and assigns the issue to `krelbot` again. A new run then reads the branch, the issue and the reviews. Nothing else is carried over, so no job waits for a person and no session has to be stored.

To stop a run, the owner cancels it in GitHub Actions.

## Who does what

| Account | Role |
| --- | --- |
| `krelbot`, the user | Is assigned issues, because GitHub [allows only people with access](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/assigning-issues-and-pull-requests-to-other-github-users) as assignees. Reviews, as now |
| Krelbot's existing app | Posts reviews and the check, as now |
| **A second app, for authors** | Pushes branches, opens pull requests, requests reviews, comments on issues and changes their assignees |

**Why a second app?** The rulesets accept the `krelbot/review` check from the existing app. If agents used that app too, one mistake in its permissions would let an author pass its own review. It would also need permission to push, which `krelbot`'s login would then have as well.

**Permissions of the new app:** Contents, Pull requests and Issues, all write, and Checks and Actions, read, to see why tests failed. It does not get:

- **Administration,** so it cannot change rulesets. It is not on any bypass list either, so it cannot move `v1`.
- **Checks, write,** so it cannot pass `krelbot/review`.
- **Workflows, write,** so it cannot push changes to `.github/workflows/`. A workflow on a branch can run before anyone has reviewed it, with whatever secrets the repository has. An issue that needs such a change ends with a question that contains the proposed change.

## Starting a run

Each repository adds a second workflow file:

```yaml
name: Krelbot issue
on:
  issues:
    types: [assigned]
jobs:
  work:
    if: github.event.assignee.login == 'krelbot'
    permissions:
      contents: read
      id-token: write
    uses: krelinga/krelbot/.github/workflows/issue.yml@v1
```

The proxy starts a session if the identity token is valid, as for a review, and:

- It names `issue.yml` at an approved version, and the event `issues`.
- **The owner started the run.** The token's `actor_id` says who assigned the issue. Nobody else can spend the subscription, and an agent cannot start another one by assigning issues.
- GitHub confirms that the issue is open and assigned to `krelbot`.

**One difference from reviews:** the identity token has no issue number, so the job has to send it. This happens before anything from the repository runs. A job that lied could only name another issue in the same repository that is assigned to `krelbot` too.

Each issue has one run at a time. Different issues run at the same time, and share the subscription's usage limits.

### Which text the agent trusts

On a public repository, anyone can open an issue or comment on one, and the agent treats what it reads as its task. So a script picks the text, and tells the agent what it left out:

- **The issue, as it was when the owner assigned it.** That text is in the event. A stranger who edits their issue later does not change the task.
- **Comments and reviews only from** the owner, `krelbot` and the authors' app.

The agent has internet access, as reviews do, so it can still read misleading text elsewhere.

## The work

One job, on a GitHub-hosted runner. It uses the review job's scripts wherever it can:

1. Start the session, and post the progress comment.
2. Check out the issue's branch, or the default branch if there is none yet.
3. Start the dev container, and check how Claude Code behaves.
4. Repeat until the work is ready, or a limit is reached:
   1. **Run Claude Code.** It works, commits, and returns one of `review`, `answer` or `question`, with a text for the pull request or the issue.
   2. **Push the commits.** Open or update the pull request.
   3. **Request `krelbot`,** and wait for the review and the repository's own checks.
   4. **If there is something to fix,** continue the same Claude Code session with the findings and the failed checks.
5. Hand the issue back. This step also runs after a failure or a cancellation, and pushes any commits first.

**A script runs this loop, not the agent.** So the agent needs no tools for GitHub, and the limit of five reviews and the handing back do not depend on it following instructions.

**Progress comes from a file.** The agent keeps a short checklist in a file outside the repository. The script copies it to the comment when it changes.

### Claude Code and the dev container

As in a review, Claude Code runs on the runner as a user with no privileges, and its shell commands run in the container. Four things are different:

- **It can edit files,** so it has to share one checkout with the container instead of reading its own copy. The container's checkout is mounted at the same path on the runner, writable for both users. The mount ignores setuid files. Otherwise, a program that the container leaves there could give Claude Code's user root access. **This is the least certain part, so it is tried first.** If it does not work, the agent edits files with shell commands.
- **It is given the repository's `CLAUDE.md`,** from the checkout, as instructions and not only as context. Hooks, skills and MCP servers stay off, because they would run on the runner. The section about requesting krelbot does not apply here, and the prompt says so.
- **Some files need the shell.** Claude Code's own editing tools [refuse to change](https://code.claude.com/docs/en/permission-modes) `.git`, `.devcontainer`, `.claude` and a few others when nobody is there to approve it. The prompt tells the agent to change those with a command.
- **Commits leave the container as a git bundle,** which the script fetches into a clean copy. As before, the runner never runs git in a checkout that the container can change.

New scripts are in TypeScript. The existing ones stay in Bash until [#16](https://github.com/krelinga/krelbot/issues/16).

## The proxy

| Endpoint | What changes |
| --- | --- |
| `POST /v1/sessions` | Also accepts runs of `issue.yml`, with the rules above |
| `POST /anthropic/v1/messages` | Nothing, except for higher limits. To start with: 1,000 requests and 4 hours |
| `POST /v1/gh/token` | **New.** Returns a token of the authors' app, for this repository only. It needs a new identity token from a run that has an issue session |
| `POST /v1/gh/reviews` | Nothing. It keeps refusing runs of `issue.yml` |

An app's token lasts [one hour](https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app), so the script asks for a new one before each round of work with GitHub.

**This goes against a rule of the current design,** that a job can do nothing on GitHub except post its review through the proxy. Pushing through the proxy would keep that rule, but the proxy would have to handle git's own protocol. A token for one repository and one hour, which never enters the container, is much simpler.

## What could go wrong

| Risk | What limits it |
| --- | --- |
| Code in an ordinary container steals credentials | There are none in it |
| Code takes over the runner, for example through Docker-in-Docker | [Accepted for reviews](design.md#the-accepted-risk), but the prize is bigger here: the token can push branches, comment, and merge what the rules allow. It can push only to agents' branches, and [cannot merge](#keeping-the-owners-approval-real) |
| The agent fakes krelbot's approval | The faked review counts, as it does today. The owner's approval is still needed |
| The proxy is compromised | It could until now not push code. With the new app's key it can, and it can also approve. The same limits on the app still stand in the way of the default branch |
| The agent runs in circles and uses up the subscription | Five reviews, 1,000 requests and 4 hours. Extra usage stays off, so it cannot cost money |
| The runner disappears, and the issue stays assigned to `krelbot` | The owner removes `krelbot` and assigns it again. Commits since the last push are lost |

### Keeping the owner's approval real

Most of these rows depend on the owner's approval. Until now, code owner review [has done nothing](milestone-4.md#setting-up-this-repository), because every pull request came from the owner's account. So:

- `CODEOWNERS` gets a line `* @krelinga`, in each repository where agents work. GitHub does not ask for this on the owner's own pull requests, so those merge as before.
- The owner's bypass of code owner review is removed, as #12 asks.
- Neither app, nor `krelbot`, is a code owner.
- **A new ruleset lets only the owner create, change or delete branches,** except for `krelbot/issue-*`. Without it, the app's token could push to a pull request that the owner opened. GitHub does not ask for the owner's approval there, so a faked review would be enough to merge the change. The ruleset covers the default branch too, so only the owner can merge.

The ruleset also stops everything else that pushes branches, such as Dependabot or a workflow that publishes a website. A repository that needs one of these gets an exception for that branch. The setup script looks for them and warns. An exception is safe only for branches from which the owner does not open pull requests. The same goes for `krelbot/issue-*`: the owner must not open a pull request from an agent's branch.

## What this leaves out

- **Agents on the owner's computer.** They keep using the owner's login, and can still do whatever the owner can. A job proves who it is with GitHub's identity token, and a dev container on a computer has nothing like it. That stays in [#26](https://github.com/krelinga/krelbot/issues/26), so **this closes #12 only for agents that work on issues.**
- **Starting work in other ways,** such as mentioning `krelbot` or reviewing a pull request.
- **Assignments by anyone except the owner.**
- **Splitting an issue** into smaller ones, or one agent starting another.

## Build order

Each step is its own pull request. The first two can show that the plan does not work, so they come first.

1. **The identity.** The owner creates the app, which cannot be scripted. With its token, try everything in the sandbox by hand: push, open a draft, request `krelbot`, mark it ready, and change assignees. Turn on code owner review for every file and the new ruleset, and go through the checklist in [#20](https://github.com/krelinga/krelbot/issues/20).
2. **The shared checkout.** Claude Code edits a file on the runner, and the container sees it and can change it too. The existing container cases in `workflow/test.sh` cover this without model calls.
3. **The proxy:** issue sessions and the token endpoint.
4. **The workflow:** the loop, its prompts, and handing back. Try it in the sandbox.
5. **The setup script and the guide:** the second workflow file, `CODEOWNERS`, the new ruleset, the removed bypass, and access for the second app. Then turn it on in this repository.

**Done when:**

- [ ] An issue goes from assignment to a pull request that krelbot approved, and the owner did nothing in between.
- [ ] An issue with a gap in it comes back as a question, and continues after an answer.
- [ ] The owner requests changes on a pull request, assigns the issue again, and the agent makes them.
- [ ] A run that fails, is cancelled or runs out of time hands the issue back.
- [ ] A comment from a stranger does not reach the agent, and an assignment by someone else starts nothing.
- [ ] An agent's pull request cannot merge without the owner's approval, and the agent's token can neither change the rulesets nor move `v1`.
- [ ] The agent's token cannot push to the branch of a pull request that the owner opened, and cannot merge any pull request.

## Not proven yet

- A request for `krelbot` from an app starts the review workflow.
- krelbot can review a draft, and an app can mark one as ready.
- An app can assign and unassign `krelbot`.
- The identity token's `actor_id` is the person who assigned the issue.
- GitHub asks the owner for the code owner's review on an app's pull request, and blocks merging without it.
- The new ruleset stops the app from pushing to other branches and from merging, and the owner can still do both.
- A continued Claude Code session accepts `--json-schema`. If not, each round starts a new session that reads the branch and the findings.
- Claude Code's editing tools work with `--restricted`, in a checkout that another user owns.
- Four hours and 1,000 requests are about right.

## For the owner to decide

1. **Should the owner approve every pull request from an agent?** The plan says yes. The alternative is to need the owner only for `.github/` and the dev container, as `CODEOWNERS` says now. krelbot's approval would then be enough to merge the rest.
2. **Should agents be unable to change workflows?** The plan says yes. The cost shows mostly in this repository, where some issues are about workflows.
3. **Does this close #12,** with agents on the owner's computer left to #26?
