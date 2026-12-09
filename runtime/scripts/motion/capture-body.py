#!/usr/bin/env python3
"""Offline upper-body capture; source video and model must be explicitly provided."""
import argparse
import json
import math
from pathlib import Path
from statistics import median

CHANNELS = [side + part + axis for side in ('left','right') for part in ('Wrist','Elbow') for axis in 'XYZ']
INDICES = (11, 12, 13, 14, 15, 16, 23, 24)
def sub(a,b): return tuple(x-y for x,y in zip(a,b))
def add(a,b): return tuple(x+y for x,y in zip(a,b))
def scale(a,s): return tuple(x*s for x in a)
def dot(a,b): return sum(x*y for x,y in zip(a,b))
def norm(a): return math.sqrt(dot(a,a))
def unit(a):
    d=norm(a)
    if d<1e-5 or not math.isfinite(d): raise ValueError('degenerate body basis')
    return scale(a,1/d)
def cross(a,b): return (a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0])
def normalize_frames(frames):
    reaches=[median(norm(sub(p[e],p[s]))+norm(sub(p[w],p[e])) for _,p in frames) for s,e,w in ((11,13,15),(12,14,16))]
    if any(not .2<=r<=1.2 for r in reaches): raise ValueError('arm reach outside supported estimate')
    result=[]
    for t,p in frames:
        x=unit(sub(p[11],p[12]))
        v=sub(add(p[11],p[12]),add(p[23],p[24]))
        y=unit(sub(v,scale(x,dot(v,x))))
        z=unit(cross(x,y))
        row=[round(t,6)]
        for reach,(s,e,w) in zip(reaches,((11,13,15),(12,14,16))):
            wrist=tuple(dot(sub(p[w],p[s]),a)/reach for a in (x,y,z))
            elbow=tuple(dot(sub(p[e],p[s]),a)/reach for a in (x,y,z))
            if norm(wrist)>1.12 or not .20<=norm(elbow)<=.76 or norm(sub(wrist,elbow))>.76:
                raise ValueError(f'unreliable estimated arm geometry at {t:.3f}s')
            row.extend(round(a,5) for a in wrist+elbow)
        result.append(row)
    return result
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('video',type=Path)
    parser.add_argument('--model',type=Path,required=True)
    parser.add_argument('--mode',choices=['idle','listening','speaking'],required=True)
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--authorized-video',action='store_true',required=True)
    a=parser.parse_args()
    if a.output.exists() or not a.video.is_file() or not a.model.is_file(): parser.error('Inputs must exist and output must be new')
    import cv2
    import mediapipe as mp
    from mediapipe.tasks.python import vision, BaseOptions
    cap=cv2.VideoCapture(str(a.video))
    try:
        if not cap.isOpened(): raise ValueError('video cannot be decoded')
        fps=cap.get(cv2.CAP_PROP_FPS)
        if not math.isfinite(fps) or not 15<=fps<=60: raise ValueError('use constant-frame-rate video at 15–60 fps')
        options=vision.PoseLandmarkerOptions(base_options=BaseOptions(model_asset_path=str(a.model)),running_mode=vision.RunningMode.VIDEO,num_poses=1)
        frames=[]
        with vision.PoseLandmarker.create_from_options(options) as detector:
            i=0
            while True:
                ok,img=cap.read()
                if not ok: break
                t=i/fps
                if t>30 or i>=1801: raise ValueError('trim recording to 3–30 seconds')
                result=detector.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB,data=cv2.cvtColor(img,cv2.COLOR_BGR2RGB)),round(t*1000))
                if len(result.pose_world_landmarks)!=1 or len(result.pose_landmarks)!=1: raise ValueError(f'pose lost at {t:.3f}s')
                pts=result.pose_world_landmarks[0]
                if any((result.pose_landmarks[0][k].visibility or 0)<.70 for k in INDICES): raise ValueError(f'occluded landmark at {t:.3f}s')
                p={k:(pts[k].x,pts[k].y,pts[k].z) for k in INDICES}
                if not all(math.isfinite(v) for x in p.values() for v in x): raise ValueError('nonfinite landmark')
                frames.append((t,p));i+=1
        if not frames or frames[-1][0]<3: raise ValueError('at least 3 seconds required')
        data={'schema':'jaco.body-capture.v1','source':'authorized-video','channels':CHANNELS,'clips':[{'id':a.mode+'-body-01','mode':a.mode,'frames':normalize_frames(frames)}]}
        with a.output.open('x',encoding='utf-8') as out: json.dump(data,out,separators=(',',':'),allow_nan=False)
        print(f'{len(frames)} upper-body frames extracted; inspect on the target rig before use')
    finally: cap.release()
if __name__=='__main__': main()
