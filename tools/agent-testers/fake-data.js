// بيانات وهمية للخادم التجريبي داخل GitHub Actions فقط. ترفض أي قاعدة ليست محلية.
const { PrismaClient } = require('@prisma/client');

if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL || '')) {
  throw new Error('fake-data: DATABASE_URL must point to localhost');
}
const prisma = new PrismaClient();

const NAMES = [
  'محمد الأمين ولد سيدي محمد ولد الشيخ أحمد',
  'مريم بنت أحمد',
  'Abdallahi Ould Mohamed Lemine',
  'خديجة',
  'سيدي المختار بن عبد الرحمن الإدريسي الحسني',
];
const ago = (minutes) => new Date(Date.now() - minutes * 60_000);

async function main() {
  const products = await prisma.product.findMany({ where: { deletedAt: null }, take: 20 });
  if (!products.length) throw new Error('fake-data: seed the catalogue first');
  const users = [];
  for (let i = 0; i < NAMES.length; i++) {
    users.push(await prisma.user.create({
      data: { fullName: NAMES[i], phone: `+2222000000${i}`, phoneVerifiedAt: new Date(), defaultCurrency: 'MRU' },
    }));
  }

  let n = 0;
  async function order({ status, item, total, paidMinutesAgo, error, payment }) {
    n += 1;
    const user = users[n % users.length];
    const product = products[n % products.length];
    const money = { currency: 'MRU', baseCurrency: 'USD', fxRate: '0.0251', };
    const created = await prisma.order.create({
      data: {
        ...money,
        orderNumber: `PTN-20261226-${String(n).padStart(6, '0')}`,
        userId: user.id,
        status,
        subtotal: total,
        total,
        totalBase: (total * 0.0251).toFixed(4),
        paidAt: paidMinutesAgo ? ago(paidMinutesAgo) : null,
        createdAt: ago((paidMinutesAgo || 60) + 5),
      },
    });
    await prisma.orderItem.create({
      data: {
        orderId: created.id, productId: product.id, productNameAr: product.nameAr, productNameEn: product.nameEn,
        unitPrice: total, unitCost: (total * 0.8).toFixed(4), lineTotal: total, status: item, lastError: error,
      },
    });
    for (const p of payment || []) {
      await prisma.payment.create({
        data: {
          ...money, orderId: created.id, userId: user.id, gateway: 'MANUAL', amount: total,
          amountBase: (total * 0.0251).toFixed(4), status: p.status, failureCode: p.failureCode, capturedAt: p.status === 'CAPTURED' ? ago(95) : null,
          createdAt: ago(120), updatedAt: ago(90),
        },
      });
    }
  }

  for (let i = 0; i < 23; i++) {
    await order({ status: 'FAILED', item: 'FAILED', total: 1500 + i * 37, paidMinutesAgo: 200 + i,
      error: 'Provider returned an unexpected response: insufficient balance on supplier account (code 402)' });
  }
  for (let i = 0; i < 8; i++) {
    await order({ status: 'PAID', item: 'PENDING', total: i === 0 ? 12345678 : 400 + i * 100, paidMinutesAgo: 60 * (i + 1) * 7 });
  }
  for (let i = 0; i < 6; i++) {
    await order({ status: 'PENDING_PAYMENT', item: 'PENDING', total: 250 + i * 250, payment: [{ status: 'AUTHORIZED' }] });
  }
  await order({ status: 'PAID', item: 'PENDING', total: 990, paidMinutesAgo: 100,
    payment: [{ status: 'CAPTURED' }, { status: 'FAILED', failureCode: 'duplicate_payment' }] });

  await prisma.systemSetting.upsert({
    where: { key: 'bank.allowed_apps' },
    update: { value: ['mr.bankily.app', 'com.example.very.long.bank.application.name'] },
    create: { key: 'bank.allowed_apps', value: ['mr.bankily.app', 'com.example.very.long.bank.application.name'] },
  });
  console.log(`fake-data: ${n} orders`);
}

// إشعارات البنك تمر عبر الخادم نفسه حتى تُحلَّل كالحقيقية
async function notices() {
  const api = 'http://127.0.0.1:3000/api/v1';
  const post = async (path, body, token) => {
    const res = await fetch(api + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`fake-data: ${path} -> ${res.status}`);
    return res.json();
  };
  const login = await post('/auth/login', { email: 'admin@patron.io', password: process.env.SEED_ADMIN_PASSWORD });
  const token = login.accessToken || login.data?.accessToken;
  const texts = [
    'Vous avez reçu 250 MRU de 22000001. Ref: TX1001',
    'تم استلام مبلغ 12345678 أوقية من 22000002 رقم العملية TX1002',
    'Vous avez reçu 500 MRU de 22000003. Ref: TX1003',
    'Vous avez reçu 500 MRU de 22000003. Ref: TX1003',
    'Paiement de 75 MRU effectué. Ref: TX1004',
  ];
  for (let i = 0; i < texts.length; i++) {
    await post('/admin/bank-notices', {
      deviceId: 'fake-device', sourceApp: i % 2 ? 'com.example.very.long.bank.application.name' : 'mr.bankily.app',
      title: 'Bankily', text: texts[i], postedAt: ago(30 - i).toISOString(),
    }, token);
  }
  console.log(`fake-data: ${texts.length} bank notices`);
}

(process.argv[2] === 'notices' ? notices() : main()).finally(() => prisma.$disconnect());
