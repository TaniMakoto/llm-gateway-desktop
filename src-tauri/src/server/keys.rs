//! Personal device credentials. Only the issuing response contains the raw key.
use super::{ApiError, ApiResult};
use crate::Database;
use axum::http::StatusCode;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub(super) fn secret(prefix: &str) -> String {
    format!(
        "{prefix}_{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    )
}

pub(super) fn digest(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

pub(super) fn init(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "
    CREATE TABLE IF NOT EXISTS server_keys (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, digest BLOB NOT NULL UNIQUE,
        public INTEGER NOT NULL, rpm INTEGER NOT NULL, daily INTEGER NOT NULL,
        minute INTEGER, hits INTEGER DEFAULT 0, day INTEGER, calls INTEGER DEFAULT 0,
        created INTEGER NOT NULL, last_used INTEGER, revoked INTEGER
    );
    CREATE TABLE IF NOT EXISTS server_policy (
        id INTEGER PRIMARY KEY CHECK(id=1), public_host TEXT NOT NULL DEFAULT ''
    );
    INSERT OR IGNORE INTO server_policy (id) VALUES(1);
    CREATE TABLE IF NOT EXISTS server_calls (
        request_id TEXT PRIMARY KEY, key_id TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS server_by_client ON server_calls(key_id, created);
    CREATE INDEX IF NOT EXISTS server_by_time ON server_calls(created);
    CREATE TRIGGER IF NOT EXISTS server_last_public_key AFTER UPDATE OF revoked ON server_keys
        WHEN NEW.revoked IS NOT NULL AND NEW.public = 1
        AND NOT EXISTS (SELECT 1 FROM server_keys WHERE public=1 AND revoked IS NULL)
        BEGIN UPDATE server_policy SET public_host='' WHERE id=1; END;",
    )?;
    prune(conn)
}

pub(super) fn prune(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM server_calls WHERE created < unixepoch()-31*86400",
        [],
    )?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct NewKey {
    name: String,
    public: bool,
    rpm: u32,
    daily: u32,
}

pub(super) fn issue(conn: &Connection, input: NewKey) -> ApiResult<Value> {
    let name = input.name.trim();
    if name.is_empty()
        || name.chars().count() > 48
        || !(1..=600).contains(&input.rpm)
        || !(1..=100000).contains(&input.daily)
    {
        return Err(ApiError::bad(
            "请填写应用名称、每分钟上限（1–600）和每日请求上限（1–100000）",
        ));
    }
    let token = secret("gw");
    let id = Uuid::new_v4().simple().to_string();
    conn.execute("INSERT INTO server_keys (id,name,digest,public,rpm,daily,created) VALUES (?1,?2,?3,?4,?5,?6,unixepoch())",
        params![id,name,digest(&token),input.public,input.rpm,input.daily])?;
    Ok(json!({"id":id,"key":token}))
}

pub(super) fn revoke(conn: &Connection, id: &str) -> ApiResult<()> {
    if conn.execute(
        "UPDATE server_keys SET revoked=unixepoch() WHERE id=?1 AND revoked IS NULL",
        [id],
    )? == 0
    {
        return Err(ApiError::bad("密钥已撤销或不存在"));
    }
    Ok(())
}

pub(super) fn public_host(conn: &Connection) -> rusqlite::Result<String> {
    conn.query_row(
        "SELECT public_host FROM server_policy WHERE id=1",
        [],
        |r| r.get(0),
    )
}

pub(super) fn set_public(conn: &Connection, host: &str) -> ApiResult<()> {
    if !host.is_empty()
        && !conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM server_keys WHERE public=1 AND revoked IS NULL)",
            [],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Err(ApiError::bad("请先创建一把允许公网访问的应用密钥"));
    }
    conn.execute("UPDATE server_policy SET public_host=?1 WHERE id=1", [host])?;
    Ok(())
}

// The caller holds the connection lock across quota checks and the update.
// One ingress call consumes one slot even if the proxy tries several upstreams.
pub(super) fn admit(
    conn: &Connection,
    token: &str,
    public: bool,
    inference: bool,
    now: i64,
) -> ApiResult<String> {
    let record = conn
        .query_row(
            "SELECT id,public FROM server_keys WHERE digest=?1 AND revoked IS NULL",
            [digest(token)],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
        )
        .optional()?;
    let Some((id, can_publish)) = record else {
        return Err(ApiError::unauthorized());
    };
    if public && !can_publish {
        return Err(ApiError(StatusCode::FORBIDDEN, "此密钥仅限私网使用".into()));
    }
    let count = conn.execute(
        "UPDATE server_keys SET
          hits=CASE WHEN minute=?1 THEN hits+1 ELSE 1 END, minute=?1,
          calls=CASE WHEN day=?2 THEN calls+?3 ELSE ?3 END, day=?2, last_used=?4
          WHERE id=?5 AND (minute IS NOT ?1 OR hits<rpm)
          AND (?3=0 OR day IS NOT ?2 OR calls<daily)",
        params![now / 60, now / 86400, inference, now, id],
    )?;
    if count == 0 {
        return Err(ApiError::limited());
    }
    Ok(id)
}

pub(super) fn summary(conn: &Connection) -> ApiResult<(Vec<Value>, Vec<Value>)> {
    let mut q = conn.prepare(
        "SELECT k.id,k.name,k.public,k.rpm,k.daily,k.last_used,
        CASE WHEN k.day=unixepoch()/86400 THEN k.calls ELSE 0 END,
        COALESCE(SUM(l.input_tokens+l.output_tokens),0)
        FROM server_keys k LEFT JOIN server_calls c ON c.key_id=k.id AND c.created>=unixepoch()/86400*86400
        LEFT JOIN proxy_request_logs l ON c.request_id=l.request_id
        WHERE k.revoked IS NULL GROUP BY k.id ORDER BY k.created DESC",
    )?;
    let keys = q
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "name": r.get::<_, String>(1)?,
                "public": r.get::<_, bool>(2)?,
                "rpm": r.get::<_, i64>(3)?,
                "daily": r.get::<_, i64>(4)?,
                "lastUsed": r.get::<_, Option<i64>>(5)?,
                "calls": r.get::<_, i64>(6)?,
                "tokens": r.get::<_, i64>(7)?,
            }))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut q = conn.prepare(
        "SELECT k.name,l.request_model,l.model,l.status_code,l.latency_ms,c.created,
        l.input_tokens+l.output_tokens,o.outcome FROM server_calls c
        JOIN server_keys k ON k.id=c.key_id JOIN proxy_request_logs l ON c.request_id=l.request_id
        LEFT JOIN request_observations o ON o.request_id=c.request_id
        ORDER BY c.created DESC,c.rowid DESC LIMIT 30",
    )?;
    let recent = q
        .query_map([], |r| {
            Ok(json!({
                "name": r.get::<_, String>(0)?,
                "model": r.get::<_, Option<String>>(1)?.unwrap_or(r.get(2)?),
                "status": r.get::<_, i64>(3)?,
                "latency": r.get::<_, i64>(4)?,
                "time": r.get::<_, i64>(5)?,
                "tokens": r.get::<_, i64>(6)?,
                "outcome": r.get::<_, Option<String>>(7)?,
            }))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok((keys, recent))
}

tokio::task_local! { pub(crate) static CLIENT: String; }

// A request's ID is generated by the shared engine. Tokens never enter headers
// used for attribution, and no user-provided ID can override that association.
pub(crate) fn attach(db: &Database, request_id: &str) {
    let _ = CLIENT.try_with(|id| {
        if let Ok(conn) = db.conn.lock() {
            if conn
                .execute(
                    "INSERT INTO server_calls VALUES(?1,?2,unixepoch())",
                    params![request_id, id],
                )
                .is_err()
            {
                log::warn!("Could not attach request usage");
            }
        }
    });
}
