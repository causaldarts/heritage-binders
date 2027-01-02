// Card photos for /collection: the iPhone's photos (front, back, front, back...) trimmed to the card and saved as new cards,
// named from the pictures, and handed back to the phone for listing on eBay or in Card Dealer Pro.
const $=id=>document.getElementById(id), BOXKEY="gg-cards-box";
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const n1=(n,w)=>n.toLocaleString()+" "+w+(n===1?"":"s");
const store=(k,v)=>{try{if(v===undefined)return localStorage.getItem(k)||"";localStorage.setItem(k,v)}catch(e){return ""}};
// From the page: api(path, body) posts to /api/cards, reader() and matcher() say what can name a card, added(cards, all) takes the new ones.
let H=null;
export const setUp=h=>{H=h};

/* ---------- photos back to the phone ---------- */
export const MAXPICK=25; const got=new Map();     // photo address -> Promise<Blob>
function fetchPhoto(id){
  if(!got.has(id)){
    const p=fetch(id).then(r=>{if(!r.ok)throw new Error();return r.blob()});
    p.catch(()=>got.delete(id));got.set(id,p);
    if(got.size>120)got.delete(got.keys().next().value);
  }
  return got.get(id);
}
const slug=c=>(c.title||"card").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,70);
// The photos kept on the site; a live listing's own are left out.
export const mine=c=>c.photos.filter(u=>u.startsWith("/_blob/"));
export async function filesFor(list){
  const out=[];
  for(const [i,c] of list.entries())for(const [n,u] of mine(c).entries()){
    const b=await fetchPhoto(u), side=n>1?"photo-"+(n+1):["front","back"][n], num=list.length>1?String(i+1).padStart(2,"0")+"-":"";
    out.push(new File([b],num+slug(c)+"-"+side+".jpg",{type:b.type||"image/jpeg",lastModified:Date.now()}));
  }
  return out;
}
// "shared" | "saved" (downloaded, on a computer) | "" (closed without saving)
export async function toPhone(files){
  if(navigator.maxTouchPoints>0&&navigator.canShare&&navigator.canShare({files})){
    try{await navigator.share({files});return "shared"}
    catch(e){if(e.name==="AbortError")return "";throw new Error("The phone didn't open the share sheet. Press and hold a photo, then tap Save to Photos.")}
  }
  for(const f of files){const a=document.createElement("a"),u=URL.createObjectURL(f);a.href=u;a.download=f.name;a.click();setTimeout(()=>URL.revokeObjectURL(u),6e4);await new Promise(r=>setTimeout(r,250))}
  return "saved";
}
/* ---------- adding photos ---------- */
const EDGE=1600;                                  // eBay's zoom size
function canvas(w,h){const c=document.createElement("canvas");c.width=Math.max(1,Math.round(w));c.height=Math.max(1,Math.round(h));return c}
function paint(src,sx,sy,sw,sh,edge){
  const k=Math.min(1,edge/Math.max(sw,sh)),c=canvas(sw*k,sh*k),g=c.getContext("2d");
  g.imageSmoothingQuality="high";g.drawImage(src,sx,sy,sw,sh,0,0,c.width,c.height);return c;
}
const jpeg=(c,qual)=>new Promise((ok,no)=>c.toBlob(b=>b?ok(b):no(new Error("photo")),"image/jpeg",qual));
const b64=(c,qual)=>c.toDataURL("image/jpeg",qual).split(",")[1];
// Finds the card on a plain background: what differs from the colour around the edge of the photo. Gives null, and
// the photo stays whole, unless that is one block with the proportions of a card or a graded slab.
function findCard(bmp){
  const c=paint(bmp,0,0,bmp.width,bmp.height,360),w=c.width,h=c.height,d=c.getContext("2d").getImageData(0,0,w,h).data;
  const m=Math.max(2,Math.round(Math.min(w,h)*.025)),edge=[[],[],[]];
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(x<m||y<m||x>=w-m||y>=h-m){const i=(y*w+x)*4;for(let k=0;k<3;k++)edge[k].push(d[i+k])}
  const mid=edge.map(a=>a.sort((p,r)=>p-r)[a.length>>1]);
  const spread=edge.reduce((s,a)=>s+a[Math.floor(a.length*.9)]-a[Math.floor(a.length*.1)],0)/3;
  if(spread>70)return null;                       // a busy background
  const cut=Math.max(60,spread*2),rows=new Uint16Array(h),cols=new Uint16Array(w);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4;if(Math.abs(d[i]-mid[0])+Math.abs(d[i+1]-mid[1])+Math.abs(d[i+2]-mid[2])>cut){rows[y]++;cols[x]++}}
  const span=(a,min)=>{let s=-1,e=-1;for(let i=0;i<a.length;i++)if(a[i]>=min){if(s<0)s=i;e=i+1}return s<0?null:[s,e]};
  const X=span(cols,h*.1),Y=span(rows,w*.1);if(!X||!Y)return null;
  const bw=X[1]-X[0],bh=Y[1]-Y[0],shape=Math.min(bw,bh)/Math.max(bw,bh);
  if(shape<.52||shape>.82||bw*bh<w*h*.06)return null;
  const pad=Math.max(bw,bh)*.02,k=bmp.width/w,x0=Math.max(0,X[0]-pad),y0=Math.max(0,Y[0]-pad);
  return [x0*k,y0*k,(Math.min(w,X[1]+pad)-x0)*k,(Math.min(h,Y[1]+pad)-y0)*k];
}
export async function prepare(file,trim){
  const bmp=await createImageBitmap(file),r=(trim&&findCard(bmp))||[0,0,bmp.width,bmp.height],c=paint(bmp,...r,EDGE);
  if(bmp.close)bmp.close();
  const blob=await jpeg(c,.88);
  return {blob,url:URL.createObjectURL(blob),thumb:b64(paint(c,0,0,c.width,c.height,300),.72)};
}
// Photos in the order they were taken: by number when the names are the camera's (IMG_1234), else as they were picked.
function inOrder(files){
  const p=files.map(f=>/^(\D*)(\d+)\D*$/.exec(f.name.replace(/\.[^.]*$/,"")));
  if(!p.every(m=>m&&m[1]===p[0][1])||new Set(p.map(m=>m[2])).size<files.length)return files;
  return files.map((f,i)=>[+p[i][2],f]).sort((a,b)=>a[0]-b[0]).map(x=>x[1]);
}
let pics=[],pairs=[],source=[],fronts=false,trim=true,run=0,busy=false;
export function pickCards(files){if(files.length){source=inOrder(files);prep()}}
async function prep(){
  const mine=++run,d=$("review");pics.forEach(p=>URL.revokeObjectURL(p.url));pics=[];let failed=0;
  if(!d.open)d.showModal();
  d.onclose=()=>{run++;pics.forEach(p=>URL.revokeObjectURL(p.url));pics=[];source=[]};
  d.oncancel=e=>{if(busy)e.preventDefault()};
  for(const [i,f] of source.entries()){
    d.innerHTML=`<h2 id="rT">Getting photos ready</h2><p class="note" role="status">${i+1} of ${source.length}</p><progress max="${source.length}" value="${i}"></progress>`;
    let p=null;try{p=await prepare(f,trim)}catch(err){failed++}
    if(mine!==run){if(p)URL.revokeObjectURL(p.url);return}
    if(p)pics.push(p);
  }
  pairUp();review(failed?`${n1(failed,"photo")} couldn't be opened and ${failed===1?"was":"were"} left out. Check the pairs below.`:"");
}
function pairUp(){pairs=[];for(let i=0;i<pics.length;i+=fronts?1:2)pairs.push(fronts?[pics[i]]:[pics[i],pics[i+1]].filter(Boolean))}
function review(err){
  const d=$("review"),top=d.scrollTop,box=$("rBox")?$("rBox").value:store(BOXKEY);
  d.innerHTML=`<h2 id="rT">${n1(pairs.length,"card")} from ${n1(pics.length,"photo")}</h2>${err?`<p class="err" role="alert">${esc(err)}</p>`:""}
  <p class="note">Check that each front has its own back. If one card is missing a back, tap No back and the rest move up. If trimming cut into a card, turn it off.</p>
  <label><input type="checkbox" id="rTrim"${trim?" checked":""}>Trim photos to the card</label><label><input type="checkbox" id="rFronts"${fronts?" checked":""}>These are all fronts, no backs</label>
  <label for="rBox">Where these cards are (optional)</label><input type="text" id="rBox" maxlength="60" value="${esc(box)}" placeholder="Box 3" autocomplete="off">
  <div style="margin-top:10px">${pairs.map((p,i)=>`<div class="pair"><b>${i+1}</b><img src="${p[0].url}" alt="Front of card ${i+1}" loading="lazy">${p[1]?`<img src="${p[1].url}" alt="Back of card ${i+1}" loading="lazy">`:`<span class="none">No back</span>`}${p[1]?`<div class="acts"><button class="ghost" data-swap="${i}">Swap</button><button class="ghost" data-split="${i}">No back</button></div>`:""}</div>`).join("")}</div>
  <div class="row" style="position:sticky;bottom:-16px;background:var(--surface);padding:12px 0 16px"><button id="rGo"${pairs.length?"":" disabled"}>Save ${n1(pairs.length,"card")}</button><button class="ghost" id="rNo">Cancel</button></div>`;
  d.scrollTop=top;
  $("rTrim").onchange=e=>{trim=e.target.checked;prep()};
  $("rFronts").onchange=e=>{fronts=e.target.checked;pairUp();review()};
  $("rNo").onclick=()=>d.close();$("rGo").onclick=upload;
  d.onclick=e=>{
    const s=e.target.closest("[data-swap]"),x=e.target.closest("[data-split]");
    if(s){pairs[+s.dataset.swap].reverse();review()}
    if(x){                                          // this front stands alone; its "back" is really the next front
      const i=+x.dataset.split,rest=pairs.slice(i).flat(),one=[rest.shift()],more=[];
      for(let k=0;k<rest.length;k+=2)more.push(rest.slice(k,k+2));
      pairs=[...pairs.slice(0,i),one,...more];review();
    }
  };
}
async function upload(){
  const d=$("review"),box=$("rBox").value.replace(/\s+/g," ").trim(),total=pairs.length,added=[];let err="";
  store(BOXKEY,box);busy=true;d.onclick=null;
  while(pairs.length){
    d.innerHTML=`<h2 id="rT">Saving your cards</h2><p class="note" role="status">${total-pairs.length+1} of ${total}. Keep this page open.</p><progress max="${total}" value="${total-pairs.length}"></progress>`;
    const [f,b]=pairs[0],form=new FormData();
    form.append("front",f.blob,"front.jpg");if(b)form.append("back",b.blob,"back.jpg");form.append("thumb",f.thumb);form.append("box",box);
    try{const {card}=await H.api("",form);added.push(card);got.set(card.photos[0],Promise.resolve(f.blob));if(b)got.set(card.photos[1],Promise.resolve(b.blob));pairs.shift()}
    catch(e){err=e.message;break}
  }
  busy=false;
  if(err){pics=pairs.flat();review((added.length?`${n1(added.length,"card")} saved. The ones below aren't yet. `:"")+err)}
  else d.close();
  if(added.length)H.added(added,!err);
}
window.addEventListener("beforeunload",e=>{if(busy)e.preventDefault()});

/* ---------- naming from the photos ---------- */
// First eBay's photo search suggests a name; then, when it's set up, Claude reads the card itself.
export async function identifyOne(c,again){
  const im=[],more=again?"&again=1":"";
  for(const u of mine(c).slice(0,2))im.push(await createImageBitmap(await fetchPhoto(u)));
  if(!im.length)return;
  let trouble=null;
  const take=j=>{for(const k of ["title","matches","checked","grade","prices"])c[k]=j.card[k];delete c.r};
  if(H.matcher())try{take(await H.api("?match="+encodeURIComponent(c.id)+more,b64(paint(im[0],0,0,im[0].width,im[0].height,1000),.85)))}catch(e){trouble=e}
  if(H.reader())try{
    const H=1100,ws=im.map(b=>b.width*H/b.height),cv=canvas(ws.reduce((a,b)=>a+b,0),H),g=cv.getContext("2d");let x=0;
    im.forEach((b,i)=>{g.drawImage(b,x,0,ws[i],H);x+=ws[i]});
    take(await H.api("?read="+encodeURIComponent(c.id)+more,b64(cv,.85)));trouble=null;
  }catch(e){trouble=trouble||(H.matcher()?null:e)}
  im.forEach(b=>b.close&&b.close());
  if(trouble)throw trouble;
}
