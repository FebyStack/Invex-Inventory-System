# Design

Two worlds share one set of status colours. Source of truth is the CSS; this file says where things live and why.

## App (every signed-in page): Apple-style
- Tokens: `src/styles/style.css` (`:root` dark default, `body.light` light; saved as `localStorage.invex_theme`).
- Flat solid surfaces, no blur. System font; monospace only for codes/SKUs; tabular numbers.
- Accent: Apple blue (`#0A84FF` dark, `#0071E3` light). Status: green / orange / red and their `-soft` fills. Transfers use `--accent-cool`.
- Shape: cards 12px, dialogs 16px (20px sheets on phones), capsule buttons. Comfortable density (44px rows).
- Shell: `sidebar.css` + `AppLayout.tsx` (fixed sidebar, solid top bar with `.topbar-actions`, phone drawer).
- Motion: `motion` springs in `Modal.tsx` (scale-in desktop, drag-to-dismiss sheet under 640px); press feedback via `:active` scale. Reduced motion = fades.
- Every page stylesheet is scoped to its page root class.

## Sign in / Create account: Apple scene with glass
- Files: `src/components/AuthFrame.tsx`, `src/styles/login.css` (all rules under `.auth-page`), `register.css`; images in `public/assets/auth/`.
- Scene: a blurred stockroom photo (dark or bright aisle, follows the saved theme), soft blue/cyan light blooms, a fine grain.
- The things Invex tracks as cut-out photos: lab flasks, a stock box, a cafeteria cup, each with a contact shadow. Glass chips name the movements (Stock in, Low stock alert, Transfer) with SF-style icons; no figures.
- The form sits in a frosted-glass card (blur 36px, saturate 180%, light top edge), app system font, icon-led fields, blue capsule action.
- Motion: objects rise and chips materialize once on load; the card materializes (blur and scale); on a desktop pointer the layers drift with spring parallax. Reduced motion = fades only; reduced transparency = solid card.
- Photos: Pexels (free licence): 30341205 and 8377802 (aisles), 8926670 (flasks), 9878735 (cup), 8015467 (box). Cut-outs made on-device with Apple Vision subject lifting.
