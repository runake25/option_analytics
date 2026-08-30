import { memo, useCallback, useState, useEffect } from 'react';
import type { SelectedOption } from '../utils/pnlCalculator';
import './QuantityCart.css';

interface QuantityCartProps {
    selectedOptions: SelectedOption[];
    onQuantityChange: (instrumentName: string, quantity: number) => void;
    onRemove: (instrumentName: string) => void;
}

// Memoized cart item component (only re-renders if its own data changes)
const CartItem = memo(function CartItem({
    option,
    onQuantityChange,
    onRemove,
}: {
    option: SelectedOption;
    onQuantityChange: (instrumentName: string, quantity: number) => void;
    onRemove: (instrumentName: string) => void;
}) {
    const [inputValue, setInputValue] = useState(option.quantity.toString());
    const [showUndo, setShowUndo] = useState(false);
    const [undoTimeout, setUndoTimeout] = useState<ReturnType<typeof setTimeout> | null>(null);

    // Sync input with prop changes (e.g., from external updates)
    useEffect(() => {
        setInputValue(option.quantity.toString());
    }, [option.quantity]);

    // Extract option type (C for Call, P for Put) from instrument name
    const optionType = option.instrument_name.endsWith('-C') ? 'C' : 'P';
    const optionTypeClass = optionType === 'C' ? 'call' : 'put';

    // Underlying badge color
    const badgeColor = option.underlying === 'BTC' ? '#f59e0b' : '#a855f7'; // Yellow for BTC, Purple for ETH

    // Total cost for this position
    const totalCost = option.mark_price_usd * option.quantity;

    // Quantity change handlers
    const handleIncrement = useCallback(() => {
        const newQty = Math.min(option.quantity + 1, 999);
        onQuantityChange(option.instrument_name, newQty);
    }, [option.quantity, option.instrument_name, onQuantityChange]);

    const handleDecrement = useCallback(() => {
        const newQty = Math.max(option.quantity - 1, 1);
        onQuantityChange(option.instrument_name, newQty);
    }, [option.quantity, option.instrument_name, onQuantityChange]);

    const handleInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
        // Optimistic UI: update input immediately
        setInputValue(e.target.value);
    }, []);

    const handleInputBlur = useCallback(() => {
        // Validate and clamp to 1-999 range
        const parsed = parseInt(inputValue, 10);
        const clamped = isNaN(parsed) ? 1 : Math.max(1, Math.min(999, parsed));

        setInputValue(clamped.toString());
        onQuantityChange(option.instrument_name, clamped);
    }, [inputValue, option.instrument_name, onQuantityChange]);

    const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
            e.currentTarget.blur();
        }
    }, []);

    // Remove with undo toast
    const handleRemove = useCallback(() => {
        setShowUndo(true);

        // Set 3-second timeout for actual removal
        const timeout = setTimeout(() => {
            onRemove(option.instrument_name);
            setShowUndo(false);
        }, 3000);

        setUndoTimeout(timeout);
    }, [option.instrument_name, onRemove]);

    const handleUndo = useCallback(() => {
        if (undoTimeout) {
            clearTimeout(undoTimeout);
            setUndoTimeout(null);
        }
        setShowUndo(false);
    }, [undoTimeout]);

    // Cleanup timeout on unmount
    useEffect(() => {
        return () => {
            if (undoTimeout) {
                clearTimeout(undoTimeout);
            }
        };
    }, [undoTimeout]);

    if (showUndo) {
        return (
            <div className="cart-item undo-state">
                <span className="undo-message">Removed</span>
                <button className="undo-button" onClick={handleUndo}>
                    Undo
                </button>
            </div>
        );
    }

    return (
        <div className="cart-item">
            {/* Row 1: Full name + Badges (Underlying + C/P) */}
            <div className="cart-item-row-1">
                <span className="cart-item-name">{option.instrument_name}</span>
                <div className="cart-item-badges">
                    <span className="cart-item-badge" style={{ backgroundColor: badgeColor }}>
                        {option.underlying}
                    </span>
                    <span className={`cart-item-badge option-type ${optionTypeClass}`}>
                        {optionType}
                    </span>
                </div>
                <button className="cart-item-remove" onClick={handleRemove} title="Remove">
                    ×
                </button>
            </div>

            {/* Row 2: Price + Quantity Controls */}
            <div className="cart-item-row-2">
                <div className="cart-item-cost">
                    <span className="cart-item-cost-label">Price:</span>
                    ${totalCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>

                <div className="cart-item-controls">
                    <button
                        className="qty-button"
                        onClick={handleDecrement}
                        disabled={option.quantity <= 1}
                        title="Decrease quantity"
                    >
                        −
                    </button>

                    <input
                        type="number"
                        className="qty-input"
                        value={inputValue}
                        onChange={handleInputChange}
                        onBlur={handleInputBlur}
                        onKeyDown={handleKeyDown}
                        min="1"
                        max="999"
                    />

                    <button
                        className="qty-button"
                        onClick={handleIncrement}
                        disabled={option.quantity >= 999}
                        title="Increase quantity"
                    >
                        +
                    </button>
                </div>
            </div>
        </div>
    );
}, (prevProps, nextProps) => {
    // Custom comparison: only re-render if this specific option changed
    return (
        prevProps.option.instrument_name === nextProps.option.instrument_name &&
        prevProps.option.quantity === nextProps.option.quantity &&
        prevProps.option.mark_price_usd === nextProps.option.mark_price_usd
    );
});

export const QuantityCart = memo(function QuantityCart({
    selectedOptions,
    onQuantityChange,
    onRemove,
}: QuantityCartProps) {
    const optionsCount = selectedOptions.length;

    if (optionsCount === 0) {
        return null; // Cart hidden when empty
    }

    return (
        <div className="quantity-cart">
            <div className="cart-header">
                <h3>Selected</h3>
                <span className="cart-count-badge">{optionsCount}</span>
            </div>

            <div className="cart-items">
                {selectedOptions.map((option) => (
                    <CartItem
                        key={option.instrument_name}
                        option={option}
                        onQuantityChange={onQuantityChange}
                        onRemove={onRemove}
                    />
                ))}
            </div>
        </div>
    );
}, (prevProps, nextProps) => {
    // Only re-render if selectedOptions array changed
    if (prevProps.selectedOptions.length !== nextProps.selectedOptions.length) return false;

    // Deep comparison of options
    return prevProps.selectedOptions.every((prevOpt, idx) => {
        const nextOpt = nextProps.selectedOptions[idx];
        return (
            prevOpt.instrument_name === nextOpt.instrument_name &&
            prevOpt.quantity === nextOpt.quantity &&
            prevOpt.mark_price_usd === nextOpt.mark_price_usd
        );
    });
});
