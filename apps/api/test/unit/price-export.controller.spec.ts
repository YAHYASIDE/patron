import { NotFoundException, StreamableFile } from '@nestjs/common';
import { Readable } from 'stream';

import { PriceExportController } from '../../src/modules/providers/price-export.controller';
import { PERMISSIONS_KEY } from '../../src/common/decorators/require-permissions.decorator';

/** تصدير أسعار الشراء: كل المسارات بصلاحية providers.read، والتنزيل يُسجَّل ويُرسل مجرى. */
describe('PriceExportController', () => {
  const exporter: any = {
    status: jest.fn(),
    start: jest.fn(),
    latestFile: jest.fn(),
    auditDownload: jest.fn().mockResolvedValue(undefined),
  };
  const controller = new PriceExportController(exporter);
  const res = () => {
    const headers: Record<string, string> = {};
    return { headers, setHeader: (k: string, v: string) => (headers[k] = v), once: jest.fn(), destroyed: false, writableEnded: false } as any;
  };

  it('requires providers.read on every route', () => {
    for (const m of ['status', 'start', 'file'] as const) {
      expect(Reflect.getMetadata(PERMISSIONS_KEY, PriceExportController.prototype[m])).toEqual(['providers.read']);
    }
  });

  it('starts with the actor and returns the status', async () => {
    exporter.start.mockResolvedValue({ started: true, status: { state: 'running' } });
    await expect(controller.start('u1')).resolves.toEqual({ started: true, status: { state: 'running' } });
    expect(exporter.start).toHaveBeenCalledWith('u1');
  });

  it('answers 404 when there is no file yet, without auditing', async () => {
    exporter.latestFile.mockResolvedValue(null);
    await expect(controller.file(undefined, res(), 'u1')).rejects.toBeInstanceOf(NotFoundException);
    expect(exporter.auditDownload).not.toHaveBeenCalled();
  });

  it('streams the latest file as an attachment and audits the download', async () => {
    exporter.latestFile.mockResolvedValue({ name: 'supplier-prices-20261218T101530Z.csv.gz', body: Readable.from(['x']), size: 1 });
    const r = res();
    const out = await controller.file(undefined, r, 'u1');
    expect(out).toBeInstanceOf(StreamableFile);
    expect(r.headers['content-type']).toBe('application/gzip');
    expect(r.headers['content-disposition']).toBe('attachment; filename="supplier-prices-20261218T101530Z.csv.gz"');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(exporter.auditDownload).toHaveBeenCalledWith('u1', 'supplier-prices-20261218T101530Z.csv.gz');

    exporter.latestFile.mockResolvedValue({ name: 'supplier-prices-20261218T101530Z.csv', body: Readable.from(['x']), size: null });
    const p = res();
    await controller.file('1', p, 'u1');
    expect(exporter.latestFile).toHaveBeenLastCalledWith(true);
    expect(p.headers['content-type']).toBe('text/csv; charset=utf-8');
  });
});
