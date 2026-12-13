import { useState } from "react";
import { ChevronDown, RefreshCw, Search } from "lucide-react";
import type { ModelMetadata, ModelRegistrySnapshot } from "@/gateway/types";
import { formatLabels, hasMetadataValues } from "@/gateway/helpers";
import {
  compactFields,
  flags,
  type AliasReport,
  type CapabilityRoute,
  type PatchOverride,
} from "@/gateway/capabilities";
import {
  CapabilityDetails,
  CapabilityValues,
  Difference,
  OverrideEditor,
} from "./CapabilityDetails";
import { PageHeader } from "./PageHeader";
import { cn } from "@/lib/utils";

type Props = {
  snapshot: ModelRegistrySnapshot | null;
  error: string;
  overrides: Record<string, ModelMetadata>;
  onPatchOverride: PatchOverride;
  onReload: () => void;
  aliases: AliasReport[];
  loading: boolean;
  previewError: boolean;
  dirty: boolean;
  onClear: (r: CapabilityRoute) => void;
  onSync: (id: string) => void;
  syncing: string;
};

const filters = {
  all: "全部别名",
  conflict: "有差异",
  unknown: "待补全",
  manual: "有覆盖",
};
type Mode = keyof typeof filters;

export function ModelRegistryView(props: Props) {
  const {
    snapshot,
    error,
    overrides,
    onPatchOverride,
    aliases,
    loading,
    previewError,
    dirty,
    onReload,
  } = props;
  const [search, setSearch] = useState("");
  const [catalog, setCatalog] = useState(false);
  const [mode, setMode] = useState<Mode>("all");
  const [onlyManual, setOnlyManual] = useState(false);
  const query = search.trim().toLowerCase();
  const matches = (id: string) => id.toLowerCase().includes(query);
  const items = aliases.map((a) => ({ a, info: flags(a) }));
  const results = items.filter(
    ({ a, info }) =>
      (mode === "all" || info[mode]) &&
      (matches(a.alias) ||
        a.routes.some((r) =>
          [r.providerName, r.model, r.canonicalModel].some(matches),
        )),
  );
  const entries = (snapshot?.entries ?? []).filter(
    (entry) =>
      (!onlyManual || hasMetadataValues(overrides[entry.canonicalModel])) &&
      [entry.canonicalModel, ...entry.ids].some(matches),
  );
  return (
    <section className="mx-auto max-w-5xl">
      <PageHeader
        title="模型能力"
        description="自动识别每条线路的能力，按别名展示客户端可用的范围。未知表示信息不足。"
        action={
          <button className="secondary-button shrink-0" onClick={onReload}>
            <RefreshCw className="h-4 w-4" />
            重新读取
          </button>
        }
      />
      <div className="panel mb-4 space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg bg-muted p-1">
            {["已配置线路", "模型目录"].map((label, i) => (
              <button
                key={label}
                aria-pressed={catalog === !!i}
                onClick={() => {
                  setCatalog(!!i);
                  setSearch("");
                }}
                className={cn(
                  "rounded-md px-3 py-1.5 text-xs font-medium",
                  catalog === !!i
                    ? "bg-card text-primary shadow-sm"
                    : "text-muted-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {!catalog && (
            <span role="status" className="ml-1 text-xs text-muted-foreground">
              {loading
                ? "识别中…"
                : dirty
                  ? "草稿预览 · 保存后生效"
                  : "已保存 · 自动识别"}
            </span>
          )}
          <label className="relative ml-auto min-w-48 flex-1 sm:max-w-xs">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <input
              value={search}
              type="search"
              className="input w-full pl-9"
              aria-label="搜索模型能力"
              placeholder={catalog ? "搜索模型 ID" : "搜索别名、模型或供应商"}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
        </div>
        {catalog ? (
          <label className="switch-label">
            <input
              type="checkbox"
              checked={onlyManual}
              onChange={(e) => setOnlyManual(e.target.checked)}
            />
            仅全局覆盖
          </label>
        ) : (
          <div className="flex flex-wrap gap-2">
            {(Object.keys(filters) as Mode[]).map((k) => (
              <button
                key={k}
                aria-pressed={mode === k}
                className={cn(
                  "rounded-lg px-3 py-1.5 text-xs tabular-nums",
                  mode === k
                    ? "bg-primary/10 font-medium text-primary"
                    : "text-muted-foreground hover:bg-muted",
                )}
                onClick={() => setMode(k)}
              >
                {filters[k]} ·{" "}
                {items.filter(({ info }) => k === "all" || info[k]).length}
              </button>
            ))}
          </div>
        )}
      </div>
      {error && (
        <p
          className="panel mb-3 break-all p-3 text-xs text-destructive"
          role="alert"
        >
          读取目录失败 · {error}
        </p>
      )}
      {catalog ? (
        <div className="space-y-3">
          <details className="panel p-4 text-xs text-muted-foreground">
            <summary className="cursor-pointer font-medium text-foreground">
              内置参考值与全局覆盖 · {entries.length} 个模型
            </summary>
            <p className="mt-2 leading-5">
              目录展示内置参考值和全局设置。具体上游限制、协议档位和路由覆盖请在“已配置线路”中查看。
            </p>
            <code className="mt-2 block break-all">
              {snapshot?.overrideFile}
            </code>
          </details>
          {entries.map((entry) => {
            const model = entry.canonicalModel,
              override = overrides[model];
            const base = entry.baseMetadata;
            return (
              <article className="panel space-y-3 p-4" key={model}>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="break-all font-mono text-sm font-semibold">
                    {model}
                  </h2>
                  <span className="tag">
                    {hasMetadataValues(override)
                      ? "全局覆盖"
                      : hasMetadataValues(base)
                        ? "内置目录"
                        : "未收录"}
                  </span>
                  {entry.defaultReasoningLevel && (
                    <span className="text-xs text-muted-foreground">
                      目录默认档位 {entry.defaultReasoningLevel}
                    </span>
                  )}
                </div>
                {entry.ids.length > 1 && (
                  <p className="break-all text-xs text-muted-foreground">
                    {entry.ids.join(" · ")}
                  </p>
                )}
                <CapabilityValues
                  values={{
                    contextLength:
                      override?.contextLength ?? base.contextLength,
                    maxOutputTokens:
                      override?.maxOutputTokens ?? base.maxOutputTokens,
                    inputModalities: override?.inputModalities?.length
                      ? override.inputModalities
                      : base.inputModalities,
                    reasoningLevels: override?.reasoningLevels?.length
                      ? override.reasoningLevels
                      : base.reasoningLevels,
                  }}
                />
                <OverrideEditor
                  model={model}
                  base={base}
                  manual={override}
                  onPatch={onPatchOverride}
                />
              </article>
            );
          })}
          {!entries.length && (
            <p className="panel p-6 text-center text-sm text-muted-foreground">
              没有匹配的模型
            </p>
          )}
        </div>
      ) : previewError ? (
        <p role="alert" className="panel p-6 text-destructive">
          能力识别失败，请重新读取。
        </p>
      ) : (
        <div className="space-y-3">
          {results.map(({ a, info }) => (
            <details
              key={a.alias}
              className="panel group/alias p-4 open:border-primary/40"
            >
              <summary className="cursor-pointer list-none">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="min-w-0 break-all font-mono text-sm font-semibold">
                    {a.alias || "未填写别名"}
                  </h2>
                  {info.conflict && (
                    <span className="rounded-md bg-amber-500/10 px-2 py-1 text-[11px] text-amber-800 dark:text-amber-300">
                      {a.disjoint.length ? "能力冲突" : "有差异"}
                    </span>
                  )}
                  {info.manual && <span className="tag">有覆盖</span>}
                  <span className="text-xs text-muted-foreground">
                    {info.active ? info.active + " 条启用线路" : "未发布"}
                  </span>
                  <span className="ml-auto flex items-center gap-1 text-xs text-primary">
                    查看来源
                    <ChevronDown className="h-4 w-4 group-open/alias:rotate-180" />
                  </span>
                </div>
                {a.effective && (
                  <div className="mt-3">
                    <CapabilityValues
                      values={a.effective}
                      disjoint={a.disjoint}
                    />
                  </div>
                )}
              </summary>
              {a.disjoint.length ? (
                <div className="mt-3">
                  <Difference>
                    {compactFields(a.disjoint)}
                    没有共同项。请核对上游声明和覆盖设置，必要时将线路拆分为不同别名。
                  </Difference>
                </div>
              ) : (
                a.conflicts.length > 0 && (
                  <div className="mt-3">
                    <Difference>
                      启用线路的{compactFields(a.conflicts)}
                      不一致。对外使用最小限额和共同支持的选项。
                    </Difference>
                  </div>
                )
              )}
              {a.incomplete.length > 0 && (
                <p className="mt-3 text-xs text-muted-foreground">
                  部分线路未声明{compactFields(a.incomplete)}
                  ，对外暂不声明这些能力。
                </p>
              )}
              {a.routes.map((route) => (
                <div
                  key={route.providerId + "-" + route.modelIndex}
                  className="mt-4 border-t pt-4"
                >
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <h3 className="min-w-0 break-all text-[13px] font-medium">
                      {route.providerName} ·{" "}
                      <span className="font-mono">{route.model}</span>
                    </h3>
                    <span className="tag">{formatLabels[route.apiFormat]}</span>
                    {!route.active && <span className="tag">已停用</span>}
                    <button
                      className="secondary-button ml-auto"
                      disabled={!!props.syncing}
                      onClick={() => props.onSync(route.providerId)}
                    >
                      <RefreshCw
                        className={cn(
                          "h-3.5 w-3.5",
                          props.syncing === route.providerId && "animate-spin",
                        )}
                      />
                      刷新上游
                    </button>
                  </div>
                  <CapabilityDetails
                    route={route}
                    manual={overrides[route.canonicalModel]}
                    onPatch={onPatchOverride}
                    onClearLocal={() => props.onClear(route)}
                  />
                </div>
              ))}
            </details>
          ))}
          {!results.length && (
            <div className="panel p-8 text-center text-sm text-muted-foreground">
              {loading
                ? "正在识别模型能力…"
                : aliases.length
                  ? "没有匹配的模型，试试其他筛选条件。"
                  : "添加模型路由后可查看自动识别结果。"}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
