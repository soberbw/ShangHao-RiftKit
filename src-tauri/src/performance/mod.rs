use crate::database::{AppDatabase, OptimizationTxRow};
use crate::timefmt::{now_millis, now_rfc3339};
pub fn read_active_power_plan() -> String {
    #[cfg(windows)]
    {
        if let Ok(out) = crate::silent_command("powercfg")
            .arg("/getactivescheme")
            .output()
        {
            let text = crate::decode_console_output(&out.stdout).trim().to_string();
            if let Some(guid) = extract_guid(&text) {
                let known_label = match guid.to_ascii_lowercase().as_str() {
                    "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c" => Some("高性能"),
                    "381b4222-f694-41f0-9685-ff5bb260df2e" => Some("平衡"),
                    "a1841308-3541-4fab-bc81-f71556f20b4a" => Some("节能"),
                    "e9a42b02-d5df-448d-aa00-03f14749eb61" => Some("卓越性能"),
                    _ => None,
                };
                let parsed_name = text
                    .rsplit('(')
                    .next()
                    .and_then(|s| s.strip_suffix(')'))
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty());
                let label = known_label.or(parsed_name).unwrap_or("自定义电源方案");
                return format!("{label} ({guid})");
            }
            if !text.is_empty() {
                return text;
            }
        }
    }
    "未读取到电源方案".into()
}

pub fn extract_guid(powercfg_output: &str) -> Option<String> {
    for token in powercfg_output.split_whitespace() {
        let clean = token.trim_matches(|c| c == '(' || c == ')');
        if clean.len() == 36 && clean.chars().filter(|c| *c == '-').count() == 4 {
            return Some(clean.to_string());
        }
    }
    None
}

pub fn apply_reversible_optimization(
    db: &AppDatabase,
    target: &str,
    target_value: &str,
    dry_run: bool,
) -> Result<OptimizationTxRow, String> {
    let original_raw = read_active_power_plan();
    let original_guid = extract_guid(&original_raw).unwrap_or(original_raw.clone());

    let tx = OptimizationTxRow {
        id: format!("tx-{}", now_millis()),
        target: target.to_string(),
        original_value: original_guid,
        target_value: target_value.to_string(),
        applied_at: now_rfc3339(),
        restore_condition: "退出游戏 / 关闭功能 / 退出助手 / 更新前自动恢复".into(),
        status: if dry_run {
            "dry-run".into()
        } else {
            "applied".into()
        },
        note: if dry_run {
            "演练模式：已校验当前原值并模拟写入事务日志，未修改系统".into()
        } else {
            "先持久化事务日志后应用；退出自动回滚".into()
        },
    };

    db.insert_optimization_tx(&tx)?;

    if !dry_run && target == "power_plan_high_perf" {
        #[cfg(windows)]
        {
            // 仅切换为 Windows 内置高性能方案（8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c），如果存在
            let _ = crate::silent_command("powercfg")
                .args(["/setactive", "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c"])
                .output();
        }
    }

    Ok(tx)
}

fn restore_single_tx(db: &AppDatabase, tx: &OptimizationTxRow) -> Result<(), String> {
    if tx.target == "power_plan_high_perf" && tx.original_value.len() == 36 {
        #[cfg(windows)]
        {
            let _ = crate::silent_command("powercfg")
                .args(["/setactive", &tx.original_value])
                .output();
        }
    }
    db.mark_optimization_restored(&tx.id)
}

/// 按事务 ID 精确回滚单条记录（不牵连其他仍在生效的事务）
pub fn restore_optimization_by_id(db: &AppDatabase, tx_id: &str) -> Result<usize, String> {
    let pending = db.list_pending_optimizations()?;
    let mut restored = 0usize;
    for tx in pending {
        if tx.id != tx_id {
            continue;
        }
        restore_single_tx(db, &tx)?;
        restored += 1;
    }
    Ok(restored)
}

pub fn restore_all_pending_optimizations(db: &AppDatabase) -> Result<usize, String> {
    let pending = db.list_pending_optimizations()?;
    let mut restored = 0usize;
    for tx in pending {
        restore_single_tx(db, &tx)?;
        restored += 1;
    }
    Ok(restored)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_powercfg_guid() {
        let sample = "Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced)";
        assert_eq!(
            extract_guid(sample).as_deref(),
            Some("381b4222-f694-41f0-9685-ff5bb260df2e")
        );
    }
}
