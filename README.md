# FranConnect Brand Guidelines — Interactive Website

Open `index.html` in a browser (Chrome, Edge, Safari or Firefox). It needs no server, no install and no build. Everything is local, with no external requests.

## Structure

```
index.html                 Entry point (app shell, loader, lightbox, toast)
assets/
  css/main.css             Design tokens, layout, components, motion system, responsive, reduced-motion
  js/content.js            ALL copy, colors, values, pairings, weights, icon lists  ← edit content here
  js/sections.js           Page templates (one function per section)
  js/app.js                Hash router, sidebar, transitions, scroll reveals, copy/download, lightbox
  js/brand-assets.js       Inline SVG strings, auto-generated from assets/logos + assets/icons
  js/checker.js            Brand Checker (palette ΔE2000, logo detection, proportions, rotation, colors, contrast, busy background, clear space, size). Thresholds in CFG at the top.
  js/checker-samples.js    Example photo embedded as data URI so the checker examples work from file://
  js/checker-docs.js       Readers for PDF (pdf.js), PowerPoint .pptx and Word .docx (fflate) and links; file-level checks for fonts and exact color values
  vendor/                  pdf.js 3.11 (Apache-2.0) and fflate 0.8 (MIT), loaded only when a document is checked
  fonts/                   Poppins + Montserrat (woff2, SIL Open Font License)
  logos/                   Official logos — SVG (vector, extracted from the .ai) + PNG (transparent)
  icons/                   Official icons — SVG (vector, extracted from the .ai)
  images/patterns/         Cover/chapter backgrounds and content-page wave bands (rendered from the artboards)
  images/photos/           Background photos used in the logo tests
  images/usage/            Incorrect-usage examples (from artboard 7)
  images/applications/     Color application and digital usage mockups (artboards 10 & 16)
downloads/                 franconnect-logo-pack.zip, franconnect-icon-pack.zip
```

## Navigation map (mirrors the 19 artboards)

| Route | Artboard |
|---|---|
| `#/` Cover | 1 |
| `#/contents` Interactive index | (added) |
| `#/logo` 01 Logo Guidelines | 2 |
| `#/logo/variations` … `#/logo/incorrect-usage` (1.1–1.5) | 3–7 |
| `#/color` 02 Color Palette | 8 |
| `#/color/palette` … `#/color/combinations` (2.1–2.4) | 9–12 |
| `#/typography` 03 Typography | 13 |
| `#/typography/typefaces` … `#/typography/digital` (3.1–3.3) | 14–16 |
| `#/iconography` 04 Iconography | 17 |
| `#/iconography/styles`, `#/iconography/consistency` (4.1–4.2) | 18–19 |
| `#/checker`, `#/checker/check` 05 Brand Checker | (added tool) |

Keyboard: ← / → move to the previous or next page, Tab moves through every control, and Esc closes the lightbox or the mobile menu.

## Updating content

- **Text and values:** edit `assets/js/content.js`. For example, change a HEX or Pantone in `FC.values`, or a lead paragraph in `FC.chapters`.
- **New section:** add an entry to a chapter's `sections` array in `content.js`, then add a template `FC.views['<chapter>/<id>']` in `sections.js`. The router, sidebar, pager and counters update automatically.
- **New logo or icon:** drop the SVG into `assets/logos` or `assets/icons`, then regenerate `brand-assets.js`. It is a plain `window.FC_ASSETS = {logos:{name: '<svg…>'}, icons:{…}}` map, so you can also paste the SVG string in by hand.
- **Motion:** add `data-a="up|fade|mask|scale|wipe|swatch|pop|line|letters|digits"` and `style="--i:N"` (stagger order) to any element.

## Source notes (for the brand owner)

These were found in the Illustrator file and handled as follows:

1. **3.1 intro says "Open Sans"**, but the heading, panel and embedded fonts all use **Montserrat**. The site says Montserrat.
2. **2.1 Gray, 4th tint:** the swatch fill is `#E7E6E4`, but its label reads `#8BB2CD`, a duplicate of the Blue tint. The site uses the actual fill, `#E7E6E4`.
3. **2.4 "Light Gray + White"** is drawn with Gray `#717171`, not Light Gray `#CFCDC9`. The site keeps the drawn color.
4. **1.1 Logo Variation (White)** carries the description "Full color – preferred version", copied from the Primary Logo. It is kept verbatim and needs a corrected line.
5. **1.2 Minimum size** lists 60 px / 45 px / 45 px for three samples (two wordmark sizes and the mark). They are shown as in the source. Please confirm what each value applies to.
6. **1.4 note** repeats the 1.3 placement note word for word. It is kept verbatim.
7. **Typos corrected:** "formart", "appropiate", "Suporting", "high.visibility".
8. **Gradients (2.1)** are rasters in the source. Their CSS stops were sampled from the render and are close approximations. Supply official stops if they exist.
9. The "Graphic Elements" and "Brand Applications" sections mentioned in the brief **don't exist in this file**. No guidelines were invented for them. The brand wave and dot-grid patterns are used only as the site's background treatment.
