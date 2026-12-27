# Milestone 1: prove the GitHub identity

**Passed on December 27, 2026**, with a private app owned by a personal account and a branch ruleset on a public test repository. Every check in `run` and `refresh` passed.

This milestone tests the assumptions about GitHub that the [design](design.md) depends on:

- `krelbot` can authorize a private GitHub App that it does not own.
- A review posted through the app on behalf of `krelbot` comes from `krelbot` and clears its pending review request.
- A request for changes registers as the PR's review decision, and a later approval satisfies a branch rule requiring one approval.
- Refreshing the token replaces it, and the old one stops working.

You need to be able to sign in to GitHub as both the owner and `krelbot`. A second browser profile makes this easier. The script needs `bash`, `curl` and `jq`, which this repository's dev container has.

## 1. Create a test repository (as the owner)

1. Create a **public** repository, such as `krelbot-sandbox`, with a README. GitHub does not enforce branch rules on private repositories on its free plan.
2. Under **Settings > Collaborators**, invite `krelbot`. Accept the invitation as `krelbot`.
3. Under **Settings > Rules > Rulesets**, create a branch ruleset:
    - Enforcement status: **Active**
    - Target branches: the default branch
    - Rule: **Require a pull request before merging**, with **1** required approval
4. Open a PR from a branch in the same repository. Any small change will do.
5. Request a review from `krelbot` on that PR.

## 2. Register the app (as the owner)

Go to **Settings > Developer settings > GitHub Apps > New GitHub App** and set:

| Field | Value |
| --- | --- |
| GitHub App name | Any unused name, such as `krelbot-reviews` |
| Homepage URL | `https://github.com/krelinga/krelbot` |
| Expire user authorization tokens | On, if shown |
| Enable Device Flow | On |
| Webhook > Active | Off |
| Repository permissions > Contents | Read-only |
| Repository permissions > Pull requests | Read and write |
| Repository permissions > Commit statuses | Read and write (needed from milestone 3) |
| Where can this GitHub App be installed? | Only on this account |

If you change permissions later, they take effect only after you approve them for each installation, under **Settings > Applications**.

Leave everything else unset. Copy the **Client ID** from the app's page. It is not a secret, and this milestone needs neither a client secret nor a private key.

Then choose **Install App** and install it on the test repository only.

## 3. Authorize the app (as `krelbot`)

```sh
scripts/milestone-1/github-identity.sh login CLIENT_ID
```

The script prints a code and a link. Open the link in the browser signed in as **`krelbot`**, not as the owner. If the wrong account authorizes the app, the script stops without saving anything.

In milestone 1, GitHub let `krelbot` authorize a private app owned by a personal account. Its docs do not promise this. If it is ever refused, the refusal may appear only in the browser while the script keeps waiting: press Ctrl-C, make the app public under its **Advanced** settings, and log in again.

The token is saved in `~/.config/krelbot-milestone-1/token.json`, readable only by you. It can act as `krelbot` on repositories where the app is installed, so treat it as a password.

## 4. Run the checks

```sh
scripts/milestone-1/github-identity.sh run OWNER/krelbot-sandbox PR_NUMBER
```

The script posts a request for changes, then waits for you to re-request `krelbot` on the PR page. It then approves the PR. It checks GitHub's view of the PR after each step and does not merge anything.

Each run needs a PR that nobody has reviewed yet.

```sh
scripts/milestone-1/github-identity.sh refresh
```

This replaces the saved token and checks that the old one is rejected.

## 5. Finish

The milestone is done when `run` and `refresh` both end with `All checks passed.` If a check prints `FAIL`, the design needs to change before the proxy is built. An `inconclusive` error means GitHub did not respond, so try again. Record the result on the pull request or in the design doc.

Keep the app for later milestones. To remove the token, revoke the app as `krelbot` under **Settings > Applications > Authorized GitHub Apps** and delete `~/.config/krelbot-milestone-1`.

## Testing the script

`scripts/milestone-1/test.sh` runs the script against a fake GitHub, with no network access. It tests the script's own logic; only the steps above test GitHub.
