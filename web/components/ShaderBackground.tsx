"use client";

import { Flowmap, Mesh, Program, Renderer, Texture, Triangle, Vec2 } from "ogl";
import { useEffect, useRef } from "react";

const VERT = /* glsl */ `
attribute vec2 uv;
attribute vec2 position;
varying vec2 vUv;
void main(){vUv=uv;gl_Position=vec4(position,0.,1.);}`;

const FRAG = /* glsl */ `
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform float uK;
uniform float uIntro;
uniform sampler2D tText;
uniform sampler2D tFlow;
varying vec2 vUv;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){
  vec2 i=floor(p),f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);
}
float fbm(vec2 p){
  float v=0.,a=.5;
  for(int i=0;i<3;i++){v+=a*noise(p);p*=2.;a*=.5;}
  return v;
}
float fbm2(vec2 p){return .5*noise(p)+.25*noise(p*2.);}
void main(){
  float aspect=uRes.x/uRes.y;

  // Flowmap: xy is the velocity the cursor left behind here, z how strong it still is.
  vec3 flow=texture2D(tFlow,vUv).rgb;
  vec2 drag=clamp(flow.xy,-2.,2.)*.045;
  float wake=clamp(flow.z,0.,1.);

  // Flowing background, dragged along by the cursor's wake.
  vec2 p=(vUv-drag*2.)*vec2(aspect,1.);
  vec2 q=vec2(fbm2(p*.7+uTime*.04),fbm2(p*.7+vec2(5.2,1.3)-uTime*.03))*1.15;
  float f=fbm(p*.6+q*1.9+uTime*.015)+wake*.12;
  float band=smoothstep(.36,.68,f);
  vec3 dark=vec3(.004,.035,.042);
  vec3 c=dark*(.35+.65*uK)+(vec3(.60,.68,.67)-dark)*band*max(uK,wake*.6);
  float grain=hash(gl_FragCoord.xy+fract(uTime)*91.7)-.5;
  c+=grain*.15*(.35+.65*uK);

  // Lettering: dragged and blurred by the wake, slightly rough at the edges.
  vec2 rough=vec2(noise(gl_FragCoord.xy*.06),noise(gl_FragCoord.xy*.06+31.))-.5;
  vec2 uv=vUv-drag+rough*.0016;
  vec2 radius=vec2(1.,aspect)*(wake*.012+(1.-uIntro)*.035);
  float ink=texture2D(tText,uv).a*2.
    +texture2D(tText,uv+radius*vec2(1.,0.)).a
    +texture2D(tText,uv-radius*vec2(1.,0.)).a
    +texture2D(tText,uv+radius*vec2(0.,1.)).a
    +texture2D(tText,uv-radius*vec2(0.,1.)).a;
  ink=ink/6.*uIntro;
  c=mix(c,vec3(.93+grain*.3),ink);

  gl_FragColor=vec4(c,1.);
}`;

const DIM = 0.2;
const INTRO_MS = 1800;
// The field is soft and grainy, so device pixels buy nothing here and cost a lot.
const MAX_DPR = 1;
// The field is a function of time and drifts slowly. For its first 30 seconds it is almost
// all dark, so the page would open on a black hero. From 80 s on, a quarter to a half of the
// screen is lit for the next minute, on wide and on phone screens alike.
const TIME_OFFSET = 80;

/**
 * Background behind the whole page: a grainy flowing field, strongest in the
 * first and last screen. Elements with the class `ink` (the wordmarks) are
 * painted inside it. An OGL flowmap records the wake the cursor leaves, and
 * that wake drags and blurs both the lettering and the background.
 */
export default function ShaderBackground() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const text = document.createElement("canvas");
    const textCtx = text.getContext("2d");
    if (!canvas || !textCtx) return;

    let renderer: Renderer;
    try {
      renderer = new Renderer({
        canvas,
        dpr: Math.min(window.devicePixelRatio, MAX_DPR),
        alpha: false,
        antialias: false,
        depth: false,
      });
    } catch {
      return; // No WebGL: the DOM wordmarks stay visible.
    }
    const gl = renderer.gl;
    const flowmap = new Flowmap(gl, { falloff: 0.32, dissipation: 0.955, alpha: 0.7 });
    const textTexture = new Texture(gl, { image: text, generateMipmaps: false });
    const resolution = new Vec2();
    const program = new Program(gl, {
      vertex: VERT,
      fragment: FRAG,
      uniforms: {
        uRes: { value: resolution },
        uTime: { value: 0 },
        uK: { value: 1 },
        uIntro: { value: 0 },
        tText: { value: textTexture },
        tFlow: flowmap.uniform,
      },
      depthTest: false,
    });
    const mesh = new Mesh(gl, { geometry: new Triangle(gl), program });

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const inks = [...document.querySelectorAll<HTMLElement>(".ink")];
    // Painted left of the text of an `ink` element that has `data-mark`.
    const mark = new Image();
    mark.onload = () => redraw();
    mark.src = "/brand/mark.svg";
    const mouse = new Vec2(-1);
    const velocity = new Vec2();
    const lastMouse = new Vec2();
    let moved = false;
    let lastMoveAt = 0;
    let frame = 0;
    let textKey = "";
    let readyAt = 0;
    // The intro waits for the wordmark's font and the mark, so the lettering it reveals is final.
    let assetsReady = false;

    const resize = () => {
      renderer.setSize(window.innerWidth, window.innerHeight);
      text.width = gl.canvas.width;
      text.height = gl.canvas.height;
      resolution.set(gl.canvas.width, gl.canvas.height);
      flowmap.aspect = window.innerWidth / window.innerHeight;
      textKey = "";
    };

    // Paints the `ink` elements where they currently sit; uploads only on change.
    const drawText = () => {
      // Keyed on where the text sits, so scrolling under a pinned hero costs nothing.
      const boxes = inks.map((el) => {
        const b = el.getBoundingClientRect();
        return `${Math.round(b.left)},${Math.round(b.top)},${Math.round(b.width)}`;
      });
      const key = `${boxes.join(";")}|${text.width}|${text.height}|${document.fonts.status}|${mark.naturalWidth}`;
      if (key === textKey) return;
      textKey = key;
      const scale = renderer.dpr;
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
        const centre = (box.left + box.width / 2) * scale;
        if (!("mark" in el.dataset) || !mark.naturalWidth) {
          textCtx.fillText(label, centre, baseline);
          continue;
        }
        // The brand mark sits left of the word, as tall as a capital.
        // Mark and word together shrink to the width the word had alone.
        const rest = label;
        const height = textCtx.measureText("H").actualBoundingBoxAscent;
        const width = (height * mark.naturalWidth) / mark.naturalHeight;
        const gap = height * 0.22;
        const total = width + gap + metrics.width;
        const fit = Math.min(1, metrics.width / total);
        textCtx.save();
        textCtx.translate(centre, baseline);
        textCtx.scale(fit, fit);
        textCtx.textAlign = "left";
        textCtx.drawImage(mark, -total / 2, -height, width, height);
        textCtx.fillText(rest, -total / 2 + width + gap, 0);
        textCtx.restore();
      }
      textTexture.needsUpdate = true;
    };

    const strength = () => {
      const vh = window.innerHeight;
      const fromTop = 1 - window.scrollY / (vh * 0.9);
      const fromBottom =
        1 - (document.documentElement.scrollHeight - window.scrollY - vh) / (vh * 0.9);
      return Math.min(1, Math.max(DIM, fromTop, fromBottom));
    };

    // The light page covers the hero after one screen; nothing of the shader is visible then.
    const covered = () => window.scrollY >= window.innerHeight;
    let running = true;

    const draw = (now: number) => {
      if (covered()) {
        running = false;
        return;
      }
      running = true;
      if (!readyAt && assetsReady && "ready" in document.documentElement.dataset) readyAt = now;
      drawText();

      // Feed the cursor into the flowmap; with no movement the wake just dissipates.
      if (!moved) {
        mouse.set(-1);
        velocity.set(0);
      }
      moved = false;
      flowmap.mouse.copy(mouse);
      flowmap.velocity.lerp(velocity, velocity.len() ? 0.5 : 0.1);
      flowmap.update();

      const intro = readyAt ? Math.min((now - readyAt) / INTRO_MS, 1) : 0;
      program.uniforms.uTime.value = now / 1000 + TIME_OFFSET;
      program.uniforms.uK.value = strength();
      program.uniforms.uIntro.value = still ? 1 : 1 - Math.pow(1 - intro, 3);
      renderer.render({ scene: mesh });
      if (!still) frame = requestAnimationFrame(draw);
    };

    const onMove = (e: PointerEvent) => {
      const now = performance.now();
      mouse.set(e.clientX / window.innerWidth, 1 - e.clientY / window.innerHeight);
      if (lastMoveAt) {
        const elapsed = Math.max(14, now - lastMoveAt);
        velocity.set((e.clientX - lastMouse.x) / elapsed, (e.clientY - lastMouse.y) / elapsed);
        moved = true;
      }
      lastMouse.set(e.clientX, e.clientY);
      lastMoveAt = now;
    };
    const redraw = () => {
      if (still || (!running && !covered())) {
        running = true;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(draw);
      }
    };

    resize();
    document.documentElement.dataset.ink = "";
    document.fonts.ready.then(() => {
      textKey = "";
      redraw();
    });
    const settle = () => {
      if (assetsReady) return;
      assetsReady = true;
      textKey = "";
      redraw();
    };
    Promise.all([
      ...inks.map((el) => {
        const style = getComputedStyle(el);
        return document.fonts.load(`${style.fontWeight} ${style.fontSize} ${style.fontFamily}`, el.textContent ?? "");
      }),
      mark.decode().catch(() => undefined),
    ]).then(settle, settle);
    // A font or image that never arrives must not keep the hero dark.
    const giveUp = window.setTimeout(settle, 2000);
    window.addEventListener("resize", resize);
    if (!still) window.addEventListener("pointermove", onMove);
    window.addEventListener("scroll", redraw, { passive: true });
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(giveUp);
      delete document.documentElement.dataset.ink;
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("scroll", redraw);
    };
  }, []);

  return <canvas ref={ref} className="shader" aria-hidden />;
}
