// What one review may use. The owner can change these in Cloudflare's dashboard, under
// the Worker's variables, without a deployment: "keep_vars" in wrangler.jsonc keeps them.

import type { Env } from "./env.ts";

const LIMITS = {
  // Model calls.
  MAX_REQUESTS: { usual: 200, most: 2000 },
  // From the start of the session to the end of the review. The job has to fit in the
  // limit that review.yml sets for it.
  SESSION_MINUTES: { usual: 60, most: 240 },
};

export function limit(env: Env, name: keyof typeof LIMITS): number {
  const { usual, most } = LIMITS[name];
  const setting = env[name];
  if (setting === undefined) return usual;
  const value = Number(setting);
  if (value > 0 && value <= most) return value;
  console.error({ event: "ignored a limit that makes no sense", name, setting, used: usual });
  return usual;
}
