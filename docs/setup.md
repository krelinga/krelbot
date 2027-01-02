# Setting up a repository

This is for the owner. It takes a few minutes, and two of the steps are by hand. [krelbot-demo](https://github.com/krelinga/krelbot-demo) shows the result.

## Before you start

- The repository belongs to `krelinga`, and has a [dev container](https://containers.dev) that starts on a machine other than yours. krelbot builds and tests in it.
- It is public, or your GitHub plan includes rulesets for private repositories. The script checks this.
- In your copy of this repository, `gh auth login` is done, and `git push` works over SSH.

## Steps

1. **Run the script** in your copy of this repository. It shows each change and asks first:

   ```sh
   node setup/main.ts REPOSITORY
   ```

   It invites `krelbot`, and opens a pull request with the workflow file, `CODEOWNERS`, and instructions for agents in `CLAUDE.md`. Read its notes: they name things that may not work with krelbot.
2. **Do what it lists,** in this order:
   1. Accept the invitation, signed in as `krelbot`.
   2. Give the app access to the repository.
   3. Assign `krelbot` to the pull request, and merge it once it is approved.
3. **Run the script again.** It turns on the rulesets. From then on, nothing merges until krelbot's check has passed, and nobody can bypass that.

To see later whether anything has changed, run it with `--check`. Without that, it offers to repair what it finds.

## Switching a repository from `v1`

Repositories that were set up before January 2027 start a review by requesting `krelbot`, and require its approval. Now [it is assigned](design.md#reviews-by-assignment), and only its check counts:

1. **Run the script.** It opens a pull request with the new workflow file and instructions.
2. **Assign `krelbot` to that pull request,** and wait for the approval.
3. **Run the script again, before you merge.** The ruleset still requires an approval, which the app cannot give. The script offers to drop that, and keeps the check.
4. **Merge.** Other open pull requests get the new workflow too, unless they have conflicts.

## Working with agents

The section that the script adds to `CLAUDE.md` tells agents how to assign krelbot, what its answers mean, and when to stop and ask you. After five rounds without an approval, they ask you. Change that number in the repository if you want another.

- **Agents need `gh`,** in a current version and signed in, wherever they work. If that is the dev container, add the feature `ghcr.io/devcontainers/features/github-cli:1`.
- **krelbot does not replace your review.** Agents tell you when it has approved, and leave merging to you.
- **Code owner review does not protect anything yet.** `CODEOWNERS` says that you have to approve changes to the files that control krelbot. GitHub does not ask for that on pull requests from your own account, which agents use too, until [they have their own](https://github.com/krelinga/krelbot/issues/12). Look at changes to `.github/` and the dev container yourself.

## When something goes wrong

**krelbot says that it could not finish the review.** Its comment has the reason and a link to the log. If it looks temporary, assign it again. If the dev container did not start, fix that first.

**krelbot does not answer.** Look for the "Krelbot review" run under the repository's Actions:

- There is no run: the pull request may have merge conflicts, or krelbot was still assigned from before. Resolve the conflicts, remove krelbot, and assign it again.
- The run failed early: check that the app has access to the repository.

**A finding is wrong, and krelbot keeps repeating it.** It [does not read replies](https://github.com/krelinga/krelbot/issues/23) yet. You can merge anyway:

1. Turn off the ruleset "Require krelbot", under Settings > Rules.
2. Merge.
3. Run the script, which turns the ruleset back on. Until then, nothing in the repository needs krelbot's check.

**krelbot blocks a fix to itself.** Do the same in this repository.

**A new release of Claude Code breaks reviews.** They then stop in every repository, with a comment that says why. Go back to the last version that worked, which is at the end of older reviews:

1. On a branch of this repository, set `CLAUDE_CODE_VERSION` in `.github/workflows/review.yml` to that version, and push it.
2. Move the tag there, which changes every repository at once:

   ```sh
   git tag --force v2 && git push --force origin v2
   ```

3. Assign `krelbot` to an example in [krelbot-demo](https://github.com/krelinga/krelbot-demo/pulls), to see that it works.

Once a newer release works, move the tag back to `main`.

**Repositories that still use `v1`** need the same fix there. Start another branch from `v1` for it, and never move `v1` to `main`, which needs another workflow file in each repository.

## Removing krelbot

Delete the two rulesets first, or nothing can merge. Then remove the workflow file and the section in `CLAUDE.md`, the app's access, and the collaborator.
