"use strict";
/* Bağımlılıksız WebGL görünümü. Derinlik tamponu sayesinde iç içe duran parçalar
   doğru sırayla görünür; kesit düzlemi piksel düzeyinde çalışır.
   Kullanım: const view = createView(canvas, { onPick, onDraw }); WebGL yoksa null döner. */
function createView(canvas, { onPick = () => {}, onDraw = () => {} } = {}){
  const TAU = Math.PI*2, FOV = 35*Math.PI/180;
  const gl = canvas.getContext("webgl", { antialias:true, alpha:false });
  if (!gl) return null;

  const cam = { yaw:0, pitch:0, dist:1000, target:[0,0,0] };
  const opt = { cut:1, alpha:1, wire:true, step:Infinity, selected:-1 };
  let container = { shape:"box", p:[1,1,1] }, size = [1,1,1], pieces = [], matrix = null, queued = false;
  let faceProg, lineProg, buffers, pickTarget;

  /* ---------- küçük vektör/matris yardımcıları (sütun öncelikli) ---------- */
  const sub = (a,b) => a.map((v,i) => v-b[i]), dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const cross = (a,b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  const norm = v => { const l = Math.hypot(...v) || 1; return v.map(x => x/l); };
  const rgb = h => { const n = parseInt(h.slice(1), 16); return [(n>>16&255)/255, (n>>8&255)/255, (n&255)/255]; };
  const mul = (a,b) => Float32Array.from({ length:16 }, (_, i) => [0,1,2,3].reduce((s,k) => s+a[k*4+i%4]*b[(i>>2)*4+k], 0));

  /* ---------- gölgelendiriciler ---------- */
  const FACE_VS = `
    attribute vec3 aPos, aNormal, aColor; attribute float aId;
    uniform mat4 uMatrix; varying vec3 vNormal, vColor, vPos; varying float vId;
    void main(){ vNormal=aNormal; vColor=aColor; vPos=aPos; vId=aId; gl_Position=uMatrix*vec4(aPos,1.); }`;
  const FACE_FS = `
    precision highp float;
    uniform vec3 uEye; uniform float uCut, uAlpha, uSelected; uniform bool uPick;
    varying vec3 vNormal, vColor, vPos; varying float vId;
    void main(){
      if(vPos.z>uCut) discard;
      if(uPick){ float n=floor(vId+1.5); gl_FragColor=vec4(mod(n,256.)/255.,floor(n/256.)/255.,0.,1.); return; }
      vec3 color=vColor; bool chosen=abs(vId-uSelected)<.5;
      if(chosen) color=mix(color,vec3(1.),.45);
      if(!gl_FrontFacing){ gl_FragColor=vec4(color*.55,uAlpha); return; }   // kesitten görünen iç yüzey
      vec3 n=normalize(vNormal), e=normalize(uEye-vPos);
      float light=.42+.42*max(0.,dot(n,normalize(vec3(.45,.3,.84))))+.22*max(0.,dot(n,e));
      gl_FragColor=vec4(color*light,chosen?max(uAlpha,.9):uAlpha);
    }`;
  const LINE_VS = `
    attribute vec3 aPos; uniform mat4 uMatrix; varying float vZ;
    void main(){ vZ=aPos.z; gl_Position=uMatrix*vec4(aPos,1.); gl_Position.z-=.0004*gl_Position.w; }`;
  const LINE_FS = `
    precision highp float; uniform vec4 uColor; uniform float uCut; varying float vZ;
    void main(){ if(vZ>uCut) discard; gl_FragColor=uColor; }`;

  function program(vs, fs){
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]){
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    const at = {}, un = {};
    for (const m of vs.matchAll(/attribute \w+ ([^;]+);/g)) for (const n of m[1].split(",")) at[n.trim()] = gl.getAttribLocation(p, n.trim());
    for (const m of (vs+fs).matchAll(/uniform \w+ ([^;]+);/g)) for (const n of m[1].split(",")) un[n.trim()] = gl.getUniformLocation(p, n.trim());
    return { p, at, un };
  }
  function init(){
    faceProg = program(FACE_VS, FACE_FS); lineProg = program(LINE_VS, LINE_FS);
    buffers = { face:gl.createBuffer(), edge:gl.createBuffer(), frame:gl.createBuffer() };
    pickTarget = null;
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2);   // eğik yüzeylerde kenar çizgileri kesilmesin
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0.043, 0.063, 0.125, 1);
  }

  /* ---------- geometri: üçgenler dışa bakar, kenarlar yalnızca gerçek ayrıtlardır ---------- */
  function mesh(shape, p, seg){
    const F = [], E = [];                                    // F: [nokta, normal]… · E: nokta…
    const quad = (a,b,c,d,na,nb = na,nc = nb,nd = na) => F.push([a,na],[b,nb],[c,nc],[a,na],[c,nc],[d,nd]);
    if (shape === "box"){
      const h = p.map(v => v/2);
      for (let a = 0; a < 3; a++) for (const s of [-1,1]){
        const u = (a+1)%3, v = (a+2)%3, n = [0,0,0]; n[a] = s;
        const c = [[-1,-1],[1,-1],[1,1],[-1,1]].map(([i,j]) => { const q = [0,0,0]; q[a] = s*h[a]; q[u] = i*h[u]; q[v] = j*h[v]; return q; });
        if (s < 0) c.reverse();
        quad(...c, n);
        if (a < 2) c.forEach((q, i) => { const w = c[(i+1)%4]; if (a === 0 || q[0] !== w[0]) E.push(q, w); });
      }
      return { F, E };
    }
    const ring = (r, z) => Array.from({ length:seg+1 }, (_, i) => { const t = (i%seg)/seg*TAU; return [r*Math.cos(t), r*Math.sin(t), z]; });
    const out = q => norm([q[0], q[1], 0]), neg = v => v.map(x => -x);
    if (shape === "sphere"){
      const R = p[0]/2, m = Math.max(4, seg >> 1);
      const rows = Array.from({ length:m+1 }, (_, i) => ring(R*Math.sin(i/m*Math.PI), R*Math.cos(i/m*Math.PI)));
      for (let i = 0; i < m; i++) for (let s = 0; s < seg; s++){
        const q = [rows[i][s], rows[i+1][s], rows[i+1][s+1], rows[i][s+1]];
        quad(...q, ...q.map(norm));
      }
      for (let s = 0; s < seg; s++) if (!(m%2)) E.push(rows[m/2][s], rows[m/2][s+1]);
      return { F, E };
    }
    const tube = shape === "tube", h = (tube ? p[2] : p[1])/2, R = p[0]/2, r = tube ? p[1]/2 : 0;
    const bot = ring(R, -h), top = ring(shape === "cone" ? 0 : R, h), up = [0,0,1], down = [0,0,-1];
    const slope = shape === "cone" ? R/(2*h) : 0, side = q => norm([...out(q).slice(0,2), slope]);
    const inB = ring(r, -h), inT = ring(r, h);
    for (let s = 0; s < seg; s++){
      const n0 = side(bot[s]), n1 = side(bot[s+1]);
      quad(bot[s], bot[s+1], top[s+1], top[s], n0, n1, n1, n0);
      E.push(bot[s], bot[s+1]);
      quad(inB[s], inB[s+1], bot[s+1], bot[s], down);
      if (shape === "cone") continue;
      E.push(top[s], top[s+1]);
      quad(top[s], top[s+1], inT[s+1], inT[s], up);
      if (r > 0){
        const a = neg(out(inB[s])), b = neg(out(inB[s+1]));
        quad(inB[s+1], inB[s], inT[s], inT[s+1], b, a, a, b);
        E.push(inB[s], inB[s+1], inT[s], inT[s+1]);
      }
    }
    return { F, E };
  }

  function upload(){
    const seg = pieces.length > 600 ? 12 : pieces.length > 150 ? 20 : 36, cache = new Map();
    const meshes = pieces.map(pl => {
      const k = pl.shape+pl.p; if (!cache.has(k)) cache.set(k, mesh(pl.shape, pl.p, seg)); return cache.get(k);
    });
    const faces = new Float32Array(meshes.reduce((n,m) => n+m.F.length, 0)*10), edges = new Float32Array(meshes.reduce((n,m) => n+m.E.length, 0)*3);
    let f = 0, e = 0;
    pieces.forEach((pl, id) => {
      const R = pl.R, c = rgb(pl.color), rot = (v, i) => R[i][0]*v[0]+R[i][1]*v[1]+R[i][2]*v[2];
      pl.f0 = f/10; pl.e0 = e/3;
      for (const [q, n] of meshes[id].F){
        for (let i = 0; i < 3; i++){ faces[f+i] = rot(q,i)+pl.pos[i]; faces[f+3+i] = rot(n,i); faces[f+6+i] = c[i]; }
        faces[f+9] = id; f += 10;
      }
      for (const q of meshes[id].E) for (let i = 0; i < 3; i++) edges[e++] = rot(q,i)+pl.pos[i];
      pl.f1 = f/10; pl.e1 = e/3;
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.face); gl.bufferData(gl.ARRAY_BUFFER, faces, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.edge); gl.bufferData(gl.ARRAY_BUFFER, edges, gl.STATIC_DRAW);

    // Konteyner çerçevesi
    const wall = [], hz = size[2]/2;
    if (container.shape === "box") wall.push(...mesh("box", container.p, 0).E);
    else for (const r of container.shape === "tube" ? [container.p[0]/2, container.p[1]/2] : [container.p[0]/2]) if (r > 0){
      const at = i => [r*Math.cos(i/64*TAU), r*Math.sin(i/64*TAU)];
      for (let i = 0; i < 64; i++) for (const z of [-hz,hz]) wall.push([...at(i),z], [...at(i+1),z]);
      for (let i = 0; i < 64; i += 8) wall.push([...at(i),-hz], [...at(i),hz]);
    }
    buffers.wall = wall.length;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.frame); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(wall.flat()), gl.STATIC_DRAW);
  }

  /* ---------- kamera ---------- */
  function basis(){
    const cp = Math.cos(cam.pitch), back = [cp*Math.cos(cam.yaw), cp*Math.sin(cam.yaw), Math.sin(cam.pitch)];
    const right = [-Math.sin(cam.yaw), Math.cos(cam.yaw), 0];
    return { back, right, up:cross(back, right), eye:cam.target.map((v,i) => v+back[i]*cam.dist) };
  }
  function updateMatrix(){
    const { back, right, up, eye } = basis(), aspect = canvas.width/canvas.height || 1;
    const reach = Math.hypot(...size)/2 + Math.hypot(...cam.target);
    const near = Math.max(cam.dist/500, cam.dist-reach*1.05), far = cam.dist+reach*1.05, f = 1/Math.tan(FOV/2);
    const proj = [f/aspect,0,0,0, 0,f,0,0, 0,0,(far+near)/(near-far),-1, 0,0,2*far*near/(near-far),0];
    matrix = mul(proj, [right[0],up[0],back[0],0, right[1],up[1],back[1],0, right[2],up[2],back[2],0, -dot(right,eye),-dot(up,eye),-dot(back,eye),1]);
    return eye;
  }
  const PRESETS = { iso:[-0.95,0.5], top:[-Math.PI/2,Math.PI/2], front:[-Math.PI/2,0], side:[0,0] };
  function look(name = "iso"){
    [cam.yaw, cam.pitch] = PRESETS[name];
    const aspect = canvas.clientWidth/canvas.clientHeight || 1;
    cam.target = [0,0,0];
    cam.dist = Math.hypot(...size)/2/Math.sin(FOV/2)/Math.min(1, aspect)*0.96;
    request();
  }

  /* ---------- çizim ---------- */
  function bindFaces(){
    const { at } = faceProg;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.face);
    [["aPos",3,0],["aNormal",3,12],["aColor",3,24],["aId",1,36]].forEach(([n,c,o]) => {
      if (at[n] >= 0){ gl.enableVertexAttribArray(at[n]); gl.vertexAttribPointer(at[n], c, gl.FLOAT, false, 40, o); }
    });
  }
  function lines(buffer, from, count, color, cut){
    if (count <= 0) return;
    for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i);
    gl.useProgram(lineProg.p); gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(lineProg.at.aPos); gl.vertexAttribPointer(lineProg.at.aPos, 3, gl.FLOAT, false, 12, 0);
    gl.uniformMatrix4fv(lineProg.un.uMatrix, false, matrix);
    gl.uniform4fv(lineProg.un.uColor, color); gl.uniform1f(lineProg.un.uCut, cut);
    gl.drawArrays(gl.LINES, from, count);
  }
  const shown = () => Math.min(pieces.length, Math.max(0, opt.step));
  function paint(pick){
    const eye = updateMatrix(), n = shown(), cut = opt.cut >= 1 ? 1e9 : size[2]*(opt.cut-.5), clear = opt.alpha < 1 && !pick;
    gl.viewport(0, 0, canvas.width, canvas.height);
    if (pick) gl.clearColor(0,0,0,0);
    gl.depthMask(true); gl.disable(gl.BLEND); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (pick) gl.clearColor(0.043, 0.063, 0.125, 1);
    if (n){
      const { un } = faceProg;
      gl.useProgram(faceProg.p); bindFaces();
      gl.uniformMatrix4fv(un.uMatrix, false, matrix); gl.uniform3fv(un.uEye, eye);
      gl.uniform1f(un.uCut, cut); gl.uniform1f(un.uAlpha, opt.alpha);
      gl.uniform1f(un.uSelected, opt.selected); gl.uniform1i(un.uPick, pick ? 1 : 0);
      if (!clear) gl.drawArrays(gl.TRIANGLES, 0, pieces[n-1].f1);
      else {                                                  // saydamken parçaları uzaktan yakına çiz
        gl.enable(gl.BLEND); gl.enable(gl.CULL_FACE); gl.depthMask(false);
        const far = pieces.slice(0, n).map(p => [dot(sub(p.pos, eye), sub(p.pos, eye)), p]).sort((a,b) => b[0]-a[0]);
        for (const [, p] of far) for (const side of [gl.FRONT, gl.BACK]){ gl.cullFace(side); gl.drawArrays(gl.TRIANGLES, p.f0, p.f1-p.f0); }
        gl.disable(gl.CULL_FACE); gl.depthMask(true);
      }
    }
    if (pick) return;
    gl.enable(gl.BLEND);
    if (opt.wire && n) lines(buffers.edge, 0, pieces[n-1].e1, [0.02,0.04,0.09,0.75], cut);
    const s = pieces[opt.selected];
    if (s && opt.selected < n) lines(buffers.edge, s.e0, s.e1-s.e0, [1,1,1,1], cut);
    lines(buffers.frame, 0, buffers.wall, [0.5,0.66,0.9,0.75], 1e9);
    onDraw();
  }
  function request(){
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; if (!gl.isContextLost()) paint(false); });
  }
  function resize(){
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(canvas.clientWidth*dpr)), h = Math.max(1, Math.round(canvas.clientHeight*dpr));
    if (canvas.width !== w || canvas.height !== h){ canvas.width = w; canvas.height = h; pickTarget = null; }
    request();
  }
  // Tıklanan parça: kimlikleri renk olarak ekran dışı bir tampona çiz ve tek pikseli oku
  function pickAt(x, y){
    if (gl.isContextLost()) return -1;
    const w = canvas.width, h = canvas.height;
    if (!pickTarget){
      const tex = gl.createTexture(), depth = gl.createRenderbuffer(); pickTarget = gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D, tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, pickTarget);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, pickTarget); paint(true);
    const px = new Uint8Array(4), k = w/canvas.clientWidth;
    gl.readPixels(Math.floor(x*k), h-1-Math.floor(y*k), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return px[0]+px[1]*256-1;
  }

  /* ---------- fare, dokunma, klavye ---------- */
  const pointers = new Map();
  let moved = 0, pinch = 0;
  const orbit = (dx, dy) => { cam.yaw -= dx*0.008; cam.pitch = Math.max(-Math.PI/2, Math.min(Math.PI/2, cam.pitch+dy*0.008)); request(); };
  const pan = (dx, dy) => {
    const { right, up } = basis(), k = 2*cam.dist*Math.tan(FOV/2)/canvas.clientHeight;
    cam.target = cam.target.map((v,i) => v-right[i]*dx*k+up[i]*dy*k); request();
  };
  const zoom = f => { const r = Math.hypot(...size); cam.dist = Math.max(r*0.05, Math.min(r*20, cam.dist*f)); request(); };
  const gap = () => { const [a,b] = [...pointers.values()]; return Math.hypot(a.x-b.x, a.y-b.y); };
  canvas.addEventListener("pointerdown", e => {
    pointers.set(e.pointerId, { x:e.clientX, y:e.clientY, button:e.button });
    canvas.setPointerCapture(e.pointerId); canvas.classList.add("drag");
    if (pointers.size === 1) moved = 0; else { moved = 99; pinch = gap(); }
  });
  canvas.addEventListener("pointermove", e => {
    const p = pointers.get(e.pointerId); if (!p) return;
    const dx = e.clientX-p.x, dy = e.clientY-p.y; p.x = e.clientX; p.y = e.clientY; moved += Math.abs(dx)+Math.abs(dy);
    if (pointers.size === 2){ const g = gap(); if (g && pinch) zoom(pinch/g); pinch = g; pan(dx/2, dy/2); }
    else if (p.button === 2 || e.shiftKey) pan(dx, dy);
    else orbit(dx, dy);
  });
  const release = e => {
    const p = pointers.get(e.pointerId); pointers.delete(e.pointerId);
    if (!pointers.size) canvas.classList.remove("drag");
    if (p && e.type === "pointerup" && moved < 5 && p.button === 0){ const r = canvas.getBoundingClientRect(); onPick(pickAt(e.clientX-r.left, e.clientY-r.top)); }
  };
  canvas.addEventListener("pointerup", release); canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("contextmenu", e => e.preventDefault());
  canvas.addEventListener("wheel", e => { e.preventDefault(); zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY))*0.002)); }, { passive:false });
  canvas.addEventListener("keydown", e => {
    const act = { ArrowLeft:() => orbit(12,0), ArrowRight:() => orbit(-12,0), ArrowUp:() => orbit(0,12), ArrowDown:() => orbit(0,-12),
                  "+":() => zoom(0.88), "=":() => zoom(0.88), "-":() => zoom(1.14), "0":() => look() }[e.key];
    if (act && !e.ctrlKey && !e.metaKey){ e.preventDefault(); act(); }
  });
  canvas.addEventListener("webglcontextlost", e => e.preventDefault());
  canvas.addEventListener("webglcontextrestored", () => { init(); upload(); request(); });
  new ResizeObserver(resize).observe(canvas);

  init();
  return {
    setContainer(c, bbox){ container = c; size = bbox.map(v => v > 0 ? v : 1); upload(); request(); },
    setPieces(list){ pieces = list.map(p => ({ ...p })); upload(); request(); },
    set(values){ Object.assign(opt, values); request(); },
    look, resize,
    project(p){                                               // dünya → tuval (CSS pikseli)
      if (!matrix) return null;
      const v = [0,1,3].map(r => matrix[r]*p[0]+matrix[4+r]*p[1]+matrix[8+r]*p[2]+matrix[12+r]);
      return v[2] > 0 ? [(v[0]/v[2]+1)/2*canvas.clientWidth, (1-v[1]/v[2])/2*canvas.clientHeight] : null;
    },
  };
}
