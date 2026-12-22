"""
Builds dist/Chess coach.html: one file with everything inside
(chess.js, Stockfish.js, the coach, rules, openings and piece drawings).

Usage: python build.py
"""
import base64
import os
import sys

import make_langs

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "src")
DIST = os.path.join(HERE, "dist")
WEIGHTS = os.path.join(HERE, "weights")


def read(name):
    with open(os.path.join(SRC, name), encoding="utf-8") as f:
        return f.read()


def main():
    # Translations: src/lang -> src/langs.json, stops when a text is missing
    if not make_langs.main():
        sys.exit(1)
    with open(os.path.join(HERE, "android", "AndroidManifest.xml"), encoding="utf-8") as f:
        version = f.read().split('versionName="')[1].split('"')[0]
    if "const VERSION = '%s';" % version not in read("app.js"):
        sys.exit("The version in src/app.js is not the same as in android/AndroidManifest.xml (%s)" % version)
    html = read("index.html")

    data = "".join(
        '<script type="application/json" id="%s">%s</script>\n' % (tag_id, read(name).strip())
        for tag_id, name in [("rules-data", "rules.json"), ("openings-data", "openings.json"),
                             ("pieces-data", "pieces.json"), ("maia-policy-data", "maia_policy.json"),
                             ("maia-convmap-data", "maia_convmap.json"),
                             ("langs-data", "langs.json")])
    # Maia networks (human-like opponent), gzip as base64
    for name in sorted(os.listdir(WEIGHTS)):
        rating = name.split("-")[1].split(".")[0]
        with open(os.path.join(WEIGHTS, name), "rb") as f:
            data += '<script type="text/plain" id="maia-%s">%s</script>\n' % (rating, base64.b64encode(f.read()).decode())
    # The engine is kept as plain text and started as a Web Worker from a blob
    engine = '<script type="text/plain" id="sf-src">%s</script>\n' % read("stockfish.js")

    for name in ("chess.js", "i18n.js", "coach.js", "detectors.js", "maia.js", "app.js"):
        code = read(name)
        assert "</script" not in code.lower(), name
        html = html.replace('<script src="%s"></script>' % name, "<script>\n%s\n</script>" % code)
    html = html.replace("<script>\n" + read("chess.js"), data + engine + "<script>\n" + read("chess.js"), 1)

    os.makedirs(DIST, exist_ok=True)
    out = os.path.join(DIST, "Chess coach.html")
    with open(out, "w", encoding="utf-8") as f:
        f.write(html)
    print("%s  (%.0f KB)" % (out, os.path.getsize(out) / 1024))
    build_hosted()


# Hosted version: own files only, chess.js and the engine come from the CDN
CHESS_URL = "https://cdn.jsdelivr.net/npm/chess.js@0.10.3/chess.js"
SF_URL = "https://cdn.jsdelivr.net/npm/stockfish@10.0.2/src/stockfish.asm.js"
SF_URL2 = "https://unpkg.com/stockfish@10.0.2/src/stockfish.asm.js"


def build_hosted(chess_url=CHESS_URL, sf_url=SF_URL, folder="page", sf_url2=SF_URL2):
    out_dir = os.path.join(DIST, folder)
    os.makedirs(out_dir, exist_ok=True)
    html = read("index.html").replace(
        '<script src="chess.js"></script>',
        '<script>window.SF_URL = "%s"; window.SF_URL2 = "%s";</script>\n<script src="%s"></script>' % (sf_url, sf_url2, chess_url))
    files = {"index.html": html}
    for name in ("i18n.js", "coach.js", "detectors.js", "maia.js", "app.js", "langs.json", "rules.json", "openings.json", "pieces.json", "maia_policy.json", "maia_convmap.json"):
        files[name] = read(name)
    for name, text in files.items():
        with open(os.path.join(out_dir, name), "w", encoding="utf-8") as f:
            f.write(text)
    print("%s/  (%d files)" % (out_dir, len(files)))


if __name__ == "__main__":
    main()
