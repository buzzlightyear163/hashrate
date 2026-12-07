import json, re, pathlib, shutil
root = pathlib.Path(__file__).parent
REPO = "buzzlightyear163/hashrate"
src = (root / "src/index.src.html").read_text()
snap = json.loads((root / "data/snapshot.json").read_text())
out = src.replace("__REPO__", REPO)
out = re.sub(r"/\*SNAP\*/.*?/\*END\*/", "/*SNAP*/" + json.dumps(snap, separators=(",", ":")) + "/*END*/", out, flags=re.S)
site = root / "site"
(site / "index.html").write_text(out)
(site / "favicon.svg").write_text('''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#131415"/><rect x="4" y="4" width="24" height="24" rx="5" fill="#F7931A"/><g fill="#131415"><rect x="9" y="9" width="3.6" height="14" rx=".8"/><rect x="19.4" y="9" width="3.6" height="14" rx=".8"/><rect x="13.6" y="14.4" width="4.8" height="3.2" rx=".6"/></g></svg>''')
print("built", len(out))
