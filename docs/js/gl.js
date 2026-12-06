// WebGL2 renderer: uploads the simulation fields as float textures and shades every
// screen pixel with bilinear sampling, so the 256x256 grid looks smooth at any size.
// The shading mirrors shade.js (the Canvas 2D fallback) term for term.
import { LAND_RAMP, COLORS, SUN, WET_DEPTH } from './shade.js';
import { RELIEF } from './terrain.js';

const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  vUv.y = 1.0 - vUv.y;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const vec3 = (c) => `vec3(${c.map((x) => x.toFixed(4)).join(', ')})`;
const rampGLSL = () => {
  const r = LAND_RAMP;
  let s = `vec3 ramp(float t) {\n  if (t <= ${r[0][0].toFixed(4)}) return ${vec3(r[0].slice(1))};\n`;
  for (let k = 1; k < r.length; k++) {
    s += `  if (t <= ${r[k][0].toFixed(4)}) return mix(${vec3(r[k - 1].slice(1))}, ${vec3(r[k].slice(1))}, (t - ${r[k - 1][0].toFixed(4)}) / ${(r[k][0] - r[k - 1][0]).toFixed(4)});\n`;
  }
  return `${s}  return ${vec3(r[r.length - 1].slice(1))};\n}`;
};

const FRAG = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uA; // b, d, s, hard
uniform sampler2D uB; // u, v, alluv, flow
uniform vec2 uSize;
uniform float uSea;
uniform float uTime;
uniform float uStrata;
uniform float uPeriod;

const vec3 SUN = ${vec3(SUN)};
${rampGLSL()}

vec4 fetchA(ivec2 p) { return texelFetch(uA, clamp(p, ivec2(0), ivec2(uSize) - 1), 0); }
vec4 fetchB(ivec2 p) { return texelFetch(uB, clamp(p, ivec2(0), ivec2(uSize) - 1), 0); }
vec4 bilinA(vec2 g) {
  vec2 f = floor(g); vec2 t = g - f; ivec2 i = ivec2(f);
  return mix(mix(fetchA(i), fetchA(i + ivec2(1, 0)), t.x), mix(fetchA(i + ivec2(0, 1)), fetchA(i + ivec2(1, 1)), t.x), t.y);
}
vec4 bilinB(vec2 g) {
  vec2 f = floor(g); vec2 t = g - f; ivec2 i = ivec2(f);
  return mix(mix(fetchB(i), fetchB(i + ivec2(1, 0)), t.x), mix(fetchB(i + ivec2(0, 1)), fetchB(i + ivec2(1, 1)), t.x), t.y);
}

void main() {
  vec2 g = clamp(vUv * uSize - 0.5, vec2(0.0), uSize - 1.0);
  vec2 gf = floor(g); vec2 gt = g - gf; ivec2 gi = ivec2(gf);
  vec4 c00 = fetchA(gi), c10 = fetchA(gi + ivec2(1, 0)), c01 = fetchA(gi + ivec2(0, 1)), c11 = fetchA(gi + ivec2(1, 1));
  vec4 A = mix(mix(c00, c10, gt.x), mix(c01, c11, gt.x), gt.y);
  vec4 B = bilinB(g);
  vec4 Ax0 = bilinA(g - vec2(1.0, 0.0)), Ax1 = bilinA(g + vec2(1.0, 0.0));
  vec4 Ay0 = bilinA(g - vec2(0.0, 1.0)), Ay1 = bilinA(g + vec2(0.0, 1.0));
  float z = A.x;
  float depth = A.y;
  // shoreline: extend the wet corners' water surface and cut it with the smooth ground
  vec4 dq = vec4(c00.y, c10.y, c01.y, c11.y);
  vec4 wet = vec4((1.0 - gt.x) * (1.0 - gt.y), gt.x * (1.0 - gt.y), (1.0 - gt.x) * gt.y, gt.x * gt.y) * step(${WET_DEPTH.toFixed(4)}, dq);
  float ws = wet.x + wet.y + wet.z + wet.w;
  if (ws > 0.0 && ws < 0.9999) {
    float hs = dot(wet, vec4(c00.x, c10.x, c01.x, c11.x) + dq) / ws;
    depth = clamp(hs - z, 0.0, max(max(dq.x, dq.y), max(dq.z, dq.w)));
  }
  float gx = 0.5 * (Ax1.x - Ax0.x), gy = 0.5 * (Ay1.x - Ay0.x);
  float wgx = 0.5 * ((Ax1.x + Ax1.y) - (Ax0.x + Ax0.y));
  float wgy = 0.5 * ((Ay1.x + Ay1.y) - (Ay0.x + Ay0.y));
  float speed = length(B.xy);
  float hard = A.w;
  float alluv = B.z;

  float ex = 1.6;
  vec3 n = normalize(vec3(-gx * ex, -gy * ex, 1.0));
  float lambert = dot(n, SUN);
  float lit = 0.5 + 0.6 * max(lambert, 0.0);
  float steep = length(vec2(gx, gy));
  float land = (z - uSea) / max(1.0, ${(RELIEF * 0.95).toFixed(3)} - uSea);
  vec3 col;
  if (z >= uSea) {
    col = ramp(land);
    float c = smoothstep(0.55, 1.35, steep) * (land > 0.02 ? 1.0 : 0.3);
    col = mix(col, ${vec3(COLORS.cliff)}, c);
    if (uStrata > 0.0) {
      float phase = z / uPeriod;
      float band = floor(phase);
      vec3 soft = mix(${vec3(COLORS.strataSoftA)}, ${vec3(COLORS.strataSoftB)}, fract(band * 0.618034));
      vec3 rock = mix(soft, ${vec3(COLORS.strataCap)}, smoothstep(0.5, 0.6, phase - band));
      col = mix(col, rock, uStrata * (0.6 + 0.4 * smoothstep(0.1, 0.5, steep)));
    }
  } else {
    float t = smoothstep(0.0, 6.0, uSea - z);
    col = ${vec3(COLORS.seabed)} * vec3(1.0 - 0.45 * t, 1.0 - 0.45 * t, 1.0 - 0.35 * t);
  }
  col = mix(col, ${vec3(COLORS.alluvium)}, smoothstep(0.04, 0.7, alluv) * 0.75);
  col = mix(col, ${vec3(COLORS.basalt)}, hard * 0.75);
  float sh = 1.0 - clamp(lambert * 1.4, 0.0, 1.0);
  col *= lit * (1.0 + (${vec3(COLORS.shadowTint)} - 1.0) * sh * 0.5) * vec3(1.04, 1.0, 0.97);

  if (z < uSea && depth < uSea - z) depth = uSea - z;
  float q = max(depth * speed, B.w);
  float wd = depth - 0.15;
  float wq = q - 0.05;
  if (wd > 0.0 || wq > 0.0) {
    float a = 1.0 - exp(-(max(wd, 0.0) * 9.0 + max(wq, 0.0) * 9.0));
    float deepness = 1.0 - exp(-depth * 0.28);
    vec3 wc = mix(${vec3(COLORS.shallow)}, ${vec3(COLORS.deep)}, deepness);
    float mud = min(0.45, (A.z / (depth + 0.1)) * 0.9);
    wc = mix(wc, ${vec3(COLORS.mud)}, mud);
    vec3 sn = normalize(vec3(-wgx * 3.0, -wgy * 3.0, 1.0));
    float wl = dot(sn, SUN);
    vec3 hv = normalize(SUN + vec3(0.0, 0.0, 1.0));
    float spec = pow(max(dot(sn, hv), 0.0), 90.0) * 0.55;
    float running = smoothstep(0.08, 1.2, q);
    float ripple = 0.5 + 0.5 * sin(uTime * 6.0 + speed * 3.0 + z * 2.3);
    float sheen = running * (0.1 + 0.12 * ripple);
    float wlit = 0.7 + 0.35 * max(wl, 0.0);
    wc = wc * wlit + vec3(sheen, sheen, sheen * 0.9) + spec;
    if (z < uSea && depth < 0.45) wc += (1.0 - depth / 0.45) * 0.22;
    col = mix(col, wc, a);
  }
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`shader compile failed: ${log}`);
  }
  return sh;
}

/** Returns a renderer or null if WebGL2 (or float textures) is unavailable. */
export function createGLRenderer(canvas, w, h) {
  let gl;
  try {
    gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
  } catch {
    return null;
  }
  if (!gl) return null;
  let prog;
  try {
    prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  } catch (err) {
    console.warn('WebGL2 renderer unavailable, using Canvas 2D:', err.message);
    return null;
  }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const makeTex = (unit) => {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, w, h);
    return t;
  };
  const texA = makeTex(0);
  const texB = makeTex(1);
  const packA = new Float32Array(w * h * 4);
  const packB = new Float32Array(w * h * 4);
  const uA = gl.getUniformLocation(prog, 'uA');
  const uB = gl.getUniformLocation(prog, 'uB');
  const uSize = gl.getUniformLocation(prog, 'uSize');
  const uSea = gl.getUniformLocation(prog, 'uSea');
  const uTime = gl.getUniformLocation(prog, 'uTime');
  const uStrata = gl.getUniformLocation(prog, 'uStrata');
  const uPeriod = gl.getUniformLocation(prog, 'uPeriod');
  gl.uniform1i(uA, 0);
  gl.uniform1i(uB, 1);
  gl.uniform2f(uSize, w, h);
  let lost = false;
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; });

  return {
    kind: 'webgl2',
    get lost() { return lost; },
    render(sim, view) {
      if (lost) return;
      const { b, d, s, hard, u, v, alluv, flow, n } = sim;
      for (let i = 0, o = 0; i < n; i++, o += 4) {
        packA[o] = b[i]; packA[o + 1] = d[i]; packA[o + 2] = s[i]; packA[o + 3] = hard[i];
        packB[o] = u[i]; packB[o + 1] = v[i]; packB[o + 2] = alluv[i]; packB[o + 3] = flow[i];
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texA);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, packA);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, texB);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, packB);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform1f(uSea, view.sea);
      gl.uniform1f(uTime, view.time);
      gl.uniform1f(uStrata, view.strata ?? 0);
      gl.uniform1f(uPeriod, view.period ?? 1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
  };
}

export { VERT as VERTEX_SOURCE, FRAG as FRAGMENT_SOURCE };
