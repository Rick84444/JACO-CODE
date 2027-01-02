import {observe} from './observe.mjs';
const status=document.querySelector('#state');
try{
  const evidence=await observe(chrome);
  // A diagnostic only. This message never carries an approval or account identity.
  const reply=await chrome.runtime.sendNativeMessage('com.jacocode.portal_observer',
    {type:'portal_observation_v1',...evidence});
  const fresh=await observe(chrome);
  if(reply?.matched!==true || Object.keys(fresh).some(k=>fresh[k]!==evidence[k])) throw Error();
  status.textContent='Fönstret matchar. Ingen behörighet har ändrats.';
}catch{
  status.textContent='Fönstret kunde inte verifieras. Ingen behörighet har ändrats.';
}
