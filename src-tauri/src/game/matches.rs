//! 战绩解析：把 LCU 原始对局 JSON 转成界面用的扁平结构。
//!
//! 只做纯解析，不发请求；缺失字段保持 None，不臆造 0。

use super::*;

use super::champion_archetypes::{archetype_of, Archetype};

/// 单名参战者本局的基础数据（LCU 可能缺少部分功能类字段，缺失时按 0 参与同队占比计算）。
#[derive(Clone, Copy, Default)]
struct PerformanceMetrics {
    kills: f64,
    deaths: f64,
    assists: f64,
    damage: f64,
    damage_taken: f64,
    gold: f64,
    cc: f64,
    heal: f64,
    shield: f64,
    vision: f64,
    /// 对防御塔 / 史诗野怪等目标造成的伤害（推塔、拿资源贡献）
    objectives: f64,
}

impl PerformanceMetrics {
    fn from_stats(st: &Value) -> Self {
        let num = |key: &str| st.get(key).and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0);
        Self {
            kills: num("kills"),
            deaths: num("deaths"),
            assists: num("assists"),
            damage: num("totalDamageDealtToChampions"),
            damage_taken: num("totalDamageTaken"),
            gold: num("goldEarned"),
            cc: num("timeCCingOthers"),
            heal: num("totalHeal"),
            shield: num("totalDamageShieldedOnTeammates"),
            vision: num("visionScore"),
            objectives: num("damageDealtToObjectives"),
        }
    }
}

/// 同一阵营五人的合计值：用来把个人数据换算成「队内贡献占比」，避免单纯比大小。
#[derive(Default)]
struct TeamTotals {
    kills: f64,
    damage: f64,
    damage_taken: f64,
    gold: f64,
    cc: f64,
    heal: f64,
    shield: f64,
    vision: f64,
    objectives: f64,
}

impl TeamTotals {
    fn for_side(participants: &[Value], won: bool) -> Self {
        let mut totals = Self::default();
        for p in participants {
            let Some(st) = p.get("stats") else { continue };
            if st.get("win").and_then(|v| v.as_bool()) != Some(won) {
                continue;
            }
            let m = PerformanceMetrics::from_stats(st);
            totals.kills += m.kills;
            totals.damage += m.damage;
            totals.damage_taken += m.damage_taken;
            totals.gold += m.gold;
            totals.cc += m.cc;
            totals.heal += m.heal;
            totals.shield += m.shield;
            totals.vision += m.vision;
            totals.objectives += m.objectives;
        }
        totals
    }
}

fn team_share(value: f64, total: f64) -> f64 {
    if total > 1e-6 {
        (value / total).clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// 单名参战者的综合表现分（只用于同一队内比较谁是本局最佳，不是官方 MVP 数据）。
///
/// 参考掌盟 2026-09 新版评分思路：
/// - 先按 **英雄定位系数** 分配权重：射手看输出/经济/参团，法师看输出/控制，刺客看击杀参与，
///   战士看输出/承伤/参团，坦克看承伤/控制/参团，辅助看治疗护盾/控制/视野/参团；
/// - 各项数据先除以同队合计变成「队内占比」，再看「经济转化率」（输出占比 / 经济占比），
///   避免单纯堆经济或堆击杀就天然高分；
/// - **KDA 只占小权重**：死得少不再自动拿 MVP，打出该定位该干的活才有分；
/// - 同时参考生存（少阵亡）、伤害/承伤/治疗护盾/视野/控制等团队贡献。
fn participant_performance(st: &Value, champion_id: i64, team: &TeamTotals) -> f64 {
    let m = PerformanceMetrics::from_stats(st);
    let archetype = archetype_of(champion_id);
    let damage = team_share(m.damage, team.damage);
    let taken = team_share(m.damage_taken, team.damage_taken);
    let gold = team_share(m.gold, team.gold);
    let cc = team_share(m.cc, team.cc);
    let heal_shield = team_share(m.heal + m.shield, team.heal + team.shield);
    let vision = team_share(m.vision, team.vision);
    let objectives = team_share(m.objectives, team.objectives);
    let kill_participation = if team.kills > 1e-6 {
        ((m.kills + m.assists) / team.kills).clamp(0.0, 1.0)
    } else {
        0.0
    };
    // KDA 做平滑压缩：2/0/3 与 12/1/8 的差距被显著缩小，只作为小权重加分项
    let kda_raw = (m.kills + m.assists) / m.deaths.max(1.0);
    let kda = kda_raw / (kda_raw + 4.0);
    let survival = 1.0 / (1.0 + m.deaths / 4.0);
    // 经济转化率：输出占比 / 经济占比，1.0 为正常；上限 2.0 后归一到 0..1
    let gold_eff = if gold > 0.01 {
        (damage / gold).min(2.0) / 2.0
    } else {
        0.0
    };

    // (输出, 承伤, 经济, 控制, 治疗护盾, 视野, 参团, KDA, 生存, 转化, 推塔/资源)
    let (w_dmg, w_taken, w_gold, w_cc, w_hs, w_vision, w_kp, w_kda, w_surv, w_eff, w_obj) =
        match archetype {
            Archetype::Marksman => (
                0.28, 0.03, 0.14, 0.02, 0.01, 0.04, 0.13, 0.10, 0.10, 0.09, 0.06,
            ),
            Archetype::Mage => (
                0.27, 0.03, 0.12, 0.07, 0.01, 0.05, 0.13, 0.11, 0.08, 0.09, 0.04,
            ),
            Archetype::Assassin => (
                0.25, 0.02, 0.12, 0.05, 0.02, 0.04, 0.15, 0.13, 0.09, 0.09, 0.04,
            ),
            Archetype::Fighter => (
                0.20, 0.12, 0.11, 0.08, 0.03, 0.04, 0.14, 0.09, 0.07, 0.07, 0.05,
            ),
            Archetype::Tank => (
                0.09, 0.23, 0.05, 0.14, 0.08, 0.05, 0.15, 0.07, 0.05, 0.04, 0.05,
            ),
            Archetype::Support => (
                0.04, 0.08, 0.02, 0.15, 0.24, 0.15, 0.16, 0.09, 0.03, 0.02, 0.02,
            ),
        };
    // 某项数据全队合计为 0（大乱斗没有视野分、这局没人有护盾、没推塔数据等）时，
    // 这项权重不参与计算、其余权重重新归一化：否则「本位置主要看的功能数据」缺失时
    // 该位置整体分数会被压低（比如大乱斗里辅助白丢 0.15 的视野权重）。
    let mut score = 0.0;
    let mut weight = 0.0;
    let mut add = |w: f64, v: f64| {
        score += w * v;
        weight += w;
    };
    if team.damage > 1e-6 {
        add(w_dmg, damage);
    }
    if team.damage_taken > 1e-6 {
        add(w_taken, taken);
    }
    if team.gold > 1e-6 {
        add(w_gold, gold);
    }
    if team.cc > 1e-6 {
        add(w_cc, cc);
    }
    if team.heal + team.shield > 1e-6 {
        add(w_hs, heal_shield);
    }
    if team.vision > 1e-6 {
        add(w_vision, vision);
    }
    if team.kills > 1e-6 {
        add(w_kp, kill_participation);
    }
    add(w_kda, kda);
    add(w_surv, survival);
    if team.gold > 1e-6 && team.damage > 1e-6 {
        add(w_eff, gold_eff);
    }
    if team.objectives > 1e-6 {
        add(w_obj, objectives);
    }
    if weight <= 0.0 {
        0.0
    } else {
        score / weight
    }
}

impl LcuService {
    pub(crate) fn parse_lcu_match_list(
        raw_games: &[Value],
        puuid: &str,
        display_name: &str,
        fallback_role: &str,
        team_id: i64,
        limit: usize,
    ) -> Vec<Value> {
        raw_games
            .iter()
            .take(limit)
            .filter_map(|g| {
                let participants = g.get("participants")?.as_array()?;

                // 关键：必须按 participantIdentities 里的 puuid 定位目标玩家。
                // participants 是整局 10 人的数组，用 .first() 拿到的是别人。
                let target_pid = g
                    .get("participantIdentities")
                    .and_then(|v| v.as_array())
                    .and_then(|ids| {
                        ids.iter()
                            .find(|ident| {
                                ident
                                    .pointer("/player/puuid")
                                    .and_then(|v| v.as_str())
                                    .map(|p| p == puuid)
                                    .unwrap_or(false)
                            })
                            .and_then(|ident| ident.get("participantId").and_then(|v| v.as_i64()))
                    });

                let p = match target_pid {
                    Some(pid) => participants
                        .iter()
                        .find(|x| x.get("participantId").and_then(|v| v.as_i64()) == Some(pid))?,
                    // 只有单人参战数组才是无歧义的；其余情况宁可不展示，也不拿别人的数据顶替
                    None if participants.len() == 1 => &participants[0],
                    None => return None,
                };
                let st = p.get("stats")?;

                // 真实队内统计：按同一胜负分组聚合，只有 5v5 形态才采信，
                // 否则返回 0 让评分引擎走「缺字段降权」而不是吃假常数
                let target_win = st.get("win").and_then(|v| v.as_bool());
                let champ_id = p.get("championId").and_then(|v| v.as_i64()).unwrap_or(0);
                // 最高输出：本局对英雄伤害为全场最高（必须严格高于其他所有人，并列不算），用于「最高输出」标注
                let highest_damage = {
                    let my_damage = st
                        .get("totalDamageDealtToChampions")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0);
                    let mut others = 0usize;
                    let mut max_other = f64::NEG_INFINITY;
                    for other in participants {
                        if std::ptr::eq(other, p) {
                            continue;
                        }
                        let Some(ost) = other.get("stats") else {
                            continue;
                        };
                        others += 1;
                        let dmg = ost
                            .get("totalDamageDealtToChampions")
                            .and_then(|v| v.as_f64())
                            .unwrap_or(0.0);
                        max_other = max_other.max(dmg);
                    }
                    others > 0 && my_damage > 0.0 && my_damage > max_other + 1e-6
                };
                // 本局队内最佳：胜方 MVP / 败方 SVP；只在完整的 5v5 对局里比较（双方各 5 人），
                // 避免斗魂多人混战 / 残局误标。参考掌盟 2026-09 新版评分：按英雄定位系数 +
                // 队内占比衡量输出/承伤/参团/经济转化/视野/控制/治疗护盾/推塔资源，KDA 只占小权重；
                // 某项数据全队为 0 时该项权重剔除并重新归一化；并列第一时不打标。
                let (mvp, svp) = match target_win {
                    Some(won) => {
                        let mut winners = 0usize;
                        let mut losers = 0usize;
                        for other in participants {
                            let Some(ost) = other.get("stats") else {
                                continue;
                            };
                            match ost.get("win").and_then(|v| v.as_bool()) {
                                Some(true) => winners += 1,
                                Some(false) => losers += 1,
                                None => {}
                            }
                        }
                        if winners == 5 && losers == 5 {
                            let totals = TeamTotals::for_side(participants, won);
                            let mine = participant_performance(st, champ_id, &totals);
                            let mut best_other = f64::NEG_INFINITY;
                            let mut peers = 0usize;
                            for other in participants {
                                if std::ptr::eq(other, p) {
                                    continue;
                                }
                                let Some(ost) = other.get("stats") else {
                                    continue;
                                };
                                if ost.get("win").and_then(|v| v.as_bool()) != Some(won) {
                                    continue;
                                }
                                peers += 1;
                                let other_champ =
                                    other.get("championId").and_then(|v| v.as_i64()).unwrap_or(0);
                                best_other = best_other
                                    .max(participant_performance(ost, other_champ, &totals));
                            }
                            if peers == 4 && mine > best_other + 1e-6 {
                                (won, !won)
                            } else {
                                (false, false)
                            }
                        } else {
                            (false, false)
                        }
                    }
                    None => (false, false),
                };
                // 本局 KDA 是否「队内三项第一」：击杀全队最多、死亡全队最少、助攻全队最多，
                // 用于 KDA 红字高亮（与掌盟的红色 KDA 逻辑一致）。
                let my_kills = st.get("kills").and_then(|v| v.as_u64()).unwrap_or(0);
                let my_deaths = st.get("deaths").and_then(|v| v.as_u64()).unwrap_or(0);
                let my_assists = st.get("assists").and_then(|v| v.as_u64()).unwrap_or(0);
                let (team_kills, team_damage, team_kda_best) = match target_win {
                    Some(w) => {
                        let mut kills = 0u64;
                        let mut dmg = 0u64;
                        let mut mates = 0usize;
                        let mut others = 0usize;
                        let mut max_other_kills = 0u64;
                        let mut min_other_deaths = u64::MAX;
                        let mut max_other_assists = 0u64;
                        for other in participants {
                            let Some(ost) = other.get("stats") else { continue };
                            if ost.get("win").and_then(|v| v.as_bool()) != Some(w) {
                                continue;
                            }
                            mates += 1;
                            kills += ost.get("kills").and_then(|v| v.as_u64()).unwrap_or(0);
                            dmg += ost
                                .get("totalDamageDealtToChampions")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0);
                            if !std::ptr::eq(other, p) {
                                others += 1;
                                max_other_kills = max_other_kills.max(
                                    ost.get("kills").and_then(|v| v.as_u64()).unwrap_or(0),
                                );
                                min_other_deaths = min_other_deaths.min(
                                    ost.get("deaths").and_then(|v| v.as_u64()).unwrap_or(0),
                                );
                                max_other_assists = max_other_assists.max(
                                    ost.get("assists").and_then(|v| v.as_u64()).unwrap_or(0),
                                );
                            }
                        }
                        let full = mates == 5 && others == 4;
                        let kda_best = full
                            && my_kills + my_assists > 0
                            && my_kills >= max_other_kills
                            && my_deaths <= min_other_deaths
                            && my_assists >= max_other_assists;
                        if full {
                            (kills, dmg, kda_best)
                        } else {
                            (0, 0, false)
                        }
                    }
                    None => (0, 0, false),
                };

                let items: Vec<i64> = ["item0", "item1", "item2", "item3", "item4", "item5"]
                    .iter()
                    .filter_map(|k| st.get(*k).and_then(|v| v.as_i64()))
                    .filter(|&id| id > 0)
                    .collect();
                let sp1 = p.get("spell1Id").and_then(|v| v.as_u64()).unwrap_or(0);
                let sp2 = p.get("spell2Id").and_then(|v| v.as_u64()).unwrap_or(0);
                let keystone = st.get("perk0").and_then(|v| v.as_u64()).unwrap_or(8112);
                let mode = Self::map_game_to_mode(g);
                // 仅召唤师峡谷分路模式解析/兜底分路；大乱斗/海斗/斗魂/无限火力统一为 FLEX（无分路）
                let role = if matches!(mode, "ranked_solo" | "ranked_flex" | "normal") {
                    let timeline_lane = p
                        .pointer("/timeline/lane")
                        .and_then(|v| v.as_str())
                        .or_else(|| p.get("teamPosition").and_then(|v| v.as_str()))
                        .unwrap_or("")
                        .trim()
                        .to_ascii_uppercase();
                    let timeline_role = p
                        .pointer("/timeline/role")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_ascii_uppercase();
                    match timeline_lane.as_str() {
                        "TOP" => "TOP",
                        "JUNGLE" => "JUNGLE",
                        "MID" | "MIDDLE" => "MID",
                        "BOTTOM" | "BOT" => {
                            if timeline_role == "DUO_SUPPORT" || timeline_role == "SUPPORT" {
                                "SUPPORT"
                            } else {
                                "ADC"
                            }
                        }
                        "SUPPORT" | "UTILITY" => "SUPPORT",
                        _ => {
                            if fallback_role.is_empty() {
                                "FLEX"
                            } else {
                                fallback_role
                            }
                        }
                    }
                } else {
                    "FLEX"
                };
                Some(json!({
                    "matchId": g.get("gameId").map(|id|id.to_string().trim_matches('"').to_owned()).unwrap_or_default(),
                    "puuid": puuid,
                    "summonerName": display_name,
                    "tag": "CN",
                    "teamId": team_id,
                    "championId": champ_id,
                    "championName": format!("英雄#{champ_id}"),
                    "role": role,
                    "archetype": "fighter",
                    "mode": mode,
                    "win": target_win?,
                    "durationSec": g.get("gameDuration").and_then(|v| v.as_u64()).unwrap_or(1800),
                    "kills": st.get("kills").and_then(|v| v.as_u64()).unwrap_or(0),
                    "deaths": st.get("deaths").and_then(|v| v.as_u64()).unwrap_or(0),
                    "assists": st.get("assists").and_then(|v| v.as_u64()).unwrap_or(0),
                    "cs": st.get("totalMinionsKilled").and_then(|v| v.as_u64()).unwrap_or(0),
                    "gold": st.get("goldEarned").and_then(|v| v.as_u64()).unwrap_or(0),
                    "damageDealt": st.get("totalDamageDealtToChampions").and_then(|v| v.as_u64()).unwrap_or(0),
                    "damageTaken": st.get("totalDamageTaken").and_then(|v| v.as_u64()).unwrap_or(0),
                    // 功能类字段用 Option 输出：字段缺失时为 null，让评分引擎走降权，
                    // 而不是把「取不到」当成「真的是 0」把辅助/坦克判成零贡献。
                    "healingDone": st.get("totalHeal").and_then(|v| v.as_u64()),
                    "shieldDone": st.get("totalDamageShieldedOnTeammates").and_then(|v| v.as_u64()),
                    "ccScore": st.get("timeCCingOthers").and_then(|v| v.as_u64()),
                    "visionScore": st.get("visionScore").and_then(|v| v.as_u64()).unwrap_or(0),
                    "teamKills": team_kills,
                    "teamDamage": team_damage,
                    "firstBlood": st.get("firstBloodKill").and_then(|v| v.as_bool()).unwrap_or(false),
                    "multiKillMax": st.get("largestMultiKill").and_then(|v| v.as_u64()).unwrap_or(0),
                    "highestDamage": highest_damage,
                    // 最长连续击杀（不死亡连杀）：≥8 即达成「超神」
                    "killingSpreeMax": st.get("largestKillingSpree").and_then(|v| v.as_u64()),
                    "mvp": mvp,
                    "svp": svp,
                    // 本局击杀全队第一 + 死亡全队最少 + 助攻全队最多（缺完整队友数据时不打标）
                    "teamKdaBest": team_kda_best,
                    "items": items,
                    "summonerSpells": [sp1, sp2],
                    "keystoneRune": keystone,
                    "playedAt": g.get("gameCreationDate").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned)
                        .or_else(|| {
                            g.get("gameCreation")
                                .and_then(Value::as_i64)
                                .and_then(crate::timefmt::millis_to_rfc3339)
                        })
                        .unwrap_or_default()
                }))
            })
            .collect()
    }
}

#[cfg(test)]
mod performance_tag_tests {
    use super::*;
    use serde_json::json;

    fn game_with_target_stats(target_stats: Value, win: bool) -> Value {
        let mut participants = Vec::new();
        let mut identities = Vec::new();
        for pid in 1..=10i64 {
            let is_target = pid == 1;
            let (kills, deaths, assists, dmg) = if is_target {
                (0, 0, 0, 0)
            } else {
                // 其余人固定弱于目标；同队/敌方各 4 人
                (2, 5, 2, 8000)
            };
            let stats = if is_target {
                target_stats.clone()
            } else {
                json!({
                    "win": if pid <= 5 { win } else { !win },
                    "kills": kills, "deaths": deaths, "assists": assists,
                    "totalDamageDealtToChampions": dmg, "goldEarned": 8000,
                    "visionScore": 8, "timeCCingOthers": 0, "totalHeal": 0,
                    "totalDamageShieldedOnTeammates": 0
                })
            };
            participants.push(json!({
                "participantId": pid,
                "championId": 103,
                "spell1Id": 4, "spell2Id": 14,
                "stats": stats
            }));
            identities.push(json!({
                "participantId": pid,
                "player": { "puuid": if is_target { "me".to_string() } else { format!("p{pid}") } }
            }));
        }
        json!({
            "gameId": 4242, "queueId": 420, "gameMode": "CLASSIC", "gameDuration": 1800,
            "participantIdentities": identities, "participants": participants
        })
    }

    #[test]
    fn reads_killing_spree_and_multi_kill_from_stats() {
        let game = game_with_target_stats(
            json!({
                "win": true, "kills": 12, "deaths": 1, "assists": 8,
                "totalDamageDealtToChampions": 32000, "goldEarned": 16000,
                "visionScore": 24, "largestKillingSpree": 9, "largestMultiKill": 4
            }),
            true,
        );
        let parsed = LcuService::parse_lcu_match_list(&[game], "me", "Me", "MID", 100, 10);
        assert_eq!(parsed[0]["multiKillMax"], 4);
        assert_eq!(parsed[0]["killingSpreeMax"], 9);
        // 缺字段时输出 null，而不是臆造 0
        let no_spree = game_with_target_stats(
            json!({
                "win": true, "kills": 2, "deaths": 2, "assists": 3
            }),
            true,
        );
        let parsed = LcuService::parse_lcu_match_list(&[no_spree], "me", "Me", "MID", 100, 10);
        assert!(parsed[0]["killingSpreeMax"].is_null());
    }

    #[test]
    fn marks_team_best_mvp_and_svp_but_not_for_weak_games() {
        let mvp_game = game_with_target_stats(
            json!({
                "win": true, "kills": 12, "deaths": 1, "assists": 8,
                "totalDamageDealtToChampions": 32000, "goldEarned": 16000,
                "visionScore": 24
            }),
            true,
        );
        let parsed = LcuService::parse_lcu_match_list(&[mvp_game], "me", "Me", "MID", 100, 10);
        assert_eq!(parsed[0]["mvp"], true);
        assert_eq!(parsed[0]["svp"], false);

        let svp_game = game_with_target_stats(
            json!({
                "win": false, "kills": 9, "deaths": 4, "assists": 6,
                "totalDamageDealtToChampions": 28000, "goldEarned": 14000,
                "visionScore": 18
            }),
            false,
        );
        let parsed = LcuService::parse_lcu_match_list(&[svp_game], "me", "Me", "MID", 100, 10);
        assert_eq!(parsed[0]["mvp"], false);
        assert_eq!(parsed[0]["svp"], true);

        let weak_game = game_with_target_stats(
            json!({
                "win": true, "kills": 0, "deaths": 9, "assists": 1,
                "totalDamageDealtToChampions": 3000, "goldEarned": 5000,
                "visionScore": 3
            }),
            true,
        );
        let parsed = LcuService::parse_lcu_match_list(&[weak_game], "me", "Me", "MID", 100, 10);
        assert_eq!(parsed[0]["mvp"], false);
        assert_eq!(parsed[0]["svp"], false);
    }

    #[allow(clippy::too_many_arguments)]
    fn line_stat(
        win: bool,
        kills: u64,
        deaths: u64,
        assists: u64,
        damage: u64,
        taken: u64,
        gold: u64,
        cc: u64,
        heal: u64,
        shield: u64,
        vision: u64,
    ) -> Value {
        json!({
            "win": win,
            "kills": kills, "deaths": deaths, "assists": assists,
            "totalDamageDealtToChampions": damage,
            "totalDamageTaken": taken,
            "goldEarned": gold,
            "timeCCingOthers": cc,
            "totalHeal": heal,
            "totalDamageShieldedOnTeammates": shield,
            "visionScore": vision
        })
    }

    /// 5 名同队（pid 1 为目标玩家，pid 2..=5 为队友，均取 stats.win 对应的胜方）+ 5 名固定弱对手。
    fn game_with_lineup(target: (i64, Value), allies: [(i64, Value); 4]) -> Value {
        let mut participants = Vec::new();
        let mut identities = Vec::new();
        participants.push(json!({
            "participantId": 1, "championId": target.0,
            "spell1Id": 4, "spell2Id": 14, "stats": target.1
        }));
        identities.push(json!({ "participantId": 1, "player": { "puuid": "me" } }));
        for (idx, (champ, stats)) in allies.into_iter().enumerate() {
            let pid = idx as i64 + 2;
            participants.push(json!({
                "participantId": pid, "championId": champ,
                "spell1Id": 4, "spell2Id": 14, "stats": stats
            }));
            identities.push(json!({
                "participantId": pid, "player": { "puuid": format!("ally{pid}") }
            }));
        }
        for pid in 6..=10i64 {
            participants.push(json!({
                "participantId": pid, "championId": 103,
                "spell1Id": 4, "spell2Id": 14,
                "stats": line_stat(false, 1, 8, 2, 6000, 9000, 7000, 4, 0, 0, 6)
            }));
            identities.push(json!({
                "participantId": pid, "player": { "puuid": format!("enemy{pid}") }
            }));
        }
        json!({
            "gameId": 9001, "queueId": 420, "gameMode": "CLASSIC", "gameDuration": 1800,
            "participantIdentities": identities, "participants": participants
        })
    }

    #[test]
    fn support_utility_beats_higher_kda_teammate() {
        // 辅助锤石：1/5/18，但控制、治疗护盾、视野、参团都拉满；队里法师 10/2/5 高伤害高 KDA
        let target = (
            412,
            line_stat(true, 1, 5, 18, 5000, 12000, 8000, 35, 12000, 8000, 60),
        );
        let weak = || line_stat(true, 4, 6, 4, 6000, 11000, 9000, 10, 500, 0, 8);
        let game = game_with_lineup(
            target,
            [
                (
                    103,
                    line_stat(true, 10, 2, 5, 30000, 10000, 18000, 5, 0, 0, 10),
                ),
                (16, weak()),
                (3, weak()),
                (14, weak()),
            ],
        );
        let parsed = LcuService::parse_lcu_match_list(&[game], "me", "Me", "SUPPORT", 100, 10);
        assert_eq!(
            parsed[0]["mvp"], true,
            "高功能贡献的辅助应压过高 KDA 队友拿到 MVP"
        );
        assert_eq!(parsed[0]["svp"], false);
    }

    #[test]
    fn tank_with_low_kda_beats_clean_kda_teammate() {
        // 坦克：2/6/14，KDA 明显不如 9/1/3 的法师，但承伤、控制、参团都是队内第一
        let target = (
            3,
            line_stat(true, 2, 6, 14, 12000, 42000, 11000, 55, 2000, 0, 25),
        );
        let weak = || line_stat(true, 2, 6, 3, 9000, 12000, 10000, 8, 0, 0, 10);
        let game = game_with_lineup(
            target,
            [
                (
                    103,
                    line_stat(true, 9, 1, 3, 24000, 9000, 16000, 5, 0, 0, 8),
                ),
                (103, weak()),
                (103, weak()),
                (103, weak()),
            ],
        );
        let parsed = LcuService::parse_lcu_match_list(&[game], "me", "Me", "TOP", 100, 10);
        assert_eq!(
            parsed[0]["mvp"], true,
            "承伤/控制/参团拉满的坦克应凭定位贡献拿 MVP"
        );
    }

    #[test]
    fn does_not_mark_mvp_in_incomplete_games_or_exact_ties() {
        let strong = line_stat(true, 15, 1, 10, 40000, 20000, 20000, 40, 8000, 5000, 50);
        let full = game_with_lineup(
            (103, strong.clone()),
            [
                (103, line_stat(true, 2, 5, 3, 8000, 9000, 8000, 5, 0, 0, 8)),
                (103, line_stat(true, 2, 5, 3, 8000, 9000, 8000, 5, 0, 0, 8)),
                (103, line_stat(true, 2, 5, 3, 8000, 9000, 8000, 5, 0, 0, 8)),
                (103, line_stat(true, 2, 5, 3, 8000, 9000, 8000, 5, 0, 0, 8)),
            ],
        );
        // 完整 10 人局正常打标
        let parsed = LcuService::parse_lcu_match_list(
            std::slice::from_ref(&full),
            "me",
            "Me",
            "MID",
            100,
            10,
        );
        assert_eq!(parsed[0]["mvp"], true);

        // 不足 10 人的残局/小模式不采信
        let mut incomplete = full.clone();
        incomplete["participants"]
            .as_array_mut()
            .unwrap()
            .truncate(5);
        let parsed = LcuService::parse_lcu_match_list(&[incomplete], "me", "Me", "MID", 100, 10);
        assert_eq!(parsed[0]["mvp"], false);
        assert_eq!(parsed[0]["svp"], false);

        // 队内数据完全并列时宁可不标
        let tied = game_with_lineup(
            (103, strong.clone()),
            [
                (103, strong.clone()),
                (103, strong.clone()),
                (103, strong.clone()),
                (103, strong.clone()),
            ],
        );
        let parsed = LcuService::parse_lcu_match_list(&[tied], "me", "Me", "MID", 100, 10);
        assert_eq!(parsed[0]["mvp"], false);
        assert_eq!(parsed[0]["svp"], false);
    }

    #[test]
    fn marks_highest_damage_only_when_strictly_top() {
        let top = || line_stat(true, 5, 3, 6, 32000, 12000, 14000, 10, 0, 0, 15);
        let weak = || line_stat(true, 2, 5, 3, 9000, 11000, 9000, 4, 0, 0, 8);
        let game = game_with_lineup(
            (103, top()),
            [(103, weak()), (103, weak()), (103, weak()), (103, weak())],
        );
        let parsed = LcuService::parse_lcu_match_list(&[game], "me", "Me", "MID", 100, 10);
        assert_eq!(parsed[0]["highestDamage"], true);

        // 队友输出更高：不标
        let higher = line_stat(true, 8, 2, 6, 40000, 12000, 16000, 10, 0, 0, 15);
        let game = game_with_lineup(
            (103, top()),
            [(103, higher), (103, weak()), (103, weak()), (103, weak())],
        );
        let parsed = LcuService::parse_lcu_match_list(&[game], "me", "Me", "MID", 100, 10);
        assert_eq!(parsed[0]["highestDamage"], false);

        // 并列最高：不标
        let tied = line_stat(true, 8, 2, 6, 32000, 12000, 16000, 10, 0, 0, 15);
        let game = game_with_lineup(
            (103, top()),
            [(103, tied), (103, weak()), (103, weak()), (103, weak())],
        );
        let parsed = LcuService::parse_lcu_match_list(&[game], "me", "Me", "MID", 100, 10);
        assert_eq!(parsed[0]["highestDamage"], false);
    }

    #[test]
    fn kda_team_best_requires_top_kills_fewest_deaths_most_assists() {
        let mate =
            |k: u64, d: u64, a: u64| line_stat(true, k, d, a, 9000, 10000, 9000, 5, 0, 0, 10);
        let build = |k: u64, d: u64, a: u64| {
            game_with_lineup(
                (
                    103,
                    line_stat(true, k, d, a, 20000, 14000, 14000, 12, 0, 0, 15),
                ),
                [
                    (103, mate(6, 4, 3)),
                    (103, mate(4, 2, 10)),
                    (103, mate(2, 5, 8)),
                    (103, mate(1, 3, 7)),
                ],
            )
        };
        // 10 杀全队第一、只死 1 次全队最少、12 助攻全队最多 → 标红
        let parsed =
            LcuService::parse_lcu_match_list(&[build(10, 1, 12)], "me", "Me", "MID", 100, 10);
        assert_eq!(parsed[0]["teamKdaBest"], true);
        // 助攻不是最多
        let parsed =
            LcuService::parse_lcu_match_list(&[build(10, 1, 9)], "me", "Me", "MID", 100, 10);
        assert_eq!(parsed[0]["teamKdaBest"], false);
        // 死亡不是最少（队友只死 2 次）
        let parsed =
            LcuService::parse_lcu_match_list(&[build(10, 3, 12)], "me", "Me", "MID", 100, 10);
        assert_eq!(parsed[0]["teamKdaBest"], false);
        // 击杀不是最多（队友 11 杀）
        let game = game_with_lineup(
            (
                103,
                line_stat(true, 10, 1, 12, 20000, 14000, 14000, 12, 0, 0, 15),
            ),
            [
                (
                    103,
                    line_stat(true, 11, 4, 3, 9000, 10000, 9000, 5, 0, 0, 10),
                ),
                (103, mate(4, 2, 10)),
                (103, mate(2, 5, 8)),
                (103, mate(1, 3, 7)),
            ],
        );
        let parsed = LcuService::parse_lcu_match_list(&[game], "me", "Me", "MID", 100, 10);
        assert_eq!(parsed[0]["teamKdaBest"], false);
        // 只有本人数据的单人参战记录（列表接口未补全详情时）：无法比较，不标红
        let solo = json!({
            "gameId": 1, "queueId": 420, "gameMode": "CLASSIC", "gameDuration": 1800,
            "participantIdentities": [{ "participantId": 1, "player": { "puuid": "me" } }],
            "participants": [{
                "participantId": 1, "championId": 103,
                "stats": { "win": true, "kills": 20, "deaths": 0, "assists": 20 }
            }]
        });
        let parsed = LcuService::parse_lcu_match_list(&[solo], "me", "Me", "MID", 100, 10);
        assert_eq!(parsed[0]["teamKdaBest"], false);
    }

    #[test]
    fn support_mvp_still_wins_when_vision_total_is_zero() {
        // 大乱斗 / 海斗没有视野分：全队 visionScore 都是 0，辅助不该因此丢掉视野权重而吃亏
        let target = (
            412,
            line_stat(true, 1, 4, 16, 6000, 14000, 8000, 40, 12000, 8000, 0),
        );
        let weak = || line_stat(true, 2, 6, 4, 8000, 10000, 9000, 8, 0, 0, 0);
        let game = game_with_lineup(
            target,
            [
                (
                    103,
                    line_stat(true, 10, 2, 5, 28000, 8000, 16000, 5, 0, 0, 0),
                ),
                (16, weak()),
                (3, weak()),
                (14, weak()),
            ],
        );
        let parsed = LcuService::parse_lcu_match_list(&[game], "me", "Me", "SUPPORT", 100, 10);
        assert_eq!(parsed[0]["mvp"], true);
    }
}
