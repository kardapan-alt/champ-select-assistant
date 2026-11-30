// Nakładka z oceną augmentu bezpośrednio na kartach Mayhem w oknie gry.
// Okno jest przezroczyste, nie przyjmuje kliknięć ani fokusu i znika, gdy gra traci fokus
// albo oferta kart zniknęła. Nie wpływa na grę: tylko rysuje odznaki nad kartami.
const path=require('path');

const scaleFor=size=>Math.min(1.6,Math.max(.8,size.height/1080));
// Wysokość jak w overlay.html: 2.1em przy font-size 15px·skala + 2×2px obramowania.
const badgeHeight=size=>Math.ceil(2.1*Math.round(15*scaleFor(size))+4);
const GRADE_COLORS={S:'#ff9f1c',A:'#3ddc84',B:'#4aa8ff',C:'#b0b7c3',D:'#9aa0a6',E:'#e57373',F:'#ff5252'};

// Karty mają prostokąty znormalizowane do okna gry (0..1), tak jak w odczycie OCR.
// Zwraca odznaki w pikselach okna nakładki (DIP), wyśrodkowane nad górną krawędzią karty.
function layoutBadges(cards,comparison,size){
  if(!Array.isArray(cards)||![3,4].includes(cards.length)||!comparison?.cards||comparison.cards.length!==cards.length)return [];
  if(!size||!(size.width>0)||!(size.height>0))return [];
  return cards.map((card,i)=>{
    const rating=comparison.cards[i],r=card?.rect;
    if(!rating||!r||(rating.id??null)!==(card.id??null)||![r.x,r.y,r.w,r.h].every(Number.isFinite))return null;
    const unread=rating.id==null;
    const grade=rating.grade||null;
    const width=Math.max(56,Math.round(r.w*size.width*.62));
    return {
      id:card.id??null,grade:unread?'?':grade||'—',color:grade?GRADE_COLORS[grade]:'#9aa0a6',recommended:!!rating.recommended,
      status:rating.status,note:shortNote(rating),
      x:Math.round((r.x+r.w/2)*size.width-width/2),
      // Cała odznaka (z obramowaniem) kończy się wyraźnie nad ramką karty, żeby nie zasłaniać jej krawędzi.
      y:Math.max(0,Math.round(r.y*size.height-badgeHeight(size)-size.height*.008)),
      width,scale:scaleFor(size),
    };
  }).filter(Boolean);
}
function shortNote(rating){
  if(rating.status==='unread')return 'nie odczytano';
  if(rating.status==='unknown')return 'brak oceny';
  if(rating.status==='independent')return 'działa niezależnie';
  if(rating.status==='selected')return 'już wybrany';
  if(rating.status==='conflict')return 'koliduje';
  if(rating.warnings?.length)return 'zastrzeżenia';
  return rating.recommended?'polecany':'';
}

class AugmentOverlay {
  // rect(): fizyczne piksele okna gry; visible(): gra ma fokus i karty są teraz na ekranie.
  constructor({BrowserWindow,screen,rect,visible,log=()=>{}}){
    Object.assign(this,{BrowserWindow,screen,rect,visible,log});
    this.win=null;this.offer=null;this.shownKey='';this.timer=null;this.enabled=true;
  }
  setEnabled(value){this.enabled=!!value;if(!this.enabled)this.clear();}
  update(cards,comparison){
    if(!this.enabled)return;
    this.offer={cards,comparison};
    if(!this.timer)this.timer=setInterval(()=>this.tick(),150);
    this.tick();
  }
  clear(){this.offer=null;this.stopTimer();this.hide();}
  tick(){
    const offer=this.offer,rect=offer&&this.rect();
    let shown=false;
    try{shown=!!(rect&&this.visible());}catch{shown=false;}
    if(!shown){this.hide();return;}
    let bounds=rect;
    try{if(this.screen?.screenToDipRect)bounds=this.screen.screenToDipRect(null,rect);}catch{bounds=rect;}
    bounds={x:Math.round(bounds.x),y:Math.round(bounds.y),width:Math.round(bounds.width),height:Math.round(bounds.height)};
    const badges=layoutBadges(offer.cards,offer.comparison,bounds);
    if(!badges.length){this.hide();return;}
    const win=this.window();if(!win)return;
    const key=JSON.stringify([bounds,badges]);
    if(key===this.shownKey&&win.isVisible())return;
    this.shownKey=key;
    win.setBounds(bounds);
    win.webContents.send('overlay-badges',badges);
    if(!win.isVisible())win.showInactive();
    win.setAlwaysOnTop(true,'screen-saver');
  }
  window(){
    if(this.win&&!this.win.isDestroyed())return this.win;
    try{
      const win=new this.BrowserWindow({show:false,frame:false,transparent:true,resizable:false,movable:false,focusable:false,
        skipTaskbar:true,hasShadow:false,alwaysOnTop:true,backgroundColor:'#00000000',
        webPreferences:{preload:path.join(__dirname,'overlay-preload.js'),contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
      win.setIgnoreMouseEvents(true);
      // Odznaki nie trafiają do zrzutów okna gry ani do odczytu OCR.
      win.setContentProtection(true);
      win.loadFile(path.join(__dirname,'renderer','overlay.html'));
      win.webContents.on('did-finish-load',()=>{this.shownKey='';this.tick();});
      win.on('closed',()=>{if(this.win===win)this.win=null;});
      this.win=win;return win;
    }catch(err){this.log(`nakładka augmentów: ${err.message}`);this.enabled=false;return null;}
  }
  hide(){this.shownKey='';if(this.win&&!this.win.isDestroyed()&&this.win.isVisible())this.win.hide();}
  stopTimer(){if(this.timer){clearInterval(this.timer);this.timer=null;}}
  destroy(){this.stopTimer();if(this.win&&!this.win.isDestroyed())this.win.destroy();this.win=null;}
}

module.exports={AugmentOverlay,layoutBadges,badgeHeight,GRADE_COLORS};
