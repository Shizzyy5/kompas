<#
  Компас — оболочка учётной записи киоска (запускается Windows вместо рабочего стола).
  Держит Edge открытым на весь экран: если его закрыли или он упал — открывает снова.
  Настройки берёт из kiosk.json рядом (их пишет kiosk-on.ps1).
#>
$ErrorActionPreference = 'Continue'
$dir = $PSScriptRoot
$log = Join-Path $env:LOCALAPPDATA 'Kompas\kiosk.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
function Write-Log($t) { try { Add-Content -Path $log -Value ("{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $t) } catch {} }

$cfg = Get-Content -Raw -Encoding UTF8 (Join-Path $dir 'kiosk.json') | ConvertFrom-Json
$url = [string]$cfg.url; $edge = [string]$cfg.edge
$profileDir = Join-Path $env:LOCALAPPDATA 'Kompas\Edge'
$edgeArgs = @(
  "--kiosk `"$url`"", '--edge-kiosk-type=fullscreen',
  "--user-data-dir=`"$profileDir`"",
  '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble',
  '--overscroll-history-navigation=0',  # свайп пальцем не уводит «назад»
  '--disable-pinch',                     # без увеличения щипком
  '--autoplay-policy=no-user-gesture-required'
) -join ' '

# После включения сервер (или сеть) может подняться не сразу: ждём до 3 минут, потом открываем всё равно.
function Test-Server { try { Invoke-WebRequest -UseBasicParsing -Method Head -TimeoutSec 5 -Uri $url | Out-Null; $true } catch { $false } }
$deadline = (Get-Date).AddMinutes(3); $online = $false
while (-not ($online = Test-Server) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 5 }
# Открыли без сервера — Edge покажет страницу ошибки; когда сервер появится, перезапустим его.
$waitServer = -not $online; $nextCheck = Get-Date
Write-Log "start $($url -replace 't=[^&]+','t=…')"

$mySession = (Get-Process -Id $PID).SessionId
while ($true) {
  try {
    $running = Get-Process -Name msedge -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $mySession }
    if (-not $running) {
      Write-Log 'edge start'
      Start-Process -FilePath $edge -ArgumentList $edgeArgs | Out-Null
      Start-Sleep -Seconds 8
    }
    if ($waitServer -and (Get-Date) -ge $nextCheck) {
      $nextCheck = (Get-Date).AddSeconds(30)
      if (Test-Server) { Write-Log "server back, restart edge"; $waitServer = $false; $running | Stop-Process -Force -ErrorAction SilentlyContinue }
    }
  } catch { Write-Log "error: $($_.Exception.Message)" }
  Start-Sleep -Seconds 2
}
