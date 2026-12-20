use std::path::{Path, PathBuf};
use std::process::Command;
/// 简易 Base64 解码（避免额外依赖）
fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let table = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut lookup = [255u8; 256];
    for (i, &b) in table.iter().enumerate() {
        lookup[b as usize] = i as u8;
    }
    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace() && *b != b'=')
        .collect();
    let mut out = Vec::with_capacity(cleaned.len() * 3 / 4);
    let mut buffer: u32 = 0;
    let mut bits = 0u32;
    for &b in &cleaned {
        let v = lookup[b as usize];
        if v == 255 {
            return Err(format!("非法 Base64 字符: {}", b as char));
        }
        buffer = (buffer << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xFF) as u8);
        }
    }
    Ok(out)}
/// 默认场景图片保存目录：%USERPROFILE%\Pictures\源极AI漫剧\场景
fn default_scene_dir() -> PathBuf {
    if let Ok(home) = std::env::var("USERPROFILE") {
        return Path::new(&home).join("Pictures").join("源极AI漫剧").join("场景");
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")).join("源极AI漫剧场景")}
/// 保存场景图片到本地目录，返回保存的完整路径
#[tauri::command]fn save_scene_image(file_name: String, data_url: String, dir: Option<String>) -> Result<String, String> {
    let base64_part = data_url.split(',').nth(1).unwrap_or(data_url.as_str());
    let bytes = decode_base64(base64_part)?;
    let target_dir = match dir {
        Some(d) if !d.trim().is_empty() => PathBuf::from(d.trim()),
        _ => default_scene_dir(),
    };
    std::fs::create_dir_all(&target_dir).map_err(|e| format!("创建目录失败: {e}"))?;
    let safe_name = file_name
        .replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");
    let path = target_dir.join(safe_name);
    std::fs::write(&path, bytes).map_err(|e| format!("写入文件失败: {e}"))?;
    Ok(path.to_string_lossy().to_string())}
/// 在系统文件管理器中打开指定目录
#[tauri::command]fn open_folder(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        std::fs::create_dir_all(&target).map_err(|e| format!("目录不存在且创建失败: {e}"))?;
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("打开文件夹失败: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg(&path).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open").arg(&path).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())}
/// 返回默认保存目录（供前端展示）
#[tauri::command]fn scene_default_dir() -> String {
    default_scene_dir().to_string_lossy().to_string()}
// ==================== 工作台下载目录 ====================
/// 用户「图片」目录
fn pictures_dir() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        if !profile.trim().is_empty() {
            return Path::new(&profile).join("Pictures");
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        if !home.trim().is_empty() {
            return Path::new(&home).join("Pictures");
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))}
/// 用户「下载」目录
fn downloads_dir() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        if !profile.trim().is_empty() {
            return Path::new(&profile).join("Downloads");
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        if !home.trim().is_empty() {
            return Path::new(&home).join("Downloads");
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))}
/// 清洗文件夹名，避免非法字符导致创建目录失败
fn sanitize_path_segment(input: &str) -> String {
    let cleaned: String = input
        .chars()
        .map(|c| {
            if c.is_control() || "/\\:*?\"<>|".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    if trimmed.is_empty() {
        "工作台".to_string()
    } else {
        trimmed
    }}
/// 清洗文件名，避免路径穿越与非法字符
fn sanitize_file_name(input: &str) -> String {
    let cleaned: String = input
        .chars()
        .map(|c| {
            if c.is_control() || "/\\:*?\"<>|".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    if trimmed.is_empty() {
        "download".to_string()
    } else {
        trimmed
    }}
/// 同名文件自动追加序号，避免覆盖已有下载
fn unique_file_path(dir: &Path, file_name: &str) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(file_name);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("download");
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
    for index in 1..10000 {
        let next = if ext.is_empty() {
            dir.join(format!("{stem}({index})"))
        } else {
            dir.join(format!("{stem}({index}).{ext}"))
        };
        if !next.exists() {
            return next;
        }
    }
    if ext.is_empty() {
        dir.join(format!("{stem}_{}", std::process::id()))
    } else {
        dir.join(format!("{stem}_{}.{ext}", std::process::id()))
    }}
/// 每个工作台独立的默认下载目录：
/// `%USERPROFILE%\Pictures\源极AI漫剧\工作台\<工作台名_编号>`
#[tauri::command]fn workspace_default_download_dir(workspace_name: Option<String>, workspace_id: Option<String>) -> String {
    let base = pictures_dir().join("源极AI漫剧").join("工作台");
    let mut label = sanitize_path_segment(workspace_name.as_deref().unwrap_or("工作台"));
    let id_chars: Vec<char> = workspace_id
        .as_deref()
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    let tail: String = id_chars.iter().rev().take(6).rev().collect();
    if !tail.is_empty() {
        label = format!("{label}_{tail}");
    }
    base.join(label).to_string_lossy().to_string()}
/// 依据文件头判断是不是图片（防止把 HTML/JSON 错误页当成图片保存）
fn sniff_image_kind(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() < 12 {
        return None;
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) { return Some("png"); }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) { return Some("jpg"); }
    if bytes.starts_with(b"GIF8") { return Some("gif"); }
    if bytes.starts_with(b"BM") { return Some("bmp"); }
    if &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" { return Some("webp"); }
    if &bytes[4..8] == b"ftyp" { return Some("avif"); }
    None
}

fn is_image_file_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".avif"].iter().any(|ext| lower.ends_with(ext))
}

/// 弹出系统「另存为」对话框，用户自己选目录并保存。
/// 返回 Some(绝对路径) 表示已保存；None 表示用户取消。
#[tauri::command]
async fn save_file_with_dialog(
    file_name: String,
    data: String,
    start_dir: Option<String>,
) -> Result<Option<String>, String> {
    let base64_part = if data.trim_start().starts_with("data:") {
        data.split(',').nth(1).unwrap_or("").to_string()
    } else {
        data.clone()
    };
    let bytes = decode_base64(&base64_part)?;
    if bytes.is_empty() {
        return Err("要保存的内容为空".to_string());
    }
    // 图片扩展名必须配真实图片内容，否则写出去的就是"打不开的文件"
    if is_image_file_name(&file_name) && sniff_image_kind(&bytes).is_none() {
        return Err("要保存的内容不是有效图片（可能链接已过期或被防盗链拦截），请重新生成后再下载".to_string());
    }
    let safe_name = sanitize_file_name(&file_name);
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new()
            .set_title("保存到本地")
            .set_file_name(&safe_name);
        if let Some(dir) = start_dir.as_deref() {
            let path = PathBuf::from(dir.trim());
            if path.is_dir() {
                dialog = dialog.set_directory(path);
            }
        }
        dialog.save_file().map(|p| p.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("打开保存对话框失败: {e}"))?;

    let Some(path) = picked else { return Ok(None) };
    // 用户在对话框里可能把文件名改得没有扩展名 / 扩展名不对，
    // 这里按真实文件头补正扩展名，保证存出来一定是图片文件。
    let target = fix_image_extension(PathBuf::from(&path), sniff_image_kind(&bytes));
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    std::fs::write(&target, &bytes).map_err(|e| format!("写入文件失败: {e}"))?;
    Ok(Some(target.to_string_lossy().to_string()))
}

/// 没有扩展名或扩展名不是图片时，按真实类型补正（.png/.jpg/...）
fn fix_image_extension(mut path: PathBuf, kind: Option<&'static str>) -> PathBuf {
    let Some(kind) = kind else { return path };
    let current = path
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let is_image_ext = matches!(current.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "avif");
    if !is_image_ext {
        let want = if kind == "jpg" { "jpg" } else { kind };
        path.set_extension(want);
    }
    path
}

/// 测试/内部用：不弹对话框，直接写到指定目录（扩展名同样会被补正）
#[tauri::command]
fn save_image_direct(dir: String, file_name: String, data: String) -> Result<String, String> {
    let base64_part = if data.trim_start().starts_with("data:") {
        data.split(',').nth(1).unwrap_or("").to_string()
    } else {
        data.clone()
    };
    let bytes = decode_base64(&base64_part)?;
    if bytes.is_empty() {
        return Err("要保存的内容为空".to_string());
    }
    let kind = sniff_image_kind(&bytes);
    if kind.is_none() {
        return Err("内容不是有效图片".to_string());
    }
    let target_dir = PathBuf::from(dir.trim());
    std::fs::create_dir_all(&target_dir).map_err(|e| format!("创建目录失败: {e}"))?;
    let target = fix_image_extension(target_dir.join(sanitize_file_name(&file_name)), kind);
    std::fs::write(&target, &bytes).map_err(|e| format!("写入文件失败: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

/// 把远程图片缓存到本地（应用生成结果先用本地文件显示，避免边下边显示）
#[tauri::command]
async fn cache_remote_image(app: tauri::AppHandle, url: String) -> Result<String, String> {
    use tauri::Manager;
    let target_url = url.trim().to_string();
    if !(target_url.starts_with("http://") || target_url.starts_with("https://")) {
        return Err("只支持 http(s) 图片地址".into());
    }
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("images");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建缓存目录失败: {e}"))?;
    let ext = {
        let lower = target_url.to_lowercase();
        if lower.contains(".webp") { "webp" }
        else if lower.contains(".jpg") || lower.contains(".jpeg") { "jpg" }
        else if lower.contains(".gif") { "gif" }
        else { "png" }
    };
    let target = dir.join(format!("img-{:016x}.{ext}", fnv1a_64(&target_url)));
    if let Ok(meta) = std::fs::metadata(&target) {
        if meta.len() > 1024 {
            return Ok(target.to_string_lossy().to_string());
        }
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(45))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36 Edg/157.0.0.0")
        .build()
        .map_err(|e| format!("create http client failed: {e}"))?;
    let res = client
        .get(&target_url)
        .header(reqwest::header::ACCEPT, "image/avif,image/webp,image/png,image/*,*/*")
        .send()
        .await
        .map_err(|e| format!("下载图片失败: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("下载图片失败: HTTP {}", res.status().as_u16()));
    }
    let bytes = res.bytes().await.map_err(|e| format!("读取图片失败: {e}"))?;
    if bytes.len() < 64 {
        return Err("图片内容为空".into());
    }
    if sniff_image_kind(&bytes).is_none() {
        return Err("下载到的不是图片（可能是错误页或防盗链拦截），稍后重试".to_string());
    }
    let temp = dir.join(format!("img-{:016x}.{ext}.part", fnv1a_64(&target_url)));
    std::fs::write(&temp, &bytes).map_err(|e| format!("写入缓存失败: {e}"))?;
    std::fs::rename(&temp, &target).map_err(|e| format!("提交缓存失败: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

/// 原生「选择下载文件夹」对话框，返回绝对路径；用户取消时返回 None
#[tauri::command]async fn pick_download_folder(
    start_dir: Option<String>,
    title: Option<String>,) -> Result<Option<String>, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new();
        if let Some(title) = title.as_deref() {
            if !title.trim().is_empty() {
                dialog = dialog.set_title(title);
            }
        }
        if let Some(start) = start_dir.as_deref() {
            let path = PathBuf::from(start.trim());
            if path.is_dir() {
                dialog = dialog.set_directory(path);
            }
        }
        dialog
            .pick_folder()
            .map(|p| p.to_string_lossy().to_string())
    })
    .await;
    result.map_err(|e| format!("打开下载文件夹选择器失败: {e}"))}
/// 把 Base64 / data URL 内容写入指定下载目录（不传 dir 时写入「下载\源极AI漫剧」）
/// 返回实际写入的完整路径；同名文件自动编号，绝不覆盖。
#[tauri::command]fn save_download_file(
    dir: Option<String>,
    file_name: String,
    data: String,) -> Result<String, String> {
    let base64_part = if data.trim_start().starts_with("data:") {
        data.split(',').nth(1).unwrap_or("")
    } else {
        data.as_str()
    };
    let bytes = decode_base64(base64_part)?;
    if bytes.is_empty() {
        return Err("下载内容为空".to_string());
    }
    let target_dir = match dir {
        Some(d) if !d.trim().is_empty() => PathBuf::from(d.trim()),
        _ => downloads_dir().join("源极AI漫剧"),
    };
    std::fs::create_dir_all(&target_dir).map_err(|e| format!("创建下载目录失败: {e}"))?;
    let safe_name = sanitize_file_name(&file_name);
    let path = unique_file_path(&target_dir, &safe_name);
    std::fs::write(&path, bytes).map_err(|e| format!("写入下载文件失败: {e}"))?;
    Ok(path.to_string_lossy().to_string())}
fn fnv1a_64(input: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in input.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash}
fn video_cache_ext(file_name: Option<&str>) -> String {
    let candidate = file_name
        .and_then(|name| name.rsplit('.').next())
        .map(|ext| ext.trim().to_ascii_lowercase())
        .unwrap_or_default();
    if (3..=5).contains(&candidate.len()) && candidate.chars().all(|c| c.is_ascii_alphanumeric()) {
        candidate
    } else {
        "mp4".to_string()
    }}
/// 把视频直链抓到本地缓存目录，返回文件绝对路径。
/// 豆包 CDN 会按来源/UA 拦截 WebView 请求，必须由后端带 Referer + 桌面 UA 拉取；
/// 落盘后再交给前端用 asset 协议播放（支持 Range，重启后仍可播放）。
#[tauri::command]async fn cache_remote_video(
    app: tauri::AppHandle,
    url: String,
    file_name: Option<String>,) -> Result<String, String> {
    use tauri::Manager;
    let target_url = url.trim().to_string();
    if !(target_url.starts_with("http://") || target_url.starts_with("https://")) {
        return Err("Only http(s) video urls can be cached".to_string());
    }
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("videos");
    std::fs::create_dir_all(&dir).map_err(|e| format!("create video cache dir failed: {e}"))?;
    let ext = video_cache_ext(file_name.as_deref());
    let target = dir.join(format!("v-{:016x}.{}", fnv1a_64(&target_url), ext));
    if let Ok(meta) = std::fs::metadata(&target) {
        if meta.len() > 4096 {
            return Ok(target.to_string_lossy().to_string());
        }
    }
    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .map_err(|e| format!("create http client failed: {e}"))?;
    let response = client
        .get(&target_url)
        .header(reqwest::header::REFERER, "https://www.doubao.com/")
        .header(reqwest::header::ACCEPT, "*/*")
        .send()
        .await
        .map_err(|e| format!("request video failed: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("video download failed: HTTP {status}"));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("read video body failed: {e}"))?;
    if bytes.len() < 4096 {
        return Err("video body is empty".to_string());
    }
    let temp = dir.join(format!("v-{:016x}.part", fnv1a_64(&target_url)));
    std::fs::write(&temp, &bytes).map_err(|e| format!("write video cache failed: {e}"))?;
    std::fs::rename(&temp, &target).map_err(|e| format!("commit video cache failed: {e}"))?;
    Ok(target.to_string_lossy().to_string())}

/// 豆包画布接口的「应用侧直连」POST：
/// 出片轮询不再依赖后台浏览器（CDP 会超时/被节流），直接用抓到的 cookie + query 由 Rust 发请求。
/// 返回响应体原文，解析交给前端。
#[tauri::command]
async fn doubao_http_post(url: String, cookie: String, body: String) -> Result<String, String> {
    if !(url.starts_with("https://www.doubao.com/") || url.starts_with("https://doubao.com/")) {
        return Err("只允许豆包域名".into());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36 Edg/157.0.0.0")
        .build()
        .map_err(|e| format!("create http client failed: {e}"))?;
    let res = client
        .post(&url)
        .header("content-type", "application/json")
        .header("Agw-Js-Conv", "str")
        .header("origin", "https://www.doubao.com")
        .header("referer", "https://www.doubao.com/chat/")
        .header("accept", "application/json, text/plain, */*")
        .header("cookie", cookie)
        .body(body)
        .send()
        .await
        .map_err(|e| format!("doubao request failed: {e}"))?;
    let status = res.status();
    let text = res.text().await.map_err(|e| format!("read body failed: {e}"))?;
    if !status.is_success() {
        return Err(format!("HTTP {}: {}", status.as_u16(), text.chars().take(300).collect::<String>()));
    }
    Ok(text)
}
/// 后台浏览器进程（profile -> pid），用于停止与清理
#[derive(Default)]struct BrowserProcs(std::sync::Mutex<std::collections::HashMap<String, u32>>);

/// Win32：把某个进程的所有顶层窗口隐藏并从任务栏移除（静默后台运行，不显示浏览器图标）
#[cfg(target_os = "windows")]
fn hide_browser_windows(pid: u32) {
    use std::sync::atomic::{AtomicU32, Ordering};
    static TARGET: AtomicU32 = AtomicU32::new(0);
    TARGET.store(pid, Ordering::SeqCst);

    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(cb: Option<unsafe extern "system" fn(isize, isize) -> i32>, lparam: isize) -> i32;
        fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
        fn ShowWindow(hwnd: isize, cmd: i32) -> i32;
        fn GetWindowLongPtrW(hwnd: isize, index: i32) -> isize;
        fn SetWindowLongPtrW(hwnd: isize, index: i32, value: isize) -> isize;
    }

    unsafe extern "system" fn enum_cb(hwnd: isize, _lparam: isize) -> i32 {
        let mut wpid: u32 = 0;
        unsafe { GetWindowThreadProcessId(hwnd, &mut wpid) };
        if wpid == TARGET.load(Ordering::SeqCst) {
            let ex = unsafe { GetWindowLongPtrW(hwnd, -20) }; // GWL_EXSTYLE
            // WS_EX_TOOLWINDOW(0x80) 让它不出现在任务栏；清掉 WS_EX_APPWINDOW(0x40000)
            let next = (ex | 0x80) & !0x40000;
            unsafe {
                SetWindowLongPtrW(hwnd, -20, next);
                ShowWindow(hwnd, 0); // SW_HIDE
            }
        }
        1
    }

    // 窗口是启动后几十毫秒才出现的，轮询几秒把它按下去
    std::thread::spawn(move || {
        for _ in 0..40 {
            unsafe { EnumWindows(Some(enum_cb), 0) };
            std::thread::sleep(std::time::Duration::from_millis(300));
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn hide_browser_windows(_pid: u32) {}

/// Win32：屏幕尺寸（物理像素），用于把登录窗口放到屏幕中间
#[cfg(target_os = "windows")]
fn screen_size() -> (i32, i32) {
    #[link(name = "user32")]
    extern "system" {
        fn GetSystemMetrics(index: i32) -> i32;
    }
    unsafe { (GetSystemMetrics(0), GetSystemMetrics(1)) }
}

#[cfg(not(target_os = "windows"))]
fn screen_size() -> (i32, i32) {
    (1920, 1080)
}
fn sanitize_profile(profile: &str) -> String {
    let safe: String = profile
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if safe.is_empty() {
        "default".to_string()
    } else {
        safe
    }}
/// 找一个可用的 Chromium 内核浏览器（Edge 优先，其次 Chrome）
fn find_browser() -> Result<std::path::PathBuf, String> {
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    for key in ["DOUBAO_BROWSER_PATH", "CHROME_PATH", "EDGE_PATH"] {
        if let Ok(value) = std::env::var(key) {
            if !value.trim().is_empty() {
                candidates.push(std::path::PathBuf::from(value));
            }
        }
    }
    let program_files = std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".into());
    let program_files_x86 =
        std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| "C:\\Program Files (x86)".into());
    let local_app = std::env::var("LOCALAPPDATA").unwrap_or_default();
    candidates.push(std::path::PathBuf::from(&program_files_x86).join("Microsoft\\Edge\\Application\\msedge.exe"));
    candidates.push(std::path::PathBuf::from(&program_files).join("Microsoft\\Edge\\Application\\msedge.exe"));
    candidates.push(std::path::PathBuf::from(&program_files).join("Google\\Chrome\\Application\\chrome.exe"));
    candidates.push(std::path::PathBuf::from(&program_files_x86).join("Google\\Chrome\\Application\\chrome.exe"));
    if !local_app.is_empty() {
        candidates.push(std::path::PathBuf::from(&local_app).join("Google\\Chrome\\Application\\chrome.exe"));
        candidates.push(std::path::PathBuf::from(&local_app).join("Microsoft\\Edge\\Application\\msedge.exe"));
    }
    for path in candidates {
        if path.is_file() {
            return Ok(path);
        }
    }
    Err("没有找到 Edge / Chrome，请安装其中一个（或设置环境变量 DOUBAO_BROWSER_PATH）".into())}
/// 取一个空闲端口给 CDP 用
fn free_port() -> u16 {
    if let Ok(listener) = std::net::TcpListener::bind("127.0.0.1:0") {
        if let Ok(addr) = listener.local_addr() {
            return addr.port();
        }
    }
    9222}
/// 启动后台浏览器（默认无窗口 headless），返回 CDP 调试端口
#[tauri::command]fn doubao_browser_start(
    app: tauri::AppHandle,
    procs: tauri::State<'_, BrowserProcs>,
    profile: String,
    headless: Option<bool>,) -> Result<u16, String> {
    use tauri::Manager;
    let exe = find_browser()?;
    let safe = sanitize_profile(&profile);
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("doubao-profiles")
        .join(&safe);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let port = free_port();
    let mut cmd = std::process::Command::new(&exe);
    // 豆包对 headless 浏览器有风控（实测 headless 提交会被判 gen_task_info.code=3）：
    // 统一用「真实窗口」，后台任务再把它隐藏掉（不出现在任务栏、也看不到窗口）。
    let silent = headless.unwrap_or(true);
    if silent {
        cmd.arg("--window-position=-32000,-32000").arg("--window-size=1280,900");
    } else {
        let (sw, sh) = screen_size();
        let w = 1280.min((sw - 80).max(900));
        let h = 900.min((sh - 120).max(640));
        let x = ((sw - w) / 2).max(0);
        let y = ((sh - h) / 2).max(0);
        cmd.arg(format!("--window-position={x},{y}")).arg(format!("--window-size={w},{h}"));
    }
    cmd.arg(format!("--remote-debugging-port={port}"))
        .arg(format!("--user-data-dir={}", dir.to_string_lossy()))
        .arg("--remote-allow-origins=*")
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg("--disable-blink-features=AutomationControlled")
        .arg("--disable-background-timer-throttling")
        .arg("--disable-renderer-backgrounding")
        .arg("--disable-backgrounding-occluded-windows")
        .arg("--autoplay-policy=no-user-gesture-required")
        .arg("--lang=zh-CN")
        .arg("--mute-audio")
        .arg("about:blank")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let child = cmd.spawn().map_err(|e| format!("启动浏览器失败: {e}"))?;
    let spawned_pid = child.id();
    if silent {
        hide_browser_windows(spawned_pid);
    }
    let pid = child.id();
    if let Ok(mut map) = procs.0.lock() {
        map.insert(safe, pid);
    }
    // 等 CDP 端口就绪（最多 15 秒）
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
    while std::time::Instant::now() < deadline {
        if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return Ok(port);
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    let mut kill = std::process::Command::new("taskkill");
    kill.args(["/T", "/F", "/PID", &pid.to_string()]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        kill.creation_flags(0x08000000);
    }
    let _ = kill.status();
    Err("后台浏览器启动超时（CDP 端口未监听）".into())}
/// 多开账号：启动/复用**固定 profile 目录**的浏览器（登录态留在目录里，下次直接复用）
/// account 既是目录名也是进程表 key；前端用它来区分账号。
#[tauri::command]fn doubao_account_launch(
    app: tauri::AppHandle,
    procs: tauri::State<'_, BrowserProcs>,
    account: String,
    headless: Option<bool>,) -> Result<u16, String> {
    use tauri::Manager;
    let exe = find_browser()?;
    let safe = sanitize_profile(&account);
    if safe.is_empty() {
        return Err("账号标识不能为空".into());
    }
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("doubao-accounts")
        .join(&safe);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let key = format!("acct-{safe}");
    // 同一个账号只允许一个实例：先停掉旧的
    if let Some(old) = procs.0.lock().ok().and_then(|mut map| map.remove(&key)) {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/T", "/F", "/PID", &old.to_string()]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let _ = cmd.status();
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
    let port = free_port();
    let mut cmd = Command::new(&exe);
    // 生成任务：真实窗口 + 隐藏（任务栏不出现图标）；打开网站：居中显示
    let silent = headless.unwrap_or(true);
    if silent {
        cmd.arg("--window-position=-32000,-32000").arg("--window-size=1280,900");
    } else {
        let (sw, sh) = screen_size();
        let w = 1280.min((sw - 80).max(900));
        let h = 900.min((sh - 120).max(640));
        let x = ((sw - w) / 2).max(0);
        let y = ((sh - h) / 2).max(0);
        cmd.arg(format!("--window-position={x},{y}")).arg(format!("--window-size={w},{h}"));
    }
    cmd.arg(format!("--remote-debugging-port={port}"))
        .arg(format!("--user-data-dir={}", dir.to_string_lossy()))
        .arg("--remote-allow-origins=*")
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg("--disable-blink-features=AutomationControlled")
        .arg("--disable-background-timer-throttling")
        .arg("--disable-renderer-backgrounding")
        .arg("--disable-backgrounding-occluded-windows")
        .arg("--autoplay-policy=no-user-gesture-required")
        .arg("--lang=zh-CN")
        .arg("--mute-audio")
        .arg("about:blank")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let child = cmd.spawn().map_err(|e| format!("启动账号浏览器失败: {e}"))?;
    let pid = child.id();
    if silent {
        hide_browser_windows(pid);
    }
    if let Ok(mut map) = procs.0.lock() {
        map.insert(key.clone(), pid);
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while std::time::Instant::now() < deadline {
        if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return Ok(port);
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    let _ = Command::new("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .status();
    Err("账号浏览器启动超时（CDP 端口未监听）".into())}
/// 列出账号 profile 目录名（打包版首次运行时据此恢复账号列表）
#[tauri::command]
fn doubao_account_profiles(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("doubao-accounts");
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut names: Vec<String> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                if let Some(name) = entry.file_name().to_str() {
                    names.push(name.to_string());
                }
            }
        }
    }
    names.sort();
    Ok(names)
}

/// 多开账号：停掉账号浏览器（保留 profile 目录，登录态不丢）
#[tauri::command]fn doubao_account_stop(procs: tauri::State<'_, BrowserProcs>, account: String) -> Result<(), String> {
    let safe = sanitize_profile(&account);
    let key = format!("acct-{safe}");
    let pid = procs.0.lock().ok().and_then(|mut map| map.remove(&key));
    if let Some(pid) = pid {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/T", "/F", "/PID", &pid.to_string()]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let _ = cmd.status();
    }
    Ok(())}
/// 多开账号：删除账号（停进程 + 删 profile 目录，登录态一起清掉）
#[tauri::command]fn doubao_account_delete(
    app: tauri::AppHandle,
    procs: tauri::State<'_, BrowserProcs>,
    account: String,) -> Result<(), String> {
    let _ = doubao_account_stop(procs, account.clone());
    use tauri::Manager;
    let safe = sanitize_profile(&account);
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("doubao-accounts")
        .join(&safe);
    std::thread::sleep(std::time::Duration::from_millis(700));
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(())}
/// 停止某个 profile 的后台浏览器
#[tauri::command]fn doubao_browser_stop(procs: tauri::State<'_, BrowserProcs>, profile: String) -> Result<(), String> {
    let safe = sanitize_profile(&profile);
    let pid = procs.0.lock().ok().and_then(|mut map| map.remove(&safe));
    if let Some(pid) = pid {
        let mut cmd = std::process::Command::new("taskkill");
        cmd.args(["/T", "/F", "/PID", &pid.to_string()]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let _ = cmd.status();
    }
    Ok(())}
/// 重置游客身份：停浏览器并删除该 profile 目录
#[tauri::command]fn doubao_reset_guest(
    app: tauri::AppHandle,
    procs: tauri::State<'_, BrowserProcs>,
    profile: String,) -> Result<(), String> {
    let _ = doubao_browser_stop(procs, profile.clone());
    use tauri::Manager;
    let safe = sanitize_profile(&profile);
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("doubao-profiles")
        .join(&safe);
    std::thread::sleep(std::time::Duration::from_millis(600));
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(())}
/// 从本机已安装的 Edge/Chrome 里"借"登录态：
/// 把真实 profile 的 cookie 库（Network/Cookies）和 Local State 复制到临时目录，
/// 用这份副本 headless 启动浏览器 —— 让浏览器自己解密 cookie（不用在 Rust 里做 DPAPI/AES），
/// 前端再用 CDP Network.getCookies 把 doubao 的 cookie 读出来。
/// 返回 { port, profile, tempDir, sourceProfile, browser }
#[tauri::command]fn doubao_import_session_start(
    procs: tauri::State<'_, BrowserProcs>,
    index: Option<usize>,) -> Result<serde_json::Value, String> {
    let exe = find_browser()?;
    let local_app = std::env::var("LOCALAPPDATA").unwrap_or_default();
    if local_app.trim().is_empty() {
        return Err("读不到 LOCALAPPDATA，无法定位浏览器用户数据".into());
    }
    let roots = [
        PathBuf::from(&local_app).join("Microsoft").join("Edge").join("User Data"),
        PathBuf::from(&local_app).join("Google").join("Chrome").join("User Data"),
    ];
    // 按 cookie 库的修改时间倒序列出所有 profile（一个浏览器可能有多份 profile）
    let mut candidates: Vec<(std::time::SystemTime, PathBuf, PathBuf)> = Vec::new();
    for root in roots.iter() {
        if !root.is_dir() {
            continue;
        }
        let entries = match std::fs::read_dir(root) {
            Ok(v) => v,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let cookies = dir.join("Network").join("Cookies");
            if !cookies.is_file() {
                continue;
            }
            let mtime = std::fs::metadata(&cookies)
                .and_then(|m| m.modified())
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            candidates.push((mtime, root.clone(), dir));
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    let total = candidates.len();
    if total == 0 {
        return Err("没找到 Edge / Chrome 的登录数据（Network/Cookies），请先在浏览器里登录 doubao.com".into());
    }
    let pick = index.unwrap_or(0).min(total - 1);
    let (_, root, profile_dir) = &candidates[pick];
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let temp = std::env::temp_dir().join(format!("doubao-session-{stamp}"));
    // 统一落到 Default：浏览器只会加载 Default/Profile N，复制过来叫 Default 最省事
    let net = temp.join("Default").join("Network");
    std::fs::create_dir_all(&net).map_err(|e| format!("创建临时目录失败: {e}"))?;
    // Local State 里有解密密钥，必须一起复制，否则 cookie 解不出来
    let _ = std::fs::copy(root.join("Local State"), temp.join("Local State"));
    for name in ["Cookies", "Cookies-wal", "Cookies-shm", "Cookies-journal"] {
        let src = profile_dir.join("Network").join(name);
        if !src.is_file() {
            continue;
        }
        if let Err(e) = std::fs::copy(&src, net.join(name)) {
            if name == "Cookies" {
                // 浏览器开着时这个库会被独占，复制不了 —— 明确报出来，前端会换下一份 profile
                return Err(format!(
                    "读不到 {} 的 cookie 库（{} 可能正在运行）：{e}",
                    profile_dir.display(),
                    if profile_dir.to_string_lossy().contains("Chrome") { "Chrome" } else { "Edge" }
                ));
            }
        }
    }
    let port = free_port();
    let key = format!("import-{stamp}");
    let mut cmd = std::process::Command::new(&exe);
    cmd.arg("--headless=new")
        .arg(format!("--remote-debugging-port={port}"))
        .arg(format!("--user-data-dir={}", temp.to_string_lossy()))
        .arg("--remote-allow-origins=*")
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg("--disable-blink-features=AutomationControlled")
        .arg("--lang=zh-CN")
        .arg("--window-size=1280,900")
        .arg("--mute-audio")
        .arg("about:blank")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let child = cmd.spawn().map_err(|e| format!("启动浏览器失败: {e}"))?;
    let pid = child.id();
    if let Ok(mut map) = procs.0.lock() {
        map.insert(key.clone(), pid);
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while std::time::Instant::now() < deadline {
        if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return Ok(serde_json::json!({
                "port": port,
                "profile": key,
                "tempDir": temp.to_string_lossy().to_string(),
                "sourceProfile": profile_dir.to_string_lossy().to_string(),
                "browser": exe.to_string_lossy().to_string(),
                "total": total,
                "index": pick,
            }));
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    let _ = Command::new("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .status();
    Err("读取浏览器登录数据的进程启动超时".into())}
/// 收尾：杀掉临时浏览器并删掉 temp/doubao-session-*（只删自己建的目录）
#[tauri::command]fn doubao_import_session_cleanup(
    procs: tauri::State<'_, BrowserProcs>,
    profile: String,
    temp_dir: String,) -> Result<(), String> {
    let safe = sanitize_profile(&profile);
    let pid = procs.0.lock().ok().and_then(|mut map| map.remove(&safe));
    if let Some(pid) = pid {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/T", "/F", "/PID", &pid.to_string()]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let _ = cmd.status();
    }
    let path = PathBuf::from(&temp_dir);
    let ours = path
        .file_name()
        .map(|n| n.to_string_lossy().starts_with("doubao-session-"))
        .unwrap_or(false);
    if ours && path.is_dir() {
        std::thread::sleep(std::time::Duration::from_millis(400));
        let _ = std::fs::remove_dir_all(&path);
    }
    Ok(())}
#[cfg_attr(mobile, tauri::mobile_entry_point)]pub fn run() {
    tauri::Builder::default()
        .manage(BrowserProcs::default())
        .setup(|app| {
            // 显式把生成的品牌图标（128x128@2x.png=256px）设为窗口图标，
            // 保证任务栏/标题栏始终是清晰的新火焰图标，不受 exe 旧内嵌图标或资源缓存影响。
            // 用 256px 而非 32px：高 DPI 任务栏会按 32/48/64 多档取图，32px 会被放大发糊。
            #[cfg(desktop)]
            {
                use tauri::Manager;
                let icon_bytes: &[u8] = include_bytes!("../icons/128x128@2x.png");
                if let Ok(icon) = tauri::image::Image::from_bytes(icon_bytes) {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.set_icon(icon);
                    }
                }
            }
            Ok(())
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            save_scene_image,
            open_folder,
            scene_default_dir,
            workspace_default_download_dir,
            pick_download_folder,
            save_download_file,
            cache_remote_video,
            doubao_browser_start,
            doubao_browser_stop,
            doubao_reset_guest,
            doubao_http_post,
            save_file_with_dialog,
            save_image_direct,
            cache_remote_image,
            doubao_account_profiles,
            doubao_account_launch,
            doubao_account_stop,
            doubao_account_delete,
            doubao_import_session_start,
            doubao_import_session_cleanup
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");}
