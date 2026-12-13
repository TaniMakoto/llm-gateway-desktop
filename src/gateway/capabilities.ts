import type { ApiFormat, GatewayProvider, ModelMetadata } from "./types";

export const fields = {
  contextLength: "上下文",
  maxOutputTokens: "最大输出",
  inputModalities: "输入类型",
  reasoningLevels: "推理档位",
};
export const sources = {
  catalog: "内置目录",
  upstream: "上游声明",
  intersection: "取交集",
  manual: "全局覆盖",
  local: "路由覆盖",
  unknown: "未声明",
};
export type FieldKey = keyof typeof fields;
export const fieldKeys = Object.keys(fields) as FieldKey[];
export interface CapabilityRoute {
  providerId: string;
  providerName: string;
  modelIndex: number;
  model: string;
  canonicalModel: string;
  apiFormat: ApiFormat;
  active: boolean;
  fetchedAt: string | null;
  defaultReasoningLevel: string | null;
  catalog: ModelMetadata;
  upstream: ModelMetadata | null;
  manual: ModelMetadata | null;
  local: ModelMetadata;
  effective: ModelMetadata;
  sources: Record<FieldKey, keyof typeof sources>;
  conflicts: FieldKey[];
}
export interface AliasReport {
  alias: string;
  routes: CapabilityRoute[];
  effective: ModelMetadata | null;
  conflicts: FieldKey[];
  incomplete: FieldKey[];
  disjoint: FieldKey[];
}
export type PatchOverride = (
  id: string,
  metadata: ModelMetadata | null,
) => void;

export function capValue(value: ModelMetadata[FieldKey]): string {
  if (typeof value === "number") return value.toLocaleString("zh-CN");
  return value?.length ? value.join(" · ") : "未知";
}

export function flags(a: AliasReport) {
  return {
    conflict:
      a.conflicts.length > 0 || a.routes.some((r) => r.conflicts.length > 0),
    unknown:
      !!a.effective &&
      fieldKeys.some((k) => !a.effective?.[k] && !a.disjoint.includes(k)),
    manual: a.routes.some((r) => !!r.manual || Object.keys(r.local).length > 0),
    active: a.routes.filter((r) => r.active).length,
  };
}

// Only route metadata is needed by the preview. Do not send provider secrets.
export function draftProviders(providers: GatewayProvider[]) {
  return providers.map(
    ({ id, name, enabled, models, cachedModels, modelsFetchedAt }) => ({
      id,
      name,
      enabled,
      baseUrl: "",
      models,
      cachedModels,
      modelsFetchedAt,
    }),
  );
}

export function compactFields(keys: FieldKey[]) {
  return keys.map((key) => fields[key]).join("、");
}
