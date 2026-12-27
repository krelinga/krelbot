# Turns the findings and the second pass's verdicts into a review. The rules are
# fixed here so that the model never chooses the verdict itself.
# Input: {found: <find output>, judged: <refute output>}
(.judged.verdicts | map({key: (.id | tostring), value: .}) | from_entries) as $verdicts
| [.found.findings | to_entries[]
    | .key as $id | .value
    | ($verdicts[$id | tostring] // error("no verdict for finding \($id)")) as $verdict
    | select($verdict.holds)
    # Either pass may call a finding minor, but both must agree that it blocks.
    | .blocking = (.blocking and $verdict.blocking)] as $kept
| {
    event: (if any($kept[]; .blocking) then "REQUEST_CHANGES" else "APPROVE" end),
    checked: .found.checked,
    findings: $kept,
    refuted: ((.found.findings | length) - ($kept | length))
  }
