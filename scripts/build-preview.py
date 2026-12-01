"""Rebuild preview/ from the live site's files.

The preview is the same site wired to preview/mock-firebase.js (made-up players, nothing
saved) instead of the real Firebase project. Run from the repository root:

    python3 scripts/build-preview.py
"""
import re
import shutil
from pathlib import Path

root = Path(__file__).resolve().parent.parent
out = root / "preview"

for name in ["styles.css", "favicon.svg", "firebase-config.js"]:
    shutil.copy(root / name, out / name)

# The preview keeps its own fixtures.json (the mock builds its made-up game from it).

app = (root / "app.js").read_text()
for lib in ["firebase-app", "firebase-auth", "firebase-firestore"]:
    url = f'"https://www.gstatic.com/firebasejs/10.12.2/{lib}.js"'
    assert url in app, url
    app = app.replace(url, '"./mock-firebase.js"')
app = app.replace(
    'import { firebaseConfig } from "./firebase-config.js";',
    'import { previewReadPick } from "./mock-firebase.js";\nimport { firebaseConfig } from "./firebase-config.js";', 1)
app, n = re.subn(r"async function readPick\(k\) \{.*?\n\}", "async function readPick(k) { return previewReadPick(k); }", app, count=1, flags=re.S)
assert n == 1, "readPick not found"
app = "// PREVIEW BUILD: uses mock-firebase.js with made-up players; nothing is saved.\n" + app
(out / "app.js").write_text(app)

# index.html: same page plus the yellow preview strip, which lives only in preview/index.html.
live = (root / "index.html").read_text()
prev = (out / "index.html").read_text()
strip = prev[prev.index('<div class="preview-strip">'):prev.index("</script>", prev.index('<div class="preview-strip">')) + len("</script>\n")]
page = live.replace("<title>Last Man Standing</title>", '<title>Last Man Standing (preview)</title>\n<meta name="robots" content="noindex">', 1)
page = page.replace("<body>\n", "<body>\n" + strip, 1)
(out / "index.html").write_text(page)
print("preview rebuilt")
