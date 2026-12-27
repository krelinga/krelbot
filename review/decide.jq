# Turns the findings and the second pass's verdicts into a review. The rules are
# fixed here so that the model never chooses the verdict itself.
# Input: {found: <find output>, judged: <refute output>}
.found.findings as $findings
| .judged.verdicts as $verdicts
# The schemas should ensure most of this, but a mistake here could approve a change.
| if ($findings | type) != "array" or ($verdicts | type) != "array" then error("findings or verdicts are missing")
  elif ([$verdicts[].id] | sort) != [range($findings | length)] then error("the verdicts do not match the findings one to one")
  elif any($findings[].blocking, $verdicts[].blocking, $verdicts[].holds; type != "boolean") then error("a finding or verdict is incomplete")
  else . end
| ($verdicts | sort_by(.id)) as $verdicts
| [$findings | to_entries[]
    | $verdicts[.key] as $verdict
    | .value
    | select($verdict.holds)
    # Either pass may call a finding minor, but both must agree that it blocks.
    | .blocking = (.blocking and $verdict.blocking)] as $kept
| {
    event: (if any($kept[]; .blocking) then "REQUEST_CHANGES" else "APPROVE" end),
    checked: .found.checked,
    findings: $kept,
    refuted: (($findings | length) - ($kept | length))
  }
