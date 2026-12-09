import { toast } from '@/components/Toast';

/**
 * App-wide form feedback. When Save/Submit is pressed with a field missing or invalid, the browser's own check fires
 * `invalid` on each field; we replace its tooltip with a message under the field, a red outline, focus on the first
 * one and an error toast naming them. `fieldError()` does the same for checks the browser can't express.
 */
type Flag = { el: HTMLElement; anchor: HTMLElement; msg: HTMLElement; custom: boolean; at: number };
const flags = new Map<HTMLElement, Flag>();
let batch: { label: string; text: string; missing: boolean; anchor: HTMLElement }[] = [];

// Select's hidden validation input sits right before its visible trigger; outline and focus the trigger instead.
const anchorOf = (el: HTMLElement) =>
  el instanceof HTMLInputElement && el.tabIndex === -1 && el.nextElementSibling instanceof HTMLElement ? el.nextElementSibling : el;

function labelOf(a: HTMLElement) {
  const l = (a.id && document.querySelector(`label[for="${CSS.escape(a.id)}"]`))
    || document.getElementById(a.getAttribute('aria-labelledby') || '');
  const t = l?.childNodes[0]?.textContent || a.getAttribute('aria-label') || a.getAttribute('placeholder') || '';
  return t.replace(/\s*\(.*\)\s*$/, '').replace(/[*:]\s*$/, '').trim(); // "Unit price (₱)" → "Unit price"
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
  flags.set(el, { el, anchor, msg, custom, at: performance.now() });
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

function report(label: string, text: string, missing: boolean, anchor: HTMLElement) {
  // The browser fires `invalid` per field as separate tasks; collect them all before one toast.
  if (!batch.length) setTimeout(flush);
  batch.push({ label, text, missing, anchor });
}

function flush() {
  const b = batch; batch = [];
  if (!b.length) return;
  b[0].anchor.focus({ preventScroll: true });
  b[0].anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
  const names = b.map((x) => x.label);
  toast(b.length === 1 ? (names[0] ? `${names[0]}: ${b[0].text}` : b[0].text)
    : `${b.every((x) => x.missing) ? 'Fill in' : 'Check'} ${b.length} fields: ${names.map((n) => n || 'unnamed').slice(0, 3).join(', ')}${b.length > 3 ? '…' : ''}`, 'error');
}

/** Flag one field for a check the browser can't do (e.g. "pick a unit from the list"). Accepts the field or its id. */
export function fieldError(field: string | HTMLElement, text: string) {
  const el = typeof field === 'string' ? document.getElementById(field) : field;
  if (!el) return toast(text, 'error');
  const anchor = show(el, text, true);
  report(labelOf(anchor), text, false, anchor);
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
    const label = labelOf(anchor);
    const text = messageFor(el, anchor, label);
    show(el, text, false);
    report(label, text, el.validity.valueMissing, anchor);
  }, true);

  // Drop a message as soon as its field is fixed. Select updates its hidden input without events, so re-check after
  // any interaction; custom messages go once their field (or its group) is edited.
  const recheck = (e: Event) => setTimeout(() => {
    for (const f of [...flags.values()]) {
      if (!f.el.isConnected) { clear(f.el); continue; }
      if (f.custom) {
        if (e.timeStamp < f.at) continue; // an edit made before this message was shown
        const group = f.anchor.closest('.form-group, .auth-field') || f.anchor;
        if (!['click', 'pointerup', 'focusin'].includes(e.type) && e.target instanceof Node && group.contains(e.target)) clear(f.el);
      } else if ((f.el as HTMLInputElement).validity?.valid) clear(f.el);
    }
  });
  // Select picks on mousedown and removes the option, so no click follows; pointerup/focusin catch that.
  for (const t of ['input', 'change', 'click', 'keyup', 'pointerup', 'focusin']) document.addEventListener(t, recheck, true);
}
