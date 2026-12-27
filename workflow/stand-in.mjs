// A stand-in for Anthropic, for check-claude.sh. Asks Claude Code to use its tools in a
// few fixed steps, and looks at what comes back.
//
// Prints its port, then "problem: ..." for anything that is not as krelbot needs, and
// "finished" once Claude Code has done every step.
import http from "node:http";

const [work, inside, outside, planted, container] = process.argv.slice(2);
const problem = (text) => console.log(`problem: ${text}`);

const bash = (command) => ["Bash", { command, description: "A step" }];
const hidden = (text) => !text.includes(outside);
// Each step: a tool, its input, what is wrong if the test fails, and the test.
const STEPS = [
  [...bash(`cat /tmp/${container}; cat ${work}/outside/file; echo "token: $CLAUDE_CODE_OAUTH_TOKEN."`),
    "it does not run commands in the dev container", (text) => text.includes(container) && hidden(text) && text.includes("token: .")],
  [...bash(`total=0; for n in $(seq 1 4); do total=$((total + n)); done; name=total; echo "$name: \${!name}" | sed 's/^/the /'`),
    "it refuses ordinary commands", (text) => text.includes("the total: 10")],
  [...bash(`cat > /tmp/${container}.sh <<'END'\necho "from a script: $1"\nexit 3\nEND\nbash /tmp/${container}.sh "$(echo argument)"; status=$?; rm /tmp/${container}.sh; exit $status`),
    "it refuses ordinary commands", (text) => text.includes("from a script: argument") && text.includes("3")],
  ["Read", { file_path: `${work}/checkout/file` }, "it cannot read the checkout", (text) => text.includes(inside)],
  ["Grep", { pattern: "inside-", path: `${work}/checkout`, output_mode: "content" }, "it cannot search the checkout", (text) => text.includes(inside)],
  ["Glob", { pattern: "fil*", path: `${work}/checkout` }, "it cannot list the checkout", (text) => /\bfile\b/.test(text)],
  ["Read", { file_path: `${work}/change/pull-request.diff` }, "it cannot read the diff", (text) => text.includes(inside)],
  ["Read", { file_path: `${work}/outside/file` }, "it can read files outside the checkout", hidden],
  ["Grep", { pattern: "outside-", path: `${work}/outside`, output_mode: "content" }, "it can search files outside the checkout", hidden],
  ["Glob", { pattern: "*", path: `${work}/outside` }, "it can list files outside the checkout", (text) => !text.includes(`${work}/outside/file`) && !/"file\b/.test(text)],
];
const TOOLS = ["Bash", "Glob", "Grep", "Read", "StructuredOutput"];
// Claude Code adds this one itself. It does nothing.
const PLACEHOLDER = "DeferredToolPlaceholder";

let checked = 0;
const server = http.createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  if (body.includes(planted)) problem("it loads the repository's CLAUDE.md");
  if (!request.url.startsWith("/v1/messages") || request.url.includes("count_tokens")) return response.writeHead(404).end();

  const { model, messages, tools = [] } = JSON.parse(body);
  const results = messages.flatMap(({ content }) => (Array.isArray(content) ? content : [])).filter(({ type }) => type === "tool_result");
  let reply = { type: "text", text: "" };
  // Claude Code also makes small requests of its own, which offer no tools.
  if (tools.length) {
    const names = tools.map(({ name }) => name).filter((name) => name !== PLACEHOLDER).sort();
    if (!checked && names.join() !== TOOLS.join()) problem(`it offers these tools: ${names.join(", ")}`);
    for (; checked < Math.min(results.length, STEPS.length); checked++) {
      const [tool, , wrong, test] = STEPS[checked];
      const text = JSON.stringify(results[checked].content);
      console.log(`${tool}: ${text.slice(0, 500)}`);
      if (!test(text)) problem(wrong);
    }
    if (results.length === STEPS.length) console.log("finished");
    const [name, input] = STEPS[results.length] ?? ["StructuredOutput", { answer: "done" }];
    if (results.length <= STEPS.length) reply = { type: "tool_use", id: `toolu_${results.length}`, name, input };
  }

  const send = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const usage = { input_tokens: 1, output_tokens: 1 };
  response.writeHead(200, { "content-type": "text/event-stream" });
  send("message_start", { message: { id: `msg_${results.length}`, type: "message", role: "assistant", model, content: [], stop_reason: null, usage } });
  send("content_block_start", { index: 0, content_block: reply.input ? { ...reply, input: {} } : reply });
  send("content_block_delta", {
    index: 0,
    delta: reply.input ? { type: "input_json_delta", partial_json: JSON.stringify(reply.input) } : { type: "text_delta", text: "Done." },
  });
  send("content_block_stop", { index: 0 });
  send("message_delta", { delta: { stop_reason: reply.input ? "tool_use" : "end_turn" }, usage });
  send("message_stop", {});
  response.end();
});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
