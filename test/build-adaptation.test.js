const test=require('node:test'),assert=require('node:assert/strict');
const engine=require('../src/engine'),data=require('../data/champions.json');
const game=require('../src/gamedata').buildGameData(require('../data/catalog.json'));
const catalog=require('../data/mayhem-augments.json').augments;
const {compareAugments}=require('../src/mayhem-compare');
const id=alias=>game.championsByAlias.get(alias).id;
const card=api=>catalog.find(a=>a.api.replace(/^ARAM_/,'')===api).id;
const finished=i=>({id:i,kind:'finished',name:game.items.get(i).name});
const ANTIHEAL=[3165,3033,3075,6609,3123,3916,3076];
function build(me,{mode='classic',enemies=['Garen','Lux','Ashe','Leona','Zed'],live=[],owned=[],augments=[]}={}){
  return engine.buildFor(me,{mode,me:{championId:id(me),position:'middle'},allies:[],enemies:enemies.map(a=>({championId:id(a)})),choices:{items:[]},
    liveEnemies:live.map(([alias,items])=>({alias,championId:id(alias),items:items.map(finished)})),
    liveInventory:owned.length?{items:owned.map((i,slot)=>({...finished(i),slot})),owned,ownedBoots:null}:undefined,
    mayhem:{augments,completed:[],owned,effects:{}}},game,data);
}
const slotOf=(b,ids)=>b.items.findIndex(i=>ids.includes(i.id));

test('jeden Swain nie wymusza rusha antyleczenia, sama Soraka albo dwóch leczących już tak',()=>{
  for(const me of ['Ahri','Jinx','Darius'])for(const mode of ['classic','mayhem']){
    const swain=build(me,{mode,enemies:['Swain','Garen','Lux','Ashe','Leona']});
    const i=slotOf(swain,ANTIHEAL);
    assert.ok(i<0||(!swain.items[i].priority&&i>=2),`${me}/${mode}: Swain sam to nie rush`);
    for(const enemies of [['Soraka','Garen','Lux','Ashe','Leona'],['Swain','Nami','Lux','Ashe','Leona']]){
      const b=build(me,{mode,enemies}),j=slotOf(b,ANTIHEAL);
      assert.ok(j>=0&&j<=2&&b.items[j].priority,`${me}/${mode}/${enemies[0]}+: antyleczenie przyspieszone`);
    }
  }
});

test('Yasuo i Yone budujący pancerz płynnie przesuwają przebicie: jeden przedmiot = lekko, stackowanie = rush',()=>{
  const enemies=['Yasuo','Yone','Lux','Jinx','Leona'];
  for(const [me,pen] of [['Jinx',[3036,3033]],['Zed',[6694]],['Darius',[6694,3036]]]){
    const owned=me==='Darius'?[3071]:[];
    const none=build(me,{enemies,owned}),light=build(me,{enemies,owned,live:[['Yasuo',[3143]],['Yone',[3075]]]});
    const heavy=build(me,{enemies,owned,live:[['Yasuo',[3143,6333]]]});
    const at=b=>{const i=slotOf(b,pen);return i<0?99:i;};
    assert.ok(at(light)<=at(none),`${me}: lekki sygnał nie cofa przebicia`);
    assert.ok(at(light)<99,`${me}: dwa przedmioty z pancerzem dodają przebicie`);
    assert.ok(!light.items[at(light)].priority,`${me}: lekki sygnał bez rusha`);
    assert.ok(at(heavy)<at(light)||at(heavy)<=2,`${me}: stackowanie przyspiesza przebicie`);
    assert.ok(heavy.items[at(heavy)].priority,`${me}: stackowanie = przyspieszony zakup`);
  }
});

test('posiadane przebicie pancerza nie blokuje kolejnej odpowiedzi na stackujący pancerz',()=>{
  const b=build('Darius',{enemies:['Yasuo','Yone','Lux','Jinx','Leona'],owned:[3071],live:[['Yasuo',[3143,6333]]]});
  assert.ok(b.items.some(i=>i.id===6694&&i.priority),'Serylda po Black Cleaver');
});

test('karta z przedmiotem innego typu obrażeń dostaje niską ocenę, a po wyborze jej przedmiot jest w buildzie',()=>{
  const collector=card('Upgrade_Collector');
  assert.ok(build('Ahri',{mode:'mayhem',augments:[collector]}).items.some(i=>i.id===6676),'wybrany augment = Collector w buildzie');
  assert.ok(build('Jhin',{mode:'mayhem',augments:[card('Upgrade_Stormsurge')]}).items.some(i=>i.id===4646),'Jhin ze Stormsurge');
  const champion=engine.champInfo('Ahri',game,data);
  const offer=[collector,card('IceCold'),card('Twinfire')];
  const cmp=compareAugments(offer,{champion,selection:{augments:[],owned:[],completed:[],effects:{}},build:build('Ahri',{mode:'mayhem'}),game,pool:'KIWI',enemy:{}});
  const c=cmp.cards[0];
  assert.ok(c.warnings.some(w=>/inny typ obrażeń/.test(w)));
  assert.ok(['D','E','F'].includes(c.grade),'ocena '+c.grade);
  assert.ok(!c.recommended);
});

test('jedna karta z krytem DoT nie dokłada IE magowi; Twinfire (kryt jako sedno) i dwie karty krytów tak',()=>{
  assert.ok(!build('Swain',{mode:'mayhem',augments:[card('Vulnerability')]}).items.some(i=>i.id===3031));
  assert.ok(build('Ahri',{mode:'mayhem',augments:[card('Twinfire')]}).items.some(i=>i.id===3031));
});

test('w buildzie jest najwyżej jeden przedmiot z antyleczeniem (np. Chempunk albo Thornmail, nie oba)',()=>{
  const {isAntiheal}=require('../src/itemrules');
  for(const me of ['Trundle','Darius','Ornn','Jinx','Ahri'])for(const mode of ['classic','mayhem','aram']){
    const b=build(me,{mode,enemies:['Soraka','Yuumi','Aatrox','Vladimir','Swain']});
    assert.ok(b.items.filter(i=>isAntiheal(i.id)).length<=1,`${me}/${mode}: ${b.items.map(i=>i.name).join(', ')}`);
  }
  assert.ok(isAntiheal(773075)&&isAntiheal(6609)&&!isAntiheal(3031),'warianty map też się liczą');
});

test('Heartsteel jest pierwszym zakupem, nawet gdy skład wroga przyspiesza obronę',()=>{
  for(const mode of ['mayhem','aram','classic']){
    const b=build('Trundle',{mode,enemies:['Xerath','Kayle','Lux','Karthus','Yuumi']});
    const i=b.items.findIndex(x=>x.id%10000===3084);
    if(i>=0)assert.equal(i,0,`${mode}: ${b.items.map(x=>x.name).join(', ')}`);
  }
});
