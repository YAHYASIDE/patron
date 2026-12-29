import { createHmac } from 'crypto';

import { AuditService } from '../../src/common/audit/audit.service';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { StaffNotificationsService } from '../../src/modules/staff-notifications/staff-notifications.service';
import { DEFAULT_WELCOME, intentOf, NO_ACCOUNT_REPLY } from '../../src/modules/whatsapp/whatsapp-reply';
import { WhatsappService } from '../../src/modules/whatsapp/whatsapp.service';

const SECRET = 'app-secret';
const PHONE_ID = '1111111';
const ENV: Record<string, string> = {
  'whatsapp.accessToken': 'token',
  'whatsapp.phoneNumberId': PHONE_ID,
  'whatsapp.appSecret': SECRET,
  'whatsapp.verifyToken': 'verify-me',
  'whatsapp.apiVersion': 'v27.0',
};

/** الرد الآلي على واتساب: مطفأ افتراضيًا، موقَّع من Meta، ولا يرى أحد طلبات غيره. */
describe('WhatsApp auto reply', () => {
  let prisma: PrismaService;
  let service: WhatsappService;
  let env: Record<string, string>;
  let fetchMock: jest.SpyInstance;
  let ownerId: string;
  let seq = 0;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  });
  afterAll(() => prisma.$disconnect());

  beforeEach(async () => {
    env = { ...ENV };
    service = new WhatsappService(
      prisma,
      { get: (k: string) => env[k] } as any,
      new AuditService(prisma),
      new StaffNotificationsService(prisma),
    );
    fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200 } as Response);
    await prisma.currency.create({
      data: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true },
    });
    ownerId = (await prisma.user.create({ data: { email: 'owner@shop.test', fullName: 'المالك' } })).id;
  });
  afterEach(() => fetchMock.mockRestore());

  const enable = async (monthlyCap = 1000) => {
    await prisma.systemSetting.create({
      data: { key: 'shop.support_whatsapp', value: '+22233000000', group: 'shop' },
    });
    await service.save({ enabled: true, welcome: DEFAULT_WELCOME, monthlyCap }, ownerId);
  };

  const message = (text: string, from = '22222000001', over: Record<string, unknown> = {}) => ({
    id: `wamid.${++seq}`,
    from,
    type: 'text',
    text: { body: text },
    timestamp: String(Math.floor(Date.now() / 1000)),
    ...over,
  });
  const deliver = (messages: unknown[], phoneId = PHONE_ID) => {
    const body = {
      entry: [
        { changes: [{ field: 'messages', value: { metadata: { phone_number_id: phoneId }, messages } }] },
      ],
    };
    const raw = Buffer.from(JSON.stringify(body));
    const signature = `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}`;
    return service.receive(raw, signature, body);
  };
  const sent = () => fetchMock.mock.calls.map((c) => JSON.parse((c[1] as RequestInit).body as string));
  const lastText = (): string => sent().at(-1).text.body;

  const customer = async (phone: string, orderNumber: string, verified = true) => {
    const user = await prisma.user.create({
      data: { phone, fullName: 'زبون', phoneVerifiedAt: verified ? new Date() : null },
    });
    await prisma.order.create({
      data: {
        orderNumber,
        userId: user.id,
        status: 'COMPLETED',
        subtotal: 1,
        total: 1,
        currency: 'USD',
        baseCurrency: 'USD',
        fxRate: 1,
        totalBase: 1,
      },
    });
  };

  it('is off by default: nothing is sent or stored', async () => {
    await expect(deliver([message('1')])).resolves.toEqual({ replied: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await prisma.inboundWebhook.count()).toBe(0);
  });

  it('rejects a bad signature and a wrong verify token', async () => {
    await expect(service.receive(Buffer.from('{}'), 'sha256=00', {})).rejects.toThrow('Invalid signature');
    await expect(service.receive(Buffer.from('{}'), undefined, {})).rejects.toThrow('Invalid signature');
    expect(service.verify('subscribe', 'verify-me', '42')).toBe('42');
    expect(() => service.verify('subscribe', 'other', '42')).toThrow();
    expect(() => service.verify('subscribe', 'verify-me', '<script>alert(1)</script>')).toThrow();
    env['whatsapp.verifyToken'] = '';
    expect(() => service.verify('subscribe', '', '42')).toThrow();
  });

  it('cannot be switched on without the server keys and a support number', async () => {
    const on = () => service.save({ enabled: true, welcome: 'أهلًا', monthlyCap: 10 }, ownerId);
    await expect(on()).rejects.toThrow('واتساب المتجر');
    env['whatsapp.accessToken'] = '';
    await expect(on()).rejects.toThrow('WHATSAPP_ACCESS_TOKEN');
    expect((await service.state()).missing).toEqual(['WHATSAPP_ACCESS_TOKEN']);
  });

  it('shows the sender their own orders only, and only for a verified number', async () => {
    await enable();
    await customer('+22222000001', 'PTN-MINE');
    await customer('+22222000002', 'PTN-OTHER');
    await customer('+22222000003', 'PTN-UNVERIFIED', false);

    await deliver([message('١')]);
    expect(lastText()).toContain('PTN-MINE');
    expect(lastText()).toContain('مكتمل');
    expect(lastText()).not.toContain('PTN-OTHER');

    await deliver([message('طلبي', '22222000003')]);
    expect(lastText()).toBe(NO_ACCOUNT_REPLY);

    await deliver([message('السلام عليكم')]);
    expect(lastText()).toBe(DEFAULT_WELCOME);
    expect(sent().at(-1).to).toBe('22222000001');
    expect(fetchMock.mock.calls[0][0]).toBe(`https://graph.facebook.com/v27.0/${PHONE_ID}/messages`);
  });

  it('hands off to a person with the support number and tells the owner once', async () => {
    await enable();
    await deliver([message('2')]);
    await deliver([message('أريد موظف')]);
    expect(lastText()).toContain('https://wa.me/22233000000');
    expect(await prisma.staffNotification.count({ where: { type: 'support.message' } })).toBe(1);
  });

  it('ignores repeats, old messages, reactions and other numbers; answers a photo with guidance', async () => {
    await enable();
    const once = message('مرحبا');
    await deliver([once]);
    await deliver([once]);
    await deliver([message('مرحبا', '22222000001', { timestamp: '1000' })]);
    await deliver([message('', '22222000001', { type: 'reaction' })]);
    await deliver([message('مرحبا')], '999');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await deliver([message('', '22222000001', { type: 'image', text: undefined })]);
    expect(lastText()).toContain('إيصال التحويل');
  });

  it('stops at 8 replies an hour for one number and at the monthly cap for all', async () => {
    await enable(10);
    for (let i = 0; i < 10; i++) await deliver([message('مرحبا')]);
    expect(fetchMock).toHaveBeenCalledTimes(8);
    for (let i = 0; i < 4; i++) await deliver([message('مرحبا', `2222200001${i}`)]);
    expect(fetchMock).toHaveBeenCalledTimes(10);
    expect(
      await prisma.staffNotification.count({ where: { dedupeKey: { startsWith: 'whatsapp.cap:' } } }),
    ).toBe(1);
  });

  it('records a refused send without counting it, and never stores the number or the text', async () => {
    await enable();
    fetchMock.mockResolvedValue({ ok: false, status: 401 } as Response);
    await expect(deliver([message('نص خاص')])).resolves.toEqual({ replied: 0 });
    const row = await prisma.inboundWebhook.findFirstOrThrow();
    expect(row).toMatchObject({ status: 'FAILED', error: 'HTTP 401' });
    expect(JSON.stringify(row)).not.toMatch(/22222000001|نص خاص/);
    expect((await service.state()).sentThisMonth).toBe(0);
  });

  it('reads the menu choices in either digit set and language', () => {
    expect(['1', '۱', 'commande', 'where is my order'].map(intentOf)).toEqual([
      'orders',
      'orders',
      'orders',
      'orders',
    ]);
    expect(['2', '٢', 'support', 'مشكلة في طلبي'].map(intentOf)).toEqual([
      'human',
      'human',
      'human',
      'human',
    ]);
    expect(intentOf('Bonjour')).toBe('welcome');
  });
});
