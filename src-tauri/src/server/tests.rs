use super::{admin_token, ingress, keys};
use axum::http::{HeaderMap, StatusCode};
use rusqlite::Connection;
use serde_json::json;

fn db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    keys::init(&conn).unwrap();
    conn
}

fn issue(conn: &Connection, public: bool) -> (String, String) {
    let input =
        serde_json::from_value(json!({"name":"phone","public":public,"rpm":2,"daily":1})).unwrap();
    let value = keys::issue(conn, input).unwrap();
    (
        value["id"].as_str().unwrap().to_owned(),
        value["key"].as_str().unwrap().to_owned(),
    )
}

#[test]
fn counter_rollover_and_key_isolation() {
    let conn = db();
    let (_, first) = issue(&conn, false);
    let (_, second) = issue(&conn, false);
    let use_key =
        |key: &str, infer, now| keys::admit(&conn, key, false, infer, now).map_err(|e| e.0);
    use_key(&first, false, 60).unwrap();
    use_key(&first, true, 61).unwrap();
    assert_eq!(
        use_key(&first, false, 119),
        Err(StatusCode::TOO_MANY_REQUESTS)
    );
    use_key(&second, true, 119).unwrap();
    use_key(&first, false, 120).unwrap();
    assert_eq!(
        use_key(&first, true, 86399),
        Err(StatusCode::TOO_MANY_REQUESTS)
    );
    use_key(&first, true, 86400).unwrap();
}

#[test]
fn public_requires_opt_in_and_revocation_survives_reinit() {
    let conn = db();
    let (_, private) = issue(&conn, false);
    assert!(keys::set_public(&conn, "api.example.org").is_err());
    let (id, token) = issue(&conn, true);
    keys::set_public(&conn, "api.example.org").unwrap();
    assert_eq!(
        keys::admit(&conn, &private, true, false, 0).unwrap_err().0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(keys::admit(&conn, &token, true, false, 0).unwrap(), id);
    let stored: Vec<u8> = conn
        .query_row("SELECT digest FROM server_keys WHERE id=?1", [&id], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(stored, keys::digest(&token));
    keys::revoke(&conn, &id).unwrap();
    assert_eq!(keys::public_host(&conn).unwrap(), "");
    keys::init(&conn).unwrap();
    assert_eq!(
        keys::admit(&conn, &token, false, false, 0).unwrap_err().0,
        StatusCode::UNAUTHORIZED
    );
    keys::admit(&conn, &private, false, false, 0).unwrap();
}

#[test]
fn ambiguous_or_misplaced_credentials_are_rejected() {
    let mut h = HeaderMap::new();
    h.insert("x-api-key", "fixture".parse().unwrap());
    assert!(ingress::token(&h, false).is_err());
    assert_eq!(ingress::token(&h, true).unwrap(), "fixture");
    h.insert("authorization", "Bearer fixture".parse().unwrap());
    assert!(ingress::token(&h, true).is_err());
    h.remove("x-api-key");
    h.append("authorization", "Bearer other".parse().unwrap());
    assert!(ingress::token(&h, false).is_err());
}

#[test]
fn damaged_admin_token_fails_closed() {
    let dir = tempfile::tempdir().unwrap();
    let token = admin_token(dir.path()).unwrap();
    assert_eq!(token, admin_token(dir.path()).unwrap());
    std::fs::write(dir.path().join("admin.token"), "too-short").unwrap();
    assert!(admin_token(dir.path()).is_err());
}

#[test]
fn public_mount_accepts_only_literal_https_paths() {
    assert_eq!(
        super::public_target("https://api.example.org/llm/").unwrap(),
        "api.example.org/llm"
    );
    for bad in [
        "http://api.example.org",
        "https://user@api.example.org",
        "https://api.example.org/../admin",
        "https://api.example.org/:id",
        "https://api.example.org/*rest",
        "https://api.example.org?x=1",
        "https://api.example.org/token%20value",
    ] {
        assert!(super::public_target(bad).is_err(), "{bad}");
    }
}
