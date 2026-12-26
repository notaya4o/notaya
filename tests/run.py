#!/usr/bin/env python3
"""Runs the tests in headless Chrome or Chromium. Usage: python3 tests/run.py"""
import http.server, os, queue, shutil, subprocess, sys, tempfile, threading

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
results = queue.Queue()

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args): super().__init__(*args, directory=root)
    def log_message(self, *args): pass
    def do_POST(self):
        results.put(self.rfile.read(int(self.headers["Content-Length"])).decode())
        self.send_response(204); self.end_headers()

chrome = os.environ.get("CHROME") or next(filter(None, map(shutil.which, ("google-chrome", "chromium", "chromium-browser", "chrome"))), None)
if not chrome: sys.exit("Chrome or Chromium was not found. Set CHROME to its path, or open tests/ in any browser.")
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
    browser = subprocess.Popen([chrome, "--headless=new", "--disable-gpu", "--no-first-run", f"--user-data-dir={profile}",
        f"http://127.0.0.1:{server.server_port}/tests/?report"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try: text = results.get(timeout=120)
    except queue.Empty: text = "RESULT no answer from the browser"
    browser.terminate(); browser.wait()
print(text)
sys.exit(0 if " 0 failed" in text else 1)
