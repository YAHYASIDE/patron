'use client';

import { useEffect, useState } from 'react';
import gameScenes from './patron-games.webp';
import shopScenes from './patron-shopping.webp';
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
  ['g-bf-dream-and-lethe-record', 'https://play-lh.googleusercontent.com/qTiQmzX2cRvFsN-5Zkqztx-VopH5xqbxWtey8t8U_fUHxdRVPUf5cCFkiVm9EWurRYArswoEugod-KdMhJE_7W0=s0-br30'],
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

// Exact brand keys, independent of price and currency.
const merchantImages = new Map<string, string>([
  ["academy-sports-outdoors", "OT8U116PK9WD"],
  ["ace-hardware", "KKCJW5LKACDL"],
  ["adore-beauty", "UY9CLKVLYMPP"],
  ["aeropostale", "DATFG3SPV73Q"],
  ["ahlens", "ND8GP9FTLM6U"],
  ["ajio", "OMX3NMZU2NHB"],
  ["ak-plaza", "ACV6KQ3UEAZA"],
  ["akademibokhandeln", "E5ZTGTTQT3XG"],
  ["aldi", "XAVXK0XA9KZW"],
  ["allegro", "XLSYBG2D89GX"],
  ["amc-theatres", "DYHLA54LEX11"],
  ["american-eagle", "FSRS8XX5PPO4"],
  ["ampm", "7SWZZSFUQLRG"],
  ["amtrak", "F3BAO5ODHTYM"],
  ["appgas", "MBQ69IYWPG5P"],
  ["ardene", "5M6IXFULJ7ZR"],
  ["argos", "Z88EGMSRRFK4"],
  ["athleta", "J5WRZBI7R5T6"],
  ["atrapalo", "QNPJKXAG3F1G"],
  ["au-pay", "WV5VK8EBD5P8"],
  ["babbel", "583EC9FWL5M9"],
  ["baby-gap", "PZ9ZOHUYT5VW"],
  ["bangchak-gas-station", "SQZLZFUG2BSZ"],
  ["barnes-and-noble", "VKURYR906AG9"],
  ["baskin-robbins", "DY70AJIAQXQD"],
  ["bass-pro-shops", "VEY3P507IHKN"],
  ["baur", "8XHGVEX8MVT9"],
  ["bdfugue", "2P3Y3RTHZBW5"],
  ["bedelivery", "OINJC73S0S08"],
  ["belk", "9WPTB91FOBYC"],
  ["bennet", "2U5QGOXHEYND"],
  ["bertucci-s", "D61J7ULNBJBL"],
  ["best-denki", "9OEZFLN3OH46"],
  ["best-western", "QL818G1U1MBA"],
  ["biedronka-pln", "YLKJQREBJZE3"],
  ["bigbasket", "6YO41MLDMKQG"],
  ["bimbostore", "L4XC2YYWPKKY"],
  ["birkenstock", "ABEP7S68R0MP"],
  ["blaze-pizza", "752ZCLXLHPZS"],
  ["bloomingdale-s", "DGT7MKS93SIG"],
  ["bolt", "RPAUD5H1JJ69"],
  ["bookmyshow", "LUR8HGKS9YJC"],
  ["booknlife", "B4L42SMFREJK"],
  ["boots", "A70XAQX7SWFF"],
  ["buffalo-wild-wings", "E6YMI55YSEY6"],
  ["burger-king", "J8IF1NOYS959"],
  ["burlington", "R12S6QRP70TG"],
  ["buyagift", "QI9LIOLAVXQN"],
  ["cabelas", "4E4441VF4LQT"],
  ["cafe-coffee-day", "QCEHH1Y288RU"],
  ["callaway", "L2D4SPX2UASL"],
  ["calvin-klein", "DHJYFFMSMU8B"],
  ["carnival-cruise-lines", "GTA2XIZHZ36U"],
  ["carter-s", "30IBPG4FJH1F"],
  ["casa-del-libro", "PFV7QXNFR712"],
  ["casamia", "55V0SODJMTOA"],
  ["casas-bahia", "ZV4JMYFELWA4"],
  ["castorama", "3WO4NC9OWWVM"],
  ["cdiscount", "O0SEXYF5O1LN"],
  ["charity-on-top", "MQM57MZL92W3"],
  ["chevron-and-texaco", "4SAT90Q41D60"],
  ["chewy", "GYRR4ES7O0IL"],
  ["chili-s", "6NYL22SA5OJM"],
  ["chuck-e-cheese", "NBX6K8KCQ3BY"],
  ["cinemark-theatres", "NONOSWTXKN0G"],
  ["cineplex", "HCTJGJ5XAQKJ"],
  ["cineworld-cinema", "SQN8NHBL1ERU"],
  ["cleartrip", "YT1W60CLGWYL"],
  ["cold-stone-creamer", "TQELFO0O7BYG"],
  ["cold-storage", "B1KRQ6X6E6U5"],
  ["coles", "F01L7FJGPLGC"],
  ["columbia-sportswear", "67FA8RXMAMXK"],
  ["compose-coffee", "KW2Q01P3ICVR"],
  ["conforama", "DQJJ81QQBJ1X"],
  ["conoco", "4ZZEEZWYIJ6Q"],
  ["conrad", "C5K47MBL7QHO"],
  ["coolstuff", "OQFNW6CU8A82"],
  ["corepower-yoga", "LH4J44UPMVP6"],
  ["cost-plus-world-market", "UO32Q46ZH6XF"],
  ["costa-coffee", "ZK9NLUNDIJ72"],
  ["crate-and-barrel", "XRRU0EWKQI0F"],
  ["croma", "EWYZYKWMYSP0"],
  ["crutchfield", "A0MXZIL1U0MH"],
  ["currys", "ZJVXUZCK2Y5N"],
  ["cvs-pharmacy", "PJNLKSECF7GR"],
  ["cyberport", "FP827SZCUMH0"],
  ["darden", "7YKR1UWE9SGL"],
  ["dave-buster-s", "QJ4T6Y5ORZFM"],
  ["dave-busters", "QJ4T6Y5ORZFM"],
  ["dazn", "JCOECUAT9JHB"],
  ["delta-air-lines", "KGPM2ZYRPHE6"],
  ["dicks-sporting-goods", "L9SW3VT4MLW4"],
  ["dollarama", "2I3RT41ZPS3A"],
  ["domino-s-pizza", "5FX6H7MJE6QL"],
  ["doordash", "9OEIQ5EWBWT9"],
  ["dunkin-donuts", "GBHRR85U6F6V"],
  ["ease-my-trip", "NLZ7G96ML369"],
  ["easycookasia", "TJPNQUUKW4EO"],
  ["ecobnb", "UH2VW6G1OXOX"],
  ["el-corte-ingles", "CW5EAVTHDUWX"],
  ["emag", "SWYNHISA7NDD"],
  ["emart", "Q01UGNTZ0OFH"],
  ["embers-restaurant", "UELMBGJYBFHW"],
  ["empik", "2ORCKPKXDLVI"],
  ["etsy", "N00N90TCKP0S"],
  ["eurostar", "57CTFLI529EF"],
  ["extra-com", "QMXN496TTTUJ"],
  ["fairmont-hotels-resorts", "QQB4AOBYR2IT"],
  ["famous-footwear", "HJ1JXF7TC275"],
  ["fanatics", "46I7B4VZAFES"],
  ["fandango", "0J63RZUAQEZF"],
  ["five-guys", "WYL7RPI36AIV"],
  ["flipkart", "TRI1BRZSKN7P"],
  ["flixbus", "F7R7BBOGD29L"],
  ["flystaygift", "VWT6QSCIWKO4"],
  ["fnac", "KF72E8D70JU9"],
  ["fnac-darty", "GMHMQRIDHYK3"],
  ["food-panda", "Q5QY9A6BJWLQ"],
  ["foodland", "DP29WM8KLWRB"],
  ["four-seasons", "N6BCW46ESSWP"],
  ["game-world", "QZLWCCZUKS0L"],
  ["gap", "5SLCF3XWP8LU"],
  ["gemo", "G3XLH5P46XOQ"],
  ["giant-eagle", "0MEZDPSITFHF"],
  ["glovo", "D2KYL7AK8BHP"],
  ["gnc", "50ENUBTK93KM"],
  ["go-play-golf", "R54N1KM35TL5"],
  ["grab", "H0XIP5LE85LJ"],
  ["grab-food", "56VLAMOSREGS"],
  ["grabexpress", "2WMAXB06JX3N"],
  ["grabgifts", "NC7SFY7VK520"],
  ["greene-king", "2DGB7GBISUB2"],
  ["groupon", "OA6V9KPQVY73"],
  ["grubhub", "88I0O5MSIQOH"],
  ["gs-the-fresh", "U0FBCRVW8FNY"],
  ["guess", "41XCVEDPW4F9"],
  ["haagen-dazs", "HNKUCGA239QX"],
  ["halfords", "AIPU2BUVR5O3"],
  ["hard-rock-cafe", "M8RMJ6LXG2ZM"],
  ["hellofresh", "AKCHK888DUNE"],
  ["himalaya", "KLUKQW2BFZZB"],
  ["homegoods", "3MZBZIUX0UA0"],
  ["homesense", "Z1LQE06WC7JQ"],
  ["hotelsgift", "RYNMYERIO5YZ"],
  ["huluplus", "8NCJL17RGBPV"],
  ["hungerstation", "SVCMF2QFXQRW"],
  ["iberia", "1EZ0C5H4YR2E"],
  ["indigo", "8W0VALQ0M1YB"],
  ["indigo-books-and-music", "8W0VALQ0M1YB"],
  ["inspire-travelcard", "9R4WMEGN139T"],
  ["intersport", "8I8FZBVLEUJC"],
  ["intimissimi", "6GN6XGLEMYKY"],
  ["jacadi", "P0SDU5M0YOY3"],
  ["jamba-juice", "GAGQ3C4WD1SI"],
  ["jb-hi", "5U0PX733IZQD"],
  ["jcpenney", "2YHZ6RZH5FYT"],
  ["jd-sports", "BPSNI3GDCBL5"],
  ["jula", "VS62LQND3PKF"],
  ["jumia", "SHRFMV5BCK3N"],
  ["jysk", "25RMLGGQ0JB7"],
  ["kaufland", "LCMA5QUIN9GR"],
  ["kaufland-kc", "LCMA5QUIN9GR"],
  ["kaufland-pln", "LCMA5QUIN9GR"],
  ["kaufland-ron", "LCMA5QUIN9GR"],
  ["kfc", "6JH6O78MXCOE"],
  ["kohl-s", "AIHWKAS0WMCF"],
  ["kohls", "AIHWKAS0WMCF"],
  ["krispy-kreme", "QE673ZZANX9Q"],
  ["kroger", "B1TS3Y1ZB6TL"],
  ["la-vie-en-rose", "KKW7RLIOYQJI"],
  ["laithwaites-wine", "WW4WVIXR66E5"],
  ["lands-end", "JFYZYNBIMJZ5"],
  ["lazada", "7YZFMMCN9JJ2"],
  ["lazada-myr", "7YZFMMCN9JJ2"],
  ["lego", "HYTJ831O9BV3"],
  ["leroy-merlin", "ZWBMZVALQO3J"],
  ["lindt", "O76OCVGV9XCL"],
  ["line-man-delivery", "ABG4V814FF3E"],
  ["line-man-mart", "QE85H1AS9J9C"],
  ["longhorn-steakhouse", "SRG2B3P60UNY"],
  ["lotte-mart", "I4CXIOBY5EJZ"],
  ["lowe-s", "OUOC99YPZ5OB"],
  ["lululemon", "WL6BK1MVNYSX"],
  ["lush", "PIJHK3EFBL4X"],
  ["macy-s", "OUUZS1D2WZED"],
  ["macys", "OUUZS1D2WZED"],
  ["maisons-du-monde", "HTFYQ5E7IX7O"],
  ["makemytrip", "EQVRIAORI2XR"],
  ["malabar-gold-coin", "CXXJ6WH342T4"],
  ["mall-hr", "ISIV2XYKFTHY"],
  ["manor", "TRBS3LUJ5GIL"],
  ["marionnaud", "RG0OME3S491O"],
  ["marks-spencer", "FKKE87G26HRE"],
  ["marriot", "BBUWBRIRU6VY"],
  ["marshalls", "W6DMKUAZR9WC"],
  ["mcdonald-s", "VFUB4XKKWQGW"],
  ["mcdonalds", "VFUB4XKKWQGW"],
  ["media-expert", "QMI1LA6UDMAG"],
  ["media-markt", "KHPI1QB8ZZHZ"],
  ["media-world", "YYUU2FR4LCAQ"],
  ["mega-sport", "XM9ZDFDPYGN4"],
  ["megamark", "X1U9GNNXMCB2"],
  ["meta-quest", "816RX9UOQKD8"],
  ["michaels", "4HO6ECJZH4FG"],
  ["miniso", "LMJRYWU7NZJM"],
  ["monoprix", "2DHGH2FMSTFD"],
  ["morrisons", "B4N0BLAVWDOQ"],
  ["muji", "8T6VYDVORQ2U"],
  ["mydin", "C7FH5V53FX5C"],
  ["myer", "7WB15XTST5N3"],
  ["myntra", "82R6VHNQEKOE"],
  ["nando-s", "Z8VKVFB61ZH3"],
  ["nandos", "Z8VKVFB61ZH3"],
  ["nautica", "RKU7KPHIHZ5O"],
  ["nelly-com", "1C6LL70V64AR"],
  ["nespresso", "XJ7WKHZUUE11"],
  ["new-look", "V7XY1YASFU1S"],
  ["nordstrom-rack", "8ORFDFZCHN6W"],
  ["nykaa", "SH1PWSYC61F3"],
  ["odeon", "HZJ6YCFA9QLA"],
  ["old-navy", "ERZNS9M9JXQJ"],
  ["olive-garden", "Q1G9VC2Q9CXK"],
  ["omaha-steaks", "CLY5WP39TP5M"],
  ["oura-ring", "N50WHIOCSCVC"],
  ["outback-steakhouse", "L35H1ZBSUOKN"],
  ["oxybul-okaidi", "YLZ68N7SLUKD"],
  ["panera-bread", "IIX6NOU88XQC"],
  ["papa-john-s", "55I164EHG721"],
  ["peet-s-coffee-tea", "DU0IRV0C9XF5"],
  ["penny", "0W0IX61ACLBC"],
  ["petco", "RSQA1YHR6MW0"],
  ["petsmart", "F68HD9KO8YFR"],
  ["pizza-hut", "4SO2BCTP4NBA"],
  ["plantasjen", "8WPXLA7RPS7J"],
  ["prenatal", "ZTMPO4K9Z9PN"],
  ["primark", "6FHP7PEW2GU4"],
  ["promod", "GSU2Z0FYM8MS"],
  ["puma", "KPZ4J2G6JW3S"],
  ["quo-pay", "Q1Y03H4HMSNO"],
  ["ray-ban", "N9D6F70VPPCQ"],
  ["recyclivre-com", "NE77PMIRDP0J"],
  ["red-lobster", "IPQTX0KLYNTW"],
  ["red-robin", "WIUHHHXTSHYF"],
  ["regal-cinemas", "IVGHPL6RVXFM"],
  ["rei", "X2R7MKDGN5NB"],
  ["rewe", "264X2F3WQOVQ"],
  ["river-island", "JVUIKTVSPJER"],
  ["rossmann", "HOPF7B9L7W8W"],
  ["royal-design", "ST09KOO1F0IX"],
  ["sainsbury-s", "01BED5R49G82"],
  ["saks-fifth-avenue", "4Q8AZCZ0AZ8E"],
  ["sam-s-club", "CGN1GONOEI6L"],
  ["selfridges", "EULLNKC8241T"],
  ["shein", "WSU383TA8YCG"],
  ["shinsegae", "MYR4RYVJND3R"],
  ["sierra", "AGFU09LIKQ3L"],
  ["siriusxm", "QVEZ4BTGP0Z1"],
  ["skalnik", "RJHQLTY8L34O"],
  ["skechers", "3FEWDYQOCIYX"],
  ["ski-dubai", "1JJKPO6ZY9YJ"],
  ["smile-pay", "Y40EO67LE8XI"],
  ["sobeys", "K5RCZNCPZMD9"],
  ["southwest-airlines", "GL3Y4RNQJAQ1"],
  ["sporting-life", "RLW3NRVL1CGM"],
  ["stadium", "EAZUL6G5030S"],
  ["subway", "ZYAN2BFK1M60"],
  ["swarovski", "SGWPQMF5TJRS"],
  ["t-j-maxx", "AC5JKD7ABONB"],
  ["t-k-maxx", "U4GZX629X67L"],
  ["t-way-airline", "LPX7I2YWQAA8"],
  ["taco-bell", "GB08GUQD12NV"],
  ["takealot", "ACHUYT29T5GE"],
  ["tamoil-fuel", "C944AAGYFUS7"],
  ["the-body-shop", "LY3UM9PTKWPG"],
  ["the-entertainer", "XLU7XMC6IXPD"],
  ["the-white-company", "LVWIYY04ZP4H"],
  ["ticketmaster", "0R11T19JS9T2"],
  ["tim-hortons", "KNO9H2L7WGEW"],
  ["timberland", "9T429BC45GVZ"],
  ["tjx", "BV95N1DAJ0VN"],
  ["tokopedia", "8SRK4V4VUZE1"],
  ["tommy-hilfiger", "T66JJ7DM027D"],
  ["topgolf", "FYIGMPP93I6R"],
  ["toys-r", "H4AV3OBS6I9A"],
  ["tripgift", "1VOK03BLW8UZ"],
  ["trony", "PDS36K35KCRX"],
  ["vero-moda", "P4X845NSP7UA"],
  ["vertbaudet", "JZELVBPTOYKW"],
  ["victoria-s-secret", "UUCA573KZFMX"],
  ["victoria-s-secret-pink", "V0MBM7GPWIM1"],
  ["viettel", "P7IYEBHP2EGP"],
  ["villa-market", "RD36KRBW452M"],
  ["ving", "VECF5Z5MU8ZQ"],
  ["virgin-megastore", "G5K6AKSOMNGI"],
  ["vox-cinema", "XIR0TT5JO76P"],
  ["vudu", "80ABFFY0P9E4"],
  ["waitrose-partners", "AGSB7QZ1CPKH"],
  ["walgreens", "UQ1U8XS5NAVN"],
  ["watsons", "EY0C00VBL68T"],
  ["wayfair", "0BDNR16UFAEZ"],
  ["west-elm", "HSV9D075LFPH"],
  ["westjet", "JPJBC7S66V9Q"],
  ["wolt", "6CMKKHZNEPIQ"],
  ["wonderbox", "2IJJ318I93RJ"],
  ["woolworths", "9N0FYZS9FYME"],
  ["woolworths-supermarket", "9N0FYZS9FYME"],
  ["zalora", "XWBCZME45DZ3"],
  ["zomato", "9G1E117HNKDK"],
]);
const otherCards = new Map<string, string>([
  ['need-for-speed-unbound', 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1846380/header.jpg'],
  ["abercrombie-fitch", "https://centrosantafe.com.mx/cdn/shop/files/314.png?v=15469952945855026204"],
  ["aeon", "https://assets.ongoody.com/store/products/image/_-BUhvotE-gyM1kbBpByHXM379s9MP8N.png?format=webp&width=800"],
  ["albert-heijn", "https://imagedelivery.net/Pk8Ky-xDyeK8TLUvfplArQ/1/d6d11cde-d509-419a-a614-e1be2b45b017-Albert_heijn1.jpg/public"],
  ["albertson-s", "https://images.albertsons-media.com/is/image/ABS/three-giftcards?scl=1"],
  ["ann-taylor", "https://www.paypalobjects.com/digitalassets/c/gifts/us/anntaylorcardart.png"],
  ["apollo-pharmacy", "https://vouchervia.com/wp-content/uploads/2024/04/gift_voucher-25.png"],
  ["autozone", "https://storage.googleapis.com/fluz-fluz-file-uploads-prod-ricuyxowbwlfprel/Faceplate/autozone-faceplate.png"],
  ["b-tech", "https://assets.ongoody.com/store/products/image/brDn5tkQbvnMGu38W3QfEOjqr57ICQq9.png?format=webp&width=800"],
  ["baby-depot-at-burlington", "https://storage.googleapis.com/fluz-fluz-file-uploads-prod-ricuyxowbwlfprel/Faceplate/baby_depot_at_burlington-faceplate.png"],
  ["babyshop", "https://cdn.merchant-console.yougotagift.com/media/brands/image/62acf942-5518-4954-b8d7-c75fa13bf260.png"],
  ["barbeque-nation", "https://cdnnew.igp.com/f_auto%2Cq_auto%2Ct_prodl/products/p-barbeque-nation-e-gift-card-112673-m.jpg"],
  ["black-angus-steakhouse", "https://media.koala.io/resize?format=auto&quality=85&source=https%3A%2F%2Fkoala-configurations.s3.us-east-1.amazonaws.com%2Fpublic%2Fassets%2FGC-1-bc279f4d-ecea-4485-a2ad-2e77da2dd255.jpg&width=1500"],
  ["bliss-spa", "https://www.api-prod.flowrista.com/Uploads/Product/4c04b383-7014-4864-985c-dfb8eacfee22.jpg"],
  ["braz-pizzaria", "https://central.incentivale.com.br/storangefiles/images/89E6CFD0AA5F473D96F9142809871533/EEDF607D9C564514BC71B24B0D018D3C.JPG"],
  ["brico", "https://images.ctfassets.net/0nvfg2ncafkj/2wjimTnQXUP1CLLrSQi7p6/eabe1999048e1335593a47d82521cf1e/1_BRICO_BE12-P00002090---GiftCard_visual_1200x1200.png?fit=crop&h=630&w=1200"],
  ["buser", "https://cdn.awsli.com.br/385/385993/arquivos/como-resgatar-o-cart-o-presente-buser-1.png"],
  ["camarada-camarao", "https://img.hype.games/uploads/camarada_camarao_meta_f558cde23b.jpg"],
  ["cashtocode", "https://www.datocms-assets.com/103962/1768898315-cashtocode-1x1.png"],
  ["celebrity-cruises", "https://images.zola.com/95deae36-27dd-4ab9-b178-e34a26bbaad6"],
  ["champs-sports", "https://images.footlocker.com/is/image/EBFL2/ECARD20?hei=650&wid=650"],
  ["chico-s", "https://images.contentstack.io/v3/assets/blt74fd97a139cb6a3a/blt2035d30e642dadd3/lp_giftcard.jpg"],
  ["christ", "https://cmscdnprd.azureedge.net/resource/image/1145544/landscape_ratio4x3/539/404/defd0ac651934f26ec5b2cd15b036089/E0D581B53AF9463B4041310415D6808D/2025-kw01-cms220-gutschein-lp-grauekarte-sm.jpg"],
  ["claire-s-purple-fabulous", "https://cdn.bitrefill.com/content/cn/b_rgb%3AFFFFFF%2Cc_pad%2Ch_800%2Cw_800/v1662560856/claire_s-purple-fabulous-usa.webp"],
  ["corte-ingles", "https://cdn.grupoelcorteingles.es/SGFM/dctm/MEDIA03/201904/23/00179914400019____1__1200x1200.jpg"],
  ["cyrillus", "https://cyrillus.fr/cdn/shop/files/LP_gift-cards_carte-kdo_1000x566px.jpg?v=1687962395&width=1000"],
  ["dairy-farm-group", "https://ridershop.foodpanda.sg/cdn/shop/files/Screenshot2023-08-16at10.38.33AM_1_1200x916.png?v=1692166546"],
  ["david-jones", "https://www.davidjones.com/images/assetimages/gift-registry/2_1_.jpg"],
  ["drummond-golf", "https://drummondgolf.com.au/cdn/shop/files/dg-giftcard-1000x1000px-new_1_1_6a618856-a91d-4ddd-9390-3a703a01942c.jpg?v=1762492066&width=1214"],
  ["electro-depot", "https://www.electrodepot.fr/media/catalog/product/P978811.jpg"],
  ["elgiganten", "https://www.saseurobonusshop.com/media/catalog/product/cache/2/image/17f82f742ffe127f42dca9de82fb58b1/e/l/elgiganten_800x800_4.jpg"],
  ["emilio-adani", "https://images.cdn.europe-west1.gcp.commercetools.com/6be6dbe0-3599-4590-84bb-ab657ab3af36/emilio-geburtstag-00-tQqp4Mp7.png"],
  ["eraclub", "https://www.paysgift.co.id/images/vouchers/f421d1fd944981b920d653ae722823b2.png"],
  ["familymart", "https://www.family.com.tw/Marketing/images/giftcard/einvoice_giftcard_all.jpg"],
  ["final-fantasy-xvi-playstation-network", "https://image.api.playstation.com/vulcan/ap/rnd/202011/0912/IDLyC9YgrZvtLwbFGxr8RceT.png"],
  ["flight-centre", "https://cloudinary.fclmedia.com/fctg/image/fetch/w_1600%2Cc_fill%2Cg_auto%2Cq_auto%2Cfl_progressive/https%3A/live-fcl-site-fcb.pantheonsite.io/sites/default/files/DD-7887_FC%20Gift%20Card_2020-wrapped.png"],
  ["futterhaus", "https://www.futterhaus.de/media/i/Geschenkgutschein_Online_538x326-4561-0.webp"],
  ["gnc-cinemas", "https://www.gnccinemas.com.br/cartao-embed/assets/images/cartao-presente-gnc-header.png"],
  ["gojek", "https://cloud.shopback.com/shopback/image/fetch/c_scale%2Cc_auto%2Cq_70%2Cf_webp/https%3A/cloud.shopback.com/image/upload/w_900%2Cc_scale/v1754991873/app-assets/SG/vouchers/2025%20new%20Group%20SKU%20image/Voucher_Banner_gojek.png"],
  ["greggs", "https://givetoday.co.uk/wp-content/uploads/2023/11/greggs_voucher.png"],
  ["hering", "https://f.fcdn.app/imgs/19ab84/www.hering.com.uy/her/d25b/original/catalogo/GIFT-2000-1/1500-1500/gift-card-azul.jpg"],
  ["holland-america-line", "https://www.hollandamerica.com/content/hal/global/en/plan-a-cruise/giftcard/_jcr_content/root/container/grid_container/grid/card_1661005055/image.coreimg.100.1024.jpeg/1775497524658/c157-physical-card.jpeg"],
  ["icash-one", "https://cdn.aussui.com/Ro9ebyjFCgQ3vjxbydbx.webp"],
  ["imaginarium", "https://central.incentivale.com.br/storangefiles/images/EB1A00315DEA4724B43148793D36A155/3EB31F6F46CA4BD793A808633A35E1B2.JPG"],
  ["joox", "https://seagm-media.seagmcdn.com/item_480/2885.png"],
  ["kernels-popcorn", "https://pbs.twimg.com/media/G8kRRiqaUAAYAI0.jpg"],
  ["la-carte-francaise", "https://media.bvoltaire.fr/file/Bvoltaire/2024/11/IL20241115182112-la-carte-francaise-copyright-929x522.jpg"],
  ["legends-of-runeterra", "https://www.dokkantech.com/cdn/shop/files/legends-of-runeterra-legends-of-runeterra-mena-digital-code-Dokkantech.com_932b275f-752c-4d9d-a7fe-ac14382bf0a8.png?crop=center&height=1200&v=1746036605&width=1200"],
  ["lounge-pair", "https://i.loungepair.com/cdn-cgi/image/fit%3Dscale-down%2Cformat%3Dauto%2Cwidth%3D1380%2Cquality%3D85/content/the-perfect-travel-gift-how-to-give-airport-lounge-access-with-loungepair/gift-card-purchase-loungepair-2.png"],
  ["magic-planet", "https://www.magicplanetmena.com/assets/Artboard_7_e51d934b9e.jpg"],
  ["mumuso", "https://mumuso.co.in/cdn/shop/files/WhatsApp_Image_2025-08-07_at_10.40.24.jpg?v=1754552156"],
  ["mvideo", "https://static.mvideo.ru/media/Promotions/Promo_Page/2022/November/podarochnie-karti-mvideo/img/card.png"],
  ["netease-pay", "https://seagm-media.seagmcdn.com/item_480/2756.png"],
  ["ola-cabs", "https://www.bestomart.com/cdn/shop/products/1000103876_grande.jpg?v=1653107185"],
  ["paxos-restaurants", "https://s3.amazonaws.com/nmcli/np/paxosrestaurants/pic/mr5ancgq-0000027_traditional-gift-card"],
  ["pizzaexpress", "https://wellboxes.co.uk/cdn/shop/files/pizza-express.jpg?v=1747072471&width=1200"],
  ["primera", "https://www.primera.nl/media/wysiwyg/570x570_PKC_kaart_B2B.jpg"],
  ["purdys-chocolatier", "https://www.purdys.com/media/wysiwyg/mobile_gift-card_year-round.jpg"],
  ["qvc", "https://qvc.scene7.com/is/image/QVC/pic/ap/sq3_left_GiftCard_ap_20200404.jpg?v=5"],
  ["respire", "https://www.hool.fr/858-large_default/e-carte-cadeau-respire.jpg"],
  ["santikos", "https://tuna-santikos.s3.amazonaws.com/santikos-website/giftcards/240429/santikos_662ffd958e4d1.jpg"],
  ["shell", "https://www.shell.us/rewards-and-savings/shell-gift-card/_jcr_content/root/metadata.shellimg.jpeg/1730991164057/person-inserting-shell-gift-card-into-reader.jpeg"],
  ["skipthedishes", "https://skip-strapi-prod.s3.us-west-2.amazonaws.com/Celebrate_bag_1_b93a416489.png"],
  ["sling", "https://i5.walmartimages.com/seo/Sling-TV-eGift-Card_efae295e-145d-40f5-9f01-d64f281eaf0a.b21e2157d9e6d652d70c0962c20269d1.jpeg"],
  ["smyths-toys", "https://images.ctfassets.net/02w689tjbcwo/5gyMZ8q0Es5xfwoEIaARiM/7b06e1184141a5d1f6a498b41c19d800/egift-card-UKI-800x600.jpg"],
  ["sonnenklar-tv", "https://media.suntour-reisen.de/main/gutscheine/Bild140623um0443jpg.webp"],
  ["sony-liv", "https://cdn.grofers.com/da/cms-assets/cms/product/rc-upload-1779340848839-20.jpg"],
  ["studio-movie-grill", "https://s.alicdn.com/%40sc02/kf/H8d0b168c18f24c6ca5f418b59fb265008.jpg"],
  ["tbm", "https://shop.tbm.com.my/cdn/shop/files/tbm-gift-cards-tbm-online-566379.jpg?v=1743511244"],
  ["ted-baker", "https://www.tedbaker.com/cdn/shop/files/US-M-Gift-Card_5cb0f351-d63c-4b28-ada6-8ebea9a80879.jpg?v=1773307089&width=1100"],
  ["the-children-s-place", "https://assets.theplace.com/image/upload/v1706034126/ecom/assets/content/tcp/us/lp_pages/TCP-gift-card-mb.png"],
  ["the-fork", "https://diggecard.s3.eu-west-1.amazonaws.com/images/thefork/thefork_landing_physical_it.png"],
  ["udders-ice-cream", "https://static.wixstatic.com/media/fcd8fd_c855f32a5c8f4fb18dc1ba5e8bbe6984~mv2.png/v1/fill/w_576%2Ch_462%2Cal_c%2Cq_85%2Cusm_0.66_1.00_0.01%2Cenc_auto/shop%20web-01.png"],
  ["vidio-com", "https://is4-ssl.mzstatic.com/image/thumb/Purple116/v4/1e/2c/e3/1e2ce37b-1124-884b-f3ce-8e795caba3d7/AppIcon-0-1x_U007emarketing-0-7-0-85-220.png/1200x630wa.png"],
  ["viu", "https://i.imgur.com/E45SJwV.png"],
  ["vouchersdepot-com", "https://vouchersdepot.com/img/card-multibrand/s5.png"],
  ["w-kruk", "https://wkruk.pl/1840/legacy/karty-podarunkowe/assets/top/packshot_1.jpg"],
  ["wehkamp-nl", "https://images.wehkamp.nl/i/wehkamp/17558636_pb_01/wehkamp-fysieke-cadeaukaart-gefeliciteerd.jpg?qlt=75&w=1200"],
  ["wunschgutschein", "https://i.shgcdn.com/c59714c6-ea60-4d43-ad09-baa8038dc028/-/format/auto/-/preview/3000x3000/-/quality/lighter/"],
  ["super", "https://cdn.rewarble.com/uploads/Blog-image-rewarblegiftcard.png"],
  ["diablo-iv", "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/2344520/header.jpg"],
  ["god-of-war-ragnarok", "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/2322010/header.jpg"],
  ["pubg", "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/578080/header.jpg"],
  ["steam", "https://p01--patron-store--z68dcsf5my2d.code.run/art/sup-steam-wallet.svg"],
  ["steam-walle", "https://p01--patron-store--z68dcsf5my2d.code.run/art/sup-steam-wallet.svg"],
  ["bol-com-rewarble", "https://cdn.rewarble.com/uploads/Blog-image-rewarblegiftcard.png"],
  ["cashtocode-rewarble", "https://cdn.rewarble.com/uploads/Blog-image-rewarblegiftcard.png"],
]);
function giftImage(key: string) {
  const id = merchantImages.get(key);
  return id ? 'https://api.tremendous.com/product_images/' + id + '/card' : otherCards.get(key);
}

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
    if (/^super (?:[$£€]?[0-9]+(?:[.][0-9]+)?(?: (?:gbp|usd|cad|eur|aud))?)$/.test(name)) return extraImages.get('super-rewarble');
    if (/^rewarble (super|steam|buy me a coffee) [0-9]/.test(name)) return extraImages.get('super-rewarble');
  }
  return kind === 'cards' || kind === 'intl-cards' ? extraImages.get(key) : undefined;
}

const iconDomains = new Map<string, string>([
  ['aircash', 'aircash.eu'],
  ['americanas', 'americanas.com.br'],
  ['audioteka', 'audioteka.com'],
  ['baby-walz', 'baby-walz.de'],
  ['big-point', 'bigpoint.com'],
  ['bijou-brigitte', 'bijou-brigitte.com'],
  ['bitfy', 'bitfy.app'],
  ['bitsa', 'bitsacard.com'],
  ['bol-com', 'bol.com'],
  ['booklive', 'booklive.jp'],
  ['bouygues-telecom', 'bouyguestelecom.fr'],
  ['build-a-bear-workshop', 'buildabear.com'],
  ['buono-enilive-digitale', 'enilive.it'],
  ['caribou-coffee', 'cariboucoffee.com'],
  ['cashlib', 'cashlib.com'],
  ['celcom', 'celcomdigi.com'],
  ['center-parcs', 'centerparcs.com'],
  ['cgv', 'cgv.co.kr'],
  ['conad', 'conad.it'],
  ['corello', 'corello.com.br'],
  ['courts-evoucher', 'courts.com.sg'],
  ['crate-kids', 'crateandbarrel.com'],
  ['cubus', 'cubus.com'],
  ['daraz', 'daraz.com'],
  ['dehner', 'dehner.de'],
  ['dreamland-family', 'dreamland.be'],
  ['dufry', 'dufry.com'],
  ['eldorado', 'eldorado.ru'],
  ['engbers', 'engbers.com'],
  ['ernsting-s-family-de', 'ernstings-family.de'],
  ['fauchon', 'fauchon.com'],
  ['fnac-billetterie', 'fnacspectacles.com'],
  ['fogo-de-chao', 'fogodechao.com'],
  ['footasylum', 'footasylum.com'],
  ['french-lick-resort', 'frenchlick.com'],
  ['gamestop', 'gamestop.com'],
  ['gcash', 'gcash.com'],
  ['giant-eagle-express', 'gianteagle.com'],
  ['harry-rosen-inc', 'harryrosen.com'],
  ['hotelgift', 'hotelgift.com'],
  ['huawei', 'huawei.com'],
  ['hudson-s-bay', 'thebay.com'],
  ['jacque-s-wein-depot', 'jacques.de'],
  ['journeys-journeys-kidz', 'journeys.com'],
  ['kadonation', 'kadonation.com'],
  ['kingpin', 'kingpinplay.com'],
  ['landmark-cinemas', 'landmarkcinemas.com'],
  ['lexus', 'lexus.com'],
  ['looke', 'looke.com.br'],
  ['lotte-department', 'lotteshopping.com'],
  ['lotus-s', 'lotuss.com'],
  ['louis', 'louis.de'],
  ['main-event', 'mainevent.com'],
  ['md-supermarkets', 'mdspa.it'],
  ['meso-maya-restaurant', 'mesomaya.com'],
  ['migros', 'migros.ch'],
  ['modivo', 'modivo.pl'],
  ['national-express', 'nationalexpress.com'],
  ['nesto-hypermarket', 'nestogroup.com'],
  ['ninety-nine-restaurants', '99restaurants.com'],
  ['nysaa', 'nysaa.com'],
  ['office-depot', 'officedepot.com'],
  ['oisix', 'oisix.com'],
  ['openai-chatgpt', 'openai.com'],
  ['painting-with-a-twist', 'paintingwithatwist.com'],
  ['palm-beach-grill', 'palmbeachgrill.com'],
  ['panda-grocery', 'panda.com.sa'],
  ['patina-restaurant-group', 'patinagroup.com'],
  ['petrol-ofisi', 'petrolofisi.com.tr'],
  ['photobox', 'photobox.co.uk'],
  ['pigu-it', 'pigu.lt'],
  ['porter-airlines', 'flyporter.com'],
  ['princess-cruises', 'princess.com'],
  ['pvr-cinemas', 'pvrcinemas.com'],
  ['raffles-hotels-resorts', 'raffles.com'],
  ['ravensburger', 'ravensburger.com'],
  ['razer', 'razer.com'],
  ['recochoku', 'recochoku.jp'],
  ['reifen-com', 'reifen.com'],
  ['scoop-wholefoods', 'scoopwholefoods.com'],
  ['secret-escapes', 'secretescapes.com'],
  ['sheng-siong', 'shengsiong.com.sg'],
  ['sixt', 'sixt.com'],
  ['sixt-gmbh-co-autovermietung', 'sixt.com'],
  ['sky-wow', 'wowtv.de'],
  ['smartbox', 'smartbox.com'],
  ['swissotel-hotels-resorts', 'swissotel.com'],
  ['syma', 'symamobile.com'],
  ['takeaway-com', 'takeaway.com'],
  ['tgv-cinemas', 'tgv.com.my'],
  ['tip-top', 'tiptop.ca'],
  ['toom-baumarkt', 'toom.de'],
  ['tops-markets', 'topsmarkets.com'],
  ['tory-burch', 'toryburch.com'],
  ['u-next', 'unext.jp'],
  ['virgin-experience-days', 'virginexperiencedays.co.uk'],
  ['zattini', 'zattini.com.br'],
]);
// The artwork is original PATRON illustration, never a claim about a particular edition.
const games = [
  /racing|racer|forza|need for speed|rally|motorsport|drift|grand prix|nascar|f1 |asphalt/,
  /dragon|castle|fantasy|magic|knight|kingdom|medieval|skyrim|dungeon|sword|wizard|witcher|warcraft|eld(en|er)/,
  /galaxy|galactic|galaxi|cosmic|alien|space|star trek|star wars|halo|orbital|planet|stellar|astro|moon/,
  /football|soccer|fifa|sports fc|efootball|pes 20/,
  /horror|nightmare|undead|haunt|witch|mystery|murder|haunted|resident evil|zombie|ghost|vampire|darkness/,
  /tank|battlefield|military|world war|sniper|squad|army|call of duty|commander|panzer|warfare|frontline/,
  /cyber|city|urban|streets|grand theft|watch dogs|mafia|neon|tokyo|punk/,
  /farm|harvest|garden|village|ranch|valley|meadow|forest|country|cottage/,
  /mountain|snow|winter|alpine|glacier|tomb raider|alps|arctic|expedition|peak|skiing/,
  /pirate|sailing|naval|ships|ocean|sea of|voyage|sailor|nautical|harbor/,
  /volcano|hell|diablo|doom|inferno|firestorm|apocalypse|magma|lava/,
  /minecraft|pixel|roblox|craft|voxel|builder|sandbox|blocks/,
  /tetris|puzzle|match 3|logic|sudoku|tiles|brick|chess|board game|mahjong/,
  /airport|aviation|flight|airplane|ace combat|aeroplane|aircraft|pilot/,
  /basketball|nba|hoops/,
  /retro|synth|soundtrack|music|rhythm|arcade/
];
const shopping = [
  /mall|shopping|lulu|department|buy|fashion|marketplace|store|boutique|modivo|zattini|torrid|vest|shopping|shophive|inno|tangs|tory burch/,
  /burger|restaurant|barbeque|pizza|brasserie|takeaway|grill|dining|bar and|meso maya|fogo|dukes|حلو|مطعم/,
  /airlines|express|travel|trip|cruise|flight|airalo|volagratis|airways|tour|escapes/,
  /music|audioteka|gaming|game|xbox|playstation|razer|pubg|legends|habbo|neopets|netdragon|neocash/,
  /beauty|perfum|cosmetic|nysaa|salon|spa |lensa|skin care/,
  /jewel|diamond|bijou|jewellery|necklace|kalyan|gold coin/,
  /coffee|cafe|arabica|caribou|espresso/,
  /supermarket|grocer|food|conad|fairprice|lotus|sheng siong|migros|essalunga|panda|scoop wholefoods|giant eagle/,
  /telecom|telco|mobile|huawei|phone|maya|celcom|syma|aircash|gate io|chatgpt|windows|gcash|electro|cashlib|netflix|sim card|play store/,
  /cinema|movie|theat|cgv|film|vix|ticket|watch|tgv|looke|tv now|tubi|u next|hulu/,
  /auto|lexus|didi|drive|honda|taxi|sixt|car rental|petrol|fuel|gas station|reifen/,
  /shoe|sneaker|sport|foot|nike|dsw|adidas|journeys|fitness|nba/,
  /hotel|resort|french lick|swissotel|holiday|center parcs|raffles|booking/
];
function studioTile(key: string, game: boolean) {
  const words = key.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ');
  const theme = (game ? games : shopping).findIndex(pattern => pattern.test(words));
  const seed = Array.from(key).reduce((n, c) => (Math.imul(n, 31) + c.charCodeAt(0)) >>> 0, 17);
  const scenes = [1, 2, 6, 7, 8, 9, 10, 11, 12, 15];
  const tile = theme >= 0 ? theme : game ? scenes[seed % scenes.length] ?? 15 : 13 + seed % 3;
  return { tile, hue: (seed % 25) - 12 };
}

function StoreIllustration({ title, label, game, icon }: { icon?: string; title: string; label: string; game: boolean }) {
  const { tile, hue } = studioTile(label, game);
  const [hidden, setHidden] = useState<string>();
  const sheet = game ? gameScenes : shopScenes;
  return (
    <span data-art="patron" className="absolute inset-0 block overflow-hidden">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={sheet.src} alt="" loading="lazy" decoding="async" className="absolute"
        style={{ width: '408%', height: '408%', maxWidth: 'none', maxHeight: 'none',
          left: -(tile % 4) * 102 - 1 + '%', top: -Math.floor(tile / 4) * 102 - 1 + '%',
          filter: 'hue-rotate(' + hue + 'deg)' }} />
      <span className="absolute inset-0" style={{ background: 'linear-gradient(180deg,#0002,transparent 35%,#02091933 49%,#02091aef 100%)' }} />
      <span dir="ltr" className="absolute start-[5%] top-[5%] rounded bg-black/60 px-1.5 py-0.5 font-bold tracking-wide text-white"
        style={{ fontSize: 'clamp(7px,5.3cqw,12px)' }}>PATRON · تصميم المتجر</span>
      {icon && hidden !== icon && (
        // eslint-disable-next-line @next/next/no-img-element
        <img alt="" referrerPolicy="no-referrer" loading="lazy" decoding="async"
          src={'https://www.google.com/s2/favicons?domain=' + icon + '&sz=128'}
          className="absolute rounded-xl bg-white object-contain shadow-lg"
          style={{ width: '28%', height: '36%', padding: '2%', left: '36%', top: '26%' }}
          onError={() => setHidden(icon)} />
      )}
      <bdi className="absolute inset-x-[5%] bottom-[7%] line-clamp-2 text-center font-extrabold leading-tight text-white"
        style={{ fontSize: 'clamp(9px, 7.4cqw, 22px)', overflowWrap: 'anywhere', textShadow: '0 1px 5px #061126' }}>{title}</bdi>
    </span>
  );
}

const hues = ['#244277', '#145a64', '#64488a', '#91493d', '#255879', '#264830', '#973e70', '#4e497e'];

/** يظهر الغلاف المحلي أيضًا عند فشل التحميل، ولا تتكرر طلبات الصور التالفة. */
export default function CatalogArt({ title, subtitle, kind, brandKey, src, className = '', fit = 'cover', alt = '' }: Props) {
  const { art, logo } = coverFor({ title, subtitle, kind, brandKey });
  const [failed, setFailed] = useState<string[]>([]);
  const primary = catalogSource(src);
  const { image, badge } = localArtwork({ title, subtitle, kind, brandKey });
  const extra = badge ? undefined : extraImage(brandKey || '', kind || '', subtitle || title);
  const keySection = kind === 'keys' || kind === 'pc-keys';
  const cardSection = kind === 'cards' || kind === 'intl-cards';
  const merchant = cardSection && !badge ? giftImage(brandKey || '') : undefined;
  const oldSteam = [primary, extra].find((url) => url?.includes('steamstatic.com/steam/apps/'));
  const steamId = oldSteam?.match(/\/steam\/apps\/(\d+)\//)?.[1];
  const identity = keySection ? JSON.stringify([brandKey, steamId]) : '';
  const [resolved, setResolved] = useState<{ identity: string; url?: string; family: boolean }>();
  useEffect(() => {
    if (!identity) return;
    let active = true;
    import('./SteamArtIndex').then(({ steamArt, familyCover }) => {
      if (active) setResolved({ identity, url: steamArt(brandKey || '', steamId), family: !steamId && familyCover(brandKey || '') });
    }).catch(() => { /* the bundled cover remains available offline */ });
    return () => { active = false; };
  }, [identity, brandKey, steamId]);
  const steam = resolved && resolved.identity === identity ? resolved.url : undefined;
  const alternate = steam?.startsWith('https://shared.fastly.steamstatic.com/')
    ? steam.replace('https://shared.fastly.steamstatic.com/', 'https://shared.akamai.steamstatic.com/') : undefined;
  const sources = keySection
    ? [primary, extra, steam, alternate, logo, image]
    : [primary, logo, image, cardArtwork(brandKey ?? ''), gameArtwork(subtitle || title), extra, merchant];
  const source = sources.find((url): url is string => !!url && !failed.includes(url));
  const operator = art === 1 && source === logo;
  const localBrand = source?.startsWith('/art/brand/');
  const contain = (!!source && (source === extra || source === merchant || source === alternate || source === steam)) || operator || source?.includes('steamstatic.com/steam/apps/') || (fit === 'contain' && !localBrand);
  const color = hues[Array.from(brandKey || title).reduce((n, c) => (n * 31 + c.charCodeAt(0)) & 255, 0) % hues.length];
  return (
    <span
      className={`patron-art relative block h-full w-full overflow-hidden ${className}`}
      aria-hidden={alt ? undefined : true}
      role={alt ? 'img' : undefined}
      aria-label={alt || undefined}
      style={{ containerType: 'inline-size', backgroundColor: operator ? '#fff' : source ? 'rgb(var(--surface-2))' : color }}
    >
      {source && (source === steam || source === alternate) && resolved?.family && (
        <span className="absolute bottom-1 start-1 z-10 rounded bg-black/80 px-2 py-1 text-xs text-white">صورة اللعبة الأساسية</span>
      )}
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
        <StoreIllustration title={title} label={(brandKey || '') + ' ' + (subtitle || title)}
          icon={cardSection ? iconDomains.get(brandKey || '') : undefined}
          game={keySection || kind === 'games' || (!cardSection && art === 0)} />
      )}
    </span>
  );
}
