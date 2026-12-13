interface RoutingAttempt {
  providerId: string;
  providerName: string;
  outcome: string;
  statusCode?: number;
  durationMs: number;
  error?: string;
  skipReason?: string;
  sentReasoning?: string;
  reasoningNote?: string;
  returnedReasoning?: string;
}
interface RequestEvidence {
  clientReasoning?: string;
  sentReasoning?: string;
  returnedReasoning?: string;
  returnedReasoningNote?: string;
  outcome: string;
  fallback: boolean;
  attempts: RoutingAttempt[];
}
export interface RequestLog {
  requestId: string;
  providerId: string;
  providerName?: string;
  appType: string;
  model: string;
  requestModel?: string;
  reasoningEffort?: string;
  evidence?: RequestEvidence;
  costMultiplier: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  inputCostUsd: string;
  outputCostUsd: string;
  cacheReadCostUsd: string;
  cacheCreationCostUsd: string;
  totalCostUsd: string;
  isStreaming: boolean;
  latencyMs: number;
  firstTokenMs?: number;
  durationMs?: number;
  statusCode: number;
  errorMessage?: string;
  createdAt: number;
  dataSource?: string;
  pricingModel?: string;
}

export function isSuccess(log: RequestLog): boolean {
  return log.evidence
    ? ["direct_success", "fallback_success"].includes(log.evidence.outcome)
    : log.statusCode >= 200 && log.statusCode < 300;
}

export function resultLabel(log: RequestLog): string {
  if (!log.evidence)
    return isSuccess(log) ? "成功（历史记录）" : "失败（历史记录）";
  return (
    (
      {
        direct_success: "直接成功",
        fallback_success: "切换后成功",
        failed: "失败",
        stream_interrupted: "流式中断",
        pending: "处理中",
      } as Record<string, string>
    )[log.evidence.outcome] ?? "未知"
  );
}
export function finalError(log: RequestLog): string | undefined {
  if (isSuccess(log) || log.evidence?.outcome === "pending") return undefined;
  return (
    log.evidence?.attempts.filter((a) => a.outcome !== "skipped").at(-1)
      ?.error ?? log.errorMessage
  );
}
