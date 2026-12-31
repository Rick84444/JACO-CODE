using System;
using System.IO;
using System.Diagnostics;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Collections.Generic;

// One-shot diagnostic. Never issues grants or accepts commands. The native
// host registration and extension identity must be supplied by a trusted build.
internal static class Receiver {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  static bool Is(string s,string pattern) {
    return s!=null && Regex.IsMatch(s,@"\A(?:"+pattern+@")\z",RegexOptions.CultureInvariant);
  }
  internal static bool ReadObservation(Stream input) {
    var reader=new BinaryReader(input);
    int size=reader.ReadInt32();
    if(size<1 || size>4096) return false;
    var bytes=reader.ReadBytes(size);
    if(bytes.Length!=size) return false;
    var json=new JavaScriptSerializer {MaxJsonLength=4096,RecursionLimit=3};
    var msg=json.Deserialize<Dictionary<string,string>>(new UTF8Encoding(false,true).GetString(bytes));
    return msg!=null && msg.Count==4 && msg["type"]=="portal_observation_v1" &&
      Is(msg["tabId"],@"[1-9][0-9]{0,9}") &&
      Is(msg["documentId"],@"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}") &&
      Is(msg["url"],@"https://platform\.openai\.com/(apps|plugins)(/[a-zA-Z0-9_-]+)*/?");
  }
  internal static bool CheckParent(string[] args,string extensionId) {
    if(args.Length!=2 || !Is(extensionId,"[a-p]{32}") ||
       args[0]!="chrome-extension://"+extensionId+"/" ||
       !Is(args[1],"--parent-window=[1-9][0-9]{0,17}")) return false;
    var h=new IntPtr(long.Parse(args[1].Substring("--parent-window=".Length)));
    uint pid;
    if(h!=GetForegroundWindow() || GetWindowThreadProcessId(h,out pid)==0 || pid==0) return false;
    using(var self=Process.GetCurrentProcess())
    using(var proc=new ManagementObject("Win32_Process.Handle='"+self.Id+"'"))
    using(var browser=Process.GetProcessById(checked((int)pid))) {
      if(Convert.ToUInt32(proc["ParentProcessId"])!=pid || browser.StartTime>self.StartTime ||
         browser.SessionId!=self.SessionId || browser.ProcessName!="chrome") return false;
      var chrome=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                              @"Google\Chrome\Application\chrome.exe");
      uint latest;
      return String.Equals(browser.MainModule.FileName,chrome,StringComparison.OrdinalIgnoreCase) &&
        !browser.HasExited && h==GetForegroundWindow() &&
        GetWindowThreadProcessId(h,out latest)!=0 && latest==pid;
    }
  }
  public static void Main(string[] args) {
    bool matched=false;
    try {
      // No default extension trust. An unregistered development build rejects all origins.
      var origin=typeof(Receiver).Assembly.GetCustomAttributes(typeof(System.Reflection.AssemblyMetadataAttribute),false);
      string pin=null;
      foreach(System.Reflection.AssemblyMetadataAttribute attr in origin)
        if(attr.Key=="JacoPortalExtensionId") pin=attr.Value;
      matched=CheckParent(args,pin) && ReadObservation(Console.OpenStandardInput()) && CheckParent(args,pin);
    } catch { matched=false; }
    var reply=Encoding.UTF8.GetBytes(matched?"{\"matched\":true}":"{\"matched\":false}");
    using(var output=new BinaryWriter(Console.OpenStandardOutput())) {
      output.Write(reply.Length); output.Write(reply);
    }
  }
}