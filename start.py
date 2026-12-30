"""Run Air on this computer. Phones on the same Wi-Fi can send it video clips."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from secrets import token_urlsafe
from threading import Thread, Lock
import os
import shutil
import socket
import subprocess
import sys

root = Path(__file__).resolve().parent
files = {'/': ('index.html', 'text/html'), '/air.js': ('air.js', 'text/javascript'),
         '/style.css': ('style.css', 'text/css'), '/gpu.js': ('gpu.js', 'text/javascript')}
path = os.environ.get('AIR_UPLOAD_PATH') or '/' + token_urlsafe(18)
address = qr = clip = None
own_hosts = {'127.0.0.1:8731', 'localhost:8731'}
lock = Lock()
revision = 0

def local_ip():
    """The address other devices on this network can reach, or None when offline."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(('192.0.2.1', 9))  # Picks a route. Sends nothing.
            return probe.getsockname()[0]
        except OSError:
            return None

class Page(BaseHTTPRequestHandler):
    def send(self, data, mime='text/plain; charset=utf-8', status=200):
        self.send_response(status)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.server.server_port == 8732:
            if self.path == path:
                return self.send((root / 'phone.html').read_bytes(), 'text/html; charset=utf-8')
        elif self.headers.get('Host') not in own_hosts:
            pass  # Another website is posing as this address to read clips.
        elif self.path in files:
            name, mime = files[self.path]
            return self.send((root / name).read_bytes(), mime + '; charset=utf-8')
        elif self.path == '/ready':
            return self.send(str(revision).encode())
        elif self.path == '/phone' and address:
            return self.send(address.encode())
        elif self.path == '/qr' and qr:
            return self.send(qr, 'image/png')
        elif self.path == '/clip':
            with lock:
                data = clip
            if data:
                return self.send(*data)
        self.send(b'Not found', status=404)

    def do_POST(self):
        global clip, revision
        if self.server.server_port != 8732 or self.path != path:
            return self.send(b'Not found', status=404)
        size = self.headers.get('Content-Length', '')
        if not size.isdecimal() or not 0 < int(size) <= 120_000_000:
            return self.send(b'Choose a clip under 120 MB.', status=413)
        mime = self.headers.get_content_type()
        if not mime.startswith('video/') and mime != 'application/octet-stream':
            return self.send(b'Choose a video.', status=415)
        self.connection.settimeout(45)
        data = self.rfile.read(int(size))
        if len(data) != int(size):
            return self.send(b'Incomplete upload. Try again.', status=400)
        with lock:
            clip = (data, mime)
            revision += 1
        self.send(b'Sent. It opens by itself in Air on your computer.')

    def log_message(self, *args):
        pass

if __name__ == '__main__':
    ip = sys.argv[1] if len(sys.argv) > 1 else local_ip()
    with ThreadingHTTPServer(('127.0.0.1', 8731), Page) as laptop:
        if ip:
            phone = ThreadingHTTPServer((ip, 8732), Page)
            address = f'http://{ip}:8732{path}'
            if shutil.which('qrencode'):
                qr = subprocess.check_output(['qrencode', '-t', 'PNG', '-s', '6', '-o', '-', address])
            Thread(target=phone.serve_forever, daemon=True).start()
        print('Open http://127.0.0.1:8731' + ('' if ip else ' (offline, so phone uploads are off)'), flush=True)
        try:
            laptop.serve_forever()
        except KeyboardInterrupt:
            pass
