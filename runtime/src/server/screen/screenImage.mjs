// The part of a JACO Witness frame that shows one fully visible window, small enough for JACO Link.
import { decodePng } from '../../../../agents/lib/witness-perception.mjs';
import { fitImage, MAX_IMAGE_BYTES } from '../connected/liveImage.mjs';
import { crop as cropWindowGeometry } from './screenCropGeometry.mjs';

export { MAX_IMAGE_BYTES };
const WIDTHS = [Infinity, 1024, 860, 720, 600, 480, 360];

/** @returns {{png:Buffer,width:number,height:number,scale:number}|null} null when the full window is not in the frame. */
export function windowImage(frame, rect, maxBytes = MAX_IMAGE_BYTES) {
  if (!frame?.png) return null;
  const box = cropWindowGeometry(frame, rect);
  if (!box) return null;
  const decoded = decodePng(frame.png);
  if (decoded.width !== frame.width || decoded.height !== frame.height) return null;
  const picture = fitImage(decoded, box, WIDTHS, maxBytes);
  return picture && { ...picture, scale: Number((picture.width / rect.width).toFixed(4)) };
}
