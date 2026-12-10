<#
  Компас — выключение режима киоска. Запускать из-под администратора (PowerShell от имени администратора):
    powershell -ExecutionPolicy Bypass -File kiosk-off.ps1            # отключить автовход и оболочку
    powershell -ExecutionPolicy Bypass -File kiosk-off.ps1 -DeleteUser # и удалить учётную запись Kompas
#>
param([string]$UserName = 'Kompas', [switch]$DeleteUser)
$ErrorActionPreference = 'Stop'
$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Запустите PowerShell от имени администратора.' }

$wl = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
if ((Get-ItemProperty $wl -ErrorAction SilentlyContinue).DefaultUserName -eq $UserName) {
  Set-ItemProperty $wl 'AutoAdminLogon' '0'
  Remove-ItemProperty $wl -Name 'DefaultPassword' -ErrorAction SilentlyContinue
  Write-Host '  - автовход отключён'
}
Remove-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\EdgeUI' -Name 'AllowEdgeSwipe' -ErrorAction SilentlyContinue
Write-Host '  - жесты от краёв экрана снова включены'

$acc = Get-LocalUser -Name $UserName -ErrorAction SilentlyContinue
if ($acc) {
  $sid = $acc.SID.Value
  $prof = Get-CimInstance Win32_UserProfile -Filter "SID='$sid'"
  if ($DeleteUser) {
    if ($prof -and $prof.Loaded) { throw "$UserName сейчас вошёл в систему — перезагрузите ПК и запустите снова." }
    if ($prof) { $prof | Remove-CimInstance }
    Remove-LocalUser -Name $UserName
    Write-Host "  - учётная запись $UserName удалена"
  } elseif ($prof) {
    # Вернуть обычный рабочий стол этой учётной записи.
    $loaded = $prof.Loaded
    if (-not $loaded) { reg.exe load 'HKU\KompasKiosk' (Join-Path $prof.LocalPath 'NTUSER.DAT') | Out-Null }
    $root = if ($loaded) { "Registry::HKEY_USERS\$sid" } else { 'Registry::HKEY_USERS\KompasKiosk' }
    try {
      Remove-ItemProperty "$root\Software\Microsoft\Windows NT\CurrentVersion\Winlogon" -Name 'Shell' -ErrorAction SilentlyContinue
      Write-Host "  - у $UserName снова обычный рабочий стол (ограничения Edge и диспетчера задач остались; удалить совсем: -DeleteUser)"
    } finally {
      if (-not $loaded) { [GC]::Collect(); [GC]::WaitForPendingFinalizers(); Start-Sleep -Milliseconds 300; reg.exe unload 'HKU\KompasKiosk' | Out-Null }
    }
  }
}
Write-Host 'Готово. После перезагрузки появится обычный экран входа Windows.' -ForegroundColor Green
