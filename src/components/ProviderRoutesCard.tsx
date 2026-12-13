import { useEffect, useId, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Plus,
  Send,
  Settings,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type {
  ApiFormat,
  ModelCapabilityResolution,
  ModelMetadata,
  GatewayProvider,
  ProviderModel,
  ProviderRuntimeStatus,
  CachedModel,
} from "@/gateway/types";
import {
  formatLabels,
  COMMON_REASONING_LEVELS,
  COMMON_MODALITIES,
  firstNonEmptyList,
  hasMetadataValues,
  conservativeLimit,
  conservativeListCapability,
  formatTokenLimit,
} from "@/gateway/helpers";
import { validateModel } from "@/gateway/connection";

export function ProviderRoutesCard({
  provider,
  modelRegistryOverrides,
  onPatchModelRegistryOverride,
  runtime,
  providerIndex,
  canMoveUp,
  canMoveDown,
  expanded,
  onToggleExpand,
  onPatch,
  onMove,
  onEdit,
  onAddModel,
  onPatchModel,
  onRemoveModel,
  onTestModel,
}: {
  provider: GatewayProvider;
  modelRegistryOverrides: Record<string, ModelMetadata>;
  onPatchModelRegistryOverride: (
    canonicalModel: string,
    metadata: ModelMetadata | null,
  ) => void;
  runtime: ProviderRuntimeStatus[];
  providerIndex: number;
  canMoveUp: boolean;
  canMoveDown: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onPatch: (patch: Partial<GatewayProvider>) => void;
  onMove: (direction: -1 | 1) => void;
  onEdit: () => void;
  onAddModel: () => void;
  onPatchModel: (modelIndex: number, patch: Partial<ProviderModel>) => void;
  onRemoveModel: (modelIndex: number) => void;
  onTestModel: (modelIndex: number) => void;
}) {
  const listId = useId();
  const abnormalRuntime = runtime.filter(
    (entry) => entry.cooldownSeconds || entry.circuitState !== "closed",
  );
  const capacityRuntime = runtime.find(
    (entry) => entry.maxConcurrentRequests > 0,
  );
  const hasQueuedRequests = (capacityRuntime?.queuedRequests ?? 0) > 0;
  return (
    <div className="panel overflow-hidden">
      <div className="flex items-center gap-3 border-b p-4">
        <button
          className="icon-button"
          onClick={onToggleExpand}
          aria-label="展开/收起"
        >
          {expanded ? (
            <ChevronDown className="h-4 w-4" />
          ) : (
            <ChevronRight className="h-4 w-4" />
          )}
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn(
                "h-2.5 w-2.5 rounded-full",
                provider.enabled ? "bg-emerald-500" : "bg-muted-foreground/40",
              )}
            />
            <span className="truncate font-semibold">
              {provider.name || "(未命名)"}
            </span>
            <span className="text-[11px] text-muted-foreground">
              #{providerIndex + 1}
            </span>
            {abnormalRuntime.length === 0 &&
            runtime.some((entry) => entry.totalRequests > 0) &&
            !hasQueuedRequests ? (
              <span className="tag text-[10px] text-emerald-600">健康</span>
            ) : (
              abnormalRuntime.slice(0, 4).map((entry) => (
                <span
                  key={`${entry.appType}:${entry.materializedProviderId}`}
                  className="tag text-[10px] text-amber-600"
                  title={`${entry.appType} · ${formatLabels[entry.apiFormat]} · failures ${entry.consecutiveFailures} · requests ${entry.totalRequests}`}
                >
                  {entry.appType} · {formatLabels[entry.apiFormat]} ·{" "}
                  {entry.cooldownSeconds
                    ? `冷却 ${entry.cooldownSeconds}s`
                    : entry.circuitState}
                </span>
              ))
            )}
            {capacityRuntime && (
              <span
                className={cn(
                  "tag text-[10px]",
                  capacityRuntime.queuedRequests > 0 ||
                    capacityRuntime.activeRequests >=
                      capacityRuntime.maxConcurrentRequests
                    ? "text-amber-600"
                    : "text-muted-foreground",
                )}
                title={`并发 ${capacityRuntime.activeRequests}/${capacityRuntime.maxConcurrentRequests} · 排队 ${capacityRuntime.queuedRequests}`}
              >
                并发 {capacityRuntime.activeRequests}/
                {capacityRuntime.maxConcurrentRequests}
                {capacityRuntime.queuedRequests > 0
                  ? ` · 排队 ${capacityRuntime.queuedRequests}`
                  : ""}
              </span>
            )}
          </div>
          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
            {provider.baseUrl}
          </div>
        </div>
        <label className="switch-label">
          <input
            type="checkbox"
            checked={provider.enabled}
            onChange={(event) => onPatch({ enabled: event.target.checked })}
          />
          启用
        </label>
        <button
          className="icon-button"
          aria-label="上移供应商"
          disabled={!canMoveUp}
          onClick={() => onMove(-1)}
        >
          <ChevronUp className="h-4 w-4" />
        </button>
        <button
          className="icon-button"
          aria-label="下移供应商"
          disabled={!canMoveDown}
          onClick={() => onMove(1)}
        >
          <ChevronDown className="h-4 w-4" />
        </button>
        <button className="icon-button" onClick={onEdit} title="编辑供应商">
          <Settings className="h-4 w-4" />
        </button>
      </div>

      {expanded && (
        <div className="p-4">
          <datalist id={listId}>
            {provider.cachedModels.map((item) => (
              <option key={item.id} value={item.id}>
                {item.displayName || item.ownedBy || item.id}
              </option>
            ))}
          </datalist>
          <div className="divide-y">
            {provider.models.length === 0 ? (
              <div className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
                还没有模型条目。点击下方“添加模型”从上游模型列表中选择，或手动填写。
              </div>
            ) : (
              provider.models.map((model, index) => (
                <ModelRow
                  key={index}
                  model={model}
                  listId={listId}
                  issue={validateModel(model, provider)}
                  cachedModels={provider.cachedModels ?? []}
                  modelRegistryOverrides={modelRegistryOverrides}
                  onPatchModelRegistryOverride={onPatchModelRegistryOverride}
                  onPatch={(patch) => onPatchModel(index, patch)}
                  onRemove={() => onRemoveModel(index)}
                  onTest={() => onTestModel(index)}
                />
              ))
            )}
          </div>
          <div className="flex flex-wrap gap-2 pt-3">
            <button className="secondary-button" onClick={() => onAddModel()}>
              <Plus className="h-4 w-4" />
              添加模型
            </button>
            {provider.cachedModels?.length > 0 && (
              <p className="self-center text-xs text-muted-foreground">
                可从 {provider.cachedModels.length} 个缓存模型中批量选择
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ModelRow({
  model,
  issue,
  listId,
  cachedModels,
  modelRegistryOverrides,
  onPatchModelRegistryOverride,
  onPatch,
  onRemove,
  onTest,
}: {
  model: ProviderModel;
  issue: string | null;
  listId: string;
  cachedModels: CachedModel[];
  modelRegistryOverrides: Record<string, ModelMetadata>;
  onPatchModelRegistryOverride: (
    canonicalModel: string,
    metadata: ModelMetadata | null,
  ) => void;
  onPatch: (patch: Partial<ProviderModel>) => void;
  onRemove: () => void;
  onTest: () => void;
}) {
  const [registryCapability, setRegistryCapability] =
    useState<ModelCapabilityResolution | null>(null);
  const [showMetadataOverride, setShowMetadataOverride] = useState(false);
  const cachedMetadata = useMemo(
    () =>
      cachedModels.find((item) => item.id === model.upstreamModel.trim())
        ?.metadata,
    [cachedModels, model.upstreamModel],
  );

  useEffect(() => {
    const modelId = model.upstreamModel.trim();
    if (!modelId) {
      setRegistryCapability(null);
      return;
    }
    setRegistryCapability(null);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void invoke<ModelCapabilityResolution>(
        "resolve_gateway_model_capabilities",
        {
          request: { modelId, apiFormat: model.apiFormat },
        },
      )
        .then((result) => {
          if (!cancelled) setRegistryCapability(result);
        })
        .catch(() => {
          if (!cancelled) setRegistryCapability(null);
        });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      cancelled = true;
    };
  }, [model.upstreamModel, model.apiFormat]);

  const canonicalModel = registryCapability?.canonicalModel ?? "";
  const globalOverride = canonicalModel
    ? modelRegistryOverrides[canonicalModel]
    : undefined;
  const globalAutoMetadata: ModelMetadata = {
    contextLength:
      registryCapability?.metadata.contextLength ??
      cachedMetadata?.contextLength ??
      null,
    maxOutputTokens:
      registryCapability?.metadata.maxOutputTokens ??
      cachedMetadata?.maxOutputTokens ??
      null,
    inputModalities: firstNonEmptyList(
      registryCapability?.metadata.inputModalities,
      cachedMetadata?.inputModalities,
    ),
    reasoningLevels: firstNonEmptyList(
      registryCapability?.metadata.reasoningLevels,
      cachedMetadata?.reasoningLevels,
    ),
  };
  const registryOrGlobalMetadata: ModelMetadata = {
    contextLength:
      globalOverride?.contextLength ?? globalAutoMetadata.contextLength,
    maxOutputTokens:
      globalOverride?.maxOutputTokens ?? globalAutoMetadata.maxOutputTokens,
    inputModalities: firstNonEmptyList(
      globalOverride?.inputModalities,
      globalAutoMetadata.inputModalities,
    ),
    reasoningLevels: firstNonEmptyList(
      globalOverride?.reasoningLevels,
      globalAutoMetadata.reasoningLevels,
    ),
  };

  const effectiveMetadata: ModelMetadata = {
    contextLength: conservativeLimit(
      model.metadata?.contextLength,
      cachedMetadata?.contextLength,
      registryOrGlobalMetadata.contextLength,
    ),
    maxOutputTokens: conservativeLimit(
      model.metadata?.maxOutputTokens,
      cachedMetadata?.maxOutputTokens,
      registryOrGlobalMetadata.maxOutputTokens,
    ),
    inputModalities: conservativeListCapability(
      model.metadata?.inputModalities,
      cachedMetadata?.inputModalities,
      registryOrGlobalMetadata.inputModalities,
    ),
    // Match the Rust merge order. A provider can use a different wire enum
    // from the registry (for example "max" instead of "xhigh").
    reasoningLevels: firstNonEmptyList(
      model.metadata?.reasoningLevels,
      cachedMetadata?.reasoningLevels,
      registryOrGlobalMetadata.reasoningLevels,
    ),
  };
  const legacyRouteOverrideActive = hasMetadataValues(model.metadata);
  const globalOverrideActive = hasMetadataValues(globalOverride);
  const capabilityKnown = hasMetadataValues(effectiveMetadata);
  const capabilitySource = legacyRouteOverrideActive
    ? "旧路由覆盖"
    : globalOverrideActive
      ? "全局覆盖"
      : hasMetadataValues(cachedMetadata)
        ? "自动（上游 / Registry）"
        : registryCapability?.source === "registry"
          ? "Registry"
          : "未知";
  const reasoningChoices = Array.from(
    new Set([
      ...COMMON_REASONING_LEVELS,
      ...(effectiveMetadata.reasoningLevels ?? []),
      ...(globalOverride?.reasoningLevels ?? []),
    ]),
  );

  const patchGlobalMetadata = (patch: Partial<ModelMetadata>) => {
    if (!canonicalModel) return;
    onPatchModelRegistryOverride(canonicalModel, {
      ...globalOverride,
      ...patch,
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2 py-4 first:pt-0 last:pb-0">
      <div className="grid basis-full grid-cols-[1fr_1.15fr_1fr_auto] items-end gap-2">
        <label className="min-w-0">
          <span className="mb-1 block text-xs text-muted-foreground">
            本地别名
          </span>
          <input
            className="input w-full font-mono text-[13px]"
            aria-label="本地别名"
            value={model.alias}
            onChange={(event) => onPatch({ alias: event.target.value })}
            placeholder="本地别名，如 my-best-code"
          />
        </label>
        <label className="min-w-0">
          <span className="mb-1 block text-xs text-muted-foreground">
            上游模型名
          </span>
          <input
            className="input w-full font-mono text-[13px]"
            aria-label="上游模型名"
            list={listId}
            value={model.upstreamModel}
            onChange={(event) => {
              const upstreamModel = event.target.value;
              onPatch({
                upstreamModel,
                metadata: {},
              });
            }}
            placeholder="上游真实模型名"
          />
        </label>
        <label className="min-w-0">
          <span className="mb-1 block text-xs text-muted-foreground">
            上游协议
          </span>
          <select
            className="input w-full truncate px-2 text-[13px]"
            aria-label="上游协议"
            value={model.apiFormat}
            onChange={(event) =>
              onPatch({ apiFormat: event.target.value as ApiFormat })
            }
          >
            <option value="openai_chat">OpenAI Chat</option>
            <option value="openai_responses">OpenAI Responses</option>
            <option value="anthropic">Anthropic Messages</option>
          </select>
        </label>
        <label className="switch-label h-9">
          <input
            type="checkbox"
            checked={model.enabled}
            onChange={(event) => onPatch({ enabled: event.target.checked })}
          />
          启用
        </label>
      </div>
      <select
        className="input h-8 text-xs"
        title="单独控制此模型的请求/响应体录制：跟随供应商 / 强制开启 / 强制排除"
        value={
          model.recordBodies === true
            ? "on"
            : model.recordBodies === false
              ? "off"
              : "follow"
        }
        onChange={(event) => {
          // 三态直映后端 Option<bool>：null=跟随供应商，true=强制开，false=强制排除。
          const next = event.target.value;
          onPatch({
            recordBodies: next === "on" ? true : next === "off" ? false : null,
          });
        }}
      >
        <option value="follow">录制：跟随供应商</option>
        <option value="on">录制：强制开启</option>
        <option value="off">录制：强制排除</option>
      </select>
      <div className="ml-auto flex gap-1">
        <button
          className="icon-button"
          disabled={!model.upstreamModel.trim()}
          onClick={onTest}
          title="测试此模型"
        >
          <Send className="h-4 w-4" />
        </button>
        <button
          className="icon-button text-destructive"
          onClick={onRemove}
          title="删除"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
      {issue && (
        <div role="alert" className="basis-full text-xs text-destructive">
          {issue}
        </div>
      )}
      <div className="basis-full rounded-md bg-muted/60 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="text-[11px] font-medium text-muted-foreground">
            模型能力
          </div>
          <span className="tag text-[10px]">{capabilitySource}</span>
          {registryCapability?.canonicalModel && (
            <span className="text-[10px] text-muted-foreground">
              {registryCapability.canonicalModel}
            </span>
          )}
          <button
            className="ml-auto text-[11px] text-muted-foreground underline-offset-2 hover:underline"
            onClick={() => setShowMetadataOverride((value) => !value)}
          >
            {showMetadataOverride ? "收起高级覆盖" : "高级覆盖"}
          </button>
        </div>

        {capabilityKnown ? (
          <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
            <span className="tag">
              Context {formatTokenLimit(effectiveMetadata.contextLength)}
            </span>
            <span className="tag">
              Max output {formatTokenLimit(effectiveMetadata.maxOutputTokens)}
            </span>
            {(effectiveMetadata.inputModalities ?? []).map((value) => (
              <span key={`modality-${value}`} className="tag">
                {value}
              </span>
            ))}
            {(effectiveMetadata.reasoningLevels ?? []).length > 0 && (
              <span className="flex flex-wrap items-center gap-1">
                <span className="text-muted-foreground">Reasoning:</span>
                {(effectiveMetadata.reasoningLevels ?? []).map((value) => (
                  <span key={`reasoning-${value}`} className="tag">
                    {value}
                  </span>
                ))}
              </span>
            )}
            {registryCapability?.defaultReasoningLevel &&
              (effectiveMetadata.reasoningLevels ?? []).includes(
                registryCapability.defaultReasoningLevel,
              ) && (
                <span className="tag">
                  默认 reasoning: {registryCapability.defaultReasoningLevel}
                </span>
              )}
          </div>
        ) : null}

        {showMetadataOverride && (
          <div className="mt-3 space-y-3 rounded-md border bg-background p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="text-[11px] text-muted-foreground">
                模型 {canonicalModel || "（尚未识别）"}{" "}
                的自定义能力将应用到所有供应商。
              </div>
              <div className="flex flex-wrap gap-2">
                {globalOverrideActive && canonicalModel && (
                  <button
                    className="secondary-button"
                    onClick={() =>
                      onPatchModelRegistryOverride(canonicalModel, null)
                    }
                  >
                    清除全局覆盖
                  </button>
                )}
                {legacyRouteOverrideActive && (
                  <button
                    className="secondary-button"
                    onClick={() => onPatch({ metadata: {} })}
                    title="旧版配置可能在每条路由保存 metadata；清除后改用全局 Registry"
                  >
                    清除旧路由覆盖
                  </button>
                )}
              </div>
            </div>
            <div className="grid gap-2 md:grid-cols-2">
              <input
                className="input font-mono"
                type="number"
                min={1}
                value={globalOverride?.contextLength ?? ""}
                onChange={(event) => {
                  const value = event.target.value.trim();
                  patchGlobalMetadata({
                    contextLength: value ? Number(value) : null,
                  });
                }}
                placeholder={`Context；Registry ${formatTokenLimit(globalAutoMetadata.contextLength)}`}
              />
              <input
                className="input font-mono"
                type="number"
                min={1}
                value={globalOverride?.maxOutputTokens ?? ""}
                onChange={(event) => {
                  const value = event.target.value.trim();
                  patchGlobalMetadata({
                    maxOutputTokens: value ? Number(value) : null,
                  });
                }}
                placeholder={`Max output；Registry ${formatTokenLimit(globalAutoMetadata.maxOutputTokens)}`}
              />
            </div>

            <div>
              <div className="mb-1 text-[11px] text-muted-foreground">
                输入模态
              </div>
              <div className="flex flex-wrap gap-1">
                {COMMON_MODALITIES.map((value) => {
                  const current = globalOverride?.inputModalities?.length
                    ? globalOverride.inputModalities
                    : (globalAutoMetadata.inputModalities ?? []);
                  const active = current.includes(value);
                  return (
                    <button
                      key={value}
                      className={cn(
                        "tag",
                        active && "bg-primary text-primary-foreground",
                      )}
                      onClick={() => {
                        const next = active
                          ? current.filter((item) => item !== value)
                          : [...current, value];
                        patchGlobalMetadata({ inputModalities: next });
                      }}
                    >
                      {value}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="mb-1 text-[11px] text-muted-foreground">
                Reasoning 档位（无需手写）
              </div>
              <div className="flex flex-wrap gap-1">
                {reasoningChoices.map((value) => {
                  const current = globalOverride?.reasoningLevels?.length
                    ? globalOverride.reasoningLevels
                    : (globalAutoMetadata.reasoningLevels ?? []);
                  const active = current.includes(value);
                  return (
                    <button
                      key={value}
                      className={cn(
                        "tag",
                        active && "bg-primary text-primary-foreground",
                      )}
                      onClick={() => {
                        const next = active
                          ? current.filter((item) => item !== value)
                          : [...current, value];
                        patchGlobalMetadata({ reasoningLevels: next });
                      }}
                    >
                      {value}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
