import React from 'react';
import type { OptionData } from '../types';

interface MobileOptionCardProps {
  option: OptionData;
  isSelected: boolean;
  isUpdated: boolean;
  onSelect: (instrumentName: string, checked: boolean) => void;
}

export const MobileOptionCard: React.FC<MobileOptionCardProps> = ({
  option,
  isSelected,
  isUpdated,
  onSelect,
}) => {
  const deviationBps = option.price_deviation_pct || 0;
  const deviationUsd = option.price_deviation_abs || 0;
  
  return (
    <div 
      className={`option-card ${isSelected ? 'selected' : ''} ${isUpdated ? 'updated' : ''}`}
      onClick={() => onSelect(option.instrument_name, !isSelected)}
    >
      {/* Header */}
      <div className="card-header">
        <div className="card-instrument">{option.instrument_name}</div>
        <div className="card-checkbox" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            checked={isSelected}
            onChange={(e) => onSelect(option.instrument_name, e.target.checked)}
          />
        </div>
      </div>

      {/* Type Badge */}
      <div className={`card-type ${option.option_type.toLowerCase()}`}>
        {option.option_type}
      </div>

      {/* Main Info Grid */}
      <div className="card-main-info">
        <div className="card-info-item">
          <div className="card-info-label">Strike</div>
          <div className="card-info-value">${option.strike.toLocaleString()}</div>
        </div>
        <div className="card-info-item">
          <div className="card-info-label">Mark Price</div>
          <div className="card-info-value">${option.mark_price_usd.toFixed(2)}</div>
        </div>
        <div className="card-info-item">
          <div className="card-info-label">Theoretical</div>
          <div className="card-info-value">${option.theoretical_price.toFixed(2)}</div>
        </div>
        <div className="card-info-item">
          <div className="card-info-label">IV</div>
          <div className="card-info-value">{(option.mark_iv * 100).toFixed(1)}%</div>
        </div>
      </div>

      {/* Deviation Highlight */}
      <div className="card-deviation">
        <div className={`card-deviation-value ${deviationBps > 0 ? 'positive' : 'negative'}`}>
          {deviationBps > 0 ? '+' : ''}{deviationBps.toFixed(0)} bps
        </div>
        <div className="card-deviation-usd">
          {deviationUsd > 0 ? '+' : ''}${deviationUsd.toFixed(2)} USD
        </div>
      </div>

      {/* Secondary Info */}
      <div className="card-secondary-info">
        <div className="card-secondary-item">
          <div className="card-secondary-label">Volume 24h</div>
          <div className="card-secondary-value">
            {option.volume_usd && !isNaN(option.volume_usd) 
              ? `$${(option.volume_usd / 1000).toFixed(1)}K`
              : '$0.0K'
            }
          </div>
        </div>
        <div className="card-secondary-item">
          <div className="card-secondary-label">Open Int.</div>
          <div className="card-secondary-value">
            {option.open_interest ? option.open_interest.toLocaleString() : '0'}
          </div>
        </div>
        <div className="card-secondary-item">
          <div className="card-secondary-label">Days to Exp</div>
          <div className="card-secondary-value">
            {option.days_to_expiry ? option.days_to_expiry.toFixed(1) : '0.0'}d
          </div>
        </div>
      </div>
    </div>
  );
};
