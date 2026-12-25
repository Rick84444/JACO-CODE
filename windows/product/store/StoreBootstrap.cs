// Packaged desktop entry point. Uses the same bundled Node/Aura runtime as
// Setup; no PowerShell policy override, no elevation or standalone updater.
using System;
using System.Diagnostics;
using System.IO;
using System.Collections.Generic;
using Microsoft.Win32;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
static class StoreBootstrap {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]
 static extern int GetCurrentPackageFullName(ref int length,StringBuilder name);
 static bool HasPackageIdentity() {
  int n=0;if(GetCurrentPackageFullName(ref n,null)!=122||n<2||n>512)return false;
  return GetCurrentPackageFullName(ref n,new StringBuilder(n))==0;
 }
 // The old Inno installer can choose a non-default directory. Its
 // exact AppId registration is independent of the runtime's selected port.
 static bool LegacyRegistrationPresent() {
  const string key=@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{C0C1956C-2D17-46D7-B2C0-EE2327745BE3}_is1";
  foreach(var hive in new[]{RegistryHive.CurrentUser,RegistryHive.LocalMachine})
   foreach(var view in new[]{RegistryView.Registry32,RegistryView.Registry64})
    using(var baseKey=RegistryKey.OpenBaseKey(hive,view))
     using(var old=baseKey.OpenSubKey(key,false)){if(old!=null)return true;}
  return false;
 }
 static bool StripInherited(string name) {
  string n=name.ToUpperInvariant();
  foreach(string prefix in new[]{"JACO_","NOVA_","SEER_","AURA_","OLLAMA_","LMSTUDIO_","A2A_","AWS_","AZURE_","CLOUDFLARE_"})if(n.StartsWith(prefix,StringComparison.Ordinal))return true;
  foreach(string suffix in new[]{"_API_KEY","_TOKEN","_SECRET","_SECRET_KEY","_COMMERCE_KEY","_PASSWORD","_API_KEY_ID"})if(n.EndsWith(suffix,StringComparison.Ordinal))return true;
  return n=="NODE_OPTIONS"||n=="NODE_PATH"||n=="GATEWAY_TOKEN"||n=="SEER_TOKEN"||n=="PORT"||n=="CDP_PORT";
 }
 static int Run(string root,string mode,bool fresh) {
  string node=Path.Combine(root,"tools","node","node.exe");
  string entry=Path.Combine(root,"agents","lib","store-launch.mjs");
  if(!File.Exists(node)||!File.Exists(entry))return 34;
  var p=new ProcessStartInfo(node,"\""+entry+"\" "+mode+(fresh?" --fresh-profile-confirmed":""));
  p.UseShellExecute=false;p.CreateNoWindow=true;p.WorkingDirectory=root;
  var keys=new List<string>();foreach(string key in p.EnvironmentVariables.Keys)if(StripInherited(key))keys.Add(key);
  foreach(string key in keys)p.EnvironmentVariables.Remove(key);
  p.EnvironmentVariables["JACO_STORE_MANAGED"]="1";p.EnvironmentVariables["JACO_STORE_PACKAGE_ROOT"]=root;
  using(var child=Process.Start(p)){child.WaitForExit();return child.ExitCode;}
 }
 [STAThread] static int Main(string[] args) {
  if(!HasPackageIdentity())return 31;
  string mode="--open";
  if(args.Length==1&&(args[0]=="--startup"||args[0]=="--no-browser"))mode="--no-browser";
  else if(args.Length>0&&(args.Length!=1||(args[0]!="jaco://start"&&args[0]!="jaco://start/")))return 35;
  try {
   if(LegacyRegistrationPresent()){MessageBox.Show("The previous JACO Setup is still registered. Uninstall it before starting the separate Store profile. No data has been changed.","JACO CODE",MessageBoxButtons.OK,MessageBoxIcon.Warning);return 33;}
   string root=AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
   int result=Run(root,mode,false);
   if(result==32){
    if(MessageBox.Show("Previous JACO data was found. Start a separate Store profile and pair again? Existing files, keys and Gameboard are not imported or deleted.","JACO CODE",MessageBoxButtons.YesNo,MessageBoxIcon.Question)!=DialogResult.Yes)return 0;
    result=Run(root,mode,true);
   }
   if(result!=0)MessageBox.Show(result==33?"The older JACO installation or another runtime is still present. Close and uninstall the old installation before opening the Store version. No data has been changed.":"JACO could not start safely. See the Store profile startup log. Code: "+result,"JACO CODE",MessageBoxButtons.OK,MessageBoxIcon.Warning);
   return result;
  }catch(Exception){MessageBox.Show("JACO could not start the packaged runtime.","JACO CODE",MessageBoxButtons.OK,MessageBoxIcon.Warning);return 34;}
 }
}
