/** Curated, denomination-neutral artwork for catalogue items without supplier art.
 * Use existing images first; keep the source limited to explicitly matched brands.
 * Logos and promotional images identify the respective products, not partnerships.
 */
const CARD_ART: Readonly<Record<string, string>> = Object.freeze({
  ticketmaster: 'https://static.qantasloyalty.com/store-static-assets/desktop/jlboiz2awdiaxzanzbfddeac.jpg',
  'foot-locker': 'https://images.complex.com/complex/image/upload/q_auto%2Cf_auto%2Cc_fill%2Car_1.00%2Cw_2048%2Cg_auto/v1765556568/FL_WORDMARK_BLACK_RGB_UPDATE_1x1_ec81nh.png',
  decathlon: 'https://images.bauerhosting.com/affiliates/sites/2/2024/05/Decathlon-logo.jpg?ar=1%3A1&auto=format&crop=top&fit=crop&q=80&w=480',
  'astropay-rewarble': 'https://eu-images.contentstack.com/v3/assets/blt7dacf616844cf077/blt6c47174961829a0f/67998bd7e12d0a5ff079d6da/AstroPay-fintech-news.png?auto=webp&disable=upscale&format=jpg&quality=80&width=480',
  neosurf: 'https://rechargehamster.ams3.digitaloceanspaces.com/679a455d-f121-447e-ba2a-a43f3f5f2b4f/conversions/neosurf-widen-1000.webp',
  mango: 'https://static-cdn-1.loyrewards.com/image/Product/PRD62891_130820_A.jpg',
  primark: 'https://www.enspire.gift/public/prodotti/images/gift-card-utilizzabile-presso-i-tutti-i-negozi-fisici-primark-in-italia-p03700.png',
  asos: 'https://seagm-media.seagmcdn.com/item_480/2621.png',
  grab: 'https://images.g2a.com/772x435/1x1x1/grabgifts-gift-card-500-php-grab-key-philippines-i10000510069006/09073b0d60bc4ccea1e8e4e2',
  'grab-rides': 'https://images.g2a.com/772x435/1x1x1/grabgifts-gift-card-500-php-grab-key-philippines-i10000510069006/09073b0d60bc4ccea1e8e4e2',
  'grab-food': 'https://images.g2a.com/772x435/1x1x1/grabgifts-gift-card-500-php-grab-key-philippines-i10000510069006/09073b0d60bc4ccea1e8e4e2',
  lego: 'https://lego.bricksmegastore.com/cdn/shop/files/GIFTCARD_dd43a043-85a0-4d11-842f-227766d698c8.png?v=1695800742',
  doordash: 'https://withjoy.com/media/product-items/e0880314-e576-5fbc-9c7d-907958c41b3b',
  'meta-quest': 'https://assetstorev1-prd-cdn.unity3d.com/key-image/63ad951e-3f79-4e5c-a17a-32ebbc67a14a.png',
  rituals: 'https://kaartdirect.nl/cdn-cgi/imagedelivery/Pk8Ky-xDyeK8TLUvfplArQ/rituals-1698666524.png-1751035540.8077/public',
  'the-home-depot': 'https://assetscontent.s3.ca-central-1.amazonaws.com/images/1623867681525-CE00255C.jpg',
});

export function cardArtwork(key: string, image?: string | null): string | null {
  if (image && !image.split(/[?#]/)[0].endsWith('/art/intl-card.svg')) return image;
  return Object.prototype.hasOwnProperty.call(CARD_ART, key) ? CARD_ART[key] : null;
}

// Match the actual game name, not a substring in an unrelated product description.
export function gameArtwork(name?: string | null): string | null {
  const value = (name ?? '').trim().toLowerCase();
  if (/^yoho(?:$|[ :–-])/.test(value)) return 'https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/79/d4/6c/79d46cff-f8e8-13b9-fbf3-d1b24ba6f26d/AppIcon-0-0-1x_U007emarketing-0-5-0-0-85-220.png/1200x630wa.png';
  if (/^zenless zone zero(?:$|[ (–-])/.test(value)) return 'https://fastcdn.hoyoverse.com/static-resource-v2/2023/11/02/bf82c4f8573eb6292f338a3ec41c1615_6171503094506184079.png';
  return null;
}
