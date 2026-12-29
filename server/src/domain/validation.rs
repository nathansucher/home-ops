use crate::error::AppError;

pub const MAX_NAME_LEN: usize = 200;
pub const MAX_NOTES_LEN: usize = 10_000;
pub const MAX_URL_LEN: usize = 2048;
pub const MAX_POINTS_COUNT: usize = 256;
pub const MAX_COORD_ABS: f64 = 100_000.0;
pub const MAX_CHECKLIST_JSON_BYTES: usize = 64 * 1024;
pub const MAX_MAIN_AMPERAGE: i64 = 2000;

pub fn validate_hex_color(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() == 7
        && bytes[0] == b'#'
        && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
    {
        Ok(trimmed.to_string())
    } else {
        Err(AppError::BadRequest(
            "Color must be a 6-digit hex string like #3b82f6".to_string(),
        ))
    }
}

pub fn validate_max_len(val: &str, max: usize, field: &str) -> Result<(), AppError> {
    if val.len() > max {
        return Err(AppError::BadRequest(format!(
            "{field} must be at most {max} bytes"
        )));
    }
    Ok(())
}

pub fn validate_finite_coord(val: f64, field: &str) -> Result<(), AppError> {
    if !val.is_finite() || !(-MAX_COORD_ABS..=MAX_COORD_ABS).contains(&val) {
        return Err(AppError::BadRequest(format!(
            "{field} must be a finite number within +/-{MAX_COORD_ABS}"
        )));
    }
    Ok(())
}

pub fn validate_checklist_json(raw: &str) -> Result<(), AppError> {
    if raw.len() > MAX_CHECKLIST_JSON_BYTES {
        return Err(AppError::BadRequest(format!(
            "checklist_json exceeds maximum size of {MAX_CHECKLIST_JSON_BYTES} bytes"
        )));
    }
    serde_json::from_str::<serde_json::Value>(raw)
        .map_err(|_| AppError::BadRequest("checklist_json must be valid JSON".to_string()))?;
    Ok(())
}

pub fn escape_like(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

pub fn validate_optional_http_url(raw: &str, field: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    validate_max_len(trimmed, MAX_URL_LEN, field)?;
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| AppError::BadRequest(format!("{field} must be a valid http(s) URL")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::BadRequest(format!(
            "{field} must use http:// or https://"
        )));
    }
    if parsed.host_str().is_none() {
        return Err(AppError::BadRequest(format!(
            "{field} must be a valid http(s) URL"
        )));
    }
    Ok(trimmed.to_string())
}
