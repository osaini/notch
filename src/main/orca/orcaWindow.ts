import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { runPowerShell, spawnPowerShellStream } from '../powershell'

/**
 * Answers the one question the notch is built around: can the user see Orca
 * right now?
 *
 * "Focused" is the wrong test. With two monitors Orca is routinely in plain
 * view on one while the keyboard is in a browser on the other, and the notch
 * must stay away then. So this measures what is actually on screen: it walks
 * the top-level windows in Z order and works out how much of Orca's window is
 * left uncovered by the windows above it.
 *
 * One long-lived PowerShell does the walking and prints a line per change.
 * Re-spawning `powershell.exe` on a timer would cost more than the rest of the
 * app put together.
 */

/**
 * - `visible`: enough of an Orca window is uncovered to read it.
 * - `hidden`: Orca is running but minimized, covered, or on another desktop.
 * - `absent`: Orca is not running.
 */
export type OrcaWindowState = 'visible' | 'hidden' | 'absent'

/** How often the windows are walked. */
const SWEEP_MS = 500
/**
 * Share of Orca's window that must be uncovered for it to count as visible.
 * Deliberately well above a sliver: a strip of Orca peeking out from behind a
 * maximized browser is not somewhere you would notice an agent finishing.
 */
export const VISIBLE_FRACTION = 0.3
const RESTART_DELAY_MS = 2_000

/**
 * The C# shared by the sweep and by the one-shot raise. Window enumeration and
 * the covered-area arithmetic both live here because doing either in PowerShell
 * script, per window, per sweep, is orders of magnitude slower.
 */
const NATIVE = `
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class NotchOrcaWindows {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLengthW(IntPtr h);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool GetLayeredWindowAttributes(IntPtr h, out uint key, out byte alpha, out uint flags);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(int from, int to, bool attach);
  [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

  const int WS_EX_TRANSPARENT = 0x20;
  const int WS_EX_LAYERED = 0x80000;

  static bool Frame(IntPtr h, out RECT r) {
    // The DWM frame is the visible window; GetWindowRect includes the invisible
    // resize border, which would make a maximized window "cover" its neighbour.
    if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) == 0 && r.R > r.L && r.B > r.T) return true;
    return GetWindowRect(h, out r) && r.R > r.L && r.B > r.T;
  }

  static bool IsOrcaWindow(IntPtr h, HashSet<int> orcaPids) {
    int pid; GetWindowThreadProcessId(h, out pid);
    if (!orcaPids.Contains(pid)) return false;
    var cls = new StringBuilder(64); GetClassNameW(h, cls, 64);
    // Every Electron top-level window has this class. A titled one of a real
    // size is a window a person could look at, not an IME or tooltip helper.
    if (cls.ToString() != "Chrome_WidgetWin_1" || GetWindowTextLengthW(h) == 0) return false;
    RECT r;
    return Frame(h, out r) && r.R - r.L >= 320 && r.B - r.T >= 240;
  }

  // Share of target left uncovered by the rects above it. Exact, by cutting the
  // target into the grid the covering rects' edges define.
  static double Uncovered(RECT target, List<RECT> above) {
    var xs = new SortedSet<int> { target.L, target.R };
    var ys = new SortedSet<int> { target.T, target.B };
    var hits = new List<RECT>();
    foreach (var a in above) {
      int l = Math.Max(a.L, target.L), t = Math.Max(a.T, target.T);
      int r = Math.Min(a.R, target.R), b = Math.Min(a.B, target.B);
      if (r <= l || b <= t) continue;
      hits.Add(new RECT { L = l, T = t, R = r, B = b });
      xs.Add(l); xs.Add(r); ys.Add(t); ys.Add(b);
    }
    if (hits.Count == 0) return 1.0;
    var xa = new List<int>(xs); var ya = new List<int>(ys);
    long covered = 0;
    for (int i = 0; i + 1 < xa.Count; i++) for (int j = 0; j + 1 < ya.Count; j++) {
      foreach (var hit in hits) {
        if (xa[i] >= hit.L && xa[i] < hit.R && ya[j] >= hit.T && ya[j] < hit.B) {
          covered += (long)(xa[i + 1] - xa[i]) * (ya[j + 1] - ya[j]);
          break;
        }
      }
    }
    long total = (long)(target.R - target.L) * (target.B - target.T);
    return total <= 0 ? 0 : 1.0 - (double)covered / total;
  }

  // The largest uncovered share of any Orca window, or -1 when Orca has no
  // window on this desktop at all (minimized, closed to the tray, elsewhere).
  public static double BestVisibleFraction(int[] pids, int ownPid) {
    var orcaPids = new HashSet<int>(pids);
    var above = new List<RECT>();
    double best = -1;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || IsIconic(h)) return true;
      int cloaked = 0;
      DwmGetWindowAttribute(h, 14, out cloaked, 4);
      // Cloaked: on another virtual desktop, or a suspended store app.
      if (cloaked != 0) return true;
      RECT r;
      if (!Frame(h, out r)) return true;
      if (IsOrcaWindow(h, orcaPids)) {
        double fraction = Uncovered(r, above);
        if (fraction > best) best = fraction;
      }
      long ex = GetWindowLongPtr(h, -20).ToInt64();
      int pid; GetWindowThreadProcessId(h, out pid);
      // Things that are on top without hiding anything: the notch itself,
      // click-through overlays, and layered windows faded to nothing.
      if (pid == ownPid || (ex & WS_EX_TRANSPARENT) != 0) return true;
      if ((ex & WS_EX_LAYERED) != 0) {
        uint key; byte alpha; uint flags;
        if (GetLayeredWindowAttributes(h, out key, out alpha, out flags) && (flags & 2) != 0 && alpha < 40) return true;
      }
      above.Add(r);
      return true;
    }, IntPtr.Zero);
    return best;
  }

  // Brings Orca's main window to the front, restoring it if minimized.
  // Returns 0 when Orca has no window, 1 when found but refused, 2 when focused.
  public static int Raise(int[] pids) {
    var orcaPids = new HashSet<int>(pids);
    IntPtr target = IntPtr.Zero;
    long bestArea = 0;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      int pid; GetWindowThreadProcessId(h, out pid);
      if (!orcaPids.Contains(pid)) return true;
      var cls = new StringBuilder(64); GetClassNameW(h, cls, 64);
      if (cls.ToString() != "Chrome_WidgetWin_1" || GetWindowTextLengthW(h) == 0) return true;
      RECT r; GetWindowRect(h, out r);
      // A minimized window reports a token rect; it still wins over nothing.
      long area = IsIconic(h) ? 1 : (long)(r.R - r.L) * (r.B - r.T);
      if (area > bestArea) { bestArea = area; target = h; }
      return true;
    }, IntPtr.Zero);
    if (target == IntPtr.Zero) return 0;
    if (IsIconic(target)) ShowWindowAsync(target, 9);
    if (SetForegroundWindow(target)) return 2;
    // Windows only lets the foreground process hand focus away. Tapping Alt is
    // the documented way to earn that right; attaching to the foreground
    // thread's input queue covers the cases it does not.
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);
    if (SetForegroundWindow(target)) return 2;
    int unused;
    int foregroundThread = GetWindowThreadProcessId(GetForegroundWindow(), out unused);
    int self = GetCurrentThreadId();
    AttachThreadInput(self, foregroundThread, true);
    BringWindowToTop(target);
    bool ok = SetForegroundWindow(target);
    AttachThreadInput(self, foregroundThread, false);
    return ok ? 2 : 1;
  }
}
"@
`

/** Orca's app is `Orca.exe`; its terminal daemons share the name but own no windows. */
const ORCA_PIDS = `@(Get-Process -Name Orca -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })`

/** Exported for the command-line length check in `scripts/testOrcaWindow.ts`. */
export function sweepScript(ownPid: number): string {
  return `
$ErrorActionPreference = 'Stop'
${NATIVE}
$ErrorActionPreference = 'Continue'
$last = ''
$beat = 0
while ($true) {
  $pids = [int[]]${ORCA_PIDS}
  if ($pids.Length -eq 0) { $line = 'absent' }
  else {
    $fraction = [NotchOrcaWindows]::BestVisibleFraction($pids, ${ownPid})
    $line = 'fraction ' + [math]::Round([math]::Max($fraction, -1), 3).ToString([Globalization.CultureInfo]::InvariantCulture)
  }
  # Unchanged lines are still repeated every few sweeps, as a heartbeat: silence
  # then always means the helper died rather than that nothing moved.
  $beat++
  if ($line -ne $last -or $beat -ge 10) {
    [Console]::Out.WriteLine($line)
    [Console]::Out.Flush()
    $last = $line
    $beat = 0
  }
  Start-Sleep -Milliseconds ${SWEEP_MS}
}
`
}

export function parseSweepLine(line: string): OrcaWindowState | null {
  const text = line.trim()
  if (text === 'absent') return 'absent'
  const match = /^fraction (-?\d+(?:\.\d+)?)$/.exec(text)
  if (!match) return null
  return Number(match[1]) >= VISIBLE_FRACTION ? 'visible' : 'hidden'
}

export class OrcaWindowWatcher extends EventEmitter {
  private child: ChildProcess | null = null
  private state: OrcaWindowState | null = null
  private stopped = false
  private restartTimer: NodeJS.Timeout | null = null

  /** Null until the first sweep has reported. */
  get current(): OrcaWindowState | null {
    return this.state
  }

  start(): void {
    this.stopped = false
    this.spawn()
  }

  stop(): void {
    this.stopped = true
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = null
    this.child?.kill()
    this.child = null
  }

  private spawn(): void {
    if (this.stopped || this.child) return
    const child = spawnPowerShellStream(sweepScript(process.pid))
    this.child = child
    let buffered = ''
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      buffered += chunk
      let newline = buffered.indexOf('\n')
      while (newline >= 0) {
        const line = buffered.slice(0, newline).trim()
        const next = parseSweepLine(line)
        buffered = buffered.slice(newline + 1)
        // The raw reading, for NOTCH_DEBUG: the fraction behind a show or hide.
        this.emit('sample', line)
        if (next && next !== this.state) {
          this.state = next
          this.emit('change', next)
        }
        newline = buffered.indexOf('\n')
      }
    })
    child.stderr?.resume()
    const onGone = (): void => {
      if (this.child !== child) return
      this.child = null
      if (this.stopped) return
      // A helper that dies must not leave the notch stuck in whatever it last
      // said. Come back up; the first line of the new one corrects the state.
      this.restartTimer = setTimeout(() => this.spawn(), RESTART_DELAY_MS)
    }
    child.once('error', onGone)
    child.once('close', onGone)
  }
}

export function raiseScript(): string {
  return `
$ErrorActionPreference = 'Stop'
${NATIVE}
[NotchOrcaWindows]::Raise([int[]]${ORCA_PIDS})
`
}

export type RaiseResult = 'focused' | 'refused' | 'no-window'

/**
 * Brings Orca's window to the front. Spawned at the moment of the click, by the
 * process that was just clicked, which is what entitles it to take focus.
 */
export async function raiseOrcaWindow(): Promise<RaiseResult> {
  const output = await runPowerShell(raiseScript())
  const code = Number(output.split(/\r?\n/).pop())
  return code === 2 ? 'focused' : code === 1 ? 'refused' : 'no-window'
}
