# JACO glass keyboard: shows on the screen which keys and mouse buttons JACO just pressed on this computer.
#
# The keyboard and the pointer only show. They read what the input bridge reports after Windows accepted the input, one JSON
# line at a time on a private input pipe. They let every click through, never take the keyboard and are left out of
# screenshots, so JACO Witness sees the programs and not the glass. If Windows cannot give those three properties the glass
# closes itself (exit code 3).
# Above the keyboard is a small chat with Aura. It is the only part a person can click. It can be moved, resized and folded,
# is also left out of screenshots, steps aside when Aura works under it, and ignores input that was sent by a program: Aura
# can never write to herself. What is written there goes out as one JSON line on the output pipe.
# Nothing here sends input, listens to other programs or writes to disk.
#
# ASCII only: Windows PowerShell 5.1 reads a script without a byte order mark in the local code page.
# Rows: {t:'aim',v:[x0,y0,x,y]} {t:'click',v:[x,y,button]} {t:'scroll',v:[x,y,delta]} {t:'mark',v:[x,y]}
#       {t:'keys',v:[vk,...]} {t:'char',v:[code,vk,...]} {t:'hidden'} {t:'say',s:'...'}
# Chat: {t:'chat',on:true,w:{words},p:{x,y,w,h,folded,small}} {t:'line',who:'you|aura|note',s:'...'} {t:'state',s:'...'} {t:'task',s:'mission id or empty'}
#       {t:'mic',on:true} {t:'draft',s:'words being spoken'}
# Out:  {"t":"mic"} {"t":"send","s":"...","task":"..."} {"t":"stop","task":"..."} {"t":"place","p":{...}}
param([string]$Proof = '', [int]$IdleSeconds = 90, [switch]$ChatProof)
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
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint command);
  public static bool Above(IntPtr front, IntPtr rear) {
    if (front == IntPtr.Zero || rear == IntPtr.Zero || front == rear) return false;
    IntPtr next = GetWindow(front, 2);
    for (int n = 0; n < 4096 && next != IntPtr.Zero; n++, next = GetWindow(next, 2)) if (next == rear) return true;
    return false;
  }
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [StructLayout(LayoutKind.Sequential)] struct SOURCE { public int Device, Origin; }
  [DllImport("user32.dll")] static extern bool GetCurrentInputMessageSource(out SOURCE source);
  [DllImport("user32.dll")] static extern IntPtr GetMessageExtraInfo();
  // Asked while the message is fresh from Windows: sent by a program, or marked as Aura's own by the input bridge.
  public static bool Sent() { return Origin() == 2 || (GetMessageExtraInfo().ToInt64() & 0xFFFFFFFF) == 0x4A41434F; }
  // 0 unknown, 1 a device, 2 a program, 4 Windows itself.
  public static int Origin() { SOURCE s; return GetCurrentInputMessageSource(out s) ? s.Origin : 0; }
  // The chat takes clicks. While Aura works under it, it lets them through.
  public static bool Chat(IntPtr hwnd) {
    SetWindowLong(hwnd, -20, GetWindowLong(hwnd, -20) | 0x80 | 0x80000);
    uint now;
    return SetWindowDisplayAffinity(hwnd, 0x11) && GetWindowDisplayAffinity(hwnd, out now) && now == 0x11;
  }
  struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT r);
  public static int[] Bounds(IntPtr hwnd) { RECT r; GetWindowRect(hwnd, out r); return new[] { r.L, r.T, r.R - r.L, r.B - r.T }; }
  public static void Through(IntPtr hwnd, bool on) { int now = GetWindowLong(hwnd, -20); SetWindowLong(hwnd, -20, on ? now | 0x20 : now & ~0x20); }
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint MapVirtualKeyEx(uint code, uint kind, IntPtr layout);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScanEx(char c, IntPtr layout);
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
  readonly ScaleTransform size = new ScaleTransform(1, 1);
  Talk talk;
  Window board, pointer; IntPtr boardHandle, pointerHandle;
  public Border Panel; Border sheen, glow; DispatcherTimer glowOff; TextBlock caption, tail; Ellipse ring; Polygon arrow;
  DispatcherTimer replay; string replayText = ""; int replayAt;
  DispatcherTimer quiet, idle, glide; bool atTop, manualDock; public bool KeyboardDismissed { get; private set; } string typed = "";
  int fromX, fromY, toX, toY; DateTime glideFrom;

  public static Brush Ink(byte a, byte r, byte g, byte b) { var x = new SolidColorBrush(Color.FromArgb(a, r, g, b)); x.Freeze(); return x; }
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
    // An ice blue light behind the keys that breathes while the Harness works. It says nothing about any key.
    glow = new Border { CornerRadius = new CornerRadius(17), IsHitTestVisible = false, Opacity = 0, BorderThickness = new Thickness(2), BorderBrush = Ink(255, 186, 230, 253),
      Effect = new System.Windows.Media.Effects.DropShadowEffect { Color = C(255, 125, 211, 252), BlurRadius = 24, ShadowDepth = 0, Opacity = 1 },
      Background = new RadialGradientBrush { RadiusX = 0.72, RadiusY = 0.85, GradientStops = new GradientStopCollection { new GradientStop(C(0, 186, 230, 253), 0.55), new GradientStop(C(110, 186, 230, 253), 1) } } };
    glass.Children.Insert(0, glow);
    return new Border { CornerRadius = new CornerRadius(18), BorderThickness = new Thickness(1.3), Child = glass, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(0, 0, 0, 12), LayoutTransform = size,
      Background = Ink(118, 9, 24, 42), BorderBrush = Fade(C(225, 255, 255, 255), 0, C(70, 186, 230, 253), 0.6, C(150, 255, 255, 255), 1) };
  }
  static Panel Row(Panel to) { var r = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center }; to.Children.Add(r); return r; }

  public static Window Bare(double w, double h) {
    return new Window { WindowStyle = WindowStyle.None, AllowsTransparency = true, Background = Brushes.Transparent, ShowInTaskbar = false, ShowActivated = false, Topmost = true, Focusable = false,
      ResizeMode = ResizeMode.NoResize, IsHitTestVisible = false, Title = "", Width = w, Height = h, Left = -4000, Top = -4000 };
  }
  public string Open() {
    board = Bare(600, 300); board.Content = Panel; Panel.Opacity = 0;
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
  public bool Ready, Testing;
  static string J(bool b) { return b ? "true" : "false"; }
  static DispatcherTimer Timer(double ms, Action tick) { var t = new DispatcherTimer(DispatcherPriority.Render) { Interval = TimeSpan.FromMilliseconds(ms) }; t.Tick += (s, e) => tick(); return t; }
  void Place(bool top) {
    if (manualDock) return; var area = SystemParameters.WorkArea; atTop = top;
    board.Left = area.Left + (area.Width - board.Width) / 2;
    // The glass hangs at the bottom of its window, so at the top of the screen the empty part goes outside.
    board.Top = top ? area.Top + 8 - (board.Height - Panel.ActualHeight * size.ScaleY - 12) : area.Bottom - board.Height;
  }
  public void Shrink(bool small) { size.ScaleX = size.ScaleY = small ? 0.6 : 1; board.UpdateLayout(); Place(atTop); }
  // The trusted human drags the chat header; the click-through keyboard follows.
  // Never make the keyboard itself receive clicks or intercept application input.
  public void MoveNearChat(double left, double top, double width, double height) {
    if (board == null) return;
    manualDock = true;
    var area = new Rect(SystemParameters.VirtualScreenLeft, SystemParameters.VirtualScreenTop, SystemParameters.VirtualScreenWidth, SystemParameters.VirtualScreenHeight);
    double keyboardHeight = Math.Max(1, Panel.ActualHeight * size.ScaleY);
    double visualTop = top + height + 10;
    if (visualTop + keyboardHeight > area.Bottom - 8) visualTop = top - keyboardHeight - 10;
    visualTop = Math.Max(area.Top + 8, Math.Min(area.Bottom - keyboardHeight - 8, visualTop));
    board.Left = Math.Max(area.Left, Math.Min(area.Right - board.Width, left + (width - board.Width) / 2));
    board.Top = visualTop - (board.Height - keyboardHeight - 12);
  }
  public double KeyboardLeft() { return board.Left; }
  public bool KeyboardPassThrough() {
    var p = Panel.PointToScreen(new Point(Panel.ActualWidth / 2, Panel.ActualHeight / 2));
    var hit = Native.WindowFromPoint(new Native.POINT { X = (int)p.X, Y = (int)p.Y });
    return hit != boardHandle && hit != pointerHandle;
  }
  public void DismissKeyboard() {
    KeyboardDismissed = true;
    if (quiet != null) quiet.Stop();
    Panel.BeginAnimation(UIElement.OpacityProperty, null); Panel.Opacity = 0;
  }
  public void RestoreKeyboard() {
    KeyboardDismissed = false;
    Wake(true);
  }
  // Where the chat sits until the person moves it: just above the keyboard.
  public double KeyboardTop() { return SystemParameters.WorkArea.Bottom - 12 - Panel.ActualHeight * size.ScaleY; }
  public void Rest() { idle.Stop(); idle.Start(); }
  void Wake(bool immediately = false) {
    if (KeyboardDismissed) { if (talk != null) talk.KeepAboveWork(); Rest(); return; }
    // Another window can have been put on top since the last time.
    Native.SetWindowPos(boardHandle, new IntPtr(-1), 0, 0, 0, 0, 0x1 | 0x2 | 0x10);
    if (talk != null) talk.KeepAboveWork();
    if (immediately) {
      // A prepared keyboard is visible in this dispatcher turn; cancel any prior hide/fade animation.
      Panel.BeginAnimation(UIElement.OpacityProperty, null);
      Panel.Opacity = 1;
    } else if (Panel.Opacity < 1 || quiet.IsEnabled == false) Panel.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(180)));
    quiet.Stop(); quiet.Start(); idle.Stop(); idle.Start();
  }
  void Put(int x, int y) {
    Native.SetWindowPos(pointerHandle, new IntPtr(-1), x, y, 0, 0, 0x1 | 0x10);
    if (talk != null) talk.KeepAboveWork();
  }
  // Test-owned competing work window. Native z-order is checked, not inferred from coordinates.
  public string ProvePriority(IntPtr chatHandle) {
    var work = Bare(120, 80);
    try {
      var before = Native.GetForegroundWindow(); work.Show();
      var other = new WindowInteropHelper(work).Handle;
      Native.SetWindowPos(other, new IntPtr(-1), 0, 0, 0, 0, 0x1 | 0x2 | 0x10 | 0x40);
      Wake(true); Put(-4000, -4000);
      return new JavaScriptSerializer().Serialize(new Dictionary<string, object> { { "t", "priority" }, { "aboveKeyboard", Native.Above(chatHandle, boardHandle) }, { "abovePointer", Native.Above(chatHandle, pointerHandle) }, { "aboveWork", Native.Above(chatHandle, other) }, { "focusUnchanged", Native.GetForegroundWindow() == before } });
    } finally { work.Close(); }
  }
  // The arrow tip sits in the middle of the pointer window, whatever scale that screen uses.
  void At(int x, int y) { var m = PresentationSource.FromVisual(pointer).CompositionTarget.TransformToDevice; Put(x - (int)(48 * m.M11), y - (int)(48 * m.M22)); }
  void Step() {
    double p = Math.Min(1, (DateTime.UtcNow - glideFrom).TotalMilliseconds / 340), e = p < 0.5 ? 2 * p * p : 1 - Math.Pow(-2 * p + 2, 2) / 2;
    At((int)(fromX + (toX - fromX) * e), (int)(fromY + (toY - fromY) * e));
    if (p >= 1) glide.Stop();
  }
  // The keyboard sits in the middle at the bottom and moves to the top when the work is under it. The chat lets the click through.
  void Clear(int x, int y) {
    if (talk != null) talk.Aside(x, y);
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
  // Plays text that was written to a file over the keys, one character at a time. Nothing is typed.
  public void Replay(string text) {
    StopReplay(); tail.Text = typed = "";
    if (string.IsNullOrEmpty(text)) return;
    replayText = text.Length > 120 ? text.Substring(0, 120) : text; replayAt = 0;
    if (replay == null) replay = Timer(55, ReplayStep);
    replay.Start(); Glow(replayText.Length * 55 + 1500);
  }
  public void ReplayStep() {
    if (replayAt >= replayText.Length) { replay.Stop(); return; }
    char c = replayText[replayAt++];
    short scan = c == '\n' ? (short)0x0D : Native.VkKeyScanEx(c, layout);
    if (scan != -1) {
      int state = (scan >> 8) & 0xFF;
      if ((state & 6) == 6) Down(0xA5, false); else if ((state & 1) != 0) Down(0xA0, false);
      Down(scan & 0xFF, false);
    }
    Tail(c < 32 ? " " : c.ToString()); if (idle != null) Rest();
  }
  void StopReplay() { if (replay != null && replay.IsEnabled) { replay.Stop(); tail.Text = typed = ""; } }
  // Keeps pulsing as long as new calls arrive, and goes out by itself if the work stops reporting.
  public void Glow(double ms) {
    if (glowOff == null) glowOff = Timer(ms, () => Glow(0));
    var running = glowOff.IsEnabled; glowOff.Stop();
    if (ms <= 0) { glow.BeginAnimation(UIElement.OpacityProperty, null); return; }
    if (!running) glow.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0.18, 0.6, TimeSpan.FromMilliseconds(1400)) { AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever });
    glowOff.Interval = TimeSpan.FromMilliseconds(ms); glowOff.Start();
  }
  public void Say(string text) { caption.Text = text.Length > 60 ? text.Substring(0, 60) : text; }
  public void Row(IDictionary row) {
    string kind = row["t"] as string; var list = row.Contains("v") ? row["v"] as IList : null; var v = new List<int>();
    if (list != null) foreach (var n in list) v.Add(Convert.ToInt32(n));
    // A deliberate warm from a desktop observation must actually reveal the keyboard, even without a raw input event.
    if (kind == "warm") { Wake(true); return; }
    if (kind == "chat") {
      if (talk == null) {
        try { talk = Talk.Open(this, row); } catch { }
        // Never allow an unprotected chat as a fallback. Report the exact surface, not chat contents.
        Console.Out.WriteLine("{\"t\":\"chat_status\",\"ready\":" + J(talk != null) + "}"); Console.Out.Flush();
      }
      return;
    }
    if (kind == "test") { if (Testing && talk != null) talk.Test(row); return; }
    if (kind == "line" || kind == "state" || kind == "task" || kind == "mic" || kind == "draft") { if (talk != null) { Rest(); talk.Row(kind, row); } return; }
    Wake();
    if (kind == "say") Say(Convert.ToString(row["s"]));
    else if (kind == "work") Glow(v.Count == 0 || v[0] != 0 ? 3500 : 0);
    else if (kind == "replay") Replay(Convert.ToString(row["s"]));
    else if (kind == "aim" && v.Count == 4) { fromX = v[0]; fromY = v[1]; toX = v[2]; toY = v[3]; glideFrom = DateTime.UtcNow; Clear(toX, toY); At(fromX, fromY); Arrow(); glide.Start(); }
    else if ((kind == "click" || kind == "mark") && v.Count >= 2) { glide.Stop(); Clear(v[0], v[1]); At(v[0], v[1]); Arrow(); Ring(1.15); }
    else if (kind == "scroll" && v.Count == 3) { glide.Stop(); At(v[0], v[1]); Arrow(); Ring(0.6); }
    else if (kind == "keys") { StopReplay(); tail.Text = typed = ""; foreach (int vk in v) Down(vk, false); }
    else if (kind == "char" && v.Count >= 1) { StopReplay(); Char((char)v[0], v.GetRange(1, v.Count - 1), false); }
    else if (kind == "hidden") { StopReplay(); Tail("\u2022"); foreach (var k in letters) k.Press(20); }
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
    var over = new Grid { Width = 640, Height = 320 };
    over.ColumnDefinitions.Add(new ColumnDefinition()); over.ColumnDefinitions.Add(new ColumnDefinition());
    var light = new Border { Background = Brushes.White, Child = new TextBlock { Text = string.Join("\n", new string[] { "Dokument", "Rad ett", "Rad tva", "Rad tre", "Rad fyra", "Rad fem", "Rad sex", "Rad sju", "Rad atta" }), FontSize = 24, Margin = new Thickness(20), Foreground = Brushes.Black } };
    var dark = new Border { Background = Fade(C(255, 30, 41, 59), 0, C(255, 88, 28, 135), 0.6, C(255, 190, 80, 40), 1) }; Grid.SetColumn(dark, 1);
    over.Children.Add(light); over.Children.Add(dark); Grid.SetColumnSpan(Panel, 2); over.Children.Add(Panel);
    var chat = Talk.Sample(this, null); chat.VerticalAlignment = VerticalAlignment.Bottom; chat.HorizontalAlignment = HorizontalAlignment.Center; chat.Margin = new Thickness(0, 0, 0, 290); Grid.SetColumnSpan(chat, 2); over.Children.Add(chat);
    over.Measure(new Size(960, 540)); over.Arrange(new Rect(0, 0, 960, 540)); over.UpdateLayout();
    var image = new RenderTargetBitmap(1280, 720, 128, 128, PixelFormats.Pbgra32); image.Render(over);
    var png = new PngBitmapEncoder(); png.Frames.Add(BitmapFrame.Create(image));
    using (var to = File.Create(file)) png.Save(to);
  }
}
// The small chat above the keyboard. Plain words come in as rows; what the person writes goes out as rows.
public class Talk {
  readonly Stage stage; readonly IDictionary words;
  readonly Window window; IntPtr handle, before;
  Border body; DockPanel content; StackPanel lines; ScrollViewer scroll; TextBox box; TextBlock state, hint; Button stop, fold, keys, mic, closeKeys;
  DispatcherTimer back, sure, idleFocus, store; string task = ""; bool folded, small, moved; double openHeight = 210; int foldedAt, handAt; string written = ""; bool own;
  const double Least = 250;

  string W(string key) { return words != null && words.Contains(key) ? Convert.ToString(words[key]) : key; }
  static Brush Ink(byte a, byte r, byte g, byte b) { return Stage.Ink(a, r, g, b); }
  // Plain ASCII, so the letters survive whatever code page the pipe has.
  static void Out(object row) {
    var line = new System.Text.StringBuilder();
    foreach (char c in new JavaScriptSerializer().Serialize(row)) if (c < 127) line.Append(c); else line.Append("\\u").Append(((int)c).ToString("x4"));
    Console.Out.WriteLine(line.ToString()); Console.Out.Flush();
  }
  static DispatcherTimer Once(double ms, Action then) { var t = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(ms) }; t.Tick += (s, e) => { t.Stop(); then(); }; return t; }
  // A program can also press a button or fill the field through UI Automation, without any key or click. So both need a
  // key or a click from the person just before.
  // This has to happen here, before the window sees the message: later on Windows no longer says where a key came from.
  void Hand(ref MSG m, ref bool handled) {
    bool key = m.message >= 0x100 && m.message <= 0x108, press = m.message == 0x201 || m.message == 0x204 || m.message == 0x207 || m.message == 0x203;
    if (handled || m.hwnd != handle || !(key || press || m.message == 0x202)) return;
    bool sent = Native.Sent(); if (Testing) seen += m.message.ToString("x") + ":" + Native.Origin() + (sent ? "- " : "+ ");
    if (sent) handled = true; else handAt = Math.Max(1, Environment.TickCount & int.MaxValue);
  }
  bool Testing { get { return stage.Testing; } } string seen = "";
  bool ByHand() { return handAt != 0 && (Environment.TickCount & int.MaxValue) - handAt < 1500; }
  void Write(string text) { own = true; box.Text = text; own = false; }
  static void Again(DispatcherTimer t) { t.Stop(); t.Start(); }

  Button Knob(string text, string name, Action press) {
    var b = new Button { Content = text, Focusable = false, Cursor = System.Windows.Input.Cursors.Hand, Foreground = Ink(235, 226, 242, 255), Background = Brushes.Transparent, BorderThickness = new Thickness(0), Padding = new Thickness(7, 2, 7, 2), FontSize = 12, FontFamily = new FontFamily("Segoe UI"), ToolTip = name };
    var shape = new FrameworkElementFactory(typeof(Border)); shape.SetBinding(Border.BackgroundProperty, new System.Windows.Data.Binding("Background") { RelativeSource = System.Windows.Data.RelativeSource.TemplatedParent });
    shape.SetValue(Border.CornerRadiusProperty, new CornerRadius(7));
    var inner = new FrameworkElementFactory(typeof(ContentPresenter)); inner.SetValue(FrameworkElement.MarginProperty, new Thickness(7, 2, 7, 3)); shape.AppendChild(inner);
    b.Template = new ControlTemplate(typeof(Button)) { VisualTree = shape };
    b.MouseEnter += (s, e) => { if (b.Tag == null) b.Background = Ink(50, 255, 255, 255); }; b.MouseLeave += (s, e) => { if (b.Tag == null) b.Background = Brushes.Transparent; };
    System.Windows.Automation.AutomationProperties.SetName(b, name);
    b.Click += (s, e) => { if (ByHand()) press(); };
    return b;
  }

  public static Talk Open(Stage stage, IDictionary row) {
    var talk = new Talk(stage, row["w"] as IDictionary);
    return talk.Show(row.Contains("p") ? row["p"] as IDictionary : null) ? talk : null;
  }
  // Only the look of it, for the review picture.
  public static Border Sample(Stage stage, IDictionary labels) {
    var talk = new Talk(stage, labels); talk.state.Text = "Aura"; talk.stop.Visibility = Visibility.Visible;
    talk.Line("you", "Hej"); talk.Line("aura", "Hej! Jag skriver i dokumentet nu."); talk.Line("note", "Aura tar med det."); talk.body.Width = 400; talk.body.Height = 190; return talk.body;
  }
  Talk(Stage owner, IDictionary labels) {
    stage = owner; words = labels;
    window = Stage.Bare(400, openHeight); window.IsHitTestVisible = true; window.Focusable = true; window.ResizeMode = ResizeMode.CanResizeWithGrip; window.MinWidth = Least; window.MinHeight = 38; window.Title = "Aura";
    Build();
  }
  bool Show(IDictionary place) {
    window.Content = body;
    // Input sent by a program is refused before any part of the chat sees it.
    ComponentDispatcher.ThreadFilterMessage += Hand;
    window.Closing += (s, e) => { e.Cancel = true; };
    try {
      window.Show(); handle = new WindowInteropHelper(window).Handle;
      if (!Native.Chat(handle)) {
        window.Hide(); ComponentDispatcher.ThreadFilterMessage -= Hand; return false;
      }
    } catch {
      // A failure before screenshot exclusion is established must never leave the chat visible.
      try { window.Hide(); } catch { }
      ComponentDispatcher.ThreadFilterMessage -= Hand; return false;
    }
    Native.SetWindowPos(handle, new IntPtr(-1), 0, 0, 0, 0, 0x1 | 0x2 | 0x10 | 0x40);
    Settle(place); KeepAboveWork();
    back = Once(1600, () => { Native.Through(handle, false); KeepAboveWork(); body.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(220))); });
    sure = Once(5000, Calm);
    // The keyboard goes back to the program the person came from, so Aura never waits for the chat.
    idleFocus = Once(8000, GiveBack);
    store = Once(400, Store);
    window.LocationChanged += (s, e) => { if (moved) { DockKeyboard(); Again(store); } };
    window.SizeChanged += (s, e) => { if (!folded) openHeight = window.Height; if (window.IsActive && Environment.TickCount - foldedAt > 400) { moved = true; DockKeyboard(); Again(store); } };
    window.Activated += (s, e) => Again(idleFocus);
    return true;
  }
  void Build() {
    content = new DockPanel { LastChildFill = true };
    var head = new DockPanel { Background = Brushes.Transparent, Cursor = System.Windows.Input.Cursors.SizeAll, Margin = new Thickness(11, 5, 6, 3) };
    var right = new StackPanel { Orientation = Orientation.Horizontal }; DockPanel.SetDock(right, Dock.Right);
    stop = Knob(W("stop"), W("stop"), Stop); stop.Visibility = Visibility.Collapsed;
    keys = Knob("\u2328", W("keys"), () => {
      if (stage.KeyboardDismissed) stage.RestoreKeyboard();
      else { small = !small; stage.Shrink(small); }
      if (!moved) Above(); else DockKeyboard();
      Store();
    });
    closeKeys = Knob("\u2715", W("hideKeys"), () => { stage.DismissKeyboard(); Store(); });
    fold = Knob("\u2013", W("fold"), () => Fold(!folded, true));
    mic = Knob("\uE720", W("talk"), () => Out(new Dictionary<string, object> { { "t", "mic" } })); mic.FontFamily = new FontFamily("Segoe Fluent Icons, Segoe MDL2 Assets"); mic.FontSize = 13;
    right.Children.Add(stop); right.Children.Add(mic); right.Children.Add(keys); right.Children.Add(closeKeys); right.Children.Add(fold); head.Children.Add(right);
    head.Children.Add(new TextBlock { Text = "Aura", FontWeight = FontWeights.SemiBold, FontSize = 13, FontFamily = new FontFamily("Segoe UI"), Foreground = Ink(255, 255, 255, 255), VerticalAlignment = VerticalAlignment.Center });
    state = new TextBlock { FontSize = 12, FontFamily = new FontFamily("Segoe UI"), Foreground = Ink(235, 165, 220, 250), Margin = new Thickness(9, 1, 4, 0), VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis };
    head.Children.Add(state);
    head.MouseLeftButtonDown += (s, e) => { if (!ByHand()) return; if (e.ClickCount == 2) { Fold(!folded, true); return; } moved = true; try { window.DragMove(); } catch (InvalidOperationException) { } DockKeyboard(); };
    DockPanel.SetDock(head, Dock.Top); content.Children.Add(head);

    var entry = new DockPanel { Margin = new Thickness(11, 3, 14, 9) }; DockPanel.SetDock(entry, Dock.Bottom);
    var prompt = new TextBlock { Text = "\u203A", FontFamily = new FontFamily("Consolas"), FontSize = 16, FontWeight = FontWeights.Bold, Foreground = Ink(255, 125, 211, 252), Margin = new Thickness(0, 0, 7, 0), VerticalAlignment = VerticalAlignment.Top };
    DockPanel.SetDock(prompt, Dock.Left); entry.Children.Add(prompt);
    var both = new Grid();
    hint = new TextBlock { Text = W("hint"), FontFamily = new FontFamily("Consolas"), FontSize = 13.5, Foreground = Ink(190, 186, 215, 235), IsHitTestVisible = false, Margin = new Thickness(2, 2, 0, 0) };
    box = new TextBox { Background = Brushes.Transparent, BorderThickness = new Thickness(0), Foreground = Ink(255, 255, 255, 255), CaretBrush = Ink(255, 125, 211, 252), FontFamily = new FontFamily("Consolas"), FontSize = 13.5, TextWrapping = TextWrapping.Wrap, AcceptsReturn = true, MaxHeight = 74, MaxLength = 2000, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Padding = new Thickness(0, 1, 0, 1) };
    System.Windows.Automation.AutomationProperties.SetName(box, W("hint"));
    box.TextChanged += (s, e) => { if (!own && !ByHand()) { if (box.Text != written) Write(written); return; } written = box.Text; hint.Visibility = box.Text.Length == 0 ? Visibility.Visible : Visibility.Hidden; Again(idleFocus); stage.Rest(); };
    box.PreviewKeyDown += (s, e) => {
      if (e.Key == System.Windows.Input.Key.Enter && (System.Windows.Input.Keyboard.Modifiers & System.Windows.Input.ModifierKeys.Shift) == 0) { e.Handled = true; Send(); }
      else if (e.Key == System.Windows.Input.Key.Escape) { e.Handled = true; GiveBack(); }
    };
    // Remember where the person was before the chat took the keyboard.
    window.PreviewMouseDown += (s, e) => { var now = Native.GetForegroundWindow(); if (now != handle) before = now; };
    both.Children.Add(hint); both.Children.Add(box); entry.Children.Add(both); content.Children.Add(entry);

    lines = new StackPanel { Margin = new Thickness(11, 2, 11, 2) };
    scroll = new ScrollViewer { Content = lines, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false }; content.Children.Add(scroll);
    body = new Border { CornerRadius = new CornerRadius(14), BorderThickness = new Thickness(1.2), Child = content, Background = Ink(205, 8, 20, 36), BorderBrush = Ink(150, 186, 230, 253) };
  }
  void DockKeyboard() { if (moved) stage.MoveNearChat(window.Left, window.Top, window.Width, window.Height); }
  void Above() { var area = SystemParameters.WorkArea; window.Left = area.Left + (area.Width - window.Width) / 2; window.Top = Math.Max(area.Top, stage.KeyboardTop() - window.Height - 10); }
  static double N(IDictionary p, string key, double or) { if (p == null || !p.Contains(key) || p[key] == null) return or; try { return Convert.ToDouble(p[key]); } catch { return or; } }
  void Settle(IDictionary p) {
    small = p != null && p.Contains("small") && true.Equals(p["small"]); if (small) stage.Shrink(true);
    window.Width = Math.Max(Least, Math.Min(900, N(p, "w", 400))); openHeight = Math.Max(130, Math.Min(700, N(p, "h", 210))); window.Height = openHeight;
    double x = N(p, "x", double.NaN), y = N(p, "y", double.NaN);
    double left = SystemParameters.VirtualScreenLeft, top = SystemParameters.VirtualScreenTop, wide = SystemParameters.VirtualScreenWidth, high = SystemParameters.VirtualScreenHeight;
    // A place on a screen that is no longer there is forgotten.
    if (x >= left && y >= top && x <= left + wide - 80 && y <= top + high - 38) { moved = true; window.Left = x; window.Top = y; DockKeyboard(); } else Above();
    if (p != null && p.Contains("folded") && true.Equals(p["folded"])) Fold(true, false);
    if (p != null && p.Contains("keyboardHidden") && true.Equals(p["keyboardHidden"])) stage.DismissKeyboard();
  }
  void Store() { Out(new Dictionary<string, object> { { "t", "place" }, { "p", new Dictionary<string, object> { { "x", moved ? (object)Math.Round(window.Left) : null }, { "y", moved ? (object)Math.Round(window.Top) : null }, { "w", Math.Round(window.Width) }, { "h", Math.Round(openHeight) }, { "folded", folded }, { "small", small }, { "keyboardHidden", stage.KeyboardDismissed } } } }); }
  void Fold(bool on, bool save) {
    if (on == folded) return;
    foldedAt = Environment.TickCount;
    double low = window.Top + window.Height; if (on) openHeight = window.Height;
    folded = on; scroll.Visibility = on ? Visibility.Collapsed : Visibility.Visible;
    foreach (UIElement part in content.Children) if (part is DockPanel && DockPanel.GetDock(part) == Dock.Bottom) part.Visibility = on ? Visibility.Collapsed : Visibility.Visible;
    window.ResizeMode = on ? ResizeMode.NoResize : ResizeMode.CanResizeWithGrip;
    window.Height = on ? 38 : openHeight; window.Top = low - window.Height;
    fold.Content = on ? "\u25A1" : "\u2013"; fold.ToolTip = W(on ? "unfold" : "fold"); System.Windows.Automation.AutomationProperties.SetName(fold, W(on ? "unfold" : "fold"));
    if (save) Store();
  }
  // Keep the conversation above agent-owned work without activating it or changing input guards.
  public void KeepAboveWork() {
    if (handle != IntPtr.Zero && window.IsVisible) Native.SetWindowPos(handle, new IntPtr(-1), 0, 0, 0, 0, 0x1 | 0x2 | 0x10);
  }
  public void GiveBack() { idleFocus.Stop(); if (window.IsActive && before != IntPtr.Zero) Native.SetForegroundWindow(before); }
  public void Send() {
    string text = box.Text.Trim(); if (text.Length == 0) return;
    Write(""); Line("you", text); Out(new Dictionary<string, object> { { "t", "send" }, { "s", text }, { "task", task } });
    if (task.Length > 0) GiveBack();
  }
  void Calm() { sure.Stop(); stop.Tag = null; stop.Content = W("stop"); stop.Background = Brushes.Transparent; }
  void Stop() {
    if (task.Length == 0) return;
    if (stop.Tag == null) { stop.Tag = "sure"; stop.Content = W("sure"); stop.Background = Ink(235, 185, 28, 28); sure.Start(); return; }
    Calm(); stop.IsEnabled = false; Out(new Dictionary<string, object> { { "t", "stop" }, { "task", task } });
  }
  public void Line(string who, string text) {
    var t = new TextBlock { Text = (who == "you" ? "\u203A " : "") + text, TextWrapping = TextWrapping.Wrap, FontFamily = new FontFamily(who == "you" ? "Consolas" : "Segoe UI"), FontSize = 13.5, Margin = new Thickness(0, 2, 0, 3),
      Foreground = who == "you" ? Ink(255, 186, 230, 253) : who == "aura" ? Ink(255, 255, 255, 255) : Ink(220, 165, 190, 210) };
    lines.Children.Add(t); while (lines.Children.Count > 60) lines.Children.RemoveAt(0);
    scroll.ScrollToEnd();
  }
  public void Row(string kind, IDictionary row) {
    string text = Convert.ToString(row["s"]) ?? "";
    if (kind == "line") Line(Convert.ToString(row["who"]), text.Length > 4000 ? text.Substring(0, 4000) : text);
    else if (kind == "state") state.Text = text;
    else if (kind == "mic") { bool on = true.Equals(row["on"]); mic.Tag = on ? "on" : null; mic.Background = on ? Ink(255, 2, 132, 199) : Brushes.Transparent; mic.ToolTip = W(on ? "quiet" : "talk"); System.Windows.Automation.AutomationProperties.SetName(mic, W(on ? "quiet" : "talk")); }
    else if (kind == "draft") { hint.Text = text.Length == 0 ? W("hint") : text.Length > 70 ? "\u2026" + text.Substring(text.Length - 70) : text; hint.Foreground = text.Length == 0 ? Ink(190, 186, 215, 235) : Ink(255, 186, 230, 253); }
    else if (task != text) { task = text; Calm(); stop.IsEnabled = true; stop.Visibility = text.Length > 0 ? Visibility.Visible : Visibility.Collapsed; }
  }
  // Aura is about to click here. The chat lets it through and comes back.
  public void Aside(int x, int y) {
    try {
      var p = body.PointFromScreen(new Point(x, y));
      if (p.X < -12 || p.Y < -12 || p.X > body.ActualWidth + 12 || p.Y > body.ActualHeight + 12) return;
      Native.Through(handle, true); body.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0.12, TimeSpan.FromMilliseconds(90))); Again(back);
    } catch (InvalidOperationException) { }
  }
  // For the Windows test only (-ChatProof): what the window is, and what a program's click and keys do to it.
  public string Prove() {
    window.UpdateLayout(); var mid = box.PointToScreen(new Point(box.ActualWidth / 2, 8)); var at = new Native.POINT { X = (int)mid.X, Y = (int)mid.Y };
    bool takes = Native.WindowFromPoint(at) == handle; Aside(at.X, at.Y); bool lets = Native.WindowFromPoint(at) != handle; Native.Through(handle, false);
    double center = window.Left + window.Width / 2, area = SystemParameters.WorkArea.Left + SystemParameters.WorkArea.Width / 2;
    return new JavaScriptSerializer().Serialize(new Dictionary<string, object> { { "t", "proof" }, { "takesClicks", takes }, { "stepsAside", lets }, { "centered", Math.Abs(center - area) < 2 }, { "aboveKeyboard", window.Top + window.Height <= stage.KeyboardTop() },
      { "keyboardVisible", stage.Panel.Opacity > 0.95 }, { "keyboardHidden", stage.KeyboardDismissed }, { "keyboardLeft", stage.KeyboardLeft() }, { "keyboardPassThrough", stage.KeyboardPassThrough() }, { "active", window.IsActive }, { "x", at.X }, { "y", at.Y }, { "hwnd", handle.ToInt64() }, { "pid", System.Diagnostics.Process.GetCurrentProcess().Id }, { "rect", Native.Bounds(handle) }, { "seen", seen }, { "typing", box.IsKeyboardFocused }, { "text", box.Text }, { "height", window.Height } });
  }
  public void Test(IDictionary row) {
    string what = Convert.ToString(row["s"]);
    if (what == "prove") { Console.Out.WriteLine(Prove()); Console.Out.Flush(); }
    else if (what == "priority") { Console.Out.WriteLine(stage.ProvePriority(handle)); Console.Out.Flush(); }
    else if (what == "write") { Write(Convert.ToString(row["text"])); Send(); }
    else if (what == "focus") { window.Activate(); box.Focus(); System.Windows.Input.Keyboard.Focus(box); }
    else if (what == "stop") Stop(); else if (what == "fold") Fold(!folded, true);
    else if (what == "small") { small = !small; stage.Shrink(small); Store(); }
    else if (what == "moveKeyboard") { moved = true; window.Left = Math.Max(SystemParameters.WorkArea.Left + 8, window.Left - 160); DockKeyboard(); Store(); }
    else if (what == "hideKeyboard") { stage.DismissKeyboard(); Store(); }
    else if (what == "showKeyboard") { stage.RestoreKeyboard(); Store(); }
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
$stage.Testing = [bool]$ChatProof
exit $stage.Run($pipe, $IdleSeconds)
