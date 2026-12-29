import { ProviderHttpError } from '../../src/modules/providers/adapters/base-http.adapter';
import { withRetry } from '../../src/modules/providers/catalog-census.service';

describe('قراءة كتالوج المورّد: إعادة المحاولة', () => {
  const timeout = () => new ProviderHttpError('Timed out after 20000ms', null, null, true);

  it('مهلة صفحة واحدة لا تُسقط القراءة: تنجح المحاولة التالية', async () => {
    const fn = jest.fn().mockRejectedValueOnce(timeout()).mockResolvedValueOnce('ok');
    await expect(withRetry(fn, 3, [0])).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('يتوقف بعد آخر محاولة', async () => {
    const fn = jest.fn().mockRejectedValue(timeout());
    await expect(withRetry(fn, 3, [0])).rejects.toThrow('Timed out');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('لا يعيد المحاولة عند خطأ دائم (مثل 401)', async () => {
    const fn = jest.fn().mockRejectedValue(new ProviderHttpError('401', 401, null, false));
    await expect(withRetry(fn, 3, [0])).rejects.toThrow('401');
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
