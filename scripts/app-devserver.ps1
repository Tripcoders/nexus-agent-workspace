[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('start', 'stop')]
    [string]$Mode,

    [Parameter(Mandatory = $true)]
    [ValidateRange(1, 65535)]
    [int]$Port
)

$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$runtimeDir = Join-Path $projectRoot '.next'
$statePath = Join-Path $runtimeDir 'tempo-app-devserver.json'
$nextRunner = Join-Path $PSScriptRoot 'next-run.mjs'

$openRouterUri = [Uri]'https://openrouter.ai/api/v1/models'
$systemProxy = [System.Net.WebRequest]::DefaultWebProxy.GetProxy($openRouterUri)
if ($null -ne $systemProxy -and $systemProxy.AbsoluteUri -ne $openRouterUri.AbsoluteUri) {
    if ([string]::IsNullOrWhiteSpace($env:HTTPS_PROXY)) { $env:HTTPS_PROXY = $systemProxy.AbsoluteUri }
    if ([string]::IsNullOrWhiteSpace($env:HTTP_PROXY)) { $env:HTTP_PROXY = $systemProxy.AbsoluteUri }
}

if (-not [string]::IsNullOrWhiteSpace($env:HTTPS_PROXY) -or -not [string]::IsNullOrWhiteSpace($env:HTTP_PROXY)) {
    $env:NODE_USE_ENV_PROXY = '1'
}

$noProxyEntries = @($env:NO_PROXY -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
@('localhost', '127.0.0.1', '::1') | ForEach-Object { $noProxyEntries += $_ }
$env:NO_PROXY = ($noProxyEntries | Select-Object -Unique) -join ','

function Get-TrackedNextProcess {
    param([Parameter(Mandatory = $true)][int]$ProcessId)

    $process = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction SilentlyContinue
    if ($null -eq $process -or [string]::IsNullOrWhiteSpace($process.CommandLine)) {
        return $null
    }

    $rootMatch = $process.CommandLine.IndexOf($projectRoot, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
    $nextMatch = $process.CommandLine.IndexOf('next\dist\bin\next', [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -or
        $process.CommandLine.IndexOf('scripts\next-run.mjs', [System.StringComparison]::OrdinalIgnoreCase) -ge 0
    if ($rootMatch -and $nextMatch) {
        return $process
    }

    return $null
}

function Test-ServerOwnedByProcessTree {
    param(
        [Parameter(Mandatory = $true)][int]$ListenPort,
        [Parameter(Mandatory = $true)][int]$RootProcessId
    )

    $listeners = Get-NetTCPConnection -LocalPort $ListenPort -State Listen -ErrorAction SilentlyContinue
    foreach ($listener in $listeners) {
        $candidateId = [int]$listener.OwningProcess
        for ($depth = 0; $depth -lt 12 -and $candidateId -gt 0; $depth++) {
            if ($candidateId -eq $RootProcessId) {
                return $true
            }

            $candidate = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $candidateId" -ErrorAction SilentlyContinue
            if ($null -eq $candidate) {
                break
            }

            $candidateId = [int]$candidate.ParentProcessId
        }
    }

    return $false
}

function Get-TrackedServerForPort {
    param([Parameter(Mandatory = $true)][int]$ListenPort)

    $listeners = Get-NetTCPConnection -LocalPort $ListenPort -State Listen -ErrorAction SilentlyContinue
    foreach ($listener in $listeners) {
        $candidateId = [int]$listener.OwningProcess
        for ($depth = 0; $depth -lt 12 -and $candidateId -gt 0; $depth++) {
            $candidate = Get-TrackedNextProcess -ProcessId $candidateId
            if ($null -ne $candidate -and $candidate.CommandLine -match "--port\s+$ListenPort(?:\s|$)") {
                return $candidate
            }

            $process = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $candidateId" -ErrorAction SilentlyContinue
            if ($null -eq $process) {
                break
            }

            $candidateId = [int]$process.ParentProcessId
        }
    }

    return $null
}

function Save-ServerState {
    param([Parameter(Mandatory = $true)][int]$ProcessId)

    [PSCustomObject]@{
        processId = $ProcessId
        port = $Port
        projectRoot = $projectRoot
    } | ConvertTo-Json -Compress | Set-Content -LiteralPath $statePath -Encoding utf8
}

function Stop-TrackedProcessTree {
    param([Parameter(Mandatory = $true)][int]$ProcessId)

    if ($null -eq (Get-TrackedNextProcess -ProcessId $ProcessId)) {
        return
    }

    $taskkill = Join-Path $env:WINDIR 'System32\taskkill.exe'
    & $taskkill /PID $ProcessId /T /F | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw "Could not stop the tracked Next.js process tree (PID $ProcessId)."
    }
}

if ($Mode -eq 'stop') {
    $processIdToStop = $null
    if (Test-Path -LiteralPath $statePath) {
        try {
            $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
            if ($null -ne $state.processId -and [int]$state.port -eq $Port) {
                $processIdToStop = [int]$state.processId
            }
        }
        catch {
            Write-Warning "Could not read the saved Nexus server state: $($_.Exception.Message)"
        }
    }

    if ($null -eq $processIdToStop) {
        $trackedServer = Get-TrackedServerForPort -ListenPort $Port
        if ($null -ne $trackedServer) {
            $processIdToStop = [int]$trackedServer.ProcessId
        }
    }

    if ($null -ne $processIdToStop) {
        Stop-TrackedProcessTree -ProcessId $processIdToStop
    }

    $deadline = (Get-Date).AddSeconds(10)
    while ((Get-Date) -lt $deadline) {
        $listeners = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
        if ($listeners.Count -eq 0) {
            break
        }
        Start-Sleep -Milliseconds 250
    }

    if (@(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue).Count -gt 0) {
        throw "The Nexus development server did not release port $Port. Its state was preserved for another stop attempt."
    }

    Remove-Item -LiteralPath $statePath -Force -ErrorAction SilentlyContinue

    Write-Output "Stopped the Nexus development server for port $Port."
    exit 0
}

if (-not (Test-Path -LiteralPath $nextRunner)) {
    throw "The Next.js launcher was not found at $nextRunner."
}

New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null

if (Test-Path -LiteralPath $statePath) {
    try {
        $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
        if ($null -ne $state.processId) {
            $trackedProcess = Get-TrackedNextProcess -ProcessId ([int]$state.processId)
            if ($null -ne $trackedProcess) {
                if ([int]$state.port -eq $Port -and (Test-ServerOwnedByProcessTree -ListenPort $Port -RootProcessId ([int]$state.processId))) {
                    Write-Output "Nexus is already serving http://localhost:$Port."
                    exit 0
                }

                Stop-TrackedProcessTree -ProcessId ([int]$state.processId)
            }
        }
    }
    catch {
        Write-Warning "Discarding stale development server state: $($_.Exception.Message)"
    }

    Remove-Item -LiteralPath $statePath -Force -ErrorAction SilentlyContinue
}

$existingServer = Get-TrackedServerForPort -ListenPort $Port
if ($null -ne $existingServer) {
    Save-ServerState -ProcessId ([int]$existingServer.ProcessId)
    Write-Output "Nexus is already serving http://localhost:$Port; the existing server is now tracked."
    exit 0
}

$portListeners = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
if ($portListeners.Count -gt 0) {
    throw "Port $Port is already used by a process outside this Nexus project. The existing process was left running."
}

$npm = Get-Command npm.cmd -ErrorAction Stop
& $npm.Source run predev
if ($LASTEXITCODE -ne 0) {
    throw "The project's predev steps failed with exit code $LASTEXITCODE."
}

$node = Get-Command node.exe -ErrorAction Stop
$stdoutPath = Join-Path $runtimeDir 'tempo-app-devserver.stdout.log'
$stderrPath = Join-Path $runtimeDir 'tempo-app-devserver.stderr.log'
$arguments = '"{0}" dev --hostname localhost --port {1}' -f $nextRunner, $Port
$server = Start-Process `
    -FilePath $node.Source `
    -ArgumentList $arguments `
    -WorkingDirectory $projectRoot `
    -WindowStyle Hidden `
    -RedirectStandardOutput $stdoutPath `
    -RedirectStandardError $stderrPath `
    -PassThru

Save-ServerState -ProcessId $server.Id

try {
    $deadline = (Get-Date).AddSeconds(90)
    while ((Get-Date) -lt $deadline) {
        $server.Refresh()
        if ($server.HasExited) {
            $errorLog = Get-Content -LiteralPath $stderrPath -Raw -ErrorAction SilentlyContinue
            throw "Next.js exited during startup. $errorLog"
        }

        if (Test-ServerOwnedByProcessTree -ListenPort $Port -RootProcessId $server.Id) {
            Write-Output "Nexus is serving http://localhost:$Port."
            exit 0
        }

        Start-Sleep -Milliseconds 500
    }

    throw "Timed out waiting for Next.js to listen on localhost:$Port."
}
catch {
    Stop-TrackedProcessTree -ProcessId $server.Id
    Remove-Item -LiteralPath $statePath -Force -ErrorAction SilentlyContinue
    throw
}
