// A Windows PID alone is not an ownership proof. Use one native process
// handle for birth/path verification, termination and wait; never reopen by PID.
// Called only for startup receipts belonging to an explicitly selected JACO root.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const runFile=promisify(execFile);
const SCRIPT=String.raw`
param([int]$TargetPid,[string]$ExpectedBirth,[string]$ExpectedImage)
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Globalization;
public static class JacoOwnedUpdateStop {
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint a,bool i,int p);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessTimes(IntPtr h,out long c,out long e,out long k,out long u);
 [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h,int flags,StringBuilder name,ref int length);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr h,uint code);
 [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr h,uint ms);
 public static string Stop(int pid,string birth,string image) {
  IntPtr h=OpenProcess(0x00101001,false,pid);
  if(h==IntPtr.Zero) return Marshal.GetLastWin32Error()==87?"ALREADY_EXITED":"OWNER_UNVERIFIED";
  try {
   if(WaitForSingleObject(h,0)==0)return "ALREADY_EXITED";
   long c,e,k,u;if(!GetProcessTimes(h,out c,out e,out k,out u))return "OWNER_UNVERIFIED";
   DateTime expected;
   if(!DateTime.TryParseExact(birth,"o",CultureInfo.InvariantCulture,DateTimeStyles.RoundtripKind,out expected))return "OWNER_UNVERIFIED";
   // Win32_Process CreationDate (startup receipts) uses microsecond precision.
   if(DateTime.FromFileTimeUtc(c).Ticks/10!=expected.ToUniversalTime().Ticks/10)return "OWNER_CHANGED";
   var name=new StringBuilder(32768);int length=name.Capacity;
   if(!QueryFullProcessImageName(h,0,name,ref length))return "OWNER_UNVERIFIED";
   if(!String.Equals(System.IO.Path.GetFullPath(name.ToString()),System.IO.Path.GetFullPath(image),StringComparison.OrdinalIgnoreCase))return "OWNER_CHANGED";
   if(WaitForSingleObject(h,0)==0)return "ALREADY_EXITED";
   if(!TerminateProcess(h,0))return WaitForSingleObject(h,0)==0?"ALREADY_EXITED":"STOP_FAILED";
   return WaitForSingleObject(h,15000)==0?"STOPPED":"STOP_UNVERIFIED";
  } finally { CloseHandle(h); }
 }
}
'@
[JacoOwnedUpdateStop]::Stop($TargetPid,$ExpectedBirth,$ExpectedImage)
`;
const err=code=>Object.assign(Error(code),{code});
export async function stopOwnedWindowsProcess(record,expectedImage,{platform=process.platform,run=runFile}={}) {
  if(platform!=='win32')throw err('UPDATE_WINDOWS_ONLY');
  if(!Number.isSafeInteger(record?.pid)||record.pid<5||record.pid===process.pid||
    typeof record.birth!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(record.birth)||
    typeof expectedImage!=='string'||!expectedImage||expectedImage.includes('\0'))throw err('UPDATE_PROCESS_OWNER_UNVERIFIED');
  // Encode the constant script and treat PID/birth/path as data via environment,
  // not interpolated executable text. The child never runs on a non-Windows host.
  const parameters="$TargetPid=[int]$env:JACO_UPDATE_TARGET_PID; $ExpectedBirth=$env:JACO_UPDATE_TARGET_BIRTH; $ExpectedImage=$env:JACO_UPDATE_TARGET_IMAGE;\n";
  const script=SCRIPT.replace('param([int]$TargetPid,[string]$ExpectedBirth,[string]$ExpectedImage)',parameters);
  const result=await run('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
    windowsHide:true,timeout:35000,maxBuffer:16384,env:{...process.env,JACO_UPDATE_TARGET_PID:String(record.pid),JACO_UPDATE_TARGET_BIRTH:record.birth,JACO_UPDATE_TARGET_IMAGE:expectedImage}});
  const state=String(result.stdout||'').trim();
  if(!['STOPPED','ALREADY_EXITED'].includes(state))throw err('UPDATE_PROCESS_'+(['OWNER_CHANGED','OWNER_UNVERIFIED','STOP_FAILED','STOP_UNVERIFIED'].includes(state)?state:'OWNER_UNVERIFIED'));
  return state;
}
