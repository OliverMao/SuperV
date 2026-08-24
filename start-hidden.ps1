# 后台启动 h3-web 服务（隐藏窗口，脱离 WSL shell 生命周期）
$ErrorActionPreference = 'Stop'
$dir = 'D:\mProject\h3-web'
if (-not (Test-Path "$dir\logs")) { New-Item -ItemType Directory -Path "$dir\logs" | Out-Null }
Start-Process -FilePath 'D:\Node\node.exe' -ArgumentList 'server/index.js' -WorkingDirectory $dir -WindowStyle Hidden `
  -RedirectStandardOutput "$dir\logs\server-stdout.log" `
  -RedirectStandardError  "$dir\logs\server-stderr.log"
Start-Sleep -Milliseconds 800
Write-Output 'started'
