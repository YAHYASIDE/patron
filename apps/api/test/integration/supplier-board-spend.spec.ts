import { PrismaService } from '../../src/common/prisma/prisma.service';
import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { SupplierBoardService } from '../../src/modules/providers/supplier-board.service';
import { STAFF_CLOSED_CODE } from '../../src/modules/providers/adapters/provider-adapter.interface';
import { CLOSED_STAFF_DELIVERED_CODE, RELEASED_CODE } from '../../src/modules/providers/supplier-order';

/**
 * «صرف اليوم» في لوحة المورّدين يساوي ما يحسبه حد الصرف اليومي في المحرّك (spentToday): نداء شراء ناجح
 * أُغلق بـ«غير موجود» أو بإغلاق الموظف لا يُحسب صرفًا، والتسليم اليدوي مع الإغلاق يُحسب (قد يكون المورّد نفّذه).
 */
describe('Supplier board spend matches the engine daily limit (Postgres)', () => {
  let prisma: PrismaService;
  let providerId: string;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  });
  afterAll(() => prisma.$disconnect());

  beforeEach(async () => {
    providerId = (await prisma.provider.create({
      data: { code: `spend-${Date.now()}`, name: 'Spend', baseUrl: 'https://provider.test', apiKeyEnc: 'x' },
    })).id;
    const call = (cost: number, errorCode: string | null, success = true) => ({
      providerId, endpoint: 'fulfil', success, errorCode, requestBody: { maxUnitCost: cost, quantity: 1 }, responseBody: { unitPrice: cost },
    });
    await prisma.providerCall.createMany({
      data: [
        call(5, null),
        call(3, CLOSED_STAFF_DELIVERED_CODE),
        // نداءات ناجحة أُغلقت دون صرف: «غير موجود» وإغلاق الموظف بعد تأكيد المورّد
        call(7, RELEASED_CODE),
        call(11, STAFF_CLOSED_CODE),
        call(13, 'rejected', false),
      ],
    });
  });

  it('counts the same calls as ProviderEngine.spentToday', async () => {
    const engine = new ProviderEngine(prisma, {} as any, {} as any, {} as any, {} as any);
    const board = new SupplierBoardService(prisma, {} as any);

    const card = (await board.board()).find((r) => r.id === providerId)!;
    const engineSpent = await engine.spentToday(providerId);

    expect(engineSpent).toBe(8);
    expect(card.spentToday).toBe(engineSpent);
    // صرف 7 و30 يومًا في صفحة المورّد بالشرط نفسه
    const stats = await (board as any).callStats(providerId);
    expect(stats.days7.spend).toBe(8);
    expect(stats.days30.spend).toBe(8);
  });
});
