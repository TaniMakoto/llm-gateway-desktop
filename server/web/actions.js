// Loaded into the same module as the dashboard.
function dialog(title, fields, label, submit, destructive = false) {
  version++;
  if (modal.open) modal.close();
  modal.innerHTML = `<form id="editor"><h2 id="modal-title">${esc(title)}</h2>${fields}
 <div role="alert" id="modal-error"></div>
 <footer>${btn("cancel", "取消")}<button class="${destructive ? "confirm" : "primary"}">${esc(label)}</button></footer></form>`;
  const form = $("#editor");
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    version++;
    const button = $('button:not([type="button"])', form);
    button.disabled = true;
    try {
      const after = await submit(new FormData(form));
      modal.close();
      modal.replaceChildren();
      if (typeof after === "function") after();
      await load().catch(() => notify("操作已提交，请重新刷新"));
    } catch (error) {
      if ($("#modal-error")) $("#modal-error").textContent = error.message;
      else notify(error.message);
    } finally {
      busy = false;
      button.disabled = false;
    }
  };
  modal.showModal();
}
function reveal(key) {
  modal.innerHTML = `<h2 id="modal-title">保存应用密钥</h2><p>只显示这一次。请保存到密码管理器，或直接粘贴到对应的应用中。</p>${copy(key)}<footer>${btn("cancel", "已保存", "primary")}</footer>`;
  modal.showModal();
}
function newKey() {
  dialog(
    "创建应用密钥",
    `<label>应用名称<input name="name" placeholder="例如 iPhone、定时任务" maxlength="48" required></label>
 <div class="two"><label>每分钟请求上限<input type="number" min="1" max="600" value="30" name="rpm" required></label>
 <label>每日推理请求上限<input required name="daily" type="number" min="1" max="100000" value="500"></label></div>
 <label class="check"><input type="checkbox" name="public">允许这把密钥从公网调用</label>
 <small>默认只允许私网。每日上限按推理请求计数，失败也占用一次，上游切换不重复扣减。</small>`,
    "生成密钥",
    async (f) => {
      const data = await api("keys", "POST", {
        name: f.get("name"),
        rpm: +f.get("rpm"),
        daily: +f.get("daily"),
        public: f.has("public"),
      });
      return () => reveal(data.key);
    },
  );
}
function modelRow(m = {}, index = -1) {
  return `<div class="model" data-original="${index}"><div class="two"><label>上游模型<input name="model" required placeholder="上游模型 ID" value="${esc(m.upstreamModel)}"></label><label>本地别名<input name="alias" required placeholder="如 fast" value="${esc(m.alias)}"></label></div><div class="row"><label class="check"><input type="checkbox" name="active" ${m.enabled === false ? "" : "checked"}>启用</label><select aria-label="上游协议" name="protocol">${opts(formats, m.apiFormat)}</select>${btn("removeRow", "移除", "danger")}</div></div>`;
}
function clean(p) {
  const {
    id,
    baseUrl,
    name,
    enabled,
    models,
    authStyle,
    maxConcurrentRequests,
  } = p;
  return {
    id,
    baseUrl,
    name,
    enabled,
    models,
    authStyle,
    maxConcurrentRequests,
  };
}
function save(list, policies = state.policies) {
  return api("providers", "POST", {
    revision: state.revision,
    providers: list,
    policies,
  });
}
function provider(index) {
  const list = state.providers.map(clean);
  const p = list[index] ?? {};
  dialog(
    p.id ? "编辑供应商" : "添加供应商",
    `
 <div class="two"><label>供应商名称<input required name="name" maxlength="64" placeholder="如主线路" value="${esc(p.name)}"></label>
 <label>最大并发（0 不单独限制）<input type="number" required min="0" max="128" name="max" value="${p.maxConcurrentRequests ?? 4}"></label></div>
 <label>Base URL<input type="url" name="base" required placeholder="https://api.example.com/v1" value="${esc(p.baseUrl)}"></label>
 ${p.baseUrl?.startsWith("http://") ? "<small>已保留桌面 HTTP 线路。改用 HTTPS 并重新填写密钥后才可启用。</small>" : ""}
 <div class="two"><label>上游 API Key<input type="password" autocomplete="off" name="key" ${p.id ? "" : "required"} placeholder="${p.id ? "地址不变时可留空" : "供应商提供的密钥"}"></label>
 <label>鉴权方式<select name="auth">${opts({ auto: "自动", bearer: "Bearer", "x-api-key": "x-api-key" }, p.authStyle)}</select></label></div>
 <label class="check"><input type="checkbox" name="enabled" ${p.enabled === false ? "" : "checked"}>启用此供应商</label>
 <div class="row"><strong>模型路由</strong>${btn("addRow", icon("add") + "添加模型")}</div>
 <div id="models">${(p.models || [{}]).map(modelRow).join("")}</div>`,
    "保存并应用",
    async (f) => {
      const models = Array.from(modal.querySelectorAll(".model"), (el) => {
        const previous = p.models?.[el.dataset.original];
        const upstreamModel = $("[name=model]", el).value.trim();
        const apiFormat = $("select", el).value;
        const same =
          previous?.upstreamModel === upstreamModel &&
          previous.apiFormat === apiFormat &&
          p.baseUrl === f.get("base").trim().replace(/\/+$/, "");
        return {
          upstreamModel,
          alias: $("[name=alias]", el).value.trim(),
          apiFormat,
          enabled: $("[name=active]", el).checked,
          metadata: same ? previous.metadata : undefined,
        };
      });
      if (!models.length && f.has("enabled"))
        throw new Error("启用供应商前请先添加模型");
      const next = {
        id: p.id,
        name: f.get("name"),
        baseUrl: f.get("base"),
        apiKey: f.get("key"),
        enabled: f.has("enabled"),
        maxConcurrentRequests: +f.get("max"),
        authStyle: f.get("auth"),
        models,
      };
      if (p.id) list[index] = next;
      else list.push(next);
      await save(list);
    },
  );
}
function openEdge() {
  if (!state.keys.some((k) => k.public)) {
    notify("请先创建一把允许公网访问的应用密钥");
    return;
  }
  dialog(
    "确认开启公网 API",
    (state.publicTarget
      ? `<p>允许具有公网权限的应用密钥通过以下 HTTPS 地址调用模型，管理面板保持私有。</p><code>https://${esc(state.publicTarget)}</code>`
      : `<p>请确认 HTTPS 反向代理仅转发模型接口到 <code>127.0.0.1:${state.ports[2]}</code>。</p>
 <label>公网域名<input name="host" required placeholder="api.example.com"></label>`) +
      '<label class="check"><input required type="checkbox">我已确认接入地址，并了解公网模型调用可能产生费用</label>',
    "开启公网",
    (f) =>
      api("access", "POST", {
        host: state.publicTarget || f.get("host").trim().toLowerCase(),
      }),
    true,
  );
}
modal.addEventListener("cancel", (e) => {
  if (busy) e.preventDefault();
  else modal.replaceChildren();
});
async function update(action) {
  if (busy) return;
  busy = true;
  version++;
  try {
    await action();
    await load();
  } catch (err) {
    notify(err.message);
    if (state) render();
  } finally {
    busy = false;
  }
}
view.oninput = (e) => {
  if (e.target.id === "cap-search") {
    capQuery = e.target.value;
    $("#cap-results").innerHTML = capResults();
  }
};
view.onchange = (e) => {
  if (e.target.id === "cap-filter") {
    capFilter = e.target.value;
    $("#cap-results").innerHTML = capResults();
    return;
  }
  if (e.target.dataset.alias)
    update(() =>
      save(state.providers.map(clean), {
        ...state.policies,
        [e.target.dataset.alias]: e.target.value,
      }),
    );
};
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b || busy) return;
  const { act, id } = b.dataset;
  if (act === "cancel") {
    modal.close();
    modal.replaceChildren();
    return;
  }
  if (act === "copy") {
    const el = $("code", b.parentNode);
    try {
      await navigator.clipboard.writeText(el.textContent);
      if (!modal.open) notify("已复制");
      else b.textContent = "已复制";
    } catch {
      window.getSelection().selectAllChildren(el);
      if (modal.open) b.textContent = "已选中";
      else notify("已选中，请手动复制");
    }
    return;
  }
  if (act === "logout") {
    logout();
    return;
  }
  if (!state) return;
  if (act === "refresh") {
    await update(async () => {});
    return;
  }
  if (act === "page" || pages[act]) {
    version++;
    page = act === "page" ? id : act;
    if (page === "capabilities") {
      view.innerHTML =
        '<div class="panel" role="status">正在识别模型能力…</div>';
      await update(async () => {});
    } else render();
    window.scrollTo(0, 0);
    return;
  }
  if (act === "capReset") {
    for (const input of modal.querySelectorAll("#cap-inputs input"))
      input.value = "";
    $("#modal-error").textContent = "";
    return;
  }
  if (act === "capSync") {
    const provider = state.providers[+id];
    b.disabled = true;
    b.textContent = "正在读取…";
    await update(async () => {
      await api("refresh-models", "POST", {
        revision: state.revision,
        providerId: provider.id,
      });
      notify("已更新该供应商的模型列表，覆盖设置已保留");
    });
    return;
  }
  if (act === "capEdit" || act === "clearLocal") {
    const [aliasIndex, routeIndex] = id.split("-").map(Number);
    const route = state.capabilities[aliasIndex].routes[routeIndex];
    if (act === "capEdit") capEdit(route.canonicalModel, route);
    else
      dialog(
        "清除路由覆盖",
        `<p>仅清除 ${esc(route.providerName)} 的 ${esc(route.model)} 这条线路的覆盖。保留全局设置。</p>`,
        "确认清除",
        () => {
          const list = state.providers.map((p) => ({
            ...clean(p),
            models: p.models.map((m) => ({ ...m })),
          }));
          list.find((p) => p.id === route.providerId).models[
            route.modelIndex
          ].metadata = {};
          return save(list);
        },
        true,
      );
    return;
  }
  if (act === "unusedOverride") {
    capEdit(Object.keys(state.overrides)[+id]);
    return;
  }
  if (act === "newKey") newKey();
  if (act === "openEdge") openEdge();
  if (act === "closeEdge")
    await update(() => api("access", "POST", { host: "" }));
  if (act === "revoke")
    dialog(
      "撤销密钥",
      `<p>撤销后，${esc(state.keys.find((k) => k.id === id).name)} 的新请求将被拒绝，其他密钥不受影响。</p>`,
      "确认撤销",
      () => api("keys/" + id, "DELETE"),
      true,
    );
  if (act === "newProvider") provider(-1);
  if (act === "editProvider") provider(+id);
  if (act === "addRow") {
    $("#models").insertAdjacentHTML("beforeend", modelRow());
    $("#models").lastElementChild.querySelector("input").focus();
  }
  if (act === "removeRow") b.closest(".model").remove();
  if (act === "removeProvider")
    dialog(
      "移除供应商",
      `<p>确认移除 ${esc(state.providers[id].name)} 和它的全部路由？</p>`,
      "确认移除",
      () => save(state.providers.filter((_, i) => i !== +id).map(clean)),
      true,
    );
  if (act === "up" || act === "down") {
    const list = state.providers.map(clean);
    const to = +id + (act === "up" ? -1 : 1);
    [list[id], list[to]] = [list[to], list[id]];
    await update(() => save(list));
  }
});
let polling = false;
async function poll() {
  if (
    polling ||
    !token ||
    !state ||
    busy ||
    modal.open ||
    document.hidden ||
    page !== "overview"
  )
    return;
  polling = true;
  try {
    await load();
  } catch {
    $("#sync").textContent = "同步失败";
  } finally {
    polling = false;
  }
}
setInterval(poll, 8000);
document.addEventListener("visibilitychange", poll);
