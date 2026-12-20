# تطبيق PATRON للعميل — المرحلة الأولى

كتالوج Flutter أصلي للهواتف (Android وiOS) باللغة العربية، مع دعم الوضع الداكن. يقرأ المنتجات الفعلية من واجهة المتجر العامة، ويعرض أسعار MRU وXOF كما يحسبها الخادم، وحالة التوفر والتسليم المؤجل والصور. يدعم البحث، الصفحات، إعادة التحميل، تفاصيل المنتج ونسخ رابط المتجر. لا يرسل طلبات شراء ولا يعدل الرصيد.

## التشغيل على جهاز تطوير

يتطلب Flutter SDK >= 3.5. مجلدات المنصات لم تُحفظ في المستودع بعد.

```bash
cd apps/mobile
flutter create --platforms=android,ios .
flutter pub get
flutter analyze
flutter test
flutter run
```

قبل بناء إصدار Android أضف إذن الإنترنت داخل عنصر manifest (خارج application) في android/app/src/main/AndroidManifest.xml:

```xml
<uses-permission android:name="android.permission.INTERNET" />
```

توجد روابط افتراضية عامة في الكود؛ يمكن تغييرها دون تعديل المصدر:

```bash
flutter run --dart-define=PATRON_API_URL=https://p01--patron-api--z68dcsf5my2d.code.run/api/v1 --dart-define=PATRON_STORE_URL=https://p01--patron-store--z68dcsf5my2d.code.run
```

واجهة الكتالوج للقراءة فقط؛ لا مفاتيح سرية فيها. الاختبارات تستخدم بيانات اصطناعية ولا تتصل بالموردين. لم يُبنَ APK للتوزيع بعد، وتسجيل الدخول والسلة والطلبات والمحفظة والدفع داخل التطبيق مراحل لاحقة. لا يعد دمج هذه المرحلة نشرًا لتطبيق قابل للتثبيت.
