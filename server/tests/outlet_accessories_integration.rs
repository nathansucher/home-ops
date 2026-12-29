use std::path::PathBuf;

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

use home_breaker_panel::config::{Config, CookieSecureMode};
use home_breaker_panel::{build_router, db, AppState};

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

async fn body_json(resp: axum::response::Response) -> Value {
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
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
                    json!({ "username": "admin", "password": "strong-password-123" }).to_string(),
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

async fn api_json(
    app: &axum::Router,
    cookie: &str,
    method: Method,
    uri: &str,
    payload: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::COOKIE, cookie)
        .header("x-requested-with", "fetch");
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

fn multipart_backup_body(boundary: &str, filename: &str, content_type: &str, bytes: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: {content_type}\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

async fn create_panel_and_breakers(
    app: &axum::Router,
    cookie: &str,
) -> (String, String, String, String) {
    let (status, panel) = api_json(
        app,
        cookie,
        Method::POST,
        "/api/panels",
        Some(json!({
            "name": "Main Panel",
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

    let (status, b15) = api_json(
        app,
        cookie,
        Method::POST,
        &format!("/api/panels/{panel_id}/breakers"),
        Some(json!({
            "poles": 1,
            "amperage": 15,
            "circuit_voltage": "120V",
            "wire_gauge": "14 AWG",
            "label": "Bedroom Outlets",
            "slots": [
                { "slot_number": 1, "half_slot": "A" },
                { "slot_number": 1, "half_slot": "B" }
            ]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let breaker_15_id = b15["id"].as_str().unwrap().to_string();

    let (status, b20) = api_json(
        app,
        cookie,
        Method::POST,
        &format!("/api/panels/{panel_id}/breakers"),
        Some(json!({
            "poles": 1,
            "amperage": 20,
            "circuit_voltage": "120V",
            "wire_gauge": "12 AWG",
            "label": "Office Outlets",
            "slots": [
                { "slot_number": 2, "half_slot": "A" },
                { "slot_number": 2, "half_slot": "B" }
            ]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let breaker_20_id = b20["id"].as_str().unwrap().to_string();

    let (status, b240) = api_json(
        app,
        cookie,
        Method::POST,
        &format!("/api/panels/{panel_id}/breakers"),
        Some(json!({
            "poles": 2,
            "amperage": 30,
            "circuit_voltage": "240V",
            "wire_gauge": "10 AWG",
            "label": "Dryer",
            "slots": [
                { "slot_number": 5, "half_slot": "A" },
                { "slot_number": 5, "half_slot": "B" },
                { "slot_number": 7, "half_slot": "A" },
                { "slot_number": 7, "half_slot": "B" }
            ]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let breaker_240_id = b240["id"].as_str().unwrap().to_string();

    (panel_id, breaker_15_id, breaker_20_id, breaker_240_id)
}

#[tokio::test]
async fn catalog_crud_validation_and_fixture_type_guards() {
    let tmp = std::env::temp_dir().join(format!("hbp-acc-crud-{}", uuid::Uuid::new_v4()));
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::new(pool, test_config(tmp.clone())));
    let cookie = setup_authed_cookie(&app).await;

    // 1. Catalog returns 120V and 240V items
    let (status, catalog) = api_json(
        &app,
        &cookie,
        Method::GET,
        "/api/outlet-accessory-catalog",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let items = catalog.as_array().unwrap();
    assert!(items.iter().any(|i| i["voltage"] == 120 && i["key"] == "space_heater"));
    assert!(items.iter().any(|i| i["voltage"] == 240 && i["key"] == "electric_dryer_240v"));

    let (panel_id, b15_id, _b20_id, b240_id) = create_panel_and_breakers(&app, &cookie).await;

    let (status, floor) = api_json(
        &app,
        &cookie,
        Method::POST,
        "/api/floors",
        Some(json!({ "name": "1st Floor" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let floor_id = floor["id"].as_str().unwrap().to_string();

    // Create 120V outlet, GFCI outlet, 240V outlet, and a light fixture
    let (s, out_120) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(json!({
            "breaker_id": b15_id,
            "name": "South Wall Outlet",
            "fixture_type": "outlet",
            "x": 100.0,
            "y": 100.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let out_120_id = out_120["id"].as_str().unwrap().to_string();

    let (s, gfci) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(json!({
            "breaker_id": b15_id,
            "name": "Bath GFCI",
            "fixture_type": "gfci_outlet",
            "x": 150.0,
            "y": 100.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let gfci_id = gfci["id"].as_str().unwrap().to_string();

    let (s, out_240) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(json!({
            "breaker_id": b240_id,
            "name": "Dryer Receptacle",
            "fixture_type": "outlet_240v",
            "x": 200.0,
            "y": 100.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let out_240_id = out_240["id"].as_str().unwrap().to_string();

    let (s, light) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(json!({
            "breaker_id": b15_id,
            "name": "Hall Light",
            "fixture_type": "light",
            "x": 250.0,
            "y": 100.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let light_id = light["id"].as_str().unwrap().to_string();

    // 2. Add catalog items with default amps, overridden amps, quantity > 1, and custom item
    let (s, acc1) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{out_120_id}/accessories"),
        Some(json!({
            "catalog_key": "monitor",
            "quantity": 2
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    assert_eq!(acc1["name"], "Computer Monitor");
    assert_eq!(acc1["amps"], 0.5);
    assert_eq!(acc1["quantity"], 2);
    assert_eq!(acc1["voltage"], 120);
    let acc1_id = acc1["id"].as_str().unwrap().to_string();

    let (s, acc2) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{out_120_id}/accessories"),
        Some(json!({
            "catalog_key": null,
            "name": "3D Printer",
            "category": "office",
            "amps": 3.5,
            "quantity": 1,
            "notes": "Peak bed warm-up"
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    assert_eq!(acc2["amps"], 3.5);
    let acc2_id = acc2["id"].as_str().unwrap().to_string();

    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{gfci_id}/accessories"),
        Some(json!({
            "catalog_key": "cpap_machine",
            "amps": 1.0,
            "quantity": 1
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);

    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{out_240_id}/accessories"),
        Some(json!({
            "catalog_key": "electric_dryer_240v",
            "quantity": 1
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);

    // Check floor detail hydration: out_120 has 2 * 0.5 + 3.5 = 4.5A
    let (s, floor_detail) =
        api_json(&app, &cookie, Method::GET, &format!("/api/floors/{floor_id}"), None).await;
    assert_eq!(s, StatusCode::OK);
    let hydrated_120 = floor_detail["fixtures"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["id"] == out_120_id)
        .unwrap();
    assert_eq!(hydrated_120["total_load_amps"], 4.5);
    assert_eq!(hydrated_120["accessories"].as_array().unwrap().len(), 2);

    // 3. Rejections: non-outlet fixture, voltage mismatch, bad key, bad amps/qty, empty name
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{light_id}/accessories"),
        Some(json!({ "catalog_key": "floor_lamp_led", "quantity": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{out_120_id}/accessories"),
        Some(json!({ "catalog_key": "electric_dryer_240v", "quantity": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{out_240_id}/accessories"),
        Some(json!({ "catalog_key": "toaster", "quantity": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{out_120_id}/accessories"),
        Some(json!({ "catalog_key": "does_not_exist", "quantity": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    for bad_amps in [0.0, -1.0, 201.0] {
        let (s, _) = api_json(
            &app,
            &cookie,
            Method::POST,
            &format!("/api/fixtures/{out_120_id}/accessories"),
            Some(json!({ "name": "Bad", "amps": bad_amps, "quantity": 1 })),
        )
        .await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }

    for bad_qty in [0, 100] {
        let (s, _) = api_json(
            &app,
            &cookie,
            Method::POST,
            &format!("/api/fixtures/{out_120_id}/accessories"),
            Some(json!({ "name": "Bad", "amps": 1.0, "quantity": bad_qty })),
        )
        .await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }

    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{out_120_id}/accessories"),
        Some(json!({ "name": "   ", "amps": 1.0, "quantity": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // 4. Update and delete accessory, verify panel load updates
    let (s, updated) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/outlet-accessories/{acc1_id}"),
        Some(json!({
            "catalog_key": "monitor",
            "amps": 0.75,
            "quantity": 3
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(updated["amps"], 0.75);
    assert_eq!(updated["quantity"], 3);

    // b15_id now has: (0.75 * 3) + 3.5 + 1.0 + 0.5 (light fixture) = 7.25A
    let (s, panel_detail) =
        api_json(&app, &cookie, Method::GET, &format!("/api/panels/{panel_id}"), None).await;
    assert_eq!(s, StatusCode::OK);
    let b15_dto = panel_detail["breakers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == b15_id)
        .unwrap();
    assert_eq!(b15_dto["estimated_load_amps"], 7.25);
    assert_eq!(b15_dto["outlet_accessory_count"], 3);

    // 5. Fixture type guard while accessories exist
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/fixtures/{out_120_id}"),
        Some(json!({
            "breaker_id": b15_id,
            "name": "South Wall Outlet",
            "fixture_type": "light",
            "x": 100.0,
            "y": 100.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/fixtures/{out_120_id}"),
        Some(json!({
            "breaker_id": b15_id,
            "name": "South Wall Outlet",
            "fixture_type": "outlet_240v",
            "x": 100.0,
            "y": 100.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // Same-voltage change (outlet -> gfci_outlet) IS allowed while accessories exist
    let (s, converted) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/fixtures/{out_120_id}"),
        Some(json!({
            "breaker_id": b15_id,
            "name": "South Wall GFCI",
            "fixture_type": "gfci_outlet",
            "x": 100.0,
            "y": 100.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(converted["accessories"].as_array().unwrap().len(), 2);

    // Delete both accessories from out_120, then converting to light succeeds
    assert_eq!(
        api_json(
            &app,
            &cookie,
            Method::DELETE,
            &format!("/api/outlet-accessories/{acc1_id}"),
            None
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        api_json(
            &app,
            &cookie,
            Method::DELETE,
            &format!("/api/outlet-accessories/{acc2_id}"),
            None
        )
        .await
        .0,
        StatusCode::OK
    );

    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/fixtures/{out_120_id}"),
        Some(json!({
            "breaker_id": b15_id,
            "name": "Converted Light",
            "fixture_type": "light",
            "x": 100.0,
            "y": 100.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    // Enforce MAX_ACCESSORIES_PER_OUTLET (50)
    for idx in 0..50 {
        let (s, _) = api_json(
            &app,
            &cookie,
            Method::POST,
            &format!("/api/fixtures/{gfci_id}/accessories"),
            Some(json!({ "name": format!("Item {idx}"), "amps": 0.1, "quantity": 1 })),
        )
        .await;
        if idx < 49 {
            assert_eq!(s, StatusCode::CREATED);
        } else {
            // gfci already had 1 item (cpap), so the 50th new item (51st total) is rejected
            assert_eq!(s, StatusCode::BAD_REQUEST);
        }
    }

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn circuit_load_warnings_reassignment_cascade_search_and_backup() {
    let tmp = std::env::temp_dir().join(format!("hbp-acc-calc-{}", uuid::Uuid::new_v4()));
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::new(pool, test_config(tmp.clone())));
    let cookie = setup_authed_cookie(&app).await;

    let (panel_id, b15_id, b20_id, _b240_id) = create_panel_and_breakers(&app, &cookie).await;

    let (s, floor) = api_json(
        &app,
        &cookie,
        Method::POST,
        "/api/floors",
        Some(json!({ "name": "Basement" })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let floor_id = floor["id"].as_str().unwrap().to_string();

    let (s, outlet) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(json!({
            "breaker_id": b15_id,
            "name": "Desk Outlet",
            "fixture_type": "outlet",
            "x": 80.0,
            "y": 80.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let outlet_id = outlet["id"].as_str().unwrap().to_string();

    // Exact 80% on 15A breaker (12.0A) -> no load warning
    let (s, load_item) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{outlet_id}/accessories"),
        Some(json!({
            "name": "Continuous Load",
            "amps": 12.0,
            "quantity": 1
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let load_item_id = load_item["id"].as_str().unwrap().to_string();

    let (s, p_detail) =
        api_json(&app, &cookie, Method::GET, &format!("/api/panels/{panel_id}"), None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(!p_detail["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["code"] == "circuit_high_load" || w["code"] == "circuit_overload"));

    // >80% and <=100% (12.5A Space Heater) -> circuit_high_load
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/outlet-accessories/{load_item_id}"),
        Some(json!({
            "catalog_key": "space_heater",
            "quantity": 1
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    let (_, p_detail) =
        api_json(&app, &cookie, Method::GET, &format!("/api/panels/{panel_id}"), None).await;
    let warnings = p_detail["warnings"].as_array().unwrap();
    assert!(warnings
        .iter()
        .any(|w| w["code"] == "circuit_high_load" && w["breaker_id"] == b15_id));
    assert!(!warnings
        .iter()
        .any(|w| w["code"] == "circuit_overload" && w["breaker_id"] == b15_id));

    // >100% (add 3.5A = 16.0A on 15A breaker) -> circuit_overload only
    let (s, extra_item) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{outlet_id}/accessories"),
        Some(json!({
            "catalog_key": "desktop_pc",
            "quantity": 1
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let _extra_item_id = extra_item["id"].as_str().unwrap().to_string();

    let (_, p_detail) =
        api_json(&app, &cookie, Method::GET, &format!("/api/panels/{panel_id}"), None).await;
    let warnings = p_detail["warnings"].as_array().unwrap();
    assert!(warnings
        .iter()
        .any(|w| w["code"] == "circuit_overload" && w["breaker_id"] == b15_id));
    assert!(!warnings
        .iter()
        .any(|w| w["code"] == "circuit_high_load" && w["breaker_id"] == b15_id));

    // GET /api/breakers/{id}/loads breakdown
    let (s, loads_dto) = api_json(
        &app,
        &cookie,
        Method::GET,
        &format!("/api/breakers/{b15_id}/loads"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(loads_dto["estimated_load_amps"], 16.0);
    assert_eq!(loads_dto["outlet_accessory_count"], 2);
    assert_eq!(loads_dto["fixtures"].as_array().unwrap().len(), 1);
    assert_eq!(
        loads_dto["fixtures"][0]["accessories"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    // Search finds outlet by attached accessory name
    let (s, search_res) = api_json(
        &app,
        &cookie,
        Method::GET,
        "/api/search?q=space%20heater",
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert!(search_res["fixtures"]
        .as_array()
        .unwrap()
        .iter()
        .any(|f| f["id"] == outlet_id));

    // Reassign outlet to 20A breaker (16.0A <= 80% of 20A) -> shifts load from b15 to b20
    let (s, reassigned) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/fixtures/{outlet_id}"),
        Some(json!({
            "breaker_id": b20_id,
            "name": "Desk Outlet",
            "fixture_type": "outlet",
            "x": 80.0,
            "y": 80.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(reassigned["accessories"].as_array().unwrap().len(), 2);

    let (_, p_detail) =
        api_json(&app, &cookie, Method::GET, &format!("/api/panels/{panel_id}"), None).await;
    let b15_after = p_detail["breakers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == b15_id)
        .unwrap();
    let b20_after = p_detail["breakers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == b20_id)
        .unwrap();
    assert_eq!(b15_after["estimated_load_amps"], 0.0);
    assert_eq!(b20_after["estimated_load_amps"], 16.0);

    // Backup export JSON includes outlet_accessories and round-trips cleanly
    let export_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/backup/export?format=json")
                .header(header::COOKIE, &cookie)
                .header("x-requested-with", "fetch")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(export_resp.status(), StatusCode::OK);
    let backup_bytes = export_resp.into_body().collect().await.unwrap().to_bytes();
    let backup_doc: Value = serde_json::from_slice(&backup_bytes).unwrap();
    assert_eq!(backup_doc["outlet_accessories"].as_array().unwrap().len(), 2);

    // Invalid backup (voltage mismatch in outlet_accessories) is rejected
    let mut bad_doc = backup_doc.clone();
    bad_doc["outlet_accessories"][0]["voltage"] = json!(240);
    let boundary = "hbpaccbad";
    let bad_body = multipart_backup_body(
        boundary,
        "bad.json",
        "application/json",
        serde_json::to_vec(&bad_doc).unwrap().as_slice(),
    );
    let bad_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/backup/import")
                .header(header::COOKIE, &cookie)
                .header("x-requested-with", "fetch")
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(bad_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

    // Legacy v1 JSON backup without outlet_accessories imports cleanly
    let mut legacy_doc = backup_doc.clone();
    legacy_doc.as_object_mut().unwrap().remove("outlet_accessories");
    let legacy_body = multipart_backup_body(
        "hbpacclegacy",
        "legacy.json",
        "application/json",
        serde_json::to_vec(&legacy_doc).unwrap().as_slice(),
    );
    let legacy_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/backup/import")
                .header(header::COOKIE, &cookie)
                .header("x-requested-with", "fetch")
                .header(
                    header::CONTENT_TYPE,
                    "multipart/form-data; boundary=hbpacclegacy",
                )
                .body(Body::from(legacy_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(legacy_resp.status(), StatusCode::OK);
    let legacy_counts = body_json(legacy_resp).await;
    assert_eq!(legacy_counts["counts"]["outlet_accessories"], 0);

    // Full backup restore brings outlet_accessories back
    let full_body = multipart_backup_body(
        "hbpaccfull",
        "full.json",
        "application/json",
        &backup_bytes,
    );
    let full_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/backup/import")
                .header(header::COOKIE, &cookie)
                .header("x-requested-with", "fetch")
                .header(
                    header::CONTENT_TYPE,
                    "multipart/form-data; boundary=hbpaccfull",
                )
                .body(Body::from(full_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(full_resp.status(), StatusCode::OK);
    let full_counts = body_json(full_resp).await;
    assert_eq!(full_counts["counts"]["outlet_accessories"], 2);

    // Deleting the outlet fixture cascades and zeroes breaker load
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::DELETE,
        &format!("/api/fixtures/{outlet_id}"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    let (_, p_detail) =
        api_json(&app, &cookie, Method::GET, &format!("/api/panels/{panel_id}"), None).await;
    let b20_zero = p_detail["breakers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == b20_id)
        .unwrap();
    assert_eq!(b20_zero["estimated_load_amps"], 0.0);
    assert_eq!(b20_zero["outlet_accessory_count"], 0);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn fractional_thresholds_blank_guards_voltage_warnings_and_api_edge_cases() {
    let tmp = std::env::temp_dir().join(format!("hbp-acc-edge-{}", uuid::Uuid::new_v4()));
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::new(pool, test_config(tmp.clone())));
    let cookie = setup_authed_cookie(&app).await;

    let (panel_id, b15_id, b20_id, b240_id) = create_panel_and_breakers(&app, &cookie).await;

    // Create a blank filler plate on slot 3
    let (s, blank) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/panels/{panel_id}/breakers"),
        Some(json!({
            "poles": 1,
            "device_role": "blank",
            "label": "Filler",
            "slots": [
                { "slot_number": 3, "half_slot": "A" },
                { "slot_number": 3, "half_slot": "B" }
            ]
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let blank_id = blank["id"].as_str().unwrap().to_string();

    let (s, floor) = api_json(
        &app,
        &cookie,
        Method::POST,
        "/api/floors",
        Some(json!({ "name": "Main" })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let floor_id = floor["id"].as_str().unwrap().to_string();

    // Reject linking fixture to blank filler plate
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(json!({
            "breaker_id": blank_id,
            "name": "Bad Blank Link",
            "fixture_type": "outlet",
            "x": 50.0,
            "y": 50.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // Create 120V outlet on b15 (15A) and 240V outlet on b15 (mismatch!) + 120V outlet on b240 (mismatch!)
    let (s, out1) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(json!({
            "breaker_id": b15_id,
            "name": "Fractional High Outlet",
            "fixture_type": "outlet",
            "x": 100.0,
            "y": 100.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let out1_id = out1["id"].as_str().unwrap().to_string();

    // Reject changing b15 to blank while out1 is linked
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/breakers/{b15_id}"),
        Some(json!({
            "poles": 1,
            "device_role": "blank",
            "label": "Bedroom Outlets",
            "slots": [
                { "slot_number": 1, "half_slot": "A" },
                { "slot_number": 1, "half_slot": "B" }
            ]
        })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let (s, out2) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(json!({
            "breaker_id": b20_id,
            "name": "Mismatched 240V on 120V",
            "fixture_type": "outlet_240v",
            "x": 140.0,
            "y": 100.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let _out2_id = out2["id"].as_str().unwrap().to_string();

    let (s, out3) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(json!({
            "breaker_id": b240_id,
            "name": "Mismatched 120V on 240V",
            "fixture_type": "outlet",
            "x": 180.0,
            "y": 100.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let _out3_id = out3["id"].as_str().unwrap().to_string();

    // API edge cases on POST/PUT/DELETE
    // Explicit voltage mismatch
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{out1_id}/accessories"),
        Some(json!({ "name": "Bad Voltage", "amps": 1.0, "voltage": 240, "quantity": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // Invalid category
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{out1_id}/accessories"),
        Some(json!({ "name": "Bad Cat", "category": "bogus", "amps": 1.0, "quantity": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // 404 on non-existent accessory update/delete
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        "/api/outlet-accessories/nonexistent",
        Some(json!({ "name": "X", "amps": 1.0, "quantity": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::DELETE,
        "/api/outlet-accessories/nonexistent",
        None,
    )
    .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Create 12.02A custom item -> warning must show 12.02A & 81%, not 12.0A / 80%
    let (s, acc) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{out1_id}/accessories"),
        Some(json!({ "name": "Precision Load", "amps": 12.02, "quantity": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let acc_id = acc["id"].as_str().unwrap().to_string();

    // Clearing custom item name on PUT is rejected
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/outlet-accessories/{acc_id}"),
        Some(json!({ "name": "   ", "amps": 12.02, "quantity": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let (_, p_detail) =
        api_json(&app, &cookie, Method::GET, &format!("/api/panels/{panel_id}"), None).await;
    let warnings = p_detail["warnings"].as_array().unwrap();

    let high_msg = warnings
        .iter()
        .find(|w| w["code"] == "circuit_high_load" && w["breaker_id"] == b15_id)
        .unwrap()["message"]
        .as_str()
        .unwrap();
    assert!(high_msg.contains("12.02A"));
    assert!(high_msg.contains("(81%)"));
    assert!(!high_msg.contains("(80%)"));

    // Voltage mismatch warnings appear on b20 (240V outlet on 120V 1-pole) and b240 (120V outlet on 240V)
    assert!(warnings
        .iter()
        .any(|w| w["code"] == "fixture_voltage_mismatch" && w["breaker_id"] == b20_id));
    assert!(warnings
        .iter()
        .any(|w| w["code"] == "fixture_voltage_mismatch" && w["breaker_id"] == b240_id));

    // Update to 15.04A -> warning must show 15.04A & 101%, not 15.0A / 100%
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/outlet-accessories/{acc_id}"),
        Some(json!({ "name": "Precision Load", "amps": 15.04, "quantity": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    let (_, p_detail) =
        api_json(&app, &cookie, Method::GET, &format!("/api/panels/{panel_id}"), None).await;
    let over_msg = p_detail["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["code"] == "circuit_overload" && w["breaker_id"] == b15_id)
        .unwrap()["message"]
        .as_str()
        .unwrap();
    assert!(over_msg.contains("15.04A"));
    assert!(over_msg.contains("101%"));
    assert!(!over_msg.contains("100%"));

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn zip_backup_negative_cases_and_upgrade_cutover_revert_preserve_outlet_loads() {
    let tmp = std::env::temp_dir().join(format!("hbp-acc-upgz-{}", uuid::Uuid::new_v4()));
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::new(pool, test_config(tmp.clone())));
    let cookie = setup_authed_cookie(&app).await;

    let (source_panel_id, b15_id, b20_id, b240_id) =
        create_panel_and_breakers(&app, &cookie).await;

    let (s, floor) = api_json(
        &app,
        &cookie,
        Method::POST,
        "/api/floors",
        Some(json!({ "name": "1st Floor" })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let floor_id = floor["id"].as_str().unwrap().to_string();

    let (s, outlet) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(json!({
            "breaker_id": b15_id,
            "name": "Kitchen Outlet",
            "fixture_type": "outlet",
            "x": 100.0,
            "y": 100.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let outlet_id = outlet["id"].as_str().unwrap().to_string();

    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{outlet_id}/accessories"),
        Some(json!({ "catalog_key": "toaster", "quantity": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);

    // 1. Create upgrade plan + planned target panel + move mapping
    let (s, upgrade) = api_json(
        &app,
        &cookie,
        Method::POST,
        "/api/upgrades",
        Some(json!({
            "name": "200A Panel Upgrade",
            "source_panel_id": source_panel_id,
            "target_panel": {
                "name": "New 200A Panel",
                "bus_type": "main_breaker",
                "breaker_style": "toggle",
                "column_layout": "odd_even",
                "phase_layout": "alternating_rows",
                "total_slots": 40,
                "main_amperage": 200
            }
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let upgrade_id = upgrade["id"].as_str().unwrap().to_string();
    let target_panel_id = upgrade["target_panel"]["id"].as_str().unwrap().to_string();

    let (s, target_breaker) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/panels/{target_panel_id}/breakers"),
        Some(json!({
            "poles": 1,
            "amperage": 20,
            "circuit_voltage": "120V",
            "wire_gauge": "12 AWG",
            "label": "New Kitchen Circuit",
            "slots": [
                { "slot_number": 1, "half_slot": "A" },
                { "slot_number": 1, "half_slot": "B" }
            ]
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let target_breaker_id = target_breaker["id"].as_str().unwrap().to_string();

    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/upgrades/{upgrade_id}/mappings"),
        Some(json!({
            "mappings": [
                {
                    "source_breaker_id": b15_id,
                    "target_breaker_id": target_breaker_id,
                    "action": "move",
                    "cutover_notes": "Move outlet"
                },
                {
                    "source_breaker_id": b20_id,
                    "target_breaker_id": null,
                    "action": "retire",
                    "cutover_notes": "Retired"
                },
                {
                    "source_breaker_id": b240_id,
                    "target_breaker_id": null,
                    "action": "retire",
                    "cutover_notes": "Retired"
                }
            ]
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    // Mark upgrade ready and execute cutover
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/upgrades/{upgrade_id}"),
        Some(json!({ "name": "200A Panel Upgrade", "status": "ready" })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/upgrades/{upgrade_id}/cutover"),
        Some(json!({})),
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    // Load now appears on target panel's breaker
    let (_, target_detail) = api_json(
        &app,
        &cookie,
        Method::GET,
        &format!("/api/panels/{target_panel_id}"),
        None,
    )
    .await;
    let tb = target_detail["breakers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == target_breaker_id)
        .unwrap();
    assert_eq!(tb["estimated_load_amps"], 10.0);
    assert_eq!(tb["outlet_accessory_count"], 1);

    // Revert cutover -> load moves back to source panel's breaker
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/upgrades/{upgrade_id}/revert"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    let (_, source_detail) = api_json(
        &app,
        &cookie,
        Method::GET,
        &format!("/api/panels/{source_panel_id}"),
        None,
    )
    .await;
    let sb = source_detail["breakers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == b15_id)
        .unwrap();
    assert_eq!(sb["estimated_load_amps"], 10.0);
    assert_eq!(sb["outlet_accessory_count"], 1);

    // 2. ZIP backup round-trip
    let zip_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/backup/export?format=zip")
                .header(header::COOKIE, &cookie)
                .header("x-requested-with", "fetch")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(zip_resp.status(), StatusCode::OK);
    let zip_bytes = zip_resp.into_body().collect().await.unwrap().to_bytes();

    let zip_import_body = multipart_backup_body("hbpzipacc", "backup.zip", "application/zip", &zip_bytes);
    let zip_import_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/backup/import")
                .header(header::COOKIE, &cookie)
                .header("x-requested-with", "fetch")
                .header(header::CONTENT_TYPE, "multipart/form-data; boundary=hbpzipacc")
                .body(Body::from(zip_import_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(zip_import_resp.status(), StatusCode::OK);
    let zip_counts = body_json(zip_import_resp).await;
    assert_eq!(zip_counts["counts"]["outlet_accessories"], 1);

    // 3. Negative JSON backup validation cases
    let json_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/backup/export?format=json")
                .header(header::COOKIE, &cookie)
                .header("x-requested-with", "fetch")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let json_bytes = json_resp.into_body().collect().await.unwrap().to_bytes();
    let base_doc: Value = serde_json::from_slice(&json_bytes).unwrap();

    // Known catalog_key with wrong voltage on 120V outlet
    let mut bad_cat_key = base_doc.clone();
    bad_cat_key["outlet_accessories"][0]["catalog_key"] = json!("electric_dryer_240v");
    let mut bad_cat = base_doc.clone();
    bad_cat["outlet_accessories"][0]["category"] = json!("unknown_cat");
    let mut bad_amps = base_doc.clone();
    bad_amps["outlet_accessories"][0]["amps"] = json!(0.0);
    let mut bad_qty = base_doc.clone();
    bad_qty["outlet_accessories"][0]["quantity"] = json!(100);
    let mut bad_name = base_doc.clone();
    bad_name["outlet_accessories"][0]["name"] = json!("   ");
    let mut dup_id = base_doc.clone();
    let first_acc = dup_id["outlet_accessories"][0].clone();
    dup_id["outlet_accessories"].as_array_mut().unwrap().push(first_acc);
    let mut missing_fx = base_doc.clone();
    missing_fx["outlet_accessories"][0]["fixture_id"] = json!("missing-fx");
    let mut non_outlet_fx = base_doc.clone();
    non_outlet_fx["fixtures"][0]["fixture_type"] = json!("light");

    for bad_doc in [
        bad_cat_key,
        bad_cat,
        bad_amps,
        bad_qty,
        bad_name,
        dup_id,
        missing_fx,
        non_outlet_fx,
    ] {
        let body = multipart_backup_body(
            "hbpneg",
            "bad.json",
            "application/json",
            serde_json::to_vec(&bad_doc).unwrap().as_slice(),
        );
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/backup/import")
                    .header(header::COOKIE, &cookie)
                    .header("x-requested-with", "fetch")
                    .header(header::CONTENT_TYPE, "multipart/form-data; boundary=hbpneg")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn light_fixtures_included_switches_excluded_and_furnace_blower_in_catalog() {
    let tmp = std::env::temp_dir().join(format!("hbp-light-load-{}", uuid::Uuid::new_v4()));
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::new(pool, test_config(tmp.clone())));
    let cookie = setup_authed_cookie(&app).await;

    // Catalog includes 120V furnace_blower and 240V air_handler_240v
    let (status, catalog) = api_json(
        &app,
        &cookie,
        Method::GET,
        "/api/outlet-accessory-catalog",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let items = catalog.as_array().unwrap();
    assert!(items
        .iter()
        .any(|i| i["key"] == "furnace_blower" && i["voltage"] == 120));
    assert!(items
        .iter()
        .any(|i| i["key"] == "air_handler_240v" && i["voltage"] == 240));

    let (panel_id, b15_id, _b20_id, _b240_id) = create_panel_and_breakers(&app, &cookie).await;

    let (status, floor) = api_json(
        &app,
        &cookie,
        Method::POST,
        "/api/floors",
        Some(json!({ "name": "Basement" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let floor_id = floor["id"].as_str().unwrap().to_string();

    // Create 2 light fixtures, 2 switches, and 1 outlet with furnace_blower on b15
    for name in ["Recessed Light 1", "Recessed Light 2"] {
        let (s, _) = api_json(
            &app,
            &cookie,
            Method::POST,
            &format!("/api/floors/{floor_id}/fixtures"),
            Some(json!({
                "breaker_id": b15_id,
                "name": name,
                "fixture_type": "light",
                "x": 100.0,
                "y": 100.0
            })),
        )
        .await;
        assert_eq!(s, StatusCode::CREATED);
    }

    for name in ["Hall Switch 1", "Hall Switch 2"] {
        let (s, _) = api_json(
            &app,
            &cookie,
            Method::POST,
            &format!("/api/floors/{floor_id}/fixtures"),
            Some(json!({
                "breaker_id": b15_id,
                "name": name,
                "fixture_type": "switch",
                "x": 150.0,
                "y": 100.0
            })),
        )
        .await;
        assert_eq!(s, StatusCode::CREATED);
    }

    let (s, outlet) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(json!({
            "breaker_id": b15_id,
            "name": "Utility Outlet",
            "fixture_type": "outlet",
            "x": 200.0,
            "y": 100.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let outlet_id = outlet["id"].as_str().unwrap().to_string();

    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{outlet_id}/accessories"),
        Some(json!({
            "catalog_key": "furnace_blower",
            "quantity": 1,
            "notes": ""
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);

    // Expected total: 8.0A (furnace_blower) + 2 * 0.5A (lights) + 0.0A (switches) = 9.0A
    let (s, panel_detail) =
        api_json(&app, &cookie, Method::GET, &format!("/api/panels/{panel_id}"), None).await;
    assert_eq!(s, StatusCode::OK);
    let b15_dto = panel_detail["breakers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == b15_id)
        .unwrap();
    assert_eq!(b15_dto["estimated_load_amps"], 9.0);

    let (s, loads_dto) = api_json(
        &app,
        &cookie,
        Method::GET,
        &format!("/api/breakers/{b15_id}/loads"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(loads_dto["estimated_load_amps"], 9.0);
    let load_fixtures = loads_dto["fixtures"].as_array().unwrap();
    let light_fx = load_fixtures
        .iter()
        .find(|f| f["fixture_type"] == "light")
        .unwrap();
    assert_eq!(light_fx["total_load_amps"], 0.5);
    let switch_fx = load_fixtures
        .iter()
        .find(|f| f["fixture_type"] == "switch")
        .unwrap();
    assert_eq!(switch_fx["total_load_amps"], 0.0);

    let (s, floor_detail) =
        api_json(&app, &cookie, Method::GET, &format!("/api/floors/{floor_id}"), None).await;
    assert_eq!(s, StatusCode::OK);
    let floor_fixtures = floor_detail["fixtures"].as_array().unwrap();
    assert_eq!(
        floor_fixtures
            .iter()
            .find(|f| f["fixture_type"] == "light")
            .unwrap()["total_load_amps"],
        0.5
    );
    assert_eq!(
        floor_fixtures
            .iter()
            .find(|f| f["fixture_type"] == "switch")
            .unwrap()["total_load_amps"],
        0.0
    );

    // Switches can also have 120V loads attached (e.g., dishwasher switch)
    let switch_id = switch_fx["fixture_id"].as_str().unwrap();
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{switch_id}/accessories"),
        Some(json!({
            "catalog_key": "dishwasher_plug",
            "quantity": 1,
            "notes": "Hardwired dishwasher switch"
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);

    let (s, loads_after_switch) = api_json(
        &app,
        &cookie,
        Method::GET,
        &format!("/api/breakers/{b15_id}/loads"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(loads_after_switch["estimated_load_amps"], 19.0);
    let updated_switch = loads_after_switch["fixtures"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["fixture_id"] == switch_id)
        .unwrap();
    assert_eq!(updated_switch["total_load_amps"], 10.0);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn duty_cycle_loads_overview_and_backup_compatibility() {
    let tmp = std::env::temp_dir().join(format!("hbp-acc-duty-{}", uuid::Uuid::new_v4()));
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::new(pool, test_config(tmp.clone())));
    let cookie = setup_authed_cookie(&app).await;

    // 1. Catalog exposes default_duty_cycle
    let (s, catalog) = api_json(&app, &cookie, Method::GET, "/api/outlet-accessory-catalog", None).await;
    assert_eq!(s, StatusCode::OK);
    let items = catalog.as_array().unwrap();
    assert_eq!(
        items.iter().find(|i| i["key"] == "electric_kettle").unwrap()["default_duty_cycle"],
        "temporary"
    );
    assert_eq!(
        items.iter().find(|i| i["key"] == "refrigerator").unwrap()["default_duty_cycle"],
        "intermittent"
    );
    assert_eq!(
        items.iter().find(|i| i["key"] == "space_heater").unwrap()["default_duty_cycle"],
        "continuous"
    );

    let (panel_id, b15_id, b20_id, _b240_id) = create_panel_and_breakers(&app, &cookie).await;
    let (s, floor) = api_json(
        &app,
        &cookie,
        Method::POST,
        "/api/floors",
        Some(json!({ "name": "Main Floor" })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let floor_id = floor["id"].as_str().unwrap().to_string();

    let (s, bath_outlet) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(json!({
            "breaker_id": b15_id,
            "name": "Bath Outlet",
            "fixture_type": "outlet",
            "x": 50.0,
            "y": 50.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let bath_outlet_id = bath_outlet["id"].as_str().unwrap().to_string();

    // Invalid duty cycle rejected (including empty string)
    for bad_dc in ["sometimes", ""] {
        let (s, _) = api_json(
            &app,
            &cookie,
            Method::POST,
            &format!("/api/fixtures/{bath_outlet_id}/accessories"),
            Some(json!({
                "name": "Bad Duty",
                "amps": 1.0,
                "quantity": 1,
                "duty_cycle": bad_dc
            })),
        )
        .await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }

    // PUT omitting duty_cycle preserves existing custom accessory duty_cycle
    let (s, custom_temp) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{bath_outlet_id}/accessories"),
        Some(json!({
            "name": "Heat Gun",
            "amps": 2.0,
            "quantity": 1,
            "duty_cycle": "temporary"
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let custom_temp_id = custom_temp["id"].as_str().unwrap().to_string();
    let (s, custom_updated) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/outlet-accessories/{custom_temp_id}"),
        Some(json!({
            "name": "Heat Gun Updated",
            "amps": 2.5,
            "quantity": 1
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(custom_updated["duty_cycle"], "temporary");
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::DELETE,
        &format!("/api/outlet-accessories/{custom_temp_id}"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    // 2. 15A circuit with 12.5A temporary kettle -> zero warnings
    let (s, kettle) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{bath_outlet_id}/accessories"),
        Some(json!({ "catalog_key": "electric_kettle", "quantity": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    assert_eq!(kettle["duty_cycle"], "temporary");
    let kettle_id = kettle["id"].as_str().unwrap().to_string();

    let (_, p_detail) = api_json(&app, &cookie, Method::GET, &format!("/api/panels/{panel_id}"), None).await;
    assert!(!p_detail["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["breaker_id"] == b15_id && (w["code"] == "circuit_high_load" || w["code"] == "circuit_overload")));

    // 15A hair dryer (temporary) on 15A circuit -> still zero warnings
    let (s, dryer) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/outlet-accessories/{kettle_id}"),
        Some(json!({ "catalog_key": "hair_dryer", "quantity": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(dryer["duty_cycle"], "temporary");
    let (_, p_detail) = api_json(&app, &cookie, Method::GET, &format!("/api/panels/{panel_id}"), None).await;
    assert!(!p_detail["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["breaker_id"] == b15_id && (w["code"] == "circuit_high_load" || w["code"] == "circuit_overload")));

    // 3. 20A kitchen circuit: toaster (10A) + microwave (10A) + kettle (12.5A) all temporary
    //    -> estimated_load_amps = 12.5, connected_peak_amps = 32.5, not overloaded in panel or overview
    let (s, kitchen_outlet) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/floors/{floor_id}/fixtures"),
        Some(json!({
            "breaker_id": b20_id,
            "name": "Kitchen Counter",
            "fixture_type": "outlet",
            "x": 120.0,
            "y": 50.0
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let kitchen_outlet_id = kitchen_outlet["id"].as_str().unwrap().to_string();

    for key in ["toaster", "microwave", "electric_kettle"] {
        let (s, _) = api_json(
            &app,
            &cookie,
            Method::POST,
            &format!("/api/fixtures/{kitchen_outlet_id}/accessories"),
            Some(json!({ "catalog_key": key, "quantity": 1 })),
        )
        .await;
        assert_eq!(s, StatusCode::CREATED);
    }

    let (s, loads_b20) = api_json(&app, &cookie, Method::GET, &format!("/api/breakers/{b20_id}/loads"), None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(loads_b20["estimated_load_amps"], 12.5);
    assert_eq!(loads_b20["max_temporary_amps"], 12.5);
    assert_eq!(loads_b20["temporary_load_amps"], 32.5);
    assert_eq!(loads_b20["connected_peak_amps"], 32.5);
    assert_eq!(loads_b20["continuous_load_amps"], 0.0);

    let (s, p_detail_b20) = api_json(&app, &cookie, Method::GET, &format!("/api/panels/{panel_id}"), None).await;
    assert_eq!(s, StatusCode::OK);
    let b20_dto = p_detail_b20["breakers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == b20_id)
        .unwrap();
    assert_eq!(b20_dto["max_temporary_amps"], 12.5);

    let (s, ov) = api_json(&app, &cookie, Method::GET, "/api/overview", None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(!ov["electrical"]["overloaded_breakers"]
        .as_array()
        .unwrap()
        .iter()
        .any(|b| b["breaker_id"] == b20_id));

    // 4. Mixed continuous + intermittent on 15A circuit: 8A cont + 6A int -> 14A operating, 16A NEC design -> circuit_high_load
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/outlet-accessories/{kettle_id}"),
        Some(json!({ "name": "Server Load", "amps": 8.0, "quantity": 1, "duty_cycle": "continuous" })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/fixtures/{bath_outlet_id}/accessories"),
        Some(json!({ "name": "Pump", "amps": 6.0, "quantity": 1, "duty_cycle": "intermittent" })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);

    let (s, loads_b15) = api_json(&app, &cookie, Method::GET, &format!("/api/breakers/{b15_id}/loads"), None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(loads_b15["estimated_load_amps"], 14.0);
    assert_eq!(loads_b15["continuous_load_amps"], 8.0);
    assert_eq!(loads_b15["intermittent_load_amps"], 6.0);
    assert_eq!(loads_b15["nec_design_amps"], 16.0);

    let (_, p_detail) = api_json(&app, &cookie, Method::GET, &format!("/api/panels/{panel_id}"), None).await;
    let b15_warnings: Vec<_> = p_detail["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|w| w["breaker_id"] == b15_id && (w["code"] == "circuit_high_load" || w["code"] == "circuit_overload"))
        .collect();
    assert_eq!(b15_warnings.len(), 1);
    assert_eq!(b15_warnings[0]["code"], "circuit_high_load");

    // 5. Backup export/restore preserves duty_cycle, rejects invalid, and defaults legacy backups
    let (s, exported) = api_json(&app, &cookie, Method::GET, "/api/backup/export?format=json", None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(exported["outlet_accessories"]
        .as_array()
        .unwrap()
        .iter()
        .any(|a| a["duty_cycle"] == "temporary"));

    for bad_dc in ["bogus", "   "] {
        let mut bad_backup = exported.clone();
        bad_backup["outlet_accessories"][0]["duty_cycle"] = json!(bad_dc);
        let bad_boundary = "hbpdutybad";
        let bad_body = multipart_backup_body(
            bad_boundary,
            "bad-duty.json",
            "application/json",
            serde_json::to_vec(&bad_backup).unwrap().as_slice(),
        );
        let bad_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/backup/import")
                    .header(header::COOKIE, &cookie)
                    .header("x-requested-with", "fetch")
                    .header(
                        header::CONTENT_TYPE,
                        format!("multipart/form-data; boundary={bad_boundary}"),
                    )
                    .body(Body::from(bad_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
    }

    let mut legacy_backup = exported.clone();
    for item in legacy_backup["outlet_accessories"].as_array_mut().unwrap() {
        item.as_object_mut().unwrap().remove("duty_cycle");
    }
    let leg_boundary = "hbpdutylegacy";
    let leg_body = multipart_backup_body(
        leg_boundary,
        "legacy-duty.json",
        "application/json",
        serde_json::to_vec(&legacy_backup).unwrap().as_slice(),
    );
    let leg_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/backup/import")
                .header(header::COOKIE, &cookie)
                .header("x-requested-with", "fetch")
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={leg_boundary}"),
                )
                .body(Body::from(leg_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(leg_resp.status(), StatusCode::OK);

    let (s, restored_b20) = api_json(&app, &cookie, Method::GET, &format!("/api/breakers/{b20_id}/loads"), None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(restored_b20["estimated_load_amps"], 12.5);
    assert_eq!(restored_b20["connected_peak_amps"], 32.5);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn planned_upgrade_panel_projects_loads_warnings_and_respects_mapping_modes() {
    let tmp = std::env::temp_dir().join(format!("hbp-acc-proj-{}", uuid::Uuid::new_v4()));
    let pool = db::init_memory_pool().await.unwrap();
    let app = build_router(AppState::new(pool, test_config(tmp.clone())));
    let cookie = setup_authed_cookie(&app).await;

    // Source panel with 6 breakers for move, merge (2->1), split (1->2), and retire
    let (s, src_panel) = api_json(
        &app,
        &cookie,
        Method::POST,
        "/api/panels",
        Some(json!({
            "name": "Existing Panel",
            "bus_type": "main_breaker",
            "breaker_style": "toggle",
            "column_layout": "odd_even",
            "phase_layout": "alternating_rows",
            "total_slots": 20,
            "main_amperage": 100
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let src_panel_id = src_panel["id"].as_str().unwrap().to_string();

    let add_breaker = |panel_id: &str, slot: i64, amps: i64, poles: i64, voltage: &str, label: &str| {
        let slots = if poles == 2 {
            json!([
                { "slot_number": slot, "half_slot": "A" },
                { "slot_number": slot, "half_slot": "B" },
                { "slot_number": slot + 2, "half_slot": "A" },
                { "slot_number": slot + 2, "half_slot": "B" }
            ])
        } else {
            json!([
                { "slot_number": slot, "half_slot": "A" },
                { "slot_number": slot, "half_slot": "B" }
            ])
        };
        let body = json!({
            "poles": poles,
            "amperage": amps,
            "circuit_voltage": voltage,
            "wire_gauge": if amps >= 30 { "10 AWG" } else if amps >= 20 { "12 AWG" } else { "14 AWG" },
            "label": label,
            "slots": slots
        });
        let pid = panel_id.to_string();
        let app = app.clone();
        let cookie = cookie.clone();
        async move {
            let (status, dto) = api_json(&app, &cookie, Method::POST, &format!("/api/panels/{pid}/breakers"), Some(body)).await;
            assert_eq!(status, StatusCode::CREATED, "breaker creation failed: {dto}");
            dto["id"].as_str().unwrap().to_string()
        }
    };

    let src_move = add_breaker(&src_panel_id, 1, 20, 1, "120V", "Move Source").await;
    let src_merge_a = add_breaker(&src_panel_id, 3, 20, 1, "120V", "Merge A").await;
    let src_merge_b = add_breaker(&src_panel_id, 5, 20, 1, "120V", "Merge B").await;
    let src_split = add_breaker(&src_panel_id, 7, 20, 1, "120V", "Split Source").await;
    let src_retire = add_breaker(&src_panel_id, 9, 15, 1, "120V", "Retire Source").await;
    let src_240 = add_breaker(&src_panel_id, 2, 30, 2, "240V", "240V Dryer").await;

    let (s, floor) = api_json(&app, &cookie, Method::POST, "/api/floors", Some(json!({ "name": "Main" }))).await;
    assert_eq!(s, StatusCode::CREATED);
    let floor_id = floor["id"].as_str().unwrap().to_string();

    let add_fixture = |breaker_id: &str, name: &str, ftype: &str, x: f64| {
        let body = json!({
            "breaker_id": breaker_id,
            "name": name,
            "fixture_type": ftype,
            "x": x,
            "y": 50.0
        });
        let fid = floor_id.clone();
        let app = app.clone();
        let cookie = cookie.clone();
        async move {
            let (status, dto) = api_json(&app, &cookie, Method::POST, &format!("/api/floors/{fid}/fixtures"), Some(body)).await;
            assert_eq!(status, StatusCode::CREATED, "fixture creation failed: {dto}");
            dto["id"].as_str().unwrap().to_string()
        }
    };

    let add_acc = |fixture_id: &str, name: &str, amps: f64, qty: i64, duty: &str| {
        let body = json!({
            "name": name,
            "category": "other",
            "amps": amps,
            "quantity": qty,
            "duty_cycle": duty
        });
        let fxid = fixture_id.to_string();
        let app = app.clone();
        let cookie = cookie.clone();
        async move {
            let (status, dto) = api_json(&app, &cookie, Method::POST, &format!("/api/fixtures/{fxid}/accessories"), Some(body)).await;
            assert_eq!(status, StatusCode::CREATED, "accessory creation failed: {dto}");
        }
    };

    // Move source: 1 light (0.5A continuous) + 1 outlet w/ 10A continuous + 4A intermittent + 2x 3A temporary
    // -> continuous=10.5, intermittent=4.0, temporary=6.0, max_temporary=3.0 (single-unit!),
    //    estimated=17.5, nec_design=20.13 (10.5*1.25 + 4 + 3 = 20.125), connected_peak=20.5
    let fx_move_outlet = add_fixture(&src_move, "Move Outlet", "outlet", 10.0).await;
    add_fixture(&src_move, "Move Light", "light", 20.0).await;
    add_acc(&fx_move_outlet, "Space Heater", 10.0, 1, "continuous").await;
    add_acc(&fx_move_outlet, "Fridge", 4.0, 1, "intermittent").await;
    add_acc(&fx_move_outlet, "Small Tool", 3.0, 2, "temporary").await;

    // Merge sources: temporary 10A x2 (total 20A, single-unit 10A) + temporary 12A x1 (total 12A, single-unit 12A)
    // -> temporary=32.0, max_temporary=12.0, estimated=12.0, connected_peak=32.0
    let fx_merge_a = add_fixture(&src_merge_a, "Merge Outlet A", "outlet", 30.0).await;
    add_acc(&fx_merge_a, "Toaster", 10.0, 2, "temporary").await;
    let fx_merge_b = add_fixture(&src_merge_b, "Merge Outlet B", "outlet", 40.0).await;
    add_acc(&fx_merge_b, "Kettle", 12.0, 1, "temporary").await;

    // Split source: two fixtures with distinct continuous loads
    let fx_split_1 = add_fixture(&src_split, "Split Outlet 1", "outlet", 50.0).await;
    add_acc(&fx_split_1, "TV", 2.5, 1, "continuous").await;
    let fx_split_2 = add_fixture(&src_split, "Split Outlet 2", "outlet", 60.0).await;
    add_acc(&fx_split_2, "Workstation", 5.5, 1, "continuous").await;

    // Retire source: should contribute 0A when retired
    let fx_retire = add_fixture(&src_retire, "Retired Outlet", "outlet", 70.0).await;
    add_acc(&fx_retire, "Old Lamp", 1.5, 1, "continuous").await;

    // 240V outlet mapped onto a 1-pole 120V target breaker to verify fixture_voltage_mismatch warning
    add_fixture(&src_240, "Dryer Receptacle", "outlet_240v", 80.0).await;

    // Create upgrade plan
    let (s, upgrade) = api_json(
        &app,
        &cookie,
        Method::POST,
        "/api/upgrades",
        Some(json!({
            "name": "Upgrade Load Proj",
            "source_panel_id": src_panel_id,
            "target_panel": {
                "name": "Planned 200A",
                "bus_type": "main_breaker",
                "breaker_style": "toggle",
                "column_layout": "odd_even",
                "phase_layout": "alternating_rows",
                "total_slots": 40,
                "main_amperage": 200
            }
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    let upgrade_id = upgrade["id"].as_str().unwrap().to_string();
    let tgt_panel_id = upgrade["target_panel"]["id"].as_str().unwrap().to_string();

    // Target move breaker is 15A so 17.5A projected load triggers circuit_overload
    let tgt_move = add_breaker(&tgt_panel_id, 1, 15, 1, "120V", "Target Move").await;
    let tgt_merge = add_breaker(&tgt_panel_id, 3, 20, 1, "120V", "Target Merge").await;
    let tgt_split_1 = add_breaker(&tgt_panel_id, 5, 20, 1, "120V", "Target Split 1").await;
    let tgt_split_2 = add_breaker(&tgt_panel_id, 7, 20, 1, "120V", "Target Split 2").await;
    let tgt_240_wrong = add_breaker(&tgt_panel_id, 9, 20, 1, "120V", "Target Wrong 1P").await;

    // Map circuits (split initially has no overrides)
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/upgrades/{upgrade_id}/mappings"),
        Some(json!({
            "mappings": [
                { "source_breaker_id": src_move, "target_breaker_id": tgt_move, "action": "move", "cutover_notes": "" },
                { "source_breaker_id": src_merge_a, "target_breaker_id": tgt_merge, "action": "merge", "cutover_notes": "" },
                { "source_breaker_id": src_merge_b, "target_breaker_id": tgt_merge, "action": "merge", "cutover_notes": "" },
                { "source_breaker_id": src_split, "target_breaker_id": tgt_split_1, "action": "split", "cutover_notes": "" },
                { "source_breaker_id": src_split, "target_breaker_id": tgt_split_2, "action": "split", "cutover_notes": "" },
                { "source_breaker_id": src_retire, "target_breaker_id": null, "action": "retire", "cutover_notes": "" },
                { "source_breaker_id": src_240, "target_breaker_id": tgt_240_wrong, "action": "move", "cutover_notes": "" }
            ]
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    let find_breaker = |panel: &Value, id: &str| {
        panel["breakers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|b| b["id"] == id)
            .unwrap()
            .clone()
    };

    // 1. Move (1->1) + Merge (2->1) + Split before overrides + Warnings via upgrade & panel endpoints
    let (s, upg_detail) = api_json(&app, &cookie, Method::GET, &format!("/api/upgrades/{upgrade_id}"), None).await;
    assert_eq!(s, StatusCode::OK);
    let (s, tgt_panel_dto) = api_json(&app, &cookie, Method::GET, &format!("/api/panels/{tgt_panel_id}"), None).await;
    assert_eq!(s, StatusCode::OK);

    for panel_dto in [&upg_detail["target_panel"], &tgt_panel_dto] {
        let bm = find_breaker(panel_dto, &tgt_move);
        assert_eq!(bm["continuous_load_amps"], 10.5);
        assert_eq!(bm["intermittent_load_amps"], 4.0);
        assert_eq!(bm["temporary_load_amps"], 6.0);
        assert_eq!(bm["max_temporary_amps"], 3.0);
        assert_eq!(bm["estimated_load_amps"], 17.5);
        assert_eq!(bm["nec_design_amps"], 20.13);
        assert_eq!(bm["connected_peak_amps"], 20.5);
        assert_eq!(bm["outlet_accessory_count"], 3);
        assert_eq!(bm["linked_fixture_count"], 2);

        let bg = find_breaker(panel_dto, &tgt_merge);
        assert_eq!(bg["temporary_load_amps"], 32.0);
        assert_eq!(bg["max_temporary_amps"], 12.0);
        assert_eq!(bg["estimated_load_amps"], 12.0);
        assert_eq!(bg["connected_peak_amps"], 32.0);
        assert_eq!(bg["outlet_accessory_count"], 2);
        assert_eq!(bg["linked_fixture_count"], 2);

        // Split targets show 0A before fixture overrides are assigned
        assert_eq!(find_breaker(panel_dto, &tgt_split_1)["estimated_load_amps"], 0.0);
        assert_eq!(find_breaker(panel_dto, &tgt_split_2)["estimated_load_amps"], 0.0);

        let warnings = panel_dto["warnings"].as_array().unwrap();
        assert!(
            warnings.iter().any(|w| w["code"] == "circuit_overload" && w["breaker_id"] == tgt_move),
            "expected circuit_overload warning on planned move breaker: {warnings:?}"
        );
        assert!(
            warnings.iter().any(|w| w["code"] == "fixture_voltage_mismatch" && w["breaker_id"] == tgt_240_wrong),
            "expected fixture_voltage_mismatch warning on planned 1P breaker: {warnings:?}"
        );
    }

    // Check GET /api/breakers/{id}/loads for move & merge targets
    let (s, move_loads) = api_json(&app, &cookie, Method::GET, &format!("/api/breakers/{tgt_move}/loads"), None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(move_loads["continuous_load_amps"], 10.5);
    assert_eq!(move_loads["intermittent_load_amps"], 4.0);
    assert_eq!(move_loads["temporary_load_amps"], 6.0);
    assert_eq!(move_loads["max_temporary_amps"], 3.0);
    assert_eq!(move_loads["estimated_load_amps"], 17.5);
    assert_eq!(move_loads["nec_design_amps"], 20.13);
    assert_eq!(move_loads["connected_peak_amps"], 20.5);
    assert_eq!(move_loads["outlet_accessory_count"], 3);
    assert_eq!(move_loads["fixtures"].as_array().unwrap().len(), 2);

    let (s, merge_loads) = api_json(&app, &cookie, Method::GET, &format!("/api/breakers/{tgt_merge}/loads"), None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(merge_loads["temporary_load_amps"], 32.0);
    assert_eq!(merge_loads["max_temporary_amps"], 12.0);
    assert_eq!(merge_loads["estimated_load_amps"], 12.0);
    assert_eq!(merge_loads["connected_peak_amps"], 32.0);
    assert_eq!(merge_loads["fixtures"].as_array().unwrap().len(), 2);

    // 2. Overview must NOT include overloaded breakers from a planned panel
    let (s, overview) = api_json(&app, &cookie, Method::GET, "/api/overview", None).await;
    assert_eq!(s, StatusCode::OK);
    let over = overview["electrical"]["overloaded_breakers"].as_array().unwrap();
    assert!(
        over.iter().all(|b| b["panel_id"] != tgt_panel_id),
        "planned panel breaker should not appear in overview overloads: {over:?}"
    );

    // 3. Assign split fixture overrides -> loads appear on respective target breakers
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/upgrades/{upgrade_id}/fixture-overrides"),
        Some(json!({
            "overrides": [
                { "fixture_id": fx_split_1, "target_breaker_id": tgt_split_1 },
                { "fixture_id": fx_split_2, "target_breaker_id": tgt_split_2 }
            ]
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    let (_, tgt_after_ov) = api_json(&app, &cookie, Method::GET, &format!("/api/panels/{tgt_panel_id}"), None).await;
    assert_eq!(find_breaker(&tgt_after_ov, &tgt_split_1)["estimated_load_amps"], 2.5);
    assert_eq!(find_breaker(&tgt_after_ov, &tgt_split_2)["estimated_load_amps"], 5.5);

    let (s, split1_loads) = api_json(&app, &cookie, Method::GET, &format!("/api/breakers/{tgt_split_1}/loads"), None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(split1_loads["estimated_load_amps"], 2.5);
    assert_eq!(split1_loads["fixtures"][0]["fixture_id"], fx_split_1);

    // Remove tgt_split_2 from split mapping (change back to move -> tgt_split_1)
    // Stale override for fx_split_2 -> tgt_split_2 must NOT leak load onto tgt_split_2
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/upgrades/{upgrade_id}/mappings"),
        Some(json!({
            "mappings": [
                { "source_breaker_id": src_split, "target_breaker_id": tgt_split_1, "action": "move", "cutover_notes": "" }
            ]
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    let (_, tgt_after_unsplit) = api_json(&app, &cookie, Method::GET, &format!("/api/panels/{tgt_panel_id}"), None).await;
    assert_eq!(find_breaker(&tgt_after_unsplit, &tgt_split_1)["estimated_load_amps"], 8.0);
    assert_eq!(find_breaker(&tgt_after_unsplit, &tgt_split_2)["estimated_load_amps"], 0.0);

    // Re-add split mapping to verify stale override case specifically
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/upgrades/{upgrade_id}/mappings"),
        Some(json!({
            "mappings": [
                { "source_breaker_id": src_split, "target_breaker_id": tgt_split_1, "action": "split", "cutover_notes": "" },
                { "source_breaker_id": src_split, "target_breaker_id": tgt_split_2, "action": "split", "cutover_notes": "" }
            ]
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    // Point override for fx_split_2 at tgt_move (an unrelated target breaker) -> must be ignored
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/upgrades/{upgrade_id}/fixture-overrides"),
        Some(json!({
            "overrides": [
                { "fixture_id": fx_split_2, "target_breaker_id": tgt_move }
            ]
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    let (_, tgt_stale_ov) = api_json(&app, &cookie, Method::GET, &format!("/api/panels/{tgt_panel_id}"), None).await;
    assert_eq!(find_breaker(&tgt_stale_ov, &tgt_move)["estimated_load_amps"], 17.5);
    assert_eq!(find_breaker(&tgt_stale_ov, &tgt_split_2)["estimated_load_amps"], 0.0);

    // Restore valid split override for cutover
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/upgrades/{upgrade_id}/fixture-overrides"),
        Some(json!({
            "overrides": [
                { "fixture_id": fx_split_2, "target_breaker_id": tgt_split_2 }
            ]
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    // 4. Cutover preserves exact loads (no double-counting); revert restores projected loads
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/upgrades/{upgrade_id}"),
        Some(json!({ "name": "Upgrade Load Proj", "status": "ready" })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/upgrades/{upgrade_id}/cutover"),
        Some(json!({})),
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    let (_, active_tgt) = api_json(&app, &cookie, Method::GET, &format!("/api/panels/{tgt_panel_id}"), None).await;
    assert_eq!(active_tgt["status"], "active");
    assert_eq!(find_breaker(&active_tgt, &tgt_move)["estimated_load_amps"], 17.5);
    assert_eq!(find_breaker(&active_tgt, &tgt_merge)["max_temporary_amps"], 12.0);
    assert_eq!(find_breaker(&active_tgt, &tgt_split_1)["estimated_load_amps"], 2.5);
    assert_eq!(find_breaker(&active_tgt, &tgt_split_2)["estimated_load_amps"], 5.5);

    let (s, _) = api_json(
        &app,
        &cookie,
        Method::POST,
        &format!("/api/upgrades/{upgrade_id}/revert"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    let (_, reverted_tgt) = api_json(&app, &cookie, Method::GET, &format!("/api/panels/{tgt_panel_id}"), None).await;
    assert_eq!(reverted_tgt["status"], "planned");
    assert_eq!(find_breaker(&reverted_tgt, &tgt_move)["estimated_load_amps"], 17.5);
    let (_, reverted_src) = api_json(&app, &cookie, Method::GET, &format!("/api/panels/{src_panel_id}"), None).await;
    assert_eq!(find_breaker(&reverted_src, &src_move)["estimated_load_amps"], 17.5);

    // 5. Cancelling the upgrade clears projected loads on the planned target panel
    let (s, _) = api_json(
        &app,
        &cookie,
        Method::PUT,
        &format!("/api/upgrades/{upgrade_id}"),
        Some(json!({ "name": "Upgrade Load Proj", "status": "cancelled" })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    let (_, cancelled_tgt) = api_json(&app, &cookie, Method::GET, &format!("/api/panels/{tgt_panel_id}"), None).await;
    assert_eq!(find_breaker(&cancelled_tgt, &tgt_move)["estimated_load_amps"], 0.0);
    assert_eq!(find_breaker(&cancelled_tgt, &tgt_move)["linked_fixture_count"], 0);
    assert_eq!(find_breaker(&cancelled_tgt, &tgt_merge)["estimated_load_amps"], 0.0);
    assert_eq!(cancelled_tgt["warnings"].as_array().unwrap().len(), 0);

    let (s, cancelled_loads) = api_json(&app, &cookie, Method::GET, &format!("/api/breakers/{tgt_move}/loads"), None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(cancelled_loads["estimated_load_amps"], 0.0);
    assert_eq!(cancelled_loads["fixtures"].as_array().unwrap().len(), 0);

    let _ = std::fs::remove_dir_all(&tmp);
}
