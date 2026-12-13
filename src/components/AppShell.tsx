import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Activity,
  Database,
  LayoutDashboard,
  Maximize2,
  Minus,
  Monitor,
  Moon,
  Route,
  ScrollText,
  Server,
  Settings,
  Sun,
  X,
} from "lucide-react";
import { useTheme } from "./theme-provider";
import { cn } from "@/lib/utils";
import type { Tab } from "@/gateway/types";
import mark from "@/assets/gateway.svg";

const appWindow = getCurrentWindow();

export function TitleBar({ version }: { version?: string }) {
  const { theme, setTheme } = useTheme();
  const [controls, setControls] = useState(false);
  useEffect(() => {
    void appWindow
      .isDecorated()
      .then((native) => setControls(!native))
      .catch(() => setControls(true));
  }, []);
  return (
    <header
      data-tauri-drag-region
      className="flex h-12 shrink-0 select-none items-center gap-2.5 border-b bg-card pl-5 pr-2"
    >
      <img alt="" src={mark} className="pointer-events-none h-7 w-7" />
      <span data-tauri-drag-region className="font-semibold tracking-tight">
        LLM Gateway Desktop
      </span>
      {version && (
        <span className="rounded-md border bg-muted/50 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          v{version}
        </span>
      )}
      <div
        className="no-drag ml-auto mr-2 flex gap-0.5 rounded-lg bg-muted p-0.5"
        role="group"
        aria-label="外观"
      >
        {(
          [
            ["light", "浅色", Sun],
            ["dark", "深色", Moon],
            ["system", "跟随系统", Monitor],
          ] as const
        ).map(([mode, label, Icon]) => (
          <button
            key={mode}
            title={label}
            aria-label={label}
            aria-pressed={theme === mode}
            onClick={() => setTheme(mode)}
            className={cn(
              "grid h-6 w-8 place-items-center rounded-md text-muted-foreground hover:text-foreground",
              theme === mode && "bg-card text-primary shadow-sm",
            )}
          >
            <Icon className="h-3.5 w-3.5" />
          </button>
        ))}
      </div>
      {controls && (
        <div className="no-drag flex items-center">
          <button
            className="window-button"
            aria-label="最小化"
            onClick={() => void appWindow.minimize()}
          >
            <Minus className="h-4 w-4" />
          </button>
          <button
            className="window-button"
            aria-label="最大化或还原"
            onClick={() => void appWindow.toggleMaximize()}
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
          <button
            className="window-button hover:bg-destructive hover:text-destructive-foreground"
            aria-label="关闭窗口"
            onClick={() => void appWindow.close()}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </header>
  );
}

const groups = [
  [
    "监控",
    [
      ["dashboard", "运行概览", LayoutDashboard],
      ["logs", "请求日志", ScrollText],
    ],
  ],
  [
    "配置",
    [
      ["providers", "上游供应商", Server],
      ["routes", "模型路由", Route],
      ["registry", "模型元数据", Database],
      ["settings", "网关设置", Settings],
    ],
  ],
] as const;

export function Sidebar({
  tab,
  onNavigate,
  counts,
  running,
  baseUrl,
  stale,
}: {
  tab: Tab;
  onNavigate: (tab: Tab) => void;
  counts: Partial<Record<Tab, number>>;
  running: boolean;
  baseUrl: string;
  stale: boolean;
}) {
  return (
    <aside className="flex w-[178px] shrink-0 flex-col gap-6 overflow-y-auto border-r bg-card px-3 pb-4 pt-5 xl:w-52">
      {groups.map(([label, items]) => (
        <nav key={label} aria-label={label} className="space-y-1">
          <div className="pb-1.5 pl-3 text-[11px] font-medium tracking-widest text-muted-foreground">
            {label}
          </div>
          {items.map(([id, title, Icon]) => (
            <button
              key={id}
              className={cn(
                "flex h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left transition",
                tab === id
                  ? "bg-primary/10 font-semibold text-primary"
                  : "text-foreground/75 hover:bg-muted hover:text-foreground",
              )}
              aria-current={tab === id ? "page" : undefined}
              onClick={() => onNavigate(id)}
            >
              <Icon className="h-[17px] w-[17px]" />
              <span className="flex-1">{title}</span>
              {counts[id] !== undefined && (
                <span
                  className={cn(
                    "rounded-md px-1.5 py-0.5 text-[11px] tabular-nums",
                    tab === id
                      ? "bg-primary/10"
                      : "bg-muted text-muted-foreground",
                  )}
                >
                  {counts[id]}
                </span>
              )}
            </button>
          ))}
        </nav>
      ))}
      <button
        className="mt-auto border-t px-2 pt-4 text-left"
        onClick={() => onNavigate("dashboard")}
      >
        <span className="flex items-center gap-2 text-xs font-medium">
          <Activity
            className={cn(
              "h-4 w-4",
              stale
                ? "text-amber-500"
                : running
                  ? "text-emerald-500"
                  : "text-muted-foreground",
            )}
          />
          {stale ? "状态未同步" : running ? "网关运行中" : "网关已停止"}
        </span>
        <span
          className="mt-2 block truncate font-mono text-[11px] text-muted-foreground"
          title={baseUrl}
        >
          {baseUrl.replace("http://", "")}
        </span>
      </button>
    </aside>
  );
}
