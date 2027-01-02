// The grade-or-skip maths, shared by /grade (the calculator) and the Grade button on /collection.
globalThis.ggGrade=(()=>{
// The usual costs and odds. Odds are a modern chrome base card's; the PSA pop report replaces them when there is one.
const USUAL={gem:24.6,nine:50,tier:'31.99',cost:31.99,ship:4,fee:13.25,want:10};
const num=v=>{const n=parseFloat(v);return isFinite(n)?n:0};
function model(o){
  const raw=num(o.raw),f=num(o.fee)/100,c=num(o.cost)+num(o.ship);
  const p10=Math.min(Math.max(num(o.gem)/100,0),1);
  const p9=Math.min(Math.max(num(o.nine)/100,0),1-p10);
  const p8=1-p10-p9;
  const pr8=o.p8===''||o.p8==null?raw:num(o.p8);
  const R=raw*(1-f);
  const net=p=>p*(1-f)-c-R;
  const out=[['10',p10,num(o.p10)],['9',p9,num(o.p9)],['8−',p8,pr8]].map(([g,p,pr])=>({g,p,pr,e:net(pr)}));
  const edge=out.reduce((s,x)=>s+x.p*x.e,0);
  // break-even gem rate, keeping the 9s' share of the non-10s
  const s=p10<1?p9/(1-p10):0, B=s*out[1].e+(1-s)*out[2].e, E=out[0].e;
  let beGem=null; if(B>=0)beGem=0; else if(E>B)beGem=-B/(E-B);
  // PSA 10 price needed at this gem rate
  const rest=out[1].p*out[1].e+out[2].p*out[2].e;
  const be10=p10>0?(c+R-rest/p10)/(1-f):null;
  const spend=c, roi=edge/(spend||1);
  const want=num(o.want);
  // What you paid: blank counts the card at what it would net raw, so profit means "better than selling raw".
  const paid=o.buy!==''&&o.buy!=null;
  const buy=paid?num(o.buy):R;
  const rawP=R-buy;               // sell it raw: profit over what you paid
  const gradeP=rawP+edge;         // grade it, on average: profit over what you paid
  out.forEach(x=>x.profit=x.e+rawP);
  const call=edge<0?'Skip':gradeP>=want?'Grade':'Borderline';
  return {out,edge,beGem,be10,roi,call,raw,R,c,f,paid,buy,rawP,gradeP};
}

// Parallel words the card's name and the priced card don't share: a Gold Refractor priced as the base card, or the
// other way round, would turn the answer upside down.
const PAR=['superfractor','refractor','x-fractor','xfractor','gold','orange','red','black','purple','blue','green','aqua','yellow','pink','silver','sapphire','atomic','mojo','lava','shimmer','wave','raywave','speckle','holo','foil','image variation'];
const parallels=t=>{t=' '+String(t||'').toLowerCase().replace(/\b(red sox|white sox|blue jays|reds|red wings|blue jackets|golden \w+)\b/g,' ').replace(/[^a-z-]+/g,' ')+' ';return PAR.filter(w=>t.includes(' '+w+' '))};
function parallelWarning(title,c){
  const a=parallels(title),b=parallels(c.set+' '+c.name),no=a.filter(w=>!b.includes(w)),more=b.filter(w=>!a.includes(w)),q=l=>l.map(w=>`“${w}”`).join(' or ');
  return no.length?`The priced card doesn't say ${q(no)}, so this may be a different version than yours.`:more.length?`The priced card is a ${more.join(' ')} version and your card's name doesn't say that, so check it's the same one.`:'';
}

// A /api/grade answer, as calculator numbers and a call. call is null when there isn't enough to make one.
// notes say what the answer leans on; warn says the prices may be for another version of the card.
const FEW=20;                                    // a pop report smaller than this says little about the odds
function verdict(r,card){
  const P=r.prices||{},N=r.counts||{},pop=r.pop,notes=[],warn=r.card?parallelWarning(card,r.card):'',o={...USUAL,card,buy:'',raw:P.raw??'',p10:P.psa10??'',p9:P.psa9??'',p8:P.psa8??''};
  if(P.raw==null||P.psa10==null)return {o,m:null,call:null,warn,notes:[`No recent ${P.raw==null&&P.psa10==null?'raw or PSA 10':P.raw==null?'raw':'PSA 10'} sales to go on.`]};
  if(r.source==='ebay')notes.push('Prices are what sellers are asking, not sales.');
  if(pop&&pop.total>=FEW&&pop.gemRate!=null){o.gem=pop.gemRate;o.nine=pop.nineRate??0}
  else notes.push(`${pop?`PSA has only graded ${pop.total}`:'No PSA pop report'}, so this uses typical odds: ${USUAL.gem}% for a 10, ${USUAL.nine}% for a 9.`);
  if(P.psa9==null){o.p9=P.raw;notes.push('No PSA 9 sales, so a 9 is counted at the raw price.')}
  const thin=[['raw','raw'],['psa10','PSA 10']].filter(([k])=>N[k]>0&&N[k]<3).map(([k,l])=>`${N[k]} ${l} sale${N[k]===1?'':'s'}`);
  if(thin.length)notes.push(`Only ${thin.join(' and ')}, so the price could be off.`);
  const m=model(o);
  return {o,m,call:m.call,warn,notes};
}
return {USUAL,model,verdict};
})();
