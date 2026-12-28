'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import { dateTime } from '@/lib/format';
import Notice from '@/components/Notice';

type Entry = {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actor: { fullName: string; email: string | null } | null;
  createdAt: string;
};
type Page = { data: Entry[]; nextCursor: string | null };

// what the owner reads instead of the API's action keys
const ACTIONS: Record<string, string> = {
  'auth.login': 'سجّل الدخول',
  'auth.login_passkey': 'دخل بالبصمة',
  'auth.login_phone': 'دخل برقم الهاتف',
  'auth.login_phone_code': 'دخل برمز التحقق',
  'auth.login_phone_password': 'دخل بالرقم وكلمة المرور',
  'auth.logout': 'خرج',
  'auth.logout_all': 'خرج من كل الأجهزة',
  'auth.session_revoked': 'أنهى جلسة',
  'auth.sessions_revoked_others': 'أنهى الجلسات الأخرى',
  'auth.register': 'سجّل حسابًا جديدًا',
  'auth.register_phone': 'سجّل زبونًا برقمه',
  'auth.phone_verified': 'وثّق رقم زبون',
  'auth.email_verified': 'وثّق البريد',
  'auth.code_relayed': 'أرسل رمز تحقق',
  'auth.codes_viewed': 'عرض رموز التحقق',
  'auth.code_budget_reset': 'صفّر حد رموز التحقق',
  'auth.first_proof_reset': 'صفّر توثيق الرقم الأول',
  'auth.unproven_phone_removed': 'أزال رقمًا غير موثّق',
  'auth.password_change': 'غيّر كلمة المرور',
  'auth.password_reset': 'أعاد تعيين كلمة المرور',
  'auth.password_set': 'وضع كلمة مرور',
  'auth.passkey_added': 'أضاف بصمة',
  'auth.passkey_removed': 'أزال بصمة',
  'auth.2fa_setup': 'بدأ إعداد التحقق بخطوتين',
  'auth.2fa_enabled': 'فعّل التحقق بخطوتين',
  'auth.2fa_disabled': 'عطّل التحقق بخطوتين',
  'auth.2fa_disabled_break_glass': 'عطّل التحقق بخطوتين (طوارئ)',
  'auth.2fa_reset_by_owner': 'صفّر التحقق بخطوتين لموظف',
  'auth.2fa_backup_used': 'استعمل رمزًا احتياطيًا',
  'auth.owner_break_glass': 'دخول طوارئ للمالك',
  'recovery.requested': 'طلب استعادة حساب',
  'recovery.verified': 'تحقّق من طلب استعادة',
  'recovery.code_resent': 'أعاد إرسال رمز الاستعادة',
  'recovery.rejected': 'رفض استعادة حساب',
  'recovery.completed': 'أكمل استعادة حساب',
  'users.create': 'أنشأ حسابًا',
  'users.update': 'عدّل حسابًا',
  'users.delete': 'حذف حسابًا',
  'users.block': 'أوقف حسابًا',
  'users.unblock': 'رفع الإيقاف عن حساب',
  'customers.update': 'عدّل ملف زبون',
  'customers.segments': 'عدّل تصنيف الزبائن',
  'roles.create': 'أنشأ دورًا',
  'roles.update': 'عدّل دورًا',
  'roles.delete': 'حذف دورًا',
  'catalog.category.create': 'أضاف قسمًا',
  'catalog.category.update': 'عدّل قسمًا',
  'catalog.category.delete': 'حذف قسمًا',
  'catalog.game.create': 'أضاف لعبة',
  'catalog.game.update': 'عدّل لعبة',
  'catalog.game.delete': 'حذف لعبة',
  'catalog.product.create': 'أضاف منتجًا',
  'catalog.product.update': 'عدّل منتجًا',
  'catalog.product.delete': 'حذف منتجًا',
  'catalog.product.clone': 'نسخ منتجًا',
  'catalog.product.margin': 'عدّل هامش منتج',
  'catalog.product.bulk_price': 'عدّل الأسعار جماعيًا',
  'catalog.product.price_lock': 'جمّد سعر منتج',
  'catalog.product.price_unlock': 'ألغى تجميد سعر',
  'catalog.codes.add': 'أضاف أكوادًا للمخزون',
  'catalog.codes.remove': 'حذف كودًا من المخزون',
  'product.price_followed': 'حُدّث السعر مع سعر المورّد',
  'product.price_jump_stop': 'أُوقف منتج لقفزة في سعر المورّد',
  'product.price_resumed': 'عاد منتج للبيع',
  'product.locked_stop': 'أُوقف منتج: الشراء بلغ سعر البيع',
  'orders.cancel': 'ألغى طلبًا',
  'orders.note': 'كتب ملاحظة على طلب',
  'orders.fulfil_manual': 'سلّم طلبًا يدويًا',
  'orders.deliver_from_stock': 'سلّم طلبًا من المخزون',
  'orders.reveal_result': 'كشف كود طلب',
  'orders.reveal_held_result': 'كشف كودًا محتجزًا',
  'orders.clear_supplier_pin': 'أزال تثبيت المورّد',
  'orders.close_supplier_order': 'أغلق طلب المورّد',
  'orders.close_supplier_order_and_deliver': 'أغلق طلب المورّد وسلّم',
  'orders.deferred_deliver_now': 'سلّم طلبًا مؤجلًا الآن',
  'orders.deferred_settings': 'عدّل إعدادات التسليم المؤجل',
  'payment.submitted': 'أرسل زبون بيانات تحويل',
  'payment.updated': 'حدّث زبون بيانات تحويل',
  'proof.attached': 'أرفق إيصال دفع',
  'payments.manual.approve': 'أكّد دفعة تحويل',
  'payments.manual.reject': 'رفض دفعة تحويل',
  'payments.manual_accounts.update': 'عدّل وسائل الدفع',
  'payments.refund': 'استرجع مبلغًا',
  'wallet.adjust': 'عدّل رصيد محفظة',
  'wallet.topup.create': 'طلب شحن محفظة',
  'wallet.topup.proof': 'أرفق إيصال شحن محفظة',
  'wallet.topup.submit': 'أرسل تحويل شحن محفظة',
  'wallet.topup.submit_update': 'حدّث تحويل شحن محفظة',
  'wallet.topup.approve': 'أكّد شحن محفظة',
  'wallet.topup.reject': 'رفض شحن محفظة',
  'wallet.topup.cancel': 'ألغى شحن محفظة',
  'wallet.topup.expire': 'انتهت مهلة شحن محفظة',
  'wallet.topup.settings': 'عدّل إعدادات شحن المحفظة',
  'providers.connect': 'ربط مورّدًا',
  'providers.reconnect': 'أعاد ربط مورّد',
  'providers.rotate_key': 'غيّر مفتاح مورّد',
  'providers.auto_on': 'فعّل التسليم التلقائي',
  'providers.auto_off': 'عطّل التسليم التلقائي',
  'providers.limits': 'عدّل حدود مورّد',
  'providers.link_product': 'ربط منتجًا بمورّد',
  'providers.unlink_product': 'فكّ ربط منتج',
  'providers.match_link': 'ربط منتجًا بالمطابقة',
  'providers.link_stopped_above_cap': 'أوقف ربطًا تجاوز الحد',
  'providers.activate_available': 'فعّل المنتجات المتوفرة',
  'providers.test_order': 'جرّب طلبًا عند مورّد',
  'providers.bulk_catalog': 'استورد كتالوجًا بالجملة',
  'providers.catalog_import': 'استورد كتالوج مورّد',
  'providers.gamesdrop_drafts': 'أنشأ مسودات GamesDrop',
  'providers.intl_airtime': 'استورد رصيد الهاتف الدولي',
  'providers.reloadly_giftcards': 'استورد بطاقات Reloadly',
  'providers.prepaid_card_review.refresh': 'حدّث مراجعة البطاقات المدفوعة',
  'providers.price_export.start': 'بدأ تصدير الأسعار',
  'providers.price_export.download': 'نزّل ملف الأسعار',
  'providers.price_follow.migrate': 'حدّث متابعة الأسعار',
  'providers.price_watch': 'فحص أسعار الموردين',
  'providers.price_watch.update': 'عدّل فحص الأسعار',
  'providers.supplier_topups': 'استورد شحن الألعاب',
  'providers.supplier_topups.merge': 'دمج عروض الشحن',
  'providers.supplier_topups.start': 'بدأ استيراد الشحن',
  'store.trial_on': 'شغّل وضع التجربة',
  'store.trial_off': 'أطفأ وضع التجربة',
  'store.trial_fill': 'عبّأ منتجات وضع التجربة',
  'shop.info.update': 'عدّل معلومات المتجر',
  'shop.templates.update': 'عدّل ردود واتساب',
  'banners.create': 'أضاف عرضًا',
  'banners.update': 'عدّل عرضًا',
  'banners.delete': 'حذف عرضًا',
  'coupons.create': 'أنشأ قسيمة',
  'coupons.update': 'عدّل قسيمة',
  'reviews.update': 'عدّل تقييمًا',
  'support.reply': 'ردّ على طلب دعم',
  'support.update': 'عدّل طلب دعم',
  'notifications.broadcast': 'أرسل رسالة للزبائن',
  'staff_notifications.prefs': 'عدّل تنبيهات الموظفين',
  'staff_notifications.resolve': 'أنهى تنبيهًا',
  'bank_notices.config': 'عدّل إعدادات إشعارات البنك',
  'bank_notices.ingest': 'استقبل إشعار بنك',
  'bank_notices.confirm': 'أكّد إشعار بنك',
  'bank_notices.ignore': 'تجاهل إشعار بنك',
  'markets.country.create': 'أضاف دولة',
  'markets.methods.upsert': 'عدّل وسائل دفع دولة',
  'markets.method.link_account': 'ربط وسيلة دفع بحساب',
  'markets.method.approve': 'اعتمد وسيلة دفع',
  'markets.method.reject': 'رفض وسيلة دفع',
  'markets.method.defer': 'أجّل وسيلة دفع',
  'markets.rules.upsert': 'عدّل قواعد توفر المنتجات',
  'markets.rule.approve': 'اعتمد قاعدة توفر',
  'markets.rule.reject': 'رفض قاعدة توفر',
  'markets.rule.defer': 'أجّل قاعدة توفر',
  'intelligence.scan': 'شغّل فحص مركز الذكاء',
  'intelligence.ingest': 'استقبل اكتشافات',
  'agents.create': 'أضاف مندوبًا',
  'agents.update': 'عدّل مندوبًا',
  'agents.payout': 'دفع عمولة مندوب',
  'agents.wholesale_settings': 'عدّل إعدادات الجملة',
  'usdt.order.create': 'طلب شراء USDT',
  'usdt.order.proof': 'أرفق إيصال USDT',
  'usdt.order.payment_update': 'حدّث دفع USDT',
  'backup.download.encrypted': 'نزّل نسخة احتياطية',
  'backup.uploads.download.encrypted': 'نزّل نسخة الصور',
  'backup.drive.connect': 'ربط Google Drive',
  'backup.drive.disconnect': 'فصل Google Drive',
  'backup.schedule.update': 'عدّل جدول النسخ',
  'ops.db_capacity.update': 'عدّل سعة قاعدة البيانات',
  'security.reencrypted': 'أعاد تشفير البيانات',
};

const actionLabel = (action: string) =>
  ACTIONS[action] ?? (action.startsWith('intelligence.discovery.') ? 'قرّر في اكتشاف' : action);

const ENTITIES: { key: string; label: string }[] = [
  { key: '', label: 'الكل' },
  { key: 'Order', label: 'الطلبات' },
  { key: 'Payment', label: 'المدفوعات' },
  { key: 'Product', label: 'المنتجات' },
  { key: 'User', label: 'الحسابات' },
  { key: 'Banner', label: 'العروض' },
  { key: 'Coupon', label: 'القسائم' },
  { key: 'SystemSetting', label: 'الإعدادات' },
];

const ENTITY_LABEL: Record<string, string> = {
  Order: 'طلب',
  OrderItem: 'منتج في طلب',
  Payment: 'دفعة',
  Product: 'منتج',
  User: 'حساب',
  Banner: 'عرض',
  Coupon: 'قسيمة',
  SystemSetting: 'إعداد',
  Category: 'فئة',
  Game: 'لعبة',
  Role: 'دور',
  Refund: 'استرجاع',
  Review: 'تقييم',
  SupportTicket: 'طلب دعم',
  VerificationToken: 'رمز تحقق',
  Provider: 'مورّد',
  ProductProvider: 'ربط منتج بمورّد',
  Wallet: 'محفظة',
  WalletTopup: 'شحن محفظة',
  Agent: 'مندوب',
  AgentPayout: 'دفعة عمولة',
  AgentRun: 'تشغيل وكيل',
  Commission: 'عمولة',
  AccountRecoveryRequest: 'استعادة حساب',
  Passkey: 'بصمة',
  Notification: 'إشعار',
  StaffNotification: 'تنبيه موظفين',
  BankNotification: 'إشعار بنك',
  BackupRun: 'نسخة احتياطية',
  Encryption: 'تشفير',
  Discovery: 'اكتشاف',
  ServerError: 'خطأ خادم',
  MarketCountry: 'دولة',
  MarketPaymentMethod: 'وسيلة دفع دولة',
  ProductMarketRule: 'قاعدة توفر',
  UsdtOrder: 'طلب USDT',
  Session: 'جلسة',
};

function linkOf(e: Entry): string | null {
  if (!e.entityId) return null;
  switch (e.entityType) {
    case 'Order':
      return `/orders/${e.entityId}`;
    case 'Product':
      return `/products/${e.entityId}`;
    case 'User':
      return `/customers/${e.entityId}`;
    case 'Banner':
      return '/banners';
    case 'Coupon':
      return '/coupons';
    case 'Review':
      return '/reviews';
    case 'SupportTicket':
      return '/support';
    default:
      return null;
  }
}

/** Who changed what, newest first; more rows load as the owner scrolls. */
export default function ActivityPage() {
  const [entity, setEntity] = useState('');
  const [person, setPerson] = useState('');
  const [actor, setActor] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [rows, setRows] = useState<Entry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const latest = useRef(0);

  const load = useCallback(
    async (next: string | null) => {
      // «المزيد» لا يتكرر أثناء الجلب، أما مرشّح جديد فيُطلب فورًا ويُهمل ما قبله
      if (next && busy.current) return;
      const mine = ++latest.current;
      busy.current = true;
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams({ limit: '30' });
        if (next) qs.set('cursor', next);
        if (entity) qs.set('entityType', entity);
        if (actor) qs.set('actor', actor);
        if (from) qs.set('from', from);
        if (to) qs.set('to', to);
        const page = await api.get<Page>(`/admin/audit?${qs.toString()}`);
        if (mine !== latest.current) return;
        setRows((r) => (next ? [...r, ...page.data] : page.data));
        setCursor(page.nextCursor);
        setDone(!page.nextCursor);
      } catch (e) {
        if (mine !== latest.current) return;
        setError(
          e instanceof ApiError
            ? e.status === 403
              ? 'ليست لديك صلاحية سجل النشاط.'
              : e.message
            : 'تعذّر الجلب.',
        );
        setDone(true);
        if (!next) setRows([]);
      } finally {
        if (mine === latest.current) {
          busy.current = false;
          setLoading(false);
        }
      }
    },
    [entity, actor, from, to],
  );

  useEffect(() => {
    setDone(false);
    load(null);
  }, [load]);

  // load the next page when the end of the list scrolls into view
  useEffect(() => {
    const el = sentinel.current;
    if (!el || done) return;
    const io = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && cursor) load(cursor);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [cursor, done, load]);

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-2xl font-extrabold">سجل النشاط</h1>
        <p className="mt-1 text-sm text-muted">من غيّر ماذا ومتى: الطلبات، الأسعار، الإعدادات، والحسابات.</p>
      </div>

      <div className="flex flex-wrap gap-2">
        {ENTITIES.map((f) => (
          <button
            key={f.key || 'all'}
            onClick={() => setEntity(f.key)}
            className={
              'rounded-full px-3.5 py-1.5 text-xs font-bold transition ' +
              (entity === f.key ? 'bg-teal text-white' : 'surface-2 text-muted hover:text-[rgb(var(--text))]')
            }
          >
            {f.label}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          setActor(person.trim());
        }}
        className="flex flex-wrap items-end gap-2"
      >
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
          الشخص
          <input
            value={person}
            maxLength={80}
            onChange={(e) => setPerson(e.target.value)}
            placeholder="ابحث بالاسم…"
            className="surface-2 hairline w-44 rounded-xl border px-3 py-2 text-sm outline-none focus:border-teal"
          />
        </label>
        <button className="rounded-xl border border-[rgb(var(--line))] px-4 py-2 text-sm font-bold">بحث</button>
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
          من يوم
          <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)}
            className="surface-2 hairline rounded-xl border px-3 py-2 text-sm outline-none focus:border-teal" />
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
          إلى يوم
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)}
            className="surface-2 hairline rounded-xl border px-3 py-2 text-sm outline-none focus:border-teal" />
        </label>
        {(actor || from || to) && (
          <button type="button" className="px-2 py-2 text-sm font-bold text-teal"
            onClick={() => { setPerson(''); setActor(''); setFrom(''); setTo(''); }}>
            مسح
          </button>
        )}
      </form>

      {error && <Notice text={error} />}

      <section className="surface overflow-hidden rounded-2xl shadow-card">
        {loading && rows.length === 0 && (
          <p className="px-5 py-8 text-center text-sm text-muted">جارٍ التحميل…</p>
        )}
        {!loading && !error && rows.length === 0 && (
          <p className="px-5 py-8 text-center text-sm text-muted">لا نشاط يطابق هذا الاختيار.</p>
        )}
        <ol className="flex flex-col divide-y divide-[rgb(var(--line))]">
          {rows.map((e) => {
            const href = linkOf(e);
            const what = ENTITY_LABEL[e.entityType] ?? e.entityType;
            return (
              <li
                key={e.id}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3 text-sm"
              >
                <div className="min-w-0" title={e.action}>
                  <div>
                    <span className="font-bold">{e.actor?.fullName ?? 'النظام'}</span>{' '}
                    <span>{actionLabel(e.action)}</span>
                  </div>
                  <div className="flex flex-wrap gap-x-2 text-xs text-muted">
                    {href ? (
                      <Link href={href} className="font-semibold text-teal hover:underline">
                        {what}
                      </Link>
                    ) : (
                      <span>{what}</span>
                    )}
                    {e.entityId && (
                      <span dir="ltr" className="font-mono">
                        {e.entityId.slice(0, 8)}
                      </span>
                    )}
                  </div>
                </div>
                <span className="whitespace-nowrap text-xs text-muted">{dateTime(e.createdAt)}</span>
              </li>
            );
          })}
        </ol>
      </section>

      <div ref={sentinel} className="flex items-center justify-center">
        {!done && rows.length > 0 && (
          <button
            disabled={loading}
            onClick={() => load(cursor)}
            className="rounded-xl border border-[rgb(var(--line))] px-5 py-2 text-sm font-semibold disabled:opacity-40"
          >
            {loading ? 'جارٍ…' : 'تحميل المزيد'}
          </button>
        )}
        {done && rows.length > 0 && <span className="text-xs text-muted">لا مزيد من النشاط.</span>}
      </div>
    </div>
  );
}
