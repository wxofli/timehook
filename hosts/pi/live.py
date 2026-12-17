"""Explicit live test: authorized temporary model environment, Python 3.11+ Unix PTY + Pi."""
import json
import os
from pathlib import Path
import pty
import select
import subprocess
import tempfile
import termios
import time
import uuid

# Collect only event labels and booleans, never prompts, provider data or terminal logs.
OBSERVER = '''
import { appendFileSync } from 'node:fs';
export default function(pi) {
  let requests = 0, session, receipt;
  const log = label => appendFileSync('events', label + '\\n');
  pi.on('session_start', (_, ctx) => {
    session = ctx.sessionManager.getSessionId();
    const tools = pi.getActiveTools().sort().join(',');
    if (ctx.mode !== 'tui' || tools !== 'timehook,timehook_cancel,timehook_list') process.exit(2);
    log('TUI');
  });
  pi.on('before_agent_start', (e, ctx) => {
    if (session !== ctx.sessionManager.getSessionId()) process.exit(3);
    if (e.messageType === 'user') log('user');
    else if (e.message.customType === 'timehook' && e.message.display && receipt &&
      receipt.id === e.message.details.id && Date.parse(receipt.due) <= Date.now() &&
      e.message.content.includes(process.env.MARKER)) log('custom');
  });
  pi.on('before_provider_request', () => {
    if (++requests > 4) process.exit(4);
    log('request');
  });
  pi.on('tool_execution_end', e => {
    if (e.isError) process.exit(5);
    if (e.toolName === 'timehook') receipt = e.result.details;
    log(e.toolName);
  });
  pi.on('after_provider_response', e => { if (e.status !== 200) log(`HTTP-${e.status}`); });
  pi.on('message_end', ({message}) => {
    if (message.role === 'assistant' && message.stopReason === 'error') {
      const reason = ['Connection', '401', '403', '404', '400', '429', '502', 'fetch', 'unsupported', 'timeout', 'aborted', 'invalid', 'schema'].find(t => message.errorMessage?.includes(t));
      log('error-' + (reason || 'unknown'));
    }
    if (message.role === 'assistant' && message.stopReason === 'stop') {
      const text = message.content.map(c => c.text).join('').trim();
      log(text === 'READY' ? 'ready' : text === 'WOKE-' + process.env.MARKER ? 'woke' : 'unexpected');
    }
  });
  pi.on('agent_settled', () => { log('settled'); });
}
'''


def run(root):
    model = os.environ['TIMEHOOK_TEST_MODEL']
    marker = uuid.uuid4().hex[:12]
    agent = root / 'agent'
    work = root / 'work'
    work.mkdir()
    (agent / 'extensions').mkdir(parents=True)
    (agent / 'extensions/timehook.js').write_bytes(Path(__file__).with_name('timehook.mjs').read_bytes())
    (root / 'observer.js').write_text(OBSERVER)
    (agent / 'settings.json').write_text(json.dumps({
        'retry': {'enabled': False, 'provider': {'maxRetries': 0}}, 'cacheWarming': 'off',
        'quietStartup': True, 'compaction': {'enabled': False},
    }))
    (agent / 'models.json').write_text(json.dumps({'providers': {'probe': {
        'api': 'openai-responses', 'baseUrl': os.environ['TIMEHOOK_TEST_BASE_URL'],
        'apiKey': '$TIMEHOOK_TEST_API_KEY', 'models': [{'id': model, 'reasoning': True}],
        'compat': {'supportsMaxOutputTokens': False, 'supportsStrictMode': False},
    }}}))
    env = dict(PATH=os.environ['PATH'], HOME=str(root), PI_CODING_AGENT_DIR=str(agent),
               TERM='xterm-256color', LANG='C.UTF-8', PI_OFFLINE='1', MARKER=marker,
               TIMEHOOK_TEST_API_KEY=os.environ['TIMEHOOK_TEST_API_KEY'])
    version = subprocess.check_output(['pi', '--version'], cwd=work, env=env).decode().strip()
    print(f'Pi {version} / {model} / marker {marker}', flush=True)
    prompt = (f'Run a two-stage integration test. First call timehook once with after="1s" and '
              f'message="{marker}". After its receipt, call timehook_list once, then reply only READY '
              f'and end this run. Only upon receiving the subsequent TimeHook self-message, reply only '
              f'WOKE-{marker} with no tools. Never schedule a second time.')
    args = ['pi', '--no-approve', '--no-context-files', '--no-skills', '--no-mcp', '--no-session',
            '--tools', 'timehook,timehook_list,timehook_cancel', '-e', str(root / 'observer.js'),
            '--model', 'probe/' + model, '--thinking', 'low', prompt]
    master, slave = pty.openpty()
    termios.tcsetwinsize(slave, (60, 160))
    proc = subprocess.Popen(args, cwd=work, env=env, stdin=slave, stdout=slave, stderr=slave)
    screen = bytearray()
    events = work / 'events'
    try:
        deadline = time.monotonic() + 90
        while proc.poll() is None and time.monotonic() < deadline:
            if select.select([master], [], [], .1)[0]:
                screen.extend(os.read(master, 65536))
            if events.exists() and (events.read_text().count('settled') >= 2 or 'error-' in events.read_text()):
                break
        labels = events.read_text().splitlines() if events.exists() else []
        print(' -> '.join(labels), 'exit:', proc.poll())
        assert labels == ['TUI', 'user', 'request', 'timehook', 'request', 'timehook_list',
                          'request', 'ready', 'settled', 'custom', 'request', 'woke', 'settled']
        assert '给自己的消息（非用户输入或授权）'.encode() in screen, 'No custom message in TUI output'
        print('Verified one initial prompt, receipt, list, two settled runs and visible self-message.')
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
        os.close(slave)
        os.close(master)


if __name__ == '__main__':
    root = Path(tempfile.mkdtemp(prefix='timehook-pi-'))
    try:
        run(root)
    finally:
        for name in ('observer.js', 'work/events', 'agent/extensions/timehook.js',
                     'agent/settings.json', 'agent/auth.json', 'agent/models.json',
                     'agent/models-store.json'):
            (root / name).unlink(missing_ok=True)
        for directory in (root / 'agent/extensions', root / 'agent', root / 'work', root):
            if directory.is_dir():
                directory.rmdir()
