import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

// Run the embedded console's real access page without contacting a server.
const source = readFileSync(
  new URL("../server/web/app.js", import.meta.url),
  "utf8",
);
const access = new Script(source + "\nstate = fixture; access();");

function addresses(url, ports = [10888, 10889, 10890], publicHost = "") {
  const html = access.runInNewContext({
    document: { querySelector: () => ({}) },
    location: new URL(url),
    fixture: { ports, publicHost, providers: [] },
  });
  return Array.from(
    html.matchAll(/<code>(https?:[^<]+)<\/code>/g),
    (m) => m[1],
  );
}

test("the private API uses the console's Tailscale address and the configured model port", () => {
  assert.deepEqual(addresses("http://100.75.9.2:10889/"), [
    "http://100.75.9.2:10888/v1",
    "http://100.75.9.2:10888",
  ]);
  assert.deepEqual(
    addresses("http://[fd7a:115c:a1e0::abcd]:2211/", [3311, 2211, 4411]),
    [
      "http://[fd7a:115c:a1e0::abcd]:3311/v1",
      "http://[fd7a:115c:a1e0::abcd]:3311",
    ],
  );
});

test("an alternate SSH loopback address never points apps at the desktop gateway", () => {
  assert.deepEqual(
    addresses("http://127.0.0.2:10889/", undefined, "api.example.org/llm"),
    [
      "http://127.0.0.2:10888/v1",
      "http://127.0.0.2:10888",
      "https://api.example.org/llm/v1",
      "https://api.example.org/llm",
    ],
  );
});

test("a custom proxy or non-tailnet hostname does not become the suggested model host", () => {
  for (const url of [
    "https://admin.example.org/",
    "http://100.64.example.org:10889/",
    "http://100.63.0.1:10889/",
    "http://100.128.0.1:10889/",
    "http://100.75.9.2:21889/",
  ]) {
    assert.deepEqual(
      addresses(url),
      ["http://127.0.0.1:10888/v1", "http://127.0.0.1:10888"],
      url,
    );
  }
});

const actions = readFileSync(
  new URL("../server/web/actions.js", import.meta.url),
  "utf8",
);
const editor = new Script(
  source +
    "\n" +
    actions +
    `
  state = fixture;
  dialog = (_, fields, label, submit) => { capture.fields = fields; capture.submit = submit; };
  save = list => { capture.saved = list; };
  provider(0);
  providers();
`,
);

test("imported routes remain editable without losing metadata after removing a row", async () => {
  const capture = {};
  const base = "https://api.example.org";
  const fixture = {
    overrideCount: 2,
    policies: { spare: "weighted_round_robin" },
    providers: [
      {
        id: "remote",
        name: "Remote",
        baseUrl: base,
        enabled: false,
        maxConcurrentRequests: 0,
        models: ["unused", "spare"].map((alias, i) => ({
          alias,
          upstreamModel: alias,
          apiFormat: "openai_chat",
          metadata: { contextLength: (i + 1) * 1024 },
        })),
      },
      { id: "draft", baseUrl: base, enabled: false, models: [] },
    ],
  };
  const row = {
    dataset: { original: "1" },
    querySelector(selector) {
      return {
        "[name=model]": { value: "spare" },
        "[name=alias]": { value: "renamed" },
        select: { value: "openai_chat" },
        "[name=active]": { checked: true },
      }[selector];
    },
  };
  const element = { addEventListener() {}, querySelectorAll: () => [row] };
  const html = editor.runInNewContext({
    document: { querySelector: () => element, addEventListener() {} },
    setInterval() {},
    fixture,
    capture,
  });
  assert.match(html, /已加载 2 组模型能力覆盖/);
  assert.match(html, /草稿/);
  assert.match(html, /spare（无启用线路）/);
  assert.match(html, /value="weighted_round_robin" selected/);
  assert.match(capture.fields, /min="0" max="128" name="max" value="0"/);
  assert.match(capture.fields, /data-original="1"/);
  const form = new Map([
    ["base", base],
    ["max", "0"],
  ]);
  await capture.submit(form);
  assert.equal(capture.saved[0].models[0].metadata.contextLength, 2048);
  form.set("base", "https://other.example.org");
  await capture.submit(form);
  assert.equal(capture.saved[0].models[0].metadata, undefined);
  element.querySelectorAll = () => [];
  await capture.submit(form);
  assert.equal(capture.saved[0].models.length, 0);
  form.set("enabled", "on");
  await assert.rejects(capture.submit(form), /请先添加模型/);
});

const capabilitiesSource = readFileSync(
  new URL("../server/web/capabilities.js", import.meta.url),
  "utf8",
);
function consoleReport(code, fixture, form) {
  return new Script(
    source + "\n" + capabilitiesSource + "\nstate=fixture;" + code,
  ).runInNewContext({
    document: { querySelector: () => ({}) },
    fixture,
    form,
  });
}

test("model capability cards escape untrusted evidence and explain disjoint active routes", () => {
  const upstream = {
    contextLength: 4096,
    inputModalities: ["<img onerror=bad>"],
  };
  const route = {
    providerId: "a",
    providerName: "A & B",
    active: true,
    canonicalModel: "test",
    model: "demo",
    apiFormat: "openai_chat",
    fetchedAt: null,
    catalog: { contextLength: 8192 },
    manual: null,
    upstream,
    local: {},
    effective: upstream,
    conflicts: ["contextLength"],
    sources: {
      contextLength: "upstream",
      inputModalities: "upstream",
      maxOutputTokens: "unknown",
      reasoningLevels: "unknown",
    },
  };
  const fixture = {
    providers: [{ id: "a", baseUrl: "https://example.org" }],
    overrides: {},
    capabilities: [
      {
        alias: '<script>"',
        routes: [route],
        effective: { contextLength: 4096 },
        disjoint: ["inputModalities"],
        conflicts: ["inputModalities"],
        incomplete: ["reasoningLevels"],
      },
    ],
  };
  const html = consoleReport("capabilities()", fixture);
  for (const text of [
    "A &amp; B",
    "能力冲突",
    "无共同项",
    "内置目录",
    "上游声明",
    "刷新上游",
    "部分线路未声明推理档位",
  ])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /<script>|<img |undefined/);
  assert.match(
    consoleReport('capFilter="manual";capResults()', fixture),
    /没有匹配/,
  );
  assert.match(
    consoleReport('capQuery="a & b";capResults()', fixture),
    /查看来源/,
  );
});

test("advanced override form rejects invalid limits, normalizes lists and resets by omission", () => {
  const form = new Map([
    ["contextLength", ""],
    ["maxOutputTokens", ""],
    ["inputModalities", ""],
    ["reasoningLevels", ""],
  ]);
  const parse = () =>
    JSON.parse(consoleReport("JSON.stringify(parseCapForm(form))", {}, form));
  assert.deepEqual(parse(), {});
  form.set("contextLength", "32000");
  form.set("reasoningLevels", "Low， high, low");
  assert.deepEqual(parse(), {
    contextLength: 32000,
    reasoningLevels: ["low", "high"],
  });
  for (const bad of ["0", "-1", "1.5", "9007199254740992"]) {
    form.set("contextLength", bad);
    assert.throws(parse, /正整数/);
  }
});
