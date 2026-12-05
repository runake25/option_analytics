import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { SliceCache } from '../../web/src/vol/smile';
import { buildSnapshot, parseIndex, parseModel, parseOptions, type Snapshot } from './market';

export const FIXTURE_NOW = Date.parse('2026-12-04T05:32:38Z');
export const FIXTURE_SITE = new URL('https://optiondashboard.site');

export const readFixture = (name: 'options' | 'index-prices' | 'model-BTC' | 'model-ETH'): unknown =>
  JSON.parse(gunzipSync(readFileSync(`testdata/${name}.json.gz`)).toString('utf8'));

export function fixtureSnapshot(): Snapshot {
  return buildSnapshot(
    {
      ...parseOptions(readFixture('options')),
      index: parseIndex(readFixture('index-prices')),
      bates: { BTC: parseModel(readFixture('model-BTC')), ETH: parseModel(readFixture('model-ETH')) },
      fetchedAt: FIXTURE_NOW,
    },
    new SliceCache(),
  );
}
