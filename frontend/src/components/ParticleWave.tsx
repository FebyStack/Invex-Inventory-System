import { useEffect, useRef } from "react";

// Dotted terrain horizon behind the auth forms. Raw WebGL, no deps.
// Camera space: x right, y up, z forward. Ground plane sits CAM_H below the eye.
const FOV_F = 1 / Math.tan((50 * Math.PI) / 180 / 2); // focal length, 50° vertical
const CAM_H = 2.2;
const NEAR = 4.5;
const FAR = 45;
const EDGE_NDC = -0.34; // where the far edge lands (≈67% from top, below the form)
const ROLL = 0.045; // horizon rises to the right, like the reference
const MAX_YAW = 0.045; // ≈2.6° of mouse tilt
const MAX_PITCH = 0.02;

const VERT = `
attribute vec2 a_grid;
uniform float u_time, u_aspect, u_dpr, u_sinPitch, u_cosPitch, u_roll;
uniform vec2 u_tilt;
varying float v_alpha;
const float F = ${FOV_F.toFixed(5)};
void main() {
  float x = a_grid.x, z = a_grid.y, t = u_time;
  float y = 0.45 * sin(x * 0.22 + t * 0.5) * cos(z * 0.15 - t * 0.35)
          + 0.25 * sin((x * 0.6 + z) * 0.11 + t * 0.27);
  vec3 p = vec3(x, y - ${CAM_H.toFixed(2)}, z);
  // mouse yaw
  float cy = cos(u_tilt.x), sy = sin(u_tilt.x);
  p.xz = vec2(p.x * cy - p.z * sy, p.x * sy + p.z * cy);
  // base pitch + mouse pitch
  float sp = u_sinPitch + u_tilt.y, cp = u_cosPitch;
  p.yz = vec2(p.y * cp + p.z * sp, -p.y * sp + p.z * cp);
  // roll
  float cr = cos(u_roll), sr = sin(u_roll);
  p.xy = vec2(p.x * cr - p.y * sr, p.x * sr + p.y * cr);
  gl_Position = vec4(p.x * F / u_aspect, p.y * F, 0.0, p.z);
  gl_PointSize = max(1.0, 9.0 * u_dpr / p.z);
  float depth = clamp((z - ${NEAR.toFixed(1)}) / ${(FAR - NEAR).toFixed(1)}, 0.0, 1.0);
  float fadeIn = smoothstep(0.0, 0.08, depth);   // soften the near cut
  float fadeOut = 1.0 - smoothstep(0.35, 1.0, depth);
  v_alpha = fadeIn * fadeOut * (0.3 + y * 0.22);
}`;

const FRAG = `
precision mediump float;
varying float v_alpha;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  if (dot(d, d) > 0.25) discard;
  gl_FragColor = vec4(vec3(0.85), clamp(v_alpha, 0.0, 1.0));
}`;

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
  return s;
}

function buildGrid(aspect: number, spacing: number) {
  const halfW = (FAR * aspect) / FOV_F + MAX_YAW * FAR + 4;
  const pts: number[] = [];
  for (let z = NEAR; z <= FAR; z += spacing)
    for (let x = -halfW; x <= halfW; x += spacing) pts.push(x, z);
  return new Float32Array(pts);
}

export default function ParticleWave() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const gl = canvas.getContext("webgl", { alpha: false, antialias: false });
    if (!gl) return; // no WebGL: plain black background

    let prog: WebGLProgram;
    try {
      prog = gl.createProgram()!;
      gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    } catch {
      return;
    }
    gl.useProgram(prog);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    const u = (n: string) => gl.getUniformLocation(prog, n);
    const uTime = u("u_time"), uAspect = u("u_aspect"), uDpr = u("u_dpr"), uTilt = u("u_tilt");
    const pitch = EDGE_NDC / FOV_F + CAM_H / FAR; // sin of base pitch
    gl.uniform1f(u("u_sinPitch"), pitch);
    gl.uniform1f(u("u_cosPitch"), Math.sqrt(1 - pitch * pitch));
    gl.uniform1f(u("u_roll"), ROLL);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const aGrid = gl.getAttribLocation(prog, "a_grid");
    gl.enableVertexAttribArray(aGrid);
    gl.vertexAttribPointer(aGrid, 2, gl.FLOAT, false, 0, 0);

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const mobile = window.matchMedia("(pointer: coarse)").matches || window.innerWidth < 768;
    const spacing = mobile ? 0.35 : 0.22; // ≈40% of the desktop density on mobile
    let count = 0;
    let time = 12; // start mid-swell so the first frame already has shape

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform1f(uAspect, w / h);
      gl.uniform1f(uDpr, dpr);
      const grid = buildGrid(w / h, spacing);
      gl.bufferData(gl.ARRAY_BUFFER, grid, gl.STATIC_DRAW);
      count = grid.length / 2;
    };

    const tilt = { x: 0, y: 0, tx: 0, ty: 0 };
    const draw = () => {
      gl.uniform1f(uTime, time);
      gl.uniform2f(uTilt, tilt.x, tilt.y);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.POINTS, 0, count);
    };

    const ro = new ResizeObserver(() => {
      resize();
      if (reduced) draw();
    });
    ro.observe(canvas);
    resize();
    draw();
    if (reduced) return () => ro.disconnect();

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      tilt.tx = (e.clientX / window.innerWidth - 0.5) * 2 * MAX_YAW;
      tilt.ty = (e.clientY / window.innerHeight - 0.5) * -2 * MAX_PITCH;
    };
    window.addEventListener("pointermove", onMove);

    let raf = 0, last = performance.now();
    const loop = (now: number) => {
      time += Math.min(now - last, 50) / 1000;
      last = now;
      tilt.x += (tilt.tx - tilt.x) * 0.04;
      tilt.y += (tilt.ty - tilt.y) * 0.04;
      draw();
      raf = requestAnimationFrame(loop);
    };
    const onVis = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) {
        last = performance.now();
        raf = requestAnimationFrame(loop);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    onVis();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", onVis);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
    };
  }, []);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      className="absolute inset-0 w-full h-full pointer-events-none z-0 [mask-image:linear-gradient(to_bottom,transparent_45%,black_75%)]"
    />
  );
}
