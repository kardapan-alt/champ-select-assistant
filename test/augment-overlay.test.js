const test=require('node:test'),assert=require('node:assert/strict');
const {layoutBadges,AugmentOverlay,badgeHeight}=require('../src/augment-overlay');
const {validRect}=require('../src/augment-clicks');

const cards=[.25,.44,.63].map((x,i)=>({id:100+i,rect:{x,y:.2,w:.12,h:.55}}));
const comparison={cards:[
  {id:100,grade:'S',status:'strong',recommended:true,warnings:[]},
  {id:101,grade:'C',status:'conditional',warnings:['Wyłącza Twoje R.']},
  {id:102,grade:null,status:'unknown',warnings:[]},
]};

test('odznaki tieru leżą nad górną krawędzią każdej karty, w kolejności z gry',()=>{
  const badges=layoutBadges(cards,comparison,{width:1920,height:1080});
  assert.deepEqual(badges.map(b=>b.grade),['S','C','—']);
  assert.equal(badges[0].note,'polecany');assert.equal(badges[1].note,'zastrzeżenia');assert.equal(badges[2].note,'brak oceny');
  for(const [i,b] of badges.entries()){
    const r=cards[i].rect,center=(r.x+r.w/2)*1920;
    assert.ok(Math.abs(b.x+b.width/2-center)<=1,'wyśrodkowana nad kartą');
    assert.ok(b.y+badgeHeight({width:1920,height:1080})<r.y*1080,'cała odznaka nad ramką karty');
  }
});
test('odznaki skalują się z rozdzielczością okna',()=>{
  const small=layoutBadges(cards,comparison,{width:1280,height:720})[0];
  const big=layoutBadges(cards,comparison,{width:3840,height:2160})[0];
  assert.ok(big.scale>small.scale&&big.width>small.width);
});
test('bez kompletu kart lub przy rozjechanej kolejności nie rysuje nic albo pomija kartę',()=>{
  assert.deepEqual(layoutBadges(cards.slice(0,2),comparison,{width:1920,height:1080}),[]);
  assert.deepEqual(layoutBadges(cards,null,{width:1920,height:1080}),[]);
  const swapped=[cards[1],cards[0],cards[2]];
  assert.deepEqual(layoutBadges(swapped,comparison,{width:1920,height:1080}).map(b=>b.id),[102]);
});
test('prostokąt okna gry z obserwatora kliknięć jest walidowany',()=>{
  assert.deepEqual(validRect({x:-8,y:0,width:2560,height:1440}),{x:-8,y:0,width:2560,height:1440});
  assert.equal(validRect({x:0,y:0,width:100,height:100}),null);
  assert.equal(validRect({x:0,y:0,width:'1920',height:1080}),null);
  assert.equal(validRect(null),null);
});

function fakeWindow(){
  const calls=[];
  class Win {
    constructor(opts){this.opts=opts;this.visible=false;this.destroyed=false;this.webContents={send:(ch,b)=>calls.push([ch,b]),on:()=>{}};}
    setIgnoreMouseEvents(v){this.ignore=v;} setContentProtection(v){this.protect=v;} loadFile(){} on(){}
    isDestroyed(){return this.destroyed;} isVisible(){return this.visible;} setBounds(b){this.bounds=b;}
    showInactive(){this.visible=true;calls.push(['show']);} hide(){this.visible=false;calls.push(['hide']);}
    setAlwaysOnTop(){} destroy(){this.destroyed=true;}
  }
  return {Win,calls};
}
test('nakładka nie przejmuje fokusu ani kliknięć i chowa się, gdy gra traci fokus',()=>{
  const {Win,calls}=fakeWindow();let active=true;
  const overlay=new AugmentOverlay({BrowserWindow:Win,screen:{screenToDipRect:(_w,r)=>({x:r.x/1.5,y:r.y/1.5,width:r.width/1.5,height:r.height/1.5})},
    rect:()=>({x:0,y:0,width:2880,height:1620}),visible:()=>active});
  overlay.update(cards,comparison);
  const win=overlay.win;
  assert.equal(win.opts.focusable,false);assert.equal(win.opts.transparent,true);assert.equal(win.ignore,true);assert.equal(win.protect,true);
  assert.deepEqual(win.bounds,{x:0,y:0,width:1920,height:1080},'fizyczne piksele przeliczone na DIP');
  assert.equal(calls.filter(c=>c[0]==='overlay-badges').length,1);
  overlay.tick();assert.equal(calls.filter(c=>c[0]==='overlay-badges').length,1,'bez zmian nie wysyła ponownie');
  active=false;overlay.tick();assert.equal(win.visible,false);
  active=true;overlay.tick();assert.equal(win.visible,true);
  overlay.setEnabled(false);assert.equal(win.visible,false);
  overlay.update(cards,comparison);assert.equal(win.visible,false,'wyłączona w menu');
  overlay.destroy();
});

test('odznaka nie dotyka ramki karty także w 2560×1440',()=>{
  const size={width:2560,height:1440};
  for(const b of layoutBadges(cards,comparison,size))assert.ok(b.y+badgeHeight(size)<=.2*1440-8);
});

test('niepełna oferta: odznaki dla dwóch znanych kart i „?” nad nieodczytaną',()=>{
  const partial={partial:true,cards:[{id:100,grade:'A',status:'fit',warnings:[]},{id:null,status:'unread',grade:null,warnings:[]},{id:102,grade:'C',status:'conditional',warnings:[]}]};
  const shown=[cards[0],{...cards[1],id:null},cards[2]];
  const badges=layoutBadges(shown,partial,{width:1920,height:1080});
  assert.deepEqual(badges.map(b=>b.grade),['A','?','C']);
  assert.equal(badges[1].note,'nie odczytano');
});

test('compareKnown ocenia dwie znane karty bez „polecanego” i nie zgaduje przy jednej',()=>{
  const {compareKnown}=require('../src/mayhem-compare');
  const engine=require('../src/engine'),data=require('../data/champions.json');
  const game=require('../src/gamedata').buildGameData(require('../data/catalog.json'));
  const cat=require('../data/mayhem-augments.json').augments.filter(a=>a.pools.includes('KIWI'));
  const ctx={champion:engine.champInfo('Ahri',game,data),selection:{augments:[],owned:[],completed:[],effects:{}},build:{items:[]},game,pool:'KIWI',enemy:{}};
  const r=compareKnown([cat[0].id,null,cat[1].id],ctx);
  assert.equal(r.cards.length,3);assert.equal(r.cards[1].status,'unread');
  assert.ok(r.cards.every(c=>!c.recommended));
  assert.equal(compareKnown([cat[0].id,null,null],ctx),null);
});
