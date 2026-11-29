const { usesMana } = require('./champion-identity');

// Damage type alone does not distinguish Leona from an AP damage dealer.
// Existing purchases/core establish an attack build; a generic AS/range bonus does not.
const ATTACK_CORE = new Set([3115,3124,3153,3091,6672,3085,3046,3031,6675,3078]);
function buildProfile(champion, { conversion, attackAP = false, owned = [] } = {}) {
  const kind = champion.buildClass || champion.class;
  const tank = !conversion && kind === 'tank';
  const support = !conversion && (kind === 'support' || (champion.traits || []).includes('enchanter') && kind !== 'mage');
  const ap = conversion ? conversion === 'ap' : attackAP || champion.dmg === 'ap' || champion.class === 'mage';
  const durable = !conversion && ['tank','fighter'].includes(kind);
  const adc = !conversion && champion.class === 'adc';
  const attacks = attackAP || adc || (!tank && !support && [...(champion.items || []),...owned].some(id=>ATTACK_CORE.has(id)));
  return { tank,support,ap,durable,adc,attacks,usesMana:usesMana(champion.alias) };
}

// Przedmiot o przeciwnym typie obrażeń niż profil postaci: AD-only dla maga, AP-only dla strzelca/wojownika.
// Tanki i supporty korzystają głównie z wytrzymałości, więc ich nie oceniamy. Postać AP grająca
// na atakach (Kayle, on-hit Katarina) może używać hybrydowych przedmiotów z prędkością ataku.
const DEFENSIVE = ['Armor','SpellBlock','MagicResist','Health'];
function offDamageItem(id, game, profile) {
  if (!profile || profile.tank || profile.support) return false;
  const c = game?.items?.get(Number(id))?.categories || [];
  if (!c.length) return false;
  if (profile.ap) {
    if (!c.includes('Damage') || c.includes('SpellDamage')) return false;
    return !(profile.attacks && c.some(t => ['AttackSpeed','OnHit'].includes(t)));
  }
  return c.includes('SpellDamage') && !c.includes('Damage') && !c.some(t => [...DEFENSIVE,'AttackSpeed','OnHit'].includes(t));
}

module.exports = { buildProfile, offDamageItem };
