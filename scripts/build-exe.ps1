<#
.SYNOPSIS
    Construit desktop/build/bin/SSH-Web-Manager.exe de bout en bout.

.DESCRIPTION
    Enchaine les trois etapes du build desktop :
      1. pnpm build                    -> export statique Next.js dans out/
      2. copie de out/ vers desktop/out/ (embarque par main.go via go:embed)
      3. wails build -skipbindings     -> desktop/build/bin/SSH-Web-Manager.exe

    S'arrete a la premiere etape en echec. Peut etre lance depuis n'importe
    quel dossier : les chemins sont resolus par rapport au script.

.PARAMETER Run
    Lance le .exe une fois le build termine (ferme d'abord l'instance en
    cours, qui occupe le port 4101).

.PARAMETER SkipFrontend
    Saute "pnpm build" et reutilise le dossier out/ existant.

.EXAMPLE
    pnpm build:exe
.EXAMPLE
    pwsh scripts/build-exe.ps1 -Run
#>
[CmdletBinding()]
param(
    [switch]$Run,
    [switch]$SkipFrontend
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'out'
$desktop = Join-Path $root 'desktop'
$desktopOut = Join-Path $desktop 'out'
$binDir = Join-Path $desktop 'build\bin'
$exe = Join-Path $binDir 'SSH-Web-Manager.exe'

function Write-Step([string]$Message) {
    Write-Host ''
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Assert-Command([string]$Name, [string]$Hint) {
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "Commande introuvable : $Name. $Hint"
    }
}

function Invoke-Native([string]$Label, [scriptblock]$Command) {
    & $Command
    if ($LASTEXITCODE -ne 0) {
        throw "$Label a echoue (code $LASTEXITCODE)."
    }
}

$timer = [System.Diagnostics.Stopwatch]::StartNew()

Assert-Command 'wails' 'Installer avec : go install github.com/wailsapp/wails/v2/cmd/wails@latest'
if (-not $SkipFrontend) {
    Assert-Command 'pnpm' 'Installer pnpm (https://pnpm.io/installation).'
}

# 1. Export statique du frontend
if ($SkipFrontend) {
    Write-Step 'Export du frontend ignore (-SkipFrontend)'
} else {
    Write-Step 'Export statique du frontend (pnpm build)'
    Push-Location $root
    try {
        Invoke-Native 'pnpm build' { pnpm build }
    } finally {
        Pop-Location
    }
}

if (-not (Test-Path (Join-Path $out 'index.html'))) {
    throw "Export introuvable : $out\index.html. Lancer sans -SkipFrontend."
}

# 2. Copie de out/ vers desktop/out/
Write-Step 'Copie de out/ vers desktop/out/'
if (Test-Path $desktopOut) {
    Remove-Item -Recurse -Force $desktopOut
}
Copy-Item -Recurse $out $desktopOut

# 3. Compilation Wails
# -skipbindings : l'app n'a aucun binding JS<->Go, et l'etape des bindings
# lance un wailsbindings.exe temporaire que Windows Defender bloque.
Write-Step 'Compilation du .exe (wails build -skipbindings)'
Push-Location $desktop
try {
    Invoke-Native 'wails build' { wails build -skipbindings }
} finally {
    Pop-Location
}

if (-not (Test-Path $exe)) {
    throw "Le build s'est termine sans produire $exe."
}

# Wails renomme l'ancien binaire en "*.exe~" ; on le supprime s'il n'est plus
# verrouille par une instance en cours d'execution. Avec -Run, la suppression
# est retentee plus bas, une fois l'instance fermee : Windows ne relache le
# fichier qu'un court instant apres la fin du processus, d'ou les reessais.
$stale = "$exe~"
function Remove-StaleBinary([int]$TimeoutSeconds = 0, [switch]$Quiet) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while (Test-Path $stale) {
        try {
            Remove-Item -Force $stale -ErrorAction Stop
            return
        } catch {
            if ((Get-Date) -ge $deadline) {
                if (-not $Quiet) {
                    Write-Host "Ancien binaire conserve (encore utilise) : $stale" -ForegroundColor Yellow
                }
                return
            }
            Start-Sleep -Milliseconds 250
        }
    }
}
Remove-StaleBinary -Quiet:$Run

$timer.Stop()
$sizeMb = [math]::Round((Get-Item $exe).Length / 1MB, 1)
Write-Step ("Termine en {0:n0} s : {1} ({2} Mo)" -f $timer.Elapsed.TotalSeconds, $exe, $sizeMb)

if ($Run) {
    $running = Get-Process -Name 'SSH-Web-Manager' -ErrorAction SilentlyContinue
    if ($running) {
        Write-Step "Fermeture de l'instance en cours"
        $running | Stop-Process -Force
        $running | Wait-Process -Timeout 10 -ErrorAction SilentlyContinue
        Remove-StaleBinary -TimeoutSeconds 10
    }
    Write-Step 'Lancement du .exe'
    Start-Process -FilePath $exe
} elseif (Get-Process -Name 'SSH-Web-Manager' -ErrorAction SilentlyContinue) {
    Write-Host "Une instance tourne encore sur l'ancien binaire : la fermer puis relancer le .exe (ou utiliser -Run)." -ForegroundColor Yellow
}
