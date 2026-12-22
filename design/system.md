# Design system — Vantegrate Core (Sellium chat accent)

Synced read-only from `apps/web/src/app/globals.css`, `apps/web/src/core/design-system/sellium.css`, `apps/web/src/core/modules/vantios/vantios.css`, `DESIGN.md` and the primitives under `apps/web/src/core/components/ui/` and `apps/web/src/custom/components/chat/`. Only values found in those sources are recorded. Light only (dark mode removed in source). Chat Console remaps the palette with `[data-accent='sellium']` (primary becomes emerald); the OS shell stays navy.

## Colors

| Token | Value | Usage | Source |
| --- | --- | --- | --- |
| `--color-primary` | `var(--palette-primary)` | Brand primary through palette indirection (navy by default, emerald inside [data-accent="sellium"]) | `apps/web/src/core/design-system/sellium.css` |
| `--color-primary-strong` | `var(--palette-primary-strong)` | Strong primary | `apps/web/src/core/design-system/sellium.css` |
| `--color-primary-soft` | `var(--palette-primary-soft)` | Soft primary fill (selected row, active chip) | `apps/web/src/core/design-system/sellium.css` |
| `--color-secondary` | `#f59e0b` | Amber: rating, priority marker (status accent, not brand primary) | `apps/web/src/core/design-system/sellium.css` |
| `--color-deep-navy` | `#060A2A` | Brand deep navy | `apps/web/src/core/design-system/sellium.css` |
| `--color-sellium` | `#12B886` | Chat Console product accent (emerald) | `apps/web/src/core/design-system/sellium.css` |
| `--color-sellium-strong` | `#0E8A66` | Chat Console accent, strong | `apps/web/src/core/design-system/sellium.css` |
| `--color-sellium-soft` | `#D1FAE5` | Chat Console accent, soft fill | `apps/web/src/core/design-system/sellium.css` |
| `--color-background` | `#F7F5F1` | Page canvas, warm wash | `apps/web/src/core/design-system/sellium.css` |
| `--color-surface` | `#FFFFFF` | Cards, sidebar, thread | `apps/web/src/core/design-system/sellium.css` |
| `--color-surface-alt` | `#F1F5F9` | Hover on lists, input background | `apps/web/src/core/design-system/sellium.css` |
| `--color-surface-workspace` | `#F5F0E8` | Workspace chrome (secondary tab bar) | `apps/web/src/core/design-system/sellium.css` |
| `--color-text-main` | `#0B1058` | Primary text (brand navy); `#1F2937` inside `[data-tone='neutral']` (Setup) | `apps/web/src/core/design-system/sellium.css` |
| `--color-text-muted` | `#5C6470` | Muted text, metadata (AA on white and canvas) | `apps/web/src/core/design-system/sellium.css` |
| `--color-text-placeholder` | `#5C6470` | Placeholder text | `apps/web/src/core/design-system/sellium.css` |
| `--color-border-subtle` | `#E2E8F0` | Separators | `apps/web/src/core/design-system/sellium.css` |
| `--color-border-strong` | `#CBD5E1` | Stronger chrome edges | `apps/web/src/core/design-system/sellium.css` |
| `--color-status-success` | `#047857` | Success text (AA on success-soft) | `apps/web/src/core/design-system/sellium.css` |
| `--color-status-success-soft` | `#D1FAE5` | Success fill | `apps/web/src/core/design-system/sellium.css` |
| `--color-status-warning` | `#B45309` | Warning text (AA on warning-soft) | `apps/web/src/core/design-system/sellium.css` |
| `--color-status-warning-soft` | `#FEF3C7` | Warning fill | `apps/web/src/core/design-system/sellium.css` |
| `--color-status-danger` | `#B91C1C` | Danger text (AA on danger-soft) | `apps/web/src/core/design-system/sellium.css` |
| `--color-status-danger-soft` | `#FEE2E2` | Danger fill | `apps/web/src/core/design-system/sellium.css` |
| `--color-status-info` | `#1D4ED8` | Info text (AA on info-soft) | `apps/web/src/core/design-system/sellium.css` |
| `--color-status-info-soft` | `#DBEAFE` | Info fill | `apps/web/src/core/design-system/sellium.css` |
| `--color-focus` | `var(--color-primary)` | Focus ring colour; inside [data-accent="sellium"] it is remapped to var(--color-sellium) | `apps/web/src/core/design-system/sellium.css` |
| `--palette-primary` | `#0B1058` | Runtime palette default (OS navy); remapped to var(--color-sellium) by [data-accent="sellium"] | `apps/web/src/core/design-system/sellium.css` |
| `--palette-primary-strong` | `#060A2A` | Runtime palette default, strong | `apps/web/src/core/design-system/sellium.css` |
| `--palette-primary-soft` | `#E8EAF5` | Runtime palette default, soft | `apps/web/src/core/design-system/sellium.css` |
| `--background` | `#F7F5F1` | Legacy alias of canvas | `apps/web/src/app/globals.css` |
| `--foreground` | `#0B1058` | Legacy alias of main text | `apps/web/src/app/globals.css` |
| `--color-vantios-ink` | `#0B105D` | VantiOS mark: the V of the logo | `apps/web/src/core/design-system/sellium.css` |
| `--color-vantios-arc` | `#FCA811` | VantiOS rotating arc and gold accent | `apps/web/src/core/design-system/sellium.css` |
| `--color-vantios-fab` | `#FFFFFF` | VantiOS floating button fill | `apps/web/src/core/design-system/sellium.css` |
| `--color-vantios-fab-border` | `#E7E2D9` | VantiOS floating button warm border | `apps/web/src/core/design-system/sellium.css` |
| `--color-foreground` | `var(--foreground)` | Tailwind @theme legacy alias of main text | `apps/web/src/app/globals.css` |

## Typography

Families (`Inter` and `Outfit` are loaded from Google Fonts in globals.css; artboards must not load them and fall back to system stacks).

| Token | Value | Usage | Source |
| --- | --- | --- | --- |
| `--font-display` | `'Outfit', sans-serif` | Display face, opt-in via font-display | `apps/web/src/core/design-system/sellium.css` |
| `--font-body` | `'Inter', sans-serif` | Body face, default | `apps/web/src/core/design-system/sellium.css` |
| `--font-sans` | `var(--font-body)` | Tailwind sans alias to body | `apps/web/src/app/globals.css` |

Scale documented in DESIGN.md (not CSS custom properties):

| Role | Size / line-height / weight / tracking | Usage | Source |
| --- | --- | --- | --- |
| `Display / KPI` | `36px / 1.15 / 700 / -0.025em` | Main metrics, tabular-nums | `DESIGN.md` |
| `H1 page` | `28px / 1.20 / 700 / -0.02em` | One H1 per view | `DESIGN.md` |
| `H2 section` | `20px / 1.30 / 600 / -0.015em` | Blocks and panels | `DESIGN.md` |
| `H3 subsection` | `16px / 1.40 / 600 / -0.01em` | Forms and drawers | `DESIGN.md` |
| `Body` | `15-16px / 1.55 / 400 / 0` | Base text | `DESIGN.md` |
| `Body small` | `14px / 1.45 / 400 / 0` | Table cells and help | `DESIGN.md` |
| `Caption / header` | `12px / 1.35 / 500 / +0.02em` | Floor size; table headers and metadata | `DESIGN.md` |
| `Monospace` | `13-14px / 1.40 / 400-500` | IDs, amounts (JetBrains Mono per DESIGN.md) | `DESIGN.md` |

## Spacing

4px base scale documented in DESIGN.md.

| Token | Value | Usage | Source |
| --- | --- | --- | --- |
| `space-1` | `4px` | Base unit | `DESIGN.md` |
| `space-2` | `8px` | Scale step | `DESIGN.md` |
| `space-3` | `12px` | Scale step | `DESIGN.md` |
| `space-4` | `16px` | Scale step | `DESIGN.md` |
| `space-6` | `24px` | Scale step | `DESIGN.md` |
| `space-8` | `32px` | Scale step | `DESIGN.md` |
| `space-12` | `48px` | Scale step | `DESIGN.md` |

## Radius

| Token | Value | Usage | Source |
| --- | --- | --- | --- |
| `--radius-default` | `0.25rem` | Default radius | `apps/web/src/core/design-system/sellium.css` |
| `--radius-lg-token` | `0.5rem` | Buttons, inputs (rounded-lg) | `apps/web/src/core/design-system/sellium.css` |
| `--radius-xl-token` | `0.75rem` | Composer, modal (rounded-xl) | `apps/web/src/core/design-system/sellium.css` |
| `--radius-2xl-token` | `12px` | Large surfaces | `apps/web/src/core/design-system/sellium.css` |

## Shadows

| Token | Value | Usage | Source |
| --- | --- | --- | --- |
| `custom-shadow` | `0 1px 3px rgba(0, 0, 0, 0.02), 0 1px 2px rgba(0, 0, 0, 0.04)` | Elevated surfaces (sidebar, thread card, topbar); alias shadow-custom | `apps/web/src/core/design-system/sellium.css` |
| `shadow-card` | `0 1px 2px rgba(15, 23, 42, 0.04), 0 1px 1px rgba(15, 23, 42, 0.02)` | Chat sidebar, thread and composer panels | `apps/web/src/core/design-system/sellium.css` |
| `shadow-modal` | `0 10px 25px -5px rgba(15, 23, 42, 0.12), 0 8px 10px -6px rgba(15, 23, 42, 0.08), 0 0 0 1px rgba(15, 23, 42, 0.04)` | Modal, drawer, command palette | `apps/web/src/core/design-system/sellium.css` |
| `shadow-inset-primary` | `inset 3px 0 0 0 var(--color-primary)` | Left accent rail on the active row | `apps/web/src/core/design-system/sellium.css` |
| `--ring-focus` | `0 0 0 2px var(--color-focus)` | Focus ring | `apps/web/src/core/design-system/sellium.css` |
| `--vantios-ink-shadow` | `color-mix(in srgb, var(--color-vantios-ink) 28%, transparent)` | VantiOS shadow tint | `apps/web/src/core/modules/vantios/vantios.css` |
| `vantios-fab-shadow` | `0 6px 18px -6px var(--vantios-ink-shadow)` | VantiOS floating button | `apps/web/src/core/modules/vantios/vantios.css` |
| `vantios-panel-shadow` | `-12px 0 24px -16px var(--vantios-ink-shadow)` | VantiOS docked chat panel | `apps/web/src/core/modules/vantios/vantios.css` |
| `vantios-tabbar-shadow` | `0 -4px 16px -10px var(--vantios-ink-shadow)` | VantiOS mobile bottom tab (below 640px) | `apps/web/src/core/modules/vantios/vantios.css` |
| `vantios-sheet-shadow` | `0 -12px 32px -12px var(--vantios-ink-shadow)` | VantiOS mobile full-height sheet (below 640px) | `apps/web/src/core/modules/vantios/vantios.css` |

## Motion

Global `@media (prefers-reduced-motion: reduce)` in globals.css collapses animation and transition durations to 0.01ms and scroll-behavior to auto. Scroll-driven animations only in `@supports (animation-timeline: scroll())` (DESIGN.md).

| Token | Value | Usage | Source |
| --- | --- | --- | --- |
| `--duration-fast` | `150ms` | Fast transitions (transition-fast) | `apps/web/src/core/design-system/sellium.css` |
| `--duration-base` | `200ms` | Base transitions, modal enter | `apps/web/src/core/design-system/sellium.css` |
| `--duration-slow` | `300ms` | Slow transitions | `apps/web/src/core/design-system/sellium.css` |
| `--ease-standard` | `cubic-bezier(.4,0,.2,1)` | Standard easing | `apps/web/src/core/design-system/sellium.css` |
| `--ease-out` | `cubic-bezier(.2,.8,.2,1)` | Decelerating easing | `apps/web/src/core/design-system/sellium.css` |
| `--vantios-ease-out` | `cubic-bezier(.2, .8, .2, 1)` | VantiOS panel, FAB and sheet easing (same curve as --ease-out); also used with literal 220-360ms durations | `apps/web/src/core/modules/vantios/vantios.css` |
| `--vantios-mark-spin` | `1.6s` | VantiOS mark arc: one linear turn; animation is off under prefers-reduced-motion | `apps/web/src/core/modules/vantios/vantios.css` |
| `--animate-modal-enter` | `modal-enter var(--duration-base) var(--ease-standard) both` | Elevated surface arrival: opacity 0 to 1, scale .96 to 1, translateY 4px to 0 | `apps/web/src/core/design-system/sellium.css` |

## Z-index

| Token | Value | Usage | Source |
| --- | --- | --- | --- |
| `--z-base` | `0` | Base | `apps/web/src/core/design-system/sellium.css` |
| `--z-elevated` | `10` | Elevated | `apps/web/src/core/design-system/sellium.css` |
| `--z-sticky` | `20` | Sticky | `apps/web/src/core/design-system/sellium.css` |
| `--z-dropdown` | `40` | Dropdowns and menus | `apps/web/src/core/design-system/sellium.css` |
| `--z-modal` | `50` | Modal | `apps/web/src/core/design-system/sellium.css` |
| `--z-toast` | `60` | Toast | `apps/web/src/core/design-system/sellium.css` |

## Layout

| Token | Value | Usage | Source |
| --- | --- | --- | --- |
| `sidebar-width` | `248px (64px collapsed)` | AppShell sidebar | `DESIGN.md` |
| `topbar-height` | `56px` | AppShell topbar | `DESIGN.md` |
| `drawer-width` | `480px / 640px` | Drawers | `DESIGN.md` |
| `control-height-desktop` | `36-40px` | Controls on desktop | `DESIGN.md` |
| `control-height-mobile` | `44x44px minimum` | Mobile targets | `DESIGN.md` |
| `container-dense` | `1440px` | Max container for dense tables | `DESIGN.md` |
| `breakpoints` | `640 / 1024 / 1440px` | Mobile < 640, Tablet 640-1023, Desktop 1024-1439, Ultrawide >= 1440 | `DESIGN.md` |
| `--vantios-panel-w` | `26rem` | VantiOS chat panel width (416px); <main> leaves this room at >= 1024px | `apps/web/src/core/modules/vantios/vantios.css` |
| `--vantios-tab-h` | `64px` | VantiOS mobile bottom tab height, below 640px | `apps/web/src/core/modules/vantios/vantios.css` |
| `scrollbar-thumb` | `rgba(148, 163, 184, 0.45)` | 8px slim rounded scrollbar; hover rgba(100, 116, 139, 0.7) | `apps/web/src/app/globals.css` |

## Component rules

| Component | Rule | Source |
| --- | --- | --- |
| StatusBadge | inline-flex, px 10px, py 2px, 12px/600, tracking-wide, rounded 6px, 1px border; soft fill + status text + status/25 border; variants success, warning, danger, info, neutral, primary | `apps/web/src/core/components/ui/StatusBadge.tsx` |
| SearchInput | pl 36px, pr 32px, py 8px, 14px text, bg surface, rounded 6px, border-subtle; focus ring 2px primary/40; clear button with X | `apps/web/src/core/components/ui/SearchInput.tsx` |
| Modal | bg surface, 1px border-subtle, rounded-xl, shadow-modal, animate-modal-enter; header px 20px py 14px with border-b; footer bg surface-alt border-t | `apps/web/src/core/components/ui/Modal.tsx` |
| EmptyState | surface, border-subtle, rounded-lg, centered, title bold + muted description + optional action | `apps/web/src/core/components/ui/EmptyState.tsx` |
| Toast | fixed bottom-right, rounded-xl, shadow, min 300 / max 400px, title 14px/500 + optional description | `apps/web/src/core/components/ui/Toast.tsx` |
| HitlControlButton | h 36px, px 12px, rounded-lg, 12px/600, 1px border; off: surface + border-subtle + text-main; on ("Devolver control"): primary-soft fill, primary/40 border, pulsing dot; disabled 50% opacity with reason in title | `apps/web/src/custom/components/chat/HitlControlButton.tsx` |
| MessageComposer | textarea 14px/20px in rounded-xl box min-h 44px, bg surface-alt, border-subtle, focus-within border-primary + bg surface; send 44x44 rounded-xl primary | `apps/web/src/custom/components/chat/MessageComposer.tsx` |
| ChatThread bubbles | rounded-2xl, shadow-sm; inbound surface + border-subtle; outbound primary fill; sender label 12px upper/600 muted; day separator pill rounded-full surface border 12px | `apps/web/src/custom/components/chat/ChatThread.tsx` |
| ChannelGlyph / ChannelAvatar | brand SVG app icons for whatsapp, instagram, tiktok, web from /public/channels (20/24px glyph, 44px avatar) | `apps/web/src/custom/components/chat/ChannelGlyph.tsx` |
| Active row | bg primary-soft + shadow-inset-primary left rail | `apps/web/src/core/design-system/sellium.css` |

Hard rules from AGENTS.md / DESIGN.md: no hardcoded hex/RGB in UI (tokens only), no native `<button>`/`<input>` outside design-system primitives in production code, contrast >= 4.5:1 text and >= 3:1 borders/icons/focus, minimum text size 12px, CLS budget with fixed-size skeletons, `100dvh` instead of `100vh`.
