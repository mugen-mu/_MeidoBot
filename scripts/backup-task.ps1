# Расписание Windows для автокопии базы бота: раз в сутки (в 12:00, а если ПК был выключен — сразу при включении) запускает
# `node scripts/backup.ts`; сама копия делается, только когда последней уже 14 дней.
# Поставить: npm run backup:install      Убрать: npm run backup:uninstall
# Права администратора не нужны: задача принадлежит вашей учётной записи, идёт без окна и без пароля, пока вы вошли в Windows.
param([switch]$Uninstall)

$ErrorActionPreference = "Stop"
$taskName = "MeidoBot - backup"
$root = Split-Path -Parent $PSScriptRoot

if ($Uninstall) {
  if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Host "Расписание убрано."
  } else {
    Write-Host "Расписания не было."
  }
  exit 0
}

$node = (Get-Command node -ErrorAction Stop).Source
# conhost --headless: node запускается без чёрного окна (Windows 10 1809+ и 11); иначе в 12:00 мигало бы окно консоли.
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" -Argument "--headless `"$node`" scripts/backup.ts" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Daily -At "12:00"
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -RunOnlyIfNetworkAvailable `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 15) `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 10) `
  -MultipleInstances IgnoreNew
# Interactive: под вашей учётной записью, пока вы вошли в Windows (S4U без прав администратора Windows не даёт). Пропущенное запустится при следующем входе.
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
  -Description "Копия боевой базы MeidoBot в $root\backups раз в 14 дней (проверка раз в сутки)." -Force | Out-Null

$info = Get-ScheduledTaskInfo -TaskName $taskName
Write-Host "Расписание поставлено: '$taskName', проверка каждый день в 12:00 (пропущенное — при включении ПК). Копия — раз в 14 дней, журнал — backups\backup.log."
Write-Host "Следующий запуск: $($info.NextRunTime)"
