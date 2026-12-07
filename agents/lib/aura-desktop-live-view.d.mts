export type AuraDesktopLiveFrame =
  | {ok:true; source:'continuous'|'mission-screenshot'; png:Buffer; at:string; sha256:string; missionId:string|null; sessionId:number; seq?:number; changed?:boolean}
  | {ok:false; reason:string};
export function readAuraDesktopLiveFrame(input:{
  mission: {id:string; status:string; executor?:string; metadata?:{executor?:string}; receipts?:unknown[]} | null;
  file:string;
  streamDir?: string | null;
  env?: NodeJS.ProcessEnv;
  now?: number;
  read?: (path:string)=>Buffer;
  stat?: (path:string)=>{size:number;mtimeMs:number;isFile():boolean};
}): AuraDesktopLiveFrame;
