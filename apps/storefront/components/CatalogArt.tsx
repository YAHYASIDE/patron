'use client';

import { useState } from 'react';
import { BASE } from '@/lib/api';
import { cardArtwork, gameArtwork } from '@/lib/brand-artwork';
import { catalogSource, coverFor, localArtwork, type ArtItem } from '@/lib/catalog-art';

type Props = ArtItem & {
  src?: string | null;
  className?: string;
  fit?: 'cover' | 'contain';
  alt?: string;
};

// صور احتياطية بمعرّفات محددة بعد صور المالك والمورّد والصور المضمّنة.
const extraImages = new Map<string, string>([
  ['g-bf-solo-leveling-arise-login', 'https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/47/54/82/4754826b-8b2a-a252-f0e9-241323445f8f/AppIcon-0-0-1x_U007emarketing-0-7-0-85-220.png/1200x630wa.png'],
  ['g-bf-pixel-gun-3d', 'https://is2-ssl.mzstatic.com/image/thumb/Purple128/v4/2d/95/c4/2d95c42e-f92c-f850-23f8-34027ba8b5aa/AppIcon-1x_U007emarketing-0-0-GLES2_U002c0-512MB-sRGB-0-0-0-85-220-0-0-0-7.png/1200x630bb.jpg'],
  ['g-bf-blood-strike', 'https://assets.games.gg/blood_strike_cover_cover_ada471fb55.webp'],
  ['g-bf-blood-strike-mena', 'https://assets.games.gg/blood_strike_cover_cover_ada471fb55.webp'],
  ['g-bf-bigo-live', 'https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/2f/52/db/2f52dbba-d55d-1687-776b-d2bea576f1db/AppIcon-0-0-1x_U007epad-0-1-0-0-85-220.png/1024x1024bb.png'],
  ['g-bf-arknight-endfield-login', 'https://images.microcms-assets.io/assets/4c5df033d8b1428b97e3eda293903724/e7dd02ddf53a444c98b05d308e7ada8d/arknights-icon.webp?fit=max&fm=webp&q=50&w=640'],
  ['g-bf-zepeto', 'https://prcdn.freetls.fastly.net/release_image/103047/71/103047-71-ea050fde8517c91c79390b1fed8cbadc-1025x1025.png?auto=webp&bg-color=fff&fit=bounds&format=jpeg&height=1350&quality=85%2C65&width=1950'],
  ['g-bf-arena-breakout', 'https://cdn.donatov.net/cover/good-98-1767946182.webp'],
  ['g-bf-badlanders', 'https://cdn.ourplay.net/xspace/news/1603506016406187.png'],
  ['g-bf-8-ball-pool', 'https://is1-ssl.mzstatic.com/image/thumb/PurpleSource221/v4/8d/55/b1/8d55b127-786b-af5b-dff1-bff08fb977f8/Placeholder.mill/1024x1024wd.png'],
  ['g-bf-neverness-to-everness-login', 'https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/4a/e4/db/4ae4dba1-7a74-b0dc-329e-c6d0c6af93a5/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/0x0ss-85.png'],
  ['g-bf-tower-of-fantasy-login', 'https://is1-ssl.mzstatic.com/image/thumb/Purple126/v4/02/0a/f3/020af346-8f4d-930f-2054-ec99e7e897f2/AppIcon-0-0-1x_U007emarketing-0-0-0-7-0-0-sRGB-0-0-0-GLES2_U002c0-512MB-85-220-0-0.png/512x512bb.jpg'],
  ['g-bf-qq-coin-qb-direct', 'https://www.lotkeys.com/uploads/urunler/qqcoinslogolotkeys-GXI6.png.webp'],
  ['g-bf-sausage-man', 'https://website.xdcdn.net/poster/212769/sausageman-website/SS14/yinniyu/EL8i7oFO.png'],
  ['g-bf-point-blank-id', 'https://seeklogo.com/images/P/point-blank-logo-E00127533A-seeklogo.com.png'],
  ['g-bf-mu-ascension', 'https://cdn-www.bluestacks.com/bs-images/com.tszj_.nowgg_.png'],
  ['g-bf-mongil-star-dive', 'https://cdn1.epicgames.com/spt-assets/ba63e2527a8c4b768845919c0d6c788e/mongil-star-dive-1me03.jpg'],
  ['g-bf-eafc-mobile-id', 'https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/1e/f6/c1/1ef6c173-2e6f-a89a-f17f-79c750497fcf/AppIcon-1x_U007emarketing-0-8-0-85-220-0.png/1024x1024wd.png'],
  ['g-bf-eafc-mobile-kh', 'https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/1e/f6/c1/1ef6c173-2e6f-a89a-f17f-79c750497fcf/AppIcon-1x_U007emarketing-0-8-0-85-220-0.png/1024x1024wd.png'],
  ['g-bf-eafc-mobile-my', 'https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/1e/f6/c1/1ef6c173-2e6f-a89a-f17f-79c750497fcf/AppIcon-1x_U007emarketing-0-8-0-85-220-0.png/1024x1024wd.png'],
  ['g-bf-eafc-mobile-sg', 'https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/1e/f6/c1/1ef6c173-2e6f-a89a-f17f-79c750497fcf/AppIcon-1x_U007emarketing-0-8-0-85-220-0.png/1024x1024wd.png'],
  ['gd-46133', 'https://cdn.rewarble.com/uploads/Blog-image-rewarblegiftcard.png'],
  ['gd-87311', 'https://cdn.rewarble.com/uploads/Blog-image-rewarblegiftcard.png'],
  ['gd-71766', 'https://cdn.rewarble.com/uploads/Blog-image-rewarblegiftcard.png'],
  ['super-rewarble', 'https://cdn.rewarble.com/uploads/Blog-image-rewarblegiftcard.png'],
  ['steam-rewarble', 'https://cdn.rewarble.com/uploads/Blog-image-rewarblegiftcard.png'],
  ['buy-me-a-coffee-rewarble', 'https://cdn.rewarble.com/uploads/Blog-image-rewarblegiftcard.png'],
  ['g-bf-hyper-front', 'https://prod.assets.earlygamecdn.com/images/Hyper-front-banner-5.jpg?mtime=1670153538'],
  ['g-bf-clash-of-plants', 'https://seagm-media.seagmcdn.com/material/3173.jpg'],
  ['g-bf-sword-of-fire-and-ice', 'https://kurohikotopup.com/assets/images/games/1759393216_8663641c98620ba3aa5e.webp'],
  ['g-bf-love-and-deepspace-login', 'https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/d8/27/92/d82792d3-e894-b061-1473-b9e805b35a25/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/512x512bb.jpg'],
  ['g-bf-super-sus', 'https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/c6/0a/6a/c60a6a39-76d6-6359-3b77-f34bb75f9852/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/512x512bb.jpg'],
  ['chewy', 'https://image.chewy.com/catalog/general/images/chewy-egift-card-chewy-pet-lovers-50/img-397971._AC_SL1200_QL100_V1_.jpg'],
  ['kohls', 'https://media.kohlsimg.com/is/image/kohls/7272790'],
  ['athleta', 'https://athleta.gap.com/webcontent/0056/318/859/cn56318859.jpg'],
  ['puma', 'https://giftcard.puma.com/on/demandware.static/Sites-giftcards-Site/-/default/dwc07a7815/images/gift-card-image.png'],
  ['aldo', 'https://www.aldoshoes.co.za/wp-content/uploads/aldo-GIFT-CARD-600x600.png'],
  ['nespresso', 'https://www.nespresso.com/shared_res/mos/free_html/de/LP-gifting-page-2018/versand/inc/images/geschenkkarte.jpg'],
  ['hema', 'https://cadeaukaart.hema.nl/media/c0djfp3e/pdp-logo.jpg?bgcolor=&mode=crop&quality=90&upscale=false'],
  ['marshalls', 'https://static.marshalls.com/us/content/mar_launch_images/GiftCard_Site_MM_Evergreen_794103.png'],
  ['dollarama', 'https://www.dollarama.com/media/1aknokob/img-eng-2x.png'],
  ['boscovs', 'https://img.boscovs.com/30471-51049/cms/51049/files/4abbaa9e-b8cf-4a16-9f48-68c1c374e837?_mzcb=_1770746489112&width=600'],
  ['gnc', 'https://www.gnc.com/on/demandware.static/-/Sites-GNC2-Library/default/dw455d6dae/content-pages/gift-card-desktop.png'],
  ['homegoods', 'https://cms.homegoods.com/images/default-source/home/648-hp-gc.png'],
  ['lush', 'https://lush.ch/cdn/shop/files/GutscheinHero_6a16342a-b1d9-4f85-ab38-271f749e87be_2048x.jpg?v=1687244563'],
  ['bigc', 'https://corporate.bigc.co.th/assets/images/bigc-giftcard/card-1.png'],
  ['halfords', 'https://www.halfordsforbusiness.com/gift-cards-e-gift-cards.jpg'],
  ['kmart', 'https://www.kmart.com.au/assets/home-ui/nx14-8647/_next/static/media/Kmart_Gift_Card_20210709.54c60aa2.jpeg'],
  ['sandro', 'https://nld.sandro-paris.com/on/demandware.static/-/Library-Sites-Sandro-Shared/default/dw696f04d3/Megamenu/CARTE_CADEAU.jpg'],
  ['ardene', 'https://www.ardene.com/on/demandware.static/-/Sites-gift-card-catalog/default/dw0f1707e9/1600X2400_web_giftcard_14.jpg'],
  ['coolblue', 'https://image.coolblue.nl/max/1600xauto/content/b8b7178ba2e3d382191a93ac2111a5f9'],
  ['havaianas', 'https://havaianas.com.au/cdn/shop/products/MicrosoftTeams-image_80_faf4ded6-25cf-4065-a41e-dcc65e6da8a9.png?v=1666877514'],
  ['intersport', 'https://media.intersport.fr/is/image/intersportfr/page-carte-cadeau-carte-cadeau-intersport-content-2022-3?fmt=png-alpha&wid=752'],
  ['monoprix', 'https://cartescadeaux.monoprix.fr/11-medium_default/carte-virtuelle.jpg'],
  ['obi', 'https://imgix.obi.de/api/disc/cms/public/dam/CH-Assets/info/Geschenkkarte/motiv-geschenkkarte.jpg?auto=format%2Ccompress&crop=focalpoint&fit=crop&fp-x=0.5&fp-y=0.5&fp-z=1&w=1920'],
  ['publix', 'https://images.publixcdn.com/cms/images/publix/gift-cards/landing/giftcard-corp-mobile-1000x550.jpg'],
  ['tchibo', 'https://www.tchibo.de/img/gww3ztjl/2000/image.jpeg'],
  ['lindt', 'https://www.lindt.ca/media/catalog/product/d/i/digi-gift-card-web-v2.png?canvas=700%3A700&fit=bounds&height=700&quality=80&width=700'],
  ['promod', 'https://asset.promod.com/v3/assets/blt2bc61eb6d63f8631/blt3c36f1e08460fd80/677e8decd05c39579a4778a8/HPmobile_cartecadeau.jpg?auto=webp&quality=80'],
  ['vans', 'https://assets.vans.eu/images/t_img/c_fill%2Cg_center%2Cf_auto%2Ch_2500%2Cw_2000/v1748871012/VN0GFTCDD02-HERO/Gift-Card.png'],
  ['anacapri', 'https://secure-static.anacapri.com.br/content/ana/inspira/dicas/cartao-presente-anacapri-como-funciona/img/9b2d9489-72e1-41ac-b9a1-15dbc34bef4a.png'],
  ['arezzo', 'https://www.arezzo-store.com/cdn/shop/files/giftcard_arezzo_white.png?v=1765889052'],
  ['ecobnb', 'https://sb.ecobnb.net/app/uploads/sites/2/2020/03/gift-card-digitale-870x490.jpg'],
  ['globetrotter', 'https://media.globetrotter.de/zoom/5637554826_b_globetrotter_geschenkgutschein_24.png'],
  ['hunkemoller', 'https://www.hunkemoller.co.uk/on/demandware.static/-/Library-Sites-hkm-content-global/default/dw2a309668/images/Ecom/For_Every_Woman_Q1_2025/1834095542-Digital_Giftcard%20Rebranding-02-M.jpg'],
  ['pandora', 'https://us.pandora.net/dw/image/v2/AAVX_PRD/on/demandware.static/-/Sites-pandora-master-catalog/default/dwb6fb1fb1/productimages/Q425_HolidayGiftCard_5000x5000_PNG.jpg?bgcolor=F7F7F7&q=50&sfrm=png'],
  ['prenatal', 'https://cdn.prenatal.com/2025/03/f3cdceac-gift_old.png'],
  ['timberland', 'https://assets.timberland.eu/image/upload/c_limit%2Cw_1080/q_auto%3Abest%2Cf_auto%3Aimage%2Cd_na.png/v1738919398/250206-TBL-giftcard-lp-mob'],
  ['nandos', 'https://www.nandos.co.uk/assets/i/p/m/-/725x460/49255a5a2a/cards.webp'],
  ['g-bf-astral-guardians-cyber-fantasy', 'https://strapi.blazing.games/uploads/Astral_Guardians_Cyber_Fantasy_bf47b7d16f.webp'],
  ['g-bf-black-clover-m', 'https://cdn-www.bluestacks.com/bs-images/0ec89a253ad8522482e958b1aafe1901.png'],
  ['g-bf-blade-x-odyssey-of-heroes', 'https://o.qoo-img.com/ggpht/zJ2Zd5Jz_wmRsCw7WJfI8pxZOjkfTK5JBUYIfiTkRfv-Ed_p8qZeNwSqlOs7ldWh9A'],
  ['g-bf-codm-activision-in', 'https://vectorseek.com/wp-content/uploads/2023/07/Call-of-Duty-Mobile-Logo-Vector.jpg'],
  ['g-bf-chamet', 'https://h5.uchamet.com/appH5/pact/image/chamet.png?t=123456'],
  ['g-bf-civilization-eras-and-allies', 'https://images.stopgame.ru/games/logos/30240/civilization_eras_allies-square.jpg'],
  ['g-bf-crystalfall', 'https://cdn.akamai.steamstatic.com/steam/apps/2574970/header.jpg'],
  ['g-bf-dazz-live', 'https://seagm-media.seagmcdn.com/material/3181.jpg'],
  ['g-bf-dream-and-lethe-record', 'https://global-mainsite.mto.zing.vn/upload/dream/source/Gallery/Artwork%20fullsize/Artwork-1.jpg'],
  ['g-bf-extraordinary-ones', 'https://pic.bittopup.com/apiUpload/51cdef6e7ed852e8f02bc1d4da926178.png'],
  ['g-bf-fashion-dream', 'https://img.utdstc.com/icon/8f5/fab/8f5fab6acd8cced9e400679b7fb0073167226237120000eaffaed8b767bfa04b%3A600'],
  ['g-bf-idol-party', 'https://img2.tapimg.net/post/images/Fi-a2Fkl6VSP9V-IB2Kh_CQIHl0k.png'],
  ['g-bf-isekai-feast-tales-of-recipes', 'https://img.utdstc.com/icon/75a/e36/75ae36cf28ddc7339cd0a447feec4237c5562947bf63a5c25834786a3d0c4fd8%3A600'],
  ['g-bf-journey-renewed-fate-fantasy', 'https://m.media-amazon.com/images/M/MV5BMGM3ZGZmMmItYmFhZi00YTljLThhNTktMmIwYjY1NDJiZWQwXkEyXkFqcGc%40._V1_.jpg'],
  ['g-bf-kuroko-street-rivals', 'https://media.gold.razer.com/goldweb/content/catalogs/gold/kuroko-basketball-sr/attachment/4WSLJZM3XYWTKMJSPA2TCMRNIVHA%3D%3D%3D%3D.png'],
  ['g-bf-livu', 'https://is1-ssl.mzstatic.com/image/thumb/Purple112/v4/7a/ae/3c/7aae3cac-6955-2066-f96a-e2eed3ac9e22/AppIcon-0-0-1x_U007emarketing-0-5-0-0-0-85-220.png/1024x1024bb.png'],
  ['g-bf-marvel-rivals', 'https://cdn.akamai.steamstatic.com/steam/apps/2767030/header.jpg'],
  ['g-bf-mecha-break', 'https://cdn.akamai.steamstatic.com/steam/apps/2452280/header.jpg'],
  ['g-bf-moonlight-blade-m', 'https://seagm-media.seagmcdn.com/material/2413.jpg'],
  ['g-bf-omega-legends', 'https://cdn.moogold.com/2021/10/Omega-Legends-Logo.jpg'],
  ['g-bf-ragnarok-crush', 'https://fastly.mwm-storage.mwmcdn.com/raw_files/94b044fd-2a90-4f1c-85eb-4c7ac88e8229'],
  ['g-bf-ragnarok-tactics', 'https://www.dageeks.com/wp-content/uploads/2020/01/Ragnarok-Tactics-Header-Image.png'],
  ['g-bf-ragnarok-the-lost-memories', 'https://r.res.easebar.com/pic/20231220/a6e53279-3d09-4c54-9a97-f1cd9e33642f.jpg'],
  ['g-bf-r6-mobile-global', 'https://i.3djuegos.com/juegos/18446/tom_clancy__039_s_rainbow_six_mobile/fotos/ficha/tom_clancy__039_s_rainbow_six_mobile-5643190.jpg'],
  ['g-bf-rememento-white-shadows', 'https://d2rttjmsx2tlvp.cloudfront.net/editor/bADxblBYlZCsUkF3UvdkkcKNZ8eblfcRm3olSmOk.png'],
  ['g-bf-revelation-infinite-journey', 'https://cdn-www.bluestacks.com/bs-images/Review-Kelas-Game-Revelation-Infinite-Journey-ID-Banner.jpg'],
  ['g-bf-snowbreak-containment-zone', 'https://cdn.akamai.steamstatic.com/steam/apps/2668080/header.jpg'],
  ['g-bf-starfall-fantasy-neverland', 'https://cdn-bgp.bluestacks.com/BGP/prt/gametiles_com.eyougame.starfall.jpg'],
  ['g-bf-the-lord-of-the-rings-rise-to-war', 'https://r.res.easebar.com/pic/20220429/1f875443-14a5-4dc7-bb7b-70cabbd205ef.jpg'],
  ['g-bf-warborne-above-ashes', 'https://cdn.akamai.steamstatic.com/steam/apps/3142050/header.jpg'],
  ['g-bf-yalla', 'https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/9f/a1/22/9fa12287-a622-07bb-00f6-6feb90e90d01/AppIcon-Yalla-0-1x_U007ephone-0-1-0-0-sRGB-85-220-0.png/1200x630wa.png'],
  ['ea-sports-fc-27', 'https://cdn.akamai.steamstatic.com/steam/apps/4080220/header.jpg'],
  ['mortal-kombat-11', 'https://cdn.akamai.steamstatic.com/steam/apps/976310/header.jpg'],
  ['resident-evil-requiem', 'https://cdn.akamai.steamstatic.com/steam/apps/3764200/header.jpg'],
  ['forza-horizon-6', 'https://cdn.akamai.steamstatic.com/steam/apps/2483190/header.jpg'],
  ['lego-batman-legacy-of-the-dark-knight', 'https://cdn.akamai.steamstatic.com/steam/apps/2215200/header.jpg'],
  ['pragmata', 'https://cdn.akamai.steamstatic.com/steam/apps/3357650/header.jpg'],
  ['just-cause-4', 'https://cdn.akamai.steamstatic.com/steam/apps/517630/header.jpg'],
]);

// ربط الاسم الكامل بالمعرّف، مع فصل وصف قيمة الشحن عن اسم اللعبة.
const titleImages = new Map<string, string>([
  ['mecha break', 'g-bf-mecha-break'],
  ['dream and lethe record', 'g-bf-dream-and-lethe-record'],
  ['super sus', 'g-bf-super-sus'],
  ['dazz live', 'g-bf-dazz-live'],
  ['snowbreak: containment zone', 'g-bf-snowbreak-containment-zone'],
  ['blood strike', 'g-bf-blood-strike'],
  ['kuroko street rivals', 'g-bf-kuroko-street-rivals'],
  ['the lord of the rings: rise to war', 'g-bf-the-lord-of-the-rings-rise-to-war'],
  ['blood strike (mena)', 'g-bf-blood-strike-mena'],
  ['livu coins', 'g-bf-livu'],
  ['arknight: endfield (auto via login)', 'g-bf-arknight-endfield-login'],
  ['mu ascension', 'g-bf-mu-ascension'],
  ['tower of fantasy (auto via login)', 'g-bf-tower-of-fantasy-login'],
  ['qq coin q币直充', 'g-bf-qq-coin-qb-direct'],
  ['warborne above ashes', 'g-bf-warborne-above-ashes'],
  ['hyper front', 'g-bf-hyper-front'],
  ['civilization: eras & allies', 'g-bf-civilization-eras-and-allies'],
  ['starfall fantasy: neverland', 'g-bf-starfall-fantasy-neverland'],
  ['sword of fire and ice', 'g-bf-sword-of-fire-and-ice'],
  ['solo leveling: arise (auto via login)', 'g-bf-solo-leveling-arise-login'],
  ['bigo live', 'g-bf-bigo-live'],
  ['badlanders', 'g-bf-badlanders'],
  ['crystalfall', 'g-bf-crystalfall'],
  ['fashion dream', 'g-bf-fashion-dream'],
  ['revelation: infinite journey', 'g-bf-revelation-infinite-journey'],
  ['mongil: star dive (auto via login)', 'g-bf-mongil-star-dive'],
  ['black clover m (asia)', 'g-bf-black-clover-m'],
  ['ragnarok crush', 'g-bf-ragnarok-crush'],
  ['journey renewed: fate fantasy', 'g-bf-journey-renewed-fate-fantasy'],
  ['arena breakout', 'g-bf-arena-breakout'],
  ['eafc mobile (sg)', 'g-bf-eafc-mobile-sg'],
  ['ragnarok tactics', 'g-bf-ragnarok-tactics'],
  ['eafc mobile (id)', 'g-bf-eafc-mobile-id'],
  ['yalla', 'g-bf-yalla'],
  ['rainbow six mobile (global)', 'g-bf-r6-mobile-global'],
  ['marvel rivals', 'g-bf-marvel-rivals'],
  ['moonlight blade m', 'g-bf-moonlight-blade-m'],
  ['clash of plants', 'g-bf-clash-of-plants'],
  ['rememento: white shadows', 'g-bf-rememento-white-shadows'],
  ['chamet', 'g-bf-chamet'],
  ['idol party', 'g-bf-idol-party'],
  ['8 ball pool', 'g-bf-8-ball-pool'],
  ['zepeto', 'g-bf-zepeto'],
  ['blade x: odyssey of heroes', 'g-bf-blade-x-odyssey-of-heroes'],
  ['extraordinary ones', 'g-bf-extraordinary-ones'],
  ['astral guardians: cyber fantasy', 'g-bf-astral-guardians-cyber-fantasy'],
  ['ragnarok: the lost memories', 'g-bf-ragnarok-the-lost-memories'],
  ['point blank (id)', 'g-bf-point-blank-id'],
  ['sausage man', 'g-bf-sausage-man'],
  ['love and deepspace (auto via login)', 'g-bf-love-and-deepspace-login'],
  ['eafc mobile (kh)', 'g-bf-eafc-mobile-kh'],
  ['omega legends', 'g-bf-omega-legends'],
  ['pixel gun 3d', 'g-bf-pixel-gun-3d'],
  ['eafc mobile (my)', 'g-bf-eafc-mobile-my'],
  ['isekai feast: tales of recipes', 'g-bf-isekai-feast-tales-of-recipes'],
  ['neverness to everness (auto via login)', 'g-bf-neverness-to-everness-login'],
]);

function extraImage(key: string, kind: string, title: string) {
  if (kind === 'keys' || kind === 'pc-keys') {
    const slug = key || title.toLowerCase().replace(/[™®]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return ['ea-sports-fc-27', 'mortal-kombat-11', 'resident-evil-requiem', 'forza-horizon-6',
      'lego-batman-legacy-of-the-dark-knight', 'pragmata', 'just-cause-4'].includes(slug) ? extraImages.get(slug) : undefined;
  }
  if (/^g-bf-free-fire-(bd|br|cis|eu|id|latam|mena|my-sg)$/.test(key) || key === 'freefire') {
    return 'https://gamesdrop.io/uploads/Freefire_8a9e25494a.png';
  }
  if (key.startsWith('g-bf-')) return extraImages.get(key);
  if (key.startsWith('g-gd-')) return extraImages.get(key.slice(2));
  if (key.startsWith('gd-')) return extraImages.get(key);
  if (!key) {
    const name = title.split(' top-up – ')[0].trim().toLowerCase();
    const exact = titleImages.get(name);
    if (exact) return extraImages.get(exact);
    if (/^rewarble (super|steam|buy me a coffee) [0-9]/.test(name)) return extraImages.get('super-rewarble');
  }
  return kind === 'cards' || kind === 'intl-cards' ? extraImages.get(key) : undefined;
}

// يُعرض العنوان خارج الرسم لسلامة النص العربي واتجاه الكتابة.
function drawnCover(name: string, game: boolean) {
  const seed = Array.from(name).reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 17);
  const hue = [211, 264, 175, 341, 18, 230, 151, 193][seed % 8];
  const art = game
    ? '<path d="M-50-29Q-73-29-80 1L-92 48Q-95 77-67 65L-38 39H38L67 65Q95 77 92 48L80 1Q73-29 50-29Z"/><path d="M-56 6h32m-16-16v32"/><circle cx="37" cy="14" r="5"/><circle cx="56" cy="-3" r="5"/>'
    : '<rect x="-86" y="-42" width="172" height="109" rx="15"/><path d="M-86-7H86M-21-42V67M-21-42C-107-51-43-111-21-42C12-116 64-48-21-42Z"/><path d="M28 42H62"/>';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 360">
<defs><linearGradient id="bg" x2="1" y2="1"><stop stop-color="hsl(${hue},66%,44%)"/><stop offset="1" stop-color="#09152b"/></linearGradient></defs>
<rect width="480" height="360" fill="url(#bg)"/>
<g fill="none" stroke="#fff" opacity=".1" stroke-width="24"><circle cx="440" cy="-15" r="155"/><circle cx="440" cy="-15" r="207"/><circle cx="0" cy="380" r="156"/></g>
<g transform="translate(240 130) rotate(-9)" stroke="white" stroke-width="8" fill="none" stroke-linecap="round" stroke-linejoin="round">${art}</g></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

const hues = ['#244277', '#145a64', '#64488a', '#91493d', '#255879', '#264830', '#973e70', '#4e497e'];

/** يظهر الغلاف المحلي أيضًا عند فشل التحميل، ولا تتكرر طلبات الصور التالفة. */
export default function CatalogArt({ title, subtitle, kind, brandKey, src, className = '', fit = 'cover', alt = '' }: Props) {
  const { art, logo } = coverFor({ title, subtitle, kind, brandKey });
  const [failed, setFailed] = useState<string[]>([]);
  const primary = catalogSource(src);
  const { image, badge } = localArtwork({ title, subtitle, kind, brandKey });
  const extra = badge ? undefined : extraImage(brandKey || '', kind || '', subtitle || title);
  const sources = [primary, logo, image, cardArtwork(brandKey ?? ''), gameArtwork(subtitle || title), extra];
  const source = sources.find((url): url is string => !!url && !failed.includes(url));
  const operator = art === 1 && source === logo;
  const localBrand = source?.startsWith('/art/brand/');
  const contain = (!!source && source === extra) || operator || source?.includes('steamstatic.com/steam/apps/') || (fit === 'contain' && !localBrand);
  const color = hues[Array.from(brandKey || title).reduce((n, c) => (n * 31 + c.charCodeAt(0)) & 255, 0) % hues.length];
  return (
    <span
      className={`patron-art relative block h-full w-full overflow-hidden ${className}`}
      aria-hidden={alt ? undefined : true}
      role={alt ? 'img' : undefined}
      aria-label={alt || undefined}
      style={{ containerType: 'inline-size', backgroundColor: operator ? '#fff' : source ? 'rgb(var(--surface-2))' : color }}
    >
      {source ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={source}
          src={source.startsWith('/uploads/') ? BASE + source : source}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed((previous) => previous.includes(source) ? previous : [...previous, source])}
          className={`h-full w-full ${contain ? 'object-contain' : 'object-cover'}`}
          style={{ padding: contain ? '5%' : 0 }}
        />
      ) : badge ? (
        <span
          className="absolute inset-0 flex items-center justify-center overflow-hidden"
          style={{ backgroundColor: badge.tint, backgroundImage: 'linear-gradient(155deg, #ffffff20, transparent 42%, #0000001f)' }}
        >
          <span
            className="aspect-square h-full shrink-0"
            style={{
              backgroundImage: 'url("/images/patron-logos.webp")',
              backgroundSize: '1200% 1200%',
              backgroundPosition: `${(badge.index % 12) * 100 / 11}% ${Math.floor(badge.index / 12) * 100 / 11}%`,
              backgroundRepeat: 'no-repeat',
            }}
          />
        </span>
      ) : (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={drawnCover(brandKey || subtitle || title, art === 0 || kind === 'keys' || kind === 'pc-keys')}
            alt=""
            loading="lazy"
            decoding="async"
            className="absolute inset-0 h-full w-full object-fill"
          />
          <bdi className="absolute inset-x-[5%] bottom-[7%] line-clamp-2 text-center font-extrabold leading-tight text-white"
            style={{ fontSize: 'clamp(0px, 7cqw, 22px)', overflowWrap: 'anywhere', textShadow: '0 1px 4px #061126' }}
          >{title}</bdi>
        </>
      )}
    </span>
  );
}
