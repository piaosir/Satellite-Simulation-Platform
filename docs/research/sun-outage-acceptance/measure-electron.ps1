# Run at repository root after npm run build. Each measurement starts a fresh Electron process.
param([int]$Rounds = 3)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:TEMP ('sun-electron-metrics-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir | Out-Null
$electronPath = (Resolve-Path 'node_modules/electron/dist/electron.exe').Path
$scriptPath = 'docs/research/sun-outage-acceptance/electron.cjs'
Write-Output $dir
foreach ($round in 1..$Rounds) {
    foreach ($n in 1,8,68,100,500) {
        $log = Join-Path $dir "$round-$n"
        $proc = Start-Process -FilePath $electronPath -WindowStyle Hidden -ArgumentList @($scriptPath,"--size=$n") -RedirectStandardOutput "$log.log" -RedirectStandardError "$log.err" -Wait -PassThru
        if ($proc.ExitCode -ne 0) { throw "Electron $($proc.ExitCode), $log.err" }
        $row = Get-Content "$log.log" | Where-Object { $_ -match '^\{"n":' }
        if (!$row) { throw "Missing timing data in $log.log" }
        Write-Output $row
    }
}
