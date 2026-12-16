// Call Aura from the phone. The computer streams her voice over WebRTC; the offer and answer travel
// through the existing JACO Link connection. Your speech is turned into
// text by the browser's speech recognition and sent over a data channel to the computer. Chrome on Android does
// the recognition in Google's speech service (on-device recognition is not available there), so the audio of
// you goes to that service, never to JACO. The call keeps the screen on, because Android stops web microphones
// when the screen turns off.
const STUN=[{urls:'stun:stun.cloudflare.com:3478'}];
const ICE_WAIT=4000;
const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
export function callSupported(){return Boolean(window.RTCPeerConnection&&Recognition);}
// Sample only the received Aura audio, not the local microphone. Silence stays dim.
export function auraVoiceLevel(samples, previous=0) {
  let sum=0;
  for(const sample of samples) sum+=sample*sample;
  const rms=Math.sqrt(sum/(samples.length||1));
  const target=Math.min(1,Math.max(0,(rms-.012)*7));
  return previous+(target-previous)*(target > previous ? .48 : .17);
}
export function createCall({send,audio,orb,log,status,onEnd}){
  let meterContext=null,meterSource=null,meterFrame=0;
  const setLevel=level=>orb.style.setProperty('--aura-voice-level',level.toFixed(3));
  function prepareMeter(){
    try{
      const Context=window.AudioContext||window.webkitAudioContext;
      if(Context)meterContext=new Context();
      void meterContext?.resume().catch(()=>{});
    }catch{meterContext=null;}
  }
  audio.addEventListener('play',()=>{void meterContext?.resume().catch(()=>{});});
  function meter(media){
    const ctx=meterContext;
    if(!ctx||meterSource)return;
    try{
      const analyser=ctx.createAnalyser();
      analyser.fftSize=256;
      const samples=new Float32Array(analyser.fftSize);
      meterSource=ctx.createMediaStreamSource(media);
      // The audio element already plays the stream; do not connect to speakers a second time.
      meterSource.connect(analyser);
      let level=0;
      const tick=()=>{
        if(meterContext!==ctx)return;
        analyser.getFloatTimeDomainData(samples);
        level=auraVoiceLevel(samples,level);
        setLevel(level);
        meterFrame=requestAnimationFrame(tick);
      };
      meterFrame=requestAnimationFrame(tick);
    }catch{}
  }
  function stopMeter(){
    cancelAnimationFrame(meterFrame);
    try{meterSource?.disconnect();}catch{}
    meterSource=null;meterFrame=0;
    const ctx=meterContext;meterContext=null;
    void ctx?.close().catch(()=>{});
    setLevel(0);
  }
  let pc=null,channel=null,recognizer=null,callId=null,listening=false,resumeTimer=null,ended=false,screenLock=null;
  const line=(who,text)=>log(who,text);
  function listen(){
    if(!Recognition||!pc||recognizer||ended)return;
    const r=recognizer=new Recognition();r.lang=(navigator.language||'en-US');r.continuous=false;r.interimResults=false;
    r.onresult=e=>{
      const text=Array.from(e.results).map(x=>x[0]?.transcript||'').join(' ').trim();
      if(text&&channel?.readyState==='open'){line('you',text);channel.send(JSON.stringify({type:'say',text}));status('Aura is thinking…');}
    };
    r.onend=()=>{recognizer=null;if(listening&&!ended)resumeTimer=setTimeout(listen,400);};
    r.onerror=e=>{
      recognizer=null;
      const reason=e?.error;
      if(reason==='not-allowed'||reason==='service-not-allowed'){listening=false;status('Microphone blocked. Allow the microphone for jacocode.com in Chrome site settings.');}
      else if(reason==='network')status('The phone speech service is unreachable. Check your connection.');
      else if(reason==='audio-capture')status('No microphone found.');
      // no-speech and aborted are normal: the loop in onend listens again.
    };
    try{r.start();status('Listening…');}catch{recognizer=null;}
  }
  function mic(on){
    listening=on;clearTimeout(resumeTimer);
    if(on)listen();else{try{recognizer?.stop();}catch{}recognizer=null;status('Microphone off');}
  }
  async function gathered(peer){
    if(peer.iceGatheringState==='complete')return;
    await new Promise(resolve=>{
      const timer=setTimeout(resolve,ICE_WAIT);
      peer.addEventListener('icegatheringstatechange',()=>{if(peer.iceGatheringState==='complete'){clearTimeout(timer);resolve();}});
    });
  }
  async function holdScreen(){
    try{screenLock=await navigator.wakeLock?.request('screen');}catch{screenLock=null;}
  }
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&pc&&(!screenLock||screenLock.released))void holdScreen();});
  async function start(){
    if(pc)return;
    ended=false;prepareMeter();void holdScreen();
    const peer=pc=new RTCPeerConnection({iceServers:STUN});
    // Keep the video offer for older hosts, but never render or attach their video track.
    peer.addTransceiver('video',{direction:'recvonly'});
    peer.addTransceiver('audio',{direction:'recvonly'});
    const media=new MediaStream();
    channel=peer.createDataChannel('chat');
    channel.addEventListener('message',e=>{
      let m;try{m=JSON.parse(e.data);}catch{return;}
      if(pc!==peer)return;
      if(m?.type!=='reply'||typeof m.text!=='string')return;
      line('aura',m.text);
      // Wait roughly as long as Aura speaks before the microphone opens again, so she does not hear herself.
      clearTimeout(resumeTimer);
      if(listening)resumeTimer=setTimeout(listen,Math.min(25000,1500+m.text.length*75));
      status('Aura is speaking…');
    });
    peer.addEventListener('track',({track})=>{
      if(pc!==peer||track.kind!=='audio')return;
      media.addTrack(track);
      if(audio.srcObject!==media)audio.srcObject=media;
      meter(media);
      void audio.play().catch(()=>{if(pc===peer){audio.hidden=false;audio.controls=true;}});
    });
    peer.addEventListener('connectionstatechange',()=>{
      if(pc!==peer)return;
      if(peer.connectionState==='connected'){status('Connected');mic(true);}
      if(['failed','closed'].includes(peer.connectionState)&&!ended)void hangUp('Call lost');
    });
    try{
      status('Calling Aura on your computer…');
      await peer.setLocalDescription(await peer.createOffer());
      await gathered(peer);if(pc!==peer)return;
      const answer=await send('POST','/api/aura/call/offer',{sdp:peer.localDescription.sdp});
      if(pc!==peer)return;
      if(!answer?.sdp||!answer.callId)throw Error('NO_ANSWER');
      callId=answer.callId;
      await peer.setRemoteDescription({type:'answer',sdp:answer.sdp});
    }catch(e){
      if(pc!==peer)return;
      const code=String(e?.message||'');
      await hangUp(code.includes('CALL_BUSY')?'A call is already running':code.includes('CALL_NOT_ANSWERED')?'Aura did not answer. Open Aura on the computer.':'Could not start the call: '+code.slice(0,80));
    }
  }
  async function hangUp(message='Call ended'){
    if(ended&&!pc)return;
    ended=true;mic(false);
    const id=callId;callId=null;
    try{channel?.close();}catch{}try{pc?.close();}catch{}
    pc=null;channel=null;stopMeter();
    audio.srcObject=null;audio.controls=false;audio.hidden=true;
    const lock=screenLock;screenLock=null;
    if(id)void send('POST','/api/aura/call/end',{callId:id}).catch(()=>{});
    void lock?.release().catch(()=>{});

    status(message);onEnd();
  }
  return {start,hangUp,mic,get active(){return Boolean(pc);},get listening(){return listening;}};
}
