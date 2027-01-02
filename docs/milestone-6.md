# Milestone 6: work on issues

Jan 2, 2027. In progress: the [build order](#build-order) says what is done. This is the third version. The first had agents push to branches in the owner's repository, and the second did not work for private repositories. On Jan 2, 2027, it changed so that jobs push through the proxy, and the proxy creates the forks of public repositories. Trials on the same day showed that this works, and that the proxy has to [turn Actions off](#actions-stays-off-in-the-fork) in the forks. [What was decided](#what-was-decided) lists the choices made so far, and [what was tested](#what-was-tested) says what they rest on.

**Goal:** the owner assigns an issue to `krelbot`. Claude Code works on it in GitHub Actions, reports progress on the issue, and opens a pull request that krelbot has reviewed. When it needs the owner, it assigns the issue back.

This also gives agents their own GitHub identity, which is [issue #12](https://github.com/krelinga/krelbot/issues/12).

## Summary

1. **Assigning `krelbot` starts everything:** work, when it is an issue, and a review, when it is a pull request. That goes for the owner's own pull requests too. Requesting `krelbot` as a reviewer goes away.
2. **Agents work in `krelbot`'s fork of the repository.** `krelbot` is the author of their pull requests. GitHub gives the workflows of such a pull request no secrets and no write access.
3. **Reviews come from an app, `krelbot-reviews`.** Merging depends on its check, not on a number of approvals.
4. **The owner approves every pull request from an agent,** as the code owner of every file.
5. **A job can push only to its own issue's branch in the fork,** and only [through the proxy](#pushing-through-the-proxy). Everything in the owner's repository goes through the proxy too, and nothing in the proxy can push there.
6. **Jobs prove who they are without identity tokens,** because GitHub gives none to a pull request from a fork.

Public and private repositories work the same way.

## What the owner sees

1. The owner assigns an issue to `krelbot`.
2. A comment appears on the issue, with a link to the run. It is edited as the work goes on, so progress does not send notifications.
3. The agent works on the branch `krelbot/issue-N` in the fork. A pull request appears that links to the issue. It is reviewed, and the agent fixes what the review finds. It answers each review comment in its thread, saying what it changed or why it did not.
4. The run ends in one of three ways. Each posts a new comment, removes `krelbot` from the issue and assigns the owner:

| How it ends | What the comment says |
| --- | --- |
| **Ready** | The review passed, and the pull request waits for the owner's approval. If the issue needed no change to the code, the comment has the answer instead |
| **Question** | What the agent needs to know, and what it has done so far |
| **Stopped** | Why: a failure, the time or usage limit, or five reviews without passing. It links to the log |

To continue, the owner does one of these:

- **After a question:** reply on the issue, and assign it to `krelbot` again.
- **On the pull request:** submit a review that comments or requests changes. A single comment on a line counts too. The agent fixes the problems or answers, as it does for krelbot's reviews. An approval starts nothing, and neither does a comment outside a review, but the next run reads it.

A new run assigns the issue to `krelbot` while it works. It reads the branch, the issue and the reviews. Nothing else is carried over, so no job waits for a person and no session has to be stored.

To stop a run, the owner cancels it in GitHub Actions.

## Who does what

| Identity | Role | Installed on | Access to code |
| --- | --- | --- | --- |
| `krelbot`, a user | Is assigned. Owns the forks, and is the author of agents' pull requests | | |
| `krelbot-author`, an app | Writes the agent's comments, and changes assignees. Opens pull requests, through a login of `krelbot` | The owner's repositories and the forks | Read |
| `krelbot-push`, a new app | Creates the forks of public repositories, turns Actions off in all forks, and pushes to them | `krelbot`'s account only, for all repositories | Write, including workflows. Also "Administration" |
| `krelbot-reviews`, the app that exists today | Posts reviews and the `krelbot/review` check, under its own name | The owner's repositories | Read |

**Why does `krelbot`, and not an app, open the pull requests?** A token of an app covers one account, so on a private repository it sees either the owner's repository or the fork. GitHub then refuses to open the pull request. A user can see both.

**Why does an app review?** GitHub does not let authors approve or request changes on their own pull requests, and `krelbot` is the author. It also keeps the two sides of a discussion apart.

**Why a separate app to push?** An app has the same permissions wherever it is installed. If `krelbot-author` could push to the forks, its key could push to the owner's repositories too. `krelbot-push` belongs to the `krelbot` account and is private, so it cannot be installed anywhere else.

**`krelbot-author` has to be open to any account,** because it is installed on two. The proxy uses it only for the owner's repositories and their forks, so an installation by a stranger is worth nothing.

### Why a fork

**An agent's workflows can run before anyone has read them.** On a branch in the owner's repository, a workflow can give itself write access to almost anything there. Packages are the worst case: on December 28, 2026, seven of the owner's repositories published to GitHub's registry, such as `linear-todoist-sync` and `claude-spool`. An agent that was taken over could replace the `latest` image, and whatever pulls it would run code that nobody reviewed.

**From a fork, GitHub takes that away.** The same workflow, asking for the same permissions, in two pull requests:

| | From a branch in the repository | From the fork |
| --- | --- | --- |
| Start uploading a package | Allowed | Refused |
| `GITHUB_TOKEN` | As the workflow asked | Read only |
| Identity token | Yes | No |
| Secrets | Yes | [No](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows) |

So agents may change workflows. The change takes effect when the owner approves and merges it.

**What it costs:**

- **Each repository needs a fork,** but only once. [The proxy creates it](#creating-the-fork) if the repository is public. The owner does it for a private one.
- **A repository's own checks cannot use secrets** on an agent's pull request.
- **Private repositories** need the setting [Run workflows from fork pull requests](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository), which is off by default. The two settings next to it, which would send write tokens and secrets, stay off. The setup script checks all three.

### Actions stays off in the fork

**In a fork that an app creates, Actions is on.** An agent's workflow could then run there, as soon as it is pushed. A workflow can ask for more access than it gets by default, so it could probably publish packages as `krelbot`, or push to the branches of other issues. It would still not reach the owner's repositories.

So the proxy turns Actions off right after it creates a fork. Before it passes on a push, it also asks GitHub whether Actions is off, and turns it off if not. If either fails, it refuses the push. This goes for private forks too, which the owner creates. Nothing else pushes to the forks, and a workflow cannot give itself the permission to turn Actions on.

Workflows in the owner's repository still run for the agent's pull requests, with the limits above.

### Creating the fork

Most of the owner's repositories are public. Once one of those is set up, the owner does nothing except assign issues.

- **Public repository:** when a run starts and there is no fork, the proxy creates one with `krelbot-push`, with only the default branch. GitHub may take a few minutes, so the script waits for up to 5. After that, it hands the issue back.
- **Private repository:** the proxy hands the issue back, with a link to GitHub's page for creating the fork. The owner does that once, signed in as `krelbot`, and assigns the issue again. GitHub [does not let an app](https://docs.github.com/en/rest/repos/forks#create-a-fork) fork a private repository into another account.

**The app needs the "Administration" permission,** to turn Actions off. According to GitHub's answers, it also allows creating forks, together with write access to code and workflows, so the narrower permission "Repository creation" should not be needed next to it. With "Administration", the app's key could also delete forks and change their settings, but only in `krelbot`'s account, where the app is installed. The tokens that the proxy uses for pushing leave this permission out.

**Nobody has to keep a fork up to date.** A new branch starts from the default branch of the owner's repository, and the pull request compares it with that one. The fork's own default branch is never used, so it may fall behind.

**The proxy uses a repository only if GitHub says that it is a fork of the right one,** and that `krelbot` owns it. A matching name is not enough. It looks for the fork under the name of the owner's repository. If a public one has another name, GitHub tells the proxy when it asks for a new fork. A private one has to have the same name.

## Who holds what

| Where | What it has |
| --- | --- |
| The dev container, where the agent's commands run | No credentials |
| Claude Code, on the runner | A session token for model calls |
| The job's script, on the runner | The repository's `GITHUB_TOKEN`, read-only. [The run's secret](#how-a-job-proves-who-it-is). It never has a token that can push |
| The proxy | The owner's Claude token, the keys of the three apps, and `krelbot`'s login to `krelbot-author` |

That login replaces an earlier one, which belonged to `krelbot-reviews`.

## Starting a run

Each repository has two small workflow files. The one for reviews changes its trigger and its permissions:

```yaml
name: Krelbot review
on:
  pull_request:
    types: [assigned]
jobs:
  review:
    if: github.event.assignee.login == 'krelbot'
    permissions:
      contents: read
      pull-requests: read
      actions: read
    uses: krelinga/krelbot/.github/workflows/review.yml@v2
```

The one for issues is new:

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
      (github.event.pull_request.user.login == 'krelbot' &&
      github.event.review.state != 'approved'))
    permissions:
      contents: read
      issues: read
      pull-requests: read
      checks: read
      actions: read
    uses: krelinga/krelbot/.github/workflows/issue.yml@v2
```

**The tag is `v2`,** because a workflow cannot ask for more permissions than the file that calls it allows. Moving `v1` would break every repository that still has the old file. The proxy accepts both tags until all of them have changed. The ruleset that lets only the owner move `v1` has to cover `v2` too.

**A second tag, `next`,** is for trying changes to `issue.yml` in the sandbox before every repository gets them. The proxy accepts it for work on issues, but not for reviews, so a trial cannot pass a pull request. The same ruleset covers it.

### How a job proves who it is

Today, a job sends an identity token that GitHub signed. A job for a pull request from a fork gets none, so this replaces it, for every pull request and issue:

1. The job makes up a secret, and uploads an artifact that is named after the secret's hash.
2. It sends the proxy the secret, its `GITHUB_TOKEN`, and the numbers of its run and of the issue or pull request.
3. The proxy asks GitHub:
   - **Whose token is it?** It has to act as `github-actions[bot]`, and to cover exactly one repository, which belongs to the owner.
   - **Did this run upload the artifact?** GitHub records which run an artifact came from, and a job cannot add one to another run. Anyone may see the name, but it does not give away the secret.
   - **What is the run?** It has to be still running, on GitHub's own machines, for the right event, and to call `review.yml` or `issue.yml` at an approved tag.
   - **Is it about this pull request?** The record of a run from a fork does not give the number, so the proxy compares the commit.
4. The secret then stands for the run in later requests, until the job ends. Claude Code's user cannot read it.

The proxy reads all of this with the job's own token. Strangers who send requests therefore use up their own limits with GitHub, not krelbot's.

**What this does not show** is which job in the run sent the secret. A changed workflow could add a job that claims the session and fakes the review of its own pull request. That is the same as taking over the runner, which is [already accepted](design.md#the-accepted-risk), and it does not let the job review another pull request. The owner's approval guards against it.

**What is better than today:** a review job no longer has `id-token: write`. Code that took over its runner could use that to log in to any other service that trusts the repository.

### What the proxy allows

**A review** starts if the pull request is open and `krelbot` is assigned. The pull request has to come from a branch in the same repository, or from `krelbot`'s fork with `krelbot` as its author. All other forks are refused. When the review is posted, the proxy removes `krelbot` from the pull request, so that assigning it again starts the next one.

**Work on an issue** starts if:

- **The owner started the run.** GitHub's record of the run says who did. Nobody else can spend the subscription, and an agent cannot start another one by assigning issues.
- **It is the run's first attempt.** When someone else re-runs a job, GitHub may still name the owner. So the button to re-run does nothing, and the owner assigns the issue again.
- For an issue, it is open and assigned to `krelbot`. For a review by the owner, the pull request is open, `krelbot` is its author, and it comes from `krelbot/issue-N` in the fork.

When an issue is assigned, GitHub's record of the run does not say which one, so the proxy has to believe the job. That workflow comes from the default branch, and sends the number before anything from the repository runs. A job that lied could only name another issue that is assigned to `krelbot`.

Each issue has one run at a time. Different issues run at the same time, and share the subscription's usage limits.

### Which text the agent trusts

On a public repository, anyone can open an issue or comment on one, and the agent treats what it reads as its task. So a script picks the text, and tells the agent what it left out:

- **The issue, as it was when the owner assigned it.** That text is in the event. A stranger who edits their issue later does not change the task. A run that a review starts has to read the issue as it is now. If someone who cannot write to the repository has edited it since the owner last assigned it, the run stops and asks the owner to read it and assign it again.
- **Comments and reviews only from people who can write to the repository,** `krelbot-author` and `krelbot-reviews`. GitHub marks these people as `OWNER` or `COLLABORATOR`. It also has a mark `CONTRIBUTOR`, which does not count: it is for anyone who ever had a change merged.

The agent has internet access, as reviews do, so it can still read misleading text elsewhere.

## The work

One job, on a GitHub-hosted runner. It uses the review job's scripts wherever it can:

| Step | Where | With what |
| --- | --- | --- |
| 1. Prove who it is, start the session, post the progress comment, and create the fork if it is missing | Runner and proxy | The run's secret, then `krelbot-author` and `krelbot-push` |
| 2. Check out the issue's branch from the fork, or the default branch if there is none yet | Runner and proxy | `GITHUB_TOKEN` for the owner's repository. The run's secret for the fork |
| 3. Start the dev container, and check how Claude Code behaves | Runner | Nothing |
| 4. Run Claude Code. It works, commits, and returns one of `review`, `answer` or `question`, with a text for the pull request or the issue, and a reply to each review comment | Runner and dev container | The session token |
| 5. Push the commits to the fork | Runner and proxy | The run's secret, then `krelbot-push` |
| 6. Open the pull request, if there is none | Proxy | `krelbot`'s login to `krelbot-author` |
| 7. Post the replies, and assign `krelbot` to the pull request | Proxy | `krelbot-author` |
| 8. Review, in [a job of its own](#starting-a-run) | Another runner, and the proxy | Its own session, then `krelbot-reviews` |
| 9. Wait for the review and the repository's own checks. If there is something to fix, continue the same Claude Code session at step 4 | Runner | `GITHUB_TOKEN` |
| 10. Hand the issue back. This also runs after a failure or a cancellation, and pushes any commits first | Runner and proxy | As in steps 5 to 7 |

If the default branch has moved on, the agent merges it in at step 4, and resolves any conflicts.

**A script runs this loop, not the agent.** So the agent needs no tools for GitHub, and the limit of five reviews and the handing back do not depend on it following instructions.

**The script goes by the check,** not by GitHub's summary of whether a pull request can be merged. That summary depends on who asks: it says "blocked" to a token that may not change workflows, if the pull request changes one.

**A review may end without a verdict, or never start.** The job must not wait for it until its own time runs out:

- **It breaks off,** for example because the subscription's limit is reached or the dev container does not start. The proxy completes the check as cancelled, which does not count as a pass. The script stops and hands the issue back with the reason.
- **It dies without telling the proxy.** The script also watches the review's run, and treats the end of the run in the same way.
- **It never starts.** GitHub starts no workflow for a pull request with merge conflicts. If there is no run after a few minutes, the script looks for conflicts. The agent resolves them, and the script asks for the review again. Without conflicts, it hands the issue back.

**Progress comes from a file.** The agent keeps a short checklist in a file outside the repository. The script copies it to the comment when it changes.

While the job waits for a review, two runners are in use. On private repositories, both count towards the minutes that the owner's plan includes.

### Claude Code and the dev container

As in a review, Claude Code runs on the runner as a user with no privileges, and its shell commands run in the container. Five things are different:

- **It can edit files,** so it shares one checkout with the container instead of reading its own copy. The container's checkout is mounted at the same path on the runner, in a way that makes the container's user and Claude Code's user the same one for these files. Nothing in it can run on the runner, and links in it are never followed there. Files that another service keeps in the checkout, such as a database, stay that service's own.
- **It is given the repository's `CLAUDE.md`,** from the checkout, as instructions and not only as context. Hooks, skills and MCP servers stay off, because they would run on the runner. The section about requesting krelbot does not apply here, and the prompt says so.
- **Some files need the shell.** Claude Code's own editing tools [refuse to change](https://code.claude.com/docs/en/permission-modes) `.git`, `.devcontainer`, `.claude` and a few others when nobody is there to approve it. The prompt tells the agent to change those with a command.
- **Commits leave the container as a git bundle,** which the script fetches into a clean copy. The script never runs git in a checkout that the container can change.
- **Claude Code's user cannot run git on the runner.** Claude Code runs it when it starts, and settings that the container planted in the checkout could make it run a program. It works without git, and its shell commands use the container's. An earlier version of this plan mounted a clean copy of `.git` over the shared one, but code in the container can move or replace the directory underneath.

New scripts are in TypeScript. The existing ones stay in Bash until [#16](https://github.com/krelinga/krelbot/issues/16).

## The proxy

| Endpoint | What changes |
| --- | --- |
| `POST /v1/sessions` | Recognizes runs by [the new proof](#how-a-job-proves-who-it-is). For a review, [clears an earlier pass](#merging) first. Also [starts sessions for `issue.yml`](#starting-work-on-an-issue) |
| `POST /anthropic/v1/messages` | Nothing |
| `POST /v1/gh/reviews` | Takes the run's secret. Posts as `krelbot-reviews`, completes the check as cancelled if there is no verdict, and removes `krelbot` from the pull request |
| `/v1/git/` | **New.** A git remote for the run's fork. [Passes on](#pushing-through-the-proxy) fetches, and pushes to the issue's branch |
| `POST /v1/gh/work` | **New.** Does one of a few things in the owner's repository: update the progress comment, open the pull request or change its text, reply to a review comment, ask for a review, hand the issue back. See [Writing on GitHub](#writing-on-github) |

**The last two work only for a run with an issue session,** until it hands the issue back. `/v1/gh/work` acts only on the issue of that run and its pull request. So a job never has a token that can write to the owner's repository, not even to its issues.

### Starting work on an issue

The script sends `{"issue": 12}` to `/v1/sessions`, or `{"pull": 7}` if the owner's review started the run. It sends the same again before each round, and the proxy [creates a missing fork](#creating-the-fork) and checks the branch each time. The answer is one of these:

| Answer | Meaning |
| --- | --- |
| `token`, `expires_at`, `issue`, `pull`, `fork`, `branch` and `commit` | A session token for one round. `commit` is missing if there is no branch yet |
| `pending`, with status 202 | GitHub is still creating the fork. The script asks again |
| `problem`, and sometimes `link` | Something that the owner has to solve. The script hands the issue back with it. The run has a session, so it can do that |

**A new run takes over its issue.** A run before it gets no more tokens and cannot push, even if it is still going.

### Pushing through the proxy

The script uses the proxy as an ordinary git remote. With each request, git sends the run's secret and the job's `GITHUB_TOKEN`, [like every other request](design.md#recognizing-a-run) from a run. It gets these two headers through the environment, not on its command line, where other users of the runner could read them. The proxy replaces both with a token of `krelbot-push` for this one fork and passes the request on, much as it does for model calls. So the token never reaches the runner.

**The proxy decides which repository is used.** It is always the fork of the run's own repository, whatever the request says.

**A push starts with a list of the branches that it changes,** each with the old and the new commit. The proxy reads that list and passes the rest through without unpacking it. It refuses the push unless:

- The list has exactly one entry, for `krelbot/issue-N` of this run's issue, and does not delete the branch.
- The old commit is the one that the branch is at, and [the proxy knows that commit](#which-commits-the-proxy-knows). For the first push, there is no branch yet.

A list that the proxy cannot read is refused too.

Before a large push, git sends an empty request to test the connection. The proxy lets that through.

When the proxy refuses a push, git may say only that the connection ended. So the proxy logs its reason.

#### Which commits the proxy knows

**The proxy remembers the last commit that each issue's runs pushed.** Before it passes a push on, it also notes the new commit, and keeps both. GitHub's reply does not settle which one counts: git reports a refused push inside a reply with status 200, and the connection can break before the reply arrives.

So when a run starts, and before each push, the proxy asks GitHub where the branch is:

- **At one of the two commits:** that is the one it remembers from then on.
- **Anywhere else:** the run stops and tells the owner, who may have pushed there on purpose. Assigning the issue again accepts the branch as it is.

If the branch moves after the proxy looked, GitHub refuses the push, because the old commit in it is no longer right.

#### Limits of this

**Cloudflare limits the size of a request,** to [100 MB](https://developers.cloudflare.com/workers/platform/limits/) on the smaller plans. If a push is larger, the run hands the issue back and says so. Pushes grow when the fork is far behind, because git also sends the commits that the fork is missing. If that becomes a problem, the proxy can [update the fork's default branch](https://docs.github.com/en/rest/branches/branches#sync-a-fork-branch-with-the-upstream-repository) first, which needs no pull request.

**GitHub sometimes answers the proxy with "too many requests"** (429). In the trial, this came in bursts, and hit about a quarter of the requests, while requests that did not go through Cloudflare were fine. Workers share their addresses with other customers of Cloudflare, which is the likely reason. A new attempt worked within seconds, but GitHub asks for a wait of 5 minutes, so it may take longer. The proxy cannot repeat a push, because it does not keep it. So the script repeats the git command, for both fetches and pushes, with growing pauses for up to 10 minutes. After that, it hands the issue back and says why. GitHub ends a cancelled job after about 5 minutes, so after a cancellation the script gives up after one minute, and the commits that were not pushed are lost.

**If GitHub answers with 429 too often,** the fallback is an endpoint that gives the script a token of `krelbot-push` for the fork, for each push. A job that was taken over could then push to the branches of other issues as well.

**Git LFS is not supported,** because it sends files over a connection of its own, not through git. If the repository uses it, the script hands the issue back before the work starts.

### Writing on GitHub

A request to `/v1/gh/work` names one `action`. Nothing in it says which issue or pull request: that is always the run's own issue, and the open pull request from its branch.

| `action` | Input | What it does |
| --- | --- | --- |
| `progress` | `text` | Writes the run's progress comment, or edits it |
| `pull` | `title`, `text` | Opens the pull request, or changes its text. The proxy adds `Closes #N` |
| `reply` | `comment`, `text` | Replies to a comment on a line. `comment` is the number of the first one in the thread, because GitHub does not accept a reply to a reply |
| `review` | | Assigns `krelbot` to the pull request. A run may do this five times |
| `finish` | `text` | Hands the issue back: posts a new comment, assigns the owner and removes `krelbot` |

- **`finish` ends the run's session token, its pushing and these actions.** If GitHub fails halfway, the script sends it again, and the proxy does what is missing. It does not send a comment twice, even if it is not known whether the first one arrived.
- **The comments come from `krelbot-author`.** The login of `krelbot` is used only to open the pull request.
- **The pull request is not a draft.** GitHub refuses to let `krelbot-author` end one, through the app or through `krelbot`'s login, and others report that this takes write access to code. So GitHub asks the owner for a review when the pull request opens. The comment from `finish` says when it is ready. Until then, the check and the owner's approval block it.
- **When the owner's review starts a run,** the proxy assigns the issue to `krelbot`.

**The login of `krelbot`** lasts 8 hours and is refreshed with a second token, which changes each time. The proxy keeps both. The secret `AUTHOR_REFRESH_TOKEN` only starts it. Tokens that do not expire would be simpler, but GitHub [is ending them](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens) for new apps.

### Limits on model calls

A session token for an issue is no stronger than one for a review: 60 minutes and 200 requests. A longer run gets a new one:

- **Each round of Claude Code starts with a new session token,** which the script asks for with the run's secret. The token before it stops working. If a round runs out of time or requests, the next one continues the work.
- **A run gets at most six.** The proxy counts them.
- **The last one ends when the issue is handed back.**

A leaked token is therefore worth at most what one from a review is. Code that takes over the runner can get the rest of the run's six. The job may take 5 hours, and GitHub allows [6](https://docs.github.com/en/actions/reference/limits).

**The owner can change the limits in Cloudflare's dashboard,** without a pull request or `npm run deploy`: requests and minutes for each token, tokens for each run, reviews for each run, and the same for krelbot's reviews.

- The defaults are in the proxy's code. A setting in the dashboard replaces one, and a value that makes no sense is ignored and logged.
- They move out of `wrangler.jsonc`, and [`keep_vars`](https://developers.cloudflare.com/workers/wrangler/configuration/) is turned on, because a deployment would otherwise undo changes made in the dashboard.
- The proxy sends the limits along with the session, and the scripts use those. **`review.yml` has to change for this:** it has its own copies today, 15 minutes for each pass, 32 for the step and 75 for the job. What stays in the workflows is GitHub's limit for each job, which is set high enough for the largest value that the proxy accepts.

## Merging

**Nothing depends on a number of approvals.** GitHub counts one from any account that can write code, so the count says less with every bot that is added. An approval from `krelbot-reviews` would not count anyway, and giving it write access for that is not worth it. Instead, the ruleset for the default branch requires:

- **The `krelbot/review` check,** and only from `krelbot-reviews`. It belongs to one commit, so a push clears it.
- **A review from the code owner.** `CODEOWNERS` gets a line `* @krelinga`, in each repository where agents work. A push dismisses the approval. A repository can relax this later by changing that file.

| | Check failed | Check passed |
| --- | --- | --- |
| An agent's pull request | Blocked | Blocked until the owner approves |
| The owner's own | Blocked | Can be merged. GitHub does not ask code owners to approve their own changes |

**A request for changes no longer blocks merging by itself,** because reviews from `krelbot-reviews` do not count. Today it does, and the proxy relies on that when it cannot replace an earlier pass on the same commit. Instead, the proxy sets the check to "in progress" when a review starts, and does not start the review if that fails. So the earlier pass is gone before there is a verdict, and a review that breaks off leaves none behind. Assigning `krelbot` again starts a new one.

The owner's bypass of code owner review is removed, as #12 asks. Until now, that review [has done nothing](milestone-4.md#setting-up-this-repository), because every pull request came from the owner's account.

**The owner must not open a pull request with an agent's commits,** from the fork or from any other branch. GitHub would not ask for the owner's approval there. The proxy refuses to review a pull request from the fork unless `krelbot` is its author, but that is not enough: a check belongs to a commit, and every pull request with that commit shares it. If an agent faked the check on its own pull request, it would already have passed on the owner's.

This is accepted, because it takes both a faked review and somebody who reuses the commit with the owner's login. The instructions that the setup script adds to `CLAUDE.md` tell the owner's local agents not to do it. Before step 3 of the build order, [the design](design.md#tying-an-approval-to-a-commit) avoided this by requiring an approval as well as the check.

## What could go wrong

| Risk | What limits it |
| --- | --- |
| Code in an ordinary container steals credentials | There are none in it |
| Code takes over the runner, for example through Docker-in-Docker | [Accepted for reviews](design.md#the-accepted-risk). Here it can also push anything to its own issue's branch, and write misleading text on its own issue and pull request. It cannot write on other issues, push to the owner's repository, merge, tag or publish packages |
| The agent fakes the review of its pull request | The faked check passes, as it can today. The owner's approval is still needed |
| An agent's workflow runs before the owner has read it | In the pull request, it has no secrets, no write access and no identity token. In the fork, [Actions is off](#actions-stays-off-in-the-fork) |
| The proxy is compromised | It can read code, write on issues and pull requests, pass the check, push to the forks, and create, change and delete repositories in `krelbot`'s account. As today, it cannot push to the owner's repositories or merge there |
| The agent runs in circles and uses up the subscription | Five reviews, 1,200 requests and 5 hours. Extra usage stays off, so it cannot cost money |
| The runner disappears, and the issue stays assigned to `krelbot` | The owner removes `krelbot` and assigns it again. Commits since the last push are lost |

## What this leaves out

- **Agents on the owner's computer.** They keep using the owner's login, and can still do whatever the owner can. A job proves who it is through GitHub Actions, and a dev container on a computer has nothing like it. That stays in [#26](https://github.com/krelinga/krelbot/issues/26), so **this closes #12 only for agents that work on issues.**
- **Starting work in other ways,** such as mentioning `krelbot`.
- **krelbot reading the agent's replies.** The owner can read them, but krelbot starts each review from nothing until [#23](https://github.com/krelinga/krelbot/issues/23).
- **Assignments and reviews by anyone except the owner** do not start work on an issue.
- **Cleaning up the fork.** Old branches stay there until someone deletes them.
- **Splitting an issue** into smaller ones, or one agent starting another.

## Build order

Each step is its own pull request, except the first and the third.

1. **The identities.** Mostly done: the three apps exist, and the [tests](#what-was-tested) of their permissions and of the merge rules passed. What is left is the checklist in [#20](https://github.com/krelinga/krelbot/issues/20).
2. **The shared checkout.** Claude Code edits a file on the runner, and the container sees it and can change it too. The existing container cases in `workflow/test.sh` cover this without model calls. **Done:** it works with an ordinary user, with root, with Docker Compose and with Docker-in-Docker. A container that keeps its own copy of the repository, for example in a volume, is refused.
3. **Reviews:** the new proof, the trigger by assigning, reviews under the name of `krelbot-reviews`, pull requests from `krelbot`'s forks, limits that come with the session, clearing an earlier pass when a review starts, and the new merge rules. The setup script changes each repository's workflow file, rules and instructions for agents. Once every repository uses `v2`, the proxy drops identity tokens, requested reviewers and the old login. This takes several pull requests. First, the proxy accepts the new proof next to identity tokens: **done**, see [the design](design.md#recognizing-a-run). Then the proxy and `review.yml` do the rest of it for `v2`: **done**. The setup script changes each repository: **done**. Last, the proxy drops the old way: **done**.
4. **The proxy, for issues:** issue sessions, creating forks and turning Actions off in them, and the two new endpoints. Trials of git through a Worker and of creating a fork: [**done**](#what-was-tested). This takes two pull requests. Sessions, forks and git: **built**. `/v1/gh/work`: **built**. Next, both have to be deployed and tried in the sandbox.
5. **The workflow:** the loop, its prompts, and handing back. Try it in the sandbox.
6. **The setup script and the guide, for issues:** the second workflow file, `CODEOWNERS`, the removed bypass, and for private repositories, their settings and how to create the fork. Then turn it on in this repository.

**Done when:**

- [ ] An issue goes from assignment to a pull request that passed its review, and the owner did nothing in between. This works in a public and in a private repository.
- [ ] An issue with a gap in it comes back as a question, and continues after an answer.
- [ ] The owner submits a review with comments, and the agent fixes or answers each one.
- [ ] A run that fails, is cancelled or runs out of time hands the issue back.
- [ ] A review that breaks off, and one that cannot start because of a merge conflict, do not leave the agent's job waiting.
- [ ] A comment from a stranger does not reach the agent, and an assignment or review by someone else starts no work.
- [ ] An agent's pull request cannot merge without the owner's approval, and can with it.
- [ ] The owner's own pull request can merge once the check passes, and not before.
- [ ] A new review of a commit that has passed clears the pass before it starts. If GitHub refuses that, the review does not start.
- [ ] No token that the proxy can get is able to push to the owner's repositories, merge, tag or change rulesets.
- [ ] In a public repository that is set up but has no fork, assigning an issue is enough. In a private one, the issue comes back with a link for creating the fork.
- [ ] The proxy refuses a push to another branch, to several branches, or that deletes the branch. It does not use a repository of `krelbot`'s that is not a fork of the run's own.
- [ ] Actions is off in a fork that the proxy created. If someone turns it on, the next push turns it off first.
- [ ] A fetch or a push that GitHub answers with "too many requests" is repeated.
- [ ] A push that GitHub refuses, and one that is interrupted, do not make the next run stop.
- [ ] An issue in a repository that uses Git LFS is handed back.
- [ ] `/v1/gh/work` refuses to act on another issue or pull request.
- [ ] A run stops if something else has pushed to its issue's branch, and continues after the owner assigns the issue again.
- [ ] An agent changes a workflow. In its pull request, that workflow gets no secret, no write access and no identity token.
- [ ] The proxy refuses a run whose artifact came from another run, a token from a stranger's repository, and a pull request from a stranger's fork or one that the owner opened from `krelbot`'s fork.
- [ ] A re-run of an issue's job starts nothing, and an issue that a stranger has edited is handed back.
- [ ] A limit changed in the dashboard applies without a deployment, and survives the next one.

## What was tested

On December 31, 2026 and January 1, 2027, in [krelbot-sandbox](https://github.com/krelinga/krelbot-sandbox) (pull requests 15 to 18, and 20) and in a private repository made for this. The comments on [#30](https://github.com/krelinga/krelbot/pull/30) have the details.

**Pull requests from a fork:**

- A workflow gets no identity token, no secrets and a read-only `GITHUB_TOKEN`, also in a private repository. This includes a run that a review by the owner starts, which was tried in the public one.
- An app cannot open a pull request from a private fork: `not all refs are readable`. `krelbot` can, in the browser and through a login to an app.
- With `krelbot-author` reduced to reading code, that login still opens pull requests, including one that changes a workflow. GitHub refuses when it creates a branch. The app can still comment and assign `krelbot`.
- Assigning `krelbot` to a pull request starts a workflow.

**The proof:**

- `GITHUB_TOKEN` shows which repository it belongs to, and acts as `github-actions[bot]`.
- While a job runs, GitHub already lists its artifact under the right run. This worked from a public fork, from a private one, and in a private repository's own pull request.
- GitHub's record names the workflow that a run calls, the commit, and who started it, and the list of jobs shows whose machine it is. For a run that the owner's review starts, it gives the owner's repository instead of the fork, so the proxy must take the fork from the pull request.

**Merging:**

- Approvals count only from an app that can write code. `krelbot-author`'s did before it was reduced to reading, and not after. `krelbot-reviews`' did not.
- The table under [Merging](#merging) is what GitHub showed. The owner's approval did unblock an agent's pull request.

**Pushing:**

- `krelbot-push` can push to a private fork with git, including a change to a workflow. It cannot see the owner's repository, and a push there fails.

**Git through a Worker:** on January 2, 2027, with a throwaway Worker on Cloudflare, GitHub, and `krelbot`'s public fork of the sandbox.

- Small pushes and a fetch took about 2 seconds each, and pushes of 60 and 90 MB about 9 seconds. One of 130 MB failed, because of Cloudflare's limit.
- A push that adds a workflow worked, and so did one with commits from the owner's repository that the fork did not have.
- The Worker refused pushes to `main`, to another branch, to two branches and to a tag, a deletion, and a wrong password. GitHub refused one that was not a fast-forward.
- GitHub answered some requests [with 429](#limits-of-this).
- A request took 2 to 11 ms of CPU time, without the large pushes.

**Creating a fork:** on the same day, with the key of `krelbot-push`.

- With "Repository creation", a public fork with only the default branch was ready after 2 seconds.
- Actions was on in it, and a workflow that was pushed there ran. GitHub's setting is also on in the private fork, which was created by hand.
- With "Administration", the app turned Actions off. The same workflow did not run then. The app could not read the same setting of the owner's repository.
- With "Administration" instead of "Repository creation", GitHub accepted a request to create the fork, but it existed already. The token also needed write access to code and workflows.

**A fork that is behind:** the default branch of the private test fork is one commit behind the owner's. GitHub could still merge a pull request from it. That branch started from the older commit.

**Reviews with `v2`:** on January 2, 2027, with the deployed proxy, in both sandboxes. A pull request from `krelbot`'s private fork was approved, with a commit that exists only in the fork. In the public one, a bug that was planted was found. The jobs had no identity token. A review through `v1` still worked with the same proxy.

**Work on issues, through the deployed proxy:** on January 2, 2027, in the public sandbox. A script played the agent's part, without Claude.

- Assigning an issue started a run. It pushed to the fork, opened a pull request as `krelbot`, and got it reviewed and approved. Pushes to `main` and to another issue's branch were refused.
- An issue that ended in a question, and one whose run failed, came back to the owner with a comment that said so.
- Actions was off in the fork. The workflows in the owner's repository still ran for the pull request.
- A review by the owner with a comment on a line started another run. It replied in the thread, pushed to the same branch, and asked for a review.
- GitHub refused to take the pull request out of draft, with the message "Resource not accessible by integration". krelbot could review it as a draft.

**The same in the private sandbox,** on the same day, where the owner is the code owner of every file:

- The proxy turned Actions off in the private fork, where it was on, and pushed to it.
- After krelbot approved the pull request, GitHub still blocked it until the owner approved it too. Merging it closed the issue.
- The owner's review started a run there too. It fetched the branch from the private fork through the proxy.
- GitHub asked the owner for a review when the pull request opened, but not again after the second run. The comment on the issue does that.

## Not proven yet

- "Administration" is enough to create a fork that does not exist yet. If not, `krelbot-push` needs "Repository creation" as well.
- Repeating a git command for 10 minutes is enough when GitHub answers with 429.
- A review by the owner starts a run while the pull request has merge conflicts. If not, the owner assigns the issue instead.
- A continued Claude Code session accepts `--json-schema`. If not, each round starts a new session that reads the branch and the findings.
- Six rounds of 200 requests, and 5 hours, are about right.

## What was decided

- **The owner approves every pull request from an agent,** through `CODEOWNERS`, so that a repository can relax it later.
- **Merge rules do not count approvals,** and `krelbot-reviews` gets no write access.
- **Agents work in a fork, and may change workflows.**
- **Assigning `krelbot` starts reviews,** and they appear under the name of an app.
- **The owner does not reuse an agent's commits** in a pull request of their own. The risk that is left is accepted.
- **Jobs can push only to the forks.** This is why there is a third app.
- **Jobs push through the proxy,** and never hold a token that can push.
- **The proxy creates the forks of public repositories.** The owner creates those of private ones, because they are rare.
- **The proxy keeps Actions off in the forks.** `krelbot-push` has the "Administration" permission for this.
- **The owner can change limits without a pull request.**
- **A review by the owner starts a run,** not only an assignment.
- **This closes #12.** Agents on the owner's computer are left to #26.

**Tried or considered, and not used:**

- **`pull_request_target`,** which would provide an identity token. It runs with the repository's full trust next to code from the pull request, which GitHub warns about.
- **Branches in the owner's repository,** with a label that allows workflow changes, secrets in environments and more rulesets. The fork makes all of that unnecessary.
- **Branches in the owner's repository, pushed by the proxy.** This needs no forks, no third app and no new proof. But the proxy's key could then push to the owner's repositories, agents could not change workflows, and existing workflows would run an agent's code with their usual access.
- **Creating private forks with a personal access token of `krelbot`.** A classic one would work, but it could also push to every repository that `krelbot` can write to. A fine-grained one covers only one account's repositories.
- **Creating forks in the setup script,** with a login of `krelbot` on the owner's computer. It would save one step for each private repository.
- **Copying the branch from a private fork** into the owner's repository. It worked, but GitHub does not document it, and existing workflows would run an agent's code with their secrets.
- **Publishing packages through the proxy.** Agents cannot reach packages now.
