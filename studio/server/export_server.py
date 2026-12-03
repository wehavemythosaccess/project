"""kicad-cli as a service: POST a .kicad_pcb (or a .zip of the project) and get a GLB back.

  GET  /health                     -> 200 ok
  POST /export?copper=pads|tracks|full|none[&slim=1]
       slim=1: board body and parts only (no copper, mask or silkscreen), node "Board" for the
               body, quantized and meshopt-compressed. About 1 MB instead of 14 MB, for the web.
       body: raw .kicad_pcb, or a zip whose first .kicad_pcb is the board
             (its folder is ${KIPRJMOD}, so project-local 3D models resolve)
       -> model/gltf-binary

Stdlib only; runs inside the kicad/kicad image.
"""
import hashlib, io, json, os, re, shutil, subprocess, tempfile, zipfile
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

PORT = int(os.environ.get("PORT", "8000"))
MODELS = os.environ.get("KICAD_3DMODELS", "/usr/share/kicad/3dmodels")
CACHE = os.environ.get("CACHE_DIR", "/data/glb-cache")
MAX_BODY = int(os.environ.get("MAX_BODY_MB", "100")) << 20
MAX_UNZIPPED = 600 << 20
TIMEOUT = int(os.environ.get("EXPORT_TIMEOUT", "170"))
SLIM = os.path.join(os.path.dirname(os.path.abspath(__file__)), "slim_glb.mjs")
COPPER = {
    "pads": ["--include-pads"],
    "tracks": ["--include-pads", "--include-tracks"],
    "full": ["--include-pads", "--include-tracks", "--include-zones"],
    "none": [],
}


def rewrite_models(pcb: str, prjmod: str) -> str:
    # KiCad 10 libraries ship .step only, while older boards point at .wrl via KICADn_3DMODEL_DIR.
    pcb = re.sub(r"\$\{KICAD\d+_3DMODEL_DIR\}", MODELS.replace("\\", "/"), pcb)
    pcb = pcb.replace("${KIPRJMOD}", prjmod)
    return re.sub(r'(\(model\s+"[^"]*)\.wrl"', r'\1.step"', pcb)


def export(body: bytes, copper: str, slim: bool) -> bytes:
    with tempfile.TemporaryDirectory() as tmp:
        if body[:2] == b"PK":
            with zipfile.ZipFile(io.BytesIO(body)) as z:
                if sum(i.file_size for i in z.infolist()) > MAX_UNZIPPED:
                    raise ValueError("zip too large when extracted")
                z.extractall(tmp)  # extractall drops absolute and ".." path parts
            boards = sorted((p for p in _walk(tmp) if p.endswith(".kicad_pcb")), key=len)
            if not boards:
                raise ValueError("no .kicad_pcb in zip")
            src = boards[0]
        else:
            if b"(kicad_pcb" not in body[:200]:
                raise ValueError("body is neither a .kicad_pcb nor a zip")
            src = os.path.join(tmp, "upload.kicad_pcb")
            open(src, "wb").write(body)
        prjmod = os.path.dirname(src)
        text = open(src, encoding="utf-8", errors="replace").read()
        board = os.path.join(prjmod, "_export.kicad_pcb")
        open(board, "w", encoding="utf-8").write(rewrite_models(text, prjmod))
        out = os.path.join(tmp, "board.glb")
        layers = [] if slim else [*COPPER[copper], "--include-silkscreen", "--include-soldermask"]
        cmd = ["kicad-cli", "pcb", "export", "glb", "-f", *layers, "-o", out, board]
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=TIMEOUT)
        if r.returncode or not os.path.exists(out):
            raise RuntimeError((r.stderr or r.stdout)[-2000:])
        if slim:
            small = os.path.join(tmp, "board.slim.glb")
            r = subprocess.run(["node", SLIM, out, small], capture_output=True, text=True, timeout=TIMEOUT)
            if r.returncode:
                raise RuntimeError("slim: " + (r.stderr or r.stdout)[-2000:])
            out = small
        return open(out, "rb").read()


def _walk(root):
    for d, _, files in os.walk(root):
        for f in files:
            yield os.path.join(d, f)


def cached(key: str, make):
    path = os.path.join(CACHE, key + ".glb")
    if os.path.exists(path):
        return open(path, "rb").read(), True
    data = make()
    try:
        os.makedirs(CACHE, exist_ok=True)
        tmp = path + f".{os.getpid()}.tmp"
        open(tmp, "wb").write(data)
        os.replace(tmp, path)
    except OSError:
        pass  # no writable /data: run without a cache
    return data, False


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _send(self, code, body: bytes, ctype="application/json", extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, code, obj):
        self._send(code, json.dumps(obj).encode())

    def do_OPTIONS(self):
        self._send(204, b"")

    def do_GET(self):
        path = urlparse(self.path).path
        if path in ("/health", "/"):
            return self._json(200, {"ok": True, "kicad": KICAD_VERSION})
        self._json(404, {"error": "not found"})

    def do_POST(self):
        url = urlparse(self.path)
        if url.path != "/export":
            return self._json(404, {"error": "not found"})
        query = parse_qs(url.query)
        copper = query.get("copper", ["pads"])[0]
        slim = query.get("slim", ["0"])[0] in ("1", "true")
        if copper not in COPPER:
            return self._json(400, {"error": f"copper must be one of {sorted(COPPER)}"})
        n = int(self.headers.get("Content-Length") or 0)
        if not 0 < n <= MAX_BODY:
            return self._json(413 if n else 400, {"error": f"send 1 byte to {MAX_BODY >> 20} MB"})
        body = self.rfile.read(n)
        key = hashlib.sha256(body + copper.encode() + (b"slim" if slim else b"") + KICAD_VERSION.encode()).hexdigest()
        try:
            glb, hit = cached(key, lambda: export(body, copper, slim))
        except (ValueError, zipfile.BadZipFile) as e:
            return self._json(400, {"error": str(e)})
        except subprocess.TimeoutExpired:
            return self._json(504, {"error": f"export took longer than {TIMEOUT}s"})
        except Exception as e:
            return self._json(500, {"error": "kicad-cli failed", "detail": str(e)})
        self._send(200, glb, "model/gltf-binary", {"X-Cache": "hit" if hit else "miss"})


KICAD_VERSION = subprocess.run(["kicad-cli", "version"], capture_output=True, text=True).stdout.strip()

if __name__ == "__main__":
    print(f"kicad-cli {KICAD_VERSION} export server on :{PORT}, models {MODELS}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
