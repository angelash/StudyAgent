[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($env:OS -ne 'Windows_NT') {
  throw 'This autostart installer is for Windows only.'
}

$scriptDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
$repositoryRoot = (Resolve-Path (Join-Path $scriptDirectory '..\..')).Path
$taskName = 'StudyAgent-Daemon'
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$launcher = Join-Path $scriptDirectory 'start-daemon.ps1'
$argument = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -SkipBuild -NoAutostart -AtLogon' -f $launcher
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -WorkingDirectory $repositoryRoot -Argument $argument
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
$principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Host "Installed Windows logon recovery task: $taskName"
