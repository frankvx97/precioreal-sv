import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { marketInsights, signalInsights } from '../shared/insights';
import { externalLinks, modelCodes } from '../shared/model';
import { clusterDate, mergeSignals, pricesmartSignals, vtexSignals } from '../server/signals';
import { archivePrefix, archiveTokens } from '../server/wayback';

describe('clusterDate', () => {
  it('parses Siman DDMMYY prefixes', () => {
    expect(clusterDate('271126 - SV BLACK FRIDAY PANTALLAS')).toBe('2026-11-27');
    expect(clusterDate('161126- SV LIVE SHOPPING CYBER NOV')).toBe('2026-11-16');
    expect(clusterDate('151126 SV-CM PANTALLAS')).toBe('2026-11-15');
  });
  it('rejects non-dates', () => {
    expect(clusterDate('Todos los productos')).toBeNull();
    expect(clusterDate('991326 - X')).toBeNull();
    expect(clusterDate('3102260 - X')).toBeNull();
  });
});

describe('vtexSignals', () => {
  const product = {
    releaseDate: '2025-07-03T00:00:00Z',
    productClusters: {
      '1': 'Todos los productos',
      '2': '250624 - PERM REG TECNOLOGÍA',
      '3': '250526 - SV LP PADRES PANTALLAS',
      '4': '271126 - SV BLACK FRIDAY PANTALLAS',
      '5': '121126 - SV BLACK DAYS PANTALLAS',
    },
    items: [{ images: [{ imageLastModified: '2026-10-05T15:03:11.8970000Z' }, { imageLastModified: '2026-09-01T00:00:00Z' }] }],
  };
  it('extracts release date, image date and dated campaigns (sorted, no PERM)', () => {
    const s = vtexSignals(product);
    expect(s.releaseDate).toBe('2025-07-03');
    expect(s.imageDate).toBe('2026-10-05');
    expect(s.campaigns).toEqual([
      { date: '2026-05-25', name: 'LP PADRES PANTALLAS' },
      { date: '2026-11-12', name: 'BLACK DAYS PANTALLAS' },
      { date: '2026-11-27', name: 'BLACK FRIDAY PANTALLAS' },
    ]);
  });
  it('ignores placeholder release dates', () => {
    expect(vtexSignals({ releaseDate: '0001-01-01T00:00:00Z' }).releaseDate).toBeUndefined();
  });
});

describe('pricesmartSignals', () => {
  it('reads creation date and SV promo tags from the API fixture', () => {
    const d = JSON.parse(readFileSync(new URL('./fixtures/pricesmart-1.json', import.meta.url), 'utf8'));
    const r = d.data?.products?.results?.[0] ?? d;
    const s = pricesmartSignals(r.masterData.current.masterVariant.attributesRaw);
    expect(s.releaseDate).toBe('2026-10-26');
  });
});

describe('mergeSignals', () => {
  it('keeps older fields that the new reading lacks', () => {
    const m = mergeSignals({ imageDate: '2026-11-16', fetchedAt: 'x' }, { releaseDate: '2026-11-01', campaigns: [] });
    expect(m).toMatchObject({ imageDate: '2026-11-16', releaseDate: '2026-11-01' });
    expect(m!.campaigns).toBeUndefined();
  });
});

describe('modelCodes / archiveTokens', () => {
  it('finds model codes and skips units / tech terms', () => {
    expect(modelCodes('4K TV MINILED 100U7Q| 100"')).toEqual(['100u7q']);
    expect(modelCodes('Pantalla TCL 98" QD-Mini LED 98C7L 144Hz HDR10+ 4K')).toEqual(['98c7l']);
    expect(modelCodes('Refrigeradora Whirlpool WRJ43BKTWW 14 pies')).toEqual(['wrj43bktww']);
    expect(modelCodes('Laptop 16GB 512GB 1080p 120Hz')).toEqual([]);
  });
  it('keeps only tokens that appear in the store URL', () => {
    expect(archiveTokens('https://www.omnisport.com/productos/4k-tv-miniled-100u7q-100', '4K TV MINILED 100U7Q| 100"', '00000014658')).toEqual([
      '100u7q',
    ]);
    expect(
      archiveTokens('https://sv.siman.com/pantalla-hisense-100--qled-uhd-4k-hdr10--100q7qg-104987883/p', 'Pantalla Hisense 100" QLED 100Q7QG', '104987883'),
    ).toEqual(['104987883', '100q7qg']);
  });
  it('uses the product section of the store as prefix', () => {
    expect(archivePrefix('https://www.omnisport.com/productos/x-1')).toBe('www.omnisport.com/productos/');
    expect(archivePrefix('https://www.lacuracaonline.com/elsalvador/x-123/p')).toBe('www.lacuracaonline.com/elsalvador/');
    expect(archivePrefix('https://sv.siman.com/x/p')).toBe('sv.siman.com/');
  });
});

describe('insights', () => {
  const now = Date.parse('2026-11-29T12:00:00Z');
  it('flags a listing created right before a claimed discount', () => {
    const xs = signalInsights({ imageDate: '2026-11-16', fetchedAt: '' }, true, 'Omnisport', now);
    expect(xs[0].tone).toBe('bad');
    expect(xs[0].text).toContain('13 días');
  });
  it('summarizes frequent campaigns', () => {
    const xs = signalInsights(
      {
        releaseDate: '2025-07-03',
        campaigns: [
          { date: '2026-10-27', name: 'PAUTA ROMBO DE ORO' },
          { date: '2026-11-12', name: 'BLACK DAYS PANTALLAS' },
          { date: '2026-11-27', name: 'BLACK FRIDAY PANTALLAS' },
        ],
        fetchedAt: '',
      },
      true,
      'Siman',
      now,
    );
    expect(xs.map((x) => x.text).join(' ')).toMatch(/3 campañas/);
    expect(xs[0].tone).toBe('neutral');
  });
  it('compares against other stores and the US', () => {
    const xs = marketInsights(
      {
        sv: [{ storeName: 'Siman', price: 2299, score: 0.9 }],
        us: [{ storeName: 'Best Buy', price: 2499.99, score: 0.7 }],
      },
      2499,
      3155,
    );
    expect(xs[0]).toMatchObject({ tone: 'warn' });
    expect(xs[0].text).toContain('Siman');
    expect(xs[1].text).toContain('26%');
  });
  it('builds external search links with the model code', () => {
    const links = externalLinks('4K TV MINILED 100U7Q| 100" Hisense');
    expect(links.find((l) => l.name === 'Joolia')!.url).toBe('https://www.joolia.app/buscar?q=100u7q');
    expect(links.find((l) => l.name === 'Amazon')!.url).toContain('Hisense%20100u7q');
  });
});
