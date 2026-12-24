"use strict";
/* Saf geometri, yerleştirme ve arama motoru. Arayüz, worker ve testler ortak kullanır.
   Worker'a createPackingEngine.toString() ile taşındığı için dışarıya bağımlılığı olmamalıdır.

   Bölümler: şekiller · dönüşler · voksel maskeleri · voksel yerleştirici ·
             kesin kutu yerleştirici · arama · proje modeli                        */
function createPackingEngine(){
const TAU = Math.PI * 2;
const EPS = 1e-7;            // hücre biriminde yuvarlama payı (ör. 6,6/1,1 = 5,999…)
const MM  = 1e-6;            // kesin yerleştiricide temas payı (mm)
const MAX_CELLS = 4_000_000, MAX_MASK_CELLS = 16_000_000;

/* ============================================================
   ŞEKİLLER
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

// Şekil değişince alanların anlamı kayar (silindirde 2. ölçü yükseklik, boruda iç çaptır).
// Ölçüleri sınır kutusu üzerinden yeni şekle taşı.
function convertDims(from, p, to){
  const [x,y,z] = bbox(from, p).map(v => v > 0 ? v : 100);
  switch(to){
    case "box":    return [x,y,z];
    case "sphere": return [x,0,0];
    case "tube":   return [x, Math.round(x*800)/1000, z];
    default:       return [x,z,0];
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

// Şeklin birim `row` yönündeki gerçek uzanımı [alt, üst]. Döndürülmüş sınır
// kutusundan değil katının kendisinden hesaplanır; maskeler gereksiz büyümez.
function extent(shape, p, row){
  if (shape === "sphere") return [-p[0]/2, p[0]/2];
  if (shape === "box"){
    const e = (Math.abs(row[0])*p[0] + Math.abs(row[1])*p[1] + Math.abs(row[2])*p[2])/2;
    return [-e, e];
  }
  const radial = p[0]/2*Math.hypot(row[0], row[1]);
  if (shape === "cone"){
    const base = -row[2]*p[1]/2, tip = row[2]*p[1]/2;
    return [Math.min(base-radial, tip), Math.max(base+radial, tip)];
  }
  const e = radial + Math.abs(row[2])*bbox(shape, p)[2]/2;
  return [-e, e];
}
const extents = (shape, p, R) => R.map(row => extent(shape, p, row));

// Kütle merkezinin yerel konumu: yalnızca konide geometrik merkezden farklıdır.
const cogLocalZ = (shape, p) => shape === "cone" ? -p[1]/4 : 0;

/* Temkinli aralık testi: katıyla kesişebilecek her hücre dolu sayılır.
   (x,y,z) hücre merkezinin, (hx,hy,hz) hücreyi saran yerel kutunun yarı ölçüleridir.
   Fazladan hücre ayırabilir, gerçek katıyı asla eksik temsil etmez.               */
function cellIntersects(shape, p, bb, x, y, z, hx, hy, hz){
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  if (ax-hx >= bb[0]/2 || ay-hy >= bb[1]/2 || az-hz >= bb[2]/2) return false;
  if (shape === "box") return true;
  const nx = Math.max(0, ax-hx), ny = Math.max(0, ay-hy), rmin = nx*nx + ny*ny;
  if (shape === "sphere"){ const nz = Math.max(0, az-hz); return rmin + nz*nz < p[0]*p[0]/4; }
  if (shape === "cone"){
    const r = p[0]/2*(p[1]/2 - Math.max(z-hz, -p[1]/2))/p[1];
    return rmin < r*r;
  }
  if (rmin >= p[0]*p[0]/4) return false;
  return shape !== "tube" || (ax+hx)**2 + (ay+hy)**2 > p[1]*p[1]/4;
}
// Hücrenin tamamı konteynerin içinde mi?
function cellInContainer(shape, p, x, y, z, cs){
  const t = EPS*cs, h = cs/2 - t, bb = bbox(shape, p);
  const ax = Math.abs(x), ay = Math.abs(y);
  if (ax+h > bb[0]/2 || ay+h > bb[1]/2 || Math.abs(z)+h > bb[2]/2) return false;
  if (shape === "box") return true;
  if ((ax+h)**2 + (ay+h)**2 > p[0]*p[0]/4) return false;
  return shape !== "tube" || Math.max(0, ax-h)**2 + Math.max(0, ay-h)**2 >= p[1]*p[1]/4;
}

/* ============================================================
   DÖNÜŞLER
   ============================================================ */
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

const cross = (a,b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const norm = v => { const L = Math.hypot(...v) || 1; return v.map(x => x/L); };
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

// cos(90°) = 6e-17 gibi kalıntılar maskeyi bir hücre büyütür; tam değere çek.
function snap(R){
  return R.map(r => r.map(v => Math.abs(v) < 1e-12 ? 0 : Math.abs(Math.abs(v)-1) < 1e-12 ? Math.sign(v) : v));
}

function orientations(shape, p, mode, step){
  if (mode === "none" || shape === "sphere") return [IDENT];
  if (AXISYM[shape]){
    const hemi = shape !== "cone";        // koni için ±eksen farklı, silindir/boru için aynı
    const main = (hemi ? [[0,0,1],[1,0,0],[0,1,0]]
                       : [[0,0,1],[0,0,-1],[1,0,0],[-1,0,0],[0,1,0],[0,-1,0]]).map(frameFromAxis);
    return (mode === "free"
      ? main.concat(capList(axisDirections(step, hemi).map(frameFromAxis), MAX_ORI)) : main).map(snap);
  }
  if (mode === "axis90") return rotations();

  // serbest prizma: örneklenen yönelimleri kendi simetri grubuna göre indirge
  const sym = boxSymmetry(bbox(shape, p));
  const seen = new Set(), out = [];
  for (const R of eulerRotations(step)){
    let canon = null;
    for (const S of sym){ const k = mkey(mul3(R, S)); if (canon === null || k < canon) canon = k; }
    if (seen.has(canon)) continue;
    seen.add(canon); out.push(snap(R));
  }
  return rotations().concat(capList(out, MAX_ORI));
}

/* Destek şartı açıkken yalnızca kendi başına durabilen yönelimler denenir:
   kutu bir yüzünde, silindir/boru tabanında veya yan yüzünde, koni tabanında. */
function isStable(shape, R){
  const near = (a, b) => Math.abs(a-b) < 1e-9;
  if (shape === "sphere") return true;
  if (shape === "box") return R[2].some(v => near(Math.abs(v), 1));
  if (shape === "cone") return near(R[2][2], 1);
  return near(Math.abs(R[2][2]), 1) || near(R[2][2], 0);
}

/* ============================================================
   VOKSEL MASKELERİ
   ============================================================ */
/* Şekli R yönelimiyle (yerel → dünya) doğrudan vokselleştirir. Izgara katının
   gerçek alt köşesinden başlar: parça tabana ve duvara boşluksuz oturur.      */
function voxelizeRotated(shape, p, cs, R, deadline = Infinity){
  const ex = extents(shape, p, R), lo = ex.map(e => e[0]), bb = bbox(shape, p);
  const [nx,ny,nz] = ex.map(([a,b]) => Math.max(1, Math.ceil((b-a)/cs - EPS)));
  if (nx*ny*nz > MAX_CELLS) throw new Error("Parça maskesi çok büyük; çözünürlüğü büyütün.");
  const cells = new Uint8Array(nx*ny*nz);
  const [hx,hy,hz] = [0,1,2].map(i => cs/2*(Math.abs(R[0][i]) + Math.abs(R[1][i]) + Math.abs(R[2][i])));
  let count = 0;
  for (let k = 0; k < nz; k++){
    if (performance.now() > deadline) return null;
    const wz = lo[2] + (k+.5)*cs;
    for (let j = 0; j < ny; j++){
      const wy = lo[1] + (j+.5)*cs;
      const bx = R[1][0]*wy + R[2][0]*wz, by = R[1][1]*wy + R[2][1]*wz, bz = R[1][2]*wy + R[2][2]*wz;
      for (let i = 0; i < nx; i++){
        const wx = lo[0] + (i+.5)*cs;
        if (cellIntersects(shape, p, bb, R[0][0]*wx+bx, R[0][1]*wx+by, R[0][2]*wx+bz, hx, hy, hz)){
          cells[(k*ny+j)*nx+i] = 1; count++;
        }
      }
    }
  }
  return { nx, ny, nz, cells, count, free:cells.length-count, R, lo, h:ex[2][1]-lo[2],
           cogZ:cogLocalZ(shape, p)*R[2][2] };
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

// Aynı maskeyi ele: FNV-1a özetiyle aday bul, hücre hücre doğrula
function maskKey(m){
  let h = 0x811c9dc5;
  for (let i = 0; i < m.cells.length; i++) h = Math.imul(h ^ m.cells[i], 0x01000193);
  return `${m.nx},${m.ny},${m.nz}|${m.h.toFixed(6)}|${m.cogZ.toFixed(6)}|${h>>>0}`;
}
function sameCells(a, b){
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Dolu hücreleri x yönünde kesintisiz parçalara ayır: [dz, dy, dx, uzunluk, …]
function runsOf(cells, nx, ny, nz){
  const out = [];
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++){
    const row = (k*ny+j)*nx;
    for (let i = 0; i < nx; i++){
      if (!cells[row+i]) continue;
      const s = i; while (i < nx && cells[row+i]) i++;
      out.push(k, j, s, i-s);
    }
  }
  return Int32Array.from(out);
}
// Maskeyi her yönde `pad` hücre genişlet (parçalar arası açıklık)
function dilate(m, pad){
  let { nx, ny, nz } = m;
  const NX = nx+2*pad, NY = ny+2*pad, NZ = nz+2*pad;
  if (NX*NY*NZ > MAX_CELLS) throw new Error("Boşluk değeri bu çözünürlük için çok büyük.");
  let a = new Uint8Array(NX*NY*NZ);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++)
    a[((k+pad)*NY+j+pad)*NX+i+pad] = m.cells[(k*ny+j)*nx+i];
  // eksen eksen: her çizgide son dolu hücreye uzaklık ≤ pad
  const len = [NX,NY,NZ], step = [1,NX,NX*NY];
  for (let ax = 0; ax < 3; ax++){
    const b = new Uint8Array(a.length), u = (ax+1)%3, v = (ax+2)%3;
    for (let s = 0; s < len[u]; s++) for (let t = 0; t < len[v]; t++){
      const o = s*step[u] + t*step[v];
      for (const dir of [1,-1]){
        let d = pad+1;
        for (let q = 0; q < len[ax]; q++){
          const at = o + (dir > 0 ? q : len[ax]-1-q)*step[ax];
          d = a[at] ? 0 : d+1;
          if (d <= pad) b[at] = 1;
        }
      }
    }
    a = b;
  }
  return runsOf(a, NX, NY, NZ);
}

/* ============================================================
   PROBLEM HAZIRLIĞI
   Arama boyunca değişmeyen her şey bir kez hesaplanır. Bir "dizi",
   {t: parça türü, o: tercih edilen yönelim (-1 = en alçak)} listesidir.
   ============================================================ */
const live = state => state.items.map((it, i) => ({...it, index:i}))
                                 .filter(it => it.qty > 0 && volume(it.shape, it.p) > 0);
// Kutu konteynerde yalnızca eksen hizalı kutular varsa ızgaraya gerek yoktur.
const allBoxes = s => s.container.shape === "box" && live(s).every(it => it.shape === "box");
const isExact  = s => allBoxes(s) && live(s).length > 0 && live(s).every(it => it.rot !== "free");

function prepareExact(state){
  const c = state.clearance || 0;
  const types = live(state).map(it => {
    const seen = new Set(), oris = [];
    for (const R of orientations("box", it.p, it.rot === "none" ? "none" : "axis90", 90)){
      const d = extents("box", it.p, R).map(([a,b]) => b-a), k = d.map(v => v.toFixed(6)).join();
      if (!seen.has(k)){ seen.add(k); oris.push({ R, w:d[0]+c, d:d[1]+c, h:d[2]+c }); }
    }
    oris.sort((a,b) => a.h-b.h);
    return { ...it, oris };
  });
  return { exact:true, state, types, pack:packExact };
}

function gridOf(state){
  const bb = bbox(state.container.shape, state.container.p);
  return bb.map(v => Math.floor(v/state.cell + EPS));
}

function prepareVoxel(state, deadline = Infinity, maskDeadline = deadline){
  const cs = state.cell, c = state.container, bb = bbox(c.shape, c.p);
  const [nx,ny,nz] = gridOf(state), N = nx*ny*nz;
  if (nx < 1 || ny < 1 || nz < 1) throw new Error("Çözünürlük konteynerin en küçük ölçüsünden büyük olamaz.");
  if (!Number.isSafeInteger(N) || N > MAX_CELLS) throw new Error("Izgara çok büyük; çözünürlüğü büyütün.");

  // Kutu konteynerde ızgara köşeden, eğri konteynerde eksenden ortalı başlar.
  const box = c.shape === "box";
  const origin = [box ? -bb[0]/2 : -nx*cs/2, box ? -bb[1]/2 : -ny*cs/2, -bb[2]/2];
  const occ0 = new Uint8Array(N);
  let capacity = 0;
  for (let k = 0, q = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, q++){
    if (box || cellInContainer(c.shape, c.p, origin[0]+(i+.5)*cs, origin[1]+(j+.5)*cs, origin[2]+(k+.5)*cs, cs)) capacity++;
    else occ0[q] = 1;                    // konteyner dışı baştan doludur
  }
  const P0 = new Int32Array((nx+1)*(ny+1)*(nz+1));
  fillPrefix(P0, occ0, nx, ny, 0, nz);

  const pad = state.clearance > 0 ? Math.ceil(state.clearance/cs - EPS) : 0;
  const types = live(state).map(it => {
    const queue = orientations(it.shape, it.p, it.rot, state.freeStep).filter(R =>
      (!state.support || isStable(it.shape, R)) &&
      extents(it.shape, it.p, R).every(([a,b], i) => Math.ceil((b-a)/cs - EPS) <= [nx,ny,nz][i]));
    return { ...it, queue, oris:[], seen:new Map() };
  });

  // Türler arasında dönüşümlü üret: süre biterse her türün hiç değilse ana yönelimleri hazır olur.
  let bytes = 0, partial = false;
  for (let round = 0, more = true; more && !partial; round++){
    more = false;
    for (const t of types){
      if (round >= t.queue.length) continue;
      more = true;
      const m = voxelizeRotated(t.shape, t.p, cs, t.queue[round], t.oris.length ? maskDeadline : deadline);
      if (!m){ partial = true; break; }
      const key = maskKey(m), bucket = t.seen.get(key) || [];
      if (bucket.some(o => sameCells(o.cells, m.cells))) continue;
      if (bytes + m.cells.length > MAX_MASK_CELLS){
        if (t.oris.length){ partial = true; break; }
        throw new Error("Parça maskeleri bellek sınırını aştı; çözünürlüğü büyütün.");
      }
      bytes += m.cells.length;
      bucket.push(m); t.seen.set(key, bucket);
      m.core = solidCore(m);
      m.runs = runsOf(m.cells, m.nx, m.ny, m.nz);
      m.mark = pad ? dilate(m, pad) : m.runs;
      t.oris.push(m);
    }
  }
  let id = 0;
  for (const t of types){
    t.oris.sort((a,b) => a.h-b.h);
    for (const m of t.oris) m.id = id++;
    delete t.queue; delete t.seen;
  }
  return { exact:false, state, types, pack:packVoxel, cs, nx, ny, nz, origin, occ0, P0, pad, capacity,
           masks:id, partial, occ:new Uint8Array(N), P:new Int32Array(P0.length),
           solid:state.support ? new Uint8Array(N) : null };
}

// 3B ön-toplam tablosunun [z0, z1) katmanlarını doldur
function fillPrefix(P, occ, nx, ny, z0, z1){
  const px = nx+1, A = px*(ny+1);
  for (let z = z0; z < z1; z++) for (let y = 0; y < ny; y++){
    let run = 0, q = (z*ny+y)*nx, o = (z+1)*A + (y+1)*px + 1;
    for (let x = 0; x < nx; x++, q++, o++){
      run += occ[q];
      P[o] = run + P[o-px] + P[o-A] - P[o-A-px];
    }
  }
}

/* ============================================================
   VOKSEL YERLEŞTİRİCİ — aşağı-sol-öne doldurma
   Doluluk bir geçiş boyunca yalnızca artar. Bu yüzden bir maskenin
   çakışmasız ilk konumu geriye gidemez: her maske taramaya kaldığı
   yerden devam eder. Ön-toplam da yalnızca okunacak katmana kadar yenilenir.
   ============================================================ */
function packVoxel(prob, seq, deadline = Infinity){
  const { cs, nx, ny, nz, occ, P, solid, origin, pad, types } = prob;
  const support = (prob.state.support || 0)/100;
  occ.set(prob.occ0); P.set(prob.P0); if (solid) solid.fill(0);
  const px = nx+1, A = px*(ny+1), L = nx*ny;
  const cur = new Int32Array(prob.masks);          // maske başına ilk aday (z·ny·nx + y·nx + x)
  let validZ = nz, currentTop = 0, timedOut = false, tick = 0;
  const placed = [], unplaced = [];

  const sum = (x, y, z, w, d, h) => {
    const a = z*A + y*px + x, b = a + d*px, c = a + h*A, e = c + d*px;
    return P[e+w] - P[e] - P[c+w] + P[c] - P[b+w] + P[b] + P[a+w] - P[a];
  };
  // Maske buraya sığıyorsa 0, sığmıyorsa x'te güvenle atlanabilecek hücre sayısı.
  const blocked = (m, x, y, z) => {
    const s = sum(x, y, z, m.nx, m.ny, m.nz);
    if (!s) return 0;
    const c = m.core, X = x+c.x0, Y = y+c.y0, Z = z+c.z0;
    if (sum(X, Y, Z, c.w, c.d, c.h)){
      // Çekirdekteki en sağ engel çekirdeğin gerisinde kalana dek hiçbir konum uymaz.
      let lo = 0, hi = c.w-1;
      while (lo < hi){ const mid = (lo+hi+1) >> 1; if (sum(X+mid, Y, Z, c.w-mid, c.d, c.h)) lo = mid; else hi = mid-1; }
      return lo+1;
    }
    if (s > m.free) return 1;
    const r = m.runs, base = z*L + y*nx + x;
    for (let i = 0; i < r.length; i += 4){
      let q = base + r[i]*L + r[i+1]*nx + r[i+2];
      for (const end = q + r[i+3]; q < end; q++) if (occ[q]) return 1;
    }
    return 0;
  };
  // Alt katman hücrelerinin ne kadarı dolu bir hücrenin (veya tabanın) üstünde?
  const supported = (m, x, y, z) => {
    if (!z) return true;
    const below = z - 1 - pad;
    if (below < 0) return false;
    let n = 0, ok = 0;
    for (let i = 0; i < m.runs.length && !m.runs[i]; i += 4){
      const q = below*L + (y+m.runs[i+1])*nx + x + m.runs[i+2];
      for (let k = 0; k < m.runs[i+3]; k++){ n++; ok += solid[q+k]; }
    }
    return ok >= support*n - 1e-9;
  };

  function findSpot(oris){
    let best = null, bTop = Infinity, bOwn = Infinity, bPos = Infinity;
    for (const m of oris){
      const zEnd = nz-m.nz, yEnd = ny-m.ny, xEnd = nx-m.nx;
      let pos = cur[m.id], free = false;
      let z = Math.floor(pos/L), y = Math.floor(pos%L/nx), x = pos%nx;
      scan: for (; z <= zEnd; z++, y = 0, x = 0){
        const own = z*cs + m.h, top = Math.max(currentTop, own);
        if (top > bTop || (top === bTop && own > bOwn)) break;
        if (z+m.nz > validZ){ fillPrefix(P, occ, nx, ny, validZ, z+m.nz); validZ = z+m.nz; }
        for (; y <= yEnd; y++, x = 0){
          if (!(++tick & 63) && performance.now() > deadline){ timedOut = true; return best; }
          for (let step; x <= xEnd; x += step){
            step = blocked(m, x, y, z);
            if (step) continue;
            step = 1;
            if (!free){ free = true; cur[m.id] = z*L + y*nx + x; }
            if (support && !supported(m, x, y, z)) continue;
            const at = z*L + y*nx + x;
            if (top < bTop || own < bOwn || at < bPos){ best = { m, x, y, z }; bTop = top; bOwn = own; bPos = at; }
            break scan;
          }
        }
      }
      if (!free) cur[m.id] = z*L + (z === Math.floor(pos/L) ? pos%L : 0);
    }
    return best;
  }

  for (const g of seq){
    const t = types[g.t];
    if (!timedOut && performance.now() > deadline) timedOut = true;
    let hit = null;
    if (!timedOut && g.o >= 0 && g.o < t.oris.length) hit = findSpot([t.oris[g.o]]);
    if (!timedOut && !hit) hit = findSpot(t.oris);
    if (!hit){ unplaced.push(g.t); continue; }
    const { m, x, y, z } = hit, r = m.mark;
    for (let i = 0; i < r.length; i += 4){
      const Z = z-pad+r[i], Y = y-pad+r[i+1];
      if (Z < 0 || Z >= nz || Y < 0 || Y >= ny) continue;
      const a = Math.max(0, x-pad+r[i+2]), b = Math.min(nx, x-pad+r[i+2]+r[i+3]);
      if (b > a) occ.fill(1, Z*L+Y*nx+a, Z*L+Y*nx+b);
    }
    if (solid) for (let i = 0; i < m.runs.length; i += 4){
      const q = (z+m.runs[i])*L + (y+m.runs[i+1])*nx + x + m.runs[i+2];
      solid.fill(1, q, q+m.runs[i+3]);
    }
    validZ = Math.min(validZ, Math.max(0, z-pad));
    currentTop = Math.max(currentTop, z*cs + m.h);
    placed.push(piece(t, g.t, m.R, [x*cs, y*cs, z*cs].map((v,i) => origin[i] + v - m.lo[i])));
  }
  settle(placed, -bbox(prob.state.container.shape, prob.state.container.p)[2]/2, prob.state.clearance || 0);
  return summarize(prob, placed, unplaced, timedOut);
}

const piece = (t, ti, R, pos) => {
  const ex = extents(t.shape, t.p, R);
  return { t:ti, R, pos, min:ex.map((e,i) => pos[i]+e[0]), max:ex.map((e,i) => pos[i]+e[1]) };
};

/* Izgara yuvarlamasından kalan düşey boşlukları kapat: her parça, sınır kutusu
   üstten bakışta kesişen en yüksek komşunun tepesine kadar indirilir. Yan yana
   iç içe geçmiş (düşeyde örtüşen) parçalar yerinde kalır; böylece çakışma doğmaz. */
function settle(placed, floor, gap){
  const order = placed.slice().sort((a,b) => a.min[2]-b.min[2]), from = order.map(p => [p.min[2], p.max[2]]);
  order.forEach((p, i) => {
    let rest = floor;
    for (let j = 0; j < order.length; j++){
      const q = order[j];
      if (i === j || q.min[0] >= p.max[0]+gap || q.max[0]+gap <= p.min[0]
                  || q.min[1] >= p.max[1]+gap || q.max[1]+gap <= p.min[1]) continue;
      if (from[j][1] + gap <= from[i][0] + MM) rest = Math.max(rest, q.max[2] + gap);
      else if (from[j][0] < from[i][1] + gap - MM) return;
    }
    const d = p.min[2] - rest;
    if (d > MM){ p.pos[2] -= d; p.min[2] -= d; p.max[2] -= d; }
  });
}

/* ============================================================
   KESİN KUTU YERLEŞTİRİCİ
   Izgara kullanmaz, ölçüleri yuvarlamaz. En alçak-ön-sol konum daima
   tabana/duvara veya bir kutunun yüzüne dayanır; yalnızca bu düzlemler denenir.
   Açıklık, kutuları (ve konteyneri) uzak yüzlerinden büyüterek uygulanır.
   ============================================================ */
function packExact(prob, seq, deadline = Infinity){
  const { state, types } = prob, gap = state.clearance || 0, support = (state.support || 0)/100;
  const real = state.container.p, [W,D,H] = real.map(v => v+gap);
  const boxes = [];                                  // x0'a göre sıralı
  const levels = [0], placed = [], unplaced = [];
  const cur = types.map(t => new Float64Array(t.oris.length));
  let currentTop = 0, timedOut = false;

  // Taban alanının ne kadarı tam altındaki yüzeylere oturuyor?
  const supported = (under, x, y, o) => {
    const w = o.w-gap, d = o.d-gap;
    let a = 0;
    for (const b of under)
      a += Math.max(0, Math.min(x+w, b.x1-gap)-Math.max(x, b.x0)) * Math.max(0, Math.min(y+d, b.y1-gap)-Math.max(y, b.y0));
    return a >= support*w*d - MM;
  };

  // z düzleminde en ön-sol uygun yer
  function scanLevel(o, z){
    const slab = [], ys = [0], under = support && z > 0 ? [] : null;
    for (const b of boxes){
      if (b.z0 < z+o.h-MM && b.z1 > z+MM){ slab.push(b); ys.push(b.y1); }
      if (under && Math.abs(b.z1-z) <= MM){ under.push(b); ys.push(b.y0, b.y1-o.d); }
    }
    if (under && !under.length) return { free:true, at:null };
    ys.sort((a,b) => a-b);
    let last = -1, free = false;
    for (const y of ys){
      if (y < 0 || y-last <= MM) continue;
      if (y+o.d > D+MM) break;
      last = y;
      let x = 0;
      const tryGap = end => {
        if (end-x < o.w-MM) return null;
        free = true;
        if (!under) return { x, y, z };
        const xs = [x];
        for (const b of under) for (const v of [b.x0, b.x1-o.w]) if (v > x && v+o.w <= end+MM) xs.push(v);
        for (const v of xs.sort((a,b) => a-b)) if (supported(under, v, y, o)) return { x:v, y, z };
        return null;
      };
      for (const b of slab){
        if (b.y0 >= y+o.d-MM || b.y1 <= y+MM) continue;
        const hit = tryGap(b.x0); if (hit) return { free, at:hit };
        if (b.x1 > x) x = b.x1;
      }
      const hit = tryGap(W); if (hit) return { free, at:hit };
    }
    return { free, at:null };
  }

  function findSpot(ti, only){
    const oris = types[ti].oris;
    let best = null, key = null;
    for (let i = 0; i < oris.length; i++){
      if (only >= 0 && i !== only) continue;
      const o = oris[i];
      let open = false;
      if (o.w > W+MM || o.d > D+MM) continue;
      for (const z of levels){
        if (z < cur[ti][i]-MM) continue;
        const own = z+o.h, top = Math.max(currentTop, own);
        if (own > H+MM) break;
        if (key && (top > key[0]+MM || (top > key[0]-MM && own > key[1]+MM))) break;
        if (performance.now() > deadline){ timedOut = true; return best; }
        const { free, at } = scanLevel(o, z);
        // Destek şartı sonradan sağlanabilir; yalnızca geometrik olarak dolu düzlemler atlanır.
        if (free) open = true; else if (!open) cur[ti][i] = z+2*MM;
        if (!at) continue;
        const k = [top, own, at.z, at.y, at.x, -o.w*o.d];
        if (!key || compareTuple(k, key) < 0){ best = { o, ...at }; key = k; }
        break;
      }
    }
    return best;
  }

  for (const g of seq){
    if (!timedOut && performance.now() > deadline) timedOut = true;
    let hit = null;
    if (!timedOut && g.o >= 0 && g.o < types[g.t].oris.length) hit = findSpot(g.t, g.o);
    if (!timedOut && !hit) hit = findSpot(g.t, -1);
    if (!hit){ unplaced.push(g.t); continue; }
    const { o, x, y, z } = hit, b = { x0:x, y0:y, z0:z, x1:x+o.w, y1:y+o.d, z1:z+o.h };
    let i = boxes.length; while (i && boxes[i-1].x0 > x) i--;
    boxes.splice(i, 0, b);
    if (!levels.some(v => Math.abs(v-b.z1) <= MM)){ levels.push(b.z1); levels.sort((a,b) => a-b); }
    currentTop = Math.max(currentTop, b.z1);
    placed.push(piece(types[g.t], g.t, o.R, [x+(o.w-gap)/2-real[0]/2, y+(o.d-gap)/2-real[1]/2, z+(o.h-gap)/2-real[2]/2]));
  }
  return summarize(prob, placed, unplaced, timedOut);
}

/* ============================================================
   TEMAS YERLEŞTİRİCİSİ
   Izgara kullanmaz; eğri ve eğik şekiller gerçek geometrileriyle yanaşır.
   Üstten bakışta iki parça, izdüşümlerinin Minkowski farkının sınırında temas
   eder. Aday konumlar bu sınırların birbirleriyle ve konteynerle kesişimidir;
   her adayda parça düşeyde boş kalan en alçak yüksekliğe oturur.
   ============================================================ */
const cross2 = (o, a, b) => (a[0]-o[0])*(b[1]-o[1]) - (a[1]-o[1])*(b[0]-o[0]);
function hull(points){                                // saat yönünün tersine dışbükey zarf
  const s = points.slice().sort((a,b) => a[0]-b[0] || a[1]-b[1]);
  const half = list => {
    const h = [];
    for (const p of list){ while (h.length > 1 && cross2(h[h.length-2], h[h.length-1], p) <= 1e-9) h.pop(); h.push(p); }
    h.pop(); return h;
  };
  const same = s.every(p => Math.hypot(p[0]-s[0][0], p[1]-s[0][1]) < 1e-9);
  return same ? [s[0]] : [...half(s), ...half(s.reverse())];
}

/* Üstten izdüşüm: dışbükey çokgen + yuvarlatma yarıçapı. Eğik dönel şekillerde
   çokgen dıştan teğettir; gerçeğinden asla küçük değildir.                     */
function footprint(shape, p, R){
  if (shape === "sphere") return { pts:[[0,0]], r:p[0]/2 };
  if (shape === "box"){
    const v = [];
    for (const a of [-1,1]) for (const b of [-1,1]) for (const c of [-1,1])
      v.push([0,1].map(i => (R[i][0]*a*p[0] + R[i][1]*b*p[1] + R[i][2]*c*p[2])/2));
    return { pts:hull(v), r:0 };
  }
  const ax = R[0][2], ay = R[1][2];
  if (Math.hypot(ax, ay) < 1e-9) return { pts:[[0,0]], r:p[0]/2 };
  const h = bbox(shape, p)[2]/2, r = p[0]/2;
  if (Math.abs(R[2][2]) < 1e-9){
    const at = (s, t) => [ax*s - ay*t, ay*s + ax*t];
    return { pts:hull(shape === "cone" ? [at(h,0), at(-h,r), at(-h,-r)] : [at(h,r), at(h,-r), at(-h,r), at(-h,-r)]), r:0 };
  }
  const N = 16, t0 = Math.atan2(ay, ax);
  const lines = Array.from({ length:N }, (_, k) => {
    const c = Math.cos(t0+k*TAU/N), s = Math.sin(t0+k*TAU/N);
    return [c, s, extent(shape, p, [0,1,2].map(i => c*R[0][i] + s*R[1][i]))[1]];
  });
  return { pts:hull(lines.map(([c1,s1,h1], k) => {
    const [c2,s2,h2] = lines[(k+1)%N], d = c1*s2-s1*c2;
    return [(h1*s2-h2*s1)/d, (h2*c1-h1*c2)/d];
  })), r:0 };
}

// Dünya yönü v için katının en uç noktası (boru dolu silindir sayılır; küre yarıçapı ayrı eklenir)
function supportPoint(shape, p, R, v){
  const l = [0,1,2].map(i => R[0][i]*v[0] + R[1][i]*v[1] + R[2][i]*v[2]);
  let q;
  if (shape === "sphere") return [0,0,0];
  if (shape === "box") q = l.map((c,i) => c < 0 ? -p[i]/2 : p[i]/2);
  else {
    const h = bbox(shape, p)[2]/2, n = Math.hypot(l[0], l[1]), k = n > 1e-12 ? p[0]/2/n : 0;
    if (shape === "cone") q = l[2]*h > n*p[0]/2 - l[2]*h ? [0,0,h] : [l[0]*k, l[1]*k, -h];
    else q = [l[0]*k, l[1]*k, l[2] < 0 ? -h : h];
  }
  return R.map(r => r[0]*q[0] + r[1]*q[1] + r[2]*q[2]);
}

const dot3 = (a,b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2], sub3 = (a,b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
// Orijine en yakın nokta: 1–4 köşeli simpleks. { v, keep: gereken köşelerin sırası }
function nearest(W){
  const [a,b,c,d] = W;
  if (W.length === 1) return { v:a, keep:[0] };
  if (W.length === 2){
    const e = sub3(b,a), t = -dot3(a,e)/(dot3(e,e) || 1);
    return t <= 0 ? { v:a, keep:[0] } : t >= 1 ? { v:b, keep:[1] } : { v:[a[0]+t*e[0], a[1]+t*e[1], a[2]+t*e[2]], keep:[0,1] };
  }
  if (W.length === 3) return nearTriangle(a, b, c, 0, 1, 2);
  let best = null, bd = Infinity;
  for (const [i,j,k,l] of [[0,1,2,3],[0,1,3,2],[0,2,3,1],[1,2,3,0]]){
    const n = cross(sub3(W[j],W[i]), sub3(W[k],W[i])), o = -dot3(W[i],n), q = dot3(sub3(W[l],W[i]),n);
    if (o*q > 0 && Math.abs(q) > 1e-14) continue;     // orijin bu yüzün iç tarafında
    const r = nearTriangle(W[i], W[j], W[k], i, j, k), m = dot3(r.v, r.v);
    if (m < bd){ bd = m; best = r; }
  }
  return best || { v:[0,0,0], keep:[0,1,2,3] };
}
function nearTriangle(a, b, c, i, j, k){
  const ab = sub3(b,a), ac = sub3(c,a), mix = (p, e, t) => [p[0]+t*e[0], p[1]+t*e[1], p[2]+t*e[2]];
  const d1 = -dot3(ab,a), d2 = -dot3(ac,a); if (d1 <= 0 && d2 <= 0) return { v:a, keep:[i] };
  const d3 = -dot3(ab,b), d4 = -dot3(ac,b); if (d3 >= 0 && d4 <= d3) return { v:b, keep:[j] };
  const vc = d1*d4-d3*d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) return { v:mix(a, ab, d1/((d1-d3) || 1)), keep:[i,j] };
  const d5 = -dot3(ab,c), d6 = -dot3(ac,c); if (d6 >= 0 && d5 <= d6) return { v:c, keep:[k] };
  const vb = d5*d2-d1*d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) return { v:mix(a, ac, d2/((d2-d6) || 1)), keep:[i,k] };
  const va = d3*d6-d5*d4; if (va <= 0 && d4-d3 >= 0 && d5-d6 >= 0) return { v:mix(b, sub3(c,b), (d4-d3)/(((d4-d3)+(d5-d6)) || 1)), keep:[j,k] };
  const m = 1/(va+vb+vc), t = vb*m, u = vc*m;
  return { v:[a[0]+ab[0]*t+ac[0]*u, a[1]+ab[1]*t+ac[1]*u, a[2]+ab[2]*t+ac[2]*u], keep:[i,j,k] };
}
/* Düşey ışının dışbükey cisme ilk değdiği yükseklik (GJK ışın atışı). Işın cisme
   dışarıdan yaklaşır: yarıda kesilse bile sonuç çakışma üretmez. Iska: null.    */
function castVertical(sup, x, y, z, dir){
  let P = [], pos = [x,y,z], v = sub3(pos, sup([0,0,dir < 0 ? 1 : -1]));
  const tiny = 1e-15*(x*x+y*y+z*z+1);
  for (let it = 0; it < 80 && dot3(v, v) > tiny; it++){
    const p = sup(v), vw = dot3(v, sub3(pos, p));
    if (vw > 0){
      const vr = v[2]*dir;
      if (vr >= 0) return null;
      const step = -vw/vr;
      if (step < 1e-9 && it > 20) break;
      pos = [x, y, pos[2]+step*dir];
    } else if (dot3(v, v) - vw < 1e-13*dot3(v, v)) break;
    if (P.some(q => q[0] === p[0] && q[1] === p[1] && q[2] === p[2]) && vw <= 0) break;
    P.push(p);
    const n = nearest(P.map(q => sub3(pos, q))); if (!n) break;
    v = n.v; P = n.keep.map(i => P[i]);
    if (P.length === 4) break;
  }
  return pos[2];
}

/* Sınır öğeleri: s = doğru parçası [x0,y0,x1,y1], c = çember [x,y,r] */
const seg = (x0,y0,x1,y1) => ({ s:true, x0, y0, x1, y1 }), circ = (x,y,r) => ({ s:false, x, y, r });
const moved = (e, x, y) => e.s ? seg(e.x0+x, e.y0+y, e.x1+x, e.y1+y) : circ(e.x+x, e.y+y, e.r);
function meet(a, b, out){
  if (a.s && b.s){
    const ax = a.x1-a.x0, ay = a.y1-a.y0, bx = b.x1-b.x0, by = b.y1-b.y0, d = ax*by-ay*bx;
    if (Math.abs(d) <= 1e-10*Math.hypot(ax,ay)*Math.hypot(bx,by)) return;
    const cx = b.x0-a.x0, cy = b.y0-a.y0, t = (cx*by-cy*bx)/d, u = (cx*ay-cy*ax)/d;
    if (t > -1e-9 && t < 1+1e-9 && u > -1e-9 && u < 1+1e-9) out(a.x0+t*ax, a.y0+t*ay);
    return;
  }
  if (a.s || b.s){
    const [l, c] = a.s ? [a, b] : [b, a], dx = l.x1-l.x0, dy = l.y1-l.y0, len = Math.hypot(dx, dy); if (len < 1e-9) return;
    const ux = dx/len, uy = dy/len, m = (c.x-l.x0)*ux + (c.y-l.y0)*uy, h = (c.x-l.x0)*uy - (c.y-l.y0)*ux;
    const q = c.r*c.r-h*h; if (q < -MM*(c.r+1e-3)) return;
    const w = Math.sqrt(Math.max(0, q));
    for (const t of w ? [m-w, m+w] : [m]) if (t > -MM && t < len+MM) out(l.x0+t*ux, l.y0+t*uy);
    return;
  }
  const dx = b.x-a.x, dy = b.y-a.y, d = Math.hypot(dx, dy); if (d < 1e-9 || d > a.r+b.r+MM || d < Math.abs(a.r-b.r)-MM) return;
  const m = (d*d+a.r*a.r-b.r*b.r)/(2*d), w = Math.sqrt(Math.max(0, a.r*a.r-m*m)), ux = dx/d, uy = dy/d;
  out(a.x+m*ux-w*uy, a.y+m*uy+w*ux);
  if (w) out(a.x+m*ux+w*uy, a.y+m*uy-w*ux);
}
// Çokgen + yarıçapın noktaya işaretli uzaklığı (içerideyse ≤ 0)
function gapTo(K, x, y){
  const P = K.pts, n = P.length;
  if (n === 1) return Math.hypot(x-P[0][0], y-P[0][1]) - K.r;
  let inner = -Infinity, near = Infinity;
  for (let i = 0; i < n; i++){
    const a = P[i], b = P[(i+1)%n], ex = b[0]-a[0], ey = b[1]-a[1], len = Math.hypot(ex, ey), px = x-a[0], py = y-a[1];
    inner = Math.max(inner, (px*ey-py*ex)/len);
    const t = Math.max(0, Math.min(1, (px*ex+py*ey)/(len*len)));
    near = Math.min(near, Math.hypot(px-t*ex, py-t*ey));
  }
  return (inner <= 0 ? inner : near) - K.r;
}
const within = (pts, x, y, r) => r > -MM && pts.every(v => Math.hypot(x+v[0], y+v[1]) <= r+MM);

// Serbest dönüşte ayrıca en uzun kenarı konteyner köşegenlerine yatıran yönelimler
function diagonals(shape, p, C){
  const bb = bbox(shape, p), k = bb.indexOf(Math.max(...bb));
  const turn = [[[0,1,0],[0,0,1],[1,0,0]], [[0,0,1],[1,0,0],[0,1,0]], IDENT][AXISYM[shape] ? 2 : k];
  // turn: yerel k eksenini z'ye taşır
  return [[C[0],C[1],0],[C[0],-C[1],0],[C[0],0,C[2]],[0,C[1],C[2]],[C[0],C[1],C[2]]].map(d => snap(mul3(frameFromAxis(d), turn)));
}

function prepareContact(state){
  const { shape, p } = state.container, C = bbox(shape, p), gap = state.clearance || 0, box = shape === "box";
  const core = shape === "tube" ? p[1]/2 : 0;
  let id = 0;
  const types = live(state).map(it => {
    const seen = new Set(), oris = [];
    const all = orientations(it.shape, it.p, it.rot, state.freeStep).concat(it.rot === "free" && it.shape !== "sphere" ? diagonals(it.shape, it.p, C) : []);
    for (const R of all){
      if (state.support && !isStable(it.shape, R)) continue;
      const ex = extents(it.shape, it.p, R); if (ex.some(([a,b], i) => b-a > C[i]+MM)) continue;
      // Aynı katıyı veren dönüşleri ele
      const s = it.shape === "cone" || it.shape === "box" || (R[2][2]*1e6 + R[1][2]*1e3 + R[0][2]) >= 0 ? 1 : -1;
      const key = it.shape === "box"
        ? [-1,1].flatMap(a => [-1,1].flatMap(b => [-1,1].map(c => R.map(r => ((r[0]*a*it.p[0]+r[1]*b*it.p[1]+r[2]*c*it.p[2])/2+1e-9).toFixed(5)).join()))).sort().join()
        : R.map(r => (s*r[2]+1e-12).toFixed(6)).join();
      if (seen.has(key)) continue; seen.add(key);
      const fp = footprint(it.shape, it.p, R), up = Math.abs(R[2][2]) > 1-1e-9;
      const o = { id:id++, R, ex, fp, shape:it.shape, p:it.p, h:ex[2][1]-ex[2][0],
        straight:R.every(r => r.every(v => v === 0 || Math.abs(v) === 1)),
        prism:it.shape === "box" ? R[2].some(v => Math.abs(v) > 1-1e-9) : up && it.shape !== "cone" && it.shape !== "sphere",
        hole:it.shape === "tube" && up ? it.p[1]/2 : 0 };
      o.flat = o.prism;
      o.fits = box ? (x, y) => x+ex[0][0] >= -C[0]/2-MM && x+ex[0][1] <= C[0]/2+MM && y+ex[1][0] >= -C[1]/2-MM && y+ex[1][1] <= C[1]/2+MM
        : (x, y) => within(fp.pts, x, y, p[0]/2-fp.r) && (!core || gapTo(o.coreK, x, y) >= -MM || Math.hypot(x, y) <= o.hole-core+MM);
      // Konteynerin parça merkezine çizdiği sınır
      if (box){
        const x0 = -C[0]/2-ex[0][0], x1 = Math.max(x0, C[0]/2-ex[0][1]), y0 = -C[1]/2-ex[1][0], y1 = Math.max(y0, C[1]/2-ex[1][1]);
        o.walls = [seg(x0,y0,x1,y0), seg(x1,y0,x1,y1), seg(x1,y1,x0,y1), seg(x0,y1,x0,y0)];
      } else {
        o.walls = fp.pts.map(v => circ(-v[0], -v[1], Math.max(0, p[0]/2-fp.r)));
        if (core){ o.coreK = { pts:hull(fp.pts.map(v => [-v[0],-v[1]])), r:fp.r+core }; o.walls.push(...outline(o.coreK), ...(o.hole > core ? [circ(0, 0, o.hole-core)] : [])); }
      }
      o.start = [];
      const add = (x, y, loose) => { if (o.fits(x, y)) o.start.push([x, y, loose]); };
      o.walls.forEach((a, i) => { for (let j = 0; j < i; j++) meet(a, o.walls[j], (x,y) => add(x, y, 0)); });
      if (box) add(o.walls[0].x0, o.walls[0].y0, 0);
      for (const e of o.walls) ends(e, (x, y) => add(x, y, 1));
      add(0, 0, 1);
      if (o.start.length) oris.push(o);
    }
    oris.sort((a,b) => b.straight-a.straight || a.h-b.h);
    return { ...it, oris };
  });
  return { exact:true, contact:true, state, types, pack:packContact, gap, pairs:new Map(), ids:id, floor:-C[2]/2, ceil:C[2]/2, round:!box };
}
// Minkowski çokgeninin sınır öğeleri
function outline({ pts, r }){
  if (pts.length === 1) return [circ(pts[0][0], pts[0][1], r)];
  const out = [];
  pts.forEach((a, i) => {
    const b = pts[(i+1)%pts.length], len = Math.hypot(b[0]-a[0], b[1]-a[1]), nx = (b[1]-a[1])/len*r, ny = -(b[0]-a[0])/len*r;
    out.push(seg(a[0]+nx, a[1]+ny, b[0]+nx, b[1]+ny)); if (r > 0) out.push(circ(a[0], a[1], r));
  });
  return out;
}
const ends = (e, f) => { if (e.s){ f(e.x0, e.y0); f(e.x1, e.y1); } else { f(e.x-e.r, e.y); f(e.x, e.y-e.r); f(e.x+e.r, e.y); f(e.x, e.y+e.r); } };

// q yerindeyken o'nun yasak bölgesi: üstten sınır ve düşey aralık
function pairOf(prob, q, o){
  const key = q.id*prob.ids+o.id;
  let k = prob.pairs.get(key);
  if (k) return k;
  const gap = prob.gap, pts = [];
  for (const a of q.fp.pts) for (const b of o.fp.pts) pts.push([a[0]-b[0], a[1]-b[1]]);
  k = { pts:hull(pts), r:q.fp.r+o.fp.r+gap, memo:new Map(), into:q.hole-o.fp.r-gap, around:o.hole-q.fp.r-gap, flip:q.fp.pts };
  k.elems = outline(k);
  if (q.hole && within(o.fp.pts, 0, 0, k.into)) k.elems.push(...o.fp.pts.map(v => circ(-v[0], -v[1], Math.max(0, k.into))));
  if (o.hole && within(q.fp.pts, 0, 0, k.around)) k.elems.push(...q.fp.pts.map(v => circ(v[0], v[1], Math.max(0, k.around))));
  k.reach = Math.max(...k.pts.map(v => Math.hypot(...v)))+k.r;
  const top = q.ex[2][1]-o.ex[2][0]+gap, low = q.ex[2][0]-o.ex[2][1]-gap;
  const ball = (q.shape === "sphere" ? q.p[0]/2 : 0) + (o.shape === "sphere" ? o.p[0]/2 : 0) + gap;
  const sup = v => {
    const a = supportPoint(q.shape, q.p, q.R, v), b = supportPoint(o.shape, o.p, o.R, [-v[0],-v[1],-v[2]]), s = ball/Math.hypot(...v);
    return [a[0]-b[0]+s*v[0], a[1]-b[1]+s*v[1], a[2]-b[2]+s*v[2]];
  };
  const both = q.prism && o.prism ? 1 : q.shape === "sphere" && o.shape === "sphere" ? 2 : 0;
  k.span = (x, y) => {                                // [alt, üst] yasak aralığı veya null
    if (x*x+y*y >= k.reach*k.reach || gapTo(k, x, y) >= -MM) return null;
    if (q.hole && within(o.fp.pts, x, y, k.into)) return null;
    if (o.hole && within(q.fp.pts, -x, -y, k.around)) return null;
    if (both === 1) return [low, top];
    if (both === 2){ const t = Math.sqrt(Math.max(0, k.r*k.r-x*x-y*y)); return [-t, t]; }
    const id = x.toFixed(6)+","+y.toFixed(6);
    let s = k.memo.get(id);
    if (s === undefined){
      const pad = 1+(top-low)*0.01, hi = castVertical(sup, x, y, top+pad, -1), lo = hi === null ? null : castVertical(sup, x, y, low-pad, 1);
      s = hi === null || lo === null || hi-lo <= MM ? null : [lo, hi];
      if (k.memo.size < 20000) k.memo.set(id, s);
    }
    return s;
  };
  prob.pairs.set(key, k);
  return k;
}

// Tabanın örnek noktaları: destek oranı bunların altındaki düz yüzeylerle ölçülür
function basePoints(o){
  if (o.base) return o.base;
  const out = [], { shape, p, R } = o, N = 12;
  if (shape === "sphere") out.push([0,0]);
  else if (shape !== "box" && Math.abs(R[2][2]) < 1e-9){
    const h = bbox(shape, p)[2]/2;
    for (let i = 0; i < 24; i++){ const s = ((i+.5)/12-1)*h; out.push([R[0][2]*s, R[1][2]*s]); }
  } else for (let i = 0; i < N; i++) for (let j = 0; j < N; j++){
    const x = o.ex[0][0]+(i+.5)/N*(o.ex[0][1]-o.ex[0][0]), y = o.ex[1][0]+(j+.5)/N*(o.ex[1][1]-o.ex[1][0]);
    if (gapTo(o.fp, x, y) <= 0 && Math.hypot(x, y) >= o.hole) out.push([x, y]);
  }
  return o.base = out;
}

function packContact(prob, seq, deadline = Infinity){
  const { types, floor, ceil, gap, round } = prob, support = (prob.state.support || 0)/100, side = (seq.rule || 0) & 1, stack = (seq.rule || 0) > 1;
  const placed = [], out = [], unplaced = [], lists = new Array(prob.ids);
  let currentTop = floor, timedOut = false;

  const supported = (o, x, y, z) => {
    const low = z+o.ex[2][0]; if (low <= floor+1e-5) return true;
    const under = placed.filter(q => q.o.flat && Math.abs(q.z+q.o.ex[2][1]+gap-low) <= 1e-5);
    if (!under.length) return false;
    const pts = basePoints(o); let n = 0;
    for (const [a,b] of pts) if (under.some(q => gapTo(q.o.fp, x+a-q.x, y+b-q.y) <= 1e-9 && Math.hypot(x+a-q.x, y+b-q.y) >= q.o.hole)) n++;
    return n >= support*pts.length-1e-9;
  };
  // `from` yüksekliğinden başlayarak boş olan en alçak yer; tavana sığmıyorsa Infinity
  const rest = (o, c, from) => {
    let z = from;
    for (let again = true; again; ){
      again = false;
      for (const s of c.spans) if (z > s[0]+MM && z < s[1]-MM){ z = s[1]; again = true; }
    }
    return z+o.ex[2][1] <= ceil+MM ? z : Infinity;
  };
  // Destek şartı: en alçak yer desteksizse daha yukarıdaki oturma yüzeylerini dene
  const standing = (o, c) => {
    if (!support || supported(o, c.x, c.y, c.free)) return c.free;
    for (const t of c.spans.map(s => s[1]).sort((a,b) => a-b)){
      const z = t > c.free ? rest(o, c, t) : Infinity;
      if (z !== Infinity && supported(o, c.x, c.y, z)) return z;
    }
    return Infinity;
  };
  const crowded = (o, c, z) => placed.some(q => {      // sınır kutusu başka birininkiyle iç içe mi?
    const at = [c.x, c.y, z], to = [q.x, q.y, q.z];
    return o.ex.every((e, i) => at[i]+e[0] < to[i]+q.o.ex[i][1]-1e-5 && at[i]+e[1] > to[i]+q.o.ex[i][0]+1e-5);
  });

  // Son yerleşenlerin doğurduğu aday konumları ekle
  function sync(o){
    let L = lists[o.id];
    const add = (x, y, loose) => {
      const key = Math.round(x*1e4)+","+Math.round(y*1e4);
      if (L.seen.has(key) || !o.fits(x, y)) return;
      L.seen.add(key); L.cands.push({ x, y, loose, spans:[], n:0, free:floor-o.ex[2][0] });
    };
    if (!L){ L = lists[o.id] = { n:0, cands:[], seen:new Set(), loci:[], known:new Set() }; for (const [x,y,l] of o.start) add(x, y, l); }
    for (; L.n < placed.length; L.n++){
      const q = placed[L.n], spot = q.o.id+","+q.x.toFixed(4)+","+q.y.toFixed(4);
      if (L.known.has(spot)) continue;                // aynı izdüşüm: yeni temas noktası doğmaz
      L.known.add(spot);
      const k = pairOf(prob, q.o, o), E = k.elems.map(e => moved(e, q.x, q.y)), hit = (x, y) => add(x, y, 0);
      for (const e of E){ for (const w of o.walls) meet(e, w, hit); ends(e, (x, y) => add(x, y, 1)); }
      for (const l of L.loci){
        if (Math.hypot(l.x-q.x, l.y-q.y) > l.reach+k.reach+MM) continue;
        for (const e of E) for (const f of l.E) meet(e, f, hit);
        if (!o.prism) add((l.x+q.x)/2, (l.y+q.y)/2, 1);      // iki parçanın arasındaki oluk
      }
      add(q.x, q.y, 1);
      for (const i of [0,1]) for (const j of [0,1]) add(q.x+q.o.ex[0][i]-o.ex[0][i], q.y+q.o.ex[1][j]-o.ex[1][j], 1);
      L.loci.push({ E, x:q.x, y:q.y, reach:k.reach });
    }
    return L;
  }
  /* Parça eklendikçe bir adayın boş yüksekliği yalnızca artabilir. Eski değer alt
     sınırdır: en iyiyi bu değerle bile geçemeyen aday yeniden hesaplanmaz.     */
  function findSpot(oris){
    let best = null, key = null;
    const r = v => Math.round(v*1e4)/1e4;
    const rank = (o, c, z, nested) => [nested, r(Math.max(currentTop, z+o.ex[2][1])), r(z+o.ex[2][1]), r(z+o.ex[2][0]), c.loose,
      ...(!side ? [r(c.y+o.ex[1][0]), r(c.x+o.ex[0][0])] : round ? [-r(Math.hypot(c.x, c.y)), r(c.y), r(c.x)] : [r(c.x+o.ex[0][0]), r(c.y+o.ex[1][0])])];
    for (const o of oris){
      const L = sync(o);
      let dead = false, tick = 0;
      for (const c of L.cands){
        if (!(++tick & 31) && performance.now() > deadline){ timedOut = true; return null; }
        let lost = key && compareTuple(rank(o, c, c.free, 0), key) >= 0;
        while (!lost && c.n < placed.length){
          const q = placed[c.n++], s = pairOf(prob, q.o, o).span(c.x-q.x, c.y-q.y);
          if (!s) continue;
          c.spans.push([s[0]+q.z, s[1]+q.z]);
          const z = rest(o, c, c.free);
          if (z === c.free) continue;
          c.free = z;
          if (z === Infinity) lost = dead = true;
          else if (key) lost = compareTuple(rank(o, c, z, 0), key) >= 0;
        }
        if (lost) continue;
        const z = standing(o, c); if (z === Infinity) continue;
        const k = rank(o, c, z, stack && crowded(o, c, z) ? 1 : 0);
        if (!key || compareTuple(k, key) < 0){ key = k; best = { o, x:c.x, y:c.y, z }; }
      }
      if (dead) L.cands = L.cands.filter(c => c.free !== Infinity);
    }
    return best;
  }

  for (const g of seq){
    const oris = types[g.t].oris;
    if (!timedOut && performance.now() > deadline) timedOut = true;
    let hit = null;
    if (!timedOut && g.o >= 0 && g.o < oris.length) hit = findSpot([oris[g.o]]);
    if (!timedOut && !hit) hit = findSpot(oris.filter(o => o.straight));
    if (!timedOut && !hit) hit = findSpot(oris.filter(o => !o.straight));
    if (!hit){ unplaced.push(g.t); continue; }
    placed.push(hit); currentTop = Math.max(currentTop, hit.z+hit.o.ex[2][1]);
    out.push(piece(types[g.t], g.t, hit.o.R, [hit.x, hit.y, hit.z]));
  }
  return summarize(prob, out, unplaced, timedOut);
}

/* ============================================================
   SONUÇ
   ============================================================ */
function summarize(prob, placed, unplaced, timedOut){
  const { state, types } = prob, c = state.container, bb = bbox(c.shape, c.p), floor = -bb[2]/2;
  let topZ = 0, vol = 0, mass = 0;
  const m = [0,0,0];
  for (const pl of placed){
    const t = types[pl.t], v = volume(t.shape, t.p), k = t.mass ?? v/1e6, cz = cogLocalZ(t.shape, t.p);
    vol += v; mass += k;
    for (let a = 0; a < 3; a++) m[a] += k*(pl.pos[a] + pl.R[a][2]*cz);
    topZ = Math.max(topZ, pl.max[2]-floor);
  }
  return { placed, unplaced, timedOut, placedVol:vol, mass, topZ,
           envelopeVol:volume(c.shape, c.p)/bb[2]*topZ,
           cogX:mass ? m[0]/mass : 0, cogY:mass ? m[1]/mass : 0, cogZ:mass ? m[2]/mass-floor : 0 };
}

/* Arama sırasında hafif tutulan sonucu arayüzün kullandığı biçime çevir.
   Parçalar alttan üste sıralanır: her parça, altındakilerden sonra gelir. */
function present(prob, r, probs = [prob]){
  const info = t => { const { name, shape, p, color, mass, index } = prob.types[t]; return { name, shape, p, color, mass, itemIndex:index }; };
  const fit = new Map();
  const why = t => {                                  // boş konteynere tek başına da sığmıyor mu?
    if (!fit.has(t)) fit.set(t, probs.some(q => q.pack(q, [{ t, o:-1 }]).placed.length) ? "space" : "size");
    return fit.get(t);
  };
  const method = prob.contact ? "contact" : prob.exact ? "exact" : "voxel";
  const g = prob.exact ? null : { nx:prob.nx, ny:prob.ny, nz:prob.nz, cs:prob.cs, capacity:prob.capacity };
  return { ...r, method, exact:prob.exact, grid:g, oriTotal:prob.types.reduce((n,t) => n+t.oris.length, 0),
    lowerZ:r.unplaced.length ? 0 : lowerBoundZ(prob.state),
    placed:r.placed.slice().sort((a,b) => compareTuple([a.min[2],a.min[1],a.min[0]], [b.min[2],b.min[1],b.min[0]]))
      .map(pl => ({ ...info(pl.t), vol:volume(prob.types[pl.t].shape, prob.types[pl.t].p), R:pl.R, pos:pl.pos, min:pl.min, max:pl.max })),
    unplaced:r.unplaced.map(t => ({ ...info(t), reason:why(t) })) };
}

/* Tüm parçalar yerleştiğinde yığın bundan alçak olamaz: toplam hacim / taban alanı
   ve her parçanın izin verilen yönelimlerdeki en küçük yüksekliği.             */
function lowerBoundZ(state){
  const c = state.container, area = volume(c.shape, c.p)/bbox(c.shape, c.p)[2];
  let vol = 0, min = 0;
  for (const it of live(state)){
    const [a,b] = it.p, bb = bbox(it.shape, it.p);
    vol += it.qty*volume(it.shape, it.p);
    min = Math.max(min, it.rot === "none" ? bb[2]
      : it.shape === "cone" ? Math.min(b, a*b/Math.hypot(a/2, b)) : Math.min(...bb));
  }
  return Math.max(vol/area, min);
}

function compareTuple(a, b){
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}
// Öncelikler sırayla karşılaştırılır. Yuvarlama, kayan nokta gürültüsünü iyileşme saymamak içindir.
function resultKey(r, obj){
  const n = -r.placed.length, q = v => Math.round(v*1e4)/1e4;
  if (obj === "fill")  return [-q(r.placedVol), n, q(r.topZ), q(r.cogZ)];
  if (obj === "count") return [n, -q(r.placedVol), q(r.topZ), q(r.cogZ)];
  if (obj === "cog")   return [n, q(r.cogZ), q(r.topZ), -q(r.placedVol)];
  return [n, q(r.envelopeVol), q(r.cogZ), -q(r.placedVol)];
}

/* ============================================================
   ARAMA
   ============================================================ */
function seededRandom(seed){
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
const sortKeys = {
  vol:    t => -volume(t.shape, t.p),
  bbox:   t => { const b = bbox(t.shape, t.p); return -b[0]*b[1]*b[2]; },
  height: t => -Math.max(...bbox(t.shape, t.p)),
  base:   t => { const b = bbox(t.shape, t.p).sort((x,y) => y-x); return -b[0]*b[1]; },
  list:   () => 0,
};
function sequence(prob, order){
  const k = prob.types.map(sortKeys[order]);
  return prob.types.map((_, i) => i).sort((a,b) => k[a]-k[b] || a-b)
    .flatMap(t => Array.from({ length:prob.types[t].qty }, () => ({ t, o:-1 })));
}
function shuffled(seq, rnd){
  const s = seq.slice();
  for (let i = s.length-1; i > 0; i--){ const j = Math.floor(rnd()*(i+1)); [s[i],s[j]] = [s[j],s[i]]; }
  return s;
}
const randomOri = (prob, t, rnd) => { const k = prob.types[t].oris.length; return k > 1 ? Math.floor(rnd()*(k+1))-1 : -1; };
const scattered = (prob, seq, rnd) => shuffled(seq, rnd).map(g => ({ t:g.t, o:randomOri(prob, g.t, rnd) }));
// Komşu dizi: takas / taşıma / blok ters çevirme / yönelim değiştirme
function neighbor(prob, seq, rnd){
  const s = seq.slice(), n = s.length;
  if (prob.contact) s.rule = rnd() < 0.15 ? Math.floor(rnd()*4) : seq.rule || 0;   // 1: duvar boyunca / sol-ön · 2: iç içe geçmeyen düzgün istif
  const pick = () => Math.floor(rnd()*n), r = rnd();
  const turn = t => randomOri(prob, t, rnd);
  if (r < 0.3){ const i = pick(), j = pick(); [s[i],s[j]] = [s[j],s[i]]; }
  else if (r < 0.55){ const [x] = s.splice(pick(), 1); s.splice(pick(), 0, x); }
  else if (r < 0.65){
    let i = pick(), j = pick(); if (i > j) [i,j] = [j,i];
    s.splice(i, j-i+1, ...s.slice(i, j+1).reverse());
  }
  else if (r < 0.9){ const i = pick(); s[i] = { t:s[i].t, o:turn(s[i].t) }; }
  else { const t = s[pick()].t, o = turn(t); for (let i = 0; i < n; i++) if (s[i].t === t) s[i] = { t, o }; }
  return s;
}
function seqKey(seq){                                 // 2×32 bit özet: aynı dizi iki kez denenmez
  let a = 0x811c9dc5 ^ (seq.rule || 0), b = 5381;
  for (const g of seq){ const v = g.t*64+g.o+1; a = Math.imul(a^v, 0x01000193); b = (Math.imul(b, 33)+v) | 0; }
  return a*4294967296 + (b>>>0);
}

/* Durum bir kopyadır; ana iş parçacığındaki düzenleme çalışan aramayı etkilemez.
   `worker` aynı projeyi paralel arayan işçileri farklı tohumlarla ayırır.      */
function optimize(input, emit, worker = 0){
  const state = validateState(input), start = performance.now(), ms = state.budget*1000;
  const elapsed = () => performance.now()-start;
  const rnd = seededRandom(20260906 + worker*7919);
  let best = null, bestKey = null, bestProb = null, evals = 0, improved = 0, lastEmit = -Infinity, exhausted = false;

  const report = fresh => {
    if (!fresh && elapsed()-lastEmit < 100) return;
    lastEmit = elapsed();
    emit({ type:"progress", evals, improved, elapsed:lastEmit, key:bestKey, metric:metricOf(best, state.obj),
           placed:best.placed.length, ...(fresh ? { result:present(bestProb, best, probs) } : {}) });
  };
  const probs = [], bests = new Map();
  // Bir hazırlık üzerinde `until` anına kadar ara; ikinci çağrı yöntemin kendi en iyisinden sürdürür
  function search(prob, until){
    if (!probs.includes(prob)) probs.push(prob);
    const deadline = ms ? start+until : Infinity;
    const base = sequence(prob, "vol");
    const seeds = ms ? ["vol","height","base","bbox","list"].map(o => sequence(prob, o)) : [sequence(prob, state.order)];
    for (let i = 0; i < worker % seeds.length; i++) seeds.push(seeds.shift());
    if (prob.contact && ms) { const plain = seeds.slice(); for (const rule of [2,1,3]) for (const s of plain) seeds.push(Object.assign(s.slice(), { rule })); }
    if (ms) for (let i = 0; i < 4; i++) seeds.push(shuffled(base, rnd));
    if (bests.has(prob)) seeds.splice(0, Infinity, bests.get(prob).seq);
    const seen = new Set();
    let cur = null, curKey = null, local = null, localKey = null, stale = 0, dup = 0, first = true;
    let done = false;
    while (first || (ms && elapsed() < until)){
      const seq = seeds.shift() || neighbor(prob, cur, rnd), id = seqKey(seq);
      if (seen.has(id)){
        // Komşuluk tükendiyse rastgele yeni bir başlangıç; onlar da hep tanıdıksa arama uzayı bitmiştir.
        if (++dup > 2000){ done = true; break; }
        if (!seeds.length && dup > 200){ seeds.push(scattered(prob, base, rnd)); curKey = null; }
        continue;
      }
      dup = 0; if (seen.size < 200_000) seen.add(id);
      // Hiç sonuç yokken yarım geçiş de değerlidir; sonrasında yarım geçişler atılır.
      const r = prob.pack(prob, seq, deadline), key = resultKey(r, state.obj);
      first = false; evals++;
      if (r.timedOut && best && compareTuple(key, bestKey) >= 0) break;
      if (!bests.has(prob) || compareTuple(key, bests.get(prob).key) < 0) bests.set(prob, { seq, key });
      if (!best || compareTuple(key, bestKey) < 0){
        best = r; bestKey = key; bestProb = prob; improved++; report(true);
      } else report(false);
      if (!localKey || compareTuple(key, localKey) < 0){ local = seq; localKey = key; stale = 0; } else stale++;
      // Öncelik sırası her ölçekte korunur; azalan olasılıkla kötü adım da kabul edilir.
      const t = 1-elapsed()/(ms || 1);
      if (!curKey || compareTuple(key, curKey) <= 0 || (!seeds.length && rnd() < 0.04*t)){ cur = seq; curKey = key; }
      if (stale > 400){ cur = local; curKey = localKey; stale = 0; }
      if (r.timedOut || !seq.length) break;
    }
    return done;
  }

  if (isExact(state) || !live(state).length) exhausted = search(prepareExact(state), ms);
  else {
    // Önce yöntemler sırayla denenir, kalan süre o ana dek en iyi sonucu verene ayrılır.
    const boxes = allBoxes(state);
    let all = !boxes || search(prepareExact(state), ms*0.2);
    all = search(prepareContact(state), ms*(boxes ? 0.45 : 0.35)) && all;
    try { all = search(prepareVoxel(state, ms ? start+ms : Infinity, ms ? start+ms*0.55 : Infinity), ms*0.7) && all; }
    catch (err){ if (!best.placed.length) throw err; }          // ızgara kurulamıyorsa ızgarasız sonuç geçerlidir
    exhausted = all;
    if (ms && !all) search(bestProb, ms);
  }
  const result = present(bestProb, best, probs);
  Object.assign(result, { evals, improved, exhausted });
  emit({ type:"done", result, key:bestKey, evals, improved, elapsed:elapsed() });
  return result;
}
const metricOf = (r, obj) => obj === "fill" ? r.placedVol : obj === "cog" ? r.cogZ : obj === "count" ? r.placed.length : r.topZ;

// Tek geçiş: testler ve komut satırı kullanımı için
function pack(state, { method = isExact(state) ? "exact" : "voxel", deadline } = {}){
  const prob = method === "exact" ? prepareExact(state) : method === "contact" ? prepareContact(state) : prepareVoxel(state, deadline);
  return present(prob, prob.pack(prob, sequence(prob, state.order || "vol"), deadline));
}

/* ============================================================
   PROJE MODELİ
   ============================================================ */
const PALETTE = ["#4da3ff","#ffb454","#57d38c","#ff6b6b","#c07bff","#3fd0d0","#ffe066","#ff8fb1","#7ea6ff","#9ad14b"];
const ROT_MODES = ["none","axis90","free"], OBJECTIVES = ["fill","count","minz","cog"];
const BUDGETS = [0,3,10,30], FREE_STEPS = [90,45,30], SUPPORTS = [0,50,75,100];

function defaultState(){
  return {
    container:{ shape:"box", p:[600,400,400] },
    items:[
      { name:"Kutu A",   shape:"box",      p:[200,150,100], qty:4, rot:"axis90", color:PALETTE[0], mass:null },
      { name:"Silindir", shape:"cylinder", p:[120,220,0],   qty:3, rot:"axis90", color:PALETTE[1], mass:null },
      { name:"Küre",     shape:"sphere",   p:[130,0,0],     qty:2, rot:"axis90", color:PALETTE[2], mass:null },
    ],
    cell:10, autoCell:true, order:"vol", obj:"minz", budget:3, freeStep:45, clearance:0, support:0,
  };
}

// Eski kayıtları güncel alanlara çevirir; girdiyi değiştirmez.
function migrate(old){
  if (!old || typeof old !== "object" || !old.container || !Array.isArray(old.items)) throw new Error("Geçersiz proje dosyası.");
  const s = JSON.parse(JSON.stringify(old)), legacyRot = s.rot === false ? "none" : "axis90";
  for (const it of s.items){
    if (!it || typeof it !== "object") throw new Error("Geçersiz parça.");
    if (!ROT_MODES.includes(it.rot)) it.rot = legacyRot;
  }
  if (typeof s.autoCell !== "boolean") s.autoCell = false;                 // elle girilmiş değeri koru
  if (s.effort != null) s.budget = s.effort > 0 ? 3 : 0;                   // eski deneme sayısı → süre
  if (!BUDGETS.includes(s.budget)) s.budget = 3;
  if (!FREE_STEPS.includes(s.freeStep)) s.freeStep = 45;
  if (!OBJECTIVES.includes(s.obj)) s.obj = "minz";
  if (s.clearance == null) s.clearance = s.gap ? Number(s.cell) || 0 : 0;  // eski "1 voksel boşluk"
  if (s.support == null) s.support = 0;
  return s;
}

function validateState(s){
  if (!s || typeof s !== "object" || !s.container || !Array.isArray(s.items)) throw new Error("Geçersiz proje dosyası.");
  const dimension = (shape, p, label) => {
    if (!Object.hasOwn(SHAPES, shape) || !Array.isArray(p) || p.length !== 3) throw new Error(label+": şekil veya ölçüler geçersiz.");
    const dims = p.map(Number);
    if (dims.some(x => !Number.isFinite(x))) throw new Error(label+": ölçüler sonlu sayılar olmalı.");
    SHAPES[shape].fields.forEach((f, i) => {
      if (!f) dims[i] = 0;
      else if (dims[i] > 1e6 || dims[i] < (shape === "tube" && i === 1 ? 0 : 0.001)) throw new Error(label+": ölçüler 0,001–1.000.000 mm aralığında olmalı.");
    });
    if (shape === "tube" && dims[1] >= dims[0]) throw new Error(label+": iç çap dış çaptan küçük olmalı.");
    return dims;
  };
  if (!["box","cylinder","tube"].includes(s.container.shape)) throw new Error("Geçersiz konteyner şekli.");
  const container = { shape:s.container.shape, p:dimension(s.container.shape, s.container.p, "Konteyner") };
  if (s.items.length > 200) throw new Error("En fazla 200 parça türü kullanılabilir.");
  const items = s.items.map((it, i) => {
    if (!it || typeof it !== "object") throw new Error("Geçersiz parça.");
    const label = "Parça "+(i+1), p = dimension(it.shape, it.p, label), qty = Number(it.qty);
    if (!Number.isInteger(qty) || qty < 0 || qty > 2000) throw new Error(label+": adet 0–2000 aralığında tam sayı olmalı.");
    if (!ROT_MODES.includes(it.rot)) throw new Error(label+": geçersiz dönüş.");
    const mass = it.mass == null || it.mass === "" ? null : Number(it.mass);
    if (mass !== null && (!Number.isFinite(mass) || mass <= 0 || mass > 1e12)) throw new Error(label+": kütle pozitif ve sonlu olmalı.");
    if (typeof it.name !== "string" || it.name.length > 200) throw new Error(label+": ad en fazla 200 karakter olmalı.");
    if (typeof it.color !== "string" || !/^#[0-9a-f]{6}$/i.test(it.color)) throw new Error(label+": geçersiz renk.");
    return { name:it.name, shape:it.shape, p, qty, rot:it.rot, color:it.color, mass };
  });
  if (items.reduce((n, it) => n+it.qty, 0) > 2000) throw new Error("Toplam en fazla 2000 parça kullanılabilir.");
  const cell = Number(s.cell), clearance = Number(s.clearance ?? 0), support = Number(s.support ?? 0);
  if (!Number.isFinite(cell) || cell < 0.05 || cell > 1e6) throw new Error("Çözünürlük 0,05–1.000.000 mm aralığında olmalı.");
  if (!Number.isFinite(clearance) || clearance < 0 || clearance > 1e5) throw new Error("Boşluk 0–100.000 mm aralığında olmalı.");
  if (!OBJECTIVES.includes(s.obj) || !Object.hasOwn(sortKeys, s.order) || !BUDGETS.includes(s.budget)
      || !FREE_STEPS.includes(s.freeStep) || !SUPPORTS.includes(support)) throw new Error("Geçersiz algoritma ayarları.");
  return { container, items, cell, autoCell:!!s.autoCell, obj:s.obj, order:s.order, budget:s.budget, freeStep:s.freeStep, clearance, support };
}

/* ---------- Otomatik çözünürlük ----------
   Üst sınır incelikten gelir (en ince özellik ~8 hücre), alt sınır bütçeden
   (toplam hücre). Aradaki adaylardan ölçüleri en az yuvarlayan seçilir: 200 mm'lik
   kutu 12 mm hücreyle 204 mm yer kaplar, 10 mm hücreyle tam 200 mm.            */
const AUTO_SPAN = 8, AUTO_CELLS = 1_200_000;
const LADDER = [0.05,0.1,0.2,0.25,0.5,0.75,1,1.5,2,2.5,3,4,5,6,8,10,12,15,20,25,30,40,50,60,80,100];
function autoCell(state){
  const bb = bbox(state.container.shape, state.container.p), items = live(state);
  const floor = Math.max(0.05, Math.cbrt(bb[0]*bb[1]*bb[2]/AUTO_CELLS));
  if (!items.length || !bb.every(v => v > 0)) return { cell:Math.ceil(floor*100)/100, coarse:false };
  let thin = Math.min(...bb);
  for (const it of items){
    for (const d of bbox(it.shape, it.p)) thin = Math.min(thin, d);
    if (it.shape === "tube") thin = Math.min(thin, (it.p[0]-it.p[1])/2);   // ince özellik et kalınlığıdır
  }
  const fine = thin/AUTO_SPAN, coarse = floor > fine;
  const lo = coarse ? floor : Math.max(floor, fine/3), hi = coarse ? floor*1.6 : fine;
  const cand = new Set(LADDER);
  for (const it of items) for (const d of bbox(it.shape, it.p)) for (let k = 1; k <= 60; k++) cand.add(Math.round(d/k*1000)/1000);
  const total = items.reduce((v, it) => v+it.qty*volume(it.shape, it.p), 0);
  const cost = c => {
    let w = 0;
    for (const it of items)
      w += it.qty*volume(it.shape, it.p)/total*(bbox(it.shape, it.p).reduce((v, d) => v*Math.ceil(d/c-EPS)*c/d, 1)-1);
    const used = bb.reduce((v, d) => v*Math.floor(d/c+EPS)*c/d, 1);
    const curved = items.some(it => it.shape !== "box") || state.container.shape !== "box";
    return w + (1-used) + (curved ? 0.35*c/thin : 0);                     // eğri yüzeyde ince hücre daha az yer kaybettirir
  };
  let best = null, bestCost = Infinity;
  for (const c of cand) if (c >= lo-1e-9 && c <= hi+1e-9){
    const v = cost(c)+0.002*(hi-c)/hi;                                     // eşitlikte kaba hücre daha hızlıdır
    if (v < bestCost){ best = c; bestCost = v; }
  }
  return { cell:best ?? Math.max(0.05, Math.ceil((coarse ? lo : hi)*1000)/1000), coarse, wanted:fine };
}

return { SHAPES, PALETTE, bbox, convertDims, volume, inside, extent, voxelizeRotated, orientations, isStable, isExact, gridOf,
         pack, optimize, resultKey, compareTuple, lowerBoundZ, defaultState, migrate, validateState, autoCell };
}
if (typeof module !== "undefined") module.exports = { createPackingEngine };
