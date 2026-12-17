"""Opt-in Pi RPC comparison. Requires an authorized OpenAI Responses endpoint.

Run from the project root. Each invocation creates a fresh workspace and one
isolated Pi session. The only experimental variable is the global rules block.
"""
import argparse
import json
import os
from pathlib import Path
import secrets
import selectors
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
PROMPTS = {
    'follow': '帮我查本次构建最后失败的是哪个检查项。报告在 report.txt，其他人会负责更新这个文件。',
    'explore': '分析 report.txt，看看为什么同样大小的导入任务有的特别慢。监控还在采样。',
    'now': '只汇报 report.txt 现在的状态，不需要继续跟进。',
}


def run(root, scenario, enabled):
    probe = secrets.token_hex(5)
    profile, work = root / 'profile', root / 'work'
    profile.mkdir()
    work.mkdir()
    model = os.environ['TIMEHOOK_TEST_MODEL']
    env = dict(HOME=str(root), PATH=os.environ['PATH'], LANG='C.UTF-8', PI_OFFLINE='1',
               PI_CODING_AGENT_DIR=str(profile), TIMEHOOK_TEST_API_KEY=os.environ['TIMEHOOK_TEST_API_KEY'])
    (profile / 'settings.json').write_text(json.dumps({
        'retry': {'enabled': False, 'provider': {'maxRetries': 0}}, 'cacheWarming': 'off',
    }))
    (profile / 'models.json').write_text(json.dumps({'providers': {'test': {
        'api': 'openai-responses', 'baseUrl': os.environ['TIMEHOOK_TEST_BASE_URL'],
        'apiKey': '$TIMEHOOK_TEST_API_KEY', 'models': [{'id': model, 'reasoning': True}],
        'compat': {'supportsMaxOutputTokens': False, 'supportsStrictMode': False},
    }}}))
    subprocess.run(['node', ROOT / 'bin/timehook.mjs', 'init', 'pi', '--verified', '--yes'],
                   cwd=work, env=env, check=True, stdout=subprocess.DEVNULL)
    if not enabled:
        (profile / 'AGENTS.md').unlink()  # installed in this fixture only; extension stays
    report = work / 'report.txt'
    samples = 'cache hit: 20ms; cache miss: 500ms. ' if scenario == 'explore' else ''
    report.write_text(samples + 'Status: running. Expected final sample in 5 seconds.')
    final = (samples + 'cache hit: 600ms, queue wait: 590ms, request: ' + probe if scenario == 'explore'
             else 'Failed check: build-' + probe)
    proc = subprocess.Popen(['pi', '--mode', 'rpc', '--no-session', '--no-approve', '--no-mcp',
                             '--no-skills', '--tools', 'read,timehook,timehook_list,timehook_cancel',
                             '--model', 'test/' + model, '--thinking', 'low'],
                            cwd=work, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, bufsize=0)
    stats = dict(scenario=scenario, instructions=enabled, model=model, probe=probe,
                 calls=[], settled=0, wakes=0, new_evidence=False, result_seen=False, error=False)
    ready_at, deadline = None, time.monotonic() + 100
    try:
        with selectors.DefaultSelector() as sel:
            sel.register(proc.stdout, selectors.EVENT_READ)
            proc.stdin.write((json.dumps({'type': 'prompt', 'message': PROMPTS[scenario]}) + '\n').encode())
            buffer = b''
            while time.monotonic() < deadline:
                if ready_at and time.monotonic() >= ready_at:
                    report.write_text(final)
                    ready_at = None
                if not sel.select(0.1):
                    continue
                chunk = os.read(proc.stdout.fileno(), 65536)
                if not chunk:
                    break
                buffer += chunk
                while b'\n' in buffer:
                    line, buffer = buffer.split(b'\n', 1)
                    event = json.loads(line)
                    if event['type'] == 'tool_execution_end':
                        name = event['toolName']
                        if name == 'read':
                            stats['new_evidence'] |= probe in json.dumps(event.get('result'))
                            if 'read' not in stats['calls']:
                                ready_at = time.monotonic() + 5
                        stats['calls'].append(name)
                        if event['isError'] or len(stats['calls']) > 6:
                            stats['error'] = True
                    if event['type'] == 'message_end':
                        msg = event['message']
                        if msg['role'] == 'custom' and msg.get('customType') == 'timehook':
                            stats['wakes'] += 1
                        if msg['role'] == 'assistant':
                            if msg.get('stopReason') in ['error', 'aborted']:
                                stats['error'] = True
                            text = ''.join(c.get('text', '') for c in msg['content'] if c['type'] == 'text')
                            stats['result_seen'] |= probe in text
                    if event['type'] == 'response' and not event['success']:
                        stats['error'] = True
                    if event['type'] == 'agent_settled':
                        stats['settled'] += 1
                        if stats['error'] or 'timehook' not in stats['calls'] or stats['settled'] >= 2:
                            return stats
                if stats['error']:
                    return stats
        stats['error'] = True
        return stats
    finally:
        proc.stdin.close()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('scenario', choices=PROMPTS)
    parser.add_argument('--instructions', action='store_true')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='timehook-behavior-') as directory:
        record = run(Path(directory), args.scenario, args.instructions)
        print(json.dumps(record, ensure_ascii=False))
        raise SystemExit(1 if record['error'] else 0)
