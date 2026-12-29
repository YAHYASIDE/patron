import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHmac, timingSafeEqual } from 'crypto';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { SUPPORT_WHATSAPP_KEY } from '../shop/shop.service';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import {
  DEFAULT_WELCOME,
  humanReply,
  IncomingMessage,
  incomingMessages,
  intentOf,
  NO_ACCOUNT_REPLY,
  NOT_TEXT_REPLY,
  ordersReply,
  validSignature,
} from './whatsapp-reply';

export const WHATSAPP_REPLY_KEY = 'whatsapp.auto_reply';
const SOURCE = 'whatsapp';
/** رسالة أقدم من هذا (إعادة إرسال متأخرة من Meta) لا يُرد عليها. */
const STALE_MS = 12 * 3600_000;
/** سقف الردود للرقم الواحد في الساعة: يوقف حلقة رد بين آليين. */
const PER_SENDER_PER_HOUR = 8;
/** Meta تعطي 1000 رسالة رد مجانية شهريًا لكل رقم. */
const DEFAULT_MONTHLY_CAP = 1000;
const SEND_TIMEOUT_MS = 8000;

export interface ReplySettings {
  enabled: boolean;
  welcome: string;
  monthlyCap: number;
}

@Injectable()
export class WhatsappService {
  private readonly log = new Logger(WhatsappService.name);

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private audit: AuditService,
    private staff: StaffNotificationsService,
  ) {}

  private env(key: 'accessToken' | 'phoneNumberId' | 'appSecret' | 'verifyToken' | 'apiVersion'): string {
    return this.config.get<string>(`whatsapp.${key}`) ?? '';
  }

  /** أسماء المفاتيح الناقصة في الخادم (أسماء فقط، لا قيم). */
  private missing(): string[] {
    const names = {
      accessToken: 'WHATSAPP_ACCESS_TOKEN',
      phoneNumberId: 'WHATSAPP_PHONE_NUMBER_ID',
      appSecret: 'WHATSAPP_APP_SECRET',
      verifyToken: 'WHATSAPP_VERIFY_TOKEN',
    } as const;
    return (Object.keys(names) as Array<keyof typeof names>).filter((k) => !this.env(k)).map((k) => names[k]);
  }

  private async settings(): Promise<ReplySettings> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: WHATSAPP_REPLY_KEY } });
    const v = (row?.value ?? {}) as Partial<ReplySettings>;
    return {
      enabled: v.enabled === true,
      welcome: typeof v.welcome === 'string' && v.welcome.trim() ? v.welcome : DEFAULT_WELCOME,
      monthlyCap: Number.isInteger(v.monthlyCap) && v.monthlyCap! > 0 ? v.monthlyCap! : DEFAULT_MONTHLY_CAP,
    };
  }

  private async supportWhatsapp(): Promise<string | null> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: SUPPORT_WHATSAPP_KEY } });
    return typeof row?.value === 'string' && row.value ? row.value : null;
  }

  private sentSince(since: Date, from?: string) {
    return this.prisma.inboundWebhook.count({
      where: {
        source: SOURCE,
        eventType: 'replied',
        createdAt: { gte: since },
        ...(from ? { payload: { path: ['from'], equals: from } } : {}),
      },
    });
  }

  private monthStart() {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  }

  async state() {
    const [settings, supportWhatsapp, sentThisMonth] = await Promise.all([
      this.settings(),
      this.supportWhatsapp(),
      this.sentSince(this.monthStart()),
    ]);
    return { ...settings, supportWhatsapp, sentThisMonth, missing: this.missing() };
  }

  async save(next: ReplySettings, actorId: string) {
    const value = { enabled: next.enabled, welcome: next.welcome.trim(), monthlyCap: next.monthlyCap };
    if (value.enabled) {
      const missing = this.missing();
      if (missing.length)
        throw new BadRequestException(`لا يمكن التشغيل: مفاتيح ناقصة في الخادم: ${missing.join('، ')}`);
      if (!(await this.supportWhatsapp())) {
        throw new BadRequestException(
          'لا يمكن التشغيل: احفظ أولًا رقم «واتساب المتجر» ليُحوَّل إليه من يطلب موظفًا.',
        );
      }
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.systemSetting.upsert({
        where: { key: WHATSAPP_REPLY_KEY },
        update: { value },
        create: {
          key: WHATSAPP_REPLY_KEY,
          value,
          group: 'shop',
          description: 'الرد الآلي على واتساب (دعم فقط)',
        },
      });
      await this.audit.record(tx, {
        actorId,
        action: 'whatsapp.reply.update',
        entityType: 'SystemSetting',
        entityId: WHATSAPP_REPLY_KEY,
        after: value,
      });
    });
    return this.state();
  }

  /** تحقق Meta من الرابط عند ربطه: تعيد رقم التحدي إن طابقت كلمة التحقق. */
  verify(mode: unknown, token: unknown, challenge: unknown): string {
    const expected = Buffer.from(this.env('verifyToken'));
    const got = Buffer.from(typeof token === 'string' ? token : '');
    const ok =
      mode === 'subscribe' &&
      expected.length > 0 &&
      got.length === expected.length &&
      timingSafeEqual(got, expected);
    // Meta ترسل رقمًا: لا يُعاد إلى المتصفح نص من الخارج (حقن صفحة)
    if (!ok || typeof challenge !== 'string' || !/^\d{1,15}$/.test(challenge)) throw new ForbiddenException();
    return String(Number(challenge));
  }

  async receive(rawBody: Buffer | undefined, signature: string | undefined, body: unknown) {
    const secret = this.env('appSecret');
    if (!secret || !rawBody || !validSignature(rawBody, signature, secret))
      throw new ForbiddenException('Invalid signature');
    const settings = await this.settings();
    if (!settings.enabled || this.missing().length) return { replied: 0 };

    let replied = 0;
    for (const message of incomingMessages(body, this.env('phoneNumberId'))) {
      // خطأ في رسالة لا يُسقط غيرها، ولا يجعل Meta تعيد الدفعة كلها
      try {
        if (await this.handle(message, settings)) replied += 1;
      } catch (e) {
        this.log.error(`whatsapp message not handled: ${e instanceof Error ? e.message : e}`);
      }
    }
    return { replied };
  }

  private async handle(message: IncomingMessage, settings: ReplySettings): Promise<boolean> {
    if (Date.now() - message.sentAt > STALE_MS) return false;
    // لا يُحفظ رقم الزبون ولا نص رسالته: بصمة الرقم فقط للعدّ
    const from = createHmac('sha256', this.env('appSecret')).update(message.from).digest('hex');
    let id: string;
    try {
      const row = await this.prisma.inboundWebhook.create({
        data: { source: SOURCE, eventId: message.id, eventType: 'received', payload: { from } },
      });
      id = row.id;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return false;
      throw e;
    }

    const mark = (eventType: string, status: 'PROCESSED' | 'FAILED', error?: string) =>
      this.prisma.inboundWebhook.update({
        where: { id },
        data: { eventType, status, error, processedAt: new Date() },
      });

    if ((await this.sentSince(new Date(Date.now() - 3600_000), from)) >= PER_SENDER_PER_HOUR) {
      await mark('muted', 'PROCESSED');
      return false;
    }
    const month = this.monthStart().toISOString().slice(0, 7);
    if ((await this.sentSince(this.monthStart())) >= settings.monthlyCap) {
      await mark('capped', 'PROCESSED');
      await this.staff.notifyOnce({
        type: 'system.error',
        priority: 'HIGH',
        dedupeKey: `whatsapp.cap:${month}`,
        title: 'توقف الرد الآلي على واتساب',
        body: `بلغ سقف هذا الشهر (${settings.monthlyCap} رد). يمكن رفعه من الإعدادات.`,
        link: '/settings',
      });
      return false;
    }

    const text = await this.replyTo(message, settings);
    const failure = await this.send(message.from, text);
    if (failure) {
      await mark('failed', 'FAILED', failure);
      await this.staff.notifyOnce({
        type: 'system.error',
        priority: 'HIGH',
        dedupeKey: `whatsapp.send:${new Date().toISOString().slice(0, 10)}`,
        title: 'تعذّر إرسال رد واتساب',
        body: `رفضت Meta الإرسال (${failure}). تحقق من الرمز ووسيلة الدفع في حساب Meta.`,
        link: '/settings',
      });
      return false;
    }
    await mark('replied', 'PROCESSED');
    return true;
  }

  private async replyTo(message: IncomingMessage, settings: ReplySettings): Promise<string> {
    if (message.type !== 'text') return NOT_TEXT_REPLY;
    const intent = intentOf(message.text);
    if (intent === 'welcome') return settings.welcome;
    if (intent === 'human') {
      await this.staff.notifyOnce({
        type: 'support.message',
        priority: 'HIGH',
        dedupeKey: `whatsapp.human:${message.from}:${new Date().toISOString().slice(0, 10)}`,
        title: 'زبون يطلب موظفًا على واتساب',
        body: `رقمه: +${message.from}`,
      });
      return humanReply(await this.supportWhatsapp());
    }
    // حالة الطلب لصاحب الرقم وحده: رقم مؤكَّد في المتجر يطابق رقم المرسل الذي يثبته واتساب
    const user = await this.prisma.user.findFirst({
      where: { phone: `+${message.from}`, phoneVerifiedAt: { not: null }, deletedAt: null, isBlocked: false },
      select: { id: true },
    });
    if (!user) return NO_ACCOUNT_REPLY;
    const orders = await this.prisma.order.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
      take: 3,
      select: { orderNumber: true, status: true, createdAt: true, payments: { select: { status: true } } },
    });
    return ordersReply(
      orders.map((o) => ({ ...o, underReview: o.payments.some((p) => p.status === 'AUTHORIZED') })),
    );
  }

  /** يعيد null عند النجاح، وإلا سبب الفشل دون أي سر. */
  private async send(to: string, body: string): Promise<string | null> {
    const url = `https://graph.facebook.com/${this.env('apiVersion')}/${this.env('phoneNumberId')}/messages`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.env('accessToken')}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to,
          type: 'text',
          text: { body, preview_url: false },
        }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      return res.ok ? null : `HTTP ${res.status}`;
    } catch (e) {
      return e instanceof Error ? e.name : 'network';
    }
  }
}
