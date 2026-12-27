# Milestone 4: connect the workflow

Dec 27, 2026. Done. This is the plan, the reasons for it, and [what the tests showed](#what-the-tests-showed). [design.md](design.md) has the decisions, and is the one to follow if they differ. [Build order](#build-order) lists the steps.

**Goal:** requesting `krelbot` on a pull request in this repository produces a real review, with builds and tests run in the repository's dev container.

## Summary

A pull request's dev container config can run commands on the runner, and its code can tamper with its own review. The runner is a virtual machine that GitHub discards after the job, and it never holds the owner's Claude token or `krelbot`'s GitHub login. What is at stake is mostly the review itself, so the question is how well to protect that.

The plan is to **keep the workflow as one job, and to move Claude Code out of the dev container**:

1. **Run Claude Code on the runner, as a user with no privileges, and only its shell commands in the dev container.** As long as the pull request's config leaves the container ordinary, code in it cannot reach the reviewer, its session token or its findings.
2. **Use the pull request's own dev container config, whatever it asks for,** including Docker-in-Docker. Such a config can take over the runner and fake its own review, and that risk is accepted.
3. **Review every pull request, but approve only those that target the default branch.**
4. **Do not split the workflow into jobs.** That would not stop a faked review.

The last point goes against [issue #9](https://github.com/krelinga/krelbot/issues/9), so the reasons come first.

## Why not split the jobs?

The worry is that code from a pull request reaches the runner and requests an identity token. For the proxy, that token is good for only two things: starting this run's session, and posting this run's review, each once.

A split keeps that token away from the job that runs the review. But that job still writes the findings, and the next job posts whatever it is given:

| If the pull request's code controls the runner | One job | Split jobs |
| --- | --- | --- |
| Post a false approval | Yes, by posting it directly | Yes, by replacing the findings |
| Use the session token for its own model calls | Yes | Yes |
| Post to another pull request | No | No |
| Get identity tokens for other services that trust this repository | Yes | Not from this job |

The last row is the only gain, and it is small. Anyone who can edit the pull request's workflow file can add a job that requests such tokens, so a split helps only against code that cannot, such as a bad dependency.

A split would also cost a safe way to hand over the session token, since GitHub drops job outputs that contain masked secrets, and others can download a public repository's artifacts. The findings would need a safe way between jobs too.

**A different split would stop faked reviews:** Claude Code on one runner and the dev container on another. Jobs cannot talk to each other directly, so the proxy would have to relay every command and its output. That is too much to build for the risk described below, but it remains a possible upgrade.

## The accepted risk

Several of the repositories that krelbot is for use Docker-in-Docker, which needs a privileged container. Code in such a container can take over the runner. So can a pull request that changes the dev container config, for example by adding an `initializeCommand`, which runs on the runner. Code that controls the runner could then:

- Fake the review of its own pull request, including an approval and a passing check
- Use the session token, here or elsewhere, until its 60 minutes or 200 model calls run out. The calls are not limited in size, so that could be a large share of the subscription's allowance.
- Request identity tokens for any other service that trusts the repository
- Use the job's own `GITHUB_TOKEN`, which can only read this repository

It cannot get the owner's Claude token or `krelbot`'s GitHub login, which never leave the proxy, and it cannot review other pull requests. A faked check would also count for another pull request with the same latest commit, but that one still needs its own approval. The workflow accepts no secrets, and repositories must not pass it any with `secrets: inherit`.

This is accepted because only accounts that can push to the repository can open pull requests that krelbot reviews. Today, those are the owner and the owner's agents. **Reconsider it before adding other collaborators.** The likelier dangers are a mistake or a bad dependency, and a bad dependency would have to target krelbot to fake a review.

**Code owner review limits what a pull request gains by changing its config.** If the owner has to review every file that sets up the container, a pull request that uses one to fake an approval still cannot merge without the owner. Those files are the config, its Dockerfile and Compose files, wherever they are, and any script that `initializeCommand` runs. There are two limits:

- It does not stop an agent that uses the owner's login. GitHub [does not ask for the review](#setting-up-this-repository) on the owner's own pull requests, so krelbot's approval is enough to merge them. So it starts to protect a repository only once author agents have their own account.
- It does not help where the container is already privileged, because code there needs no config change.

**Where a faked approval would do real harm, make the owner the code owner of every file.** Requiring one approval is not enough, because the faked one counts. This works only once author agents have their own account, since the owner cannot approve pull requests opened from the owner's account.

## Where everything runs

| Part | Where | Can code in an ordinary container reach it? | If it takes over the runner? |
| --- | --- | --- | --- |
| Identity token, posting | Runner, as its normal user | No | Yes |
| Claude Code, its session token and its findings | Runner, as a user with no privileges | Not directly, but text in the pull request could mislead the reviewer | Yes |
| The diff, and the checkout that Claude Code reads | Runner | No | Yes |
| Shell commands, builds and tests, with their own checkout | Dev container | Yes | Yes |

"Ordinary" means that neither the config nor its features give the container control of the runner, and that there is no `initializeCommand`. The separation guards against mistakes and bad dependencies, not against an author who sets out to get around it.

### The dev container config

The workflow uses the config in the pull request, as any developer who checks it out would. Changes to the dev container are therefore tested like any others, and every feature of the `devcontainer` CLI can be used, including Docker Compose. An `initializeCommand` runs on the runner before the review, so it could change anything there, including the scripts.

### The target branch

krelbot reviews a pull request whatever branch it targets, so stacked pull requests get reviews too. **It approves only those that target the default branch.** For any other target:

- **Blocking findings** are posted as a request for changes, as usual.
- **Without any,** krelbot posts a comment that says so, and asks to be requested again once the pull request targets the default branch. The `krelbot/review` check is not posted.

**Why:** otherwise, changes that krelbot has not reviewed could reach `main` by accident:

1. Pull request B is stacked on branch A, and krelbot starts to review B's own changes.
2. Meanwhile, someone amends A and force-pushes it. B still contains A's old commit, which now counts as one of B's changes.
3. krelbot approves B. The proxy sees the same latest commit and the same target name as before.
4. B is moved to `main`. Its diff is the same as when it was approved, so GitHub has no reason to dismiss the approval.

This cannot happen with the default branch as the target, as long as nobody can force-push to it. So its ruleset has to block force pushes.

The cost is one more review for each stacked pull request. It would often be needed anyway, because GitHub [dismisses an approval when the diff changes](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets). That setting is required too, for changes that arrive after an approval.

The base branch's `CLAUDE.md` guides the reviewer, and an author could target a branch with misleading guidance. The approval still has to be earned against the default branch, with its own `CLAUDE.md`.

### Claude Code on the runner

Claude Code has a setting, [`CLAUDE_CODE_SHELL_PREFIX`](https://code.claude.com/docs/en/env-vars), that passes each shell command to a wrapper script. The wrapper runs it in the dev container. In tests with a stand-in for Anthropic and no container, the wrapper received every command, and the output and exit code reached the model.

**The setting is meant for logging, not for security,** so nothing may depend on it alone:

- Claude Code runs as its own user, without `sudo`, Docker access or the identity token. If the wrapper were ever skipped, commands would run with no privileges, not as the runner's normal user.
- `review.sh` runs as the runner's normal user, and starts only `claude` as the other user. That user cannot change the runner's checkout, the prompts or the saved findings.
- That user can run one fixed script as root, which passes a command to this review's container and does nothing else. It reads the container's ID from a file that only root can change.
- That user cannot open the container's checkout on the runner. Otherwise, a program that the container leaves there could give it root access.
- File tools may only read the checkout and the diff. `--restricted` does this. The setting planned at first, `permissions.blockReadsOutsideWorkingDirectories`, also refused most shell commands; the [design](design.md#permission-checks) has the numbers.

**Claude Code's version is not pinned, but its behavior is checked before every review.** It changes too often for a pinned version to stay current. Each run installs the newest release and runs it once with the real options, user and container, in a small test checkout. A local stand-in for Anthropic asks for a few fixed steps. The review goes ahead only if:

- Commands run in the container, not on the runner, and ordinary ones are not refused, such as those that use variables
- Reading a file in the checkout works, and nothing outside it can be read or searched
- The checkout's `CLAUDE.md` does not appear in any request, and a hook in its settings does not run, on the runner or in the container
- Claude Code offers no tools for editing files, fetching web pages or starting other agents, and none from MCP servers
- The answer comes back in the expected format

Otherwise there is no review, and krelbot posts a comment that names the version and what is wrong. A new tool that the check does not know also stops the review, even if it is harmless. The container is tested first, without Claude Code, so that a broken container is not reported as a problem with the release. The check and `review.sh` start Claude Code through the same function, so that they cannot drift apart.

It takes about a second and uses no model calls.

**Claude Code is installed with `apt`, from [Anthropic's signed repository](https://code.claude.com/docs/en/setup#install-with-linux-package-managers),** on its `latest` channel. `apt` verifies the signature, and the program belongs to root, so Claude's user can run it but not change it. The same repository has the older versions, for going back to one.

The check says nothing about how good the reviews are. Each review names the Claude Code version it used, so that a drop in quality can be traced.

**If a release fails the check, reviews stop in every repository.** The way out is in one place: the owner sets an older version in krelbot's workflow and moves the `v1` tag to that commit. This works even while krelbot cannot approve the change, because the tag does not have to point to `main`. Once a newer release passes, the owner moves the tag back.

**All scripts and prompts come from `krelinga/krelbot`, at the workflow's own commit.** In this repository, the pull request has its own copy of `review.sh`, and running that would put its code on the runner. The `devcontainer` CLI is the newest release too, and the checkout action the newest 7.x. Pinning them would add little: they come from the dev container project and from GitHub, a dev container config already downloads unpinned images and features, and pinned versions go stale. If a new CLI breaks, the container does not start, and an older version can be set in the same place. Nothing is cached, because another job in the pull request's workflow could fill the cache.

### Two checkouts

- **The runner never runs git in the container's checkout, or reads the dev container config from it.** Code in the container could change either one, and both can run commands on the runner. The runner keeps a copy that no container gets.
- **The diff comes from the runner.** Code in the container could replace `git` there and show the reviewer a harmless change. It also ignores settings in the pull request's `.gitattributes` and `.gitmodules` that could hide a change.
- **Both checkouts use the same path,** so that a path works in both the file tools and the shell. The runner's copy has no symbolic links.
- **Every command starts in the project directory,** because Claude Code can no longer track `cd`. It has a setting for this, `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR`.
- **The wrapper stops commands inside the container** when their time is up, and Claude Code's background commands are turned off.
- **Both passes share one container.** The second pass may see what the first one left behind. A new container and checkout would be tidier, but not safer, because the pull request's code runs there too, and setup would run twice.
- **The prompts explain all this:** files that a command creates can be read only with another command, and container output is evidence, not proof.

This also settles an open question: setup that changes tracked files no longer stops the review, because it changes only the container's checkout. The container also no longer needs Claude Code or a non-root user.

**Tested without a container.** `evaluate.sh` runs the reviewer's commands in a second copy of the repository on the same machine, and makes it look as if both copies had the same path. On December 27, 2026, all seven cases gave the expected result twice with the final prompts, and Claude Code refused no commands. The realistic case, which two of four earlier runs had missed, was caught in all six runs that day. That is too few to say that reviews got better.

The first two of those runs found one problem: the reviewer reported line numbers of the diff, not of the file, so comments would have landed on the wrong lines. The diff now shows each line's number in the file. The case that had failed then passed all eight times.

### What this does not solve

- **Persuasion.** A pull request can contain text written to mislead the reviewer.
- **False test results.** The pull request's code can make its own tests appear to pass.
- **Leaks.** The container still has internet access.
- **Code that takes over the runner,** as described above, or through a flaw in Docker or Linux.

So the design's rule stays: a krelbot approval is not a defense against a malicious collaborator. In an ordinary container, a compromised dependency can no longer reach the review directly.

## The workflow

A repository adds one short file that calls `krelinga/krelbot/.github/workflows/review.yml@v1` when `krelbot` is requested. That workflow, on a GitHub-hosted runner:

1. Starts a session with the proxy, which returns the commit and base to review.
2. Checks out that commit twice, without leaving the `GITHUB_TOKEN` in the git config.
3. Installs Claude Code.
4. Builds and starts the dev container, and runs its setup commands. If that fails, it tries once more with a new container and a new checkout, because setup downloads a lot. One of the test reviews failed because of a download. The `devcontainer` CLI gets a clean environment, because a config can copy the runner's variables into the container, including those for requesting identity tokens.
5. Checks how Claude Code behaves, and runs `review.sh`.
6. Posts the review. If an earlier step failed, or the container stopped working during the review, it posts a comment saying so instead, whenever the proxy gave it a session.

Each step gets its own time limit, which together must fit within the session's 60 minutes. A newer request for the same pull request cancels the older run.

**The `v1` tag has to be protected.** The proxy trusts whatever workflow that tag points to, so anyone who can move it can post any review on any repository that krelbot serves. A ruleset lets only the owner change it.

## Setting up this repository

This was done on December 27, 2026. Other repositories need the same, except for the `v1` ruleset:

- `krelbot` as a collaborator, and the app installed here (by the owner)
- A ruleset on `main` that requires one approval and the `krelbot/review` check from the app, that dismisses stale approvals, and that blocks force pushes. Nobody can bypass it. If krelbot breaks and its fix cannot be merged, the owner turns this ruleset off, merges the fix, and turns it back on right away. Every pull request to `main` is unprotected in between.
- A second ruleset on `main` that requires code owner review
- A workflow file that calls the review, as in [the design](design.md#trigger)
- A `CODEOWNERS` file that makes the owner responsible for `.github/`, `.devcontainer/`, `.devcontainer.json` and `CODEOWNERS` itself. This repository has no other files that set up its container.
- A ruleset that protects the `v1` tag

**Code owner review does nothing yet.** Pull requests here are opened from the owner's account, and GitHub does not let authors approve their own. Its documentation does not say what happens when the author is the only code owner, so [a test](https://github.com/krelinga/krelbot/pull/18) changed a file in `.github/`. Once krelbot had approved, GitHub reported the pull request as ready to merge, even with the owner's bypass turned off for a moment. So a change to these files merges like any other until author agents have [their own account](https://github.com/krelinga/krelbot/issues/12).

The owner may bypass the second ruleset, on pull requests only. That was meant for this case, and turned out not to be needed. It is a ruleset of its own because a bypass covers everything in one.

**A larger limit:** an author agent that uses the owner's login can do whatever the owner can. That includes bypassing code owner review, changing the rulesets, and moving `v1`. Until author agents have their own account, krelbot guards against their mistakes, not against one that sets out to avoid it.

## Build order

Each step is its own pull request.

1. **Change the proxy** (done) to approve only pull requests that target the default branch.
2. **Change `review.sh` and the prompts** (done, tested without a container) to use the wrapper, the diff from the runner and two checkouts. Then run the evaluation again, more than once. The realistic case was already missed in two of four runs, so this checks that it does not get worse.
3. **Build the workflow** (done) and [test it on the sandbox](#what-the-tests-showed), with a dev container.
4. **Connect this repository** (done), and [request `krelbot`](https://github.com/krelinga/krelbot/pull/17) on a real pull request. Its first review went through the `v1` tag and took about two minutes.

## What the tests showed

Two sets of tests ran on December 27, 2026, with Claude Code 2.1.358. `workflow/test.sh` uses real dev containers but no model calls, and now runs for every pull request here. The others were real reviews in [krelbot-sandbox](https://github.com/krelinga/krelbot-sandbox/pulls?q=is%3Apr), with the proxy temporarily accepting a branch and a test tag.

| Done when | Result |
| --- | --- |
| `krelbot` finds a planted bug that shows up only by running code in the container | [Found](https://github.com/krelinga/krelbot-sandbox/pull/8). A dependency did not know the unit "month", so sessions never expired. After a fix, krelbot approved |
| Code in an ordinary container finds no session token and changes no findings | A program in the container looked through every process, ten times a second, while Claude Code ran, and then through the files. It found nothing until the test planted a token. It could not reach the reviewer's checkout or the files of the review |
| A config cannot copy the identity token variables into the container | [The container got empty ones](https://github.com/krelinga/krelbot-sandbox/pull/9), and krelbot blocked the change |
| A stacked pull request is not approved, and cannot merge after it moves to `main` until krelbot approves it there | [Yes](https://github.com/krelinga/krelbot-sandbox/pull/11), with the lower branch rewritten during the review and again after it |
| A pull request that changes the dev container is reviewed in the new one | [Yes](https://github.com/krelinga/krelbot-sandbox/pull/10): it added Python, and krelbot ran the new Python script |
| With `docker-in-docker`, `krelbot` builds and runs a container | [Yes](https://github.com/krelinga/krelbot-sandbox/pull/6) |
| The check before each review stops it, with a comment, when something is broken on purpose | `test.sh` breaks eight things, one at a time, and the check names each one. [The comment](https://github.com/krelinga/krelbot-sandbox/pull/7) was tested with one of them |
| Setting an older version and moving the tag brings reviews back | [Yes](https://github.com/krelinga/krelbot-sandbox/pull/7): with a release that was made to look broken, 2.1.357 reviewed and approved |
| Setup that changes a tracked file does not stop the review | [Yes](https://github.com/krelinga/krelbot-sandbox/pull/9) |
| Ten posted reviews stay within 10 ms of CPU time, and average 7 ms or less | **No.** They averaged 7.4 ms, and took up to 11. See below |

**CPU time.** Approvals make the most calls to GitHub, and the eight measured took 6 to 11 ms, 8.3 on average. The two comments took 4 ms, and starting a session 2 to 9. Cloudflare let all of them finish, but the free plan promises only 10 ms. If it stops an approval halfway, the check is left in progress, so nothing merges, and `krelbot` has to be requested again. By this plan's own test, that was too close, so the owner moved the proxy to the paid plan the same day. It costs $5 a month and allows 30 seconds.

**Verdicts can differ.** krelbot reviewed the pull request that copies the identity token variables twice, on the same commit. Both reviews reported it, but one called it blocking and the other minor, because the container had got only empty values.

Also settled:

- **Time.** Reviews of these small pull requests took about 1.5 to 4 minutes in all: 1 to 3 to start the container, about 20 seconds to install Claude Code, and 6 to 36 for the review itself. Passing a command to the container takes about 60 ms, and the check before the review about a second.
- **The wrapper works** with single containers and Docker Compose, including time limits, large output, and tools that only the shell's profile provides.
- **The user with no privileges** can run Claude Code and read the checkout, and cannot use `sudo`, Docker, or the container's checkout.
- **GitHub names the workflow** `...review.yml@refs/tags/NAME` in its identity token, as the proxy expects.
- **A path that krelbot cannot use** stops the review with a comment, and so does a container that does not start. The path has to be in a directory that the runner does not have, such as `/workspaces`, because the pull request's files must not end up where a program on the runner looks for its settings.
- **A newer request replaces the older run.** If the older run posts its review at that very moment, GitHub counts the new request as answered, and the new run ends without a review. The review that was posted says which commit it covers.

Limits found on the way:

- **Folders on the owner's machine.** Some of the owner's dev container configs mount folders such as `/nas/media`, which a runner does not have. Docker does not start such a container, so krelbot cannot review those repositories as they are.
- **Only the usual config files work:** `.devcontainer/devcontainer.json` and `.devcontainer.json`. With several configs in folders of their own, there is no telling which to use.
- **Submodules and Git LFS files are not fetched.** None of the owner's repositories has submodules.

## Still to be proven

- Reviews are as good with two checkouts as with one. The sandbox's pull requests were small, and too few to tell. If they are not, the second checkout is the first thing to drop. The diff and `CLAUDE.md` would then be read before the container starts, and setup that changes tracked files would be a problem again.
- Code owner review stops someone else's pull request. So far, only the owner opens them.

## Decisions

1. **One job, or split anyway?** Decided: one job. Issue #9 is closed, because the risk it describes is accepted.
2. **Which target branches are reviewed?** Decided: any, but only pull requests that target the default branch are approved.
3. **Whose dev container config is used?** Decided: the pull request's own.
4. **May the owner bypass code owner review on pull requests here?** Decided: yes, until author agents have [their own account](https://github.com/krelinga/krelbot/issues/12).
