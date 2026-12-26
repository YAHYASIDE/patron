/** حدود الحجم والأبعاد قبل فك الصورة لحماية ذاكرة الهواتف. */
export function imageDimensions(v: DataView, type: string): [number, number] | null {
  if (v.byteLength < 32) return null;
  const u8 = (i: number) => v.getUint8(i);
  const u16 = (i: number) => v.getUint16(i);
  const u32 = (i: number) => v.getUint32(i);
  if (type === 'image/png' && u32(0) === 0x89504e47 && u32(4) === 0x0d0a1a0a && u32(12) === 0x49484452) {
    return [u32(16), u32(20)];
  }
  if (type === 'image/webp' && u32(0) === 0x52494646 && u32(8) === 0x57454250) {
    const le = (i: number) => v.getUint16(i, true);
    if (u32(12) === 0x56503820 && u16(23) === 0x9d01 && u8(25) === 0x2a) return [le(26) & 16383, le(28) & 16383];
    if (u32(12) === 0x5650384c && u8(20) === 47) return [(le(21) & 16383) + 1, ((v.getUint32(21, true) >>> 14) & 16383) + 1];
    if (u32(12) === 0x56503858 && !(u8(20) & 2)) return [le(24) + 65536 * u8(26) + 1, le(27) + 65536 * u8(29) + 1];
  }
  if (type === 'image/jpeg' && u16(0) === 0xffd8) {
    for (let i = 2; i + 9 <= v.byteLength && u8(i) === 255;) {
      if (u8(i + 1) === 255) { i++; continue; }
      const size = u16(i + 2);
      if (size < 2) return null;
      if ([192, 193, 194].includes(u8(i + 1)) && size >= 8) return [u16(i + 7), u16(i + 5)];
      i += 2 + size;
    }
  }
  return null;
}

export async function drawPhoto(file: File, canvas: HTMLCanvasElement, signal: AbortSignal) {
  if (file.size === 0 || file.size > 8 * 1024 * 1024) throw new Error('size');
  let dims = imageDimensions(new DataView(await file.slice(0, 524288).arrayBuffer()), file.type);
  if (!dims && file.type === 'image/jpeg' && file.size > 524288 && !signal.aborted) {
    dims = imageDimensions(new DataView(await file.arrayBuffer()), file.type);
  }
  if (!dims || !dims[0] || !dims[1] || Math.max(...dims) > 8192 || dims[0] * dims[1] > 24_000_000) throw new Error('size');
  if (signal.aborted) throw new Error('abort');
  const bitmap = await createImageBitmap(file);
  try {
    if (signal.aborted) throw new Error('abort');
    const scale = Math.min(2, 1440 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('canvas');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }
}

const brands: [string, RegExp][] = [
  ['Ooredoo', /o{1,2}r(?:ee?|i)do{1,2}|00red00|اوريدو|اريدو|اوريدوو/],
  ['Tunisie Telecom', /tunis(?:ie|ia)telecom|اتصالاتتونس|تونسيتيليكوم|تونيزيتيليكوم/],
  ['Orange Tunisie', /orangetunis|اورانجتونس/],
  ['Orange', /orange|اورانج|اورنج/],
  ['Mauritel', /mauritel|موريتل|موڤموريتل/],
  ['Chinguitel', /chinguitel|شنقيتل/],
  ['Mattel', /mattel|ماتل/],
  ['Moov', /moov|موف/],
  ['PUBG', /pubg|battlegrounds|ببجي|بوبجي/],
  ['Free Fire', /freefire|فريفاير/],
  ['Call of Duty', /callofduty|كولافديوتي|كولوفديوتي/],
  ['GTA', /grandtheftauto|gta(v|5|iv)?|جراندثفت/],
  ['Mobile Legends', /mobilelegends|موبايلليجند/],
  ['Roblox', /roblox|روبلوكس/],
  ['Fortnite', /fortnite|فورتنايت/],
  ['Minecraft', /minecraft|ماينكرافت/],
  ['Valorant', /valorant|فالورانت/],
  ['Genshin Impact', /genshinimpact|جينشن/],
  ['EA Sports FC', /easportsfc|fifa|فيفا/],
  ['TikTok', /tiktok|تيكتوك/],
  ['PlayStation', /playstation|بلايستيشن/],
  ['Xbox', /xbox|اكسـ?بوكس/],
  ['Steam', /steam|ستيم/],
  ['Google Play', /googleplay|جوجلبلاي|غوغلبلاي/],
  ['App Store', /appstore|itunes|ابستور/],
  ['Netflix', /netflix|نتفلكس/],
  ['Spotify', /spotify|سبوتيفاي/],
  ['Shahid', /shahid|شاهد/],
  ['Anghami', /anghami|انغامي/],
  ['Counter Strike', /counterstrike/],
  ['Spider Man', /spiderman/],
  ['Code Vein', /codevein/],
  ['Secret Neighbor', /secretneighbor/],
];

export function photoSearchTerm(text: string): string {
  const words = text.slice(0, 3000).normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f\u064b-\u065f]/g, '');
  const compact = words.replace(/[^\p{L}\p{N}]/gu, '');
  const brand = brands.find(([label, pattern]) => {
    if (label === 'GTA' && !/grandtheftauto|جراندثفت/.test(compact)) return /\bg\s*t\s*a(?:v|5|iv|vi|6)?\b/.test(words);
    if (label === 'Ooredoo' && !/اوريدو|اريدو|00red00/.test(compact)) return /\bo\s*o?\s*r\s*(?:e\s*e?|i)\s*d\s*o(?:\s*o)?\b/.test(words);
    return pattern.test(compact);
  });
  if (brand) return brand[0];
  // إخفاء إشارات الأسرار حتى عندما يكون المفتاح في السطر الذي يلي عنوانه.
  // الأسماء المعروفة أعلاه تعيد اسمًا ثابتًا فقط، ولا تعيد نص الصورة الخام.
  const raw = text.slice(0, 3000).normalize('NFKC').replace(/[‐‑‒–—−]/g, '-');
  const privateLabel = /\b(?:pin|puk|otp|cvv|cvc|password|passcode|passphrase|bearer|token|(?:security|private|api|secret|access|activation|product|license|recovery|redeem|voucher)[\s-]*(?:key|code|token)|mot de passe|jeton|cl[ée] de s[ée]curit[ée])(?!\p{L})|(?:token|apikey|accesskey)\b|رمز|مفتاح|سر[يّ]|كلمة\s*(?:ال)?مرور|توكن|كود/iu;
  if (privateLabel.test(raw) || /\b(?:code|secret|key)\s*[:=\r\n]/iu.test(raw)) return '';
  const title = raw.slice(0, 512).split(/[\r\n]+/).find(line => {
    const key = /\b(?:code|secret|key)\s+([a-z]{4,})\b/i.exec(line)?.[1];
    if (key && key === key.toUpperCase()) return false;
    return !/[\p{N}@:/+_=\\]/u.test(line)
      && !/\b[A-Za-z]{2,12}(?:\s*-\s*[A-Za-z]{2,12}){2,}\b/u.test(line)
      && !/\b[A-Z]{3,12}-[A-Z]{3,12}\b/u.test(line)
      && /[\p{L}]{3,}/u.test(line);
  });
  return title?.match(/[\p{L}]{2,22}/gu)?.slice(0, 4).join(' ').slice(0, 48) ?? '';
}

/**
 * بصمات لون الأغلفة المربعة الموجودة في public/art/brand.
 * لكل غلاف متوسطات 6×6 خلايا من ثلاثة ألوان، فلا يلزم تنزيل الأغلفة على الهاتف.
 * لا تكفي درجة اللون وحدها. نطلب قربًا من مرجع واحد وفارقًا عن التالي.
 */
const artSamples: [string, string][] = [
  ['PUBG', 'FBIPFBIOExEOHhkQHxoQHxoQFBIOExEOExENGhYPHxoQHhkPExEOExENW0cej24qFxQNGBQOExENFBENeFwla1MiEg8MEA4LGRYOFRINEQ8MEA4MEA4LDw0LHBgPGhcOEA4MEA4LDw0LDw0K'],
  ['Free Fire', '4VYM21QL1FEL0FcXyVcYw1UY21QL1FELzU8LyFISw1UYvVIY1FQO1GUqzmUsxlogxWc0tUwTzlEPzGAmyGQuvlYevV8srEMLyFITwUwOuUcKskQJq0IJpD8Jw1IWvE8VskQJq0IJpD8Jnj0I'],
  ['TikTok', 'CwsNCgoMCgoMFhYXFxcZFxcZCgoMCgoMCgoLFhYYFxcZFxcYCgoMCgoLKCgplJSVDw8QERESCgoLCQkLjIyNVVVWCAgKCAgJEhITDQ0ODQ0OCAgKCAgJCAgJFRUWFBQVCAgKCAgJCAgJBwcI'],
  ['Fortnite', 'WCrTVinMUyfGWTHDWDK9VjG3VinMUyfGVCvBWDG9VjG3Uy+yUyfGUCbAmoLYel3GTSivTCmpUCbATiW5mIHUWTa0RiGmQyCgVCy8Tie0SSStRiGmQyCgQB6aUy63USywRiGmQyCgQB6aPh2T'],
  ['Roblox', 'Nzk7Njg6NDY4PT5APT5AOz0/Njg6NDY4W1xeSUtMOz0/OTs9NDY4MjQ2x8fI19fXNDU3MzQ2MjQ2MjM1h4iJjY6PLC0vKistODk7NDY4Nzg6Ojs9LC0vKCkrOTs9Nzg6LC0vKistKCkrJygq'],
  ['Minecraft', 'OoEmOX0lN3kkP3wtP3kuPnYtOX0lN3kkNXUiOnYpPnYtPHMsQIAuUolCTYM9SH04TX8+QHMxQH0vT4VATIA9SXw7Q3U0M2ckOnYoNXAjMGofLmYeLGIcKl4bPHUqOXApLmYeLGIcKl4bKVoa'],
  ['PlayStation', 'AG3LAGrFAGa/DWu8D2m3D2ayAGrFAGa/CGi7DGe2D2ayD2OrAGa/AGO5VJXNcKPQB16pCVykAGO5AWGzQ4fCPoG7AVehAFOaCWW1B2GvDGGqEWGnA1WbAE+UDGWxC2GqAFagAFOaAE+UAEyO'],
  ['Xbox', 'EHgQD3UPD3EPGnUaHHMcG3AbD3UPD3EPDm4OFm8WG3AbGmwaD3EPJXwlW5pbVJNUK3crFGUUDm4ODmoODmcODWMNDGAMC1wLFW8VE2oTGGoYHGocDl0OC1gLGG4YF2oXDF8MC1wLC1gLClUK'],
  ['Steam', 'Gic2GiY1GSUzJC48JS88JS46GiY1GSUzSFFcUFhiJS46JC04GSUzGiUzsbW5kpedISo2HSYyGCMxFyIwa3J6kJWbFR8rFB0pHyk3HSc0ICo2JC05FyArExwnIis4ICo2FR8rFB0pExwnExsm'],
  ['Yalla Ludo', 'FZdKFZJIFI5FH49MIYxMIIdKFZJIFI5FE4lDG4lHIIdKH4NHG5FLJ5NTIo1NHodIM45YIYBHGoxIK5FVLI5UJYZMLYdRGHc+G4lHFoJCEXs8EXc6EHI4D241HYZIHIFFEXc6EHI4D241D2kz'],
  ['Spotify', 'EhISERERERERERoUERwVEBsUEREREREREzohE0AjEBsUDxoTEREREBQSGZdGGptIDxgSDxUREBAQEBAQF3U4FnA2Dg4ODQ0NEBYSDxQRDxgSDxsTDhAODQ0NDxgTDhcSDg4ODQ0NDQ0NDAwM'],
  ['Netflix', 'ExMTExMTEhISHBISHRERHRERExMTEhISNRASORASHRERHBAQEhISEhISgQ0Tew0SFhAQFg8PEhISERERUQ4SWQ4RDw8PDw8PGBARFhARGhAQHQ8QEQ8PDg4OGxARGQ8QDw8PDw8PDg4ODg4O'],
  ['Bigo Live', 'AJ6+AJq5AJWzDZaxD5KsD46nAJq5AJWzAJCtCY+qD46nD4miAJWzS7HFPae8JpmwRqS3CYKaAJCtAIunAIeiAIKcAH2WAHiQCY+qB4qkEIqiEoadAnmRAHOKDI2mC4egAH2WAHiQAHOKAG+F'],
  ['Shahid', 'CwsLCgoKCgoKChQRCRURCRURCgoKCgoKCgoKCRAOCRURCRURCgoKDCYdDUs2DUMxCzYoCRANCgoKCQoKCQoKCQoKCAkJCAgIChEPCQ0MCQ0MCA0LCAgICAgIChQRChMQCAgICAgICAgIBwcH'],
  ['Anghami', 'dyu5dCq0cCiudDKtcjOobzKjdCq0cCiubSepbi2mbzKjazCecCiuk2DAlGO9jV23j2O2ZCqWbSepaiejbTCiYySYXyOTWyGNbi2maCifZyqbZCqWWyGNVx+HbS+iaS2dXiKSWyGNVx+HVB6C'],
  ['Telegram', 'IZnTIJXMH5DGKZLDKo69KYq3IJXMH5DGTaTOVKTKKYq3KIayH5DGI47B1OjxudnoJoSxIn6pHozAHYe5lMTbiLvTGnmmGXWgJYu8IIS0K4eyKoOtGXWgGHCaJ4m3JYSwGnmmGXWgGHCaF2yT'],
  ['Snapchat', '+PUA8O0A6eYA19QBzswBx8UB8O0A6eYAyscCvLkDx8UBwL4B6eYA4d8AXVwLWFcLxsQAvbsB4d8A2dcAe3oIdnUIw8EAvLoA09EBzMoBv70BubcBu7kAtbMAyscBw8EBxMEAvLoAtbMArasA'],
];

export function recognizeCover(pixels: Uint8ClampedArray) {
  if (pixels.length !== 96 * 96 * 4) return '';
  const sum = new Int32Array(108);
  for (let y = 0; y < 96; y++) {
    for (let x = 0; x < 96; x++) {
      const cell = (y >> 4) * 6 + (x >> 4);
      for (let c = 0; c < 3; c++) sum[cell * 3 + c] += pixels[(y * 96 + x) * 4 + c];
    }
  }
  const ranked = artSamples.map(([name, sample]) => {
    const reference = atob(sample);
    const diff = sum.reduce((d, value, i) => d + (value / 256 - reference.charCodeAt(i)) ** 2, 0);
    return { name, distance: Math.sqrt(diff / 108) };
  }).sort((a, b) => a.distance - b.distance);
  return ranked[0].distance < 11 && ranked[1].distance - ranked[0].distance > 6 ? ranked[0].name : '';
}

// بصمة 80×16 لشعار Ooredoo المحلي. لا نعتمد على اللون وحده، بل على شكل الحروف أيضًا.
const carrierMask = 'AAAAAAAAOAAAAAAAAAAAADgAAGAAAAAAAAA4AADwAAAAAAAAOAAA8PAAB3k4wDsc4PH8wZ///vA/f/gD/uO////5v//8Bw73+IfHO/zjHA4HfvCDgx/4wQ8MBz7wg/8f+MAPHAc+8IP/H/jADxwHfvCDAxz4wQ8MDnf4gwM43OEdDv7nvwP/+Z///A/8w58D/vEPf/gH8ICPA3zAAz7gAQ==';
function ooredooMark(canvas: HTMLCanvasElement): boolean {
  const probe = document.createElement('canvas');
  const scale = Math.min(1, 640 / Math.max(canvas.width, canvas.height));
  const w = probe.width = Math.max(1, Math.round(canvas.width * scale));
  const h = probe.height = Math.max(1, Math.round(canvas.height * scale));
  const ctx = probe.getContext('2d');
  if (!ctx || w < 70 || h < 13) return false;
  ctx.drawImage(canvas, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h).data;
  const red = new Uint8Array(w * h);
  let l = w, r = -1, top = h, bottom = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (pixels[i] < 130 || pixels[i] - Math.max(pixels[i+1], pixels[i+2]) < 78) continue;
      red[y * w + x] = 1;
      l = Math.min(l, x); r = Math.max(r, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
  }
  const width = r - l + 1, height = bottom - top + 1;
  if (width < 70 || height < 13 || width / height < 4.5 || width / height > 5.9) return false;
  const template = atob(carrierMask);
  let matches = 0;
  for (let i = 0; i < 1280; i++) {
    const x = l + Math.floor((i % 80 + .5) * width / 80);
    const y = top + Math.floor((Math.floor(i / 80) + .5) * height / 16);
    if (red[y * w + x] === ((template.charCodeAt(i >> 3) >> (i % 8)) & 1)) matches++;
  }
  return matches / 1280 >= .87;
}

function matchCover(canvas: HTMLCanvasElement) {
  if (Math.abs(canvas.width / canvas.height - 1) > 0.15) return '';
  const sample = document.createElement('canvas');
  sample.width = sample.height = 96;
  const ctx = sample.getContext('2d');
  if (!ctx) return '';
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, 96, 96);
  return recognizeCover(ctx.getImageData(0, 0, 96, 96).data);
}

type Reader = {
  setParameters(settings: { tessedit_pageseg_mode: string }): Promise<unknown>;
  recognize(canvas: HTMLCanvasElement): Promise<{ data: { text: string } }>;
  terminate(): Promise<unknown>;
};
type OCR = {
  createWorker(languages: string[], mode: number, options: {
    workerPath: string; workerBlobURL: false; corePath: string; langPath: string;
    cachePath: string; errorHandler: (error: unknown) => void;
  }): Promise<Reader>;
};

let loader: Promise<OCR> | undefined;
function loadOCR(base: string) {
  if (loader) return loader;
  loader = new Promise<OCR>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = base + '/tesseract.min.js';
    script.async = true;
    const fail = () => { script.remove(); reject(new Error('ocr')); };
    script.onerror = fail;
    script.onload = () => {
      const api = (window as Window & { Tesseract?: OCR }).Tesseract;
      if (api?.createWorker) resolve(api);
      else fail();
    };
    document.head.appendChild(script);
  }).catch(e => { loader = undefined; throw e; });
  return loader;
}

/** النص والصورة لا يغادران الجهاز، ولا تُحفظ في التخزين المحلي إلا أوزان اللغات. */
export async function readPhoto(canvas: HTMLCanvasElement, signal: AbortSignal) {
  if (ooredooMark(canvas)) return 'Ooredoo';
  const cover = matchCover(canvas);
  if (cover) return cover;
  const base = location.origin + '/ocr-v7';
  const api = await loadOCR(base);
  if (signal.aborted) throw new Error('abort');
  let worker: Reader | undefined;
  const release = () => { void worker?.terminate(); worker = undefined; };
  signal.addEventListener('abort', release, { once: true });
  try {
    worker = await new Promise<Reader>((resolve, reject) => {
      api.createWorker(['eng', 'ara'], 1, {
        workerPath: base + '/worker.min.js', workerBlobURL: false, corePath: base,
        langPath: base, cachePath: 'patron-ocr-v7', errorHandler: reject,
      }).then(resolve, reject);
    });
    if (signal.aborted) throw new Error('abort');
    await worker.setParameters({ tessedit_pageseg_mode: '11' });
    if (signal.aborted) throw new Error('abort');
    const result = await worker.recognize(canvas);
    return photoSearchTerm(result.data.text);
  } finally {
    signal.removeEventListener('abort', release);
    release();
  }
}
