# Milestone 5: a setup script, a demo and a second repository

Done on December 28, 2026. [What was decided](#what-was-decided) lists the choices the owner has made.

**Goal:** the owner can add krelbot to a repository by following a short guide, without knowing how krelbot works.

## Summary

1. **Write a setup script.** Most of what makes krelbot safe is in GitHub's settings, not in files, so an example to copy is not enough.
2. **Set up a demo repository with it,** `krelbot-demo`. It shows what a finished setup looks like, and that the script leaves nothing out.
3. **Use krelbot in a repository that is in real use.** The demo is built to work, so it cannot show what goes wrong elsewhere. That repository is this one.
4. **Write the guide** in this repository, and link to it from the demo.

## What setup involves

This is what connecting this repository took in [milestone 4](milestone-4.md#setting-up-this-repository), and who will do each part:

| Part | Who does it | Visible in the demo? |
| --- | --- | --- |
| Invite `krelbot` as a collaborator | Script | No |
| Accept the invitation as `krelbot` | Owner, by hand. [The script could do it](https://github.com/krelinga/krelbot/issues/24) later | No |
| Give the app access to the repository | Owner, by hand | No |
| Workflow file, `CODEOWNERS` and instructions for author agents | Script, as a pull request | Yes |
| Two rulesets on the default branch | Script | Yes. Anyone who can read a repository [can see its rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) |

**Why the app's access stays manual:** the script uses the owner's `gh` login, and GitHub did not let that login see the app's installations. It is one click, signed in as the owner, and the script prints the link. Giving the app access to all repositories once would avoid it, but then the app could read the code of repositories that krelbot never reviews.

## The setup script

The owner runs it with the name of a repository. It looks at what is there, does the next steps, and says what it is waiting for. The owner runs it again until nothing is left:

1. **First run:** checks the repository, invites `krelbot`, opens a pull request with the files, and prints the links for the invitation and the app.
2. **The owner** accepts the invitation as `krelbot`, gives the app access, requests `krelbot` on that pull request, and merges it.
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

### What it checks first

Each of these would otherwise show up as a confusing failure later:

- **The dev container config** is in one of the [two places that krelbot looks](milestone-4.md#what-the-tests-showed), and mounts no folders from the owner's machine. Seven of the owner's 63 configs do.
- **Files outside `.devcontainer/` that set up the container,** such as a Dockerfile, a Compose file or a script that `initializeCommand` runs. They need a line in `CODEOWNERS`.
- **Workflows that push to the default branch.** The ruleset will stop them. The script can only search for likely commands, so it warns and does not decide.
- **Dependabot.** Its pull requests will need krelbot's approval, and krelbot may not be able to review them. GitHub [treats workflows that Dependabot starts as if they came from a fork](https://docs.github.com/en/code-security/dependabot/troubleshooting-dependabot/troubleshooting-dependabot-on-github-actions). The script warns until this has been tried.
- **The `gh` command.** Agents need it to request krelbot, and only one of the owner's 63 dev containers adds it. The script warns, because agents may also work elsewhere.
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

## A repository in real use: this one

The plan was to set up `linear-todoist-sync` by following only the guide. While the script was being written, this repository turned out to test the important part already: krelbot reviews every pull request here, and the changes and the findings are real. So the owner decided to count it instead.

**What that leaves untested:** nobody has followed the guide in a repository that was not made for krelbot. This one was connected by hand, before there was a script, and the agent that worked here also wrote the instructions. The risk is small. The rulesets come last, so a setup that fails blocks nothing, and what goes wrong in the next repository can be fixed in the guide or the script then.

## The guide

`docs/setup.md`, with only what the owner has to do:

1. Run the script.
2. Open the two links, request krelbot on the pull request, and merge it.
3. Run the script again.

After that, it covers how author agents should use krelbot, and what to do when something goes wrong: when krelbot cannot review, when a Claude Code release breaks it, and when it blocks its own fix.

## Build order

Each step is its own pull request in this repository, except where another one is named.

1. **Write the script,** with offline tests against a stand-in for GitHub, as the proxy has. Then try it on the sandbox. Done: it is in `setup/`.
2. **Create [`krelbot-demo`](https://github.com/krelinga/krelbot-demo)** with the script, and its example pull requests. Done.
3. **Write [the guide](setup.md).** Done.
4. **Use krelbot in this repository.** Done.

**Done when:**

| Done when | Result |
| --- | --- |
| `krelbot-demo` was set up from nothing with the script and the two manual steps | Yes |
| Running the script again on a finished repository changes nothing | Yes, in this repository, the demo and the sandbox |
| The script notices and offers to repair a ruleset that was turned off, and a workflow file that was changed | Yes, both in the sandbox |
| krelbot is used in a repository in real use, and every gap that showed up is fixed | Yes, except for those that have [issues of their own](#what-comes-later) |
| An author agent took a real change from the first request to krelbot's approval, using only the instructions in the repository | Yes: [the script](https://github.com/krelinga/krelbot/pull/22) after four reviews, and [the guide](https://github.com/krelinga/krelbot/pull/25) after one |

## What the tests showed

On December 28, 2026, the script set up [krelbot-sandbox](https://github.com/krelinga/krelbot-sandbox), which already had `krelbot` as a collaborator and an old workflow file:

- **Two runs were enough.** The first opened [a pull request](https://github.com/krelinga/krelbot-sandbox/pull/14). After krelbot approved it and it was merged, the second turned on both rulesets. A third found nothing to do.
- **Drift is repaired.** One ruleset was turned off, given a bypass, and made weaker in two ways. The script named all four problems and fixed them, and kept a setting that was stricter than needed.
- **krelbot improved the instructions for agents.** It found that they could take an old review for a new one, and that a second request does nothing while the first is still waiting.

On the same day, [krelbot-demo](https://github.com/krelinga/krelbot-demo) was created and set up from nothing:

- **The whole setup worked,** including the invitation. It took two runs, and the owner's two manual steps in between.
- **The examples show each kind of answer:** [an approval](https://github.com/krelinga/krelbot-demo/pull/2), [a request for changes](https://github.com/krelinga/krelbot-demo/pull/3) for a function that broke its own promise, and [a comment](https://github.com/krelinga/krelbot-demo/pull/4) on a stacked pull request. Reviews took one and a half to three minutes.
- **Two things were wrong in the script.** It listed the owner's steps in an order that would have failed, and it did not notice that the dev container lacks `gh`, which agents need to request krelbot.

In this repository, krelbot reviewed the script four times. It approved each time, with nine minor findings. All of them were right, and two mattered: the script could have locked a repository, and could have changed a file outside it.

## Still to be proven

- **The guide is enough** for a repository that was not made for krelbot.
- **The owner's GitHub plan includes rulesets for private repositories.** GitHub answered a question about them without complaint, but none has been created. This milestone does not depend on it, because all of its repositories are public.

## What comes later

- [Give author agents `gh` and a login in their dev containers](https://github.com/krelinga/krelbot/issues/26), and [their own GitHub identity](https://github.com/krelinga/krelbot/issues/12). Both belong to the next phase, which is about agents.
- [Confirm that code owner review works](https://github.com/krelinga/krelbot/issues/20), once agents have that identity.
- [Read replies to krelbot's comments, and check earlier findings first](https://github.com/krelinga/krelbot/issues/23).
- [Accept krelbot's invitation in the setup script](https://github.com/krelinga/krelbot/issues/24).

## What was decided

- **The repository in real use** is this one, not `linear-todoist-sync` as first planned.
- **Accepting the invitation** stays manual for now. Doing it in the script is [an issue of its own](https://github.com/krelinga/krelbot/issues/24), because it is not critical.
- **An author agent stops after five rounds** by default. The number is in each repository's own instructions.
- **The demo** is called `krelbot-demo`, and is public.
