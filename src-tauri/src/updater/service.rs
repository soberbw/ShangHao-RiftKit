//! 独立更新服务：检查 → 下载 → 校验 → 暂存 → 由辅助进程在退出后替换。
//!
//! 设计约束（对应 docs/UPDATE_PROTOCOL.md）：
//! - 只接受 HTTPS 更新源；清单体积与安装包体积都有硬上限
//! - 任何阶段都必须先验签（Ed25519）+ 校验 SHA-256，再落盘
//! - 正式版内置固定清单地址与发布者公钥；两者缺一都**不做**自动更新
//! - 替换由独立辅助进程 `riftkit-updater.exe` 完成，主程序不覆盖自身
//!
//! 为什么不用「下载完立即重启」：Windows 无法覆盖正在运行的 exe。
//! 主程序只负责把校验过的包放到磁盘，然后启动辅助进程；辅助进程等旧进程
//! 退出后再换文件、再校验、必要时回滚，最后按需重启。

use super::{verify_manifest_signature, verify_update_package, UpdateManifest};
use crate::game::ClientPhase;
use crate::security::sha256_hex;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;

/// 清单体积上限：256 KiB，正常清单只有几 KB
pub const MAX_MANIFEST_BYTES: usize = 256 * 1024;
/// 安装包体积上限：256 MiB（当前 exe 约 24 MB）
pub const MAX_PACKAGE_BYTES: u64 = 256 * 1024 * 1024;

/// 启动时由宿主通过「启动兜底路径」替换过 exe：本次进程仍是旧代码，
/// 本轮不要再检查更新，避免把刚装上的版本又下载一遍。
static STARTUP_APPLIED: AtomicBool = AtomicBool::new(false);

pub fn mark_startup_applied() {
    STARTUP_APPLIED.store(true, Ordering::SeqCst);
}

pub fn startup_applied() -> bool {
    STARTUP_APPLIED.load(Ordering::SeqCst)
}

/// 是否由更新辅助进程以静默方式拉起（只驻留托盘，不弹主窗口）。
pub fn launched_silent<I: IntoIterator<Item = String>>(args: I) -> bool {
    args.into_iter().skip(1).any(|arg| arg == "--silent")
}

/// 这些阶段里用户在排队 / 选人 / 对局中：不检查更新，更不下载占带宽。
pub fn should_pause_auto_update(phase: ClientPhase) -> bool {
    matches!(
        phase,
        ClientPhase::Matchmaking
            | ClientPhase::ReadyCheck
            | ClientPhase::ChampSelect
            | ClientPhase::Loading
            | ClientPhase::InGame
            | ClientPhase::Reconnecting
    )
}

/// 允许在后台静默重启应用更新的阶段：客户端没开、刚登录、在大厅待机或刚打完。
///
/// 选人 / 排队 / 对局中绝不重启，避免打断 HUD 钩子、自动选禁与战况面板。
pub fn phase_allows_idle_restart(phase: ClientPhase) -> bool {
    matches!(
        phase,
        ClientPhase::Stopped
            | ClientPhase::NotInstalled
            | ClientPhase::Login
            | ClientPhase::Lobby
            | ClientPhase::PostGame
    )
}

/// 清理 `updates/` 里不再被 `pending-update.json` 引用的旧暂存包与半截 `.part`。
///
/// 下载失败、重复检查都可能留下 `staged-*.exe(.part)`；只删这两种名字，
/// 不碰日志与其它文件。当前待应用的包会被保留。
pub fn cleanup_stale_staging(data_dir: &Path) {
    let keep = read_pending_update(data_dir).and_then(|p| {
        PathBuf::from(p.staged_path)
            .file_name()
            .map(|n| n.to_string_lossy().to_ascii_lowercase())
    });
    let Ok(entries) = std::fs::read_dir(data_dir.join("updates")) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        let is_staged =
            name.starts_with("staged-") && (name.ends_with(".exe") || name.ends_with(".exe.part"));
        if !is_staged || keep.as_deref() == Some(name.as_str()) {
            continue;
        }
        if entry.path().is_file() {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// 正式版内置的更新清单地址（稳定入口，始终指向最新正式 Release）
pub const DEFAULT_FEED_URL: &str =
    "https://github.com/soberbw/ShangHao-RiftKit/releases/latest/download/latest.json";

/// 固定发布者公钥（Ed25519，32 字节 hex）。私钥只存在于发布环境 Secret 中。
pub const DEFAULT_PUBLIC_KEY_HEX: &str =
    "a7f8fb0bf4944bef92e869884d04f138aa6bb8297f9986eb8f7fd446cf1dec8b";

const FEED_TIMEOUT_SECS: u64 = 20;
const STAGED_UPDATE_FILE: &str = "pending-update.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdatePhase {
    Idle,
    Checking,
    Available,
    Downloading,
    Staged,
    Failed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub phase: UpdatePhase,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub changelog: Option<String>,
    pub signature_verified: bool,
    pub staged_path: Option<String>,
    pub message: Option<String>,
    pub checked_at: Option<String>,
}

impl UpdateStatus {
    fn idle(current: &str) -> Self {
        Self {
            phase: UpdatePhase::Idle,
            current_version: current.to_string(),
            latest_version: None,
            changelog: None,
            signature_verified: false,
            staged_path: None,
            message: None,
            checked_at: None,
        }
    }
}

/// `pending-update.json`：暂存成功后写入，辅助进程据此替换可执行文件
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingUpdate {
    pub version: String,
    pub staged_path: String,
    pub sha256: String,
    /// 通过签名校验的清单原文：辅助进程在替换文件前会重新验一次
    #[serde(default)]
    pub manifest_json: Option<String>,
}

pub struct UpdateService {
    current_version: String,
    status: RwLock<UpdateStatus>,
    manifest: RwLock<Option<UpdateManifest>>,
    feed_url: RwLock<Option<String>>,
    public_key: RwLock<Option<[u8; 32]>>,
    client: reqwest::Client,
    /// 检查 / 下载互斥：宿主、界面、后台定时器可能同时触发
    cycle_lock: tokio::sync::Mutex<()>,
}

impl UpdateService {
    pub fn new(current_version: &str) -> Arc<Self> {
        Arc::new(Self {
            current_version: current_version.to_string(),
            status: RwLock::new(UpdateStatus::idle(current_version)),
            manifest: RwLock::new(None),
            feed_url: RwLock::new(None),
            public_key: RwLock::new(None),
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(FEED_TIMEOUT_SECS))
                .user_agent(concat!("ShangHao-RiftKit/", env!("CARGO_PKG_VERSION")))
                .build()
                .unwrap_or_default(),
            cycle_lock: tokio::sync::Mutex::new(()),
        })
    }

    /// 配置更新源与公钥。公钥是 32 字节 Ed25519 的 hex。
    pub fn configure(&self, feed_url: Option<String>, public_key_hex: Option<String>) {
        if let Ok(mut guard) = self.feed_url.write() {
            *guard = feed_url.filter(|u| !u.trim().is_empty());
        }
        if let Ok(mut guard) = self.public_key.write() {
            *guard = public_key_hex
                .and_then(|hex_str| hex::decode(hex_str.trim()).ok())
                .and_then(|bytes| bytes.try_into().ok());
        }
    }

    /// 使用内置的正式发行地址与公钥（发布版默认走这里）
    pub fn configure_defaults(&self) {
        self.configure(
            Some(DEFAULT_FEED_URL.to_string()),
            Some(DEFAULT_PUBLIC_KEY_HEX.to_string()),
        );
    }

    pub fn is_configured(&self) -> bool {
        let feed = self.feed_url.read().map(|g| g.is_some()).unwrap_or(false);
        let key = self.public_key.read().map(|g| g.is_some()).unwrap_or(false);
        feed && key
    }

    pub fn feed_url(&self) -> Option<String> {
        self.feed_url.read().ok().and_then(|g| g.clone())
    }

    pub fn status(&self) -> UpdateStatus {
        self.status
            .read()
            .map(|s| s.clone())
            .unwrap_or_else(|_| UpdateStatus::idle(&self.current_version))
    }

    fn set_status(&self, mutate: impl FnOnce(&mut UpdateStatus)) {
        if let Ok(mut guard) = self.status.write() {
            mutate(&mut guard);
        }
    }

    /// 检查更新：抓清单 → 验签 → 版本比较。
    pub async fn check(&self) -> UpdateStatus {
        {
            // 已就绪的更新不需要重复检查，避免覆盖暂存结果
            let current = self.status();
            if current.phase == UpdatePhase::Staged {
                return current;
            }
        }

        self.set_status(|s| {
            s.phase = UpdatePhase::Checking;
            s.message = None;
        });

        let feed = self.feed_url.read().ok().and_then(|g| g.clone());
        let key = self.public_key.read().ok().and_then(|g| *g);

        let (Some(feed), Some(key)) = (feed, key) else {
            let message =
                "未配置更新源或更新公钥：无法验证发布者身份，因此不提供自动更新".to_string();
            self.set_status(|s| {
                s.phase = UpdatePhase::Failed;
                s.message = Some(message.clone());
            });
            return self.status();
        };

        match self.fetch_manifest(&feed, &key).await {
            Ok(manifest) => {
                // 「已是最新」不是失败：保持 idle，避免被后台退避逻辑当成错误重试
                let current = super::parse_semver_tuple(&self.current_version).unwrap_or((0, 0, 0));
                let target = super::parse_semver_tuple(&manifest.version).unwrap_or((0, 0, 0));
                let is_newer = target > current;
                self.set_status(|s| {
                    s.phase = if is_newer {
                        UpdatePhase::Available
                    } else {
                        UpdatePhase::Idle
                    };
                    s.latest_version = Some(manifest.version.clone());
                    s.changelog = Some(manifest.changelog.clone());
                    s.signature_verified = true;
                    s.checked_at = Some(crate::timefmt::now_rfc3339());
                    s.message = Some(if is_newer {
                        format!("发现新版本 {}", manifest.version)
                    } else {
                        format!("已是最新版本（{}）", self.current_version)
                    });
                });
                if is_newer {
                    if let Ok(mut guard) = self.manifest.write() {
                        *guard = Some(manifest);
                    }
                }
            }
            Err(message) => {
                self.set_status(|s| {
                    s.phase = UpdatePhase::Failed;
                    s.message = Some(message);
                    s.checked_at = Some(crate::timefmt::now_rfc3339());
                });
            }
        }
        self.status()
    }

    /// 一次完整的「检查 → 有新版就下载暂存」，供后台定时器与宿主 `checkUpdate` 共用。
    pub async fn run_cycle(&self, data_dir: &Path) -> UpdateStatus {
        let _guard = self.cycle_lock.lock().await;
        let status = self.check().await;
        if status.phase == UpdatePhase::Available {
            match self.download_and_stage_inner(data_dir).await {
                Ok(staged) => staged,
                Err(_) => self.status(),
            }
        } else {
            status
        }
    }

    async fn fetch_manifest(&self, feed: &str, key: &[u8; 32]) -> Result<UpdateManifest, String> {
        if !feed.starts_with("https://") {
            return Err("更新源必须使用 HTTPS".into());
        }
        let response = self
            .client
            .get(feed)
            .send()
            .await
            .map_err(|e| format!("获取更新清单失败: {e}"))?;
        if !response.status().is_success() {
            return Err(format!("更新清单返回 HTTP {}", response.status()));
        }
        if let Some(len) = response.content_length() {
            if len as usize > MAX_MANIFEST_BYTES {
                return Err("更新清单体积异常，已拒绝解析".into());
            }
        }
        let bytes = response
            .bytes()
            .await
            .map_err(|e| format!("读取更新清单失败: {e}"))?;
        if bytes.len() > MAX_MANIFEST_BYTES {
            return Err("更新清单体积异常，已拒绝解析".into());
        }

        let manifest: UpdateManifest =
            serde_json::from_slice(&bytes).map_err(|e| format!("更新清单格式错误: {e}"))?;

        verify_manifest_signature(&manifest, key)?;
        // 版本高低由调用方判断：同版本或更低版本是「已是最新」，不是校验失败
        super::parse_semver_tuple(&manifest.version)?;
        Ok(manifest)
    }

    /// 下载并校验安装包，成功后写入 pending 标记，等辅助进程或下次启动应用。
    pub async fn download_and_stage(&self, data_dir: &Path) -> Result<UpdateStatus, String> {
        let _guard = self.cycle_lock.lock().await;
        self.download_and_stage_inner(data_dir).await
    }

    /// 已持有 `cycle_lock` 时使用的实现，避免同一把锁重入死锁。
    async fn download_and_stage_inner(&self, data_dir: &Path) -> Result<UpdateStatus, String> {
        let manifest = self
            .manifest
            .read()
            .ok()
            .and_then(|g| g.clone())
            .ok_or_else(|| "还没有可用的更新清单，请先检查更新".to_string())?;
        let key = self
            .public_key
            .read()
            .ok()
            .and_then(|g| *g)
            .ok_or_else(|| "未配置更新公钥，拒绝下载".to_string())?;

        self.set_status(|s| {
            s.phase = UpdatePhase::Downloading;
            s.message = None;
        });

        let response = self
            .client
            .get(&manifest.download_url)
            .send()
            .await
            .map_err(|e| {
                let message = format!("下载失败: {e}");
                self.set_status(|s| {
                    s.phase = UpdatePhase::Failed;
                    s.message = Some(message.clone());
                });
                message
            })?;
        if !response.status().is_success() {
            let message = format!("下载返回 HTTP {}", response.status());
            self.set_status(|s| {
                s.phase = UpdatePhase::Failed;
                s.message = Some(message.clone());
            });
            return Err(message);
        }
        if let Some(len) = response.content_length() {
            if len > MAX_PACKAGE_BYTES {
                return Err("安装包超出体积上限，已拒绝下载".into());
            }
        }

        let mut bytes: Vec<u8> = Vec::new();
        let mut stream = response;
        while let Some(chunk) = stream.chunk().await.map_err(|e| format!("下载中断: {e}"))? {
            if bytes.len() as u64 + chunk.len() as u64 > MAX_PACKAGE_BYTES {
                let message = "安装包超出体积上限，已中止".to_string();
                self.set_status(|s| {
                    s.phase = UpdatePhase::Failed;
                    s.message = Some(message.clone());
                });
                return Err(message);
            }
            bytes.extend_from_slice(&chunk);
        }

        let staging_dir = data_dir.join("updates");
        std::fs::create_dir_all(&staging_dir).map_err(|e| format!("创建暂存目录失败: {e}"))?;
        verify_update_package(&manifest, &self.current_version, &bytes, &key, &staging_dir)
            .map_err(|e| {
                self.set_status(|s| {
                    s.phase = UpdatePhase::Failed;
                    s.message = Some(e.clone());
                });
                e
            })?;

        // 先写 .part 再改名：中途失败不会留下一个看起来可用的半截 exe
        let staged = staging_dir.join(format!("staged-{}.exe", manifest.version));
        let part = staged.with_extension("exe.part");
        std::fs::write(&part, &bytes).map_err(|e| format!("写入暂存文件失败: {e}"))?;

        // 再读一次校验落盘结果，避免磁盘写坏
        let written = std::fs::read(&part).map_err(|e| format!("回读暂存文件失败: {e}"))?;
        if sha256_hex(&written) != sha256_hex(&bytes) {
            let _ = std::fs::remove_file(&part);
            return Err("暂存文件校验失败，已删除".into());
        }
        std::fs::rename(&part, &staged).map_err(|e| format!("提交暂存文件失败: {e}"))?;

        let pending = PendingUpdate {
            version: manifest.version.clone(),
            staged_path: staged.to_string_lossy().to_string(),
            sha256: manifest.sha256.clone(),
            manifest_json: Some(
                serde_json::to_string(&manifest).map_err(|e| format!("序列化清单失败: {e}"))?,
            ),
        };
        let marker = data_dir.join(STAGED_UPDATE_FILE);
        std::fs::write(
            &marker,
            serde_json::to_vec_pretty(&pending).map_err(|e| e.to_string())?,
        )
        .map_err(|e| format!("写入更新标记失败: {e}"))?;

        cleanup_stale_staging(data_dir);

        self.set_status(|s| {
            s.phase = UpdatePhase::Staged;
            s.staged_path = Some(staged.to_string_lossy().to_string());
            s.latest_version = Some(manifest.version.clone());
            s.message = Some(format!(
                "{} 已下载并校验，退出或空闲时会自动生效",
                manifest.version
            ));
        });
        Ok(self.status())
    }
}

fn pending_marker(data_dir: &Path) -> PathBuf {
    data_dir.join(STAGED_UPDATE_FILE)
}

pub fn read_pending_update(data_dir: &Path) -> Option<PendingUpdate> {
    let raw = std::fs::read(pending_marker(data_dir)).ok()?;
    serde_json::from_slice::<PendingUpdate>(&raw).ok()
}

/// 辅助进程是否已经被拉起。退出事件与宿主 requestUpdate 可能同时触发，
/// 这个标记保证一次更新只启动一个替换者。
static HELPER_LAUNCHED: AtomicBool = AtomicBool::new(false);

/// 辅助进程路径：与主程序同目录。
pub fn helper_binary() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let helper = exe.with_file_name("riftkit-updater.exe");
    helper.exists().then_some(helper)
}

/// 启动辅助进程，让它在当前进程退出后替换 exe。
///
/// 主程序只做「校验暂存文件仍然存在」与「拉起子进程」，
/// 真正的文件替换、失败回滚、重启都由辅助进程完成。
pub fn spawn_update_helper(restart: bool) -> Result<(), String> {
    spawn_update_helper_with(restart, false)
}

/// 同 [`spawn_update_helper`]；`silent = true` 时新进程带 `--silent` 启动，只驻留托盘。
pub fn spawn_update_helper_with(restart: bool, silent: bool) -> Result<(), String> {
    let data_dir = crate::core::resolve_app_paths().data_dir;
    let pending = read_pending_update(&data_dir)
        .ok_or_else(|| "没有待应用的更新，请先检查并下载".to_string())?;

    let staged = PathBuf::from(&pending.staged_path);
    if !staged.exists() {
        return Err("暂存文件已丢失，请重新检查更新".into());
    }
    let helper = helper_binary().ok_or_else(|| {
        "缺少更新辅助进程 riftkit-updater.exe，无法安全替换正在运行的程序".to_string()
    })?;
    let current = std::env::current_exe().map_err(|e| format!("读取当前程序路径失败: {e}"))?;

    let log_dir = data_dir.join("updates");
    let _ = std::fs::create_dir_all(&log_dir);

    let mut command = std::process::Command::new(&helper);
    command
        .arg("--parent-pid")
        .arg(std::process::id().to_string())
        .arg("--source")
        .arg(&staged)
        .arg("--target")
        .arg(&current)
        .arg("--sha256")
        .arg(&pending.sha256)
        .arg("--marker")
        .arg(data_dir.join(STAGED_UPDATE_FILE))
        .arg("--version")
        .arg(&pending.version)
        .arg("--log")
        .arg(log_dir.join("updater.log"));
    if restart {
        command.arg("--restart");
    }
    if silent {
        command.arg("--silent");
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    // 只有真正要拉起进程时才占用「已启动」标记：
    // 之前的写法在暂存文件缺失、辅助程序不存在等失败分支里也会留下 true，
    // 导致之后所有重试都被误判成「已经启动过」。
    if HELPER_LAUNCHED.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    match command.spawn() {
        Ok(_) => Ok(()),
        Err(e) => {
            // 拉起失败要允许退出流程再试一次
            HELPER_LAUNCHED.store(false, Ordering::SeqCst);
            Err(format!("启动更新辅助进程失败: {e}"))
        }
    }
}

/// 正常退出时调用：有暂存更新就交给辅助进程替换（不自动重启）。
///
/// 没有暂存文件时什么都不做，绝不因为更新逻辑拖慢正常退出。
pub fn spawn_update_on_exit() {
    let data_dir = crate::core::resolve_app_paths().data_dir;
    if read_pending_update(&data_dir).is_none() {
        return;
    }
    if let Err(e) = spawn_update_helper(false) {
        eprintln!("[update] 退出时启动辅助进程失败: {e}");
    }
}

/// 启动时的兜底应用：辅助进程缺失（例如被安全软件删除）时仍能完成更新。
///
/// Windows 允许重命名正在运行的 exe，所以顺序是：
/// 旧文件 → `.old`，复制新文件到原路径，失败则把 `.old` 改回来。
/// 正常情况下这条路径不会被用到——它只在辅助进程不可用时兜底。
pub fn apply_staged_update(data_dir: &Path, exe_path: &Path) -> Result<Option<String>, String> {
    let key = super::default_public_key_bytes().map_err(|e| format!("内置公钥不可用: {e}"))?;
    apply_staged_update_with_key(data_dir, exe_path, &key)
}

/// 与 `apply_staged_update` 相同，但显式传入验签公钥（测试用）
pub fn apply_staged_update_with_key(
    data_dir: &Path,
    exe_path: &Path,
    verifying_key: &[u8; 32],
) -> Result<Option<String>, String> {
    let marker = pending_marker(data_dir);
    let backup = exe_path.with_extension("exe.old");

    if !marker.exists() {
        if backup.exists() {
            let _ = std::fs::remove_file(&backup);
        }
        return Ok(None);
    }

    let raw = std::fs::read(&marker).map_err(|e| format!("读取更新标记失败: {e}"))?;
    let pending: PendingUpdate =
        serde_json::from_slice(&raw).map_err(|e| format!("更新标记格式错误: {e}"))?;

    let staged = PathBuf::from(&pending.staged_path);

    // 兜底路径同样先复核签名：不能因为绕过了辅助进程就降低信任要求。
    // 验签失败时清掉标记与暂存包，避免每次启动都重复失败。
    match pending.manifest_json.as_deref() {
        Some(json) => {
            if let Err(e) = super::verify_pending_manifest(
                json,
                &pending.version,
                &pending.sha256,
                verifying_key,
            ) {
                let _ = std::fs::remove_file(&staged);
                let _ = std::fs::remove_file(&marker);
                return Err(e);
            }
        }
        None => {
            let _ = std::fs::remove_file(&staged);
            let _ = std::fs::remove_file(&marker);
            return Err("更新标记缺少可验签的清单引用，已取消本次更新".into());
        }
    }

    if !staged.exists() {
        let _ = std::fs::remove_file(&marker);
        return Err("暂存文件已丢失，已取消本次更新".into());
    }
    let bytes = std::fs::read(&staged).map_err(|e| format!("读取暂存文件失败: {e}"))?;
    if sha256_hex(&bytes) != pending.sha256 {
        let _ = std::fs::remove_file(&staged);
        let _ = std::fs::remove_file(&marker);
        return Err("暂存文件与清单摘要不一致，已取消更新".into());
    }

    std::fs::rename(exe_path, &backup).map_err(|e| format!("无法让出旧程序: {e}"))?;
    match std::fs::copy(&staged, exe_path) {
        Ok(_) => {
            let written = std::fs::metadata(exe_path).map(|m| m.len()).unwrap_or(0);
            if written != bytes.len() as u64 {
                let _ = std::fs::remove_file(exe_path);
                let _ = std::fs::rename(&backup, exe_path);
                return Err("写入新程序后体积不一致，已回滚".into());
            }
            let _ = std::fs::remove_file(&staged);
            let _ = std::fs::remove_file(&marker);
            Ok(Some(pending.version))
        }
        Err(e) => {
            let _ = std::fs::rename(&backup, exe_path);
            Err(format!("替换程序失败，已回滚: {e}"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::updater::PRODUCT_ID;
    use ed25519_dalek::{Signer, SigningKey};

    fn signed_manifest(version: &str, pkg: &[u8], key: &SigningKey) -> UpdateManifest {
        let hash = sha256_hex(pkg);
        let mut manifest = UpdateManifest {
            schema_version: 2,
            product_id: Some(PRODUCT_ID.into()),
            version: version.into(),
            min_compatible_version: "0.4.0".into(),
            arch: "x86_64".into(),
            artifact_name: format!("ShangHao-RiftKit-{version}-win64.exe"),
            download_url: format!(
                "https://github.com/soberbw/ShangHao-RiftKit/releases/download/v{version}/app.exe"
            ),
            sha256: hash,
            signature_hex: String::new(),
            changelog: "test".into(),
        };
        let payload = format!(
            "{}|{}|{}|{}|{}",
            manifest.product_id.as_deref().unwrap(),
            manifest.version,
            manifest.arch,
            manifest.artifact_name,
            manifest.sha256
        );
        manifest.signature_hex = hex::encode(key.sign(payload.as_bytes()).to_bytes());
        manifest
    }

    /// 生成「已签名清单 + 待应用标记」，供兜底替换路径的测试使用
    fn signed_pending(
        version: &str,
        staged: &Path,
        staged_bytes: &[u8],
        signing_key: &SigningKey,
    ) -> (PendingUpdate, [u8; 32]) {
        let m = signed_manifest(version, staged_bytes, signing_key);
        let pending = PendingUpdate {
            version: version.to_string(),
            staged_path: staged.to_string_lossy().to_string(),
            sha256: m.sha256.clone(),
            manifest_json: Some(serde_json::to_string(&m).unwrap()),
        };
        (pending, signing_key.verifying_key().to_bytes())
    }

    #[test]
    fn manifest_signature_roundtrip() {
        let key = SigningKey::from_bytes(&[9u8; 32]);
        let m = signed_manifest("0.5.0", b"payload", &key);
        assert!(verify_manifest_signature(&m, &key.verifying_key().to_bytes()).is_ok());

        let mut tampered = m.clone();
        tampered.sha256 = sha256_hex(b"other");
        assert!(verify_manifest_signature(&tampered, &key.verifying_key().to_bytes()).is_err());
    }

    #[test]
    fn rejects_plain_https_and_non_x64() {
        let key = SigningKey::from_bytes(&[9u8; 32]);
        let mut m = signed_manifest("0.5.0", b"payload", &key);
        m.download_url = "http://github.com/app.exe".into();
        assert!(verify_manifest_signature(&m, &key.verifying_key().to_bytes()).is_err());

        let mut m2 = signed_manifest("0.5.0", b"payload", &key);
        m2.arch = "arm64".into();
        assert!(verify_manifest_signature(&m2, &key.verifying_key().to_bytes()).is_err());
    }

    #[test]
    fn staged_update_swaps_and_cleans_up() {
        let dir = std::env::temp_dir().join(format!("sh_upd_{}", rand::random::<u32>()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("app.exe");
        std::fs::write(&exe, b"old-binary").unwrap();

        let staged = dir.join("staged.exe");
        std::fs::write(&staged, b"new-binary").unwrap();
        let signing_key = SigningKey::from_bytes(&[13u8; 32]);
        let (pending, key) = signed_pending("0.5.0", &staged, b"new-binary", &signing_key);
        std::fs::write(
            dir.join("pending-update.json"),
            serde_json::to_vec(&pending).unwrap(),
        )
        .unwrap();

        let applied = apply_staged_update_with_key(&dir, &exe, &key).expect("apply");
        assert_eq!(applied.as_deref(), Some("0.5.0"));
        assert_eq!(std::fs::read(&exe).unwrap(), b"new-binary");
        assert!(!dir.join("pending-update.json").exists());
        assert!(!staged.exists());

        // 第二次调用没有标记，应当什么都不做
        assert!(apply_staged_update_with_key(&dir, &exe, &key)
            .unwrap()
            .is_none());

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn staged_update_with_bad_hash_keeps_old_binary() {
        let dir = std::env::temp_dir().join(format!("sh_upd_bad_{}", rand::random::<u32>()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("app.exe");
        std::fs::write(&exe, b"old-binary").unwrap();

        let staged = dir.join("staged.exe");
        std::fs::write(&staged, b"tampered").unwrap();
        let signing_key = SigningKey::from_bytes(&[13u8; 32]);
        let (pending, key) = signed_pending("0.5.0", &staged, b"expected", &signing_key);
        std::fs::write(
            dir.join("pending-update.json"),
            serde_json::to_vec(&pending).unwrap(),
        )
        .unwrap();

        assert!(apply_staged_update_with_key(&dir, &exe, &key).is_err());
        assert_eq!(std::fs::read(&exe).unwrap(), b"old-binary");
        assert!(!dir.join("pending-update.json").exists());

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn unconfigured_service_refuses_to_update() {
        let service = UpdateService::new("0.4.0");
        assert!(!service.is_configured());
        assert_eq!(service.status().phase, UpdatePhase::Idle);

        let runtime = tokio::runtime::Runtime::new().expect("runtime");
        let status = runtime.block_on(service.check());
        assert_eq!(status.phase, UpdatePhase::Failed);
        assert!(status
            .message
            .as_deref()
            .unwrap_or_default()
            .contains("公钥"));
    }

    #[test]
    fn builtin_defaults_are_https_and_have_valid_key() {
        let service = UpdateService::new("0.4.0");
        service.configure_defaults();
        assert!(service.is_configured());
        let feed = service.feed_url().unwrap();
        assert!(feed.starts_with("https://"));
        assert!(feed.ends_with("/latest.json"));
        assert_eq!(DEFAULT_PUBLIC_KEY_HEX.len(), 64);
        assert!(hex::decode(DEFAULT_PUBLIC_KEY_HEX).is_ok());
    }

    #[test]
    fn idle_restart_only_runs_in_safe_phases() {
        use ClientPhase::*;
        for phase in [
            Matchmaking,
            ReadyCheck,
            ChampSelect,
            Loading,
            InGame,
            Reconnecting,
        ] {
            assert!(should_pause_auto_update(phase), "{phase:?} 应暂停检查更新");
            assert!(!phase_allows_idle_restart(phase), "{phase:?} 不应静默重启");
        }
        for phase in [Stopped, NotInstalled, Login, Launching, Lobby, PostGame] {
            assert!(
                !should_pause_auto_update(phase),
                "{phase:?} 不应暂停检查更新"
            );
        }
        for phase in [Stopped, NotInstalled, Login, Lobby, PostGame] {
            assert!(phase_allows_idle_restart(phase), "{phase:?} 应允许静默重启");
        }
        assert!(!phase_allows_idle_restart(Launching));
    }

    #[test]
    fn silent_start_flag_requires_exact_argument() {
        assert!(launched_silent(vec![
            "app.exe".to_string(),
            "--silent".to_string()
        ]));
        assert!(!launched_silent(vec!["app.exe".to_string()]));
        assert!(!launched_silent(vec![
            "app.exe".to_string(),
            "--silentish".to_string()
        ]));
        assert!(!launched_silent(Vec::<String>::new()));
    }

    #[test]
    fn stale_staging_cleanup_keeps_pending_package() {
        let dir = std::env::temp_dir().join(format!("sh_upd_clean_{}", rand::random::<u32>()));
        let updates = dir.join("updates");
        std::fs::create_dir_all(&updates).unwrap();
        let keep = updates.join("staged-0.9.0.exe");
        let stale = updates.join("staged-0.8.0.exe");
        let part = updates.join("staged-0.9.1.exe.part");
        let log = updates.join("updater.log");
        for p in [&keep, &stale, &part, &log] {
            std::fs::write(p, b"x").unwrap();
        }
        let pending = PendingUpdate {
            version: "0.9.0".into(),
            staged_path: keep.to_string_lossy().to_string(),
            sha256: "a".repeat(64),
            manifest_json: None,
        };
        std::fs::write(
            dir.join("pending-update.json"),
            serde_json::to_vec(&pending).unwrap(),
        )
        .unwrap();

        cleanup_stale_staging(&dir);
        assert!(keep.exists(), "待应用的暂存包必须保留");
        assert!(!stale.exists(), "旧版本暂存包应被清理");
        assert!(!part.exists(), "半截 .part 应被清理");
        assert!(log.exists(), "日志文件不能被误删");

        // 没有待应用标记时，遗留的暂存包也一起清掉
        std::fs::remove_file(dir.join("pending-update.json")).unwrap();
        cleanup_stale_staging(&dir);
        assert!(!keep.exists());
        assert!(log.exists());

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn tampered_pending_marker_is_cleared_with_staged_file() {
        let dir = std::env::temp_dir().join(format!("sh_upd_tamper_{}", rand::random::<u32>()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("ShangHao-RiftKit.exe");
        std::fs::write(&exe, b"old-binary").unwrap();
        let staged = dir.join("staged-0.5.0.exe");
        std::fs::write(&staged, b"new-binary").unwrap();
        let signing_key = SigningKey::from_bytes(&[13u8; 32]);
        let (mut pending, key) = signed_pending("0.5.0", &staged, b"new-binary", &signing_key);
        // 改写标记里的版本，让清单验签不通过
        pending.version = "9.9.9".into();
        std::fs::write(
            dir.join("pending-update.json"),
            serde_json::to_vec(&pending).unwrap(),
        )
        .unwrap();

        assert!(apply_staged_update_with_key(&dir, &exe, &key).is_err());
        assert_eq!(std::fs::read(&exe).unwrap(), b"old-binary");
        assert!(!dir.join("pending-update.json").exists(), "坏标记应被清理");
        assert!(!staged.exists(), "对应的暂存包应被清理");

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn offline_feed_reports_failure_without_touching_disk() {
        let service = UpdateService::new("0.4.0");
        service.configure(
            Some("https://127.0.0.1:9/latest.json".into()),
            Some(DEFAULT_PUBLIC_KEY_HEX.into()),
        );
        let runtime = tokio::runtime::Runtime::new().expect("runtime");
        let status = runtime.block_on(service.run_cycle(&std::env::temp_dir()));
        assert_eq!(status.phase, UpdatePhase::Failed);
        assert!(status.message.is_some());
    }
}
