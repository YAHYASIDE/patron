/**
 * صور علامات المورّد المضافة (طلب المالك، 17 ديسمبر 2026): لكل علامة في
 * apps/api/src/bootstrap/supplier-names.ts (SUPPLIER_BRANDS) بطاقة منتج
 * public/art/sup-<slug>.svg وبطاقة علامة مربعة public/art/brand/g-sup-<slug>.svg
 * (المتجر يجمع منتجاتها تحت اللعبة sup-<slug>).
 *
 * الشعار من Simple Icons إن وُجد (بيانات CC0؛ الشعارات تبقى علامات أصحابها وتُستعمل
 * لتعريف المنتج المباع فقط)، وإلا يُكتب اسم العلامة. ليس جزءًا من البناء. لإعادة التوليد:
 *   npm i --no-save simple-icons@15 && node scripts/generate-supplier-art.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as si from 'simple-icons';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, '..', 'public', 'art');
const SOURCE = join(here, '..', '..', 'api', 'src', 'bootstrap', 'supplier-names.ts');

const icons = Object.fromEntries(Object.values(si).filter((i) => i && i.slug).map((i) => [i.slug, i]));

// icon: شعار Simple Icons. word: يُكتب الاسم. bg: لون البطاقة. fg: لون الشعار (أبيض افتراضيًا).
const ART = {
  'steam-wallet': { icon: 'steam', bg: '#1B2838', sub: 'WALLET' },
  roblox: { icon: 'roblox', bg: '#393B3D' },
  'best-buy': { word: 'BEST BUY', bg: '#0046BE', fg: '#FFE000' },
  kopazar: { word: 'KOPAZAR', bg: '#E4572E' },
  itemsatis: { word: 'itemsatış', bg: '#1E88E5' },
  itempazar: { word: 'itempazar', bg: '#6A1B9A' },
  champboxes: { word: 'CHAMPBOXES', bg: '#C62828' },
  ggheaven: { word: 'GGHEAVEN', bg: '#311B92' },
  naizop: { word: 'NAIZOP', bg: '#00897B' },
  moonpanel: { word: 'MOONPANEL', bg: '#283593' },
  'leyendas-urbanas': { word: 'LEYENDAS URBANAS', bg: '#4E342E' },
  hipopotamya: { word: 'HIPOPOTAMYA', bg: '#7B1FA2' },
  mygamex: { word: 'MyGameX', bg: '#0D47A1' },
  kabasakal: { word: 'KABASAKAL', bg: '#B71C1C' },
  itemci: { word: 'ITEMCI', bg: '#F57C00' },
  graor: { word: 'GRAOR', bg: '#37474F' },
  imo: { word: 'imo', bg: '#1976D2' },
  'wizard-time': { icon: 'steam', bg: '#3E2A6B', sub: 'WIZARD TIME!' },
  earnweb: { word: 'EARNWEB', bg: '#2E7D32' },
  own3d: { word: 'OWN3D', bg: '#111111', fg: '#7CFC00' },
  eloboss: { word: 'ELOBOSS', bg: '#5D4037' },
  tango: { word: 'tango', bg: '#E91E63' },
  zephal: { word: 'ZEPHAL', bg: '#263238' },
  epinko: { word: 'epinKO', bg: '#FF6F00' },
  ozchest: { word: 'OZCHEST', bg: '#6D4C41' },
  gamecard: { word: 'GAMECARD', bg: '#1565C0' },
  turkepinstore: { word: 'TÜRKEPIN', bg: '#D32F2F' },
  xkeys: { word: 'XKEYS', bg: '#212121', fg: '#FFC107' },
  'hasty-boost': { word: 'HASTY BOOST', bg: '#AD1457' },
  goskins: { word: 'GOSKINS', bg: '#00695C' },
  esimania: { word: 'eSIMania', bg: '#0277BD' },
  oyunsoft: { word: 'OYUNSOFT', bg: '#4527A0' },
  hesap: { word: 'HESAP', bg: '#00838F' },
  deal: { word: 'DEAL', bg: '#2E2E2E', fg: '#FFD54F' },
  'rakuten-kobo': { icon: 'rakutenkobo', bg: '#BF0000' },
  'fifa-rivals': { word: 'FIFA RIVALS', bg: '#0B3D2E' },
  'delta-force': { word: 'DELTA FORCE', bg: '#1C2A1C', fg: '#E0C35A' },
  'nintendo-intl': { word: 'NINTENDO', bg: '#E60012', sub: 'eSHOP' },
  'yalla-ludo-gold': { word: 'YALLA LUDO', bg: '#169B4C', fg: '#FFD54F', sub: 'GOLD' },
  ozon: { word: 'OZON', bg: '#005BFF' },
  yoho: { word: 'YoHo', bg: '#FF4081' },
  rixty: { word: 'RIXTY', bg: '#00A651' },
  'xbox-intl': { word: 'XBOX', bg: '#107C10' },
  likee: { word: 'likee', bg: '#FF3D6E' },
  liveme: { word: 'LiveMe', bg: '#00BFA5' },
  lastminute: { word: 'lastminute', bg: '#E5007E' },
  uber: { icon: 'uber', bg: '#000000' },
  'ludo-star': { word: 'LUDO STAR', bg: '#1565C0', fg: '#FFD54F' },
  'hotels-com': { icon: 'hotelsdotcom', bg: '#D32F2F' },
  amex: { icon: 'americanexpress', bg: '#2E77BC' },
  xsolla: { word: 'XSOLLA', bg: '#1C1C1C', fg: '#FFB300', sub: 'GOLD' },
  'pubg-mobile': { icon: 'pubg', bg: '#15130f', fg: '#F4B942' },
  'google-play': { icon: 'googleplay', bg: '#1A73E8' },
  'netflix': { icon: 'netflix', bg: '#141414', fg: '#E50914' },
  'amazon': { word: 'amazon', bg: '#232F3E', fg: '#FF9900' },
  'playstation': { icon: 'playstation', bg: '#003791' },
  'apple': { icon: 'apple', bg: '#1C1C1E' },
  'spotify': { icon: 'spotify', bg: '#121212', fg: '#1DB954' },
  'razer-gold': { icon: 'razer', bg: '#111111', fg: '#44D62C', sub: 'GOLD' },
  'twitch': { icon: 'twitch', bg: '#9146FF' },
  'shahid': { word: 'شاهد', bg: '#0F0F0F', fg: '#00C2A8' },
  'call-of-duty': { word: 'CALL OF DUTY', bg: '#111111' },
  'snapchat': { icon: 'snapchat', bg: '#FFFC00', fg: '#000000' },
  'discord': { icon: 'discord', bg: '#5865F2', sub: 'NITRO' },
  'chatgpt': { icon: 'openai', bg: '#10A37F' },
  'claude': { icon: 'claude', bg: '#D97757' },
  'airbnb': { icon: 'airbnb', bg: '#FF5A5F' },
  'ikea': { icon: 'ikea', bg: '#0058A3', fg: '#FFDA1A' },
  'starbucks': { icon: 'starbucks', bg: '#00704A' },
  'ebay': { icon: 'ebay', bg: '#FFFFFF', fg: '#0064D2' },
  'walmart': { icon: 'walmart', bg: '#0071CE', fg: '#FFC220' },
  'target': { icon: 'target', bg: '#CC0000' },
  'sephora': { word: 'SEPHORA', bg: '#000000' },
  'nike': { icon: 'nike', bg: '#111111' },
  'adidas': { icon: 'adidas', bg: '#000000' },
  'hm': { icon: 'handm', bg: '#E50010' },
  'zalando': { icon: 'zalando', bg: '#FF6900' },
  'zara': { icon: 'zara', bg: '#000000' },
  'deliveroo': { icon: 'deliveroo', bg: '#00CCBC' },
  'careem': { word: 'careem', bg: '#33A853' },
  'noon': { word: 'noon', bg: '#FEEE00', fg: '#000000' },
  'talabat': { word: 'talabat', bg: '#FF5A00' },
  'free-fire': { word: 'FREE FIRE', bg: '#1B1B1B', fg: '#FFB300' },
  'garena': { word: 'GARENA', bg: '#D32F2F' },
  'mobile-legends': { word: 'MOBILE LEGENDS', bg: '#0D2A5C', fg: '#F4C542' },
  'valorant': { icon: 'valorant', bg: '#FA4454' },
  'league-of-legends': { icon: 'leagueoflegends', bg: '#0A1428', fg: '#C89B3C' },
  'riot': { icon: 'riotgames', bg: '#D13639' },
  'fortnite': { icon: 'epicgames', bg: '#1F1F1F', sub: 'FORTNITE' },
  'epic-games': { icon: 'epicgames', bg: '#2A2A2A' },
  'minecraft': { word: 'MINECRAFT', bg: '#3C8527' },
  'ea': { icon: 'ea', bg: '#000000' },
  'ea-fc': { icon: 'ea', bg: '#0C1B33', sub: 'FC POINTS' },
  'ubisoft': { icon: 'ubisoft', bg: '#1F1F1F' },
  'battle-net': { icon: 'battledotnet', bg: '#148EFF' },
  'tinder': { icon: 'tinder', bg: '#FE3C72' },
  'youtube': { icon: 'youtube', bg: '#FF0000' },
  'hulu': { word: 'hulu', bg: '#1CE783', fg: '#000000' },
  'hbo': { icon: 'hbo', bg: '#000000' },
  'paramount': { icon: 'paramountplus', bg: '#0064FF' },
  'crunchyroll': { icon: 'crunchyroll', bg: '#F47521' },
  'deezer': { word: 'deezer', bg: '#A238FF' },
  'anghami': { word: 'anghami', bg: '#8B00FF' },
  'disney': { word: 'Disney+', bg: '#0E2A6D' },
  'starzplay': { icon: 'starz', bg: '#000000' },
  'genshin': { word: 'GENSHIN', bg: '#2B3A67', fg: '#F2D49B' },
  'fiverr': { icon: 'fiverr', bg: '#1DBF73' },
  'booking': { icon: 'bookingdotcom', bg: '#003580' },
  'aliexpress': { icon: 'aliexpress', bg: '#E62E04' },
  'temu': { word: 'TEMU', bg: '#FB7701' },
  'patreon': { icon: 'patreon', bg: '#000000' },
  'midjourney': { word: 'Midjourney', bg: '#0B0B0B' },
  'facebook': { icon: 'facebook', bg: '#0866FF' },
  'tiktok': { icon: 'tiktok', bg: '#000000' },
  'candy-crush': { word: 'CANDY CRUSH', bg: '#E8318C' },
  'apex': { word: 'APEX', bg: '#B93038' },
};

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function darken(hex, t) {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v) => Math.round(v * (1 - t)).toString(16).padStart(2, '0');
  return `#${ch((n >> 16) & 255)}${ch((n >> 8) & 255)}${ch(n & 255)}`;
}

const font = "Arial, 'Helvetica Neue', Helvetica, sans-serif";

/** بطاقة بالحجم المطلوب: الشعار أو الاسم في الوسط، وسطر صغير تحته إن وُجد. */
function card(a, w, h, label) {
  const fg = a.fg ?? '#FFFFFF';
  const cx = w / 2;
  const cy = a.sub ? h * 0.44 : h / 2;
  let mark;
  if (a.icon) {
    const icon = icons[a.icon];
    if (!icon) throw new Error(`missing simple-icon ${a.icon}`);
    const size = Math.round(h * 0.35);
    mark = `<g transform="translate(${cx - size / 2} ${cy - size / 2}) scale(${size / 24})"><path fill="${fg}" d="${icon.path}"/></g>`;
  } else {
    const fs = Math.min(Math.round(h * 0.17), Math.floor((w * 0.84) / (a.word.length * 0.68)));
    mark = `<text x="${cx}" y="${cy + fs * 0.35}" text-anchor="middle" font-family="${font}" font-weight="800" font-size="${fs}" letter-spacing="1" fill="${fg}">${esc(a.word)}</text>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(label)}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${a.bg}"/>
      <stop offset="1" stop-color="${darken(a.bg, 0.35)}"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#g)"/>
  <circle cx="${w - 80}" cy="40" r="${Math.round(h * 0.4)}" fill="${fg}" opacity="0.06"/>
  <circle cx="60" cy="${h - 10}" r="${Math.round(h * 0.28)}" fill="${fg}" opacity="0.05"/>
  ${mark}
  ${a.sub ? `<text x="${cx}" y="${Math.round(h * 0.78)}" text-anchor="middle" font-family="${font}" font-weight="700" font-size="${Math.round(h * 0.055)}" letter-spacing="5" fill="${fg}" opacity="0.8">${esc(a.sub)}</text>` : ''}
</svg>
`;
}

const source = readFileSync(SOURCE, 'utf8');
const brands = [...new Map([...source.matchAll(/slug: '([a-z0-9-]+)', ar: '[^']*', en: '([^']*)'/g)].map((m) => [m[1], { slug: m[1], en: m[2] }])).values()];
if (!brands.length) throw new Error('no SUPPLIER_BRANDS found');
mkdirSync(join(OUT, 'brand'), { recursive: true });
const missing = brands.filter((b) => !ART[b.slug]).map((b) => b.slug);
if (missing.length) {
  console.error('No art mapping for:', missing.join(', '));
  process.exit(1);
}
for (const b of brands) {
  writeFileSync(join(OUT, `sup-${b.slug}.svg`), card(ART[b.slug], 640, 480, b.en));
  writeFileSync(join(OUT, 'brand', `g-sup-${b.slug}.svg`), card(ART[b.slug], 480, 480, b.en));
}
console.log(`wrote ${brands.length} supplier cards and ${brands.length} brand cards to public/art`);
