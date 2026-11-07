import type { ReactElement } from 'react';

import type { ControlSettings, ProviderConfig } from '../../../shared/ipc.js';
import { NumberField } from './control-kit.js';
export { validateCosts } from '../../../shared/control-validation.js';

export type PriceKey = 'priceIn' | 'priceOut' | 'priceCachedIn';
export type ProviderSlot = 'model' | 'reviewModel';

const PRICES: readonly { key: PriceKey; label: string }[] = [
  { key: 'priceIn', label: 'Input price' },
  { key: 'priceOut', label: 'Output price' },
  { key: 'priceCachedIn', label: 'Cached input price' },
];


export function setPrice(
  config: ProviderConfig,
  key: PriceKey,
  value: number | null,
): ProviderConfig {
  switch (key) {
    case 'priceIn':
      return { ...config, priceIn: value };
    case 'priceOut':
      return { ...config, priceOut: value };
    case 'priceCachedIn':
      return { ...config, priceCachedIn: value };
  }
}

export function priceOf(config: ProviderConfig, key: PriceKey): number | null {
  switch (key) {
    case 'priceIn':
      return config.priceIn;
    case 'priceOut':
      return config.priceOut;
    case 'priceCachedIn':
      return config.priceCachedIn;
  }
}


/** The three prices of one provider. An empty price means unknown, never free. */
export function ProviderPriceFields({
  control,
  which,
  onControl,
  errors,
  onNumberIssue,
}: {
  control: ControlSettings;
  which: ProviderSlot;
  onControl: (next: ControlSettings) => void;
  errors: Record<string, string>;
  onNumberIssue: (key: string, message: string | null) => void;
}): ReactElement {
  const label = which === 'model' ? '' : 'Review ';
  const config = control[which];
  return (
    <div className="grid-3">
      {PRICES.map((price) => (
        <NumberField
          key={price.key}
          fieldKey={`${which}.${price.key}`}
          label={`${label}${price.label.toLowerCase()}`}
          hint={price.key === 'priceCachedIn' ? 'Optional; 0 or more.' : 'Greater than 0. Set input and output together.'}
          value={priceOf(config, price.key)}
          error={errors[`${which}.${price.key}`]}
          onInvalid={onNumberIssue}
          onChange={(value) =>
            onControl({ ...control, [which]: setPrice(config, price.key, value) })
          }
        />
      ))}
    </div>
  );
}

/** The two spending limits. Empty means the worker is not given a limit. */
export function BudgetFields({
  control,
  onControl,
  errors,
  onNumberIssue,
}: {
  control: ControlSettings;
  onControl: (next: ControlSettings) => void;
  errors: Record<string, string>;
  onNumberIssue: (key: string, message: string | null) => void;
}): ReactElement {
  return (
    <div className="grid-2">
      <NumberField
        fieldKey="costCapUsd"
        label="Cost cap (USD)"
        hint="The worker stops when the cap is reached. Empty means no cap."
        value={control.costCapUsd}
        error={errors['costCapUsd']}
        onInvalid={onNumberIssue}
        onChange={(value) => onControl({ ...control, costCapUsd: value })}
      />
      <NumberField
        fieldKey="runBudgetUsd"
        label="Per-run budget (USD)"
        hint="The most one run may spend. Empty means no per-run limit."
        value={control.runBudgetUsd}
        error={errors['runBudgetUsd']}
        onInvalid={onNumberIssue}
        onChange={(value) => onControl({ ...control, runBudgetUsd: value })}
      />
    </div>
  );
}
