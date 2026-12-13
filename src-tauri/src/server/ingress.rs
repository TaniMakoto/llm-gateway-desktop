use super::{keys, ApiError, ApiResult, Shared};
use axum::{
    body::{to_bytes, Body, Bytes},
    extract::{Request, State},
    http::{header, HeaderMap, Method, StatusCode},
    middleware::{self, Next},
    response::Response,
    Router,
};
use futures::StreamExt;
use std::{io::Read, time::Duration};

const LIMIT: usize = 16 * 1024 * 1024;

pub(super) fn router(engine: Router, svc: Shared, public: bool) -> Router {
    engine.layer(middleware::from_fn_with_state((svc, public), check))
}

pub(super) fn token(headers: &HeaderMap, allow_api_key: bool) -> ApiResult<&str> {
    let auth = headers.get_all(header::AUTHORIZATION);
    let key = headers.get_all("x-api-key");
    if auth.iter().count() + key.iter().count() != 1 {
        return Err(ApiError::unauthorized());
    }
    let raw = if let Some(value) = auth.iter().next() {
        value
            .to_str()
            .ok()
            .and_then(|text| text.split_once(' '))
            .filter(|(kind, _)| kind.eq_ignore_ascii_case("Bearer"))
            .map(|(_, secret)| secret)
    } else if allow_api_key {
        headers.get("x-api-key").and_then(|v| v.to_str().ok())
    } else {
        None
    };
    raw.map(str::trim)
        .filter(|v| !v.is_empty() && v.len() <= 256)
        .ok_or_else(ApiError::unauthorized)
}

fn not_found() -> ApiError {
    ApiError(StatusCode::NOT_FOUND, "Not found".into())
}
fn too_large() -> ApiError {
    ApiError(StatusCode::PAYLOAD_TOO_LARGE, "请求体超过 16 MiB".into())
}

fn gate(conn: &rusqlite::Connection, headers: &HeaderMap) -> ApiResult<()> {
    let target = keys::public_host(conn)?;
    let host = target.split('/').next().unwrap_or_default();
    let supplied = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    if host.is_empty()
        || !supplied.eq_ignore_ascii_case(host)
        || headers
            .get("x-forwarded-proto")
            .and_then(|v| v.to_str().ok())
            != Some("https")
    {
        return Err(not_found());
    }
    Ok(())
}

// Decode before entering the shared transformation stack. Bound both input
// and output, including chunked uploads without a Content-Length.
async fn read_request(body: Body, encoding: &str) -> ApiResult<Bytes> {
    let input = tokio::time::timeout(Duration::from_secs(45), to_bytes(body, LIMIT))
        .await
        .map_err(|_| ApiError(StatusCode::REQUEST_TIMEOUT, "上传超时".into()))?
        .map_err(|_| too_large())?;
    if encoding.is_empty() || encoding == "identity" {
        return Ok(input);
    }
    let coding = encoding.to_owned();
    tokio::task::spawn_blocking(move || {
        let bad = || ApiError::bad("压缩请求体无效");
        let reader: Box<dyn Read> = match coding.as_str() {
            "zstd" => {
                let mut decoder =
                    zstd::stream::read::Decoder::new(input.as_ref()).map_err(|_| bad())?;
                decoder.window_log_max(24).map_err(|_| bad())?;
                Box::new(decoder)
            }
            "gzip" => Box::new(flate2::read::GzDecoder::new(input.as_ref())),
            _ => {
                return Err(ApiError(
                    StatusCode::UNSUPPORTED_MEDIA_TYPE,
                    "仅支持 gzip、zstd 或未压缩的请求".into(),
                ))
            }
        };
        let mut bytes = Vec::new();
        reader
            .take(LIMIT as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| bad())?;
        if bytes.len() > LIMIT {
            return Err(too_large());
        }
        Ok(Bytes::from(bytes))
    })
    .await
    .map_err(|_| ApiError::internal())?
}

async fn check(
    State((svc, public)): State<(Shared, bool)>,
    request: Request,
    next: Next,
) -> ApiResult<Response> {
    let path = request.uri().path();
    if !public && path == "/health" && request.method() == Method::GET {
        return Ok(next.run(request).await);
    }
    let inference = match (request.method(), path) {
        (&Method::GET, "/v1/models") => false,
        (
            &Method::POST,
            "/v1/messages" | "/v1/chat/completions" | "/v1/responses" | "/v1/responses/compact",
        ) => true,
        _ => return Err(not_found()),
    };
    let permit = svc
        .permits
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::limited())?;
    let (mut parts, body) = request.into_parts();
    let headers = &parts.headers;
    let client = {
        let conn = svc.db()?;
        if public {
            gate(&conn, headers)?;
        }
        keys::admit(
            &conn,
            token(headers, true)?,
            public,
            inference,
            chrono::Utc::now().timestamp(),
        )?
    };
    let encoding = headers
        .get(header::CONTENT_ENCODING)
        .map(|v| v.to_str().unwrap_or("invalid"))
        .unwrap_or("")
        .to_ascii_lowercase();
    let bytes = read_request(body, &encoding).await?;
    // A slow upload may outlive the key or an operator's public access grant.
    {
        let conn = svc.db()?;
        if public {
            gate(&conn, headers)?;
        }
        if !conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM server_keys WHERE id=?1 AND revoked IS NULL)",
            [&client],
            |row| row.get::<_, bool>(0),
        )? {
            return Err(ApiError::unauthorized());
        }
    }
    let mut safe = HeaderMap::new();
    for name in [
        "content-type",
        "accept",
        "anthropic-version",
        "anthropic-beta",
        "openai-beta",
        "session_id",
        "session-id",
        "x-session-id",
        "x-client-request-id",
        "x-codex-turn-metadata",
        "x-codex-turn-state",
    ] {
        if let Some(value) = headers.get(name) {
            safe.insert(name, value.clone());
        }
    }
    // Strip cookies, proxy identity headers, client tokens and query secrets.
    safe.insert(header::AUTHORIZATION, svc.engine_auth.clone());
    parts.headers = safe;
    parts.uri = parts
        .uri
        .path()
        .parse()
        .map_err(|_| ApiError::bad("请求地址无效"))?;
    let request = Request::from_parts(parts, Body::from(bytes));
    let response = keys::CLIENT.scope(client, next.run(request)).await;
    let (mut parts, body) = response.into_parts();
    parts.headers.remove(header::SET_COOKIE);
    parts.headers.remove(header::LOCATION);
    if public && !parts.status.is_success() {
        return Err(ApiError(
            parts.status,
            "模型请求未完成，请在私有管理面板检查上游状态".into(),
        ));
    }
    let mut source = body.into_data_stream();
    // The lease follows the body until the final SSE event or cancellation.
    let stream = async_stream::stream! {
        let _permit=permit;
        while let Some(chunk)=source.next().await{yield chunk;}
    };
    Ok(Response::from_parts(parts, Body::from_stream(stream)))
}
