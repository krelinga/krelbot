import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { GitHub } from "./github.ts";
import { OWNER } from "./settings.ts";
import { CannotSetUp, setUp } from "./setup.ts";

const USAGE = `Usage: node setup/main.ts [--check] [--yes] REPOSITORY

Sets one of ${OWNER}'s repositories up for krelbot. Run it again until nothing is left.

  --check  Only say what is missing. Exits with 1 if anything is.
  --yes    Make every change without asking.

Uses the token in GH_TOKEN, or the login of the gh command. Pushes over SSH.`;

function readArguments() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { check: { type: "boolean" }, yes: { type: "boolean" }, help: { type: "boolean", short: "h" } },
    });
    const name = /^(?:([\w-]+)\/)?([\w.-]+)$/.exec(positionals[0] ?? "");
    if (values.help || positionals.length !== 1 || !name) return;
    return { ...values, repository: `${name[1] ?? OWNER}/${name[2]}` };
  } catch {
    return;
  }
}

function findToken(): string {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    throw new CannotSetUp("Sign in with `gh auth login` first, or set GH_TOKEN.");
  }
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) throw new CannotSetUp("There is no terminal to ask in. Use --check or --yes.");
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await terminal.question(`         ${question} [y/N] `)).trim());
  } finally {
    terminal.close();
  }
}

const options = readArguments();
if (!options) {
  console.error(USAGE);
  process.exit(2);
}
try {
  const finished = await setUp(options.repository, {
    github: new GitHub(findToken()),
    gitUrl: `git@github.com:${options.repository}.git`,
    checkOnly: options.check ?? false,
    confirm: options.yes ? async () => true : confirm,
    say: (line) => console.log(line),
  });
  if (finished) console.log("\nEverything is in place.");
  process.exitCode = finished ? 0 : 1;
} catch (error) {
  console.error(`\n${error instanceof CannotSetUp ? error.message : `Something went wrong. ${(error as Error).message}`}`);
  process.exitCode = 2;
}
