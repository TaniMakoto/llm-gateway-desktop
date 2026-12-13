//! 请求上下文模块
//!
//! 提供请求生命周期的上下文管理，封装通用初始化逻辑

use crate::app_config::AppType;
use crate::provider::Provider;
use crate::proxy::{
    extract_session_id,
    forwarder::RequestForwarder,
    server::ProxyState,
    types::{AppProxyConfig, CopilotOptimizerConfig, OptimizerConfig, RectifierConfig},
    ProxyError,
};
use axum::http::HeaderMap;
use std::time::Instant;

/// 流式超时配置
#[derive(Debug, Clone, Copy)]
pub struct StreamingTimeoutConfig {
    /// 首字节超时（秒），0 表示禁用
    pub first_byte_timeout: u64,
    /// 静默期超时（秒），0 表示禁用
    pub idle_timeout: u64,
}

fn scoped_session_affinity_key(app_type: &str, model: &str, session_id: &str) -> String {
    #[cfg(feature = "server")]
    if let Ok(id) = crate::server::keys::CLIENT.try_with(Clone::clone) {
        return format!("{id}\0{app_type}\0{model}\0{session_id}");
    }
    format!("{app_type}\u{0}{model}\u{0}{session_id}")
}

/// 请求上下文
///
/// 贯穿整个请求生命周期，包含：
/// - 计时信息
/// - 应用级代理配置（per-app）
/// - 选中的 Provider 列表（用于故障转移）
/// - 请求模型名称
/// - 日志标签
/// - Session ID（用于日志关联）
pub struct RequestContext {
    /// 请求开始时间
    pub start_time: Instant,
    /// 应用级代理配置（per-app，包含重试次数和超时配置）
    pub app_config: AppProxyConfig,
    /// 选中的 Provider（故障转移链的第一个）
    pub provider: Provider,
    /// 完整的 Provider 列表（用于故障转移）
    providers: Vec<Provider>,
    /// 请求开始时的"当前供应商"（用于判断是否需要同步 UI/托盘）
    ///
    /// 这里使用本地 settings 的设备级 current provider。
    /// 代理模式下如果实际使用的 provider 与此不一致，会触发切换以确保 UI 始终准确。
    pub current_provider_id: String,
    /// 请求中的模型名称
    pub request_model: String,
    /// 最终成功候选或最后失败尝试收到的上游思考配置（适配后的真值）。
    pub reasoning_effort: Option<String>,
    pub trace: super::request_trace::RequestTrace,
    /// 实际发往上游的模型名（路由接管/模型映射后的真值，forward 成功后回填）。
    ///
    /// usage 归因的兜底顺序：上游响应回显 → outbound_model → request_model。
    /// 不能直接用 request_model 兜底：接管场景下它是映射前的客户端别名。
    pub outbound_model: Option<String>,
    /// 日志标签（如 "Claude"、"Codex"、"Gemini"）
    pub tag: &'static str,
    /// 应用类型字符串（如 "claude"、"codex"、"gemini"）
    pub app_type_str: &'static str,
    /// 应用类型（预留，目前通过 app_type_str 使用）
    #[allow(dead_code)]
    pub app_type: AppType,
    /// Session ID（从客户端请求提取或新生成）
    pub session_id: String,
    /// Session ID 是否由客户端提供。生成的 UUID 不能作为上游缓存 key，否则每个请求都会换 key。
    pub session_client_provided: bool,
    /// 会话亲和的键（仅当 Session ID 是**稳定**键时存在）
    ///
    /// `None` = 这个会话没有可复用的身份（客户端没提供标识、内容也推不出锚点），
    /// 不参与粘性路由——绑一个一次性随机 UUID 只会污染绑定表。
    pub session_affinity_key: Option<String>,
    /// 整流器配置
    pub rectifier_config: RectifierConfig,
    /// 优化器配置
    pub optimizer_config: OptimizerConfig,
    /// Copilot 优化器配置
    pub copilot_optimizer_config: CopilotOptimizerConfig,
}

impl RequestContext {
    /// 创建请求上下文
    ///
    /// # Arguments
    /// * `state` - 代理服务器状态
    /// * `body` - 请求体 JSON
    /// * `headers` - 请求头（用于提取 Session ID）
    /// * `app_type` - 应用类型
    /// * `tag` - 日志标签
    /// * `app_type_str` - 应用类型字符串
    ///
    /// # Errors
    /// 返回 `ProxyError` 如果 Provider 选择失败
    pub async fn new(
        state: &ProxyState,
        body: &serde_json::Value,
        headers: &HeaderMap,
        app_type: AppType,
        tag: &'static str,
        app_type_str: &'static str,
        downstream_format: Option<&str>,
    ) -> Result<Self, ProxyError> {
        let start_time = Instant::now();

        // 从数据库读取应用级代理配置（per-app）
        let mut app_config = state
            .db
            .get_proxy_config_for_app(app_type_str)
            .await
            .map_err(|e| ProxyError::DatabaseError(e.to_string()))?;

        // 从数据库读取整流器配置
        let rectifier_config = state.db.get_rectifier_config().unwrap_or_default();
        let optimizer_config = state.db.get_optimizer_config().unwrap_or_default();
        let copilot_optimizer_config = state.db.get_copilot_optimizer_config().unwrap_or_default();

        let current_provider_id =
            crate::settings::get_current_provider(&app_type).unwrap_or_default();

        // 从请求体提取模型名称
        let request_model = body
            .get("model")
            .and_then(|m| m.as_str())
            .unwrap_or("unknown")
            .to_string();

        // 提取 Session ID
        let session_result = extract_session_id(headers, body, app_type_str);
        let session_id = session_result.session_id.clone();
        // Match CPA's provider/model/session affinity scope. A raw session ID is
        // not globally unique across API families and one conversation may switch
        // aliases; sharing the binding would leak one route's choice into another.
        let session_affinity_key = session_result
            .is_stable()
            .then(|| scoped_session_affinity_key(app_type_str, &request_model, &session_id));
        let existing_affinity_provider = if let Some(key) = session_affinity_key.as_deref() {
            let mut store = state.session_affinity.write().await;
            store.get(key)
        } else {
            None
        };

        log::debug!(
            "[{}] Session ID: {} (from {:?}, client_provided: {})",
            tag,
            session_id,
            session_result.source,
            session_result.client_provided
        );

        // 使用共享的 ProviderRouter 选择 Provider（熔断器状态跨请求保持）
        // 注意：只在这里调用一次，结果传递给 forwarder，避免重复消耗 HalfOpen 名额
        let mut gateway_route = false;
        let providers = match crate::gateway::resolve_route_providers(
            state.db.as_ref(),
            app_type_str,
            downstream_format,
            &request_model,
        )
        .map_err(|e| ProxyError::DatabaseError(e.to_string()))?
        {
            Some((providers, routing_policy, routing_weights)) if !providers.is_empty() => {
                gateway_route = true;
                // CPA filters blocked credentials before Round Robin/Weighted
                // selection. Otherwise an open circuit still consumes a turn and
                // biases traffic toward the candidate immediately behind it.
                let providers = state
                    .provider_router
                    .schedulable_providers(app_type_str, &request_model, providers)
                    .await;
                if providers.is_empty() {
                    return Err(ProxyError::NoAvailableProvider);
                }
                let affinity_is_valid = existing_affinity_provider
                    .as_deref()
                    .is_some_and(|bound| providers.iter().any(|provider| provider.id == bound));
                if affinity_is_valid {
                    providers
                } else {
                    let active_provider_counts = state.active_provider_counts.read().await.clone();
                    state
                        .provider_router
                        .apply_gateway_routing_policy(
                            app_type_str,
                            &request_model,
                            routing_policy,
                            &routing_weights,
                            &active_provider_counts,
                            providers,
                        )
                        .await
                }
            }
            Some(_) => return Err(ProxyError::NoAvailableProvider),
            None if state.db.get_setting(crate::gateway::CONFIG_KEY)
                .map_err(|e| ProxyError::DatabaseError(e.to_string()))?.is_some() => {
                return Err(ProxyError::InvalidRequest(format!("未知模型别名: {request_model}")));
            }
            None => state
                .provider_router
                .select_providers(app_type_str)
                .await
                .map_err(|e| match e {
                    crate::error::AppError::AllProvidersCircuitOpen => {
                        ProxyError::AllProvidersCircuitOpen
                    }
                    crate::error::AppError::NoProvidersConfigured => {
                        ProxyError::NoProvidersConfigured
                    }
                    _ => ProxyError::DatabaseError(e.to_string()),
                })?,
        };

        if gateway_route {
            // 统一路由必须覆盖本次捕获的全部可用候选；旧 per-app budget
            // 可能在热更新前读取，不能据此截断新候选链或关闭故障转移。
            app_config.auto_failover_enabled = true;
            app_config.max_retries =
                u32::try_from(providers.len().saturating_sub(1)).unwrap_or(u32::MAX);
        }

        let provider = providers
            .first()
            .cloned()
            .ok_or(ProxyError::NoAvailableProvider)?;

        log::debug!(
            "[{}] Provider: {}, model: {}, failover chain: {} providers, session: {}",
            tag,
            provider.name,
            request_model,
            providers.len(),
            session_id
        );

        let trace = super::request_trace::RequestTrace::new(
            super::response_processor::usage_logging_enabled(state).then(|| state.db.clone()),
            app_type_str,
            body,
        );
        #[cfg(feature = "server")]
        crate::server::keys::attach(&state.db, trace.id());
        Ok(Self {
            start_time,
            app_config,
            provider,
            providers,
            current_provider_id,
            request_model,
            reasoning_effort: None,
            trace,
            outbound_model: None,
            tag,
            app_type_str,
            app_type,
            session_affinity_key,
            session_id,
            session_client_provided: session_result.client_provided,
            rectifier_config,
            optimizer_config,
            copilot_optimizer_config,
        })
    }

    /// 从 URI 提取模型名称（Gemini 专用）
    ///
    /// Gemini API 的模型名称在 URI 中，格式如：
    /// `/v1beta/models/gemini-pro:generateContent`
    pub fn with_model_from_uri(mut self, uri: &axum::http::Uri) -> Self {
        // 用 path() 而不是 path_and_query()：模型名必须从路径段中解析，
        // 否则 GET /v1beta/models/<id>?key=... 会把 query 拼到 request_model 上。
        let endpoint = uri.path();

        self.request_model =
            extract_gemini_model_from_path(endpoint).unwrap_or_else(|| "unknown".to_string());

        self
    }

    /// 创建 RequestForwarder
    ///
    /// 使用共享的 ProviderRouter，确保熔断器状态跨请求保持
    ///
    /// 配置生效规则：
    /// - 故障转移开启：超时配置正常生效（0 表示禁用超时）
    /// - 故障转移关闭：超时配置不生效（全部传入 0）
    pub fn create_forwarder(&self, state: &ProxyState) -> RequestForwarder {
        let (non_streaming_timeout, first_byte_timeout, idle_timeout) =
            if self.app_config.auto_failover_enabled {
                // 故障转移开启：使用配置的值（0 = 禁用超时）
                (
                    self.app_config.non_streaming_timeout as u64,
                    self.app_config.streaming_first_byte_timeout as u64,
                    self.app_config.streaming_idle_timeout as u64,
                )
            } else {
                // 故障转移关闭：不启用超时配置
                log::debug!(
                    "[{}] Failover disabled, timeout configs are bypassed",
                    self.tag
                );
                (0, 0, 0)
            };

        // 故障转移关闭时强制 max_retries=0（仅尝试 1 个 provider），与「不超时 + 不切换」语义一致。
        let max_retries = if self.app_config.auto_failover_enabled {
            self.app_config.max_retries
        } else {
            0
        };

        RequestForwarder::new(
            state.provider_router.clone(),
            non_streaming_timeout,
            state.status.clone(),
            state.current_providers.clone(),
            state.active_provider_counts.clone(),
            state.gemini_shadow.clone(),
            state.codex_chat_history.clone(),
            state.failover_manager.clone(),
            state.app_handle.clone(),
            self.current_provider_id.clone(),
            self.session_id.clone(),
            self.session_client_provided,
            self.session_affinity_key.clone(),
            state.session_affinity.clone(),
            first_byte_timeout,
            idle_timeout,
            self.rectifier_config.clone(),
            self.optimizer_config.clone(),
            self.copilot_optimizer_config.clone(),
            max_retries,
        ).with_trace(self.trace.clone())
    }

    /// 获取 Provider 列表（用于故障转移）
    ///
    /// 返回在创建上下文时已选择的 providers，避免重复调用 select_providers()
    pub fn get_providers(&self) -> Vec<Provider> {
        self.providers.clone()
    }

    /// 计算请求延迟（毫秒）
    #[inline]
    pub fn latency_ms(&self) -> u64 {
        self.start_time.elapsed().as_millis() as u64
    }

    /// 获取流式超时配置
    ///
    /// 配置生效规则：
    /// - 故障转移开启：返回配置的值（0 表示禁用超时检查）
    /// - 故障转移关闭：返回 0（禁用超时检查）
    #[inline]
    pub fn streaming_timeout_config(&self) -> StreamingTimeoutConfig {
        if self.app_config.auto_failover_enabled {
            // 故障转移开启：使用配置的值（0 = 禁用超时）
            StreamingTimeoutConfig {
                first_byte_timeout: self.app_config.streaming_first_byte_timeout as u64,
                idle_timeout: self.app_config.streaming_idle_timeout as u64,
            }
        } else {
            // 故障转移关闭：禁用流式超时检查
            StreamingTimeoutConfig {
                first_byte_timeout: 0,
                idle_timeout: 0,
            }
        }
    }
}

/// Pull the Gemini model name out of an API path.
///
/// Accepts forms like `/v1beta/models/gemini-pro:generateContent`,
/// `/v1/models/gemini-1.5-flash`, `gemini/v1beta/models/<model>:streamGenerateContent`.
/// Returns `None` when no `models/<name>` segment is present.
pub(crate) fn extract_gemini_model_from_path(endpoint: &str) -> Option<String> {
    let segments: Vec<&str> = endpoint.split('/').collect();
    segments
        .iter()
        .position(|s| *s == "models")
        .and_then(|i| segments.get(i + 1).copied())
        // 防御性裁剪：即便调用方传入带 ? 或 :action 的字符串，也只保留 model id 本身
        .map(|s| s.split('?').next().unwrap_or(s))
        .map(|s| s.split(':').next().unwrap_or(s))
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[serial_test::serial]
    async fn gateway_context_uses_candidate_budget_even_when_app_budget_is_stale() {
        use crate::{database::Database, gateway::{GatewayConfig, GatewayProvider}};
        use std::{collections::HashMap, sync::Arc};
        use tokio::sync::RwLock;

        let db = Arc::new(Database::memory().unwrap());
        let mut app_config = db.get_proxy_config_for_app("codex").await.unwrap();
        app_config.auto_failover_enabled = false;
        app_config.max_retries = 0;
        db.update_proxy_config_for_app(app_config).await.unwrap();
        let providers = ["first", "second"].into_iter().map(|id| {
            serde_json::from_value::<GatewayProvider>(serde_json::json!({
                "id": id, "name": id, "baseUrl": "https://mock.example/v1",
                "apiKey": "fixture-key", "models": [{
                    "alias": "snapshot-alias", "upstreamModel": "snapshot-model",
                    "apiFormat": "openai_chat"
                }]
            })).unwrap()
        }).collect();
        let config = GatewayConfig { providers, enable_logging: false, ..Default::default() };
        db.set_setting(crate::gateway::CONFIG_KEY, &serde_json::to_string(&config).unwrap()).unwrap();
        let state = ProxyState {
            db: db.clone(),
            config: Arc::new(RwLock::new(super::super::types::ProxyConfig::default())),
            status: Arc::new(RwLock::new(super::super::types::ProxyStatus::default())),
            start_time: Arc::new(RwLock::new(None)),
            current_providers: Arc::new(RwLock::new(HashMap::new())),
            active_provider_counts: Arc::new(RwLock::new(HashMap::new())),
            provider_router: Arc::new(super::super::provider_router::ProviderRouter::new(db.clone())),
            gemini_shadow: Arc::new(super::super::providers::gemini_shadow::GeminiShadowStore::default()),
            codex_chat_history: Arc::new(super::super::providers::codex_chat_history::CodexChatHistoryStore::default()),
            session_affinity: Arc::new(RwLock::new(super::super::session_affinity::SessionAffinityStore::default())),
            app_handle: None,
            failover_manager: Arc::new(super::super::failover_switch::FailoverSwitchManager::new(db)),
        };
        let context = RequestContext::new(&state, &serde_json::json!({"model":"snapshot-alias"}),
            &HeaderMap::new(), AppType::Codex, "Codex", "codex", Some("openai_chat")).await.unwrap();
        assert_eq!(context.get_providers().len(), 2, "candidates must not depend on derived provider rows");
        assert!(context.app_config.auto_failover_enabled);
        assert_eq!(context.app_config.max_retries, 1, "the saved candidate chain must survive a stale zero budget");
    }

    #[test]
    fn affinity_key_isolated_by_app_and_model() {
        let base = scoped_session_affinity_key("codex", "agent", "session-1");
        assert_ne!(
            base,
            scoped_session_affinity_key("claude", "agent", "session-1")
        );
        assert_ne!(
            base,
            scoped_session_affinity_key("codex", "vision", "session-1")
        );
        assert_ne!(
            base,
            scoped_session_affinity_key("codex", "agent", "session-2")
        );
    }

    #[test]
    fn extract_model_with_action() {
        assert_eq!(
            extract_gemini_model_from_path("/v1beta/models/gemini-pro:generateContent").as_deref(),
            Some("gemini-pro"),
        );
    }

    #[test]
    fn extract_model_with_dotted_version() {
        assert_eq!(
            extract_gemini_model_from_path("/v1beta/models/gemini-1.5-flash:streamGenerateContent")
                .as_deref(),
            Some("gemini-1.5-flash"),
        );
    }

    #[test]
    fn extract_model_without_action() {
        assert_eq!(
            extract_gemini_model_from_path("/v1/models/gemini-1.5-pro").as_deref(),
            Some("gemini-1.5-pro"),
        );
    }

    #[test]
    fn extract_model_with_proxy_prefix() {
        assert_eq!(
            extract_gemini_model_from_path("/gemini/v1beta/models/gemini-2.0-flash:countTokens")
                .as_deref(),
            Some("gemini-2.0-flash"),
        );
    }

    #[test]
    fn extract_model_with_query_string() {
        assert_eq!(
            extract_gemini_model_from_path("/v1beta/models/gemini-pro:generateContent?key=abc")
                .as_deref(),
            Some("gemini-pro"),
        );
    }

    #[test]
    fn extract_model_missing_segment() {
        assert_eq!(extract_gemini_model_from_path("/v1beta/operations"), None);
    }

    #[test]
    fn extract_model_trailing_models_segment() {
        // `/v1beta/models` (list endpoint) has no following segment → None.
        assert_eq!(extract_gemini_model_from_path("/v1beta/models"), None);
    }

    #[test]
    fn extract_model_get_with_query_only() {
        // GET /v1beta/models/<id>?key=... 无 action verb，仅靠 ':' 拆分会把 query 带进 model 名。
        // 修复后应该把 query 剥掉。
        assert_eq!(
            extract_gemini_model_from_path("/v1beta/models/gemini-pro?key=abc").as_deref(),
            Some("gemini-pro"),
        );
    }

    #[test]
    fn extract_model_get_with_proxy_prefix_and_query() {
        assert_eq!(
            extract_gemini_model_from_path("/gemini/v1beta/models/gemini-2.0-flash?key=abc")
                .as_deref(),
            Some("gemini-2.0-flash"),
        );
    }
}
