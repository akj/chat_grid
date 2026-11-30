# Use independent CIM rows: Get-NetIPConfiguration can fail while aggregating adapters.
function Select-VoiceFixtureIPv4 {
    param([object[]]$Routes, [object[]]$Interfaces, [object[]]$Addresses)
    $candidates = foreach ($route in $Routes) {
        if ($route.DestinationPrefix -ne '0.0.0.0/0') { continue }
        foreach ($interface in $Interfaces) {
            if ($interface.InterfaceIndex -ne $route.InterfaceIndex -or $interface.AddressFamily -ne 2 -or $interface.ConnectionState -ne 1) { continue }
            foreach ($address in $Addresses) {
                if ($address.InterfaceIndex -ne $route.InterfaceIndex -or $address.AddressFamily -ne 2 -or $address.AddressState -ne 4 -or $address.SkipAsSource) { continue }
                $parsed = $null
                if (-not [Net.IPAddress]::TryParse([string]$address.IPAddress, [ref]$parsed) -or $parsed.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork) { continue }
                $bytes = $parsed.GetAddressBytes()
                if ($bytes[0] -eq 0 -or $bytes[0] -eq 127 -or $bytes[0] -ge 224 -or ($bytes[0] -eq 169 -and $bytes[1] -eq 254)) { continue }
                [pscustomobject]@{
                    Address = $parsed.IPAddressToString
                    Metric = [long]$route.RouteMetric + [long]$interface.InterfaceMetric
                    InterfaceIndex = [int]$route.InterfaceIndex
                }
            }
        }
    }
    $selected = $candidates | Sort-Object Metric, InterfaceIndex, Address | Select-Object -First 1
    if (-not $selected) { throw 'No preferred IPv4 address on a connected default-route NIC for the local RTC fixture.' }
    return $selected.Address
}

if ($MyInvocation.InvocationName -ne '.') {
    $ErrorActionPreference = 'Stop'
    $namespace = 'root/StandardCimv2'
    Select-VoiceFixtureIPv4 `
        -Routes @(Get-CimInstance -Namespace $namespace -ClassName MSFT_NetRoute -Filter 'DestinationPrefix="0.0.0.0/0"') `
        -Interfaces @(Get-CimInstance -Namespace $namespace -ClassName MSFT_NetIPInterface -Filter 'AddressFamily=2') `
        -Addresses @(Get-CimInstance -Namespace $namespace -ClassName MSFT_NetIPAddress -Filter 'AddressFamily=2')
}
