/** Table of contents for /guide. The ids are the deep-link anchors (/guide#bates) and must stay stable. */
export interface TocEntry {
  id: string;
  title: string;
}

export interface TocPart {
  id: string;
  title: string;
  entries: TocEntry[];
}

export const TOC: TocPart[] = [
  {
    id: 'using',
    title: 'Using the site',
    entries: [
      { id: 'start', title: 'Your first two minutes' },
      { id: 'markets', title: 'Markets' },
      { id: 'contract', title: 'Contract page' },
      { id: 'volatility', title: 'Volatility' },
      { id: 'builder', title: 'Builder' },
      { id: 'desk', title: 'All books' },
      { id: 'system', title: 'System' },
      { id: 'shortcuts', title: 'Keyboard shortcuts' },
    ],
  },
  {
    id: 'methods',
    title: 'How the numbers are made',
    entries: [
      { id: 'data', title: 'Data and update cadence' },
      { id: 'black76', title: 'Black-76 prices and Greeks' },
      { id: 'iv', title: 'Implied volatility' },
      { id: 'smile', title: 'The volatility smile' },
      { id: 'surface', title: 'IV surface heatmap' },
      { id: 'term', title: 'Term structure and skew' },
      { id: 'bates', title: 'The Bates model' },
      { id: 'expiry-stats', title: 'Expiry facts' },
      { id: 'distribution', title: 'Implied distribution and PoP' },
      { id: 'fees', title: 'Fees' },
      { id: 'scenarios', title: 'Scenario grids' },
      { id: 'hedges', title: 'Hedge ideas' },
    ],
  },
];

/** Every anchor in page order. */
export const ANCHORS: string[] = TOC.flatMap((p) => [p.id, ...p.entries.map((e) => e.id)]);

/** Other names people may link to, mapped to the section that answers them. */
export const ALIASES: Record<string, string> = {
  heatmap: 'surface',
  greeks: 'black76',
  model: 'bates',
  residuals: 'smile',
  'expected-move': 'expiry-stats',
  'max-pain': 'expiry-stats',
  pop: 'distribution',
  keys: 'shortcuts',
};

export function titleOf(id: string): string {
  for (const p of TOC) {
    if (p.id === id) return p.title;
    for (const e of p.entries) if (e.id === id) return e.title;
  }
  return '';
}
