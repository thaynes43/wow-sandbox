# Used by windows.test.js: what is on the screen, and since when.
#   windows.ps1 <seconds>   prints every window that becomes visible in that time
param([int]$Seconds = 10)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class Screen {
  delegate bool Each(IntPtr window, IntPtr more);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr more);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
  static HashSet<string> Now() {
    var found = new HashSet<string>();
    EnumWindows((window, more) => {
      if (!IsWindowVisible(window)) return true;
      uint process;
      GetWindowThreadProcessId(window, out process);
      var name = new StringBuilder(200);
      GetClassName(window, name, 200);
      string owner;
      try { owner = Process.GetProcessById((int)process).ProcessName; } catch { owner = "?"; }
      found.Add(owner + " " + name + " " + window);
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static List<string> Watch(int seconds) {
    var before = Now();
    var seen = new List<string>();
    var clock = Stopwatch.StartNew();
    while (clock.Elapsed.TotalSeconds < seconds) {
      foreach (var window in Now()) if (before.Add(window)) seen.Add(window);
      Thread.Sleep(5);
    }
    return seen;
  }
}
'@
'watching'
foreach ($window in [Screen]::Watch($Seconds)) { "window: $window" }
'done'
