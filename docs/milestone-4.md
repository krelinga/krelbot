# Milestone 4: connect the workflow (proposal)

Dec 27, 2026. Nothing here is built yet.

**Goal:** requesting `krelbot` on a pull request in this repository produces a real review, with builds and tests run in the repository's dev container.

## Summary

A pull request's dev container config can run commands on the runner, and its code can tamper with its own review. The runner is a virtual machine that GitHub discards after the job, and it never holds the real Claude and GitHub credentials. What is at stake is mostly the review itself, so the question is how well to protect that.

The proposal is to **keep the workflow as one job, and to move Claude Code out of the dev container**:

1. **Use the default branch's dev container config,** and review only pull requests that target that branch.
2. **Run Claude Code on the runner, as a user with no privileges, and only its shell commands in the dev container.** Code in an ordinary container then cannot reach the reviewer, its session token or its findings.
3. **Allow Docker-in-Docker, and accept its risk.** It needs a privileged container, whose code can take over the runner and fake its own review.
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

Docker-in-Docker needs a privileged container, and several of the repositories that krelbot is for use it. Code in such a container can take over the runner, and could then:

- Fake the review of its own pull request, including an approval and a passing check
- Use up the run's capped model calls
- Request identity tokens for any other service that trusts the repository

It cannot post to other pull requests or get the real Claude and GitHub credentials, which never leave the proxy. Nothing it does to the runner outlives the job.

This is accepted because only the owner and the owner's agents can open pull requests that krelbot reviews. The likelier dangers are a mistake or a bad dependency, and a bad dependency would have to target krelbot to fake a review. **Where a faked approval would do real harm, the repository should also require a human approval.**

## Where everything runs

| Part | Where | Can code in an ordinary container reach it? | In a privileged one? |
| --- | --- | --- | --- |
| Identity token, posting | Runner, as its normal user | No | Yes |
| Claude Code, its session token and its findings | Runner, as a user with no privileges | Not directly, but text in the pull request could mislead the reviewer | Yes |
| The diff, and the checkout that Claude Code reads | Runner | No | Yes |
| Shell commands, builds and tests, with their own checkout | Dev container | Yes | Yes |

### Trusted config

`initializeCommand` runs on the runner, and settings such as `privileged` can give a container control of it. Whether a repository takes that risk is for its owner to decide, not for each pull request, so the config must not come from the pull request.

**The pull request's target branch is not a safe source by itself,** because its author chooses it. They could target a branch with a hostile config, get an approval, and then change the target to `main`. So the proxy refuses to start a session unless the pull request targets the default branch. This also protects the `CLAUDE.md` that the reviewer is given. The cost is that a stacked pull request is reviewed only once it targets the default branch. Without a session, krelbot cannot post a comment, so the author sees only a failed run whose log gives the reason.

The workflow checks out the default branch's latest commit separately and passes its config with the CLI's `--config` option. `--override-config` must not be used: in a test, it took the Dockerfile from the pull request.

Two kinds of config are refused with a clear message:

- **`initializeCommand`.** Even a trusted one runs in the pull request's checkout, so it could start a script that the pull request has changed. That would hand over the runner in every repository, not only those that chose a privileged container.
- **Docker Compose,** at first. Its paths would point at the default branch's files.

Everything else is allowed. The setup guide has to say that `privileged`, the Docker socket, host mounts and some `runArgs` carry the risk above, and that some features, such as `docker-in-docker`, ask for them.

**A pull request that changes the dev container is reviewed in the old one.** The new one is not tested, and the review says so. These changes need the owner's review anyway.

### Claude Code on the runner

Claude Code has a setting, [`CLAUDE_CODE_SHELL_PREFIX`](https://code.claude.com/docs/en/env-vars), that passes each shell command to a wrapper script. The wrapper runs it in the dev container. In tests with a stand-in for Anthropic and no container, the wrapper received every command, and the output and exit code reached the model.

**The setting is meant for logging, not for security,** so nothing may depend on it alone:

- Claude Code runs as its own user, without `sudo`, Docker access or the identity token. If the wrapper were ever skipped, commands would run with no privileges, not as the runner's normal user.
- `review.sh` runs as the runner's normal user, and starts only `claude` as the other user. That user cannot change the runner's checkout, the prompts or the saved findings.
- That user can run one fixed script as root, which passes a command to this review's container and does nothing else. It reads the container's ID from a file that only root can change.
- That user cannot open the container's checkout on the runner. Otherwise, a program that the container leaves there could give it root access.
- The Claude Code version is pinned. A test with a stand-in for Anthropic has to show that commands still go through the wrapper before the version changes.
- File tools may only read the checkout. A Claude Code setting, `permissions.blockReadsOutsideWorkingDirectories`, blocked other paths in a test even with permission checks off.

**All scripts and prompts come from `krelinga/krelbot`, at the workflow's own commit.** In this repository, the pull request has its own copy of `review.sh`, and running that would put its code on the runner. Other tools and actions are pinned, and nothing is cached, because another job in the pull request's workflow could fill the cache.

### Two checkouts

- **The runner never runs git in the container's checkout.** The pull request's code could change that checkout's git config, which can run commands.
- **The diff comes from the runner.** Code in the container could replace `git` there and show the reviewer a harmless change.
- **Both checkouts use the same path,** so that a path works in both the file tools and the shell. The runner's copy has no symbolic links.
- **Every command starts in the project directory,** because Claude Code can no longer track `cd`. It has a setting for this, `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR`.
- **The wrapper stops commands inside the container** when their time is up.
- **Both passes share one container.** The second pass may see what the first one left behind. A new container and checkout would be tidier, but not safer, because the pull request's code runs there too, and setup would run twice.
- **The prompts explain all this:** files that a command creates can be read only with another command, and container output is evidence, not proof.

This also settles an open question: setup that changes tracked files no longer stops the review, because it changes only the container's checkout. The container also no longer needs Claude Code or a non-root user.

### What this does not solve

- **Persuasion.** A pull request can contain text written to mislead the reviewer.
- **False test results.** The pull request's code can make its own tests appear to pass.
- **Leaks.** The container still has internet access.
- **Container escapes,** through a privileged container or a flaw in Docker or Linux.

So the design's rule stays: a krelbot approval is not a defense against a malicious collaborator. In a repository without a privileged container, it becomes much harder to forge, which matters most for a compromised dependency or an author agent that goes wrong.

## The workflow

A repository adds one short file that calls `krelinga/krelbot/.github/workflows/review.yml@v1` when `krelbot` is requested. That workflow, on a GitHub-hosted runner:

1. Starts a session with the proxy, which returns the commit and base to review.
2. Checks out that commit twice, and the default branch once.
3. Builds and starts the dev container, and runs its setup commands, without giving it any tokens.
4. Runs `review.sh`.
5. Posts the review. If an earlier step failed, it posts a comment saying so instead, whenever the proxy gave it a session.

Each step gets its own time limit, which together must fit within the session's 60 minutes. A newer request for the same pull request cancels the older run.

**The `v1` tag has to be protected.** The proxy trusts whatever workflow that tag points to, so anyone who can move it can post any review on any repository that krelbot serves. A ruleset lets only the owner change it.

## Setting up this repository

This repository has no rulesets, and `krelbot` is not a collaborator yet. It needs:

- `krelbot` as a collaborator, and the app installed here (by the owner)
- A ruleset on `main` that requires one approval and the `krelbot/review` check from the app, and that dismisses stale approvals. Nobody can bypass it. If krelbot breaks and its fix cannot be merged, the owner turns this ruleset off, merges the fix, and turns it back on right away. Every pull request to `main` is unprotected in between.
- A second ruleset on `main` that requires code owner review
- A `CODEOWNERS` file that makes the owner responsible for `.github/`, `.devcontainer/`, `.devcontainer.json` and `CODEOWNERS` itself
- A ruleset that protects the `v1` tag

**One catch:** pull requests here are opened from the owner's account, and GitHub does not let authors approve their own. A change to `.github/` would then probably never get its code owner review. So the owner may bypass the second ruleset, on pull requests only. It is separate because a bypass covers everything in a ruleset.

**A larger limit:** an author agent that uses the owner's login can do whatever the owner can. That includes bypassing code owner review, changing the rulesets, and moving `v1`. Until author agents have their own account, krelbot guards against their mistakes, not against one that sets out to avoid it.

## Build order

Each step is its own pull request.

1. **Change the proxy** to refuse pull requests that do not target the default branch.
2. **Change `review.sh` and the prompts** to use the wrapper, the diff from the runner and two checkouts. Then run the evaluation again, more than once. The realistic case was already missed in two of four runs, so this checks that it does not get worse.
3. **Build the workflow** and test it on the sandbox, with a dev container.
4. **Connect this repository,** and request `krelbot` on a real pull request.

**Done when**, in addition to the goal above:

- `krelbot` finds a planted bug that shows up only by running code in the container.
- Hostile pull requests on the sandbox get nowhere:
    - One that adds `initializeCommand`, `privileged` and a mount, and changes the Dockerfile. None of it is used.
    - One that targets a branch with a hostile config. The proxy refuses it.
    - One in an ordinary container, whose code searches it for the session token and tries to change the findings. It finds and changes nothing.
- A default branch config that uses `initializeCommand` or Docker Compose stops the workflow.
- A repository that uses the `docker-in-docker` feature gets a normal review, in which `krelbot` builds and runs a container.
- The wrapper test fails when the wrapper is not used.
- Setup that changes a tracked file does not stop the review.
- Ten posted reviews stay within the free plan's 10 ms of CPU time, and average 7 ms or less. Otherwise the proxy moves to the paid plan. The only approval measured so far took 8 ms.

## Still to be proven

- The wrapper works with a real container, including time limits, large output and tools that the container's shell setup provides.
- Reviews are as good with two checkouts as with one.
- Claude Code works as a user with no privileges, can use git in a checkout it does not own, and can still read its own saved output when other reads are blocked.
- GitHub's identity token names the workflow as `...review.yml@refs/tags/v1`, which is what the proxy expects.
- What GitHub does when the only code owner opens the pull request.

## Changes to the design

If this is accepted, these parts of [design.md](design.md) change:

- The architecture diagram, the summary, the goals and the review workflow, which all put Claude Code in the container
- "Starting a session", which gains the rule about the default branch
- "Permission checks", whose reasons no longer hold: the container's limits, the non-root rule, and never running a review where there is something to protect
- The security table, and the milestone 4 entry in the build plan, which says to split the workflow. So does [milestone 3](milestone-3.md).

## Decisions for the owner

1. **One job, or split anyway?** Decided: one job. Issue #9 closes when the hostile pull requests above get nowhere. Docker-in-Docker is allowed, with the risk described above.
2. **Is it acceptable that krelbot reviews only pull requests that target the default branch?** Recommended: yes.
3. **Is it acceptable that changes to the dev container are reviewed in the old one?** Recommended: yes.
4. **May the owner bypass code owner review on pull requests here?** Recommended: yes, until author agents have their own account.
