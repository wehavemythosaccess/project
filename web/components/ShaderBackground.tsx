"use client";

import { useEffect, useRef } from "react";

const VERT = `attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}`;

const FRAG = `
precision highp float;
uniform vec2 r;
uniform float t;
uniform vec2 m;
uniform float k;
uniform float intro;
uniform sampler2D tx;
uniform sampler2D tr;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){
  vec2 i=floor(p),f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);
}
float fbm(vec2 p){
  float v=0.,a=.5;
  for(int i=0;i<4;i++){v+=a*noise(p);p*=2.;a*=.5;}
  return v;
}
void main(){
  float aspect=r.x/r.y;
  vec2 uv=gl_FragCoord.xy/r;
  vec2 p=uv;
  p.x*=aspect;

  // Cursor trail: blue is its intensity, red/green the direction the cursor moved in.
  vec3 wake=texture2D(tr,uv).rgb;
  float trail=wake.b;
  vec2 push=(wake.rg-127./255.)*2.;

  // Flowing background.
  vec2 mm=vec2(m.x*aspect,m.y);
  vec2 bp=p+(p-mm)*.4*exp(-length(p-mm)*2.2)-push*.3;
  vec2 q=vec2(fbm(bp*.7+t*.04),fbm(bp*.7+vec2(5.2,1.3)-t*.03));
  float f=fbm(bp*.6+q*1.9+t*.015)+trail*.16;
  float band=smoothstep(.36,.68,f);
  vec3 dark=vec3(.004,.035,.042);
  vec3 c=dark*(.35+.65*k)+(vec3(.60,.68,.67)-dark)*band*max(k,trail*.7);
  float grain=hash(gl_FragCoord.xy+fract(t)*91.7)-.5;
  c+=grain*.15*(.35+.65*k);

  // Lettering: smeared and blurred where the trail passes, rough at the edges.
  vec2 wobble=vec2(noise(p*5.+t*.35),noise(p*5.+9.-t*.35))-.5;
  vec2 rough=vec2(noise(gl_FragCoord.xy*.06),noise(gl_FragCoord.xy*.06+31.))-.5;
  vec2 duv=uv-push*vec2(.1,.1*aspect)+wobble*trail*.035+rough*.0016;
  float radius=trail*.016+(1.-intro)*.035;
  float ink=texture2D(tx,duv).a;
  for(int i=0;i<8;i++){
    float ang=float(i)*.785398;
    ink+=texture2D(tx,duv+vec2(cos(ang),sin(ang)*aspect)*radius).a;
  }
  ink=ink/9.*intro;
  c=mix(c,vec3(.93+grain*.3),ink);

  gl_FragColor=vec4(c,1.);
}`;

const DIM = 0.2;
/** How long a stroke of the cursor trail stays visible, in ms. */
const TRAIL_LIFE = 1700;
const TRAIL_SCALE = 1 / 8;
const INTRO_MS = 1800;

interface TrailPoint {
  x: number;
  y: number;
  at: number;
  strength: number;
}

/**
 * Background behind the whole page: a grainy flowing field, strongest in the
 * first and last screen. Elements with the class `ink` (the wordmarks) are
 * painted inside it, so the trail the cursor leaves can smear and blur them.
 */
export default function ShaderBackground() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const gl = canvas?.getContext("webgl", { antialias: false });
    const text = document.createElement("canvas");
    const trail = document.createElement("canvas");
    const textCtx = text.getContext("2d");
    const trailCtx = trail.getContext("2d");
    if (!canvas || !gl || !textCtx || !trailCtx) return;

    const program = gl.createProgram();
    for (const [type, src] of [
      [gl.VERTEX_SHADER, VERT],
      [gl.FRAGMENT_SHADER, FRAG],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(program, "a");
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    const uR = uniform("r");
    const uT = uniform("t");
    const uM = uniform("m");
    const uK = uniform("k");
    const uIntro = uniform("intro");

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    const makeTexture = (unit: number, name: string) => {
      const texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.uniform1i(uniform(name), unit);
    };
    makeTexture(0, "tx");
    makeTexture(1, "tr");
    const upload = (unit: number, source: HTMLCanvasElement) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    };

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const inks = [...document.querySelectorAll<HTMLElement>(".ink")];
    const target = { x: 0.5, y: 0.5 };
    const mouse = { x: 0.5, y: 0.5 };
    const points: TrailPoint[] = [];
    let scale = 1;
    let frame = 0;
    let textKey = "";
    let readyAt = 0;

    const resize = () => {
      scale = Math.min(window.devicePixelRatio, 1.5);
      canvas.width = text.width = Math.round(canvas.clientWidth * scale);
      canvas.height = text.height = Math.round(canvas.clientHeight * scale);
      trail.width = Math.ceil(canvas.clientWidth * TRAIL_SCALE);
      trail.height = Math.ceil(canvas.clientHeight * TRAIL_SCALE);
      gl.viewport(0, 0, canvas.width, canvas.height);
      textKey = "";
    };

    // Paints the `ink` elements where they currently sit in the viewport.
    const drawText = () => {
      const key = `${window.scrollY}|${canvas.width}|${canvas.height}|${document.fonts.status}`;
      if (key === textKey) return;
      textKey = key;
      textCtx.clearRect(0, 0, text.width, text.height);
      textCtx.fillStyle = "#fff";
      textCtx.textAlign = "center";
      textCtx.textBaseline = "alphabetic";
      for (const el of inks) {
        const box = el.getBoundingClientRect();
        if (box.bottom < 0 || box.top > window.innerHeight) continue;
        const style = getComputedStyle(el);
        const content = el.textContent ?? "";
        textCtx.font = `${style.fontWeight} ${parseFloat(style.fontSize) * scale}px ${style.fontFamily}`;
        textCtx.letterSpacing = `${(parseFloat(style.letterSpacing) || 0) * scale}px`;
        const label = style.textTransform === "uppercase" ? content.toUpperCase() : content;
        const metrics = textCtx.measureText(label);
        const middle = (box.top + box.height / 2) * scale;
        const baseline =
          middle + (metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2;
        textCtx.fillText(label, (box.left + box.width / 2) * scale, baseline);
      }
      upload(0, text);
    };

    // Redraws the trail from the recent pointer path; older strokes fade out.
    const drawTrail = (now: number) => {
      while (points.length > 0 && now - points[0].at > TRAIL_LIFE) points.shift();
      trailCtx.globalCompositeOperation = "source-over";
      // Neutral: no direction (red/green at the midpoint), no intensity (blue 0).
      trailCtx.fillStyle = "rgb(127,127,0)";
      trailCtx.fillRect(0, 0, trail.width, trail.height);
      trailCtx.lineCap = "round";
      const width = trail.width * 0.085;
      trailCtx.lineWidth = width;
      trailCtx.shadowBlur = width;
      for (let i = 1; i < points.length; i++) {
        const from = points[i - 1];
        const to = points[i];
        const age = 1 - (now - to.at) / TRAIL_LIFE;
        const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
        // Texture rows are flipped on upload, so "up" on screen is positive green.
        const red = Math.round(127 + (127 * (to.x - from.x)) / length);
        const green = Math.round(127 - (127 * (to.y - from.y)) / length);
        trailCtx.shadowColor = `rgb(${red},${green},255)`;
        trailCtx.strokeStyle = `rgba(${red},${green},255,${age * age * to.strength})`;
        trailCtx.beginPath();
        trailCtx.moveTo(from.x * trail.width, from.y * trail.height);
        trailCtx.lineTo(to.x * trail.width, to.y * trail.height);
        trailCtx.stroke();
      }
      upload(1, trail);
    };

    const strength = () => {
      const vh = window.innerHeight;
      const fromTop = 1 - window.scrollY / (vh * 0.9);
      const fromBottom =
        1 - (document.documentElement.scrollHeight - window.scrollY - vh) / (vh * 0.9);
      return Math.min(1, Math.max(DIM, fromTop, fromBottom));
    };

    const draw = (now: number) => {
      if (!readyAt && "ready" in document.documentElement.dataset) readyAt = now;
      mouse.x += (target.x - mouse.x) * 0.05;
      mouse.y += (target.y - mouse.y) * 0.05;
      drawText();
      drawTrail(now);
      const intro = readyAt ? Math.min((now - readyAt) / INTRO_MS, 1) : 0;
      gl.uniform2f(uR, canvas.width, canvas.height);
      gl.uniform1f(uT, now / 1000);
      gl.uniform2f(uM, mouse.x, mouse.y);
      gl.uniform1f(uK, strength());
      gl.uniform1f(uIntro, still ? 1 : 1 - Math.pow(1 - intro, 3));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (!still) frame = requestAnimationFrame(draw);
    };

    const onMove = (e: PointerEvent) => {
      const x = e.clientX / window.innerWidth;
      const y = e.clientY / window.innerHeight;
      const last = points[points.length - 1];
      const distance = last ? Math.hypot(x - last.x, y - last.y) : 0;
      // Faster movement leaves a stronger trace.
      points.push({ x, y, at: performance.now(), strength: Math.min(1, 0.25 + distance * 14) });
      if (points.length > 120) points.shift();
      target.x = x;
      target.y = 1 - y;
    };
    const redraw = () => {
      if (still) frame = requestAnimationFrame(draw);
    };

    resize();
    document.documentElement.dataset.ink = "";
    document.fonts.ready.then(() => {
      textKey = "";
      redraw();
    });
    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("scroll", redraw, { passive: true });
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      delete document.documentElement.dataset.ink;
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("scroll", redraw);
    };
  }, []);

  return <canvas ref={ref} className="shader" aria-hidden />;
}
