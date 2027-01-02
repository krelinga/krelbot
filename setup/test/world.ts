// A stand-in for GitHub, with one repository that has a real git remote.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GitHub } from "../github.ts";
import { type Ruleset } from "../settings.ts";
import { setUp } from "../setup.ts";

const identity = { GIT_AUTHOR_NAME: "Owner", GIT_AUTHOR_EMAIL: "owner@example.com", GIT_COMMITTER_NAME: "Owner", GIT_COMMITTER_EMAIL: "owner@example.com" };
Object.assign(process.env, identity, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" });

export const WITH_GH = { features: { "ghcr.io/devcontainers/features/github-cli:1": {} } };
export const CONTAINER = { ".devcontainer/devcontainer.json": JSON.stringify({ image: "node", ...WITH_GH }) };

export class World {
  readonly folder = mkdtempSync(join(tmpdir(), "krelbot-setup-test-"));
  readonly remote = join(this.folder, "remote.git");
  repository: any = { size: 1, default_branch: "main", archived: false, owner: { login: "krelinga" }, permissions: { admin: true } };
  collaborator = false;
  invitations: { id: number; expired: boolean; invitee: { login: string } }[] = [];
  pulls: any[] = [];
  approvals = 0;
  rulesets: (Ruleset & { id: number })[] = [];
  noRulesets = false;
  // Every request that changes something.
  changes: string[] = [];
  #server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const [status, body] = this.#answer(request.method!, request.url!, text ? JSON.parse(text) : undefined);
    response.writeHead(status).end(body === undefined ? "" : JSON.stringify(body));
  });

  constructor(files: Record<string, string> = CONTAINER) {
    this.git(this.folder, "init", "--quiet", "--bare", "--initial-branch=main", this.remote);
    this.commit(files);
  }

  git(cwd: string, ...args: string[]) {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  }

  // Adds files to the default branch.
  commit(files: Record<string, string>) {
    this.#change((checkout) => {
      for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(checkout, path)), { recursive: true });
        writeFileSync(join(checkout, path), content);
      }
    });
  }

  link(path: string, target: string) {
    this.#change((checkout) => {
      mkdirSync(dirname(join(checkout, path)), { recursive: true });
      symlinkSync(target, join(checkout, path));
    });
  }

  #change(make: (checkout: string) => void) {
    const checkout = mkdtempSync(join(this.folder, "checkout-"));
    this.git(checkout, "init", "--quiet", "--initial-branch=main");
    this.git(checkout, "remote", "add", "origin", this.remote);
    if (this.git(this.remote, "branch")) this.git(checkout, "pull", "--quiet", "origin", "main");
    make(checkout);
    this.git(checkout, "add", "--all");
    this.git(checkout, "commit", "--quiet", "--message", "Change files");
    this.git(checkout, "push", "--quiet", "origin", "HEAD:main");
  }

  read = (path: string, ref = "main") => this.git(this.remote, "show", `${ref}:${path}`);

  // What the owner does to a pull request that krelbot approved.
  merge() {
    const pull = this.pulls.pop();
    this.git(this.remote, "update-ref", "refs/heads/main", pull.head.ref);
    this.approvals++;
  }

  async run({ checkOnly = false, answer = true } = {}) {
    if (!this.#server.listening) await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
    const { port } = this.#server.address() as AddressInfo;
    const before = this.changes.length;
    const output: string[] = [];
    const questions: string[] = [];
    const finished = await setUp("krelinga/example", {
      github: new GitHub("token", `http://127.0.0.1:${port}`),
      gitUrl: `file://${this.remote}`,
      checkOnly,
      confirm: async (question) => (questions.push(question), answer),
      say: (line) => output.push(line),
    });
    return { finished, output: output.join("\n"), questions: questions.length, changes: this.changes.slice(before) };
  }

  close() {
    this.#server.close();
    this.#server.closeAllConnections();
    rmSync(this.folder, { recursive: true, force: true });
  }

  #answer(method: string, url: string, body: any): [number, any?] {
    const path = url.replace(/\?.*/, "").replace("/repos/krelinga/example", "");
    const isQuery = path === "/graphql";
    if (method !== "GET" && !isQuery) this.changes.push(`${method} ${path}`);
    const id = Number(/^\/(?:rulesets|invitations)\/(\d+)$/.exec(path)?.[1]);
    const ruleset = this.rulesets.find((other) => other.id === id);
    switch (`${method} ${path.replace(/\d+$/, "ID")}`) {
      case "GET ":
        return [200, this.repository];
      case "GET /branches/main":
        return this.repository.size ? [200, {}] : [404, {}];
      case "GET /collaborators/krelbot":
        return this.collaborator ? [204] : [404, {}];
      case "PUT /collaborators/krelbot":
        this.invitations.push({ id: this.invitations.length + 1, expired: false, invitee: { login: "krelbot" } });
        return [201, this.invitations.at(-1)];
      case "GET /invitations":
        return [200, this.invitations];
      case "DELETE /invitations/ID":
        this.invitations = this.invitations.filter((invitation) => invitation.id !== id);
        return [204];
      case "GET /pulls":
        return [200, this.pulls];
      case "POST /pulls":
        this.pulls.push({ html_url: "https://github.test/pull/1", head: { ref: body.head, repo: { full_name: "krelinga/example" } } });
        return [201, this.pulls.at(-1)];
      case "POST /graphql":
        if (body.variables?.reviewer !== "krelbot-reviews[bot]") return [200, { errors: [{ message: "wrong reviewer" }] }];
        return [200, { data: { repository: { pullRequests: { nodes: [{ reviews: { totalCount: this.approvals } }] } } } }];
      case "GET /rulesets":
        // The list leaves out the rules, as GitHub's does.
        return this.noRulesets
          ? [403, { message: "Upgrade to GitHub Pro or make this repository public to enable this feature." }]
          : [200, this.rulesets.map(({ id, name, target, enforcement }) => ({ id, name, target, enforcement }))];
      case "GET /rulesets/ID":
        return ruleset ? [200, ruleset] : [404, {}];
      case "POST /rulesets":
        this.rulesets.push({ id: this.rulesets.length + 1, ...body });
        return [201, this.rulesets.at(-1)];
      case "PUT /rulesets/ID":
        return [200, Object.assign(ruleset!, body)];
    }
    throw new Error(`unexpected request: ${method} ${url}`);
  }
}
