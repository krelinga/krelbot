Assume this change is broken, and find out how.

1. Read the diff, then enough of the surrounding code to know what the changed code is given and what depends on it.
2. Look for wrong results, missed edge cases, unhandled failures, security holes, broken callers, and tests that would pass even if the code were wrong.
3. Check each suspicion by running code where you can. Prefer a small reproduction to an argument.
4. Before reporting something, try to disprove it. Report only what survives, with a concrete scenario.

Report problems this change introduces or exposes, not older ones it leaves alone. Many changes are fine: if you find nothing, return an empty list. Do not pad it.
