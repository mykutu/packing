const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPackingEngine}=require('../packing-core.js');
const e=createPackingEngine();
const item=(shape,p,extra={})=>({shape,p,name:shape,color:'#abcdef',qty:1,rot:'none',mass:null,...extra});
const cfg=(items,extra={})=>({container:{shape:'box',p:[20,20,20]},items,cell:1,order:'list',obj:'minz',budget:0,freeStep:45,clearance:0,support:0,autoCell:false,...extra});
const voxel=(c,o={})=>e.pack(c,{method:'voxel',...o});
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);
const world=(pl,q)=>pl.R.map((row,i)=>pl.pos[i]+row.reduce((s,r,j)=>s+r*q[j],0));
const local=(pl,q)=>[0,1,2].map(i=>pl.R.reduce((s,row,j)=>s+row[i]*(q[j]-pl.pos[j]),0));
function random(seed){return ()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/2**32);}
function sampleSolid(shape,p,rnd,n){
 const bb=e.bbox(shape,p),out=[];
 for(let tries=0;out.length<n&&tries<n*2000;tries++){
  const q=bb.map(d=>(rnd()-.5)*d);
  if(e.inside(shape,p,...q)) out.push(q);
 }
 assert.equal(out.length,n);return out;
}
function verifySamples(r,c,n=200){
 const rnd=random(123);
 for(const pl of r.placed) for(const q of sampleSolid(pl.shape,pl.p,rnd,n)){
  const w=world(pl,q);assert.ok(e.inside(c.shape,c.p,...w),'container escape');
  for(const other of r.placed) if(other!==pl) assert.ok(!e.inside(other.shape,other.p,...local(other,w)),'solid overlap');
 }
 assert.ok(r.placedVol<=e.volume(c.shape,c.p)+1e-6);
}
// Independent separating-axis theorem for rotated rectangular solids.
function boxesOverlap(a,b){
 const axes=p=>[0,1,2].map(i=>p.R.map(row=>row[i]));
 const A=axes(a),B=axes(b),dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
 const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
 const d=a.pos.map((v,i)=>v-b.pos[i]);
 for(const axis of [...A,...B,...A.flatMap(a=>B.map(b=>cross(a,b)))]){
  if(Math.hypot(...axis)<1e-8)continue;
  const radius=(pl,axes)=>axes.reduce((s,a,i)=>s+Math.abs(dot(a,axis))*pl.p[i]/2,0);
  if(Math.abs(dot(d,axis))>=radius(a,A)+radius(b,B)-1e-8)return false;
 }
 return true;
}
test('exact-size boxes fit, 10.4 mm regression never overlaps or overflows',()=>{
 for(const width of [10,10.4]){
  const c=cfg([item('box',[width,10,10],{qty:2})],{container:{shape:'box',p:[20,10,10]}}),r=voxel(c);
  assert.equal(r.placed.length,width===10?2:1);verifySamples(r,c.container);
 }
});
test('oversize objects are rejected before allocating masks',()=>{
 for(const method of ['voxel','exact']){const r=e.pack(cfg([item('box',[1e6,1e6,1e6])]),{method});assert.equal(r.placed.length,0);assert.equal(r.unplaced.length,1);assert.equal(r.unplaced[0].reason,'size');}
});
test('grid coarser than container fails explicitly',()=>assert.throws(()=>voxel(cfg([],{cell:30})),/Çözünürlük/));
test('non-multiple dimensions respect actual floor and walls',()=>{
 const c=cfg([item('box',[3.3,4.1,5.7],{qty:15,rot:'axis90'})],{container:{shape:'box',p:[19.7,17.3,14.9]},cell:1.5});
 for(const method of ['voxel','exact'])verifySamples(e.pack(c,{method}),c.container);
});
test('all shape masks cover independently sampled real solids at free rotations',()=>{
 const rnd=random(921);
 for(const [shape,p] of [['box',[7.3,4.7,3.1]],['cylinder',[6.4,9.3,0]],['sphere',[6.3,0,0]],['cone',[7.2,9.7,0]],['tube',[7.4,6.6,8.3]]]){
  const points=sampleSolid(shape,p,rnd,120);
  for(const R of e.orientations(shape,p,'free',45)){
   const m=e.voxelizeRotated(shape,p,1.5,R);
   for(const q of points){
    const w=R.map(row=>row.reduce((s,r,i)=>s+r*q[i],0));
    const ix=w.map((v,i)=>Math.floor((v-m.lo[i])/1.5));
    assert.ok(ix.every((v,i)=>v>=0&&v<[m.nx,m.ny,m.nz][i]),'mask bounds');
    assert.equal(m.cells[(ix[2]*m.ny+ix[1])*m.nx+ix[0]],1,shape+' mask omitted real solid');
   }
  }
 }
});
test('mixed solids fit within curved container and outside tube bore',()=>{
 for(const container of [{shape:'cylinder',p:[24,17,0]},{shape:'tube',p:[26,10,17]}]){
  const c=cfg([item('box',[3.3,4.7,2.8],{qty:6,rot:'free'}),item('cylinder',[4.2,6.1,0],{qty:3,rot:'free'}),item('cone',[4.8,7.3,0],{qty:3,rot:'free'}),item('sphere',[4.4,0,0],{qty:3}),item('tube',[5.7,3.2,4.8],{qty:2,rot:'free'})],{container,cell:1.5});
  const r=e.pack(c);assert.ok(r.placed.length>=8);verifySamples(r,container,300);
 }
});
test('independent SAT and vertex containment for free rotated boxes',()=>{
 for(let seed=1;seed<=6;seed++){
  const rnd=random(seed),items=Array.from({length:8},()=>item('box',[3+rnd()*6,3+rnd()*5,2+rnd()*5],{rot:'free'}));
  const c=cfg(items),r=e.pack(c);assert.ok(r.placed.length>0);
  for(const a of r.placed){
   for(const x of [-1,1])for(const y of [-1,1])for(const z of [-1,1]){
    const q=world(a,[x*a.p[0]/2,y*a.p[1]/2,z*a.p[2]/2]);assert.ok(q.every(v=>Math.abs(v)<=10+1e-8));
   }
   for(const b of r.placed)if(a!==b)assert.ok(!boxesOverlap(a,b));
  }
 }
});
test('thin tube and small spheres retain real geometry',()=>{
 const c=cfg([item('tube',[12,11.9,8]),item('sphere',[.2,0,0],{qty:8})]);verifySamples(e.pack(c),c.container,50);
});
test('clearance is kept between pieces but not at the walls, in both methods',()=>{
 const c=cfg([item('box',[5,5,5],{qty:2})],{container:{shape:'box',p:[11,5,5]},clearance:1});
 for(const method of ['voxel','exact']){
  const r=e.pack(c,{method});assert.equal(r.placed.length,2);near(Math.abs(r.placed[0].pos[0]-r.placed[1].pos[0])-5,1);
  assert.equal(e.pack({...c,clearance:1.5},{method}).placed.length,1);
 }
});
test('minimum used Z volume considers flat orientation at the first placement',()=>{
 const r=e.pack(cfg([item('box',[4,8,12],{rot:'axis90'})]));near(r.topZ,4);near(r.envelopeVol,20*20*4);
});
test('cone center is one-quarter of height above base; mass is respected',()=>{
 const r=e.pack(cfg([item('cone',[8,12,0],{mass:2})]));near(r.cogZ,3);near(r.topZ,12);
 const r2=e.pack(cfg([item('box',[10,10,5],{mass:1}),item('box',[10,10,5],{mass:3})],{container:{shape:'box',p:[10,10,10]}}));near(r2.cogZ,6.25);
});
test('rotated cone extent comes from the real cone, not its rotated bounding box',()=>{
 near(e.extent('cone',[8,12,0],[0,Math.SQRT1_2,Math.SQRT1_2])[1],6*Math.SQRT1_2);
});
test('lexicographic priorities cannot be overwhelmed by large volumes',()=>{
 const a={placed:[{},{}],placedVol:1,topZ:100,cogZ:80,envelopeVol:1e18};
 const b={placed:[{}],placedVol:1e20,topZ:1,cogZ:1,envelopeVol:1};
 for(const obj of ['count','minz','cog'])assert.equal(e.compareTuple(e.resultKey(a,obj),e.resultKey(b,obj)),-1);
});
test('invalid import fields are rejected; accepted data is detached and normalized',()=>{
 const base=cfg([item('box',[4,4,4])]);
 for(const modify of [s=>s.items[0].shape='__proto__',s=>s.container.shape='sphere',s=>s.items[0].color='" onmouseover="x',s=>s.items[0].qty=Infinity,s=>s.items[0].qty=1.5,s=>s.items[0].p[0]=NaN,s=>s.items[0].mass=-1,s=>s.items[0]=null,s=>s.cell=0,s=>s.items[0].p=[1,2],s=>s.items[0].name='x'.repeat(201)]){
  const s=structuredClone(base);modify(s);assert.throws(()=>e.validateState(s));
 }
 const good=e.validateState(base);good.items[0].p[0]=7;assert.equal(base.items[0].p[0],4);
});
test('expired pass yields valid partial result with all remaining pieces accounted for',()=>{
 const c=cfg([item('box',[4,4,4],{qty:8})]),r=voxel(c,{deadline:performance.now()-1});
 assert.equal(r.timedOut,true);assert.equal(r.placed.length+r.unplaced.length,8);assert.ok(!('oris' in r.unplaced[0]));
});
test('single pass optimization emits a completed result for empty and normal inputs',()=>{
 for(const items of [[],[item('box',[4,8,12],{rot:'axis90'})]]){
  const events=[],r=e.optimize(cfg(items),m=>events.push(m));assert.equal(events.at(-1).type,'done');assert.equal(r.placed.length,items.length);
 }
});
test('worker serialization contains all engine dependencies',async()=>{
 const {Worker}=require('node:worker_threads');
 const source=`const {parentPort}=require('node:worker_threads'); (${createPackingEngine.toString()})().optimize(${JSON.stringify(cfg([item('box',[4,8,12],{rot:'axis90'})]))},m=>parentPort.postMessage(m));`;
 const worker=new Worker(source,{eval:true});
 const result=await new Promise((resolve,reject)=>{worker.on('message',m=>{if(m.type==='done')resolve(m.result);});worker.on('error',reject);});
 await worker.terminate();near(result.topZ,4);
});

const overlap=(a,b,gap=0)=>[0,1,2].every(i=>a.min[i]<b.max[i]+gap-1e-6&&b.min[i]<a.max[i]+gap-1e-6);
function verifyBoxes(r,c,gap=0){
 for(const a of r.placed){
  for(let i=0;i<3;i++)assert.ok(a.min[i]>=-c.p[i]/2-1e-6&&a.max[i]<=c.p[i]/2+1e-6,'container escape');
  for(const b of r.placed)if(a!==b)assert.ok(!overlap(a,b,gap),'overlap');
 }
}
// Area of the base that rests on the floor or on the top faces directly below.
function supportRatio(a,r,floor,gap=0){
 if(a.min[2]-floor<1e-6)return 1;
 let s=0;
 for(const b of r.placed)if(Math.abs(b.max[2]+gap-a.min[2])<1e-6)
  s+=Math.max(0,Math.min(a.max[0],b.max[0])-Math.max(a.min[0],b.min[0]))*Math.max(0,Math.min(a.max[1],b.max[1])-Math.max(a.min[1],b.min[1]));
 return s/((a.max[0]-a.min[0])*(a.max[1]-a.min[1]));
}
test('boxes that fill the container exactly all fit whatever their dimensions',()=>{
 const c=cfg([item('box',[200,133,100],{qty:36,rot:'axis90'})],{container:{shape:'box',p:[600,400,400]},order:'vol'});
 assert.ok(e.isExact(c));const r=e.pack(c);assert.equal(r.placed.length,36);assert.equal(r.grid,null);verifyBoxes(r,c.container);
});
test('exact method: random loads never overlap, escape, lose clearance or miss support',()=>{
 for(let seed=1;seed<=40;seed++){
  const rnd=random(seed),items=Array.from({length:6},()=>item('box',[8+rnd()*30,8+rnd()*30,8+rnd()*30],{qty:1+Math.floor(rnd()*7),rot:rnd()<.3?'none':'axis90'}));
  const clearance=seed%3?0:1.7,support=[0,50,75,100][seed%4];
  const c=cfg(items,{container:{shape:'box',p:[90,70,80]},clearance,support}),r=e.pack(c);
  assert.ok(r.placed.length>3);verifyBoxes(r,c.container,clearance);
  assert.equal(r.placed.length+r.unplaced.length,items.reduce((n,i)=>n+i.qty,0));
  if(support)for(const a of r.placed)assert.ok(supportRatio(a,r,-40,clearance)>=support/100-1e-6,'unsupported box');
 }
});
test('voxel method agrees with exact geometry for boxes, with clearance and settling',()=>{
 for(let seed=1;seed<=12;seed++){
  const rnd=random(seed+99),items=Array.from({length:5},()=>item('box',[8+rnd()*30,8+rnd()*30,8+rnd()*30],{qty:4,rot:'axis90'}));
  const clearance=seed%2?0:2.5,c=cfg(items,{container:{shape:'box',p:[90,70,80]},cell:2.3,clearance});
  verifyBoxes(voxel(c),c.container,clearance);
 }
});
test('identical pieces fill every slot although they share one resumed scan',()=>{
 // Identical pieces share one scan cursor; the last free slot must still be found.
 const r=voxel(cfg([item('box',[7,7,7],{qty:8}),item('box',[6,6,6],{qty:9}),item('box',[20,20,6])],{container:{shape:'box',p:[20,20,20]}}));
 assert.equal(r.placed.filter(p=>p.p[0]===7).length,8);
 assert.equal(r.placed.filter(p=>p.p[0]===20).length,1);
});
test('support forbids overhangs and tilted boxes but keeps stable lying cylinders',()=>{
 const tower=[item('box',[6,6,10]),item('box',[20,20,4])];
 for(const method of ['voxel','exact']){
  assert.equal(e.pack(cfg(tower),{method}).placed.length,2);
  assert.equal(e.pack(cfg(tower,{support:75}),{method}).placed.length,1);
 }
 const tilt=e.orientations('box',[4,8,12],'free',45).filter(R=>e.isStable('box',R));
 assert.ok(tilt.length&&tilt.every(R=>R[2].some(v=>Math.abs(Math.abs(v)-1)<1e-9)));
 assert.ok(e.isStable('cylinder',[[0,0,1],[0,1,0],[-1,0,0]]));
});
test('pieces rest on the floor or on a neighbour instead of floating by a grid remainder',()=>{
 const r=voxel(cfg([item('box',[20,20,3.3],{qty:3})],{cell:2}));near(r.topZ,9.9);near(r.placed[0].min[2],-10);
});
test('presentation order loads every box after the boxes below it',()=>{
 const r=e.pack(cfg([item('box',[7,5,4],{qty:30,rot:'axis90'})]));
 for(let i=1;i<r.placed.length;i++)assert.ok(r.placed[i].min[2]>=r.placed[i-1].min[2]);
});
test('a piece that cannot fit alone is told apart from one that ran out of space',()=>{
 const r=e.pack(cfg([item('box',[21,5,5]),item('box',[20,20,15],{qty:2})]));
 assert.deepEqual(r.unplaced.map(u=>u.reason).sort(),['size','space']);
});
test('no result beats the proven lower bound on stack height',()=>{
 for(const c of [cfg([item('box',[10,10,5],{qty:8,rot:'axis90'})]),cfg([item('cone',[8,12,0],{rot:'free',qty:3})]),cfg([item('cylinder',[6,9,0],{rot:'free',qty:4})])]){
  const r=e.pack(c);assert.equal(r.unplaced.length,0);assert.ok(r.topZ>=r.lowerZ-1e-9);
 }
});
test('search never returns something worse than the single pass and stops when exhausted',()=>{
 const c=cfg([item('box',[7,5,3],{qty:9,rot:'axis90'}),item('box',[4,6,9],{qty:5,rot:'axis90'})],{budget:3,order:'vol'});
 const once=e.optimize({...c,budget:0},()=>{}),events=[];
 const one=e.optimize({...c,items:[item('box',[7,5,3])]},()=>{});assert.equal(one.exhausted,true);
 const few=e.optimize({...c,items:[item('box',[7,5,3],{qty:2,rot:'axis90'})]},()=>{});assert.ok(few.exhausted);assert.equal(few.evals,49); // 7 x 7 orientation choices
 const best=e.optimize(c,m=>events.push(m));
 assert.ok(e.compareTuple(e.resultKey(best,'minz'),e.resultKey(once,'minz'))<=0);
 for(let i=1;i<events.length;i++)assert.ok(e.compareTuple(events[i].key,events[i-1].key)<=0);
 verifyBoxes(best,c.container);
});
test('automatic resolution divides the real dimensions where it can',()=>{
 const c=e.defaultState(),a=e.autoCell(c);
 for(const d of [600,400,200,150,100,120,220,130])near(d/a.cell,Math.round(d/a.cell));
 const big=e.autoCell({...c,container:{shape:'box',p:[12000,2300,2400]},items:[item('tube',[100,96,500])]});
 assert.equal(big.coarse,true);assert.ok(e.gridOf({...c,container:{shape:'box',p:[12000,2300,2400]},cell:big.cell}).reduce((a,b)=>a*b)<=1.25e6);
});
test('old project files migrate without losing meaning or mutating the input',()=>{
 const old={container:{shape:'box',p:[20,20,20]},items:[{name:'x',shape:'box',p:[4,4,4],qty:1,color:'#abcdef'}],cell:2,order:'vol',rot:false,effort:0,gap:true};
 const copy=structuredClone(old),s=e.validateState(e.migrate(old));
 assert.deepEqual(old,copy);assert.equal(s.clearance,2);assert.equal(s.budget,0);assert.equal(s.items[0].rot,'none');assert.equal(s.autoCell,false);
 assert.deepEqual(e.validateState(e.migrate(s)),s);assert.deepEqual(e.validateState(e.defaultState()),e.defaultState());
});

test('curved pieces that fit exactly are placed',()=>{
 const load=(shape,p,items,extra={})=>e.optimize(e.migrate({container:{shape,p},items:items.map(([s,d,qty=1,rot='axis90'])=>item(s,d,{qty,rot})),cell:5,autoCell:true,obj:'minz',order:'vol',freeStep:45,budget:3,...extra}),()=>{});
 for(const [name,...args] of [
  ['disks as wide as the container','cylinder',[300,400,0],[['cylinder',[300,100,0],4]]],
  ['cylinder in a pipe of the same bore','box',[300,300,400],[['tube',[300,200,400]],['cylinder',[200,400,0]]]],
  ['seven cylinders in a cylinder','cylinder',[300,200,0],[['cylinder',[100,200,0],7]]],
  ['27 spheres in a cube','box',[100,100,100],[['sphere',[33.3,0,0],27]]],
  ['rings around the core','tube',[400,200,300],[['tube',[400,200,100],3]]],
  ['box touching a round wall','cylinder',[283,100,0],[['box',[200,200,100]]]],
  ['rod along the diagonal','box',[100,100,100],[['box',[150,5,5],1,'free']]],
 ]){const r=load(...args);assert.equal(r.unplaced.length,0,name);}
 assert.equal(load('box',[203,100,100],[['cylinder',[100,100,0],2]],{clearance:3}).placed.length,2);
 assert.equal(load('box',[202,100,100],[['cylinder',[100,100,0],2]],{clearance:3}).placed.length,1);
 const over=load('cylinder',[299,400,0],[['cylinder',[300,100,0]]]);assert.equal(over.unplaced[0].reason,'size');
});

test('contact placement never overlaps or leaves the container (sampled surfaces)',()=>{
 // Depth below the surface, written independently of the engine; > 0 means inside the solid.
 const depth=(s,p,[x,y,z])=>{const r=Math.hypot(x,y);
  if(s==='box')return Math.min(p[0]/2-Math.abs(x),p[1]/2-Math.abs(y),p[2]/2-Math.abs(z));
  if(s==='sphere')return p[0]/2-Math.hypot(r,z);
  if(s==='cylinder')return Math.min(p[0]/2-r,p[1]/2-Math.abs(z));
  if(s==='tube')return Math.min(p[0]/2-r,r-p[1]/2,p[2]/2-Math.abs(z));
  return Math.min(z+p[1]/2,(p[0]/2*(p[1]/2-z)/p[1]-r)*p[1]/Math.hypot(p[0]/2,p[1]));};
 let seed=11;const rnd=()=>(seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296,int=(a,b)=>a+Math.floor(rnd()*(b-a+1));
 const surface=(s,p)=>Array.from({length:200},()=>{const t=rnd()*2*Math.PI,u=rnd()*2-1,R=p[0]/2;
  if(s==='sphere'){const w=Math.sqrt(1-u*u);return[R*w*Math.cos(t),R*w*Math.sin(t),R*u];}
  if(s==='box'){const q=p.map(v=>(rnd()*2-1)*v/2),k=int(0,2),n=int(1,3);for(let i=0;i<n;i++){const a=(k+i)%3;q[a]=Math.sign(q[a])*p[a]/2;}return q;}
  const h=(s==='tube'?p[2]:p[1])/2,z=rnd()<.6?Math.sign(u)*h:u*h,r=s==='cone'?R*(h-z)/(2*h):s==='tube'&&rnd()<.5?p[1]/2:R;return[r*Math.cos(t),r*Math.sin(t),z];});
 const T=2e-3;let pieces=0;
 for(let n=0;n<40;n++){
  const c=[['box',[300,260,240]],['cylinder',[320,240,0]],['tube',[400,90,240]]][n%3],H=e.bbox(...c)[2];
  const items=Array.from({length:3},()=>{const s=['box','cylinder','sphere','cone','tube'][int(0,4)],a=int(30,110),b=int(30,110);
   return item(s,s==='box'?[a,b,int(30,110)]:s==='sphere'?[a,0,0]:s==='tube'?[a,a*.7,b]:[a,b,0],{qty:int(1,4),rot:n%4?'axis90':'free'});});
  const r=e.pack(e.migrate({container:{shape:c[0],p:c[1]},items,cell:5,obj:'minz',order:'vol',freeStep:90,budget:0,clearance:n%5?0:4,support:n%7?0:75}),{method:'contact'});
  const world=r.placed.map(p=>surface(p.shape,p.p).map(q=>p.R.map((w,i)=>w[0]*q[0]+w[1]*q[1]+w[2]*q[2]+p.pos[i])));pieces+=r.placed.length;
  r.placed.forEach((a,i)=>{for(const w of world[i]){
   const d=Math.hypot(w[0],w[1]);assert.ok(Math.abs(w[2])<=H/2+T);
   assert.ok(c[0]==='box'?Math.abs(w[0])<=150+T&&Math.abs(w[1])<=130+T:d<=c[1][0]/2+T&&(c[0]!=='tube'||d>=c[1][1]/2-T));
   r.placed.forEach((b,j)=>{if(i===j)return;const v=w.map((x,k)=>x-b.pos[k]);
    assert.ok(depth(b.shape,b.p,[0,1,2].map(k=>b.R[0][k]*v[0]+b.R[1][k]*v[1]+b.R[2][k]*v[2]))<=T,`${a.shape}/${b.shape} overlap in scene ${n}`);});}});
 }
 assert.ok(pieces>200);
});
