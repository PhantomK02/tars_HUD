# Start TARS HUD on Windows (start.bat runs this). The first time it creates the Python environment; it rebuilds the
# web UI when anything in frontend/ changed, stops a HUD already running on the same port, serves it on 127.0.0.1
# (port in config.toml, or config.local.toml) and opens the browser once the server answers. Ctrl+C stops it.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
    Write-Warning "Claude Code CLI not found on PATH. Install it and log in first (see README)."
}

$py = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $py)) {
    Write-Host "Creating the Python environment..."
    python -m venv .venv
    & $py -m pip install --quiet --upgrade pip
}
# Install or update the dependencies when requirements.txt is newer than the last install.
$stamp = Join-Path $PSScriptRoot ".venv\.requirements-installed"
if (-not (Test-Path $stamp) -or (Get-Item requirements.txt).LastWriteTime -gt (Get-Item $stamp).LastWriteTime) {
    Write-Host "Installing Python dependencies..."
    & $py -m pip install --quiet -r requirements.txt
    if ($LASTEXITCODE -ne 0) { throw "pip install failed" }
    New-Item -ItemType File -Force $stamp | Out-Null
}

# Web UI: build it if it is missing or anything in frontend/ is newer than the last build.
$front = Join-Path $PSScriptRoot "frontend"
$dist = Join-Path $front "dist\index.html"
$build = -not (Test-Path $dist)
if (-not $build) {
    $built = (Get-Item $dist).LastWriteTime
    $sources = @(Get-ChildItem (Join-Path $front "src") -Recurse -File) +
        @(Get-Item (Join-Path $front "index.html"), (Join-Path $front "package.json"), (Join-Path $front "vite.config.ts"))
    $build = [bool]($sources | Where-Object { $_.LastWriteTime -gt $built } | Select-Object -First 1)
}
if ($build) {
    Write-Host "Building the web UI..."
    Push-Location $front
    try {
        if (-not (Test-Path "node_modules")) { npm install --no-fund --no-audit; if ($LASTEXITCODE -ne 0) { throw "npm install failed" } }
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "The web UI did not build" }
    } finally { Pop-Location }
}

# Port: [server] port in config.local.toml wins over config.toml.
$port = 8770
foreach ($file in "config.toml", "config.local.toml") {
    if (-not (Test-Path $file)) { continue }
    $inServer = $false
    foreach ($line in Get-Content $file) {
        if ($line -match '^\s*\[(.+)\]') { $inServer = ($Matches[1].Trim() -eq "server"); continue }
        if ($inServer -and $line -match '^\s*port\s*=\s*(\d+)') { $port = [int]$Matches[1] }
    }
}
$url = "http://127.0.0.1:$port/"

# Restart: stop a HUD already listening on this port (and its python parent from the venv launcher).
$old = @()
try { $old += Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop | Select-Object -ExpandProperty OwningProcess } catch {}
$old += Get-CimInstance Win32_Process -Filter "Name='python.exe'" |
    Where-Object { $_.CommandLine -like '*app.py*' -and ($_.ExecutablePath -like "$PSScriptRoot*" -or $old -contains $_.ProcessId) } |
    Select-Object -ExpandProperty ProcessId
foreach ($id in @($old)) {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
    if ($proc -and $proc.ParentProcessId) {
        $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.ParentProcessId)" -ErrorAction SilentlyContinue
        if ($parent -and $parent.CommandLine -like '*app.py*') { $old += $parent.ProcessId }
    }
}
$old = $old | Where-Object { $_ -and $_ -ne $PID } | Sort-Object -Unique
if ($old) {
    Write-Host "Stopping the HUD already running (PID $($old -join ', '))..."
    foreach ($id in $old) { try { Stop-Process -Id $id -Force -ErrorAction Stop } catch {} }
    for ($i = 0; $i -lt 20; $i++) {
        $busy = $null
        try { $busy = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop } catch {}
        if (-not $busy) { break }
        Start-Sleep -Milliseconds 250
    }
}

# Open the browser once the server answers. Edge first: it offers the neural voices; Chrome only sees the local ones.
$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") |
    Where-Object { Test-Path $_ } | Select-Object -First 1
Start-Job -ArgumentList $url, $edge -ScriptBlock {
    param($url, $edge)
    for ($i = 0; $i -lt 60; $i++) {
        try {
            Invoke-RestMethod "${url}api/health" -TimeoutSec 1 | Out-Null
            if ($edge) { Start-Process $edge $url } else { Start-Process $url }
            return
        } catch { Start-Sleep -Milliseconds 500 }
    }
} | Out-Null

Write-Host "TARS HUD on $url  (Ctrl+C to stop)"
Set-Location server
& $py app.py
