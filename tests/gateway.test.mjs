import test from "node:test";
import assert from "node:assert/strict";
import {
  clientAddress,
  configIssue,
  requestExample,
} from "../src/gateway/connection.ts";
import {
  allEnabledAliases,
  DEFAULT_CONFIG,
  firstNonEmptyList,
  maskKey,
} from "../src/gateway/helpers.ts";
import {
  finalError,
  isSuccess,
  resultLabel,
} from "../src/gateway/requestLog.ts";

import {
  mayContainMath,
  normalizeMathDelimiters,
} from "../src/gateway/markdown.ts";

const saved = { ...DEFAULT_CONFIG, localApiKey: "fixture-only" };
const stopped = { running: false, address: "", port: 0 };

test("use the bound address while running and the saved address when stopped", () => {
  assert.equal(clientAddress(saved, stopped), "http://127.0.0.1:10888");
  assert.equal(
    clientAddress(saved, { running: true, address: "127.0.0.2", port: 5555 }),
    "http://127.0.0.2:5555",
  );
});
test("wildcard listeners yield loopback URLs of the correct family", () => {
  for (const [listenAddress, expected] of [
    ["0.0.0.0", "127.0.0.1"],
    ["::", "[::1]"],
    ["0:0:0:0:0:0:0:0", "[::1]"],
    ["2001:db8::2", "[2001:db8::2]"],
  ]) {
    assert.equal(
      clientAddress({ ...saved, listenAddress }, stopped),
      "http://" + expected + ":10888",
    );
  }
  assert.equal(clientAddress({ ...saved, listenAddress: ":::" }, stopped), "");
});
test("aliases must identify enabled routes with a non-empty upstream model", () => {
  const valid = { alias: " shared ", upstreamModel: "a", enabled: true };
  const p = { enabled: true, name: "p", models: [valid] };
  const q = {
    enabled: true,
    name: "q",
    models: [{ ...valid, alias: "shared" }],
  };
  assert.deepEqual(
    allEnabledAliases({
      ...saved,
      providers: [
        p,
        q,
        { ...p, enabled: false, models: [{ ...valid, alias: "disabled" }] },
        {
          ...p,
          models: [
            { ...valid, alias: "a", enabled: false },
            { ...valid, alias: "b", upstreamModel: " " },
            { ...valid, alias: "   " },
          ],
        },
      ],
    }),
    ["shared"],
  );
  assert.equal(configIssue({ ...saved, providers: [p, q] }), null);
  assert.match(
    configIssue({
      ...saved,
      providers: [{ ...p, models: [valid, ...q.models] }],
    }),
    /重复/,
  );
  assert.match(
    configIssue({
      ...saved,
      providers: [{ ...p, models: [{ ...valid, upstreamModel: " " }] }],
    }),
    /上游模型/,
  );
});
test("invalid ports and missing local auth are caught before serialization", () => {
  for (const listenPort of [0, -1, 3.5, 65536, NaN])
    assert.ok(configIssue({ ...saved, listenPort }));
  assert.equal(configIssue({ ...saved, listenPort: 65535 }), null);
  assert.ok(configIssue({ ...saved, localApiKey: " " }));
  assert.equal(
    configIssue({ ...saved, localApiKey: "", requireAuth: false }),
    null,
  );
  assert.ok(!maskKey(saved.localApiKey).includes(saved.localApiKey));
});

for (const shell of ["curl", "PowerShell"]) {
  test(
    shell +
      " examples match the endpoint, payload and auth of all three protocols",
    () => {
      for (const [protocol, path] of [
        ["openai_chat", "chat/completions"],
        ["openai_responses", "responses"],
        ["anthropic", "messages"],
      ]) {
        const sample = (auth) =>
          requestExample(
            "http://[::1]:8080",
            "test-中文",
            protocol,
            auth,
            shell,
          );
        const command = sample(true);
        assert.ok(command.includes("http://[::1]:8080/v1/" + path));
        assert.ok(command.includes('"model":"test-中文"'));
        assert.ok(
          command.includes(
            shell === "curl"
              ? "$LLM_GATEWAY_API_KEY"
              : "$env:LLM_GATEWAY_API_KEY",
          ),
        );
        assert.equal(
          command.includes('"input":"Hello"'),
          protocol === "openai_responses",
        );
        assert.equal(
          command.includes('"messages":'),
          protocol !== "openai_responses",
        );
        assert.equal(command.includes("x-api-key"), protocol === "anthropic");
        assert.equal(command.includes("Bearer"), protocol !== "anthropic");
        assert.equal(
          command.includes('"max_tokens":256'),
          protocol === "anthropic",
        );
        assert.equal(
          sample(false).includes("anthropic-version"),
          protocol === "anthropic",
        );
        assert.doesNotMatch(
          sample(false),
          /LLM_GATEWAY_API_KEY|Authorization|x-api-key/,
        );
      }
    },
  );
}
test("quoted model names remain JSON data inside each shell literal", () => {
  const alias = 'O\'Brien "$HOME"\\中文';
  const sample = (shell) =>
    requestExample(
      "http://127.0.0.1:10888",
      alias,
      "openai_responses",
      true,
      shell,
    );
  assert.ok(sample("curl").includes("O'\\''Brien"));
  assert.ok(sample("PowerShell").includes("O''Brien"));
  assert.equal(
    JSON.parse(
      sample("curl").split("-d '")[1].slice(0, -1).replaceAll("'\\''", "'"),
    ).model,
    alias,
  );
  assert.equal(
    JSON.parse(
      sample("PowerShell")
        .split("$body = '")[1]
        .split("'\n")[0]
        .replaceAll("''", "'"),
    ).model,
    alias,
  );
});

test("an earlier 400 cannot turn a successful fallback into a final error", () => {
  const log = {
    statusCode: 200,
    errorMessage: "prior rejection",
    evidence: {
      outcome: "fallback_success",
      attempts: [
        { outcome: "failed", statusCode: 400, error: "prior rejection" },
        { outcome: "success", statusCode: 200 },
      ],
    },
  };
  assert.equal(isSuccess(log), true);
  assert.equal(resultLabel(log), "切换后成功");
  assert.equal(finalError(log), undefined);
});
test("a broken stream stays failed after HTTP 200 and skipped attempts", () => {
  const log = {
    statusCode: 200,
    evidence: {
      outcome: "stream_interrupted",
      attempts: [
        { outcome: "failed", error: "early" },
        { outcome: "stream_interrupted", error: "incomplete" },
        { outcome: "skipped" },
      ],
    },
  };
  assert.equal(isSuccess(log), false);
  assert.equal(resultLabel(log), "流式中断");
  assert.equal(finalError(log), "incomplete");
  assert.equal(isSuccess({ statusCode: 204 }), true);
});
test("explicit reasoning names take precedence over registry spellings", () => {
  assert.deepEqual(firstNonEmptyList([], ["max"], ["xhigh"]), ["max"]);
  assert.deepEqual(firstNonEmptyList(["high"], ["max"], ["xhigh"]), ["high"]);
});

test("math delimiters preserve code, literal placeholder text and LaTeX line breaks", () => {
  const code = "```js\n\\\\[x\\\\]\n```\n`\\(code\\)` MATHSKIP0 ";
  const partial = "```text\n\\[unfinished\\]";
  assert.equal(normalizeMathDelimiters(partial), partial);
  const input = code + "\\(inline\\) and \\[a\\\\b\\]";
  assert.equal(
    normalizeMathDelimiters(input),
    code + "$inline$ and $$a\\\\b$$",
  );
  assert.equal(normalizeMathDelimiters("a MATHSKIP19 b"), "a MATHSKIP19 b");
});
test("only load the math renderer for possible math or a math fence", () => {
  assert.equal(
    mayContainMath(normalizeMathDelimiters("`\\(literal\\)`")),
    false,
  );
  for (const text of [
    "$x$",
    "\\(x\\)",
    "\\[y\\]",
    "```math\nz\n```",
    "~~~ math\nx\n~~~",
  ]) {
    assert.equal(mayContainMath(normalizeMathDelimiters(text)), true);
  }
});

test("capability preview sends only route evidence and retains unknown limits", async () => {
  const { draftProviders, capValue, flags } =
    await import("../src/gateway/capabilities.ts");
  const [preview] = draftProviders([
    {
      id: "main",
      name: "Main",
      enabled: true,
      baseUrl: "https://private.example",
      apiKey: "fixture",
      customHeaders: { "X-Account": "fixture" },
      notes: "private",
      models: [{ alias: "demo", upstreamModel: "model" }],
      cachedModels: [{ id: "model", metadata: { contextLength: 1024 } }],
    },
  ]);
  assert.equal(preview.cachedModels[0].metadata.contextLength, 1024);
  assert.doesNotMatch(
    JSON.stringify(preview),
    /fixture|private|apiKey|customHeaders/,
  );
  assert.equal(capValue(undefined), "未知");
  assert.equal(capValue(["low", "high"]), "low · high");
  const route = { active: true, local: {}, manual: null, conflicts: [] };
  const alias = {
    effective: {
      contextLength: 1024,
      maxOutputTokens: 512,
      inputModalities: ["text"],
    },
    routes: [route],
    conflicts: [],
    disjoint: [],
  };
  assert.deepEqual(flags(alias), {
    active: 1,
    manual: false,
    unknown: true,
    conflict: false,
  });
  assert.deepEqual(
    flags({
      ...alias,
      conflicts: ["reasoningLevels"],
      disjoint: ["reasoningLevels"],
    }),
    { active: 1, manual: false, unknown: false, conflict: true },
  );
  assert.equal(
    flags({
      ...alias,
      effective: null,
      routes: [{ ...route, active: false, manual: { contextLength: 500 } }],
    }).manual,
    true,
  );
});
