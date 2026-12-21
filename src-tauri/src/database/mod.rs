use crate::timefmt::now_rfc3339;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OptimizationTxRow {
    pub id: String,
    pub target: String,
    pub original_value: String,
    pub target_value: String,
    pub applied_at: String,
    pub restore_condition: String,
    pub status: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerNoteRow {
    pub player_key: String,
    pub alias: String,
    pub tags: Vec<String>,
    pub pinned: bool,
    pub updated_at: String,
}

pub struct AppDatabase {
    pub db_path: PathBuf,
    conn: Mutex<Connection>,
}

const CURRENT_SCHEMA_VERSION: i64 = 5;

/// 一条同队记录（由前端从选人/对局快照整理后传入）。
#[derive(Debug, Clone)]
pub struct TeammateEntry {
    pub puuid: String,
    pub display_name: String,
    pub champion_id: i64,
    /// "blue" / "red"：队友关系以可信队伍字段为准，不看排列顺序
    pub team: String,
    pub mode: Option<String>,
    pub won: Option<bool>,
    pub completed: bool,
}

impl AppDatabase {
    pub fn open(db_path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建数据目录失败: {e}"))?;
        }
        let conn = Connection::open(&db_path).map_err(|e| format!("打开 SQLite 失败: {e}"))?;
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")
            .map_err(|e| format!("配置 SQLite WAL 失败: {e}"))?;

        let db = Self {
            db_path,
            conn: Mutex::new(conn),
        };
        db.migrate()?;
        Ok(db)
    }

    fn migrate(&self) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL
            );",
        )
        .map_err(|e| format!("初始化迁移表失败: {e}"))?;

        let applied_version: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);

        if applied_version > CURRENT_SCHEMA_VERSION {
            return Err(format!(
                "数据库版本 ({applied_version}) 高于当前程序支持版本 ({CURRENT_SCHEMA_VERSION})，禁止降级读取以防损坏数据"
            ));
        }

        if applied_version < 1 {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            tx.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS account_configs (
                    account_key TEXT PRIMARY KEY,
                    region TEXT NOT NULL,
                    config_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS match_cache (
                    match_id TEXT NOT NULL,
                    region TEXT NOT NULL,
                    queue_id INTEGER NOT NULL,
                    puuid TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    played_at TEXT NOT NULL,
                    cached_at TEXT NOT NULL,
                    PRIMARY KEY (match_id, region, puuid)
                );
                CREATE INDEX IF NOT EXISTS idx_match_cache_puuid ON match_cache (puuid, played_at DESC);
                CREATE TABLE IF NOT EXISTS optimization_transactions (
                    id TEXT PRIMARY KEY,
                    target TEXT NOT NULL,
                    original_value TEXT NOT NULL,
                    target_value TEXT NOT NULL,
                    applied_at TEXT NOT NULL,
                    restore_condition TEXT NOT NULL,
                    status TEXT NOT NULL,
                    note TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS training_records (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    mode TEXT NOT NULL,
                    score REAL NOT NULL,
                    reaction_ms REAL,
                    recorded_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS ai_reviews (
                    id TEXT PRIMARY KEY,
                    match_id TEXT,
                    model_name TEXT NOT NULL,
                    report_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                ",
            )
            .map_err(|e| format!("执行 v1 迁移失败: {e}"))?;

            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![1i64, now_rfc3339()],
            )
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
        }

        if applied_version < 2 {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            tx.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS player_notes (
                    player_key TEXT PRIMARY KEY,
                    alias TEXT NOT NULL,
                    tags_json TEXT NOT NULL,
                    pinned INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_player_notes_updated ON player_notes (pinned DESC, updated_at DESC);
                CREATE INDEX IF NOT EXISTS idx_match_cache_played ON match_cache (played_at DESC);
                ",
            )
            .map_err(|e| format!("执行 v2 迁移失败: {e}"))?;

            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![2i64, now_rfc3339()],
            )
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
        }

        if applied_version < 4 {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            tx.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS teammate_encounters (
                    puuid TEXT NOT NULL,
                    display_name TEXT NOT NULL,
                    champion_id INTEGER,
                    seen_at TEXT NOT NULL,
                    PRIMARY KEY (puuid, seen_at)
                );
                CREATE INDEX IF NOT EXISTS idx_teammate_seen ON teammate_encounters (seen_at DESC);
                ",
            )
            .map_err(|e| format!("执行 v4 迁移失败: {e}"))?;

            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![4i64, now_rfc3339()],
            )
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
        }

        if applied_version < 3 {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            tx.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS app_settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                ",
            )
            .map_err(|e| format!("执行 v3 迁移失败: {e}"))?;

            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![3i64, now_rfc3339()],
            )
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
        }

        if applied_version < 5 {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            // 旧表以 (puuid, seen_at) 为主键：没有账号隔离、没有比赛身份，
            // 也区分不了敌我。旧数据原样改名保留，新表按正确维度重建。
            let has_old: i64 = tx
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'teammate_encounters'",
                    [],
                    |row| row.get(0),
                )
                .unwrap_or(0);
            if has_old > 0 {
                tx.execute_batch(
                    "ALTER TABLE teammate_encounters RENAME TO teammate_encounters_legacy;",
                )
                .map_err(|e| format!("备份旧同队表失败: {e}"))?;
            }
            tx.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS teammate_encounters (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    account_puuid TEXT NOT NULL,
                    region TEXT NOT NULL DEFAULT 'CN',
                    match_key TEXT NOT NULL,
                    puuid TEXT NOT NULL,
                    display_name TEXT NOT NULL,
                    champion_id INTEGER,
                    team TEXT NOT NULL DEFAULT 'ally',
                    mode TEXT,
                    won INTEGER,
                    completed INTEGER NOT NULL DEFAULT 0,
                    source TEXT NOT NULL DEFAULT 'match',
                    seen_at TEXT NOT NULL,
                    UNIQUE (account_puuid, match_key, puuid)
                );
                CREATE INDEX IF NOT EXISTS idx_teammate_account
                    ON teammate_encounters (account_puuid, seen_at DESC);
                CREATE INDEX IF NOT EXISTS idx_teammate_puuid
                    ON teammate_encounters (account_puuid, puuid, seen_at DESC);

                CREATE TABLE IF NOT EXISTS ai_reports (
                    id TEXT PRIMARY KEY,
                    account_puuid TEXT NOT NULL,
                    match_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    model TEXT NOT NULL,
                    payload_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_ai_reports_match
                    ON ai_reports (account_puuid, match_id, created_at DESC);
                ",
            )
            .map_err(|e| format!("执行 v5 迁移失败: {e}"))?;

            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![5i64, now_rfc3339()],
            )
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
        }

        Ok(())
    }

    /// 退出前把 WAL 落盘：崩溃/强杀后减少恢复工作量
    pub fn checkpoint(&self) {
        if let Ok(conn) = self.conn.lock() {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
    }

    /// 应用级设置持久化（关闭行为等需要跨重启保持的状态）
    pub fn set_app_setting(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![key, value, now_rfc3339()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_app_setting(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let mut stmt = conn
            .prepare("SELECT value FROM app_settings WHERE key = ?1")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![key]).map_err(|e| e.to_string())?;
        if let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let v: String = row.get(0).map_err(|e| e.to_string())?;
            return Ok(Some(v));
        }
        Ok(None)
    }

    pub fn upsert_match_cache(
        &self,
        match_id: &str,
        region: &str,
        queue_id: i64,
        puuid: &str,
        payload: &Value,
        played_at: &str,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let payload_json = serde_json::to_string(payload).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO match_cache
             (match_id, region, queue_id, puuid, payload_json, played_at, cached_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                match_id,
                region,
                queue_id,
                puuid,
                payload_json,
                played_at,
                now_rfc3339()
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 读取指定账号的战绩。
    ///
    /// 必须带 puuid：此前无过滤的 `ORDER BY played_at` 会把多个账号的战绩混在一起，
    /// 换号后统计直接串味。`region` 仅用于同 puuid 跨区数据的兜底过滤。
    pub fn list_matches_for_identity(
        &self,
        region: Option<&str>,
        puuid: &str,
        limit: usize,
    ) -> Result<Vec<Value>, String> {
        if puuid.trim().is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let mut out = Vec::new();
        match region.filter(|r| !r.trim().is_empty()) {
            Some(region) => {
                let mut stmt = conn
                    .prepare(
                        "SELECT payload_json FROM match_cache
                         WHERE puuid = ?1 AND region = ?2
                         ORDER BY played_at DESC LIMIT ?3",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![puuid, region, limit as i64], |r| {
                        r.get::<_, String>(0)
                    })
                    .map_err(|e| e.to_string())?;
                for item in rows {
                    if let Ok(json_str) = item {
                        if let Ok(val) = serde_json::from_str::<Value>(&json_str) {
                            out.push(val);
                        }
                    }
                }
            }
            None => {
                let mut stmt = conn
                    .prepare(
                        "SELECT payload_json FROM match_cache
                         WHERE puuid = ?1 ORDER BY played_at DESC LIMIT ?2",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![puuid, limit as i64], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                for item in rows {
                    if let Ok(json_str) = item {
                        if let Ok(val) = serde_json::from_str::<Value>(&json_str) {
                            out.push(val);
                        }
                    }
                }
            }
        }
        Ok(out)
    }

    /// 该账号在本地是否已有记录（用于「本地历史账号」列表）
    pub fn list_local_identities(&self) -> Result<Vec<(String, String, String)>, String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT puuid, region, MAX(played_at) AS last_played
                 FROM match_cache GROUP BY puuid, region
                 ORDER BY last_played DESC LIMIT 20",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_player_note(
        &self,
        player_key: &str,
        alias: &str,
        tags: &[String],
        pinned: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let tags_json = serde_json::to_string(tags).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO player_notes (player_key, alias, tags_json, pinned, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                player_key,
                alias,
                tags_json,
                if pinned { 1i64 } else { 0i64 },
                now_rfc3339()
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_player_notes(&self) -> Result<Vec<PlayerNoteRow>, String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT player_key, alias, tags_json, pinned, updated_at
                 FROM player_notes ORDER BY pinned DESC, updated_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let tags_raw: String = r.get(2)?;
                let tags: Vec<String> = serde_json::from_str(&tags_raw).unwrap_or_default();
                Ok(PlayerNoteRow {
                    player_key: r.get(0)?,
                    alias: r.get(1)?,
                    tags,
                    pinned: r.get::<_, i64>(3)? != 0,
                    updated_at: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn delete_player_note(&self, player_key: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        conn.execute(
            "DELETE FROM player_notes WHERE player_key = ?1",
            params![player_key],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn insert_optimization_tx(&self, row: &OptimizationTxRow) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO optimization_transactions
             (id, target, original_value, target_value, applied_at, restore_condition, status, note)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                row.id,
                row.target,
                row.original_value,
                row.target_value,
                row.applied_at,
                row.restore_condition,
                row.status,
                row.note
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_pending_optimizations(&self) -> Result<Vec<OptimizationTxRow>, String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, target, original_value, target_value, applied_at, restore_condition, status, note
                 FROM optimization_transactions WHERE status = 'applied' ORDER BY applied_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(OptimizationTxRow {
                    id: r.get(0)?,
                    target: r.get(1)?,
                    original_value: r.get(2)?,
                    target_value: r.get(3)?,
                    applied_at: r.get(4)?,
                    restore_condition: r.get(5)?,
                    status: r.get(6)?,
                    note: r.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn mark_optimization_restored(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        conn.execute(
            "UPDATE optimization_transactions SET status = 'restored' WHERE id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 记录一次「同队遇到」。
    ///
    /// 规则：
    /// - 必须带账号与比赛会话标识，否则无法按账号隔离、也无法去重；
    /// - 只记录己方队伍（`team == self_team`），敌方不进入同队档案；
    /// - 同一场比赛重复刷新只更新不新增（UNIQUE 约束 + upsert）。
    pub fn record_teammates(
        &self,
        account_puuid: &str,
        region: &str,
        match_key: &str,
        self_team: &str,
        entries: &[TeammateEntry],
    ) -> Result<usize, String> {
        if entries.is_empty() {
            return Ok(0);
        }
        if account_puuid.trim().is_empty() {
            return Err("未识别到当前账号，暂不记录同队数据".into());
        }
        if match_key.trim().is_empty() {
            return Err("缺少比赛会话标识，暂不记录同队数据".into());
        }
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let seen_at = now_rfc3339();
        let mut written = 0usize;
        for entry in entries {
            if entry.puuid.trim().is_empty() || entry.puuid == account_puuid {
                continue;
            }
            // 无法确认是自己队伍的一律不记
            if entry.team != self_team {
                continue;
            }
            let won = entry.won.map(|w| if w { 1i64 } else { 0i64 });
            let ok = conn
                .execute(
                    "INSERT INTO teammate_encounters
                        (account_puuid, region, match_key, puuid, display_name, champion_id,
                         team, mode, won, completed, source, seen_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'match', ?11)
                     ON CONFLICT (account_puuid, match_key, puuid) DO UPDATE SET
                        display_name = excluded.display_name,
                        champion_id  = excluded.champion_id,
                        mode         = COALESCE(excluded.mode, teammate_encounters.mode),
                        won          = COALESCE(excluded.won, teammate_encounters.won),
                        completed    = MAX(teammate_encounters.completed, excluded.completed),
                        seen_at      = excluded.seen_at,
                        -- id 自增到新值，让「最近英雄」的排序与「最后一次写入」严格一致：
                        -- 只按 seen_at 排序时，同一批次写入的时间戳可能完全相同，
                        -- 排序会退化成随机（属性测试就是这么发现反例的）。
                        id           = (SELECT IFNULL(MAX(id), 0) + 1 FROM teammate_encounters)",
                    params![
                        account_puuid,
                        region,
                        match_key,
                        entry.puuid,
                        entry.display_name,
                        entry.champion_id,
                        entry.team,
                        entry.mode,
                        won,
                        if entry.completed { 1i64 } else { 0i64 },
                        seen_at
                    ],
                )
                .is_ok();
            if ok {
                written += 1;
            }
        }
        Ok(written)
    }

    /// 同队记录汇总：按玩家聚合。
    ///
    /// 最近英雄与最近昵称必须取自「最近一条记录」，不能用 MAX(champion_id)——
    /// 那只是数值最大的英雄 ID，和最近玩什么无关。
    pub fn list_teammates(&self, account_puuid: &str, limit: usize) -> Result<Vec<Value>, String> {
        if account_puuid.trim().is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let mut stmt = conn
            .prepare(
                "WITH mine AS (
                     SELECT * FROM teammate_encounters WHERE account_puuid = ?1
                 ),
                 latest AS (
                     SELECT puuid, display_name, champion_id, mode,
                            ROW_NUMBER() OVER (PARTITION BY puuid ORDER BY seen_at DESC, id DESC) AS rn
                     FROM mine
                 )
                 SELECT l.display_name,
                        COUNT(m.id) AS encounters,
                        MAX(m.seen_at) AS last_seen,
                        l.champion_id,
                        l.mode,
                        SUM(CASE WHEN m.won = 1 THEN 1 ELSE 0 END) AS wins,
                        SUM(CASE WHEN m.won IS NOT NULL THEN 1 ELSE 0 END) AS decided,
                        SUM(CASE WHEN m.completed = 1 THEN 1 ELSE 0 END) AS completed,
                        MIN(m.seen_at) AS first_seen,
                        l.puuid
                 FROM mine m
                 JOIN latest l ON l.puuid = m.puuid AND l.rn = 1
                 GROUP BY m.puuid
                 ORDER BY last_seen DESC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![account_puuid, limit as i64], |r| {
                Ok(serde_json::json!({
                    "displayName": r.get::<_, String>(0)?,
                    "encounters": r.get::<_, i64>(1)?,
                    "lastSeen": r.get::<_, String>(2)?,
                    "championId": r.get::<_, Option<i64>>(3)?,
                    "mode": r.get::<_, Option<String>>(4)?,
                    "wins": r.get::<_, Option<i64>>(5)?.unwrap_or(0),
                    "decided": r.get::<_, Option<i64>>(6)?.unwrap_or(0),
                    "completed": r.get::<_, Option<i64>>(7)?.unwrap_or(0),
                    "firstSeen": r.get::<_, Option<String>>(8)?,
                    "puuid": r.get::<_, String>(9)?,
                }))
            })
            .map_err(|e| e.to_string())?;
        // 行解析失败直接跳过：单条坏数据不该让整张列表报错
        Ok(rows.flatten().collect())
    }

    /// 保存一份单局复盘报告：按「账号 + 比赛」隔离，同一场比赛可以有多份历史报告。
    pub fn save_ai_report(
        &self,
        id: &str,
        account_puuid: &str,
        match_id: &str,
        model: &str,
        payload: &Value,
    ) -> Result<(), String> {
        if account_puuid.trim().is_empty() || match_id.trim().is_empty() {
            return Err("缺少账号或比赛标识，无法保存复盘".into());
        }
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO ai_reports
                (id, account_puuid, match_id, created_at, model, payload_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                id,
                account_puuid,
                match_id,
                now_rfc3339(),
                model,
                payload.to_string()
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_ai_reports(
        &self,
        account_puuid: &str,
        match_id: &str,
        limit: usize,
    ) -> Result<Vec<Value>, String> {
        if account_puuid.trim().is_empty() || match_id.trim().is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, created_at, model, payload_json FROM ai_reports
                 WHERE account_puuid = ?1 AND match_id = ?2
                 ORDER BY created_at DESC LIMIT ?3",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![account_puuid, match_id, limit as i64], |r| {
                let raw: String = r.get(3)?;
                Ok(serde_json::json!({
                    "id": r.get::<_, String>(0)?,
                    "createdAt": r.get::<_, String>(1)?,
                    "model": r.get::<_, String>(2)?,
                    "report": serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null),
                }))
            })
            .map_err(|e| e.to_string())?;
        // 行解析失败直接跳过：单条坏数据不该让整张列表报错
        Ok(rows.flatten().collect())
    }

    /// 一致性备份。
    ///
    /// 旧实现是「WAL checkpoint 后复制文件」：checkpoint 与复制之间存在窗口，
    /// 期间有写入就会拿到撕裂的快照。这里改用 SQLite 官方 Online Backup API，
    /// 由引擎保证并发写下的快照一致；备份完成后还会实际打开一次并校验完整性。
    pub fn backup_to(&self, backup_dir: &Path, label: &str) -> Result<PathBuf, String> {
        use rusqlite::backup::Backup;
        use std::time::Duration;

        std::fs::create_dir_all(backup_dir).map_err(|e| e.to_string())?;
        let target = backup_dir.join(format!("shanghao-lol-{label}.db"));
        if target.exists() {
            std::fs::remove_file(&target).map_err(|e| format!("清理旧备份失败: {e}"))?;
        }

        {
            let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
            let mut dst = rusqlite::Connection::open(&target)
                .map_err(|e| format!("创建备份数据库失败: {e}"))?;
            let backup = Backup::new(&conn, &mut dst).map_err(|e| e.to_string())?;
            backup
                .run_to_completion(256, Duration::from_millis(5), None)
                .map_err(|e| format!("SQLite 在线备份失败: {e}"))?;
        }

        // 验证：能打开、完整性检查通过、Schema 版本可读
        let verify =
            rusqlite::Connection::open(&target).map_err(|e| format!("备份无法打开: {e}"))?;
        let integrity: String = verify
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .map_err(|e| format!("完整性检查失败: {e}"))?;
        if integrity != "ok" {
            let _ = std::fs::remove_file(&target);
            return Err(format!("备份完整性检查未通过：{integrity}"));
        }
        let schema_version: Option<i64> = verify
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |r| {
                r.get(0)
            })
            .ok();
        if schema_version.is_none() {
            let _ = std::fs::remove_file(&target);
            return Err("备份缺少 schema_migrations，判定为不可用".into());
        }
        Ok(target)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;
    use serde_json::json;
    use std::collections::HashMap;

    /// 一条随机写入：同队记录的全部输入维度
    fn arb_write() -> impl Strategy<Value = (String, String, String, String, i64, bool, bool)> {
        (
            prop::sample::select(vec!["acc-a".to_string(), "acc-b".to_string()]),
            prop::sample::select(vec!["m1".to_string(), "m2".to_string(), "m3".to_string()]),
            prop::sample::select(vec!["p1".to_string(), "p2".to_string(), "p3".to_string()]),
            prop::sample::select(vec!["blue".to_string(), "red".to_string()]),
            1i64..40,
            any::<bool>(), // carried: 是否带队伍字段（false 时传空串，模拟不可信）
            any::<bool>(), // completed
        )
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(120))]

        /// 模型测试：随机写入序列后，数据库聚合结果必须等于一个独立参考模型。
        ///
        /// 覆盖三条历史 bug：
        /// 1. 同一场重复刷新会重复计数 → 参考模型用 HashSet 语义，count 只能是 1
        /// 2. 敌方被写进同队档案 → 参考模型只收 team == self_team
        /// 3. 「最近英雄」取成 MAX(champion_id) → 参考模型是「最后一次写入」
        #[test]
        fn teammate_aggregation_matches_reference_model(
            writes in prop::collection::vec(arb_write(), 1..25),
            self_team in prop::sample::select(vec!["blue".to_string(), "red".to_string()]),
        ) {
            let tmp = std::env::temp_dir().join(format!("sh_lol_prop_{}.db", rand::random::<u32>()));
            let db = AppDatabase::open(tmp.clone()).expect("open db");
            let account = "acc-a";

            // 参考模型：(match, puuid) 去重后计数；每个 puuid 记「最后一次写入的英雄」
            let mut matches_per_puuid: HashMap<String, std::collections::HashSet<String>> = HashMap::new();
            let mut last_champ: HashMap<String, i64> = HashMap::new();

            let mut apply = |acc: &String, match_key: &String, puuid: &String, team: &String, champ: &i64, has_team: &bool, completed: &bool| {
                let team_field = if *has_team { team.clone() } else { String::new() };
                let entry = TeammateEntry {
                    puuid: puuid.clone(),
                    display_name: format!("name-{puuid}"),
                    champion_id: *champ,
                    team: team_field.clone(),
                    mode: None,
                    won: None,
                    completed: *completed,
                };
                let _ = db.record_teammates(acc, "CN", match_key, &self_team, std::slice::from_ref(&entry));
                if acc == account && &team_field == &self_team {
                    matches_per_puuid
                        .entry(puuid.clone())
                        .or_default()
                        .insert(match_key.clone());
                    last_champ.insert(puuid.clone(), *champ);
                }
            };

            for (acc, match_key, puuid, team, champ, has_team, completed) in &writes {
                apply(acc, match_key, puuid, team, champ, has_team, completed);
            }
            // 幂等性：整批再写一次，计数不能翻倍
            for (acc, match_key, puuid, team, champ, has_team, completed) in &writes {
                apply(acc, match_key, puuid, team, champ, has_team, completed);
            }

            let rows = db.list_teammates(account, 100).expect("list");
            prop_assert_eq!(rows.len(), matches_per_puuid.len());

            for row in rows {
                let name = row.get("displayName").and_then(|v| v.as_str()).unwrap_or_default().to_string();
                let puuid = name.trim_start_matches("name-").to_string();
                let encounters = row.get("encounters").and_then(|v| v.as_i64()).unwrap_or(0);
                let expected = matches_per_puuid.get(&puuid).map(|s| s.len()).unwrap_or(0) as i64;
                prop_assert_eq!(encounters, expected, "同队次数必须等于去重后的比赛数");

                // 最近英雄 = 最后一次写入，而不是数值最大的 champion_id
                if let Some(champ) = last_champ.get(&puuid) {
                    let got = row.get("championId").and_then(|v| v.as_i64());
                    prop_assert_eq!(got, Some(*champ), "最近英雄必须取最后一次写入");
                }
            }

            let _ = std::fs::remove_file(&tmp);
        }
    }

    #[test]
    fn sqlite_migration_and_tx_roundtrip() {
        let tmp = std::env::temp_dir().join(format!("sh_lol_test_{}.db", rand::random::<u32>()));
        let db = AppDatabase::open(tmp.clone()).expect("open db");
        let tx = OptimizationTxRow {
            id: "tx-1".into(),
            target: "power_plan".into(),
            original_value: "381b4222-f694-41f0-9685-ff5bb260df2e".into(),
            target_value: "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c".into(),
            applied_at: now_rfc3339(),
            restore_condition: "on_exit".into(),
            status: "applied".into(),
            note: "test".into(),
        };
        db.insert_optimization_tx(&tx).expect("insert");
        let pending = db.list_pending_optimizations().expect("list");
        assert_eq!(pending.len(), 1);
        db.mark_optimization_restored("tx-1").expect("restore");
        assert!(db.list_pending_optimizations().expect("list").is_empty());

        // Test v2 player_notes & match_cache DAO
        db.upsert_player_note("测试玩家#1234", "节奏好", &["大腿".into()], true)
            .expect("upsert note");
        let notes = db.list_player_notes().expect("list notes");
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].alias, "节奏好");
        db.delete_player_note("测试玩家#1234").expect("del note");
        assert!(db.list_player_notes().expect("list notes").is_empty());

        db.upsert_match_cache(
            "CN_1001",
            "HN1",
            420,
            "puuid-self",
            &json!({"championId": 103, "win": true}),
            "2026-12-08T10:00:00Z",
        )
        .expect("cache match");
        // 只返回该账号的记录
        let cached = db
            .list_matches_for_identity(Some("HN1"), "puuid-self", 10)
            .expect("list matches");
        assert_eq!(cached.len(), 1);
        assert_eq!(cached[0]["championId"], 103);

        // 另一个账号看不到这条记录（v0.3.0 的查询没有 puuid 过滤，会串号）
        let other = db
            .list_matches_for_identity(Some("HN1"), "puuid-other", 10)
            .expect("list other");
        assert!(other.is_empty());
        // 空 puuid 不允许返回全表
        assert!(db
            .list_matches_for_identity(None, "  ", 10)
            .expect("empty identity")
            .is_empty());

        // 关键回归：迁移完成后必须能再次打开，否则第二次启动会直接 panic
        drop(db);
        let reopened = AppDatabase::open(tmp.clone()).expect("reopen migrated db");
        let applied: i64 = reopened
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert!(
            applied <= CURRENT_SCHEMA_VERSION,
            "迁移版本 {applied} 超过常量 {CURRENT_SCHEMA_VERSION}"
        );
        drop(reopened);
        let _ = std::fs::remove_file(tmp);
    }

    #[test]
    fn online_backup_is_consistent_and_readable() {
        let tmp = std::env::temp_dir().join(format!("sh_lol_bk_{}.db", rand::random::<u32>()));
        let db = AppDatabase::open(tmp.clone()).expect("open db");
        db.upsert_match_cache(
            "CN_2002",
            "CN",
            420,
            "puuid-backup",
            &json!({"championId": 145}),
            "2026-12-10T09:00:00Z",
        )
        .expect("seed");

        let backup_dir =
            std::env::temp_dir().join(format!("sh_lol_bkdir_{}", rand::random::<u32>()));
        let path = db.backup_to(&backup_dir, "unit").expect("backup");

        // 备份必须能独立打开、完整性通过、内容一致
        let verify = rusqlite::Connection::open(&path).expect("open backup");
        let integrity: String = verify
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .expect("integrity");
        assert_eq!(integrity, "ok");
        let count: i64 = verify
            .query_row("SELECT COUNT(*) FROM match_cache", [], |r| r.get(0))
            .expect("count");
        assert_eq!(count, 1);

        let _ = std::fs::remove_file(tmp);
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_dir_all(backup_dir);
    }
}
