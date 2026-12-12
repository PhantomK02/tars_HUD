# Start TARS HUD on Windows: creates the Python environment and builds the web UI the first time, then serves it on
# http://127.0.0.1:8770 (see config.toml).
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
    Write-Warning "Claude Code CLI not found on PATH. Install it and log in first (see README)."
}

if (-not (Test-Path ".venv\Scripts\python.exe")) {
    Write-Host "Creating the Python environment..."
    python -m venv .venv
    .\.venv\Scripts\python.exe -m pip install --quiet --upgrade pip
    .\.venv\Scripts\python.exe -m pip install --quiet -r requirements.txt
}

if (-not (Test-Path "frontend\dist\index.html")) {
    Write-Host "Building the web UI..."
    Push-Location frontend
    npm install --no-fund --no-audit
    npm run build
    Pop-Location
}

Write-Host "TARS HUD on http://127.0.0.1:8770"
Start-Process "http://127.0.0.1:8770"
Set-Location server
..\.venv\Scripts\python.exe app.py
