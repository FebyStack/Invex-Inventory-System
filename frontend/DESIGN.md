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

## Sign in / Create account: industrial-brutalist front door
- Files: `src/components/AuthFrame.tsx`, `src/styles/login.css` (all rules under `.auth-page`), `register.css`.
- Idea: Invex's stock language. Sign in shows a giant `IN` (a person arriving) with the IN / OUT / XFER legend; Create account shows `NEW` with its location pending.
- Substrate follows the saved theme: `#0A0A0A` dark, `#F2F2F7` light. Ink `#EDEDED` / `#0B0B0C`. 1px ruled compartments drawn with `gap: 1px` over the line colour.
- The only accent is the movement's app colour: IN green (`#30D158` / `#1F8A3B`), NEW amber (`#FF9F0A` / `#B35C00`, the app's "No location" colour). Errors in the app red.
- Type (self-hosted via `@fontsource-variable`): Archivo, width 118–125%, weight 800–900, uppercase, for the giant code, headings and the action; JetBrains Mono, uppercase, tracked 0.08–0.1em, for strip text, legend codes and field labels; Archivo regular for sentences.
- Square corners everywhere. Fields 52px, action 58px full width; hover inverts to ink.
- One motion moment: the giant code rises into its plate on load (1.1s expo-out); none under reduced motion.
- Phone (≤900px): strip, one legend row, smaller code, then the form, which stays in the first screen.
