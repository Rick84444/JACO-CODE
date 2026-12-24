// The part of a JACO Witness frame that shows one window, small enough for JACO Link.
import { decodePng, screenToImage } from '../../../../agents/lib/witness-perception.mjs';
import { fitImage, MAX_IMAGE_BYTES } from '../connected/liveImage.mjs';

export { MAX_IMAGE_BYTES };
const WIDTHS = [Infinity, 1024, 860, 720, 600, 480, 360];

/** @returns {{png:Buffer,width:number,height:number,scale:number}|null} null when the window is not in the frame. */
export function windowImage(frame, rect, maxBytes = MAX_IMAGE_BYTES) {
  if (!frame?.png || !frame.capture || ![rect?.x, rect?.y, rect?.width, rect?.height].every(Number.isFinite)) return null;
  const at = screenToImage(rect, frame);
  const x = Math.max(0, at.x), y = Math.max(0, at.y);
  const box = { x, y, width: Math.min(frame.width, at.x + at.width) - x, height: Math.min(frame.height, at.y + at.height) - y };
  if (!(box.width >= 16 && box.height >= 16)) return null;
  const picture = fitImage(decodePng(frame.png), box, WIDTHS, maxBytes);
  return picture && { ...picture, scale: Number((picture.width / rect.width).toFixed(4)) };
}
