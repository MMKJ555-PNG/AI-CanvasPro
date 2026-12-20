<#
    源极AI漫剧 - 热开发守护脚本 (hot dev supervisor)
    ---------------------------------------------------------------
    目标：改代码不闪退。
      1. Vite 独立常驻，前端 .ts/.tsx/.css 改动走 HMR，桌面窗口不重启；
      2. 桌面窗口从 .dbg/hot-dev/run 下的副本启动，target 里的 exe 不被占用，
         所以 cargo 可以在窗口运行期间编译；
      3. Rust 改动 -> 先编译，编译成功才换包重启；编译失败继续跑旧版，绝不留下空窗；
      4. 窗口意外退出（崩溃 / 被误关 / WebView2 掉线）-> 自动拉起，并记录退出码；
      5. 所有日志落在 .dbg/hot-dev/。

    用法：
      pwsh -File scripts/hot-dev.ps1              # 正常热开发
      pwsh -File scripts/hot-dev.ps1 -Rebuild     # 强制先重新编译 Rust
      pwsh -File scripts/hot-dev.ps1 -NoRustWatch # 只热前端，不监控 Rust
#>
[CmdletBinding()]
param(
    [int]$Port = 1420,
    [switch]$Rebuild,
    [switch]$NoRustWatch,
    [int]$MaxRestartsPerMinute = 6
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }

$root = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $root 'package.json'))) {
    throw "未找到工程根目录（package.json 不存在）: $root"
}
Set-Location $root

$logDir   = Join-Path $root '.dbg\hot-dev'
$runDir   = Join-Path $logDir 'run'
$viteLog  = Join-Path $logDir 'vite.log'
$buildLog = Join-Path $logDir 'cargo-build.log'
$appOut   = Join-Path $logDir 'app.stdout.log'
$appErr   = Join-Path $logDir 'app.stderr.log'
$eventLog = Join-Path $logDir 'events.log'
New-Item -ItemType Directory -Force -Path $logDir, $runDir | Out-Null

$targetExe = Join-Path $root 'src-tauri\target\debug\zhexian-comic-studio.exe'
$runExe    = Join-Path $runDir 'zhexian-comic-studio.exe'

$script:app        = $null
$script:viteProc   = $null
$script:viteLogPos = 0
$script:restarts   = New-Object System.Collections.Generic.List[datetime]

function Write-Step {
    param([string]$Message, [string]$Level = 'Info')
    $color = switch ($Level) {
        'Ok'    { 'Green' }
        'Warn'  { 'Yellow' }
        'Error' { 'Red' }
        'Dim'   { 'DarkGray' }
        default { 'Cyan' }
    }
    $stamp = (Get-Date).ToString('HH:mm:ss')
    Write-Host ("[$stamp] $Message") -ForegroundColor $color
    try { Add-Content -Path $eventLog -Value ("[$stamp][$Level] $Message") -Encoding utf8 } catch { }
}

function Test-PortOpen {
    param([int]$P, [int]$TimeoutMs = 400)
    # Vite 默认只监听 ::1（IPv6 localhost），所以 IPv4 / IPv6 都要试
    foreach ($h in @('127.0.0.1', '::1', 'localhost')) {
        $client = $null
        try {
            $family = if ($h -like '*:*') {
                [System.Net.Sockets.AddressFamily]::InterNetworkV6
            } else {
                [System.Net.Sockets.AddressFamily]::InterNetwork
            }
            $client = New-Object System.Net.Sockets.TcpClient -ArgumentList $family
            $task = $client.ConnectAsync($h, $P)
            if ($task.Wait($TimeoutMs) -and $client.Connected) { return $true }
        } catch {
        } finally {
            if ($client) { $client.Dispose() }
        }
    }
    return $false
}

function Wait-Port {
    param([int]$P, [int]$TimeoutSec = 90)
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if (Test-PortOpen -P $P) { return $true }
        Start-Sleep -Milliseconds 350
    }
    return $false
}

function Stop-PortOwner {
    param([int]$P)
    $conns = Get-NetTCPConnection -LocalPort $P -State Listen -ErrorAction SilentlyContinue
    foreach ($conn in $conns) {
        $ownerPid = $conn.OwningProcess
        if ($ownerPid -and $ownerPid -ne 0 -and $ownerPid -ne $PID) {
            Write-Step "端口 $P 被 PID $ownerPid 占用，先结束旧实例" 'Warn'
            try { & taskkill.exe /T /F /PID $ownerPid 2>&1 | Out-Null } catch { }
        }
    }
    Start-Sleep -Milliseconds 300
}

function Stop-App {
    if ($script:app) {
        try {
            if (-not $script:app.HasExited) {
                Write-Step "结束桌面窗口 PID=$($script:app.Id)" 'Dim'
                try { & taskkill.exe /T /F /PID $script:app.Id 2>&1 | Out-Null } catch { }
                $script:app.WaitForExit(4000) | Out-Null
            }
        } catch { }
        $script:app = $null
    }
    # 兜底：清理同名的残留进程（包括从 run 目录启动的副本）
    Get-Process -Name 'zhexian-comic-studio' -ErrorAction SilentlyContinue | ForEach-Object {
        try { & taskkill.exe /T /F /PID $_.Id 2>&1 | Out-Null } catch { }
    }
    Start-Sleep -Milliseconds 250
}

function Start-Vite {
    Stop-PortOwner -P $Port
    if (Test-Path $viteLog) { Remove-Item $viteLog -Force -ErrorAction SilentlyContinue }
    Write-Step "启动 Vite 开发服务器（端口 $Port）..."

    $cmdLine = '/c npm run dev 1> "{0}" 2>&1' -f $viteLog
    $script:viteProc = Start-Process -FilePath $env:ComSpec `
        -ArgumentList $cmdLine `
        -WorkingDirectory $root `
        -WindowStyle Hidden `
        -PassThru

    if (-not (Wait-Port -P $Port -TimeoutSec 90)) {
        $tail = if (Test-Path $viteLog) { (Get-Content $viteLog -Tail 20) -join "`n" } else { '（无日志）' }
        throw "Vite 未能在 90s 内监听 $Port。日志尾部：`n$tail"
    }
    Write-Step "Vite 就绪: http://localhost:$Port" 'Ok'
}

function Invoke-CargoBuild {
    Write-Step '编译 Rust 后端（debug，窗口可继续使用）...'
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $cargoArgs = @('build', '--manifest-path', (Join-Path $root 'src-tauri\Cargo.toml'), '--message-format', 'short')
    # PS 5.1 下 $ErrorActionPreference='Stop' 会把原生命令的 stderr 当成终止错误，这里临时放开
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $raw = & cargo @cargoArgs 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }
    $sw.Stop()
    $output = @($raw | ForEach-Object { $_.ToString() })
    try { $output | Add-Content -Path $buildLog -Encoding utf8 } catch { }
    if ($code -ne 0) {
        $tail = ($output | Select-Object -Last 15) -join "`n"
        Write-Step ("编译失败（exit $code），继续运行旧版，窗口不退出。错误尾部：`n" + $tail) 'Error'
        return $false
    }
    Write-Step ("编译成功，用时 {0:N1}s" -f $sw.Elapsed.TotalSeconds) 'Ok'
    return $true
}

function Sync-RunExe {
    if (-not (Test-Path $targetExe)) { throw "找不到可执行文件: $targetExe" }
    Copy-Item -Path $targetExe -Destination $runExe -Force
    return $runExe
}

function Start-App {
    param([string]$ExePath = $runExe)
    if (-not (Test-Path $ExePath)) { throw "找不到可执行文件: $ExePath" }
    try {
        $script:app = Start-Process -FilePath $ExePath `
            -WorkingDirectory $root `
            -PassThru `
            -RedirectStandardOutput $appOut `
            -RedirectStandardError $appErr
    } catch {
        $script:app = Start-Process -FilePath $ExePath -WorkingDirectory $root -PassThru
    }
    Write-Step "桌面窗口已启动 PID=$($script:app.Id)（副本: $ExePath）" 'Ok'
    return $script:app
}

function Test-AppExited {
    if (-not $script:app) { return $true }
    try { return $script:app.HasExited } catch { return $true }
}

function Get-RustSourceFiles {
    $base = Join-Path $root 'src-tauri'
    $list = @()
    $srcDir = Join-Path $base 'src'
    if (Test-Path $srcDir) {
        $list += Get-ChildItem -Path $srcDir -Recurse -File -Filter *.rs -ErrorAction SilentlyContinue
    }
    # Windows 程序和窗口分别嵌入 ICO 和 PNG，图标更新后也需要重新编译。
    foreach ($name in @('Cargo.toml', 'tauri.conf.json', 'build.rs', 'icons\icon.ico', 'icons\128x128@2x.png')) {
        $p = Join-Path $base $name
        if (Test-Path $p) { $list += Get-Item $p }
    }
    return $list
}

function Get-RustStamp {
    $files = Get-RustSourceFiles
    ($files | Sort-Object FullName | ForEach-Object { "$($_.FullName)|$($_.LastWriteTimeUtc.Ticks)" }) -join "`n"
}

function Read-ViteLogDelta {
    if (-not (Test-Path $viteLog)) { return }
    $fs = $null
    try {
        $fs = [System.IO.File]::Open($viteLog, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        if ($fs.Length -lt $script:viteLogPos) { $script:viteLogPos = 0 }
        $fs.Position = $script:viteLogPos
        $reader = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8)
        $text = $reader.ReadToEnd()
        $script:viteLogPos = $fs.Position
    } catch {
        return
    } finally {
        if ($fs) { $fs.Dispose() }
    }
    if (-not $text) { return }
    foreach ($line in ($text -split "`r?`n")) {
        $t = $line.Trim()
        if (-not $t) { continue }
        if ($t -match 'hmr update|page reload|vite.config|error|Error|failed|✘') {
            Write-Host ("  [vite] " + $t) -ForegroundColor DarkGray
        }
    }
}

function Show-Banner {
    $banner = @"

============================================================
  源极AI漫剧 · 热开发模式已就绪
------------------------------------------------------------
  前端热更新 : http://localhost:$Port   (Vite HMR)
               改 src 下 .ts/.tsx/.css 立即生效，桌面窗口不重启
  桌面窗口   : PID $($script:app.Id)
  Rust 后端  : 改动 src-tauri/** 自动 cargo build
               编译成功才换包，失败继续跑旧版
  崩溃守护   : 窗口异常退出自动拉起（1 分钟最多 $MaxRestartsPerMinute 次）
  日志目录   : $logDir
  退出       : Ctrl+C
============================================================

"@
    Write-Host $banner -ForegroundColor Cyan
}

$exitCode = 0
try {
    try { $Host.UI.RawUI.WindowTitle = '源极AI漫剧 · 热开发' } catch { }
    Write-Step '准备热开发环境...' 'Ok'

    # 1) 清理旧实例
    Stop-App
    Stop-PortOwner -P $Port

    # 2) 前端常驻
    Start-Vite
    $script:viteLogPos = (Get-Item $viteLog).Length

    # 3) 首次编译（产物缺失 / 强制 / 源码比产物新）
    $needBuild = $Rebuild -or (-not (Test-Path $targetExe))
    # Tauri 的打包调试版和热开发版共用 target/debug，时间戳无法区分两者。
    # Cargo 依赖清单中出现 dist 说明当前二进制内嵌了静态页面。
    if (-not $needBuild) {
        $deps = [IO.Path]::ChangeExtension($targetExe, '.d')
        if (-not (Test-Path -LiteralPath $deps) -or
            (Select-String -LiteralPath $deps -Pattern '[\\/]dist[\\/](assets[\\/]|index\.html)' -Quiet)) {
            Write-Step '未确认开发版产物，重新构建连接 Vite 的桌面程序' 'Warn'
            $needBuild = $true
        }
    }
    if (-not $needBuild) {
        $exeTime = (Get-Item $targetExe).LastWriteTimeUtc
        $newer = Get-RustSourceFiles | Where-Object { $_.LastWriteTimeUtc -gt $exeTime }
        if ($newer) { $needBuild = $true; Write-Step '检测到 Rust 源码比产物新，需要先编译' 'Warn' }
    }
    if ($needBuild) {
        if (-not (Invoke-CargoBuild)) { throw '首次编译失败，请先修复 Rust 编译错误（窗口未启动）' }
    } else {
        Write-Step 'Rust 产物已是最新，跳过编译' 'Dim'
    }

    # 4) 启动桌面窗口（从副本启动，保证 target 中的 exe 不被占用）
    Sync-RunExe | Out-Null
    Start-App | Out-Null
    Show-Banner

    # 5) 守护循环
    $stamp = Get-RustStamp
    while ($true) {
        Start-Sleep -Milliseconds 800

        Read-ViteLogDelta

        if (-not $NoRustWatch) {
            $now = Get-RustStamp
            if ($now -ne $stamp) {
                Start-Sleep -Milliseconds 700          # 防抖：等编辑器写完
                $stamp = Get-RustStamp
                Write-Step '检测到 Rust 源码变更' 'Warn'
                if (Invoke-CargoBuild) {
                    Stop-App
                    Sync-RunExe | Out-Null
                    Start-App | Out-Null
                } else {
                    Write-Step '保留当前窗口继续运行，修复后保存即可自动重试' 'Warn'
                }
            }
        }

        if (Test-AppExited) {
            $code = 'unknown'
            try { $code = $script:app.ExitCode } catch { }
            $script:app = $null
            Write-Step "桌面窗口已退出（exit=$code），准备自动拉起" 'Warn'

            $cut = (Get-Date).AddMinutes(-1)
            $kept = @($script:restarts | Where-Object { $_ -gt $cut })
            $script:restarts = New-Object System.Collections.Generic.List[datetime]
            foreach ($k in $kept) { $script:restarts.Add($k) }
            $delayMs = 1200
            if ($script:restarts.Count -ge $MaxRestartsPerMinute) {
                $delayMs = 6000
                Write-Step '1 分钟内重启过于频繁，延长到 6s 后重试（多半是启动即崩溃，请看 app.stderr.log）' 'Error'
            }
            Start-Sleep -Milliseconds $delayMs
            $script:restarts.Add((Get-Date))
            try {
                Sync-RunExe | Out-Null
                Start-App | Out-Null
            } catch {
                Write-Step ("拉起失败: " + $_.Exception.Message) 'Error'
            }
        }
    }
} catch {
    Write-Step ("热开发启动失败: " + $_.Exception.Message) 'Error'
    $exitCode = 1
} finally {
    Write-Step '正在退出热开发...' 'Dim'
    Stop-App
    if ($script:viteProc) {
        try { & taskkill.exe /T /F /PID $script:viteProc.Id 2>&1 | Out-Null } catch { }
    }
    Stop-PortOwner -P $Port
    Write-Step '已停止 Vite 与桌面窗口' 'Dim'
}

exit $exitCode
