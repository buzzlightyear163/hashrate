import json, re, pathlib, shutil
root = pathlib.Path(__file__).parent
REPO = "buzzlightyear163/hashrate"
src = (root / "src/index.src.html").read_text()
snap = json.loads((root / "data/snapshot.json").read_text())
out = src.replace("__REPO__", REPO)
out = re.sub(r"/\*SNAP\*/.*?/\*END\*/", "/*SNAP*/" + json.dumps(snap, separators=(",", ":")) + "/*END*/", out, flags=re.S)
site = root / "site"
(site / "index.html").write_text(out)
print("built", len(out))
