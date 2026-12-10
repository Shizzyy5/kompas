<#
  Компас — регистрация сервера в Windows (вызывает установщик, от имени администратора).
    service.ps1 -Action install   -Dir "C:\Program Files\Kompas"
    service.ps1 -Action uninstall -Dir "C:\Program Files\Kompas"
  install:   данные в C:\ProgramData\Kompas\data (доступ только у SYSTEM и администраторов),
             задача планировщика «Kompas» — запуск при включении ПК от SYSTEM, перезапуск при сбое,
             правило брандмауэра для входящих подключений панелей, запуск сервера сразу.
  uninstall: остановить и удалить задачу и правило брандмауэра. Данные не трогает.
#>
param([Parameter(Mandatory = $true)][ValidateSet('install', 'uninstall', 'stop')][string]$Action, [Parameter(Mandatory = $true)][string]$Dir)
$ErrorActionPreference = 'Stop'
$task = 'Kompas'
$exe = Join-Path $Dir 'Kompas.exe'
$base = Join-Path $env:ProgramData 'Kompas'
$data = Join-Path $base 'data'

function Stop-Kompas {
  if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue }
  # Только серверный процесс из папки программы (ярлыки сами закрываются сразу после запуска Edge).
  Get-CimInstance Win32_Process -Filter "Name='Kompas.exe'" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath -like "$Dir\*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 500
}

if ($Action -eq 'stop') { Stop-Kompas; exit 0 }

if ($Action -eq 'uninstall') {
  Stop-Kompas
  Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
  Get-NetFirewallRule -Group 'Kompas' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Remove-Item -Force (Join-Path $base 'launch.json') -ErrorAction SilentlyContinue
  exit 0
}

# ---------- install ----------
Stop-Kompas
New-Item -ItemType Directory -Force $data | Out-Null
# База содержит хэши паролей и сессии входа — обычным пользователям ПК её читать незачем.
icacls $data /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE) { throw 'Не удалось задать права на папку данных' }

$a = New-ScheduledTaskAction -Execute $exe -Argument '--service' -WorkingDirectory $Dir
$t = New-ScheduledTaskTrigger -AtStartup
# ExecutionTimeLimit 0 — без ограничения (по умолчанию Windows останавливает задачу через 3 дня).
$s = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew
$p = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $task -Description 'Компас — сервер школьных панелей' -Action $a -Trigger $t -Settings $s -Principal $p -Force | Out-Null

# Панели в сети школы подключаются к этому компьютеру.
Get-NetFirewallRule -Group 'Kompas' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName 'Компас — сервер панелей' -Group 'Kompas' -Direction Inbound -Program $exe -Protocol TCP -Action Allow -Profile Any | Out-Null

$launch = Join-Path $base 'launch.json'
Remove-Item -Force $launch -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskName $task
# Ждём, пока сервер поднимется и запишет адрес (и, при первом запуске, пароль администратора).
for ($i = 0; $i -lt 60; $i++) {
  if (Test-Path $launch) {
    try { $port = (Get-Content -Raw $launch | ConvertFrom-Json).port; Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 "http://127.0.0.1:$port/health" | Out-Null; exit 0 } catch {}
  }
  Start-Sleep -Milliseconds 500
}
throw 'Сервер не ответил за 30 секунд'
