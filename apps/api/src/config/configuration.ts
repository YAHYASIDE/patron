/**
 * سقف رموز التحقق لكل حساب، مهما تعددت عناوين IP (الأمر 003).
 * الحساب: كل رمز يقبل 5 تخمينات، وإصدار الرموز يتوقف حين تبلغ التخمينات الخاطئة
 * على الحساب 20 في 24 ساعة، فأقصى ما يُخمَّن على حساب واحد نحو 24 في اليوم
 * (20 + ما بقي من محاولات آخر رمز صدر قبل السقف) من مليون احتمال.
 * القيم تُقرأ من `security.codeBudget.*`؛ هذا الكائن مصدرها الوحيد.
 */
export const CODE_BUDGET_DEFAULTS = {
  // النافذة المتحركة التي تُعدّ فيها الرموز والتخمينات
  windowHours: 24,
  // أقصى رموز تصدر لحساب واحد في النافذة لكل مجموعة (دخول/استعادة، توثيق)
  maxCodes: 8,
  // أقصى تخمينات خاطئة على حساب واحد في النافذة قبل وقف إصدار رموز جديدة
  maxWrongGuesses: 20,
  // مهلة متصاعدة بين رمزين لم يُستعمل ما قبلهما بنجاح: 60ث، 120ث، 240ث… حتى ساعة
  gapBaseSeconds: 60,
  gapMaxSeconds: 3600,
  // حسابات الموظفين والمالك لا تدخل بالرمز وحده؛ رموز إعادة تعيين كلمة المرور لها ميزانية أشد:
  // 5 تخمينات خاطئة (رمز واحد) و3 رموز في اليوم
  staffMaxWrongGuesses: 5,
  staffMaxCodes: 3,
  // بعد هذا العدد من حسابات الزبائن التي بلغت السقف في اليوم: تنبيه ملخص واحد عاجل بدل تنبيه لكل حساب
  alertAccountsPerDay: 5,
  // تنبيه عام عاجل (مرة في الساعة) إن بلغ مجموع التخمينات الخاطئة على المنصة هذا العدد في ساعة؛ لا إبطاء عام
  globalWrongPerHour: 200,
} as const;

export default () => ({
  app: {
    env: process.env.NODE_ENV ?? 'development',
    port: parseInt(process.env.PORT ?? '3000', 10),
    apiPrefix: process.env.API_PREFIX ?? 'api/v1',
    corsOrigins: process.env.CORS_ORIGINS,
    // Proxies in front of the API (Render's load balancer = 1). Lets req.ip be
    // the customer, not the proxy, so rate limits are per customer.
    trustProxyHops: parseInt(process.env.TRUST_PROXY_HOPS ?? '0', 10),
  },
  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET!,
    accessTtl: process.env.JWT_ACCESS_TTL ?? '15m',
    refreshTtl: process.env.JWT_REFRESH_TTL ?? '30d',
  },
  // ENCRYPTION_KEY_PREVIOUS: المفتاح القديم أثناء التدوير فقط (لفك التشفير)، يُحذف بعد إعادة التشفير
  crypto: { encryptionKey: process.env.ENCRYPTION_KEY!, previousKeys: process.env.ENCRYPTION_KEY_PREVIOUS },
  currency: {
    base: process.env.BASE_CURRENCY ?? 'USD',
    feedUrl: process.env.FX_FEED_URL,
  },
  redis: {
    host: process.env.REDIS_HOST ?? 'localhost',
    port: parseInt(process.env.REDIS_PORT ?? '6379', 10),
    password: process.env.REDIS_PASSWORD,
  },
  payments: {
    stripeSecretKey: process.env.STRIPE_SECRET_KEY,
    stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
  },
  notifications: {
    emailEndpoint: process.env.EMAIL_ENDPOINT,
    emailApiKey: process.env.EMAIL_API_KEY,
    emailFrom: process.env.EMAIL_FROM ?? 'no-reply@patron.io',
    fcmServerKey: process.env.FCM_SERVER_KEY,
  },
  otel: {
    enabled: process.env.OTEL_ENABLED === 'true',
    endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
    sampleRatio: Number(process.env.OTEL_SAMPLE_RATIO ?? 0.1),
    serviceName: process.env.OTEL_SERVICE_NAME ?? 'patron-api',
  },
  observability: {
    metricsToken: process.env.METRICS_TOKEN,
    logLevel: process.env.LOG_LEVEL,
  },
  security: {
    // failures per (identifier, IP) before that pair is locked for lockoutMinutes
    maxLoginAttempts: 5,
    lockoutMinutes: 15,
    // failures from one IP, across every identifier, before that IP is locked
    maxIpFailures: 30,
    // جلسة الموظف تنتهي بعد هذه المدة من الدخول مهما جُدِّدت؛ جلسات الزبائن بلا سقف
    staffSessionDays: 14,
    otpTtlSeconds: 300,
    // an email or a text can take a while to arrive
    emailOtpTtlSeconds: 900,
    smsOtpTtlSeconds: 600,
    // codes the owner sends by hand over WhatsApp need time to reach the customer
    relayedOtpTtlSeconds: 1800,
    maxCodeAttempts: 5,
    resendCooldownSeconds: 60,
    codeBudget: { ...CODE_BUDGET_DEFAULTS },
  },
  /** الرد الآلي على واتساب (Meta Cloud API). القيم أسرار في الخادم، والتشغيل من لوحة الإدارة. */
  whatsapp: {
    accessToken: process.env.WHATSAPP_ACCESS_TOKEN || undefined,
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || undefined,
    appSecret: process.env.WHATSAPP_APP_SECRET || undefined,
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || undefined,
    apiVersion: process.env.WHATSAPP_API_VERSION || 'v27.0',
  },
  auth: {
    /** owner_relay (default: the owner sends codes by WhatsApp) | twilio_verify | capture (tests) */
    otpProvider: process.env.OTP_PROVIDER || 'owner_relay',
    twilio: {
      accountSid: process.env.TWILIO_ACCOUNT_SID,
      authToken: process.env.TWILIO_AUTH_TOKEN,
      verifyServiceSid: process.env.TWILIO_VERIFY_SERVICE_SID,
      /** sms (default) or whatsapp — Twilio Verify delivers on either. */
      channel: process.env.TWILIO_VERIFY_CHANNEL || 'sms',
    },
    /** resend | capture (tests) | disabled; unset = resend when RESEND_API_KEY is present. */
    emailProvider: process.env.EMAIL_PROVIDER || undefined,
    resendApiKey: process.env.RESEND_API_KEY || undefined,
    emailFrom: process.env.EMAIL_FROM || undefined,
    webauthn: {
      rpId: process.env.WEBAUTHN_RP_ID || undefined,
      rpName: process.env.WEBAUTHN_RP_NAME ?? 'patron',
      /** The store's address(es); comma-separated when there are several. */
      origins: process.env.WEBAUTHN_ORIGINS || process.env.STOREFRONT_URL,
    },
  },
});
