# Krelbot code review bot: design

Dec 27, 2026

## Summary

Requesting `krelbot` as a reviewer on a pull request starts a GitHub Actions job in that repository. The job runs Claude Code, which builds and tests the change in the repository’s dev container. Krelbot then either approves the PR or formally requests changes, with inline comments. It [approves only PRs that target the default branch](#which-pull-requests-can-be-approved). It serves only the owner’s own repositories.

A small proxy holds every long-lived credential. Jobs prove who they are with GitHub’s short-lived OIDC identity token, so reviewed repositories store no secrets.

Four decisions shape the rest of the design:

- **Post reviews as the `krelbot` user, through the GitHub App.** The machine user authorizes the app once, and the proxy acts on its behalf.
- **Run the proxy on Cloudflare Workers, using the owner’s Claude subscription.** There is no server to maintain and no per-token bill, but reviews count against the subscription’s usage limits.
- **Keep credentials away from the PR’s code.** The dev container, where that code runs, gets none. Claude Code gets only a capped, single-run token for model calls. The job itself can post only its own review, through the proxy.
- **Keep Claude Code out of the dev container.** It runs beside the container, and only its shell commands run inside. [Milestone 4](milestone-4.md) has the reasons.

## Goals and non-goals

Goals for the first version:

- Adding a repository takes a few minutes: run a script, accept an invitation as `krelbot`, give the app access, have krelbot review one pull request and merge it, and run the script again to turn on the rulesets. [Milestone 5](milestone-5.md) builds the script.
- Reviews can build the code and run its tests, in the project’s own dev container. Any config works, including one that uses Docker-in-Docker.
- Re-requesting a review after a push produces a fresh review of the new commit.
- Credentials are rotated in one place.

Not in the first version:

- PRs from forks. GitHub [withholds secrets and gives a read-only token](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows) to those runs, and their code is untrusted.
- Repositories without a dev container.
- Pushing fixes, merging PRs, or replying in comment threads.
- Issue and Discussion bots. The proxy’s identity and session handling should be reusable for them later.

## Architecture

This repository holds two deliverables: a reusable GitHub Actions workflow and the proxy service.

```mermaid
flowchart LR
  subgraph runner[GitHub Actions runner]
    start["<b>Start the session</b><br/>Proves which PR this run is for<br/>and gets a session token"]
    claude["<b>Claude Code</b><br/>Reviews the PR, as a user<br/>with no privileges<br/>Holds only the session token"]
    container["<b>Dev container</b><br/>Runs the PR’s code and tests<br/>Holds no credentials"]
      submit["<b>Submit the result</b><br/>Checks the findings file and<br/>sends it to the proxy"]
    start --> claude --> submit
    claude <-- shell commands --> container
  end
  proxy["<b>Krelbot proxy</b><br/>Verifies the run<br/>Holds credentials<br/>Caps usage<br/>Limits approvals"]
  start -- OIDC token --> proxy
  claude -- model calls --> proxy
  submit -- findings --> proxy
  proxy --> anthropic["<b>Anthropic</b><br/>runs model"]
  proxy --> github["<b>GitHub</b><br/>shows review"]
```

*Only the proxy holds long-lived credentials. The path of one review, from runner to posted result.*

Everything inside the dev container is treated as untrusted, because the PR’s own code runs there. The parts outside it handle identity, the review and posting. A dev container that gets control of the runner can reach those too; see [the accepted risk](#the-accepted-risk).

## Reviews by assignment

**Krelbot is moving to a new way to start and post reviews,** so that agents can work [in a fork](milestone-6.md). The tag `v1` of `review.yml` has the old way, which the rest of this document describes. The tag `v2` has the new one, and the setup script [switches repositories](setup.md#switching-a-repository-from-v1) to it. The proxy supports both until every repository has changed, and then the old one goes away, here too. What is different:

| | `v1` | `v2` |
| --- | --- | --- |
| A review starts when `krelbot` is | Requested as a reviewer | Assigned |
| The job proves who it is with | An OIDC token | [A secret and an artifact](#runs-without-an-identity-token) |
| Reviews come from | `krelbot`, through the app | The app `krelbot-reviews` itself |
| Pull requests from a fork | Refused | Accepted from `krelbot`’s fork, if `krelbot` is the author |
| The `krelbot/review` check | Set when the verdict is posted | In progress from the start of the session |
| What merging depends on | An approval and the check | [The check, and the code owner](milestone-6.md#merging) |

- **The check is cleared before a review starts.** If that fails, the review does not start, so an earlier pass on the same commit never outlasts a later review. GitHub does not reopen a completed check, so each review makes a new one, and the newest counts.
- **Without a verdict, the check ends as `cancelled`,** which does not count as a pass. That goes for a review that failed, one whose pull request changed, one that GitHub did not accept, and a stacked PR without blocking findings. If the runner disappears, the check stays in progress, which is not a pass either.
- **An approval is not withdrawn** if the pull request changes at the same moment. It does not count towards merging, and the check does not pass.
- **The ruleset requires no approval,** because GitHub does not count the app’s. The check is what blocks, and a request for changes alone does not.
- **After a review, the proxy unassigns `krelbot`,** so that assigning it again starts the next one.
- **Assigning it again during a review** cancels the running job. That job tells the proxy, which ends its check and posts nothing. The new job waits for this.
- **A push between the assignment and the start of the review** makes the proxy refuse, because the run is for the older commit.

The app needs no login for this. The proxy signs in with the app’s private key, and gets a token for one repository that can only write reviews and checks.

## Trigger and GitHub identity

The machine user and the GitHub App do different jobs, and the design needs both. The user is what people pick in the Reviewers menu. The app supplies narrow, short-lived permissions.

### Trigger

Each reviewed repository commits this file:

```yaml
name: Krelbot review
on:
  pull_request:
    types: [review_requested]
jobs:
  review:
    if: github.event.requested_reviewer.login == 'krelbot'
    permissions:
      contents: read
      pull-requests: read
      id-token: write
    uses: krelinga/krelbot/.github/workflows/review.yml@v1
```

The review logic lives in the reusable workflow in this repository, so improvements reach every repository without edits there. Keep this repository public so that both public and private repositories can call it. It does not use `pull-requests: read` yet. That is for reading earlier review threads, and a repository would otherwise have to change its file when krelbot starts to.

GitHub does not run `pull_request` workflows while a PR has merge conflicts, so a request on a conflicted PR does nothing until it is resolved and re-requested.

### Who the review comes from

| Option | Review appears as | Trade-off |
| --- | --- | --- |
| App installation token | The app’s bot account | Simple, but `krelbot`’s own review request would stay pending |
| Personal access token for `krelbot` | `krelbot` | Simple, but long-lived and broader than needed |
| App acting on behalf of `krelbot` (recommended) | `krelbot`, with the app’s badge | Limited to what both the app and the user can do; the proxy must store a rotating token |

GitHub [attributes on-behalf-of actions to the user](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-with-a-github-app-on-behalf-of-a-user), and the [create-review endpoint accepts these tokens](https://docs.github.com/en/rest/authentication/endpoints-available-for-github-app-user-access-tokens). The app needs Contents read, Pull requests write and Checks write.

[Access tokens last 8 hours and refresh tokens 6 months](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens). Each refresh invalidates the previous pair, so the proxy needs durable storage and must refresh one at a time.

Make the app private, so it can only be installed on the owner’s account. [Milestone 1](milestone-1.md) confirmed with a test PR that `krelbot` can authorize a private app it does not own, that its reviews clear the pending request, and that its approval counts toward a required approval.

## Review workflow

The reusable workflow is one job on a GitHub-hosted runner.

1. **Start a session.** Request an OIDC token and exchange it at the proxy for a session token tied to this repository, PR and commit.
2. **Check out** the commit the proxy returned twice, with full history, without leaving the GitHub token in the git config. One checkout is for the reviewer to read, the other for the dev container to change.
3. **Gather context** on the runner: PR description, diff, and the base branch’s `CLAUDE.md`. Existing review threads are not read yet.
4. **Install Claude Code.**
5. **Start the dev container** from the PR’s own config, with the `devcontainer` CLI, and run its setup commands. The CLI gets a clean environment, because a config can copy the runner’s variables into the container, including those for requesting identity tokens. Then **check how Claude Code behaves** with it. The review starts only if the check passes.
6. **Run Claude Code** on the runner, as a user with no privileges, with `ANTHROPIC_BASE_URL` set to the proxy and `CLAUDE_CODE_OAUTH_TOKEN` set to the session token (NOT a real claude code oauth token).
7. **Submit** the findings to the proxy, using a new OIDC token. The proxy posts the review. If an earlier step failed, it posts a comment saying so.

The workflow is `.github/workflows/review.yml`. Its scripts are in `workflow/`, and the review itself is in `review/`. They come from this repository, at the workflow’s own commit, never from the PR. The proxy trusts whatever workflow the `v1` tag points to, so a ruleset lets only the owner move that tag.

A newer request for the same PR cancels the older run.

### Running Claude Code

Claude Code runs non-interactively and returns JSON that matches a fixed schema. A PR can edit its own `CLAUDE.md`, hooks and settings, so the reviewer must not load them:

- `--safe-mode` turns off the checkout’s `CLAUDE.md`, hooks, skills and MCP servers. The base branch’s `CLAUDE.md`, gathered on the runner, is passed in as context instead, so the PR cannot rewrite its own review instructions.
- `--restricted` skips the project’s settings files, and keeps the file tools inside the checkout and the directory that holds the diff.
- `--json-schema` fixes the output format, and `--max-budget-usd` stops a runaway review.

**Shell commands run in the dev container.** `CLAUDE_CODE_SHELL_PREFIX` passes each one to a wrapper script, which sends it there. That setting is meant for logging, so nothing depends on it alone: Claude Code’s user has no `sudo`, Docker access or identity token, and its file tools can read only the checkout and the diff. [Milestone 4](milestone-4.md#claude-code-on-the-runner) has the details.

**The diff is made on the runner,** because the PR’s code could replace `git` in the container. It ignores settings in the PR that could hide a change: `.gitattributes` can make git report a changed script as a binary file, and `.gitmodules` can make it leave out submodules. Each line shows its number in the new file, so that comments land on the right lines.

**Claude Code’s version is not pinned.** It changes too often for that. Each run installs the newest release with `apt`, from [Anthropic’s signed repository](https://code.claude.com/docs/en/setup#install-with-linux-package-managers), and first checks that it still behaves as krelbot needs, using a stand-in for Anthropic and no model calls. If not, there is no review, and krelbot posts a comment that names the version and the failed check. The owner can then set an older version in the workflow and move the `v1` tag to that commit. After that, request `krelbot` again; GitHub’s button to re-run a job would use the old workflow.

### Permission checks

Claude Code allows the reviewer every shell command, except a few that it always checks. Nobody is there to approve a command, so it refuses those: writes inside `.git` or to its own settings, and deletions that look dangerous. The prompt tells the reviewer to put a refused command in a script, which is not checked. No evaluation has needed that yet, so it is not known how well the reviewer follows it.

This is as good as turning the checks off, which milestone 2 did after they refused harmless test commands and a change was approved that had only been read. In a test of 45 ordinary commands, only two were refused that would have run with the checks off. In return, `--restricted` limits what the file tools can read, and it does not work with the checks off. Another setting, `blockReadsOutsideWorkingDirectories`, does, but it refused 15 of the first 20 commands.

The checks are not what keeps this safe. The PR’s own code already runs in the dev container, whatever the reviewer is allowed to do. Safety comes from what surrounds the reviewer:

- Its shell commands run in the container, which holds no credentials.
- It runs as a user with no privileges, whose only credential is the session token. That token allows only model calls, for one run.
- It gets only the shell and file-reading tools, and those can read only the checkout and the diff.
- The runner is discarded after the job.
- The proxy, not the reviewer, decides what is posted to GitHub.

This has two consequences:

- **Never run a review where there is something to protect.** A dev container config can take over the machine it runs on. That rules out self-hosted runners and a developer’s own machine. The evaluation in `review/` is an exception, and covers only test cases we wrote ourselves.
- **The container has internet access**, so a malicious PR could send a private repository’s code elsewhere. Its author can already read that code, but a prompt injection hidden in a dependency could do the same. Limiting the container’s network access would close this, and is left for later.

### Making the review adversarial

1. **Find.** Assume the change is broken and look for how: wrong results, missed edge cases, security holes, missing tests. Run code to check suspicions.
2. **Refute.** A second pass with fresh context tries to disprove each finding. Only findings with a concrete failure scenario survive.
3. **Decide.** Fixed rules turn the surviving findings into a verdict, so the model does not choose the verdict directly.

| Result | What krelbot posts |
| --- | --- |
| No blocking findings, and the PR targets the default branch | Approval, with a short summary of what was checked |
| No blocking findings, and it targets another branch | A comment with the same summary, which says that it is not an approval |
| One or more blocking findings | Formal request for changes, with a comment on each affected line |
| Review failed or hit a usage limit | A comment saying so, never a verdict |
| New commits arrived during the review, or the PR’s target branch changed | Comments marked with the reviewed commit, never a verdict. If a push arrives in the instant before an approval, krelbot tries to withdraw it with a request for changes. Where the [`krelbot/review` check](#tying-an-approval-to-a-commit) is not required, auto-merge can act first, so leave it off there |

Style nits are left out. A finding that does not map to a line in the diff goes in the review summary, because GitHub can reject the whole review over one bad line reference. The runner works out which lines those are. If GitHub still rejects the review, the proxy puts every finding in the summary.

### Which pull requests can be approved

Krelbot reviews a PR whatever branch it targets, so stacked PRs get reviews too. It approves only those that target the default branch. Otherwise, changes that krelbot has not reviewed could reach `main` by accident:

1. PR B is stacked on branch A, and krelbot starts to review B’s own changes.
2. Meanwhile, someone amends A and force-pushes it. B still contains A’s old commit, which now counts as one of B’s changes.
3. Krelbot approves B. The proxy sees the same latest commit and the same target name as before.
4. B is moved to `main`. Its diff is the same as when it was approved, so GitHub has no reason to dismiss the approval.

This cannot happen when the target is the default branch, as long as nobody can force-push to it, so each repository’s ruleset must block that. The cost is one more review for each stacked PR, once it targets the default branch. It would often be needed anyway, because GitHub dismisses an approval when the diff changes.

### Tying an approval to a commit

GitHub records which commit a review was for, but its docs do not say that an approval counts only for that commit. A push that lands just before an approval could be merged without being reviewed. Withdrawing the approval afterwards can fail, or come too late.

A check does not have this problem: it belongs to one commit, and a [required check must pass on the latest one](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks). So the proxy also posts a `krelbot/review` check on the commit it reviewed, and repositories require that check before merging. It passes when krelbot approves and fails when krelbot requests changes. If there is no verdict, the check is left alone. The proxy clears an earlier pass before it posts a verdict and sets a new one last, so a failure along the way leaves the commit without a pass. If it cannot clear the earlier pass, it posts no approval, but it still posts a request for changes. The check is normally in progress for only a few seconds; if it stays that way, re-request `krelbot`.

- Each repository’s ruleset must accept the check only from krelbot’s app. Otherwise, anyone with write access can satisfy the rule with a commit status of the same name.
- It has to be a check, not a commit status. In [a test on a sandbox repository](https://github.com/krelinga/krelbot-sandbox/pull/2), GitHub credited checks posted on behalf of `krelbot` to the app, and the rule accepted them. It did not accept statuses posted the same way. The owner’s `gh` login could neither create nor change the app’s check. The same test showed why the check is needed: with dismissal of stale approvals turned off, an approval still counted after later pushes.
- **The rule trusts the app, not only `krelbot`.** The app’s client ID is public, so while device flow is turned on, another collaborator can probably log in through the app and post a passing check as themselves. Turn device flow off whenever `krelbot` is not logging in; refreshing its tokens still works. With it off, a login needs a client secret, and the app has none.
- Require the check as well as an approval, not instead of one. A check belongs to a commit, so two PRs with the same head commit share it.
- A check does not change when the PR’s target branch does, so the proxy still checks for that itself. A stacked PR without blocking findings gets no check.
- Once the check works in real reviews and every repository requires it, [remove the code that withdraws approvals](https://github.com/krelinga/krelbot/issues/8).

### Working with author agents

Authors will eventually be agents too, so GitHub’s own review states carry the conversation:

- **Changes requested** means the author has work to do. Where approvals are required, it blocks merging until `krelbot` approves or someone dismisses the review. A comment does not clear it, so a stacked PR keeps it even after a review finds nothing blocking.
- **Re-requesting `krelbot`** means the author is ready for another look. A push alone does not start a review, and neither does GitHub’s button to re-run a check.
- **Approved** means krelbot has no blocking findings on that commit.
- **A comment that says it is not an approval** means the same for a stacked PR. The author has nothing to fix, and re-requests `krelbot` once the PR targets the default branch.
- **Approved but still blocked** has two common causes. If `krelbot/review` has not passed on the latest commit, re-requesting `krelbot` is the fix. If it has, the PR touches files with a code owner, such as `.github/` or `.devcontainer/`. Re-requesting will not help then, so the author agent stops and asks a human to review.

Each inline comment states the problem, a concrete failure scenario and what would resolve it, so an agent can act on it without more context. On a re-review, krelbot should check its earlier findings first, which is not built yet. Author agents need an account other than `krelbot`, because GitHub does not let authors approve their own PRs.

Krelbot responds every time it is requested and sets no limit on rounds. The author agent decides when to stop re-requesting and bring in a human, so each repository can set its own policy in its agent’s instructions.

## Auth proxy

The proxy streams model calls through to Anthropic, but it is not a general GitHub proxy. For GitHub it offers one operation: post this run’s review and the matching check. A stolen session token therefore cannot be used to call GitHub.

| Endpoint | Caller proves identity with | What it does |
| --- | --- | --- |
| `POST /v1/sessions` | GitHub OIDC token, or [the run’s secret](#runs-without-an-identity-token) | Checks the run and issues a session token |
| `POST /anthropic/v1/messages` | Session token | Swaps in the subscription token and streams the response |
| `POST /v1/gh/reviews` | A new OIDC token from the same run, or the run’s secret | Applies the verdict rules, posts as `krelbot` and sets the check |

### Starting a session

The proxy issues a session only if all of these hold:

- The OIDC token has a valid signature, is unexpired, and names the proxy as its audience.
- `job_workflow_ref` is krelbot’s own `review.yml` at an approved version. This stops a repository from using a modified workflow.
- `event_name` is `pull_request`, the runner is hosted by GitHub, and the repository belongs to the owner’s account.
- GitHub confirms the PR is open, is not from a fork, and has `krelbot` as a requested reviewer.

The repository, PR number and run come from the [token’s signed claims](https://docs.github.com/en/actions/reference/security/oidc), never from the request body. Each attempt of a run gets one session, which can post one review. Sessions allow model calls for 60 minutes, up to a cap on requests. The result can still be posted after that, so that a review that ran out of time is reported.

### Runs without an identity token

GitHub gives no OIDC token to a pull request from a fork, which is where [agents will work](milestone-6.md#how-a-job-proves-who-it-is). The proxy therefore accepts a second kind of proof, which [`v2`](#reviews-by-assignment) uses.

The job makes up a secret of 64 hexadecimal digits, and uploads an artifact named `krelbot-` and the secret’s SHA-256 hash. Each request then has two headers, and the one that starts the session also names the pull request, as `{"pull": 7}`:

```
Authorization: Bearer REPOSITORY_ID-RUN_ID-RUN_ATTEMPT.SECRET
X-GitHub-Token: the job’s GITHUB_TOKEN
```

The proxy uses the `GITHUB_TOKEN` to ask GitHub about the run, which needs `actions: read`. All of these have to hold:

- The token acts as `github-actions[bot]`, and covers exactly one repository, which belongs to the owner.
- GitHub lists the artifact under this run. A job cannot add one to another run.
- This attempt of the run is in progress, its event is `pull_request`, and every job that has started is on GitHub’s own machines.
- The run calls krelbot’s own `review.yml` at an approved version.
- The run’s commit and the repository that it came from are those of the pull request. If someone pushed since the run was started, the proxy refuses, and `krelbot` has to be assigned again.
- The pull request is open and has `krelbot` assigned. It comes from the repository itself, or from `krelbot`’s fork with `krelbot` as its author.

To post the review, the proxy compares the secret with the one that started the session, and checks that the run is still in progress.

This shows which run is calling, but not which job in it. A workflow that the pull request changed could add a job that fakes the review, which is the same as [the accepted risk](#the-accepted-risk).

### Calling Anthropic

The proxy must [pass `anthropic-version` and `anthropic-beta` through unchanged and stream without buffering](https://code.claude.com/docs/en/llm-gateway-protocol). It also counts requests per session. It does not restrict which models can be used: that would mean parsing every request, and the expected model is already among the most expensive. The cap limits the number of requests but not their size, so a stolen session token could still use a large share of the allowance. Keep extra usage turned off for the account, so that this cannot cost money.

**Credential.** The proxy holds a [one-year token from `claude setup-token`](https://code.claude.com/docs/en/authentication), which Anthropic provides for CI and scripts. The job passes its session token as `CLAUDE_CODE_OAUTH_TOKEN`, so the unmodified Claude Code client sends the headers a subscription login needs. The proxy replaces only the `Authorization` header. [Milestone 2](milestone-2.md) confirmed that this works.

**Limits on a review.** A session allows 200 model calls and lasts 60 minutes. The owner can change both in Cloudflare’s dashboard, with the Worker’s variables `MAX_REQUESTS` (up to 2000) and `SESSION_MINUTES` (up to 240). That needs no deployment, and deployments keep the values. A value that makes no sense is ignored and logged. With `v2`, the job gets the end of the session from the proxy, and gives each of its two passes half of the time that is left after setting up. `v1` has its own limit of 15 minutes for each pass.

**Usage limits.** Reviews draw on the same allowance as the owner’s interactive Claude Code use. When the limit is reached, krelbot comments that the review could not run, and the author can re-request later.

**Terms.** Krelbot serves only the subscriber’s own repositories, so it does not route requests for other users. [Anthropic’s terms](https://code.claude.com/docs/en/legal-and-compliance) also say developers may not “collect, store, or intermediate” Claude.ai credentials, and do not say how that applies to a personal proxy. The owner accepts this as personal use. The credential type is a configuration setting, so switching to an API key would not change the design. Opening krelbot to other users would require that switch.

### Implementation

The proxy is a TypeScript Cloudflare Worker with SQLite-backed Durable Objects, Cloudflare’s small stateful units, for storage.

- **Long streams work.** Workers have [no hard time limit while the caller stays connected](https://developers.cloudflare.com/workers/platform/limits/), and waiting on Anthropic does not count as CPU time.
- **Token refresh is safe.** One Durable Object owns the GitHub token pair and refreshes it one request at a time. It refreshes at least monthly, so that the refresh token does not expire unused. If the Worker is interrupted between GitHub replacing the tokens and storing them, `krelbot` has to authorize the app again.
- **Sessions are isolated.** Each run gets its own Durable Object, holding its PR, commit, expiry and request count.
- **Secrets are few.** The Claude token is stored as a Worker secret, and so are the private key of `krelbot-reviews` (`REVIEWS_KEY`, in PKCS #8 format) and the GitHub refresh token that starts `krelbot`’s login. GitHub accepts that one once; the Durable Object holds the tokens that follow. Setting a new one logs `krelbot` in again. The app’s client secret is not needed, because `krelbot` authorizes the app through device flow, and [those tokens refresh without it](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens).

The proxy runs on Cloudflare’s [paid plan](https://developers.cloudflare.com/workers/platform/pricing/), which starts at $5 a month and allows 30 seconds of CPU time per request. The free plan allows 10 ms. The proxy was built to fit that, so it passes response streams through without parsing them. In [milestone 4](milestone-4.md#what-the-tests-showed), model calls took 1–4 ms, but approvals took 6–11 ms.

Logs record the repository, PR, run and request count, but not prompts or code.

## Security

**A krelbot approval does not mean a change is free of bugs.** In milestone 2, the same review caught a serious bug in two runs and missed it in two others. Running several independent first passes would probably help, and is left for later.

**A krelbot approval is not a defense against a malicious collaborator.** Someone with push access could mislead the reviewer, make tests appear to pass, or forge the whole review as described below.

### The accepted risk

A PR can take over the runner through its dev container: with a privileged container, which Docker-in-Docker needs, or with a changed config, which can run commands on the runner itself. It could then fake its own review, including the approval and the check. It could also use the session token until that runs out, and request identity tokens for other services that trust the repository. It cannot get the owner’s Claude token or `krelbot`’s GitHub login, and it cannot review other PRs.

This is accepted, because only accounts that can push to a repository can open PRs that krelbot reviews. Today, those are the owner and the owner’s agents. **Reconsider it before adding other collaborators.** Splitting the workflow into jobs would not help, because the job that runs the review still writes the findings. [Milestone 4](milestone-4.md#why-not-split-the-jobs) compares the options.

With `v2`, such code cannot request identity tokens, because the job has no permission for it.

The workflow accepts no secrets, and repositories must not pass it any with `secrets: inherit`, because code that takes over the runner could read them.

Where a faked approval would do real harm, make the owner the code owner of every file. Requiring one human approval is not enough, because the faked one counts. This works only once author agents have [their own account](https://github.com/krelinga/krelbot/issues/12): until then they use the owner’s login, GitHub does not ask for the code owner’s review on those PRs, and the owner cannot approve PRs opened from the owner’s own account.

### Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| PR text or code tells the reviewer to approve | Project config is not loaded, PR content is labeled as untrusted in the prompt, and fixed rules set the verdict |
| PR code steals the session token | The token is not in the container. Code that takes over the runner can get it, but it only allows model calls, for one run, up to the request cap |
| PR text or code tells the reviewer to run harmful commands | Almost every command is allowed, so the container is the boundary: it holds no credentials, and is discarded after the job |
| PR code takes over the runner through the dev container | [Accepted](#the-accepted-risk). GitHub-hosted runners are discarded after each job; self-hosted runners are not supported |
| PR weakens the review setup itself | A `CODEOWNERS` file makes the owner the code owner of `.github/` and every file that sets up the container, and a branch rule requires code owner review, so a krelbot approval alone cannot merge these changes; krelbot itself treats them like any other files. It does not stop an agent that uses the owner’s login |
| A new Claude Code release changes behavior that krelbot relies on | A check before each review stops the review and says why |
| Someone moves the `v1` tag to another workflow | A ruleset lets only the owner move it |
| A stranger calls the public workflow to use the subscription | The proxy refuses any repository outside the owner’s account |
| An approval outlives the code it covered | Krelbot approves only PRs that target the default branch. Repositories require the `krelbot/review` check, which belongs to one commit, turn on dismissal of stale approvals, and block force pushes to the default branch |
| The proxy is compromised | The app can read code, write to PRs and post checks, which could satisfy required checks that accept any source, but it cannot push code; all credentials can be revoked in one place |

## Build plan

The riskiest assumptions come first, and each milestone ends with something that can be demonstrated.

1. **Prove the GitHub identity (done).** Create the app, authorize it as `krelbot`, and post both verdicts by script. Done when a request for changes blocks a test PR, and a later approval unblocks it and satisfies a branch rule requiring one approval.
2. **Prove the review locally (done, [with limits](milestone-2.md)).** Run Claude Code in a dev container against saved PRs, some with known bugs, through a minimal Worker that swaps the token. Done when a full review streams through the Worker, the output is valid JSON, and the known bugs are found without excessive false alarms.
3. **Build the proxy ([done](milestone-3.md)).** Extend the Worker with sessions, identity checks, review posting and [a check](#tying-an-approval-to-a-commit), and deploy it to Cloudflare. Done when a full review through the deployed Worker stays within the plan’s CPU limit, and requests with a wrong workflow, owner, PR or expired token are all refused in tests.
4. **Connect the workflow ([done](milestone-4.md)).** Use this repository as the first one reviewed. Done when requesting `krelbot` here produces a real review, with builds and tests run in the dev container.
5. **Make setup repeatable ([done](milestone-5.md)),** with a script, [a guide](setup.md) and a demo repository.
6. **Work on issues ([proposed](milestone-6.md)).** Assigning an issue to `krelbot` starts an agent that works on it, under its own GitHub identity.

## Follow-ups

Krelbot is only safe on a repository whose settings are right, so setup should be automated and then checked.

- **Automate repository setup** (`setup/`, built in [milestone 5](milestone-5.md)). A script the owner runs applies the same settings to every repository: app access, `krelbot` as a collaborator, the workflow file, a `CODEOWNERS` file, and a branch ruleset that requires code owner review and the `krelbot/review` check from krelbot’s app, dismisses stale approvals, and blocks force pushes. It should be safe to re-run, so it can also repair settings that have drifted. It runs with the owner’s credentials, so the app never needs admin access.
- **Check the setup before each review.** Before issuing a session, the proxy confirms the default branch has the required rules and `CODEOWNERS` entries. If anything is missing, it refuses to start and says what to fix. The script and the proxy should share one list of required settings, `setup/settings.ts`, so they cannot disagree.

## Open questions

- [ ] **How much usage may one review consume?** This sets the per-session request cap, which starts at 200. In milestone 2, reviews took 4 to 14 turns in total. The largest covered about 500 lines of scripts and a long document, and took about a minute.
