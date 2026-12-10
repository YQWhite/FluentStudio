# 每次重试都会重发整条命令。调用方需考虑远端已执行但本地仍收到失败退出码的情况。
function Invoke-FluentRemoteCommand {
    param([string]$Executable, [string[]]$InvocationArguments)
    for ($taskAttempt=0; $taskAttempt -lt 5; $taskAttempt++) {
        & $Executable @InvocationArguments
        $taskExit=$LASTEXITCODE
        if ($taskExit -eq 0) { return }
        if ($taskAttempt -eq 4) { throw ('Remote command failed after retries (exit '+$taskExit+').') }
        $taskDelay=[Math]::Min(16,[Math]::Pow(2,$taskAttempt+1))
        Write-Host ('Remote connection or command failed; retrying in '+$taskDelay+' seconds...')
        Start-Sleep -Seconds $taskDelay
    }
}
