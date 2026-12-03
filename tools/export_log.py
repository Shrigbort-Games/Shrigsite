"""Copy one fight out of an AOS2 save's log into this site, for the log
window on the homepage (game/log.html draws it as the game's story pane does).

    python tools/export_log.py                     # the defaults below

Reads the save's game.db read-only and writes game/log/fight.json: the log
lines as the game stores them ({text, type, tone, kind, turn}), plus the
people in the scene, whose full names the game marks in the log.

The player's typed lines are kept as written except for the fixes in TYPED
(capitals and a misspelt name). Stdlib only.
"""

import argparse
import json
import os
import sqlite3

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# The fight in the Clockwork Chamber, Penddu Keep: from walking in to the
# XP for the last kill.
SLOT, FIRST, LAST = "autosave 3", 751, 798
PEOPLE = ["Liesl Pike", "Varek the Unseen", "Fenn Inkwell"]
TYPED = {
    "> I sanguine slash varek": "> I Sanguine Slash Varek",
    "> i life drain liesl": "> I Life Drain Liesl",
    "> i cut lisel down": "> I cut Liesl down",
    "> i slice fenn": "> I slice Fenn",
}
KEYS = ("text", "type", "tone", "kind", "turn")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--aos2", default=os.path.join(os.path.dirname(SITE), "AOS2"))
    parser.add_argument("--slot", default=SLOT)
    parser.add_argument("--first", type=int, default=FIRST)
    parser.add_argument("--last", type=int, default=LAST)
    args = parser.parse_args()

    db = os.path.join(args.aos2, "data", "saves", args.slot, "game.db")
    with sqlite3.connect(f"file:{db}?mode=ro", uri=True) as conn:
        rows = conn.execute("select line_json from log_lines where id between ? and ? order by id",
                            (args.first, args.last)).fetchall()
    lines = []
    for (raw,) in rows:
        line = json.loads(raw)
        line = {k: line[k] for k in KEYS if line.get(k) is not None}
        line["text"] = TYPED.get(line["text"], line["text"])
        lines.append(line)

    out = os.path.join(SITE, "game", "log")
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "fight.json"), "w", encoding="utf-8") as handle:
        json.dump({"people": PEOPLE, "lines": lines}, handle, ensure_ascii=False, indent=0)
    typed = [l["text"] for l in lines if l.get("type") == "muted"]
    print(f"wrote {len(lines)} lines; typed:", " | ".join(typed))


if __name__ == "__main__":
    main()
