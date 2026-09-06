"use strict";
// Pure geometry and search engine. Shared by the UI, worker, and tests.
function createPackingEngine(){
const TAU = Math.PI * 2;

/* ============================================================
   ŞEKİL TANIMLARI
   Yerel koordinatlar sınır kutusunun merkezine göredir.
   Dönme ekseni olan şekillerde eksen +Z’dir.
   ============================================================ */
const SHAPES = {
  box:      { name:"Kutu",     fields:["En (X)","Boy (Y)","Yükseklik (Z)"] },
  cylinder: { name:"Silindir", fields:["Çap (XY)","Yükseklik (Z)",null] },
  sphere:   { name:"Küre",     fields:["Çap (XYZ)",null,null] },
  cone:     { name:"Koni",     fields:["Taban çapı (XY)","Yükseklik (Z)",null] },
  tube:     { name:"Boru",     fields:["Dış çap (XY)","İç çap (XY)","Yükseklik (Z)"] },
};

// Sınır kutusu ölçüleri [x,y,z]
function bbox(shape, p){
  const [a,b,c] = p;
  switch(shape){
    case "box":      return [a,b,c];
    case "cylinder": return [a,a,b];
    case "sphere":   return [a,a,a];
    case "cone":     return [a,a,b];
    case "tube":     return [a,a,c];
  }
}

// Analitik hacim (mm³)
function volume(shape, p){
  const [a,b,c] = p;
  switch(shape){
    case "box":      return a*b*c;
    case "cylinder": return Math.PI*a*a/4*b;
    case "sphere":   return Math.PI*a*a*a/6;
    case "cone":     return Math.PI*a*a/4*b/3;
    case "tube":     return Math.PI*(a*a-b*b)/4*c;
  }
}

// Nokta şeklin içinde mi? (yerel, merkez orijin)
function inside(shape, p, x, y, z){
  const [a,b,c] = p;
  const rr = x*x + y*y;
  switch(shape){
    case "box":      return Math.abs(x)<=a/2 && Math.abs(y)<=b/2 && Math.abs(z)<=c/2;
    case "cylinder": return rr <= a*a/4 && Math.abs(z)<=b/2;
    case "sphere":   return rr + z*z <= a*a/4;
    case "cone": {
      if (Math.abs(z) > b/2) return false;
      const r = (a/2) * ((b/2 - z) / b);   // tepe +Z, taban -Z
      return rr <= r*r;
    }
    case "tube":     return rr <= a*a/4 && rr >= b*b/4 && Math.abs(z)<=c/2;
  }
}

// Conservative interval tests: every cell intersecting the solid is occupied.
// Rotated world cells are enclosed in local AABBs; this may add cells, never omit solid.
function cellIntersects(shape, p, q, h){
  const lo=q.map((v,i)=>v-h[i]), hi=q.map((v,i)=>v+h[i]);
  const mn=lo.map((v,i)=>v>0?v:hi[i]<0?-hi[i]:0);
  const mx=lo.map((v,i)=>Math.max(Math.abs(v),Math.abs(hi[i])));
  const bb=bbox(shape,p);
  if (lo.some((v,i)=>v>=bb[i]/2) || hi.some((v,i)=>v<=-bb[i]/2)) return false;
  const rmin=mn[0]**2+mn[1]**2;
  if(shape==='box') return true;
  if(shape==='sphere') return rmin+mn[2]**2 < (p[0]/2)**2;
  if(shape==='cone'){
    const r=p[0]/2*(p[1]/2-Math.max(lo[2],-p[1]/2))/p[1];
    return rmin<r*r;
  }
  if(rmin >= (p[0]/2)**2) return false;
  return shape!=='tube' || mx[0]**2+mx[1]**2 > (p[1]/2)**2;
}
function cellInContainer(shape,p,x,y,z,cs){
  const h=cs/2, bb=bbox(shape,p);
  if(Math.abs(x)+h>bb[0]/2 || Math.abs(y)+h>bb[1]/2 || Math.abs(z)+h>bb[2]/2) return false;
  if(shape==='box') return true;
  const outer=(Math.abs(x)+h)**2+(Math.abs(y)+h)**2;
  if(outer>(p[0]/2)**2) return false;
  const inner=Math.max(0,Math.abs(x)-h)**2+Math.max(0,Math.abs(y)-h)**2;
  return shape!=='tube' || inner>=(p[1]/2)**2;
}
function verticalBounds(shape,p,R){
  const row=R[2], radial=p[0]/2*Math.hypot(row[0],row[1]);
  if(shape==='sphere') return [-p[0]/2,p[0]/2];
  if(shape==='cone') {
    const base=-row[2]*p[1]/2, tip=row[2]*p[1]/2;
    return [Math.min(base-radial,tip),Math.max(base+radial,tip)];
  }
  if(shape==='cylinder'||shape==='tube') {
    const ext=radial+Math.abs(row[2])*bbox(shape,p)[2]/2;
    return [-ext,ext];
  }
  const bb=bbox(shape,p), ext=row.reduce((v,r,i)=>v+Math.abs(r)*bb[i]/2,0);
  return [-ext,ext];
}
function voxelizeRotated(shape,p,cs,R,deadline=Infinity){
  const bb=bbox(shape,p), ext=R.map(row=>row.reduce((v,r,i)=>v+Math.abs(r)*bb[i]/2,0));
  const [nx,ny,nz]=ext.map(v=>Math.max(1,Math.ceil(2*v/cs)));
  if(nx*ny*nz>4_000_000) throw new Error('Parça maskesi çok büyük; çözünürlüğü büyütün.');
  const cells=new Uint8Array(nx*ny*nz);
  const half=[0,1,2].map(i=>cs/2*(Math.abs(R[0][i])+Math.abs(R[1][i])+Math.abs(R[2][i])));
  let count=0;
  for(let k=0;k<nz;k++){
    if(performance.now()>deadline) return null;
    for(let j=0;j<ny;j++) for(let i=0;i<nx;i++){
    const w=[(i+.5-nx/2)*cs,(j+.5-ny/2)*cs,(k+.5-nz/2)*cs];
    const q=[0,1,2].map(a=>R[0][a]*w[0]+R[1][a]*w[1]+R[2][a]*w[2]);
    if(cellIntersects(shape,p,q,half)){cells[(k*ny+j)*nx+i]=1;count++;}
  }
  }
  return {nx,ny,nz,cells,count,free:nx*ny*nz-count,R,top:verticalBounds(shape,p,R)[1],cogOffset:shape==='cone'?-p[1]/4*R[2][2]:0};
}

const IDENT = [[1,0,0],[0,1,0],[0,0,1]];

// 24 eksen hizalı dönüş matrisi (işaretli permütasyon, det = +1)
function rotations(){
  const out = [];
  const perms = [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]];
  for (const pm of perms){
    for (let s = 0; s < 8; s++){
      const sg = [(s&1)?-1:1, (s&2)?-1:1, (s&4)?-1:1];
      const M = [[0,0,0],[0,0,0],[0,0,0]];
      for (let a = 0; a < 3; a++) M[a][pm[a]] = sg[a];
      if (det3(M) === 1) out.push(M);
    }
  }
  return out;
}
function det3(M){
  return M[0][0]*(M[1][1]*M[2][2]-M[1][2]*M[2][1])
       - M[0][1]*(M[1][0]*M[2][2]-M[1][2]*M[2][0])
       + M[0][2]*(M[1][0]*M[2][1]-M[1][1]*M[2][0]);
}

/* ---------- Yönelim kümesi üretimi ----------
   Kaba kuvvetle tüm açıları denemek olanaksız (SO(3) sürekli bir uzay).
   Bunun yerine açıyı `step` derecelik adımlarla örnekliyor, sonra şeklin
   kendi simetrisiyle özdeş olan yönelimleri eliyoruz — bir kürenin tek,
   bir silindirin yalnızca eksen yönü kadar yönelimi vardır.            */

const AXISYM = { cylinder:1, cone:1, tube:1 };   // yerel z ekseni etrafında dönel simetrik
const MAX_ORI = 32;                              // parça başına yönelim tavanı

function mul3(A,B){
  const C = [[0,0,0],[0,0,0],[0,0,0]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++){
    let s = 0; for (let k = 0; k < 3; k++) s += A[i][k]*B[k][j];
    C[i][j] = s;
  }
  return C;
}
function rotZ(t){ const c = Math.cos(t), s = Math.sin(t); return [[c,-s,0],[s,c,0],[0,0,1]]; }
function rotY(t){ const c = Math.cos(t), s = Math.sin(t); return [[c,0,s],[0,1,0],[-s,0,c]]; }
function mkey(R){ return R.map(r => r.map(v => (Math.abs(v) < 1e-9 ? 0 : v).toFixed(3)).join(",")).join("|"); }

// Yerel +z ekseni d yönüne bakacak bir dönüş çatısı
function frameFromAxis(d){
  const z = norm(d);
  const t = Math.abs(z[2]) < 0.9 ? [0,0,1] : [1,0,0];
  const x = norm(cross(t, z));
  const y = cross(z, x);
  return [[x[0],y[0],z[0]], [x[1],y[1],z[1]], [x[2],y[2],z[2]]];
}

// Küre yüzeyinde ~step derecelik aralıklarla eksen yönleri
function axisDirections(step, hemi){
  const st = step*Math.PI/180, out = [];
  const nT = Math.max(1, Math.round(Math.PI/st));
  for (let i = 0; i <= nT; i++){
    const th = i*Math.PI/nT;
    if (hemi && th > Math.PI/2 + 1e-6) continue;
    const r = Math.sin(th);
    const nP = r < 1e-6 ? 1 : Math.max(1, Math.round(TAU*r/st));
    for (let j = 0; j < nP; j++){
      const ph = j*TAU/nP;
      out.push([r*Math.cos(ph), r*Math.sin(ph), Math.cos(th)]);
    }
  }
  return out;
}

// ZYZ Euler örneklemesi — SO(3)'ü kaplar.
// NOT: `step` 90'ı tam bölmeli. Aksi halde üretilen küme şeklin kendi 90°'lik
// simetri grubu altında kapalı olmaz ve aşağıdaki simetri indirgemesi hiçbir
// yönelimi eleyemez (ör. 60° adımda küp, çubuk kadar yönelim üretir).
function eulerRotations(step){
  const n = Math.max(1, Math.round(360/step)), nb = Math.max(1, Math.round(180/step));
  const seen = new Set(), out = [];
  for (let ib = 0; ib <= nb; ib++)
    for (let ia = 0; ia < n; ia++)
      for (let ic = 0; ic < n; ic++){
        const R = mul3(rotZ(ia*TAU/n), mul3(rotY(ib*Math.PI/nb), rotZ(ic*TAU/n)));
        const k = mkey(R);
        if (seen.has(k)) continue;
        seen.add(k); out.push(R);
      }
  return out;
}

// Bir prizmanın kendi simetri grubu: ölçüleri değiştirmeyen eksen dönüşleri
function boxSymmetry(dims){
  return rotations().filter(S => {
    for (let a = 0; a < 3; a++){
      let b = 0; for (let k = 0; k < 3; k++) if (S[a][k] !== 0) b = k;
      if (Math.abs(dims[a] - dims[b]) > 1e-9) return false;
    }
    return true;
  });
}

// Listeyi eşit aralıklarla seyrelt (ilk eleman — birim dönüş — korunur)
function capList(list, max){
  if (list.length <= max) return list;
  const out = [], stp = list.length/max;
  for (let i = 0; i < max; i++) out.push(list[Math.floor(i*stp)]);
  return out;
}

function orientations(shape, p, mode, step){
  if (mode === "none" || shape === "sphere") return [IDENT];

  if (AXISYM[shape]){
    const hemi = shape !== "cone";        // koni için ±eksen farklı, silindir/boru için aynı
    const dirs = mode === "free"
      ? axisDirections(step, hemi)
      : (hemi ? [[0,0,1],[1,0,0],[0,1,0]]
              : [[0,0,1],[0,0,-1],[1,0,0],[-1,0,0],[0,1,0],[0,-1,0]]);
    return mode === "free" ? orientations(shape,p,"axis90",step).concat(capList(dirs.map(frameFromAxis), MAX_ORI)) : dirs.map(frameFromAxis);
  }

  if (mode === "axis90") return rotations();

  // serbest prizma: örneklenen yönelimleri kendi simetri grubuna göre indirge
  const sym = boxSymmetry(bbox(shape, p));
  const seen = new Set(), out = [];
  for (const R of eulerRotations(step)){
    let canon = null;
    for (const S of sym){ const k = mkey(mul3(R, S)); if (canon === null || k < canon) canon = k; }
    if (seen.has(canon)) continue;
    seen.add(canon); out.push(R);
  }
  return rotations().concat(capList(out, MAX_ORI));
}

/* Maskenin içindeki, tamamı dolu en büyük eksen hizalı kutuyu bul.
   Yerleştirmede bu "çekirdek" bölgeye düşen tek bir dolu voksel bile
   maskenin oraya sığmadığını kanıtlar — tek O(1) sorgusuyla.

   Buna neden gerek var: eleme ölçütü olarak yalnızca `free` kullanmak,
   sınır kutusu büyük ölçüde boş olan şekillerde (koni %26 dolu, küre %53)
   hiç devreye girmiyor ve on binlerce hücrelik `exactFit` neredeyse her
   çapada çalışıyordu. Kutuda free=0 olduğu için sorun görünmüyordu.   */
function solidCore(m){
  const { nx, ny, nz, cells } = m;
  if(m.count===cells.length) return {x0:0,y0:0,z0:0,w:nx,d:ny,h:nz};
  if(!m.count) return null;
  const px = nx+1, py = ny+1;
  const P = new Int32Array(px*py*(nz+1));
  const pi = (x,y,z) => (z*py + y)*px + x;
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++)
        P[pi(x+1,y+1,z+1)] = cells[(z*ny + y)*nx + x]
          + P[pi(x,y+1,z+1)] + P[pi(x+1,y,z+1)] + P[pi(x+1,y+1,z)]
          - P[pi(x,y,z+1)] - P[pi(x,y+1,z)] - P[pi(x+1,y,z)] + P[pi(x,y,z)];
  const sum = (x0,y0,z0,w,d,h) => {
    const x1 = x0+w, y1 = y0+d, z1 = z0+h;
    return P[pi(x1,y1,z1)] - P[pi(x0,y1,z1)] - P[pi(x1,y0,z1)] - P[pi(x1,y1,z0)]
         + P[pi(x0,y0,z1)] + P[pi(x0,y1,z0)] + P[pi(x1,y0,z0)] - P[pi(x0,y0,z0)];
  };

  // Tohumdan başlayıp altı yönde, tamamı dolu kaldığı sürece büyüt
  function grow(sx, sy, sz){
    let x0 = sx, y0 = sy, z0 = sz, w = 1, d = 1, h = 1, grew = true;
    while (grew){
      grew = false;
      for (const [dx,dy,dz] of [[-1,0,0],[1,0,0],[0,-1,0],[0,1,0],[0,0,-1],[0,0,1]]){
        const ax = x0 + (dx < 0 ? -1 : 0), ay = y0 + (dy < 0 ? -1 : 0), az = z0 + (dz < 0 ? -1 : 0);
        const aw = w + (dx ? 1 : 0), ad = d + (dy ? 1 : 0), ah = h + (dz ? 1 : 0);
        if (ax < 0 || ay < 0 || az < 0 || ax+aw > nx || ay+ad > ny || az+ah > nz) continue;
        if (sum(ax,ay,az,aw,ad,ah) !== aw*ad*ah) continue;      // tamamı dolu değil
        x0 = ax; y0 = ay; z0 = az; w = aw; d = ad; h = ah; grew = true;
      }
    }
    return { x0, y0, z0, w, d, h };
  }

  /* Tohum seçimi: ağırlık merkezi her şekilde işe yaramaz — boruda tam
     ortadaki deliğe düşer. Bu yüzden dolu hücrelerden eşit aralıklı bir
     örneklem alıp en büyük çekirdeği veren tohumu seçiyoruz.            */
  const seeds=[],stride=Math.max(1,Math.floor(m.count/24));
  let n=0;
  for(let z=0;z<nz;z++) for(let y=0;y<ny;y++) for(let x=0;x<nx;x++){
    if(cells[(z*ny+y)*nx+x] && n++%stride===0 && seeds.length<24) seeds.push([x,y,z]);
  }

  let best = null;
  for (const [x,y,z] of seeds){
    const c = grow(x,y,z);
    if (!best || c.w*c.d*c.h > best.w*best.d*best.h) best = c;
  }
  return best;
}

// Aynı maskeleri ele (FNV-1a özeti + birebir doğrulama)
function uniqueMasks(masks){
  const seen = new Map(), out = [];
  for (const m of masks){
    let hsh = 0x811c9dc5;
    for (let i = 0; i < m.cells.length; i++){
      hsh ^= m.cells[i];
      hsh = Math.imul(hsh, 0x01000193);
    }
    const key = m.nx + "," + m.ny + "," + m.nz + "|" + (hsh >>> 0);
    const bucket = seen.get(key);
    if (bucket && bucket.some(o => sameCells(o.cells, m.cells) && o.top===m.top && o.cogOffset===m.cogOffset)) continue;
    if (bucket) bucket.push(m); else seen.set(key, [m]);
    out.push(m);
  }
  return out;
}
function sameCells(a, b){
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/* ============================================================
   PAKETLEME ALGORİTMASI
   Voksel tabanlı "aşağı-sol-öne doldur" (bottom-left-fill).
   Konteyner dışı vokseller baştan dolu sayılır; böylece her
   konteyner geometrisi tek bir mekanizmayla desteklenir.
   Girişim kontrolü voksel maskeleri üzerinden yapılır → çakışma yok.
   Hızlandırma: 3B ön-toplam (prefix sum) ile sınır kutusu O(1) elenir.
   ============================================================ */
function pack(cfg){
  const cs = cfg.cell;
  const c  = cfg.container;
  const bb = bbox(c.shape, c.p);
  const nx = Math.floor(bb[0]/cs),
        ny = Math.floor(bb[1]/cs),
        nz = Math.floor(bb[2]/cs);
  const N = nx*ny*nz;
  if (nx<1 || ny<1 || nz<1) throw new Error("Çözünürlük konteynerden büyük olamaz.");
  if (!Number.isSafeInteger(N) || N>4_000_000) throw new Error("Izgara çok büyük; çözünürlüğü büyütün.");
  const occ = new Uint8Array(N);
  const actual = new Uint8Array(N);
  let timedOut = false;

  // Konteyner dışını baştan dolu işaretle — her konteyner geometrisi
  // (kutu / silindir / boru) buradan sonra tek mekanizmayla ele alınır.
  let capacity = 0;
  for (let k = 0; k < nz; k++){
    const z = (k + 0.5)*cs - bb[2]/2;
    for (let j = 0; j < ny; j++){
      const y = (j + 0.5)*cs - ny*cs/2;
      for (let i = 0; i < nx; i++){
        const x = (i + 0.5)*cs - nx*cs/2;
        if (cellInContainer(c.shape, c.p, x, y, z, cs)) capacity++;
        else occ[(k*ny + j)*nx + i] = 1;
      }
    }
  }

  // Ön-toplam tablosu
  const px = nx+1, py = ny+1, pz = nz+1;
  const P = new Int32Array(px*py*pz);
  const pi = (x,y,z) => (z*py + y)*px + x;
  function buildPrefix(){
    for (let z = 0; z < nz; z++)
      for (let y = 0; y < ny; y++)
        for (let x = 0; x < nx; x++){
          P[pi(x+1,y+1,z+1)] = occ[(z*ny + y)*nx + x]
            + P[pi(x,y+1,z+1)] + P[pi(x+1,y,z+1)] + P[pi(x+1,y+1,z)]
            - P[pi(x,y,z+1)] - P[pi(x,y+1,z)] - P[pi(x+1,y,z)]
            + P[pi(x,y,z)];
        }
  }
  function regionSum(x0,y0,z0,w,d,h){
    const x1 = x0+w, y1 = y0+d, z1 = z0+h;
    return P[pi(x1,y1,z1)] - P[pi(x0,y1,z1)] - P[pi(x1,y0,z1)] - P[pi(x1,y1,z0)]
         + P[pi(x0,y0,z1)] + P[pi(x0,y1,z0)] + P[pi(x1,y0,z0)] - P[pi(x0,y0,z0)];
  }
  buildPrefix();

  // Parça örneklerini üret
  const insts = [];
  let oriTotal = 0;
  cfg.items.forEach((it, ii) => {
    if (!it.qty || volume(it.shape, it.p) <= 0) return;
    // Maskeler yalnızca (şekil, ölçü, dönüş modu, hücre, boşluk, açı adımı)'na
    // bağlı — arama sırasında onlarca deneme aynı maskeleri paylaşır.
    const ck = `${it.shape}|${it.p}|${it.rot}|${cs}|${cfg.gap}|${cfg.freeStep}`;
    let masks = timedOut ? [] : cfg.cache && cfg.cache.get(ck);
    if (!masks){
      const ors = orientations(it.shape, it.p, it.rot || "axis90", cfg.freeStep).filter(R=>{
        const b=bbox(it.shape,it.p);
        return R.every((row,i)=>Math.ceil(row.reduce((v,r,j)=>v+Math.abs(r)*b[j],0)/cs) <= [nx,ny,nz][i]);
      });
      masks=[];
      for(const R of ors){
        const m=voxelizeRotated(it.shape,it.p,cs,R,cfg.deadline);
        if(!m){timedOut=true;break;}
        masks=uniqueMasks(masks.concat(m));
        if(masks.reduce((n,m)=>n+m.cells.length,0)+(cfg.cache?.bytes||0)>16_000_000) throw new Error('Parça maskeleri bellek sınırını aştı; çözünürlüğü büyütün.');
      }

      const size=masks.reduce((n,m)=>n+m.cells.length,0);
      if(cfg.cache && (cfg.cache.bytes||0)+size>16_000_000) throw new Error('Parça maskeleri bellek sınırını aştı; çözünürlüğü büyütün veya dönüş sayısını azaltın.');
      masks.forEach(m => { m.core = solidCore(m); });
      if(cfg.cache) cfg.cache.bytes=(cfg.cache.bytes||0)+size;
      if (cfg.cache) cfg.cache.set(ck, masks);
    }
    oriTotal += masks.length;

    // Evaluate each orientation's lowest feasible position; compare the resulting top.
    masks.sort((a,b)=>(a.nz*cs/2+a.top)-(b.nz*cs/2+b.top));
    const tiers = [masks];
    const bbv = bbox(it.shape, it.p);
    for (let q = 0; q < it.qty; q++){
      insts.push({ itemIndex: it.srcIndex != null ? it.srcIndex : ii,
                   name:it.name, shape:it.shape, p:it.p, color:it.color,
                   tiers, mass:it.mass, vol:volume(it.shape, it.p),
                   bboxVol:bbv[0]*bbv[1]*bbv[2], h:Math.max(...bbv) });
    }
  });

  const key = { vol:o => -o.vol, bbox:o => -o.bboxVol, height:o => -o.h, list:(o,i) => i };
  insts.forEach((o,i) => o._i = i);
  const kf = key[cfg.order] || key.vol;
  insts.sort((a,b) => (kf(a,a._i) - kf(b,b._i)) || (a._i - b._i));

  const placed = [], unplaced = [];
  const originX = -nx*cs/2, originY = -ny*cs/2, originZ = -bb[2]/2;

  // Verilen yönelim kümesi için en alçak/öndeki uygun yeri bul
  let currentTop=0;
  function findSpot(masks){
    let best=null, bestKey=null;
    for(const m of masks){
      scan: for(let z=0;z<=nz-m.nz;z++){
        const top=(z+m.nz/2)*cs+m.top;
        if(bestKey && Math.max(currentTop,top)>bestKey[0]) break;
        for(let y=0;y<=ny-m.ny;y++){
          if(cfg.deadline && performance.now()>cfg.deadline){timedOut=true;return best;}
          for(let x=0;x<=nx-m.nx;x++){
            const sum=regionSum(x,y,z,m.nx,m.ny,m.nz);
            if(sum>m.free) continue;
            const c=m.core;
            if(sum && c && regionSum(x+c.x0,y+c.y0,z+c.z0,c.w,c.d,c.h)) continue;
            if(sum && !exactFit(m,x,y,z)) continue;
            const key=[Math.max(currentTop,top),top,z,y,x,m.nx*m.ny*m.nz];
            if(!bestKey || compareTuple(key,bestKey)<0){best={m,x,y,z};bestKey=key;}
            break scan;
          }
        }
      }
    }
    return best;
  }

  for (const inst of insts){
    if(timedOut){unplaced.push(inst);continue;}
    let hit = null;
    for (const tier of inst.tiers){ hit = findSpot(tier); if (hit) break; }
    if (!hit){ unplaced.push(inst); continue; }

    const { m, x, y, z } = hit;
    // One reserved cell layer creates at least cs clearance between real solids.
    for(let k=0;k<m.nz;k++) for(let j=0;j<m.ny;j++) for(let i=0;i<m.nx;i++){
      if(!m.cells[(k*m.ny+j)*m.nx+i]) continue;
      const X=x+i,Y=y+j,Z=z+k;
      actual[(Z*ny+Y)*nx+X]=1;
      const pad=cfg.gap?1:0;
      for(let dz=-pad;dz<=pad;dz++) for(let dy=-pad;dy<=pad;dy++) for(let dx=-pad;dx<=pad;dx++){
        const a=X+dx,b=Y+dy,c=Z+dz;
        if(a>=0&&b>=0&&c>=0&&a<nx&&b<ny&&c<nz) occ[(c*ny+b)*nx+a]=1;
      }
    }
    currentTop=Math.max(currentTop,(z+m.nz/2)*cs+m.top);
    buildPrefix();

    placed.push({
      itemIndex: inst.itemIndex, name: inst.name, shape: inst.shape,
      p: inst.p, color: inst.color, R: m.R, vol: inst.vol, mass:inst.mass,
      pos: [ originX + (x + m.nx/2)*cs,
             originY + (y + m.ny/2)*cs,
             originZ + (z + m.nz/2)*cs ]
    });
  }

  function exactFit(m, x, y, z){
    for (let k = 0; k < m.nz; k++)
      for (let j = 0; j < m.ny; j++){
        const rowM = (k*m.ny + j)*m.nx, rowO = ((z+k)*ny + (y+j))*nx + x;
        for (let i = 0; i < m.nx; i++)
          if (m.cells[rowM + i] && occ[rowO + i]) return false;
      }
    return true;
  }

  const usedVoxels=actual.reduce((a,b)=>a+b,0);
  let topZ=0,volSum=0,cogSum=0,massSum=0;
  for(const pl of placed){
    const zc=pl.pos[2]-originZ;
    topZ=Math.max(topZ,zc+verticalBounds(pl.shape,pl.p,pl.R)[1]);
    const mass=pl.mass ?? pl.vol/1e6;
    const center=zc+(pl.shape==='cone' ? -pl.p[1]/4*pl.R[2][2] : 0);
    volSum+=pl.vol; massSum+=mass; cogSum+=mass*center;
  }
  return {
    placed, unplaced:unplaced.map(({name,itemIndex,shape,p,color})=>({name,itemIndex,shape,p,color})), timedOut, envelopeVol:volume(c.shape,c.p)/bb[2]*topZ,
    grid: { nx, ny, nz, cs, capacity },
    oriTotal, usedVoxels,
    voxelFill: capacity ? usedVoxels / capacity : 0,
    placedVol: volSum,
    topZ,                                          // yığın yüksekliği (mm)
    cogZ: massSum ? cogSum/massSum : 0               // ağırlık merkezi yüksekliği (mm)
  };
}

function cross(a,b){ return [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]; }
function norm(v){ const L = Math.hypot(v[0],v[1],v[2]) || 1; return [v[0]/L, v[1]/L, v[2]/L]; }

function seededRandom(seed){
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

// Parçaları adet-1 örneklere aç. srcIndex hangi liste satırından geldiğini taşır;
// olmazsa sonuç göstergesi "Kutu A — 1/4" gibi yanlış sayım gösterir.
function expandInstances(state){
  const out = [];
  state.items.forEach((it, si) => {
    if (!it.qty || volume(it.shape, it.p) <= 0) return;
    for (let q = 0; q < it.qty; q++) out.push(Object.assign({}, it, { qty:1, srcIndex:si }));
  });
  return out;
}

// Diziyi yerleşik ölçütlerden birine göre sırala (hepsi pack'e "list" olarak gider)
function sortSeq(seq, order){
  const kf = {
    vol:    o => -volume(o.shape, o.p),
    bbox:   o => { const b = bbox(o.shape, o.p); return -(b[0]*b[1]*b[2]); },
    height: o => { const b = bbox(o.shape, o.p); return -Math.max(b[0],b[1],b[2]); },
    list:   () => 0,
  }[order] || (() => 0);
  return seq.map((o,i) => ({o,i}))
            .sort((a,b) => (kf(a.o) - kf(b.o)) || (a.i - b.i))
            .map(x => x.o);
}

// Komşu dizi: takas / taşıma / blok ters çevirme
function neighbor(seq, rnd){
  const s = seq.slice(), n = s.length;
  if (n < 2) return s;
  const r = rnd();
  if (r < 0.45){                                   // iki parçayı takasla
    const i = Math.floor(rnd()*n), j = Math.floor(rnd()*n);
    [s[i], s[j]] = [s[j], s[i]];
  } else if (r < 0.85){                            // bir parçayı başka yere taşı
    const [x] = s.splice(Math.floor(rnd()*n), 1);
    s.splice(Math.floor(rnd()*n), 0, x);
  } else {                                         // bir bloğu ters çevir
    let i = Math.floor(rnd()*n), j = Math.floor(rnd()*n);
    if (i > j) [i,j] = [j,i];
    const seg = s.slice(i, j+1).reverse();
    for (let k = 0; k < seg.length; k++) s[i+k] = seg[k];
  }
  return s;
}


function compareTuple(a,b){
  for(let i=0;i<a.length;i++) if(a[i]!==b[i]) return a[i]<b[i]?-1:1;
  return 0;
}
function resultKey(r,obj){
  if(obj==='fill') return [-r.placedVol,-r.placed.length,r.topZ];
  if(obj==='count') return [-r.placed.length,-r.placedVol,r.topZ];
  if(obj==='cog') return [-r.placed.length,r.cogZ,r.topZ,-r.placedVol];
  return [-r.placed.length,r.envelopeVol,r.cogZ,-r.placedVol];
}
function validateState(s){
  if(!s || typeof s!=='object' || !s.container || !Array.isArray(s.items)) throw new Error('Geçersiz proje dosyası.');
  const dimension=(shape,p,label)=>{
    if(!Object.hasOwn(SHAPES,shape) || !Array.isArray(p) || p.length!==3) throw new Error(label+': şekil veya ölçüler geçersiz.');
    const dims=p.map(Number);
    if(dims.some(x=>!Number.isFinite(x))) throw new Error(label+': ölçüler sonlu sayılar olmalı.');
    SHAPES[shape].fields.forEach((f,i)=>{
      if(f && (dims[i]>(1e6) || dims[i]<(shape==='tube'&&i===1?0:0.001))) throw new Error(label+': ölçüler 0,001–1.000.000 mm aralığında olmalı.');
    });
    if(shape==='tube' && dims[1]>=dims[0]) throw new Error(label+': iç çap dış çaptan küçük olmalı.');
    return dims;
  };
  if(!['box','cylinder','tube'].includes(s.container.shape)) throw new Error('Geçersiz konteyner şekli.');
  const container={shape:s.container.shape,p:dimension(s.container.shape,s.container.p,'Konteyner')};
  if(s.items.length>200) throw new Error('En fazla 200 parça türü kullanılabilir.');
  const items=s.items.map((it,i)=>{
    if(!it || typeof it!=='object') throw new Error('Geçersiz parça.');
    const label='Parça '+(i+1),p=dimension(it.shape,it.p,label),qty=Number(it.qty);
    if(!Number.isInteger(qty)||qty<0||qty>2000) throw new Error(label+': adet 0–2000 aralığında tam sayı olmalı.');
    if(!['none','axis90','free'].includes(it.rot)) throw new Error(label+': geçersiz dönüş.');
    const mass=it.mass==null||it.mass===''?null:Number(it.mass);
    if(mass!==null && (!Number.isFinite(mass)||mass<=0||mass>1e12)) throw new Error(label+': kütle pozitif ve sonlu olmalı.');
    if(typeof it.name!=='string' || it.name.length>200) throw new Error(label+': ad en fazla 200 karakter olmalı.');
    if(typeof it.color!=='string'||!/^#[0-9a-f]{6}$/i.test(it.color)) throw new Error(label+': geçersiz renk.');
    return {name:it.name,shape:it.shape,p,qty,rot:it.rot,color:it.color,mass};
  });
  if(items.reduce((n,it)=>n+it.qty,0)>2000) throw new Error('Toplam en fazla 2000 parça kullanılabilir.');
  const cell=Number(s.cell);
  if(!Number.isFinite(cell)||cell<0.5||cell>1e6) throw new Error('Çözünürlük 0,5–1.000.000 mm aralığında olmalı.');
  if(!['fill','count','minz','cog'].includes(s.obj)||!['vol','bbox','height','list'].includes(s.order)||![0,3,10,30].includes(s.budget)||![30,45,90].includes(s.freeStep)) throw new Error('Geçersiz algoritma ayarları.');
  return {container,items,cell,obj:s.obj,order:s.order,budget:s.budget,freeStep:s.freeStep,autoCell:!!s.autoCell,gap:!!s.gap};
}
// A worker owns the immutable settings snapshot; main-thread edits cannot alter a run.
function optimize(input,emit){
  const state=validateState(input),start=performance.now();
  const bb=bbox(state.container.shape,state.container.p);
  const dims=bb.map(x=>Math.floor(x/state.cell));
  if(dims.some(x=>x<1)) throw new Error('Çözünürlük konteynerin en küçük ölçüsünden büyük olamaz.');
  if(dims.reduce((a,b)=>a*b,1)>4_000_000) throw new Error('Izgara çok büyük; çözünürlüğü büyütün.');
  const deadline=state.budget?start+state.budget*1000:Infinity;
  const instances=expandInstances(state),rnd=seededRandom(20260906),cache=new Map();
  const seeds=state.budget?['vol','bbox','height','list']: [state.order];
  let best=null,bestKey=null,bestSeq=null,cur=null,curKey=null,evals=0,improved=0,accepted=0;
  while(!evals || (state.budget && performance.now()<deadline)){
    let seq,label;
    if(seeds.length){label=seeds.shift();seq=sortSeq(instances,label);}
    else if(performance.now()-start<state.budget*350){
      seq=instances.slice(); label='çeşitlendirme';
      for(let i=seq.length-1;i>0;i--){const j=Math.floor(rnd()*(i+1));[seq[i],seq[j]]=[seq[j],seq[i]];}
    } else {seq=neighbor(cur||bestSeq,rnd);label='iyileştirme';}
    const r=pack({...state,items:seq,order:'list',cache,deadline});
    evals++;
    const key=resultKey(r,state.obj);
    let improvedNow=false;
    if(!best || compareTuple(key,bestKey)<0){best=r;bestKey=key;bestSeq=seq;improved++;improvedNow=true;}
    // Lexicographic comparison preserves count/volume priorities at every scale.
    // Occasional exploration helps escape an ordering local minimum.
    const t=Math.max(0,1-(performance.now()-start)/(state.budget*1000||1));
    if(!curKey || compareTuple(key,curKey)<=0 || rnd()<.12*t){cur=seq;curKey=key;accepted++;}
    const progress={evals,improved,accepted,elapsed:performance.now()-start,label,
      metric:state.obj==='fill'?best.placedVol:state.obj==='cog'?best.cogZ:state.obj==='count'?best.placed.length:best.topZ,
      placed:best.placed.length};
    emit({type:'progress',...progress,...(improvedNow?{result:best}:{})});
    if(r.timedOut || !instances.length) break;
  }
  best.evals=evals;best.improved=improved;best.accepted=accepted;best.label='arama';
  emit({type:'done',result:best,elapsed:performance.now()-start});
  return best;
}
return {SHAPES,bbox,volume,inside,cellIntersects,cellInContainer,verticalBounds,voxelizeRotated,orientations,pack,validateState,resultKey,compareTuple,optimize};
}
if(typeof module!=='undefined') module.exports={createPackingEngine};
