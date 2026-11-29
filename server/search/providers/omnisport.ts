// Omnisport (custom Laravel site): server-rendered result grid at /busqueda?site_search_keyword=
import * as cheerio from 'cheerio';
import { absUrl, parsePrice } from '../../extract';
import { fetchText } from '../../http';
import { defineProvider } from '../base';
import type { Candidate } from '../types';

const BASE = 'https://www.omnisport.com';

export function parseOmnisportSearch(html: string): Candidate[] {
  const $ = cheerio.load(html);
  const out: Candidate[] = [];
  $('div.rounded.border').each((_, el) => {
    const card = $(el);
    const link = card.find('a[href*="/productos/"]').first();
    const href = link.attr('href');
    if (!href) return;
    const title = (card.find('p.font-gothic a').first().text() || link.attr('title')?.replace(/^Ver detalles de\s*/i, '') || '').replace(/\s+/g, ' ').trim();
    if (!title) return;
    const brand = card.find('p.font-gothic').first().next('p').text().trim();
    const priceTxt = card.find('p.text-lg a, p.text-xl a, .text-main.font-bold').first().text().replace(/\s+/g, '');
    const price = parsePrice(priceTxt);
    const regular = parsePrice(card.find('.line-through').first().text());
    const agotado = /agotado|no disponible/i.test(card.text());
    out.push({
      // Omnisport titles omit the brand ("4K TV MINILED 100U7Q| 100\""), so append it for scoring.
      title: brand && !title.toLowerCase().includes(brand.toLowerCase()) ? `${title} ${brand}` : title,
      url: absUrl(href, BASE)!,
      price,
      regularPrice: regular && price && regular > price ? regular : null,
      inStock: agotado ? false : price != null ? true : null,
      image: absUrl(card.find('img').first().attr('src'), BASE),
      sku: card.find('input[name="product"]').attr('value'),
    });
  });
  return out;
}

export const omnisport = defineProvider({
  id: 'omnisport',
  name: 'Omnisport',
  country: 'SV',
  async fetch(term, d) {
    const { text } = await fetchText(`${BASE}/busqueda?site_search_keyword=${encodeURIComponent(term)}`, { timeoutMs: d.ms(), retries: 0 });
    return parseOmnisportSearch(text);
  },
});
