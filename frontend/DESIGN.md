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

## Sign in / Create account: Apple scene with glass and a 3D still life
- Files: `src/components/AuthFrame.tsx`, `src/components/StockScene.tsx` (three.js, lazy-loaded), `src/styles/login.css` (all rules under `.auth-page`), `register.css`; background photos in `public/assets/auth/`.
- Scene: a blurred stockroom photo (dark or bright aisle, follows the saved theme), soft blue/cyan light blooms, a fine grain.
- 3D still life modelled in code, no model files: a wooden pallet with taped kraft boxes carrying barcode labels, and a blue clearcoat tote with a box standing in it. Neutral stock items only, never a specific kind of location. Studio key light with soft shadows on a shadow-catcher ground, room environment reflections, blue rim light.
- Glass chips name the movements (Stock in, Low stock alert, Transfer) with SF-style icons; no figures.
- The form sits in a frosted-glass card (blur 36px, saturate 180%, light top edge), app system font, icon-led fields, blue capsule action.
- Motion: items drop in once (ease-out, no bounce), the scene turns gently with the pointer on desktop (critically damped spring), and rendering stops once settled; chips and card materialize once. Reduced motion = still scene and fades only; reduced transparency = solid card; no WebGL = scene omitted.
- Background photos: Pexels (free licence) 30341205 and 8377802.
