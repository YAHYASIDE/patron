import { createHmac, timingSafeEqual } from 'crypto';
import { OrderStatus } from '@prisma/client';

/**
 * نصوص الرد الآلي ومنطقه. الرد للدعم فقط: لا أسعار ولا أسماء منتجات ولا روابط شراء،
 * لأن سياسة واتساب للأعمال تمنع بيع المنتجات والاشتراكات الرقمية عبره.
 */
export const DEFAULT_WELCOME = 'أهلًا بك في دعم Patron.\nأرسل 1 لمعرفة حالة طلبك.\nأرسل 2 للحديث مع موظف.';

export const NOT_TEXT_REPLY =
  'لا أستطيع قراءة الصور أو الصوت. إيصال التحويل يُرفع في صفحة طلبك داخل المتجر.\nأرسل 2 للحديث مع موظف.';

export type Intent = 'orders' | 'human' | 'welcome';

/** «١» و«۱» و«1» سواء. */
const latinDigits = (s: string) => s.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 0xf));

export function intentOf(text: string): Intent {
  const t = latinDigits(text).trim().toLowerCase();
  if (t === '2' || /موظف|مشكل|agent|support|conseiller/.test(t)) return 'human';
  if (t === '1' || /طلب|commande|order/.test(t)) return 'orders';
  return 'welcome';
}

const STATUS_AR: Record<OrderStatus, string> = {
  PENDING_PAYMENT: 'بانتظار الدفع',
  PAID: 'مدفوع، قيد التنفيذ',
  PROCESSING: 'قيد التنفيذ',
  COMPLETED: 'مكتمل',
  PARTIALLY_COMPLETED: 'مكتمل جزئيًا',
  FAILED: 'تعذّر تنفيذه',
  REFUNDED: 'أُعيد المبلغ',
  CANCELLED: 'ملغى',
};

export interface OrderLine {
  orderNumber: string;
  status: OrderStatus;
  createdAt: Date;
  /** تحويل أُرسل وينتظر مراجعة المالك */
  underReview: boolean;
}

export function ordersReply(orders: OrderLine[]): string {
  if (!orders.length) return 'لا توجد طلبات في حسابك بعد.';
  const lines = orders.map((o) => {
    const day = `${String(o.createdAt.getUTCDate()).padStart(2, '0')}/${String(o.createdAt.getUTCMonth() + 1).padStart(2, '0')}`;
    const status = o.status === 'PENDING_PAYMENT' && o.underReview ? 'نراجع تحويلك' : STATUS_AR[o.status];
    return `${o.orderNumber} (${day}): ${status}`;
  });
  return `آخر طلباتك:\n${lines.join('\n')}\n\nللحديث مع موظف أرسل 2.`;
}

export const NO_ACCOUNT_REPLY = 'لا يوجد حساب مؤكَّد في المتجر بهذا الرقم. أرسل 2 للحديث مع موظف.';

export function humanReply(supportWhatsapp: string | null): string {
  const digits = (supportWhatsapp ?? '').replace(/\D/g, '');
  return digits
    ? `للحديث مع موظف راسلنا على واتساب الدعم:\nhttps://wa.me/${digits}`
    : 'سجّلنا طلبك، وسيتواصل معك موظف.';
}

/** توقيع Meta: ‏`sha256=` ثم HMAC على بايتات الطلب كما وصلت بسرّ التطبيق. */
export function validSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header) return false;
  const expected = Buffer.from(`sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`);
  const got = Buffer.from(header);
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export interface IncomingMessage {
  id: string;
  from: string;
  type: string;
  text: string;
  sentAt: number;
}

/** رسائل الزبائن الواردة للرقم المضبوط فقط؛ حالات التسليم وما سواها يُتجاهل. */
export function incomingMessages(body: unknown, phoneNumberId: string): IncomingMessage[] {
  const out: IncomingMessage[] = [];
  const entries = (body as { entry?: unknown })?.entry;
  for (const entry of Array.isArray(entries) ? entries : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      const value = change?.value;
      if (change?.field !== 'messages' || value?.metadata?.phone_number_id !== phoneNumberId) continue;
      for (const m of Array.isArray(value.messages) ? value.messages : []) {
        if (typeof m?.id !== 'string' || typeof m?.from !== 'string' || !/^\d{8,15}$/.test(m.from)) continue;
        // تفاعل بإيموجي أو إشعار نظام: لا يستحق ردًّا
        if (['reaction', 'system', 'unsupported'].includes(m.type)) continue;
        out.push({
          id: m.id,
          from: m.from,
          type: String(m.type),
          text: typeof m.text?.body === 'string' ? m.text.body : '',
          sentAt: Number(m.timestamp) * 1000 || 0,
        });
      }
    }
  }
  return out;
}
