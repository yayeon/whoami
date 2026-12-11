// ============================================================
//  배경 움직임 — 그림 한 장 위에서 풀·나뭇잎·커튼을 바람에 흔들고,
//  하늘의 구름을 천천히 흐르게, 물결을 일렁이게 (WebGL)
//  마스크 그림(assets/fx/*.png): R = 흔들림, G = 하늘, B = 물
// ============================================================
const BGFX = (() => {
  const cv = document.createElement('canvas');
  let gl = null;
  try { gl = cv.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: false, antialias: false }); } catch (e) {}
  if (!gl) return { ok: false };

  const VS = `attribute vec2 a; varying vec2 uv; void main(){ uv = a * .5 + .5; uv.y = 1. - uv.y; gl_Position = vec4(a, 0., 1.); }`;
  const FS = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D bg, mk;
uniform vec2 size;
uniform vec4 view;
uniform float t, outdoor, wind, sky;
varying vec2 uv;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1., 0.)), f.x), mix(hash(i + vec2(0., 1.)), hash(i + vec2(1., 1.)), f.x), f.y); }
float fbm(vec2 p){ float v = 0., a = .5; for (int i = 0; i < 4; i++) { v += a * noise(p); p *= 2.03; a *= .5; } return v; }
void main(){
  vec2 p = view.xy + uv * view.zw;
  vec4 m = texture2D(mk, p / size);
  // 그림 자체는 움직이지 않음 — 위에 덧그리는 것만 (구름·그림자·물 반짝임)
  vec3 c = texture2D(bg, p / size).rgb;
  // 하늘 위로 옅은 구름이 지나감
  if (m.g > .01) {
    float n = fbm(p * .0032 + vec2(t * .011, t * .002));
    c = mix(c, vec3(1., .985, .955), sky * m.g * smoothstep(.56, .8, n) * .42);
  }
  // 물 위 반짝임
  if (m.b > .01) { float g = noise(p * .09 + vec2(t * 1.3, -t * .6)); c += m.b * pow(g, 14.) * .9; }
  // 구름 그림자가 땅 위를 천천히 지나감
  if (outdoor > .5) {
    float sh = fbm(p * .0016 + vec2(t * .016, t * .004));
    c *= 1. - (1. - m.g) * .1 * smoothstep(.5, .74, sh);
  }
  gl_FragColor = vec4(c, 1.);
}`;
  function sh(type, src) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
  let prog;
  try {
    prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  } catch (e) { console.warn('배경 움직임 끔:', e); return { ok: false }; }
  gl.useProgram(prog);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aLoc = gl.getAttribLocation(prog, 'a'); gl.enableVertexAttribArray(aLoc); gl.vertexAttribPointer(aLoc, 2, gl.FLOAT, false, 0, 0);
  const U = {}; ['bg', 'mk', 'size', 'view', 't', 'outdoor', 'wind', 'sky'].forEach(n => U[n] = gl.getUniformLocation(prog, n));
  gl.uniform1i(U.bg, 0); gl.uniform1i(U.mk, 1);
  const texs = new Map();
  function tex(img) {
    let t = texs.get(img); if (t) return t;
    t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    texs.set(img, t); return t;
  }
  let lost = false;
  cv.addEventListener('webglcontextlost', e => { e.preventDefault(); lost = true; });
  // view: 배경 그림 좌표로 본 화면 영역 [x, y, w, h], maxW: 그릴 해상도 상한
  function render(img, mask, view, t, opt = {}) {
    if (lost) return null;
    const scale = Math.min(1, (opt.maxW || 1700) / view[2]);
    const w = Math.max(2, Math.round(view[2] * scale)), h = Math.max(2, Math.round(view[3] * scale));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    gl.viewport(0, 0, w, h);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex(img));
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex(mask));
    gl.uniform2f(U.size, img.width, img.height);
    gl.uniform4f(U.view, view[0], view[1], view[2], view[3]);
    gl.uniform1f(U.t, t % 900);
    gl.uniform1f(U.outdoor, opt.outdoor ? 1 : 0);
    gl.uniform1f(U.wind, opt.wind ?? 1);
    gl.uniform1f(U.sky, opt.sky ?? 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return cv;
  }
  // 미리 GPU에 올려 두기 (장면이 바뀌는 순간 멈칫하지 않게)
  function warm(img) { if (!lost && img) try { tex(img); } catch (e) {} }
  return { ok: true, render, canvas: cv, warm };
})();
