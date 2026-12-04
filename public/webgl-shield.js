'use strict';
// WebGL「戰情拓撲防護網」背景（純原生 WebGL，無外部套件）。由 motion-core.js 的單一時鐘呼叫 ShieldGL.render(time, state)。
// 顏色刻意混入頁面底色，維持文字對比；緊張度／風險升高時網格加快並浮現琥珀到警戒紅的脈衝，邊緣加細微色散。
// 瀏覽器（含無頭 Chrome）拿不到 WebGL 時，安靜改用 style.css 的 CSS 漸層背景，不拋錯、不寫 console.error。
(function () {
  const VERT = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
  const FRAG = `precision mediump float;
uniform float uTime,uScroll,uVelocity,uTension,uRiskLevel,uAudioEnergy,uShockwave;
uniform vec2 uResolution,uPointer;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),u.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),u.x),u.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<4;i++){v+=a*noise(p);p*=2.03;a*=.5;}return v;}
vec3 field(vec2 uv,float heat,float aspect){
  vec2 c=uv-.5;
  vec2 p=vec2(uv.x*aspect,uv.y)*2.4;
  p+=c*uVelocity*1.4;                        /* 快速捲動時的 Z 軸穿梭扭曲 */
  p.y+=uScroll*.0005;
  float t=uTime*(.045+.22*heat);
  float h=fbm(p+vec2(t,-t*.7))+.35*fbm(p*2.2-t+uAudioEnergy*1.5);
  float lines=abs(fract(h*(6.+7.*heat))-.5);
  float line=smoothstep(.07,.0,lines);
  vec3 base=vec3(.914,.937,.953);
  vec3 navy=vec3(.055,.165,.239),teal=vec3(.071,.529,.498);
  vec3 amber=vec3(.961,.647,.141),red=vec3(.690,.227,.180);
  vec3 lineCol=mix(teal,navy,clamp(h,0.,1.));
  vec3 hot=mix(amber,red,smoothstep(.55,1.,heat));
  float pulse=(.5+.5*sin(uTime*(1.5+4.5*heat)-length(c)*11.))*smoothstep(.2,1.,heat)*smoothstep(.42,.72,fbm(p*.8+t));
  lineCol=mix(lineCol,hot,pulse);
  float strength=.17+.13*heat+.12*uAudioEnergy;
  vec3 col=mix(base,lineCol,line*strength);
  col=mix(col,mix(teal,hot,heat*.85),(.03+.06*heat)*h);
  float pg=smoothstep(.42,0.,distance(vec2(uv.x*aspect,uv.y),vec2(uPointer.x*aspect,uPointer.y)));
  col=mix(col,teal,pg*.06);
  float r=length(vec2(c.x*aspect,c.y));
  float ring=smoothstep(.035,0.,abs(r-(1.-uShockwave)*1.15))*uShockwave;
  col=mix(col,mix(teal,hot,max(heat,.3)),ring*.55);
  return col;
}
void main(){
  vec2 uv=gl_FragCoord.xy/uResolution;
  float aspect=uResolution.x/uResolution.y;
  float heat=clamp(max(uTension,uRiskLevel),0.,1.);
  vec2 d=uv-.5;
  float ca=(.0015+.007*heat)*dot(d,d)*4.;     /* 邊緣色散 */
  vec3 col;
  if(heat>.08){col.r=field(uv+d*ca,heat,aspect).r;col.g=field(uv,heat,aspect).g;col.b=field(uv-d*ca,heat,aspect).b;}
  else col=field(uv,heat,aspect);
  gl_FragColor=vec4(col,1.);
}`;

  function init() {
    try {
      const canvas = document.createElement('canvas');
      canvas.id = 'shield-webgl-bg';
      canvas.setAttribute('aria-hidden', 'true');
      const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: false })
        || canvas.getContext('webgl', { antialias: false, alpha: false })
        || null;
      if (!gl) { document.documentElement.classList.add('gl-off'); return; }
      const compile = (type, src) => {
        const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
        return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
      };
      const vs = compile(gl.VERTEX_SHADER, VERT); const fs = compile(gl.FRAGMENT_SHADER, FRAG);
      if (!vs || !fs) { document.documentElement.classList.add('gl-off'); return; }
      const prog = gl.createProgram(); gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { document.documentElement.classList.add('gl-off'); return; }
      gl.useProgram(prog);
      const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      const U = {};
      for (const n of ['uTime', 'uResolution', 'uScroll', 'uVelocity', 'uTension', 'uRiskLevel', 'uAudioEnergy', 'uShockwave', 'uPointer']) U[n] = gl.getUniformLocation(prog, n);

      const SCALE = 0.55; // 背景不需要全解析度，省 GPU
      let w = 0; let h = 0;
      const resize = () => {
        const dpr = Math.min(window.devicePixelRatio || 1, 2) * SCALE;
        w = Math.max(1, Math.round(window.innerWidth * dpr)); h = Math.max(1, Math.round(window.innerHeight * dpr));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
      };
      resize();
      window.addEventListener('resize', resize, { passive: true });
      document.body.prepend(canvas);
      document.documentElement.classList.add('gl-on');

      let lost = false; let frame = 0;
      canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; document.documentElement.classList.add('gl-off'); });
      const st0 = { scroll: 0, velocity: 0, tension: 0, riskLevel: 0, audioEnergy: 0, shockwave: 0, pointerX: 0.5, pointerY: 0.5 };
      function render(time, state) {
        if (lost || document.hidden) return;
        frame += 1;
        const s = state || (window.ShieldMotion && window.ShieldMotion.state) || st0;
        const busy = s.tension > 0.05 || s.riskLevel > 0.05 || s.audioEnergy > 0.02 || s.shockwave > 0.001 || Math.abs(s.velocity) > 0.01;
        if (!busy && frame % 2) return; // 平靜時隔幀畫，省電
        gl.uniform1f(U.uTime, time || 0);
        gl.uniform2f(U.uResolution, w, h);
        gl.uniform1f(U.uScroll, s.scroll || 0);
        gl.uniform1f(U.uVelocity, s.velocity || 0);
        gl.uniform1f(U.uTension, s.tension || 0);
        gl.uniform1f(U.uRiskLevel, s.riskLevel || 0);
        gl.uniform1f(U.uAudioEnergy, s.audioEnergy || 0);
        gl.uniform1f(U.uShockwave, s.shockwave || 0);
        gl.uniform2f(U.uPointer, s.pointerX ?? 0.5, s.pointerY ?? 0.5);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      window.ShieldGL = { render, canvas };
      render(0);
      window.dispatchEvent(new CustomEvent('shield:gl-ready'));
    } catch {
      document.documentElement.classList.add('gl-off');
    }
  }
  if (document.body) init(); else document.addEventListener('DOMContentLoaded', init);
})();
