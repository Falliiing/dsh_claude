import { createElement, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { CheckIcon, type Icon } from '@phosphor-icons/react';
import logo from '../claude.svg?inline';

export function ClaudeMark({ size = 36 }: { size?: number }) {
  return <img src={logo} width={size} height={size} alt="" draggable={false} />;
}

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: Icon;
  label: string;
  size?: number;
};

export function IconButton({ icon: Symbol, label, size = 17, className = '', ...props }: IconButtonProps) {
  return (
    <button type="button" className={`icon-button ${className}`} title={label} aria-label={label} {...props}>
      <Symbol size={size} aria-hidden />
    </button>
  );
}

const canStyleSelect = 'HTMLSelectedContentElement' in globalThis &&
  globalThis.CSS?.supports('appearance: base-select') && CSS.supports('selector(select::picker(select))');
const canMatchOpen = canStyleSelect && CSS.supports('selector(select:open)');

/** Keep the native picker in charge of focus, type-ahead and form events. */
export function Picker({ children, onKeyDown, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  const field = useRef<HTMLSelectElement>(null);
  useLayoutEffect(() => {
    // Chromium clones the selected label on value changes but can miss a translation or rename.
    const select = field.current;
    if (!canStyleSelect || !select) return;
    const displayed = select.querySelector('selectedcontent');
    const label = select.selectedOptions[0]?.textContent ?? '';
    if (displayed && displayed.textContent !== label) displayed.textContent = label;
  }, [children, props.value]);
  return (
    <select ref={field} {...props} onKeyDown={event => {
      // Escape dismisses the list before the surrounding dialog or side panel.
      if (event.key === 'Escape' && (event.target !== event.currentTarget ||
        (canMatchOpen && event.currentTarget.matches(':open')))) {
        event.stopPropagation();
      }
      onKeyDown?.(event);
    }}>
      {canStyleSelect && <button type="button">{createElement('selectedcontent')}</button>}
      {children}
    </select>
  );
}

// The native dialog handles focus containment and restoring the trigger, including inside the drawer.
export function Dialog({ label, className = '', children, dismiss, anchor, point, align = 'left', active = true, modal = true }: {
  label: string;
  className?: string;
  children: ReactNode;
  dismiss: () => void;
  anchor?: HTMLElement;
  point?: {x:number; y:number};
  align?: 'left' | 'right';
  active?: boolean;
  modal?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const box = ref.current!;
    if (!active) {
      if (box.open) box.close();
      return;
    }
    const doc = box.ownerDocument;
    const viewport = doc.defaultView!;
    const restoreFocus = doc.activeElement as HTMLElement | null;
    if (modal) box.showModal();
    else box.show();
    const place = () => {
      if (!anchor) return;
      const r = anchor.getBoundingClientRect();
      const top = 8 + (parseFloat(viewport.getComputedStyle(box).getPropertyValue('--dsh-frame-chrome-top')) || 0);
      const { offsetWidth: width, offsetHeight: height } = box;
      const x = point?.x ?? (align === 'right' ? r.right - width : r.left);
      const below = point?.y ?? r.bottom + 5;
      const y = below + height <= viewport.innerHeight - 8 ? below : r.top - 5 - height;
      const left = Math.max(8, Math.min(x, viewport.innerWidth - width - 8));
      const upper = Math.max(top, Math.min(y, viewport.innerHeight - height - 8));
      box.style.left = `${left}px`;
      box.style.top = `${upper}px`;
    };
    // Scrolling a long menu or an unrelated transcript does not move its trigger.
    const trackAnchor = (event: Event) => {
      if (anchor && event.target instanceof viewport.Node && event.target.contains(anchor)) place();
    };
    // Native dialogs center themselves. Only anchored popovers track the viewport.
    const observer = anchor ? new viewport.ResizeObserver(place) : undefined;
    if (observer) {
      place();
      viewport.addEventListener('resize', place);
      doc.addEventListener('scroll', trackAnchor, true);
      observer.observe(box);
    }
    return () => {
      if (observer) {
        observer.disconnect();
        viewport.removeEventListener('resize', place);
        doc.removeEventListener('scroll', trackAnchor, true);
      }
      if (box.open) box.close();
      if (restoreFocus?.isConnected && (!doc.activeElement || doc.activeElement === doc.body)) restoreFocus.focus();
    };
  }, [active, anchor, align, modal, point]);

  useEffect(() => {
    const box = ref.current;
    if (!active || !box?.open || modal) return;
    const closeWhenOutside = (event: Event) => {
      const target = event.target as Node;
      if (!box.contains(target) && !anchor?.contains(target)) dismiss();
    };
    box.ownerDocument.addEventListener('pointerdown', closeWhenOutside, true);
    box.ownerDocument.addEventListener('focusin', closeWhenOutside, true);
    return () => {
      box.ownerDocument.removeEventListener('pointerdown', closeWhenOutside, true);
      box.ownerDocument.removeEventListener('focusin', closeWhenOutside, true);
    };
  }, [active, anchor, dismiss, modal]);

  return (
    <dialog ref={ref} className={className} data-anchored={!!anchor} aria-label={label} onCancel={event => { event.preventDefault(); event.stopPropagation(); dismiss(); }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
        }
      }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const r = event.currentTarget.getBoundingClientRect();
        if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dismiss();
      }}>
      {children}
    </dialog>
  );
}

export type Option = {
  id?: string;
  label: string;
  icon?: Icon;
  hint?: string;
  checked?: boolean;
  divider?: boolean;
  description?: string;
  badge?: string;
  accessibleName?: string;
  action?: () => void;
};

type MenuProps = {
  label: string;
  disabled?:boolean;
  title?:string;
  description?:string;
  children: ReactNode;
  items: Option[] | (() => Option[]);
  heading?: string;
  className?: string;
  align?: 'left' | 'right';
};

export function Menu({ label, children, items, heading, className = '', align, disabled, title, description }: MenuProps) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return <>
    <button className={className} type="button" disabled={disabled} title={title ?? label} aria-label={label} aria-description={description} aria-haspopup="dialog"
      aria-expanded={!!anchor} onKeyDown={event => {
        if (anchor && event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); setAnchor(null); }
      }} onClick={event => setAnchor(anchor ? null : event.currentTarget)}>{children}</button>
    {anchor && (
      <Dialog label={label} className="menu" anchor={anchor} align={align} dismiss={() => setAnchor(null)} modal={false}>
        <div role="menu" aria-label={label} onKeyDown={event => {
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const options = Array.from(event.currentTarget.querySelectorAll('button:enabled')) as HTMLButtonElement[];
          const index = options.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLButtonElement);
          const step = event.key === 'ArrowDown' ? 1 : -1;
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + step + options.length) % options.length;
          options[next]?.focus();
        }}>
          {heading && <h2 className="menu-heading">{heading}</h2>}
          {(typeof items === 'function' ? items() : items).map(({ id, label: name, hint, icon: Symbol, checked, divider, description, badge, accessibleName, action }) => (
            <div key={id ?? accessibleName ?? name} className={divider ? 'menu-section' : ''}>
              <button type="button" role={checked === undefined ? 'menuitem' : 'menuitemradio'}
                aria-label={accessibleName}
                aria-checked={checked} onClick={() => { setAnchor(null); action?.(); }}>
                {Symbol && <Symbol size={16} aria-hidden />}
                <span className={`menu-copy ${description ? 'has-description' : ''}`}>
                  <span className="menu-title"><span className="truncate">{name}</span>{badge && <small className="recommended-badge">{badge}</small>}</span>
                  {description && <span className="menu-description">{description}</span>}
                </span>
                {hint && <small>{hint}</small>}
                {checked && <CheckIcon size={15} className="tick" aria-hidden />}
              </button>
            </div>
          ))}
        </div>
      </Dialog>
    )}
  </>;
}

export function choices<T extends string>(values: readonly T[], selected: T | null, choose: (value: T) => void): Option[] {
  return values.map(label => ({ label, checked: label === selected, action: () => choose(label) }));
}

export function Toggle({ label, checked, onChange, description }: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  description?: string;
}) {
  return (
    <div className="toggle-row">
      <span className="toggle-copy"><span>{label}</span>{description && <small>{description}</small>}</span>
      <button className="switch" type="button" role="switch" aria-label={label} aria-checked={checked}
        onClick={() => onChange(!checked)}><span /></button>
    </div>
  );
}
