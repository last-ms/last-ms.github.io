"""Rebuild preview/ from the live site's files, and stamp file versions.

The preview is the same site wired to preview/mock-firebase.js (made-up players, nothing
saved) instead of the real Firebase project. Run from the repository root:

    python3 scripts/build-preview.py
"""
import hashlib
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
app, n = re.subn(r'import \{ firebaseConfig \} from "\./firebase-config\.js(\?v=[0-9a-f]+)?";',
                 'import { previewReadPick } from "./mock-firebase.js";\nimport { firebaseConfig } from "./firebase-config.js";', app, count=1)
assert n == 1, "firebase-config import not found"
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


def stamp(folder: Path, imports=()):
    """Add ?v=<content hash> to the page's script and stylesheet links (and the given module
    imports inside app.js), so phones fetch the new file after every change instead of
    reusing a copy GitHub told them to keep for 10 minutes."""
    h = lambda f: hashlib.sha1((folder / f).read_bytes()).hexdigest()[:10]
    app_path = folder / "app.js"
    js = app_path.read_text()
    for mod in imports:
        js = re.sub(rf'"\./{re.escape(mod)}(\?v=[0-9a-f]+)?"', f'"./{mod}?v={h(mod)}"', js)
    app_path.write_text(js)
    html_path = folder / "index.html"
    html = html_path.read_text()
    for f in ["app.js", "styles.css"]:
        html = re.sub(rf'"{re.escape(f)}(\?v=[0-9a-f]+)?"', f'"{f}?v={h(f)}"', html)
    html_path.write_text(html)


stamp(out, imports=["mock-firebase.js", "firebase-config.js"])
stamp(root, imports=["firebase-config.js"])
print("preview rebuilt; versions stamped")
