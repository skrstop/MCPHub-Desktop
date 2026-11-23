import React from 'react';

const SrSlider: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step, disabled = false, onChange }) => {
  const disabledStyle = disabled ? { opacity: 0.5, cursor: 'not-allowed' } : {};
  const decimals = step < 1 ? 2 : 0;
  return (
    <div style={disabledStyle}>
      <div className="flex items-center justify-between mb-1 gap-2">
        <label className="text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
          {label}
        </label>
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          value={value.toFixed(decimals)}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            if (Number.isNaN(v)) return;
            onChange(Math.max(min, Math.min(max, v)));
          }}
          disabled={disabled}
          className="hub-mono text-[12px] text-right"
          style={{ width: 72, background: 'var(--hub-bg-2)', color: 'var(--hub-ink)' }}
        />
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        disabled={disabled}
        className="w-full"
        style={{ accentColor: 'var(--hub-accent)' }}
      />
    </div>
  );
};


export default SrSlider;
