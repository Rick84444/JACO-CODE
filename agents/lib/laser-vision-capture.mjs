import fs from 'node:fs';
import { createInputBridgeDaemon } from './input-bridge-daemon.mjs';

export function laserVisionCapture({ script, scratch, maxWidth, createBridge = createInputBridgeDaemon, read = fs.readFileSync, unlink = fs.unlinkSync }) {
  let bridge = createBridge(script), warm = false;
  const capture = async () => {
    const result = await bridge.send({ op: 'screenshot', OutFile: scratch, MaxWidth: maxWidth, MaxHeight: Math.round(maxWidth * 9 / 16) }, warm ? 8000 : 30000);
    if (result?.ok !== true) {
      if (/^BRIDGE_/.test(String(result?.error || ''))) { bridge.close(); bridge = createBridge(script); warm = false; }
      return result;
    }
    warm = true;
    try { return { ...result, png: read(scratch) }; } finally { try { unlink(scratch); } catch {} }
  };
  capture.close = () => bridge.close();
  return capture;
}

