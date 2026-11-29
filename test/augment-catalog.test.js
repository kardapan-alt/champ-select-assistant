const test=require('node:test'),assert=require('node:assert/strict');
const catalog=require('../src/augment-catalog');
const {byId:mayhemById}=require('../src/augment-catalog');
const {titleCandidates,fuzzyIds}=require('../src/augment-offers');
const {normalize}=require('../src/augment-vision');

function clientData(){
  const active=catalog.augments.filter(a=>a.pools.length);
  const cards=active.map(a=>({id:a.id,augmentNameId:a.api,nameTRA:a.name,rarity:a.rarity,augmentSmallIconPath:a.icon}));
  const lists=['KIWI','KIWI_JADE'].map(pool=>({modeName:pool,augmentList:active.filter(a=>a.pools.includes(pool)).map(a=>`/x/${a.api}`)}));
  return {cards,lists};
}

test('nowy augment z klienta jest rozpoznawany bez wydania aplikacji, a stare karty zostają',()=>{
  const {cards,lists}=clientData();
  const before=catalog.augments.length,removed=catalog.augments.find(a=>a.pools.includes('KIWI'));
  cards.push({id:99001,augmentNameId:'ARAM_BrandNewCard',nameTRA:'Zupełnie Nowa Karta',rarity:'kGold',augmentSmallIconPath:'/x.png'});
  lists[0].augmentList=lists[0].augmentList.filter(r=>!r.endsWith('/'+removed.api));
  lists[0].augmentList.push('/x/ARAM_BrandNewCard');
  const renamed=cards.find(c=>c.id!==removed.id&&c.id!==99001&&lists[0].augmentList.some(r=>r.endsWith('/'+c.augmentNameId)));renamed.nameTRA='Inna Nazwa W Kliencie';
  const result=catalog.mergeLive(lists,cards,{patch:'16.24'});
  assert.equal(result.added,1);assert.equal(result.renamed,1);
  assert.equal(catalog.augments.length,before+1);
  assert.deepEqual(mayhemById.get(99001).pools,['KIWI']);
  assert.ok(!mayhemById.get(removed.id).pools.includes('KIWI'),'karta spoza puli zostaje w katalogu bez puli');
  assert.equal(catalog.data.patch,'16.24');assert.equal(catalog.data.source,'client');
  // OCR widzi nową kartę i nazwę z klienta.
  const words=text=>text.split(" ").map((t,i)=>({text:t,x:300+i*60,y:400,w:50,h:20}));
  const read=text=>titleCandidates({width:1000,height:1000,layouts:[[{words:words(text)}]]},catalog.augments,'KIWI').map(c=>c.id);
  assert.deepEqual(read('Zupełnie Nowa Karta'),[99001]);
  assert.deepEqual(read('Inna Nazwa W Kliencie'),[renamed.id]);
});

test('niepełne dane z klienta nie zmieniają katalogu',()=>{
  const snapshot=JSON.stringify(catalog.augments);
  assert.throws(()=>catalog.mergeLive([{modeName:'KIWI',augmentList:['/x/A']}],[]));
  assert.throws(()=>catalog.mergeLive(null,null));
  assert.equal(JSON.stringify(catalog.augments),snapshot);
});

test('OCR z jedną pomyloną literą w długim tytule rozpoznaje kartę, krótkich i niejednoznacznych nie zgaduje',()=>{
  const names=new Map();
  for(const a of catalog.augments.filter(a=>a.pools.includes('KIWI')))for(const n of [a.name,a.english]){
    const k=normalize(n),s=names.get(k)||new Set();s.add(a.id);names.set(k,s);
  }
  const stuck=catalog.augments.find(a=>a.english==='Stuck In Here With Me');
  assert.equal([...fuzzyIds(normalize('Tkwlsz Tu ze Mną'),names)][0],stuck.id);
  assert.equal(fuzzyIds(normalize('Bonk'),names),null,'krótka nazwa tylko dokładnie');
  assert.equal(fuzzyIds(normalize('Zupelnie inny tekst z czatu'),names),null);
});
