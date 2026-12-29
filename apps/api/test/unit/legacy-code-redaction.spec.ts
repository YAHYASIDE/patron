import { LegacyCodeRedactionService, plainCodesIn, REDACT_KEY } from '../../src/modules/providers/legacy-code-redaction.service';

describe('LegacyCodeRedactionService', () => {
  describe('plainCodesIn', () => {
    it('finds FoxReload pin/serial and the older FazerCards codes list, trimmed', () => {
      expect(plainCodesIn({ pin: ' PIN-1 ', serial: 'SER-1', order_id: 'f-1' })).toEqual([
        { resultType: 'code', value: 'PIN-1' },
        { resultType: 'serial', value: 'SER-1' },
      ]);
      expect(plainCodesIn({ codes: ['A', { code: 'B', serial: 'S' }, { pin: 'C' }, '  '] })).toEqual([
        { resultType: 'code', value: 'A' },
        { resultType: 'code', value: 'B' },
        { resultType: 'serial', value: 'S' },
        { resultType: 'code', value: 'C' },
      ]);
    });

    it('ignores replies without codes', () => {
      for (const body of [null, undefined, 'x', [], { order_id: '1' }, { pin: '' }, { codes: 'not-a-list' }]) {
        expect(plainCodesIn(body)).toEqual([]);
      }
    });
  });

  describe('a batch', () => {
    let prisma: any;
    let tx: any;
    let service: LegacyCodeRedactionService;
    const crypto = { encrypt: jest.fn((v: string) => `enc(${v})`), decrypt: jest.fn((v: string) => v.replace(/^enc\((.*)\)$/, '$1')) };

    beforeEach(() => {
      tx = {
        providerCall: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: 'c1', orderItemId: 'i1', providerId: 'fox', responseBody: { order_id: 'f-1', pin: 'DELIVERED-PIN', serial: 'LOST-SERIAL' },
          }),
        },
        orderResult: { findMany: jest.fn().mockResolvedValue([{ valueEnc: 'enc(DELIVERED-PIN)' }, { valueEnc: 'broken' }]) },
        supplierHeldResult: {
          createMany: jest.fn().mockResolvedValue({ count: 1 }),
          // ما حُفظ فعلًا لهذا السطر بعد الإدراج (يُتحقق منه قبل الحذف)
          findMany: jest.fn().mockResolvedValue([{ position: 1, valueEnc: 'enc(LOST-SERIAL)' }]),
        },
        $executeRaw: jest.fn().mockResolvedValue(1),
      };
      prisma = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: 'c1', orderItemId: 'i1', providerId: 'fox' }]),
        $transaction: jest.fn((cb: any) => cb(tx)),
        systemSetting: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn().mockResolvedValue({}) },
      };
      crypto.decrypt.mockImplementation((v: string) => {
        if (v === 'broken') throw new Error('bad');
        return v.replace(/^enc\((.*)\)$/, '$1');
      });
      service = new LegacyCodeRedactionService(prisma, crypto as any);
    });

    it('keeps every code not already delivered as an encrypted held result, then strips the plain text', async () => {
      expect(await service.batch()).toEqual({ rows: 1, held: 1, skipped: 0 });

      const held = tx.supplierHeldResult.createMany.mock.calls[0][0];
      expect(held).toEqual({
        skipDuplicates: true,
        // مرجع فريد لسطر السجل، والموضع موضع الرمز في السطر
        data: [expect.objectContaining({
          orderItemId: 'i1', providerId: 'fox', providerRef: 'legacy:c1', reason: 'legacy_log', resultType: 'serial', valueEnc: 'enc(LOST-SERIAL)', position: 1,
        })],
      });
      // النسخ قبل الحذف، في المعاملة نفسها
      expect(tx.supplierHeldResult.createMany.mock.invocationCallOrder[0]).toBeLessThan(tx.$executeRaw.mock.invocationCallOrder[0]);
      expect(tx.$executeRaw.mock.calls[0].join(' ')).toContain(`"responseBody" - 'pin' - 'serial' - 'codes'`);
    });

    it('only strips when every code was already delivered', async () => {
      tx.providerCall.findUniqueOrThrow.mockResolvedValue({ id: 'c1', orderItemId: 'i1', providerId: 'fox', responseBody: { pin: 'DELIVERED-PIN' } });
      expect(await service.batch()).toEqual({ rows: 1, held: 0, skipped: 0 });
      expect(tx.supplierHeldResult.createMany).not.toHaveBeenCalled();
      expect(tx.$executeRaw).toHaveBeenCalled();
    });

    it('never strips a row when not every missing code could be kept, rolls the copy back, and does not pick it again this run', async () => {
      tx.supplierHeldResult.createMany.mockResolvedValue({ count: 0 });
      // موضع الرمز مشغول برمز آخر: لم يُحفظ هذا الرمز
      tx.supplierHeldResult.findMany.mockResolvedValue([{ position: 1, valueEnc: 'enc(OTHER)' }]);
      expect(await service.batch()).toEqual({ rows: 0, held: 0, skipped: 1 });
      expect(tx.$executeRaw).not.toHaveBeenCalled();
      // الإلغاء برمي خطأ داخل المعاملة، فلا يبقى نسخ ناقص
      await expect(prisma.$transaction.mock.results[0].value).rejects.toThrow();
      await service.batch();
      expect(prisma.$queryRaw.mock.calls[1].slice(1)).toContainEqual(['c1']);
    });

    it('a row kept by an earlier partial run is redacted on the next run (idempotent)', async () => {
      // الإدراج لا يضيف شيئًا (موجود من قبل)، والموجود هو الرمز نفسه
      tx.supplierHeldResult.createMany.mockResolvedValue({ count: 0 });
      expect(await service.batch()).toEqual({ rows: 1, held: 0, skipped: 0 });
      expect(tx.$executeRaw).toHaveBeenCalled();
    });

    it('does not record the marker while a row is left unredacted, so the next run retries it', async () => {
      tx.supplierHeldResult.findMany.mockResolvedValue([]);
      expect(await service.runOnce()).toEqual({ rows: 0, held: 0, skipped: 1 });
      expect(prisma.systemSetting.upsert).not.toHaveBeenCalled();

      tx.supplierHeldResult.findMany.mockResolvedValue([{ position: 1, valueEnc: 'enc(LOST-SERIAL)' }]);
      expect(await service.runOnce()).toEqual({ rows: 1, held: 1, skipped: 0 });
      expect(prisma.$queryRaw.mock.calls.at(-1).slice(1)).toContainEqual([]);
      expect(prisma.systemSetting.upsert).toHaveBeenCalledTimes(1);
    });

    it('a row without an order item keeps its codes encrypted in place, never in plain text', async () => {
      prisma.$queryRaw.mockResolvedValue([{ id: 'c2', orderItemId: null, providerId: 'fox' }]);
      tx.providerCall.findUniqueOrThrow.mockResolvedValue({
        id: 'c2', orderItemId: null, providerId: 'fox', responseBody: { txn_id: 't', pin: 'ORPHAN-PIN', codes: [{ code: 'C1', serial: 'S1' }] },
      });
      expect(await service.batch()).toEqual({ rows: 1, held: 0, skipped: 0 });
      expect(tx.supplierHeldResult.createMany).not.toHaveBeenCalled();
      const [sql, ...values] = tx.$executeRaw.mock.calls[0];
      expect(sql.join('?')).toContain(`'codesEnc'`);
      expect(values).toContain(`enc(${JSON.stringify({ pin: 'ORPHAN-PIN', codes: [{ code: 'C1', serial: 'S1' }] })})`);
      // لا نص ظاهر للرمز إلا داخل المشفّر
      expect(JSON.stringify(values.filter((v: unknown) => !(typeof v === 'string' && v.startsWith('enc('))))).not.toContain('ORPHAN-PIN');
      // السطور بلا بند تُختار أيضًا
      expect(prisma.$queryRaw.mock.calls[0][0].join('?')).not.toContain('"orderItemId" IS NOT NULL');
    });

    it('a numeric pin is a code too: kept as a held result, not dropped', () => {
      expect(plainCodesIn({ pin: 123456789 })).toEqual([{ resultType: 'code', value: '123456789' }]);
    });

    it('tells the owner once how many legacy codes were kept, never the codes', async () => {
      const staff = { notify: jest.fn().mockResolvedValue(null) };
      service = new LegacyCodeRedactionService(prisma, crypto as any, staff as any);
      await service.runOnce();
      expect(staff.notify).toHaveBeenCalledTimes(1);
      expect(staff.notify.mock.calls[0][0]).toMatchObject({ type: 'supplier.legacy_codes_held', dedupeKey: REDACT_KEY, data: { held: 1 } });
      expect(JSON.stringify(staff.notify.mock.calls)).not.toContain('LOST-SERIAL');
    });

    it('runs once: stops when the marker exists, records it when done', async () => {
      prisma.systemSetting.findUnique.mockResolvedValueOnce({ key: REDACT_KEY });
      expect(await service.runOnce()).toBeNull();
      expect(prisma.$queryRaw).not.toHaveBeenCalled();

      expect(await service.runOnce()).toEqual({ rows: 1, held: 1, skipped: 0 });
      expect(prisma.systemSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: REDACT_KEY } }));
    });

    it('does not start under tests', () => {
      const spy = jest.spyOn(global, 'setTimeout');
      service.onApplicationBootstrap();
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });
  });
});
