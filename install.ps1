$ErrorActionPreference = "Stop"

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    Write-Host "Installing Rust toolchain..."
    $rustup = "$env:TEMP\rustup-init.exe"
    Invoke-WebRequest -Uri "https://win.rustup.rs/x86_64" -OutFile $rustup
    & $rustup -y
    $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
}

Write-Host "Installing MobiMouse..."
cargo install --git https://github.com/Opbagya/mobimouse
Write-Host "Starting MobiMouse..."
& "$env:USERPROFILE\.cargo\bin\mobimouse.exe"
