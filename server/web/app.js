const $ = (query, root = document) => root.querySelector(query);
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const pages = {
  overview: "运行概览",
  providers: "供应商与路由",
  capabilities: "模型能力",
  keys: "应用密钥",
  access: "接入与公网",
};
const formats = {
  openai_chat: "OpenAI Chat",
  openai_responses: "OpenAI Responses",
  anthropic: "Anthropic Messages",
};
const policies = {
  priority: "优先级",
  round_robin: "轮询",
  least_outstanding: "最少请求",
};
const paths = {
  overview: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  providers:
    "M5 5h14a2 2 0 0 1 2 2v3H3V7a2 2 0 0 1 2-2ZM3 14h18v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM7 7.5h.1M7 16.5h.1",
  capabilities: "m12 3 10 5-10 5L2 8l10-5ZM2 12l10 5 10-5M2 16l10 5 10-5",
  keys: "M14 14a6 6 0 1 0-4-4l-7 7v4h4v-3h3v-2l2-2z M16 8h.1",
  access: "M12 3l8 3v6q0 6-8 10-8-4-8-10V6zM8 12l3 3 5-6",
  refresh: "M20 10a8 8 0 1 0-.8 6M20 4v6h-6",
  add: "M12 5v14M5 12h14",
  arrow: "M5 12h14M13 6l6 6-6 6",
  copy: "M9 9h11v12H9z M5 15H3V3h11v2",
  activity: "M2 12h5l3-9 4 18 3-9h5",
};
const icon = (name) =>
  `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="${paths[name]}"/></svg>`;
const btn = (action, text, cls = "", id = "") =>
  `<button type="button" class="${cls}" data-act="${action}" data-id="${esc(id)}">${text}</button>`;
const pill = (label, color = "") =>
  `<span class="pill ${color}">${esc(label)}</span>`;
const copy = (value) =>
  `<span class="copy"><code>${esc(value)}</code>${btn("copy", icon("copy") + '<span class="sr">复制</span>', "quiet")}</span>`;
const opts = (list, val) =>
  Object.entries(list)
    .map(
      ([k, v]) =>
        `<option value="${esc(k)}" ${k === val ? "selected" : ""}>${esc(v)}</option>`,
    )
    .join("");
const date = (s) =>
  s
    ? new Date(s * 1000).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "尚未使用";
const count = (n) => Number(n).toLocaleString("zh-CN");
const modal = $("dialog");
const view = $("#view");
let token = "",
  state = null,
  page = "overview",
  timer,
  busy = false,
  version = 0;
$("#refresh").innerHTML = icon("refresh");
$("nav").innerHTML = Object.entries(pages)
  .map(([id, label]) => btn("page", icon(id) + label, "", id))
  .join("");

async function api(path, method = "GET", body) {
  const session = token;
  const result = await fetch("/manage/" + path, {
    method,
    cache: "no-store",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + session,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (session !== token) throw new Error("登录状态已改变");
  const data =
    result.status === 204 ? null : await result.json().catch(() => null);
  if (!result.ok) {
    if (result.status === 401) logout();
    throw new Error(
      data?.error?.message || "请求失败，状态码 " + result.status,
    );
  }
  return data;
}

function logout() {
  token = "";
  state = null;
  capQuery = "";
  capFilter = "all";
  version++;
  modal.close();
  modal.replaceChildren();
  view.replaceChildren();
  $("#root").hidden = true;
  $("#welcome").hidden = false;
  $("#token").value = "";
  $("#error").textContent = "";
  $("#token").focus();
}
function notify(text) {
  const n = $("#notice");
  n.textContent = text;
  n.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (n.hidden = true), 3800);
}
async function load() {
  const turn = ++version;
  const next = await api(
    page === "capabilities" ? "state?capabilities=true" : "state",
  );
  if (turn !== version || !token) return;
  state = next;
  $("#welcome").hidden = true;
  $("#root").hidden = false;
  $("#sync").textContent = new Date().toLocaleTimeString("zh-CN") + " 已同步";
  $("#version").textContent = state.arch + "  ·  v" + state.build.version;
  render();
}
$("#login").onsubmit = async (e) => {
  e.preventDefault();
  const input = $("#token");
  token = input.value.trim();
  input.value = "";
  const submit = $("#login button");
  submit.disabled = true;
  try {
    page = "overview";
    await load();
  } catch (err) {
    token = "";
    $("#error").textContent = err.message;
  } finally {
    submit.disabled = false;
  }
};
function table(columns, rows) {
  const header = columns.map((c) => `<th scope="col">${esc(c)}</th>`).join("");
  const body = rows
    .map(
      (row) =>
        `<tr>${row.map((cell, i) => `<td data-title="${esc(columns[i])}">${cell}</td>`).join("")}</tr>`,
    )
    .join("");
  return `<div class="scroll"><table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table></div>`;
}
function section(title, body, action = "") {
  return `<section class="panel"><div class="row"><h2>${title}</h2>${action}</div>${body}</section>`;
}
function metric(label, value, note) {
  return `<article class="metric"><small>${label}</small><strong>${value}</strong><small>${note}</small></article>`;
}
function aliases() {
  return [
    ...new Set(
      state.providers
        .filter((p) => p.enabled)
        .flatMap((p) => p.models.filter((m) => m.enabled).map((m) => m.alias)),
    ),
  ];
}
function outcome(r) {
  const good =
    ["direct_success", "fallback_success"].includes(r.outcome) ||
    (!r.outcome && r.status >= 200 && r.status < 300);
  return pill(
    {
      direct_success: "直接成功",
      fallback_success: "切换后成功",
      stream_interrupted: "流式中断",
      pending: "处理中",
      failed: "失败",
    }[r.outcome] || "HTTP " + r.status,
    good ? "ok" : r.outcome === "pending" ? "" : "bad",
  );
}
function overview() {
  const { status: s, keys, recent } = state;
  const done = s.success_requests + s.failed_requests;
  const up = s.uptime_seconds;
  const ready = aliases().length > 0;
  const item = (num, title, ok, act) =>
    btn(
      act,
      `<b>${ok ? "✓" : num}</b><span>${title}</span>${icon("arrow")}`,
      ok ? "step done" : "step",
    );
  return `<section class="hero"><div><div class="inline"><span class="led"></span><strong>网关运行中</strong></div>
 <p>已运行 ${Math.floor(up / 3600)} 小时 ${Math.floor(up / 60) % 60} 分钟　·　${esc(state.arch)}</p></div>
 ${btn("access", icon("access") + (state.publicHost ? "公网入口已启用" : "仅私网接入") + icon("arrow"), "hero-btn")}</section>
 <div class="metrics">
 ${metric("完成请求", count(done), "本次启动以来")}
 ${metric("成功率", done ? ((100 * s.success_requests) / done).toFixed(1) + "%" : "—", s.failed_requests + " 次最终失败")}
 ${metric("可用模型", aliases().length, state.providers.filter((p) => p.enabled).length + " 个启用的供应商")}
 ${metric("应用密钥", keys.length, keys.filter((k) => k.public).length + " 把有公网权限")}
 </div>
 ${!ready || !keys.length ? section("开始接入", `<div class="steps">${item(1, "添加供应商与模型", ready, ready ? "providers" : "newProvider")}${item(2, "创建应用密钥", !!keys.length, keys.length ? "keys" : "newKey")}${item(3, "查看接入地址", false, "access")}</div>`) : ""}
 ${section(
   "最近请求",
   recent.length
     ? table(
         ["时间", "应用", "模型", "最终结果", "耗时", "Tokens"],
         recent.map((r) => [
           date(r.time),
           esc(r.name),
           esc(r.model),
           outcome(r),
           `${count(r.latency)} ms`,
           count(r.tokens),
         ]),
       )
     : '<div class="empty">' +
         icon("activity") +
         "<strong>等待第一次模型调用</strong><span>完成接入后，这里会显示模型、结果和耗时。</span></div>",
   "<small>最多 30 条 · 不显示正文</small>",
 )}`;
}
function keys() {
  return section(
    "已授权的应用",
    `<p>建议每个应用使用单独的密钥。每日请求量按 UTC 00:00 重置，令牌数为今日已记录的输入与输出之和。</p>` +
      (state.keys.length
        ? table(
            [
              "应用",
              "访问范围",
              "今日请求",
              "今日 Tokens",
              "每分钟",
              "上次访问",
              "",
            ],
            state.keys.map((k) => [
              `<strong>${esc(k.name)}</strong>`,
              pill(k.public ? "私网和公网" : "仅私网", k.public ? "warn" : ""),
              `${count(k.calls)} / ${count(k.daily)}`,
              count(k.tokens),
              k.rpm,
              date(k.lastUsed),
              btn("revoke", "撤销", "danger", k.id),
            ]),
          )
        : '<p class="empty">暂无应用密钥</p>'),
    btn("newKey", icon("add") + "创建密钥", "primary"),
  );
}
function providers() {
  const list = state.providers;
  const active = new Set(aliases());
  const rules = [...new Set([...active, ...Object.keys(state.policies)])];
  const entries = list
    .map((p, i) =>
      section(
        esc(p.name) +
          " " +
          pill(
            p.enabled ? "已启用" : p.models.length ? "已停用" : "草稿",
            p.enabled ? "ok" : "",
          ),
        `<p class="url">${esc(p.baseUrl)} · ${p.maxConcurrentRequests ? "并发上限 " + p.maxConcurrentRequests : "并发仅受网关总上限约束"}</p>
 ${p.baseUrl.startsWith("http://") ? "<small>HTTP 线路已停用，启用前请改用 HTTPS。</small>" : ""}
 ${
   p.models.length
     ? table(
         ["本地别名", "上游模型", "协议", ""],
         p.models.map((m) => [
           esc(m.alias),
           esc(m.upstreamModel),
           formats[m.apiFormat],
           m.enabled ? "" : "已停用",
         ]),
       )
     : "<p>添加模型后可启用这条线路。</p>"
 }
 <div class="row foot">${btn("removeProvider", "移除供应商", "danger", i)}
 <div class="actions">${i ? btn("up", "上移", "", i) : ""}${i < list.length - 1 ? btn("down", "下移", "", i) : ""}</div></div>`,
        btn("editProvider", "编辑", "", i),
      ),
    )
    .join("");
  return (
    `<div class="row wrap"><small>相同别名构成备选线路。优先级模式按下方顺序尝试。${state.overrideCount ? " 已加载 " + state.overrideCount + " 组模型能力覆盖。" : ""}</small>` +
    btn("capabilities", "查看模型能力") +
    btn("newProvider", icon("add") + "添加供应商", "primary") +
    "</div>" +
    (entries ||
      '<section class="panel empty">还没有供应商。先添加上游 API 和模型别名。</section>') +
    (rules.length
      ? section(
          "别名路由策略",
          rules
            .map((a) => {
              const policy = state.policies[a] || "priority";
              const choices =
                policy === "weighted_round_robin"
                  ? {
                      ...policies,
                      weighted_round_robin: "加权轮询（沿用桌面权重）",
                    }
                  : policies;
              return `<label class="row rule"><span>${esc(a)}${active.has(a) ? "" : "（无启用线路）"}</span><select data-alias="${esc(a)}">${opts(choices, policy)}</select></label>`;
            })
            .join(""),
        )
      : "")
  );
}
// Infer the model URL only for direct, same-port forwarding. A custom
// reverse proxy can map admin and model traffic to unrelated destinations.
function privateEndpoint({ hostname, port, protocol }, [apiPort, adminPort]) {
  const ipv4 = /^\d+\.\d+\.\d+\.\d+$/.test(hostname);
  const [first, second] = hostname.split(".").map(Number);
  const tailnet =
    (ipv4 && first === 100 && second >= 64 && second <= 127) ||
    hostname.startsWith("[fd7a:115c:a1e0:");
  const loopback =
    (ipv4 && first === 127) || hostname === "[::1]" || hostname === "localhost";
  if (
    protocol === "http:" &&
    Number(port || 80) === adminPort &&
    (tailnet || loopback)
  ) {
    return {
      url: `http://${hostname}:${apiPort}`,
      note: tailnet
        ? "已按当前面板的私网地址生成。请在连接同一 Tailscale 网络的设备上使用。"
        : "以下地址供当前设备使用。通过 SSH 接入时，请保持隧道连接。",
    };
  }
  return {
    url: `http://127.0.0.1:${apiPort}`,
    note: "下方为网关主机的回环地址。其他设备请使用实际的私网或转发地址。",
  };
}

function access() {
  const host = state.publicHost;
  const port = state.ports;
  const endpoint = privateEndpoint(location, port);
  const where = (url) =>
    `<label>OpenAI 兼容 Base URL${copy(url + "/v1")}</label><label>Anthropic 兼容 Base URL${copy(url)}</label>`;
  return (
    section("私网与本机", `<p>${endpoint.note}</p>${where(endpoint.url)}`) +
    section(
      "公网 API " + pill(host ? "策略已开启" : "已关闭", host ? "warn" : ""),
      `<p>只允许模型列表与推理接口，需具备公网权限的应用密钥。管理面板始终独立。关闭后将拒绝新的公网请求。</p>
 <div class="info">${state.publicTarget ? "已配置 HTTPS 入口 <code>https://" + esc(state.publicTarget) + "</code>。撤销最后一把公网密钥时，入口会自动关闭。" : "公网地址需要单独配置 HTTPS 反向代理，转发到 <code>127.0.0.1:" + port[2] + "</code>。开关只控制网关授权，不会修改 DNS、证书或防火墙。"}</div>
 ${host ? where("https://" + host) : ""}`,
      btn(
        host ? "closeEdge" : "openEdge",
        host ? "关闭公网" : "开启公网",
        host ? "danger" : "primary",
      ),
    ) +
    section(
      "客户端模型",
      aliases().length
        ? aliases()
            .map((a) => copy(a))
            .join("")
        : "<p>添加并启用模型后可以复制本地别名。</p>",
    )
  );
}
function render() {
  $("#title").textContent = pages[page];
  for (const b of document.querySelectorAll("nav button"))
    b.classList.toggle("selected", b.dataset.id === page);
  const expanded =
    page === "capabilities"
      ? new Set(
          Array.from(
            view.querySelectorAll(".cap-card[open]"),
            (el) => el.dataset.modelAlias,
          ),
        )
      : null;
  view.innerHTML = { overview, providers, capabilities, keys, access }[page]();
  if (expanded?.size) {
    for (const el of view.querySelectorAll(".cap-card"))
      el.open = expanded.has(el.dataset.modelAlias);
  }
}
