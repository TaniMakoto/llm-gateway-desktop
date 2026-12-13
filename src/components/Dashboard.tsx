import { useMemo } from "react";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  CircleStop,
  GitBranch,
  Play,
  RefreshCw,
  Server,
  Workflow,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { allEnabledAliases, formatDuration } from "@/gateway/helpers";
import type {
  ActiveProvider,
  GatewayConfig,
  ProviderRuntimeStatus,
  ProxyStatus,
  Tab,
} from "@/gateway/types";
import { ConnectionPanel } from "./ConnectionPanel";
import mark from "@/assets/gateway.svg";

type Navigate = (tab: Tab) => void;

export function Dashboard({
  status,
  saved,
  draft,
  baseUrl,
  dirty,
  stale,
  busy,
  runtime,
  onRun,
  onCopy,
  onNavigate,
  onAddProvider,
}: {
  status: ProxyStatus;
  saved: GatewayConfig;
  draft: GatewayConfig;
  baseUrl: string;
  dirty: boolean;
  stale: boolean;
  busy: boolean;
  runtime: ProviderRuntimeStatus[];
  onRun: (action: "start" | "stop" | "save") => void;
  onCopy: (text: string, label: string) => void;
  onNavigate: Navigate;
  onAddProvider: () => void;
}) {
  const aliases = useMemo(() => allEnabledAliases(saved), [saved]);
  const providers = saved.providers.filter((p) => p.enabled);
  const setup = !aliases.length;
  const running = status.running;
  const complete = status.success_requests + status.failed_requests;
  const routing = formatRoutingStatus(status);

  return (
    <section className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-[22px] font-semibold tracking-tight">运行概览</h1>
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium",
              stale
                ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                : running
                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                  : "bg-muted text-muted-foreground",
            )}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-current" />
            {stale ? "状态未同步" : running ? "运行中" : "已停止"}
          </span>
          {running && !stale && (
            <span className="text-xs tabular-nums text-muted-foreground">
              {formatDuration(status.uptime_seconds)}
            </span>
          )}
        </div>
        <button
          className={
            running ? "secondary-button text-destructive" : "primary-button"
          }
          disabled={busy || stale}
          onClick={() => onRun(running ? "stop" : "start")}
        >
          {busy ? (
            <RefreshCw className="h-4 w-4 animate-spin" />
          ) : running ? (
            <CircleStop className="h-4 w-4" />
          ) : (
            <Play className="h-4 w-4" />
          )}
          {running ? "停止网关" : dirty ? "保存并启动" : "启动网关"}
        </button>
      </div>

      {setup && (
        <Setup
          draft={draft}
          running={running}
          onAddProvider={onAddProvider}
          onNavigate={onNavigate}
          onFinish={() => onRun(running ? "save" : "start")}
        />
      )}

      {(!setup || running) && (
        <div className="grid grid-cols-4 gap-3">
          <Metric
            icon={Activity}
            name="请求总数"
            value={status.total_requests.toLocaleString()}
            note={`${status.failed_requests} 次最终失败`}
            accent="text-primary bg-primary/10"
          />
          <Metric
            icon={CheckCircle2}
            name="请求成功率"
            value={
              complete
                ? `${((100 * status.success_requests) / complete).toFixed(1)}%`
                : "—"
            }
            note={`${status.success_requests} 次成功`}
            accent="text-emerald-600 bg-emerald-500/10 dark:text-emerald-400"
          />
          <Metric
            icon={Workflow}
            name="进行中"
            value={String(status.active_connections)}
            note={routing.detail}
            title={routing.title}
            accent="text-violet-600 bg-violet-500/10 dark:text-violet-400"
          />
          <Metric
            icon={GitBranch}
            name="故障切换"
            value={String(status.failover_count)}
            note={`上游尝试失败 ${status.upstream_failed_attempts} 次`}
            accent="text-amber-600 bg-amber-500/10 dark:text-amber-400"
          />
        </div>
      )}

      <div className="grid items-start gap-4 min-[890px]:grid-cols-[1.22fr_1fr]">
        <ConnectionPanel
          saved={saved}
          aliases={aliases}
          dirty={dirty}
          baseUrl={baseUrl}
          onCopy={onCopy}
        />
        <section className="panel min-w-0 overflow-hidden">
          <div className="flex h-14 items-center justify-between px-4 lg:px-5">
            <h2 className="flex items-center gap-2 font-semibold">
              <Server className="h-4 w-4 text-primary" />
              上游状态
            </h2>
            <button
              className="flex items-center gap-1 text-xs text-primary"
              onClick={() => onNavigate("routes")}
            >
              模型路由
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mx-4 flex gap-4 border-b pb-3 text-xs text-muted-foreground lg:mx-5">
            <span>
              <strong className="text-foreground">{providers.length}</strong>{" "}
              个启用供应商
            </span>
            <span>
              <strong className="text-foreground">{aliases.length}</strong>{" "}
              个模型别名
            </span>
          </div>
          <div className="divide-y px-4 lg:px-5">
            {providers.length ? (
              providers.map((p) => {
                const rows = runtime.filter((r) => r.sourceProviderId === p.id);
                const capacity = rows[0];
                const cooldown = Math.max(
                  0,
                  ...rows.map((r) => r.cooldownSeconds ?? 0),
                );
                const circuit = rows.find((r) => r.circuitState !== "closed");
                const count = p.models.filter((m) => m.enabled).length;
                const issue = cooldown
                  ? `冷却 ${cooldown}s`
                  : circuit
                    ? circuit.circuitState === "open"
                      ? "熔断中"
                      : "恢复探测"
                    : capacity?.queuedRequests
                      ? `排队 ${capacity.queuedRequests}`
                      : "";
                const active = capacity?.activeRequests ?? 0;
                return (
                  <div key={p.id} className="flex items-center gap-2.5 py-3">
                    <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-muted font-semibold text-muted-foreground">
                      {Array.from(p.name)[0]?.toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div
                        className="truncate text-[13px] font-medium"
                        title={p.name}
                      >
                        {p.name}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        {count} 条路由
                        {capacity &&
                          ` · 并发 ${active}${capacity.maxConcurrentRequests ? "/" + capacity.maxConcurrentRequests : ""}`}
                      </div>
                    </div>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5 text-xs",
                        issue
                          ? "text-amber-600 dark:text-amber-400"
                          : active
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-muted-foreground",
                      )}
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-current" />
                      {issue ||
                        (!count
                          ? "待配置"
                          : !running
                            ? "已停止"
                            : active
                              ? "转发中"
                              : "空闲")}
                    </span>
                  </div>
                );
              })
            ) : (
              <div className="flex h-36 flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
                <Server className="h-7 w-7 opacity-40" />
                暂无已启用的供应商
              </div>
            )}
          </div>
        </section>
      </div>
      {status.last_error && (
        <div className="panel border-destructive/30 p-4">
          <button
            className="flex items-center gap-2 text-sm font-medium text-destructive"
            onClick={() => onNavigate("logs")}
          >
            最近错误 · 查看请求日志
            <ArrowRight className="h-4 w-4" />
          </button>
          <p className="mt-2 break-all text-xs text-muted-foreground">
            {status.last_error}
          </p>
        </div>
      )}
    </section>
  );
}

function Setup({
  draft,
  running,
  onAddProvider,
  onNavigate,
  onFinish,
}: {
  draft: GatewayConfig;
  running: boolean;
  onAddProvider: () => void;
  onNavigate: Navigate;
  onFinish: () => void;
}) {
  const provider = draft.providers.some((p) => p.enabled);
  const index = !provider ? 0 : allEnabledAliases(draft).length ? 2 : 1;
  const labels = [
    "添加供应商",
    "配置模型路由",
    running ? "保存配置" : "保存并启动",
  ];
  const actions = [
    draft.providers.length ? () => onNavigate("providers") : onAddProvider,
    () => onNavigate("routes"),
    onFinish,
  ];
  return (
    <section className="setup-panel relative isolate overflow-hidden rounded-2xl border border-primary/15 p-5 lg:p-6">
      <div className="relative z-10 w-[64%]">
        <h2 className="text-lg font-semibold">
          {
            ["接入第一个模型", "给模型起一个本地别名", "模型就绪，应用配置"][
              index
            ]
          }
        </h2>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          {
            [
              "添加上游 API，使用同一个本地地址调用不同模型。",
              "选择上游模型和协议，客户端通过本地别名调用。",
              "保存后即可复制接入信息，在你的客户端中使用。",
            ][index]
          }
        </p>
        <ol className="mt-4 flex items-center gap-2">
          {labels.map((label, i) => (
            <li key={label} className="flex items-center gap-1.5">
              {i > 0 && <span className="h-px w-4 bg-primary/20" />}
              <button
                disabled={i > index}
                onClick={actions[i]}
                className={cn(
                  "flex items-center gap-1.5 whitespace-nowrap text-xs font-medium",
                  i === index
                    ? "text-primary hover:underline"
                    : "text-muted-foreground",
                )}
              >
                <span
                  className={cn(
                    "grid h-5 w-5 place-items-center rounded-full text-[11px]",
                    i <= index
                      ? "bg-primary text-primary-foreground"
                      : "border border-muted-foreground/30",
                  )}
                >
                  {i < index ? <Check className="h-3 w-3" /> : i + 1}
                </span>
                {label}
                {i === index && <ArrowRight className="h-3.5 w-3.5" />}
              </button>
            </li>
          ))}
        </ol>
      </div>
      <div
        className="pointer-events-none absolute inset-y-0 right-0 flex w-[32%] items-center justify-center"
        aria-hidden
      >
        <svg
          viewBox="0 0 244 136"
          className="h-full w-full max-w-[270px]"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
        >
          <g className="text-primary/45">
            <path d="M8 68H196M116 68C155 68 141 24 177 24H218M116 68C155 68 141 112 177 112H218" />
            <path
              strokeDasharray="3 5"
              d="M8 46H42C76 46 58 68 98 68M8 90H42C76 90 58 68 98 68"
            />
          </g>
          {[24, 68, 112].map((y, i) => (
            <g key={y} transform={`translate(${i === 1 ? 197 : 217},${y})`}>
              <rect
                x="-13"
                y="-13"
                width="26"
                height="26"
                rx="8"
                className="fill-card stroke-primary/20"
              />
              <path
                d="m0-7 6 3.5v7L0 7l-6-3.5v-7zm0 7 6-3.5m-6 3.5-6-3.5M0 0v7"
                className={
                  ["text-primary", "text-violet-500", "text-teal-500"][i]
                }
                strokeLinejoin="round"
              />
            </g>
          ))}
          <image href={mark} x="70" y="41" width="54" height="54" />
        </svg>
      </div>
    </section>
  );
}

function Metric({
  icon: Icon,
  name,
  value,
  note,
  title,
  accent,
}: {
  icon: typeof Activity;
  name: string;
  value: string;
  note: string;
  title?: string;
  accent: string;
}) {
  return (
    <div className="panel min-w-0 p-3.5 lg:p-4">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span
          className={cn("grid h-7 w-7 place-items-center rounded-lg", accent)}
        >
          <Icon className="h-4 w-4" />
        </span>
        {name}
      </div>
      <div
        className="mt-2 truncate text-2xl font-semibold tracking-tight tabular-nums"
        title={value}
      >
        {value}
      </div>
      <p
        className="mt-1 truncate text-[11px] text-muted-foreground"
        title={title ?? note}
      >
        {note}
      </p>
    </div>
  );
}

function formatRoutingStatus(status: ProxyStatus | null): {
  detail: string;
  title: string;
} {
  const activeProviderMap = new Map<string, ActiveProvider>();
  for (const provider of status?.active_providers ?? []) {
    if (provider.request_count <= 0) continue;
    const key = `${provider.provider_id}\u0000${provider.provider_name}`;
    const existing = activeProviderMap.get(key);
    if (existing) {
      existing.request_count += provider.request_count;
    } else {
      activeProviderMap.set(key, { ...provider });
    }
  }
  const activeProviders = Array.from(activeProviderMap.values());
  const activeRequestCount = activeProviders.reduce(
    (total, provider) => total + provider.request_count,
    0,
  );

  if (activeProviders.length === 1) {
    const provider = activeProviders[0];
    const detail =
      activeRequestCount > 1
        ? `当前：${provider.provider_name} · ${activeRequestCount} 个请求`
        : `当前：${provider.provider_name}`;
    return { detail, title: detail };
  }

  if (activeProviders.length > 1) {
    return {
      detail: `当前：${activeProviders.length} 个上游 · ${activeRequestCount} 个请求`,
      title: activeProviders
        .map(
          (provider) =>
            `${provider.provider_name}：${provider.request_count} 个请求`,
        )
        .join("\n"),
    };
  }

  if (status?.current_provider) {
    const detail = `最近：${status.current_provider}`;
    return { detail, title: detail };
  }

  return { detail: "暂无请求", title: "暂无请求" };
}
