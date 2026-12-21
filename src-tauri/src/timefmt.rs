//! 极简 UTC 时间格式化：只用来生成毫秒时间戳与 RFC3339 字符串，
//! 替代 chrono 依赖，避免把一整套时区/解析代码链接进 exe。
use std::time::{SystemTime, UNIX_EPOCH};

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn now_rfc3339() -> String {
    millis_to_rfc3339(now_millis()).unwrap_or_else(|| "1970-01-01T00:00:00+00:00".into())
}

/// 公历日期（Howard Hinnant 的 civil_from_days），days 为 1970-01-01 起的天数。
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// 毫秒时间戳 → UTC RFC3339 字符串（如 `2026-12-21T11:14:28.496+00:00`）。
/// 超出 0000~9999 年范围返回 None，行为与 chrono 的 `from_timestamp_millis` 接近。
pub fn millis_to_rfc3339(ms: i64) -> Option<String> {
    let secs = ms.div_euclid(1000);
    let millis = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let (h, min, sec) = (sod / 3600, (sod % 3600) / 60, sod % 60);
    let (year, month, day) = civil_from_days(days);
    if !(0..=9999).contains(&year) {
        return None;
    }
    let frac = if millis == 0 {
        String::new()
    } else {
        format!(".{millis:03}")
    };
    Some(format!(
        "{year:04}-{month:02}-{day:02}T{h:02}:{min:02}:{sec:02}{frac}+00:00"
    ))
}

#[cfg(test)]
mod tests {
    use super::millis_to_rfc3339;

    #[test]
    fn formats_utc_rfc3339_matching_chrono_shape() {
        assert_eq!(
            millis_to_rfc3339(0).as_deref(),
            Some("1970-01-01T00:00:00+00:00")
        );
        assert_eq!(
            millis_to_rfc3339(1_000).as_deref(),
            Some("1970-01-01T00:00:01+00:00")
        );
        assert_eq!(
            millis_to_rfc3339(1_797_851_702_000).as_deref(),
            Some("2026-12-21T11:15:02+00:00")
        );
        assert_eq!(
            millis_to_rfc3339(1_797_851_668_496).as_deref(),
            Some("2026-12-21T11:14:28.496+00:00")
        );
        // 闰年 2 月 29 日
        assert_eq!(
            millis_to_rfc3339(1_709_164_800_000).as_deref(),
            Some("2024-02-29T00:00:00+00:00")
        );
    }
}
