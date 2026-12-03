"use client";

import { useEffect, useRef } from "react";

const VERT = `attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}`;

const FRAG = `
precision highp float;
uniform vec2 r;
uniform float t;
uniform vec2 m;
uniform float k;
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
  vec2 p=gl_FragCoord.xy/r;
  p.x*=aspect;
  vec2 mm=vec2(m.x*aspect,m.y);
  float d=length(p-mm);
  p+=(p-mm)*.4*exp(-d*2.2);
  vec2 q=vec2(fbm(p*.7+t*.04),fbm(p*.7+vec2(5.2,1.3)-t*.03));
  float f=fbm(p*.6+q*1.9+t*.015);
  float band=smoothstep(.36,.68,f);
  vec3 dark=vec3(.004,.035,.042);
  vec3 c=dark*(.35+.65*k)+(vec3(.60,.68,.67)-dark)*band*k;
  c+=(hash(gl_FragCoord.xy+fract(t)*91.7)-.5)*.15*(.35+.65*k);
  gl_FragColor=vec4(c,1.);
}`;

const DIM = 0.2;

/**
 * Grainy, slowly flowing background behind the whole page. It bends around the
 * pointer, is at full strength in the first and last screen, and dims in between.
 */
export default function ShaderBackground() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const gl = canvas?.getContext("webgl", { antialias: false });
    if (!canvas || !gl) return;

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
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(program, "a");
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    const uR = gl.getUniformLocation(program, "r");
    const uT = gl.getUniformLocation(program, "t");
    const uM = gl.getUniformLocation(program, "m");
    const uK = gl.getUniformLocation(program, "k");

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const target = { x: 0.5, y: 0.5 };
    const mouse = { x: 0.5, y: 0.5 };
    let frame = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio, 1.5);
      canvas.width = canvas.clientWidth * dpr;
      canvas.height = canvas.clientHeight * dpr;
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    const strength = () => {
      const vh = window.innerHeight;
      const fromTop = 1 - window.scrollY / (vh * 0.9);
      const fromBottom =
        1 - (document.documentElement.scrollHeight - window.scrollY - vh) / (vh * 0.9);
      return Math.min(1, Math.max(DIM, fromTop, fromBottom));
    };
    const draw = (now: number) => {
      mouse.x += (target.x - mouse.x) * 0.05;
      mouse.y += (target.y - mouse.y) * 0.05;
      gl.uniform2f(uR, canvas.width, canvas.height);
      gl.uniform1f(uT, now / 1000);
      gl.uniform2f(uM, mouse.x, mouse.y);
      gl.uniform1f(uK, strength());
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (!still) frame = requestAnimationFrame(draw);
    };
    const onMove = (e: PointerEvent) => {
      target.x = e.clientX / window.innerWidth;
      target.y = 1 - e.clientY / window.innerHeight;
    };
    const redraw = () => {
      if (still) frame = requestAnimationFrame(draw);
    };

    resize();
    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("scroll", redraw, { passive: true });
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("scroll", redraw);
    };
  }, []);

  return <canvas ref={ref} className="shader" aria-hidden />;
}
