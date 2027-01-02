// Plays the part of the script that will run the agent, to try the proxy for real.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";

const env = process.env as Record<string, string>;
const state = `${env.RUNNER_TEMP}/krelbot`;
const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
const secret = readFileSync(`${state}/secret`, "utf8");
const proof = {
  authorization: `Bearer ${env.GITHUB_REPOSITORY_ID}-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}.${secret}`,
  "x-github-token": env.GH_TOKEN,
};
const sleep = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);

async function proxy(path: string, body: object): Promise<{ status: number; json: any }> {
  for (let attempt = 1; ; attempt++) {
    const started = Date.now();
    const response = await fetch(env.PROXY + path, { method: "POST", headers: { ...proof, "content-type": "application/json" }, body: JSON.stringify(body) });
    const json: any = await response.json().catch(() => ({}));
    log(path, (body as any).action ?? "", response.status, `${Date.now() - started} ms`, json.error?.message ?? "");
    if ((response.status < 500 && response.status !== 202) || attempt === 8) return { status: response.status, json };
    await sleep(attempt * 3);
  }
}
const work = async (action: string, input: object = {}) => {
  const reply = await proxy("/v1/gh/work", { action, ...input });
  if (reply.status !== 200) throw new Error(`${action}: ${reply.json.error?.message}`);
  return reply.json;
};
const github = async (path: string): Promise<any> =>
  (await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}${path}`, { headers: { authorization: `Bearer ${env.GH_TOKEN}`, "user-agent": "krelbot" } })).json();

const folder = `${env.RUNNER_TEMP}/work`;
const remote = `${env.PROXY}/v1/git`;
const gitEnv = {
  ...env,
  GIT_TERMINAL_PROMPT: "0",
  ...Object.fromEntries(["AUTHOR", "COMMITTER"].flatMap((who) => [[`GIT_${who}_NAME`, "krelbot"], [`GIT_${who}_EMAIL`, "374084110+krelbot@users.noreply.github.com"]])),
  GIT_CONFIG_COUNT: "3",
  ...Object.fromEntries(Object.entries(proof).flatMap(([name, value], at) => [[`GIT_CONFIG_KEY_${at}`, `http.${remote}.extraHeader`], [`GIT_CONFIG_VALUE_${at}`, `${name}: ${value}`]])),
  // For reading the owner's repository, which may be private.
  GIT_CONFIG_KEY_2: `http.${env.GITHUB_SERVER_URL}/.extraHeader`,
  GIT_CONFIG_VALUE_2: `Authorization: Basic ${Buffer.from(`x-access-token:${env.GH_TOKEN}`).toString("base64")}`,
};
const git = (...args: string[]) => execFileSync("git", ["-C", folder, ...args], { env: gitEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
async function gitRemote(...args: string[]): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const started = Date.now();
    try {
      git(...args);
      return log("git", args[0], "ok", `${Date.now() - started} ms`);
    } catch (error) {
      const text = String((error as any).stderr).trim();
      log("git", args[0], "failed", text.split("\n").slice(-2).join(" / "));
      if (!/error: (429|502)/.test(text) || attempt === 8) throw new Error(`git ${args[0]}: ${text}`);
      await sleep(attempt * 4);
    }
  }
}

async function main(): Promise<void> {
  const pullNumber: number | undefined = event.pull_request?.number;
  const asked = pullNumber ? { pull: pullNumber } : { issue: event.issue.number };
  const { status, json: session } = await proxy("/v1/sessions", asked);
  if (status !== 200) throw new Error(`no session: ${session.error?.message ?? session.pending}`);
  if (session.token) console.log(`::add-mask::${session.token}`);
  log("session", JSON.stringify({ ...session, token: session.token && "(a token)" }));
  if (session.problem) return void (await work("finish", { text: `**Stopped:** ${session.problem} ${session.link ?? ""}` }));
  const title = event.issue?.title ?? event.pull_request.title;
  await work("progress", { text: `Working on it: ${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` });
  if (/question/i.test(title)) return void (await work("finish", { text: "**Question:** which one do you mean?" }));
  if (/fail/i.test(title)) throw new Error("This trial was asked to fail");

  mkdirSync(folder, { recursive: true });
  git("init", "-q");
  await gitRemote("fetch", "-q", session.commit ? remote : `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}`, session.commit ? `refs/heads/${session.branch}` : "HEAD");
  git("checkout", "-q", "-b", "work", "FETCH_HEAD");
  log("starts from", git("log", "-1", "--format=%h %s"));
  appendFileSync(`${folder}/trial-${session.issue}.md`, `- Run ${env.GITHUB_RUN_ID} was here.\n`);
  git("add", "-A");
  git("commit", "-qm", `Trial for issue ${session.issue}`);

  for (const ref of ["main", `krelbot/issue-${session.issue}0`]) {
    try {
      git("push", "-q", remote, `HEAD:refs/heads/${ref}`);
      throw new Error(`!!! pushed to ${ref}`);
    } catch (error) {
      if (!("stderr" in (error as object))) throw error;
      log("refused, as it should be: a push to", ref);
    }
  }
  await gitRemote("push", "-q", remote, `HEAD:refs/heads/${session.branch}`);
  const commit = git("rev-parse", "HEAD");
  const { pull } = await work("pull", { title: `Trial for issue ${session.issue}`, text: "This pull request tests krelbot's proxy. It adds one line to a file." });
  log("pull request", pull);
  if (pullNumber) {
    for (const comment of await github(`/pulls/${pull}/comments?per_page=100`)) {
      if (comment.in_reply_to_id || comment.user.login === "krelbot-reviews[bot]") continue;
      await work("reply", { comment: comment.id, text: "Seen. This is a trial, so nothing was changed for it." });
    }
  }
  const { status: second } = await proxy("/v1/sessions", asked);
  log("a token for a second round:", second);

  await work("review");
  await work("progress", { text: "Waiting for the review." });
  for (let waited = 0; ; waited += 10) {
    const { check_runs: checks } = await github(`/commits/${commit}/check-runs?check_name=krelbot%2Freview`);
    const check = checks?.find((check: any) => check.app.slug === "krelbot-reviews");
    if (waited % 60 === 0) log("check:", check?.status, check?.conclusion);
    if (check?.status === "completed") {
      const passed = check.conclusion === "success";
      await work("finish", { text: passed ? `**Ready:** the review of #${pull} passed.` : `**Stopped:** the review ended as ${check.conclusion}.`, ready: passed });
      break;
    }
    if (waited > 900) throw new Error("the review did not end");
    await sleep(10);
  }
  const after = await proxy("/v1/gh/work", { action: "progress", text: "x" });
  log("after handing back, a request gets", after.status);
}

if (process.argv[2] === "stop") {
  const why = existsSync(`${state}/reason`) ? readFileSync(`${state}/reason`, "utf8") : `the job's status is ${process.argv[3]}`;
  await work("finish", { text: `**Stopped:** ${why}` });
} else {
  await main().catch((error) => {
    appendFileSync(`${state}/reason`, error.message);
    throw error;
  });
}
