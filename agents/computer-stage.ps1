# JACO glass keyboard: shows on the screen which keys and mouse buttons JACO just pressed on this computer.
#
# It only shows. It reads what the input bridge reports after Windows accepted the input, one JSON line at a time on its own
# private input pipe. It never sends input, never listens to the person's keyboard or mouse, and writes nothing to disk.
# Its windows let every click through, never take the keyboard and are left out of screenshots, so JACO Witness sees the
# programs and not the glass. If Windows cannot give those three properties the glass closes itself (exit code 3).
#
# ASCII only: Windows PowerShell 5.1 reads a script without a byte order mark in the local code page.
# Rows: {t:'aim',v:[x0,y0,x,y]} {t:'click',v:[x,y,button]} {t:'scroll',v:[x,y,delta]} {t:'mark',v:[x,y]}
#       {t:'keys',v:[vk,...]} {t:'char',v:[code,vk,...]} {t:'hidden'} {t:'say',s:'...'}
param([string]$Proof = '', [int]$IdleSeconds = 90)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Xaml, System.Web.Extensions
$refs = @([System.Windows.Window], [System.Windows.Media.Visual], [System.Windows.Threading.Dispatcher], [System.Xaml.XamlReader], [System.Web.Script.Serialization.JavaScriptSerializer] | ForEach-Object { $_.Assembly.Location })
Add-Type -ReferencedAssemblies $refs -TypeDefinition @'
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using System.Windows.Threading;

public static class Native {
  public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd, int index);
  [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr hwnd, int index, int value);
  [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
  [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint MapVirtualKeyEx(uint code, uint kind, IntPtr layout);
  public static IntPtr Layout() { uint pid; return GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), out pid)); }
  public static int VkOfScan(int scan, IntPtr layout) { return (int)MapVirtualKeyEx((uint)scan, 3, layout); }
  public static string LabelOf(int vk, IntPtr layout) {
    uint c = MapVirtualKeyEx((uint)vk, 2, layout) & 0x7fff;
    return c > 32 ? char.ToUpperInvariant((char)c).ToString() : "";
  }
  // Click-through, never active, not in the task switcher, always on top, and not in screenshots.
  public static bool Glass(IntPtr hwnd) {
    SetWindowLong(hwnd, -20, GetWindowLong(hwnd, -20) | 0x20 | 0x80 | 0x80000 | 0x8000000);
    uint now;
    return SetWindowDisplayAffinity(hwnd, 0x11) && GetWindowDisplayAffinity(hwnd, out now) && now == 0x11;
  }
}

public class GlassKey {
  public Border Cap; public Border Glow; public TranslateTransform Drop = new TranslateTransform();
  public void Press(double hold) {
    var light = new DoubleAnimationUsingKeyFrames();
    light.KeyFrames.Add(new DiscreteDoubleKeyFrame(1, KeyTime.FromTimeSpan(TimeSpan.Zero)));
    light.KeyFrames.Add(new DiscreteDoubleKeyFrame(1, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(hold))));
    light.KeyFrames.Add(new LinearDoubleKeyFrame(0, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(hold + 260))));
    Glow.BeginAnimation(UIElement.OpacityProperty, light);
    var down = new DoubleAnimationUsingKeyFrames();
    down.KeyFrames.Add(new DiscreteDoubleKeyFrame(3, KeyTime.FromTimeSpan(TimeSpan.Zero)));
    down.KeyFrames.Add(new DiscreteDoubleKeyFrame(3, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(hold))));
    down.KeyFrames.Add(new LinearDoubleKeyFrame(0, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(hold + 90))));
    Drop.BeginAnimation(TranslateTransform.YProperty, down);
  }
  public void Hold() { Glow.Opacity = 1; Drop.Y = 3; }
}

public class Stage {
  const double Unit = 35, Gap = 4;
  readonly Dictionary<int, List<GlassKey>> keys = new Dictionary<int, List<GlassKey>>();
  readonly List<GlassKey> letters = new List<GlassKey>();
  readonly IntPtr layout;
  Window board, pointer; IntPtr boardHandle, pointerHandle;
  public Border Panel; Border sheen; TextBlock caption, tail; Ellipse ring; Polygon arrow;
  DispatcherTimer quiet, idle, glide; bool atTop; string typed = "";
  int fromX, fromY, toX, toY; DateTime glideFrom;

  static Brush Ink(byte a, byte r, byte g, byte b) { var x = new SolidColorBrush(Color.FromArgb(a, r, g, b)); x.Freeze(); return x; }
  static Brush Fade(params object[] stops) {
    var x = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(0.25, 1) };
    for (int i = 0; i < stops.Length; i += 2) x.GradientStops.Add(new GradientStop((Color)stops[i], Convert.ToDouble(stops[i + 1])));
    x.Freeze(); return x;
  }
  static Color C(byte a, byte r, byte g, byte b) { return Color.FromArgb(a, r, g, b); }

  public Stage(IntPtr keyboardLayout) { layout = keyboardLayout; Panel = Build(); }

  // White text with a dark twin under it, so it can be read on a white page and on a dark one.
  static Grid Label(string text, double size) {
    var g = new Grid();
    for (int i = 0; i < 2; i++) g.Children.Add(new TextBlock { Text = text, FontSize = size, FontFamily = new FontFamily("Segoe UI"), FontWeight = FontWeights.SemiBold,
      Foreground = i == 0 ? Ink(190, 4, 14, 26) : Ink(245, 255, 255, 255), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
      Margin = i == 0 ? new Thickness(0.8, 1.2, 0, 0) : new Thickness(0) });
    return g;
  }
  void Key(Panel row, double units, int vk, string text, double height) {
    var key = new GlassKey();
    var inside = new Grid();
    key.Glow = new Border { CornerRadius = new CornerRadius(6), Opacity = 0, BorderThickness = new Thickness(1.4), BorderBrush = Ink(255, 224, 247, 255),
      Background = Fade(C(235, 125, 211, 252), 0, C(235, 14, 165, 233), 1) };
    inside.Children.Add(key.Glow);
    // The light edge at the top of a polished key.
    inside.Children.Add(new Border { Height = 1.2, Margin = new Thickness(6, 1.5, 6, 0), VerticalAlignment = VerticalAlignment.Top, Background = Ink(150, 255, 255, 255), CornerRadius = new CornerRadius(1) });
    inside.Children.Add(Label(text, text.Length > 2 ? 9 : height < 24 ? 9.5 : 13));
    key.Cap = new Border { Width = units * Unit - Gap, Height = height, Margin = new Thickness(Gap / 2), CornerRadius = new CornerRadius(7), Child = inside, RenderTransform = key.Drop,
      BorderThickness = new Thickness(1), BorderBrush = Fade(C(170, 255, 255, 255), 0, C(45, 255, 255, 255), 1), Background = Fade(C(70, 255, 255, 255), 0, C(22, 190, 225, 255), 0.55, C(48, 255, 255, 255), 1) };
    row.Children.Add(key.Cap);
    if (!keys.ContainsKey(vk)) keys[vk] = new List<GlassKey>();
    keys[vk].Add(key);
    if (vk >= 0x41 && vk <= 0x5A) letters.Add(key);
  }
  void Scans(Panel row, int first, int last) {
    for (int scan = first; scan <= last; scan++) { int vk = Native.VkOfScan(scan, layout); Key(row, 1, vk, Native.LabelOf(vk, layout), 31); }
  }
  Border Build() {
    var rows = new StackPanel();
    var head = new DockPanel { Margin = new Thickness(6, 0, 6, 5), LastChildFill = true };
    var name = new StackPanel { Orientation = Orientation.Horizontal };
    name.Children.Add(new Ellipse { Width = 8, Height = 8, Fill = Ink(255, 56, 189, 248), Margin = new Thickness(0, 0, 7, 0), VerticalAlignment = VerticalAlignment.Center });
    caption = new TextBlock { FontFamily = new FontFamily("Segoe UI"), FontSize = 13, FontWeight = FontWeights.SemiBold, Foreground = Ink(250, 255, 255, 255) };
    name.Children.Add(caption); DockPanel.SetDock(name, Dock.Left); head.Children.Add(name);
    tail = new TextBlock { FontFamily = new FontFamily("Consolas"), FontSize = 13, Foreground = Ink(255, 186, 230, 253), HorizontalAlignment = HorizontalAlignment.Right };
    head.Children.Add(tail); rows.Children.Add(head);

    var r = Row(rows); Key(r, 1, 0x1B, "Esc", 20); for (int i = 0; i < 12; i++) Key(r, 0.75, 0x70 + i, "F" + (i + 1), 20);
    Key(r, 1, 0x24, "Home", 20); Key(r, 1, 0x23, "End", 20); Key(r, 1, 0x21, "PgUp", 20); Key(r, 1, 0x22, "PgDn", 20); Key(r, 1, 0x2E, "Del", 20);
    r = Row(rows); Scans(r, 0x29, 0x29); Scans(r, 0x02, 0x0D); Key(r, 2, 0x08, "\u232B", 31);
    r = Row(rows); Key(r, 1.5, 0x09, "Tab", 31); Scans(r, 0x10, 0x1B); Key(r, 1.5, 0x0D, "Enter", 31);
    r = Row(rows); Key(r, 1.75, 0x14, "Caps", 31); Scans(r, 0x1E, 0x28); Scans(r, 0x2B, 0x2B); Key(r, 1.25, 0x0D, "\u21B5", 31);
    r = Row(rows); Key(r, 1.5, 0xA0, "Shift", 31); Scans(r, 0x56, 0x56); Scans(r, 0x2C, 0x35); Key(r, 2.5, 0xA1, "Shift", 31);
    r = Row(rows); Key(r, 1.4, 0x11, "Ctrl", 31); Key(r, 1.1, 0x5B, "\u229E", 31); Key(r, 1.3, 0x12, "Alt", 31); Key(r, 5.9, 0x20, "", 31); Key(r, 1.3, 0xA5, "AltGr", 31);
    Key(r, 1, 0x25, "\u2190", 31); Key(r, 1, 0x26, "\u2191", 31); Key(r, 1, 0x28, "\u2193", 31); Key(r, 1, 0x27, "\u2192", 31);

    var glass = new Grid();
    sheen = new Border { CornerRadius = new CornerRadius(17), IsHitTestVisible = false, Background = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(1, 1),
      GradientStops = new GradientStopCollection { new GradientStop(C(95, 255, 255, 255), 0), new GradientStop(C(14, 255, 255, 255), 0.28), new GradientStop(C(0, 255, 255, 255), 0.5), new GradientStop(C(40, 186, 230, 253), 1) } } };
    glass.Children.Add(sheen);
    glass.Children.Add(new Border { Padding = new Thickness(12, 9, 12, 11), Child = rows });
    return new Border { CornerRadius = new CornerRadius(18), BorderThickness = new Thickness(1.3), Child = glass, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(0, 0, 24, 18), RenderTransformOrigin = new Point(1, 1), RenderTransform = Angle(),
      Background = Ink(118, 9, 24, 42), BorderBrush = Fade(C(225, 255, 255, 255), 0, C(70, 186, 230, 253), 0.6, C(150, 255, 255, 255), 1) };
  }
  static Transform Angle() { var t = new TransformGroup(); t.Children.Add(new ScaleTransform(0.78, 0.66)); t.Children.Add(new SkewTransform(-7, 0)); t.Children.Add(new RotateTransform(-3.5)); return t; }
  static Panel Row(Panel to) { var r = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center }; to.Children.Add(r); return r; }

  static Window Bare(double w, double h) {
    return new Window { WindowStyle = WindowStyle.None, AllowsTransparency = true, Background = Brushes.Transparent, ShowInTaskbar = false, ShowActivated = false, Topmost = true, Focusable = false,
      ResizeMode = ResizeMode.NoResize, IsHitTestVisible = false, Title = "", Width = w, Height = h, Left = -4000, Top = -4000 };
  }
  public string Open() {
    board = Bare(520, 225); board.Content = Panel; Panel.Opacity = 0;
    pointer = Bare(96, 96);
    var sky = new Canvas();
    ring = new Ellipse { Width = 60, Height = 60, StrokeThickness = 3, Stroke = Ink(255, 56, 189, 248), Fill = Ink(60, 125, 211, 252), Opacity = 0, RenderTransformOrigin = new Point(0.5, 0.5), RenderTransform = new ScaleTransform(1, 1) };
    Canvas.SetLeft(ring, 18); Canvas.SetTop(ring, 18); sky.Children.Add(ring);
    arrow = new Polygon { Points = new PointCollection { new Point(48, 48), new Point(74, 60), new Point(63, 63.5), new Point(58, 74) }, Fill = Ink(235, 56, 189, 248), Stroke = Ink(255, 240, 249, 255), StrokeThickness = 1.6, StrokeLineJoin = PenLineJoin.Round, Opacity = 0 };
    sky.Children.Add(arrow); pointer.Content = sky;
    board.Show(); pointer.Show();
    boardHandle = new WindowInteropHelper(board).Handle; pointerHandle = new WindowInteropHelper(pointer).Handle;
    bool unseen = Native.Glass(boardHandle) & Native.Glass(pointerHandle);
    // The process is started hidden; say explicitly that these two are shown, without activating them.
    foreach (var h in new[] { boardHandle, pointerHandle }) Native.SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x1 | 0x2 | 0x10 | 0x40);
    Place(false); board.UpdateLayout();
    Panel.Opacity = 1; board.Dispatcher.Invoke(new Action(() => { }), DispatcherPriority.ApplicationIdle);
    var middle = Panel.PointToScreen(new Point(Panel.ActualWidth / 2, Panel.ActualHeight / 2));
    IntPtr hit = Native.WindowFromPoint(new Native.POINT { X = (int)middle.X, Y = (int)middle.Y });
    bool through = hit != boardHandle && hit != pointerHandle, visible = Native.IsWindowVisible(boardHandle) && Native.IsWindowVisible(pointerHandle);
    Panel.Opacity = 0;
    quiet = Timer(4500, () => { quiet.Stop(); typed = ""; Panel.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, TimeSpan.FromMilliseconds(500))); arrow.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, TimeSpan.FromMilliseconds(300))); });
    glide = Timer(15, Step);
    Ready = unseen && through && visible;
    return "{\"ready\":" + J(Ready) + ",\"leftOutOfScreenshots\":" + J(unseen) + ",\"clicksPassThrough\":" + J(through) + ",\"visible\":" + J(visible) + "}";
  }
  public bool Ready;
  static string J(bool b) { return b ? "true" : "false"; }
  static DispatcherTimer Timer(double ms, Action tick) { var t = new DispatcherTimer(DispatcherPriority.Render) { Interval = TimeSpan.FromMilliseconds(ms) }; t.Tick += (s, e) => tick(); return t; }
  void Place(bool top) {
    var area = SystemParameters.WorkArea; atTop = top;
    board.Left = area.Right - board.Width - 4;
    board.Top = top ? area.Top + 2 : area.Bottom - board.Height + 4;
  }
  void Wake() {
    if (Panel.Opacity < 1 || quiet.IsEnabled == false) Panel.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(180)));
    quiet.Stop(); quiet.Start(); idle.Stop(); idle.Start();
  }
  void Put(int x, int y) { Native.SetWindowPos(pointerHandle, new IntPtr(-1), x, y, 0, 0, 0x1 | 0x10); }
  // The arrow tip sits in the middle of the pointer window, whatever scale that screen uses.
  void At(int x, int y) { var m = PresentationSource.FromVisual(pointer).CompositionTarget.TransformToDevice; Put(x - (int)(48 * m.M11), y - (int)(48 * m.M22)); }
  void Step() {
    double p = Math.Min(1, (DateTime.UtcNow - glideFrom).TotalMilliseconds / 340), e = p < 0.5 ? 2 * p * p : 1 - Math.Pow(-2 * p + 2, 2) / 2;
    At((int)(fromX + (toX - fromX) * e), (int)(fromY + (toY - fromY) * e));
    if (p >= 1) glide.Stop();
  }
  // The glass sits angled in the bottom right corner so most of the screen stays free; it moves to the top right corner when the work is under it.
  void Clear(int x, int y) {
    try {
      var p = Panel.PointFromScreen(new Point(x, y));
      if (p.X > -30 && p.X < Panel.ActualWidth + 30 && p.Y > -30 && p.Y < Panel.ActualHeight + 30) Place(!atTop);
    } catch (InvalidOperationException) { }
  }
  void Ring(double size) {
    var grow = new DoubleAnimation(0.25, size, TimeSpan.FromMilliseconds(430)); var scale = (ScaleTransform)ring.RenderTransform;
    scale.BeginAnimation(ScaleTransform.ScaleXProperty, grow); scale.BeginAnimation(ScaleTransform.ScaleYProperty, grow);
    ring.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(1, 0, TimeSpan.FromMilliseconds(520)));
  }
  void Arrow() { arrow.BeginAnimation(UIElement.OpacityProperty, null); arrow.Opacity = 1; }
  public void Tail(string add) { typed += add; if (typed.Length > 30) typed = typed.Substring(typed.Length - 30); tail.Text = typed; }
  void Down(int vk, bool hold) { List<GlassKey> found; if (vk == 0x10) vk = 0xA0; if (keys.TryGetValue(vk, out found)) foreach (var k in found) if (hold) k.Hold(); else k.Press(vk == 0xA0 || vk == 0xA5 || vk == 0x11 || vk == 0x12 ? 150 : 95); }
  // The keys come from the bridge: exactly those that were pressed. A character sent as text has none.
  public void Char(char c, IList<int> pressed, bool hold) {
    foreach (int vk in pressed) Down(vk, hold);
    Tail(c < 32 ? " " : c.ToString());
  }
  public void Say(string text) { caption.Text = text.Length > 60 ? text.Substring(0, 60) : text; }
  public void Row(IDictionary row) {
    string kind = row["t"] as string; var list = row.Contains("v") ? row["v"] as IList : null; var v = new List<int>();
    if (list != null) foreach (var n in list) v.Add(Convert.ToInt32(n));
    if (kind == "warm") { idle.Stop(); idle.Start(); return; }
    Wake();
    if (kind == "say") Say(Convert.ToString(row["s"]));
    else if (kind == "aim" && v.Count == 4) { fromX = v[0]; fromY = v[1]; toX = v[2]; toY = v[3]; glideFrom = DateTime.UtcNow; Clear(toX, toY); At(fromX, fromY); Arrow(); glide.Start(); }
    else if ((kind == "click" || kind == "mark") && v.Count >= 2) { glide.Stop(); Clear(v[0], v[1]); At(v[0], v[1]); Arrow(); Ring(1.15); }
    else if (kind == "scroll" && v.Count == 3) { glide.Stop(); At(v[0], v[1]); Arrow(); Ring(0.6); }
    else if (kind == "keys") { tail.Text = typed = ""; foreach (int vk in v) Down(vk, false); }
    else if (kind == "char" && v.Count >= 1) Char((char)v[0], v.GetRange(1, v.Count - 1), false);
    else if (kind == "hidden") { Tail("\u2022"); foreach (var k in letters) k.Press(20); }
  }
  public int Run(TextReader input, int idleSeconds) {
    idle = Timer(idleSeconds * 1000.0, () => Dispatcher.CurrentDispatcher.InvokeShutdown());
    Console.Out.WriteLine(Open()); Console.Out.Flush();
    if (!Ready) return 3;
    idle.Start();
    var ui = Dispatcher.CurrentDispatcher;
    var reader = new Thread(() => {
      var json = new JavaScriptSerializer { MaxJsonLength = 65536 }; string line;
      while ((line = input.ReadLine()) != null) {
        try { var row = json.DeserializeObject(line) as IDictionary; if (row != null) ui.BeginInvoke(new Action(() => { try { Row(row); } catch { } })); } catch { }
      }
      ui.BeginInvokeShutdown(DispatcherPriority.Normal);
    }) { IsBackground = true };
    reader.Start();
    Dispatcher.Run();
    return 0;
  }
  // A picture of the glass over a light and a dark background, for review. Nothing is shown on the screen.
  public void Picture(string file) {
    var over = new Grid { Width = 960, Height = 540 };
    over.ColumnDefinitions.Add(new ColumnDefinition()); over.ColumnDefinitions.Add(new ColumnDefinition());
    var light = new Border { Background = Brushes.White, Child = new TextBlock { Text = string.Join("\n", new string[] { "Dokument", "Rad ett", "Rad tva", "Rad tre", "Rad fyra", "Rad fem", "Rad sex", "Rad sju", "Rad atta" }), FontSize = 24, Margin = new Thickness(20), Foreground = Brushes.Black } };
    var dark = new Border { Background = Fade(C(255, 30, 41, 59), 0, C(255, 88, 28, 135), 0.6, C(255, 190, 80, 40), 1) }; Grid.SetColumn(dark, 1);
    over.Children.Add(light); over.Children.Add(dark); Grid.SetColumnSpan(Panel, 2); over.Children.Add(Panel);
    over.Measure(new Size(960, 540)); over.Arrange(new Rect(0, 0, 960, 540)); over.UpdateLayout();
    var image = new RenderTargetBitmap(1280, 720, 128, 128, PixelFormats.Pbgra32); image.Render(over);
    var png = new PngBitmapEncoder(); png.Frames.Add(BitmapFrame.Create(image));
    using (var to = File.Create(file)) png.Save(to);
  }
}
'@
# Real pixels, the same as the input bridge uses, before the first window is made.
[void][Native]::SetThreadDpiAwarenessContext([IntPtr](-4))
$stage = New-Object Stage ([Native]::Layout())
if ($Proof) {
  $stage.Say('Aura types'); $stage.Tail('Hej d'); $stage.Char([char]0xC5, [int[]](0xA0, 0xDD), $true); $stage.Picture($Proof)
  Write-Output '{"ok":true}'
  exit 0
}
$utf8 = New-Object Text.UTF8Encoding $false
$pipe = New-Object IO.StreamReader ([Console]::OpenStandardInput()), $utf8
exit $stage.Run($pipe, $IdleSeconds)
