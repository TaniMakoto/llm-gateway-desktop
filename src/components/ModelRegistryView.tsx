import { useState } from "react";
import { RefreshCw, RotateCcw } from "lucide-react";
import type { ModelMetadata, ModelRegistrySnapshot } from "@/gateway/types";
import {
  COMMON_REASONING_LEVELS,
  COMMON_MODALITIES,
  hasMetadataValues,
  formatTokenLimit,
} from "@/gateway/helpers";
import { Field } from "./Field";
import { PageHeader } from "./PageHeader";
import { cn } from "@/lib/utils";

export function ModelRegistryView({
  snapshot,
  error,
  overrides,
  onPatchOverride,
  onReload,
}: {
  snapshot: ModelRegistrySnapshot | null;
  error: string;
  overrides: Record<string, ModelMetadata>;
  onPatchOverride: (
    canonicalModel: string,
    metadata: ModelMetadata | null,
  ) => void;
  onReload: () => void;
}) {
  const [search, setSearch] = useState("");
  const [customOnly, setCustomOnly] = useState(false);
  const query = search.trim().toLowerCase();
  const entries =
    snapshot?.entries.filter(
      (entry) =>
        (!customOnly || !!overrides[entry.canonicalModel]) &&
        [entry.canonicalModel, ...entry.ids].some((id) =>
          id.toLowerCase().includes(query),
        ),
    ) ?? [];
  return (
    <section className="mx-auto max-w-5xl">
      <PageHeader
        title="模型元数据"
        description="按模型管理上下文、输出限制、输入类型和推理档位。自定义设置会应用到所有供应商。"
        action={
          <button className="secondary-button" onClick={onReload}>
            <RefreshCw className="h-4 w-4" />
            重新读取
          </button>
        }
      />

      {error && (
        <p
          role="alert"
          className="panel mb-3 break-all p-4 text-xs text-destructive"
        >
          模型元数据读取失败，请重新读取。{error}
        </p>
      )}
      {!snapshot ? (
        error ? null : (
          <div className="panel flex items-center gap-2 p-5 text-sm text-muted-foreground">
            <RefreshCw className="h-4 w-4 animate-spin" />
            正在读取模型元数据…
          </div>
        )
      ) : (
        <div className="space-y-4">
          <div className="panel flex items-center gap-3 p-3">
            <input
              type="search"
              className="input flex-1"
              aria-label="搜索模型元数据"
              placeholder="搜索模型名称或 ID"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <label className="switch-label">
              <input
                type="checkbox"
                checked={customOnly}
                onChange={(e) => setCustomOnly(e.target.checked)}
              />
              仅自定义
            </label>
            <span className="text-xs tabular-nums text-muted-foreground">
              {entries.length} / {snapshot.entries.length}
            </span>
          </div>
          <details className="panel p-4">
            <summary className="cursor-pointer text-xs font-medium">
              自定义配置文件
            </summary>
            <div className="mt-1 break-all font-mono text-[11px] text-muted-foreground">
              {snapshot.overrideFile}
            </div>
            <div className="mt-2 text-[11px] leading-5 text-muted-foreground">
              便携模式下该路径位于可执行文件旁的 data
              目录；安装版使用应用数据目录。软件升级只更新内置默认值，不会覆盖这里的用户修改。
            </div>
          </details>
          {!entries.length && (
            <p className="p-8 text-center text-sm text-muted-foreground">
              没有匹配的模型
            </p>
          )}
          {entries.map((entry) => {
            const override = overrides[entry.canonicalModel];
            const base = entry.baseMetadata ?? {};
            const effective: ModelMetadata = {
              contextLength:
                override?.contextLength ?? base.contextLength ?? null,
              maxOutputTokens:
                override?.maxOutputTokens ?? base.maxOutputTokens ?? null,
              inputModalities: override?.inputModalities?.length
                ? override.inputModalities
                : (base.inputModalities ?? []),
              reasoningLevels: override?.reasoningLevels?.length
                ? override.reasoningLevels
                : (base.reasoningLevels ?? []),
            };
            const patch = (next: Partial<ModelMetadata>) =>
              onPatchOverride(entry.canonicalModel, {
                ...override,
                ...next,
              });
            const reasoningChoices = Array.from(
              new Set([
                ...COMMON_REASONING_LEVELS,
                ...(base.reasoningLevels ?? []),
                ...(override?.reasoningLevels ?? []),
              ]),
            );

            return (
              <div key={entry.canonicalModel} className="panel p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-mono text-sm font-semibold">
                        {entry.canonicalModel}
                      </h3>
                      <span className="tag text-[10px]">
                        {hasMetadataValues(override)
                          ? "全局覆盖"
                          : hasMetadataValues(base)
                            ? "内置"
                            : "未知 · 可补全"}
                      </span>
                      {entry.defaultReasoningLevel && (
                        <span className="tag text-[10px]">
                          默认推理档位 {entry.defaultReasoningLevel}
                        </span>
                      )}
                    </div>
                    {entry.ids.length > 1 && (
                      <div className="mt-1 break-all text-[10px] text-muted-foreground">
                        模型 ID · {entry.ids.join(", ")}
                      </div>
                    )}
                  </div>
                  {hasMetadataValues(override) && (
                    <button
                      className="secondary-button"
                      onClick={() =>
                        onPatchOverride(entry.canonicalModel, null)
                      }
                    >
                      <RotateCcw className="h-4 w-4" />
                      恢复默认
                    </button>
                  )}
                </div>

                <div className="mt-4 grid gap-3 md:grid-cols-2">
                  <Field label="上下文长度">
                    <input
                      className="input w-full font-mono"
                      type="number"
                      min={1}
                      value={override?.contextLength ?? ""}
                      placeholder={
                        base.contextLength ? String(base.contextLength) : "未知"
                      }
                      onChange={(event) => {
                        const value = event.target.value.trim();
                        patch({ contextLength: value ? Number(value) : null });
                      }}
                    />
                  </Field>
                  <Field label="最大输出 Token">
                    <input
                      className="input w-full font-mono"
                      type="number"
                      min={1}
                      value={override?.maxOutputTokens ?? ""}
                      placeholder={
                        base.maxOutputTokens
                          ? String(base.maxOutputTokens)
                          : "未知"
                      }
                      onChange={(event) => {
                        const value = event.target.value.trim();
                        patch({
                          maxOutputTokens: value ? Number(value) : null,
                        });
                      }}
                    />
                  </Field>
                </div>

                <div className="mt-4">
                  <div className="mb-1 text-[11px] text-muted-foreground">
                    输入模态
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {COMMON_MODALITIES.map((value) => {
                      const current = effective.inputModalities ?? [];
                      const active = current.includes(value);
                      return (
                        <button
                          key={value}
                          className={cn(
                            "tag",
                            active && "bg-primary text-primary-foreground",
                          )}
                          onClick={() =>
                            patch({
                              inputModalities: active
                                ? current.filter((item) => item !== value)
                                : [...current, value],
                            })
                          }
                        >
                          {value}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-4">
                  <div className="mb-1 text-[11px] text-muted-foreground">
                    Reasoning 档位
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {reasoningChoices.map((value) => {
                      const current = effective.reasoningLevels ?? [];
                      const active = current.includes(value);
                      return (
                        <button
                          key={value}
                          className={cn(
                            "tag",
                            active && "bg-primary text-primary-foreground",
                          )}
                          onClick={() =>
                            patch({
                              reasoningLevels: active
                                ? current.filter((item) => item !== value)
                                : [...current, value],
                            })
                          }
                        >
                          {value}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap gap-2 text-[10px] text-muted-foreground">
                  <span className="tag">
                    Effective Context{" "}
                    {formatTokenLimit(effective.contextLength)}
                  </span>
                  <span className="tag">
                    Effective Output{" "}
                    {formatTokenLimit(effective.maxOutputTokens)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
