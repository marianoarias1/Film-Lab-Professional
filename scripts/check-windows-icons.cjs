// Exercise the Windows shell icon extractor on both executables after packaging.
if (process.platform === "win32") {
  const { execFileSync } = require("node:child_process");
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Drawing
    $reference = [Drawing.Icon]::new((Resolve-Path 'desktop/filmlab.ico').Path, 32, 32).ToBitmap()
    foreach ($directory in @('release', 'release/win-unpacked')) {
      $exe = Get-ChildItem -LiteralPath $directory -Filter '*.exe' -File |
        Where-Object { $_.Name -like 'Film Lab Professional*' } |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
      if (!$exe) { throw "Film Lab executable missing in $directory" }
      $icon = [Drawing.Icon]::ExtractAssociatedIcon($exe.FullName)
      if (!$icon) { throw "Missing icon in $exe" }
      $bitmap = [Drawing.Bitmap]::new($icon.ToBitmap(), 32, 32)
      $difference = 0
      for ($y = 0; $y -lt 32; $y++) {
        for ($x = 0; $x -lt 32; $x++) {
          $a = $reference.GetPixel($x,$y)
          $b = $bitmap.GetPixel($x,$y)
          $difference += [Math]::Abs([int]$a.G - [int]$b.G)
        }
      }
      if (($difference / 1024) -gt 25) { throw "Unexpected Film Lab icon in $exe" }
      Write-Host "Film Lab icon verified in $exe"
    }
  `], { stdio: "inherit" });
}
