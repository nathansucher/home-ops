use std::error::Error as StdError;
use std::fmt;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

use chrono::{DateTime, Days, Duration as ChronoDuration, Utc};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue};
use serde::Serialize;
use serde_json::json;
use sqlx::{FromRow, SqlitePool};
use tokio::sync::Mutex;
use tokio::task::JoinSet;

use crate::error::AppError;

pub const VALID_CHANNEL_TYPES: &[&str] = &["ntfy", "pushover", "discord", "slack", "webhook"];

#[derive(Debug, Clone, FromRow)]
pub struct NotificationChannelRow {
    pub id: String,
    pub name: String,
    pub channel_type: String,
    pub endpoint_url: String,
    pub auth_token: String,
    pub user_key: String,
    pub is_enabled: i64,
    pub notify_overdue: i64,
    pub notify_due_soon_days: i64,
    pub notify_warranty_days: i64,
    pub notify_low_stock: i64,
    pub digest_interval_hours: i64,
    pub last_sent_at: Option<String>,
    pub last_status: String,
    pub last_error: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DigestCounts {
    pub overdue_tasks: i64,
    pub due_soon_tasks: i64,
    pub expiring_warranties: i64,
    pub low_stock_consumables: i64,
}

#[derive(Debug, Clone)]
pub struct DigestPayload {
    pub title: String,
    pub message: String,
    pub generated_at: String,
    pub counts: DigestCounts,
}

#[derive(Debug, FromRow)]
struct CountRow {
    count: i64,
}

#[derive(Debug, FromRow)]
struct NamedDateRow {
    name: String,
    date: Option<String>,
}

#[derive(Debug, FromRow)]
struct ConsumableAlertRow {
    name: String,
    quantity_on_hand: i64,
    reorder_threshold: i64,
}

#[derive(Debug, Serialize)]
pub struct DigestRunSummary {
    pub channels_checked: usize,
    pub channels_sent: usize,
    pub channels_skipped: usize,
    pub channels_failed: usize,
}

pub fn is_blocked_notification_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_link_local()
                || v4.octets()[0] == 0
                || v4 == Ipv4Addr::new(100, 100, 100, 200)
                || v4 == Ipv4Addr::new(168, 63, 129, 16)
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_blocked_notification_ip(IpAddr::V4(mapped));
            }
            if let Some(compat) = v6.to_ipv4()
                && is_blocked_notification_ip(IpAddr::V4(compat))
            {
                return true;
            }
            let segs = v6.segments();
            // NAT64 well-known prefix (64:ff9b::/96, RFC 6052): check embedded IPv4.
            if segs[0] == 0x0064
                && segs[1] == 0xff9b
                && segs[2] == 0
                && segs[3] == 0
                && segs[4] == 0
                && segs[5] == 0
            {
                let embedded = Ipv4Addr::new(
                    (segs[6] >> 8) as u8,
                    segs[6] as u8,
                    (segs[7] >> 8) as u8,
                    segs[7] as u8,
                );
                return is_blocked_notification_ip(IpAddr::V4(embedded));
            }
            // IPv4-translated prefix (::ffff:0:0:0/96, RFC 2765): check embedded IPv4.
            if segs[0] == 0
                && segs[1] == 0
                && segs[2] == 0
                && segs[3] == 0
                && segs[4] == 0xffff
                && segs[5] == 0
            {
                let embedded = Ipv4Addr::new(
                    (segs[6] >> 8) as u8,
                    segs[6] as u8,
                    (segs[7] >> 8) as u8,
                    segs[7] as u8,
                );
                return is_blocked_notification_ip(IpAddr::V4(embedded));
            }
            // Block NAT64 local-use (64:ff9b:1::/48, RFC 8215), IPv6 loopback (::1),
            // unspecified (::), link-local (fe80::/10), and AWS IPv6 IMDS (fd00:ec2::254).
            let is_nat64_local = segs[0] == 0x0064 && segs[1] == 0xff9b && segs[2] == 0x0001;
            let aws_imds = Ipv6Addr::new(0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254);
            is_nat64_local
                || v6.is_loopback()
                || v6.is_unspecified()
                || (segs[0] & 0xffc0) == 0xfe80
                || v6 == aws_imds
        }
    }
}

#[derive(Debug)]
struct BlockedAddressError;

impl fmt::Display for BlockedAddressError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Resolved address is not allowed for notifications")
    }
}

impl StdError for BlockedAddressError {}

pub struct SafeDnsResolver;

impl Resolve for SafeDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await?
                .collect();
            for addr in &addrs {
                if is_blocked_notification_ip(addr.ip()) {
                    return Err(Box::new(BlockedAddressError)
                        as Box<dyn std::error::Error + Send + Sync>);
                }
            }
            Ok(Box::new(addrs.into_iter()) as Addrs)
        })
    }
}

pub fn validate_notification_url(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 500 {
        return Err(AppError::BadRequest(
            "Notification endpoint URL is required and must be at most 500 characters".to_string(),
        ));
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| AppError::BadRequest("Invalid notification endpoint URL".to_string()))?;

    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err(AppError::BadRequest(
            "Notification endpoint URL must use http:// or https://".to_string(),
        ));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::BadRequest(
            "Notification endpoint URL must not contain embedded credentials".to_string(),
        ));
    }
    let Some(host_str) = parsed.host_str() else {
        return Err(AppError::BadRequest(
            "Notification endpoint URL must include a host".to_string(),
        ));
    };
    let host_lower = host_str
        .trim_matches(['[', ']'])
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host_lower == "localhost" || host_lower.ends_with(".localhost") {
        return Err(AppError::BadRequest(
            "Loopback endpoints are not allowed".to_string(),
        ));
    }
    if host_lower == "metadata.google.internal" || host_lower == "metadata.goog" {
        return Err(AppError::BadRequest(
            "Cloud metadata endpoints are not allowed".to_string(),
        ));
    }
    if let Ok(ip) = host_lower.parse::<IpAddr>()
        && is_blocked_notification_ip(ip)
    {
        return Err(AppError::BadRequest(
            "Loopback, link-local, unspecified, and metadata IP addresses are not allowed"
                .to_string(),
        ));
    }

    Ok(trimmed.to_string())
}

fn truncate_chars(msg: &str, max_chars: usize) -> String {
    let mut chars = msg.chars();
    let collected: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{collected}...")
    } else {
        collected
    }
}

fn truncate_err(msg: &str) -> String {
    truncate_chars(msg, 300)
}

pub async fn build_digest(
    pool: &SqlitePool,
    channel: &NotificationChannelRow,
) -> Result<Option<DigestPayload>, AppError> {
    let today_date = Utc::now().date_naive();
    let today = today_date.format("%Y-%m-%d").to_string();

    let mut sections: Vec<String> = Vec::new();
    let mut overdue_count = 0i64;
    let mut due_soon_count = 0i64;
    let mut warranty_count = 0i64;
    let mut low_stock_count = 0i64;

    if channel.notify_overdue != 0 {
        overdue_count = sqlx::query_as::<_, CountRow>(
            "SELECT COUNT(*) AS count FROM maintenance_tasks WHERE status = 'active' AND next_due_date IS NOT NULL AND next_due_date < ?",
        )
        .bind(&today)
        .fetch_one(pool)
        .await?
        .count;

        if overdue_count > 0 {
            let items = sqlx::query_as::<_, NamedDateRow>(
                "SELECT title AS name, next_due_date AS date FROM maintenance_tasks WHERE status = 'active' AND next_due_date IS NOT NULL AND next_due_date < ? ORDER BY next_due_date ASC LIMIT 5",
            )
            .bind(&today)
            .fetch_all(pool)
            .await?;
            let lines: Vec<String> = items
                .into_iter()
                .map(|r| format!("- {} (due {})", r.name, r.date.unwrap_or_default()))
                .collect();
            sections.push(format!("Overdue Maintenance ({overdue_count}):\n{}", lines.join("\n")));
        }
    }

    if channel.notify_due_soon_days > 0 {
        let cutoff = today_date
            .checked_add_days(Days::new(channel.notify_due_soon_days as u64))
            .unwrap_or(today_date)
            .format("%Y-%m-%d")
            .to_string();
        due_soon_count = sqlx::query_as::<_, CountRow>(
            "SELECT COUNT(*) AS count FROM maintenance_tasks WHERE status = 'active' AND next_due_date IS NOT NULL AND next_due_date >= ? AND next_due_date <= ?",
        )
        .bind(&today)
        .bind(&cutoff)
        .fetch_one(pool)
        .await?
        .count;

        if due_soon_count > 0 {
            let items = sqlx::query_as::<_, NamedDateRow>(
                "SELECT title AS name, next_due_date AS date FROM maintenance_tasks WHERE status = 'active' AND next_due_date IS NOT NULL AND next_due_date >= ? AND next_due_date <= ? ORDER BY next_due_date ASC LIMIT 5",
            )
            .bind(&today)
            .bind(&cutoff)
            .fetch_all(pool)
            .await?;
            let lines: Vec<String> = items
                .into_iter()
                .map(|r| format!("- {} (due {})", r.name, r.date.unwrap_or_default()))
                .collect();
            sections.push(format!(
                "Due Soon within {}d ({due_soon_count}):\n{}",
                channel.notify_due_soon_days,
                lines.join("\n")
            ));
        }
    }

    if channel.notify_warranty_days > 0 {
        let cutoff = today_date
            .checked_add_days(Days::new(channel.notify_warranty_days as u64))
            .unwrap_or(today_date)
            .format("%Y-%m-%d")
            .to_string();
        warranty_count = sqlx::query_as::<_, CountRow>(
            "SELECT COUNT(*) AS count FROM assets WHERE status != 'retired' AND warranty_expires_date IS NOT NULL AND warranty_expires_date >= ? AND warranty_expires_date <= ?",
        )
        .bind(&today)
        .bind(&cutoff)
        .fetch_one(pool)
        .await?
        .count;

        if warranty_count > 0 {
            let items = sqlx::query_as::<_, NamedDateRow>(
                "SELECT name, warranty_expires_date AS date FROM assets WHERE status != 'retired' AND warranty_expires_date IS NOT NULL AND warranty_expires_date >= ? AND warranty_expires_date <= ? ORDER BY warranty_expires_date ASC LIMIT 5",
            )
            .bind(&today)
            .bind(&cutoff)
            .fetch_all(pool)
            .await?;
            let lines: Vec<String> = items
                .into_iter()
                .map(|r| format!("- {} (expires {})", r.name, r.date.unwrap_or_default()))
                .collect();
            sections.push(format!(
                "Expiring Warranties within {}d ({warranty_count}):\n{}",
                channel.notify_warranty_days,
                lines.join("\n")
            ));
        }
    }

    if channel.notify_low_stock != 0 {
        low_stock_count = sqlx::query_as::<_, CountRow>(
            "SELECT COUNT(*) AS count FROM consumables WHERE quantity_on_hand <= reorder_threshold",
        )
        .fetch_one(pool)
        .await?
        .count;

        if low_stock_count > 0 {
            let items = sqlx::query_as::<_, ConsumableAlertRow>(
                "SELECT name, quantity_on_hand, reorder_threshold FROM consumables WHERE quantity_on_hand <= reorder_threshold ORDER BY quantity_on_hand ASC, LOWER(name) ASC LIMIT 5",
            )
            .fetch_all(pool)
            .await?;
            let lines: Vec<String> = items
                .into_iter()
                .map(|r| {
                    format!(
                        "- {} ({} on hand, reorder at {})",
                        r.name, r.quantity_on_hand, r.reorder_threshold
                    )
                })
                .collect();
            sections.push(format!(
                "Low-Stock Consumables ({low_stock_count}):\n{}",
                lines.join("\n")
            ));
        }
    }

    if sections.is_empty() {
        return Ok(None);
    }

    let total = overdue_count + due_soon_count + warranty_count + low_stock_count;
    Ok(Some(DigestPayload {
        title: format!("Home Ops Digest ({total} items)"),
        message: sections.join("\n\n"),
        generated_at: Utc::now().to_rfc3339(),
        counts: DigestCounts {
            overdue_tasks: overdue_count,
            due_soon_tasks: due_soon_count,
            expiring_warranties: warranty_count,
            low_stock_consumables: low_stock_count,
        },
    }))
}

fn sanitize_reqwest_error(err: &reqwest::Error) -> String {
    let mut source: Option<&(dyn StdError + 'static)> = err.source();
    while let Some(current) = source {
        if current.is::<BlockedAddressError>() {
            return "HTTP request blocked: destination address is not allowed".to_string();
        }
        source = current.source();
    }

    if err.is_timeout() {
        "HTTP request timed out".to_string()
    } else if err.is_redirect() {
        "HTTP redirects are not allowed".to_string()
    } else if err.is_connect() {
        "HTTP connection failed".to_string()
    } else if err.is_body() || err.is_decode() {
        "HTTP response error".to_string()
    } else {
        "HTTP request failed".to_string()
    }
}

pub async fn send_channel_notification(
    client: &reqwest::Client,
    channel: &NotificationChannelRow,
    digest: &DigestPayload,
) -> Result<(), String> {
    // Re-validate at send time to block pre-existing DB rows pointing at disallowed endpoints.
    validate_notification_url(&channel.endpoint_url)
        .map_err(|_| "Notification endpoint URL is not allowed".to_string())?;
    send_channel_notification_inner(client, channel, digest).await
}

async fn send_channel_notification_inner(
    client: &reqwest::Client,
    channel: &NotificationChannelRow,
    digest: &DigestPayload,
) -> Result<(), String> {
    let mut headers = HeaderMap::new();
    let req = match channel.channel_type.as_str() {
        "ntfy" => {
            if let Ok(val) = HeaderValue::from_str(&digest.title) {
                headers.insert("Title", val);
            }
            if !channel.auth_token.is_empty()
                && let Ok(val) = HeaderValue::from_str(&format!("Bearer {}", channel.auth_token))
            {
                headers.insert(AUTHORIZATION, val);
            }
            headers.insert(CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
            client
                .post(&channel.endpoint_url)
                .headers(headers)
                .body(digest.message.clone())
        }
        "pushover" => {
            let body = json!({
                "token": channel.auth_token,
                "user": channel.user_key,
                "title": digest.title,
                "message": digest.message,
            });
            client.post(&channel.endpoint_url).json(&body)
        }
        "discord" => {
            let content = truncate_chars(
                &format!("**{}**\n{}", digest.title, digest.message),
                1950,
            );
            client
                .post(&channel.endpoint_url)
                .json(&json!({ "content": content }))
        }
        "slack" => {
            let text = format!("*{}*\n{}", digest.title, digest.message);
            client
                .post(&channel.endpoint_url)
                .json(&json!({ "text": text }))
        }
        _ => {
            if !channel.auth_token.is_empty()
                && let Ok(val) = HeaderValue::from_str(&format!("Bearer {}", channel.auth_token))
            {
                headers.insert(AUTHORIZATION, val);
            }
            let body = json!({
                "event": "home_ops_digest",
                "title": digest.title,
                "message": digest.message,
                "generated_at": digest.generated_at,
                "counts": digest.counts,
            });
            client
                .post(&channel.endpoint_url)
                .headers(headers)
                .json(&body)
        }
    };

    let resp = req
        .send()
        .await
        .map_err(|e| sanitize_reqwest_error(&e))?;

    let status = resp.status();
    if status.is_success() {
        Ok(())
    } else {
        Err(format!("Endpoint returned HTTP {}", status.as_u16()))
    }
}

pub async fn record_channel_result(
    pool: &SqlitePool,
    channel_id: &str,
    result: &Result<(), String>,
    update_last_sent: bool,
) {
    let now = Utc::now().to_rfc3339();
    match result {
        Ok(()) => {
            if update_last_sent {
                let _ = sqlx::query(
                    "UPDATE notification_channels SET last_sent_at = ?, last_status = 'ok', last_error = '', updated_at = ? WHERE id = ?",
                )
                .bind(&now)
                .bind(&now)
                .bind(channel_id)
                .execute(pool)
                .await;
            } else {
                let _ = sqlx::query(
                    "UPDATE notification_channels SET last_status = 'ok', last_error = '', updated_at = ? WHERE id = ?",
                )
                .bind(&now)
                .bind(channel_id)
                .execute(pool)
                .await;
            }
        }
        Err(err) => {
            let clean = truncate_err(err);
            let _ = sqlx::query(
                "UPDATE notification_channels SET last_status = 'error', last_error = ?, updated_at = ? WHERE id = ?",
            )
            .bind(&clean)
            .bind(&now)
            .bind(channel_id)
            .execute(pool)
            .await;
        }
    }
}

pub async fn run_due_digests(
    pool: &SqlitePool,
    client: &reqwest::Client,
    digest_lock: &Mutex<()>,
    force_all: bool,
) -> DigestRunSummary {
    let _guard = digest_lock.lock().await;
    let channels = match sqlx::query_as::<_, NotificationChannelRow>(
        "SELECT * FROM notification_channels WHERE is_enabled = 1 ORDER BY name ASC",
    )
    .fetch_all(pool)
    .await
    {
        Ok(list) => list,
        Err(err) => {
            tracing::error!(error = %err, "Failed loading notification channels for digest run");
            return DigestRunSummary {
                channels_checked: 0,
                channels_sent: 0,
                channels_skipped: 0,
                channels_failed: 0,
            };
        }
    };

    let now = Utc::now();
    let mut summary = DigestRunSummary {
        channels_checked: channels.len(),
        channels_sent: 0,
        channels_skipped: 0,
        channels_failed: 0,
    };

    let mut pending: Vec<(NotificationChannelRow, DigestPayload)> = Vec::new();
    for ch in channels {
        if !force_all {
            if let Some(ref sent_raw) = ch.last_sent_at
                && let Ok(last_sent) = DateTime::parse_from_rfc3339(sent_raw)
            {
                let due_at =
                    last_sent.with_timezone(&Utc) + ChronoDuration::hours(ch.digest_interval_hours);
                if now < due_at {
                    summary.channels_skipped += 1;
                    continue;
                }
            }

            if ch.last_status == "error"
                && let Ok(last_attempt) = DateTime::parse_from_rfc3339(&ch.updated_at)
            {
                let retry_at = last_attempt.with_timezone(&Utc) + ChronoDuration::hours(1);
                if now < retry_at {
                    summary.channels_skipped += 1;
                    continue;
                }
            }
        }

        let digest = match build_digest(pool, &ch).await {
            Ok(Some(d)) => d,
            Ok(None) => {
                summary.channels_skipped += 1;
                continue;
            }
            Err(err) => {
                tracing::error!(error = %err, channel_id = %ch.id, "Failed building notification digest");
                record_channel_result(
                    pool,
                    &ch.id,
                    &Err("Failed building notification digest".to_string()),
                    false,
                )
                .await;
                summary.channels_failed += 1;
                continue;
            }
        };

        pending.push((ch, digest));
    }

    let mut join_set = JoinSet::new();
    for (ch, digest) in pending {
        let client_clone = client.clone();
        join_set.spawn(async move {
            let result = send_channel_notification(&client_clone, &ch, &digest).await;
            (ch.id, result)
        });
    }

    while let Some(joined) = join_set.join_next().await {
        match joined {
            Ok((channel_id, result)) => {
                record_channel_result(pool, &channel_id, &result, true).await;
                match result {
                    Ok(()) => summary.channels_sent += 1,
                    Err(_) => summary.channels_failed += 1,
                }
            }
            Err(err) => {
                tracing::error!(error = %err, "Notification dispatch task panicked");
                summary.channels_failed += 1;
            }
        }
    }

    summary
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex as StdMutex};
    use std::time::Duration;

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::db;

    fn sample_channel(channel_type: &str, endpoint_url: String) -> NotificationChannelRow {
        NotificationChannelRow {
            id: "ch-test".to_string(),
            name: "Test".to_string(),
            channel_type: channel_type.to_string(),
            endpoint_url,
            auth_token: String::new(),
            user_key: String::new(),
            is_enabled: 1,
            notify_overdue: 1,
            notify_due_soon_days: 7,
            notify_warranty_days: 30,
            notify_low_stock: 1,
            digest_interval_hours: 24,
            last_sent_at: None,
            last_status: String::new(),
            last_error: String::new(),
            created_at: Utc::now().to_rfc3339(),
            updated_at: Utc::now().to_rfc3339(),
        }
    }

    fn sample_digest(message: String) -> DigestPayload {
        DigestPayload {
            title: "Home Ops Digest (1 items)".to_string(),
            message,
            generated_at: "2026-12-23T00:00:00+00:00".to_string(),
            counts: DigestCounts {
                overdue_tasks: 0,
                due_soon_tasks: 0,
                expiring_warranties: 0,
                low_stock_consumables: 1,
            },
        }
    }

    #[test]
    fn blocks_loopback_unspecified_link_local_and_metadata_ips() {
        for raw in [
            "127.0.0.1",
            "127.255.255.254",
            "0.0.0.0",
            "0.1.2.3",
            "100.100.100.200",
            "168.63.129.16",
            "169.254.169.254",
            "::1",
            "::",
            "::ffff:127.0.0.1",
            "::ffff:0.0.0.0",
            "::ffff:100.100.100.200",
            "::ffff:168.63.129.16",
            "::ffff:169.254.169.254",
            "::127.0.0.1",
            "::169.254.169.254",
            "::ffff:0:127.0.0.1",
            "::ffff:0:169.254.169.254",
            "64:ff9b::127.0.0.1",
            "64:ff9b::169.254.169.254",
            "64:ff9b::100.100.100.200",
            "64:ff9b::168.63.129.16",
            "64:ff9b:1::1",
            "fe80::1",
            "fd00:ec2::254",
        ] {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(is_blocked_notification_ip(ip), "expected blocked IP: {raw}");
        }

        for raw in [
            "10.0.0.5",
            "172.16.0.10",
            "192.168.1.50",
            "1.1.1.1",
            "64:ff9b::1.1.1.1",
            "2606:4700:4700::1111",
        ] {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(!is_blocked_notification_ip(ip), "expected allowed IP: {raw}");
        }
    }

    #[test]
    fn validates_notification_urls() {
        for bad in [
            "file:///etc/passwd",
            "http://127.0.0.1:8080/api/auth/logout",
            "http://localhost:8080/hook",
            "http://sub.localhost/hook",
            "http://LOCALHOST./hook",
            "http://[::1]:9999/hook",
            "http://[::ffff:127.0.0.1]/hook",
            "http://0.0.0.0:9999/hook",
            "http://0.1.2.3/hook",
            "http://100.100.100.200/latest/meta-data/",
            "http://168.63.129.16/machine/?comp=goalstate",
            "http://169.254.169.254/latest/meta-data/",
            "http://2130706433/hook",
            "http://0x7f000001/hook",
            "http://0177.0.0.1/hook",
            "http://127.1/hook",
            "http://127.0.0.1%2e/hook",
            "http://[64:ff9b::127.0.0.1]/hook",
            "http://[64:ff9b::169.254.169.254]/hook",
            "http://[64:ff9b:1::1]/hook",
            "http://[::ffff:0:127.0.0.1]/hook",
            "http://metadata.google.internal/computeMetadata/v1/",
            "http://metadata.google.internal./computeMetadata/v1/",
            "http://[fd00:ec2::254]/latest/meta-data/",
            "http://[::169.254.169.254]/latest/meta-data/",
            "https://user:pass@example.com/hook",
        ] {
            assert!(
                validate_notification_url(bad).is_err(),
                "expected reject for {bad}"
            );
        }

        for good in [
            "http://192.168.1.50:8080/ntfy",
            "http://10.0.0.25/home",
            "https://ntfy.sh/home-ops-test",
            "https://example.com/hook?token=secret123",
        ] {
            assert!(
                validate_notification_url(good).is_ok(),
                "expected accept for {good}"
            );
        }
    }

    #[tokio::test]
    async fn send_channel_notification_inner_sends_bearer_and_digest_body() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let received = Arc::new(StdMutex::new(String::new()));
        let received_clone = received.clone();
        let server = tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = vec![0u8; 4096];
                if let Ok(n) = stream.read(&mut buf).await {
                    *received_clone.lock().unwrap() =
                        String::from_utf8_lossy(&buf[..n]).to_string();
                }
                let _ = stream
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                    .await;
            }
        });

        let mut ch = sample_channel("webhook", format!("http://{addr}/digest"));
        ch.auth_token = "super-secret-token".to_string();
        let digest = sample_digest("Low-Stock Consumables (1):\n- Filter (0 on hand, reorder at 1)".to_string());
        let client = reqwest::Client::new();
        let res = send_channel_notification_inner(&client, &ch, &digest).await;
        assert!(res.is_ok(), "unexpected error: {res:?}");
        let _ = tokio::time::timeout(Duration::from_secs(2), server).await;

        let payload = received.lock().unwrap();
        assert!(payload.contains("Bearer super-secret-token"));
        assert!(payload.contains("Low-Stock Consumables"));
    }

    #[tokio::test]
    async fn send_channel_notification_inner_truncates_discord_content() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let received = Arc::new(StdMutex::new(String::new()));
        let received_clone = received.clone();
        let server = tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = vec![0u8; 8192];
                if let Ok(n) = stream.read(&mut buf).await {
                    *received_clone.lock().unwrap() =
                        String::from_utf8_lossy(&buf[..n]).to_string();
                }
                let _ = stream
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                    .await;
            }
        });

        let ch = sample_channel("discord", format!("http://{addr}/hook"));
        let digest = sample_digest("x".repeat(2200));
        let client = reqwest::Client::new();
        let res = send_channel_notification_inner(&client, &ch, &digest).await;
        assert!(res.is_ok(), "discord send failed: {res:?}");
        let _ = tokio::time::timeout(Duration::from_secs(2), server).await;

        let raw = received.lock().unwrap();
        let body_str = raw.split("\r\n\r\n").nth(1).unwrap_or("");
        let parsed: serde_json::Value = serde_json::from_str(body_str).unwrap();
        let content = parsed["content"].as_str().unwrap();
        assert!(
            content.chars().count() >= 1950 && content.chars().count() <= 1955,
            "unexpected discord content length: {}",
            content.chars().count()
        );
    }

    #[tokio::test]
    async fn send_channel_notification_inner_sanitizes_reqwest_errors() {
        // Bind and immediately drop to guarantee a closed local port without external traffic.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);

        let url = format!("http://{addr}/hook?token=secret123");
        let ch = sample_channel("webhook", url.clone());
        let digest = sample_digest("Test".to_string());
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap();
        let err = send_channel_notification_inner(&client, &ch, &digest)
            .await
            .expect_err("expected connection failure");
        assert!(!err.contains("secret123"), "error leaked token: {err}");
        assert!(!err.contains(&url), "error leaked URL: {err}");
        assert!(!err.contains(&addr.to_string()), "error leaked address: {err}");
        assert_eq!(err, "HTTP connection failed");
    }

    #[tokio::test]
    async fn safe_dns_resolver_blocks_localhost_and_sanitizes_error() {
        let client = reqwest::Client::builder()
            .no_proxy()
            .dns_resolver(Arc::new(SafeDnsResolver))
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap();
        let url = "http://localhost:9/hook?token=secret123".to_string();
        let ch = sample_channel("webhook", url.clone());
        let digest = sample_digest("Test".to_string());

        let err = send_channel_notification_inner(&client, &ch, &digest)
            .await
            .expect_err("expected SafeDnsResolver block");
        assert!(!err.contains("secret123"), "error leaked token: {err}");
        assert!(!err.contains(&url), "error leaked URL: {err}");
        assert_eq!(err, "HTTP request blocked: destination address is not allowed");
    }

    #[tokio::test]
    async fn send_channel_notification_blocks_disallowed_url_at_send_time() {
        let ch = sample_channel("webhook", "http://127.0.0.1:9999/hook?token=secret123".to_string());
        let digest = sample_digest("Test".to_string());
        let client = reqwest::Client::new();
        let err = send_channel_notification(&client, &ch, &digest)
            .await
            .expect_err("expected disallowed URL error");
        assert!(!err.contains("secret123"));
        assert!(!err.contains("127.0.0.1"));
        assert_eq!(err, "Notification endpoint URL is not allowed");
    }

    #[tokio::test]
    async fn run_due_digests_backs_off_recent_errors_unless_forced() {
        let pool = db::init_memory_pool().await.unwrap();
        let now = Utc::now().to_rfc3339();
        let ten_mins_ago = (Utc::now() - ChronoDuration::minutes(10)).to_rfc3339();

        sqlx::query(
            "INSERT INTO consumables (id, name, category, quantity_on_hand, reorder_threshold, created_at, updated_at)
             VALUES ('c1', 'Filter', 'hvac_filter', 0, 1, ?, ?)",
        )
        .bind(&now)
        .bind(&now)
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO notification_channels (
                id, name, channel_type, endpoint_url, auth_token, user_key,
                is_enabled, notify_overdue, notify_due_soon_days, notify_warranty_days,
                notify_low_stock, digest_interval_hours, last_sent_at, last_status, last_error,
                created_at, updated_at
            ) VALUES (
                'ch-backoff', 'Bad', 'webhook', 'http://127.0.0.1:9/hook', '', '',
                1, 1, 7, 30, 1, 24, NULL, 'error', 'prior failure', ?, ?
            )",
        )
        .bind(&ten_mins_ago)
        .bind(&ten_mins_ago)
        .execute(&pool)
        .await
        .unwrap();

        let client = reqwest::Client::builder()
            .no_proxy()
            .dns_resolver(Arc::new(SafeDnsResolver))
            .build()
            .unwrap();
        let lock = Mutex::new(());

        let scheduled = run_due_digests(&pool, &client, &lock, false).await;
        assert_eq!(scheduled.channels_checked, 1);
        assert_eq!(scheduled.channels_skipped, 1);
        assert_eq!(scheduled.channels_failed, 0);

        let forced = run_due_digests(&pool, &client, &lock, true).await;
        assert_eq!(forced.channels_checked, 1);
        assert_eq!(forced.channels_skipped, 0);
        assert_eq!(forced.channels_failed, 1);

        let (status, last_error): (String, String) = sqlx::query_as(
            "SELECT last_status, last_error FROM notification_channels WHERE id = 'ch-backoff'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(status, "error");
        assert_eq!(last_error, "Notification endpoint URL is not allowed");
    }
}
