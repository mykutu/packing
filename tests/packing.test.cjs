const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPackingEngine}=require('../packing-core.js');
const e=createPackingEngine();
const item=(shape,p,extra={})=>({shape,p,name:shape,color:'#abcdef',qty:1,rot:'none',mass:null,...extra});
const cfg=(items,extra={})=>({container:{shape:'box',p:[20,20,20]},items,cell:1,order:'list',obj:'minz',budget:0,freeStep:45,gap:false,autoCell:false,...extra});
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
  const c=cfg([item('box',[width,10,10],{qty:2})],{container:{shape:'box',p:[20,10,10]}}),r=e.pack(c);
  assert.equal(r.placed.length,width===10?2:1);verifySamples(r,c.container);
 }
});
test('oversize objects are rejected before allocating masks',()=>{
 const r=e.pack(cfg([item('box',[1e6,1e6,1e6])]));assert.equal(r.placed.length,0);assert.equal(r.unplaced.length,1);
});
test('grid coarser than container fails explicitly',()=>assert.throws(()=>e.pack(cfg([],{cell:30})),/Çözünürlük/));
test('non-multiple dimensions respect actual floor and walls',()=>{
 const c=cfg([item('box',[3.3,4.1,5.7],{qty:15,rot:'axis90'})],{container:{shape:'box',p:[19.7,17.3,14.9]},cell:1.5});
 verifySamples(e.pack(c),c.container);
});
test('all shape masks cover independently sampled real solids at free rotations',()=>{
 const rnd=random(921);
 for(const [shape,p] of [['box',[7.3,4.7,3.1]],['cylinder',[6.4,9.3,0]],['sphere',[6.3,0,0]],['cone',[7.2,9.7,0]],['tube',[7.4,6.6,8.3]]]){
  const points=sampleSolid(shape,p,rnd,120);
  for(const R of e.orientations(shape,p,'free',45)){
   const m=e.voxelizeRotated(shape,p,1.5,R);
   for(const q of points){
    const w=R.map(row=>row.reduce((s,r,i)=>s+r*q[i],0));
    const ix=w.map((v,i)=>Math.floor(v/1.5+[m.nx,m.ny,m.nz][i]/2));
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
test('one-cell clearance between pieces, without unnecessary wall padding',()=>{
 const c=cfg([item('box',[5,5,5],{qty:2})],{container:{shape:'box',p:[11,5,5]},gap:true}),r=e.pack(c);
 assert.equal(r.placed.length,2);near(Math.abs(r.placed[0].pos[0]-r.placed[1].pos[0])-5,1);
 near(r.voxelFill,250/275);
});
test('minimum used Z volume considers flat orientation at the first placement',()=>{
 const r=e.pack(cfg([item('box',[4,8,12],{rot:'axis90'})]));near(r.topZ,4);near(r.envelopeVol,20*20*4);
});
test('cone center is one-quarter of height above base; mass is respected',()=>{
 const r=e.pack(cfg([item('cone',[8,12,0],{mass:2})]));near(r.cogZ,3);near(r.topZ,12);
 const r2=e.pack(cfg([item('box',[10,10,5],{mass:1}),item('box',[10,10,5],{mass:3})],{container:{shape:'box',p:[10,10,10]}}));near(r2.cogZ,6.25);
});
test('rotated cone top comes from real cone support, not rotated bounding box',()=>{
 const R=[[1,0,0],[0,Math.SQRT1_2,-Math.SQRT1_2],[0,Math.SQRT1_2,Math.SQRT1_2]];
 near(e.verticalBounds('cone',[8,12,0],R)[1],6*Math.SQRT1_2);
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
 const c=cfg([item('box',[4,4,4],{qty:8})],{deadline:performance.now()-1}),r=e.pack(c);
 assert.equal(r.timedOut,true);assert.equal(r.placed.length+r.unplaced.length,8);assert.ok(!('tiers' in r.unplaced[0]));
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
