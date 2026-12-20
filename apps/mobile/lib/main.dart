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

typedef CatalogLoader = Future<CatalogPage> Function({
  required String search,
  required String currency,
  required int page,
});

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
  });

  factory CatalogProduct.fromJson(Map<String, dynamic> json) {
    final category = json['category'];
    final image = json['imageUrl'];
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

  String get priceLabel {
    final label = currency == 'MRU' ? 'أوقية' : currency == 'XOF' ? 'فرنك CFA' : currency;
    return '$price $label';
  }

  String get statusLabel {
    if (!available) return 'غير متوفر';
    if (deferred) {
      final minutes = deferredMinutes;
      return minutes != null && minutes > 0
          ? 'يُسلّم خلال $minutes دقيقة'
          : 'قيد التجهيز بعد الدفع';
    }
    return 'متوفر';
  }

  String get link => Uri.parse(storeBase).resolve('/products/${Uri.encodeComponent(sku)}').toString();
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
Future<CatalogPage> fetchCatalog({required String search, required String currency, required int page}) async {
  final base = apiBase.endsWith('/') ? apiBase.substring(0, apiBase.length - 1) : apiBase;
  final uri = Uri.parse('$base/catalog/products').replace(queryParameters: {
    'currency': currency,
    'page': '$page',
    'limit': '24',
    if (search.isNotEmpty) 'search': search,
  });
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 12);
  try {
    final request = await client.getUrl(uri).timeout(const Duration(seconds: 15));
    request.headers.set(HttpHeaders.acceptHeader, 'application/json');
    final response = await request.close().timeout(const Duration(seconds: 15));
    if (response.statusCode != HttpStatus.ok) throw const FormatException('catalog unavailable');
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
      theme: ThemeData(colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xFF087C70)), useMaterial3: true),
      darkTheme: ThemeData(colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xFF087C70), brightness: Brightness.dark), useMaterial3: true),
      builder: (context, child) => Directionality(textDirection: TextDirection.rtl, child: child ?? const SizedBox.shrink()),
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

class _HomePageState extends State<HomePage> {
  final _searchController = TextEditingController();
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
    _searchController.dispose();
    super.dispose();
  }

  Future<CatalogPage> _request() => widget.loadProducts(search: _search, currency: _currency, page: _page);

  void _reload({int page = 1}) {
    setState(() {
      _page = page;
      _future = _request();
    });
  }

  void _submitSearch() {
    _search = _searchController.text.trim();
    FocusScope.of(context).unfocus();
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
          Padding(
            padding: const EdgeInsetsDirectional.only(end: 16),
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
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              margin: const EdgeInsets.fromLTRB(16, 8, 16, 12),
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(color: colors.primaryContainer, borderRadius: BorderRadius.circular(22)),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('البطاقات والألعاب الرقمية', style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.bold, color: colors.onPrimaryContainer)),
                  const SizedBox(height: 8),
                  Text('تصفّح المنتجات والأسعار. الشراء من متجر PATRON عبر الويب.', style: TextStyle(color: colors.onPrimaryContainer)),
                  const SizedBox(height: 14),
                  TextField(
                    key: const ValueKey('catalog-search'),
                    controller: _searchController,
                    textInputAction: TextInputAction.search,
                    onSubmitted: (_) => _submitSearch(),
                    decoration: InputDecoration(
                      filled: true,
                      fillColor: colors.surface,
                      hintText: 'ابحث عن لعبة أو بطاقة',
                      border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide.none),
                      suffixIcon: IconButton(tooltip: 'بحث', icon: const Icon(Icons.search), onPressed: _submitSearch),
                    ),
                  ),
                ],
              ),
            ),
            Expanded(
              child: FutureBuilder<CatalogPage>(
                future: _future,
                builder: (context, snapshot) {
                  if (snapshot.connectionState != ConnectionState.done) {
                    return const Center(child: CircularProgressIndicator());
                  }
                  if (snapshot.hasError || !snapshot.hasData) {
                    return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
                      const Icon(Icons.cloud_off, size: 40),
                      const Padding(padding: EdgeInsets.all(12), child: Text('تعذّر تحميل المنتجات. تحقق من الاتصال.')),
                      FilledButton(onPressed: () => _reload(page: _page), child: const Text('إعادة المحاولة')),
                    ]));
                  }
                  final result = snapshot.data!;
                  if (result.products.isEmpty) {
                    return const Center(child: Text('لا توجد منتجات مطابقة.'));
                  }
                  return Column(
                    children: [
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
                        child: Row(children: [Text('النتائج: ${result.total}'), const Spacer(), Text('صفحة $_page من ${result.pages}')]),
                      ),
                      Expanded(
                        child: RefreshIndicator(
                          onRefresh: _refresh,
                          child: ListView.separated(
                            padding: const EdgeInsets.all(16),
                            physics: const AlwaysScrollableScrollPhysics(),
                            itemCount: result.products.length,
                            separatorBuilder: (_, index) => const SizedBox(height: 8),
                            itemBuilder: (context, index) => _ProductCard(product: result.products[index]),
                          ),
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                        child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                          OutlinedButton(onPressed: _page > 1 ? () => _reload(page: _page - 1) : null, child: const Text('السابق')),
                          FilledButton(onPressed: _page < result.pages ? () => _reload(page: _page + 1) : null, child: const Text('التالي')),
                        ]),
                      ),
                    ],
                  );
                },
              ),
            ),
          ],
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
    final image = product.image;
    final uri = image == null ? null : Uri.tryParse(image.startsWith('/') ? Uri.parse(storeBase).resolve(image).toString() : image);
    final placeholder = Icon(Icons.card_giftcard, size: 30, color: colors.primary);
    return Card(
      clipBehavior: Clip.antiAlias,
      margin: EdgeInsets.zero,
      child: ListTile(
        contentPadding: const EdgeInsets.all(12),
        leading: Container(
          width: 58,
          height: 58,
          decoration: BoxDecoration(color: colors.primaryContainer, borderRadius: BorderRadius.circular(12)),
          clipBehavior: Clip.antiAlias,
          child: uri != null && uri.scheme == 'https'
              ? Image.network(uri.toString(), fit: BoxFit.contain, errorBuilder: (_, error, stackTrace) => placeholder)
              : placeholder,
        ),
        title: Text(product.name, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600)),
        subtitle: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (product.category.isNotEmpty) Text(product.category, maxLines: 1, overflow: TextOverflow.ellipsis),
            Text(product.priceLabel, style: TextStyle(color: colors.primary, fontWeight: FontWeight.bold)),
            Text(product.statusLabel),
          ],
        ),
        trailing: const Icon(Icons.chevron_left),
        onTap: () => showModalBottomSheet<void>(
          context: context,
          showDragHandle: true,
          builder: (sheetContext) => SafeArea(child: Padding(
            padding: const EdgeInsets.all(20),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text(product.name, style: Theme.of(sheetContext).textTheme.titleLarge),
              const SizedBox(height: 12),
              Text(product.priceLabel, style: Theme.of(sheetContext).textTheme.headlineSmall),
              Text(product.statusLabel),
              const SizedBox(height: 16),
              FilledButton.icon(
                onPressed: () async {
                  await Clipboard.setData(ClipboardData(text: product.link));
                  if (!sheetContext.mounted) return;
                  ScaffoldMessenger.of(sheetContext).showSnackBar(const SnackBar(content: Text('نُسخ رابط المنتج. افتحه في المتصفح.')));
                },
                icon: const Icon(Icons.copy),
                label: const Text('نسخ رابط المنتج'),
              ),
            ]),
          )),
        ),
      ),
    );
  }
}
