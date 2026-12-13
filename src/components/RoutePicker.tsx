import { useEffect, useRef, useState } from "react";
import { Plus, Search, X } from "lucide-react";
import type {
  ApiFormat,
  GatewayProvider,
  ProviderModel,
} from "@/gateway/types";
import { formatLabels } from "@/gateway/helpers";
import { Field } from "./Field";

export function RoutePicker({
  providers,
  initialId,
  onClose,
  onAdd,
}: {
  providers: GatewayProvider[];
  initialId: string;
  onClose: () => void;
  onAdd: (id: string, models: ProviderModel[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [id, setId] = useState(initialId);
  const provider = providers.find((item) => item.id === id)!;
  const [format, setFormat] = useState<ApiFormat>(
    provider.models[0]?.apiFormat ?? "openai_chat",
  );
  const [manual, setManual] = useState(!provider.cachedModels.length);
  const [query, setQuery] = useState("");
  const [alias, setAlias] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const used = new Set(provider.models.map((model) => model.alias.trim()));
  const search = query.trim().toLowerCase();
  const matches = provider.cachedModels.filter((item) =>
    [item.id, item.displayName, item.ownedBy].some((v) =>
      v?.toLowerCase().includes(search),
    ),
  );
  const names = manual ? (query.trim() ? [query.trim()] : []) : picked;
  const routes = names.map((upstreamModel) => ({
    upstreamModel,
    alias: manual && alias.trim() ? alias.trim() : upstreamModel,
    apiFormat: format,
    enabled: true,
    recordBodies: null,
  }));
  const duplicate = routes.some((route) => used.has(route.alias));

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const reset = (manual: boolean) => {
    setManual(manual);
    setPicked([]);
    setQuery("");
    setAlias("");
  };
  return (
    <dialog
      ref={dialog}
      onCancel={onClose}
      aria-label="添加模型"
      className="panel m-auto w-[min(90vw,560px)] p-0 shadow-2xl backdrop:bg-slate-950/40"
    >
      <div className="flex max-h-[88vh] flex-col">
        <div className="flex items-center justify-between border-b px-5 py-3">
          <h2 className="text-lg font-semibold">添加模型</h2>
          <button aria-label="关闭" className="icon-button" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto p-5">
          <div className="grid grid-cols-2 gap-3">
            <Field label="供应商">
              <select
                className="input w-full"
                value={id}
                onChange={(e) => {
                  const target = providers.find(
                    (p) => p.id === e.target.value,
                  )!;
                  setId(target.id);
                  setFormat(target.models[0]?.apiFormat ?? "openai_chat");
                  reset(!target.cachedModels.length);
                }}
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {!p.enabled && "（已停用）"}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="上游协议">
              <select
                className="input w-full"
                value={format}
                onChange={(e) => setFormat(e.target.value as ApiFormat)}
              >
                {Object.entries(formatLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              {manual
                ? "别名留空时使用上游模型名。"
                : "可以多选，添加后可修改本地别名。"}
            </span>
            {provider.cachedModels.length > 0 && (
              <button className="text-primary" onClick={() => reset(!manual)}>
                {manual ? "从缓存选择" : "手动填写"}
              </button>
            )}
          </div>
          {manual ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label="上游模型名">
                <input
                  className="input w-full font-mono"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="上游模型 ID"
                />
              </Field>
              <Field label="本地别名">
                <input
                  className="input w-full font-mono"
                  value={alias}
                  onChange={(e) => setAlias(e.target.value)}
                  placeholder={query.trim() || "可选"}
                />
              </Field>
            </div>
          ) : (
            <div className="rounded-lg border">
              <div className="flex items-center gap-2 border-b px-3 py-2">
                <Search className="h-4 w-4 text-muted-foreground" />
                <input
                  className="min-w-0 flex-1 bg-transparent text-[13px]"
                  aria-label="搜索上游模型"
                  placeholder="搜索模型 ID、名称或所有者"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <span className="text-xs text-muted-foreground">
                  {matches.length} 个模型
                </span>
              </div>
              <div className="max-h-[35vh] divide-y overflow-y-auto">
                {matches.length === 0 && (
                  <div className="p-6 text-center text-xs text-muted-foreground">
                    找不到模型，可切换到手动填写。
                  </div>
                )}
                {matches.map((item) => {
                  const key = item.id.trim();
                  return (
                    <label
                      key={key}
                      className="flex items-center gap-3 px-3 py-2.5 hover:bg-muted"
                    >
                      <input
                        type="checkbox"
                        className="accent-primary"
                        disabled={used.has(key)}
                        checked={picked.includes(key)}
                        onChange={(e) =>
                          setPicked(
                            e.target.checked
                              ? [...picked, key]
                              : picked.filter((v) => v !== key),
                          )
                        }
                      />
                      <span
                        title={item.id}
                        className="min-w-0 flex-1 truncate font-mono text-xs"
                      >
                        {item.id}
                      </span>
                      <span className="max-w-44 truncate text-xs text-muted-foreground">
                        {used.has(key)
                          ? "别名已存在"
                          : item.displayName || item.ownedBy}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t px-5 py-3">
          {duplicate && (
            <span className="mr-auto text-xs text-destructive" role="alert">
              请为此模型换一个本地别名。
            </span>
          )}
          <button className="secondary-button" onClick={onClose}>
            取消
          </button>
          <button
            className="primary-button"
            disabled={!routes.length || duplicate}
            onClick={() => onAdd(id, routes)}
          >
            <Plus className="h-4 w-4" />
            添加{routes.length > 0 && ` ${routes.length} 个模型`}
          </button>
        </div>
      </div>
    </dialog>
  );
}
