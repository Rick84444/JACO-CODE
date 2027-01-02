// A routing hint only. The trusted host must independently verify the browser
// process, owning HWND and extension identity before consuming any observation.
export function parentWindow(argv){
  const args=argv.filter(x=>typeof x==='string'&&x.startsWith('--parent-window='));
  if(args.length!==1||!/^--parent-window=[1-9][0-9]*$/.test(args[0]))return null;
  const n=Number(args[0].split('=')[1]);
  return Number.isSafeInteger(n)?n:null;
}
