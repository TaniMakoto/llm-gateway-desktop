import {
  AlertTriangle,
  ChevronDown,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { ModelMetadata } from "@/gateway/types";
import {
  capValue,
  compactFields,
  fieldKeys,
  fields,
  sources,
  type CapabilityRoute,
  type PatchOverride,
} from "@/gateway/capabilities";
import {
  COMMON_MODALITIES,
  COMMON_REASONING_LEVELS,
  hasMetadataValues,
} from "@/gateway/helpers";
import { Field } from "./Field";

export function CapabilityValues({
  values,
  disjoint = [],
}: {
  values: ModelMetadata;
  disjoint?: (keyof ModelMetadata)[];
}) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs lg:grid-cols-[1fr_1fr_1.5fr_2fr]">
      {fieldKeys.map((key) => (
        <div key={key} className="min-w-0">
          <dt className="mb-1 text-[11px] text-muted-foreground">
            {fields[key]}
          </dt>
          <dd
            className={cn(
              "break-words font-medium tabular-nums",
              !values[key] && "text-muted-foreground",
            )}
          >
            {disjoint.includes(key) ? "无共同项" : capValue(values[key])}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Difference({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-xs leading-5 text-amber-800 dark:text-amber-300">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

type EditorProps = {
  model: string;
  manual?: ModelMetadata;
  base: ModelMetadata;
  upstream?: ModelMetadata | null;
  onPatch: PatchOverride;
};

export function OverrideEditor({
  model,
  manual,
  base,
  upstream,
  onPatch,
}: EditorProps) {
  const patch = (change: Partial<ModelMetadata>) =>
    onPatch(model, { ...manual, ...change });
  return (
    <details className="group/override mt-3 text-xs">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 font-medium text-primary">
        <SlidersHorizontal className="h-3.5 w-3.5" />
        高级设置 · 全局覆盖
        <ChevronDown className="h-3.5 w-3.5 group-open/override:rotate-180" />
      </summary>
      <div className="mt-3 space-y-4 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="max-w-xl break-words leading-5 text-muted-foreground">
            影响所有使用{" "}
            <strong className="font-mono text-foreground">{model}</strong>{" "}
            的线路。留空沿用自动识别。上游限制仍然生效，单条路由的覆盖优先。
          </p>
          {hasMetadataValues(manual) && (
            <button
              className="secondary-button"
              onClick={() => onPatch(model, null)}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              全部恢复自动
            </button>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {(["contextLength", "maxOutputTokens"] as const).map((key) => (
            <Field key={key} label={fields[key] + "（Token）"}>
              <input
                className="input w-full font-mono"
                type="number"
                min={1}
                max={Number.MAX_SAFE_INTEGER}
                step={1}
                value={manual?.[key] ?? ""}
                placeholder="自动识别"
                onChange={(event) => {
                  const value = event.currentTarget.valueAsNumber;
                  if (!event.currentTarget.value) patch({ [key]: null });
                  else if (Number.isSafeInteger(value) && value > 0)
                    patch({ [key]: value });
                }}
              />
            </Field>
          ))}
        </div>
        {(["inputModalities", "reasoningLevels"] as const).map((key) => {
          const choices = Array.from(
            new Set([
              ...(key === "inputModalities"
                ? COMMON_MODALITIES
                : COMMON_REASONING_LEVELS),
              ...(base[key] ?? []),
              ...(upstream?.[key] ?? []),
              ...(manual?.[key] ?? []),
            ]),
          );
          const selected = manual?.[key]?.length
            ? manual[key]!
            : (base[key] ?? upstream?.[key] ?? []);
          return (
            <div key={key}>
              <div className="mb-2 flex items-center gap-2 text-muted-foreground">
                {fields[key]}
                {manual?.[key]?.length ? (
                  <button
                    className="text-primary"
                    onClick={() => patch({ [key]: [] })}
                  >
                    恢复自动
                  </button>
                ) : (
                  <span>· 自动</span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {choices.map((v) => {
                  const active = selected.includes(v);
                  return (
                    <button
                      key={v}
                      aria-pressed={active}
                      className={cn(
                        "rounded-lg border px-2.5 py-1 font-mono",
                        active
                          ? "border-primary/30 bg-primary/10 text-primary"
                          : "text-muted-foreground hover:bg-muted",
                      )}
                      onClick={() =>
                        patch({
                          [key]: active
                            ? selected.filter((s) => s !== v)
                            : [...selected, v],
                        })
                      }
                    >
                      {v}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </details>
  );
}

export function CapabilityDetails({
  route,
  manual,
  onPatch,
  onClearLocal,
}: {
  route: CapabilityRoute;
  manual?: ModelMetadata;
  onPatch: PatchOverride;
  onClearLocal: () => void;
}) {
  const time = route.fetchedAt && new Date(route.fetchedAt);
  return (
    <div className="min-w-0 text-xs">
      <div className="mb-3 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <span>
          {route.upstream
            ? hasMetadataValues(route.upstream)
              ? "上游已匹配"
              : "上游仅返回模型名"
            : "未匹配上游缓存"}
        </span>
        {time && Number.isFinite(time.getTime()) && (
          <span>· 上次读取 {time.toLocaleString("zh-CN")}</span>
        )}
        {route.defaultReasoningLevel && (
          <span>· 默认推理档位 {route.defaultReasoningLevel}</span>
        )}
      </div>
      {route.conflicts.length > 0 && (
        <Difference>
          来源不一致 · {compactFields(route.conflicts)}
          。请先刷新上游核对，再决定是否调整覆盖。
        </Difference>
      )}
      <div className="mt-3 divide-y rounded-lg bg-muted/60 px-3">
        {fieldKeys.map((key) => {
          const evidence = (
            ["catalog", "manual", "upstream", "local"] as const
          ).filter((layer) => route[layer]?.[key] != null);
          return (
            <div
              className="grid grid-cols-[5rem_minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-1 py-2.5"
              key={key}
            >
              <span
                className={cn(
                  "text-muted-foreground",
                  route.conflicts.includes(key) &&
                    "text-amber-800 dark:text-amber-300",
                )}
              >
                {fields[key]}
              </span>
              <strong className="break-words font-medium tabular-nums">
                {route.sources[key] === "intersection" && !route.effective[key]
                  ? "无共同项"
                  : capValue(route.effective[key])}
              </strong>
              <span className="text-[11px] text-primary">
                {sources[route.sources[key]]}
              </span>
              {evidence.length > 1 && (
                <div className="col-span-2 col-start-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                  {evidence.map((layer) => (
                    <span className="break-all" key={layer}>
                      {sources[layer]}　{capValue(route[layer]?.[key])}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {hasMetadataValues(route.local) && (
        <button
          className="mt-3 text-xs font-medium text-primary"
          onClick={onClearLocal}
        >
          清除此路由的单独覆盖
        </button>
      )}
      <OverrideEditor
        model={route.canonicalModel}
        manual={manual}
        base={route.catalog}
        upstream={route.upstream}
        onPatch={onPatch}
      />
    </div>
  );
}
