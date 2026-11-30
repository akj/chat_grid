$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/rtc-ip.ps1')
$routes = @(
    @{ DestinationPrefix='0.0.0.0/0'; InterfaceIndex=3; RouteMetric=5 },
    @{ DestinationPrefix='0.0.0.0/0'; InterfaceIndex=9; RouteMetric=1 },
    @{ DestinationPrefix='10.0.0.0/8'; InterfaceIndex=12; RouteMetric=0 }
)
$interfaces = @(
    @{ InterfaceIndex=3; AddressFamily=2; ConnectionState=1; InterfaceMetric=5 },
    @{ InterfaceIndex=9; AddressFamily=2; ConnectionState=1; InterfaceMetric=20 },
    @{ InterfaceIndex=12; AddressFamily=2; ConnectionState=1; InterfaceMetric=0 }
)
$addresses = @(
    @{ InterfaceIndex=3; AddressFamily=2; AddressState=1; IPAddress='169.254.1.2'; SkipAsSource=$false },
    @{ InterfaceIndex=3; AddressFamily=2; AddressState=4; IPAddress='10.0.0.4'; SkipAsSource=$true },
    @{ InterfaceIndex=3; AddressFamily=2; AddressState=4; IPAddress='10.0.0.5'; SkipAsSource=$false },
    @{ InterfaceIndex=9; AddressFamily=2; AddressState=4; IPAddress='192.168.1.4'; SkipAsSource=$false },
    @{ InterfaceIndex=12; AddressFamily=2; AddressState=4; IPAddress='172.20.0.1'; SkipAsSource=$false }
)
$result = Select-VoiceFixtureIPv4 $routes $interfaces $addresses
if ($result -ne '10.0.0.5') { throw "Wrong active default-route address: $result" }
$interfaces[0].ConnectionState = 0
$result = Select-VoiceFixtureIPv4 $routes $interfaces $addresses
if ($result -ne '192.168.1.4') { throw "Disconnected NIC was not skipped: $result" }
$failed = $false
try { Select-VoiceFixtureIPv4 @() $interfaces $addresses } catch { $failed = $true }
if (-not $failed) { throw 'Missing default route did not fail closed.' }
Write-Output 'PASS: default-route IPv4 selection skips virtual-only, disconnected, tentative and skip-as-source addresses.'
