import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { inspect, parseConfig, unprotected } from "../files.ts";
import { repaired, shortfalls } from "../rulesets.ts";
import { INSTRUCTIONS, PROTECTED_PATHS, RULESETS, type Ruleset, WORKFLOW } from "../settings.ts";
import { CONTAINER, WITH_GH, World } from "./world.ts";

function world(t: TestContext, files?: Record<string, string>) {
  const created = new World(files);
  t.after(() => created.close());
  return created;
}

async function finishedWorld(t: TestContext) {
  const github = world(t);
  github.collaborator = true;
  await github.run();
  github.merge();
  assert.equal((await github.run()).finished, true);
  return github;
}

test("sets a repository up in two runs, with the rulesets last", async (t) => {
  const github = world(t);
  const first = await github.run();
  assert.equal(first.finished, false);
  assert.deepEqual(first.changes, ["PUT /collaborators/krelbot", "POST /pulls"]);
  assert.match(first.output, /1\. Accept the invitation.*\n2\. Give the app access.*\n3\. Assign krelbot to https:\/\/github\.test\/pull\/1/);
  const branch = github.pulls[0].head.ref;
  assert.equal(github.read(".github/workflows/krelbot.yml", branch), WORKFLOW.trim());
  assert.equal(github.read("CLAUDE.md", branch), INSTRUCTIONS.trim());
  assert.deepEqual(unprotected(github.read(".github/CODEOWNERS", branch), PROTECTED_PATHS), []);

  // Nothing new happens until the owner has done their part.
  const waiting = await github.run();
  assert.deepEqual([waiting.finished, waiting.changes], [false, []]);

  github.collaborator = true;
  github.merge();
  const second = await github.run();
  assert.equal(second.finished, true);
  assert.deepEqual(second.changes, ["POST /rulesets", "POST /rulesets"]);
  assert.deepEqual(github.rulesets.map(({ name }) => name), ["Require krelbot", "Require code owner review"]);

  const third = await github.run();
  assert.deepEqual([third.finished, third.changes, third.questions], [true, [], 0]);
});

test("does not turn the rulesets on while anything else is missing", async (t) => {
  for (const missing of ["collaborator", "files", "approval"]) {
    const github = world(t);
    if (missing !== "files") {
      await github.run();
      github.merge();
    }
    github.collaborator = missing !== "collaborator";
    github.approvals = missing === "approval" ? 0 : 1;
    const { finished, output } = await github.run();
    assert.equal(finished, false, missing);
    assert.deepEqual(github.rulesets, [], missing);
    assert.match(output, /later {4}Turn on the ruleset "Require krelbot"/, missing);
  }
});

test("changes nothing with --check, or when the answer is no", async (t) => {
  for (const options of [{ checkOnly: true }, { answer: false }]) {
    const github = world(t);
    const { finished, changes, questions } = await github.run(options);
    assert.deepEqual([finished, changes], [false, []]);
    assert.equal(questions, options.checkOnly ? 0 : 2);
    assert.equal(github.git(github.remote, "branch", "--list"), "* main");
  }
  const github = await finishedWorld(t);
  github.rulesets[0].enforcement = "disabled";
  assert.deepEqual((await github.run({ checkOnly: true })).changes, []);
  assert.equal((await github.run({ checkOnly: true })).finished, false);
});

test("repairs a ruleset that was turned off, and a workflow file that was changed", async (t) => {
  const github = await finishedWorld(t);
  github.rulesets[0].enforcement = "disabled";
  github.commit({ ".github/workflows/krelbot.yml": WORKFLOW.replace("@v2", "@main") });
  const { finished, output, changes } = await github.run();
  assert.equal(finished, false);
  assert.match(output, /it is not active \(disabled\)/);
  assert.match(output, /-.*review\.yml@main\n.*\+.*review\.yml@v2/);
  assert.deepEqual(changes, ["POST /pulls", "PUT /rulesets/1"]);
  assert.equal(github.rulesets[0].enforcement, "active");
  github.merge();
  assert.equal((await github.run()).finished, true);
});

test("does not repair a ruleset where krelbot may not work", async (t) => {
  for (const missing of ["collaborator", "approval"]) {
    const github = await finishedWorld(t);
    github.rulesets[0].enforcement = "disabled";
    github.rulesets[1].rules = [];
    const before = structuredClone(github.rulesets);
    if (missing === "collaborator") github.collaborator = false;
    else github.approvals = 0;
    const { finished, output } = await github.run();
    assert.equal(finished, false, missing);
    assert.match(output, /later {4}Repair the ruleset "Require krelbot"/, missing);
    assert.deepEqual(github.rulesets, before, missing);
  }
});

test("sends a new invitation when the last one has expired", async (t) => {
  const github = world(t);
  github.invitations = [{ id: 7, expired: true, invitee: { login: "krelbot" } }];
  assert.deepEqual((await github.run()).changes, ["DELETE /invitations/7", "PUT /collaborators/krelbot", "POST /pulls"]);
});

test("says why a repository cannot be set up, and changes nothing", async (t) => {
  const cases: [RegExp, (github: World) => void][] = [
    [/only repositories that krelinga owns/, (github) => (github.repository.owner.login = "someone")],
    [/not an administrator/, (github) => (github.repository.permissions.admin = false)],
    [/archived/, (github) => (github.repository.archived = true)],
    [/empty/, (github) => (github.repository.size = 0)],
    [/need a paid plan.*Upgrade to GitHub Pro/, (github) => (github.noRulesets = true)],
  ];
  for (const [reason, prepare] of cases) {
    const github = world(t);
    prepare(github);
    await assert.rejects(github.run(), reason);
    assert.deepEqual(github.changes, []);
  }
  const bare = world(t, { "README.md": "No container" });
  await assert.rejects(bare.run(), /no dev container config/);
  assert.deepEqual(bare.changes, []);
});

test("never writes through a symbolic link", async (t) => {
  for (const path of [".github/workflows/krelbot.yml", ".github"]) {
    const github = world(t);
    const outside = join(github.folder, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "file"), "precious");
    github.link(path, path === ".github" ? outside : join(outside, "file"));
    await assert.rejects(github.run({ checkOnly: true }), /is a symbolic link/);
    assert.deepEqual(readdirSync(outside), ["file"], path);
    assert.equal(readFileSync(join(outside, "file"), "utf8"), "precious", path);
  }
});

test("is not finished while the instructions have to be merged by hand", async (t) => {
  const github = await finishedWorld(t);
  github.commit({ "CLAUDE.md": "Ask a reviewer." });
  const { finished, output, changes } = await github.run();
  assert.deepEqual([finished, changes], [false, []]);
  assert.match(output, /workflow file and CODEOWNERS are in place/);
  assert.match(output, /1\. CLAUDE\.md already says something/);
});

function look(t: TestContext, files: Record<string, string>, prepare = (_folder: string) => {}) {
  const folder = mkdtempSync(join(tmpdir(), "krelbot-setup-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
  prepare(folder);
  const found = inspect(folder);
  return { ...found, notes: found.notes.join("\n"), changed: Object.fromEntries(found.changes.map(({ path, content }) => [path, content])) };
}

test("reads configs with comments and trailing commas", () => {
  assert.deepEqual(parseConfig('{ // one\n "a": "x // y /* z */, }", /* two\n */ "b": [1, 2,],\n}'), { a: "x // y /* z */, }", b: [1, 2] });
});

test("adds the files that set up the container to CODEOWNERS", (t) => {
  const { changed, notes } = look(t, {
    ".devcontainer/devcontainer.json": JSON.stringify({
      build: { dockerfile: "../docker/Dev Dockerfile" },
      dockerComposeFile: ["../compose.yml", "extra.yml"],
      initializeCommand: "bash ./tools/init.sh && echo done",
    }),
    "tools/init.sh": "",
  });
  const lines = changed[".github/CODEOWNERS"].split("\n");
  for (const path of ["/docker/Dev\\ Dockerfile", "/compose.yml", "/tools/init.sh"]) assert.ok(lines.includes(`${path} @krelinga`), path);
  assert.match(notes, /initializeCommand.*it names: tools\/init\.sh\. If it runs any others/);
  assert.ok(!lines.some((line) => line.includes("extra.yml") || line.includes("echo")));
});

test("finds the scripts in every kind of initializeCommand", (t) => {
  const commands = ["set -e\ntools/init.sh", ["bash", "tools/init.sh", "x".repeat(300)], { one: "true", two: ["sh", "./tools/init.sh"] }];
  for (const initializeCommand of commands) {
    const { changed } = look(t, { ".devcontainer.json": JSON.stringify({ initializeCommand }), "tools/init.sh": "" });
    assert.match(changed[".github/CODEOWNERS"], /^\/tools\/init\.sh @krelinga$/m);
  }
});

test("copes with a file where a folder could be", (t) => {
  const { problems, changed } = look(t, { ...CONTAINER, docs: "Not a folder" });
  assert.deepEqual(problems, []);
  assert.ok(changed[".github/CODEOWNERS"]);
});

test("refuses a dev container config behind a symbolic link", (t) => {
  const { problems } = look(t, { "tools/dc/devcontainer.json": "{}" }, (folder) => symlinkSync("tools/dc", join(folder, ".devcontainer")));
  assert.match(problems[0], /^\.devcontainer is a symbolic link/);
});

test("notes folders that a runner does not have", (t) => {
  const { notes } = look(t, {
    ".devcontainer.json": JSON.stringify({
      ...WITH_GH,
      mounts: ["source=/nas/media,target=/media,type=bind", { source: "${localEnv:HOME}/bin", target: "/b", type: "bind" }, "source=cache,target=/c,type=volume", "source=/var/run/docker.sock,target=/s,type=bind"],
      runArgs: ["-v", "/nas/dev:/dev2:ro", "--volume=named:/n", "--mount", "type=bind,source=/nas/certs,target=/certs"],
    }),
  });
  for (const folder of ["/nas/media", "${localEnv:HOME}/bin", "/nas/dev", "/nas/certs"]) assert.ok(notes.includes(`mounts ${folder}.`), folder);
  assert.equal(notes.split("\n").length, 4);
});

test("notes a dev container that does not add gh", (t) => {
  const notes = (features?: object) => look(t, { ".devcontainer.json": JSON.stringify({ features }) }).notes;
  assert.match(notes(), /does not add the gh command/);
  assert.match(notes({ "ghcr.io/devcontainers/features/node:1": {} }), /does not add the gh command/);
  assert.equal(notes(WITH_GH.features), "");
  assert.equal(notes({ "ghcr.io/devcontainers/features/github-cli": {} }), "");
});

test("notes workflows that push, and Dependabot", (t) => {
  const { notes } = look(t, {
    ...CONTAINER,
    ".github/dependabot.yml": "version: 2\n",
    ".github/workflows/release.yml": "steps:\n  # git push\n  - run: git push origin main\n  - uses: stefanzweifel/git-auto-commit-action@v7\n  - run: docker push image\n",
  });
  assert.match(notes, /release\.yml:3 /);
  assert.match(notes, /release\.yml:4 /);
  assert.match(notes, /Dependabot/);
  assert.equal(notes.split("\n").length, 3);
});

test("keeps the CODEOWNERS file that is in use, and adds what is missing", (t) => {
  const own = PROTECTED_PATHS.map((path) => `${path} @krelinga`).join("\n");
  const cases: [string, string | undefined, string][] = [
    ["complete", own, ""],
    ["the owner of everything", "* @Krelinga # all of it", ""],
    ["another owner first", `*.js @someone\n${own}`, ""],
    ["one missing", own.replace("/.devcontainer.json @krelinga\n", ""), "/.devcontainer.json @krelinga"],
    ["another owner last", `${own}\n*.yml @someone`, own],
    ["a second owner", own.replace("/.github/ @krelinga", "/.github/ @krelinga @someone"), "/.github/ @krelinga"],
    ["no owner at all", `${own}\n/.github/workflows/`, own],
  ];
  for (const [name, text, added] of cases) {
    const { changed } = look(t, { ...CONTAINER, "docs/CODEOWNERS": text! });
    const result = changed["docs/CODEOWNERS"];
    if (!added) assert.equal(result, undefined, name);
    else {
      assert.ok(result.startsWith(`${text}\n\n# `), name);
      assert.equal(result.trim().split("\n").slice(-added.split("\n").length).join("\n"), added, name);
      assert.deepEqual(unprotected(result, PROTECTED_PATHS), [], name);
    }
    assert.equal(changed[".github/CODEOWNERS"], undefined, name);
  }
});

test("switches a repository from requested to assigned reviews, without a moment when nothing can merge", async (t) => {
  const github = await finishedWorld(t);
  const old = WORKFLOW.replace("[assigned]", "[review_requested]").replace("@v2", "@v1");
  const instructions = INSTRUCTIONS.replaceAll("/assignees", "/requested_reviewers").replace("reviewed five times", "reviewed three times");
  github.commit({ ".github/workflows/krelbot.yml": old, "CLAUDE.md": `# Notes\n\n${instructions}\n## More\n\nText.\n` });
  const count = () => (github.rulesets[0].rules[0].parameters as any).required_approving_review_count;
  (github.rulesets[0].rules[0].parameters as any).required_approving_review_count = 1;
  // Only krelbot the user has approved so far, which the script does not ask for.
  github.approvals = 0;

  const first = await github.run();
  assert.deepEqual(first.changes, ["POST /pulls"]);
  assert.match(first.output, /Assign krelbot to https.*run this script again before you merge it/);
  assert.equal(count(), 1);
  const branch = github.pulls[0].head.ref;
  assert.equal(github.read(".github/workflows/krelbot.yml", branch), WORKFLOW.trim());
  assert.equal(github.read("CLAUDE.md", branch), `# Notes\n\n${INSTRUCTIONS.replace("reviewed five times", "reviewed three times")}\n## More\n\nText.`);

  // The app approved it, so the rule can change before the merge.
  github.approvals = 1;
  const second = await github.run();
  assert.deepEqual(second.changes, ["PUT /rulesets/1"]);
  assert.equal(count(), 0);
  assert.match(second.output, /Merge https:\/\/github\.test\/pull\/1, once krelbot has approved it/);
  github.merge();
  const third = await github.run();
  assert.deepEqual([third.finished, third.changes], [true, []]);
});

test("replaces old instructions only where the script put them", (t) => {
  const old = INSTRUCTIONS.replaceAll("/assignees", "/requested_reviewers");
  const change = (text: string) => look(t, { ...CONTAINER, "CLAUDE.md": text });
  assert.equal(change(old).changed["CLAUDE.md"], INSTRUCTIONS);
  for (const [name, text] of [
    ["another heading", old.replace("## Getting a pull request reviewed", "## Reviews")],
    ["two copies", `${old}\n${old}`],
    ["old instructions elsewhere", `Use requested_reviewers.\n\n${old}`],
  ]) {
    const { changed, byHand } = change(text);
    assert.equal(changed["CLAUDE.md"], undefined, name);
    assert.match(byHand[0], /no longer starts one/, name);
  }
});

test("adds the instructions for agents only where nothing contradicts them", (t) => {
  const change = (text: string) => look(t, { ...CONTAINER, "CLAUDE.md": text });
  assert.equal(change("# Notes\n").changed["CLAUDE.md"], `# Notes\n\n${INSTRUCTIONS}`);
  // The owner may set another number of rounds.
  assert.equal(change(INSTRUCTIONS.replace("five", "three")).changed["CLAUDE.md"], undefined);
  const existing = change("Run `gh pr edit 1 --add-reviewer someone`.");
  assert.equal(existing.changed["CLAUDE.md"], undefined);
  assert.match(existing.byHand[0], /could contradict it/);
  const linkTo = (target: string, text = "") => look(t, { ...CONTAINER, "AGENTS.md": text }, (folder) => symlinkSync(target, join(folder, "CLAUDE.md")));
  for (const link of [linkTo("AGENTS.md"), linkTo("missing"), linkTo("/etc/passwd")]) {
    assert.equal(link.changed["CLAUDE.md"], undefined);
    assert.match(link.byHand[0], /symbolic link/);
  }
  assert.deepEqual(linkTo("AGENTS.md", INSTRUCTIONS).byHand, []);
});

test("replaces a workflow file only when more than its comments changed", (t) => {
  const path = ".github/workflows/krelbot.yml";
  assert.equal(look(t, { ...CONTAINER, [path]: `# Hello\n\n${WORKFLOW}` }).changed[path], undefined);
  assert.equal(look(t, { ...CONTAINER, [path]: WORKFLOW.replace("@v2", "@v1") }).changed[path], WORKFLOW);
});

test("finds every way that a ruleset falls short, and keeps what is stricter", () => {
  const [krelbot, codeOwner] = RULESETS;
  const other = { context: "build", integration_id: 1 };
  const parameters = (ruleset: Ruleset, type: string) => ruleset.rules.find((rule) => rule.type === type)!.parameters as any;
  const admin = { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" };
  const breakIt: [RegExp, (ruleset: Ruleset) => void][] = [
    [/not active/, (ruleset) => (ruleset.enforcement = "evaluate")],
    [/default branch/, (ruleset) => (ruleset.conditions.ref_name.include = ["refs/heads/dev"])],
    [/default branch/, (ruleset) => (ruleset.conditions.ref_name.exclude = ["refs/heads/main"])],
    [/"deletion" is missing/, (ruleset) => ruleset.rules.pop()],
    // Nobody could give the owner's pull requests an approval that counts.
    [/required_approving_review_count is 1/, (ruleset) => (parameters(ruleset, "pull_request").required_approving_review_count = 1)],
    [/dismiss_stale_reviews_on_push is false/, (ruleset) => (parameters(ruleset, "pull_request").dismiss_stale_reviews_on_push = false)],
    [/required_status_checks is/, (ruleset) => (parameters(ruleset, "required_status_checks").required_status_checks = [other])],
    [/required_status_checks is/, (ruleset) => (parameters(ruleset, "required_status_checks").required_status_checks = [other, { context: "krelbot/review" }])],
    [/bypassed by RepositoryRole 5/, (ruleset) => (ruleset.bypass_actors = [admin])],
  ];
  for (const [problem, change] of breakIt) {
    const live = structuredClone(krelbot);
    // Stricter than needed.
    parameters(live, "pull_request").require_last_push_approval = true;
    parameters(live, "pull_request").allowed_merge_methods = ["squash"];
    live.rules.unshift({ type: "required_linear_history" });
    assert.deepEqual(shortfalls(krelbot, live, "main"), []);

    change(live);
    const found = shortfalls(krelbot, live, "main");
    assert.equal(found.length, 1, String(problem));
    assert.match(found[0], problem);
    const fixed = repaired(krelbot, live, "main");
    assert.deepEqual(shortfalls(krelbot, fixed, "main"), [], String(problem));
    assert.deepEqual(parameters(fixed, "pull_request").allowed_merge_methods, ["squash"]);
    assert.ok(fixed.rules.some(({ type }) => type === "required_linear_history"));
    const checks = parameters(live, "required_status_checks").required_status_checks;
    if (checks.includes(other)) assert.deepEqual(parameters(fixed, "required_status_checks").required_status_checks, [other, { context: "krelbot/review", integration_id: 6412986 }]);
  }
  // It may cover more than the default branch, and a repair keeps that.
  const covering = (include: string[], exclude: string[] = []) => ({ ...krelbot, conditions: { ref_name: { include, exclude } } });
  const enough: [string[], string[]][] = [[["~ALL"], ["refs/heads/dependabot/**"]], [["refs/heads/main", "refs/heads/release"], []], [["refs/heads/*"], ["refs/heads/dev"]]];
  for (const [include, exclude] of enough) assert.deepEqual(shortfalls(krelbot, covering(include, exclude), "main"), []);
  assert.deepEqual(repaired(krelbot, covering(["refs/heads/release"], ["refs/heads/m*", "refs/heads/dev"]), "main").conditions.ref_name, {
    include: ["refs/heads/release", "~DEFAULT_BRANCH"],
    exclude: ["refs/heads/dev"],
  });
  // The owner may give up the bypass, but not widen it.
  assert.deepEqual(shortfalls(codeOwner, { ...codeOwner, bypass_actors: [] }, "main"), []);
  assert.deepEqual(repaired(codeOwner, { ...codeOwner, bypass_actors: [admin] }, "main").bypass_actors, codeOwner.bypass_actors);
});
