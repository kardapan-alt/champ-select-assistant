// Jhin w Mayhem dostaje cztery karty zamiast trzech.
const test=require('node:test'),assert=require('node:assert/strict');
const {detectOffer,readGrid}=require('../src/augment-offers');
const {compareAugments}=require('../src/mayhem-compare');
const {layoutBadges}=require('../src/augment-overlay');
const catalog=require('../data/mayhem-augments.json').augments;
const id=english=>catalog.find(a=>a.english===english&&a.pools.includes('KIWI')).id;
function fixture(titles){
  const width=640,height=360,pixels=Buffer.alloc(width*height),n=titles.length;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)pixels[y*width+x]=15+(x*3+y*5)%45;
  const words=[];
  for(let i=0;i<n;i++){
    const cx=Math.round(320+(i-(n-1)/2)*125),left=cx-54,right=cx+54;
    for(let y=70;y<=268;y++)for(let x=left;x<=right;x++)pixels[y*width+x]=(x-left<2||right-x<2||y-70<2||268-y<2)?190:20;
    if(!titles[i])continue;
    const start=cx-titles[i].length*5.4/2;let x=start;
    for(const word of titles[i].split(' ')){words.push({text:word,x,y:140,w:word.length*5.4,h:13});x+=(word.length+1)*5.4;}
  }
  return {result:{width,height,layouts:[[{words}]]},grid:readGrid({width,height,pixels:pixels.toString('base64')})};
}
const four=['Apex Inventor','Back To Basics','Ice Cold','Twin Fire'];

test('cztery karty: pełna oferta w kolejności z gry',()=>{
  const {result,grid}=fixture(four);
  const d=detectOffer(result,grid,catalog,'KIWI');
  assert.deepEqual(d.cards?.map(c=>c.id),four.map(id));
});
test('cztery karty, jeden nieodczytany tytuł: trzy na swoich miejscach i puste czwarte',()=>{
  for(const missing of [0,1,2,3]){
    const titles=four.map((t,i)=>i===missing?null:t),{result,grid}=fixture(titles);
    const d=detectOffer(result,grid,catalog,'KIWI');
    assert.equal(d.cards,null);
    assert.deepEqual(d.partial?.map(c=>c.id),titles.map(t=>t?id(t):null),'brak '+missing);
  }
});
test('trzy karty nie są mylone z układem czterech i odwrotnie',()=>{
  const three=fixture(four.slice(0,3));
  assert.equal(detectOffer(three.result,three.grid,catalog,'KIWI').cards.length,3);
  // Trzy kolejne tytuły z czterech kart nie tworzą fałszywej oferty trzech kart.
  const {result,grid}=fixture([...four.slice(0,3),null]);
  assert.equal(detectOffer(result,grid,catalog,'KIWI').cards,null);
});
test('ocena i odznaki dla czterech kart',()=>{
  const engine=require('../src/engine'),data=require('../data/champions.json');
  const game=require('../src/gamedata').buildGameData(require('../data/catalog.json'));
  const {result,grid}=fixture(four),cards=detectOffer(result,grid,catalog,'KIWI').cards;
  const cmp=compareAugments(cards.map(c=>c.id),{champion:engine.champInfo('Jhin',game,data),selection:{augments:[],owned:[],completed:[],effects:{}},build:{items:[]},game,pool:'KIWI',enemy:{}});
  assert.equal(cmp.cards.length,4);
  const badges=layoutBadges(cards,cmp,{width:2560,height:1440});
  assert.equal(badges.length,4);
  assert.ok(badges.every((b,i)=>i===0||b.x>badges[i-1].x));
});
