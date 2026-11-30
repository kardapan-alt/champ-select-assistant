const {normalize,offerCrop,offerTitleBand}=require('./augment-vision');
const inside=(p,r)=>p.x>r.x+.012 && p.x<r.x+r.w-.012 && p.y>r.y+.012 && p.y<r.y+r.h-.012;
const signature=cards=>cards.map(c=>c.id).join(':');

// Odległość edycyjna z limitem: zwraca max+1, gdy napisy różnią się bardziej.
function editDistance(a,b,max){
  if(Math.abs(a.length-b.length)>max)return max+1;
  let prev=Array.from({length:b.length+1},(_,j)=>j);
  for(let i=1;i<=a.length;i++){
    const row=[i];let best=i;
    for(let j=1;j<=b.length;j++){
      row[j]=Math.min(prev[j]+1,row[j-1]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));
      if(row[j]<best)best=row[j];
    }
    if(best>max)return max+1;
    prev=row;
  }
  return prev[b.length];
}
// OCR potrafi pomylić jedną literę w długim tytule („Tkwlsz Tu ze Mną”). Dopuszczamy drobną
// pomyłkę tylko w długich nazwach i tylko, gdy żadna inna nazwa nie jest choć trochę podobna.
function fuzzyIds(key,names){
  if(key.length<10||key.length>45)return null;
  const max=key.length>=18?2:1;
  let best=null,bestDistance=Infinity,runnerUp=Infinity;
  for(const [name,ids] of names){
    if(Math.abs(name.length-key.length)>max+2)continue;
    const d=editDistance(key,name,max+2);
    if(d>max+2)continue;
    if(d<bestDistance){runnerUp=bestDistance;bestDistance=d;best=ids;}
    else if(d<runnerUp)runnerUp=d;
  }
  return best&&bestDistance<=max&&runnerUp>=bestDistance+2?best:null;
}
function titleCandidates(result,catalog,pool){
  const names=new Map();
  for(const a of catalog.filter(a=>a.pools.includes(pool)))for(const name of [a.name,a.english,a.local].filter(Boolean)){
    const key=normalize(name),ids=names.get(key)||new Set();ids.add(a.id);names.set(key,ids);
  }
  const found=[],fuzzy=new Map();
  function match(words){
    const key=normalize(words.map(w=>w.text).join(' '));
    let ids=names.get(key),approximate=false;
    if(!ids&&words.length<=6){
      approximate=true;
      if(!fuzzy.has(key))fuzzy.set(key,fuzzyIds(key,names));
      ids=fuzzy.get(key);
    }
    if(ids?.size!==1)return;
    const x=Math.min(...words.map(w=>w.x)),y=Math.min(...words.map(w=>w.y));
    const right=Math.max(...words.map(w=>w.x+w.w)),bottom=Math.max(...words.map(w=>w.y+w.h));
    const crop=result.crop||{x:0,y:0,w:1,h:1};
    // Text is measured in the OCR crop. Ultrawide side margins do not make
    // a short title such as “Deft” less readable. Check its card below.
    const width=(right-x)/result.width;
    const r={id:[...ids][0],x:crop.x+x/result.width*crop.w,y:crop.y+y/result.height*crop.h,w:width*crop.w,h:(bottom-y)/result.height*crop.h};
    if(r.y<.12||r.y+r.h>.8||width<.01||width>.30||r.h<.009||r.h>.10)return;
    if(approximate)r.approximate=true;
    if(!found.some(p=>p.id===r.id&&Math.abs(p.x-r.x)<.015&&Math.abs(p.y-r.y)<.015))found.push(r);
  }
  for(const layout of result.offerLayouts||result.layouts||[]){
    const lines=layout.filter(l=>Array.isArray(l.words));
    for(const line of lines){
      const words=line.words.filter(w=>['x','y','w','h'].every(k=>Number.isFinite(w[k]))).sort((a,b)=>a.x-b.x);
      for(let start=0;start<words.length;start++){
        let part=[];
        for(let end=start;end<Math.min(words.length,start+9);end++){
          if(end>start&&words[end].x-(words[end-1].x+words[end-1].w)>Math.max(words[end].h,words[end-1].h)*2)break;
          part.push(words[end]);match(part);
          // A title may wrap. Join only nearby words below this same column.
          for(const below of lines){
            const next=below.words.filter(w=>w.y>=words[start].y+words[start].h*.7&&w.y<words[start].y+words[start].h*2.8
              &&Math.abs(w.x+w.w/2-(part[0].x+part.at(-1).x+part.at(-1).w)/2)<result.width*.10).sort((a,b)=>a.x-b.x);
            if(next.length&&next.length<7)match([...part,...next]);
          }
        }
      }
    }
  }
  // Przybliżony odczyt nie może zdublować karty odczytanej dokładnie w innym miejscu ekranu.
  return found.filter(r=>!r.approximate||!found.some(p=>!p.approximate&&p.id===r.id&&Math.abs(p.x-r.x)>.03)).slice(0,60);
}

function readGrid(value){
  if(!value||!Number.isInteger(value.width)||!Number.isInteger(value.height)||value.width<160||value.width>640||value.height<100||value.height>640
    ||typeof value.pixels!=='string'||value.pixels.length>550000)return null;
  const pixels=Buffer.from(value.pixels,'base64');if(pixels.length!==value.width*value.height)return null;
  let sum=0,square=0,bright=0;
  for(const v of pixels){sum+=v;square+=v*v;if(v>24)bright++;}
  const mean=sum/pixels.length;
  return {...value,pixels,valid:bright/pixels.length>.08 && square/pixels.length-mean*mean>90};
}
function edge(grid,x,y,vertical){
  const {width:w,height:h,pixels:p}=grid;
  x=Math.max(2,Math.min(w-3,Math.round(x)));y=Math.max(2,Math.min(h-3,Math.round(y)));
  // The rim can be narrower than one reduced pixel; compare center and both sides.
  const values=vertical?[p[y*w+x-2],p[y*w+x],p[y*w+x+2]]:[p[(y-2)*w+x],p[y*w+x],p[(y+2)*w+x]];
  return Math.max(...values)-Math.min(...values)>20?1:0;
}
function lineScore(grid,coordinate,from,to,vertical){
  let score=0,count=0;
  for(let p=Math.ceil(from);p<=Math.floor(to);p++){score+=vertical?edge(grid,coordinate,p,true):edge(grid,p,coordinate,false);count++;}
  return count?score/count:0;
}
function strongest(grid,from,to,a,b,vertical){
  let best=null;
  for(let p=Math.ceil(from);p<=Math.floor(to);p++){
    const score=lineScore(grid,p,a,b,vertical);
    if(!best||score>best.score)best={p,score};
  }
  return best?.score>=.55?best.p:null;
}
function cardBounds(grid,title,gap){
  const W=grid.width,H=grid.height,cx=(title.x+title.w/2)*W,cy=(title.y+title.h/2)*H,g=gap*W;
  const left=strongest(grid,cx-g*.49,cx-g*.32,cy-g*.25,cy+g*.25,true);
  const right=strongest(grid,cx+g*.32,cx+g*.49,cy-g*.25,cy+g*.25,true);
  if(left===null||right===null||left<0||right>=W)return null;
  const top=strongest(grid,Math.max(H*.08,cy-g*1.35),cy-g*.22,left+g*.08,right-g*.08,false);
  const bottom=strongest(grid,cy+g*.30,Math.min(H*.90,cy+g*1.7),left+g*.08,right-g*.08,false);
  if(top===null||bottom===null||bottom-top<g*.85||bottom-top>g*2.9)return null;
  // Both long sides must belong to the same card, not a nearby button or shop row.
  if(lineScore(grid,left,top+g*.15,bottom-g*.15,true)<.65 || lineScore(grid,right,top+g*.15,bottom-g*.15,true)<.65)return null;
  const r={x:left/W,y:top/H,w:(right-left)/W,h:(bottom-top)/H};
  if(title.x<r.x||title.x+title.w>r.x+r.w||(title.id && title.w<r.w*.05))return null;
  return r;
}
// The busy game scene can make Windows skip even clearly printed titles. Run a
// second segmentation on the title band when the central card outline is visible.
// Keep banner OCR in its original coordinate system and its own text layouts.
async function readOfferOcr(ocr,input,grid){
  const result=await ocr.read(input.png);
  if(!input.titlePng || !result?.layouts || !grid?.valid)return result;
  const crop=offerCrop(input.width,input.height);
  // Środkowa karta (3 karty) albo karta tuż obok środka (4 karty, np. Jhin).
  const gap=.192*crop.w;
  if(![.499,.499-gap/2].some(x=>cardBounds(grid,{x,y:.404,w:.002,h:.02},gap)))return result;
  const band=offerTitleBand(result.height);
  const titles=await ocr.read(input.titlePng);
  if(!titles?.layouts || titles.width!==result.width || titles.height!==band.height)return {...result,titleBandAttempted:true};
  const aligned=titles.layouts.map(layout=>layout.map(line=>({words:line.words.map(word=>({...word,y:word.y+band.y}))})));
  return {...result,titleBandAttempted:true,offerLayouts:[...aligned,...result.layouts]};
}

// Zwykle oferta ma 3 karty, ale np. Jhin w Mayhem dostaje 4. Karty są w równych odstępach
// i wyśrodkowane w oknie, co rozróżnia układy 3 i 4 kart nawet przy części odczytanych tytułów.
const OFFER_SIZES=[4,3];
const centered=(center)=>Math.abs(center-.5)<=.06;
function detectOffer(result,grid,catalog,pool){
  if(!grid?.valid||!result?.width||!result?.height)return {cards:null,candidates:[]};
  const candidates=titleCandidates(result,catalog,pool).sort((a,b)=>a.x-b.x),matches=[];
  const mid=r=>r.x+r.w/2;
  for(const size of OFFER_SIZES){
    for(let i=0;i<candidates.length;i++)for(let j=i+1;j<candidates.length;j++){
      const gap=mid(candidates[j])-mid(candidates[i]);
      if(gap<.10||gap>.34)continue;
      const t=[candidates[i],candidates[j]];
      for(let n=2;n<size;n++){
        const want=mid(candidates[i])+n*gap;
        const next=candidates.find(c=>Math.abs(mid(c)-want)<=gap*.16&&Math.abs(c.y-candidates[i].y)<=.045);
        if(!next)break;
        t.push(next);
      }
      if(t.length!==size)continue;
      const centers=t.map(mid),gaps=centers.slice(1).map((c,k)=>c-centers[k]);
      if(new Set(t.map(r=>r.id)).size!==size||gaps.some(g=>Math.abs(g-gaps[0])>gaps[0]*.16)||!centered((centers[0]+centers.at(-1))/2)
        ||Math.max(...t.map(r=>r.y))-Math.min(...t.map(r=>r.y))>.045)continue;
      const avg=gaps.reduce((a,b)=>a+b,0)/gaps.length;
      const cards=t.map(r=>({id:r.id,rect:cardBounds(grid,r,avg)}));
      if(cards.some(c=>!c.rect)||Math.max(...cards.map(c=>c.rect.y))-Math.min(...cards.map(c=>c.rect.y))>.035
        ||Math.max(...cards.map(c=>c.rect.h))-Math.min(...cards.map(c=>c.rect.h))>.06)continue;
      if(!matches.some(m=>signature(m)===signature(cards)))matches.push(cards);
    }
    if(matches.length)break;
  }
  return {cards:matches.length===1?matches[0]:null,candidates,
    partial:matches.length===0 ? detectPair(candidates,grid) : null};
}

// Brakujące tytuły rzutujemy na prawdziwe karty: dwa odczytane tytuły mogą należeć do różnych
// pozycji w układzie 3 lub 4 kart, więc wymagamy jednego jednoznacznego układu z ramkami wszystkich kart.
function detectPair(candidates,grid){
  const matches=new Map();
  for(let i=0;i<candidates.length;i++)for(const right of candidates.slice(i+1)){
    const left=candidates[i],a=left.x+left.w/2,b=right.x+right.w/2;
    if(left.id===right.id || Math.abs(left.y-right.y)>.035)continue;
    for(const size of OFFER_SIZES)for(let first=0;first<size;first++)for(let second=first+1;second<size;second++){
      const gap=(b-a)/(second-first),center=a+((size-1)/2-first)*gap;
      if(gap<.10||gap>.34||!centered(center))continue;
      const slots=Array.from({length:size},(_,slot)=>{
        const title=slot===first?left:slot===second?right:{x:center+(slot-(size-1)/2)*gap-.001,y:left.y,w:.002,h:left.h};
        return {id:title.id||null,rect:cardBounds(grid,title,gap)};
      });
      if(slots.some(s=>!s.rect))continue;
      const aligned=slots.every(({rect:r})=>Math.abs(r.y-slots[0].rect.y)<.035&&Math.abs(r.h-slots[0].rect.h)<.06
        &&Math.abs(r.w-slots[0].rect.w)<gap*.12);
      if(!aligned)continue;
      // Inny tytuł w tym samym pasie wewnątrz którejś karty (także duplikat w nieznanym miejscu)
      // oznacza, że przypisanie przez interpolację jest niebezpieczne — chyba że to trzeci odczytany tytuł.
      const known=candidates.filter(t=>Math.abs(t.y-left.y)<.035&&t!==left&&t!==right);
      let conflict=false;
      for(const t of known){
        const index=slots.findIndex(s=>inside({x:t.x+t.w/2,y:t.y+t.h/2},s.rect));
        if(index<0)continue;
        if(slots[index].id===null&&!slots.some(s=>s.id===t.id))slots[index]={...slots[index],id:t.id};
        else if(slots[index].id!==t.id){conflict=true;break;}
      }
      if(conflict)continue;
      matches.set(signature(slots),slots);
      if(matches.size>1)return null;
    }
  }
  return matches.size===1?matches.values().next().value:null;
}

// This state only lives for the current game and visual offer. A correction
// supplies a name for comparison, never an augment for the player's build.
function observePartial(previous,cards,at,freshness){
  if(!cards)return null;
  const same=previous && at>previous.at && at-previous.at<=freshness && signature(cards)===signature(previous.cards)
    && cards.every((c,i)=>Math.abs(c.rect.x-previous.cards[i].rect.x)<.018&&Math.abs(c.rect.y-previous.cards[i].rect.y)<.025);
  return same ? {...previous,cards,at,stable:true,full:null,absent:0} : {cards,at,token:at,stable:false,filled:null};
}
function filledCards(partial){
  return partial?.stable && partial.filled && partial.cards.filter(c=>!c.id).length===1 ? partial.cards.map(c=>c.id?c:{...c,id:partial.filled}) : null;
}
// A readable game window can offer new cards while the compact assistant has keyboard focus.
// This state drives presentation only. Click validation uses OfferTracker.
const OFFER_HOLD_MS=8000;
class OfferDisplay {
  constructor(){this.after=0;this.clear();}
  clear(at=0){
    this.after=Math.max(this.after,at);
    this.current=null;this.candidate=null;this.absent=0;this.reroll=null;
  }
  invalidateReroll(slot,at){
    const old=this.current || this.candidate;
    this.clear(at);
    if(old?.cards[slot]?.id)this.reroll={slot,id:old.cards[slot].id,at};
  }
  waitingForReroll(cards,at){
    const r=this.reroll;
    if(!r)return false;
    if(at-r.at<5000 && cards?.[r.slot]?.id===r.id)return true;
    if(cards?.[r.slot]?.id || at-r.at>=5000)this.reroll=null;
    return false;
  }
  hold(at){
    if(this.candidate)this.candidate.fresh=false;
    if(this.current){
      if(at-this.current.at>=OFFER_HOLD_MS)this.current=null;
      else this.current.held=true;
    }
  }
  observe(cards,at,aspect,grid,candidates=[]){
    if(at<=this.after)return;
    this.hold(at);
    if(!cards){
      if(this.current && titlesInPlace(this.current.cards,candidates) && !conflictingTitle(this.current.cards,candidates)){
        this.absent=0;this.current.at=at;this.current.held=false;return;
      }
      if(this.current && grid?.valid){
        this.absent=oldCardsVisible(grid,this.current.cards)?0:this.absent+1;
        if(this.absent>=2){this.clear(at);return;}
      }
      if(this.candidate && (at-this.candidate.at>=OFFER_HOLD_MS ||
        !this.current && grid?.valid && !oldCardsVisible(grid,this.candidate.cards)))this.candidate=null;
      return;
    }
    this.absent=0;
    if(this.current && cards.some((card,i)=>card.id && this.current.cards[i].id && card.id!==this.current.cards[i].id))this.current=null;
    const next=observePartial(this.candidate,cards,at,OFFER_HOLD_MS);
    next.aspect=aspect;next.fresh=true;this.candidate=next;
    if(next.stable){
      if(this.current?.token===next.token)next.filled=this.current.filled;
      this.current=Object.assign(next,{held:false});
    }
  }
  get cards(){
    const current=this.current;
    return current?.cards.every(c=>c.id)?current.cards:filledCards(current);
  }
  // One independently bounded trio is enough to show its names. History and
  // manual edits continue to use the separately confirmed current offer.
  get presented(){
    const c=this.candidate;
    return c?.fresh && !c.stable && c.cards.every(card=>card.id) ? c : this.current;
  }
  get uiKey(){
    const c=this.presented;
    return c?[c.token,c.stable,c.held,c.filled].join(':'):'';
  }
}
function cardRimVisible(grid,r){
  const top=(r.y+r.h*.1)*grid.height,bottom=(r.y+r.h*.9)*grid.height;
  const sides=[r.x,r.x+r.w].map(x=>lineScore(grid,x*grid.width,top,bottom,true));
  const rim=[r.y,r.y+r.h].some(y=>lineScore(grid,y*grid.height,(r.x+r.w*.1)*grid.width,(r.x+r.w*.9)*grid.width,false)>.55);
  // Pojedyncza krawędź mapy lub HUD nie oznacza, że karta nadal jest otwarta.
  return sides.every(score=>score>.55)&&rim;
}
function oldCardsVisible(grid,cards){
  return cards.some(c=>cardRimVisible(grid,c.rect));
}
// Najechanie myszą na kartę zmienia jej wygląd i ramki chwilowo nie dają się odczytać.
// Trzy rozpoznane tytuły w tych samych kolumnach nadal potwierdzają tę samą ofertę.
function titlesInPlace(cards,candidates=[]){
  if(!cards?.length||cards.some(c=>!c.id))return false;
  return cards.every(c=>candidates.some(t=>t.id===c.id&&Math.abs(t.x+t.w/2-(c.rect.x+c.rect.w/2))<c.rect.w*.6
    &&t.y+t.h/2>c.rect.y-.05&&t.y+t.h/2<c.rect.y+c.rect.h+.05));
}
function conflictingTitle(cards,candidates){
  return candidates.some(t=>cards.some(c=>c.id && c.id!==t.id &&
    inside({x:t.x+t.w/2,y:t.y+t.h/2},c.rect)));
}

function clickPoint(e,aspect){
  if(!Number.isFinite(e.x)||!Number.isFinite(e.y)||!(e.width>0&&e.height>0)
    ||Math.abs(e.width/e.height-aspect)>.025)return null;
  return {x:e.x/e.width,y:e.y/e.height};
}
function outsideOffer(point,cards){
  // Include the control strip below the cards. A reroll or the hide button
  // cannot corroborate a choice, even if the next game frame is clear.
  return point.x<cards[0].rect.x || point.x>cards.at(-1).rect.x+cards.at(-1).rect.w ||
    cards.every(({rect})=>point.y<rect.y) || cards.every(({rect})=>point.y>rect.y+rect.h*1.45);
}
function changedCards(before,after){
  return before.some((c,i)=>c.id && after[i].id && c.id!==after[i].id);
}

class OfferTracker {
  constructor(trace=()=>{}){this.trace=trace;this.reset();}
  reset(){this.offer=null;this.streak=0;this.at=0;this.readableAt=0;this.pending=null;this.down=null;this.events=[];this.cancelledAt=0;this.freshness=1800;this.paused=false;this.resumedAt=0;this.traceLayout=null;this.tracePress=null;}
  rememberLayout(cards,at,aspect){
    const attempted=!!this.traceLayout?.attempted && !changedCards(this.traceLayout.cards,cards);
    this.traceLayout={cards,at,aspect,absent:0,attempted};
  }
  traceAbsence(grid,at){
    const layout=this.traceLayout;
    if(!layout||!grid?.valid)return;
    if(oldCardsVisible(grid,layout.cards)){layout.absent=0;return;}
    if(++layout.absent<2)return;
    if(!layout.attempted)this.trace('no-press',at);
    else if(this.down)this.trace('no-release',at,{id:this.down.id,slot:this.down.slot});
    this.traceLayout=null;
  }
  traceHit(e){
    const layout=this.traceLayout;
    if(!layout || layout.absent || e.at<layout.at || e.at-layout.at>OFFER_HOLD_MS)return null;
    const point=clickPoint(e,layout.aspect);
    const index=point ? layout.cards.findIndex(c=>inside(point,c.rect)) : -1;
    return index>=0 ? {slot:index+1,id:layout.cards[index].id} : null;
  }
  discard(reason,at,choice=this.pending||this.down||this.tracePress){
    if(choice)this.trace('discard',at,{reason,id:choice.id,slot:choice.slot});
    this.tracePress=null;
  }
  abort(reason,at){this.discard(reason,at);this.reset();}
  input(event){
    if(event.type==='focus'){
      if(event.focused){if(this.paused){this.resumedAt=event.at;this.trace('focus',event.at,{focused:true});}this.paused=false;return;}
      if(this.paused)return; // Heartbeat from the same unfocused window.
      this.trace('focus',event.at,{focused:false,reason:event.sourceStale?'heartbeat':undefined});
      this.paused=true;
    }
    if(event.type==='cancel'||event.type==='focus'){
      this.discard(event.type==='focus'?(event.sourceStale?'heartbeat':'focus'):event.sourceEnded?'source-ended':'cancel',event.at);
      this.offer=null;this.streak=0;this.pending=null;this.down=null;this.events=[];this.cancelledAt=event.at;return;
    }
    if(!this.paused&&event.at>=this.resumedAt&&['down','up'].includes(event.type)){
      const hit=event.type==='down' && this.traceHit(event);
      if(hit){this.traceLayout.attempted=true;this.tracePress=hit;this.trace('down',event.at,hit);}
      this.events.push(hit?{...event,traced:true}:event);if(this.events.length>40){this.abort('overflow',event.at);this.cancelledAt=event.at;}
    }
  }
  canHold(at,grid,candidates){
    // A dropout can bridge a recent confirmed reading, never refresh its age.
    // All three rims must remain in place. A reroll input resets this tracker.
    return this.offer && this.streak>=2 && at-this.readableAt<=this.freshness &&
      grid?.valid && this.offer.every(c=>cardRimVisible(grid,c.rect)) && !conflictingTitle(this.offer,candidates);
  }
  // While the player reads the assistant, only revalidate an already confirmed
  // offer from the captured game window. No selections are processed in this phase.
  preview(cards,ids,at,grid,candidates=[],aspect){
    if(!Number.isSafeInteger(at)||!this.paused||at<=this.cancelledAt||at<=this.at)return false;
    if(cards && ids && signature(cards)===ids.join(':')){
      this.offer=cards;this.streak=2;this.readableAt=at;
      if(aspect)this.rememberLayout(cards,at,aspect);
    }else if(cards || !this.canHold(at,grid,candidates) || !ids || signature(this.offer)!==ids.join(':')){
      this.offer=null;this.streak=0;
    }
    if(!cards)this.traceAbsence(grid,at);
    this.at=at;return !!this.offer;
  }
  hasChoiceInput(){
    return !!(this.pending||this.down||this.offer&&this.events.some(e=>e.type==='down'&&e.width>0&&e.height>0&&
      this.offer.some(c=>c.id && inside({x:e.x/e.width,y:e.y/e.height},c.rect))));
  }
  click(e,aspect){
    const point=clickPoint(e,aspect);
    if(this.pending){
      if(e.type!=='down')return;
      if(point && (this.pending.absent>0 || outsideOffer(point,this.pending.cards))){
        this.pending.laterClick=true;
        return;
      }
      // Two competing card clicks with no intervening image are ambiguous.
      // A double-click inside the same card still identifies just one choice.
      if(point && this.at<this.pending.at && inside(point,this.pending.rect))return;
      if(!point || this.at<this.pending.at){this.offer=null;this.streak=0;}
      this.discard('competing',e.at);this.pending=null;
    }
    // Some game buttons dismiss on mouse-down, before the next frame / mouse-up.
    // Retain that exact card until release, while still rejecting a drag outside it.
    if(e.type==='up'&&this.down){
      const down=this.down;this.down=null;
      if(e.at>=down.at&&e.at-down.at<1200&&point&&inside(point,down.rect)){
        this.pending={id:down.id,slot:down.slot,rect:down.rect,at:e.at,absent:0,cards:down.cards};
        this.trace('up',e.at,{id:down.id,slot:down.slot});
      }else this.discard(point?'release':'layout',e.at,down);
      return;
    }
    if(!point||!this.offer||e.at-this.readableAt>this.freshness||e.at<this.at){
      if(e.type==='down'){
        const hit=this.traceHit(e);
        if(hit || !point&&this.offer)this.trace('discard',e.at,{...hit,reason:!point?'layout':!this.offer?'no-offer':e.at<this.at?'old-input':'stale'});
        this.tracePress=null;
      }
      this.down=null;return;
    }
    const index=this.offer.findIndex(c=>inside(point,c.rect)),card=this.offer[index];
    if(e.type==='down'){
      this.pending=null;this.down=card?.id?{id:card.id,slot:index+1,rect:card.rect,cards:this.offer,at:e.at}:null;
      if(this.down&&!e.traced){this.trace('down',e.at,{id:card.id,slot:index+1});if(this.traceLayout)this.traceLayout.attempted=true;}
      if(!this.down){
        if(card)this.trace('discard',e.at,{reason:'unknown-title',slot:index+1});
        this.tracePress=null;this.offer=null;this.streak=0;
      }
      return;
    }
    this.down=null;
  }
  observe({at,aspect,cards,partial,candidates=[],grid,active,readMs=0}){
    // A complete three-title OCR with three independently bounded cards can
    // identify a fast click. Publishing an offer still requires two sightings,
    // and saving a click always requires release and two clean game frames.
    this.freshness=Math.min(5000,Math.max(1800,Number.isFinite(readMs)?readMs+1000:1800));
    if(at<=this.cancelledAt||at<this.resumedAt||at<=this.at)return null;
    if(!active||!grid?.valid){this.discard(active?'unreadable-frame':'focus',at);this.pending=null;this.down=null;this.offer=null;this.streak=0;this.events=[];this.at=at;return null;}
    const events=this.events.filter(e=>e.at<=at);this.events=this.events.filter(e=>e.at>at);
    for(const e of events)this.click(e,aspect);
    if(this.pending&&at-this.pending.at>Math.max(4000,this.freshness*2+1000)){this.discard('timeout',at);this.pending=null;}
    const visible=cards || partial;
    if(visible){
      if(this.pending&&(this.pending.laterClick||changedCards(this.pending.cards,visible))){this.discard(this.pending.laterClick?'competing':'changed',at);this.pending=null;}
      if(this.pending){if(this.pending.absent)this.trace('visible-again',at);this.pending.absent=0;}
      if(this.down&&changedCards(this.down.cards,visible)){this.discard('changed',at,this.down);this.down=null;}
      this.streak=this.offer&&signature(visible)===signature(this.offer)&&at-this.readableAt<this.freshness?this.streak+1:1;
      this.rememberLayout(visible,at,aspect);
      this.offer=visible;this.readableAt=at;this.at=at;return null;
    }
    if(this.down && conflictingTitle(this.down.cards,candidates)){this.discard('changed',at,this.down);this.down=null;}
    if(this.pending && conflictingTitle(this.pending.cards,candidates)){this.discard('changed',at);this.pending=null;}
    if(this.pending){
      const titleInCard=candidates.some(title=>this.pending.cards.some(({id,rect})=>title.id===id&&inside({x:title.x+title.w/2,y:title.y+title.h/2},rect)));
      if(titleInCard||oldCardsVisible(grid,this.pending.cards)){
        if(this.pending.laterClick){this.discard('competing',at);this.pending=null;}
        else {if(this.pending.absent)this.trace('visible-again',at);this.pending.absent=0;}
      }
      else {
        const {id,slot}=this.pending;
        if(++this.pending.absent===1)this.trace('absent',at,{id,slot});
        if(this.pending.absent>=2 && at-this.pending.at>=250){
          this.trace('confirmed',at,{id,slot});
          this.pending=null;this.offer=null;this.traceLayout=null;this.tracePress=null;this.streak=0;this.at=at;return id;
        }
      }
    }
    if(this.offer&&!this.pending&&titlesInPlace(this.offer,candidates)&&!conflictingTitle(this.offer,candidates)){
      // Świeży odczyt tych samych trzech tytułów: oferta nadal jest na ekranie (np. kursor nad kartą).
      this.readableAt=at;if(this.traceLayout)this.traceLayout.absent=0;this.at=at;return null;
    }
    this.traceAbsence(grid,at);
    if(!this.canHold(at,grid,candidates)){
      if(this.offer&&!this.down&&!this.pending)this.trace('dropout',at);
      this.offer=null;this.streak=0;
    }
    this.at=at;return null;
  }
}
module.exports={editDistance,fuzzyIds,titlesInPlace,titleCandidates,readGrid,readOfferOcr,detectOffer,cardBounds,oldCardsVisible,observePartial,filledCards,OfferTracker,OfferDisplay,OFFER_HOLD_MS};
