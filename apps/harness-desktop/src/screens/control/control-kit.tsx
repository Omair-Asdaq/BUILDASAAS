import { useEffect, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';

import { Button, Dialog, Field, Input, Textarea } from '../../components/ui.js';
import { operatorMessage } from '../../format.js';

/**
 * Form and feedback helpers for the governance, cost, reference and settings screens. They are kept
 * apart from `shared.tsx` (the presentation helpers the run screens use) so neither screen family
 * depends on the other's wording.
 */

/** A message safe to show: never a serialised object, never a stack the operator cannot act on. */
export function errorMessage(error: unknown): string {
  return operatorMessage(error);
}

/** Epoch milliseconds (approvals, kill switches) or an ISO string (alerts, runs), in local time. */
export function fmtWhen(at: number | string | null | undefined): string {
  if (at === null || at === undefined || at === '') {
    return '—';
  }
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) {
    return typeof at === 'string' ? at : '—';
  }
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * A destructive action is always asked about twice: this dialog states exactly what will happen and
 * what cannot be undone. `busy` keeps it open while the action is in flight.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  busy = false,
  onConfirm,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  description?: string | undefined;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <Dialog
      open={open}
      title={title}
      description={description}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" loading={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="stack">{children}</div>
    </Dialog>
  );
}

interface NumberParse {
  value: number | null;
  error: string | null;
}

function parseNumberInput(text: string, min: number, integer: boolean): NumberParse {
  const trimmed = text.trim();
  if (trimmed === '') {
    return { value: null, error: null };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return { value: null, error: 'Enter a number.' };
  }
  if (integer && !Number.isInteger(value)) {
    return { value: null, error: 'Enter a whole number.' };
  }
  if (value < min) {
    return { value: null, error: `Enter a number of ${String(min)} or more.` };
  }
  return { value, error: null };
}

/**
 * A number input that keeps the text the operator typed. A value it cannot read is never written to
 * the form — the last readable value stays — and the field reports the problem to the page so the
 * save is refused instead of silently dropping the edit.
 */
export function NumberField({
  label,
  value,
  onChange,
  fieldKey,
  onInvalid,
  hint,
  error,
  min = 0,
  integer = false,
  optional = true,
}: {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  fieldKey: string;
  onInvalid?: ((key: string, message: string | null) => void) | undefined;
  hint?: string | undefined;
  error?: string | undefined;
  min?: number;
  integer?: boolean;
  optional?: boolean;
}): ReactElement {
  const [raw, setRaw] = useState(value === null ? '' : String(value));
  const parsed = parseNumberInput(raw, min, integer);
  const problem = parsed.error;

  useEffect(() => {
    onInvalid?.(fieldKey, problem);
    return () => {
      onInvalid?.(fieldKey, null);
    };
  }, [fieldKey, problem, onInvalid]);

  return (
    <Field label={label} hint={hint} error={problem ?? error} optional={optional}>
      {(props) => (
        <Input
          {...props}
          inputMode={integer ? 'numeric' : 'decimal'}
          value={raw}
          placeholder={optional ? 'not set' : 'required'}
          onChange={(event) => {
            const next = event.target.value;
            setRaw(next);
            const read = parseNumberInput(next, min, integer);
            if (read.error === null) {
              onChange(read.value);
            }
          }}
        />
      )}
    </Field>
  );
}

/** A one-entry-per-line list. The raw text is kept so a trailing newline does not fight the cursor. */
export function LineListField({
  label,
  value,
  onChange,
  hint,
  rows = 3,
  placeholder,
}: {
  label: string;
  value: readonly string[];
  onChange: (next: string[]) => void;
  hint?: string | undefined;
  rows?: number;
  placeholder?: string | undefined;
}): ReactElement {
  const [raw, setRaw] = useState(value.join('\n'));
  return (
    <Field label={label} hint={hint}>
      {(props) => (
        <Textarea
          {...props}
          rows={rows}
          value={raw}
          placeholder={placeholder}
          spellCheck={false}
          onChange={(event) => {
            const next = event.target.value;
            setRaw(next);
            onChange(
              next
                .split('\n')
                .map((line) => line.trim())
                .filter((line) => line !== ''),
            );
          }}
        />
      )}
    </Field>
  );
}

/** A labelled checkbox; the text is part of the label so the control is not colour-only. */
export function Toggle({
  label,
  checked,
  onChange,
  hint,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  hint?: string | undefined;
}): ReactElement {
  return (
    <div className="stack">
      <label className="check">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
        {label}
      </label>
      {hint === undefined ? null : <p className="hint">{hint}</p>}
    </div>
  );
}
