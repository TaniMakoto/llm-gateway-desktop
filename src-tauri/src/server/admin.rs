//! The management listener never routes model traffic. No cookies, CORS, or
//! secret-bearing URLs. The browser keeps the admin capability in memory.
use super::{ingress, keys, ApiError, ApiResult, Shared};
use crate::gateway::{
    self, GatewayConfig, GatewayProvider, GatewayProviderModel, GatewayRoutingPolicy,
};
use axum::{
    extract::{DefaultBodyLimit, Path, Request, State},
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

async fn snapshot(State(svc): State<Shared>) -> ApiResult<Json<Value>> {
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
    if change.revision != config.revision {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "其他页面已修改配置，请刷新后再试".into(),
        ));
    }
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
    let normalized = gateway::normalize_config(config);
    gateway::validate_config(&normalized).map_err(|e| ApiError::bad(&e))?;
    Ok(normalized)
}

async fn save_providers(
    State(svc): State<Shared>,
    Json(change): Json<Change>,
) -> ApiResult<StatusCode> {
    let _guard = svc.edits.lock().await;
    let config = gateway::load_config(&svc.app.db).map_err(|_| ApiError::internal())?;
    let new = update(config, change)?;
    gateway::configuration::save(&svc.app, new)
        .await
        .map_err(|_| ApiError::internal())?;
    Ok(StatusCode::NO_CONTENT)
}
