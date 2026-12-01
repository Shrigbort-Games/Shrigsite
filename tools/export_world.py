"""Snapshot a small piece of an AOS2 world, and the game's own viewer code,
into this site, so the World section runs the real viewer with no server.

Needs an AOS2 server running (tools/drive.py start gives an isolated one on
:5199, which is the default here). Stdlib only.

    python tools/export_world.py                      # defaults below
    python tools/export_world.py --cx 3860 --cy 3830 --step 2 --cells 512

Writes:
    game/world/map.json       palette, biome tables, weather, window meta
    game/world/terrain.bin.gz elevation, biome, region planes (gzip)
    game/viewer/..., game/vendor/three/...   copied verbatim from AOS2

The window is rebased to the origin, so the piece is drawn as a small world
of its own (width * step world units a side), with the map's edge skirts and
the sea past it, exactly as the game draws the edge of any world.
"""

import argparse
import gzip
import json
import os
import shutil
import urllib.request

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# The viewer modules the site's world.js imports, and everything they import.
# Paths relative to AOS2's static/js/. All of them depend only on three.js
# and on each other: no server, no session, no game UI.
VIEWER_FILES = [
    "vendor/three/three.module.min.js",
    "viewer/core/camera.js",
    "viewer/core/frame.js",
    "viewer/core/gfx.js",
    "viewer/core/vertical-scale.js",
    "viewer/local/daylight.js",
    "viewer/terrain/blocks.js",
    "viewer/terrain/border-lines.js",
    "viewer/terrain/borders.js",
    "viewer/terrain/clouds.js",
    "viewer/terrain/levelize-client.js",
    "viewer/terrain/levelize.js",
    "viewer/terrain/levelize.worker.js",
    "viewer/terrain/lod.js",
    "viewer/terrain/terrain.glsl.js",
    "viewer/terrain/terrain.scene.js",
    "viewer/terrain/textures.js",
    "viewer/weather-layer.js",
    "viewer/weather-mask.js",
]

# What world.js reads from /api/world/map; the rest is game-only.
MAP_KEYS = [
    "palette", "palette_names", "water_names", "sea_level_names", "surfaces",
    "iso_height", "peak_height", "region_names",
]


def get(url):
    with urllib.request.urlopen(url, timeout=120) as response:
        return response.read(), response.headers


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--server", default="http://127.0.0.1:5199")
    parser.add_argument("--aos2", default=os.path.join(os.path.dirname(SITE), "AOS2"))
    parser.add_argument("--cx", type=int, default=3860, help="world x at the piece's centre")
    parser.add_argument("--cy", type=int, default=3830, help="world y at the piece's centre")
    parser.add_argument("--step", type=int, default=2, help="world units per cell")
    parser.add_argument("--cells", type=int, default=768, help="cells a side (even)")
    parser.add_argument("--code-only", action="store_true", help="only re-copy the viewer code")
    parser.add_argument("--without", nargs="*", default=["fog"],
                        help="weather kinds to leave out of the snapshot (default: fog)")
    args = parser.parse_args()

    out = os.path.join(SITE, "game")
    static_js = os.path.join(args.aos2, "static", "js")
    for rel in VIEWER_FILES:
        dest = os.path.join(out, rel)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        shutil.copyfile(os.path.join(static_js, rel), dest)
    print(f"copied {len(VIEWER_FILES)} viewer files from {static_js}")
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
    snapshot["weather"] = {"regions": [
        None if (r and r.get("kind") in args.without) else r for r in weather.get("regions") or []]}
    with open(os.path.join(data, "map.json"), "w", encoding="utf-8") as handle:
        json.dump(snapshot, handle, separators=(",", ":"))

    size = os.path.getsize(os.path.join(data, "terrain.bin.gz"))
    print(f"wrote {meta['width']}x{meta['height']} cells at step {meta['step']} "
          f"({meta['width'] * meta['step']} world units a side), terrain {size // 1024} KB gz")
    falls = [(world.get("region_names") or [])[i] if i < len(world.get("region_names") or []) else i
             for i, r in enumerate(snapshot["weather"]["regions"]) if r]
    print("weather in:", ", ".join(map(str, falls)) or "none")


if __name__ == "__main__":
    main()
