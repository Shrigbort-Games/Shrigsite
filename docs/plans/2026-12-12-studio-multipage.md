# Studio Multi-page Site Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Studio home at `/` with a feed of cards; the current game page moves to `/shrigbort-2`.

**Architecture:** Static files on Vercel, no build. `cleanUrls` serves `shrigbort-2/index.html` at `/shrigbort-2`. All asset paths in the game page are already absolute, so it moves untouched apart from the nav link and `og:url`.

**Tech Stack:** Plain HTML/CSS, Vercel static hosting, headless Chrome for checks and the og image.

Design: `docs/plans/2026-12-12-studio-multipage-design.md`.

---

### Task 1: Move the game page
- `git mv index.html shrigbort-2/index.html`
- Nav: `<a class="studio" href="#top">` → `href="/"`
- `og:url` → `https://shrigsite.vercel.app/shrigbort-2`
- Verify: `python3 -m http.server` serves `/shrigbort-2/` with 200; `/game/log.html` and `/game/map.html` still load from it (absolute paths).
- Commit.

### Task 2: Studio home `index.html`
- B&W page (`#000` / `#fff`, grey `#888`, 1px rules), Share Tech Mono via `/game/static/css/fonts.css`.
- Header: wordmark "SHRIGBORT STUDIOS", one line on what the studio makes.
- `<main class="feed">`: `<article class="card"><a href="/shrigbort-2">` with `/assets/title.png` (grayscale until hover), date, title, two-line pitch, "Read more →".
- Footer: contact email, © year.
- Meta: studio title/description, `og:url` = root, `og:image` = `/assets/og-studio.png`.
- B&W favicon (SVG data URI).
- Commit.

### Task 3: Studio link-preview image
- `tools/og-studio.html` (1200×630 B&W card) → render with headless Chrome to `assets/og-studio.png`.
- Verify `file assets/og-studio.png` → 1200 x 630.
- Commit.

### Task 4: Verify
- Serve locally; screenshot `/` and `/shrigbort-2/` with headless Chrome at 1280 and 390 widths; check the card links through and the game page's iframes run.
- Grep both pages' meta tags.
