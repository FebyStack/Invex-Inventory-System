import { toast } from '@/components/Toast';
import { labelText } from '@/lib/format';

/**
 * App-wide form feedback. When Save/Submit is pressed with a field missing or invalid, the browser's own check fires
 * `invalid` on each field; we replace its tooltip with a message under the field, a red outline, focus on the first
 * one. `fieldError()` does the same for checks the browser can't express.
 */
type Flag = { el: HTMLElement; anchor: HTMLElement; msg: HTMLElement; custom: boolean; at: number; /** What the field showed then. */ was: string };
const flags = new Map<HTMLElement, Flag>();
let first: HTMLElement | null = null;

// Select's hidden validation input sits right before its visible trigger; outline and focus the trigger instead.
const anchorOf = (el: HTMLElement) =>
  el instanceof HTMLInputElement && el.tabIndex === -1 && el.nextElementSibling instanceof HTMLElement ? el.nextElementSibling : el;

function labelOf(a: HTMLElement) {
  const l = (a.id && document.querySelector(`label[for="${CSS.escape(a.id)}"]`))
    || document.getElementById(a.getAttribute('aria-labelledby') || '');
  const t = l?.childNodes[0]?.textContent || a.getAttribute('aria-label') || a.getAttribute('placeholder') || '';
  return labelText(t);
}
const lc = (s: string) => (/^[A-Z]{2}/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));

function messageFor(el: HTMLInputElement, a: HTMLElement, label: string) {
  const v = el.validity;
  const picks = a.tagName === 'BUTTON' || a.tagName === 'SELECT' || a.getAttribute('role') === 'combobox';
  if (v.valueMissing) return picks ? `Choose ${lc(label || 'an option')}.` : `Enter ${lc(label || 'a value')}.`;
  if (v.typeMismatch && el.type === 'email') return 'Enter a valid email address, like name@example.com.';
  if (v.badInput) return 'Enter a number.';
  if (v.rangeUnderflow) return `Must be ${el.min} or more.`;
  if (v.rangeOverflow) return `Must be ${el.max} or less.`;
  if (v.stepMismatch) return 'Use a whole number.';
  if (v.tooShort) return `Use at least ${el.minLength} characters.`;
  return el.validationMessage;
}

const shown = (a: HTMLElement) => (a instanceof HTMLInputElement ? a.value : a.textContent ?? '');

function show(el: HTMLElement, text: string, custom: boolean) {
  clear(el);
  const anchor = anchorOf(el);
  const msg = document.createElement('p');
  msg.className = 'field-error';
  msg.id = `${anchor.id || 'field'}-error`;
  msg.textContent = text;
  (anchor.closest('.form-group, .auth-field') || anchor.parentElement)!.append(msg);
  anchor.setAttribute('aria-invalid', 'true');
  anchor.setAttribute('aria-describedby', `${anchor.getAttribute('aria-describedby') || ''} ${msg.id}`.trim());
  flags.set(el, { el, anchor, msg, custom, at: performance.now(), was: shown(anchor) });
  return anchor;
}

function clear(el: HTMLElement) {
  const f = flags.get(el);
  if (!f) return;
  f.msg.remove();
  f.anchor.removeAttribute('aria-invalid');
  const rest = (f.anchor.getAttribute('aria-describedby') || '').split(' ').filter((t) => t && t !== f.msg.id).join(' ');
  if (rest) f.anchor.setAttribute('aria-describedby', rest); else f.anchor.removeAttribute('aria-describedby');
  flags.delete(el);
}

/** Goes to the first field with a message. No pop-up says it again: on a phone it covers the page, or Save. */
function goTo(anchor: HTMLElement) {
  if (first) return; // the browser fires `invalid` for each field
  first = anchor;
  setTimeout(() => {
    first = null;
    anchor.focus({ preventScroll: true });
    anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
}

/** Flag one field for a check the browser can't do (e.g. "pick a unit from the list"). Accepts the field or its id. */
export function fieldError(field: string | HTMLElement, text: string) {
  const el = typeof field === 'string' ? document.getElementById(field) : field;
  if (!el) return toast(text, 'error');
  goTo(show(el, text, true));
}

/** Clear every message inside a form (call before re-checking on submit). */
export function clearFieldErrors(root: ParentNode = document) {
  for (const el of [...flags.keys()]) if (root.contains(el)) clear(el);
}

let installed = false;
export function installFormErrors() {
  if (installed) return;
  installed = true;
  document.addEventListener('invalid', (e) => {
    const el = e.target as HTMLInputElement;
    e.preventDefault(); // no browser tooltip; ours is under the field
    const anchor = anchorOf(el);
    show(el, messageFor(el, anchor, labelOf(anchor)), false);
    goTo(anchor);
  }, true);

  // Drop a message as soon as its field is fixed. Select updates its hidden input without events, so re-check after
  // any interaction; custom messages go once their field (or its group) is edited.
  const recheck = (e: Event) => setTimeout(() => {
    for (const f of [...flags.values()]) {
      if (!f.el.isConnected) { clear(f.el); continue; }
      if (f.custom) {
        if (e.timeStamp < f.at) continue; // an edit made before this message was shown
        const group = f.anchor.closest('.form-group, .auth-field') || f.anchor;
        const edited = !['click', 'pointerup', 'focusin'].includes(e.type) && e.target instanceof Node && group.contains(e.target);
        if (edited || shown(f.anchor) !== f.was) clear(f.el); // a pick from a list changes the field without an edit
      } else if ((f.el as HTMLInputElement).validity?.valid) clear(f.el);
    }
  });
  // Select picks on mousedown and removes the option, so no click follows; pointerup/focusin catch that.
  for (const t of ['input', 'change', 'click', 'keyup', 'pointerup', 'focusin']) document.addEventListener(t, recheck, true);
}
