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

**The rulesets come last,** and only once krelbot has approved a pull request in that repository. Nobody can bypass them, so if krelbot could not review there, for example because the dev container does not start on a runner, nothing could be merged.

Other rules for the script:

- **It shows each change and asks first.** It never removes or replaces what it did not create. If the repository already has a `CODEOWNERS` file, it proposes additions in the pull request. Rulesets that exist already stay, and GitHub applies them together with the new ones.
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

**Two things have to change in `3d`:**

- **Its release workflow pushes a commit to `main`,** to update the list of parts in the README. The ruleset would block that. The workflow should open a pull request instead, or the list should be updated in the pull request that changes the part. Letting GitHub Actions bypass the ruleset is not an option: any pull request can change a workflow, and could then push to `main` without a review.
- **Dependabot's pull requests need krelbot too.** Someone has to request it on each one. Whether that should happen by itself is a question for later.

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
4. **Fix the release workflow in `3d`,** and set the repository up by following only the guide.

**Done when:**

- `krelbot-demo` was set up from nothing with the script and the two manual steps.
- Running the script again on a finished repository changes nothing.
- The script notices and offers to repair a ruleset that was turned off, and a workflow file that was changed.
- `3d` was set up by following the guide, and every gap that showed up is fixed in the guide or the script.
- An author agent in `3d` took a pull request from the first request to krelbot's approval without help, using only the instructions in the repository.
- In `3d`, an agent's change to `.github/` cannot be merged without the owner's approval.

## Still to be proven

- **A request from an app starts the workflow.** Until now, only the owner has requested krelbot.
- **The `krelinga-drydock` app may request reviewers other than the owner.** It has only asked the owner so far.
- **krelbot can review `3d` in the time it has.** Its build tools come in a separate image that every review downloads again.
- **The owner's GitHub plan includes rulesets for private repositories.** GitHub answered a question about them without complaint, but none has been created. `3d` and the demo are public, so this milestone does not depend on it.

## Decisions for you

1. **Which repository goes first?** Suggested: `3d`, then `drydock` later.
2. **How should `3d` update its list of parts?** Suggested: in the pull request that changes the part, so that releases push nothing to `main`.
3. **When should an author agent stop and ask you?** Suggested: after five rounds without an approval, the limit you have used for reviews here, or as soon as it disagrees with a finding.
4. **Is `krelbot-demo` the right name, and may it be public?** Suggested: yes to both. Its rulesets and reviews are only useful as an example if others can see them.
