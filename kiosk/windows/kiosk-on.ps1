<#
  Компас — включение режима киоска на Windows-панели (OPS-модуль, Windows 10/11).

  Что делает:
    * создаёт отдельную учётную запись Windows «Kompas» без пароля и входит в неё автоматически при включении;
    * у этой учётной записи нет рабочего стола, панели задач и меню «Пуск»: вместо них сразу запускается
      Microsoft Edge во весь экран без адресной строки, вкладок и кнопок;
    * если браузер всё-таки закрыли, он открывается снова через 2–3 секунды;
    * браузер пускает только на сервер «Компаса», остальные адреса заблокированы;
    * отключены: диспетчер задач, блокировка, смена пароля, жест «назад» пальцем, увеличение щипком,
      переводчик, загрузки, печать, инструменты разработчика, жесты от краёв экрана, сон экрана.

  Учётная запись администратора, из-под которой запускается скрипт, не меняется.
  Выйти из киоска: подключить клавиатуру → Ctrl+Alt+Del → «Выйти» → войти администратором.
  Выключить киоск: kiosk-off.ps1 (из-под администратора).

  Запуск (PowerShell от имени администратора):
    powershell -ExecutionPolicy Bypass -File kiosk-on.ps1 -Url "https://<сервер>/panel/?t=<токен>"
#>
param(
  [string]$Url,
  [string]$UserName = 'Kompas'
)
$ErrorActionPreference = 'Stop'
if (-not $Url) { $Url = (Read-Host "Вставьте ссылку панели из админки (раздел «Панели», вида https://…/panel/?t=…)").Trim() }

function Write-Step($t) { Write-Host "  - $t" }

# ---------- проверки ----------
$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Запустите PowerShell от имени администратора.'
}
try { $u = [Uri]$Url } catch { throw "Неверная ссылка: $Url" }
if ($u.Scheme -notin @('http', 'https') -or -not $u.Host) { throw "Ссылка должна начинаться с http:// или https:// — $Url" }
if ($u.AbsolutePath -notlike '/panel/*') { throw 'Нужна ссылка ПАНЕЛИ (…/panel/?t=…) из админки → «Панели», а не ссылка админки.' }
if ($u.Query -match '(^|[?&])exit=1') { throw 'Уберите из ссылки exit=1: на школьной панели кнопка закрытия не нужна.' }
if ($env:USERNAME -eq $UserName) { throw "Скрипт нужно запускать из-под администратора, а не из-под $UserName." }

$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edge) { throw 'Не найден Microsoft Edge. Установите его и запустите скрипт снова.' }

$origin = $u.GetLeftPart([UriPartial]::Authority)
Write-Host "Компас: включаю режим киоска для $origin"

# ---------- файлы оболочки ----------
$dir = Join-Path $env:ProgramData 'Kompas'
New-Item -ItemType Directory -Force $dir | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot 'kiosk-shell.ps1') (Join-Path $dir 'kiosk-shell.ps1')
@{ url = $Url; edge = $edge } | ConvertTo-Json | Out-File -Encoding utf8 (Join-Path $dir 'kiosk.json')
# Обычный пользователь может только читать эти файлы, но не менять.
icacls $dir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
Write-Step "оболочка: $dir"

# ---------- учётная запись ----------
$acc = Get-LocalUser -Name $UserName -ErrorAction SilentlyContinue
if (-not $acc) {
  $acc = New-LocalUser -Name $UserName -NoPassword -FullName 'Компас' -Description 'Экран школьной панели (киоск)' -AccountNeverExpires -UserMayNotChangePassword
  Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $UserName   # «Пользователи»
  Write-Step "создана учётная запись $UserName (без прав администратора)"
} else {
  if (Get-LocalGroupMember -SID 'S-1-5-32-544' | Where-Object { $_.SID -eq $acc.SID }) {
    throw "$UserName — администратор. Для киоска нужна обычная учётная запись."
  }
  Write-Step "учётная запись $UserName уже есть"
}
Set-LocalUser -Name $UserName -PasswordNeverExpires $true
$sid = $acc.SID.Value

# ---------- профиль пользователя (создаём заранее, без входа) ----------
Add-Type -Namespace Kompas -Name Profile -MemberDefinition @'
[DllImport("userenv.dll", CharSet = CharSet.Unicode)]
public static extern int CreateProfile(string sid, string user, System.Text.StringBuilder path, uint len);
'@
$sb = New-Object System.Text.StringBuilder 260
$hr = [Kompas.Profile]::CreateProfile($sid, $UserName, $sb, 260)
# 0x800700B7 — профиль уже существует
if ($hr -ne 0 -and $hr -ne -2147024713) { throw ('Не удалось создать профиль: 0x{0:X8}' -f $hr) }
$profPath = (Get-CimInstance Win32_UserProfile -Filter "SID='$sid'").LocalPath
if (-not $profPath) { throw 'Не найден профиль пользователя.' }
if ((Get-CimInstance Win32_UserProfile -Filter "SID='$sid'").Loaded) {
  throw "$UserName сейчас вошёл в систему. Выйдите из этой учётной записи (или перезагрузите ПК) и запустите скрипт снова."
}

# ---------- настройки внутри профиля Kompas ----------
$hive = 'HKU\KompasKiosk'
reg.exe load $hive (Join-Path $profPath 'NTUSER.DAT') | Out-Null
if ($LASTEXITCODE) { throw 'Не удалось открыть реестр пользователя.' }
try {
  $R = 'Registry::HKEY_USERS\KompasKiosk'
  function Set-Val($path, $name, $value, $type = 'DWord') {
    $p = "$R\$path"; if (-not (Test-Path $p)) { New-Item -Force $p | Out-Null }
    New-ItemProperty -Force -Path $p -Name $name -Value $value -PropertyType $type | Out-Null
  }
  # Своя оболочка вместо рабочего стола: нет «Пуска», панели задач и проводника.
  $shell = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$dir\kiosk-shell.ps1`""
  Set-Val 'Software\Microsoft\Windows NT\CurrentVersion\Winlogon' 'Shell' $shell 'String'
  # Экран Ctrl+Alt+Del: оставить только «Выйти».
  $sys = 'Software\Microsoft\Windows\CurrentVersion\Policies\System'
  Set-Val $sys 'DisableTaskMgr' 1
  Set-Val $sys 'DisableLockWorkstation' 1
  Set-Val $sys 'DisableChangePassword' 1
  Set-Val 'Software\Microsoft\Windows\CurrentVersion\Policies\Explorer' 'NoWinKeys' 1
  Set-Val 'Software\Microsoft\Windows\CurrentVersion\Policies\Explorer' 'NoRun' 1
  # Edge: только сервер Компаса, без лишних окон и функций.
  $E = 'Software\Policies\Microsoft\Edge'
  Remove-Item -Recurse -Force "$R\$E" -ErrorAction SilentlyContinue
  Set-Val "$E\URLBlocklist" '1' '*' 'String'
  Set-Val "$E\URLAllowlist" '1' $origin 'String'
  $edgePol = @{
    DeveloperToolsAvailability = 2; InPrivateModeAvailability = 1; BrowserAddProfileEnabled = 0; BrowserGuestModeEnabled = 0
    TranslateEnabled = 0; PasswordManagerEnabled = 0; AutofillAddressEnabled = 0; AutofillCreditCardEnabled = 0
    DownloadRestrictions = 3; PrintingEnabled = 0; HideFirstRunExperience = 1; BrowserSignin = 0; SyncDisabled = 1
    EdgeCollectionsEnabled = 0; HubsSidebarEnabled = 0; EdgeShoppingAssistantEnabled = 0; ShowRecommendationsEnabled = 0
    SpellcheckEnabled = 0; DefaultPopupsSetting = 2; DefaultNotificationsSetting = 2; DefaultGeolocationSetting = 2
    PromotionalTabsEnabled = 0; StartupBoostEnabled = 0; BackgroundModeEnabled = 0; AllowFileSelectionDialogs = 0
  }
  foreach ($k in $edgePol.Keys) { Set-Val $E $k $edgePol[$k] }
  # Экранная лупа, залипание клавиш и т. п. не должны всплывать.
  Set-Val 'Control Panel\Accessibility\StickyKeys' 'Flags' '506' 'String'
  Set-Val 'Control Panel\Accessibility\ToggleKeys' 'Flags' '58' 'String'
  Set-Val 'Control Panel\Accessibility\Keyboard Response' 'Flags' '122' 'String'
  Write-Step 'настройки пользователя: своя оболочка, ограничения Windows и Edge'
} finally {
  [GC]::Collect(); [GC]::WaitForPendingFinalizers(); Start-Sleep -Milliseconds 300
  reg.exe unload $hive | Out-Null
}

# ---------- общие настройки компьютера ----------
function Set-HKLM($path, $name, $value, $type = 'DWord') {
  $p = "HKLM:\$path"; if (-not (Test-Path $p)) { New-Item -Force $p | Out-Null }
  New-ItemProperty -Force -Path $p -Name $name -Value $value -PropertyType $type | Out-Null
}
# Автовход в Kompas при включении.
$wl = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
Set-HKLM $wl 'AutoAdminLogon' '1' 'String'
Set-HKLM $wl 'DefaultUserName' $UserName 'String'
Set-HKLM $wl 'DefaultDomainName' $env:COMPUTERNAME 'String'
Set-HKLM $wl 'DefaultPassword' '' 'String'
Remove-ItemProperty -Path "HKLM:\$wl" -Name 'AutoLogonCount' -ErrorAction SilentlyContinue
# Windows 11 прячет автовход, если включён «вход только через Windows Hello».
Set-HKLM 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\PasswordLess\Device' 'DevicePasswordLessBuildVersion' 0
Write-Step "автовход в $UserName при включении"
# Жесты от краёв сенсорного экрана (уведомления, виджеты, переключение окон).
Set-HKLM 'SOFTWARE\Policies\Microsoft\Windows\EdgeUI' 'AllowEdgeSwipe' 0
# Без экрана приветствия «Давайте завершим настройку» и советов.
Set-HKLM 'SOFTWARE\Policies\Microsoft\Windows\OOBE' 'DisablePrivacyExperience' 1
Set-HKLM 'SOFTWARE\Policies\Microsoft\Windows\CloudContent' 'DisableWindowsConsumerFeatures' 1
Set-HKLM 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' 'EnableFirstLogonAnimation' 0
Write-Step 'жесты от краёв экрана отключены'
# Экран не гаснет и компьютер не засыпает (от сети).
powercfg /change monitor-timeout-ac 0; powercfg /change standby-timeout-ac 0; powercfg /change hibernate-timeout-ac 0
Write-Step 'сон экрана отключён'
# Обновления Windows не перезагружают ПК днём: активные часы 7:00–19:00 (больше Windows не даёт).
Set-HKLM 'SOFTWARE\Microsoft\WindowsUpdate\UX\Settings' 'ActiveHoursStart' 7
Set-HKLM 'SOFTWARE\Microsoft\WindowsUpdate\UX\Settings' 'ActiveHoursEnd' 19
Write-Step 'перезагрузки для обновлений — только с 19:00 до 7:00'

Write-Host ''
Write-Host 'Готово. Перезагрузите компьютер — панель сама войдёт в Kompas и откроет «Компас» на весь экран.' -ForegroundColor Green
Write-Host 'Выйти из киоска: клавиатура → Ctrl+Alt+Del → «Выйти» → войти администратором. Выключить: kiosk-off.ps1'
