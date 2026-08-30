import { memo } from 'react';
import DatePicker from 'react-datepicker';
import 'react-datepicker/dist/react-datepicker.css';
import './OptionsFilters.css';

interface OptionsFiltersProps {
  underlyingFilter: string;
  setUnderlyingFilter: (value: string) => void;
  expirationStart: Date | null;
  setExpirationStart: (date: Date | null) => void;
  expirationEnd: Date | null;
  setExpirationEnd: (date: Date | null) => void;
  strikeMin: number;
  setStrikeMin: (value: number) => void;
  strikeMax: number;
  setStrikeMax: (value: number) => void;
  ivMin: number;
  setIvMin: (value: number) => void;
  ivMax: number;
  setIvMax: (value: number) => void;
  moneynessFilter: 'ALL' | 'ITM' | 'ATM' | 'OTM';
  setMoneynessFilter: (value: 'ALL' | 'ITM' | 'ATM' | 'OTM') => void;
  minDeviation: number;
  setMinDeviation: (value: number) => void;
  optionTypeFilter: 'ALL' | 'call' | 'put';
  setOptionTypeFilter: (value: 'ALL' | 'call' | 'put') => void;
  minOpenInterest: number;
  setMinOpenInterest: (value: number) => void;
  totalOptions: number;
  filteredCount: number;
}

export const OptionsFilters = memo(({
  underlyingFilter,
  setUnderlyingFilter,
  expirationStart,
  setExpirationStart,
  expirationEnd,
  setExpirationEnd,
  strikeMin,
  setStrikeMin,
  strikeMax,
  setStrikeMax,
  ivMin,
  setIvMin,
  ivMax,
  setIvMax,
  moneynessFilter,
  setMoneynessFilter,
  minDeviation,
  setMinDeviation,
  optionTypeFilter,
  setOptionTypeFilter,
  minOpenInterest,
  setMinOpenInterest,
  totalOptions,
  filteredCount,
}: OptionsFiltersProps) => {
  const handleClearFilters = () => {
    setUnderlyingFilter('ALL');
    setExpirationStart(null);
    setExpirationEnd(null);
    setStrikeMin(0);
    setStrikeMax(200000);
    setIvMin(0);
    setIvMax(500);
    setMoneynessFilter('ALL');
    setMinDeviation(0);
    setOptionTypeFilter('ALL');
    setMinOpenInterest(0);
  };

  const activeFilterCount = [
    underlyingFilter !== 'ALL',
    expirationStart !== null,
    expirationEnd !== null,
    strikeMin > 0,
    strikeMax < 200000,
    ivMin > 0,
    ivMax < 500,
    moneynessFilter !== 'ALL',
    minDeviation > 0,
    optionTypeFilter !== 'ALL',
    minOpenInterest > 0,
  ].filter(Boolean).length;

  return (
    <div className="options-filters">
      <div className="filters-header">
        <h3>
          Filters
          {activeFilterCount > 0 && (
            <span className="filter-badge">{activeFilterCount}</span>
          )}
        </h3>
        <button className="clear-filters-btn" onClick={handleClearFilters}>
          Clear All
        </button>
      </div>

      <div className="filter-stats">
        <span className="filter-stats-main">
          {filteredCount.toLocaleString()} CONTRACTS
        </span>
        <span className="filter-stats-total">
          of {totalOptions.toLocaleString()} total
        </span>
      </div>

      <div className="filters-body">
        <div className="filters-grid">

          <div className="filter-section">
            <div className="filter-section-title">

              Asset
            </div>
            <div className="button-group">
              <button
                className={underlyingFilter === 'ALL' ? 'active' : ''}
                onClick={() => setUnderlyingFilter('ALL')}
              >
                All
              </button>
              <button
                className={underlyingFilter === 'BTC' ? 'active' : ''}
                onClick={() => setUnderlyingFilter('BTC')}
              >
                BTC
              </button>
              <button
                className={underlyingFilter === 'ETH' ? 'active' : ''}
                onClick={() => setUnderlyingFilter('ETH')}
              >
                ETH
              </button>
            </div>
          </div>

          <div className="filter-section">
            <div className="filter-section-title">

              Contract Type
            </div>
            <div className="button-group type-buttons">
              <button
                className={optionTypeFilter === 'ALL' ? 'active' : ''}
                onClick={() => setOptionTypeFilter('ALL')}
              >
                All
              </button>
              <button
                className={optionTypeFilter === 'call' ? 'active' : ''}
                onClick={() => setOptionTypeFilter('call')}
              >
                Calls
              </button>
              <button
                className={optionTypeFilter === 'put' ? 'active' : ''}
                onClick={() => setOptionTypeFilter('put')}
              >
                Puts
              </button>
            </div>
          </div>

          <div className="filter-section">
            <div className="filter-section-title">
              Moneyness
            </div>
            <div className="button-group">
              <button
                className={moneynessFilter === 'ALL' ? 'active' : ''}
                onClick={() => setMoneynessFilter('ALL')}
                title="All options"
              >
                All
              </button>
              <button
                className={moneynessFilter === 'ITM' ? 'active' : ''}
                onClick={() => setMoneynessFilter('ITM')}
                title="In The Money"
              >
                ITM
              </button>
              <button
                className={moneynessFilter === 'ATM' ? 'active' : ''}
                onClick={() => setMoneynessFilter('ATM')}
                title="At The Money"
              >
                ATM
              </button>
              <button
                className={moneynessFilter === 'OTM' ? 'active' : ''}
                onClick={() => setMoneynessFilter('OTM')}
                title="Out of The Money"
              >
                OTM
              </button>
            </div>
          </div>

          <div className="filter-section">
            <div className="filter-section-title">
              Expiration
            </div>
            <div className="date-range">
              <DatePicker
                selected={expirationStart}
                onChange={setExpirationStart}
                selectsStart
                startDate={expirationStart}
                endDate={expirationEnd}
                placeholderText="From"
                dateFormat="MMM d, yyyy"
                isClearable
              />
              <span>→</span>
              <DatePicker
                selected={expirationEnd}
                onChange={setExpirationEnd}
                selectsEnd
                startDate={expirationStart}
                endDate={expirationEnd}
                minDate={expirationStart || undefined}
                placeholderText="To"
                dateFormat="MMM d, yyyy"
                isClearable
              />
            </div>
          </div>

          <div className="filter-section">
            <div className="filter-section-title">

              Strike Price (USD)
            </div>
            <div className="range-inputs">
              <input
                type="number"
                value={strikeMin}
                onChange={(e) => setStrikeMin(Number(e.target.value))}
                placeholder="Min USD"
                min={0}
              />
              <span>→</span>
              <input
                type="number"
                value={strikeMax}
                onChange={(e) => setStrikeMax(Number(e.target.value))}
                placeholder="Max USD"
                min={strikeMin}
              />
            </div>
          </div>

          <div className="filter-section">
            <div className="filter-section-title">

              Implied Volatility σ
            </div>
            <div className="range-inputs">
              <input
                type="number"
                value={ivMin}
                onChange={(e) => setIvMin(Number(e.target.value))}
                placeholder="Min %"
                min={0}
                max={500}
              />
              <span>→</span>
              <input
                type="number"
                value={ivMax}
                onChange={(e) => setIvMax(Number(e.target.value))}
                placeholder="Max %"
                min={ivMin}
                max={500}
              />
            </div>
          </div>

          <div className="filter-section">
            <div className="filter-section-title">

              Open Interest
            </div>
            <div className="range-control">
              <div className="range-value">
                <span className="range-current">
                  {minOpenInterest > 0 ? minOpenInterest.toLocaleString() : 'Any'}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1000}
                step={10}
                value={minOpenInterest}
                onChange={(e) => setMinOpenInterest(Number(e.target.value))}
                className="range-slider"
              />
              <div className="range-labels">
                <span>0</span>
                <span>500</span>
                <span>1000+</span>
              </div>
            </div>
          </div>

          <div className="filter-section">
            <div className="filter-section-title">

              Min Deviation Δ
            </div>
            <div className="range-control">
              <div className="range-value">
                <span className="range-current">
                  {minDeviation > 0 ? `${minDeviation}%` : 'None'}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={10}
                step={0.5}
                value={minDeviation}
                onChange={(e) => setMinDeviation(Number(e.target.value))}
                className="range-slider"
              />
              <div className="range-labels">
                <span>0%</span>
                <span>5%</span>
                <span>10%</span>
              </div>
            </div>
          </div>

        </div>
      </div>
    </div>
  );
});
