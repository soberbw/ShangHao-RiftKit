use crate::{game::ClientPhase, AppRuntime};
use reqwest::Method;
use serde_json::{json, Value};
const NAME: &str = "RiftKit · 赛前配置";
const PAGES: &str = "/lol-perks/v1/pages";

fn managed_page(pages: &Value) -> Result<Option<i64>, String> {
    let pages = pages.as_array().ok_or("无法读取已有符文页")?;
    let mut own = pages.iter().filter(|p| p["name"] == NAME);
    let Some(page) = own.next() else {
        return Ok(None);
    };
    if own.next().is_some() || page["isEditable"] != true {
        return Err("专用页重名或不可编辑，请在客户端检查".into());
    }
    Ok(Some(
        page["id"]
            .as_i64()
            .filter(|x| *x > 0)
            .ok_or("专用页 ID 异常")?,
    ))
}

/// 客户端默认命名的符文页（可安全接管）：空名、默认「新的符文页」、纯数字等。
fn is_default_like_page_name(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_lowercase();
    matches!(trimmed, "新的符文页" | "新符文页" | "符文页" | "默认符文页")
        || trimmed.starts_with("新的符文页")
        || trimmed.starts_with("新符文页")
        || lower == "rune page"
        || lower.starts_with("new rune page")
        || lower == "page"
        || lower.starts_with("page ")
        || lower.starts_with("rune page ")
        || trimmed.chars().all(|c| c.is_ascii_digit())
}

/// 页槽已满时挑一个可接管的可编辑符文页（改名为专用页并写入符文）。
/// 优先级：非当前的重名重复页 → 非当前的默认名页 → 非当前可编辑页（id 最小）。
/// 不会动当前正在使用的页，也不会动不可编辑页；没有可接管页时返回 None。
fn pick_replaceable_page(pages: &Value) -> Option<(i64, String)> {
    let list: Vec<(i64, String, bool)> = pages
        .as_array()?
        .iter()
        .filter_map(|p| {
            if p["isEditable"] != true {
                return None;
            }
            let id = p["id"].as_i64().filter(|x| *x > 0)?;
            let name = p["name"].as_str().unwrap_or("").trim().to_string();
            let current = p["current"].as_bool() == Some(true);
            Some((id, name, current))
        })
        .collect();
    if list.is_empty() {
        return None;
    }
    let not_current: Vec<&(i64, String, bool)> = list.iter().filter(|(_, _, cur)| !*cur).collect();
    // 只有当前正在用的页可编辑时不强行接管，避免改掉玩家唯一在用的页
    if not_current.is_empty() {
        return None;
    }
    let pool = not_current;

    // 1) 重名重复页：优先接管（例如外部导入留下的多条同名页）
    if let Some((id, name, _)) = pool
        .iter()
        .filter(|(_, name, _)| !name.is_empty())
        .filter(|(_, name, _)| list.iter().filter(|(_, n, _)| n == name).count() > 1)
        .min_by_key(|(id, _, _)| *id)
    {
        return Some((*id, name.clone()));
    }
    // 2) 客户端默认命名的空页
    if let Some((id, name, _)) = pool
        .iter()
        .filter(|(_, name, _)| is_default_like_page_name(name))
        .min_by_key(|(id, _, _)| *id)
    {
        return Some((*id, name.clone()));
    }
    // 3) 兜底：任意非当前可编辑页
    pool.iter()
        .min_by_key(|(id, _, _)| *id)
        .map(|(id, name, _)| (*id, name.clone()))
}

fn page_matches(current: &Value, primary: i64, secondary: i64, perks: &[i64]) -> bool {
    if current["name"] != NAME
        || current["primaryStyleId"].as_i64() != Some(primary)
        || current["subStyleId"].as_i64() != Some(secondary)
    {
        return false;
    }
    let Some(actual) = current["selectedPerkIds"].as_array() else {
        return false;
    };
    actual.len() == perks.len()
        && actual
            .iter()
            .zip(perks.iter())
            .all(|(a, b)| a.as_i64() == Some(*b))
}

#[tauri::command]
pub(crate) async fn apply_runes(
    state: tauri::State<'_, AppRuntime>,
    champion_id: i64,
    primary: i64,
    secondary: i64,
    perks: Vec<i64>,
    allow_outside_champ_select: Option<bool>,
) -> Result<(), String> {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = LOCK.lock().await;
    let trees = [8000, 8100, 8200, 8300, 8400];
    if primary == secondary
        || !trees.contains(&primary)
        || !trees.contains(&secondary)
        || perks.len() != 9
        || !perks[..6].iter().all(|v| (8000..10000).contains(v))
        || perks[..6]
            .iter()
            .collect::<std::collections::HashSet<_>>()
            .len()
            != 6
        || !matches!(perks[6], 5005 | 5007 | 5008)
        || !matches!(perks[7], 5008 | 5001)
        || !matches!(perks[8], 5011 | 5001)
    {
        return Err("符文配置不完整".into());
    }
    let status = state.state.snapshot().status;
    let outside_ok = allow_outside_champ_select.unwrap_or(false);
    if outside_ok {
        if matches!(
            status.phase,
            ClientPhase::NotInstalled
                | ClientPhase::Stopped
                | ClientPhase::InGame
                | ClientPhase::Loading
        ) {
            return Err("请先连接客户端（对局中无法修改符文）".into());
        }
    } else if status.phase != ClientPhase::ChampSelect
        || champion_id <= 0
        || status.current_champion_id != Some(champion_id)
    {
        return Err("请在选人阶段选中对应英雄".into());
    }
    let lcu = &state.lcu;
    let (_, cred) = lcu
        .discover_credentials_with_diag(state.state.custom_path().as_deref())
        .await
        .0
        .ok_or("客户端未连接")?;
    let pages = lcu.lcu_request(&cred, Method::GET, PAGES, None).await?;
    let own = managed_page(&pages)?;
    if !outside_ok {
        let session = lcu
            .lcu_request(&cred, Method::GET, "/lol-champ-select/v1/session", None)
            .await?;
        let cell = session["localPlayerCellId"]
            .as_i64()
            .filter(|x| *x >= 0)
            .ok_or("选人位置不可用")?;
        if !session["myTeam"].as_array().is_some_and(|team| {
            team.iter().any(|m| {
                m["cellId"] == cell
                    && (m["championId"] == champion_id || m["championPickIntent"] == champion_id)
            })
        }) {
            return Err("当前英雄已变更，未改符文".into());
        }
    }
    let mut page = json!({
        "name": NAME,
        "primaryStyleId": primary,
        "subStyleId": secondary,
        "selectedPerkIds": perks,
        "current": true
    });
    let mut page_id: Option<i64> = own;
    let reused_own = own.is_some();
    if let Some(id) = own {
        page["id"] = json!(id);
        lcu.lcu_request(
            &cred,
            Method::PUT,
            &format!("{PAGES}/{id}"),
            Some(page.clone()),
        )
        .await
        .map_err(|e| {
            crate::game_ui::diag("runes", &format!("update own page #{id} failed: {e}"));
            format!("更新专用符文页失败：{e}")
        })?;
    } else {
        let mut created_id: Option<i64>;
        match lcu
            .lcu_request(&cred, Method::POST, PAGES, Some(page.clone()))
            .await
        {
            Ok(resp) => {
                created_id = resp.get("id").and_then(Value::as_i64).filter(|x| *x > 0);
            }
            Err(first_err) => {
                crate::game_ui::diag(
                    "runes",
                    &format!("create page with current failed, retry plain: {first_err}"),
                );
                let mut retry = page.clone();
                if let Some(obj) = retry.as_object_mut() {
                    obj.remove("current");
                }
                match lcu
                    .lcu_request(&cred, Method::POST, PAGES, Some(retry))
                    .await
                {
                    Ok(resp) => {
                        created_id = resp.get("id").and_then(Value::as_i64).filter(|x| *x > 0);
                    }
                    Err(second_err) => {
                        // 页槽已满：接管一张重复/默认/非当前的旧页，避免直接失败。
                        let (replace_id, replace_name) =
                            pick_replaceable_page(&pages).ok_or_else(|| {
                                crate::game_ui::diag(
                                    "runes",
                                    &format!(
                                        "create page failed and no replaceable page: {second_err}"
                                    ),
                                );
                                format!("无法新建专用页且没有可接管的符文页：{second_err}")
                            })?;
                        crate::game_ui::diag(
                            "runes",
                            &format!(
                                "page slots full ({second_err}), take over page #{replace_id} ({replace_name})"
                            ),
                        );
                        page["id"] = json!(replace_id);
                        lcu.lcu_request(
                            &cred,
                            Method::PUT,
                            &format!("{PAGES}/{replace_id}"),
                            Some(page.clone()),
                        )
                        .await
                        .map_err(|e| {
                            crate::game_ui::diag(
                                "runes",
                                &format!("take over page #{replace_id} failed: {e}"),
                            );
                            format!("接管旧符文页「{replace_name}」失败：{e}")
                        })?;
                        created_id = Some(replace_id);
                    }
                }
            }
        }
        if created_id.is_none() {
            let latest = lcu.lcu_request(&cred, Method::GET, PAGES, None).await?;
            created_id = latest.as_array().and_then(|arr| {
                arr.iter().find_map(|p| {
                    (p["name"] == NAME && p["isEditable"] == true)
                        .then(|| p["id"].as_i64())
                        .flatten()
                        .filter(|x| *x > 0)
                })
            });
        }
        page_id = created_id;
    }

    let current = lcu
        .lcu_request(&cred, Method::GET, "/lol-perks/v1/currentpage", None)
        .await?;
    if !page_matches(&current, primary, secondary, &perks) {
        // 新建/接管后客户端偶尔不会自动切到新页：再显式切一次并回读确认。
        if let Some(id) = page_id {
            let mut select = page.clone();
            select["id"] = json!(id);
            select["current"] = json!(true);
            let _ = lcu
                .lcu_request(&cred, Method::PUT, &format!("{PAGES}/{id}"), Some(select))
                .await;
        }
        let again = lcu
            .lcu_request(&cred, Method::GET, "/lol-perks/v1/currentpage", None)
            .await?;
        if !page_matches(&again, primary, secondary, &perks) {
            let actual = again["name"].as_str().unwrap_or("未知");
            crate::game_ui::diag(
                "runes",
                &format!(
                    "currentpage mismatch after apply: id={page_id:?} current={actual} perks={:?}",
                    again["selectedPerkIds"]
                ),
            );
            return Err(format!(
                "客户端未确认当前符文（当前页：{actual}），请检查符文页"
            ));
        }
    }
    crate::game_ui::diag(
        "runes",
        &format!(
            "apply ok page={page_id:?} primary={primary} secondary={secondary} own={reused_own}"
        ),
    );
    Ok(())
}

#[cfg(test)]
mod rune_page_tests {
    use super::{is_default_like_page_name, managed_page, pick_replaceable_page, NAME};
    use serde_json::json;

    #[test]
    fn never_repurpose_a_user_page_by_name_lookup() {
        assert_eq!(
            managed_page(&json!([{"name":"自定义","id":1,"isEditable":true}])).unwrap(),
            None
        );
        let page = json!({"name":NAME,"id":5,"isEditable":true});
        assert_eq!(managed_page(&json!([page])).unwrap(), Some(5));
        assert!(managed_page(&json!([page, page])).is_err());
        assert!(managed_page(&json!([{"name":NAME,"id":5,"isEditable":false}])).is_err());
    }

    #[test]
    fn recognises_default_like_page_names() {
        for name in [
            "",
            "  ",
            "新的符文页",
            "新符文页",
            "符文页",
            "Rune page",
            "New Rune Page 2",
            "Page 3",
            "12345",
        ] {
            assert!(
                is_default_like_page_name(name),
                "should be default-like: {name:?}"
            );
        }
        for name in [
            "101资料站-卡特琳娜中单登场率高",
            "我的上分页",
            "RiftKit · 赛前配置",
        ] {
            assert!(
                !is_default_like_page_name(name),
                "should be user page: {name:?}"
            );
        }
    }

    #[test]
    fn takes_over_duplicate_page_when_slots_are_full() {
        // 复刻实机：5 页槽已满，4 个重复导入页，当前页 id=679281034
        let pages = json!([
            {"id": 679281031, "name": "101资料站-卡特琳娜中单登场率高", "isEditable": true, "current": false},
            {"id": 679281032, "name": "101资料站-卡特琳娜中单登场率高", "isEditable": true, "current": false},
            {"id": 679281033, "name": "101资料站-卡特琳娜中单登场率高", "isEditable": true, "current": false},
            {"id": 679281034, "name": "101资料站-卡特琳娜中单登场率高", "isEditable": true, "current": true},
            {"id": 679281035, "name": "101资料站-塞拉斯中单登场率高", "isEditable": true, "current": false}
        ]);
        assert_eq!(
            pick_replaceable_page(&pages),
            Some((679281031, "101资料站-卡特琳娜中单登场率高".into()))
        );
    }

    #[test]
    fn prefers_default_named_page_over_custom_pages() {
        let pages = json!([
            {"id": 10, "name": "我的自定义A", "isEditable": true, "current": true},
            {"id": 11, "name": "我的自定义B", "isEditable": true, "current": false},
            {"id": 12, "name": "新的符文页", "isEditable": true, "current": false}
        ]);
        assert_eq!(
            pick_replaceable_page(&pages),
            Some((12, "新的符文页".into()))
        );
    }

    #[test]
    fn falls_back_to_oldest_non_current_editable_page() {
        let pages = json!([
            {"id": 20, "name": "页A", "isEditable": true, "current": true},
            {"id": 25, "name": "页C", "isEditable": true, "current": false},
            {"id": 21, "name": "页B", "isEditable": true, "current": false},
            {"id": 5, "name": "锁定页", "isEditable": false, "current": false}
        ]);
        assert_eq!(pick_replaceable_page(&pages), Some((21, "页B".into())));
    }

    #[test]
    fn never_picks_current_or_readonly_page() {
        let only_current = json!([
            {"id": 1, "name": "当前页", "isEditable": true, "current": true},
            {"id": 2, "name": "只读页", "isEditable": false, "current": false}
        ]);
        assert_eq!(pick_replaceable_page(&only_current), None);
        let readonly_only = json!([
            {"id": 2, "name": "只读页", "isEditable": false, "current": false}
        ]);
        assert_eq!(pick_replaceable_page(&readonly_only), None);
        assert_eq!(pick_replaceable_page(&json!([])), None);
    }
}
