# Milestone 3: build the proxy

**Passed on December 27, 2026.** `krelbot` reviewed [a pull request on the sandbox repository](https://github.com/krelinga/krelbot-sandbox/pull/3) twice through the deployed proxy. A temporary workflow there ran each review on a GitHub-hosted runner.

- **Both verdicts work.** `krelbot` found the planted bug and requested changes, which blocked merging. After the fix it approved, its check passed, and GitHub allowed merging.
- **The proxy refuses what it should.**
    - The deployed proxy refused forged and unsigned identity tokens, made-up session tokens, and a second review from the same run.
    - It also refused two real GitHub identity tokens: one meant for another service, and one from a workflow it does not accept.
    - A wrong owner, a wrong PR and an expired token are refused in the offline tests only.
- **A check works where a commit status does not.** A ruleset that accepts `krelbot/review` only from the app accepted checks posted on behalf of `krelbot`, but not commit statuses. See [Tying an approval to a commit](design.md#tying-an-approval-to-a-commit).
- **`krelbot`'s login can be refreshed with device flow off.**
- **CPU time stayed within the free plan's 10 ms, but posting a review can come close.** None of the 21 requests hit the limit:

    | Request | Times measured | CPU time |
    | --- | --- | --- |
    | Model call | 11 | 1–2 ms |
    | Start a session | 2 | 4–5 ms |
    | Post a request for changes | 1 | 5 ms |
    | Post an approval | 1 | 8 ms |
    | Refused request | 6 | 2–3 ms |

    Two reviews are too few to show how much this varies, so milestone 4 has to keep measuring.

**Not tested:** the review ran directly on the runner, not in a dev container, and in one job. [Milestone 4](milestone-4.md) adds the dev container, and explains why the workflow stays one job.

## 1. Log in as `krelbot`

You need the app from [milestone 1](milestone-1.md) with write access to Checks, and the Claude token from [milestone 2](milestone-2.md).

1. As the owner, turn on **Enable Device Flow** in the app's settings.
2. From the repository root, run this, and enter the code in a browser signed in as `krelbot`:

    ```sh
    scripts/milestone-1/github-identity.sh login CLIENT_ID
    ```

3. Turn **Enable Device Flow** off again. While it is on, other collaborators can probably log in through the app and post passing checks.

## 2. Deploy the proxy

Check the values under `vars` in `proxy/wrangler.jsonc`. Then, in `proxy/`:

```sh
npm install
npx wrangler login
login=~/.config/krelbot-milestone-1
(umask 077; jq -n --rawfile vars .dev.vars --slurpfile login $login/token.json '{
  CLAUDE_OAUTH_TOKEN: ($vars | split("\n")[] | select(startswith("CLAUDE_OAUTH_TOKEN=")) | ltrimstr("CLAUDE_OAUTH_TOKEN=")),
  GITHUB_REFRESH_TOKEN: $login[0].refresh_token
}' >$login/secrets.json)
npx wrangler deploy --secrets-file $login/secrets.json
rm $login/secrets.json
```

GitHub accepts a refresh token only once, so do not run `github-identity.sh refresh` after this. The proxy logs in with its copy when the first session starts, and refreshes the login itself from then on. After the first review, delete `~/.config/krelbot-milestone-1`.

Later deployments keep the secrets, so `npm run deploy` is enough. If `krelbot` ever has to log in again, repeat both steps.

## 3. Require the check

In the ruleset of each repository that `krelbot` reviews, require the status check `krelbot/review`, with krelbot's app as its source. Keep requiring one approval as well.

The sandbox's ruleset was changed through GitHub's API, where the source is the `integration_id` of the required check. That is the app's ID, not its client ID.

## 4. Finish

The proxy accepts only the workflow named in `WORKFLOWS`, which milestone 4 creates. For this test, a temporary deployment accepted the sandbox's workflow on that one PR instead. It has since been replaced.
