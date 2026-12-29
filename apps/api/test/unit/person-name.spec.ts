import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { cleanPersonName } from '../../src/common/validation/person-name';
import { PhoneStartDto } from '../../src/modules/auth/dto/auth.dto';

describe('تنظيف الاسم من الرموز غير المرئية', () => {
  it('removes direction marks and zero-width spaces a phone keyboard slips in', () => {
    expect(cleanPersonName('\u200fYAHYA HAMADY')).toBe('YAHYA HAMADY');
    expect(cleanPersonName('YAHYA\u200b HAMADY\u200e')).toBe('YAHYA HAMADY');
    expect(cleanPersonName('\u2067يحيى  حمادي\u2069')).toBe('يحيى حمادي');
    expect(cleanPersonName('\ufeffAmina\u00a0Sy')).toBe('Amina Sy');
  });

  it('turns full-width letters into normal ones', () => {
    expect(cleanPersonName('ＹＡＨＹＡ')).toBe('YAHYA');
  });

  it('keeps Arabic diacritics and accented French letters', () => {
    expect(cleanPersonName('مُحَمَّد')).toBe('مُحَمَّد'.normalize('NFKC'));
    expect(cleanPersonName('Aïcha Bâ')).toBe('Aïcha Bâ');
  });

  it('phone sign-in accepts a correct name that carries invisible marks, and stores it clean', () => {
    const dto = plainToInstance(PhoneStartDto, { phone: '+22222227268', fullName: '\u200fYAHYA HAMADY\u200e' });
    expect(validateSync(dto)).toEqual([]);
    expect(dto.fullName).toBe('YAHYA HAMADY');
  });

  it('still refuses a name that is not Arabic or Latin letters', () => {
    const dto = plainToInstance(PhoneStartDto, { phone: '+22222227268', fullName: '1234' });
    expect(validateSync(dto)).not.toEqual([]);
  });
});
