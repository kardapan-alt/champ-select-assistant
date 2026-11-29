// Obserwujemy zakupy, nie zgadujemy aktualnych statystyk ani złota przeciwników.
// Kategorie pochodzą z katalogu bieżącego patcha. Drobny komponent sam nie
// wypiera rdzenia buildu; kilka gotowych zakupów może przyspieszyć odpowiedź.
const RULES = [
  // Kolejne pozycje to następna odpowiedź, gdy pierwszą już masz (np. Black Cleaver → Serylda's Grudge).
  { key:'armor', category:'Armor', short:'kupiony pancerz', spread:3,
    items:{adc:[3036,3033],fighter:[3071,6694,3036],assassin:[6694,3071]}, answer:'Przyspiesz przebicie pancerza.' },
  { key:'mr', category:'SpellBlock', short:'kupiona odporność na magię', spread:3,
    items:{mage:[3135,3137]}, answer:'Przyspiesz procentowe przebicie odporności na magię.' },
  { key:'health', category:'Health', short:'kupione zdrowie', spread:3,
    items:{mage:[6653],adc:[3153],fighter:[3153,3071]}, answer:'Rozważ obrażenia zależne od zdrowia celu.' },
  { key:'crit', category:'CriticalStrike', short:'kupione kryty', spread:2,
    items:{tank:[3143],fighter:[3143]}, answer:'Randuin’s Omen ogranicza obrażenia od trafień krytycznych.' },
  { key:'onhit', category:'AttackSpeed', short:'kupiona szybkość ataku', spread:2,
    items:{tank:[3110],fighter:[3110]}, answer:'Frozen Heart ogranicza szybkość ataków pobliskich wrogów.' },
  { key:'heal', category:'LifeSteal', short:'kupiona kradzież życia', spread:2,
    items:{tank:[3075],fighter:[6609],assassin:[6609],adc:[3033],mage:[3165],support:[3165]}, answer:'Przyspiesz antyleczenie; powinien je nakładać gracz, który może trafić leczony cel.' },
];

// Two independent purchases distinguish e.g. AP Alistar from a tank or an enchanter with support AP.
function offensiveBuild(items, game) {
  let magic = 0, physical = 0, magicItem = false, physicalItem = false;
  for (const it of items || []) {
    const tags = game.items.get(it.id)?.categories || [];
    if (it.kind === 'boots' && tags.includes('MagicPenetration')) { magic++; continue; }
    if (it.kind !== 'finished' || tags.includes('ManaRegen')) continue;
    if (tags.includes('SpellDamage') && !tags.includes('Damage')) { magic++; magicItem = true; }
    if (tags.includes('Damage') && !tags.includes('SpellDamage')) { physical++; physicalItem = true; }
  }
  if (magicItem && magic >= 2 && !physical) return 'ap';
  if (physicalItem && physical >= 2 && !magic) return 'ad';
  return null;
}

// Dwa gotowe przedmioty u wrogów to już sygnał (level 1, łagodne przesunięcie w buildzie);
// rush (level 2) dopiero przy wyraźnym stackowaniu: dwa u jednej postaci albo trzy w drużynie.
function liveSituations(enemies, poolKey, game, exists, owned = []) {
  if (!Array.isArray(enemies)) return [];
  const have = new Set((owned || []).map(Number));
  return RULES.flatMap(rule => {
    const evidence = enemies.map(enemy=>{
      const items = enemy.items.filter(i => ['finished','boots'].includes(i.kind)
        && (game.items.get(i.id)?.categories || []).includes(rule.category));
      return { ...enemy, items };
    }).filter(e=>e.items.length);
    const total = evidence.reduce((n,e)=>n+e.items.length,0);
    const finished = evidence.reduce((n,e)=>n+e.items.filter(i=>i.kind==='finished').length,0);
    const strong = evidence.some(e=>e.items.length>=2) || total>=rule.spread;
    if (!strong && finished<2) return [];
    const answers = (rule.items[poolKey] || []).filter(exists);
    // Odpowiedź już w ekwipunku: proponujemy kolejną, a jeśli jej brak — nic nie wymuszamy.
    const myItem = answers.find(id=>!have.has(id));
    if (!myItem) return [];
    const champions = evidence.map(e=>({ alias:e.alias, championId:e.championId,
      name:game.championsById.get(e.championId)?.name || e.alias }));
    return [{ key:rule.key === 'crit' || rule.key === 'onhit' || rule.key === 'heal' ? rule.key : `live-${rule.key}`,
      short:rule.short, level:strong ? 2 : 1, weight:(strong ? 4 : 1)+total, total, live:true, myItem, general:myItem, owner:'', vision:false,
      champions, text:`${champions.map(c=>c.name).join(', ')}: ${rule.short}`,
      answer:rule.answer, evidence:evidence.map(e=>({ championId:e.championId,
        name:game.championsById.get(e.championId)?.name || e.alias, items:e.items.map(i=>({id:i.id,name:i.name})) })) }];
  });
}

function mergeSituations(base, live) {
  const keys = new Set(live.map(s=>s.key));
  return [...live.sort((a,b)=>b.weight-a.weight), ...base.filter(s=>!keys.has(s.key))];
}

module.exports = { liveSituations, mergeSituations, offensiveBuild };
