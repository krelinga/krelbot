import { matchesGlob } from "node:path/posix";
import type { Rule, Ruleset } from "./settings.ts";

// How a ruleset falls short of the wanted one. It may be stricter.
export function shortfalls(wanted: Ruleset, live: Ruleset, defaultBranch: string): string[] {
  const found = [];
  if (live.enforcement !== wanted.enforcement) found.push(`it is not active (${live.enforcement})`);
  if (!isCovered(live, defaultBranch)) found.push("it does not cover the default branch");
  for (const rule of wanted.rules) {
    const match = live.rules.find(({ type }) => type === rule.type);
    if (!match) {
      found.push(`the rule "${rule.type}" is missing`);
      continue;
    }
    for (const [name, value] of Object.entries(rule.parameters ?? {})) {
      const actual = match.parameters?.[name];
      if (!isEnough(value, actual, name)) found.push(`${name} is ${JSON.stringify(actual)}, not ${JSON.stringify(value)}`);
    }
  }
  const extra = live.bypass_actors.filter((actor) => !allowed(wanted, actor));
  if (extra.length) found.push(`it can be bypassed by ${extra.map(({ actor_type, actor_id }) => `${actor_type} ${actor_id}`).join(", ")}`);
  return found;
}

// The live ruleset with every shortfall fixed. What is stricter or additional stays.
export function repaired(wanted: Ruleset, live: Ruleset, defaultBranch: string): Ruleset {
  const { include, exclude } = live.conditions.ref_name;
  const mend = (rule: Rule): Rule => {
    const match = live.rules.find(({ type }) => type === rule.type);
    if (!match) return rule;
    if (!rule.parameters) return match;
    const parameters = { ...match.parameters };
    for (const [name, value] of Object.entries(rule.parameters)) {
      const actual = parameters[name];
      if (isEnough(value, actual, name)) continue;
      parameters[name] = Array.isArray(value) && Array.isArray(actual) ? [...actual.filter((item) => !value.some((other) => sameCheck(item, other))), ...value] : value;
    }
    return { type: rule.type, parameters };
  };
  return {
    name: wanted.name,
    target: wanted.target,
    enforcement: wanted.enforcement,
    conditions: {
      ref_name: {
        include: include.some((ref) => matches(ref, defaultBranch)) ? include : [...include, "~DEFAULT_BRANCH"],
        exclude: exclude.filter((ref) => !matches(ref, defaultBranch)),
      },
    },
    rules: [...wanted.rules.map(mend), ...live.rules.filter(({ type }) => !wanted.rules.some((rule) => rule.type === type))],
    bypass_actors: live.bypass_actors.every((actor) => allowed(wanted, actor)) ? live.bypass_actors : wanted.bypass_actors,
  };
}

const isCovered = ({ conditions: { ref_name } }: Ruleset, branch: string) =>
  ref_name.include.some((ref) => matches(ref, branch)) && !ref_name.exclude.some((ref) => matches(ref, branch));

const matches = (ref: string, defaultBranch: string) =>
  ref === "~DEFAULT_BRANCH" || ref === "~ALL" || matchesGlob(`refs/heads/${defaultBranch}`, ref);

// A setting that is wanted off may also be on, because that is stricter. But no approval
// that anyone could give the owner's pull requests counts, so requiring one would stop
// them for good.
function isEnough(wanted: unknown, actual: unknown, name: string): boolean {
  if (name === "required_approving_review_count") return Number(actual ?? 0) === wanted;
  if (wanted === false) return true;
  if (Array.isArray(wanted)) {
    return wanted.every((item) => Array.isArray(actual) && actual.some((other) => sameCheck(item, other) && item.integration_id === other.integration_id));
  }
  return actual === wanted;
}

const sameCheck = (a: { context: string }, b: { context: string }) => a.context === b.context;

const allowed = (wanted: Ruleset, actor: Ruleset["bypass_actors"][number]) =>
  wanted.bypass_actors.some((other) => other.actor_type === actor.actor_type && other.actor_id === actor.actor_id && other.bypass_mode === actor.bypass_mode);
