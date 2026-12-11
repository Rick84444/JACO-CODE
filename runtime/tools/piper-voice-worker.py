# Aura's voice: one long-lived Piper TTS process that keeps the Alma model loaded.
# Starting `python -m piper` per sentence costs about nine seconds of model loading; this worker pays it once.
# Protocol: one JSON object per line on stdin {"id": str, "text": str, "out": absolute .wav path};
# one JSON object per line on stdout {"id": str, "ok": bool, "error"?: str}. Nothing else is printed.
import json
import sys
import wave

import os
import re
from pathlib import Path

# The per-user Windows install keeps its packages separate from system Python.
local_lib = Path.home() / ".jaco" / "voice" / "piper" / "venv" / "Lib" / "site-packages"
if os.name == "nt" and (local_lib / "piper_tts").is_dir():
    sys.path.insert(0, str(local_lib))
if hasattr(sys.stdin, "reconfigure"):
    sys.stdin.reconfigure(encoding="utf-8")
try:
    from piper_tts import PiperVoice, SynthesisConfig
except ImportError:
    from piper import PiperVoice, SynthesisConfig


def perform(voice, text, wav_file):
    import numpy as np
    if os.getenv("JACO_PIPER_STYLE", "warm") == "neutral" or not hasattr(voice, "synthesize"):
        voice.synthesize_wav(text, wav_file)
        return
    rate = voice.config.sample_rate
    wav_file.setparams((1, 2, rate, 0, "NONE", "not compressed"))
    # Split on sentence boundaries only. More than 32 fragments use stock Piper.
    parts = re.split(r"(?<=[.!?])\s+", text.strip(), maxsplit=31)
    for index, phrase in enumerate(parts):
        laugh = re.fullmatch(r"(?i)(?:ha[ ,!-]*){2,5}[.!]?", phrase)
        brisk = phrase.endswith(("!", "?"))
        cfg = SynthesisConfig(length_scale=.94 if brisk else 1.01, noise_scale=.62, noise_w_scale=.71)
        chunks = voice.synthesize("Ah!" if laugh else phrase, syn_config=cfg)
        for chunk in chunks:
            x = np.asarray(chunk.audio_float_array, dtype=np.float32).reshape(-1)
            if not len(x):
                continue
            if laugh:
                on = np.flatnonzero(abs(x) > .023)
                if len(on):
                    x = x[max(0,on[0]-int(.05*rate)):on[-1]+int(.04*rate)]
            for speed, gain in ([(1.34,.62),(1.24,.47),(1.13,.23)] if laugh else [(1.,.91)]):
                # Small changes in tempo and intonation. No remote service or additional model.
                t = np.linspace(0,1,len(x),endpoint=False)
                slope = .05*t**3 if phrase.endswith("?") else -.018*t
                pos = np.cumsum(speed*(1.015 + .022*np.sin(2*np.pi*t) + slope))-1
                y = np.interp(pos[pos<len(x)],np.arange(len(x)),x)
                if laugh:
                    duration = {1.34:.19,1.24:.16,1.13:.25}[speed]
                    t = np.arange(round(rate*duration))/rate
                    u = t/duration
                    pos = np.cumsum(speed*(1.16-.37*u+.065*np.sin(6*u)))
                    y = np.interp(pos,np.arange(len(x)),x,right=0)
                    rng = np.random.default_rng(len(t))
                    air = rng.standard_normal(len(t))
                    air = np.convolve(air, np.hanning(12)/5.5, mode="same")
                    air -= np.convolve(air,np.ones(38)/38,mode="same")
                    y = y*np.sin(np.pi*u)**1.25 + .16*air*np.sin(np.pi*u**.56)**1.8
                if not laugh:
                    on = np.flatnonzero(abs(y) > .012)
                    if len(on):
                        y = y[max(0,on[0]-int(.05*rate)):on[-1]+int(.08*rate)]
                k = min(len(y)//2,int(.005*rate))
                if k:
                    y[:k] *= np.linspace(0,1,k)
                    y[-k:] *= np.linspace(1,0,k)
                wav_file.writeframesraw((np.clip(y*gain,-1,1)*32760).astype("<i2").tobytes())
                if laugh:
                    wav_file.writeframesraw(bytes(2*int(.008*rate)))
        if index+1<len(parts):
            wav_file.writeframesraw(bytes(2*int(rate*(.17 if brisk else .22))))



def main() -> None:
    model = sys.argv[1]
    voice = PiperVoice.load(model)
    print(json.dumps({"id": "ready", "ok": True}), flush=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        request_id = None
        try:
            request = json.loads(line)
            request_id = str(request.get("id"))
            text = str(request.get("text") or "")[:6000]
            out = str(request["out"])
            if not text.strip() or not out.lower().endswith(".wav"):
                raise ValueError("PIPER_REQUEST_INVALID")
            with wave.open(out, "wb") as wav_file:
                perform(voice, text, wav_file)
            print(json.dumps({"id": request_id, "ok": True}), flush=True)
        except Exception as error:  # report and keep serving; one bad request must not mute Aura
            print(json.dumps({"id": request_id, "ok": False, "error": type(error).__name__}), flush=True)


if __name__ == "__main__":
    main()
