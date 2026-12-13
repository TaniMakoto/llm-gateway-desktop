// All values, conflicts and source decisions come from the same Rust resolver as /v1/models.
const capFields = {
  contextLength: "上下文",
  maxOutputTokens: "最大输出",
  inputModalities: "输入类型",
  reasoningLevels: "推理档位",
};
const capSources = {
  catalog: "内置目录",
  manual: "全局覆盖",
  upstream: "上游声明",
  local: "路由覆盖",
  intersection: "取交集",
  unknown: "未声明",
};
let capQuery = "",
  capFilter = "all";
function capText(value) {
  if (typeof value === "number") return count(value);
  return value?.length ? value.join(" · ") : "未知";
}
function capFlags(a) {
  const active = a.routes.filter((r) => r.active);
  return {
    conflict: !!(
      a.conflicts.length || a.routes.some((r) => r.conflicts.length)
    ),
    manual: a.routes.some((r) => r.manual || Object.keys(r.local).length),
    active,
    unknown:
      !!a.effective &&
      Object.keys(capFields).some(
        (k) => !a.effective[k] && !a.disjoint.includes(k),
      ),
  };
}
function capFieldsText(fields) {
  return fields.map((key) => capFields[key]).join("、");
}
function capTable(r) {
  return Object.entries(capFields)
    .map(([key, label]) => {
      const mismatch = r.conflicts.includes(key);
      const evidence = ["catalog", "manual", "upstream", "local"].filter(
        (s) => r[s]?.[key] != null,
      );
      return `<div class="cap-line${mismatch ? " differs" : ""}">
      <span>${label}</span>
      <strong>${r.sources[key] === "intersection" && !r.effective[key] ? "无共同项" : esc(capText(r.effective[key]))}</strong>
      <small>${capSources[r.sources[key]]}</small>
      ${evidence.length > 1 ? `<div class="cap-proof">${evidence.map((s) => `<span>${capSources[s]}　${esc(capText(r[s][key]))}</span>`).join("")}</div>` : ""}
    </div>`;
    })
    .join("");
}
function capRoute(r, index, row) {
  const providerIndex = state.providers.findIndex((p) => p.id === r.providerId);
  const provider = state.providers[providerIndex];
  const canRefresh = provider?.baseUrl.startsWith("https://");
  const at = r.fetchedAt && new Date(r.fetchedAt);
  const time =
    at && !isNaN(at.getTime())
      ? at.toLocaleString("zh-CN", { hour12: false })
      : "";
  const token = index + "-" + row;
  return `<article class="cap-route">
    <div class="row wrap"><h3>${esc(r.providerName)} · ${esc(r.model)}</h3>${r.active ? "" : pill("已停用")}</div>
    <small>${esc(formats[r.apiFormat])} · ${r.upstream ? (Object.keys(r.upstream).length ? "上游已匹配" : "上游仅返回模型名") : "未匹配上游缓存"}${time ? " · " + esc(time) : ""}</small>
    ${r.conflicts.length ? `<p class="cap-note">来源不一致 · ${capFieldsText(r.conflicts)}。请先刷新上游核对，再决定是否调整覆盖。</p>` : ""}
    <div class="cap-trace">${capTable(r)}</div>
    <div class="row wrap">
      ${canRefresh ? btn("capSync", icon("refresh") + "刷新上游", "", providerIndex) : "<small>需要 HTTPS 上游才能刷新</small>"}
      <div class="actions wrap">
        ${Object.keys(r.local).length ? btn("clearLocal", "清除路由覆盖", "", token) : ""}
        ${btn("capEdit", "高级设置", "", token)}
      </div>
    </div>
  </article>`;
}
function capRow(a, index) {
  const { active, conflict, manual } = capFlags(a);
  const summary = Object.entries(capFields)
    .map(
      ([key, label]) =>
        `<span><small>${label}</small><b>${a.disjoint.includes(key) ? "无共同项" : esc(capText(a.effective?.[key]))}</b></span>`,
    )
    .join("");
  return `<details class="panel cap-card" data-model-alias="${esc(a.alias)}">
    <summary><span class="cap-heading"><strong>${esc(a.alias)}</strong>
      ${a.disjoint.length ? pill("能力冲突", "bad") : conflict ? pill("有差异", "warn") : ""}
      ${manual ? pill("有覆盖") : ""}
      ${!active.length ? pill("未发布") : `<small>${active.length} 条启用线路</small>`}
      <span class="cap-expand">查看来源</span></span>
      ${a.effective ? `<span class="cap-metrics">${summary}</span>` : ""}
    </summary>
    ${a.disjoint.length ? `<p class="cap-note">${capFieldsText(a.disjoint)}没有共同项。请核对上游声明和覆盖设置，必要时将线路拆分为不同别名。</p>` : a.conflicts.length ? `<p class="cap-note">启用线路的${capFieldsText(a.conflicts)}不一致。对外使用最小限额和共同支持的选项。</p>` : ""}
    ${a.incomplete.length ? `<p>部分线路未声明${capFieldsText(a.incomplete)}，对外暂不声明这些能力。</p>` : ""}
    ${a.routes.map((r, i) => capRoute(r, index, i)).join("")}
  </details>`;
}
function capResults() {
  const query = capQuery.trim().toLowerCase();
  const rows = state.capabilities
    .map((a, i) => {
      const flags = capFlags(a);
      const haystack = [
        a.alias,
        ...a.routes.flatMap((r) => [r.providerName, r.model, r.canonicalModel]),
      ];
      if (capFilter !== "all" && !flags[capFilter]) return "";
      return haystack.some((v) => v.toLowerCase().includes(query))
        ? capRow(a, i)
        : "";
    })
    .join("");
  return (
    rows ||
    '<div class="panel empty">没有匹配的模型，试试其他名称或筛选条件。</div>'
  );
}
function capabilities() {
  if (!state.capabilities)
    return '<div class="panel empty">请刷新以读取模型能力。</div>';
  const flags = state.capabilities.map(capFlags);
  const choices = {
    all: "全部别名",
    conflict: "有差异",
    unknown: "待补全",
    manual: "有覆盖",
  };
  const counts = Object.fromEntries(
    Object.entries(choices).map(([key, label]) => [
      key,
      label + " · " + flags.filter((f) => key === "all" || f[key]).length,
    ]),
  );
  const mapped = new Set(
    state.capabilities.flatMap((a) => a.routes.map((r) => r.canonicalModel)),
  );
  const unused = Object.keys(state.overrides).filter((k) => !mapped.has(k));
  return `<section class="panel cap-tools">
    <div class="row wrap"><h2>对外模型能力</h2>${pill("自动识别", "ok")}</div>
    <p>按别名查看客户端能用的能力。展开可核对每条线路的来源。未知表示信息不足，未启用的线路不参与合并。</p>
    <div class="cap-search"><input type="search" id="cap-search" placeholder="搜索别名、模型或供应商" aria-label="搜索模型能力" value="${esc(capQuery)}">
    <select aria-label="筛选模型能力" id="cap-filter">${opts(counts, capFilter)}</select></div>
  </section>
  <div id="cap-results">${capResults()}</div>
  ${unused.length ? section("未关联的全局覆盖", unused.map((k) => `<div class="row rule"><span>${esc(k)}</span>${btn("unusedOverride", "高级设置", "", Object.keys(state.overrides).indexOf(k))}</div>`).join("")) : ""}`;
}

function parseCapForm(form) {
  const metadata = {};
  for (const [k, label] of Object.entries(capFields)) {
    const text = form.get(k).trim();
    if (!text) continue;
    if (k === "contextLength" || k === "maxOutputTokens") {
      const n = Number(text);
      if (!Number.isSafeInteger(n) || n < 1)
        throw new Error(label + "必须为正整数");
      metadata[k] = n;
    } else {
      const items = [
        ...new Set(
          text
            .toLowerCase()
            .split(/[,，\s]+/)
            .filter(Boolean),
        ),
      ];
      if (
        !items.length ||
        items.length > 64 ||
        items.some((v) => v.length > 64)
      )
        throw new Error("请检查" + label);
      metadata[k] = items;
    }
  }
  return metadata;
}

function capEdit(canonicalModel, route) {
  const manual = Object.hasOwn(state.overrides, canonicalModel)
    ? state.overrides[canonicalModel]
    : {};
  const fields = Object.entries(capFields)
    .map(([k, label]) => {
      const numeric = k === "contextLength" || k === "maxOutputTokens";
      const value = numeric ? manual[k] : manual[k]?.join(", ");
      const hint = numeric ? "留空自动识别" : "逗号分隔，留空自动识别";
      return `<label>${label}<input name="${k}" ${numeric ? 'type="number" min="1" step="1" max="9007199254740991"' : ""} value="${esc(value)}" placeholder="${hint}"></label>`;
    })
    .join("");
  dialog(
    "高级设置 · 全局覆盖",
    `<code>${esc(canonicalModel)}</code>
    <p>影响使用此模型的所有线路。留空的字段沿用自动识别。上游的限制仍然生效，路由覆盖优先。</p>
    ${route?.upstream ? "<small>上游已匹配。更高的手动限额无法扩大上游实际能力。</small>" : ""}
    <div id="cap-inputs">${fields}</div>
    ${btn("capReset", "全部恢复自动", "quiet")}`,
    "保存并应用",
    (form) =>
      api("capabilities", "POST", {
        revision: state.revision,
        canonicalModel,
        metadata: parseCapForm(form),
      }),
  );
}
