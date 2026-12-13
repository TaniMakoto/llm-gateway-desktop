import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import {
  Check,
  Eye,
  EyeOff,
  Plus,
  RadioTower,
  RefreshCw,
  RotateCcw,
  Route,
  Save,
  Server,
  Settings,
  Trash2,
  Zap,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { RequestLogsPage } from "@/RequestLogsPage";
import type {
  RoutingPolicy,
  Tab,
  ProviderModel,
  ModelMetadata,
  ModelFetchResult,
  ModelRegistrySnapshot,
  GatewayProvider,
  StartupPreferences,
  ProxyTestResult,
  DetectedProxy,
  ModelTestContext,
} from "@/gateway/types";
import {
  hasMetadataValues,
  maskKey,
  allEnabledAliases,
} from "@/gateway/helpers";
import { useBuildInfo, VersionInfo } from "@/components/VersionInfo";
import { Sidebar, TitleBar } from "@/components/AppShell";
import { RoutePicker } from "@/components/RoutePicker";
import { ProviderRoutesCard } from "@/components/ProviderRoutesCard";
import { useCapabilities } from "@/gateway/useCapabilities";
import { ModelRegistryView } from "@/components/ModelRegistryView";
import { PageHeader } from "@/components/PageHeader";
import { ProviderEditorModal } from "@/components/ProviderEditorModal";
import { Dashboard } from "@/components/Dashboard";
import { useGateway } from "@/gateway/useGateway";
import { clientAddress } from "@/gateway/connection";

const ModelTestModal = lazy(async () => ({
  default: (await import("@/components/ModelTestModal")).ModelTestModal,
}));

function App() {
  const [tab, setTab] = useState<Tab>("dashboard");
  const info = useBuildInfo();
  const {
    config,
    savedConfig,
    setConfig,
    dirty,
    status,
    providerRuntime,
    operation,
    run,
    reload,
    refresh,
    stale,
    conflict,
    loadError,
  } = useGateway(() => void loadModelRegistry());
  const busy = operation !== null;
  const preview = useCapabilities(
    config,
    tab === "routes" || tab === "registry",
  );
  const routesByProvider = useMemo(() => {
    const routes = preview.aliases.flatMap((a) => a.routes);
    const index = new Map<string, typeof routes>();
    for (const entry of routes) {
      const rows = index.get(entry.providerId) ?? [];
      rows.push(entry);
      index.set(entry.providerId, rows);
    }
    return index;
  }, [preview.aliases]);
  const [syncing, setSyncing] = useState("");
  const latest = useRef(config);
  latest.current = config;
  const syncModels = async (id: string) => {
    const provider = config.providers.find((p) => p.id === id);
    if (!provider || syncing || busy) return;
    setSyncing(id);
    try {
      const apiFormat =
        provider.models.find((m) => m.enabled)?.apiFormat ??
        provider.models[0]?.apiFormat ??
        "openai_chat";
      const result = await invoke<ModelFetchResult>(
        "fetch_gateway_provider_models",
        { request: { provider, apiFormat } },
      );
      if (!latest.current.providers.includes(provider)) {
        toast.info("供应商已变更，请重新刷新上游");
        return;
      }
      const ids = new Set(result.models.map((m) => m.id));
      if (
        provider.models.length &&
        !provider.models.some((m) => ids.has(m.upstreamModel.trim()))
      ) {
        toast.error("模型列表没有匹配的路由，已保留原缓存");
        return;
      }
      setConfig((current) => ({
        ...current,
        providers: current.providers.map((p) =>
          p === provider
            ? {
                ...p,
                cachedModels: result.models,
                modelsFetchedAt: result.fetchedAt,
              }
            : p,
        ),
      }));
      toast.success("已读取 " + result.models.length + " 个模型，保存后生效");
    } catch {
      toast.error("无法读取上游模型列表，已保留原缓存。请检查地址、密钥和协议");
    } finally {
      setSyncing("");
    }
  };
  const mainRef = useRef<HTMLElement>(null);
  const proxyInput = useRef<HTMLInputElement>(null);
  const focusProxy = useRef(false);
  useEffect(() => {
    if (focusProxy.current && tab === "settings") {
      proxyInput.current?.focus();
      focusProxy.current = false;
    } else mainRef.current?.scrollTo(0, 0);
    setShowLocalKey(false);
  }, [tab]);
  const [registryError, setRegistryError] = useState("");
  const registryRequest = useRef(0);
  const [modelRegistry, setModelRegistry] =
    useState<ModelRegistrySnapshot | null>(null);
  const [startupPreferences, setStartupPreferences] =
    useState<StartupPreferences | null>(null);
  const [startupSettingsBusy, setStartupSettingsBusy] = useState(false);
  const [showLocalKey, setShowLocalKey] = useState(false);
  const [providerEditor, setProviderEditor] = useState<{
    initial: GatewayProvider | null;
  } | null>(null);
  const [expandedProviders, setExpandedProviders] = useState<
    Record<string, boolean>
  >({});
  const [testCtx, setTestCtx] = useState<ModelTestContext | null>(null);
  const [pickerId, setPickerId] = useState<string | null>(null);

  // 全局出口代理（独立于网关配置持久化）
  const [globalProxyUrl, setGlobalProxyUrl] = useState<string>("");
  const [savedGlobalProxyUrl, setSavedGlobalProxyUrl] = useState<string>("");
  const [proxyTesting, setProxyTesting] = useState(false);
  const [proxyApplying, setProxyApplying] = useState(false);
  const [detectedProxies, setDetectedProxies] = useState<DetectedProxy[]>([]);
  const [scanningProxies, setScanningProxies] = useState(false);

  const proxyDirty = globalProxyUrl !== savedGlobalProxyUrl;

  const loadModelRegistry = async () => {
    const id = ++registryRequest.current;
    setRegistryError("");
    try {
      const snapshot = await invoke<ModelRegistrySnapshot>(
        "get_gateway_model_registry",
      );
      if (id === registryRequest.current) setModelRegistry(snapshot);
    } catch (error) {
      if (id === registryRequest.current) setRegistryError(String(error));
    }
  };

  const loadGlobalProxy = async () => {
    try {
      const url = await invoke<string | null>("get_global_proxy_url");
      const value = url ?? "";
      setGlobalProxyUrl(value);
      setSavedGlobalProxyUrl(value);
    } catch (error) {
      console.warn("Failed to load global proxy", error);
    }
  };

  const loadStartupPreferences = async () => {
    try {
      const preferences = await invoke<StartupPreferences>(
        "get_startup_preferences",
      );
      setStartupPreferences(preferences);
    } catch (error) {
      console.warn("Failed to load startup preferences", error);
    }
  };

  const updateStartupPreference = async (
    command:
      | "set_auto_launch"
      | "set_start_hidden_on_autostart"
      | "set_minimize_to_tray_on_close",
    enabled: boolean,
  ) => {
    setStartupSettingsBusy(true);
    try {
      const preferences = await invoke<StartupPreferences>(command, {
        enabled,
      });
      setStartupPreferences(preferences);
      if (command === "set_auto_launch") {
        toast.success(
          enabled
            ? "已启用开机自启动；如需开机后直接提供 API，请同时开启自动启动网关"
            : "已关闭开机自启动",
        );
      } else {
        toast.success("启动与后台设置已保存");
      }
    } catch (error) {
      toast.error(`保存启动设置失败：${String(error)}`);
      await loadStartupPreferences();
    } finally {
      setStartupSettingsBusy(false);
    }
  };

  useEffect(() => {
    void loadGlobalProxy();
    void loadStartupPreferences();
    void loadModelRegistry();
  }, []);

  const applyGlobalProxy = async () => {
    setProxyApplying(true);
    try {
      await invoke("set_global_proxy_url", { url: globalProxyUrl });
      setSavedGlobalProxyUrl(globalProxyUrl);
      toast.success(globalProxyUrl.trim() ? "出口代理已应用" : "已切换为直连");
    } catch (error) {
      toast.error(`应用代理失败：${String(error)}`);
    } finally {
      setProxyApplying(false);
    }
  };

  const testGlobalProxy = async () => {
    const url = globalProxyUrl.trim();
    if (!url) {
      toast.error("请输入代理地址");
      return;
    }
    setProxyTesting(true);
    try {
      const result = await invoke<ProxyTestResult>("test_proxy_url", { url });
      if (result.success) {
        toast.success(`代理可用 · ${result.latencyMs}ms`);
      } else {
        toast.error(`代理不可用：${result.error ?? "unknown"}`);
      }
    } catch (error) {
      toast.error(`测试失败：${String(error)}`);
    } finally {
      setProxyTesting(false);
    }
  };

  const scanProxies = async () => {
    setScanningProxies(true);
    try {
      const list = await invoke<DetectedProxy[]>("scan_local_proxies");
      setDetectedProxies(list);
      if (!list.length) toast.info("未在常见端口检测到代理");
    } catch (error) {
      toast.error(`扫描失败：${String(error)}`);
    } finally {
      setScanningProxies(false);
    }
  };

  const regenerateKey = async () => {
    try {
      const key = await invoke<string>("generate_gateway_api_key");
      setConfig((current) => ({ ...current, localApiKey: key }));
      setShowLocalKey(false);
      toast.info("已生成新密钥，保存配置后生效");
    } catch (error) {
      toast.error(`生成密钥失败：${String(error)}`);
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label}已复制`);
    } catch {
      toast.error("复制失败");
    }
  };

  const openNewProvider = () => setProviderEditor({ initial: null });
  const openProvider = (provider: GatewayProvider) =>
    setProviderEditor({ initial: provider });

  const commitProvider = (next: GatewayProvider) => {
    const editing = !!providerEditor?.initial;
    setConfig((current) => ({
      ...current,
      providers: editing
        ? current.providers.map((provider) =>
            provider.id === next.id ? next : provider,
          )
        : [...current.providers, next],
    }));
    setProviderEditor(null);
    if (!editing && !next.models.length) {
      setTab("routes");
      setExpandedProviders((current) => ({ ...current, [next.id]: true }));
      toast.info("已添加到草稿，请为该供应商添加模型");
    } else if (!editing) {
      toast.success("供应商和模型已添加到草稿");
    }
  };

  const deleteProvider = (id: string) => {
    setConfig((current) => ({
      ...current,
      providers: current.providers.filter((provider) => provider.id !== id),
    }));
    toast.info("已从草稿移除供应商及其路由，保存后生效");
  };

  const patchModelRegistryOverride = (
    canonicalModel: string,
    metadata: ModelMetadata | null,
  ) => {
    if (!canonicalModel) return;
    setConfig((current) => {
      const next = { ...(current.modelRegistryOverrides ?? {}) };
      if (!metadata || !hasMetadataValues(metadata)) {
        delete next[canonicalModel];
      } else {
        next[canonicalModel] = metadata;
      }
      return { ...current, modelRegistryOverrides: next };
    });
  };

  const moveProvider = (index: number, direction: -1 | 1) => {
    setConfig((current) => {
      const next = { ...current, providers: [...current.providers] };
      const target = index + direction;
      if (target < 0 || target >= next.providers.length) return current;
      [next.providers[index], next.providers[target]] = [
        next.providers[target],
        next.providers[index],
      ];
      return next;
    });
  };

  const patchProvider = (
    providerId: string,
    patch: Partial<GatewayProvider>,
  ) => {
    setConfig((current) => ({
      ...current,
      providers: current.providers.map((provider) =>
        provider.id === providerId ? { ...provider, ...patch } : provider,
      ),
    }));
  };

  const patchProviderModel = (
    providerId: string,
    modelIndex: number,
    patch: Partial<ProviderModel>,
  ) => {
    setConfig((current) => ({
      ...current,
      providers: current.providers.map((provider) =>
        provider.id === providerId
          ? {
              ...provider,
              models: provider.models.map((model, index) =>
                index === modelIndex ? { ...model, ...patch } : model,
              ),
            }
          : provider,
      ),
    }));
  };

  const addProviderModels = (providerId: string, models: ProviderModel[]) => {
    setConfig((current) => ({
      ...current,
      providers: current.providers.map((p) =>
        p.id === providerId ? { ...p, models: [...p.models, ...models] } : p,
      ),
    }));
    setExpandedProviders((current) => ({ ...current, [providerId]: true }));
    setPickerId(null);
    toast.success("已添加 " + models.length + " 条路由，保存配置后生效");
  };

  const removeProviderModel = (providerId: string, modelIndex: number) => {
    setConfig((current) => ({
      ...current,
      providers: current.providers.map((provider) =>
        provider.id === providerId
          ? {
              ...provider,
              models: provider.models.filter(
                (_, index) => index !== modelIndex,
              ),
            }
          : provider,
      ),
    }));
  };

  const enabledAliases = useMemo(() => allEnabledAliases(config), [config]);
  const titleBar = <TitleBar version={info?.version} />;
  if (!status || loadError) {
    return (
      <div className="flex h-screen flex-col">
        {titleBar}
        <div className="grid flex-1 place-items-center">
          {loadError ? (
            <div role="alert" className="panel max-w-md p-6">
              <h2 className="font-semibold">无法读取网关配置</h2>
              <p className="my-3 break-all text-xs text-muted-foreground">
                {loadError}
              </p>
              <button className="primary-button" onClick={() => void reload()}>
                <RefreshCw className="h-4 w-4" />
                重新读取
              </button>
            </div>
          ) : (
            <RefreshCw
              aria-label="正在读取配置"
              className="h-6 w-6 animate-spin text-primary"
            />
          )}
        </div>
      </div>
    );
  }
  const baseUrl = clientAddress(savedConfig, status);
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      {titleBar}
      <div className="flex min-h-0 flex-1">
        <Sidebar
          tab={tab}
          onNavigate={setTab}
          running={status.running}
          stale={stale || conflict}
          baseUrl={baseUrl}
          counts={{
            providers: config.providers.length,
            routes: enabledAliases.length,
          }}
        />
        <main
          ref={mainRef}
          className="min-w-0 flex-1 overflow-y-auto p-5 lg:p-6"
        >
          {(stale || conflict) && (
            <div
              role="alert"
              className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs"
            >
              {conflict
                ? "配置已在其他位置更改，请重新读取后再编辑。"
                : "运行状态刷新失败，当前显示上次读取的结果。"}
              <button
                className="secondary-button"
                onClick={() => void (conflict ? reload() : refresh())}
              >
                {conflict
                  ? dirty
                    ? "丢弃草稿并重新读取"
                    : "重新读取"
                  : "重试"}
              </button>
            </div>
          )}
          <fieldset
            className="min-w-0"
            disabled={busy || conflict}
            aria-busy={busy}
          >
            {tab === "dashboard" && (
              <Dashboard
                status={status}
                saved={savedConfig}
                draft={config}
                dirty={dirty}
                baseUrl={baseUrl}
                stale={stale || conflict}
                busy={busy}
                runtime={providerRuntime}
                onRun={run}
                onCopy={copyText}
                onNavigate={setTab}
                onAddProvider={openNewProvider}
              />
            )}

            {tab === "providers" && (
              <section className="mx-auto max-w-5xl">
                <PageHeader
                  title="上游供应商"
                  description="管理上游 API 地址、访问密钥和模型。每个模型都可以单独选择协议。"
                  action={
                    <button
                      className="primary-button"
                      onClick={openNewProvider}
                    >
                      <Plus className="h-4 w-4" />
                      添加供应商
                    </button>
                  }
                />
                {config.providers.length === 0 ? (
                  <EmptyState
                    icon={Server}
                    title="还没有供应商"
                    description="先添加一个 OpenAI、Anthropic 或兼容中转 API。"
                    action="添加第一个供应商"
                    onAction={openNewProvider}
                  />
                ) : (
                  <div className="grid gap-4 min-[1050px]:grid-cols-2">
                    {config.providers.map((provider) => (
                      <div key={provider.id} className="panel p-5">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span
                                className={cn(
                                  "h-2.5 w-2.5 rounded-full",
                                  provider.enabled
                                    ? "bg-emerald-500"
                                    : "bg-muted-foreground/40",
                                )}
                              />
                              <h3 className="truncate font-semibold">
                                {provider.name}
                              </h3>
                            </div>
                            <p className="mt-1 truncate text-xs text-muted-foreground">
                              {provider.baseUrl}
                            </p>
                          </div>
                          <div className="flex gap-1">
                            <button
                              title="添加模型"
                              aria-label={"为 " + provider.name + " 添加模型"}
                              className="icon-button"
                              onClick={() => setPickerId(provider.id)}
                            >
                              <Plus className="h-4 w-4" />
                            </button>
                            <button
                              className="icon-button"
                              aria-label={`编辑 ${provider.name}`}
                              onClick={() => openProvider(provider)}
                            >
                              <Settings className="h-4 w-4" />
                            </button>
                            <button
                              className="icon-button text-destructive"
                              aria-label={`移除 ${provider.name}`}
                              onClick={() => deleteProvider(provider.id)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                        <div className="mt-4 flex flex-wrap gap-2 text-xs">
                          <span className="tag">
                            {provider.authStyle === "auto"
                              ? "自动鉴权"
                              : provider.authStyle}
                          </span>
                          <span className="tag font-mono">
                            {maskKey(provider.apiKey)}
                          </span>
                          <span className="tag">
                            {provider.models.length} 个模型
                          </span>
                          {(provider.cachedModels?.length ?? 0) > 0 && (
                            <span className="tag">
                              缓存 {provider.cachedModels.length}
                            </span>
                          )}
                        </div>
                        {provider.recordBodies && (
                          <div className="mt-3 text-xs text-amber-700 dark:text-amber-400">
                            已开启请求与响应正文录制
                          </div>
                        )}
                        {provider.notes && (
                          <p className="mt-4 line-clamp-2 text-xs text-muted-foreground">
                            {provider.notes}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {tab === "logs" && (
              <RequestLogsPage providers={savedConfig.providers} />
            )}

            {tab === "routes" && (
              <section className="mx-auto max-w-5xl">
                <PageHeader
                  title="模型路由"
                  description="同一别名可以关联多个供应商，按策略选择上游。使用上下箭头调整优先顺序。"
                  action={
                    <button
                      className="primary-button"
                      disabled={!config.providers.length}
                      onClick={() =>
                        config.providers[0] &&
                        setPickerId(
                          config.providers.find((p) => p.enabled)?.id ??
                            config.providers[0].id,
                        )
                      }
                    >
                      <Plus className="h-4 w-4" />
                      添加模型
                    </button>
                  }
                />
                {config.providers.length === 0 ? (
                  <EmptyState
                    icon={Route}
                    title="先添加供应商"
                    description="模型路由从供应商派生，需要先在“上游供应商”里添加一个。"
                    action="去添加供应商"
                    onAction={() => setTab("providers")}
                  />
                ) : (
                  <div className="space-y-4">
                    {enabledAliases.length > 0 && (
                      <div className="panel p-4">
                        <div className="mb-3 flex items-center justify-between gap-3">
                          <div>
                            <div className="text-sm font-semibold">
                              路由策略
                            </div>
                            <div className="mt-0.5 text-xs text-muted-foreground">
                              策略只决定新会话的首选目标，已有会话会优先沿用之前的上游。
                            </div>
                          </div>
                        </div>
                        <div className="grid gap-2 md:grid-cols-2">
                          {enabledAliases.map((alias) => {
                            const policy =
                              config.routingPolicies?.[alias] ?? "priority";
                            const targets = config.providers.filter(
                              (provider) =>
                                provider.enabled &&
                                provider.models.some(
                                  (model) =>
                                    model.enabled &&
                                    model.alias.trim() === alias,
                                ),
                            );
                            return (
                              <div
                                key={alias}
                                className="rounded-md border px-3 py-2"
                              >
                                <div className="flex items-center gap-3">
                                  <span
                                    className="min-w-0 flex-1 truncate font-mono text-xs"
                                    title={alias}
                                  >
                                    {alias}
                                  </span>
                                  <select
                                    className="input w-32 text-xs"
                                    aria-label={alias + " 路由策略"}
                                    value={policy}
                                    onChange={(event) =>
                                      setConfig({
                                        ...config,
                                        routingPolicies: {
                                          ...(config.routingPolicies ?? {}),
                                          [alias]: event.target
                                            .value as RoutingPolicy,
                                        },
                                      })
                                    }
                                  >
                                    <option value="priority">优先顺序</option>
                                    <option value="round_robin">轮询</option>
                                    <option value="weighted_round_robin">
                                      加权轮询
                                    </option>
                                    <option value="least_outstanding">
                                      最少未完成请求
                                    </option>
                                  </select>
                                </div>
                                {policy === "weighted_round_robin" && (
                                  <div className="mt-2 grid gap-2 border-t pt-2 sm:grid-cols-2">
                                    {targets.map((provider) => (
                                      <label
                                        key={provider.id}
                                        className="flex items-center gap-2 text-[11px] text-muted-foreground"
                                      >
                                        <span className="min-w-0 flex-1 truncate">
                                          {provider.name || provider.id}
                                        </span>
                                        <input
                                          className="input w-20 font-mono"
                                          type="number"
                                          min={1}
                                          max={1000}
                                          value={
                                            config.routingWeights?.[alias]?.[
                                              provider.id
                                            ] ?? 1
                                          }
                                          onChange={(event) => {
                                            const value = Math.max(
                                              1,
                                              Math.min(
                                                1000,
                                                Math.floor(
                                                  Number(event.target.value),
                                                ) || 1,
                                              ),
                                            );
                                            setConfig({
                                              ...config,
                                              routingWeights: {
                                                ...(config.routingWeights ??
                                                  {}),
                                                [alias]: {
                                                  ...(config.routingWeights?.[
                                                    alias
                                                  ] ?? {}),
                                                  [provider.id]: value,
                                                },
                                              },
                                            });
                                          }}
                                        />
                                      </label>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    {preview.error && (
                      <p role="alert" className="text-sm text-destructive">
                        无法读取模型能力，请重新加载配置。
                      </p>
                    )}
                    {config.providers.map((provider, providerIndex) => (
                      <ProviderRoutesCard
                        key={provider.id}
                        provider={provider}
                        routes={routesByProvider.get(provider.id) ?? []}
                        modelRegistryOverrides={
                          config.modelRegistryOverrides ?? {}
                        }
                        onPatchModelRegistryOverride={
                          patchModelRegistryOverride
                        }
                        runtime={providerRuntime.filter(
                          (entry) => entry.sourceProviderId === provider.id,
                        )}
                        providerIndex={providerIndex}
                        canMoveUp={providerIndex > 0}
                        canMoveDown={
                          providerIndex < config.providers.length - 1
                        }
                        expanded={expandedProviders[provider.id] !== false}
                        onToggleExpand={() =>
                          setExpandedProviders((c) => ({
                            ...c,
                            [provider.id]: c[provider.id] === false,
                          }))
                        }
                        onPatch={(patch) => patchProvider(provider.id, patch)}
                        onMove={(direction) =>
                          moveProvider(providerIndex, direction)
                        }
                        onEdit={() => openProvider(provider)}
                        onAddModel={() => setPickerId(provider.id)}
                        onPatchModel={(index, patch) =>
                          patchProviderModel(provider.id, index, patch)
                        }
                        onRemoveModel={(index) =>
                          removeProviderModel(provider.id, index)
                        }
                        onTestModel={(modelIndex) =>
                          setTestCtx({
                            providerName: provider.name,
                            provider,
                            modelIndex,
                          })
                        }
                      />
                    ))}
                  </div>
                )}
              </section>
            )}

            {tab === "registry" && (
              <ModelRegistryView
                snapshot={modelRegistry}
                aliases={preview.aliases}
                dirty={dirty}
                previewError={preview.error}
                loading={preview.loading}
                syncing={syncing}
                onSync={(id) => void syncModels(id)}
                onClear={(route) =>
                  patchProviderModel(route.providerId, route.modelIndex, {
                    metadata: {},
                  })
                }
                error={registryError}
                overrides={config.modelRegistryOverrides ?? {}}
                onPatchOverride={patchModelRegistryOverride}
                onReload={() => {
                  preview.retry();
                  void loadModelRegistry();
                }}
              />
            )}

            {tab === "settings" && (
              <section className="mx-auto max-w-4xl">
                <PageHeader
                  title="网关设置"
                  description="默认只监听本机回环地址，避免 API 暴露到局域网。"
                />
                <VersionInfo info={info} onCopy={copyText} />
                {!config.requireAuth &&
                  !/^(127\.|::1$)/.test(config.listenAddress.trim()) && (
                    <p
                      role="alert"
                      className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300"
                    >
                      此地址可能允许其他设备直接调用网关，建议开启本地访问鉴权。
                    </p>
                  )}
                <div className="panel divide-y">
                  <SettingRow
                    title="监听地址"
                    description="推荐保持 127.0.0.1。只有明确需要局域网访问时才改为 0.0.0.0。"
                  >
                    <input
                      className="input w-52 font-mono"
                      aria-label="监听地址"
                      value={config.listenAddress}
                      onChange={(event) =>
                        setConfig({
                          ...config,
                          listenAddress: event.target.value,
                        })
                      }
                    />
                  </SettingRow>
                  <SettingRow
                    title="监听端口"
                    description="其他程序将通过这个端口调用统一 API。"
                  >
                    <input
                      className="input w-32 font-mono"
                      type="number"
                      min={1}
                      max={65535}
                      aria-label="监听端口"
                      value={config.listenPort || ""}
                      onChange={(event) =>
                        setConfig({
                          ...config,
                          listenPort: Number(event.target.value),
                        })
                      }
                    />
                  </SettingRow>
                  <SettingRow
                    title="本地访问鉴权"
                    description="OpenAI 客户端使用 Authorization: Bearer；Anthropic 客户端也可使用 x-api-key。"
                  >
                    <label className="switch-label">
                      <input
                        type="checkbox"
                        checked={config.requireAuth}
                        onChange={(event) =>
                          setConfig({
                            ...config,
                            requireAuth: event.target.checked,
                          })
                        }
                      />
                      启用
                    </label>
                  </SettingRow>
                  <SettingRow
                    title="本地 API Key"
                    description="这个 Key 只用于访问本地网关，不会发送给上游。"
                  >
                    <div className="flex items-center gap-2">
                      <div className="relative">
                        <input
                          className="input w-56 pr-9 font-mono xl:w-80"
                          aria-label="本地 API Key"
                          type={showLocalKey ? "text" : "password"}
                          value={config.localApiKey}
                          onChange={(event) =>
                            setConfig({
                              ...config,
                              localApiKey: event.target.value,
                            })
                          }
                        />
                        <button
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground"
                          aria-label={
                            showLocalKey ? "隐藏本地密钥" : "显示本地密钥"
                          }
                          onClick={() => setShowLocalKey(!showLocalKey)}
                        >
                          {showLocalKey ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                      <button
                        className="secondary-button"
                        onClick={regenerateKey}
                      >
                        <RotateCcw className="h-4 w-4" />
                        重新生成
                      </button>
                    </div>
                  </SettingRow>
                  <SettingRow
                    title="开机自启动"
                    description="登录系统时自动启动应用。安装版和便携版均支持；便携版移动后，手动运行一次即可自动修复启动路径。"
                  >
                    <label className="switch-label">
                      <input
                        type="checkbox"
                        disabled={!startupPreferences || startupSettingsBusy}
                        checked={startupPreferences?.launchOnStartup ?? false}
                        onChange={(event) =>
                          void updateStartupPreference(
                            "set_auto_launch",
                            event.target.checked,
                          )
                        }
                      />
                      启用
                    </label>
                  </SettingRow>
                  <SettingRow
                    title="以最小化启动"
                    description="仅在“开机自启动”开启时生效。登录后直接进入托盘，不弹出主窗口；手动双击软件仍会正常显示。"
                    nested
                  >
                    <label className="switch-label">
                      <input
                        type="checkbox"
                        disabled={
                          !startupPreferences?.launchOnStartup ||
                          startupSettingsBusy
                        }
                        checked={
                          startupPreferences?.startHiddenOnAutostart ?? false
                        }
                        onChange={(event) =>
                          void updateStartupPreference(
                            "set_start_hidden_on_autostart",
                            event.target.checked,
                          )
                        }
                      />
                      启用
                    </label>
                  </SettingRow>
                  <SettingRow
                    title="应用启动后自动启动网关"
                    description="启动桌面软件后自动监听本地端口，但不会修改或接管其他程序的配置。"
                  >
                    <label className="switch-label">
                      <input
                        type="checkbox"
                        checked={config.autoStart}
                        onChange={(event) =>
                          setConfig({
                            ...config,
                            autoStart: event.target.checked,
                          })
                        }
                      />
                      启用
                    </label>
                  </SettingRow>
                  <SettingRow
                    title="关闭窗口后继续运行"
                    description="点击右上角关闭按钮时隐藏到托盘；关闭后可从托盘菜单重新打开或彻底退出。"
                  >
                    <label className="switch-label">
                      <input
                        type="checkbox"
                        disabled={!startupPreferences || startupSettingsBusy}
                        checked={
                          startupPreferences?.minimizeToTrayOnClose ?? true
                        }
                        onChange={(event) =>
                          void updateStartupPreference(
                            "set_minimize_to_tray_on_close",
                            event.target.checked,
                          )
                        }
                      />
                      启用
                    </label>
                  </SettingRow>
                  <SettingRow
                    title="请求日志"
                    description="记录模型、供应商、延迟、Token 和状态；默认不记录提示词正文。"
                  >
                    <label className="switch-label">
                      <input
                        type="checkbox"
                        checked={config.enableLogging}
                        onChange={(event) =>
                          setConfig({
                            ...config,
                            enableLogging: event.target.checked,
                          })
                        }
                      />
                      启用
                    </label>
                  </SettingRow>
                </div>

                <div className="mt-6">
                  <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
                    <RadioTower className="h-4 w-4 text-primary" />
                    出口代理
                    {savedGlobalProxyUrl ? (
                      <span className="tag text-[10px]">已启用</span>
                    ) : (
                      <span className="tag text-[10px]">直连</span>
                    )}
                  </div>
                  <div className="panel space-y-3 p-5">
                    <p className="text-xs text-muted-foreground">
                      向上游转发时使用的代理。留空 = 直连。支持 http / https /
                      socks5 / socks5h。
                    </p>
                    <div className="flex items-center gap-2">
                      <input
                        className="input flex-1 font-mono"
                        ref={proxyInput}
                        aria-label="出口代理"
                        value={globalProxyUrl}
                        onChange={(event) =>
                          setGlobalProxyUrl(event.target.value)
                        }
                        placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
                      />
                      <button
                        className="secondary-button"
                        disabled={proxyTesting}
                        onClick={() => void testGlobalProxy()}
                      >
                        <Zap
                          className={cn(
                            "h-4 w-4",
                            proxyTesting && "animate-pulse",
                          )}
                        />
                        测试
                      </button>
                      <button
                        className="primary-button"
                        disabled={!proxyDirty || proxyApplying}
                        onClick={() => void applyGlobalProxy()}
                      >
                        {proxyApplying ? (
                          <RefreshCw className="h-4 w-4 animate-spin" />
                        ) : (
                          <Check className="h-4 w-4" />
                        )}
                        应用
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        className="secondary-button"
                        disabled={scanningProxies}
                        onClick={() => void scanProxies()}
                      >
                        <RefreshCw
                          className={cn(
                            "h-4 w-4",
                            scanningProxies && "animate-spin",
                          )}
                        />
                        扫描本地代理
                      </button>
                      {detectedProxies.map((detected) => (
                        <button
                          key={detected.url}
                          className="tag hover:bg-primary hover:text-primary-foreground"
                          onClick={() => setGlobalProxyUrl(detected.url)}
                        >
                          {detected.url}
                        </button>
                      ))}
                      {globalProxyUrl && (
                        <button
                          className="tag hover:bg-destructive hover:text-destructive-foreground"
                          onClick={() => setGlobalProxyUrl("")}
                        >
                          清空
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </section>
            )}
          </fieldset>
        </main>
      </div>

      {(dirty || proxyDirty) && (
        <footer className="flex min-h-14 shrink-0 items-center justify-between gap-3 border-t bg-card px-5">
          <div
            className="flex items-center gap-2 text-xs text-muted-foreground"
            role="status"
          >
            <span className="h-2 w-2 rounded-full bg-amber-500" />
            {dirty && "网关配置有未保存的修改"}
            {proxyDirty && (
              <button
                className="text-primary hover:underline"
                onClick={() => {
                  if (tab === "settings") proxyInput.current?.focus();
                  else {
                    focusProxy.current = true;
                    setTab("settings");
                  }
                }}
              >
                出口代理待单独应用
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button
              className="secondary-button"
              disabled={busy || proxyApplying}
              onClick={() => {
                if (dirty) {
                  setConfig(savedConfig);
                  setShowLocalKey(false);
                } else setGlobalProxyUrl(savedGlobalProxyUrl);
              }}
            >
              <RotateCcw className="h-4 w-4" />
              {dirty ? "撤销配置修改" : "撤销代理修改"}
            </button>
            {dirty && (
              <button
                className="primary-button"
                disabled={busy || conflict}
                onClick={() => void run("save")}
              >
                {busy ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                保存配置
              </button>
            )}
          </div>
        </footer>
      )}

      {pickerId && (
        <RoutePicker
          providers={config.providers}
          initialId={pickerId}
          onAdd={addProviderModels}
          onClose={() => setPickerId(null)}
        />
      )}
      {providerEditor && (
        <ProviderEditorModal
          initial={providerEditor.initial}
          onClose={() => setProviderEditor(null)}
          onSubmit={commitProvider}
        />
      )}

      {testCtx && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 grid place-items-center bg-black/20">
              <RefreshCw className="h-6 w-6 animate-spin" />
            </div>
          }
        >
          <ModelTestModal
            ctx={testCtx}
            gatewayRunning={!!status?.running}
            savedProviders={savedConfig.providers}
            onCopy={copyText}
            onClose={() => setTestCtx(null)}
          />
        </Suspense>
      )}
    </div>
  );
}

function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  onAction,
  disabled,
}: {
  icon: typeof Server;
  title: string;
  description: string;
  action: string;
  onAction: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="panel flex min-h-80 flex-col items-center justify-center p-8 text-center">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-muted">
        <Icon className="h-7 w-7 text-muted-foreground" />
      </div>
      <h3 className="font-semibold">{title}</h3>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground">
        {description}
      </p>
      <button
        className="primary-button mt-5"
        disabled={disabled}
        onClick={onAction}
      >
        <Plus className="h-4 w-4" />
        {action}
      </button>
    </div>
  );
}

function SettingRow({
  title,
  description,
  children,
  nested = false,
}: {
  title: string;
  description: string;
  children: ReactNode;
  nested?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-8 p-5",
        nested && "bg-muted/20 pl-10",
      )}
    >
      <div className="max-w-lg">
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          {description}
        </p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export default App;
