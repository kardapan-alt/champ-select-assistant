// Jeden wspólny katalog augmentów Mayhem dla całej aplikacji.
// Wbudowany plik to zapas; po połączeniu z klientem LoL katalog uzupełniamy o karty
// i nazwy z bieżącego patcha (w języku klienta), bez czekania na wydanie aplikacji.
const data = require('../data/mayhem-augments.json');

const byId = new Map();
function rebuild() { byId.clear(); for (const a of data.augments) byId.set(a.id, a); }
rebuild();

const get = id => byId.get(Number(id));
// Nazwy, pod którymi karta może pojawić się na ekranie: PL, EN i nazwa z klienta.
const namesOf = a => [a.name, a.english, a.local].filter(n => typeof n === 'string' && n.trim());

const POOLS = ['KIWI', 'KIWI_JADE'];
const text = v => typeof v === 'string' ? v.trim() : '';

// lists: /lol-game-data/assets/v1/augment-lists.json, cards: /lol-game-data/assets/v1/cherry-augments.json
// Zmienia katalog w miejscu (wszystkie moduły widzą tę samą tablicę i mapę). Niczego nie usuwa:
// zapisane mecze i ulubione mogą wskazywać karty spoza bieżących pul.
function mergeLive(lists, cards, { patch = null, at = new Date() } = {}) {
  if (!Array.isArray(lists) || !Array.isArray(cards)) throw Error('Nieprawidłowe dane augmentów z klienta.');
  const byApi = new Map(cards.filter(c => Number.isSafeInteger(c?.id) && text(c.augmentNameId)).map(c => [c.augmentNameId, c]));
  const pools = new Map();
  for (const pool of POOLS) {
    const list = lists.find(l => l?.modeName === pool)?.augmentList;
    // Niepełna lista z klienta (np. w trakcie aktualizacji) nie może wyczyścić pul.
    if (!Array.isArray(list) || list.length < 30) throw Error(`Klient nie podał listy ${pool}.`);
    for (const ref of list) {
      const card = byApi.get(String(ref).split('/').pop());
      if (!card || !text(card.nameTRA)) continue;
      if (!pools.has(card.id)) pools.set(card.id, { card, pools: [] });
      pools.get(card.id).pools.push(pool);
    }
  }
  if (pools.size < 50) throw Error('Za mało augmentów w danych klienta.');
  let added = 0, renamed = 0;
  for (const { card, pools: livePools } of pools.values()) {
    const local = text(card.nameTRA), known = byId.get(card.id);
    if (known) {
      if (local && ![known.name, known.english].includes(local)) { if (known.local !== local) renamed++; known.local = local; }
      known.pools = livePools;
    } else {
      data.augments.push({ id: card.id, api: text(card.augmentNameId), name: local, english: local, local,
        rarity: card.rarity || null, icon: card.augmentSmallIconPath || null, pools: livePools, live: true });
      added++;
    }
  }
  for (const a of data.augments) if (!pools.has(a.id)) a.pools = [];
  data.augments.sort((a, b) => a.id - b.id);
  rebuild();
  data.source = 'client';
  if (patch) data.patch = patch;
  data.fetched = at.toISOString().slice(0, 10);
  return { added, renamed, active: pools.size };
}

module.exports = { data, augments: data.augments, byId, get, namesOf, mergeLive };
