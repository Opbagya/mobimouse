$ErrorActionPreference = "Stop"

$InstallDir = "$env:LocalAppData\Programs\MobiMouse"
$ExePath = "$InstallDir\mobimouse.exe"
$Url = "https://github.com/Opbagya/mobimouse/releases/download/latest/mobimouse-windows-x86_64.exe"

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

Write-Host "Downloading MobiMouse..."
try {
    Invoke-WebRequest -Uri $Url -OutFile $ExePath
} catch {
    Write-Host "Pre-built binary not ready yet, building from source..."
    if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
        $rustup = "$env:TEMP\rustup-init.exe"
        Invoke-WebRequest -Uri "https://win.rustup.rs/x86_64" -OutFile $rustup
        & $rustup -y
        $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
    }
    cargo install --git https://github.com/Opbagya/mobimouse
    Copy-Item "$env:USERPROFILE\.cargo\bin\mobimouse.exe" $ExePath -Force
}

# Add Start Menu shortcut + Auto-Start on Login shortcut
$WshShell = New-Object -ComObject WScript.Shell
$StartMenu = "$env:AppData\Microsoft\Windows\Start Menu\Programs\MobiMouse.lnk"
$Startup = "$env:AppData\Microsoft\Windows\Start Menu\Programs\Startup\MobiMouse.lnk"

foreach ($LnkPath in @($StartMenu, $Startup)) {
    $Shortcut = $WshShell.CreateShortcut($LnkPath)
    $Shortcut.TargetPath = $ExePath
    if ($LnkPath -eq $Startup) { $Shortcut.Arguments = "--no-open" }
    $Shortcut.WorkingDirectory = $InstallDir
    $Shortcut.Save()
}

Write-Host ""
Write-Host "MobiMouse added to Start Menu and set to auto-start on login!"
& $ExePath
