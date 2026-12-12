// Захват экрана для подсветки «Как на экране»: уменьшенные кадры для подбора цветов клавиш

export function rgbToHsv(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
    if (h < 0) h += 1;
  }
  return [Math.round(h * 255) % 256, mx ? Math.round(d / mx * 255) : 0, Math.round(mx)];
}

export class ScreenSync {
  constructor() {
    this.stream = null;
    this.video = null;
    this.canvas = null;
    this.ctx = null;
  }

  async start({ fps = 15, onEnd } = {}) {
    this.stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: fps }, audio: false });
    const track = this.stream.getVideoTracks()[0];
    if (track) track.addEventListener('ended', () => onEnd && onEnd());
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.srcObject = this.stream;
    await v.play();
    this.video = v;
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  // Текущий кадр в размере w×h (ImageData) или null, если кадра ещё нет
  grab(w, h) {
    const v = this.video;
    if (!v || v.readyState < 2 || !v.videoWidth) return null;
    if (this.canvas.width !== w || this.canvas.height !== h) Object.assign(this.canvas, { width: w, height: h });
    this.ctx.drawImage(v, 0, 0, w, h);
    return this.ctx.getImageData(0, 0, w, h);
  }

  stop() {
    if (this.stream) this.stream.getTracks().forEach((tr) => tr.stop());
    if (this.video) { this.video.pause(); this.video.srcObject = null; }
    this.stream = null;
    this.video = null;
  }
}

// Средний цвет прямоугольника; яркие насыщенные пиксели весят больше, чтобы цвет не «серел»
export function areaColor(img, x0, y0, x1, y1) {
  const { width: W, data } = img;
  let r = 0, g = 0, b = 0, wsum = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * W + x) * 4;
      const pr = data[i], pg = data[i + 1], pb = data[i + 2];
      const mx = Math.max(pr, pg, pb), mn = Math.min(pr, pg, pb);
      const w = 1 + 4 * (mx ? (mx - mn) / mx : 0) * (mx / 255);
      r += pr * w; g += pg * w; b += pb * w; wsum += w;
    }
  }
  return wsum ? [r / wsum, g / wsum, b / wsum] : [0, 0, 0];
}
