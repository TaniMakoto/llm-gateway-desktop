mod admin;
mod desktop;
mod ingress;
pub(crate) mod keys;
#[cfg(test)]
mod tests;

use crate::{gateway, proxy::server::ProxyServer, AppState, Database};
use anyhow::{anyhow, Context};
use axum::{
    http::{HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
};
use tokio::{net::TcpListener, sync::Semaphore};

static DATA: OnceLock<PathBuf> = OnceLock::new();
pub(crate) fn data_dir() -> Option<&'static Path> {
    DATA.get().map(|p| p.as_path())
}

struct Gateway {
    edits: tokio::sync::Mutex<()>,
    app: AppState,
    proxy: ProxyServer,
    admin_digest: [u8; 32],
    engine_auth: HeaderValue,
    permits: Arc<Semaphore>,
    ports: [u16; 3],
    public_target: String,
}
type Shared = Arc<Gateway>;

#[derive(Debug, thiserror::Error)]
#[error("{1}")]
struct ApiError(StatusCode, String);
type ApiResult<T> = Result<T, ApiError>;
impl ApiError {
    fn bad(message: &str) -> Self {
        Self(StatusCode::BAD_REQUEST, message.into())
    }
    fn unauthorized() -> Self {
        Self(StatusCode::UNAUTHORIZED, "密钥无效或已撤销".into())
    }
    fn internal() -> Self {
        Self(
            StatusCode::INTERNAL_SERVER_ERROR,
            "服务暂时不可用，请检查存储状态".into(),
        )
    }
    fn limited() -> Self {
        Self(StatusCode::TOO_MANY_REQUESTS, "已达到请求或并发上限".into())
    }
}
impl From<rusqlite::Error> for ApiError {
    fn from(_: rusqlite::Error) -> Self {
        Self::internal()
    }
}
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.0,
            Json(json!({"error":{"message":self.1,"code":self.0.as_u16()}})),
        )
            .into_response()
    }
}

impl Gateway {
    fn db(&self) -> ApiResult<std::sync::MutexGuard<'_, rusqlite::Connection>> {
        self.app.db.conn.lock().map_err(|_| ApiError::internal())
    }

    async fn new(db: Arc<Database>, admin: &str, ports: [u16; 3]) -> anyhow::Result<Shared> {
        let state = AppState::new(db.clone());
        let mut config = gateway::load_config(&db)?;
        let persist = config.revision == 0
            || !config.require_auth
            || config.local_api_key.is_empty()
            || config.listen_address != "127.0.0.1"
            || config.listen_port != ports[0]
            || config.auto_start
            || !config.enable_logging;
        config.listen_address = "127.0.0.1".into();
        config.listen_port = ports[0];
        config.require_auth = true;
        config.auto_start = false;
        config.enable_logging = true;
        if config.local_api_key.is_empty() {
            config.local_api_key = gateway::generate_local_key();
        }
        gateway::validate_config(&config).map_err(|e| anyhow!(e))?;
        if persist {
            config = gateway::configuration::save(&state, config)
                .await
                .map_err(|e| anyhow!(e))?;
        } else {
            gateway::apply_runtime_config(&state, &config)
                .await
                .map_err(|e| anyhow!(e))?;
        }
        let mut auth = HeaderValue::from_str(&format!("Bearer {}", config.local_api_key))?;
        auth.set_sensitive(true);
        let proxy = ProxyServer::new(db.get_proxy_config().await?, db, None);
        let service = Arc::new(Self {
            app: state,
            proxy,
            ports,
            public_target: public_target(
                &std::env::var("GATEWAY_PUBLIC_BASE").unwrap_or_default(),
            )?,
            edits: tokio::sync::Mutex::new(()),
            engine_auth: auth,
            admin_digest: keys::digest(admin),
            permits: Arc::new(Semaphore::new(48)),
        });
        {
            let conn = service.db()?;
            keys::init(&conn)?;
            let active = keys::public_host(&conn)?;
            // Moving the deployment to a different host or prefix needs fresh consent.
            if (!service.public_target.is_empty() || active.contains('/'))
                && active != service.public_target
            {
                keys::set_public(&conn, "")?;
            }
        }
        Ok(service)
    }
}

// The trusted proxy may share its HTTPS site with other apps. Accept only
// simple literal route segments so that they also work as an Axum mount.
fn public_target(value: &str) -> anyhow::Result<String> {
    if value.is_empty() {
        return Ok(String::new());
    }
    let value = value.trim_end_matches('/');
    let url = url::Url::parse(value).context("GATEWAY_PUBLIC_BASE")?;
    anyhow::ensure!(
        value.starts_with("https://")
            && url.scheme() == "https"
            && url.domain().is_some_and(|d| d.contains('.'))
            && url.as_str().trim_end_matches('/') == value
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && !url.path().contains("//")
            && url
                .path()
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'/' | b'-' | b'_')),
        "GATEWAY_PUBLIC_BASE must be an HTTPS domain with an optional literal path"
    );
    Ok(value["https://".len()..].to_owned())
}

fn admin_token(dir: &Path) -> anyhow::Result<String> {
    let file = dir.join("admin.token");
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    match options.open(&file) {
        Ok(mut f) => {
            let token = keys::secret("admin");
            writeln!(f, "{token}")?;
            f.sync_all()?;
            Ok(token)
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let metadata = fs::symlink_metadata(&file)?;
                anyhow::ensure!(
                    metadata.is_file() && metadata.permissions().mode() & 0o077 == 0,
                    "admin.token must be private (0600)"
                );
            }
            let token = fs::read_to_string(file)?.trim().to_owned();
            anyhow::ensure!(
                token.len() >= 40 && token.is_ascii() && !token.contains(char::is_whitespace),
                "admin.token is invalid"
            );
            Ok(token)
        }
        Err(e) => Err(e.into()),
    }
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut terminate = signal(SignalKind::terminate()).expect("SIGTERM");
        tokio::select! { _=terminate.recv()=>{}, _=tokio::signal::ctrl_c()=>{} }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}

pub async fn run() -> anyhow::Result<()> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let dir = std::env::var_os("GATEWAY_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("gateway-data"));
    let mut create = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        create.mode(0o700);
    }
    create.recursive(true).create(&dir)?;
    let dir = dir.canonicalize()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        anyhow::ensure!(
            fs::metadata(&dir)?.permissions().mode() & 0o077 == 0,
            "GATEWAY_DATA_DIR must be private (0700)"
        );
    }
    DATA.set(dir.clone())
        .map_err(|_| anyhow!("Server already started"))?;
    if let Some(arg) = std::env::args_os().nth(1) {
        anyhow::ensure!(
            arg == "--import-desktop" && std::env::args_os().len() == 2,
            "Usage: gateway-server [--import-desktop]"
        );
        return desktop::import().await;
    }
    let admin = admin_token(&dir)?;
    crate::proxy::http_client::init(None).map_err(|e| anyhow!(e))?;
    let mut ports = [10888, 10889, 10890];
    for (port, name) in ports.iter_mut().zip([
        "GATEWAY_API_PORT",
        "GATEWAY_ADMIN_PORT",
        "GATEWAY_EDGE_PORT",
    ]) {
        if let Ok(raw) = std::env::var(name) {
            *port = raw.parse::<u16>().with_context(|| name)?;
            anyhow::ensure!(*port > 0, "Invalid {name}");
        }
    }
    // No external binds, even when the public policy is on. A local HTTPS
    // reverse proxy can reach only the separate, policy-gated API listener.
    let bind = |port| TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port));
    let api = bind(ports[0]).await.context("private API")?;
    let admin_socket = bind(ports[1]).await.context("admin")?;
    let edge = bind(ports[2]).await.context("HTTPS proxy backend")?;
    let svc = Gateway::new(Arc::new(Database::init()?), &admin, ports).await?;
    let router = svc.proxy.service_router().await;
    let private = ingress::router(router.clone(), svc.clone(), false);
    let public = ingress::router(router, svc.clone(), true);
    let public = if let Some(index) = svc.public_target.find('/') {
        axum::Router::new().nest(&svc.public_target[index..], public)
    } else {
        public
    };
    let db = svc.app.db.clone();
    let management = admin::router(svc);
    // Match the existing 30-day desktop usage retention during long uptimes.
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(86400)).await;
            let db = db.clone();
            let _ = tokio::task::spawn_blocking(move || {
                if db.rollup_and_prune(30).is_err() {
                    eprintln!("Usage rollup failed");
                }
                if let Ok(conn) = db.conn.lock() {
                    let _ = keys::prune(&conn);
                }
            })
            .await;
        }
    });
    eprintln!("Gateway ready on loopback. API {}, admin {}, proxy backend {}. Admin token file: admin.token", ports[0],ports[1],ports[2]);
    let (tx, rx) = tokio::sync::watch::channel(false);
    let wait = |mut rx: tokio::sync::watch::Receiver<bool>| async move {
        let _ = rx.changed().await;
    };
    let servers = async {
        tokio::try_join!(
            async {
                axum::serve(api, private)
                    .with_graceful_shutdown(wait(rx.clone()))
                    .await
            },
            async {
                axum::serve(admin_socket, management)
                    .with_graceful_shutdown(wait(rx.clone()))
                    .await
            },
            async {
                axum::serve(edge, public)
                    .with_graceful_shutdown(wait(rx.clone()))
                    .await
            },
        )
    };
    tokio::pin!(servers);
    tokio::select! {
        result=&mut servers=>{result?;},
        _=shutdown_signal()=>{
            let _=tx.send(true);
            if let Ok(result)=tokio::time::timeout(std::time::Duration::from_secs(20),servers).await{result?;}
        }
    }
    Ok(())
}
