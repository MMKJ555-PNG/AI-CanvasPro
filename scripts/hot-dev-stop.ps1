# 停止热开发：守护进程 + Vite + 桌面窗口 一起收掉
[CmdletBinding()]
param([int]$Port = 1420)

$ErrorActionPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host '正在停止热开发...' -ForegroundColor Cyan

# 1) 守护进程（命令行里带 hot-dev.ps1 的 powershell，排除自己）
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -like '*hot-dev.ps1*' -and $_.ProcessId -ne $PID } |
    ForEach-Object {
        Write-Host ("  结束守护进程 PID=" + $_.ProcessId) -ForegroundColor DarkGray
        & taskkill.exe /T /F /PID $_.ProcessId 2>&1 | Out-Null
    }

# 2) 占用开发端口的 Vite / node
Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
    ForEach-Object {
        Write-Host ("  结束端口 $Port 占用者 PID=" + $_.OwningProcess) -ForegroundColor DarkGray
        & taskkill.exe /T /F /PID $_.OwningProcess 2>&1 | Out-Null
    }

# 3) 桌面窗口（含 .dbg/hot-dev/run 下的副本）
Get-Process -Name 'zhexian-comic-studio' -ErrorAction SilentlyContinue |
    ForEach-Object {
        Write-Host ("  结束桌面窗口 PID=" + $_.Id) -ForegroundColor DarkGray
        & taskkill.exe /T /F /PID $_.Id 2>&1 | Out-Null
    }

Write-Host '已停止。' -ForegroundColor Green
exit 0
