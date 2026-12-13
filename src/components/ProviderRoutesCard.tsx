import { useId } from "react";
import type { CapabilityRoute } from "@/gateway/capabilities";
import { CapabilityDetails, CapabilityValues } from "./CapabilityDetails";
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
  ModelMetadata,
  GatewayProvider,
  ProviderModel,
  ProviderRuntimeStatus,
} from "@/gateway/types";
import { formatLabels, hasMetadataValues } from "@/gateway/helpers";
import { validateModel } from "@/gateway/connection";

export function ProviderRoutesCard({
  provider,
  routes,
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
  routes: CapabilityRoute[];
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
                  route={routes.find(
                    (r) =>
                      r.modelIndex === index &&
                      r.model === model.upstreamModel.trim() &&
                      r.apiFormat === model.apiFormat,
                  )}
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
  route,
  modelRegistryOverrides,
  onPatchModelRegistryOverride,
  onPatch,
  onRemove,
  onTest,
}: {
  model: ProviderModel;
  issue: string | null;
  listId: string;
  route?: CapabilityRoute;
  modelRegistryOverrides: Record<string, ModelMetadata>;
  onPatchModelRegistryOverride: (
    canonicalModel: string,
    metadata: ModelMetadata | null,
  ) => void;
  onPatch: (patch: Partial<ProviderModel>) => void;
  onRemove: () => void;
  onTest: () => void;
}) {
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
      {route && (
        <details className="group/route min-w-0 basis-full rounded-lg border bg-muted/30 px-3 py-2">
          <summary className="cursor-pointer list-none">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
              <span className="font-medium">模型能力</span>
              <span className="tag">
                {hasMetadataValues(route.local)
                  ? "路由覆盖"
                  : route.manual
                    ? "全局覆盖"
                    : hasMetadataValues(route.effective)
                      ? "自动识别"
                      : "待补全"}
              </span>
              {route.conflicts.length > 0 && (
                <span className="text-amber-800 dark:text-amber-300">
                  来源有差异
                </span>
              )}
              <span className="ml-auto inline-flex items-center gap-1 text-primary">
                查看来源
                <ChevronDown className="h-3.5 w-3.5 group-open/route:rotate-180" />
              </span>
            </div>
            <CapabilityValues
              values={route.effective}
              disjoint={
                route.sources.inputModalities === "intersection" &&
                !route.effective.inputModalities
                  ? ["inputModalities"]
                  : []
              }
            />
          </summary>
          <div className="mt-3 border-t pt-3">
            <CapabilityDetails
              route={route}
              manual={modelRegistryOverrides[route.canonicalModel]}
              onPatch={onPatchModelRegistryOverride}
              onClearLocal={() => onPatch({ metadata: {} })}
            />
          </div>
        </details>
      )}
    </div>
  );
}
