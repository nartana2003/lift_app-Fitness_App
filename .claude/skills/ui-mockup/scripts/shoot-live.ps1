# Screenshots the deployed Lift app with a Chrome profile the user signed in to once.
# Run from the project root:
#   .claude/skills/ui-mockup/scripts/shoot-live.ps1 -Login                  (user signs in, closes the window)
#   .claude/skills/ui-mockup/scripts/shoot-live.ps1 <name> /,/progress      (iPhone SE, 375x667, light and dark)
# It only opens pages and takes pictures. It never clicks or types.
param(
  [string]$Name,
  [string[]]$Routes = @("/"),
  [switch]$Login
)
$ErrorActionPreference = "Stop"
$base = "https://liftapp-seven.vercel.app"
# Outside the project on purpose: it holds a signed-in session and must not sync to OneDrive.
$profileDir = Join-Path $env:LOCALAPPDATA "lift-mockup-chrome"
$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $chrome) { throw "Chrome not found" }
$common = @("--user-data-dir=`"$profileDir`"", "--no-first-run", "--no-default-browser-check")

if ($Login) {
  Start-Process $chrome -ArgumentList ($common + "--new-window" + "$base/login")
  "Sign in to Lift in the new Chrome window, then close that window."
  return
}
if (-not $Name) { throw "usage: shoot-live.ps1 <name> <routes> | -Login" }
$open = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" |
  Where-Object { $_.CommandLine -like "*lift-mockup-chrome*" }
if ($open) { throw "Close the mockup Chrome window first" }

Add-Type -AssemblyName System.Web.Extensions
$json = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$json.MaxJsonLength = [int]::MaxValue  # screenshots are larger than ConvertFrom-Json allows
$none = [Threading.CancellationToken]::None
$script:id = 0

function Invoke-Cdp([string]$method, $params = @{}) {
  $script:id++
  $bytes = [Text.Encoding]::UTF8.GetBytes($json.Serialize(@{ id = $script:id; method = $method; params = $params }))
  $ws.SendAsync([ArraySegment[byte]]::new($bytes), "Text", $true, $none).Wait()
  $buffer = New-Object byte[] 65536
  while ($true) {
    $stream = New-Object IO.MemoryStream
    do {
      $task = $ws.ReceiveAsync([ArraySegment[byte]]::new($buffer), $none)
      if (-not $task.Wait(30000)) { throw "Chrome did not answer $method" }
      $stream.Write($buffer, 0, $task.Result.Count)
    } until ($task.Result.EndOfMessage)
    $reply = $json.DeserializeObject([Text.Encoding]::UTF8.GetString($stream.ToArray()))
    if ($reply["id"] -eq $script:id) {
      if ($reply["error"]) { throw "$method failed: $($reply['error']['message'])" }
      return $reply["result"]
    }
  }
}
function Get-PageValue([string]$js) {
  (Invoke-Cdp "Runtime.evaluate" @{ expression = $js; returnByValue = $true })["result"]["value"]
}

$portFile = Join-Path $profileDir "DevToolsActivePort"
if (Test-Path $portFile) { Remove-Item $portFile }
$proc = Start-Process $chrome -PassThru -ArgumentList ($common + "--headless=new" + "--remote-debugging-port=0" + "--hide-scrollbars" + "about:blank")
$ws = New-Object Net.WebSockets.ClientWebSocket
try {
  for ($i = 0; -not (Test-Path $portFile); $i++) {
    if ($i -gt 100) { throw "Chrome did not start" }
    Start-Sleep -Milliseconds 200
  }
  Start-Sleep -Milliseconds 500
  $port = (Get-Content $portFile)[0]
  $targets = Invoke-RestMethod "http://127.0.0.1:$port/json/list"
  $page = $targets | Where-Object { $_.type -eq "page" } | Select-Object -First 1
  $ws.ConnectAsync([Uri]$page.webSocketDebuggerUrl, $none).Wait()

  $out = Join-Path (Get-Location) ".claude\mockups\$Name"
  New-Item -ItemType Directory -Force $out | Out-Null
  $size = @{ width = 375; height = 667; deviceScaleFactor = 2; mobile = $true }
  foreach ($route in ($Routes -split ",")) {
    $path = "/" + $route.Trim().TrimStart("/", ".")
    Invoke-Cdp "Emulation.setDeviceMetricsOverride" $size | Out-Null
    Invoke-Cdp "Page.navigate" @{ url = "$base$path" } | Out-Null
    Start-Sleep -Seconds 6  # let the app load and sync
    $at = Get-PageValue "location.pathname"
    if ($at -like "/login*" -and $path -notlike "/login*") { throw "Not signed in. Run with -Login first." }
    $slug = $path.Trim("/").Replace("/", "-")
    if (-not $slug) { $slug = "home" }
    foreach ($theme in "light", "dark") {
      Get-PageValue "document.documentElement.dataset.theme='$theme'" | Out-Null
      Start-Sleep -Milliseconds 500
      $shot = Invoke-Cdp "Page.captureScreenshot" @{ format = "png" }
      $file = Join-Path $out "$slug-$theme.png"
      [IO.File]::WriteAllBytes($file, [Convert]::FromBase64String($shot["data"]))
      $file
    }
  }
  Invoke-Cdp "Browser.close" | Out-Null
}
finally {
  $ws.Dispose()
  # Chrome may be mid-exit, when Kill is refused; the screenshots are already saved.
  if (-not $proc.WaitForExit(15000)) { try { $proc.Kill() } catch {} }
}
