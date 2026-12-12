"""Snapshot a small piece of an AOS2 world, and the game's own viewer code,
into this site, so the World section runs the real viewer with no server.

Needs an AOS2 server running (tools/drive.py start gives an isolated one on
:5199, which is the default here). Stdlib only.

    python tools/export_world.py                      # defaults below
    python tools/export_world.py --cx 3860 --cy 3830 --step 2 --cells 512

Writes:
    game/world/map.json       palette, biome tables, weather, window meta
    game/world/terrain.bin.gz elevation, biome, region planes (gzip)
    game/static/...           AOS2's viewer/main.js and all it imports, its CSS
                              and font, copied verbatim (game/map.html runs it)

The window is rebased to the origin, so the piece is drawn as a small world
of its own (width * step world units a side), with the map's edge skirts and
the sea past it, exactly as the game draws the edge of any world.
"""

import argparse
import gzip
import json
import os
import re
import shutil
import urllib.parse
import urllib.request

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# The game's own viewer, copied whole: viewer/main.js and every module it
# imports (found by walking the imports, so a module the game adds later
# comes along by itself), plus the stylesheets and font its page uses.
# Paths relative to AOS2's static/. game/map.html runs it, unchanged.
ENTRY = "js/viewer/main.js"
STATIC_EXTRA = ["js/title-ocean.js", "js/title-banner.js",   # the start screen, for the homepage's hero
                "js/chat/names.js",                       # names marked in the homepage's log window
                "css/chat.css", "css/game.css", "css/dungeon.css", "css/fonts.css",
                "font/ShareTechMono-Regular.ttf", "font/ShareTechMono-TallX.ttf"]
IMPORT = re.compile(r"""(?:import|export)[^;]*?from\s*["']([^"']+)["']"""
                    r"""|import\(\s*["']([^"']+)["']|new URL\(\s*["']([^"']+)["']""")


def viewer_files(static):
    seen, todo = set(), [ENTRY]
    while todo:
        rel = todo.pop()
        if rel in seen:
            continue
        seen.add(rel)
        with open(os.path.join(static, rel), encoding="utf-8") as handle:
            source = handle.read()
        for match in IMPORT.finditer(source):
            target = next(g for g in match.groups() if g)
            if target.startswith("."):
                todo.append(os.path.normpath(os.path.join(os.path.dirname(rel), target)).replace(os.sep, "/"))
    return sorted(seen) + STATIC_EXTRA


# What game/shim.js serves as /api/world/map; the rest is game-only.
MAP_KEYS = [
    "palette", "palette_names", "water_names", "sea_level_names", "surfaces",
    "iso_height", "peak_height", "region_names",
]


STAGE_OPEN = "<!-- game:viewer-stage -->"
STAGE_CLOSE = "<!-- /game:viewer-stage -->"


def copy_stage(template, page):
    """The game page's map stage (the canvas and every HUD layer main.js looks
    up by id), copied from templates/game.html into game/map.html between its
    markers: the <div class="viewer-stage"> element, whole."""
    with open(template, encoding="utf-8") as handle:
        source = handle.read()
    start = source.index('<div class="viewer-stage')
    depth, at = 0, start
    tag = re.compile(r"<(/?)div\b")
    for match in tag.finditer(source, start):
        depth += -1 if match.group(1) else 1
        if depth == 0:
            at = source.index(">", match.end()) + 1
            break
    stage = source[start:at]
    with open(page, encoding="utf-8") as handle:
        html = handle.read()
    head, rest = html.split(STAGE_OPEN, 1)
    _, tail = rest.split(STAGE_CLOSE, 1)
    indent = head[head.rindex("\n") + 1:]
    with open(page, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(f"{head}{STAGE_OPEN}\n{indent}{stage}\n{indent}{STAGE_CLOSE}{tail}")


def get(url):
    with urllib.request.urlopen(url, timeout=120) as response:
        return response.read(), response.headers


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--server", default="http://127.0.0.1:5199")
    parser.add_argument("--aos2", default=os.path.join(os.path.dirname(SITE), "AOS2"))
    parser.add_argument("--cx", type=int, default=2632, help="world x at the piece's centre (default: around Hagdaer Hollow)")
    parser.add_argument("--cy", type=int, default=2907, help="world y at the piece's centre")
    parser.add_argument("--step", type=int, default=2, help="world units per cell")
    parser.add_argument("--cells", type=int, default=768, help="cells a side (even)")
    parser.add_argument("--code-only", action="store_true", help="only re-copy the viewer code")
    parser.add_argument("--without", nargs="*", default=[],
                        help="weather kinds to leave out of the snapshot (default: none)")
    parser.add_argument("--fog-scale", type=float, default=0.65,
                        help="multiply each fog row's intensity by this, for a light haze "
                             "(default: 0.65, which takes the game's 0.7 to about 0.45)")
    parser.add_argument("--keep-weather", action="store_true",
                        help="keep the weather already in game/world/map.json instead of the world's current sky")
    args = parser.parse_args()

    out = os.path.join(SITE, "game")
    static = os.path.join(args.aos2, "static")
    code = os.path.join(out, "static")
    shutil.rmtree(code, ignore_errors=True)
    files = viewer_files(static)
    for rel in files:
        dest = os.path.join(code, rel)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        shutil.copyfile(os.path.join(static, rel), dest)
    print(f"copied {len(files)} files from {static}")
    copy_stage(os.path.join(args.aos2, "templates", "game.html"), os.path.join(out, "map.html"))
    if args.code_only:
        return

    body, _ = get(f"{args.server}/api/world/map")
    world = json.loads(body)
    planes, headers = get(f"{args.server}/api/world/window?cx={args.cx}&cy={args.cy}"
                          f"&step={args.step}&cells={args.cells}")
    meta = json.loads(headers["X-Window"])
    count = meta["width"] * meta["height"]
    if len(planes) < count * 3:
        raise SystemExit(f"window body too short: {len(planes)} < {count * 3}")
    body, _ = get(f"{args.server}/api/state")
    weather = json.loads(body).get("weather") or {}

    data = os.path.join(out, "world")
    os.makedirs(data, exist_ok=True)
    with gzip.open(os.path.join(data, "terrain.bin.gz"), "wb", compresslevel=9) as handle:
        handle.write(planes[:count * 3])

    snapshot = {key: world[key] for key in MAP_KEYS if key in world}
    snapshot["window"] = {
        "width": meta["width"], "height": meta["height"], "step": meta["step"],
        # Where the piece sat in the full world, for the record; drawn at 0,0.
        "source_origin": [meta["origin_x"], meta["origin_y"]],
    }
    old_weather = None
    if args.keep_weather:
        try:
            with open(os.path.join(data, "map.json"), encoding="utf-8") as handle:
                old_weather = json.load(handle).get("weather")
        except (OSError, ValueError):
            pass
    def lighten(row):
        if row and row.get("kind") == "fog":
            return {**row, "intensity": round((row.get("intensity") or 0.5) * args.fog_scale, 3)}
        return row
    snapshot["weather"] = old_weather or {"regions": [
        None if (r and r.get("kind") in args.without) else lighten(r) for r in weather.get("regions") or []]}
    with open(os.path.join(data, "map.json"), "w", encoding="utf-8") as handle:
        json.dump(snapshot, handle, separators=(",", ":"))

    # The places on the piece and their models, moved to the piece's origin.
    # A model keeps only what the map draws from: a large place's column grid
    # (markers.js buildHeightfieldGeometry) or a small one's voxels.
    body, _ = get(f"{args.server}/api/pois")
    ox, oy = meta["origin_x"], meta["origin_y"]
    span_x, span_y = meta["width"] * meta["step"], meta["height"] * meta["step"]
    poi_dir = os.path.join(data, "poi")
    shutil.rmtree(poi_dir, ignore_errors=True)
    os.makedirs(poi_dir)
    pois = []
    for poi in json.loads(body).get("pois") or []:
        x, y = poi["world_x"] - ox, poi["world_y"] - oy
        # Only places the player has found: the game draws the rest as a bare
        # "?" pillar, and only with its labels switched on.
        if not (0 <= x < span_x and 0 <= y < span_y) or poi.get("seen") is False or not poi.get("has_model"):
            continue
        poi = {**poi, "world_x": x, "world_y": y}
        poi.pop("shape", None)  # gates in world coordinates; only the player's entry uses them
        if poi.get("has_model"):
            model, _ = get(f"{args.server}/api/poi/{urllib.parse.quote(poi['uid'])}/model")
            model = json.loads(model)
            keep = ("kind", "columns", "palette") if model.get("kind") == "heightfield" else ("voxels",)
            with open(os.path.join(poi_dir, f"{poi['uid']}.json"), "w", encoding="utf-8") as handle:
                json.dump({k: model[k] for k in keep if k in model}, handle, separators=(",", ":"))
        pois.append(poi)
    # Where the view opens and C returns to: the middle of the largest place's
    # columns (a city), standing in for the player the site has none of.
    snapshot["focus"] = [span_x // 2, span_y // 2]
    best = 0
    for poi in pois:
        path = os.path.join(poi_dir, f"{poi['uid']}.json")
        if not poi.get("large") or not os.path.exists(path):
            continue
        with open(path, encoding="utf-8") as handle:
            columns = json.load(handle).get("columns") or []
        if len(columns) > best:
            best = len(columns)
            snapshot["focus"] = [round(poi["world_x"] + sum(c[0] for c in columns) / len(columns)),
                                 round(poi["world_y"] + sum(c[1] for c in columns) / len(columns))]
    with open(os.path.join(data, "map.json"), "w", encoding="utf-8") as handle:
        json.dump(snapshot, handle, separators=(",", ":"))
    with open(os.path.join(data, "pois.json"), "w", encoding="utf-8") as handle:
        json.dump({"pois": pois}, handle, separators=(",", ":"))
    print(f"{len(pois)} places on the piece, {sum(1 for p in pois if p.get('has_model'))} with models:",
          ", ".join(p["name"] or "?" for p in pois if p.get("has_model")))

    size = os.path.getsize(os.path.join(data, "terrain.bin.gz"))
    print(f"wrote {meta['width']}x{meta['height']} cells at step {meta['step']} "
          f"({meta['width'] * meta['step']} world units a side), terrain {size // 1024} KB gz")
    falls = [(world.get("region_names") or [])[i] if i < len(world.get("region_names") or []) else i
             for i, r in enumerate(snapshot["weather"]["regions"]) if r]
    print("weather in:", ", ".join(map(str, falls)) or "none")


if __name__ == "__main__":
    main()
