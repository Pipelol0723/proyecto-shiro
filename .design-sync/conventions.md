# Shiro UI Kit — how to build with it

Shiro is a VTuber-style AI companion. This kit ships its real components on
`window.ShiroUI` and its visual language as CSS custom properties. Build
on-brand by **styling layout with the tokens below** — never invent ad-hoc
colors or fonts.

## Setup

There is one theme, "Shiro": a near-black blue background, white as the only
accent and the hair blue as the second focus. Its tokens are defined on
`:root`, so no wrapper class is needed — paint the root with them:

```jsx
<div
  style={{
    background: 'var(--bg)',
    color: 'var(--ink)',
    fontFamily: 'var(--font-body)',
  }}
>
  <ShiroUI.Orb emotion="divertida" speaking size={180} />
</div>
```

White (`--accent`) is for the one thing that matters on a piece; text on it
goes in `--on-accent`. State colors are `--ok`, `--warn` and `--error`, and
a state must also be told apart by shape or text, never by color alone.

## Styling idiom: CSS custom properties (`var(--*)`)

There are **no utility classes and no styling props** — you style your own
layout with these tokens:

| Family        | Tokens                                                                                                                                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Surface / bg  | `--bg`, `--panel`, `--uniform`, `--field`, `--surface`, `--surface-solid`, `--surface-border`, `--surface-hover`, `--border`, `--border-soft`, `--border-strong`, `--scrim`                                            |
| Text          | `--ink`, `--ink-mute`, `--ink-faint`                                                                                                                                                                                   |
| Accent        | `--accent`, `--accent-hover`, `--on-accent`, `--accent-soft`, `--accent-2`, `--focus`                                                                                                                                  |
| State         | `--ok`, `--warn`, `--error`                                                                                                                                                                                            |
| Emotion (Orb) | `--neutral-color`, `--divertida-color`, `--pensativa-color`, `--molesta-color`, `--vulnerable-color`, `--sorprendida-color`, `--feliz-color`, `--avergonzada-color`, `--somnolienta-color` (all white today), `--halo` |
| Radius        | `--radius-mark` (2, tags) `--radius-sm` (4, controls) `--radius-md` (6, panels). No pills; only the orb is round                                                                                                       |
| Fonts         | `--font-display`, `--font-body`, `--font-mono`                                                                                                                                                                         |
| Elevation     | `--shadow-md` (only for what floats)                                                                                                                                                                                   |
| Easing        | `--ease-out`, `--ease-in-out`                                                                                                                                                                                          |

Icons (`IconChat`, `IconModules`, `IconCharacter`, `IconAvatar`, `IconSetup`,
`IconMic`, `IconSend`) are line glyphs that draw in `currentColor` and take a
`size` prop — set their color via the parent's `color` (e.g. `var(--accent)`).

## Where the truth lives

- `styles.css` (it `@import`s `_ds_bundle.css`) — every token definition.
  Read it before styling.
- `components/<group>/<Name>/<Name>.prompt.md` + `.d.ts` — per-component API
  and usage.

## One idiomatic snippet

```jsx
// A companion chat header, on-brand, no hard-coded colors
<header
  style={{
    display: 'flex',
    alignItems: 'center',
    gap: 16,
    padding: 16,
    background: 'var(--surface)',
    border: '1px solid var(--surface-border)',
    borderRadius: 'var(--radius-md)',
    color: 'var(--ink)',
    fontFamily: 'var(--font-body)',
    boxShadow: 'var(--shadow-md)',
  }}
>
  <ShiroUI.Orb emotion="neutral" size={56} />
  <div style={{ flex: 1 }}>
    <div style={{ fontFamily: 'var(--font-display)', fontWeight: 600 }}>Shiro</div>
    <div style={{ color: 'var(--ink-mute)', fontSize: 13 }}>online</div>
  </div>
  <span style={{ color: 'var(--accent)' }}>
    <ShiroUI.IconMic size={22} />
  </span>
</header>
```
