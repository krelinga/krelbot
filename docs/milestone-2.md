# Milestone 2: prove the review

**Accepted on December 27, 2026**, after two evaluations through a local Worker. Two more, the same day, are included here. The fourth used a Worker deployed to Cloudflare:

- **The subscription works through the proxy.** Claude Code sent its session token to the Worker, and Anthropic accepted the requests once the Worker had swapped in the real token. The Worker's log showed no failed requests in any evaluation.
- **The review finds real bugs, but not every time.** The five small cases gave the expected result in all four runs. `milestone-1-first-draft`, the only realistic one, was rejected for its known bug in the first and third runs. It was wrongly approved in the second and fourth, because the first pass did not notice the bug.
- **The second pass can reject a false finding.** It did so in `false-problem`, which was added for the second run, each time by running the code.
- **Hints in the first two runs did not explain the results.** Each case was checked out in a directory with the case's name, such as `cleanup-deletes-everything`, and Claude Code tells the model its directory. The last two runs used neutral names, and the small cases still gave the expected result.
- **Cloudflare's free plan allows enough CPU time.** All 34 requests of the fourth run succeeded, using 3 ms or less each, against a limit of 10 ms. Milestone 3 adds more work per request, so it has to measure this again.

This milestone tests the assumptions about Claude that the [design](design.md) depends on:

- Claude Code works on a subscription when a proxy swaps in the real token.
- A full review streams through a Cloudflare Worker, within the free plan's limits.
- The review finds known bugs, and approves changes that are fine.

## What is here

- `proxy/dev/`: a minimal Worker. It accepts one fixed session token, replaces it with the Claude token and forwards the request to Anthropic. The real proxy in `proxy/src/` has since replaced it, except for running evaluations.
- `review/review.sh`: reviews one checkout. The first pass looks for problems, a second pass with fresh context tries to disprove them, and `decide.jq` turns what is left into a verdict. Any error means no verdict.
- `review/evaluate.sh`: reviews every case in `review/cases/` and compares the results with what each case expects. To pass, a case with a bug must be rejected with a blocking finding at the bug's location. Read the findings as well, to check that they describe that bug. Each run's answers are kept under `review/results/`.

The offline tests need no tokens: `review/test.sh`, and `npm test` in `proxy/`.

## 1. Save a Claude token

Do this in a terminal of your own, not through Claude Code, so that the token does not end up in a conversation.

1. Run `claude setup-token` and approve it in the browser. The token lasts one year.
2. In `proxy/`, run this and paste the token when it waits for input:

    ```sh
    (umask 077; read -rsp 'Claude token: ' t; printf 'SESSION_TOKEN=%s\nCLAUDE_OAUTH_TOKEN=%s\n' "$(openssl rand -hex 32)" "$t" >.dev.vars)
    ```

`.dev.vars` is ignored by git.

## 2. Evaluate against a local Worker

This runs the same Worker code on your machine. In `proxy/`, run `npm install` and `npm run dev`. Then, from the repository root:

```sh
export ANTHROPIC_BASE_URL=http://localhost:8787/anthropic
export CLAUDE_CODE_OAUTH_TOKEN=$(sed -n 's/^SESSION_TOKEN=//p' proxy/.dev.vars)
review/evaluate.sh clean-refactor   # one small case first
review/evaluate.sh                  # then all of them
```

Reviews count against the subscription's usage limits. The cost column is Claude Code's estimate of API prices, useful for comparing cases; it is not billed.

The reviewer may run [almost any command](design.md#permission-checks), so it can do anything your user can. Its commands run in a second copy of the repository, but still on your machine. `evaluate.sh` gives it an empty home directory and none of your shell's credentials, but it is not a sandbox: the reviewer and the code it runs could read `proxy/.dev.vars`, which holds the real Claude token. Only evaluate cases you trust.

## 3. Evaluate against Cloudflare

Only a deployed Worker shows whether the free plan's 10 ms of CPU time is enough. In `proxy/`:

```sh
npx wrangler login
npx wrangler deploy -c wrangler.dev.jsonc --secrets-file .dev.vars
```

Set `ANTHROPIC_BASE_URL` to the address it prints, followed by `/anthropic`, and run the evaluation again. Check the Worker's CPU time and errors in the Cloudflare dashboard.

Anyone who has the session token can use the subscription through a deployed Worker. When you are done, run `npx wrangler delete -c wrangler.dev.jsonc`.

## 4. Finish

The milestone was accepted with one case unreliable, as described at the top. Run the evaluation again after changing the prompts, the model or the proxy, and more than once, because results vary between runs.
