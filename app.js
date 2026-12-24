"use strict";
/* Arayüz. Bölümler: yardımcılar · durum ve geri alma · girdiler · arama · sonuç · olaylar */
(() => {
const VERSION = "2026.12.24.23.07";   // Yıl.Ay.Gün.Saat.Dakika
const STORE = "packing3d";
const engine = createPackingEngine();
const { SHAPES, PALETTE, bbox, volume, validateState } = engine;
const $ = id => document.getElementById(id);
const ROTMODES = { none:"Yok", axis90:"90°", free:"Serbest" };
const OBJECTIVES = { fill:"doluluk", count:"parça sayısı", minz:"kullanılan hacim (Z)", cog:"ağırlık merkezi" };

/* ============================================================
   YARDIMCILAR
   ============================================================ */
const num = (v, d = 1) => v.toLocaleString("tr-TR", { maximumFractionDigits:d });
const fmtVol = v => !(v > 0) || !isFinite(v) ? "—" : v >= 1e9 ? num(v/1e9, 2)+" m³" : v >= 1e6 ? num(v/1e6, 2)+" L" : num(v/1e3, 1)+" cm³";
const fmtMass = kg => kg >= 1 ? num(kg, 1)+" kg" : num(kg*1000, 1)+" g";
// Metinler daima düğüm olarak eklenir; kullanıcı girdisi HTML olarak yorumlanmaz.
function el(tag, props = {}, ...kids){
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k in n ? n[k] = v : n.setAttribute(k, v);
  n.append(...kids); return n;
}
const swatch = color => { const s = el("span", { className:"sw" }); s.style.background = color; return s; };
function setMsg(text, cls = ""){ $("msg").textContent = text; $("msg").className = cls; }
function download(name, type, parts){
  const a = el("a", { href:URL.createObjectURL(new Blob(parts, { type })), download:name });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ============================================================
   DURUM VE GERİ ALMA
   Her değişiklik change() üzerinden geçer: önceki durum geri alma yığınına
   yazılır, hesaplamayı etkileyen değişiklikler eski sonucu geçersiz kılar.
   ============================================================ */
let state, result = null, selected = -1;
const undo = [];

function load(){
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) return validateState(engine.migrate(JSON.parse(raw)));
  } catch { return null; }
  return engine.defaultState();
}
function change(edit, { cosmetic = false } = {}){
  const before = JSON.stringify(state);
  edit();
  if (JSON.stringify(state) === before) return;
  undo.push(before); if (undo.length > 100) undo.shift();
  $("btnUndo").disabled = false;
  if (!cosmetic) invalidate();
  store();
}
function store(){
  if (state.autoCell) state.cell = engine.autoCell(state).cell;
  let valid;
  try { valid = validateState(state); } catch (err){ setMsg(err.message, "err"); return; }
  try { localStorage.setItem(STORE, JSON.stringify(valid)); }
  catch { setMsg("Veriler tarayıcıya kaydedilemedi. JSON kaydet ile yedekleyin.", "warn"); }
}
function replaceState(next, message){
  undo.push(JSON.stringify(state)); $("btnUndo").disabled = false;
  state = next; invalidate(); store(); renderInputs(); view?.look(); setMsg(message);
}
function undoLast(){
  if (!undo.length) return;
  state = JSON.parse(undo.pop()); $("btnUndo").disabled = !undo.length;
  invalidate(); store(); renderInputs();
}
function invalidate(){
  const had = result || search;
  stopSearch(); result = null; renderResult();
  setMsg(had ? "Girdiler değişti. Yeniden yerleştirin." : "Ölçüleri girip Yerleştir’e basın.");
}

/* ============================================================
   GİRDİLER
   ============================================================ */
function renderInputs(){
  $("cShape").value = state.container.shape;
  SHAPES[state.container.shape].fields.forEach((label, i) => {
    const f = $("cf"+i), input = f.querySelector("input");
    f.hidden = !label; f.firstElementChild.textContent = label || ""; input.value = state.container.p[i];
  });
  for (const id of ["obj","budget","support","clearance","freeStep","order"]) $(id).value = state[id];
  $("autoCell").checked = state.autoCell;
  renderRows(); renderSummary();
  view?.setContainer(state.container, bbox(state.container.shape, state.container.p));
}

let dragFrom = null;
function moveItem(from, to){
  if (from === to || to < 0 || to >= state.items.length) return;
  change(() => state.items.splice(to, 0, ...state.items.splice(from, 1)));
  renderRows(); renderSummary();
}

function renderRows(){
  const host = $("rows"), last = state.items.length-1;
  host.classList.toggle("active", state.order === "list" && state.budget === 0);
  host.replaceChildren(...state.items.map((it, idx) => {
    const set = (edit, opts) => { change(edit, opts); renderSummary(); };
    const field = (label, node, title = label) => el("label", { className:"f", title }, el("span", { textContent:label }), node);
    const number = (value, onSet, props) => {
      const n = el("input", { type:"number", step:"any", min:"0", value:value ?? "", ...props });
      n.setAttribute("inputmode", "decimal");
      n.addEventListener("change", () => set(() => onSet(n.value))); return n;
    };
    const select = (map, value, label, onSet) => {
      const s = el("select", { "aria-label":label }, ...Object.entries(map).map(([k, t]) => el("option", { value:k, textContent:t })));
      s.value = value; s.addEventListener("change", () => onSet(s.value)); return s;
    };
    const arrow = (d, text, label) => {
      const b = el("button", { textContent:text, disabled:idx+d < 0 || idx+d > last, title:label, "aria-label":label });
      b.addEventListener("click", () => moveItem(idx, idx+d)); return b;
    };
    const icon = (text, label, act) => {
      const b = el("button", { className:"icon", textContent:text, title:label, "aria-label":`${it.name}: ${label}` });
      b.addEventListener("click", () => { change(act); renderRows(); renderSummary(); }); return b;
    };

    const grip = el("div", { className:"ord", draggable:true, title:"Sürükleyerek taşıyın" },
      el("span", { className:"idx", textContent:idx+1 }), el("span", { className:"arr" }, arrow(-1, "▲", "Yukarı taşı"), arrow(1, "▼", "Aşağı taşı")));
    const color = el("input", { type:"color", value:it.color, "aria-label":"Renk" });
    color.addEventListener("change", () => { set(() => it.color = color.value, { cosmetic:true }); renderResult(); });
    const name = el("input", { value:it.name, maxLength:200, "aria-label":"Parça adı" });
    name.addEventListener("change", () => { set(() => it.name = name.value, { cosmetic:true }); renderResult(); });
    const shape = select(Object.fromEntries(Object.entries(SHAPES).map(([k, v]) => [k, v.name])), it.shape, "Şekil", v => {
      set(() => { it.p = engine.convertDims(it.shape, it.p, v); it.shape = v; }); renderRows();
    });

    const row = el("div", { className:"row" },
      el("div", { className:"line" }, grip, color, name, shape,
        icon("⧉", "Çoğalt", () => state.items.splice(idx+1, 0, { ...it, p:it.p.slice() })),
        icon("✕", "Sil", () => state.items.splice(idx, 1))),
      el("div", { className:"dims" },
        ...SHAPES[it.shape].fields.map((label, n) => label ? field(label, number(it.p[n], v => it.p[n] = +v)) : el("span")),
        field("Dönüş", select(ROTMODES, it.rot, "Dönüş", v => set(() => it.rot = v)), "Bu parçanın denenebileceği yönelimler"),
        field("Adet", number(it.qty, v => it.qty = Math.max(0, Math.round(+v || 0)), { step:"1" }), "0 yazılan parça hesaba katılmaz"),
        field("kg/adet", number(it.mass, v => it.mass = v === "" ? null : +v, { placeholder:"Oto" }), "Bir parçanın kütlesi. Boşsa 1 kg/L yoğunluk varsayılır.")));

    grip.addEventListener("dragstart", e => { dragFrom = idx; row.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(idx)); });
    grip.addEventListener("dragend", () => { dragFrom = null; row.classList.remove("dragging"); });
    row.addEventListener("dragover", e => { if (dragFrom === null || dragFrom === idx) return; e.preventDefault(); row.classList.add("drop"); });
    row.addEventListener("dragleave", () => row.classList.remove("drop"));
    row.addEventListener("drop", e => { e.preventDefault(); row.classList.remove("drop"); if (dragFrom !== null) moveItem(dragFrom, idx); dragFrom = null; });
    return row;
  }));
}

function renderSummary(){
  const n = state.items.reduce((s, i) => s+i.qty, 0), v = state.items.reduce((s, i) => s+volume(i.shape, i.p)*i.qty, 0);
  const cv = volume(state.container.shape, state.container.p);
  $("itemSum").textContent = `${num(n)} parça · toplam ${fmtVol(v)}` + (v > cv ? " — konteyner hacminden fazla, hepsi sığamaz" : "");
  $("cVol").textContent = fmtVol(cv);
  $("rows").classList.toggle("active", state.order === "list" && state.budget === 0);
  $("order").disabled = state.budget > 0;
  $("order").title = state.budget > 0 ? "Arama açıkken tüm sıralamalar zaten denenir. Tek sıralama için süreyi Kapalı yapın." : "";

  const exact = engine.isExact(state);
  $("cell").disabled = exact || state.autoCell; $("autoCell").disabled = exact;
  $("cell").value = state.cell;
  if (exact){
    $("gridInfo").textContent = "Kesin yöntem: tüm parçalar eksen hizalı kutu olduğu için ölçüler yuvarlanmadan hesaplanır, çözünürlük gerekmez.";
    return;
  }
  const g = engine.gridOf(state), total = g[0]*g[1]*g[2];
  let text = `İki yöntem denenir, iyisi gösterilir: gerçek temas noktalarıyla ızgarasız yerleştirme ve ${g.join("×")} hücreli (${num(state.cell, 3)} mm) voksel arama.`;
  if (state.clearance > 0) text += ` Vokselde boşluk hücreye yuvarlanır: ${num(Math.ceil(state.clearance/state.cell-1e-7)*state.cell, 3)} mm.`;
  if (state.autoCell && engine.autoCell(state).coarse) text += " Konteyner en ince parçaya göre çok büyük olduğu için hücre kabalaştırıldı.";
  else if (total > 4e6) text += " Çok yüksek; çözünürlüğü büyütün.";
  $("gridInfo").textContent = text;
}

/* ============================================================
   ARAMA
   Motor, dosyadan da (file://) çalışabilmesi için metinden kurulan
   worker'larda yürür. Birden çok worker aynı projeyi farklı tohumlarla arar.
   ============================================================ */
let search = null;

function workerMain(){
  const engine = createPackingEngine();
  self.onmessage = e => {
    try { engine.optimize(e.data.state, msg => self.postMessage(msg), e.data.worker); }
    catch (err){ self.postMessage({ type:"error", message:err.message }); }
  };
}
function startSearch(){
  let snapshot;
  try {
    snapshot = validateState(state);
    if (!snapshot.items.some(it => it.qty > 0)) throw new Error("Listeye en az bir parça ekleyin.");
  } catch (err){ setMsg(err.message, "err"); return; }
  stopSearch(); result = null; selected = -1; renderResult();

  const url = URL.createObjectURL(new Blob([`"use strict";\n${createPackingEngine}\n(${workerMain})();`], { type:"text/javascript" }));
  const count = snapshot.budget ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2)-1)) : 1;
  const run = search = { url, workers:[], left:count, evals:new Array(count).fill(0), key:null, best:null, start:performance.now(), curve:[], error:null };
  $("btnPack").hidden = true; $("btnStop").hidden = false; $("btnStop").focus({ preventScroll:true });
  setMsg("Yerleşim aranıyor…");
  $("progress").hidden = false;
  if (matchMedia("(max-width:1000px)").matches) document.querySelector(".outputs").scrollIntoView({ block:"start" });
  const tick = () => {
    if (search !== run) return;
    const t = performance.now()-run.start;
    $("progress").firstElementChild.style.width = (snapshot.budget ? Math.min(100, t/snapshot.budget/10) : 50)+"%";
    if (run.fresh){ run.fresh = false; result = run.best; renderResult(); }
    if (run.best) $("sPlacedSub").textContent = `${num(run.evals.reduce((a, b) => a+b))} deneme`;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  const finish = i => {
    run.workers[i]?.terminate();
    if (--run.left || search !== run) return;
    stopSearch();
    if (run.best){ result = run.best; renderResult(); report(run); }
    else setMsg(run.error || "Hesaplama tamamlanamadı.", "err");
  };
  for (let i = 0; i < count; i++){
    let worker;
    try { worker = new Worker(url); } catch (err){ run.error = "Hesaplama başlatılamadı: "+err.message; finish(i); continue; }
    run.workers[i] = worker;
    worker.onmessage = ({ data:m }) => {
      if (search !== run) return;
      if (m.type === "error"){ run.error = m.message; finish(i); return; }
      run.evals[i] = m.evals;
      if (m.result && (!run.key || engine.compareTuple(m.key, run.key) < 0)){
        run.key = m.key; run.best = m.result; run.fresh = true;
        run.curve.push([performance.now()-run.start, curveMetric(m.result, snapshot.obj)]);
      }
      if (m.type === "done"){ run.exhausted = m.result.exhausted; finish(i); }
    };
    worker.onerror = e => { e.preventDefault(); run.error = "Hesaplama hatası: "+e.message; finish(i); };
    worker.postMessage({ state:snapshot, worker:i });
  }
}
const curveMetric = (r, obj) => obj === "fill" ? r.placedVol : obj === "count" ? r.placed.length : obj === "cog" ? r.cogZ : r.topZ;

function stopSearch(){
  if (!search) return;
  search.workers.forEach(w => w?.terminate()); URL.revokeObjectURL(search.url);
  const focused = document.activeElement === $("btnStop");
  search = null; $("btnStop").hidden = true; $("btnPack").hidden = false; $("progress").hidden = true;
  if (focused) $("btnPack").focus({ preventScroll:true });
}
function stopByUser(){
  const run = search; stopSearch();
  if (run?.best){ result = run.best; renderResult(); report(run, true); }
  else setMsg("Durduruldu. Henüz tamamlanmış bir yerleşim yok.", "warn");
}
function report(run, stopped){
  const evals = run.evals.reduce((a, b) => a+b), secs = (performance.now()-run.start)/1000;
  const parts = [stopped ? "Durduruldu; bulunan en iyi yerleşim gösteriliyor." : result.unplaced.length ? "" : "Tüm parçalar yerleşti."];
  if (result.unplaced.length){
    const by = new Map();
    for (const u of result.unplaced){ const k = u.itemIndex+u.reason; by.set(k, { ...u, n:(by.get(k)?.n || 0)+1 }); }
    parts.push(...[...by.values()].map(u => `${state.items[u.itemIndex].name}: ${u.n} adet ${u.reason === "size"
      ? "boş konteynere bile sığmıyor"+(state.items[u.itemIndex].rot === "free" ? "" : "; Dönüş’ü daha serbest yapmayı deneyin") : "için yer kalmadı"}.`));
  }
  if (result.timedOut) parts.push("Süre tek bir geçişe yetmedi; arama süresini artırın.");
  parts.push(`${num(evals)} deneme, ${num(secs)} sn, hedef: ${OBJECTIVES[state.obj]}${run.exhausted ? "; denenecek farklı dizi kalmadı" : ""}.`);
  setMsg(parts.filter(Boolean).join(" "), stopped || result.unplaced.length ? "warn" : "ok");
  drawCurve(run.curve, secs*1000);
}

/* ============================================================
   SONUÇ
   ============================================================ */
const view = createView($("view"), { onPick:select, onDraw:drawAxes });
if (!view) $("viewwrap").replaceChildren(el("p", { className:"fallback", textContent:"Tarayıcıda WebGL kapalı olduğu için 3B görünüm gösterilemiyor. Hesaplama ve yerleşim planı çalışmaya devam eder." }));

function renderResult(){
  const r = result, set = (id, main, small = "") => { $(id).textContent = r ? main() : "—"; $(id+"Sub").textContent = r && small ? small() : ""; };
  const cv = volume(state.container.shape, state.container.p), signed = v => (v > 0 ? "+" : v < 0 ? "−" : "")+num(Math.abs(v), 0);
  set("sPlaced", () => `${r.placed.length} / ${r.placed.length+r.unplaced.length}`, () => r.unplaced.length ? `${r.unplaced.length} parça sığmadı` : "tümü yerleşti");
  $("sPlaced").className = r?.unplaced.length ? "bad" : "";
  set("sTop", () => num(r.topZ)+" mm", () => !r.lowerZ ? "" : r.topZ <= r.lowerZ+1e-6 ? "kanıtlanmış en düşük" : `kuramsal alt sınır ${num(r.lowerZ, 0)} mm`);
  set("sEnv", () => fmtVol(r.envelopeVol), () => r.envelopeVol ? `içi %${num(r.placedVol/r.envelopeVol*100)} dolu` : "");
  set("sFill", () => "%"+num(r.placedVol/cv*100), () => `boş ${fmtVol(cv-r.placedVol)}`);
  set("sMass", () => fmtMass(r.mass), () => r.placed.some(p => p.mass == null) ? "boş kütlelerde 1 kg/L" : "");
  set("sCog", () => num(r.cogZ)+" mm", () => `eksenden X ${signed(r.cogX)}, Y ${signed(r.cogY)} mm`);

  const count = new Map(); r?.placed.forEach(p => count.set(p.itemIndex, (count.get(p.itemIndex) || 0)+1));
  $("legend").replaceChildren(...(r ? state.items : []).map((it, i) => {
    const n = count.get(i) || 0;
    return el("span", {}, swatch(it.color), it.name+" ", n < it.qty ? el("b", { textContent:`${n}/${it.qty}` }) : `${n}/${it.qty}`);
  }));

  const n = r?.placed.length || 0;
  // Ad ve renk sonradan değişebilir; hesap sonucundan değil durumdan okunur.
  view?.setPieces((r?.placed || []).map(p => ({ ...p, color:state.items[p.itemIndex].color })));
  $("step").max = n; $("step").value = n; $("step").disabled = !n; syncStep();
  if (!r) $("curve").hidden = true;
  $("planPanel").hidden = !r || !!search;
  if (!search) $("plan").replaceChildren(...(r?.placed || []).map((p, i) => {
    const c = corner(p);
    const tr = el("tr", { tabIndex:0 }, el("td", { textContent:i+1 }), el("td", { title:nameOf(p) }, swatch(state.items[p.itemIndex].color), nameOf(p)),
      ...[...c.at, ...c.size].map(v => el("td", { textContent:num(v) })));
    tr.addEventListener("click", () => select(i));
    tr.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " "){ e.preventDefault(); select(i); } });
    return tr;
  }));
  if (selected >= n) selected = -1;
  select(selected, false);
}
const nameOf = p => state.items[p.itemIndex].name;
function corner(p){
  const bb = bbox(state.container.shape, state.container.p), clean = v => Math.abs(v) < 1e-6 ? 0 : v;
  return { at:p.min.map((v, i) => clean(v+bb[i]/2)), size:p.max.map((v, i) => v-p.min[i]) };
}
function select(i, toggle = true){
  selected = toggle && i === selected ? -1 : i;
  const p = result?.placed[selected], info = $("pickInfo");
  view?.set({ selected:p ? selected : -1 });
  [...$("plan").children].forEach((tr, k) => tr.setAttribute("aria-selected", k === selected));
  if (info){
    info.hidden = !p;
    if (p){
      const c = corner(p);
      info.replaceChildren(swatch(state.items[p.itemIndex].color), `${selected+1}. ${nameOf(p)} — konum ${c.at.map(v => num(v)).join(" · ")} — kapladığı yer ${c.size.map(v => num(v)).join(" × ")} mm`);
    }
  }
  const tr = $("plan").children[selected], box = tr?.closest(".scroll");
  if (tr && toggle && (tr.offsetTop < box.scrollTop+30 || tr.offsetTop+tr.offsetHeight > box.scrollTop+box.clientHeight)) box.scrollTop = tr.offsetTop-box.clientHeight/2;
}
function syncStep(){
  const n = +$("step").max, v = +$("step").value;
  $("stepOut").textContent = n ? `${v}/${n}` : "—";
  view?.set({ step:n ? v : Infinity });
}
function syncCut(){
  const h = bbox(state.container.shape, state.container.p)[2], v = $("cut").value/100;
  $("cutOut").textContent = v < 1 ? num(h*v, 0)+" mm" : ""; view?.set({ cut:v });
}

// Konteyner kenarlarındaki ölçü etiketleri
function drawAxes(){
  const [w,d,h] = bbox(state.container.shape, state.container.p).map(v => v/2), box = $("viewwrap");
  [[0,-d,-h], [w,0,-h], [-w,-d,0]].forEach((p, i) => {
    const span = $("axes").children[i], at = view?.project(p);
    span.hidden = !at || at[0] < 0 || at[1] < 0 || at[0] > box.clientWidth || at[1] > box.clientHeight; if (span.hidden) return;
    span.textContent = `${"XYZ"[i]} ${num([w,d,h][i]*2)}`;
    span.style.transform = `translate(${Math.min(at[0]+6, box.clientWidth-60)}px,${at[1]+4}px)`;
  });
}

// Basamaklı eğri: en iyi değer yalnızca iyileşme anında değişir
function drawCurve(points, end){
  const c = $("curve"); c.hidden = points.length < 2; if (c.hidden) return;
  const w = c.clientWidth, h = c.clientHeight, dpr = Math.min(2, devicePixelRatio || 1), g = c.getContext("2d");
  c.width = w*dpr; c.height = h*dpr; g.scale(dpr, dpr);
  const vs = points.map(p => p[1]), lo = Math.min(...vs), span = Math.max(...vs)-lo || 1;
  const X = t => 6+t/end*(w-12), Y = v => h-7-(v-lo)/span*(h-14);
  g.strokeStyle = "#4da3ff"; g.lineWidth = 1.6; g.beginPath(); g.moveTo(X(points[0][0]), Y(vs[0]));
  points.forEach(([t, v], i) => { if (i) g.lineTo(X(t), Y(vs[i-1])); g.lineTo(X(t), Y(v)); });
  g.lineTo(X(end), Y(vs.at(-1))); g.stroke();
}

function exportCsv(){
  // Türkçe Excel: noktalı virgül ayırıcı, ondalık virgül. Formül gibi başlayan adlar etkisizleştirilir.
  const text = s => `"${(/^[=+\-@\t\r]/.test(s) ? "'"+s : s).replace(/"/g, '""')}"`;
  const dec = v => String(Math.round(v*1000)/1000).replace(".", ",");
  const head = ["Sıra","Parça","Şekil","X","Y","Z","ΔX","ΔY","ΔZ","Merkez X","Merkez Y","Merkez Z","Eksen X","Eksen Y","Eksen Z","Kütle (kg)"];
  const bb = bbox(state.container.shape, state.container.p);
  const rows = result.placed.map((p, i) => { const c = corner(p);
    return [i+1, text(nameOf(p)), text(SHAPES[p.shape].name), ...[...c.at, ...c.size, ...p.pos.map((v, a) => v+bb[a]/2), ...p.R.map(r => r[2]), p.mass ?? p.vol/1e6].map(dec)].join(";"); });
  download("yerlesim.csv", "text/csv;charset=utf-8", ["\ufeff", [head.join(";"), ...rows].join("\r\n")]);
}

/* ============================================================
   OLAYLAR
   ============================================================ */
const refreshContainer = () => { renderInputs(); syncCut(); view?.look(); };
$("cShape").addEventListener("change", () => {
  change(() => { const c = state.container, to = $("cShape").value; c.p = engine.convertDims(c.shape, c.p, to); c.shape = to; }); refreshContainer();
});
[0,1,2].forEach(i => $("cf"+i).querySelector("input").addEventListener("change", e => { change(() => state.container.p[i] = +e.target.value); refreshContainer(); }));
$("btnAdd").addEventListener("click", () => {
  change(() => state.items.push({ name:"Parça "+(state.items.length+1), shape:"box", p:[100,100,100], qty:1, rot:"axis90", color:PALETTE[state.items.length%PALETTE.length], mass:null }));
  renderRows(); renderSummary();
  const row = $("rows").lastElementChild; row.scrollIntoView({ block:"nearest" }); row.querySelector(".line input:not([type=color])").select();
});
for (const id of ["obj","order"]) $(id).addEventListener("change", () => { change(() => state[id] = $(id).value); renderSummary(); });
for (const id of ["budget","support","freeStep","clearance"]) $(id).addEventListener("change", () => { change(() => state[id] = +$(id).value); renderSummary(); });
$("cell").addEventListener("change", () => { change(() => state.cell = +$("cell").value); renderSummary(); });
$("autoCell").addEventListener("change", () => { change(() => state.autoCell = $("autoCell").checked); renderSummary(); });

$("btnPack").addEventListener("click", startSearch);
$("btnStop").addEventListener("click", stopByUser);
$("btnUndo").addEventListener("click", undoLast);
$("btnCsv").addEventListener("click", exportCsv);
$("btnReset").addEventListener("click", () => replaceState(engine.defaultState(), "Örnek proje açıldı. Önceki projeye Geri al ile dönebilirsiniz."));
$("btnExport").addEventListener("click", () => {
  try { download("paketleme.json", "application/json", [JSON.stringify(validateState(state), null, 2)]); }
  catch (err){ setMsg(err.message, "err"); }
});
$("btnImport").addEventListener("click", () => $("fileIn").click());
async function importFile(file){
  try {
    if (file.size > 1_000_000) throw new Error("Dosya en fazla 1 MB olabilir.");
    let data; try { data = JSON.parse(await file.text()); } catch { throw new Error("Dosya geçerli bir JSON değil."); }
    replaceState(validateState(engine.migrate(data)), `${file.name} açıldı.`);
  } catch (err){ setMsg("Dosya açılamadı. "+err.message, "err"); }
}
$("fileIn").addEventListener("change", e => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ""; });
addEventListener("dragover", e => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); });
addEventListener("drop", e => { if (e.dataTransfer?.files.length){ e.preventDefault(); importFile(e.dataTransfer.files[0]); } });
addEventListener("keydown", e => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key === "Enter"){ e.preventDefault(); document.activeElement.blur(); if (!search) startSearch(); }
  else if (mod && !e.shiftKey && e.key.toLowerCase() === "z" && !e.target.closest?.("input,select,textarea")){ e.preventDefault(); undoLast(); }
  else if (e.key === "Escape"){ if (search) stopByUser(); else if (selected >= 0) select(-1); }
});
document.querySelectorAll("[data-look]").forEach(b => b.addEventListener("click", () => view?.look(b.dataset.look)));
$("step").addEventListener("input", syncStep);
$("cut").addEventListener("input", syncCut);
$("alpha").addEventListener("input", () => view?.set({ alpha:$("alpha").value/100 }));
$("wire").addEventListener("change", () => view?.set({ wire:$("wire").checked }));

$("ver").textContent = "v"+VERSION;
state = load();
const broken = !state;
if (broken) state = engine.defaultState();
if (state.autoCell) state.cell = engine.autoCell(state).cell;
renderInputs(); renderResult(); view?.look();
setMsg(broken ? "Saklanan veri okunamadı; örnek proje açıldı. Önceki kayıt ilk düzenlemeye kadar korunur." : "Ölçüleri girip Yerleştir’e basın.", broken ? "warn" : "");
})();
