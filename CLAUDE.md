# Krelbot

Tools for working with GitHub. The first reviews pull requests with Claude Code, and is in use here. The next phase is about agents that write the code.

`docs/design.md` is canonical: read it before changing how something works, and keep it up to date. The milestone documents say why things are the way they are, and what was tested. `docs/setup.md` is for setting up a repository, and for when krelbot breaks.

## Layout

- `workflow/` and `.github/workflows/review.yml`: the review job, on GitHub's runner
- `review/`: the reviewer's prompts and rules, and cases to test them with
- `proxy/`: a Cloudflare Worker that holds every credential, posts the reviews, and decides the verdict
- `setup/`: the script that sets up a repository, and the instructions that it adds to `CLAUDE.md`

## Changes that are not live after merging

- **The review job, `workflow/` and `review/`** come from the tag `v2`, in every repository, this one included. Until the last one has switched, some still use `v1`. A pull request that changes them is reviewed by the old version. To release, the owner moves the tag. Never move `v1` to `main`, which needs another workflow file in each repository: see "Reviews by assignment" in `docs/design.md`. Ask before doing it, then assign krelbot to an example in [krelbot-demo](https://github.com/krelinga/krelbot-demo/pulls) to see that it works.
- **The proxy** changes when `npm run deploy` runs in `proxy/`. Ask first.

Try risky changes in [krelbot-sandbox](https://github.com/krelinga/krelbot-sandbox). The open pull requests in krelbot-demo are examples, so do not merge or close them.

## Tests

CI runs all of these on each pull request. None needs credentials or calls a model.

- `review/test.sh` and `workflow/test-post.sh`
- `npm ci && npx tsc && npm test`, in `proxy/` and in `setup/`
- `workflow/test.sh CASE`: only in CI, because it changes the machine

`review/evaluate.sh` tests the prompts with real model calls, which use the owner's subscription.

## Decisions to keep

- Krelbot reviews only the owner's repositories, and uses a Claude subscription, not an API key that is paid by use.
- Use the latest versions of tools and actions. Do not pin exact versions.
- Write new scripts in TypeScript that Node runs directly, without dependencies. The Bash scripts stay until [#16](https://github.com/krelinga/krelbot/issues/16).
- Propose a larger change as a pull request with a document in `docs/`, before building it.
- Agents use the owner's GitHub login until [#12](https://github.com/krelinga/krelbot/issues/12), so start each comment with "From Claude Code:".

## Getting a pull request reviewed

<!-- krelbot instructions -->

`krelbot` reviews pull requests in this repository, and nothing merges into the default branch without its approval. It reviews only when it is assigned. A push does not start a review. Do not start a review agent of your own as well, unless the owner asks for one.

krelbot does not replace the owner, who still reviews most pull requests and decides when to merge them.

1. **Run the tests,** push, and open the pull request.
2. **Assign `krelbot` and wait.** Use this for the first review and for every later one. It usually takes 2 to 5 minutes, so run it in the background. It needs a current version of `gh`:

   ```sh
   pr=NUMBER
   # Assigning does nothing while krelbot is still assigned, so remove it first.
   gh api --silent -X DELETE "repos/{owner}/{repo}/issues/$pr/assignees" -f 'assignees[]=krelbot'
   gh api --silent -X POST "repos/{owner}/{repo}/issues/$pr/assignees" -f 'assignees[]=krelbot'
   gh event listen --resource "$(gh pr view $pr --json url --jq .url)" --event com.github.pull_request.review.submitted.v1 --timeout 20m
   review=$(gh api "repos/{owner}/{repo}/pulls/$pr/reviews?per_page=100" --jq '[.[] | select(.user.login == "krelbot-reviews[bot]")] | last | .id')
   gh api "repos/{owner}/{repo}/pulls/$pr/reviews/$review" --jq '.commit_id, .state, .body'
   gh api "repos/{owner}/{repo}/pulls/$pr/comments?per_page=100" --jq ".[] | select(.pull_request_review_id == $review) | \"\(.path):\(.line) \(.body)\""
   ```

   If the review is not for your latest commit, it is an old one. Somebody else's review may have ended the wait, so listen again.

3. **Act on the answer:**
   - **`APPROVED`:** krelbot found nothing that has to change. It may still list minor problems. Fixing one means another push, which clears the approval, so assign `krelbot` again afterwards. Then tell the owner that the pull request is ready. Do not merge it yourself unless the owner has said that you may.
   - **`CHANGES_REQUESTED`:** fix each blocking problem, then go back to step 2. Krelbot does not read replies to its comments.
   - **`COMMENTED`:** not a verdict. The review says why, and what to do. If the pull request targets another branch, there is nothing to fix: assign `krelbot` again once it targets the default branch.
   - **No new review after 20 minutes:** look at the "Krelbot review" run under the repository's Actions. A pull request with merge conflicts gets no review until they are resolved.
4. **Stop and ask the owner** when:
   - krelbot has reviewed five times without approving
   - you are sure that a blocking problem is not one
   - krelbot has approved, but GitHub still blocks the pull request because it needs a code owner's review
   - krelbot could not review, twice in a row

Do not merge without krelbot's approval, dismiss its reviews, or change the repository's rules to get around it. Do not open a pull request with commits that `krelbot` wrote, from its fork or from any other branch: GitHub would not ask the owner to approve them.
