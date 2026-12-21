"""All texts that need a translation: from t('...') in the code, from index.html, and names used as keys."""
import html, json, os, re
SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "src")
def read(n): return open(os.path.join(SRC, n), encoding="utf-8").read()

def keys():
    out = []
    def add(k):
        if k not in out: out.append(k)
    page = re.sub(r"<(style|script)[^>]*>.*?</\1>", "", read("index.html"), flags=re.S)
    body = page[page.index("<body>"):]
    for x in re.findall(r">([^<]+)<", body) + re.findall(r'(?:placeholder|aria-label)="([^"]+)"', body):
        x = re.sub(r"\s+", " ", html.unescape(x)).strip()
        if re.search(r"[A-Za-z]{2}", x) and not x.startswith("[") : add(x)
    for name in ("app.js", "coach.js"):
        code = read(name)
        for x in re.findall(r"\bt\('((?:[^'\\]|\\.)*)'", code): add(x.replace("\\'", "'"))
        if name == "app.js":
            eg = code[code.index("const ENDGAMES"):code.index("function startEndgame")]
            for x in re.findall(r"(?:name|tip): '((?:[^'\\]|\\.)*)'", eg): add(x.replace("\\'", "'"))
        else:
            f = code[code.index("function endgameType"):code.index("function isPassed")]
            for x in re.findall(r"return '([^']+)'", f): add(x)
    for r in json.loads(read("rules.json"))["rules"]: add(r["category"])
    for o in json.loads(read("openings.json"))["openings"]: add(o["family"])
    return out

if __name__ == "__main__":
    for i, k in enumerate(keys()): print(i, "|", k)
