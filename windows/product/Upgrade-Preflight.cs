// Setup preflight. Never enumerate command lines, touch data, or end a process by name alone.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

internal static class UpgradePreflight
{
    const uint Query = 0x1000, Terminate = 1, Synchronize = 0x100000;
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern SafeWaitHandle OpenProcess(uint access, bool inherit, int id);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool QueryFullProcessImageName(SafeWaitHandle process, int flags, StringBuilder path, ref int length);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(SafeWaitHandle process, uint access, out SafeWaitHandle token);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(SafeWaitHandle process, uint code);
    [DllImport("kernel32.dll")]
    static extern uint WaitForSingleObject(SafeWaitHandle process, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

    static bool IsOwnedImage(SafeWaitHandle process, string expected, SecurityIdentifier user)
    {
        if (process.IsInvalid) return false;
        int length = 32768;
        var path = new StringBuilder(length);
        if (!QueryFullProcessImageName(process, 0, path, ref length) ||
            !String.Equals(path.ToString(), expected, StringComparison.OrdinalIgnoreCase)) return false;
        SafeWaitHandle token;
        if (!OpenProcessToken(process, 8, out token)) return false;
        using (token)
        using (var identity = new WindowsIdentity(token.DangerousGetHandle()))
            return identity.User.Equals(user);
    }

    static bool Pass(string expected, SecurityIdentifier user, bool stop)
    {
        bool clear = true;
        foreach (Process candidate in Process.GetProcessesByName("node"))
        using (candidate)
        using (var process = OpenProcess(Query | Synchronize | (stop ? Terminate : 0), false, candidate.Id))
        {
            if (!IsOwnedImage(process, expected, user)) continue;
            // Keep the verified kernel handle until exit: PID reuse cannot redirect termination.
            clear = false;
            if (stop && WaitForSingleObject(process, 0) == 258 /* WAIT_TIMEOUT */ &&
                TerminateProcess(process, 1)) WaitForSingleObject(process, 500);
        }
        using (var file = CreateFile(expected, 0x00010000 /* DELETE access only; no delete */,
            7 /* share read/write/delete */, IntPtr.Zero, 3 /* OPEN_EXISTING */, 0, IntPtr.Zero))
            return clear && !file.IsInvalid;
    }

    static bool Running(string[] images, SecurityIdentifier user, bool stop)
    {
        bool found = false;
        foreach (Process candidate in Process.GetProcessesByName("node"))
        using (candidate)
        using (var process = OpenProcess(Query | Synchronize | (stop ? Terminate : 0), false, candidate.Id))
        {
            // Windows may report the old or the new name of a renamed program.
            if (!IsOwnedImage(process, images[0], user) && !IsOwnedImage(process, images[1], user)) continue;
            if (WaitForSingleObject(process, 0) == 0) continue;
            found = true;
            if (stop && TerminateProcess(process, 1)) WaitForSingleObject(process, 500);
        }
        return found;
    }

    // Everything in JACO starts through this one path. Renaming it first means nothing can start again
    // while Setup copies, also from versions that know nothing about Setup.
    static int Hold(string target, SecurityIdentifier user, bool stop)
    {
        string held = target + ".setup-hold";
        var images = new[] { target, held };
        var clock = Stopwatch.StartNew();
        for (bool moved = false; !moved; )
        {
            try {
                if (stop) Running(new[] { held, held }, user, true);
                File.Delete(held);
                File.Move(target, held);
                moved = true;
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            if (moved) break;
            if (clock.ElapsedMilliseconds > 8000) return 10;
            Thread.Sleep(200);
        }
        int quiet = 0;
        clock.Restart();
        try {
            while (clock.ElapsedMilliseconds < 8000)
            {
                if (!Running(images, user, stop)) { if (++quiet == 5) return 0; }
                else if (!stop) break;
                else quiet = 0;
                Thread.Sleep(200);
            }
        } catch { File.Move(held, target); throw; }
        File.Move(held, target);
        return 10;
    }

    public static int Main(string[] args)
    {
        try {
            if (args.Length != 1 || Array.IndexOf(new[] { "probe", "stop", "hold", "hold-stop" }, args[0]) < 0) return 20;
            var target = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            // Do not follow junctions/symlinks into another installation or user's directory.
            foreach (string part in new[] { "Programs", "JACO CODE", "tools", "node", "node.exe" })
            {
                target = Path.Combine(target, part);
                try {
                    if ((File.GetAttributes(target) & FileAttributes.ReparsePoint) != 0) return 20;
                } catch (FileNotFoundException) { return 0; }
                  catch (DirectoryNotFoundException) { return 0; }
            }
            using (var identity = WindowsIdentity.GetCurrent())
            {
                if (args[0] == "probe") return Pass(target, identity.User, false) ? 0 : 10;
                if (args[0] != "stop") return Hold(target, identity.User, args[0] == "hold-stop");
                int stable = 0;
                var clock = Stopwatch.StartNew();
                while (clock.ElapsedMilliseconds < 8000)
                {
                    if (Pass(target, identity.User, true)) { if (++stable == 5) return 0; }
                    else stable = 0;
                    Thread.Sleep(200);
                }
                return 10;
            }
        } catch { return 20; }
    }
}
