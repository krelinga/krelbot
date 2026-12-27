# Milestone 5: a setup script, a demo and a second repository

Dec 27, 2026. This is a proposal. [Decisions for you](#decisions-for-you) lists what is still open.

**Goal:** the owner can add krelbot to a repository by following a short guide, without knowing how krelbot works.

## Summary

1. **Write a setup script.** Most of what makes krelbot safe is in GitHub's settings, not in files, so an example to copy is not enough.
2. **Set up a demo repository with it,** `krelbot-demo`. It shows what a finished setup looks like, and that the script leaves nothing out.
3. **Set up a repository that is in real use,** `3d`. The demo is built to work, so it cannot show what goes wrong elsewhere.
4. **Write the guide** in this repository, and link to it from the demo.

## What setup involves

This is what connecting this repository took in [milestone 4](milestone-4.md#setting-up-this-repository):

| Part | Who does it | Visible in the demo? |
| --- | --- | --- |
| Invite `krelbot` as a collaborator | Script | No |
| Accept the invitation, signed in as `krelbot` | Owner, by hand | No |
| Give the app access to the repository | Owner, by hand | No |
| Workflow file, `CODEOWNERS` and instructions for author agents | Script, as a pull request | Yes |
| Two rulesets on the default branch | Script | Yes. Anyone who can read a repository [can see its rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) |

**Why two steps stay manual:** the script uses the owner's `gh` login, and GitHub did not let that login see the app's installations. Accepting the invitation needs `krelbot`'s own login. The script could do both if it had another long-lived token for each account, but that is a poor trade for two clicks per repository. It prints the two links instead.

## The setup script

The owner runs it with the name of a repository. It looks at what is there, does the next steps, and says what it is waiting for. The owner runs it again until nothing is left:

1. **First run:** checks the repository, invites `krelbot`, opens a pull request with the files, and prints the two links.
2. **The owner** accepts the invitation, gives the app access, requests `krelbot` on that pull request, and merges it.
3. **Second run:** turns on the rulesets, and confirms that everything is in place.

**The rulesets come last,** and only once krelbot has approved a pull request in that repository. Nobody can bypass the one that requires krelbot, so if krelbot could not review there, for example because the dev container does not start on a runner, nothing could be merged.

**The owner may bypass the other one,** which requires code owner review, on pull requests only. That is how this repository and Drydock's settings have it. It may not be needed once krelbot reviews everything, but it is a way out if the rules combine in a way nobody expected. It never skips krelbot.

Other rules for the script:

- **It shows each change and asks first.** It never removes or replaces what it did not create. If the repository already has a `CODEOWNERS` file, it proposes additions in the pull request. Rulesets that exist already stay. GitHub applies all of them together, and the strictest rule wins, so the script adds only what is missing.
- **It does not touch existing instructions about reviews.** If `CLAUDE.md` already tells agents how to get a review, adding a second set would contradict it. The script says so, and the owner or an agent merges the two.
- **It asks what the owner should be code owner of:** only the files that control the review, or every file. See [the first decision](#decisions-for-you).
- **It can check without changing anything,** to find settings that have drifted.
- **It is written in TypeScript,** which is where the other scripts [are going](https://github.com/krelinga/krelbot/issues/16). The required settings are in one file. The proxy could use the same file later, to [check a repository before each review](design.md#follow-ups).
- **It pushes with the owner's normal git login.** The `gh` login may not change workflow files unless it was given that permission, which got in the way in milestone 4.

### What it checks first

Each of these would otherwise show up as a confusing failure later:

- **The dev container config** is in one of the [two places that krelbot looks](milestone-4.md#what-the-tests-showed), and mounts no folders from the owner's machine. Seven of the owner's 63 configs do.
- **Files outside `.devcontainer/` that set up the container,** such as a Dockerfile, a Compose file or a script that `initializeCommand` runs. They need a line in `CODEOWNERS`.
- **Workflows that push to the default branch.** The ruleset will stop them. The script can only search for likely commands, so it warns and does not decide.
- **GitHub's plan.** Private repositories have [rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) and [code owners](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners) only with a paid plan. Without them, krelbot can review but not block anything, so the script stops and says so.

## The demo repository

`krelbot-demo` is public, small, and set up only with the script. The [sandbox](https://github.com/krelinga/krelbot-sandbox) stays separate: it is for breaking things, so its settings and branches are often wrong on purpose.

It holds:

- A few functions with tests, and a dev container to run them in
- The workflow file and `CODEOWNERS`
- **Instructions for author agents** in `CLAUDE.md`: how to request krelbot, what each answer means, and when to stop and ask the owner. The design [describes this](design.md#working-with-author-agents), but no repository has it written down for an agent yet.
- **Three example pull requests, left open:** one that krelbot approved, one that it blocked and then approved after a fix, and one stacked on another branch
- A README that says what to look at, and links to the guide

**It is also a quick test of a new version.** After moving the `v1` tag, request krelbot on one of the examples. If that fails, move the tag back before other repositories notice.

**It cannot show code owner review working yet.** GitHub [does not ask for it](milestone-4.md#setting-up-this-repository) on the owner's own pull requests. The guide has to say so.

## A repository in real use: `3d`

- **It is active,** with 36 pull requests, and public.
- **It uses Docker-in-Docker** for its real build tools, as 22 of the owner's repositories do.
- **Agents already have their own identity there.** The `krelinga-drydock` app opens the pull requests and asks the owner for a review. So krelbot would meet a real author agent for the first time.

That last point also means that [issue #20](https://github.com/krelinga/krelbot/issues/20), whether code owner review works, can be tested there without waiting for [issue #12](https://github.com/krelinga/krelbot/issues/12). It may be most of the answer to #12 as well.

### Drydock already has rules for this

Drydock's settings guide, [decided on December 23](https://github.com/krelinga/drydock/pull/306), covers every repository that Drydock works on, so `3d` too. It asks for the owner's approval on every pull request, by making the owner the code owner of every file. It has not been applied to `3d` yet, which has no rulesets and no `CODEOWNERS`.

The two fit together: **krelbot reviews first, then the owner.** The owner then reads pull requests that already build, pass their tests and have no known blocking problems. Where Drydock's ruleset is in place, the script only has to add the one that requires krelbot.

**The order depends on drafts.** GitHub [asks a code owner for a review](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners) as soon as a pull request opens, unless it is a draft. So the agent:

1. Opens a draft and requests krelbot.
2. Fixes what krelbot finds, and requests it again until it approves.
3. Marks the pull request as ready, which makes GitHub ask the owner.

After a later push, both have to approve again: the agent requests krelbot, and once it approves, requests the owner again. The instructions that the script adds describe this for repositories where the owner owns every file.

This also covers a weakness. `3d` gives its container full control of the runner, through Docker-in-Docker, so a pull request could [fake krelbot's approval](milestone-4.md#the-accepted-risk) without changing a protected file. It cannot fake the owner's.

### What has to change in `3d`

- **Its instructions for agents.** Steps 5, 7 and 8 of its `CLAUDE.md` say to open a pull request that is not a draft, to request the owner once CI passes, and to count only the owner's reviews. An agent that follows them never asks krelbot, and ignores what it says. They change to the order above.
- **A leftover in the release workflow.** It can push an updated README to `main`, which the rulesets would block. It has never needed to, because every pull request already has to include that update. The step can go, with its mentions in `CLAUDE.md` and `docs/design/initial-design.md`.

**Dependabot's pull requests need two approvals as well.** They change `.devcontainer/`, so they need the owner's in any case. Someone has to request krelbot on each one. Whether that should happen by itself is a question for later.

**Why not `drydock`?** It is the most active repository, with 283 pull requests, and would gain the most. But its setup installs three browsers, which may not fit in the 15 minutes that krelbot allows, and its releases come as pull requests that each need a review. It is a good third repository.

## The guide

`docs/setup.md`, with only what the owner has to do:

1. Run the script.
2. Open the two links, request krelbot on the pull request, and merge it.
3. Run the script again.

After that, it covers how author agents should use krelbot, and what to do when something goes wrong: when krelbot cannot review, when a Claude Code release breaks it, and when it blocks its own fix.

## Build order

Each step is its own pull request in this repository, except where another one is named.

1. **Write the script,** with offline tests against a stand-in for GitHub, as the proxy has. Then try it on the sandbox.
2. **Create `krelbot-demo`** with the script, and its example pull requests.
3. **Write the guide.**
4. **Set up `3d`** by following only the guide:
    1. Merge the setup pull request, with `CODEOWNERS` and the two changes above.
    2. Request krelbot on [an open Dependabot pull request](https://github.com/krelinga/3d/pull/30), before any ruleset can block it.
    3. Apply Drydock's ruleset, as its guide describes. It needs `CODEOWNERS` to be merged first.
    4. Run the script again, which adds the ruleset that requires krelbot.

**Done when:**

- `krelbot-demo` was set up from nothing with the script and the two manual steps.
- Running the script again on a finished repository changes nothing.
- The script notices and offers to repair a ruleset that was turned off, and a workflow file that was changed.
- `3d` was set up by following the guide, and every gap that showed up is fixed in the guide or the script.
- An author agent in `3d` took a pull request from the first request to krelbot's approval, and then marked it ready for the owner, using only the instructions in the repository.
- In `3d`, an agent's pull request that krelbot approved cannot be merged until the owner approves it too.

## Still to be proven

- **A request from an app starts the workflow.** Until now, only the owner has requested krelbot.
- **The `krelinga-drydock` app may request reviewers other than the owner.** It has only asked the owner so far.
- **krelbot can review a draft.** Nothing in the workflow or the proxy rules it out, but it has not been tried.
- **krelbot can review Dependabot's pull requests.** GitHub [treats workflows that Dependabot starts as if they came from a fork](https://docs.github.com/en/code-security/dependabot/troubleshooting-dependabot/troubleshooting-dependabot-on-github-actions), with a read-only token and no secrets. That probably also means without the identity token that krelbot needs. It is not clear whether that applies when the owner requests the review. If it does, the ruleset would block these pull requests for good, and the owner would have to make the same change in a pull request of their own.
- **krelbot can review `3d` in the time it has.** Its build tools come in a separate image that every review downloads again.
- **The owner's GitHub plan includes rulesets for private repositories.** GitHub answered a question about them without complaint, but none has been created. `3d` and the demo are public, so this milestone does not depend on it.

## Decisions for you

1. **In Drydock's repositories, does krelbot's approval come before yours, or replace it?** Suggested: before. That keeps your decision from December 23, and krelbot saves you review rounds instead of replacing your judgment. If it replaces yours, Drydock's guide has to change too, and an agent could merge its own work once krelbot approves.
2. **Which repository goes first?** Suggested: `3d`, then `drydock` later.
3. **When should an author agent stop and ask you?** Suggested: after five rounds without an approval, the limit you have used for reviews here, or as soon as it disagrees with a finding.
4. **Is `krelbot-demo` the right name, and may it be public?** Suggested: yes to both. Its rulesets and reviews are only useful as an example if others can see them.
