# Milestone 5: a setup script, a demo and a second repository

Dec 28, 2026. In progress. [What was decided](#what-was-decided) lists the choices the owner has made.

**Goal:** the owner can add krelbot to a repository by following a short guide, without knowing how krelbot works.

## Summary

1. **Write a setup script.** Most of what makes krelbot safe is in GitHub's settings, not in files, so an example to copy is not enough.
2. **Set up a demo repository with it,** `krelbot-demo`. It shows what a finished setup looks like, and that the script leaves nothing out.
3. **Set up a repository that is in real use,** `linear-todoist-sync`. The demo is built to work, so it cannot show what goes wrong elsewhere.
4. **Write the guide** in this repository, and link to it from the demo.

## What setup involves

This is what connecting this repository took in [milestone 4](milestone-4.md#setting-up-this-repository), and who will do each part:

| Part | Who does it | Visible in the demo? |
| --- | --- | --- |
| Invite `krelbot` as a collaborator | Script | No |
| Accept the invitation as `krelbot` | Script, once [it has a token for this](#accepting-the-invitation) | No |
| Give the app access to the repository | Owner, by hand | No |
| Workflow file, `CODEOWNERS` and instructions for author agents | Script, as a pull request | Yes |
| Two rulesets on the default branch | Script | Yes. Anyone who can read a repository [can see its rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) |

**Why the app's access stays manual:** the script uses the owner's `gh` login, and GitHub did not let that login see the app's installations. It is one click, signed in as the owner, and the script prints the link. Giving the app access to all repositories once would avoid it, but then the app could read the code of repositories that krelbot never reviews.

## The setup script

The owner runs it with the name of a repository. It looks at what is there, does the next steps, and says what it is waiting for. The owner runs it again until nothing is left:

1. **First run:** checks the repository, invites `krelbot` and accepts the invitation, opens a pull request with the files, and prints the link for the app.
2. **The owner** gives the app access, requests `krelbot` on that pull request, and merges it.
3. **Second run:** turns on the rulesets, and confirms that everything is in place.

**The rulesets come last,** and only once krelbot has approved a pull request in that repository. Nobody can bypass the one that requires krelbot, so if krelbot could not review there, for example because the dev container does not start on a runner, nothing could be merged.

**The owner may bypass the other one,** which requires code owner review, on pull requests only, as in this repository. It is a way out if the rules combine in a way nobody expected. It never skips krelbot.

Other rules for the script:

- **It shows each change and asks first.** It never removes or replaces what it did not create. If the repository already has a `CODEOWNERS` file, it proposes additions in the pull request. Rulesets that exist already stay. GitHub applies all of them together, and the strictest rule wins, so the script adds only what is missing.
- **It writes instructions for author agents** into the repository's `CLAUDE.md`: how to request krelbot, what each answer means, and to stop and ask the owner after five rounds without an approval. Five is only the default. Each repository can change it there, because krelbot itself sets no limit.
- **It does not touch existing instructions about reviews.** If `CLAUDE.md` already tells agents how to get a review, adding a second set would contradict it. The script says so, and the owner or an agent merges the two.
- **It can check without changing anything,** to find settings that have drifted.
- **It is written in TypeScript,** which is where the other scripts [are going](https://github.com/krelinga/krelbot/issues/16). The required settings are in one file. The proxy could use the same file later, to [check a repository before each review](design.md#follow-ups).
- **It pushes with the owner's normal git login.** The `gh` login may not change workflow files unless it was given that permission, which got in the way in milestone 4.

### Accepting the invitation

Signing in as `krelbot` for each new repository would be a nuisance, so the script does it with a token that belongs to `krelbot`:

- **The token can do nothing else.** GitHub has a scope for this, [`repo:invite`](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps), which allows accepting and declining invitations but gives no access to code. It is for classic personal access tokens. The newer kinds of token, and the app, would need a permission to administer repositories instead.
- **The owner creates it once,** signed in as `krelbot`, and keeps it on their own computer, outside any repository. Reviews and the proxy never see it.
- **The script accepts only the invitation it has just sent,** by its number. It ignores any others that `krelbot` has.
- **Without the token, the script still works.** It prints the link to accept by hand instead.

This is its own pull request, after the first version of the script.

### What it checks first

Each of these would otherwise show up as a confusing failure later:

- **The dev container config** is in one of the [two places that krelbot looks](milestone-4.md#what-the-tests-showed), and mounts no folders from the owner's machine. Seven of the owner's 63 configs do.
- **Files outside `.devcontainer/` that set up the container,** such as a Dockerfile, a Compose file or a script that `initializeCommand` runs. They need a line in `CODEOWNERS`.
- **Workflows that push to the default branch.** The ruleset will stop them. The script can only search for likely commands, so it warns and does not decide.
- **Dependabot.** Its pull requests will need krelbot's approval, and krelbot may not be able to review them. GitHub [treats workflows that Dependabot starts as if they came from a fork](https://docs.github.com/en/code-security/dependabot/troubleshooting-dependabot/troubleshooting-dependabot-on-github-actions). The script warns until this has been tried.
- **GitHub's plan.** Private repositories have [rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) and [code owners](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners) only with a paid plan. Without them, krelbot can review but not block anything, so the script stops and says so.

## The demo repository

`krelbot-demo` is public, small, and set up only with the script. The [sandbox](https://github.com/krelinga/krelbot-sandbox) stays separate: it is for breaking things, so its settings and branches are often wrong on purpose.

It holds:

- A few functions with tests, and a dev container to run them in
- The workflow file, `CODEOWNERS`, and the instructions for author agents that the script writes
- **Three example pull requests, left open:** one that krelbot approved, one that it blocked and then approved after a fix, and one stacked on another branch
- A README that says what to look at, and links to the guide

**It is also a quick test of a new version.** After moving the `v1` tag, request krelbot on one of the examples. If that fails, move the tag back before other repositories notice.

**It cannot show code owner review working yet.** GitHub [does not ask for it](milestone-4.md#setting-up-this-repository) on the owner's own pull requests. The guide has to say so.

## A repository in real use: `linear-todoist-sync`

- **It is a standard project:** TypeScript with a test suite, a linter and a type check, and a dev container with no special setup.
- **Its dev container has Docker-in-Docker,** as 22 of the owner's repositories do. It also installs Claude Code itself, which no review has met yet.
- **Nothing tests its pull requests today.** Its only workflow makes releases, so krelbot would be the first to run the tests on a change before it is merged.
- **Nothing has to change first.** It has no rulesets and no `CODEOWNERS`, and its `CLAUDE.md` says nothing about reviews. Its release workflow pushes only a tag, which the rulesets allow.

**What it will not show:** its pull requests come from the owner's account, as they do here. So code owner review protects nothing there until author agents have [their own account](https://github.com/krelinga/krelbot/issues/12), and krelbot's approval is enough to merge. Its container also has full control of the runner, through Docker-in-Docker, so a pull request could [fake that approval](milestone-4.md#the-accepted-risk). The owner has accepted that risk.

## The guide

`docs/setup.md`, with only what the owner has to do:

1. Once, for all repositories: create the token that accepts invitations.
2. Run the script.
3. Open the link to give the app access, request krelbot on the pull request, and merge it.
4. Run the script again.

After that, it covers how author agents should use krelbot, and what to do when something goes wrong: when krelbot cannot review, when a Claude Code release breaks it, and when it blocks its own fix.

## Build order

Each step is its own pull request in this repository, except where another one is named.

1. **Write the script,** with offline tests against a stand-in for GitHub, as the proxy has. Then try it on the sandbox. Done: it is in `setup/`.
2. **Accept the invitation in the script.**
3. **Create `krelbot-demo`** with the script, and its example pull requests.
4. **Write the guide.**
5. **Set up `linear-todoist-sync`** by following only the guide.

**Done when:**

- `krelbot-demo` was set up from nothing with the script, without signing in as `krelbot`.
- Running the script again on a finished repository changes nothing.
- The script notices and offers to repair a ruleset that was turned off, and a workflow file that was changed.
- `linear-todoist-sync` was set up by following the guide, and every gap that showed up is fixed in the guide or the script.
- An author agent there took a real change from the first request to krelbot's approval without help, using only the instructions in the repository.

## What the tests showed

On December 28, 2026, the script set up [krelbot-sandbox](https://github.com/krelinga/krelbot-sandbox), which already had `krelbot` as a collaborator and an old workflow file:

- **Two runs were enough.** The first opened [a pull request](https://github.com/krelinga/krelbot-sandbox/pull/14). After krelbot approved it and it was merged, the second turned on both rulesets. A third found nothing to do.
- **Drift is repaired.** One ruleset was turned off, given a bypass, and made weaker in two ways. The script named all four problems and fixed them, and kept a setting that was stricter than needed.
- **krelbot improved the instructions for agents.** It found that they could take an old review for a new one, and that a second request does nothing while the first is still waiting.

## Still to be proven

- **A token with only `repo:invite` can accept an invitation.** GitHub's documentation says so, but it has not been tried. If it cannot, that step stays manual.
- **krelbot can review `linear-todoist-sync`.** Its dev container does not install the project's packages, so each review has to do that first.
- **The owner's GitHub plan includes rulesets for private repositories.** GitHub answered a question about them without complaint, but none has been created. This milestone does not depend on it, because all of its repositories are public.

## What was decided

- **The repository in real use** is `linear-todoist-sync`.
- **Accepting the invitation** should not need signing in as `krelbot`.
- **An author agent stops after five rounds** by default. The number is in each repository's own instructions.
- **The demo** is called `krelbot-demo`, and is public.
