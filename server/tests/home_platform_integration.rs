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

// Minimal valid 1x1 PNG bytes.
const TINY_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
    0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90,
    0x77, 0x53, 0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8,
    0xCF, 0xC0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00,
    0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
];

fn temp_data_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("home-ops-test-{label}-{}", Uuid::new_v4()));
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
    let bytes = body_bytes(resp).await;
    serde_json::from_slice(&bytes).unwrap()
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
    let raw = resp
        .headers()
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap();
    raw.split(';').next().unwrap().to_string()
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

#[tokio::test]
async fn migration_creates_home_platform_tables_and_enforces_checks() {
    let pool = db::init_memory_pool().await.unwrap();
    for table in [
        "maintenance_tasks",
        "maintenance_logs",
        "projects",
        "project_tasks",
        "project_expenses",
        "project_photos",
    ] {
        let row = sqlx::query("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
            .bind(table)
            .fetch_optional(&pool)
            .await
            .unwrap();
        assert!(row.is_some(), "missing table {table}");
    }

    let bad_cat = sqlx::query(
        "INSERT INTO maintenance_tasks (id, title, category, created_at, updated_at) VALUES ('t1', 'X', 'invalid', 't', 't')",
    )
    .execute(&pool)
    .await;
    assert!(bad_cat.is_err());

    let bad_stage = sqlx::query(
        "INSERT INTO project_photos (id, project_id, stage, file_path, created_at) VALUES ('p1', 'missing', 'invalid', 'a.png', 't')",
    )
    .execute(&pool)
    .await;
    assert!(bad_stage.is_err());
}

#[tokio::test]
async fn maintenance_recurrence_completion_photo_templates_and_ics() {
    let dir = temp_data_dir("maint");
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::with_rate_limit(
        pool,
        test_config(dir.clone()),
        50,
        Duration::from_secs(60),
    ));
    let cookie = setup_authed_cookie(&app).await;

    // Templates endpoint
    let tpls = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/maintenance/templates")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert!(tpls.as_array().unwrap().len() >= 10);

    // Create task anchored to completion
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/maintenance/tasks")
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(
                    json!({
                        "title": "Replace Furnace Filter",
                        "category": "hvac",
                        "priority": "high",
                        "schedule_type": "interval",
                        "interval_value": 90,
                        "interval_unit": "days",
                        "anchor_mode": "completion",
                        "next_due_date": "2026-01-01",
                        "consumables_notes": "16x25x1 MERV 11"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::CREATED);
    let task = body_json(resp).await;
    let task_id = task["id"].as_str().unwrap().to_string();

    // Complete on 2026-01-10 -> next due should be 2026-04-10
    let comp = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/maintenance/tasks/{task_id}/complete"))
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(
                        json!({
                            "completed_at": "2026-01-10",
                            "performed_by": "DIY",
                            "actual_cost_cents": 2499,
                            "duration_minutes": 10,
                            "notes": "Filtrete"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(comp["task"]["next_due_date"], "2026-04-10");
    assert_eq!(comp["task"]["log_count"], 1);
    let log_id = comp["log"]["id"].as_str().unwrap().to_string();

    // Upload log photo
    let boundary = "TESTBOUNDARY";
    let body = multipart_file_body(boundary, "proof.png", "image/png", TINY_PNG, &[]);
    let photo_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/maintenance/logs/{log_id}/photo"))
                .header(header::COOKIE, &cookie)
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .header("x-requested-with", "fetch")
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(photo_resp.status(), StatusCode::OK);
    let updated_log = body_json(photo_resp).await;
    let photo_name = updated_log["photo_path"].as_str().unwrap().to_string();
    assert!(photo_name.starts_with("maint-"));

    // Schedule-anchored task catches up past missed cycles
    let sched_task = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/maintenance/tasks")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(
                        json!({
                            "title": "Monthly GFCI Check",
                            "category": "electrical",
                            "schedule_type": "interval",
                            "interval_value": 1,
                            "interval_unit": "months",
                            "anchor_mode": "schedule",
                            "next_due_date": "2026-01-15"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let sched_id = sched_task["id"].as_str().unwrap();
    let sched_comp = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/maintenance/tasks/{sched_id}/complete"))
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(json!({ "completed_at": "2026-03-20" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(sched_comp["task"]["next_due_date"], "2026-04-15");

    // One-time task clears next_due_date on completion
    let one_time = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/maintenance/tasks")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(
                        json!({
                            "title": "Label junction box",
                            "schedule_type": "one_time",
                            "next_due_date": "2026-02-01"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let one_id = one_time["id"].as_str().unwrap();
    let one_comp = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/maintenance/tasks/{one_id}/complete"))
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(json!({}).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert!(one_comp["task"]["next_due_date"].is_null());

    // ICS export
    let ics_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/maintenance/calendar.ics")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ics_resp.status(), StatusCode::OK);
    let ics_text = String::from_utf8(body_bytes(ics_resp).await).unwrap();
    assert!(ics_text.contains("BEGIN:VCALENDAR"));
    assert!(ics_text.contains("SUMMARY:Replace Furnace Filter"));
    assert!(ics_text.contains("DTSTART;VALUE=DATE:20260410"));

    // Delete task cleans up uploaded photo file
    let photo_path = dir.join("uploads").join(&photo_name);
    assert!(photo_path.exists());
    let del = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/maintenance/tasks/{task_id}"))
                .header(header::COOKIE, &cookie)
                .header("x-requested-with", "fetch")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del.status(), StatusCode::OK);
    assert!(!photo_path.exists());

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn projects_overview_search_and_backup_round_trip() {
    let dir = temp_data_dir("roundtrip");
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::with_rate_limit(
        pool,
        test_config(dir.clone()),
        50,
        Duration::from_secs(60),
    ));
    let cookie = setup_authed_cookie(&app).await;

    // Floor + room for spatial link
    let floor = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/floors")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(json!({ "name": "Basement" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let floor_id = floor["id"].as_str().unwrap();

    let room = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/floors/{floor_id}/rooms"))
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(
                        json!({ "name": "Workshop", "x": 10, "y": 10, "width": 200, "height": 150 })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let room_id = room["id"].as_str().unwrap();

    // Create overdue maintenance task
    let maint = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/maintenance/tasks")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(
                        json!({
                            "title": "Test Sump Pump",
                            "category": "plumbing",
                            "schedule_type": "interval",
                            "interval_value": 6,
                            "interval_unit": "months",
                            "next_due_date": "2020-01-01",
                            "floor_id": floor_id,
                            "room_id": room_id
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let maint_id = maint["id"].as_str().unwrap();

    // Complete once & attach photo
    let comp = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/maintenance/tasks/{maint_id}/complete"))
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(json!({ "completed_at": "2020-01-02" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let log_id = comp["log"]["id"].as_str().unwrap();
    let b = "B1";
    let m_photo = multipart_file_body(b, "sump.png", "image/png", TINY_PNG, &[]);
    let mp_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/maintenance/logs/{log_id}/photo"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={b}"))
                .header("x-requested-with", "fetch")
                .body(Body::from(m_photo))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(mp_resp.status(), StatusCode::OK);

    // Create project with tasks, expenses (purchased/planned/quoted), and in-wall photo
    let proj = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/projects")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(
                        json!({
                            "title": "Workshop Subpanel & Bench",
                            "category": "upgrade",
                            "status": "in_progress",
                            "budget_cents": 250000,
                            "contractor_name": "Sparky Electric",
                            "floor_id": floor_id,
                            "room_id": room_id
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let proj_id = proj["id"].as_str().unwrap();

    // 2 tasks, 1 completed
    app.clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/projects/{proj_id}/tasks"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(
                    json!({ "phase": "Rough-In", "title": "Pull feeder", "is_completed": true })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    app.clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/projects/{proj_id}/tasks"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(
                    json!({ "phase": "Trim", "title": "Mount outlets", "is_completed": false })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    // Expenses: Wire 50000x2=100000 (updated below), Subpanel 12500x2=25000 -> spent 125000; planned 30000; quoted 500000
    let mut created_expense_ids: std::collections::HashMap<&str, String> =
        std::collections::HashMap::new();
    for (title, status, amount, quantity, url) in [
        ("Wire", "purchased", 100000, 1, ""),
        ("Subpanel", "ordered", 12500, 2, "https://example.com/subpanel"),
        ("Lumber", "planned", 30000, 1, ""),
        ("Electrician Bid", "quoted", 500000, 1, ""),
    ] {
        let exp_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/projects/{proj_id}/expenses"))
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(
                        json!({
                            "title": title,
                            "expense_type": "materials",
                            "status": status,
                            "amount_cents": amount,
                            "quantity": quantity,
                            "url": url
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exp_resp.status(), StatusCode::CREATED);
        let exp_json = body_json(exp_resp).await;
        created_expense_ids.insert(title, exp_json["id"].as_str().unwrap().to_string());
    }

    // Update Wire expense unit price, quantity, and URL via PUT
    let wire_id = &created_expense_ids["Wire"];
    let upd_exp_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PUT)
                .uri(format!("/api/project-expenses/{wire_id}"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(
                    json!({
                        "title": "Wire",
                        "expense_type": "materials",
                        "status": "purchased",
                        "amount_cents": 50000,
                        "quantity": 2,
                        "url": "https://example.com/wire-spool"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(upd_exp_resp.status(), StatusCode::OK);
    let upd_exp_json = body_json(upd_exp_resp).await;
    assert_eq!(upd_exp_json["quantity"], 2);
    assert_eq!(upd_exp_json["amount_cents"], 50000);
    assert_eq!(upd_exp_json["url"], "https://example.com/wire-spool");

    // Reject zero quantity
    let bad_qty_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/projects/{proj_id}/expenses"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(
                    json!({
                        "title": "Zero Qty Item",
                        "expense_type": "materials",
                        "status": "planned",
                        "amount_cents": 1000,
                        "quantity": 0
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_qty_resp.status(), StatusCode::BAD_REQUEST);

    // Reject non-http(s) expense URL
    let bad_url_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/projects/{proj_id}/expenses"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(
                    json!({
                        "title": "Bad Link Item",
                        "expense_type": "materials",
                        "status": "planned",
                        "amount_cents": 1000,
                        "url": "javascript:alert(1)"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_url_resp.status(), StatusCode::BAD_REQUEST);

    // Upload project in-wall photo
    let p_photo = multipart_file_body(
        b,
        "wall.png",
        "image/png",
        TINY_PNG,
        &[("stage", "in_wall"), ("caption", "Conduit run")],
    );
    let pp_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/projects/{proj_id}/photos"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={b}"))
                .header("x-requested-with", "fetch")
                .body(Body::from(p_photo))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pp_resp.status(), StatusCode::CREATED);

    // Verify project detail rollups
    let detail = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/projects/{proj_id}"))
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(detail["project"]["task_count"], 2);
    assert_eq!(detail["project"]["completed_task_count"], 1);
    assert_eq!(detail["project"]["spent_cents"], 125000);
    assert_eq!(detail["project"]["planned_cents"], 30000);
    assert_eq!(detail["project"]["quoted_cents"], 500000);
    assert_eq!(detail["project"]["photo_count"], 1);
    assert_eq!(detail["photos"][0]["stage"], "in_wall");
    let detail_expenses = detail["expenses"].as_array().unwrap();
    let detail_subpanel = detail_expenses
        .iter()
        .find(|e| e["title"] == "Subpanel")
        .unwrap();
    assert_eq!(detail_subpanel["quantity"], 2);
    assert_eq!(detail_subpanel["url"], "https://example.com/subpanel");
    let detail_wire = detail_expenses
        .iter()
        .find(|e| e["title"] == "Wire")
        .unwrap();
    assert_eq!(detail_wire["quantity"], 2);
    assert_eq!(detail_wire["url"], "https://example.com/wire-spool");

    // Verify overview
    let ov = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/overview")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(ov["maintenance"]["overdue_count"], 1);
    assert_eq!(ov["projects"]["active_count"], 1);
    assert_eq!(ov["projects"]["total_budget_cents"], 250000);
    assert_eq!(ov["projects"]["total_spent_cents"], 125000);

    // Verify search finds maintenance & project
    let search_m = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/search?q=sump")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(search_m["maintenance_tasks"].as_array().unwrap().len(), 1);

    let search_p = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/search?q=sparky")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(search_p["projects"].as_array().unwrap().len(), 1);

    // Export full ZIP backup and import into a fresh app/dir
    let zip_bytes = body_bytes(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/backup/export?format=zip")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;

    let restore_dir = temp_data_dir("restore");
    let pool2 = db::init_memory_pool().await.unwrap();
    let app2 = build_router(AppState::with_rate_limit(
        pool2,
        test_config(restore_dir.clone()),
        50,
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
    assert_eq!(import_json["counts"]["maintenance_tasks"], 1);
    assert_eq!(import_json["counts"]["maintenance_logs"], 1);
    assert_eq!(import_json["counts"]["projects"], 1);
    assert_eq!(import_json["counts"]["uploads_restored"], 2);

    // Verify restored project still has its photo and totals
    let restored_detail = body_json(
        app2.clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/projects/{proj_id}"))
                    .header(header::COOKIE, &cookie2)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(restored_detail["project"]["spent_cents"], 125000);
    assert_eq!(restored_detail["photos"].as_array().unwrap().len(), 1);
    let restored_expenses = restored_detail["expenses"].as_array().unwrap();
    let restored_subpanel = restored_expenses
        .iter()
        .find(|e| e["title"] == "Subpanel")
        .unwrap();
    assert_eq!(restored_subpanel["quantity"], 2);
    assert_eq!(restored_subpanel["url"], "https://example.com/subpanel");
    let restored_wire = restored_expenses
        .iter()
        .find(|e| e["title"] == "Wire")
        .unwrap();
    assert_eq!(restored_wire["quantity"], 2);
    assert_eq!(restored_wire["url"], "https://example.com/wire-spool");
    let restored_photo = restored_detail["photos"][0]["file_path"].as_str().unwrap();
    assert!(restore_dir.join("uploads").join(restored_photo).exists());

    // Verify backward compatibility with older backup omitting project_expenses.url
    let legacy_exp_json = json!({
        "schema_version": 1,
        "exported_at": "2026-01-01T00:00:00Z",
        "panels": [],
        "breakers": [],
        "breaker_slots": [],
        "panel_accessories": [],
        "floors": [],
        "rooms": [],
        "fixtures": [],
        "projects": [{
            "id": "legacy-proj-1",
            "title": "Legacy Project",
            "description": "",
            "category": "general",
            "status": "planning",
            "priority": "normal",
            "budget_cents": null,
            "target_start_date": null,
            "target_end_date": null,
            "completed_at": null,
            "contractor_name": "",
            "contractor_contact": "",
            "permit_number": "",
            "permit_status": "none",
            "floor_id": null,
            "room_id": null,
            "panel_upgrade_id": null,
            "notes": "",
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z"
        }],
        "project_expenses": [{
            "id": "legacy-exp-1",
            "project_id": "legacy-proj-1",
            "title": "Legacy Item",
            "expense_type": "materials",
            "amount_cents": 5000,
            "vendor": "",
            "incurred_date": null,
            "status": "planned",
            "notes": "",
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z"
        }]
    });
    let legacy_exp_body = multipart_file_body(
        b,
        "legacy-exp.json",
        "application/json",
        legacy_exp_json.to_string().as_bytes(),
        &[],
    );
    let legacy_exp_resp = app2
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/backup/import")
                .header(header::COOKIE, &cookie2)
                .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={b}"))
                .header("x-requested-with", "fetch")
                .body(Body::from(legacy_exp_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(legacy_exp_resp.status(), StatusCode::OK);
    let legacy_detail = body_json(
        app2.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/projects/legacy-proj-1")
                    .header(header::COOKIE, &cookie2)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(legacy_detail["expenses"][0]["url"], "");
    assert_eq!(legacy_detail["expenses"][0]["quantity"], 1);

    // Verify backward compatibility with v1 JSON backup omitting new arrays
    let v1_json = json!({
        "schema_version": 1,
        "exported_at": "2026-01-01T00:00:00Z",
        "panels": [],
        "breakers": [],
        "breaker_slots": [],
        "panel_accessories": [],
        "floors": [],
        "rooms": [],
        "fixtures": []
    });
    let v1_body = multipart_file_body(
        b,
        "v1.json",
        "application/json",
        v1_json.to_string().as_bytes(),
        &[],
    );
    let v1_resp = app2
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
    assert_eq!(v1_resp.status(), StatusCode::OK);

    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&restore_dir);
}

#[tokio::test]
async fn adversarial_review_regressions_recurrence_backdating_links_overview_and_backup() {
    let dir = temp_data_dir("adv-reg");
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::with_rate_limit(
        pool,
        test_config(dir.clone()),
        50,
        Duration::from_secs(60),
    ));
    let cookie = setup_authed_cookie(&app).await;

    // 1. Month-end schedule-anchored task does not drift (2026-01-31 + 3 months -> 2026-04-30)
    let month_end = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/maintenance/tasks")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(
                        json!({
                            "title": "Month-end check",
                            "schedule_type": "interval",
                            "interval_value": 1,
                            "interval_unit": "months",
                            "anchor_mode": "schedule",
                            "next_due_date": "2026-01-31"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let me_id = month_end["id"].as_str().unwrap();
    let me_comp = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/maintenance/tasks/{me_id}/complete"))
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(json!({ "completed_at": "2026-04-05" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(me_comp["task"]["next_due_date"], "2026-04-30");

    // 2. Daily task >1,000 days overdue lands strictly after completion date
    let overdue_daily = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/maintenance/tasks")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(
                        json!({
                            "title": "Daily check",
                            "schedule_type": "interval",
                            "interval_value": 1,
                            "interval_unit": "days",
                            "anchor_mode": "schedule",
                            "next_due_date": "2020-01-01"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let daily_id = overdue_daily["id"].as_str().unwrap();
    let daily_comp = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/maintenance/tasks/{daily_id}/complete"))
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(json!({ "completed_at": "2026-01-01" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(daily_comp["task"]["next_due_date"], "2026-01-02");

    // 3. Backdated completion does NOT rewind last_completed_at/next_due_date; deleting latest log recomputes last_completed_at
    let latest_comp = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/maintenance/tasks/{me_id}/complete"))
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(
                        json!({ "completed_at": "2026-06-15T12:00:00-05:00" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let latest_log_id = latest_comp["log"]["id"].as_str().unwrap().to_string();
    let expected_due = latest_comp["task"]["next_due_date"].as_str().unwrap().to_string();
    let expected_last = latest_comp["task"]["last_completed_at"].as_str().unwrap().to_string();
    assert!(expected_last.ends_with("+00:00"));

    // Log a forgotten earlier completion
    let backdated = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/maintenance/tasks/{me_id}/complete"))
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(json!({ "completed_at": "2026-02-10" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(backdated["task"]["next_due_date"], expected_due);
    assert_eq!(backdated["task"]["last_completed_at"], expected_last);

    // Deleting the latest log recomputes last_completed_at to 2026-04-05 (next newest)
    let del_log = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/maintenance/logs/{latest_log_id}"))
                .header(header::COOKIE, &cookie)
                .header("x-requested-with", "fetch")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_log.status(), StatusCode::OK);
    let after_del = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/maintenance/tasks/{me_id}"))
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert!(after_del["task"]["last_completed_at"]
        .as_str()
        .unwrap()
        .starts_with("2026-04-05"));

    // 4. Cross-floor mismatch rejected with 400; omitted floor_id auto-filled from room_id
    let f1 = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/floors")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(json!({ "name": "Floor 1" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let f2 = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/floors")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(json!({ "name": "Floor 2" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let f1_id = f1["id"].as_str().unwrap();
    let f2_id = f2["id"].as_str().unwrap();
    let room_f1 = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/floors/{f1_id}/rooms"))
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(
                        json!({ "name": "Kitchen", "x": 0, "y": 0, "width": 100, "height": 100 })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let room_f1_id = room_f1["id"].as_str().unwrap();

    // Mismatched floor + room -> 400
    let mismatch_proj = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/projects")
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-requested-with", "fetch")
                .body(Body::from(
                    json!({
                        "title": "Bad link",
                        "floor_id": f2_id,
                        "room_id": room_f1_id
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(mismatch_proj.status(), StatusCode::BAD_REQUEST);

    // Omitted floor_id auto-fills from room_id
    let autofill_task = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/maintenance/tasks")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-requested-with", "fetch")
                    .body(Body::from(
                        json!({
                            "title": "Range hood filter",
                            "schedule_type": "one_time",
                            "room_id": room_f1_id
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(autofill_task["floor_id"], f1_id);

    // 5. Overview respects ?today=YYYY-MM-DD query param
    let ov_before = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/overview?today=2025-12-01")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(ov_before["today"], "2025-12-01");
    assert_eq!(ov_before["maintenance"]["overdue_count"], 0);

    let ov_after = body_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .uri("/api/overview?today=2026-07-01")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(ov_after["today"], "2026-07-01");
    assert!(ov_after["maintenance"]["overdue_count"].as_i64().unwrap() >= 1);

    // 6. Backup import rejects bad date, empty title, and control chars in ID
    let b = "BADV";
    for bad_task in [
        json!({
            "id": "bad\r\nid",
            "title": "Valid",
            "description": "",
            "category": "general",
            "priority": "normal",
            "status": "active",
            "schedule_type": "one_time",
            "anchor_mode": "completion",
            "consumables_notes": "",
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z"
        }),
        json!({
            "id": "t-empty",
            "title": "   ",
            "description": "",
            "category": "general",
            "priority": "normal",
            "status": "active",
            "schedule_type": "one_time",
            "anchor_mode": "completion",
            "consumables_notes": "",
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z"
        }),
        json!({
            "id": "t-bad-date",
            "title": "Bad Date",
            "description": "",
            "category": "general",
            "priority": "normal",
            "status": "active",
            "schedule_type": "one_time",
            "anchor_mode": "completion",
            "next_due_date": "01/02/2026",
            "consumables_notes": "",
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z"
        }),
    ] {
        let payload = json!({
            "schema_version": 1,
            "exported_at": "2026-01-01T00:00:00Z",
            "panels": [],
            "breakers": [],
            "breaker_slots": [],
            "panel_accessories": [],
            "floors": [],
            "rooms": [],
            "fixtures": [],
            "maintenance_tasks": [bad_task]
        });
        let body = multipart_file_body(
            b,
            "bad.json",
            "application/json",
            payload.to_string().as_bytes(),
            &[],
        );
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/backup/import")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={b}"))
                    .header("x-requested-with", "fetch")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }

    let _ = std::fs::remove_dir_all(&dir);
}
