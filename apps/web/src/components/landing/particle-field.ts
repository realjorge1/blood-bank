import { type ParticleCloud, type Rect, STRIDE } from './particle-forms';

/**
 * The hero's particle field: raw WebGL 2, no library.
 *
 * Every particle's position is a pure function of where it rests, its seed
 * and the clock, evaluated in the vertex shader — so nothing is simulated on
 * the CPU per particle, and eighty thousand points cost one draw call.
 *
 *   intro   — the artwork condenses out of a wide, turning cloud along a
 *             curl-noise current, left side first; the heading condenses out
 *             of a haze onto its own glyphs.
 *   idle    — the artwork is a shallow relief in 3D (the heart stands
 *             forward, the floor sits back) that sways slowly and turns
 *             toward the pointer; the blood in the bag moves at its surface;
 *             light travels the line from the wrist to the bag, the way a
 *             donation flows; the heart beats.
 *   pointer — the cursor leaves a wake: a trail of wide, soft marks that
 *             swell as they fade, as in the portfolio's field. Its gradient
 *             throws particles aside and swirls them, each by its own amount
 *             and in its own direction, and lifts them out of focus — so the
 *             picture scatters and spreads rather than sliding as a block,
 *             then pours back as the wake fades. A click sends a ring
 *             outward; scrolling smears the field.
 *
 * All of it is decoration. The canvas is `aria-hidden` and takes no pointer
 * events; the hero listens on the window. Under reduced motion the field
 * draws one settled frame and never starts a loop, and it stops whenever the
 * tab is hidden or the hero is scrolled away.
 */

const NOISE = /* glsl */ `
  // Gradient noise with analytic derivatives — Inigo Quilez (MIT).
  vec3 hash3(vec3 p) {
    p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
    return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
  }
  vec4 noised(vec3 x) {
    vec3 i = floor(x);
    vec3 w = fract(x);
    vec3 u = w * w * w * (w * (w * 6.0 - 15.0) + 10.0);
    vec3 du = 30.0 * w * w * (w * (w - 2.0) + 1.0);
    vec3 ga = hash3(i + vec3(0.0, 0.0, 0.0));
    vec3 gb = hash3(i + vec3(1.0, 0.0, 0.0));
    vec3 gc = hash3(i + vec3(0.0, 1.0, 0.0));
    vec3 gd = hash3(i + vec3(1.0, 1.0, 0.0));
    vec3 ge = hash3(i + vec3(0.0, 0.0, 1.0));
    vec3 gf = hash3(i + vec3(1.0, 0.0, 1.0));
    vec3 gg = hash3(i + vec3(0.0, 1.0, 1.0));
    vec3 gh = hash3(i + vec3(1.0, 1.0, 1.0));
    float va = dot(ga, w - vec3(0.0, 0.0, 0.0));
    float vb = dot(gb, w - vec3(1.0, 0.0, 0.0));
    float vc = dot(gc, w - vec3(0.0, 1.0, 0.0));
    float vd = dot(gd, w - vec3(1.0, 1.0, 0.0));
    float ve = dot(ge, w - vec3(0.0, 0.0, 1.0));
    float vf = dot(gf, w - vec3(1.0, 0.0, 1.0));
    float vg = dot(gg, w - vec3(0.0, 1.0, 1.0));
    float vh = dot(gh, w - vec3(1.0, 1.0, 1.0));
    return vec4(
      va + u.x * (vb - va) + u.y * (vc - va) + u.z * (ve - va) + u.x * u.y * (va - vb - vc + vd) + u.y * u.z * (va - vc - ve + vg) + u.z * u.x * (va - vb - ve + vf) + (-va + vb + vc - vd + ve - vf - vg + vh) * u.x * u.y * u.z,
      ga + u.x * (gb - ga) + u.y * (gc - ga) + u.z * (ge - ga) + u.x * u.y * (ga - gb - gc + gd) + u.y * u.z * (ga - gc - ge + gg) + u.z * u.x * (ga - gb - ge + gf) + (-ga + gb + gc - gd + ge - gf - gg + gh) * u.x * u.y * u.z +
      du * (vec3(vb, vc, ve) - va + u.yzx * vec3(va - vb - vc + vd, va - vc - ve + vg, va - vb - ve + vf) + u.zxy * vec3(va - vb - ve + vf, va - vb - vc + vd, va - vc - ve + vg) + u.yzx * u.zxy * (-va + vb + vc - vd + ve - vf - vg + vh))
    );
  }
  // A divergence-free current in the plane: the curl of a noise potential.
  // Particles carried by it swirl and never bunch up, which is what makes a
  // crowd of points read as a liquid rather than as confetti.
  vec2 flow(vec2 p, float t) {
    vec4 n = noised(vec3(p, t));
    return vec2(n.z, -n.y);
  }
`;

const VERTEX = /* glsl */ `#version 300 es
  precision highp float;

  layout(location = 0) in vec2 aHome;
  layout(location = 1) in vec3 aColor;
  layout(location = 2) in vec3 aSeed;
  layout(location = 3) in vec2 aMeta;

  uniform vec2 uRes;
  uniform float uDpr;
  uniform float uTime;
  uniform float uIntro;
  uniform float uMotion;
  uniform vec2 uTilt;       // the pointer, eased, -1..1 across the canvas
  uniform float uVelocity;  // scroll, px per frame, eased
  uniform sampler2D uWake;
  uniform vec2 uWakeTexel;
  uniform vec4 uBurst;      // x, y, age (s), strength
  uniform vec3 uRipple;     // front x, amplitude, width
  uniform vec3 uHeart;      // x, y, beat
  uniform vec4 uArt;        // x, y, w, h
  uniform float uPointSize;
  uniform int uPalette;

  out vec3 vColor;
  out float vAlpha;
  out float vCrisp;

  ${NOISE}

  const float HEART = 2.0;
  const float BLOOD = 3.0;
  const float TUBE = 4.0;
  const float PORT = 5.0;
  const float FLOOR = 6.0;
  const float TEXT = 7.0;
  const float DUST = 8.0;
  /** Distance from the eye to the picture plane, in CSS pixels. */
  const float EYE = 1100.0;

  bool is(float tag, float want) { return abs(tag - want) < 0.5; }

  vec3 rotY(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); }
  vec3 rotX(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z); }

  void main() {
    float tag = aMeta.x;
    float prm = aMeta.y;
    vec2 home = aHome;
    vec3 col = aColor;
    float lift = 0.0;
    float size = uPointSize * (0.86 + aSeed.y * 0.28);
    vec2 artC = uArt.xy + uArt.zw * 0.5;

    // ---- Motes ------------------------------------------------------------
    if (is(tag, DUST)) {
      float y = mod(home.y - uTime * (4.0 + aSeed.x * 8.0) * uMotion, uRes.y + 40.0) - 20.0;
      vec2 p = vec2(home.x + sin(uTime * 0.21 + aSeed.y * 6.2832) * 14.0 * uMotion, y);
      p += uTilt * (aSeed.z - 0.5) * 36.0;
      float w = texture(uWake, p / uRes).r;
      p += vec2(cos(aSeed.x * 6.2832), sin(aSeed.x * 6.2832)) * w * 60.0;
      gl_Position = vec4(p.x / uRes.x * 2.0 - 1.0, 1.0 - p.y / uRes.y * 2.0, 0.0, 1.0);
      gl_PointSize = uPointSize * (1.1 + aSeed.y * 1.7) * (1.0 + w * 2.0) * uDpr;
      vColor = col;
      vAlpha = (0.12 + aSeed.z * 0.3 + w * 0.3) * clamp(uIntro / 1.6, 0.0, 1.0)
        * (0.75 + 0.25 * sin(uTime * (0.6 + aSeed.x) + aSeed.z * 30.0));
      vCrisp = 0.0;
      return;
    }

    // ---- Intro ------------------------------------------------------------
    bool text = is(tag, TEXT);
    vec2 start;
    float m;
    if (text) {
      // The heading condenses out of a haze around its own letters.
      float delay = 0.05 + aSeed.x * 0.45 + home.x / uRes.x * 0.3;
      m = clamp((uIntro - delay) / 1.3, 0.0, 1.0);
      start = home + (aSeed.yz - 0.5) * vec2(240.0, 150.0);
    } else {
      // The artwork condenses out of a wide, slowly turning cloud.
      float across = clamp((home.x - uArt.x) / max(uArt.z, 1.0), 0.0, 1.0);
      float delay = 0.2 + across * 0.8 + aSeed.x * 0.6;
      m = clamp((uIntro - delay) / 1.8, 0.0, 1.0);
      float a = aSeed.y * 6.2832 + uTime * 0.25;
      float r = pow(aSeed.z, 0.55);
      start = artC + vec2(cos(a), sin(a)) * r * vec2(uArt.z * 1.15, uArt.w * 0.85) + vec2(0.0, uArt.w * 0.3);
    }
    float e = m * m * m * (m * (m * 6.0 - 15.0) + 10.0);
    float flight = sin(e * 3.14159265);
    vec2 p = mix(start, home, e);
    if (flight > 0.001) {
      p += flow(p * 0.005 + aSeed.z * 4.0, uTime * 0.22) * flight * (text ? 44.0 : 80.0 + aSeed.y * 100.0);
    }

    // ---- At rest ----------------------------------------------------------
    float rest = e * uMotion;
    p += flow(home * 0.011 + aSeed.z * 2.0, uTime * 0.07) * (0.22 + aSeed.x * 0.22) * rest;

    // Depth in the relief, toward the viewer. Layers, not a bump map: a
    // rotation then parts the layers without blurring any one of them.
    float z = 0.0;
    if (is(tag, HEART)) {
      // Lub-dub, about the heart's own centre.
      p = uHeart.xy + (p - uHeart.xy) * (1.0 + 0.07 * uHeart.z * rest);
      lift += uHeart.z * 0.2 * rest;
      z = 60.0;
    } else if (is(tag, BLOOD)) {
      // The surface moves; the body of the liquid turns over slowly.
      float surface = pow(1.0 - prm, 5.0);
      p.y += sin(home.x * 0.045 + uTime * 1.5) * 2.4 * surface * rest;
      p += flow(home * 0.028, uTime * 0.16 + 10.0) * 1.2 * rest;
      lift += surface * 0.06 * (0.5 + 0.5 * sin(home.x * 0.08 - uTime * 2.0)) * rest;
      z = 6.0;
    } else if (is(tag, TUBE)) {
      // Light travels the line from the wrist to the bag: a donation, flowing.
      float f = fract(prm * 3.0 - uTime * 0.4);
      float drop = smoothstep(0.78, 0.97, f) * (1.0 - smoothstep(0.97, 1.0, f));
      lift += drop * 0.6 * rest;
      size *= 1.0 + drop * 0.8 * rest;
      z = 18.0;
    } else if (is(tag, PORT)) {
      lift += uHeart.z * 0.35 * rest;
      z = 26.0;
    } else if (is(tag, FLOOR)) {
      z = -30.0;
    } else if (text) {
      // A light passes across the letters now and then.
      float band = fract(home.x / uRes.x * 0.8 - uTime * 0.1 + 0.35);
      lift += smoothstep(0.0, 0.05, band) * (1.0 - smoothstep(0.05, 0.15, band)) * 0.32 * rest;
    }

    if (!text) {
      // A slow wave crosses the picture, like a ripple across a liquid.
      float dx = home.x - uRipple.x;
      float env = exp(-dx * dx / (2.0 * uRipple.z * uRipple.z)) * rest;
      p.y += sin(dx * 0.085) * env * uRipple.y;
      lift += env * 0.1 * step(0.01, uRipple.y);

      // The relief sways, and turns toward the pointer.
      vec3 q = vec3(p - artC, z + (aSeed.z - 0.5) * 6.0);
      float ay = (0.09 * sin(uTime * 0.31) * uMotion + uTilt.x * 0.26) * e;
      float ax = (-uTilt.y * 0.16 + 0.03 * sin(uTime * 0.23) * uMotion) * e;
      q = rotX(rotY(q, ay), ax);
      float persp = EYE / (EYE - q.z);
      p = artC + q.xy * persp;
      size *= persp;
    } else {
      p += uTilt * vec2(-6.0, -4.0) * e;
    }

    // Scrolling smears the field a little, each point by its own amount.
    p.y -= uVelocity * (aSeed.x - 0.5) * 1.1;
    p += flow(home * 0.008, uTime * 0.3) * min(abs(uVelocity), 40.0) * 0.5;

    // ---- The pointer's wake -------------------------------------------------
    float bokeh = 0.0;
    vec2 uv = p / uRes;
    float w = texture(uWake, uv).r;
    if (w > 0.002) {
      vec2 g = vec2(
        texture(uWake, uv + vec2(uWakeTexel.x, 0.0)).r - texture(uWake, uv - vec2(uWakeTexel.x, 0.0)).r,
        texture(uWake, uv + vec2(0.0, uWakeTexel.y)).r - texture(uWake, uv - vec2(0.0, uWakeTexel.y)).r
      );
      // Thrown aside and swirled, each by its own amount...
      p += (-g + vec2(-g.y, g.x) * 0.8) * (0.5 + aSeed.y) * 280.0;
      // ...in its own direction, so the picture spreads rather than shifts...
      float a = aSeed.x * 6.2832 + uTime * (aSeed.y - 0.5) * 1.2;
      p += vec2(cos(a), sin(a)) * w * (10.0 + aSeed.z * 40.0);
      p += flow(p * 0.01 + aSeed.x * 3.0, uTime * 0.5) * w * 18.0;
      // ...and lifted out of focus: bigger, softer, cooler.
      bokeh = w * abs(aSeed.z - 0.3) * 2.4;
      lift += w * 0.4;
      col += vec3(0.06, 0.12, 0.18) * w;
    }

    // ---- A click: a ring outward -----------------------------------------
    if (uBurst.w > 0.001) {
      vec2 tb = p - uBurst.xy;
      float d = length(tb);
      float ring = exp(-pow((d - uBurst.z * 620.0) / 70.0, 2.0)) * uBurst.w * exp(-uBurst.z * 1.3);
      p += tb / max(d, 1.0) * ring * (40.0 + aSeed.x * 90.0);
      p += flow(p * 0.01, uTime) * ring * 22.0;
      bokeh += ring * aSeed.z * 1.2;
      lift += ring * 0.35;
    }
    bokeh = clamp(bokeh, 0.0, 1.4);
    size *= 1.0 + bokeh * 2.6;

    // ---- Colour -------------------------------------------------------------
    if (uPalette == 2) {
      // Daylight needs stronger pigments where pale pixels meet the page.
      if (text) {
        if (col.r > col.b) col = vec3(1.0, 0.055, 0.21);
      } else {
        float luma = dot(col, vec3(0.299, 0.587, 0.114));
        float cool = smoothstep(0.0, 0.1, col.b - col.r);
        col = mix(vec3(luma), col, 1.65);
        col = mix(col, vec3(0.01, 0.51, 0.81), cool * smoothstep(0.45, 0.88, luma) * 0.5);
        if (col.r > col.g + 0.35) col.r += 0.13;
        col = clamp(col, 0.0, 1.0);
      }
      size *= 1.09;
    } else if (uPalette == 1) {
      // Light only: the picture in the app's cyan and violet, no red at all.
      float l = dot(col, vec3(0.299, 0.587, 0.114));
      vec3 violet = vec3(0.596, 0.529, 0.937);
      vec3 cyan = vec3(0.094, 0.808, 0.949);
      vec3 ice = vec3(0.86, 0.97, 1.0);
      col = l < 0.55 ? mix(violet, cyan, smoothstep(0.12, 0.55, l)) : mix(cyan, ice, smoothstep(0.55, 0.95, l));
    }
    // Grain: each point a touch lighter or darker than its neighbours, and
    // a slow shimmer — both on brightness, never on alpha, so the picture
    // stays solid at rest and nothing behind it shows through.
    float shimmer = mix(1.0, 0.94 + 0.06 * sin(uTime * (0.8 + aSeed.x * 2.2) + aSeed.y * 40.0), uMotion);
    col *= (0.93 + aSeed.z * 0.14) * shimmer;
    col += (vec3(1.0) - col) * clamp(lift, 0.0, 0.9);

    gl_Position = vec4(p.x / uRes.x * 2.0 - 1.0, 1.0 - p.y / uRes.y * 2.0, 0.0, 1.0);
    gl_PointSize = size * uDpr * (1.0 + flight * 1.2);
    vColor = col;
    vAlpha = (0.35 + 0.65 * e) / (1.0 + bokeh * bokeh * 2.2);
    vCrisp = (1.0 - flight) * (1.0 - clamp(bokeh * 1.5, 0.0, 1.0));
  }
`;

const FRAGMENT = /* glsl */ `#version 300 es
  precision mediump float;
  in vec3 vColor;
  in float vAlpha;
  in float vCrisp;
  out vec4 outColor;

  void main() {
    // A crisp dot at rest, a soft glow in flight or out of focus.
    float r = length(gl_PointCoord - 0.5) * 2.0;
    float crisp = 1.0 - smoothstep(0.82, 1.0, r);
    float soft = exp(-r * r * 3.2) * (1.0 - smoothstep(0.85, 1.0, r));
    float a = mix(soft, crisp, vCrisp) * vAlpha;
    if (a < 0.004) discard;
    outColor = vec4(vColor * a, a);
  }
`;

/** The wake texture's width in texels; its height follows the canvas. */
const WAKE_TEXELS = 128;
/** How long a mark in the wake lives, in seconds. */
const MARK_LIFE = 1.1;

export type Palette = 'image' | 'light';

interface Mark {
  x: number;
  y: number;
  age: number;
  force: number;
}

interface Uniforms {
  res: WebGLUniformLocation | null;
  dpr: WebGLUniformLocation | null;
  time: WebGLUniformLocation | null;
  intro: WebGLUniformLocation | null;
  motion: WebGLUniformLocation | null;
  tilt: WebGLUniformLocation | null;
  velocity: WebGLUniformLocation | null;
  wake: WebGLUniformLocation | null;
  wakeTexel: WebGLUniformLocation | null;
  burst: WebGLUniformLocation | null;
  ripple: WebGLUniformLocation | null;
  heart: WebGLUniformLocation | null;
  art: WebGLUniformLocation | null;
  pointSize: WebGLUniformLocation | null;
  palette: WebGLUniformLocation | null;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (shader === null) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export class ParticleField {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly u: Uniforms;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buffer: WebGLBuffer;
  private readonly wakeTex: WebGLTexture;
  private readonly wakeCanvas: HTMLCanvasElement;
  private readonly wakeCtx: CanvasRenderingContext2D | null;

  private count = 0;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private art: Rect = { x: 0, y: 0, w: 1, h: 1 };
  private heart = { x: 0, y: 0 };
  private pointSize = 1.6;

  private marks: Mark[] = [];
  private wakeDirty = true;

  private time = 0;
  private intro = 0;
  private last = 0;
  private raf = 0;
  private running = false;
  private lost = false;

  private pointer: { x: number; y: number } | null = null;
  private lastMark: { x: number; y: number } | null = null;
  private tilt = { x: 0, y: 0 };
  private scrollPending = 0;
  private velocity = 0;
  private burst = { x: 0, y: 0, age: 99, strength: 0 };

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    private readonly still: boolean,
    private readonly palette: Palette,
    private readonly onLost: () => void,
  ) {
    this.gl = gl;
    this.program = program;
    const loc = (name: string) => gl.getUniformLocation(program, name);
    this.u = {
      res: loc('uRes'),
      dpr: loc('uDpr'),
      time: loc('uTime'),
      intro: loc('uIntro'),
      motion: loc('uMotion'),
      tilt: loc('uTilt'),
      velocity: loc('uVelocity'),
      wake: loc('uWake'),
      wakeTexel: loc('uWakeTexel'),
      burst: loc('uBurst'),
      ripple: loc('uRipple'),
      heart: loc('uHeart'),
      art: loc('uArt'),
      pointSize: loc('uPointSize'),
      palette: loc('uPalette'),
    };

    this.vao = gl.createVertexArray();
    this.buffer = gl.createBuffer();
    this.wakeTex = gl.createTexture();

    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    const bytes = STRIDE * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, bytes, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, bytes, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, bytes, 20);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, bytes, 32);
    gl.bindVertexArray(null);

    gl.bindTexture(gl.TEXTURE_2D, this.wakeTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.wakeCanvas = document.createElement('canvas');
    this.wakeCanvas.width = WAKE_TEXELS;
    this.wakeCanvas.height = 32;
    this.wakeCtx = this.wakeCanvas.getContext('2d');

    canvas.addEventListener('webglcontextlost', this.handleLost);
  }

  /**
   * Null when WebGL 2 is unavailable, when it is drawn by a software
   * rasteriser, or when the shaders do not compile: the caller shows the
   * picture instead. A CPU rasteriser (SwiftShader, llvmpipe — what a browser
   * falls back to on a blocklisted GPU) manages about a frame a second with
   * this many points, and a crawling picture is worse than a still one.
   */
  static create(
    canvas: HTMLCanvasElement,
    options: { readonly still: boolean; readonly palette: Palette; readonly onLost: () => void },
  ): ParticleField | null {
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    if (gl === null) return null;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(
      gl.getParameter(info === null ? gl.RENDERER : info.UNMASKED_RENDERER_WEBGL),
    );
    if (/swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer)) return null;
    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
    if (vs === null || fs === null) return null;
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) return null;
    try {
      return new ParticleField(canvas, gl, program, options.still, options.palette, options.onLost);
    } catch {
      return null;
    }
  }

  /** Replaces the particles. The intro clock keeps running, so a resize mid-intro does not restart it. */
  setCloud(
    cloud: ParticleCloud,
    size: {
      readonly width: number;
      readonly height: number;
      readonly dpr: number;
      readonly pointSize: number;
    },
  ): void {
    const { gl } = this;
    this.width = size.width;
    this.height = size.height;
    this.dpr = size.dpr;
    this.pointSize = size.pointSize;
    this.art = cloud.art;
    this.heart = cloud.heart ?? { x: -9999, y: -9999 };
    this.count = cloud.count;

    this.canvas.width = Math.max(1, Math.round(size.width * size.dpr));
    this.canvas.height = Math.max(1, Math.round(size.height * size.dpr));

    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, cloud.data, gl.STATIC_DRAW);

    this.wakeCanvas.width = WAKE_TEXELS;
    this.wakeCanvas.height = Math.max(16, Math.round((WAKE_TEXELS * size.height) / size.width));
    this.marks = [];
    this.wakeDirty = true;
    this.paintWake();

    if (this.still) {
      this.intro = 99;
      this.draw();
    }
  }

  start(): void {
    if (this.still || this.running || this.lost) return;
    this.running = true;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  /** The pointer, in canvas CSS pixels. Leaves a mark in the wake on every move. */
  pointerMove(x: number, y: number): void {
    if (this.still) return;
    this.pointer = { x, y };
    // Faster movement leaves a stronger, wider mark.
    const from = this.lastMark;
    const force = from === null ? 0.25 : Math.min(1, 0.2 + Math.hypot(x - from.x, y - from.y) / 70);
    this.lastMark = { x, y };
    this.marks.push({ x, y, age: 0, force });
    if (this.marks.length > 110) this.marks.shift();
  }

  pointerLeave(): void {
    this.pointer = null;
    this.lastMark = null;
  }

  /** Page scroll since the last call, in CSS pixels. */
  scrolled(dy: number): void {
    if (this.still) return;
    this.scrollPending += dy;
  }

  pulse(x: number, y: number): void {
    if (this.still) return;
    this.burst = { x, y, age: 0, strength: 1 };
  }

  destroy(): void {
    this.stop();
    this.canvas.removeEventListener('webglcontextlost', this.handleLost);
    const { gl } = this;
    gl.deleteBuffer(this.buffer);
    gl.deleteVertexArray(this.vao);
    gl.deleteTexture(this.wakeTex);
    gl.deleteProgram(this.program);
  }

  // -------------------------------------------------------------------------

  private readonly handleLost = (event: Event): void => {
    event.preventDefault();
    this.lost = true;
    this.stop();
    this.onLost();
  };

  private readonly frame = (now: number): void => {
    if (!this.running) return;
    // Real time, so a slow machine drops frames rather than playing in slow
    // motion; capped so a tab that was hidden resumes without a jump.
    const dt = Math.min(0.25, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.time += dt;
    this.intro += dt;

    // The relief turns toward the pointer, and back when it leaves.
    const tx = this.pointer === null ? 0 : (this.pointer.x / this.width - 0.5) * 2;
    const ty = this.pointer === null ? 0 : (this.pointer.y / this.height - 0.5) * 2;
    const k = 1 - Math.pow(0.03, dt);
    this.tilt.x += (Math.max(-1, Math.min(1, tx)) - this.tilt.x) * k;
    this.tilt.y += (Math.max(-1, Math.min(1, ty)) - this.tilt.y) * k;

    // Scroll velocity in px per 60 Hz frame, eased toward the latest reading.
    const target = dt > 0 ? this.scrollPending / dt / 60 : 0;
    this.scrollPending = 0;
    this.velocity +=
      (Math.max(-60, Math.min(60, target)) - this.velocity) * (1 - Math.pow(0.002, dt));

    for (const mark of this.marks) mark.age += dt;
    this.marks = this.marks.filter((mark) => mark.age < MARK_LIFE);
    this.paintWake();

    this.burst.age += dt;
    if (this.burst.age > 3) this.burst.strength = 0;

    this.draw();
    this.raf = requestAnimationFrame(this.frame);
  };

  /**
   * Redraws the wake from its marks: each rises quickly, fades over its life,
   * and widens as it fades, so a stroke of the pointer spreads like a wake on
   * water. Marks add where they overlap.
   */
  private paintWake(): void {
    const ctx = this.wakeCtx;
    if (ctx === null) return;
    if (this.marks.length === 0 && !this.wakeDirty) return;

    const tw = this.wakeCanvas.width;
    const th = this.wakeCanvas.height;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, tw, th);
    ctx.globalCompositeOperation = 'lighter';
    const sx = tw / this.width;
    const sy = th / this.height;
    for (const mark of this.marks) {
      const t = mark.age / MARK_LIFE;
      const strength = (t < 0.12 ? t / 0.12 : 1 - (t - 0.12) / 0.88) * mark.force;
      const radius = (60 + 100 * mark.force) * (1 + t * 0.6) * sx;
      const x = mark.x * sx;
      const y = mark.y * sy;
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, `rgba(255,255,255,${(strength * 0.45).toFixed(3)})`);
      gradient.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }
    ctx.globalCompositeOperation = 'source-over';

    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.wakeTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.wakeCanvas);
    this.wakeDirty = this.marks.length > 0;
  }

  /** Heartbeat: two beats, then rest, every 1.5 s. */
  private beat(): number {
    if (this.still) return 0;
    const phase = (this.time % 1.5) / 1.5;
    const pulse = (at: number, width: number) => Math.exp(-(((phase - at) / width) ** 2));
    return pulse(0.08, 0.05) + 0.6 * pulse(0.27, 0.055);
  }

  /** A wave crosses the artwork every twelve seconds, after the intro has settled. */
  private ripple(): [number, number, number] {
    if (this.still || this.time < 5) return [-9999, 0, 60];
    const local = (this.time - 5) % 12;
    const span = 2.4;
    if (local > span) return [-9999, 0, 60];
    const t = local / span;
    const front = this.art.x - 160 + (this.art.w + 320) * t;
    return [front, 3.2 * Math.sin(Math.PI * t), 64];
  }

  private draw(): void {
    const { gl, u } = this;
    if (this.lost) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (this.count === 0) return;

    gl.useProgram(this.program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.uniform2f(u.res, this.width, this.height);
    gl.uniform1f(u.dpr, this.dpr);
    gl.uniform1f(u.time, this.time);
    gl.uniform1f(u.intro, this.intro);
    gl.uniform1f(u.motion, this.still ? 0 : 1);
    gl.uniform2f(u.tilt, this.tilt.x, this.tilt.y);
    gl.uniform1f(u.velocity, this.velocity);
    gl.uniform2f(u.wakeTexel, 1.5 / this.wakeCanvas.width, 1.5 / this.wakeCanvas.height);
    gl.uniform4f(u.burst, this.burst.x, this.burst.y, this.burst.age, this.burst.strength);
    const [rx, ra, rw] = this.ripple();
    gl.uniform3f(u.ripple, rx, ra, rw);
    gl.uniform3f(u.heart, this.heart.x, this.heart.y, this.beat());
    gl.uniform4f(u.art, this.art.x, this.art.y, this.art.w, this.art.h);
    gl.uniform1f(u.pointSize, this.pointSize);
    const daylight = document.documentElement.classList.contains('light');
    gl.uniform1i(u.palette, this.palette === 'light' ? 1 : daylight ? 2 : 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.wakeTex);
    gl.uniform1i(u.wake, 0);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.POINTS, 0, this.count);
    gl.bindVertexArray(null);
  }
}
