# Milestone 4: connect the workflow (proposal)

Dec 27, 2026. Nothing here is built yet.

**Goal:** requesting `krelbot` on a pull request in this repository produces a real review, run in the repository's dev container.

## Summary

Two problems have to be solved first: a pull request's dev container config can run commands on the runner, and the pull request's code can tamper with its own review.

The proposal is to **keep the workflow as one job, and to move Claude Code out of the dev container**:

1. **Use the base branch's dev container config**, never the pull request's.
2. **Run Claude Code on the runner, and only its shell commands in the dev container.** The pull request's code then cannot reach the reviewer, its session token or its findings.
3. **Do not split the workflow into jobs.** Once the first two are in place, a split adds little protection.

The third point goes against [issue #9](https://github.com/krelinga/krelbot/issues/9), so the reasons are below.

## Why splitting the jobs is not enough

The worry is that code from a pull request reaches the runner and requests an identity token. For the proxy, that token is good for only two things: starting this run's session, and posting this run's review, each once.

A split keeps that token away from the job that runs the review. But that job still writes the findings, and the next job posts whatever it is given:

| If the pull request's code controls the runner | One job | Split jobs |
| --- | --- | --- |
| Post a false approval | Yes, by posting it directly | Yes, by replacing the findings |
| Use the session token for its own model calls | Yes | Yes |
| Post to another pull request | No | No |
| Get identity tokens for other services that trust this repository | Yes | No |

The last row is the only gain, and it matters only if a repository uses these tokens elsewhere, such as to deploy to a cloud provider. A split would also cost:

- **A way to hand over the session token.** GitHub drops job outputs that contain masked secrets, and artifacts in a public repository can be downloaded by others. The proxy would need a one-time code that the second job exchanges for the token.
- **Working re-runs.** A session belongs to one attempt of one run, so "Re-run failed jobs" would not find it.

So the effort is better spent on keeping the pull request's code off the runner in the first place.

## Where everything runs

| Part | Where | Can the pull request's code reach it? |
| --- | --- | --- |
| Identity token, session token, posting | Runner | No |
| Claude Code, its prompts and its findings | Runner | No |
| The checkout that Claude Code reads, and the diff | Runner | No, the container never gets it |
| Shell commands, builds and tests | Dev container | Yes |
| A second checkout, for the container to change | Dev container | Yes |

### Dev container config from the base branch

`initializeCommand` runs on the runner, and settings such as `privileged` or `mounts` can give a container control of it. Taking the config from the base branch means that a pull request cannot add any of these.

- **A pull request that changes `.devcontainer/` is reviewed in the old container.** The new one is not tested. The review should say so. These changes need the owner's review anyway.
- **`initializeCommand` is not supported, even from the base branch.** It runs in the pull request's checkout, so it could start a script that the pull request has changed. The workflow stops with a clear message.
- **Docker Compose configs are not supported at first.** Their paths would point at the base branch's files instead of the pull request's.
- **A repository whose own config gives the container control of the runner,** for example through `privileged` or the Docker socket, loses the protection in the table above. The setup guide should say so.

### Claude Code on the runner

Claude Code has a setting, [`CLAUDE_CODE_SHELL_PREFIX`](https://code.claude.com/docs/en/env-vars), that passes each shell command to a wrapper script. The wrapper runs it in the dev container with `docker exec`.

I tested the setting with the exact options that `review.sh` uses, and a stand-in for Anthropic. The wrapper received the whole command, and its output and exit code reached the model. I have not tested it with a real container.

This also makes other things simpler:

- The dev container needs neither Claude Code nor a non-root user.
- A stolen session token is no longer a concern in normal use, because the container never holds one.
- **Setup that changes tracked files stops being a problem.** It changes only the container's checkout, while `review.sh` checks the runner's.

Three details matter:

- **The runner never runs git in the container's checkout.** The pull request's code could change that checkout's git config, which can run commands.
- **The diff comes from the runner.** Code in the container could replace `git` there and show the reviewer a harmless change.
- **Symbolic links are checked out as plain files on the runner,** so that the pull request cannot point the reviewer at the runner's own files.

### What this does not solve

- **Persuasion.** A pull request can contain text written to mislead the reviewer.
- **False test results.** The pull request's code can make its own tests appear to pass. The prompt should say that container output is evidence, not proof.
- **Leaks.** The container still has internet access.
- **Container escapes** through a flaw in Docker or Linux.

So the design's rule stays: a krelbot approval is not a defense against a malicious collaborator. It becomes much harder to forge, which matters most for a compromised dependency or an author agent that goes wrong.

## The workflow

A repository adds one short file that calls `krelinga/krelbot/.github/workflows/review.yml@v1` when `krelbot` is requested. That workflow, on a GitHub-hosted runner:

1. Starts a session with the proxy, which returns the commit and base to review.
2. Checks out that commit twice, and the base branch's `.devcontainer/` once.
3. Builds and starts the dev container, without any tokens.
4. Runs `review.sh` on the runner, with the wrapper.
5. Posts the review. If an earlier step failed, it posts a comment saying so instead, whenever the proxy gave it a session.

Each step gets its own time limit, which together must fit within the session's 60 minutes. A newer request for the same pull request cancels the older run.

**The `v1` tag has to be protected.** The proxy trusts whatever workflow that tag points to, so anyone who can move the tag can post any review. A ruleset must stop everyone except the owner from changing it.

## Setting up this repository

This repository has no rulesets, and `krelbot` is not a collaborator yet. It needs:

- `krelbot` as a collaborator, and the app installed here (by the owner)
- A ruleset on `main` that requires one approval, code owner review and the `krelbot/review` check from the app, and that dismisses stale approvals
- A `CODEOWNERS` file that makes the owner responsible for `.github/` and `.devcontainer/`
- A ruleset that protects the `v1` tag

**One catch:** pull requests here are opened from the owner's account, and GitHub does not let authors approve their own. A change to `.github/` could then never get its code owner review. The ruleset therefore needs an exception that lets the owner bypass it on a pull request.

That also shows a limit: an author agent that uses the owner's login could bypass the rules too. Giving author agents their own account would fix this, and can wait.

## Build order

Each step is its own pull request.

1. **Change `review.sh`** to use a wrapper and a diff prepared on the runner, then run the evaluation again. The review already misses the realistic case about half the time, so this checks that it does not get worse.
2. **Build the workflow** and test it on the sandbox, with a dev container.
3. **Connect this repository,** and request `krelbot` on a real pull request.

**Done when**, in addition to the goal above:

- A sandbox pull request whose `initializeCommand` tries to request an identity token gets a normal review, and the command never runs.
- Another one, whose tests search the container for the session token and try to change the findings, finds nothing and changes nothing.
- Setup that changes a tracked file does not stop the review.
- The CPU time of at least ten posted reviews has been recorded. Posting an approval took 8 ms of the 10 ms limit in milestone 3.

## Still to be proven

- The `devcontainer` CLI accepts a config from outside the checkout. It has an option for this.
- GitHub's identity token names the workflow as `...review.yml@refs/tags/v1`, which is what the proxy expects.
- Claude Code works as well when its file tools and its shell see two separate checkouts.

## Decisions for the owner

1. **One job, or split anyway?** Recommended: one job, and close issue #9 when the two container tests above pass. Splitting later stays possible.
2. **Is it acceptable that changes to `.devcontainer/` are reviewed in the old container?** Recommended: yes.
3. **May the owner bypass the rules on pull requests here?** Recommended: yes, until author agents have their own account.
