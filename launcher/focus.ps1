# Brings a game that has just been started to the front. A store's program running in the background often starts a game without the right to
# take focus, so the game opens behind the browser. This watches for up to two minutes for a window belonging to a program inside the game's
# folder and brings each one forward once. If you switch to something else meanwhile, you are left there.
# Run by gamesauce-launcher.mjs: -Folder <the game's folder>, or -Shortcut <a .lnk>, whose program's folder is used.
param([string]$Folder, [string]$Shortcut)
$ErrorActionPreference = 'SilentlyContinue'

if ($Shortcut) {
  $target = (New-Object -ComObject WScript.Shell).CreateShortcut($Shortcut).TargetPath
  if ($target -like '*.exe') { $Folder = Split-Path -Parent $target }
}
if (-not $Folder) { Write-Output 'No game folder to watch (a shortcut that does not point at a program).'; exit }
$full = [IO.Path]::GetFullPath($Folder).TrimEnd('\')
# Folders so broad that other programs would be taken for the game.
$broad = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:USERPROFILE, [Environment]::GetFolderPath('Desktop'), [IO.Path]::GetPathRoot($full)) | Where-Object { $_ } | ForEach-Object { $_.TrimEnd('\') }
if (($broad -contains $full) -or "$full\".StartsWith("$env:SystemRoot\", [StringComparison]::OrdinalIgnoreCase)) { Write-Output "Not watching $full (too broad)."; exit }
$prefix = "$full\"

Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Front {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint id);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint id);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr p, uint flags, StringBuilder name, ref uint size);

  // The program a window belongs to. "Limited information" is enough, and works for a game running as administrator too.
  public static string Program(IntPtr window) {
    uint id; GetWindowThreadProcessId(window, out id);
    IntPtr p = OpenProcess(0x1000, false, id);
    if (p == IntPtr.Zero) return "";
    var name = new StringBuilder(1024); uint size = 1024;
    bool ok = QueryFullProcessImageName(p, 0, name, ref size);
    CloseHandle(p);
    return ok ? name.ToString() : "";
  }
  // Windows a person would see as the game: visible (or minimised), not owned by another, not a tool window, not a tiny hidden helper.
  public static List<IntPtr> GameWindows(string prefix) {
    var found = new List<IntPtr>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero || (GetWindowLong(h, -20) & 0x80) != 0) return true;
      Rect r;
      if (!IsIconic(h) && !(GetWindowRect(h, out r) && r.R - r.L >= 200 && r.B - r.T >= 200)) return true;
      if (Program(h).StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) found.Add(h);
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@

$startedFrom = [Front]::Program([Front]::GetForegroundWindow())   # the browser
$stores = 'galaxyclient.exe', 'epicgameslauncher.exe', 'epicwebhelper.exe', 'steam.exe', 'upc.exe', 'explorer.exe'
$tried = @{}
$seen = $false
$until = (Get-Date).AddSeconds(120)
while ((Get-Date) -lt $until) {
  Start-Sleep -Milliseconds 500
  foreach ($w in [Front]::GameWindows($prefix)) {
    $seen = $true
    if ($tried[$w] -ge 3) { continue }
    $name = Split-Path -Leaf ([Front]::Program($w))
    $front = [Front]::GetForegroundWindow()
    if ($front -eq $w) { Write-Output "In front: $name"; $tried[$w] = 3; continue }
    $frontProgram = [Front]::Program($front)
    $mayTake = ($front -eq [IntPtr]::Zero) -or ($frontProgram -eq $startedFrom) -or $frontProgram.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or ($stores -contains (Split-Path -Leaf $frontProgram))
    if (-not $mayTake) { continue }
    $tried[$w] = 1 + $tried[$w]
    if ([Front]::IsIconic($w)) { [void][Front]::ShowWindow($w, 9) }
    [Front]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)   # a tap of Alt: Windows then lets another window come forward
    [void][Front]::SetForegroundWindow($w)
    [Front]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 200
    if ([Front]::GetForegroundWindow() -ne $w) {   # refused: restoring a minimised window also activates it
      [void][Front]::ShowWindow($w, 6); [void][Front]::ShowWindow($w, 9)
      Start-Sleep -Milliseconds 200
    }
    if ([Front]::GetForegroundWindow() -eq $w) { Write-Output "Brought to the front: $name"; $tried[$w] = 3 } else { Write-Output "Windows would not bring forward: $name (try $($tried[$w]))" }
  }
}
if (-not $seen) { Write-Output "No window was seen from a program in $full" }
