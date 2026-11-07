import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactElement,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react';

import { Icon } from './icons.js';
import type { IconName } from './icons.js';

export function cx(...values: (string | false | null | undefined)[]): string {
  return values.filter((value): value is string => typeof value === 'string' && value !== '').join(' ');
}

export function Page({
  title,
  description,
  actions,
  eyebrow,
  children,
}: {
  title: string;
  description?: string | undefined;
  actions?: ReactNode | undefined;
  eyebrow?: string | undefined;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="page">
      <header className="page-head">
        <div>
          {eyebrow !== undefined ? <p className="eyebrow">{eyebrow}</p> : null}
          <h1>{title}</h1>
          {description !== undefined ? <p className="page-description">{description}</p> : null}
        </div>
        {actions !== undefined ? <div className="page-actions">{actions}</div> : null}
      </header>
      {children}
    </div>
  );
}

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  loading = false,
  children,
  className,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
  icon?: IconName;
  loading?: boolean;
}): ReactElement {
  return (
    <button
      type="button"
      className={cx('btn', variant, size === 'sm' ? 'sm' : '', className)}
      disabled={disabled === true || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <span className="spinner" aria-hidden="true" /> : icon !== undefined ? <Icon name={icon} size={16} /> : null}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  icon,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: IconName }): ReactElement {
  return (
    <button
      type="button"
      className={cx('btn', 'ghost', 'icon', className)}
      aria-label={label}
      title={label}
      {...rest}
    >
      <Icon name={icon} size={17} />
    </button>
  );
}

export function Card({
  children,
  className,
  as = 'section',
}: {
  children: ReactNode;
  className?: string | undefined;
  as?: 'section' | 'article' | 'div';
}): ReactElement {
  const Tag = as;
  return <Tag className={cx('card', className)}>{children}</Tag>;
}

export function Section({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: string;
  description?: string | undefined;
  actions?: ReactNode | undefined;
  children: ReactNode;
  className?: string | undefined;
}): ReactElement {
  return (
    <Card className={className}>
      <div className="section-head">
        <div>
          <h2>{title}</h2>
          {description !== undefined ? <p className="muted small">{description}</p> : null}
        </div>
        {actions !== undefined ? <div className="row">{actions}</div> : null}
      </div>
      {children}
    </Card>
  );
}

type Tone = 'ok' | 'warn' | 'danger' | 'info' | 'neutral';

export function Chip({
  tone = 'neutral',
  icon,
  children,
}: {
  tone?: Tone;
  icon?: IconName;
  children: ReactNode;
}): ReactElement {
  return (
    <span className={cx('chip', tone)}>
      {icon !== undefined ? <Icon name={icon} size={13} /> : null}
      {children}
    </span>
  );
}

export function Stat({
  label,
  value,
  note,
  tone = 'neutral',
  icon,
}: {
  label: string;
  value: ReactNode;
  note?: string | undefined;
  tone?: Tone;
  icon?: IconName;
}): ReactElement {
  return (
    <div className={cx('stat', tone)}>
      <div className="stat-label">
        {icon !== undefined ? <Icon name={icon} size={15} /> : null}
        {label}
      </div>
      <div className="stat-value">{value}</div>
      {note !== undefined ? <div className="stat-note">{note}</div> : null}
    </div>
  );
}

export function Field({
  label,
  hint,
  error,
  optional,
  children,
}: {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  optional?: boolean;
  children: (props: {
    id: string;
    'aria-invalid': boolean;
    'aria-describedby': string | undefined;
  }) => ReactNode;
}): ReactElement {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy =
    [hint !== undefined ? hintId : null, error !== undefined ? errorId : null]
      .filter((value): value is string => value !== null)
      .join(' ') || undefined;
  return (
    <div className={cx('field', error !== undefined && 'invalid')}>
      <label htmlFor={id}>
        {label}
        {optional === true ? <span className="muted"> (optional)</span> : null}
      </label>
      {children({ id, 'aria-invalid': error !== undefined, 'aria-describedby': describedBy })}
      {hint !== undefined ? (
        <p id={hintId} className="hint">
          {hint}
        </p>
      ) : null}
      {error !== undefined ? (
        <p id={errorId} className="error-text" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>): ReactElement {
  return <input className={cx('input', className)} {...rest} />;
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>): ReactElement {
  return <textarea className={cx('input', 'textarea', className)} {...rest} />;
}

export function Select({
  className,
  children,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement>): ReactElement {
  return (
    <select className={cx('input', 'select', className)} {...rest}>
      {children}
    </select>
  );
}

export function EmptyState({
  icon = 'sparkles',
  title,
  body,
  actions,
}: {
  icon?: IconName;
  title: string;
  body: string;
  actions?: ReactNode | undefined;
}): ReactElement {
  return (
    <div className="empty">
      <span className="empty-icon" aria-hidden="true">
        <Icon name={icon} size={24} />
      </span>
      <h2>{title}</h2>
      <p>{body}</p>
      {actions !== undefined ? <div className="row center">{actions}</div> : null}
    </div>
  );
}

export function ErrorState({
  title = 'Something went wrong',
  message,
  onRetry,
  details,
}: {
  title?: string;
  message: string;
  onRetry?: (() => void) | undefined;
  details?: string | undefined;
}): ReactElement {
  return (
    <div className="error-panel" role="alert">
      <div className="row">
        <Icon name="alert" size={18} />
        <strong>{title}</strong>
      </div>
      <p>{message}</p>
      {details !== undefined ? <pre className="error-detail">{details}</pre> : null}
      <div className="row">
        {onRetry !== undefined ? (
          <Button icon="refresh" onClick={onRetry}>
            Retry
          </Button>
        ) : null}
        <Button
          variant="ghost"
          icon="copy"
          onClick={() => {
            void navigator.clipboard.writeText(details ?? message).catch(() => undefined);
          }}
        >
          Copy details
        </Button>
      </div>
    </div>
  );
}

export function Skeleton({ lines = 3, label = 'Loading' }: { lines?: number; label?: string }): ReactElement {
  return (
    <div className="skeleton" aria-busy="true" aria-label={label}>
      {Array.from({ length: lines }, (_, index) => (
        <span key={index} className="skeleton-line" style={{ width: `${100 - (index % 3) * 12}%` }} />
      ))}
    </div>
  );
}

export function KeyValue({
  items,
}: {
  items: readonly { label: string; value: ReactNode }[];
}): ReactElement {
  return (
    <dl className="meta">
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function InlineNote({
  tone = 'info',
  children,
}: {
  tone?: Tone;
  children: ReactNode;
}): ReactElement {
  return (
    <div className={cx('note', tone)}>
      <Icon name={tone === 'danger' ? 'alert' : tone === 'warn' ? 'alert' : 'info'} size={16} />
      <div>{children}</div>
    </div>
  );
}

export function Tabs<T extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: readonly { id: T; label: string; count?: number }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
}): ReactElement {
  return (
    <div className="tabs" role="group" aria-label={label}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={item.id === value}
          className={cx('tab', item.id === value && 'active')}
          onClick={() => onChange(item.id)}
        >
          {item.label}
          {item.count !== undefined ? <span className="tab-count">{item.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function CodeBlock({
  content,
  label = 'File contents',
  maxLines,
}: {
  content: string;
  label?: string;
  maxLines?: number;
}): ReactElement {
  const lines = content.split('\n');
  const shown = maxLines === undefined ? lines : lines.slice(0, maxLines);
  return (
    <div className="code" role="region" aria-label={label} tabIndex={0}>
      <pre>
        {shown.map((line, index) => (
          <span key={index} className="code-line">
            <span className="line-no" aria-hidden="true">
              {String(index + 1).padStart(3, ' ')}
            </span>
            <span>{line === '' ? ' ' : line}</span>
          </span>
        ))}
      </pre>
      {maxLines !== undefined && lines.length > maxLines ? (
        <p className="muted small">… {String(lines.length - maxLines)} more line(s)</p>
      ) : null}
    </div>
  );
}

export function Bars({
  data,
  label,
  format = (value) => String(value),
  max,
}: {
  data: readonly { label: string; value: number; tone?: Tone }[];
  label: string;
  format?: (value: number) => string;
  max?: number;
}): ReactElement {
  if (data.length === 0) {
    return <p className="muted">No data yet.</p>;
  }
  const top = max ?? Math.max(...data.map((item) => item.value), 1);
  return (
    <div className="bars" role="img" aria-label={`${label}: ${data.map((item) => `${item.label} ${format(item.value)}`).join(', ')}`}>
      {data.map((item) => (
        <div key={item.label} className="bar-row">
          <span className="bar-label">{item.label}</span>
          <span className="bar-track">
            <span
              className={cx('bar-fill', item.tone ?? 'info')}
              style={{ width: `${Math.max(2, Math.round((item.value / top) * 100))}%` }}
            />
          </span>
          <span className="bar-value">{format(item.value)}</span>
        </div>
      ))}
    </div>
  );
}

export function Sparkline({
  values,
  label,
  width = 180,
  height = 42,
}: {
  values: readonly number[];
  label: string;
  width?: number;
  height?: number;
}): ReactElement {
  if (values.length < 2) {
    return <p className="muted small">{label}: not enough data.</p>;
  }
  const max = Math.max(...values);
  const min = Math.min(...values);
  const range = max - min || 1;
  const points = values
    .map((value, index) => {
      const x = (index / (values.length - 1)) * (width - 4) + 2;
      const y = height - 3 - ((value - min) / range) * (height - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <figure className="spark" aria-label={`${label}: ${values.map((value) => value.toFixed(2)).join(', ')}`}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-hidden="true">
        <polyline points={points} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <figcaption className="muted small">{label}</figcaption>
    </figure>
  );
}

interface ToastItem {
  id: number;
  title: string;
  message?: string | undefined;
  tone: Tone;
}

interface ToastApi {
  notify: (input: { title: string; message?: string | undefined; tone?: Tone }) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const value = useContext(ToastContext);
  if (value === null) {
    throw new Error('useToast must be used inside ToastProvider');
  }
  return value;
}

export function ToastProvider({ children }: { children: ReactNode }): ReactElement {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(0);
  const notify = useCallback((input: { title: string; message?: string | undefined; tone?: Tone }) => {
    next.current += 1;
    const id = next.current;
    const item: ToastItem = {
      id,
      title: input.title,
      ...(input.message === undefined ? {} : { message: input.message }),
      tone: input.tone ?? 'info',
    };
    setItems((current) => [...current, item]);
    setTimeout(() => {
      setItems((current) => current.filter((entry) => entry.id !== id));
    }, 6500);
  }, []);
  return (
    <ToastContext.Provider value={{ notify }}>
      {children}
      <div className="toast-stack" aria-live="polite" aria-relevant="additions">
        {items.map((item) => (
          <div key={item.id} className={cx('toast', item.tone)} role={item.tone === 'danger' ? 'alert' : 'status'}>
            <div className="toast-body">
              <strong>{item.title}</strong>
              {item.message !== undefined ? <p>{item.message}</p> : null}
            </div>
            <button
              type="button"
              className="btn ghost icon"
              aria-label="Dismiss notification"
              onClick={() => setItems((current) => current.filter((entry) => entry.id !== item.id))}
            >
              <Icon name="x" size={15} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Dialog({
  open,
  title,
  description,
  children,
  footer,
  onClose,
}: {
  open: boolean;
  title: string;
  description?: string | undefined;
  children: ReactNode;
  footer?: ReactNode | undefined;
  onClose: () => void;
}): ReactElement | null {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = ref.current;
    const items = (): HTMLElement[] =>
      node === null ? [] : Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE));
    const first = items()[0];
    first?.focus();
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') {
        return;
      }
      const focusable = items();
      if (focusable.length === 0) {
        return;
      }
      const head = focusable[0];
      const tail = focusable[focusable.length - 1];
      if (head === undefined || tail === undefined) {
        return;
      }
      if (event.shiftKey && document.activeElement === head) {
        event.preventDefault();
        tail.focus();
      } else if (!event.shiftKey && document.activeElement === tail) {
        event.preventDefault();
        head.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus();
    };
  }, [open]);

  if (!open) {
    return null;
  }
  return createPortal(
    <div
      className="dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div ref={ref} className="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" aria-describedby={description === undefined ? undefined : 'dialog-description'}>
        <div className="dialog-head">
          <div>
            <h2 id="dialog-title">{title}</h2>
            {description !== undefined ? <p id="dialog-description" className="muted small">{description}</p> : null}
          </div>
          <IconButton label="Close dialog" icon="x" onClick={onClose} />
        </div>
        <div className="dialog-body">{children}</div>
        {footer !== undefined ? <div className="dialog-actions">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}
