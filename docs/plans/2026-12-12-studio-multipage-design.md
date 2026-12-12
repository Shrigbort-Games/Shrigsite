# Studio multi-page site — design

## Goal
Turn the single Age of Shrigbort 2 page into a small studio site: a studio home
at `/` with a blog-style feed of cards, and the current game page at `/shrigbort-2`.

## Pages
- `/` (new `index.html`) — Shrigbort Studios home.
  - Black-and-white, understated corporate studio look (nod to the studio in
    Stephenson's *Reamde*, nothing copied). Share Tech Mono, thin rules, no color.
  - Header: wordmark + one line about the studio.
  - Feed: vertical stack of cards; each card is one `<a>` block (image, title,
    two-line pitch, "Read more →"). First card: Age of Shrigbort 2 → `/shrigbort-2`.
  - Footer: contact email (shrigbortstudios@proton.me), copyright.
- `/shrigbort-2` (`shrigbort-2/index.html`) — the current page moved unchanged
  except: nav studio link → `/`, `og:url` → `/shrigbort-2`.

## Link previews
- `/`: studio title/description, new B&W `assets/og-studio.png` (1200×630).
- `/shrigbort-2`: existing AOS2 preview.

## Infra
No build step. `vercel.json` unchanged (`cleanUrls` serves the folder index).
All asset paths are already absolute.

## Testing
Serve locally; check both pages load, card links through, the game's map and
log iframes run at the new path, meta tags correct.
