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

const TINY_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
    0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90,
    0x77, 0x53, 0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8,
    0xCF, 0xC0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00,
    0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
];

const TINY_PDF: &[u8] = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n";

fn temp_data_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("home-ops-p3-{label}-{}", Uuid::new_v4()));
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

async fn setup_authed_cookie(app: &axum::Router) -> String {
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/auth/setup")
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(
                    json!({ "username": "nathan", "password": "test-password-123" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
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

fn multipart_file_body(
    boundary: &str,
    filename: &str,
    content_type: &str,
    data: &[u8],
    extra_fields: &[(&str, &str)],
) -> Vec<u8> {
    let mut body = Vec::new();
    for (name, val) in extra_fields {
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{val}\r\n"
            )
            .as_bytes(),
        );
    }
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

async fn post_json(app: &axum::Router, cookie: &str, uri: &str, payload: Value) -> (StatusCode, Value) {
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(uri)
                .header(header::COOKIE, cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = resp.status();
    let json = body_json(resp).await;
    (status, json)
}

#[tokio::test]
async fn phase3_system_pins_emergency_timeline_search_and_backup() {
    let dir = temp_data_dir("main");
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::with_rate_limit(
        pool.clone(),
        test_config(dir.clone()),
        100,
        Duration::from_secs(60),
    ));
    let cookie = setup_authed_cookie(&app).await;

    // 1. Verify system_pins table exists and CHECK constraint rejects invalid layer/pin_type combo
    let table_row = sqlx::query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name = 'system_pins'",
    )
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert!(table_row.is_some(), "missing table system_pins");

    // 2. Create two floors + rooms
    let (status, floor1) = post_json(&app, &cookie, "/api/floors", json!({ "name": "Basement" })).await;
    assert_eq!(status, StatusCode::CREATED);
    let floor1_id = floor1["id"].as_str().unwrap().to_string();

    let (status, floor2) = post_json(&app, &cookie, "/api/floors", json!({ "name": "First Floor" })).await;
    assert_eq!(status, StatusCode::CREATED);
    let floor2_id = floor2["id"].as_str().unwrap().to_string();

    let (status, room1) = post_json(
        &app,
        &cookie,
        &format!("/api/floors/{floor1_id}/rooms"),
        json!({ "name": "Mechanical Room", "x": 10, "y": 10, "width": 150, "height": 150 }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let room1_id = room1["id"].as_str().unwrap().to_string();

    let (status, room2) = post_json(
        &app,
        &cookie,
        &format!("/api/floors/{floor2_id}/rooms"),
        json!({ "name": "Kitchen", "x": 0, "y": 0, "width": 200, "height": 200 }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let room2_id = room2["id"].as_str().unwrap().to_string();

    // Direct SQL insert violating CHECK constraint on system_layer must fail
    let bad_sql = sqlx::query(
        "INSERT INTO system_pins (id, floor_id, system_layer, pin_type, name, x, y, is_emergency_shutoff, notes, created_at, updated_at)
         VALUES ('bad-1', ?, 'electrical', 'water_shutoff', 'Invalid', 0, 0, 0, '', '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00')",
    )
    .bind(&floor1_id)
    .execute(&pool)
    .await;
    assert!(bad_sql.is_err(), "CHECK constraint should reject electrical system_layer");

    // 3. Create asset linked to floor1 / room1
    let (status, asset) = post_json(
        &app,
        &cookie,
        "/api/assets",
        json!({
            "name": "Carrier Furnace",
            "category": "hvac",
            "status": "active",
            "manufacturer": "Carrier",
            "install_date": "2025-11-12",
            "purchase_price_cents": 450000,
            "room_id": room1_id
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let asset_id = asset["id"].as_str().unwrap().to_string();

    // 4. Reject incompatible layer/pin_type and cross-floor room_id
    let (bad_combo_status, _) = post_json(
        &app,
        &cookie,
        &format!("/api/floors/{floor1_id}/system-pins"),
        json!({
            "system_layer": "plumbing",
            "pin_type": "gas_shutoff",
            "name": "Wrong Combo",
            "x": 50,
            "y": 50
        }),
    )
    .await;
    assert_eq!(bad_combo_status, StatusCode::BAD_REQUEST);

    let (cross_floor_status, _) = post_json(
        &app,
        &cookie,
        &format!("/api/floors/{floor1_id}/system-pins"),
        json!({
            "room_id": room2_id,
            "system_layer": "plumbing",
            "pin_type": "water_shutoff",
            "name": "Wrong Floor Room",
            "x": 50,
            "y": 50
        }),
    )
    .await;
    assert_eq!(cross_floor_status, StatusCode::BAD_REQUEST);

    // 5. Create valid emergency shutoff pin + non-shutoff pin
    let (status, shutoff_pin) = post_json(
        &app,
        &cookie,
        &format!("/api/floors/{floor1_id}/system-pins"),
        json!({
            "room_id": room1_id,
            "asset_id": asset_id,
            "system_layer": "plumbing",
            "pin_type": "water_shutoff",
            "name": "Main Water Shutoff Valve",
            "x": 42.5,
            "y": 64.0,
            "is_emergency_shutoff": true,
            "notes": "Quarter-turn ball valve behind furnace"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let shutoff_id = shutoff_pin["id"].as_str().unwrap().to_string();
    assert_eq!(shutoff_pin["floor_name"], "Basement");
    assert_eq!(shutoff_pin["room_name"], "Mechanical Room");
    assert_eq!(shutoff_pin["asset_name"], "Carrier Furnace");
    assert_eq!(shutoff_pin["is_emergency_shutoff"], true);

    let (status, net_pin) = post_json(
        &app,
        &cookie,
        &format!("/api/floors/{floor2_id}/system-pins"),
        json!({
            "room_id": room2_id,
            "system_layer": "network",
            "pin_type": "access_point",
            "name": "Kitchen Ceiling AP",
            "x": 90.0,
            "y": 80.0,
            "is_emergency_shutoff": false,
            "notes": "UniFi U6 Pro"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let net_id = net_pin["id"].as_str().unwrap().to_string();

    // Filter system pins by layer and emergency_only
    let plumbing_list = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/system-pins?system_layer=plumbing")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(plumbing_list.as_array().unwrap().len(), 1);
    assert_eq!(plumbing_list[0]["id"], shutoff_id);

    let emergency_list = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/system-pins?emergency_only=true")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(emergency_list.as_array().unwrap().len(), 1);

    // Update pin
    let upd_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PUT)
                .uri(format!("/api/system-pins/{shutoff_id}"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(
                    json!({
                        "room_id": room1_id,
                        "asset_id": asset_id,
                        "system_layer": "plumbing",
                        "pin_type": "water_shutoff",
                        "name": "Main Water Shutoff Valve",
                        "x": 55.0,
                        "y": 70.0,
                        "is_emergency_shutoff": true,
                        "notes": "Red handle ball valve"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(upd_resp.status(), StatusCode::OK);
    let updated_pin = body_json(upd_resp).await;
    assert_eq!(updated_pin["x"], 55.0);
    assert_eq!(updated_pin["notes"], "Red handle ball valve");

    // 6. Upload photo -> serve -> delete photo cleans up file on disk -> re-upload for backup test
    let b = "P3B";
    let photo_body = multipart_file_body(b, "valve.png", "image/png", TINY_PNG, &[]);
    let photo_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/system-pins/{shutoff_id}/photo"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={b}"))
                .header("x-requested-with", "fetch")
                .body(Body::from(photo_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(photo_resp.status(), StatusCode::OK);
    let pin_with_photo = body_json(photo_resp).await;
    let first_photo = pin_with_photo["photo_path"].as_str().unwrap().to_string();
    assert!(first_photo.starts_with("pin-"));
    assert!(dir.join("uploads").join(&first_photo).exists());

    let serve_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/uploads/{first_photo}"))
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(serve_resp.status(), StatusCode::OK);

    let del_photo_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/system-pins/{shutoff_id}/photo"))
                .header(header::COOKIE, &cookie)
                .header("x-requested-with", "fetch")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_photo_resp.status(), StatusCode::OK);
    assert!(!dir.join("uploads").join(&first_photo).exists());

    // Re-upload photo to test backup export/restore
    let photo_body2 = multipart_file_body(b, "valve2.png", "image/png", TINY_PNG, &[]);
    let photo_resp2 = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/system-pins/{shutoff_id}/photo"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={b}"))
                .header("x-requested-with", "fetch")
                .body(Body::from(photo_body2))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(photo_resp2.status(), StatusCode::OK);
    let kept_photo = body_json(photo_resp2).await["photo_path"]
        .as_str()
        .unwrap()
        .to_string();

    // 7. Create panels & vendors for emergency sheet
    let (status, _) = post_json(
        &app,
        &cookie,
        "/api/panels",
        json!({
            "name": "Main Service Panel",
            "location": "Garage Wall",
            "panel_role": "main_service",
            "bus_type": "main_breaker",
            "breaker_style": "toggle",
            "column_layout": "odd_even",
            "phase_layout": "alternating_rows",
            "total_slots": 40,
            "main_amperage": 200
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, _) = post_json(
        &app,
        &cookie,
        "/api/panels",
        json!({
            "name": "Workshop Subpanel",
            "location": "Workshop",
            "panel_role": "subpanel",
            "bus_type": "main_lug",
            "breaker_style": "toggle",
            "column_layout": "odd_even",
            "phase_layout": "alternating_rows",
            "total_slots": 20,
            "main_amperage": 100
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, _) = post_json(
        &app,
        &cookie,
        "/api/vendors",
        json!({ "name": "Rapid Plumbing", "trade": "plumbing", "phone": "555-0101" }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, _) = post_json(
        &app,
        &cookie,
        "/api/vendors",
        json!({ "name": "Green Lawn Co", "trade": "landscaping", "phone": "555-0199" }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let sheet = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/emergency-sheet")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(sheet["shutoff_pins"].as_array().unwrap().len(), 1);
    assert_eq!(sheet["shutoff_pins"][0]["id"], shutoff_id);
    assert_eq!(sheet["main_panels"].as_array().unwrap().len(), 1);
    assert_eq!(sheet["main_panels"][0]["name"], "Main Service Panel");
    assert_eq!(sheet["emergency_vendors"].as_array().unwrap().len(), 1);
    assert_eq!(sheet["emergency_vendors"][0]["name"], "Rapid Plumbing");

    // 8. Seed timeline sources: maintenance log, completed project, permit document, asset (above)
    let (status, task) = post_json(
        &app,
        &cookie,
        "/api/maintenance/tasks",
        json!({
            "title": "Replace Furnace Filter",
            "category": "hvac",
            "schedule_type": "interval",
            "interval_value": 3,
            "interval_unit": "months",
            "asset_id": asset_id
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let task_id = task["id"].as_str().unwrap().to_string();

    let (status, _) = post_json(
        &app,
        &cookie,
        &format!("/api/maintenance/tasks/{task_id}/complete"),
        json!({
            "completed_at": "2026-06-15T10:00:00+00:00",
            "performed_by": "Nathan",
            "actual_cost_cents": 2500
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, _) = post_json(
        &app,
        &cookie,
        "/api/projects",
        json!({
            "title": "Basement Sump Drain",
            "category": "plumbing",
            "status": "completed",
            "priority": "high",
            "completed_at": "2026-03-10",
            "permit_number": "PLM-2026-44"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    // Completed panel upgrade via SQL for timeline coverage
    sqlx::query(
        "INSERT INTO panel_upgrades (id, name, source_panel_id, target_panel_id, status, completed_at, created_at, updated_at)
         SELECT 'upg-1', '200A Cutover', id, id, 'completed', '2024-09-01', '2024-09-01T00:00:00+00:00', '2024-09-01T00:00:00+00:00'
         FROM panels WHERE name = 'Main Service Panel'",
    )
    .execute(&pool)
    .await
    .unwrap();

    // Permit document (included) and manual document (excluded)
    let doc_body = multipart_file_body(
        b,
        "permit.pdf",
        "application/pdf",
        TINY_PDF,
        &[("title", "Electrical Permit 2026"), ("doc_type", "permit")],
    );
    let doc_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/documents")
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={b}"))
                .header("x-requested-with", "fetch")
                .body(Body::from(doc_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(doc_resp.status(), StatusCode::CREATED);

    let manual_body = multipart_file_body(
        b,
        "manual.pdf",
        "application/pdf",
        TINY_PDF,
        &[("title", "User Manual"), ("doc_type", "manual")],
    );
    let manual_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/documents")
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={b}"))
                .header("x-requested-with", "fetch")
                .body(Body::from(manual_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(manual_resp.status(), StatusCode::CREATED);

    let timeline = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/timeline")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let events = timeline.as_array().unwrap();
    let titles: Vec<&str> = events.iter().map(|e| e["title"].as_str().unwrap()).collect();
    assert!(titles.contains(&"Replace Furnace Filter"));
    assert!(titles.contains(&"Basement Sump Drain"));
    assert!(titles.contains(&"200A Cutover"));
    assert!(titles.contains(&"Carrier Furnace"));
    assert!(titles.contains(&"Electrical Permit 2026"));
    assert!(!titles.contains(&"User Manual"));

    // Descending date order check
    let dates: Vec<&str> = events.iter().map(|e| e["date"].as_str().unwrap()).collect();
    let mut sorted = dates.clone();
    sorted.sort_by(|a, b| b.cmp(a));
    assert_eq!(dates, sorted);

    // Filter by event_type and year
    let asset_events = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/timeline?event_type=asset")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(asset_events.as_array().unwrap().len(), 1);
    assert_eq!(asset_events[0]["title"], "Carrier Furnace");

    let y2024_events = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/timeline?year=2024")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(y2024_events.as_array().unwrap().len(), 1);
    assert_eq!(y2024_events[0]["title"], "200A Cutover");

    // 9. Search returns system_pins hits
    let search_res = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/search?q=Shutoff")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let pin_hits = search_res["system_pins"].as_array().unwrap();
    assert_eq!(pin_hits.len(), 1);
    assert_eq!(pin_hits[0]["id"], shutoff_id);

    // 10. Full ZIP backup export & restore preserves system_pins and pin photos
    let export_resp = app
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
    let cookie2 = setup_authed_cookie(&app2).await;

    let import_body = multipart_file_body(b, "backup.zip", "application/zip", &zip_bytes, &[]);
    let import_resp = app2
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/backup/import")
                .header(header::COOKIE, &cookie2)
                .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={b}"))
                .header("x-requested-with", "fetch")
                .body(Body::from(import_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(import_resp.status(), StatusCode::OK);
    let import_json = body_json(import_resp).await;
    assert_eq!(import_json["counts"]["system_pins"], 2);
    assert!(restore_dir.join("uploads").join(&kept_photo).exists());

    // Verify deleting a pin removes its photo file from disk
    let del_pin_resp = app2
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/system-pins/{shutoff_id}"))
                .header(header::COOKIE, &cookie2)
                .header("x-requested-with", "fetch")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_pin_resp.status(), StatusCode::OK);
    assert!(!restore_dir.join("uploads").join(&kept_photo).exists());

    let remaining = body_json(
        app2.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/system-pins")
                    .header(header::COOKIE, &cookie2)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(remaining.as_array().unwrap().len(), 1);
    assert_eq!(remaining[0]["id"], net_id);

    // 11. v1 JSON backup without system_pins array imports cleanly
    let v1_backup = json!({
        "schema_version": 1,
        "exported_at": "2025-01-01T00:00:00+00:00",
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
        "upgrade_fixture_overrides": []
    });
    let v1_bytes = serde_json::to_vec(&v1_backup).unwrap();
    let v1_body = multipart_file_body(b, "backup-v1.json", "application/json", &v1_bytes, &[]);
    let v1_import = app2
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/backup/import")
                .header(header::COOKIE, &cookie2)
                .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={b}"))
                .header("x-requested-with", "fetch")
                .body(Body::from(v1_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(v1_import.status(), StatusCode::OK);
    let v1_json = body_json(v1_import).await;
    assert_eq!(v1_json["counts"]["system_pins"], 0);

    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&restore_dir);
}

#[tokio::test]
async fn phase3_adversarial_review_regressions() {
    let dir = temp_data_dir("adv-reg");
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::with_rate_limit(
        pool.clone(),
        test_config(dir.clone()),
        100,
        Duration::from_secs(60),
    ));
    let cookie = setup_authed_cookie(&app).await;
    let b = "P3ADV";

    // 1. Timeline SQL year filter runs BEFORE LIMIT (201 newer logs in 2026 must not hide 2023 log)
    let (status, task) = post_json(
        &app,
        &cookie,
        "/api/maintenance/tasks",
        json!({
            "title": "Annual Inspection",
            "category": "general",
            "schedule_type": "interval",
            "interval_value": 1,
            "interval_unit": "years"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let task_id = task["id"].as_str().unwrap().to_string();

    sqlx::query(
        "INSERT INTO maintenance_logs (id, task_id, completed_at, performed_by, notes, created_at)
         VALUES ('log-2023', ?, '2023-05-10T12:00:00+00:00', 'Nathan', 'Old log', '2023-05-10T12:00:00+00:00')",
    )
    .bind(&task_id)
    .execute(&pool)
    .await
    .unwrap();

    for i in 0..201 {
        sqlx::query(
            "INSERT INTO maintenance_logs (id, task_id, completed_at, performed_by, notes, created_at)
             VALUES (?, ?, '2026-08-01T12:00:00+00:00', 'Nathan', 'New log', '2026-08-01T12:00:00+00:00')",
        )
        .bind(format!("log-2026-{i}"))
        .bind(&task_id)
        .execute(&pool)
        .await
        .unwrap();
    }

    let y2023 = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/timeline?year=2023")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(y2023.as_array().unwrap().len(), 1);
    assert_eq!(y2023[0]["date"], "2023-05-10");

    // 2. Completed project & upgrade with NULL dates fall back to updated_at;
    //    asset with empty install_date falls back to purchase_date.
    let (status, panel) = post_json(
        &app,
        &cookie,
        "/api/panels",
        json!({
            "name": "Main Panel",
            "panel_role": "main_service",
            "bus_type": "main_breaker",
            "breaker_style": "toggle",
            "column_layout": "odd_even",
            "phase_layout": "alternating_rows",
            "total_slots": 40,
            "main_amperage": 200
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let panel_id = panel["id"].as_str().unwrap().to_string();

    sqlx::query(
        "INSERT INTO projects (id, title, category, status, priority, completed_at, target_end_date, created_at, updated_at)
         VALUES ('proj-null-date', 'Roof Patch', 'exterior', 'completed', 'normal', NULL, NULL, '2024-04-02T00:00:00+00:00', '2024-04-05T00:00:00+00:00')",
    )
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO panel_upgrades (id, name, source_panel_id, target_panel_id, status, completed_at, target_date, created_at, updated_at)
         VALUES ('upg-null-date', 'Subpanel Swap', ?, ?, 'completed', NULL, NULL, '2024-07-01T00:00:00+00:00', '2024-07-09T00:00:00+00:00')",
    )
    .bind(&panel_id)
    .bind(&panel_id)
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO assets (id, name, category, status, install_date, purchase_date, created_at, updated_at)
         VALUES ('asset-empty-install', 'Dishwasher', 'appliance', 'active', '', '2025-05-01', '2025-05-01T00:00:00+00:00', '2025-05-01T00:00:00+00:00')",
    )
    .execute(&pool)
    .await
    .unwrap();

    let proj_2024 = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/timeline?event_type=project&year=2024")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(proj_2024.as_array().unwrap().len(), 1);
    assert_eq!(proj_2024[0]["date"], "2024-04-05");

    let upg_2024 = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/timeline?event_type=upgrade&year=2024")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(upg_2024.as_array().unwrap().len(), 1);
    assert_eq!(upg_2024[0]["date"], "2024-07-09");

    let asset_2025 = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/timeline?event_type=asset&year=2025")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(asset_2025.as_array().unwrap().len(), 1);
    assert_eq!(asset_2025[0]["date"], "2025-05-01");

    // 3. auto_resolve_room on PUT /api/system-pins/{id} and atomic pin translation on room move
    let (status, floor) = post_json(&app, &cookie, "/api/floors", json!({ "name": "Level 1" })).await;
    assert_eq!(status, StatusCode::CREATED);
    let floor_id = floor["id"].as_str().unwrap().to_string();

    let (status, room_a) = post_json(
        &app,
        &cookie,
        &format!("/api/floors/{floor_id}/rooms"),
        json!({ "name": "Room A", "x": 0, "y": 0, "width": 100, "height": 100 }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let room_a_id = room_a["id"].as_str().unwrap().to_string();

    let (status, room_b) = post_json(
        &app,
        &cookie,
        &format!("/api/floors/{floor_id}/rooms"),
        json!({ "name": "Room B", "x": 200, "y": 0, "width": 100, "height": 100 }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let room_b_id = room_b["id"].as_str().unwrap().to_string();

    let (status, pin) = post_json(
        &app,
        &cookie,
        &format!("/api/floors/{floor_id}/system-pins"),
        json!({
            "room_id": room_a_id,
            "system_layer": "plumbing",
            "pin_type": "water_shutoff",
            "name": "Valve",
            "x": 50.0,
            "y": 50.0,
            "is_emergency_shutoff": true
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let pin_id = pin["id"].as_str().unwrap().to_string();

    // Move pin into Room B with auto_resolve_room: true (still sending stale room_a_id)
    let move_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PUT)
                .uri(format!("/api/system-pins/{pin_id}"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(
                    json!({
                        "room_id": room_a_id,
                        "system_layer": "plumbing",
                        "pin_type": "water_shutoff",
                        "name": "Valve",
                        "x": 250.0,
                        "y": 50.0,
                        "is_emergency_shutoff": true,
                        "auto_resolve_room": true
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(move_resp.status(), StatusCode::OK);
    let moved_pin = body_json(move_resp).await;
    assert_eq!(moved_pin["room_id"], room_b_id);

    // Move Room B by (+20, +30) with translate_fixtures: true -> pin moves atomically
    let room_move_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PUT)
                .uri(format!("/api/rooms/{room_b_id}"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(
                    json!({
                        "name": "Room B",
                        "x": 220,
                        "y": 30,
                        "width": 100,
                        "height": 100,
                        "color": "#334155",
                        "notes": "",
                        "translate_fixtures": true
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(room_move_resp.status(), StatusCode::OK);

    let pin_after = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/system-pins/{pin_id}"))
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(pin_after["x"], 270.0);
    assert_eq!(pin_after["y"], 80.0);

    // 4. Deleting a floor removes cascade-deleted system_pins photo files from disk
    let photo_body = multipart_file_body(b, "valve.png", "image/png", TINY_PNG, &[]);
    let photo_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/system-pins/{pin_id}/photo"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={b}"))
                .header("x-requested-with", "fetch")
                .body(Body::from(photo_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(photo_resp.status(), StatusCode::OK);
    let pin_photo = body_json(photo_resp).await["photo_path"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(dir.join("uploads").join(&pin_photo).exists());

    let del_floor = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/floors/{floor_id}"))
                .header(header::COOKIE, &cookie)
                .header("x-requested-with", "fetch")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_floor.status(), StatusCode::OK);
    assert!(!dir.join("uploads").join(&pin_photo).exists());

    // 5. Backup import rejects invalid is_emergency_shutoff and oversized untrimmed name in domain validation
    let make_bad_backup = |shutoff: i64, name: String| {
        json!({
            "schema_version": 1,
            "exported_at": "2026-01-01T00:00:00+00:00",
            "panels": [],
            "breakers": [],
            "breaker_slots": [],
            "panel_accessories": [],
            "floors": [{
                "id": "fl-1",
                "name": "F1",
                "level_order": 0,
                "canvas_width": 1000,
                "canvas_height": 700,
                "background_image": null,
                "background_opacity": 0.5,
                "notes": "",
                "created_at": "2026-01-01T00:00:00+00:00",
                "updated_at": "2026-01-01T00:00:00+00:00"
            }],
            "rooms": [],
            "fixtures": [],
            "outlet_accessories": [],
            "panel_upgrades": [],
            "upgrade_circuit_mappings": [],
            "upgrade_fixture_overrides": [],
            "system_pins": [{
                "id": "sp-1",
                "floor_id": "fl-1",
                "room_id": null,
                "asset_id": null,
                "system_layer": "plumbing",
                "pin_type": "water_shutoff",
                "name": name,
                "x": 10.0,
                "y": 10.0,
                "is_emergency_shutoff": shutoff,
                "photo_path": null,
                "notes": "",
                "created_at": "2026-01-01T00:00:00+00:00",
                "updated_at": "2026-01-01T00:00:00+00:00"
            }]
        })
    };

    let bad_flag_bytes = serde_json::to_vec(&make_bad_backup(2, "Valid".to_string())).unwrap();
    let bad_flag_resp = app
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
                    "bad-flag.json",
                    "application/json",
                    &bad_flag_bytes,
                    &[],
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_flag_resp.status(), StatusCode::BAD_REQUEST);
    let bad_flag_msg = body_json(bad_flag_resp).await["error"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(
        bad_flag_msg.contains("is_emergency_shutoff"),
        "expected domain validation error, got: {bad_flag_msg}"
    );

    let padded_name = format!("{}a{}", " ".repeat(100), " ".repeat(100));
    let bad_name_bytes = serde_json::to_vec(&make_bad_backup(1, padded_name)).unwrap();
    let bad_name_resp = app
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
                    "bad-name.json",
                    "application/json",
                    &bad_name_bytes,
                    &[],
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_name_resp.status(), StatusCode::BAD_REQUEST);
    let bad_name_msg = body_json(bad_name_resp).await["error"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(
        bad_name_msg.contains("System pin name"),
        "expected name length validation error, got: {bad_name_msg}"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn overview_reports_overloaded_breakers_and_timeline_distinguishes_asset_dates_and_active_expenses() {
    async fn send_json(
        app: &axum::Router,
        method: Method,
        uri: &str,
        cookie: Option<&str>,
        payload: Option<Value>,
    ) -> (StatusCode, Value) {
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
        let json = body_json(resp).await;
        (status, json)
    }

    let dir = temp_data_dir("ov-tl-69");
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::new(pool.clone(), test_config(dir.clone())));
    let cookie = setup_authed_cookie(&app).await;

    // 1. Active panel with 20A breaker carrying 2 outlet accessories (19.5A) + 2 lights (1.0A) = 20.5A (103%)
    //    Verifies separate subqueries do not multiply light counts across accessories.
    let (st, panel) = send_json(
        &app,
        Method::POST,
        "/api/panels",
        Some(&cookie),
        Some(json!({
            "name": "Main Panel",
            "bus_type": "main_breaker",
            "breaker_style": "toggle",
            "column_layout": "odd_even",
            "phase_layout": "alternating_rows",
            "total_slots": 20
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let panel_id = panel["id"].as_str().unwrap();

    let (st, brk_over) = send_json(
        &app,
        Method::POST,
        &format!("/api/panels/{panel_id}/breakers"),
        Some(&cookie),
        Some(json!({
            "label": "Kitchen Outlets",
            "amperage": 20,
            "poles": 1,
            "slots": [{ "slot_number": 1, "half_slot": "A" }, { "slot_number": 1, "half_slot": "B" }]
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let brk_over_id = brk_over["id"].as_str().unwrap();

    let (st, brk_ok) = send_json(
        &app,
        Method::POST,
        &format!("/api/panels/{panel_id}/breakers"),
        Some(&cookie),
        Some(json!({
            "label": "Hallway",
            "amperage": 20,
            "poles": 1,
            "slots": [{ "slot_number": 2, "half_slot": "A" }, { "slot_number": 2, "half_slot": "B" }]
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let brk_ok_id = brk_ok["id"].as_str().unwrap();

    let (st, floor) = send_json(
        &app,
        Method::POST,
        "/api/floors",
        Some(&cookie),
        Some(json!({ "name": "Main Floor" })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let floor_id = floor["id"].as_str().unwrap();

    let (st, outlet) = send_json(
        &app,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(&cookie),
        Some(json!({
            "name": "Counter Outlet",
            "fixture_type": "outlet",
            "breaker_id": brk_over_id,
            "x": 10,
            "y": 10
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let outlet_id = outlet["id"].as_str().unwrap();

    for (name, amps) in [("Fridge", 7.5), ("Microwave", 12.0)] {
        let (st, _) = send_json(
            &app,
            Method::POST,
            &format!("/api/fixtures/{outlet_id}/accessories"),
            Some(&cookie),
            Some(json!({
                "name": name,
                "category": "kitchen",
                "amps": amps,
                "voltage": 120,
                "quantity": 1
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
    }

    for i in 0..2 {
        let (st, _) = send_json(
            &app,
            Method::POST,
            &format!("/api/floors/{floor_id}/fixtures"),
            Some(&cookie),
            Some(json!({
                "name": format!("Light {i}"),
                "fixture_type": "light",
                "breaker_id": brk_over_id,
                "x": 20 + i,
                "y": 20
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
    }

    // Light on healthy breaker should not appear in overloaded_breakers
    let (st, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(&cookie),
        Some(json!({
            "name": "Hall Light",
            "fixture_type": "light",
            "breaker_id": brk_ok_id,
            "x": 30,
            "y": 30
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);

    let (st, ov) = send_json(&app, Method::GET, "/api/overview", Some(&cookie), None).await;
    assert_eq!(st, StatusCode::OK);
    let over = ov["electrical"]["overloaded_breakers"].as_array().unwrap();
    assert_eq!(over.len(), 1);
    assert_eq!(over[0]["breaker_id"], brk_over_id);
    assert_eq!(over[0]["estimated_load_amps"], 20.5);
    assert_eq!(over[0]["amperage"], 20);
    // Matches slot_validation.rs ((20.5 / 20.0) * 100.0).round() == 102
    assert_eq!(over[0]["load_pct"], 102);

    // 2. Timeline distinguishes purchase_date vs install_date
    let (st, _) = send_json(
        &app,
        Method::POST,
        "/api/assets",
        Some(&cookie),
        Some(json!({
            "name": "Purchased Heater",
            "category": "plumbing",
            "purchase_date": "2025-01-15"
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);

    let (st, _) = send_json(
        &app,
        Method::POST,
        "/api/assets",
        Some(&cookie),
        Some(json!({
            "name": "Installed Boiler",
            "category": "hvac",
            "purchase_date": "2025-02-01",
            "install_date": "2025-02-10"
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);

    // 3. Timeline includes active project purchased/ordered expenses and omits completed/planned duplicates
    let (st, active_proj) = send_json(
        &app,
        Method::POST,
        "/api/projects",
        Some(&cookie),
        Some(json!({ "title": "Kitchen Refresh", "category": "remodel", "status": "in_progress" })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let active_proj_id = active_proj["id"].as_str().unwrap();

    for (title, amount, status) in [
        ("Paint Cans", 15000, "purchased"),
        ("Light Trim", 45000, "ordered"),
        ("Future Island", 90000, "planned"),
    ] {
        let (st, _) = send_json(
            &app,
            Method::POST,
            &format!("/api/projects/{active_proj_id}/expenses"),
            Some(&cookie),
            Some(json!({
                "title": title,
                "amount_cents": amount,
                "status": status,
                "incurred_date": "2025-05-01"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
    }

    let (st, done_proj) = send_json(
        &app,
        Method::POST,
        "/api/projects",
        Some(&cookie),
        Some(json!({
            "title": "Old Deck",
            "category": "exterior",
            "status": "completed",
            "completed_at": "2025-06-01T00:00:00+00:00"
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let done_proj_id = done_proj["id"].as_str().unwrap();
    sqlx::query("UPDATE projects SET completed_at = '2025-06-01T00:00:00+00:00' WHERE id = ?")
        .bind(done_proj_id)
        .execute(&pool)
        .await
        .unwrap();

    let (st, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/projects/{done_proj_id}/expenses"),
        Some(&cookie),
        Some(json!({
            "title": "Deck Boards",
            "amount_cents": 20000,
            "status": "purchased",
            "incurred_date": "2025-05-20"
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);

    let (st, tl) = send_json(
        &app,
        Method::GET,
        "/api/timeline?year=2025",
        Some(&cookie),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let events = tl.as_array().unwrap();

    let purchased = events.iter().find(|e| e["title"] == "Purchased Heater").unwrap();
    assert!(purchased["subtitle"].as_str().unwrap().starts_with("Asset purchased"));

    let installed = events.iter().find(|e| e["title"] == "Installed Boiler").unwrap();
    assert!(installed["subtitle"].as_str().unwrap().starts_with("Asset installed"));

    assert!(events.iter().any(|e| e["title"] == "Paint Cans" && e["cost_cents"] == 15000));
    assert!(events.iter().any(|e| e["title"] == "Light Trim" && e["cost_cents"] == 45000));
    assert!(!events.iter().any(|e| e["title"] == "Future Island"));
    assert!(events.iter().any(|e| e["title"] == "Old Deck" && e["cost_cents"] == 20000));
    assert!(!events.iter().any(|e| e["title"] == "Deck Boards"));

    let _ = std::fs::remove_dir_all(&dir);
}
