import React, { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import axios from 'axios';
import type { OptionData } from '../types';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import { usePreferences } from '../contexts/PreferencesContext';
import { OptionsFilters } from './OptionsFilters';
import { PnLGraph } from './PnLGraph';
import { QuantityCart } from './QuantityCart';
import { DataModeToggle } from './DataModeToggle';
import { MobileOptionCard } from './MobileOptionCard';
import type { SelectedOption } from '../utils/pnlCalculator';
import './OptionsTable.css';

// OPTIMIZATION: Reusable number formatters (10x faster than toLocaleString())
const priceFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const strikeFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const ivFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const oiFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2, // Show up to 2 decimal places
});

const volumeFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

// OPTIMIZATION: Pre-formatted option data to avoid expensive toLocaleString() calls
interface FormattedOptionData extends OptionData {
  formattedStrike: string;
  formattedMarkPrice: string;
  formattedTheoPrice: string;
  formattedIV: string;
  formattedOI: string;
  formattedVolumeUSD: string;
  formattedDeviation: string;
  formattedDeviationUSD: string;
}

// MEMORY FIX: Memoized row component to prevent unnecessary recompilation
const VirtualizedRow = React.memo(({
  option,
  virtualRow,
  isUpdated,
  isSelected,
  priceDirection,
  onSelectChange,
  measureElement
}: {
  option: FormattedOptionData;
  virtualRow: any;
  isUpdated: boolean;
  isSelected: boolean;
  priceDirection: 'up' | 'down' | 'neutral';
  onSelectChange: (name: string, checked: boolean) => void;
  measureElement: (node: Element | null) => void;
}) => {
  const isPositiveDeviation = option.price_deviation_pct > 0;

  return (
    <div
      key={option.instrument_name}
      data-index={virtualRow.index}
      ref={measureElement}
      className={`virtualized-row ${isUpdated ? `row-updated-${priceDirection}` : ''} ${isSelected ? 'row-selected' : ''}`}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: `${virtualRow.size}px`,
        transform: `translateY(${virtualRow.start}px)`,
      }}
    >
      <div className="virtualized-cell checkbox-column">
        <input
          type="checkbox"
          checked={isSelected}
          onChange={(e) => onSelectChange(option.instrument_name, e.target.checked)}
        />
      </div>
      <div className="virtualized-cell instrument">
        <Link
          to={`/option/${encodeURIComponent(option.instrument_name)}`}
          style={{ color: '#3b82f6', textDecoration: 'none' }}
        >
          {option.instrument_name}
        </Link>
      </div>
      <div className="virtualized-cell">
        <span className={`option-type ${option.option_type}`}>
          {option.option_type.toUpperCase()}
        </span>
      </div>
      <div className="virtualized-cell number">${option.formattedStrike}</div>
      <div className="virtualized-cell number">${option.formattedMarkPrice}</div>
      <div className="virtualized-cell number">${option.formattedTheoPrice}</div>
      <div className="virtualized-cell number deviation">
        <div className={`bps ${isPositiveDeviation ? 'positive' : 'negative'}`}>
          {isPositiveDeviation ? '+' : ''}{option.formattedDeviation} bps
        </div>
        <div className="usd-diff">
          ${option.formattedDeviationUSD}
        </div>
      </div>
      <div className="virtualized-cell number">{option.formattedIV}%</div>
      <div className="virtualized-cell number">${option.formattedVolumeUSD}</div>
      <div className="virtualized-cell number">{option.formattedOI}</div>
    </div>
  );
}, (prevProps, nextProps) => {
  // Custom comparison: only re-render if these specific props changed
  return (
    prevProps.option === nextProps.option &&
    prevProps.isUpdated === nextProps.isUpdated &&
    prevProps.isSelected === nextProps.isSelected &&
    prevProps.priceDirection === nextProps.priceDirection &&
    prevProps.virtualRow.index === nextProps.virtualRow.index &&
    prevProps.virtualRow.start === nextProps.virtualRow.start &&
    prevProps.virtualRow.size === nextProps.virtualRow.size
  );
});

VirtualizedRow.displayName = 'VirtualizedRow';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';

export function OptionsTable() {
  // MEMORY FIX: Use ONLY state, no duplicate refs
  const [optionsMap, setOptionsMap] = useState<Map<string, OptionData>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);
  const [refreshCount, setRefreshCount] = useState(0);
  const [underlyingFilter, setUnderlyingFilter] = useState<string>('ALL');
  const [updatedRows, setUpdatedRows] = useState<Set<string>>(new Set());
  const [priceDirections, setPriceDirections] = useState<Map<string, 'up' | 'down'>>(new Map());
  const [countdown, setCountdown] = useState<number>(5);
  const flashTimeoutRef = useRef<number | null>(null);

  // MEMORY FIX: Track previous map for comparison only (cleared on every update)
  const prevOptionsMapRef = useRef<Map<string, OptionData>>(new Map());

  // Mobile detection
  const [isMobile, setIsMobile] = useState(window.innerWidth <= 768);

  // Advanced filters
  const [minDaysToExpiry] = useState<number>(0);
  const [maxDaysToExpiry] = useState<number>(180);
  const [maxMoneynessDistance] = useState<number>(0.4); // 40% from spot
  const [showFilters, setShowFilters] = useState<boolean>(false);

  // Elastic search
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Sorting state
  type SortField = 'instrument_name' | 'option_type' | 'strike' | 'mark_price_usd' | 'theoretical_price' | 'price_deviation_pct' | 'underlying_price' | 'mark_iv' | 'volume_usd' | 'open_interest';
  type SortDirection = 'asc' | 'desc' | null;
  const [sortField, setSortField] = useState<SortField | null>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>(null);

  // Selection state for PnL calculator (Map: instrumentName -> quantity)
  const [selectedInstruments, setSelectedInstruments] = useState<Map<string, number>>(new Map());

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(100);

  // OPTIMIZATION: Virtualization mode (faster than pagination for large datasets)
  const [useVirtualization, setUseVirtualization] = useState(true);

  // Enhanced filters
  const [expirationStart, setExpirationStart] = useState<Date | null>(null);
  const [expirationEnd, setExpirationEnd] = useState<Date | null>(null);
  const [strikeMin, setStrikeMin] = useState<number>(0);
  const [strikeMax, setStrikeMax] = useState<number>(200000);
  const [ivMin, setIvMin] = useState<number>(0);
  const [ivMax, setIvMax] = useState<number>(500);
  const [moneynessFilter, setMoneynessFilter] = useState<'ALL' | 'ITM' | 'ATM' | 'OTM'>('ALL');
  const [minDeviation, setMinDeviation] = useState<number>(0);
  const [optionTypeFilter, setOptionTypeFilter] = useState<'ALL' | 'call' | 'put'>('ALL');
  const [minOpenInterest, setMinOpenInterest] = useState<number>(0);

  // Quantity management handlers
  const handleQuantityChange = useCallback((instrumentName: string, quantity: number) => {
    setSelectedInstruments(prev => {
      const newMap = new Map(prev);
      newMap.set(instrumentName, quantity);
      return newMap;
    });
  }, []);

  const handleRemoveOption = useCallback((instrumentName: string) => {
    setSelectedInstruments(prev => {
      const newMap = new Map(prev);
      newMap.delete(instrumentName);
      return newMap;
    });
  }, []);

  // Memoized selection handler to prevent recreating on every render
  const handleSelectChange = useCallback((instrumentName: string, checked: boolean) => {
    setSelectedInstruments(prev => {
      const newMap = new Map(prev);
      if (checked) {
        newMap.set(instrumentName, 1); // Default quantity = 1
      } else {
        newMap.delete(instrumentName);
      }
      return newMap;
    });
  }, []);

  // WebSocket connection from global context (always connected)
  const { options: wsOptions, indexPrices, status: wsStatus, reconnectAttempts } = useWebSocketContext();
  const { preferences } = usePreferences();
  const dataMode = preferences.dataMode;
  const [connectionMode, setConnectionMode] = useState<'websocket' | 'polling'>('polling');

  // Handle column sort
  const handleSort = (field: SortField) => {
    if (sortField === field) {
      // Cycle through: asc -> desc -> null (default)
      if (sortDirection === 'asc') {
        setSortDirection('desc');
      } else if (sortDirection === 'desc') {
        setSortDirection(null);
        setSortField(null);
      }
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  };

  // Memoize sort function to prevent recreating on every render
  const sortOptions = useCallback((opts: OptionData[]) => {
    // Don't create new array if no options
    if (opts.length === 0) return opts;

    let sorted = [...opts];

    // Apply user-selected sort if any
    if (sortField && sortDirection) {
      sorted.sort((a, b) => {
        let aVal: any = a[sortField];
        let bVal: any = b[sortField];

        // Treat undefined/null as 0 for numeric fields
        if (sortField === 'volume_usd' || sortField === 'open_interest') {
          aVal = aVal ?? 0;
          bVal = bVal ?? 0;
        }

        // Handle null/undefined - sort nulls last
        if (aVal == null && bVal == null) return 0;
        if (aVal == null) return 1;
        if (bVal == null) return -1;

        // Handle string comparison
        if (typeof aVal === 'string') {
          const bValStr = String(bVal);
          const comparison = aVal.localeCompare(bValStr);
          return sortDirection === 'asc' ? comparison : -comparison;
        }

        // Handle number comparison
        const aNum = Number(aVal);
        const bNum = Number(bVal);

        // Handle NaN - treat as greater (sort last)
        if (Number.isNaN(aNum) && Number.isNaN(bNum)) return 0;
        if (Number.isNaN(aNum)) return 1;
        if (Number.isNaN(bNum)) return -1;

        const comparison = aNum - bNum;
        const result = sortDirection === 'asc' ? comparison : -comparison;

        // Secondary sort by instrument_name for stability
        if (result === 0) {
          return (a.instrument_name ?? '').localeCompare(b.instrument_name ?? '');
        }
        return result;
      });
    } else {
      // Default sort: underlying -> strike -> option_type -> instrument_name (stable)
      sorted.sort((a, b) => {
        // Guard against null/undefined in default sort
        const aUnderlying = a.underlying ?? '';
        const bUnderlying = b.underlying ?? '';
        const aStrike = a.strike ?? 0;
        const bStrike = b.strike ?? 0;
        const aOptionType = a.option_type ?? '';
        const bOptionType = b.option_type ?? '';
        const aInstrument = a.instrument_name ?? '';
        const bInstrument = b.instrument_name ?? '';

        if (aUnderlying !== bUnderlying) return aUnderlying.localeCompare(bUnderlying);
        if (aStrike !== bStrike) return aStrike - bStrike;
        if (aOptionType !== bOptionType) return aOptionType.localeCompare(bOptionType);
        return aInstrument.localeCompare(bInstrument); // Stable sort
      });
    }

    return sorted;
  }, [sortField, sortDirection]);

  // MEMORY FIX: Cache formatted options to prevent recreating objects on every update
  const formattedOptionsCache = useRef<Map<string, FormattedOptionData>>(new Map());

  const formattedOptionsArray = useMemo(() => {
    const optionsArray = Array.from(optionsMap.values());
    const newCache = new Map<string, FormattedOptionData>();

    const result = optionsArray.map((opt): FormattedOptionData => {
      const cached = formattedOptionsCache.current.get(opt.instrument_name);

      // Only recreate if data actually changed
      if (cached &&
        cached.mark_price_usd === opt.mark_price_usd &&
        cached.theoretical_price === opt.theoretical_price &&
        cached.mark_iv === opt.mark_iv &&
        cached.open_interest === opt.open_interest &&
        cached.volume_usd === opt.volume_usd &&
        cached.timestamp === opt.timestamp) {
        newCache.set(opt.instrument_name, cached);
        return cached;
      }

      // Create new formatted object only if data changed
      const formatted: FormattedOptionData = {
        ...opt,
        formattedStrike: strikeFormatter.format(opt.strike),
        formattedMarkPrice: priceFormatter.format(opt.mark_price_usd),
        formattedTheoPrice: priceFormatter.format(opt.theoretical_price),
        formattedIV: ivFormatter.format(opt.mark_iv),
        formattedOI: oiFormatter.format(opt.open_interest),
        formattedVolumeUSD: volumeFormatter.format(opt.volume_usd || 0),
        formattedDeviation: (opt.price_deviation_pct * 100).toFixed(0),
        formattedDeviationUSD: (opt.mark_price_usd - opt.theoretical_price).toFixed(4),
      };

      newCache.set(opt.instrument_name, formatted);
      return formatted;
    });

    // Update cache for next render
    formattedOptionsCache.current = newCache;

    return result;
  }, [optionsMap]);

  // Memoized sorted and filtered options for display
  const filteredOptions = useMemo(() => {
    // Sort
    const sorted = sortOptions(formattedOptionsArray);

    // Filter with detailed logging
    const filterReasons: Record<string, number> = {};

    const filtered = sorted.filter((option, index) => {

      // Elastic search filter (must contain ALL search terms in any order)
      if (searchQuery.trim()) {
        const searchTerms = searchQuery.toLowerCase().trim().split(/\s+/);
        const searchableText = option.instrument_name.toLowerCase();

        // Check if ALL terms are present (elastic search)
        const allTermsPresent = searchTerms.every(term => searchableText.includes(term));
        if (!allTermsPresent) {
          if (index === 0) filterReasons['search'] = (filterReasons['search'] || 0) + 1;
          return false;
        }
      }

      // Underlying filter
      if (underlyingFilter !== 'ALL' && option.underlying !== underlyingFilter) {
        if (index === 0) filterReasons['underlying'] = (filterReasons['underlying'] || 0) + 1;
        return false;
      }

      // Option type filter
      if (optionTypeFilter !== 'ALL' && option.option_type !== optionTypeFilter) {
        if (index === 0) filterReasons['optionType'] = (filterReasons['optionType'] || 0) + 1;
        return false;
      }

      // Expiration date range filter
      if (expirationStart || expirationEnd) {
        const expirationDate = new Date(option.expiration);
        if (expirationStart && expirationDate < expirationStart) {
          if (index === 0) filterReasons['expirationStart'] = (filterReasons['expirationStart'] || 0) + 1;
          return false;
        }
        if (expirationEnd && expirationDate > expirationEnd) {
          if (index === 0) filterReasons['expirationEnd'] = (filterReasons['expirationEnd'] || 0) + 1;
          return false;
        }
      }

      // Days to expiry filter (legacy, kept for compatibility)
      if (option.days_to_expiry < minDaysToExpiry || option.days_to_expiry > maxDaysToExpiry) {
        if (index === 0) filterReasons['daysToExpiry'] = (filterReasons['daysToExpiry'] || 0) + 1;
        return false;
      }

      // Strike range filter
      if (option.strike < strikeMin || option.strike > strikeMax) {
        if (index === 0) filterReasons['strike'] = (filterReasons['strike'] || 0) + 1;
        return false;
      }

      // IV range filter
      if (option.mark_iv < ivMin || option.mark_iv > ivMax) {
        if (index === 0) filterReasons['iv'] = (filterReasons['iv'] || 0) + 1;
        return false;
      }

      // Open Interest filter
      if (option.open_interest < minOpenInterest) {
        if (index === 0) filterReasons['openInterest'] = (filterReasons['openInterest'] || 0) + 1;
        return false;
      }

      // Moneyness filter (ITM/ATM/OTM)
      const moneyness = option.strike / option.underlying_price;
      if (moneynessFilter !== 'ALL') {
        if (option.option_type === 'call') {
          if (moneynessFilter === 'ITM' && moneyness >= 1.0) {
            if (index === 0) filterReasons['moneyness'] = (filterReasons['moneyness'] || 0) + 1;
            return false;
          }
          if (moneynessFilter === 'ATM' && Math.abs(moneyness - 1.0) > 0.05) {
            if (index === 0) filterReasons['moneyness'] = (filterReasons['moneyness'] || 0) + 1;
            return false;
          }
          if (moneynessFilter === 'OTM' && moneyness <= 1.0) {
            if (index === 0) filterReasons['moneyness'] = (filterReasons['moneyness'] || 0) + 1;
            return false;
          }
        } else {
          if (moneynessFilter === 'ITM' && moneyness <= 1.0) {
            if (index === 0) filterReasons['moneyness'] = (filterReasons['moneyness'] || 0) + 1;
            return false;
          }
          if (moneynessFilter === 'ATM' && Math.abs(moneyness - 1.0) > 0.05) {
            if (index === 0) filterReasons['moneyness'] = (filterReasons['moneyness'] || 0) + 1;
            return false;
          }
          if (moneynessFilter === 'OTM' && moneyness >= 1.0) {
            if (index === 0) filterReasons['moneyness'] = (filterReasons['moneyness'] || 0) + 1;
            return false;
          }
        }
      }

      // Moneyness distance filter (legacy)
      if (Math.abs(moneyness - 1.0) > maxMoneynessDistance) {
        if (index === 0) filterReasons['moneynessDistance'] = (filterReasons['moneynessDistance'] || 0) + 1;
        return false;
      }

      // Deviation filter (show only mispriced options)
      // price_deviation_pct is already in percentage (e.g., 5.0 = 5%)
      // minDeviation is also in percentage (0-10 range)
      if (Math.abs(option.price_deviation_pct) < minDeviation) {
        if (index === 0) filterReasons['deviation'] = (filterReasons['deviation'] || 0) + 1;
        return false;
      }

      return true;
    });

    if (filtered.length === 0 && sorted.length > 0) {
      console.warn('[filteredOptions] ALL OPTIONS FILTERED OUT! Reasons:', filterReasons);
    }

    return filtered;
  }, [formattedOptionsArray, sortField, sortDirection, underlyingFilter, optionTypeFilter, expirationStart, expirationEnd,
    minDaysToExpiry, maxDaysToExpiry, strikeMin, strikeMax, ivMin, ivMax, minOpenInterest,
    moneynessFilter, maxMoneynessDistance, minDeviation, sortOptions, searchQuery]);

  // Pagination - works for both virtualization ON and OFF
  const totalPages = Math.ceil(filteredOptions.length / rowsPerPage);

  // Calculate paginated slice
  const startIndex = (currentPage - 1) * rowsPerPage;
  const endIndex = startIndex + rowsPerPage;

  const displayOptions = useMemo(() => {
    // Apply pagination to filtered options
    return filteredOptions.slice(startIndex, endIndex);
  }, [filteredOptions, startIndex, endIndex]);

  // OPTIMIZATION: Virtualization setup with pagination support
  const tableContainerRef = useRef<HTMLDivElement>(null);

  // For virtualized mode, use the paginated displayOptions
  const virtualizedDisplayOptions = useMemo(() => {
    return useVirtualization ? displayOptions : [];
  }, [useVirtualization, displayOptions]);

  const rowVirtualizer = useVirtualizer({
    count: useVirtualization ? virtualizedDisplayOptions.length : 0,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: () => 45, // Estimated row height in pixels
    overscan: 10, // Render 10 extra rows above/below viewport for smooth scrolling
  });

  // Debug: Monitor when displayOptions changes
  useEffect(() => {
  }, [displayOptions]);

  // Debug: Monitor when optionsMap changes
  useEffect(() => {
  }, [optionsMap]);

  // Prepare selected options data for PnL graph
  const hasSelection = selectedInstruments.size > 0;
  const selectedOptionsData: SelectedOption[] = useMemo(() => {
    return Array.from(selectedInstruments.entries())
      .map(([name, quantity]) => {
        const opt = optionsMap.get(name);
        if (!opt) return null;
        const selected: SelectedOption = {
          instrument_name: opt.instrument_name,
          option_type: opt.option_type as 'call' | 'put',
          strike: opt.strike,
          mark_price_usd: opt.mark_price_usd,
          underlying: opt.underlying,
          underlying_price: opt.underlying_price,
          quantity: quantity,
          expiration: opt.expiration // Add expiration for validation
        };
        return selected;
      })
      .filter((opt): opt is SelectedOption => opt !== null);
  }, [selectedInstruments, optionsMap]);

  // Validate selection: check for mixed underlyings and maturities
  const selectionValidation = useMemo(() => {
    if (selectedOptionsData.length === 0) {
      return { isValid: true, warnings: [] };
    }

    const underlyings = new Set(selectedOptionsData.map(opt => opt.underlying));
    const expirations = new Set(selectedOptionsData.map(opt => opt.expiration));
    const warnings: string[] = [];

    // Check for mixed underlyings
    if (underlyings.size > 1) {
      warnings.push(`Mixed underlyings: ${Array.from(underlyings).join(', ')}. PnL may be inaccurate.`);
    }

    // Check for mixed maturities
    if (expirations.size > 1) {
      warnings.push(`Mixed expiration dates (${expirations.size} different). PnL shows earliest expiry.`);
    }

    return {
      isValid: underlyings.size === 1,
      warnings,
      hasMixedUnderlyings: underlyings.size > 1,
      hasMixedMaturities: expirations.size > 1,
    };
  }, [selectedOptionsData]);

  // Get current underlying price for PnL graph
  // Use the most common underlying if mixed
  const selectedUnderlying = useMemo(() => {
    if (selectedOptionsData.length === 0) return 'BTC';

    // Count occurrences of each underlying
    const counts = selectedOptionsData.reduce((acc, opt) => {
      acc[opt.underlying] = (acc[opt.underlying] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);

    // Return the most common one
    return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  }, [selectedOptionsData]);

  const currentUnderlyingPrice = indexPrices[selectedUnderlying as 'BTC' | 'ETH'] || 0;

  // Reset to page 1 when filters or search changes
  useEffect(() => {
    setCurrentPage(1);
  }, [underlyingFilter, optionTypeFilter, expirationStart, expirationEnd, strikeMin, strikeMax, ivMin, ivMax,
    minOpenInterest, moneynessFilter, minDeviation, searchQuery]);

  // MEMORY FIX: Process options without keeping duplicate refs
  const processOptions = useCallback((newOptions: OptionData[]) => {
    // OPTIMIZATION: Compare against previous ref (not state) for flash detection
    const oldMap = prevOptionsMapRef.current;
    const newUpdatedRows = new Set<string>();
    const newPriceDirections = new Map<string, 'up' | 'down'>();
    const newMap = new Map<string, OptionData>();

    // OPTIMIZATION: Single pass - build map and detect changes
    newOptions.forEach((newOption) => {
      const oldOption = oldMap.get(newOption.instrument_name);

      // Check if price changed (always check unless it's the very first load)
      if (oldOption && oldOption.mark_price_usd !== newOption.mark_price_usd) {
        newUpdatedRows.add(newOption.instrument_name);
        // Green for price drop, red for price increase
        newPriceDirections.set(
          newOption.instrument_name,
          newOption.mark_price_usd < oldOption.mark_price_usd ? 'down' : 'up'
        );
      }

      newMap.set(newOption.instrument_name, newOption);
    });

    // Update tracking ref BEFORE state (for next comparison)
    prevOptionsMapRef.current = newMap;

    // Batch state updates
    setOptionsMap(newMap);
    setUpdatedRows(newUpdatedRows);
    setPriceDirections(newPriceDirections);
    setLastUpdate(new Date());
    setRefreshCount((prev) => prev + 1);

    // OPTIMIZATION: Clear flash animation after 600ms (only if needed)
    if (newUpdatedRows.size > 0) {
      if (flashTimeoutRef.current) {
        clearTimeout(flashTimeoutRef.current);
      }

      flashTimeoutRef.current = setTimeout(() => {
        setUpdatedRows(new Set());
        setPriceDirections(new Map());
        flashTimeoutRef.current = null;
      }, 600);
    }
  }, []);

  const fetchOptions = async (signal?: AbortSignal) => {
    try {
      const response = await axios.get<OptionData[]>(`${API_URL}/api/options`, { signal });

      if (!Array.isArray(response.data)) {
        throw new Error('API returned non-array data');
      }

      processOptions(response.data);
      setError(null);
    } catch (err) {
      if (axios.isCancel(err) || (err as Error).name === 'CanceledError') {
        return;
      }

      if (axios.isAxiosError(err)) {
        setError(err.response?.data?.error || err.message);
      } else {
        setError('Failed to fetch options data: ' + (err as Error).message);
      }
    } finally {
      setLoading(false);
    }
  };



  // Use WebSocket data if user enables real-time mode and connection is available
  useEffect(() => {
    if (dataMode === 'realtime' && wsStatus === 'connected' && wsOptions.length > 0) {
      setConnectionMode('websocket');
      processOptions(wsOptions);
      setLoading(false);
      setError(null);
    }
  }, [wsOptions, wsStatus, dataMode, processOptions]);

  // Initial fetch on mount (fallback if WebSocket takes time to connect)
  useEffect(() => {
    const timer = setTimeout(() => {
      console.log('[OptionsTable] Fallback check:', { mapSize: optionsMap.size, error, wsStatus, dataMode });
      if (optionsMap.size === 0 && !error) {
        console.log('[OptionsTable] Triggering API fallback fetch');
        fetchOptions();
      }
    }, 1500); // Wait 1.5s for WebSocket, then fetch via API

    return () => clearTimeout(timer);
  }, []);



  // Polling mode (when user selects polling or WebSocket fails)
  useEffect(() => {
    // Use polling if user prefers it, or if WebSocket fails
    if (dataMode === 'polling' || wsStatus === 'disconnected' || wsStatus === 'error' || reconnectAttempts >= 5) {
      setConnectionMode('polling');

      const controller = new AbortController();
      let isFetching = false;

      // Initial fetch
      fetchOptions(controller.signal);
      setCountdown(Math.floor(preferences.pollingInterval / 1000));

      // Auto-refresh based on user preference with jam prevention
      const interval = setInterval(() => {
        // Prevent jamming: only fetch if previous request completed
        if (!isFetching) {
          isFetching = true;
          fetchOptions(controller.signal).finally(() => {
            isFetching = false;
          });
          setCountdown(Math.floor(preferences.pollingInterval / 1000));
        }
      }, preferences.pollingInterval);

      // Countdown timer
      const countdownInterval = setInterval(() => {
        setCountdown((prev) => (prev > 0 ? prev - 1 : 0));
      }, 1000);

      return () => {
        controller.abort();
        clearInterval(interval);
        clearInterval(countdownInterval);
      };
    }
  }, [dataMode, wsStatus, reconnectAttempts, preferences.pollingInterval]);

  // MEMORY FIX: Clean up orphaned objects (not displayed but still in memory)
  // Focus on refs that hold objects no longer in optionsMap
  useEffect(() => {
    const cleanupInterval = setInterval(() => {
      // Clean up prevOptionsMapRef - remove options not in current optionsMap
      setOptionsMap(prevMap => {
        const currentKeys = new Set(prevMap.keys());
        const prevKeys = Array.from(prevOptionsMapRef.current.keys());

        // Find orphaned keys (in prevRef but not in current map)
        const orphanedKeys = prevKeys.filter(key => !currentKeys.has(key));

        if (orphanedKeys.length > 50) {
          // Remove orphaned entries from prevOptionsMapRef
          orphanedKeys.forEach(key => {
            prevOptionsMapRef.current.delete(key);
          });
          console.log(`[OptionsTable] Cleaned up ${orphanedKeys.length} orphaned objects from prevOptionsMapRef`);
        }

        // Clean up formattedOptionsCache - remove options not in current map
        const cachedKeys = Array.from(formattedOptionsCache.current.keys());
        const orphanedCacheKeys = cachedKeys.filter(key => !currentKeys.has(key));

        if (orphanedCacheKeys.length > 50) {
          orphanedCacheKeys.forEach(key => {
            formattedOptionsCache.current.delete(key);
          });
          console.log(`[OptionsTable] Cleaned up ${orphanedCacheKeys.length} orphaned objects from formattedOptionsCache`);
        }

        return prevMap; // Don't modify the map itself
      });
    }, 120000); // Check every 2 minutes (very gentle)

    return () => {
      clearInterval(cleanupInterval);
    };
  }, []);

  // Mobile detection resize listener
  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth <= 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      // Clear flash animation timeout
      if (flashTimeoutRef.current) {
        clearTimeout(flashTimeoutRef.current);
        flashTimeoutRef.current = null;
      }
      // MEMORY FIX: Clear ALL refs and state to prevent memory leaks
      prevOptionsMapRef.current.clear();
      formattedOptionsCache.current.clear();
      setOptionsMap(new Map());
      setSelectedInstruments(new Map());
      setUpdatedRows(new Set());
      setPriceDirections(new Map());
    };
  }, []);

  if (loading) {
    return (
      <div className="loading">
        <div className="spinner"></div>
        <p>Loading options data...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="dashboard-error">
        <h3>Error Loading Data</h3>
        <p>{error}</p>
        <button onClick={() => fetchOptions()}>Retry</button>
      </div>
    );
  }

  if (optionsMap.size === 0) {
    return (
      <div className="dashboard-error">
        <h3>No Option Data Available</h3>
        <p>Waiting for {connectionMode === 'websocket' ? 'WebSocket' : 'API'} data...</p>
        <button
          onClick={() => {
            setLoading(true);
            fetchOptions().finally(() => setLoading(false));
          }}
          disabled={loading}
        >
          {loading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>
    );
  }

  return (
    <div className="options-container">
      <div className="header">
        <h1>Crypto Options Analytics</h1>

        <div className="controls">
          <div className="controls-top">
            {/* Elastic Search Bar - Bloomberg terminal style */}
            <div className="search-container">
              <input
                type="text"
                className="search-input"
                placeholder="Search options... (e.g., BTC 50000 C)"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                title="Elastic search: type multiple terms (e.g., 'btc 50000 call') - all terms must match"
              />
              {searchQuery && (
                <button
                  className="search-clear"
                  onClick={() => setSearchQuery('')}
                  title="Clear search"
                >
                  ✕
                </button>
              )}
            </div>

            <button
              className="filter-toggle"
              onClick={() => setShowFilters(!showFilters)}
              title="Toggle filters"
            >
              {showFilters ? '▼ Hide Filters' : '▶ Show Filters'}
            </button>
          </div>

          <div className="status">
            {selectedInstruments.size > 0 && (
              <div className="selection-count">
                <span>{selectedInstruments.size} selected</span>
                <button
                  className="clear-selection"
                  onClick={() => setSelectedInstruments(new Map())}
                  title="Clear selection"
                >
                  ✕
                </button>
              </div>
            )}
            <DataModeToggle />
            <span className={`status-indicator ${connectionMode === 'websocket' && wsStatus === 'connected' ? 'connected' :
              connectionMode === 'polling' && !loading ? 'connected' :
                wsStatus === 'connecting' ? 'connecting' :
                  'disconnected'
              }`}></span>
            <span>
              {connectionMode === 'websocket' ? 'WebSocket Connected' : `Polling (${Math.floor(preferences.pollingInterval / 1000)}s)`}
              {wsStatus === 'connecting' && ' (Connecting...)'}
              {wsStatus === 'error' && ' (Fallback)'}
            </span>
            {lastUpdate && (
              <span className="last-update">
                Last update: {lastUpdate.toLocaleTimeString()} (#{refreshCount})
                {connectionMode === 'polling' && <span className="countdown"> • Next in {countdown}s</span>}
              </span>
            )}
          </div>
        </div>

        {showFilters && (
          <OptionsFilters
            underlyingFilter={underlyingFilter}
            setUnderlyingFilter={setUnderlyingFilter}
            expirationStart={expirationStart}
            setExpirationStart={setExpirationStart}
            expirationEnd={expirationEnd}
            setExpirationEnd={setExpirationEnd}
            strikeMin={strikeMin}
            setStrikeMin={setStrikeMin}
            strikeMax={strikeMax}
            setStrikeMax={setStrikeMax}
            ivMin={ivMin}
            setIvMin={setIvMin}
            ivMax={ivMax}
            setIvMax={setIvMax}
            moneynessFilter={moneynessFilter}
            setMoneynessFilter={setMoneynessFilter}
            minDeviation={minDeviation}
            setMinDeviation={setMinDeviation}
            optionTypeFilter={optionTypeFilter}
            setOptionTypeFilter={setOptionTypeFilter}
            minOpenInterest={minOpenInterest}
            setMinOpenInterest={setMinOpenInterest}
            totalOptions={optionsMap.size}
            filteredCount={filteredOptions.length}
          />
        )}
      </div>

      {/* Main content area - splits when selection exists */}
      <div className={`main-content ${hasSelection ? 'with-cart' : ''}`}>
        {/* Quantity Cart - only shows when selection exists */}
        {hasSelection && (
          <div className="cart-section">
            <QuantityCart
              selectedOptions={selectedOptionsData}
              onQuantityChange={handleQuantityChange}
              onRemove={handleRemoveOption}
            />
          </div>
        )}

        {/* PnL Graph - only shows when selection exists */}
        {hasSelection && (
          <div className="pnl-section">
            {/* Validation warnings */}
            {selectionValidation.warnings.length > 0 && (
              <div style={{
                background: 'rgba(251, 191, 36, 0.1)',
                border: '1px solid rgba(251, 191, 36, 0.3)',
                borderRadius: '8px',
                padding: '12px',
                marginBottom: '12px',
                fontSize: '13px',
                color: '#fbbf24'
              }}>
                {selectionValidation.warnings.map((warning, idx) => (
                  <div key={idx} style={{ marginBottom: idx < selectionValidation.warnings.length - 1 ? '6px' : '0' }}>
                    {warning}
                  </div>
                ))}
                <div style={{ marginTop: '8px', fontSize: '12px', color: '#d97706' }}>
                  💡 Tip: Select options with the same underlying and expiration for accurate PnL.
                </div>
              </div>
            )}

            <PnLGraph
              selectedOptions={selectedOptionsData}
              currentPrice={currentUnderlyingPrice}
              underlying={selectedUnderlying}
            />
          </div>
        )}

        {/* Table section */}
        <div className="table-section">
          {/* Virtualization toggle */}
          <div style={{ padding: '10px', display: 'flex', gap: '10px', alignItems: 'center', backgroundColor: '#1f2937', borderRadius: '8px', marginBottom: '10px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={useVirtualization}
                onChange={(e) => setUseVirtualization(e.target.checked)}
              />
              <span style={{ fontSize: '14px', color: '#fff' }}>
                ⚡ Virtualization {useVirtualization ? 'ON' : 'OFF'}
              </span>
            </label>
            <span style={{ fontSize: '12px', color: '#9ca3af' }}>
              {useVirtualization
                ? `Rendering ${rowVirtualizer.getVirtualItems().length} of ${displayOptions.length} rows on page ${currentPage} (100x faster!)`
                : `Showing ${displayOptions.length} rows on page ${currentPage}`}
            </span>
          </div>

          {/* Mobile Cards View */}
          {isMobile ? (
            <div className="mobile-cards-container">
              {displayOptions.map((option: OptionData) => (
                <MobileOptionCard
                  key={option.instrument_name}
                  option={option}
                  isSelected={selectedInstruments.has(option.instrument_name)}
                  isUpdated={updatedRows.has(option.instrument_name)}
                  onSelect={handleSelectChange}
                />
              ))}
            </div>
          ) : useVirtualization ? (
            /* VIRTUALIZED TABLE - Use div-based layout for proper virtualization */
            <div
              ref={tableContainerRef}
              className="virtualized-table-container"
              style={{ height: '600px', overflow: 'auto' }}
            >
              {/* Fixed Header */}
              <div className="virtualized-table-header">
                <div className="virtualized-row header-row">
                  <div className="virtualized-cell checkbox-column">
                    <input
                      type="checkbox"
                      checked={selectedInstruments.size > 0 && selectedInstruments.size === displayOptions.length}
                      onChange={(e) => {
                        if (e.target.checked) {
                          const newMap = new Map<string, number>();
                          displayOptions.forEach(opt => {
                            newMap.set(opt.instrument_name, 1);
                          });
                          setSelectedInstruments(newMap);
                        } else {
                          setSelectedInstruments(new Map());
                        }
                      }}
                      title="Select all"
                    />
                  </div>
                  <div className="virtualized-cell sortable" onClick={() => handleSort('instrument_name')}>
                    Instrument {sortField === 'instrument_name' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell sortable" onClick={() => handleSort('option_type')}>
                    Type {sortField === 'option_type' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell align-right sortable" onClick={() => handleSort('strike')}>
                    Strike {sortField === 'strike' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell align-right sortable" onClick={() => handleSort('mark_price_usd')}>
                    Mark Price {sortField === 'mark_price_usd' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell align-right sortable" onClick={() => handleSort('theoretical_price')} title="Black-Scholes theoretical price">
                    Theoretical <span className="info-icon">ⓘ</span> {sortField === 'theoretical_price' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell align-right sortable" onClick={() => handleSort('price_deviation_pct')} title="Price deviation in basis points">
                    Deviation <span className="info-icon">ⓘ</span> {sortField === 'price_deviation_pct' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell align-right sortable" onClick={() => handleSort('mark_iv')} title="Implied Volatility">
                    IV (%) <span className="info-icon">ⓘ</span> {sortField === 'mark_iv' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell align-right sortable" onClick={() => handleSort('volume_usd')} title="24h Volume in USD">
                    Volume(24h) <span className="info-icon">ⓘ</span> {sortField === 'volume_usd' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell align-right sortable" onClick={() => handleSort('open_interest')} title="The total number of outstanding option contracts that have not been settled or close">
                    Open Interest <span className="info-icon">ⓘ</span> {sortField === 'open_interest' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                </div>
              </div>

              {/* Virtualized Body */}
              <div
                className="virtualized-table-body"
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                  width: '100%',
                  position: 'relative',
                }}
              >
                {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                  const option = virtualizedDisplayOptions[virtualRow.index] as FormattedOptionData;
                  if (!option) return null;

                  return (
                    <VirtualizedRow
                      key={option.instrument_name}
                      option={option}
                      virtualRow={virtualRow}
                      isUpdated={updatedRows.has(option.instrument_name)}
                      isSelected={selectedInstruments.has(option.instrument_name)}
                      priceDirection={priceDirections.get(option.instrument_name) || 'neutral'}
                      onSelectChange={handleSelectChange}
                      measureElement={rowVirtualizer.measureElement}
                    />
                  );
                })}
              </div>
            </div>
          ) : (
            /* REGULAR TABLE - Use same improved layout as virtualized */
            <div className="table-wrapper" style={{ height: '600px', overflow: 'auto' }}>
              {/* Fixed Header */}
              <div className="virtualized-table-header">
                <div className="virtualized-row header-row">
                  <div className="virtualized-cell checkbox-column">
                    <input
                      type="checkbox"
                      checked={selectedInstruments.size > 0 && selectedInstruments.size === displayOptions.length}
                      onChange={(e) => {
                        if (e.target.checked) {
                          const newMap = new Map<string, number>();
                          displayOptions.forEach(opt => {
                            newMap.set(opt.instrument_name, 1);
                          });
                          setSelectedInstruments(newMap);
                        } else {
                          setSelectedInstruments(new Map());
                        }
                      }}
                      title="Select all"
                    />
                  </div>
                  <div className="virtualized-cell sortable" onClick={() => handleSort('instrument_name')}>
                    Instrument {sortField === 'instrument_name' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell sortable" onClick={() => handleSort('option_type')}>
                    Type {sortField === 'option_type' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell align-right sortable" onClick={() => handleSort('strike')}>
                    Strike {sortField === 'strike' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell align-right sortable" onClick={() => handleSort('mark_price_usd')}>
                    Mark Price {sortField === 'mark_price_usd' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell align-right sortable" onClick={() => handleSort('theoretical_price')} title="Black-Scholes theoretical price">
                    Theoretical <span className="info-icon">ⓘ</span> {sortField === 'theoretical_price' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell align-right sortable" onClick={() => handleSort('price_deviation_pct')} title="Price deviation in basis points">
                    Deviation <span className="info-icon">ⓘ</span> {sortField === 'price_deviation_pct' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell align-right sortable" onClick={() => handleSort('mark_iv')} title="Implied Volatility">
                    IV (%) <span className="info-icon">ⓘ</span> {sortField === 'mark_iv' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell align-right sortable" onClick={() => handleSort('volume_usd')} title="24h Volume in USD">
                    Volume (24h) <span className="info-icon">ⓘ</span> {sortField === 'volume_usd' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                  <div className="virtualized-cell align-right sortable" onClick={() => handleSort('open_interest')} title="The total number of outstanding option contracts that have not been settled or close">
                    Open Interest <span className="info-icon">ⓘ</span> {sortField === 'open_interest' && (sortDirection === 'asc' ? '↑' : '↓')}
                  </div>
                </div>
              </div>

              {/* Regular Body */}
              <div className="virtualized-table-body">
                {displayOptions.map((option) => {
                  const formattedOption = option as FormattedOptionData;
                  return (
                    <div
                      key={formattedOption.instrument_name}
                      className={`virtualized-row ${updatedRows.has(formattedOption.instrument_name) ? `row-updated-${priceDirections.get(formattedOption.instrument_name) || 'neutral'}` : ''} ${selectedInstruments.has(formattedOption.instrument_name) ? 'row-selected' : ''}`}
                      style={{ height: '45px' }}
                    >
                      <div className="virtualized-cell checkbox-column">
                        <input
                          type="checkbox"
                          checked={selectedInstruments.has(formattedOption.instrument_name)}
                          onChange={(e) => handleSelectChange(formattedOption.instrument_name, e.target.checked)}
                        />
                      </div>
                      <div className="virtualized-cell instrument">
                        <Link
                          to={`/option/${encodeURIComponent(formattedOption.instrument_name)}`}
                          style={{ color: '#3b82f6', textDecoration: 'none' }}
                        >
                          {formattedOption.instrument_name}
                        </Link>
                      </div>
                      <div className="virtualized-cell">
                        <span className={`option-type ${formattedOption.option_type}`}>
                          {formattedOption.option_type.toUpperCase()}
                        </span>
                      </div>
                      <div className="virtualized-cell number">${formattedOption.formattedStrike}</div>
                      <div className="virtualized-cell number">${formattedOption.formattedMarkPrice}</div>
                      <div className="virtualized-cell number">${formattedOption.formattedTheoPrice}</div>
                      <div className="virtualized-cell number deviation">
                        <div className={`bps ${formattedOption.price_deviation_pct > 0 ? 'positive' : 'negative'}`}>
                          {formattedOption.price_deviation_pct > 0 ? '+' : ''}{formattedOption.formattedDeviation} bps
                        </div>
                        <div className="usd-diff">
                          ${formattedOption.formattedDeviationUSD}
                        </div>
                      </div>
                      <div className="virtualized-cell number">{formattedOption.formattedIV}%</div>
                      <div className="virtualized-cell number">${formattedOption.formattedVolumeUSD}</div>
                      <div className="virtualized-cell number">{formattedOption.formattedOI}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Pagination Controls - show for both modes */}
          <div className="pagination">
            <button
              onClick={() => setCurrentPage(1)}
              disabled={currentPage === 1}
              title="First page"
            >
              ⏮ First
            </button>
            <button
              onClick={() => setCurrentPage(p => p - 1)}
              disabled={currentPage === 1}
              title="Previous page"
            >
              ◀ Prev
            </button>

            <div className="page-info">
              <span>Page</span>
              <input
                type="number"
                value={currentPage}
                onChange={(e) => {
                  const page = Number(e.target.value);
                  if (page >= 1 && page <= totalPages) {
                    setCurrentPage(page);
                  }
                }}
                min={1}
                max={totalPages}
                className="page-input"
              />
              <span>of {totalPages}</span>
            </div>

            <button
              onClick={() => setCurrentPage(p => p + 1)}
              disabled={currentPage === totalPages}
              title="Next page"
            >
              Next ▶
            </button>
            <button
              onClick={() => setCurrentPage(totalPages)}
              disabled={currentPage === totalPages}
              title="Last page"
            >
              Last ⏭
            </button>

            <select
              value={rowsPerPage}
              onChange={(e) => {
                setRowsPerPage(Number(e.target.value));
                setCurrentPage(1); // Reset to first page
              }}
              className="rows-per-page"
            >
              <option value={50}>50 per page</option>
              <option value={100}>100 per page</option>
              <option value={200}>200 per page</option>
            </select>

            <div className="results-info">
              Showing {(currentPage - 1) * rowsPerPage + 1}-{Math.min(currentPage * rowsPerPage, filteredOptions.length)} of {filteredOptions.length} filtered
              {filteredOptions.length !== optionsMap.size && ` (${optionsMap.size} total)`}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
