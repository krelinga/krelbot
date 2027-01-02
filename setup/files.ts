// Decides which files a repository needs, and looks for things that would stop krelbot
// from working there. It reads a checkout and changes nothing.

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path/posix";
import { INSTRUCTIONS, INSTRUCTIONS_MARK, OLD_INSTRUCTIONS, OWNER, PROTECTED_PATHS, REVIEWER, WORKFLOW, WORKFLOW_PATH } from "./settings.ts";

export interface Findings {
  // Files to write, with their new content.
  changes: { path: string; content: string }[];
  // Krelbot cannot review this repository until these are fixed.
  problems: string[];
  // Changes that only a person can make well.
  byHand: string[];
  // Things that the owner should look at.
  notes: string[];
}

export function inspect(checkout: string): Findings {
  const found: Findings = { changes: [], problems: [], byHand: [], notes: [] };
  const read = (path: string) => (isFile(checkout, path) ? readFileSync(join(checkout, path), "utf8") : undefined);

  if (withoutComments(read(WORKFLOW_PATH)) !== withoutComments(WORKFLOW)) found.changes.push({ path: WORKFLOW_PATH, content: WORKFLOW });
  const extra = inspectContainer(checkout, read, found);
  inspectCodeOwners(read, [...PROTECTED_PATHS, ...extra], found);
  inspectInstructions(checkout, read, found);
  inspectWorkflows(checkout, read, found);
  if (read(".github/dependabot.yml") ?? read(".github/dependabot.yaml")) {
    found.notes.push(
      `Dependabot is on. Its pull requests will need ${REVIEWER}'s approval too, and it is not known yet whether ${REVIEWER} can review them.`,
    );
  }
  for (const { path } of found.changes) {
    const link = linkIn(checkout, path);
    if (link) found.problems.push(`${link} is a symbolic link. Replace it with an ordinary file or folder first.`);
  }
  return found;
}

type Read = (path: string) => string | undefined;

// New wording in a comment should not mean a pull request in every repository.
const withoutComments = (text?: string) => text?.replace(/^\s*(#.*)?\r?\n/gm, "").trim();

// Writing through a symbolic link could change a file outside the checkout. Returns the
// first part of the path that is one.
const linkIn = (checkout: string, path: string) =>
  path
    .split("/")
    .map((_, index, parts) => parts.slice(0, index + 1).join("/"))
    .find((part) => lstatSync(join(checkout, part), { throwIfNoEntry: false })?.isSymbolicLink());

function isFile(checkout: string, path: string): boolean {
  try {
    return lstatSync(join(checkout, path)).isFile();
  } catch {
    // There is no such file, or there cannot be one.
    return false;
  }
}

// Returns the files outside .devcontainer/ that set up the container.
function inspectContainer(checkout: string, read: Read, found: Findings): string[] {
  const path = [".devcontainer/devcontainer.json", ".devcontainer.json"].find((candidate) => read(candidate) !== undefined);
  if (!path) {
    found.problems.push("There is no dev container config at .devcontainer/devcontainer.json or .devcontainer.json. Krelbot reviews only in a dev container.");
    return [];
  }
  const link = linkIn(checkout, path);
  if (link) found.problems.push(`${link} is a symbolic link. Replace it with an ordinary file or folder first, so that CODEOWNERS can protect what is in it.`);
  let config;
  try {
    config = parseConfig(read(path)!);
  } catch (error) {
    found.problems.push(`${path} could not be read: ${(error as Error).message}`);
    return [];
  }

  for (const folder of hostFolders(config)) {
    found.notes.push(`${path} mounts ${folder}. If GitHub's runners do not have that, the container will not start, and ${REVIEWER} cannot review.`);
  }

  if (!Object.keys(config.features ?? {}).some((feature) => /\/github-cli(:|@|$)/.test(feature))) {
    found.notes.push(`${path} does not add the gh command. Agents that work in this container need it to assign ${REVIEWER}, unless its image has it. The feature is ghcr.io/devcontainers/features/github-cli:1.`);
  }

  const named = [config.dockerFile, config.build?.dockerfile, config.dockerComposeFile].flat().filter((name) => typeof name === "string");
  const files = named.map((name) => join(dirname(path), name));
  if (config.dockerComposeFile) {
    found.notes.push(`${path} uses Docker Compose. If its files name others, such as a Dockerfile, add those to CODEOWNERS too. Check them for folders that GitHub's runners do not have.`);
  }
  if (config.initializeCommand) {
    // This runs on the runner itself, not in the container.
    const scripts = strings(config.initializeCommand)
      .join("\n")
      .replaceAll("${localWorkspaceFolder}/", "")
      .split(/[\s"'\\;&|()[\]{},]+/)
      .map((word) => normalize(word || "."))
      .filter((word) => isFile(checkout, word));
    files.push(...scripts);
    found.notes.push(`${path} has an initializeCommand, which runs outside the container. Files of the repository that it names: ${scripts.join(", ") || "none"}. If it runs any others, add them to CODEOWNERS.`);
  }
  return [...new Set(files)]
    .filter((file) => !file.startsWith("..") && !file.startsWith("/"))
    .map((file) => `/${file}`)
    .filter((file) => !PROTECTED_PATHS.some((covered) => file === covered || (covered.endsWith("/") && file.startsWith(covered))));
}

// A command is a string, a list of arguments, or an object with several commands.
const strings = (command: unknown): string[] =>
  typeof command === "object" && command ? Object.values(command).flatMap(strings) : [String(command)];

// Folders on the machine that starts the container. The runner has Docker's socket,
// and the checkout.
function hostFolders(config: any): string[] {
  const mounts = [config.workspaceMount, config.mounts, volumeArguments(config.runArgs)].flat().filter(Boolean);
  return mounts
    .map((mount: any) => {
      const fields = typeof mount === "string" ? Object.fromEntries(mount.split(",").map((field) => field.trim().split("="))) : mount;
      return String(fields.source ?? fields.src ?? "");
    })
    .filter((source) => /^([/~]|\$\{localEnv:)/.test(source) && source !== "/var/run/docker.sock");
}

// Rewrites "-v /a:/b" and "--mount source=/a,target=/b" as mounts.
function volumeArguments(runArgs: unknown): string[] {
  if (!Array.isArray(runArgs)) return [];
  return runArgs.flatMap((argument, index) => {
    const [flag, value = runArgs[index + 1]] = String(argument).split(/=(.*)/s);
    if (flag === "-v" || flag === "--volume") return [`source=${String(value).replace(/(?<!\{localEnv):.*/s, "")}`];
    return flag === "--mount" ? [String(value)] : [];
  });
}

// JSON with comments and trailing commas.
export function parseConfig(text: string): any {
  const string = /"(?:\\.|[^"\\])*"/.source;
  const keepStrings = (pattern: string) => (input: string) =>
    input.replace(new RegExp(`(${string})|${pattern}`, "g"), (_, kept) => kept ?? "");
  const uncommented = keepStrings(String.raw`\/\/.*|\/\*[\s\S]*?\*\/`)(text);
  return JSON.parse(keepStrings(String.raw`,(?=\s*[}\]])`)(uncommented));
}

function inspectCodeOwners(read: Read, paths: string[], found: Findings) {
  // GitHub uses the first that exists.
  const path = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"].find((candidate) => read(candidate) !== undefined);
  const text = path ? read(path)! : "";
  const missing = unprotected(text, paths.map((file) => file.replaceAll(" ", "\\ ")));
  if (!missing.length) return;
  const lines = [
    `# These control ${REVIEWER} and the container it works in, so its approval is not enough.`,
    ...missing.map((file) => `${file} @${OWNER}`),
  ];
  const before = text && `${text.trimEnd()}\n\n`;
  found.changes.push({ path: path ?? ".github/CODEOWNERS", content: `${before}${lines.join("\n")}\n` });
}

// The paths that may not need the owner's review. The last line that matches a file
// decides. Rather than work out what every pattern matches, this wants each path on a
// line of its own, or a line for all files, with no other owner on any later line.
export function unprotected(codeOwners: string, paths: string[]): string[] {
  const lines = codeOwners
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*/, "").trim())
    .filter(Boolean)
    .map((line) => {
      const [pattern, ...owners] = line.split(/(?<!\\)\s+/);
      return { pattern, byOwner: owners.length === 1 && owners[0].toLowerCase() === `@${OWNER}` };
    });
  const lastOther = lines.findLastIndex((line) => !line.byOwner);
  const safe = new Set(lines.slice(lastOther + 1).map((line) => line.pattern));
  return safe.has("*") ? [] : paths.filter((path) => !safe.has(path));
}

// Reads a file through symbolic links that stay in the checkout.
function readLinked(checkout: string, path: string): string | undefined {
  try {
    const target = relative(realpathSync(checkout), realpathSync(join(checkout, path)));
    return target.startsWith("..") ? undefined : readFileSync(join(checkout, target), "utf8");
  } catch {
    // The link leads nowhere.
    return undefined;
  }
}

function inspectInstructions(checkout: string, read: Read, found: Findings) {
  const path = "CLAUDE.md";
  const link = linkIn(checkout, path);
  const text = link ? readLinked(checkout, path) : read(path);
  if (text?.includes(INSTRUCTIONS_MARK)) {
    if (!text.includes(OLD_INSTRUCTIONS)) return;
    const updated = link ? undefined : replaceInstructions(text);
    if (updated) found.changes.push({ path, content: updated });
    else found.byHand.push(`${path} tells agents to request a review from ${REVIEWER}, which no longer starts one. Replace those instructions by hand with ${REVIEWER}'s setup/instructions.md.`);
    return;
  }
  const byHand = `Merge the instructions in ${REVIEWER}'s setup/instructions.md into it by hand, with the comment that marks them.`;
  if (link) {
    found.byHand.push(`${path} is a symbolic link. ${byHand}`);
  } else if (text && /reviewer|request\w*\s+(\S+\s+){0,3}review/i.test(text)) {
    found.byHand.push(`${path} already says something about getting reviews, and a second set of instructions could contradict it. ${byHand}`);
  } else {
    found.changes.push({ path, content: text ? `${text.trimEnd()}\n\n${INSTRUCTIONS}` : INSTRUCTIONS });
  }
}

// Replaces the section with the mark, and keeps the number of rounds, which the owner may
// have changed. Returns undefined if the section is not where the script put it.
function replaceInstructions(text: string): string | undefined {
  const sections = text.split(/^(?=## )/m);
  const old = sections.filter((section) => section.includes(INSTRUCTIONS_MARK));
  const heading = INSTRUCTIONS.split("\n", 1)[0];
  if (old.length !== 1 || !old[0].startsWith(`${heading}\n`)) return undefined;
  const rounds = /krelbot has reviewed (\S+) times without approving/;
  const kept = rounds.exec(old[0])?.[0];
  const section = kept ? INSTRUCTIONS.replace(rounds, kept) : INSTRUCTIONS;
  const updated = sections.map((other) => (other === old[0] ? (other === sections.at(-1) ? section : `${section.trimEnd()}\n\n`) : other)).join("");
  return updated.includes(OLD_INSTRUCTIONS) ? undefined : updated;
}

const COMMIT_ACTIONS = /uses:\s*(stefanzweifel\/git-auto-commit-action|ad-m\/github-push-action|EndBug\/add-and-commit)@/i;

function inspectWorkflows(checkout: string, read: Read, found: Findings) {
  const folder = ".github/workflows";
  if (!existsSync(join(checkout, folder))) return;
  for (const name of readdirSync(join(checkout, folder)).filter((file) => /\.ya?ml$/.test(file))) {
    const lines = (read(`${folder}/${name}`) ?? "").split("\n");
    lines.forEach((line, index) => {
      if (/^\s*#/.test(line) || !(/\bgit\b.*\spush\b/.test(line) || COMMIT_ACTIONS.test(line))) return;
      found.notes.push(`${folder}/${name}:${index + 1} pushes something: "${line.trim()}". The rulesets will stop it if it pushes to the default branch. Tags are fine.`);
    });
  }
}
