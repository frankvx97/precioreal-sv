const UNIT_TOKEN = /^\d+(gb|tb|mb|hz|w|mah|mp|p|k|pulg|cm|mm|in|lbs?|kg|g|ml|l|btu|v|oz|ft|m)$/;
const TECH_TOKEN = /^(hdr\d+|ddr\d|wifi\d|usb\d.*|ipx?\d+|ip\d+|bt\d.*|rtx\d+|gtx\d+|i[3579]|ryzen\d|a\d{2}|m\d)$/;

/** Model-like codes in a product title: "100U7Q", "98C7L", "WRJ43BKTWW" (letters + digits, ≥5 chars). */
export function modelCodes(title: string | undefined | null): string[] {
  const out = new Set<string>();
  for (const raw of (title ?? '').toLowerCase().match(/[a-z0-9]+(?:[-/][a-z0-9]+)*/g) ?? []) {
    for (const t of [raw.replace(/[-/]/g, ''), ...raw.split(/[-/]/)]) {
      const letters = (t.match(/[a-z]/g) ?? []).length;
      const digits = (t.match(/\d/g) ?? []).length;
      if (t.length < 5 || letters < 1 || digits < 2) continue;
      if (UNIT_TOKEN.test(t) || TECH_TOKEN.test(t)) continue;
      out.add(t);
    }
  }
  return [...out];
}

export interface ExternalLink {
  name: string;
  url: string;
  group: 'sv' | 'us';
}

/** Where to look the product up by hand: SV comparators that keep daily history, and US stores. */
export function externalLinks(title: string, model?: string | null): ExternalLink[] {
  const m = model ?? modelCodes(title)[0] ?? null;
  const q = encodeURIComponent(m ?? title.slice(0, 80));
  // US model codes differ from SV ones (100U7Q ≈ 100U75QG), so search US stores by brand + model or the title.
  const brand = title.match(/\b(samsung|lg|sony|hisense|tcl|panasonic|philips|xiaomi|apple|whirlpool|mabe|frigidaire|oster|ninja|hp|lenovo|dell|asus|acer|jbl|bose)\b/i)?.[1];
  const usQ = encodeURIComponent([brand, m].filter(Boolean).join(' ') || title.slice(0, 80));
  return [
    { group: 'sv', name: 'Qué precio tiene', url: `https://quepreciotiene.app/search?q=${q}` },
    { group: 'sv', name: 'Joolia', url: `https://www.joolia.app/buscar?q=${q}` },
    { group: 'us', name: 'Amazon', url: `https://www.amazon.com/s?k=${usQ}` },
    { group: 'us', name: 'Best Buy', url: `https://www.bestbuy.com/site/searchpage.jsp?st=${usQ}` },
    { group: 'us', name: 'Walmart', url: `https://www.walmart.com/search?q=${usQ}` },
    { group: 'us', name: 'camelcamelcamel', url: `https://camelcamelcamel.com/search?sq=${usQ}` },
  ];
}
