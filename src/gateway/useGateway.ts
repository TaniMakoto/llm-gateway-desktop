import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import type {
  GatewayConfig,
  GatewayRuntimeSnapshot,
  GatewaySnapshot,
} from "./types";
import { DEFAULT_CONFIG } from "./helpers";
import { configIssue } from "./connection";

type Operation = "save" | "start" | "stop";

export function useGateway(onSaved: () => void) {
  const [config, setConfig] = useState(DEFAULT_CONFIG);
  const [savedConfig, setSavedConfig] = useState(DEFAULT_CONFIG);
  const [runtime, setRuntime] = useState<GatewayRuntimeSnapshot | null>(null);
  const [loadError, setLoadError] = useState("");
  const [stale, setStale] = useState(false);
  const [operation, setOperation] = useState<Operation | null>(null);
  const generation = useRef(0);
  const busy = useRef(false);

  const dirty = useMemo(
    () => JSON.stringify(config) !== JSON.stringify(savedConfig),
    [config, savedConfig],
  );
  const conflict = !!runtime && runtime.revision !== savedConfig.revision;

  const reload = useCallback(async () => {
    const request = ++generation.current;
    setLoadError("");
    try {
      const data = await invoke<GatewaySnapshot>("get_gateway_snapshot");
      if (request !== generation.current) return;
      setConfig(data.config);
      setSavedConfig(data.config);
      setRuntime({
        status: data.status,
        providerRuntime: data.providerRuntime,
        revision: data.config.revision,
      });
      setStale(false);
    } catch (error) {
      if (request === generation.current)
        setLoadError(String(error) || "无法读取网关配置");
    }
  }, []);

  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const data = await invoke<GatewayRuntimeSnapshot>(
        "get_gateway_runtime_snapshot",
      );
      if (request !== generation.current) return;
      setRuntime(data);
      setStale(false);
    } catch {
      if (request === generation.current) setStale(true);
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => {
      generation.current++;
    };
  }, [reload]);

  const ready = !!runtime && !loadError;
  useEffect(() => {
    if (!ready || operation || conflict) return;
    let timer: number;
    let disposed = false;
    let pending = false;
    const poll = async () => {
      if (pending || disposed || document.hidden || busy.current) return;
      pending = true;
      await refresh();
      pending = false;
      if (!disposed) timer = window.setTimeout(poll, 2000);
    };
    const onVisibilityChange = () => {
      window.clearTimeout(timer);
      if (!document.hidden) void poll();
    };
    timer = window.setTimeout(poll, 2000);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [ready, operation, conflict, refresh]);

  const run = async (action: Operation) => {
    if (!ready || busy.current || conflict) return;
    if (action !== "stop") {
      const issue = configIssue(config);
      if (issue) return toast.error(issue);
    }
    busy.current = true;
    generation.current++;
    setOperation(action);
    let stage = "保存配置";
    try {
      // A first launch needs a persisted key even when defaults were not edited.
      if (action !== "stop" && (dirty || !savedConfig.revision)) {
        const saved = await invoke<GatewayConfig>("save_gateway_config", {
          config,
        });
        setSavedConfig(saved);
        setConfig(saved);
        setRuntime(
          (previous) => previous && { ...previous, revision: saved.revision },
        );
        onSaved();
      }
      if (action === "save") {
        toast.success("网关配置已保存");
      } else {
        stage = action === "start" ? "启动网关" : "停止网关";
        await invoke(action === "start" ? "start_gateway" : "stop_gateway");
        toast.success(action === "start" ? "网关已启动" : "网关已停止");
      }
    } catch (error) {
      toast.error(`${stage}失败 · ${String(error)}`);
    } finally {
      await refresh();
      busy.current = false;
      setOperation(null);
    }
  };

  return {
    config,
    savedConfig,
    setConfig,
    dirty,
    status: runtime?.status,
    providerRuntime: runtime?.providerRuntime ?? [],
    loadError,
    stale,
    conflict,
    operation,
    run,
    refresh,
    reload,
  };
}
