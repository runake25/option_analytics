import type { Tool } from '../contract';
import { getChain } from './get_chain';
import { getHistory } from './get_history';
import { getImpliedDistribution } from './get_implied_distribution';
import { getMarketSnapshot } from './get_market_snapshot';
import { getVolSurface } from './get_vol_surface';
import { priceStrategy } from './price_strategy';
import { viewPosition } from './view_position';

export const TOOLS: readonly Tool[] = [getMarketSnapshot, getChain, getVolSurface, priceStrategy, viewPosition, getImpliedDistribution, getHistory];
