#!/usr/bin/env python3
"""Offline capture from an authorized constant-frame-rate video. No webcam, upload or downloads."""
import argparse
import json
import math
from pathlib import Path

CHANNELS = ['eyeBlinkLeft','eyeBlinkRight','eyeSquintLeft','eyeSquintRight','eyeWideLeft','eyeWideRight','browInnerUp','browOuterUpLeft','browOuterUpRight','browDownLeft','browDownRight','mouthSmileLeft','mouthSmileRight','cheekSquintLeft','cheekSquintRight']

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('video', type=Path)
    parser.add_argument('--model', type=Path, required=True, help='Local Face Landmarker task model')
    parser.add_argument('--mode', choices=['idle','listening','speaking'], required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--authorized-video', action='store_true', required=True, help='Confirm consent and applicable usage rights')
    args = parser.parse_args()
    if args.output.exists() or not args.video.is_file() or not args.model.is_file():
        parser.error('Inputs must exist and output must be new')
    import cv2
    import mediapipe as mp
    from mediapipe.tasks.python import vision, BaseOptions
    cap = cv2.VideoCapture(str(args.video))
    try:
        if not cap.isOpened():
            raise ValueError('video cannot be decoded')
        fps = cap.get(cv2.CAP_PROP_FPS)
        if not math.isfinite(fps) or not 15 <= fps <= 60:
            raise ValueError('Use a constant-frame-rate clip at 15–60 fps')
        options = vision.FaceLandmarkerOptions(base_options=BaseOptions(model_asset_path=str(args.model)),
            running_mode=vision.RunningMode.VIDEO, num_faces=1, output_face_blendshapes=True)
        frames = []
        with vision.FaceLandmarker.create_from_options(options) as detector:
            i = 0
            while True:
                ok, image = cap.read()
                if not ok:
                    break
                t = i / fps
                if t > 30 or i >= 1801:
                    raise ValueError('Trim recording to 3–30 seconds before capture')
                rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
                result = detector.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB,data=rgb),round(t*1000))
                if not result.face_blendshapes or len(result.face_blendshapes) != 1:
                    raise ValueError(f'Face tracking lost at {t:.3f}s: use a clean single-person clip')
                scores = {c.category_name:float(c.score) for c in result.face_blendshapes[0]}
                if any(k not in scores or not math.isfinite(scores[k]) for k in CHANNELS):
                    raise ValueError('Unsupported blendshape model or invalid scores')
                frames.append([round(t,6)]+[round(max(0,min(1,scores[k])),5) for k in CHANNELS])
                i += 1
        if not frames or frames[-1][0]<3:
            raise ValueError('At least 3 seconds of tracked motion required')
        data={'schema':'jaco.recorded-motion.v1','source':'authorized-video','channels':CHANNELS,'clips':[{'id':args.mode+'-01','mode':args.mode,'frames':frames}]}
        with args.output.open('x',encoding='utf-8') as out:
            json.dump(data,out,separators=(',',':'),allow_nan=False)
        print(f'{len(frames)} measured frames; inspect on the target rig before use')
    finally:
        cap.release()

if __name__ == '__main__':
    main()
