"""Optional local adapter for Jaaiva Studio. Run the guide locally with an optional Jaaiva Studio connection."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from urllib.request import Request, urlopen
import re

STUDIO = "http://127.0.0.1:8766"
PORT = 8790
ROOT = Path(__file__).resolve().parent
GUIDE = json.loads((ROOT / "guide.json").read_text())
SCENARIOS = {"visit":"a first visit", "follow":"a follow-up visit", "test":"a conversation about an upcoming lab test"}
BLOCK = re.compile(r'\b\d+\s*(?:mg|mcg|ml)\b|\b(?:take|stop|double|start|increase|reduce)\s+(?:the\s+)?(?:dose|dosage|medicine|medication)\b',re.I)

def studio_ready():
    try:
        with urlopen(STUDIO+"/api/status",timeout=2) as res:
            return json.load(res).get("state")=="ready"
    except (OSError,ValueError,AttributeError):
        return False

class App(SimpleHTTPRequestHandler):
    def __init__(self,*args,**kwargs):
        super().__init__(*args,directory=str(ROOT / "dist"),**kwargs)

    def log_message(self,*args):
        pass

    def trusted(self):
        host=self.headers.get("Host")
        return host in {f"127.0.0.1:{PORT}",f"localhost:{PORT}"} and self.headers.get("Origin") in {None,f"http://{host}"}

    def answer(self,code,data):
        content=json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(content)))
        self.send_header("Cache-Control","no-store")
        self.end_headers()
        self.wfile.write(content)

    def do_GET(self):
        if not self.trusted():
            return self.answer(403,{"error":"local only"})
        if self.path != "/api/status":
            return super().do_GET()
        ready=studio_ready()
        self.answer(200,{"connected":ready,"mode":"model" if ready else "guide"})

    def do_POST(self):
        if not self.trusted():
            return self.answer(403,{"error":"local only"})
        if self.path!="/api/questions":
            return self.answer(404,{"error":"not found"})
        try:
            n=int(self.headers.get("Content-Length","0"))
            if not 0<n<=1024 or self.headers.get_content_type()!="application/json":
                raise ValueError
            data=json.loads(self.rfile.read(n))
            if not isinstance(data, dict) or set(data)!={"scenario"}:
                raise ValueError
            key=data["scenario"]
            scenario=SCENARIOS[key]
        except (ValueError,KeyError,TypeError):
            return self.answer(400,{"error":"unknown scenario"})
        if not studio_ready():
            return self.answer(200,{"mode":"guide","reply":"\n".join("• "+q for q in GUIDE[key])})
        prompt=f"Write three short questions to ask a healthcare professional at {scenario}. Only write questions, not answers. Do not give medical advice."
        request=Request(STUDIO+"/api/chat",json.dumps({"user":prompt,"history":[]}).encode(),{"Content-Type":"application/json"})
        try:
            with urlopen(request,timeout=180) as res:
                raw=json.load(res)["reply"]
            questions=[line.strip() for line in raw.splitlines() if line.strip()]
            if not questions or len(questions)>5 or any(len(q)>210 or not q.endswith('?') or BLOCK.search(q) for q in questions):
                raise ValueError
            return self.answer(200,{"mode":"model","reply":"\n".join(questions)})
        except (OSError,ValueError,KeyError,TypeError):
            return self.answer(503,{"error":"no usable model reply"})

if __name__=="__main__":
    with ThreadingHTTPServer(("127.0.0.1",PORT),App) as server:
        print(f"Visit Notes Lab: http://127.0.0.1:{PORT}",flush=True)
        server.serve_forever()
