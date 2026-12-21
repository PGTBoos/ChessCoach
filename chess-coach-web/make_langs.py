"""
Makes src/langs.json from the files in src/lang and checks them.

  xx.ui.txt        number|text         (numbers: see python3 lang_keys.py)
  xx.ui.json       English text -> translation; written from xx.ui.txt the first time,
                   from then on this is the file to edit
  xx.rules.txt     number|title|advice (in the order of rules.json)
  xx.openings.txt  #number title, then the lines for white, black and traps
                   in the order of openings.json

Moves in the texts are written with English letters; the app shows local ones.
"""
import collections, json, os, re, sys
from lang_keys import SRC, keys, read

LANG_DIR = os.path.join(SRC, "lang")
SAN = re.compile(r"(?<![A-Za-z])(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|O-O-O|O-O|[a-h]x[a-h][1-8]|[a-h][1-8])")
problems = []

def path(name): return os.path.join(LANG_DIR, name)
def moves(s): return collections.Counter(SAN.findall(s))
def fields(s): return collections.Counter(re.findall(r"\{\w+\}", s))
def check(where, en, tr):
    if fields(en) != fields(tr): problems.append("%s: placeholders differ: %s | %s" % (where, en, tr))
    if set(moves(en)) != set(moves(tr)): problems.append("%s: moves differ %s: %s" % (where, set(moves(en)) ^ set(moves(tr)), tr))

def numbered(name):
    out = {}
    for line in open(path(name), encoding="utf-8"):
        if line.strip():
            n, rest = line.rstrip("\n").split("|", 1)
            assert int(n) not in out, (name, n)
            out[int(n)] = rest
    return out

def main():
    all_keys, rules, openings = keys(), json.loads(read("rules.json"))["rules"], json.loads(read("openings.json"))["openings"]
    result = {}
    for lang in sorted({f.split(".")[0] for f in os.listdir(LANG_DIR)}):
        if os.path.exists(path(lang + ".ui.txt")):
            lines = numbered(lang + ".ui.txt")
            ui = {all_keys[i]: t for i, t in lines.items()}
            json.dump(ui, open(path(lang + ".ui.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
            os.remove(path(lang + ".ui.txt"))
        ui = json.load(open(path(lang + ".ui.json"), encoding="utf-8"))
        for k in all_keys:
            if k not in ui: problems.append("%s ui missing: %s" % (lang, k))
            else: check(lang + " ui", k if "Pf3" not in k else "", ui[k] if "Pf3" not in k else "")
        r = {}
        lines = numbered(lang + ".rules.txt")
        for i, rule in enumerate(rules):
            if i not in lines: problems.append("%s rule missing: %d" % (lang, i)); continue
            title, advice = lines[i].split("|")
            check("%s rule %d" % (lang, i), rule["title"] + " " + rule["advice"], title + " " + advice)
            r[rule["id"]] = [title, advice]
        o, blocks = {}, re.split(r"^#", open(path(lang + ".openings.txt"), encoding="utf-8").read(), flags=re.M)[1:]
        for b in blocks:
            head, *texts = b.strip().split("\n")
            n, title = head.split(" ", 1)
            op = openings[int(n)]
            en = op["white"] + op["black"] + op["traps"]
            if len(en) != len(texts): problems.append("%s opening %s: %d lines, expected %d" % (lang, n, len(texts), len(en))); continue
            for a, c in zip(en, texts): check("%s opening %s" % (lang, n), a, c)
            w, k = len(op["white"]), len(op["black"])
            o[op["name"]] = {"title": title, "white": texts[:w], "black": texts[w:w + k], "traps": texts[w + k:]}
        if len(o) != len(openings): problems.append("%s: %d of %d openings" % (lang, len(o), len(openings)))
        result[lang] = {"ui": ui, "rules": r, "openings": o}
    json.dump(result, open(os.path.join(SRC, "langs.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print(", ".join("%s: %d texts" % (l, len(d["ui"]) + len(d["rules"]) + len(d["openings"])) for l, d in result.items()), "| problems:", len(problems))
    for p in problems: print("  " + p)
    return not problems

if __name__ == "__main__": sys.exit(0 if main() else 1)
