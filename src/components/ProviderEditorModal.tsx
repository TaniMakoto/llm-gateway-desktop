import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Eye, EyeOff, FolderOpen, RefreshCw, X } from "lucide-react";
import type {
  ApiFormat,
  GatewayProvider,
  ModelFetchResult,
} from "@/gateway/types";
import { formatLabels, newId } from "@/gateway/helpers";
import { cn } from "@/lib/utils";
import { Field } from "./Field";

function emptyProvider(): GatewayProvider {
  return {
    id: newId("provider"),
    name: "",
    baseUrl: "",
    apiKey: "",
    enabled: true,
    authStyle: "auto",
    customUserAgent: "",
    modelsUrl: "",
    cachedModels: [],
    modelsFetchedAt: null,
    customHeaders: {},
    impersonateCodexClient: false,
    codexClientVersion: "",
    reasoningRequestMode: "auto",
    chatReasoningProfile: "auto",
    chatSchemaRequiredDefaults: false,
    reasoningHistoryMode: "auto",
    adaptiveThinkingDisplay: "auto",
    notes: "",
    recordBodies: false,
    maxConcurrentRequests: 0,
    queueLimit: 32,
    queueTimeoutMs: 30000,
    models: [],
  };
}

function validUrl(value: string) {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function parseHeaders(raw: string): Record<string, string> {
  const headers = new Map<string, string>();
  const names = new Set<string>();
  for (const [i, line] of raw.split("\n").entries()) {
    if (!line.trim()) continue;
    const index = line.indexOf(":");
    const key = line.slice(0, index).trim();
    if (index <= 0 || !key)
      throw new Error(
        "第 " + (i + 1) + " 行请求头格式错误，请使用 Header: Value",
      );
    if (names.has(key.toLowerCase()))
      throw new Error("第 " + (i + 1) + " 行请求头重复");
    names.add(key.toLowerCase());
    headers.set(key, line.slice(index + 1).trim());
  }
  return Object.fromEntries(headers);
}

export function ProviderEditorModal({
  initial,
  onClose,
  onSubmit,
}: {
  initial: GatewayProvider | null;
  onClose: () => void;
  onSubmit: (provider: GatewayProvider) => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [provider, onChange] = useState<GatewayProvider>(() =>
    initial ? { ...emptyProvider(), ...initial } : emptyProvider(),
  );
  const [headersText, onHeadersText] = useState(() =>
    Object.entries(initial?.customHeaders ?? {})
      .map(([key, value]) => key + ": " + value)
      .join("\n"),
  );
  const [showProviderKey, setShowProviderKey] = useState(false);
  const [modelsFetchFormat, onModelsFetchFormat] = useState<ApiFormat>(
    initial?.models[0]?.apiFormat ?? "openai_chat",
  );
  const [fetchingModels, setFetchingModels] = useState(false);
  const [error, setError] = useState("");
  const [model, setModel] = useState("");
  const [alias, setAlias] = useState("");
  const addFirst = !provider.models.length;
  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const readProvider = () => {
    if (!validUrl(provider.baseUrl))
      throw new Error("请填写有效的 HTTP 或 HTTPS 地址");
    if (provider.modelsUrl.trim() && !validUrl(provider.modelsUrl))
      throw new Error("模型列表 URL 无效");
    return {
      ...provider,
      name: provider.name.trim(),
      baseUrl: provider.baseUrl.trim(),
      customHeaders: parseHeaders(headersText),
    };
  };
  const submit = () => {
    try {
      const next = readProvider();
      if (!next.name) throw new Error("请填写供应商名称");
      if (addFirst && (model.trim() || alias.trim())) {
        if (!model.trim()) throw new Error("请填写上游模型名");
        next.models = [
          {
            upstreamModel: model.trim(),
            alias: alias.trim() || model.trim(),
            apiFormat: modelsFetchFormat,
            enabled: true,
            recordBodies: null,
            metadata: { inputModalities: [], reasoningLevels: [] },
          },
        ];
      }
      onSubmit(next);
    } catch (e) {
      setError(String(e));
    }
  };

  // Fetch state belongs to this dialog instance. Closing it cannot reopen or overwrite another editor.
  const onFetchModels = async () => {
    setError("");
    try {
      const input = readProvider();
      if (!input.apiKey.trim())
        throw new Error("获取模型需要先填写 API Key，也可以手动输入模型名。");
      setFetchingModels(true);
      const result = await invoke<ModelFetchResult>(
        "fetch_gateway_provider_models",
        { request: { provider: input, apiFormat: modelsFetchFormat } },
      );
      onChange((current) =>
        current.baseUrl.trim() !== input.baseUrl ||
        current.modelsUrl !== input.modelsUrl ||
        current.apiKey !== input.apiKey
          ? current
          : {
              ...current,
              cachedModels: result.models,
              modelsFetchedAt: result.fetchedAt,
            },
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setFetchingModels(false);
    }
  };

  const openRecordingFolder = async () => {
    try {
      await invoke("open_gateway_recording_folder");
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <dialog
      ref={modal}
      aria-labelledby="provider-title"
      onCancel={onClose}
      className="panel m-auto w-[min(92vw,680px)] overflow-hidden p-0 shadow-2xl backdrop:bg-slate-950/40"
    >
      <div className="flex max-h-[90vh] flex-col">
        <div className="flex items-center justify-between border-b px-5 py-4">
          <h2 className="text-lg font-semibold" id="provider-title">
            {initial ? "编辑供应商" : "添加供应商"}
          </h2>
          <button className="icon-button" aria-label="关闭" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto">
          <fieldset
            disabled={fetchingModels}
            className="grid min-w-0 grid-cols-2 items-end gap-4 p-5"
          >
            <Field label="名称">
              <input
                className="input w-full"
                autoFocus
                value={provider.name}
                onChange={(event) =>
                  onChange({ ...provider, name: event.target.value })
                }
                placeholder="例如 OpenRouter"
              />
            </Field>
            <label className="switch-label h-9">
              <input
                type="checkbox"
                checked={provider.enabled}
                onChange={(event) =>
                  onChange({ ...provider, enabled: event.target.checked })
                }
              />
              启用供应商
            </label>
            <Field label="Base URL">
              <input
                className="input w-full font-mono text-[13px]"
                value={provider.baseUrl}
                onChange={(event) =>
                  onChange({
                    ...provider,
                    baseUrl: event.target.value,
                    cachedModels: [],
                    modelsFetchedAt: null,
                  })
                }
                placeholder="https://api.example.com/v1"
              />
            </Field>
            <div className="relative">
              <Field label="API Key">
                <input
                  className="input w-full pr-10 font-mono"
                  type={showProviderKey ? "text" : "password"}
                  autoComplete="off"
                  value={provider.apiKey}
                  onChange={(event) =>
                    onChange({
                      ...provider,
                      apiKey: event.target.value,
                      cachedModels: [],
                      modelsFetchedAt: null,
                    })
                  }
                  placeholder="sk-..."
                />
              </Field>
              <button
                className="icon-button absolute bottom-0.5 right-1 text-muted-foreground"
                aria-label={showProviderKey ? "隐藏上游密钥" : "显示上游密钥"}
                onClick={() => setShowProviderKey((value) => !value)}
              >
                {showProviderKey ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
            <div className="col-span-2 space-y-3 rounded-xl border bg-muted/40 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-[13px] font-medium">
                    {addFirst ? "首个模型路由（可选）" : "上游模型列表"}
                  </h3>
                  <p
                    className="mt-1 text-xs text-muted-foreground"
                    role="status"
                  >
                    {provider.cachedModels.length
                      ? "已缓存 " +
                        provider.cachedModels.length +
                        " 个模型，添加路由后自动识别能力"
                      : provider.modelsFetchedAt
                        ? "未获取到模型"
                        : addFirst
                          ? "手动填写，或获取模型后选择。"
                          : "获取后可在模型路由中选择。"}
                  </p>
                </div>
                <div className="flex gap-2">
                  <select
                    className="input text-xs"
                    aria-label="上游 API 协议"
                    value={modelsFetchFormat}
                    onChange={(event) =>
                      onModelsFetchFormat(event.target.value as ApiFormat)
                    }
                  >
                    {Object.entries(formatLabels).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <button
                    className="secondary-button"
                    disabled={fetchingModels}
                    onClick={() => void onFetchModels()}
                  >
                    <RefreshCw
                      className={cn(
                        "h-3.5 w-3.5",
                        fetchingModels && "animate-spin",
                      )}
                    />
                    {fetchingModels ? "获取中" : "获取模型"}
                  </button>
                </div>
              </div>
              {addFirst && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="上游模型名">
                    <input
                      className="input w-full font-mono text-[13px]"
                      list="new-models"
                      value={model}
                      onChange={(event) => setModel(event.target.value)}
                      placeholder="输入模型名或选择"
                    />
                    <datalist id="new-models">
                      {provider.cachedModels.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.displayName}
                        </option>
                      ))}
                    </datalist>
                  </Field>
                  <Field label="本地别名">
                    <input
                      className="input w-full font-mono text-[13px]"
                      value={alias}
                      onChange={(event) => setAlias(event.target.value)}
                      placeholder={model.trim() || "留空使用上游模型名"}
                    />
                  </Field>
                </div>
              )}
              {provider.cachedModels.length > 0 && (
                <details>
                  <summary className="cursor-pointer text-xs text-primary">
                    浏览模型列表
                  </summary>
                  <div className="mt-2 max-h-32 overflow-y-auto rounded border bg-card p-1 font-mono text-xs">
                    {provider.cachedModels.map((item) => (
                      <button
                        key={item.id}
                        className="block w-full truncate rounded p-1.5 text-left enabled:hover:bg-muted"
                        title={item.displayName || item.id}
                        disabled={!addFirst}
                        onClick={() => setModel(item.id)}
                      >
                        {item.id}
                      </button>
                    ))}
                  </div>
                </details>
              )}
            </div>
            <details
              className="col-span-2"
              open={initial?.recordBodies || undefined}
            >
              <summary className="cursor-pointer text-[13px] font-medium">
                更多设置
                <span className="ml-3 text-xs font-normal text-muted-foreground">
                  鉴权、请求头、并发与排队、推理、录制和备注
                </span>
              </summary>
              <div className="mt-4 grid grid-cols-2 gap-4">
                <Field label="鉴权方式">
                  <select
                    className="input w-full"
                    value={provider.authStyle}
                    onChange={(event) =>
                      onChange({
                        ...provider,
                        authStyle: event.target
                          .value as GatewayProvider["authStyle"],
                      })
                    }
                  >
                    <option value="auto">自动</option>
                    <option value="bearer">Authorization: Bearer</option>
                    <option value="x-api-key">x-api-key</option>
                  </select>
                </Field>
                <Field label="模型列表 URL（可选）">
                  <input
                    className="input w-full font-mono"
                    value={provider.modelsUrl}
                    onChange={(event) =>
                      onChange({
                        ...provider,
                        modelsUrl: event.target.value,
                        cachedModels: [],
                        modelsFetchedAt: null,
                      })
                    }
                    placeholder="留空时自动尝试 /v1/models"
                  />
                </Field>
                <div className="sm:col-span-2">
                  <Field label="自定义 User-Agent（可选）">
                    <input
                      className="input w-full font-mono"
                      value={provider.customUserAgent}
                      onChange={(event) =>
                        onChange({
                          ...provider,
                          customUserAgent: event.target.value,
                        })
                      }
                      placeholder="例如 MyClient/1.0"
                    />
                  </Field>
                  <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
                    用于上游公开兼容要求；不会注入官方客户端私有令牌、身份提示词或设备指纹。
                  </p>
                </div>
                <div className="sm:col-span-2 rounded-lg border bg-muted/30 p-3">
                  <label className="switch-label">
                    <input
                      type="checkbox"
                      checked={provider.impersonateCodexClient}
                      onChange={(event) =>
                        onChange({
                          ...provider,
                          impersonateCodexClient: event.target.checked,
                        })
                      }
                    />
                    以 Codex 客户端身份转发
                  </label>
                  <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
                    部分上游会校验客户端指纹（返回{" "}
                    <code>unauthorized client detected</code>
                    ）。开启后转发时发送 <code>codex_cli_rs</code> 的 User-Agent
                    及成对的 <code>originator</code>/<code>version</code>{" "}
                    兼容标识。
                  </p>
                  {provider.impersonateCodexClient && (
                    <div className="mt-2">
                      <Field label="Codex 版本（可选）">
                        <input
                          className="input w-full font-mono"
                          value={provider.codexClientVersion}
                          onChange={(event) =>
                            onChange({
                              ...provider,
                              codexClientVersion: event.target.value,
                            })
                          }
                          placeholder="留空使用默认 0.144.1"
                        />
                      </Field>
                    </div>
                  )}
                </div>
                <div className="sm:col-span-2 rounded-lg border bg-muted/30 p-3">
                  <div className="text-xs font-medium">容量与背压</div>
                  <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
                    并发上限为 0 时不限制。达到上限后优先尝试其它可用
                    供应商，全部满载时才进入队列。
                  </p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-3">
                    <Field label="最大并发">
                      <input
                        className="input w-full font-mono"
                        type="number"
                        min={0}
                        max={10000}
                        value={provider.maxConcurrentRequests ?? 0}
                        onChange={(event) =>
                          onChange({
                            ...provider,
                            maxConcurrentRequests: Math.max(
                              0,
                              Number(event.target.value) || 0,
                            ),
                          })
                        }
                        placeholder="0 = 不限"
                      />
                    </Field>
                    <Field label="排队上限">
                      <input
                        className="input w-full font-mono"
                        type="number"
                        min={0}
                        max={100000}
                        value={provider.queueLimit ?? 32}
                        disabled={(provider.maxConcurrentRequests ?? 0) === 0}
                        onChange={(event) =>
                          onChange({
                            ...provider,
                            queueLimit: Math.max(
                              0,
                              Number(event.target.value) || 0,
                            ),
                          })
                        }
                      />
                    </Field>
                    <Field label="排队超时 (ms)">
                      <input
                        className="input w-full font-mono"
                        type="number"
                        min={0}
                        max={3600000}
                        value={provider.queueTimeoutMs ?? 30000}
                        disabled={(provider.maxConcurrentRequests ?? 0) === 0}
                        onChange={(event) =>
                          onChange({
                            ...provider,
                            queueTimeoutMs: Math.max(
                              0,
                              Number(event.target.value) || 0,
                            ),
                          })
                        }
                      />
                    </Field>
                  </div>
                </div>
                <div className="sm:col-span-2 rounded-lg border bg-muted/30 p-3">
                  <div className="text-xs font-medium">推理兼容（高级）</div>
                  <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
                    默认保持自动判断。只有第三方接口不返回思考、错误发送推理参数导致
                    400，或原生 Claude adaptive thinking
                    不展示摘要时才需要调整。
                  </p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-3">
                    <Field label="Chat 工具兼容">
                      <span className="switch-label">
                        <input
                          type="checkbox"
                          checked={provider.chatSchemaRequiredDefaults}
                          onChange={(event) =>
                            onChange({
                              ...provider,
                              chatSchemaRequiredDefaults: event.target.checked,
                            })
                          }
                        />
                        补齐缺省 required 数组
                      </span>
                      <span className="mt-1 block text-[11px] text-muted-foreground">
                        仅用于要求此字段的中转接口，保留已有约束与 strict 工具。
                      </span>
                    </Field>
                    <Field label="Chat 推理接口">
                      <select
                        className="input w-full"
                        value={provider.chatReasoningProfile}
                        onChange={(event) =>
                          onChange({
                            ...provider,
                            chatReasoningProfile: event.target
                              .value as GatewayProvider["chatReasoningProfile"],
                          })
                        }
                      >
                        <option value="auto">自动（原生 Chat 保真）</option>
                        <option value="openai">
                          OpenAI（reasoning_effort）
                        </option>
                        <option value="deepseek">DeepSeek 官方格式</option>
                        <option value="openrouter">OpenRouter</option>
                        <option value="siliconflow">SiliconFlow</option>
                        <option value="disabled">不发送推理参数</option>
                      </select>
                    </Field>
                    <Field label="思考请求处理">
                      <select
                        className="input w-full"
                        value={provider.reasoningRequestMode}
                        onChange={(event) =>
                          onChange({
                            ...provider,
                            reasoningRequestMode: event.target
                              .value as GatewayProvider["reasoningRequestMode"],
                          })
                        }
                      >
                        <option value="auto">自动</option>
                        <option value="force">
                          强制映射（仍校验已知能力）
                        </option>
                        <option value="disabled">不发送思考控制参数</option>
                      </select>
                    </Field>
                    <Field label="历史推理回传">
                      <select
                        className="input w-full"
                        value={provider.reasoningHistoryMode}
                        onChange={(event) =>
                          onChange({
                            ...provider,
                            reasoningHistoryMode: event.target
                              .value as GatewayProvider["reasoningHistoryMode"],
                          })
                        }
                      >
                        <option value="auto">自动</option>
                        <option value="reasoning_content">
                          reasoning_content
                        </option>
                        <option value="disabled">关闭</option>
                      </select>
                    </Field>
                    <Field label="Adaptive 展示">
                      <select
                        className="input w-full"
                        value={provider.adaptiveThinkingDisplay}
                        onChange={(event) =>
                          onChange({
                            ...provider,
                            adaptiveThinkingDisplay: event.target
                              .value as GatewayProvider["adaptiveThinkingDisplay"],
                          })
                        }
                      >
                        <option value="auto">自动（不改写）</option>
                        <option value="summarized">显示摘要</option>
                        <option value="omitted">不显示摘要</option>
                      </select>
                    </Field>
                  </div>
                </div>
                <div className="sm:col-span-2 rounded-lg border bg-muted/30 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="switch-label">
                      <input
                        type="checkbox"
                        checked={provider.recordBodies ?? false}
                        onChange={(event) =>
                          onChange({
                            ...provider,
                            recordBodies: event.target.checked,
                          })
                        }
                      />
                      录制请求/响应体（诊断）
                    </label>
                    <button
                      className="secondary-button"
                      onClick={() => void openRecordingFolder()}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      打开录制目录
                    </button>
                  </div>
                  <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
                    把实际发往该供应商的最终请求体和上游响应体转储为 JSONL 文件
                    （日志目录下 <code>request-bodies/</code>
                    ），用于核对中转站实际
                    收到的内容。也可在“模型路由”中为单个模型按“跟随供应商 /
                    强制开启 /
                    强制排除”三态单独控制。含完整对话内容，排查完成后请及时关闭。
                  </p>
                </div>
                <div className="sm:col-span-2">
                  <Field label="自定义请求头（每行一个 Header: Value）">
                    <textarea
                      className="input min-h-24 w-full resize-y font-mono text-xs"
                      value={headersText}
                      onChange={(event) => onHeadersText(event.target.value)}
                      placeholder={
                        "HTTP-Referer: https://example.com\nX-Title: My Gateway"
                      }
                    />
                  </Field>
                </div>
                <div className="sm:col-span-2">
                  <Field label="备注">
                    <textarea
                      className="input min-h-20 w-full resize-y"
                      value={provider.notes}
                      onChange={(event) =>
                        onChange({ ...provider, notes: event.target.value })
                      }
                    />
                  </Field>
                </div>
              </div>
            </details>
          </fieldset>
        </div>
        <div className="flex items-center gap-2 border-t bg-card px-5 py-3">
          {error ? (
            <p
              role="alert"
              className="mr-auto max-h-16 overflow-y-auto break-all text-xs text-destructive"
            >
              {error}
            </p>
          ) : (
            <p className="mr-auto text-xs text-muted-foreground">
              确认后暂存到草稿，保存网关配置后生效。
            </p>
          )}
          <button className="secondary-button" onClick={onClose}>
            取消
          </button>
          <button
            className="primary-button"
            disabled={fetchingModels}
            onClick={submit}
          >
            <Check className="h-4 w-4" />
            {initial ? "确认修改" : "确认添加"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
