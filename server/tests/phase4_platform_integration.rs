use std::path::PathBuf;
use std::time::Duration;

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use home_breaker_panel::config::{Config, CookieSecureMode};
use home_breaker_panel::{build_router, db, AppState};

fn temp_data_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("home-ops-p4-{label}-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn test_config(data_dir: PathBuf) -> Config {
    Config {
        host: "127.0.0.1".to_string(),
        port: 8080,
        data_dir,
        static_dir: PathBuf::from("./static-test-unused"),
        cookie_secure: CookieSecureMode::Auto,
        trust_proxy: false,
        app_username: None,
        app_password: None,
    }
}

async fn body_bytes(resp: axum::response::Response) -> Vec<u8> {
    resp.into_body().collect().await.unwrap().to_bytes().to_vec()
}

async fn body_json(resp: axum::response::Response) -> Value {
    let status = resp.status();
    let bytes = body_bytes(resp).await;
    serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        panic!(
            "expected JSON (status {status}): {e}; body={:?}",
            String::from_utf8_lossy(&bytes)
        )
    })
}

fn extract_cookie(resp: &axum::response::Response) -> String {
    resp.headers()
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string()
}

async fn send_json(
    app: &axum::Router,
    method: Method,
    uri: &str,
    cookie: Option<&str>,
    payload: Option<Value>,
) -> (StatusCode, Value, axum::http::HeaderMap) {
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header("x-requested-with", "fetch");
    if let Some(c) = cookie {
        builder = builder.header(header::COOKIE, c);
    }
    let body = if let Some(val) = payload {
        builder = builder.header(header::CONTENT_TYPE, "application/json");
        Body::from(val.to_string())
    } else {
        Body::empty()
    };
    let resp = app.clone().oneshot(builder.body(body).unwrap()).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let json = body_json(resp).await;
    (status, json, headers)
}

fn multipart_file_body(
    boundary: &str,
    filename: &str,
    content_type: &str,
    data: &[u8],
) -> Vec<u8> {
    let mut body = Vec::new();
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: {content_type}\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(data);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

#[tokio::test]
async fn phase4_rbac_users_share_links_and_consumables() {
    let dir = temp_data_dir("rbac-share-cons");
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::with_rate_limit(
        pool.clone(),
        test_config(dir.clone()),
        100,
        Duration::from_secs(60),
    ));

    // Verify all 5 new tables exist
    for table in [
        "household_users",
        "household_sessions",
        "share_links",
        "notification_channels",
        "consumables",
    ] {
        let row = sqlx::query("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
            .bind(table)
            .fetch_optional(&pool)
            .await
            .unwrap();
        assert!(row.is_some(), "missing table {table}");
    }

    // 1. Setup owner (admin)
    let (status, _, headers) = send_json(
        &app,
        Method::POST,
        "/api/auth/setup",
        None,
        Some(json!({ "username": "owner", "password": "owner-password-123" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let owner_cookie = headers
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    let (status, st, _) = send_json(&app, Method::GET, "/api/auth/status", Some(&owner_cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(st["role"], "admin");
    assert_eq!(st["is_owner"], true);

    // 2. Duplicate owner username rejected (case-insensitive)
    let (status, _, _) = send_json(
        &app,
        Method::POST,
        "/api/users",
        Some(&owner_cookie),
        Some(json!({ "username": "OWNER", "password": "password-1234", "role": "member" })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // Create member and viewer
    let (status, member, _) = send_json(
        &app,
        Method::POST,
        "/api/users",
        Some(&owner_cookie),
        Some(json!({ "username": "spouse", "password": "member-password-123", "role": "member" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let member_id = member["id"].as_str().unwrap().to_string();

    let (status, viewer, _) = send_json(
        &app,
        Method::POST,
        "/api/users",
        Some(&owner_cookie),
        Some(json!({ "username": "guest", "password": "viewer-password-123", "role": "viewer" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let viewer_id = viewer["id"].as_str().unwrap().to_string();

    // Login as member and viewer
    let member_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(
                    json!({ "username": "SPOUSE", "password": "member-password-123" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(member_resp.status(), StatusCode::OK);
    let member_cookie = extract_cookie(&member_resp);

    let viewer_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(
                    json!({ "username": "guest", "password": "viewer-password-123" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(viewer_resp.status(), StatusCode::OK);
    let viewer_cookie = extract_cookie(&viewer_resp);

    // Viewer can GET operational routes, cannot POST operational routes, cannot access admin routes
    let (status, _, _) =
        send_json(&app, Method::GET, "/api/consumables", Some(&viewer_cookie), None).await;
    assert_eq!(status, StatusCode::OK);

    let (status, _, _) = send_json(
        &app,
        Method::POST,
        "/api/consumables",
        Some(&viewer_cookie),
        Some(json!({ "name": "Blocked Filter", "category": "hvac_filter" })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    let (status, _, _) =
        send_json(&app, Method::GET, "/api/users", Some(&viewer_cookie), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Member can create consumable, cannot access admin routes
    let (status, filter, _) = send_json(
        &app,
        Method::POST,
        "/api/consumables",
        Some(&member_cookie),
        Some(json!({
            "name": "Furnace Filter",
            "category": "hvac_filter",
            "part_spec": "16x25x4 MERV 11",
            "quantity_on_hand": 1,
            "reorder_threshold": 2,
            "unit_cost_cents": 2500,
            "purchase_url": "https://example.com/filter"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(filter["is_low_stock"], true);
    let filter_id = filter["id"].as_str().unwrap().to_string();

    let (status, _, _) =
        send_json(&app, Method::GET, "/api/users", Some(&member_cookie), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    let (status, _, _) =
        send_json(&app, Method::GET, "/api/backup/export", Some(&member_cookie), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Adjust stock: -2 rejected (below 0), +2 succeeds and clears low stock
    let (status, _, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/consumables/{filter_id}/adjust"),
        Some(&member_cookie),
        Some(json!({ "delta": -2 })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (status, adjusted, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/consumables/{filter_id}/adjust"),
        Some(&member_cookie),
        Some(json!({ "delta": 2 })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(adjusted["quantity_on_hand"], 3);
    assert_eq!(adjusted["is_low_stock"], false);

    // Set back to low stock for Overview & Search checks
    let (status, _, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/consumables/{filter_id}/adjust"),
        Some(&member_cookie),
        Some(json!({ "delta": -2 })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // Member can change own password (rotates session)
    let pw_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/auth/password")
                .header(header::COOKIE, &member_cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(
                    json!({
                        "current_password": "member-password-123",
                        "new_password": "member-password-456"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pw_resp.status(), StatusCode::OK);

    // Old member cookie is now invalidated
    let (status, _, _) =
        send_json(&app, Method::GET, "/api/consumables", Some(&member_cookie), None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Disabling viewer revokes viewer session immediately
    let (status, _, _) = send_json(
        &app,
        Method::PUT,
        &format!("/api/users/{viewer_id}"),
        Some(&owner_cookie),
        Some(json!({ "is_active": false })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _, _) =
        send_json(&app, Method::GET, "/api/consumables", Some(&viewer_cookie), None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Delete member
    let (status, _, _) = send_json(
        &app,
        Method::DELETE,
        &format!("/api/users/{member_id}"),
        Some(&owner_cookie),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // 3. Overview & Search include consumables
    let (status, ov, _) =
        send_json(&app, Method::GET, "/api/overview", Some(&owner_cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ov["consumables"]["total_count"], 1);
    assert_eq!(ov["consumables"]["low_stock_count"], 1);

    let (status, sr, _) =
        send_json(&app, Method::GET, "/api/search?q=MERV", Some(&owner_cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(sr["consumables"].as_array().unwrap().len(), 1);

    // 4. Share links: emergency vs contractor, no photo_path leakage, revoke -> 404
    let (status, panel, _) = send_json(
        &app,
        Method::POST,
        "/api/panels",
        Some(&owner_cookie),
        Some(json!({
            "name": "Main Service",
            "location": "Garage",
            "panel_role": "main_service",
            "bus_type": "main_breaker",
            "breaker_style": "toggle",
            "column_layout": "odd_even",
            "phase_layout": "alternating_rows",
            "total_slots": 20,
            "main_amperage": 200
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let panel_id = panel["id"].as_str().unwrap().to_string();

    let (status, _, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/panels/{panel_id}/breakers"),
        Some(&owner_cookie),
        Some(json!({
            "label": "Kitchen Outlets",
            "amperage": 20,
            "poles": 1,
            "slots": [{ "slot_number": 1, "half_slot": "A" }]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, em_link, _) = send_json(
        &app,
        Method::POST,
        "/api/share-links",
        Some(&owner_cookie),
        Some(json!({ "label": "Sitter Sheet", "scope": "emergency", "expires_in_days": 7 })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let em_token = em_link["token"].as_str().unwrap().to_string();
    let em_id = em_link["link"]["id"].as_str().unwrap().to_string();

    let (status, ct_link, _) = send_json(
        &app,
        Method::POST,
        "/api/share-links",
        Some(&owner_cookie),
        Some(json!({ "label": "Electrician", "scope": "contractor" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let ct_token = ct_link["token"].as_str().unwrap().to_string();

    // Unauthenticated public read
    let (status, em_data, _) = send_json(
        &app,
        Method::GET,
        &format!("/api/public/share/{em_token}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(em_data["panels"].as_array().unwrap().len(), 0);
    assert_eq!(em_data["main_panels"].as_array().unwrap().len(), 1);
    assert!(em_data["main_panels"][0].get("photo_path").is_none());

    let (status, ct_data, _) = send_json(
        &app,
        Method::GET,
        &format!("/api/public/share/{ct_token}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ct_data["panels"].as_array().unwrap().len(), 1);
    assert_eq!(ct_data["panels"][0]["breakers"][0]["label"], "Kitchen Outlets");

    // Revoke emergency link -> 404
    let (status, _, _) = send_json(
        &app,
        Method::DELETE,
        &format!("/api/share-links/{em_id}"),
        Some(&owner_cookie),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _, _) = send_json(
        &app,
        Method::GET,
        &format!("/api/public/share/{em_token}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // 5. Spend analytics aggregates maintenance, projects, assets, and consumables stock value
    let (status, task, _) = send_json(
        &app,
        Method::POST,
        "/api/maintenance/tasks",
        Some(&owner_cookie),
        Some(json!({
            "title": "Tune HVAC",
            "category": "hvac",
            "schedule_type": "interval",
            "interval_value": 1,
            "interval_unit": "years"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let task_id = task["id"].as_str().unwrap().to_string();

    let (status, _, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/maintenance/tasks/{task_id}/complete"),
        Some(&owner_cookie),
        Some(json!({ "completed_at": "2026-03-15T12:00:00+00:00", "actual_cost_cents": 15000 })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, proj, _) = send_json(
        &app,
        Method::POST,
        "/api/projects",
        Some(&owner_cookie),
        Some(json!({ "title": "Deck Stain", "category": "exterior", "status": "completed" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let proj_id = proj["id"].as_str().unwrap().to_string();

    let (status, _, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/projects/{proj_id}/expenses"),
        Some(&owner_cookie),
        Some(json!({
            "title": "Stain cans",
            "amount_cents": 8000,
            "status": "purchased",
            "incurred_date": "2026-03-20"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, _, _) = send_json(
        &app,
        Method::POST,
        "/api/assets",
        Some(&owner_cookie),
        Some(json!({
            "name": "Dehumidifier",
            "category": "hvac",
            "status": "active",
            "purchase_date": "2026-05-01",
            "purchase_price_cents": 25000
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, spend, _) = send_json(
        &app,
        Method::GET,
        "/api/analytics/spend?year=2026",
        Some(&owner_cookie),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(spend["maintenance_cents"], 15000);
    assert_eq!(spend["project_cents"], 8000);
    assert_eq!(spend["asset_cents"], 25000);
    assert_eq!(spend["total_cents"], 48000);
    assert_eq!(spend["consumables_inventory_value_cents"], 2500);
    assert_eq!(spend["monthly"][2]["total_cents"], 23000); // March
    assert_eq!(spend["monthly"][4]["total_cents"], 25000); // May

    // 6. Backup ZIP round-trip preserves consumables
    let export_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/backup/export?format=zip")
                .header(header::COOKIE, &owner_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(export_resp.status(), StatusCode::OK);
    let zip_bytes = body_bytes(export_resp).await;

    let restore_dir = temp_data_dir("restore");
    let pool2 = db::init_memory_pool().await.unwrap();
    let app2 = build_router(AppState::with_rate_limit(
        pool2,
        test_config(restore_dir.clone()),
        100,
        Duration::from_secs(60),
    ));
    let (_, _, h2) = send_json(
        &app2,
        Method::POST,
        "/api/auth/setup",
        None,
        Some(json!({ "username": "owner", "password": "owner-password-123" })),
    )
    .await;
    let c2 = h2
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    let b = "P4B";
    let import_body = multipart_file_body(b, "backup.zip", "application/zip", &zip_bytes);
    let import_resp = app2
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/backup/import")
                .header(header::COOKIE, &c2)
                .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={b}"))
                .header("x-requested-with", "fetch")
                .body(Body::from(import_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(import_resp.status(), StatusCode::OK);
    let imp_json = body_json(import_resp).await;
    assert_eq!(imp_json["counts"]["consumables"], 1);

    // 7. Outbound notifications: SSRF validation, LAN allowlist, and sanitized errors
    for bad_url in [
        "file:///etc/passwd",
        "http://127.0.0.1:8080/api/auth/logout",
        "http://localhost:8080/hook",
        "http://sub.localhost/hook",
        "http://[::1]:9999/hook",
        "http://[::ffff:127.0.0.1]/hook",
        "http://0.0.0.0:9999/hook",
        "http://0.1.2.3/hook",
        "http://100.100.100.200/latest/meta-data/",
        "http://169.254.169.254/latest/meta-data/",
        "https://user:pass@example.com/hook",
        "http://metadata.google.internal/computeMetadata/v1/",
        "http://[fd00:ec2::254]/latest/meta-data/",
    ] {
        let (status, _, _) = send_json(
            &app,
            Method::POST,
            "/api/notifications/channels",
            Some(&owner_cookie),
            Some(json!({
                "name": "Bad",
                "channel_type": "webhook",
                "endpoint_url": bad_url
            })),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "expected reject for {bad_url}");
    }

    // RFC1918 LAN and public URLs remain allowed
    let (status, lan_ch, _) = send_json(
        &app,
        Method::POST,
        "/api/notifications/channels",
        Some(&owner_cookie),
        Some(json!({
            "name": "LAN ntfy",
            "channel_type": "ntfy",
            "endpoint_url": "http://192.168.1.50:8080/home-ops"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(lan_ch["endpoint_url"], "http://192.168.1.50:8080/home-ops");

    let (status, ch, _) = send_json(
        &app,
        Method::POST,
        "/api/notifications/channels",
        Some(&owner_cookie),
        Some(json!({
            "name": "External Webhook",
            "channel_type": "webhook",
            "endpoint_url": "https://example.com/hook?token=secret123",
            "auth_token": "super-secret-token"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(ch["has_auth_token"], true);
    assert!(ch.get("auth_token").is_none());
    let ch_id = ch["id"].as_str().unwrap().to_string();

    // Simulate a pre-existing DB row pointing at loopback with a secret query token:
    // test_channel must block the request and never leak the URL or token.
    sqlx::query("UPDATE notification_channels SET endpoint_url = ? WHERE id = ?")
        .bind("http://127.0.0.1:9999/hook?token=secret123")
        .bind(&ch_id)
        .execute(&pool)
        .await
        .unwrap();

    let (status, err_body, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/notifications/channels/{ch_id}/test"),
        Some(&owner_cookie),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let err_msg = err_body["error"].as_str().unwrap_or("");
    assert!(!err_msg.contains("secret123"), "test error leaked token: {err_msg}");
    assert!(!err_msg.contains("127.0.0.1"), "test error leaked host: {err_msg}");

    let (status, channels, _) =
        send_json(&app, Method::GET, "/api/notifications/channels", Some(&owner_cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    let persisted = channels
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == ch_id)
        .unwrap();
    assert_eq!(persisted["last_status"], "error");
    let last_err = persisted["last_error"].as_str().unwrap_or("");
    assert!(!last_err.contains("secret123"), "last_error leaked token: {last_err}");
    assert!(!last_err.contains("127.0.0.1"), "last_error leaked host: {last_err}");

    // run-digest must also block the pre-existing loopback row and keep last_error sanitized
    let (status, digest_summary, _) = send_json(
        &app,
        Method::POST,
        "/api/notifications/run-digest",
        Some(&owner_cookie),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(digest_summary["channels_failed"].as_i64().unwrap() >= 1);

    let (status, channels, _) =
        send_json(&app, Method::GET, "/api/notifications/channels", Some(&owner_cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    let persisted = channels
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == ch_id)
        .unwrap();
    let last_err = persisted["last_error"].as_str().unwrap_or("");
    assert!(!last_err.contains("secret123"), "digest last_error leaked token: {last_err}");
    assert!(!last_err.contains("127.0.0.1"), "digest last_error leaked host: {last_err}");

    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&restore_dir);
}

#[tokio::test]
async fn phase4_adversarial_review_regressions() {
    let dir = temp_data_dir("adv-reg");
    let pool = db::init_memory_pool().await.unwrap();
    // Use AppState::new (5/min login limiter) to verify public share uses dedicated higher limiter
    let app = build_router(AppState::new(pool.clone(), test_config(dir.clone())));

    let (status, _, headers) = send_json(
        &app,
        Method::POST,
        "/api/auth/setup",
        None,
        Some(json!({ "username": "owner", "password": "owner-password-123" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let owner_cookie = headers
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    // 1. Asset with price but NULL dates must not break GET /api/analytics/spend
    let (status, _, _) = send_json(
        &app,
        Method::POST,
        "/api/assets",
        Some(&owner_cookie),
        Some(json!({
            "name": "Boiler",
            "category": "hvac",
            "purchase_price_cents": 50000
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, _, _) = send_json(
        &app,
        Method::GET,
        "/api/analytics/spend?year=2026",
        Some(&owner_cookie),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // 2. Trailing-dot metadata hostname & AWS IPv6 IMDS rejected
    for bad_url in [
        "http://metadata.google.internal./computeMetadata/v1/",
        "http://[fd00:ec2::254]/latest/meta-data/",
        "http://[::169.254.169.254]/latest/meta-data/",
    ] {
        let (status, _, _) = send_json(
            &app,
            Method::POST,
            "/api/notifications/channels",
            Some(&owner_cookie),
            Some(json!({
                "name": "Bad SSRF",
                "channel_type": "webhook",
                "endpoint_url": bad_url
            })),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "expected reject for {bad_url}");
    }

    // 3. Pushover requires both token and user_key; ntfy rejects control chars in auth_token
    let (status, _, _) = send_json(
        &app,
        Method::POST,
        "/api/notifications/channels",
        Some(&owner_cookie),
        Some(json!({
            "name": "Pushover Missing User",
            "channel_type": "pushover",
            "endpoint_url": "https://api.pushover.net/1/messages.json",
            "auth_token": "tok123"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (status, _, _) = send_json(
        &app,
        Method::POST,
        "/api/notifications/channels",
        Some(&owner_cookie),
        Some(json!({
            "name": "Ntfy Bad Token",
            "channel_type": "ntfy",
            "endpoint_url": "https://ntfy.sh/home-test",
            "auth_token": "bad\ntoken"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // 4. Case-insensitive owner login succeeds
    let (status, _, _) = send_json(
        &app,
        Method::POST,
        "/api/auth/login",
        None,
        Some(json!({ "username": "OWNER", "password": "owner-password-123" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // 5. Full-size breakers format as "1", "2", "10" in numeric order, and 6 share GETs succeed under 5/min login limiter
    let (status, panel, _) = send_json(
        &app,
        Method::POST,
        "/api/panels",
        Some(&owner_cookie),
        Some(json!({
            "name": "Main Panel",
            "location": "Basement",
            "panel_role": "main_service",
            "bus_type": "main_breaker",
            "breaker_style": "toggle",
            "column_layout": "odd_even",
            "phase_layout": "alternating_rows",
            "total_slots": 20,
            "main_amperage": 200
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let panel_id = panel["id"].as_str().unwrap().to_string();

    for (slot, label) in [(10, "Dryer"), (2, "Living Room"), (1, "Kitchen")] {
        let (status, _, _) = send_json(
            &app,
            Method::POST,
            &format!("/api/panels/{panel_id}/breakers"),
            Some(&owner_cookie),
            Some(json!({
                "label": label,
                "amperage": 20,
                "poles": 1,
                "slots": [
                    { "slot_number": slot, "half_slot": "A" },
                    { "slot_number": slot, "half_slot": "B" }
                ]
            })),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
    }

    let (status, ct, _) = send_json(
        &app,
        Method::POST,
        "/api/share-links",
        Some(&owner_cookie),
        Some(json!({ "label": "Contractor", "scope": "contractor" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let token = ct["token"].as_str().unwrap().to_string();

    let mut last_data = Value::Null;
    for _ in 0..6 {
        let (status, data, _) = send_json(
            &app,
            Method::GET,
            &format!("/api/public/share/{token}"),
            None,
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        last_data = data;
    }
    let slots: Vec<&str> = last_data["panels"][0]["breakers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["slots_summary"].as_str().unwrap())
        .collect();
    assert_eq!(slots, vec!["1", "2", "10"]);

    // 6. adjust_consumable handles i64::MIN without overflow panic
    let (status, item, _) = send_json(
        &app,
        Method::POST,
        "/api/consumables",
        Some(&owner_cookie),
        Some(json!({ "name": "AA Batteries", "category": "battery", "quantity_on_hand": 4 })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let item_id = item["id"].as_str().unwrap().to_string();

    let (status, _, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/consumables/{item_id}/adjust"),
        Some(&owner_cookie),
        Some(json!({ "delta": i64::MIN })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn phase4_full_pr_review_regressions() {
    let dir = temp_data_dir("full-rev");
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::new(pool.clone(), test_config(dir.clone())));

    let (status, _, headers) = send_json(
        &app,
        Method::POST,
        "/api/auth/setup",
        None,
        Some(json!({ "username": "owner", "password": "owner-password-123" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let cookie = headers
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    // 1. Moving a fixture between rooms syncs linked assets & maintenance_tasks, and backup round-trips
    let (status, floor, _) =
        send_json(&app, Method::POST, "/api/floors", Some(&cookie), Some(json!({ "name": "Main" }))).await;
    assert_eq!(status, StatusCode::CREATED);
    let floor_id = floor["id"].as_str().unwrap().to_string();

    let (status, r1, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/floors/{floor_id}/rooms"),
        Some(&cookie),
        Some(json!({ "name": "R1", "x": 0, "y": 0, "width": 100, "height": 100 })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let r1_id = r1["id"].as_str().unwrap().to_string();

    let (status, r2, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/floors/{floor_id}/rooms"),
        Some(&cookie),
        Some(json!({ "name": "R2", "x": 200, "y": 0, "width": 100, "height": 100 })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let r2_id = r2["id"].as_str().unwrap().to_string();

    let (status, fx, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(&cookie),
        Some(json!({
            "room_id": r1_id,
            "name": "Wall Outlet",
            "fixture_type": "outlet",
            "x": 50,
            "y": 50
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let fx_id = fx["id"].as_str().unwrap().to_string();

    let (status, asset, _) = send_json(
        &app,
        Method::POST,
        "/api/assets",
        Some(&cookie),
        Some(json!({ "name": "Fridge", "category": "appliance", "fixture_id": fx_id })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let asset_id = asset["id"].as_str().unwrap().to_string();

    let (status, mtask, _) = send_json(
        &app,
        Method::POST,
        "/api/maintenance/tasks",
        Some(&cookie),
        Some(json!({
            "title": "Vacuum coils",
            "category": "appliance",
            "schedule_type": "interval",
            "interval_value": 6,
            "interval_unit": "months",
            "floor_id": floor_id,
            "room_id": r1_id,
            "fixture_id": fx_id
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let mtask_id = mtask["id"].as_str().unwrap().to_string();

    // Move fixture from R1 to R2
    let (status, _, _) = send_json(
        &app,
        Method::PUT,
        &format!("/api/fixtures/{fx_id}"),
        Some(&cookie),
        Some(json!({
            "room_id": r2_id,
            "name": "Wall Outlet",
            "fixture_type": "outlet",
            "x": 250,
            "y": 50,
            "auto_resolve_room": true
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, asset_after, _) =
        send_json(&app, Method::GET, &format!("/api/assets/{asset_id}"), Some(&cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(asset_after["room_id"], r2_id);

    let (status, mtask_after, _) = send_json(
        &app,
        Method::GET,
        &format!("/api/maintenance/tasks/{mtask_id}"),
        Some(&cookie),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(mtask_after["task"]["room_id"], r2_id);

    // Export and re-import backup succeeds cleanly
    let exp_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/backup/export?format=zip")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(exp_resp.status(), StatusCode::OK);
    let zip_bytes = body_bytes(exp_resp).await;

    let b = "FULLREV";
    let imp_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/backup/import")
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={b}"))
                .header("x-requested-with", "fetch")
                .body(Body::from(multipart_file_body(
                    b,
                    "backup.zip",
                    "application/zip",
                    &zip_bytes,
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(imp_resp.status(), StatusCode::OK);

    // 2. Updating notification endpoint_url without re-supplying auth_token drops old secret and resets last_status/last_error
    let (status, ch, _) = send_json(
        &app,
        Method::POST,
        "/api/notifications/channels",
        Some(&cookie),
        Some(json!({
            "name": "Hook",
            "channel_type": "webhook",
            "endpoint_url": "https://original.example/hook",
            "auth_token": "top-secret-value"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let ch_id = ch["id"].as_str().unwrap().to_string();

    sqlx::query(
        "UPDATE notification_channels SET last_status = 'error', last_error = 'old error' WHERE id = ?",
    )
    .bind(&ch_id)
    .execute(&pool)
    .await
    .unwrap();

    let (status, updated_ch, _) = send_json(
        &app,
        Method::PUT,
        &format!("/api/notifications/channels/{ch_id}"),
        Some(&cookie),
        Some(json!({
            "name": "Hook",
            "channel_type": "webhook",
            "endpoint_url": "https://other.example/hook",
            "auth_token": ""
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated_ch["has_auth_token"], false);
    assert_eq!(updated_ch["last_status"], "");
    assert_eq!(updated_ch["last_error"], "");

    let stored_token: String =
        sqlx::query_scalar("SELECT auth_token FROM notification_channels WHERE id = ?")
            .bind(&ch_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(stored_token.is_empty());

    // Updating auth_token alone also clears stale error state and backoff
    sqlx::query(
        "UPDATE notification_channels SET last_status = 'error', last_error = 'HTTP 401' WHERE id = ?",
    )
    .bind(&ch_id)
    .execute(&pool)
    .await
    .unwrap();

    let (status, rotated_ch, _) = send_json(
        &app,
        Method::PUT,
        &format!("/api/notifications/channels/{ch_id}"),
        Some(&cookie),
        Some(json!({
            "name": "Hook",
            "channel_type": "webhook",
            "endpoint_url": "https://other.example/hook",
            "auth_token": "rotated-secret"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(rotated_ch["has_auth_token"], true);
    assert_eq!(rotated_ch["last_status"], "");
    assert_eq!(rotated_ch["last_error"], "");

    // 3. Importing backup with next_due_date: "" normalizes to NULL (not overdue)
    let empty_date_backup = json!({
        "schema_version": 1,
        "exported_at": "2026-12-23T00:00:00+00:00",
        "panels": [],
        "breakers": [],
        "breaker_slots": [],
        "panel_accessories": [],
        "floors": [],
        "rooms": [],
        "fixtures": [],
        "outlet_accessories": [],
        "panel_upgrades": [],
        "upgrade_circuit_mappings": [],
        "upgrade_fixture_overrides": [],
        "maintenance_tasks": [{
            "id": "mt-empty-due",
            "title": "Undated Task",
            "description": "",
            "category": "general",
            "priority": "normal",
            "status": "active",
            "schedule_type": "one_time",
            "interval_value": null,
            "interval_unit": null,
            "anchor_mode": "completion",
            "next_due_date": "",
            "last_completed_at": "",
            "estimated_minutes": null,
            "estimated_cost_cents": null,
            "consumables_notes": "",
            "floor_id": null,
            "room_id": null,
            "fixture_id": null,
            "panel_id": null,
            "asset_id": null,
            "created_at": "2026-01-01T00:00:00+00:00",
            "updated_at": "2026-01-01T00:00:00+00:00"
        }]
    });
    let ed_bytes = serde_json::to_vec(&empty_date_backup).unwrap();
    let imp_ed = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/backup/import")
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={b}"))
                .header("x-requested-with", "fetch")
                .body(Body::from(multipart_file_body(
                    b,
                    "empty-date.json",
                    "application/json",
                    &ed_bytes,
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(imp_ed.status(), StatusCode::OK);

    let (status, ov, _) =
        send_json(&app, Method::GET, "/api/overview?today=2026-12-23", Some(&cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ov["maintenance"]["overdue_count"], 0);

    // 4. Project expense without incurred_date stays in created_at year even if updated_at changes
    let (status, proj, _) = send_json(
        &app,
        Method::POST,
        "/api/projects",
        Some(&cookie),
        Some(json!({ "title": "Fence", "category": "exterior", "status": "completed" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let proj_id = proj["id"].as_str().unwrap().to_string();

    sqlx::query(
        "INSERT INTO project_expenses (id, project_id, title, expense_type, amount_cents, vendor, incurred_date, status, notes, created_at, updated_at)
         VALUES ('exp-2025', ?, 'Lumber', 'materials', 12000, '', NULL, 'purchased', '', '2025-06-01T00:00:00+00:00', '2026-12-20T00:00:00+00:00')",
    )
    .bind(&proj_id)
    .execute(&pool)
    .await
    .unwrap();

    let (status, s2025, _) =
        send_json(&app, Method::GET, "/api/analytics/spend?year=2025", Some(&cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(s2025["project_cents"], 12000);

    let (status, s2026, _) =
        send_json(&app, Method::GET, "/api/analytics/spend?year=2026", Some(&cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(s2026["project_cents"], 0);

    let _ = std::fs::remove_dir_all(&dir);
}
