"""One-off Tk and filesystem smoke against the accepted Grind Lab SHA."""
import hashlib
import os
from pathlib import Path
import platform
import shutil
import sys
import tempfile
import tkinter as tk
from tkinter import filedialog, messagebox, ttk
from unittest.mock import patch

from PIL import __version__ as pillow
from src import manual_label as ml
from test_j224_r5 import EarlyGeometryTests

def require(test, label):
    if not test:
        raise AssertionError(label)

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

require(sys.platform == "win32", "this smoke must run on Windows")
require(pillow == "12.3.0", "pinned Pillow required")
print(f"Windows {platform.version()}; Python {platform.python_version()}; Pillow {pillow}", flush=True)

EarlyGeometryTests.setUpClass()
fx = EarlyGeometryTests
with tempfile.TemporaryDirectory() as d:
    p = Path(d)
    source, link, copy = (p / n for n in ("source.bin", "link.bin", "copy.bin"))
    source.write_bytes(b"synthetic-grind-lab")
    os.link(source, link)
    shutil.copyfile(source, copy)
    require(source.samefile(link), "not a hard link")
    require(not source.samefile(copy) and sha(source) == sha(copy), "copied bytes mismatch")
    print("PASS hard link and separate-file SHA-256 transfer", flush=True)

    manifest = fx.maps["a"]["manifest_sha256"]
    package = p / "public"
    ml.write_public_package(package, fx.exchange["readers"]["a"], manifest)
    public = ml.load_package(package, manifest)
    editor = ml.Editor(public, manifest)
    root = ml.build_window(editor)
    try:
        root.update_idletasks()
        root.update()
        require(bool(root.winfo_ismapped()), "Tk editor window not mapped")
        def descend(widget):
            yield widget
            for child in widget.winfo_children():
                yield from descend(child)
        widgets = list(descend(root))
        btn = {w.cget("text"): w for w in widgets if isinstance(w, ttk.Button)}
        canvas = next(w for w in widgets if isinstance(w, tk.Canvas))
        require("image" in [canvas.type(i) for i in canvas.find_all()], "editor did not render the crop")
        print(f"PASS real Tk {root.tk.call('info','patchlevel')} window and crop render", flush=True)
        for x, y in ((60,70),(70,70),(70,80),(60,80)):
            canvas.event_generate("<Button-1>", x=x, y=y)
            root.update()
        btn["Finish polygon"].invoke()
        root.update()
        alias = next(iter(editor.items))
        require(len(editor.annotation(alias)["objects"]) == 1, "Tk polygon was not added")
        draft_path = p / "draft.json"
        with patch.object(filedialog, "asksaveasfilename", return_value=str(draft_path)), patch.object(messagebox, "showinfo"), patch.object(messagebox, "showerror") as err:
            btn["Save new draft"].invoke()
            require(draft_path.is_file() and not err.called, "initial Tk draft save failed")
            before = sha(draft_path)
            btn["Save new draft"].invoke()
            require(err.call_count == 1 and sha(draft_path) == before, "Tk overwrite was not refused")
        draft = ml.read_json(draft_path)
        restored = ml.Editor(ml.load_package(package, manifest), manifest, draft=draft)
        require(restored.draft() == editor.draft(), "draft did not reopen unchanged")
        print("PASS Tk draw, draft save, refusal to overwrite and verified reopening", flush=True)
    finally:
        root.destroy()
