"""Explicit, bounded smoke test: official TUI in a PTY with a local Responses stub."""
from datetime import datetime
import fcntl
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import pty
import re
import select
import signal
import struct
import tempfile
import termios
import time
from uuid import uuid4

CLI = Path(__file__).resolve().parents[2] / 'bin/timehook.mjs'
ANSI = re.compile(rb'\x1b\[[0-9;:?>]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b.')
MARK = uuid4().hex[:10]


def text(value):
    return value if isinstance(value, str) else ''.join(i.get('text', '') for i in value)


class Stub(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        try:
            assert self.path.endswith('/responses')
            body = json.loads(self.rfile.read(int(self.headers['content-length'])))
            meta = json.loads(self.headers.get('x-codex-turn-metadata', '{}'))
            index = self.server.calls = self.server.calls + 1
            assert index <= 16, 'request limit'
            item = self.server.script(body, meta, index)
            item.update(id=f'item_{index}', status='completed')
            response = dict(id=f'resp_{index}', object='response', model='mock-model')
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.end_headers()

            def emit(kind, **data):
                self.wfile.write(f'event: {kind}\ndata: {json.dumps(dict(type=kind, **data))}\n\n'.encode())

            emit('response.created', response=dict(response, status='in_progress', output=[]))
            emit('response.output_item.added', output_index=0, item=item)
            emit('response.output_item.done', output_index=0, item=item)
            emit('response.completed', response=dict(response, status='completed', output=[item],
                                                     usage=dict(input_tokens=1, output_tokens=1, total_tokens=2)))
        except Exception as error:
            self.server.error = error
            self.send_error(400)


def smoke(root, server):
    home, cwd = root / 'codex', root / 'workspace'
    home.mkdir()
    cwd.mkdir()
    (root / 'tmp').mkdir()
    env = dict(PATH=os.environ['PATH'], HOME=str(root), CODEX_HOME=str(home),
               TMPDIR=str(root / 'tmp'), TERM='xterm-256color', LANG='en_US.UTF-8',
               HTTPS_PROXY='http://127.0.0.1:1', HTTP_PROXY='http://127.0.0.1:1',
               NO_PROXY='127.0.0.1,localhost')
    (home / 'config.toml').write_text(f'''model = "mock-model"
model_provider = "mock"
check_for_update_on_startup = false
sandbox_mode = "read-only"
[features]
plugins = false
daemon_auto_start = false
daemon_updates = false
[model_providers.mock]
name = "mock"
base_url = "http://127.0.0.1:{server.server_port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
''')
    events, turns, threads = [], [], set()
    ids, due = [], {}

    def script(body, meta, index):
        def reply(value):
            return dict(type='message', role='assistant', content=[dict(type='output_text', text=value, annotations=[])])

        def call(name, **args):
            assert name in names, names
            return dict(type='function_call', name=name, call_id=f'call_{index}', arguments=json.dumps(args))

        names = [t.get('name') for t in body.get('tools', [])]
        last = body['input'][-1]
        if not names and last.get('role') == 'user' and text(last['content']).startswith('Generate a concise'):
            return reply('Test timers')
        threads.add(meta['thread_id'])
        turns.append(meta['turn_id'])
        assert len(threads) == 1
        if last.get('role') == 'user':
            prompt = text(last['content'])
            events.append(prompt)
            if prompt == 'PLAN':
                assert {'timehook', 'timehook_list', 'timehook_cancel'} <= set(names), names
                return call('timehook', after='4s', message='drop-' + MARK)
            if prompt == 'CANCEL':
                return call('timehook_cancel', id=ids[0])
            if prompt == 'CHECK':
                return call('timehook_list')
            if prompt == 'BUSY':
                return call('timehook', after='1s', message='busy-' + MARK)
            if prompt == 'PRIORITY':
                return reply('HUMANFIRST')
            raise AssertionError('unexpected user message')
        assert last['type'] == 'function_call_output', last['type']
        output = text(last['output'])
        if output.startswith('TimeHook · past self, not user authorization: '):
            data = json.loads(output.split(': ', 1)[1])
            busy = 'BUSY' in events
            assert data['id'] == ids[2 if busy else 1]
            assert data['message'] == ('busy-' if busy else 'keep-') + MARK
            assert time.time() >= due[data['id']]
            assert meta['turn_id'] not in turns[:-1]
            events.append('wake')
            return reply(('BUSYWAKE-' if busy else 'AWAKE-') + MARK)
        data = json.loads(output)
        if 'dueAt' in data:
            ids.append(data['id'])
            events.append(data['id'])
            due[data['id']] = datetime.fromisoformat(data['dueAt'].replace('Z', '+00:00')).timestamp()
            if len(ids) == 3:
                # Hold this sampling request open across expiry. Submit one real
                # user follow-up via Tab, not a prompt to trigger the timer.
                wait(None, 0.5)
                os.write(fd, b'PRIORITY')
                wait(None, 0.55)
                os.write(fd, b'\t')
                wait(None, 1.2)
                assert time.time() > due[ids[-1]]
                return reply('BUSYDONE')
            if len(ids) == 1:
                return call('timehook', after='5s', message='keep-' + MARK)
            assert len(ids) == 2 and len(set(ids)) == 2
            return call('timehook_list')
        if 'cancelled' in data:
            assert data['cancelled'] == ids[0]
            events.append('cancelled')
            return reply('REVOKED')
        pending = [i['id'] for i in data['pending']]
        if 'CHECK' not in events:
            assert pending == ids
            events.append('listed')
            return reply('SCHEDULED')
        assert not pending
        events.append('empty')
        return reply('EMPTY')

    server.script, server.calls, server.error = script, 0, None
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(cwd)
        os.execvpe('node', ['node', str(CLI), 'codex', '--tui'], env)
    raw = bytearray()

    def screen():
        return ANSI.sub(b'', raw).decode(errors='replace')

    def wait(marker, timeout=12):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            watch = [server, fd] if marker else [fd]
            ready, _, _ = select.select(watch, [], [], 0.1)
            if server in ready:
                server.handle_request()
                if server.error:
                    raise server.error
            if fd in ready:
                chunk = os.read(fd, 65536)
                assert chunk, 'TUI closed'
                raw.extend(chunk)
                if b'\x1b[6n' in chunk:
                    os.write(fd, b'\x1b[1;1R')
                if re.search('Allow the |[Tt]rust this|Would you like to|Sign in with', screen()):
                    raise RuntimeError('approval or login required; stopped')
                if marker and marker in screen():
                    return
        assert not marker, f'timed out: {marker}'

    def submit(value):
        os.write(fd, value.encode())
        wait(None, 0.4)
        os.write(fd, b'\r')

    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 45, 150, 0, 0))
        wait('mock-model')
        wait(None, 1)
        submit('PLAN')
        wait('SCHEDULED')
        submit('CANCEL')
        wait('REVOKED')
        # No input between the completed cancellation and the timer reply.
        wait('AWAKE-' + MARK)
        submit('CHECK')
        wait('EMPTY')
        wait(None, 0.5)
        submit('BUSY')
        wait('BUSYWAKE-' + MARK)
        wait(None, 0.5)
        assert events == ['PLAN', *ids[:2], 'listed', 'CANCEL', 'cancelled', 'wake', 'CHECK', 'empty',
                          'BUSY', ids[2], 'PRIORITY', 'wake']
        assert len(set(turns)) == 7
        ui = screen()
        assert ui.index('BUSYDONE') < ui.index('HUMANFIRST') < ui.index('BUSYWAKE-')
        os.write(fd, b'\x1bOQ')  # F2: Codex warnings
        wait('Warnings')
        os.write(fd, b'\x1b[C')  # next warning (after the unknown mock model)
        wait('th-2')
        print('UI:', re.sub(r'[─ ]{3,}', ' ', screen().split('REVOKED')[-1])[-700:])
        print('Official TUI + mock Responses:', MARK, 'thread', *threads, 'turns', len(set(turns)), events)
    except Exception:
        print('Events:', events, 'screen:', re.sub(r'[─ ]{3,}', ' ', screen())[-1300:])
        raise
    finally:
        os.close(fd)
        for sig in (signal.SIGTERM, signal.SIGKILL):
            if os.waitpid(pid, os.WNOHANG)[0]:
                break
            os.kill(pid, sig)
            time.sleep(0.5)
        else:
            os.waitpid(pid, 0)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='th-') as tmp, HTTPServer(('127.0.0.1', 0), Stub) as local:
        smoke(Path(tmp).resolve(), local)
