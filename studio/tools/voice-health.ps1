param([int]$Samples=1)
$ErrorActionPreference='Stop'
$profileDir=if($env:FLUENT_INSTANCE_DIR){$env:FLUENT_INSTANCE_DIR}else{Join-Path $env:APPDATA 'Fluent Studio'}
$info=Get-Content -LiteralPath (Join-Path $profileDir 'instance.json') -Encoding UTF8 -Raw|ConvertFrom-Json
$port=[int]$info.port
if($port -lt 1 -or $port -gt 65535){throw 'Invalid port'}
for($i=0;$i -lt [Math]::Min(120,$Samples);$i++){
 if($i){Start-Sleep -Milliseconds 500}
 $body=@{nonce=$info.nonce;operation='voice-health'}|ConvertTo-Json -Compress
 Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/instance" -Body $body -ContentType application/json -TimeoutSec 3 -MaximumRedirection 0|ConvertTo-Json -Depth 4 -Compress
}