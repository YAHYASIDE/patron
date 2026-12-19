import {
  excludeReason, fieldsProblem, gameSlugFor, gameSpec, goneAllowed, goneDecisions, groupKeyOf, inputSchemaOf, linkCap, mruPrice, planGroup,
  schemaSignature, topupNames, topupSell, topupSku, GONE_FLAG, LINK_GONE_KEY,
  type CrawledTopup, type GoneProduct, type MergeCandidate, type PlanContext, type SnapshotOffer,
} from '../../src/modules/providers/supplier-topups';
import { fieldOptions, rawFreeRange, rawManual, topupField } from '../../src/modules/providers/adapters/topup-fields';
import { nameTokens } from '../../src/modules/providers/supplier-match';

const BE = 'prov-be';
const FZ = 'prov-fz';
const SUPPLIERS = new Set([BE, FZ]);

const crawled = (o: Partial<CrawledTopup> = {}): CrawledTopup => ({
  categoryName: 'PUBG Mobile', name: '60 UC', region: null, price: 0.9, inStock: true, manual: false, freeRange: false,
  fields: [{ key: 'player_id', required: true }], ...o,
});

/** عرض واحد عند مورّد كما يقرؤه المخطِّط من اللقطة. */
const offer = (supplier: 'bulkepin' | 'fazercards', o: Partial<SnapshotOffer> = {}): SnapshotOffer => {
  const category = o.category ?? 'pubg_mobile';
  const off = o.offer ?? '60_uc';
  return {
    providerId: supplier === 'bulkepin' ? BE : FZ,
    supplier,
    providerSku: supplier === 'bulkepin' ? `topups:${category}:${off}` : `tu:${category}:${off}`,
    groupKey: groupKeyOf(category, off),
    category, offer: off, categoryName: 'PUBG Mobile', name: '60 UC', region: null,
    price: supplier === 'bulkepin' ? 0.9 : 0.8995, inStock: true,
    fields: [{ key: 'player_id', required: true }], excludeReason: null, ...o,
  };
};

const context = (o: Partial<PlanContext> = {}): PlanContext => ({
  linked: new Map(), deleted: new Set(), bfSkus: new Map(), productProviders: new Map(), candidates: new Map(), claimed: new Set(), ...o,
});

describe('supplier top-ups: exclusions', () => {
  it('accepts a plain direct top-up with a player id', () => {
    expect(excludeReason(crawled())).toBeNull();
  });

  it('refuses offers asking for an email or a password, even optional ones', () => {
    expect(excludeReason(crawled({ fields: [{ key: 'email', required: true }, { key: 'password', required: true }] }))).toBe('credentials');
    expect(excludeReason(crawled({ fields: [{ key: 'player_id', required: true }, { key: 'pass', label: 'Password', required: false }] }))).toBe('credentials');
  });

  it('refuses recipient fields we do not fill, but accepts Bulk Epin aliases', () => {
    expect(excludeReason(crawled({ fields: [{ key: 'tiktok_user_id', required: true }] }))).toBe('unsupported_field');
    expect(excludeReason(crawled({ fields: [{ key: 'user_id', required: true }, { key: 'character_name', required: true }] }))).toBe('unsupported_field');
    expect(excludeReason(crawled({ fields: [{ key: 'bigo_id', required: true }] }))).toBeNull();
    expect(excludeReason(crawled({ fields: [{ key: 'riot_id', required: true }] }))).toBeNull();
    // اختياري لا نملؤه: لا يُطلب من الزبون ولا يمنع
    expect(excludeReason(crawled({ fields: [{ key: 'player_id', required: true }, { key: 'nickname', required: false }] }))).toBeNull();
  });

  it('refuses a server to choose with no option list, and accepts it with options or as a typed zone id', () => {
    expect(excludeReason(crawled({ fields: [{ key: 'player_id', required: true }, { key: 'server', required: true }] }))).toBe('server_no_options');
    expect(excludeReason(crawled({ fields: [{ key: 'player_id', required: true }, { key: 'server_id', type: 'select', required: true }] }))).toBe('server_no_options');
    expect(excludeReason(crawled({
      fields: [{ key: 'player_id', required: true }, { key: 'server', required: true, options: [{ value: 'asia' }, { value: 'europe' }] }],
    }))).toBeNull();
    expect(excludeReason(crawled({ fields: [{ key: 'player_id', required: true }, { key: 'zone_id', required: true }] }))).toBeNull();
  });

  it('refuses manual delivery and free-range amounts', () => {
    expect(excludeReason(crawled({ manual: true }))).toBe('manual');
    expect(excludeReason(crawled({ name: '60 UC (manual)' }))).toBe('manual');
    expect(excludeReason(crawled({ freeRange: true }))).toBe('free_range');
    expect(excludeReason(crawled({ name: 'Custom amount' }))).toBe('free_range');
  });

  it('never touches Mauritanian operators or airtime', () => {
    expect(excludeReason(crawled({ categoryName: 'Mauritel Mauritania', name: '100 MRU' }))).toBe('mauritania');
    expect(excludeReason(crawled({ categoryName: 'Chinguitel', name: 'Airtime 200' }))).toBe('mauritania');
    expect(excludeReason(crawled({ region: 'MR' }))).toBe('mauritania');
  });

  it('applies the existing excluded words, stock and the price window', () => {
    expect(excludeReason(crawled({ categoryName: 'Binance gift', name: '10 USDT' }))).toBe('excluded_word');
    expect(excludeReason(crawled({ inStock: false }))).toBe('out_of_stock');
    expect(excludeReason(crawled({ price: null }))).toBe('out_of_stock');
    expect(excludeReason(crawled({ price: 0.1 }))).toBe('too_cheap');
    expect(excludeReason(crawled({ price: 0.11 }))).toBeNull();
    expect(excludeReason(crawled({ price: 200 }))).toBeNull();
    expect(excludeReason(crawled({ price: 200.01 }))).toBe('too_dear');
  });

  it('fieldsProblem passes when nothing is required', () => {
    expect(fieldsProblem([])).toBeNull();
  });
});

describe('supplier top-ups: raw supplier fields', () => {
  it('reads option lists in their usual shapes', () => {
    expect(fieldOptions({ options: ['Asia', 'Europe'] })).toEqual([{ value: 'Asia' }, { value: 'Europe' }]);
    expect(fieldOptions({ values: [{ value: 'os_asia', label: 'Asia' }, { id: 2, name: 'EU' }] })).toEqual([
      { value: 'os_asia', label: 'Asia' }, { value: '2', label: 'EU' },
    ]);
    expect(fieldOptions({ choices: { os_usa: 'America' } })).toEqual([{ value: 'os_usa', label: 'America' }]);
    expect(fieldOptions({})).toBeUndefined();
  });

  it('turns a raw field into a TopupField (FazerCards: required unless told otherwise)', () => {
    expect(topupField({ key: 'server', label: 'Server', type: 'select', options: ['a'] }, true))
      .toEqual({ key: 'server', label: 'Server', type: 'select', required: true, options: [{ value: 'a' }] });
    expect(topupField({ key: 'note', required: false }, true)).toEqual({ key: 'note', required: false });
    expect(topupField({ label: 'no key' }, true)).toBeNull();
  });

  it('spots manual delivery and free amounts only when the supplier says so', () => {
    expect(rawManual({ delivery: 'manual' })).toBe(true);
    expect(rawManual({ is_manual: true })).toBe(true);
    expect(rawManual({ delivery: 'instant' })).toBe(false);
    expect(rawFreeRange({ min_amount: 1, max_amount: 100 })).toBe(true);
    expect(rawFreeRange({ min_order_quantity: 1 })).toBe(false);
  });
});

describe('supplier top-ups: game inputs', () => {
  it('builds the game input schema from required fields, server options as a select', () => {
    const schema = inputSchemaOf([
      { key: 'player_id', required: true },
      { key: 'server', required: true, options: [{ value: 'os_asia', label: 'Asia' }] },
      { key: 'nickname', required: false },
    ]);
    expect(schema).toHaveLength(2);
    expect(schema[0]).toMatchObject({ key: 'player_id', labelAr: 'معرّف اللاعب (ID)', type: 'text', required: true, sensitive: false });
    expect(new RegExp(schema[0].regex!).test('5123456789')).toBe(true);
    expect(schema[1]).toEqual({
      key: 'server', labelAr: 'الخادم', labelEn: 'Server', type: 'select', required: true, sensitive: false,
      options: [{ value: 'os_asia', labelAr: 'Asia', labelEn: 'Asia' }],
    });
  });

  it('gives a riot id a name#tag check', () => {
    const [riot] = inputSchemaOf([{ key: 'riot_id', required: true }]);
    expect(new RegExp(riot.regex!).test('Player One#EUW')).toBe(true);
    expect(new RegExp(riot.regex!).test('PlayerOne')).toBe(false);
  });

  it('signs field sets by role: account ids are one role, the server keeps its options', () => {
    expect(schemaSignature(inputSchemaOf([{ key: 'user_id', required: true }]))).toBe(schemaSignature([{ key: 'player_id', required: true }]));
    expect(schemaSignature([{ key: 'player_id' }, { key: 'zone_id' }])).toBe('account,server');
    expect(schemaSignature([{ key: 'player_id' }, { key: 'server', options: [{ value: 'b' }, { value: 'a' }] }])).toBe('account,server[a|b]');
    expect(schemaSignature([{ key: 'role_id' }])).not.toBe(schemaSignature([{ key: 'player_id' }]));
  });

  it('reuses a brand game only with the same fields, else splits into a suffixed game', () => {
    const spec = gameSpec('pubg_mobile', 'PUBG Mobile (Global)');
    expect(spec).toMatchObject({ baseSlug: 'sup-pubg-mobile', nameAr: 'ببجي موبايل', artSlug: 'sup-pubg-mobile' });
    expect(gameSlugFor(spec, 'account', new Map())).toBe('sup-pubg-mobile');
    expect(gameSlugFor(spec, 'account', new Map([['sup-pubg-mobile', 'account']]))).toBe('sup-pubg-mobile');
    const other = gameSlugFor(spec, 'account,server', new Map([['sup-pubg-mobile', 'account']]));
    expect(other).toMatch(/^sup-pubg-mobile-[0-9a-f]{6}$/);
    // لعبة محذوفة لا تُستعمل
    expect(gameSlugFor(spec, 'account', new Map([['sup-pubg-mobile', null]]))).toMatch(/^sup-pubg-mobile-/);
  });

  it('gives a brand regional category its own bf- game with the region in Arabic, and unknown brands a bf- game', () => {
    expect(gameSpec('mlbb_id', 'Mobile Legends (Indonesia)')).toMatchObject({
      baseSlug: 'bf-mlbb-id', nameAr: 'موبايل ليجندز (إندونيسيا)', nameEn: 'Mobile Legends (Indonesia)', artSlug: 'sup-mobile-legends',
    });
    expect(gameSpec('8_ball_pool', '8 Ball Pool')).toMatchObject({ baseSlug: 'bf-8-ball-pool', nameAr: '8 Ball Pool', brand: null, artSlug: null });
  });

  it('names products «شحن <اللعبة> – <القيمة>», Arabic first', () => {
    const spec = gameSpec('pubg_mobile', 'PUBG Mobile');
    expect(topupNames(spec, 'PUBG Mobile', '60 UC')).toEqual({ nameAr: 'شحن ببجي موبايل – 60 شدة', nameEn: 'PUBG Mobile top-up – 60 UC' });
    const pool = gameSpec('8_ball_pool', '8 Ball Pool');
    expect(topupNames(pool, '8 Ball Pool', '20 000 Coins').nameAr).toBe('شحن 8 Ball Pool – 20000 عملة');
    expect(topupNames(pool, '8 Ball Pool', '8 Ball Pool - Golden Spin').nameAr).toBe('شحن 8 Ball Pool – Golden Spin');
  });
});

describe('supplier top-ups: pricing', () => {
  it('sells at the cheapest cost × 1.10 rounded up to the cent', () => {
    expect(topupSell(0.7294)).toBe(0.81);
    expect(topupSell(10)).toBe(11);
    expect(topupSell(1.4589)).toBe(1.61);
  });

  it('rounds the ouguiya price up to a whole ouguiya', () => {
    expect(mruPrice(1.1, 39.8, 1)).toBe(44);
    expect(mruPrice(0.12, 39.8, 1)).toBe(5);
    expect(mruPrice(1, undefined, 1)).toBeNull();
  });

  it('caps each link below the sell price, and refuses a link that would sell at a loss', () => {
    expect(linkCap(10, 11)).toBe(10.3);
    expect(linkCap(10.9, 11)).toBe(10.99);
    expect(linkCap(11, 11)).toBeNull();
  });

  it('keeps the sku stable per category:offer', () => {
    expect(topupSku('pubg_mobile', '60_uc')).toBe(topupSku('pubg_mobile', '60_uc'));
    expect(topupSku('pubg_mobile', '60_uc')).toMatch(/^BF-TU-[0-9A-F]{10}$/);
    expect(topupSku('pubg_mobile', '60_uc')).not.toBe(topupSku('pubg_mobile', '325_uc'));
  });
});

describe('supplier top-ups: grouping and plans', () => {
  it('joins the two suppliers on the same category:offer', () => {
    expect(offer('bulkepin').groupKey).toBe(offer('fazercards').groupKey);
    expect(groupKeyOf('a:b', 'c')).toBe('bf:tu:a%3Ab:c');
  });

  it('creates one product linked to both suppliers, priced from the cheapest', () => {
    const plan = planGroup([offer('bulkepin'), offer('fazercards')], context(), SUPPLIERS);
    expect(plan.kind).toBe('create');
    if (plan.kind !== 'create') return;
    expect(plan.cost).toBe(0.8995);
    expect(plan.sell).toBe(0.99);
    expect(plan.sku).toBe(topupSku('pubg_mobile', '60_uc'));
    expect(plan.links).toEqual([
      { providerId: FZ, providerSku: 'tu:pubg_mobile:60_uc', cost: 0.8995, providerCost: 0.93, priority: 0 },
      { providerId: BE, providerSku: 'topups:pubg_mobile:60_uc', cost: 0.9, providerCost: 0.93, priority: 1 },
    ]);
  });

  it('links only the supplier whose offer is valid', () => {
    const plan = planGroup([offer('bulkepin', { excludeReason: 'out_of_stock', inStock: false }), offer('fazercards')], context(), SUPPLIERS);
    expect(plan.kind === 'create' && plan.links.map((l) => l.providerId)).toEqual([FZ]);
  });

  it('adds nothing for a group with no valid offer, and reports why', () => {
    const plan = planGroup([offer('bulkepin', { excludeReason: 'credentials' }), offer('fazercards', { excludeReason: 'credentials' })], context(), SUPPLIERS);
    expect(plan).toEqual({ kind: 'excluded', reasons: ['credentials'] });
  });

  it('a second run creates nothing: the sku and links already exist', () => {
    const sku = topupSku('pubg_mobile', '60_uc');
    const ctx = context({
      bfSkus: new Map([[sku, { id: 'p1', deleted: false }]]),
      linked: new Map([[`${BE}|topups:pubg_mobile:60_uc`, 'p1'], [`${FZ}|tu:pubg_mobile:60_uc`, 'p1']]),
      productProviders: new Map([['p1', new Set([BE, FZ])]]),
    });
    expect(planGroup([offer('bulkepin'), offer('fazercards')], ctx, SUPPLIERS)).toEqual({ kind: 'existing', productId: 'p1', addLinks: [] });
  });

  it('adds the missing supplier link to our existing product', () => {
    const ctx = context({
      bfSkus: new Map([[topupSku('pubg_mobile', '60_uc'), { id: 'p1', deleted: false }]]),
      linked: new Map([[`${BE}|topups:pubg_mobile:60_uc`, 'p1']]),
      productProviders: new Map([['p1', new Set([BE])]]),
    });
    expect(planGroup([offer('bulkepin'), offer('fazercards')], ctx, SUPPLIERS))
      .toEqual({ kind: 'existing', productId: 'p1', addLinks: [{ providerId: FZ, providerSku: 'tu:pubg_mobile:60_uc', cost: 0.8995 }] });
  });

  it('never recreates a product the owner deleted', () => {
    const ctx = context({ bfSkus: new Map([[topupSku('pubg_mobile', '60_uc'), { id: 'p1', deleted: true }]]) });
    expect(planGroup([offer('bulkepin'), offer('fazercards')], ctx, SUPPLIERS)).toEqual({ kind: 'deleted', productId: 'p1' });
    const linkedToDeleted = context({ linked: new Map([[`${BE}|topups:pubg_mobile:60_uc`, 'gd1']]), deleted: new Set(['gd1']) });
    expect(planGroup([offer('bulkepin'), offer('fazercards')], linkedToDeleted, SUPPLIERS)).toEqual({ kind: 'deleted', productId: 'gd1' });
  });

  it('skips the dearer supplier whose fields the chosen game cannot fill', () => {
    const plan = planGroup([
      offer('bulkepin', { price: 0.95 }),
      offer('fazercards', { fields: [{ key: 'role_id', required: true }] }),
    ], context(), SUPPLIERS);
    expect(plan.kind === 'create' && plan.links.map((l) => l.providerId)).toEqual([BE]);
    expect(plan.kind === 'create' && plan.cost).toBe(0.95);
  });
});

describe('supplier top-ups: merging into a GamesDrop product', () => {
  const candidate = (o: Partial<MergeCandidate> = {}): MergeCandidate => ({
    id: 'gd-60', tokens: nameTokens('PUBG Mobile 60 UC', [], 'ours'), inputKeys: ['player_id'], providers: new Set(['prov-gd']), ...o,
  });
  const withCandidates = (...cs: MergeCandidate[]) => context({ candidates: new Map([['60', cs]]) });

  it('adds both links to the matching product without a new product or price', () => {
    const plan = planGroup([offer('bulkepin'), offer('fazercards')], withCandidates(candidate()), SUPPLIERS);
    expect(plan).toEqual({
      kind: 'merge', productId: 'gd-60',
      addLinks: [{ providerId: FZ, providerSku: 'tu:pubg_mobile:60_uc', cost: 0.8995 }, { providerId: BE, providerSku: 'topups:pubg_mobile:60_uc', cost: 0.9 }],
    });
    expect(plan).not.toHaveProperty('sell');
  });

  it('does not merge when the match is ambiguous, the fields differ, or a word differs', () => {
    expect(planGroup([offer('bulkepin')], withCandidates(candidate(), candidate({ id: 'gd-60b' })), SUPPLIERS).kind).toBe('create');
    const needsServer = [offer('bulkepin', { fields: [{ key: 'player_id', required: true }, { key: 'zone_id', required: true }] })];
    expect(planGroup(needsServer, withCandidates(candidate()), SUPPLIERS).kind).toBe('create');
    const lite = candidate({ tokens: nameTokens('PUBG Mobile Lite 60 UC', [], 'ours') });
    expect(planGroup([offer('bulkepin')], withCandidates(lite), SUPPLIERS).kind).toBe('create');
  });

  it('does not merge into a product already linked to one of the new suppliers, or claimed in this run', () => {
    expect(planGroup([offer('bulkepin')], withCandidates(candidate({ providers: new Set(['prov-gd', BE]) })), SUPPLIERS).kind).toBe('create');
    const ctx = withCandidates(candidate());
    ctx.claimed.add('gd-60');
    expect(planGroup([offer('bulkepin')], ctx, SUPPLIERS).kind).toBe('create');
  });
});

describe('supplier top-ups: gone and back', () => {
  const product = (o: Partial<GoneProduct> = {}): GoneProduct => ({
    id: 'p1', isActive: true, metadata: { supplierTopup: {} },
    links: [
      { id: 'l-be', providerId: BE, providerSku: 'topups:a:b', isActive: true, seen: 'seen' },
      { id: 'l-fz', providerId: FZ, providerSku: 'tu:a:b', isActive: true, seen: 'seen' },
    ],
    ...o,
  });

  it('trusts only a complete crawl of at least 80% of the previous one', () => {
    expect(goneAllowed(false, 1000, 1000)).toBe(false);
    expect(goneAllowed(true, 1000, 799)).toBe(false);
    expect(goneAllowed(true, 1000, 800)).toBe(true);
    expect(goneAllowed(true, null, 4600)).toBe(true);
    expect(goneAllowed(true, 1000, 0)).toBe(false);
  });

  it('an incomplete crawl hides nothing (links stay unknown)', () => {
    const d = goneDecisions([product({ links: product().links.map((l) => ({ ...l, seen: 'unknown' as const })) })]);
    expect(d).toEqual({ disable: [], enable: [], hide: [], show: [], backLocked: [] });
  });

  it('gone everywhere: both links stop and the product hides', () => {
    const d = goneDecisions([product({ links: product().links.map((l) => ({ ...l, seen: 'gone' as const })) })]);
    expect(d.disable.map((x) => x.linkId)).toEqual(['l-be', 'l-fz']);
    expect(d.hide).toEqual(['p1']);
  });

  it('gone at one supplier only: its link stops, the product stays', () => {
    const d = goneDecisions([product({ links: [{ ...product().links[0], seen: 'gone' }, product().links[1]] })]);
    expect(d.disable.map((x) => x.linkId)).toEqual(['l-be']);
    expect(d.hide).toEqual([]);
  });

  it('back: our stopped link comes back and the product shows again', () => {
    const d = goneDecisions([product({
      isActive: false,
      metadata: { [GONE_FLAG]: { at: 'x' }, [LINK_GONE_KEY]: { [BE]: { at: 'x' }, [FZ]: { at: 'x' } } },
      links: product().links.map((l) => ({ ...l, isActive: false })),
    })]);
    expect(d.enable.map((x) => x.linkId)).toEqual(['l-be', 'l-fz']);
    expect(d.show).toEqual(['p1']);
  });

  it('never re-enables a link the owner switched off', () => {
    const d = goneDecisions([product({
      isActive: false, metadata: { [GONE_FLAG]: { at: 'x' }, [LINK_GONE_KEY]: { [FZ]: { at: 'x' } } },
      links: product().links.map((l) => ({ ...l, isActive: false })),
    })]);
    expect(d.enable.map((x) => x.linkId)).toEqual(['l-fz']);
  });

  it('an owner-hidden product never comes back and is never flagged', () => {
    const hiddenByOwner = product({ isActive: false, metadata: { supplierTopup: {} }, links: product().links.map((l) => ({ ...l, seen: 'gone' as const })) });
    expect(goneDecisions([hiddenByOwner]).hide).toEqual([]);
    const ownerFlag = product({
      isActive: false, metadata: { ownerHidden: true, [GONE_FLAG]: { at: 'x' }, [LINK_GONE_KEY]: { [BE]: {} } },
      links: [{ ...product().links[0], isActive: false }],
    });
    const d = goneDecisions([ownerFlag]);
    expect(d.show).toEqual([]);
    expect(d.hide).toEqual([]);
  });

  it('a price-locked product stays hidden when back (marked returned for the owner)', () => {
    const locked = product({
      isActive: false, metadata: { priceLocked: { at: 'x', by: null }, [GONE_FLAG]: { at: 'x' }, [LINK_GONE_KEY]: { [BE]: {} } },
      links: [{ ...product().links[0], isActive: false }],
    });
    const d = goneDecisions([locked]);
    expect(d.show).toEqual([]);
    expect(d.backLocked).toEqual(['p1']);
  });

  it('a merged GamesDrop product keeps selling through GamesDrop when the new suppliers lose the offer', () => {
    const merged = product({
      metadata: {},
      links: [
        { id: 'l-gd', providerId: 'prov-gd', providerSku: '123', isActive: true, seen: 'unknown' },
        { ...product().links[0], seen: 'gone' },
      ],
    });
    const d = goneDecisions([merged]);
    expect(d.disable.map((x) => x.linkId)).toEqual(['l-be']);
    expect(d.hide).toEqual([]);
  });
});
