import React from 'react';

export const Radio = ({
  label,
  value,
  checked = false,
  onChange,
  disabled = false,
  name,
  className = '',
  // On the label: what is pressed (the input itself is hidden).
  'data-testid': testId,
}) => {
  return (
    <label className={`group flex items-center gap-2 cursor-pointer ${disabled ? 'opacity-50 cursor-not-allowed' : ''} ${className}`} data-testid={testId}>
      <div className="relative flex items-center justify-center">
        <input
          type="radio"
          name={name}
          value={value}
          checked={checked}
          onChange={(e) => onChange && onChange(e.target.value)}
          disabled={disabled}
          className="peer sr-only"
        />
        <div className="w-4.5 h-4.5 rounded-full border border-slate-300 dark:border-white/25 transition-all bg-white dark:bg-white/10 shadow-xs group-hover:border-amber-500/50 dark:group-hover:border-amber-500/50 peer-focus-visible:ring-2 peer-focus-visible:ring-amber-500/70 peer-focus-visible:ring-offset-2 peer-checked:border-amber-500 dark:peer-checked:border-amber-500"></div>
        <div className="absolute w-2 h-2 rounded-full bg-amber-500 transition-transform scale-0 peer-checked:scale-100 flex items-center justify-center shadow-xs shadow-amber-500/20"></div>
      </div>
      {/* A span, as in Checkbox: a <label> inside this <label> took the
          click, so pressing the text did not select the radio. The classes
          are Typography label's plus the old ones, for the same look. */}
      {label && <span className="text-sm font-medium text-slate-700 dark:text-slate-300 select-none text-14 dark:text-slate-200 tracking-normal">{label}</span>}
    </label>
  );

};

/** `options`: { value, label, disabled, testId } (testId: on that radio's label). */
export const RadioGroup = ({
  options = [],
  value,
  onChange,
  name,
  direction = 'col',
  className = '',
}) => {
  return (
    <div role="radiogroup" className={`flex ${direction === 'row' ? 'flex-row gap-4' : 'flex-col gap-2'} ${className}`}>
      {options.map((opt) => (
        <Radio
          key={opt.value}
          name={name}
          label={opt.label}
          value={opt.value}
          checked={value === opt.value}
          onChange={onChange}
          disabled={opt.disabled}
          data-testid={opt.testId}
        />
      ))}
    </div>
  );
};
