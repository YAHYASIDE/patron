import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

const apiBase = String.fromEnvironment(
  'PATRON_API_URL',
  defaultValue: 'https://p01--patron-api--z68dcsf5my2d.code.run/api/v1',
);
const storeBase = String.fromEnvironment(
  'PATRON_STORE_URL',
  defaultValue: 'https://p01--patron-store--z68dcsf5my2d.code.run',
);

typedef CatalogLoader =
    Future<CatalogPage> Function({required String search, required String currency, required int page});

class CatalogProduct {
  const CatalogProduct({
    required this.sku,
    required this.name,
    required this.price,
    required this.currency,
    required this.available,
    this.image,
    this.deferred = false,
    this.deferredMinutes,
    this.category = '',
    this.airtimeCountry,
    this.airtimeOperator,
  });

  factory CatalogProduct.fromJson(Map<String, dynamic> json) {
    final category = json['category'];
    final image = json['imageUrl'];
    final details = json['metadata'];
    final airtime = category is Map && category['slug'] == 'intl-airtime';
    final brand = airtime && details is Map ? details['cardBrand'] : null;
    final region = airtime && details is Map ? details['area'] : null;
    final nameAr = json['nameAr']?.toString().trim() ?? '';
    return CatalogProduct(
      sku: json['sku'] as String,
      name: nameAr.isNotEmpty ? nameAr : json['nameEn'].toString(),
      price: json['sellPrice'].toString(),
      currency: json['currency'] as String,
      available: json['inStock'] == true,
      deferred: json['deferredDelivery'] == true,
      deferredMinutes: (json['deferredMinutes'] as num?)?.toInt(),
      image: image is String ? image : null,
      airtimeCountry: brand is Map ? brand['key']?.toString() : null,
      airtimeOperator: region is Map ? region['code']?.toString() : null,
      category: category is Map ? category['nameAr']?.toString() ?? '' : '',
    );
  }

  final String sku;
  final String name;
  final String price;
  final String currency;
  final bool available;
  final bool deferred;
  final int? deferredMinutes;
  final String? image;
  final String category;
  final String? airtimeCountry;
  final String? airtimeOperator;

  String get priceLabel {
    final label = currency == 'MRU'
        ? 'أوقية'
        : currency == 'XOF'
        ? 'فرنك CFA'
        : currency;
    return '$price $label';
  }

  String get statusLabel {
    if (!available) return 'غير متوفر';
    if (deferred) {
      final minutes = deferredMinutes;
      return minutes != null && minutes > 0 ? 'يُسلّم خلال $minutes دقيقة' : 'قيد التجهيز بعد الدفع';
    }
    return 'متوفر';
  }

  String get link {
    final country = airtimeCountry ?? '';
    final network = airtimeOperator ?? '';
    final root = Uri.parse(storeBase);
    if (RegExp(r'^[a-z]{2}$').hasMatch(country) && RegExp(r'^OP[0-9]{1,9}$').hasMatch(network)) {
      return root.resolve('/airtime').replace(queryParameters: {'c': country, 'op': network}).toString();
    }
    return root.resolve('/products/${Uri.encodeComponent(sku)}').toString();
  }
}

class CatalogPage {
  const CatalogPage({required this.products, required this.pages, required this.total});

  factory CatalogPage.fromJson(Map<String, dynamic> json) {
    final data = json['data'] as List<dynamic>;
    final meta = json['meta'] as Map<String, dynamic>;
    return CatalogPage(
      products: data.map((item) => CatalogProduct.fromJson(item as Map<String, dynamic>)).toList(),
      pages: (meta['pages'] as num).toInt(),
      total: (meta['total'] as num).toInt(),
    );
  }

  final List<CatalogProduct> products;
  final int pages;
  final int total;
}

// الكتالوج العام فقط، بلا دخول أو كتابة أو طلبات دفع.
Future<CatalogPage> fetchCatalog({
  required String search,
  required String currency,
  required int page,
}) async {
  final base = apiBase.endsWith('/') ? apiBase.substring(0, apiBase.length - 1) : apiBase;
  final uri = Uri.parse('$base/catalog/products').replace(
    queryParameters: {
      'currency': currency,
      'page': '$page',
      'limit': '24',
      if (search.isNotEmpty) 'search': search,
    },
  );
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 12);
  try {
    final request = await client.getUrl(uri).timeout(const Duration(seconds: 15));
    request.headers.set(HttpHeaders.acceptHeader, 'application/json');
    final response = await request.close().timeout(const Duration(seconds: 15));
    if (response.statusCode != HttpStatus.ok) {
      throw const FormatException('catalog unavailable');
    }
    final raw = await response.transform(utf8.decoder).join().timeout(const Duration(seconds: 15));
    return CatalogPage.fromJson(jsonDecode(raw) as Map<String, dynamic>);
  } finally {
    client.close(force: true);
  }
}

void main() => runApp(const PatronApp());

class PatronApp extends StatelessWidget {
  const PatronApp({super.key, this.loadProducts = fetchCatalog});
  final CatalogLoader loadProducts;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Patron',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xFF087C70)),
        useMaterial3: true,
      ),
      darkTheme: ThemeData(
        colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xFF087C70), brightness: Brightness.dark),
        useMaterial3: true,
      ),
      builder: (context, child) =>
          Directionality(textDirection: TextDirection.rtl, child: child ?? const SizedBox.shrink()),
      home: HomePage(loadProducts: loadProducts),
    );
  }
}

class HomePage extends StatefulWidget {
  const HomePage({super.key, required this.loadProducts});
  final CatalogLoader loadProducts;

  @override
  State<HomePage> createState() => _HomePageState();
}

enum StoreTool {
  photo('البحث بصورة', 'photo'),
  guide('مساعد باترون', 'guide');

  const StoreTool(this.title, this.query);
  final String title;
  final String query;
  String get link => Uri.parse(storeBase).resolve('/products?$query=1').toString();
}

Future<void> _openTool(BuildContext context, StoreTool tool) async {
  const channel = MethodChannel('mr.patron/store');
  FocusScope.of(context).unfocus();
  try {
    if (await channel.invokeMethod<bool>('openTool', tool.link) == true) return;
  } on MissingPluginException {
    // المنصات دون جسر فتح المتصفّح تستخدم رابطًا قابلًا للنسخ.
  } on PlatformException {
    // قد لا يتوفر متصفح على الجهاز.
  }
  if (!context.mounted) return;
  await showDialog<void>(
    context: context,
    builder: (dialog) => AlertDialog(
      title: Text(tool.title),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('افتح هذا الرابط في المتصفح لاستخدام الأداة.'),
          const SizedBox(height: 12),
          SelectableText(tool.link, textDirection: TextDirection.ltr),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(dialog), child: const Text('إغلاق')),
        FilledButton.icon(
          onPressed: () async {
            await Clipboard.setData(ClipboardData(text: tool.link));
            if (dialog.mounted) Navigator.pop(dialog);
          },
          icon: const Icon(Icons.copy),
          label: const Text('نسخ الرابط'),
        ),
      ],
    ),
  );
}

class _HomePageState extends State<HomePage> {
  final _searchController = TextEditingController();
  final _scroll = ScrollController();
  Timer? _typing;
  String _search = '';
  String _currency = 'MRU';
  int _page = 1;
  late Future<CatalogPage> _future;

  @override
  void initState() {
    super.initState();
    _future = _request();
  }

  @override
  void dispose() {
    _typing?.cancel();
    _searchController.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<CatalogPage> _request() => widget.loadProducts(search: _search, currency: _currency, page: _page);

  void _reload({int page = 1}) {
    if (_scroll.hasClients && page != _page) _scroll.jumpTo(0);
    setState(() {
      _page = page;
      _future = _request();
    });
  }

  void _submitSearch({String? word, bool dismiss = true}) {
    _typing?.cancel();
    if (word != null) _searchController.text = word;
    if (dismiss) FocusScope.of(context).unfocus();
    final next = _searchController.text.trim().replaceAll(RegExp(r'\s+'), ' ');
    if (next == _search && _page == 1) return;
    _search = next;
    _reload();
  }

  Future<void> _refresh() async {
    _reload(page: _page);
    try {
      await _future;
    } catch (_) {
      // تعرض الواجهة حالة الخطأ وزر إعادة المحاولة.
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(
        title: const Text('PATRON', style: TextStyle(fontWeight: FontWeight.w900, letterSpacing: 1.5)),
        actions: [
          IconButton(
            tooltip: StoreTool.guide.title,
            onPressed: () => _openTool(context, StoreTool.guide),
            icon: Icon(Icons.smart_toy_outlined, color: colors.primary),
          ),
          Padding(
            padding: const EdgeInsetsDirectional.only(end: 12),
            child: DropdownButton<String>(
              value: _currency,
              underline: const SizedBox.shrink(),
              items: const [
                DropdownMenuItem(value: 'MRU', child: Text('MRU · أوقية')),
                DropdownMenuItem(value: 'XOF', child: Text('XOF · CFA')),
              ],
              onChanged: (value) {
                if (value == null || value == _currency) return;
                _currency = value;
                _reload();
              },
            ),
          ),
        ],
      ),
      body: SafeArea(
        child: RefreshIndicator(
          onRefresh: _refresh,
          child: FutureBuilder<CatalogPage>(
            future: _future,
            builder: (context, snapshot) {
              final result = snapshot.data;
              return CustomScrollView(
                controller: _scroll,
                keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                physics: const AlwaysScrollableScrollPhysics(),
                slivers: [
                  SliverToBoxAdapter(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          if (_search.isEmpty && _page == 1 && MediaQuery.viewInsetsOf(context).bottom == 0)
                            const _Welcome(),
                          TextField(
                            key: const ValueKey('catalog-search'),
                            controller: _searchController,
                            maxLength: 100,
                            textInputAction: TextInputAction.search,
                            onChanged: (_) {
                              _typing?.cancel();
                              _typing = Timer(
                                const Duration(milliseconds: 380),
                                () => _submitSearch(dismiss: false),
                              );
                            },
                            onSubmitted: (_) => _submitSearch(),
                            decoration: InputDecoration(
                              counterText: '',
                              filled: true,
                              fillColor: colors.surfaceContainerHigh,
                              hintText: 'لعبة، بطاقة أو شبكة هاتف',
                              border: OutlineInputBorder(
                                borderRadius: BorderRadius.circular(16),
                                borderSide: BorderSide.none,
                              ),
                              prefixIcon: IconButton(
                                tooltip: 'بحث',
                                icon: const Icon(Icons.search_rounded),
                                onPressed: () => _submitSearch(),
                              ),
                              suffixIcon: ValueListenableBuilder<TextEditingValue>(
                                valueListenable: _searchController,
                                builder: (context, value, child) => Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    if (value.text.isNotEmpty)
                                      IconButton(
                                        tooltip: 'مسح البحث',
                                        icon: const Icon(Icons.close_rounded),
                                        onPressed: () => _submitSearch(word: ''),
                                      ),
                                    IconButton(
                                      tooltip: StoreTool.photo.title,
                                      onPressed: () => _openTool(context, StoreTool.photo),
                                      icon: Icon(Icons.photo_camera_outlined, color: colors.primary),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                          const SizedBox(height: 8),
                          SingleChildScrollView(
                            scrollDirection: Axis.horizontal,
                            child: Row(
                              children: [
                                for (final item in const [
                                  'رصيد هاتف',
                                  'شبكات تونس',
                                  'Ooredoo',
                                  'اتصالات تونس',
                                  'Orange Tunisie',
                                  'ببجي',
                                  'Free Fire',
                                  'TikTok',
                                ])
                                  Padding(
                                    padding: const EdgeInsetsDirectional.only(end: 8),
                                    child: ChoiceChip(
                                      label: Text(item),
                                      selected: _search == item,
                                      onSelected: (yes) => _submitSearch(word: yes ? item : ''),
                                    ),
                                  ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  if (snapshot.connectionState != ConnectionState.done)
                    const SliverToBoxAdapter(
                      child: Padding(
                        padding: EdgeInsets.all(32),
                        child: Center(child: CircularProgressIndicator()),
                      ),
                    )
                  else if (snapshot.hasError || result == null)
                    SliverToBoxAdapter(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          const Icon(Icons.cloud_off, size: 40),
                          const Padding(
                            padding: EdgeInsets.all(12),
                            child: Text('تعذّر تحميل المنتجات. تحقق من الاتصال.'),
                          ),
                          FilledButton(
                            onPressed: () => _reload(page: _page),
                            child: const Text('إعادة المحاولة'),
                          ),
                        ],
                      ),
                    )
                  else if (result.products.isEmpty)
                    SliverToBoxAdapter(
                      child: Column(
                        children: [
                          const Padding(padding: EdgeInsets.all(20), child: Text('لا توجد منتجات مطابقة.')),
                          if (_search.isNotEmpty)
                            OutlinedButton(
                              onPressed: () => _submitSearch(word: ''),
                              child: const Text('كل المنتجات'),
                            ),
                        ],
                      ),
                    )
                  else ...[
                    SliverToBoxAdapter(
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                        child: Wrap(
                          alignment: WrapAlignment.spaceBetween,
                          children: [
                            Text(
                              'النتائج: ${result.total}',
                              style: const TextStyle(fontWeight: FontWeight.bold),
                            ),
                            Text('صفحة $_page من ${result.pages}'),
                          ],
                        ),
                      ),
                    ),
                    SliverPadding(
                      padding: const EdgeInsets.symmetric(horizontal: 16),
                      sliver: SliverList.builder(
                        itemCount: result.products.length,
                        itemBuilder: (context, index) => _ProductCard(product: result.products[index]),
                      ),
                    ),
                    SliverToBoxAdapter(
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                        child: Wrap(
                          alignment: WrapAlignment.spaceBetween,
                          children: [
                            OutlinedButton(
                              onPressed: _page > 1 ? () => _reload(page: _page - 1) : null,
                              child: const Text('السابق'),
                            ),
                            FilledButton(
                              onPressed: _page < result.pages ? () => _reload(page: _page + 1) : null,
                              child: const Text('التالي'),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ],
                ],
              );
            },
          ),
        ),
      ),
    );
  }
}

class _Welcome extends StatelessWidget {
  const _Welcome();

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: 14),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(22),
        gradient: const LinearGradient(colors: [Color(0xFF00302E), Color(0xFF064740)]),
      ),
      clipBehavior: Clip.antiAlias,
      child: Row(
        children: [
          const Expanded(
            child: Padding(
              padding: EdgeInsets.fromLTRB(4, 14, 16, 14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'البطاقات والألعاب الرقمية',
                    style: TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 19),
                  ),
                  SizedBox(height: 6),
                  Text(
                    'أكمل شراءك في متجر باترون.',
                    style: TextStyle(color: Color(0xFFCAF8EA), fontSize: 12),
                  ),
                ],
              ),
            ),
          ),
          Flexible(
            child: Image.asset(
              'assets/patron-hero.webp',
              height: 120,
              fit: BoxFit.contain,
              excludeFromSemantics: true,
            ),
          ),
        ],
      ),
    );
  }
}

// ترتيب الأغلفة في لوحة مشتركة مع المتجر، من اليسار لليمين.
int coverFor(CatalogProduct product) {
  final words = '${product.name} ${product.category} ${product.sku}'.toLowerCase();
  if (RegExp(r'starlink|star net|ستار ?لينك|ستار نت').hasMatch(words)) {
    return 7;
  }
  if (RegExp(
    r'رصيد (?:ال)?(?:هاتف|جوال|موبايل)|شبكة|شريحة|اتصالات|هاتف|mobile-topup|أوريدو|اوريدو|ماتل|موريتل|شنقيتل|ooredoo|orido|telecom|airtime|orange tunisi|mauritel|mattel|chinguitel|esim',
  ).hasMatch(words)) {
    return 1;
  }
  if (RegExp(
    r'visa|master ?card|amex|rewarble|paypal|wallet|فيزا|ماستر|محفظة|بطاقات الدفع',
  ).hasMatch(words)) {
    return 3;
  }
  if (RegExp(r'spotify|anghami|itunes|deezer|music|سبوتيفاي|موسيقى|أنغامي|انغامي').hasMatch(words)) {
    return 5;
  }
  if (RegExp(
    r'نتف|فيلم|يوتيوب|شاهد|اشتراك|netflix|youtube|shahid|disney|video|tiktok|تيك توك',
  ).hasMatch(words)) {
    return 4;
  }
  if (RegExp(r'تسوق|أمازون|امازون|amazon|noon|walmart|ikea|shopping|ebay|adidas|nike').hasMatch(words)) {
    return 6;
  }
  if (RegExp(
    r'لعبة|ألعاب|العاب|شدات|ببجي|ستيم|بلايستيشن|فري فاير|game|gta|steam|pubg|free ?fire|xbox|playstation|roblox|fortnite|valorant|pc-keys',
  ).hasMatch(words)) {
    return 0;
  }
  return 2;
}

Uri? catalogImage(String? source) {
  final image = source?.trim() ?? '';
  if (image.isEmpty || image.startsWith('//') || image.contains('\\')) {
    return null;
  }
  final parsed = Uri.tryParse(image);
  if (parsed == null || parsed.path.toLowerCase().endsWith('.svg')) return null;
  final uri = image.startsWith('/uploads/')
      ? Uri.parse(apiBase).replace(
          path: Uri.parse(apiBase).path.replaceFirst(RegExp(r'/$'), '') + parsed.path,
          query: parsed.query,
        )
      : image.startsWith('/')
      ? Uri.parse(storeBase).resolveUri(parsed)
      : parsed;
  return uri.scheme == 'https' && uri.host.isNotEmpty && uri.userInfo.isEmpty ? uri : null;
}

class _Cover extends StatelessWidget {
  const _Cover(this.product, {required this.side});
  final CatalogProduct product;
  final double side;
  @override
  Widget build(BuildContext context) {
    final index = coverFor(product);
    final uri = catalogImage(product.image);
    final art = Stack(
      fit: StackFit.expand,
      children: [
        Positioned(
          left: -side * (index % 4),
          top: -side * (index ~/ 4),
          width: side * 4,
          height: side * 2,
          child: Image.asset('assets/patron-covers.webp', fit: BoxFit.fill, excludeFromSemantics: true),
        ),
      ],
    );
    return Transform(
      alignment: Alignment.center,
      transform: Matrix4.identity()
        ..setEntry(3, 2, 0.001)
        ..rotateY(0.13)
        ..rotateZ(-0.035),
      child: Container(
        width: side,
        height: side,
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(
          color: Theme.of(context).colorScheme.surfaceContainerHigh,
          borderRadius: BorderRadius.circular(16),
          boxShadow: const [BoxShadow(color: Color(0x270A4442), blurRadius: 9, offset: Offset(0, 5))],
        ),
        child: uri == null
            ? art
            : Image.network(
                uri.toString(),
                fit: BoxFit.contain,
                cacheWidth: 360,
                excludeFromSemantics: true,
                frameBuilder: (context, child, frame, sync) => frame == null ? art : child,
                errorBuilder: (context, error, stackTrace) => art,
              ),
      ),
    );
  }
}

class _ProductCard extends StatelessWidget {
  const _ProductCard({required this.product});
  final CatalogProduct product;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Card(
      clipBehavior: Clip.antiAlias,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(20),
        side: BorderSide(color: colors.outlineVariant),
      ),
      margin: const EdgeInsets.only(bottom: 12),
      color: colors.surface,
      elevation: 1,
      child: InkWell(
        onTap: () => _details(context),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 12),
          child: Row(
            children: [
              _Cover(product, side: 82),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (product.category.isNotEmpty)
                      Text(
                        product.category,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    Text(
                      product.name,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontWeight: FontWeight.bold),
                    ),
                    const SizedBox(height: 6),
                    Wrap(
                      spacing: 12,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Text(
                          product.priceLabel,
                          style: TextStyle(color: colors.primary, fontWeight: FontWeight.w800),
                        ),
                        Text(
                          product.statusLabel,
                          style: TextStyle(
                            fontSize: 12,
                            color: product.available ? colors.onSurfaceVariant : colors.error,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              Icon(Icons.chevron_left, color: colors.primary),
            ],
          ),
        ),
      ),
    );
  }

  void _details(BuildContext context) {
    showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (sheetContext) => SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Center(child: _Cover(product, side: 122)),
              const SizedBox(height: 18),
              Text(product.name, style: Theme.of(sheetContext).textTheme.titleLarge),
              const SizedBox(height: 12),
              Text(product.priceLabel, style: Theme.of(sheetContext).textTheme.headlineSmall),
              Text(product.statusLabel),
              const SizedBox(height: 16),
              FilledButton.icon(
                onPressed: () async {
                  await Clipboard.setData(ClipboardData(text: product.link));
                  if (!sheetContext.mounted) return;
                  ScaffoldMessenger.of(
                    sheetContext,
                  ).showSnackBar(const SnackBar(content: Text('نُسخ رابط المنتج. افتحه في المتصفح.')));
                },
                icon: const Icon(Icons.copy),
                label: const Text('نسخ رابط المنتج'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
