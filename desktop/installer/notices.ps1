param(
    [Parameter(Mandatory)][string]$Destination,
    [Parameter(Mandatory)][string]$WxSource
)
$ErrorActionPreference = 'Stop'
$graph = cargo metadata --locked --format-version 1 --filter-platform x86_64-pc-windows-msvc | ConvertFrom-Json
if ($LASTEXITCODE) { throw 'Could not read locked dependency metadata' }
$writer = [IO.StreamWriter]::new($Destination, $false, [Text.UTF8Encoding]::new($false))
try {
    $writer.WriteLine('ChatGrid for Windows')
    $writer.WriteLine([IO.File]::ReadAllText((Join-Path $PSScriptRoot '../assets/HRIR.md')))
    $writer.WriteLine('Bridge footsteps: wooden boardwalk recordings by Zapsplat (https://www.zapsplat.com), Zapsplat Standard License.')
    $writer.WriteLine()
    $writer.WriteLine('wxWidgets')
    $writer.WriteLine([IO.File]::ReadAllText((Join-Path $WxSource 'docs/licence.txt')))
    foreach ($pkg in $graph.packages | Where-Object source | Sort-Object name,version) {
        $writer.WriteLine()
        $writer.WriteLine("$($pkg.name) $($pkg.version) - $($pkg.license)")
        if ($pkg.repository) { $writer.WriteLine($pkg.repository) }
        $root = Split-Path $pkg.manifest_path
        $texts = @(Get-ChildItem -LiteralPath $root -File | Where-Object Name -Match '^(LICENSE|LICENCE|COPYING|NOTICE|COPYRIGHT)([._-]|$)')
        if ($pkg.license_file) { $texts += Get-Item -LiteralPath (Join-Path $root $pkg.license_file) }
        foreach ($file in $texts | Sort-Object FullName -Unique) {
            $writer.WriteLine($file.Name)
            $writer.WriteLine([IO.File]::ReadAllText($file.FullName))
        }
    }
} finally { $writer.Dispose() }
