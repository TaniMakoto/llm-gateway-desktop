//! The management listener never routes model traffic. No cookies, CORS, or
//! secret-bearing URLs. The browser keeps the admin capability in memory.
use super::{ingress, keys, ApiError, ApiResult, Gateway, Shared};
use crate::gateway::{
    self, GatewayConfig, GatewayProvider, GatewayProviderModel, GatewayRoutingPolicy,
};
use axum::{
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::{header, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{Html, Response},
    routing::{delete, get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use subtle::ConstantTimeEq;
use uuid::Uuid;

pub(super) fn router(svc: Shared) -> Router {
    let api = Router::new()
        .route("/state", get(snapshot))
        .route("/keys", post(issue))
        .route("/keys/:id", delete(revoke))
        .route("/access", post(toggle))
        .route("/providers", post(save_providers))
        .route("/capabilities", post(save_override))
        .route("/refresh-models", post(refresh_models))
        .route_layer(middleware::from_fn_with_state(svc.clone(), authenticate))
        .layer(DefaultBodyLimit::max(512 * 1024));
    Router::new()
        .nest("/manage", api)
        .route(
            "/",
            get(|| async { Html(include_str!("../../../server/web/index.html")) }),
        )
        .route(
            "/app.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    concat!(
                        include_str!("../../../server/web/app.js"),
                        "\n",
                        include_str!("../../../server/web/capabilities.js"),
                        "\n",
                        include_str!("../../../server/web/actions.js")
                    ),
                )
            }),
        )
        .route(
            "/style.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("../../../server/web/style.css"),
                )
            }),
        )
        .route(
            "/gateway.svg",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/svg+xml")],
                    include_str!("../../../src/assets/gateway.svg"),
                )
            }),
        )
        .layer(middleware::from_fn(secure_headers))
        .with_state(svc)
}

async fn secure_headers(req: Request, next: Next) -> Response {
    let mut response = next.run(req).await;
    let h = response.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    h.insert(header::CONTENT_SECURITY_POLICY,HeaderValue::from_static("default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"));
    response
}

async fn authenticate(State(svc): State<Shared>, req: Request, next: Next) -> ApiResult<Response> {
    let input = ingress::token(req.headers(), false)?;
    if !bool::from(keys::digest(input).ct_eq(&svc.admin_digest)) {
        return Err(ApiError::unauthorized());
    }
    Ok(next.run(req).await)
}

#[derive(Deserialize)]
struct View {
    #[serde(default)]
    capabilities: bool,
}

async fn snapshot(State(svc): State<Shared>, Query(view): Query<View>) -> ApiResult<Json<Value>> {
    let config = gateway::load_config(&svc.app.db).map_err(|_| ApiError::internal())?;
    let providers: Vec<_> = config
        .providers
        .iter()
        .map(|p| {
            json!({
                "name":p.name,"id":p.id,"enabled":p.enabled,"baseUrl":p.base_url,
                "hasKey":!p.api_key.is_empty(),"models":p.models,"authStyle":p.auth_style,
                "maxConcurrentRequests":p.max_concurrent_requests
            })
        })
        .collect();
    let status = svc.proxy.get_status().await;
    let conn = svc.db()?;
    let (clients, recent) = keys::summary(&conn)?;
    // Whitelist status fields. Upstream errors can contain sensitive details.
    Ok(Json(json!({
        "providers": providers,
        "revision": config.revision,
        "policies": config.routing_policies,
        "overrideCount": config.model_registry_overrides.len(),
        "capabilities": view.capabilities.then(|| gateway::capabilities::report(
            &config.providers, &config.model_registry_overrides
        )),
        "overrides": view.capabilities.then_some(&config.model_registry_overrides),
        "status": {
            "success_requests": status.success_requests,
            "failed_requests": status.failed_requests,
            "uptime_seconds": status.uptime_seconds,
        },
        "keys": clients,
        "recent": recent,
        "publicHost": keys::public_host(&conn)?,
        "publicTarget": svc.public_target,
        "ports": svc.ports,
        "arch": std::env::consts::ARCH,
        "build": crate::build_info::get_build_info(),
    })))
}

async fn issue(State(svc): State<Shared>, Json(new): Json<keys::NewKey>) -> ApiResult<Json<Value>> {
    Ok(Json(keys::issue(&*svc.db()?, new)?))
}
async fn revoke(State(svc): State<Shared>, Path(id): Path<String>) -> ApiResult<StatusCode> {
    keys::revoke(&*svc.db()?, &id)?;
    Ok(StatusCode::NO_CONTENT)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edge {
    host: String,
}
async fn toggle(State(svc): State<Shared>, Json(edge): Json<Edge>) -> ApiResult<StatusCode> {
    let host = edge.host.trim();
    if !host.is_empty() && !svc.public_target.is_empty() {
        if host != svc.public_target {
            return Err(ApiError::bad("地址与部署时指定的 HTTPS 入口不符"));
        }
    } else if !host.is_empty() {
        let invalid = || ApiError::bad("请输入反向代理使用的域名，可带端口，不含路径");
        let url = url::Url::parse(&format!("https://{host}")).map_err(|_| invalid())?;
        if url.domain().is_none()
            || !host.contains('.')
            || url.origin().ascii_serialization() != format!("https://{host}")
        {
            return Err(invalid());
        }
    }
    keys::set_public(&*svc.db()?, host)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Upstream {
    id: Option<String>,
    name: String,
    base_url: String,
    api_key: Option<String>,
    enabled: bool,
    auth_style: String,
    max_concurrent_requests: u32,
    models: Vec<GatewayProviderModel>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    revision: u64,
    providers: Vec<Upstream>,
    policies: std::collections::HashMap<String, GatewayRoutingPolicy>,
}

// Only an unchanged, disabled desktop entry can retain an HTTP address.
// It must move to HTTPS (with fresh credentials) before being enabled.
pub(super) fn check_provider(p: &mut GatewayProvider, inactive_http: bool) -> ApiResult<()> {
    let url = url::Url::parse(&p.base_url).map_err(|_| ApiError::bad("上游地址无效"))?;
    let local_mock = cfg!(debug_assertions) && url.host_str() == Some("127.0.0.1");
    let allow_http = url.scheme() == "http" && (local_mock || (inactive_http && !p.enabled));
    if (url.scheme() != "https" && !allow_http)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(ApiError::bad(
            "请使用不含凭据、查询参数和片段的 HTTPS 上游地址",
        ));
    }
    if p.enabled && p.models.is_empty() {
        return Err(ApiError::bad("启用供应商前请先添加模型"));
    }
    if p.max_concurrent_requests > 128 {
        return Err(ApiError::bad("并发上限须为 0–128，0 表示不单独限制"));
    }
    if p.api_key.is_empty() || !p.api_key.is_ascii() || p.api_key.contains(char::is_whitespace) {
        return Err(ApiError::bad("上游密钥格式无效"));
    }
    p.base_url = url.as_str().trim_end_matches('/').to_owned();
    p.record_bodies = false;
    for model in &mut p.models {
        model.record_bodies = None;
    }
    Ok(())
}

fn update(mut config: GatewayConfig, change: Change) -> ApiResult<GatewayConfig> {
    let mut providers = Vec::new();
    for input in change.providers {
        let base_url = input.base_url.trim().trim_end_matches('/');
        let old = match input.id.as_deref() {
            Some(id) => Some(
                config
                    .providers
                    .iter()
                    .find(|p| p.id == id)
                    .ok_or_else(|| ApiError::bad("供应商不存在"))?,
            ),
            None => None,
        };
        // Never carry a key, custom headers or cached model data to a different destination.
        let same = old.filter(|p| p.base_url == base_url);
        let key = input
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let mut provider = if let Some(previous) = same {
            previous.clone()
        } else {
            if key.is_none() {
                return Err(ApiError::bad("新增供应商或更改地址后请重新填写上游密钥"));
            }
            serde_json::from_value(json!({
                "id":input.id.unwrap_or_else(|| Uuid::new_v4().to_string()),
                "name":input.name.trim(), "baseUrl":base_url
            }))
            .map_err(|_| ApiError::bad("供应商配置有误"))?
        };
        if let Some(key) = key {
            if provider.api_key != key {
                provider.cached_models.clear();
                provider.models_fetched_at = None;
            }
            provider.api_key = key.to_owned();
        }
        provider.name = input.name.trim().to_owned();
        provider.enabled = input.enabled;
        provider.auth_style = input.auth_style;
        provider.max_concurrent_requests = input.max_concurrent_requests;
        provider.models = input.models;
        check_provider(&mut provider, same.is_some_and(|p| !p.enabled))?;
        providers.push(provider);
    }
    config.providers = providers;
    config.routing_policies = change.policies;
    config.routing_policies.retain(|alias, _| {
        config
            .providers
            .iter()
            .any(|p| p.models.iter().any(|m| m.alias.trim() == alias))
    });
    Ok(config)
}

async fn save_providers(
    State(svc): State<Shared>,
    Json(change): Json<Change>,
) -> ApiResult<StatusCode> {
    let _guard = svc.edits.lock().await;
    let config = current(&svc, change.revision)?;
    commit(&svc, update(config, change)?).await
}

fn current(svc: &Gateway, revision: u64) -> ApiResult<GatewayConfig> {
    let config = gateway::load_config(&svc.app.db).map_err(|_| ApiError::internal())?;
    if config.revision != revision {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "配置已更新，请刷新后再试".into(),
        ));
    }
    Ok(config)
}

async fn commit(svc: &Gateway, config: GatewayConfig) -> ApiResult<StatusCode> {
    let normalized = gateway::normalize_config(config);
    gateway::validate_config(&normalized).map_err(|e| ApiError::bad(&e))?;
    gateway::configuration::save(&svc.app, normalized)
        .await
        .map_err(|_| ApiError::internal())?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OverrideChange {
    revision: u64,
    canonical_model: String,
    metadata: Value,
}

async fn save_override(
    State(svc): State<Shared>,
    Json(change): Json<OverrideChange>,
) -> ApiResult<StatusCode> {
    let _guard = svc.edits.lock().await;
    let mut config = current(&svc, change.revision)?;
    let key = change.canonical_model;
    if key.is_empty()
        || !(config.model_registry_overrides.contains_key(&key)
            || config
                .providers
                .iter()
                .flat_map(|p| &p.models)
                .any(|m| crate::model_capabilities::canonical_model_key(&m.upstream_model) == key))
    {
        return Err(ApiError::bad("该模型不在当前配置中"));
    }
    let invalid = || ApiError::bad("请检查能力字段，长度必须为正整数，列表中不能有空项");
    let obj = change.metadata.as_object().ok_or_else(invalid)?;
    if obj.keys().any(|field| {
        !matches!(
            field.as_str(),
            "contextLength" | "maxOutputTokens" | "inputModalities" | "reasoningLevels"
        )
    }) {
        return Err(invalid());
    }
    let meta: gateway::GatewayModelMetadata =
        serde_json::from_value(change.metadata).map_err(|_| invalid())?;
    if [meta.context_length, meta.max_output_tokens]
        .into_iter()
        .flatten()
        .any(|n| !(1..=9_007_199_254_740_991).contains(&n))
        || [&meta.input_modalities, &meta.reasoning_levels]
            .iter()
            .any(|list| {
                list.len() > 64
                    || list.iter().any(|item| {
                        item.trim().is_empty() || item.len() > 64 || item.contains(char::is_control)
                    })
            })
    {
        return Err(invalid());
    }
    if meta.context_length.is_none()
        && meta.max_output_tokens.is_none()
        && meta.input_modalities.is_empty()
        && meta.reasoning_levels.is_empty()
    {
        config.model_registry_overrides.remove(&key);
    } else {
        config.model_registry_overrides.insert(key, meta);
    }
    commit(&svc, config).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RefreshModels {
    revision: u64,
    provider_id: String,
}

async fn refresh_models(
    State(svc): State<Shared>,
    Json(change): Json<RefreshModels>,
) -> ApiResult<StatusCode> {
    let provider = current(&svc, change.revision)?
        .providers
        .into_iter()
        .find(|p| p.id == change.provider_id)
        .ok_or_else(|| ApiError::bad("找不到供应商"))?;
    // The browser supplies only a provider ID. Never forward stored secrets to
    // an arbitrary endpoint supplied by the client or to an imported HTTP URL.
    let invalid = || ApiError::bad("请使用与供应商同源的 HTTPS 模型列表地址");
    let base = url::Url::parse(&provider.base_url).map_err(|_| invalid())?;
    let mock =
        cfg!(debug_assertions) && base.host_str() == Some("127.0.0.1") && base.scheme() == "http";
    if base.scheme() != "https" && !mock {
        return Err(invalid());
    }
    if !provider.models_url.is_empty() {
        let url = url::Url::parse(&provider.models_url).map_err(|_| invalid())?;
        if url.origin() != base.origin() || !url.username().is_empty() || url.password().is_some() {
            return Err(invalid());
        }
    }
    let api_format = provider
        .models
        .iter()
        .find(|m| m.enabled)
        .or_else(|| provider.models.first())
        .map(|m| m.api_format);
    let fetched = gateway::fetch_gateway_provider_models(gateway::FetchProviderModelsRequest {
        provider,
        api_format,
    })
    .await
    .map_err(|_| ApiError::bad("无法读取上游模型列表，已保留原缓存。请检查地址、密钥和协议"))?;

    // No edit lock during network I/O. A concurrent edit invalidates this response.
    let _guard = svc.edits.lock().await;
    let mut config = current(&svc, change.revision)?;
    let provider = config
        .providers
        .iter_mut()
        .find(|p| p.id == change.provider_id)
        .ok_or_else(|| ApiError::bad("找不到供应商"))?;
    if !provider.models.is_empty()
        && !provider.models.iter().any(|m| {
            fetched
                .models
                .iter()
                .any(|item| item.id == m.upstream_model)
        })
    {
        return Err(ApiError::bad("模型列表没有匹配的路由，已保留原缓存"));
    }
    provider.cached_models = fetched.models;
    provider.models_fetched_at = Some(fetched.fetched_at);
    commit(&svc, config).await
}
