// Canvas 2D fallback renderer: shades the grid on the CPU, then lets the browser
// upscale it with smoothing.
import { shadeMap } from './shade.js';

export function create2DRenderer(canvas, w, h) {
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return null;
  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  const offCtx = off.getContext('2d');
  const img = offCtx.createImageData(w, h);
  return {
    kind: 'canvas2d',
    lost: false,
    render(sim, view) {
      shadeMap(sim, view, img.data, w, h);
      offCtx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(off, 0, 0, canvas.width, canvas.height);
    },
  };
}
