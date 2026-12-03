import type { CustomLayerInterface, MapLibreMap } from 'maplibre-gl';

/**
 * 360° night sky drawn behind the (transparent-sky) map: gradient with city glow, stars and clouds.
 * The panorama is generated once into a canvas, then shown as a CSS background that is aligned with
 * the map horizon, rotates with the bearing and drifts slowly (clouds moving).
 */

// Panorama covers azimuth 0..360° horizontally and elevation 0..SKY_TOP_DEG vertically.
const SKY_TOP_DEG = 30;
const IMG_W = 3072;
const IMG_H = Math.round((IMG_W * Math.tan((SKY_TOP_DEG * Math.PI) / 180)) / (2 * Math.PI)); // keeps angular scale square
const CLOUD_PERIOD = 9; // noise cells around the full circle (must be integer for seamless wrap)
const DRIFT_DEG_PER_S = 0.25; // cloud drift speed
const HAZE_ABOVE_PX = 40; // glow band starts this far above the ground edge
// The haze layer is inserted just below this layer, so buildings (and anything above) cover it.
export const HAZE_BELOW_LAYER = 'tao-buildings';

type RGB = [number, number, number];

// Gradient stops by elevation (0 = horizon, 1 = top of panorama).
const SKY_STOPS: [number, RGB][] = [
  [0.0, [58, 58, 92]], // city glow at the horizon
  [0.12, [33, 42, 80]],
  [0.45, [14, 20, 46]],
  [1.0, [5, 8, 22]],
];
const CLOUD_LOW: RGB = [96, 82, 100]; // cloud underside lit by the city, near the horizon
const CLOUD_HIGH: RGB = [38, 44, 72]; // higher clouds, cooler and darker

function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 982451653);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

const smooth = (t: number) => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const mod = (a: number, n: number) => ((a % n) + n) % n;
const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// Value noise, periodic in x with the given period (seamless around the panorama).
function noise(x: number, y: number, period: number, seed: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = smooth(x - x0), fy = smooth(y - y0);
  const ix0 = mod(x0, period), ix1 = mod(x0 + 1, period);
  const a = hash(ix0, y0, seed), b = hash(ix1, y0, seed);
  const c = hash(ix0, y0 + 1, seed), d = hash(ix1, y0 + 1, seed);
  return lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
}

function fbm(x: number, y: number): number {
  let sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (let o = 0; o < 5; o++) {
    sum += amp * noise(x * freq, y * freq, CLOUD_PERIOD * freq, 17 + o);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

function skyColor(t: number): RGB {
  for (let i = 1; i < SKY_STOPS.length; i++) {
    const [t1, c1] = SKY_STOPS[i];
    const [t0, c0] = SKY_STOPS[i - 1];
    if (t <= t1) {
      const k = (t - t0) / (t1 - t0);
      return [lerp(c0[0], c1[0], k), lerp(c0[1], c1[1], k), lerp(c0[2], c1[2], k)];
    }
  }
  return SKY_STOPS[SKY_STOPS.length - 1][1];
}

function renderPanorama(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = IMG_W;
  canvas.height = IMG_H;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(IMG_W, IMG_H);
  const px = img.data;

  for (let row = 0; row < IMG_H; row++) {
    const t = (IMG_H - 1 - row) / (IMG_H - 1); // 0 at horizon, 1 at top
    const base = skyColor(t);
    // Perspective: cloud features shrink toward the horizon.
    const ny = 1.1 / (t + 0.07);
    const cloudTint: RGB = [
      lerp(CLOUD_LOW[0], CLOUD_HIGH[0], Math.min(1, t * 2.5)),
      lerp(CLOUD_LOW[1], CLOUD_HIGH[1], Math.min(1, t * 2.5)),
      lerp(CLOUD_LOW[2], CLOUD_HIGH[2], Math.min(1, t * 2.5)),
    ];
    // Haze near the horizon thins the clouds out.
    const horizonFade = smoothstep(0.0, 0.08, t);

    for (let col = 0; col < IMG_W; col++) {
      const nx = (col / IMG_W) * CLOUD_PERIOD;
      const n = fbm(nx, ny);
      const density = smoothstep(0.5, 0.72, n) * horizonFade;

      let r = base[0], g = base[1], b = base[2];

      // Stars: rare bright pixels, fewer near the horizon, hidden behind clouds.
      const s = hash(col, row, 7);
      if (s > 0.9982) {
        const bright = (0.35 + 0.65 * hash(col, row, 11)) * smoothstep(0.08, 0.5, t) * (1 - density);
        r = lerp(r, 235, bright);
        g = lerp(g, 240, bright);
        b = lerp(b, 255, bright);
      }

      // Cloud shading: denser parts slightly brighter (lit from below by the city).
      const shade = 0.75 + 0.45 * (n - 0.5);
      const a = density * 0.92;
      r = lerp(r, cloudTint[0] * shade, a);
      g = lerp(g, cloudTint[1] * shade, a);
      b = lerp(b, cloudTint[2] * shade, a);

      const i = (row * IMG_W + col) * 4;
      px[i] = r;
      px[i + 1] = g;
      px[i + 2] = b;
      px[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

// Screen y where MapLibre stops drawing the ground and starts drawing the sky.
// MapLibre cuts the ground below the geometric horizon; this mirrors its internal formula
// (maplibre-gl 6.20: centerY - cameraToCenterDistance * min(tan(90° - pitch) * 0.85, tan(89.25° - pitch))).
// Re-check if maplibre-gl is upgraded.
const DEG = Math.PI / 180;
function horizonScreenY(map: MapLibreMap, h: number, f: number): number {
  const pitch = map.getPitch();
  return h / 2 - f * Math.min(Math.tan((90 - pitch) * DEG) * 0.85, Math.tan((89.25 - pitch) * DEG));
}

/**
 * Measures where the ground ends on screen. The map's sky is transparent and the ground opaque, so
 * on each drawn frame we read a few pixel columns of the map canvas and find the first fully opaque row.
 * Buildings are drawn at 97% opacity (see buildings.ts) and the horizon haze is translucent, so where
 * they rise above the ground edge they are not mistaken for it.
 * The reading can lag one frame behind the camera, so after every camera change one extra repaint
 * is requested: the final reading then matches the final view. MapLibre only draws frames while
 * something changes, so this costs nothing when the map is still.
 * y is in CSS pixels, null when unknown (no sky visible, or the canvas could not be read).
 */
const SAMPLE_COLUMNS = [0.15, 0.5, 0.85];
const GROUND_ALPHA = 253; // out of 255: opaque ground only
function trackGroundEdge(map: MapLibreMap): { y: number | null } {
  const state: { y: number | null } = { y: null };
  const canvas = map.getCanvas();
  const gl = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as WebGLRenderingContext | null;
  if (!gl) return state;

  let column = new Uint8Array(0);
  const repaintOnce = () => requestAnimationFrame(() => map.triggerRepaint());
  map.on('moveend', repaintOnce);
  map.on('resize', repaintOnce);
  map.once('idle', repaintOnce);

  map.on('render', () => {
    // Only read the visible frame (default framebuffer), never an offscreen one MapLibre left bound.
    if (gl.getParameter(gl.FRAMEBUFFER_BINDING) !== null) return;

    const hDev = gl.drawingBufferHeight;
    const wDev = gl.drawingBufferWidth;
    if (column.length !== hDev * 4) column = new Uint8Array(hDev * 4);

    const edges: number[] = [];
    for (const fx of SAMPLE_COLUMNS) {
      gl.readPixels(Math.floor(wDev * fx), 0, 1, hDev, gl.RGBA, gl.UNSIGNED_BYTE, column);
      // Rows come bottom-up: scan from the top of the screen down to the first opaque pixel.
      for (let yTop = 0; yTop < hDev; yTop++) {
        if (column[(hDev - 1 - yTop) * 4 + 3] >= GROUND_ALPHA) {
          edges.push(yTop);
          break;
        }
      }
    }
    if (edges.length === 0) {
      state.y = null;
      return;
    }
    edges.sort((a, b) => a - b);
    const median = edges[Math.floor(edges.length / 2)];
    // 0 means ground from the very top: no sky visible.
    state.y = median === 0 ? null : (median * canvas.clientHeight) / hDev;
  });
  return state;
}

/**
 * Glow band at the horizon, drawn by MapLibre itself as a custom layer placed under the buildings:
 * it softens the ground/sky join and distant streets, and buildings always cover it.
 * Gradient in CSS pixels relative to the ground edge: starts HAZE_ABOVE_PX above it, HAZE_HEIGHT_PX tall.
 */
const HAZE_HEIGHT_PX = 160;
const HAZE_STOPS: [number, number, number, number, number][] = [
  // [position 0..1, r, g, b, alpha]
  [0.0, 58, 58, 92, 0],
  [0.18, 58, 58, 92, 0.7],
  [0.25, 58, 58, 92, 0.9],
  [0.45, 52, 52, 84, 0.85],
  [0.7, 40, 40, 66, 0.4],
  [1.0, 27, 29, 34, 0],
];

const HAZE_VS = `
attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }`;

const HAZE_FS = `
precision mediump float;
uniform float u_top;    // device px from the bottom of the canvas where the band starts
uniform float u_height; // band height in device px
uniform vec4 u_c[${HAZE_STOPS.length}];
uniform float u_p[${HAZE_STOPS.length}];
void main() {
  float t = (u_top - gl_FragCoord.y) / u_height;
  if (t <= 0.0 || t >= 1.0) discard;
  vec4 c = u_c[0];
  for (int i = 1; i < ${HAZE_STOPS.length}; i++) {
    if (t >= u_p[i - 1] && t <= u_p[i]) {
      c = mix(u_c[i - 1], u_c[i], (t - u_p[i - 1]) / (u_p[i] - u_p[i - 1]));
    }
  }
  gl_FragColor = vec4(c.rgb * c.a, c.a); // premultiplied alpha, as MapLibre blends
}`;

function createHazeLayer(map: MapLibreMap, getHorizonCss: () => number | null): CustomLayerInterface {
  let program: WebGLProgram | null = null;
  let buffer: WebGLBuffer | null = null;
  let loc: { pos: number; top: WebGLUniformLocation | null; height: WebGLUniformLocation | null; c: WebGLUniformLocation | null; p: WebGLUniformLocation | null };

  return {
    id: 'horizon-haze',
    type: 'custom',
    renderingMode: '2d',
    onAdd(_map, gl) {
      const compile = (type: number, src: string) => {
        const sh = gl.createShader(type)!;
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) console.error('Haze shader:', gl.getShaderInfoLog(sh));
        return sh;
      };
      program = gl.createProgram()!;
      gl.attachShader(program, compile(gl.VERTEX_SHADER, HAZE_VS));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, HAZE_FS));
      gl.linkProgram(program);
      loc = {
        pos: gl.getAttribLocation(program, 'a_pos'),
        top: gl.getUniformLocation(program, 'u_top'),
        height: gl.getUniformLocation(program, 'u_height'),
        c: gl.getUniformLocation(program, 'u_c'),
        p: gl.getUniformLocation(program, 'u_p'),
      };
      buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    },
    render(gl) {
      const horizon = getHorizonCss();
      if (!program || horizon === null || horizon <= 0) return;
      const scale = gl.drawingBufferHeight / map.getCanvas().clientHeight; // device px per CSS px
      gl.useProgram(program);
      gl.uniform1f(loc.top, gl.drawingBufferHeight - (horizon - HAZE_ABOVE_PX) * scale);
      gl.uniform1f(loc.height, HAZE_HEIGHT_PX * scale);
      gl.uniform4fv(loc.c, HAZE_STOPS.flatMap(([, r, g, b, a]) => [r / 255, g / 255, b / 255, a]));
      gl.uniform1fv(loc.p, HAZE_STOPS.map(([p]) => p));
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(loc.pos);
      gl.vertexAttribPointer(loc.pos, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disableVertexAttribArray(loc.pos);
    },
  };
}

export function attachSkyBackdrop(map: MapLibreMap, el: HTMLElement): void {
  el.style.backgroundImage = `url(${renderPanorama().toDataURL('image/jpeg', 0.92)})`;
  el.style.backgroundRepeat = 'repeat-x';

  let drift = 0;
  let last = performance.now();
  const edge = trackGroundEdge(map);
  let horizonY: number | null = null;

  // Haze layer: under the buildings (and transit layers above them), above the base map.
  const addHaze = () => {
    if (map.getLayer('horizon-haze')) return;
    map.addLayer(createHazeLayer(map, () => horizonY), map.getLayer(HAZE_BELOW_LAYER) ? HAZE_BELOW_LAYER : undefined);
  };
  if (map.isStyleLoaded()) addHaze();
  else map.once('load', addHaze);

  const update = (now: number) => {
    drift = (drift + ((now - last) / 1000) * DRIFT_DEG_PER_S) % 360;
    last = now;

    const h = el.clientHeight;
    const fov = (map.getVerticalFieldOfView() * Math.PI) / 180;
    const f = h / 2 / Math.tan(fov / 2); // focal length in pixels
    // Measured ground edge when available, formula as a fallback.
    const y = edge.y ?? horizonScreenY(map, h, f);
    horizonY = y;

    // One panorama width = 360°, height = SKY_TOP_DEG of elevation, both at the map's angular scale.
    const w = 2 * Math.PI * f;
    const skyH = w * (IMG_H / IMG_W);
    const azimuth = map.getBearing() + drift;
    const x = -((azimuth / 360) * w);

    el.style.backgroundSize = `${w}px ${skyH}px`;
    el.style.backgroundPosition = `${x}px ${y - skyH + 2}px`;
    requestAnimationFrame(update);
  };
  requestAnimationFrame(update);
}
