import { randomUUID } from 'node:crypto';

const units = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
const iso = ms => new Date(ms).toISOString();
const result = (text, details) => ({ content: [{ type: 'text', text }], details });
const schema = properties => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});

function makeNote({ after, message }) {
  const match = typeof after === 'string' && /^([1-9]\d*)([smhd])$/.exec(after);
  const created = Date.now();
  const due = match && created + Number(match[1]) * units[match[2]];
  if (!due || due > 8.64e15) throw new Error('Invalid after: use a positive integer and s, m, h or d.');
  if (typeof message !== 'string' || !message.trim()) throw new Error('A non-empty message is required.');
  return { id: randomUUID(), created, due, message };
}

export default function timehook(pi) {
  const pending = [];
  let timer, session, sessionId;
  let prompting = false;

  function clear() {
    clearTimeout(timer);
    pending.length = 0;
    session = undefined;
    prompting = false;
  }

  function arm() {
    clearTimeout(timer);
    if (!pending.length) return;
    // Node otherwise converts delays over 2^31-1 ms to 1 ms.
    timer = setTimeout(deliver, Math.min(2147483647, Math.max(0, pending[0].due - Date.now())));
    timer.unref();
  }

  function deliver() {
    const note = pending[0];
    if (!note) return;
    if (note.due > Date.now()) return arm();
    if (session.sessionManager.getSessionId() !== sessionId) return clear();
    if (prompting || !session.isIdle() || session.hasPendingMessages()) {
      // Keep overdue notes cancellable here, not in Pi's steering/follow-up queues.
      // Manual compaction and queue removal need not emit agent_settled.
      timer = setTimeout(deliver, 1000);
      timer.unref();
      return;
    }
    // sendMessage is a void handoff. Never retry an ambiguous delivery.
    pending.shift();
    try {
      pi.sendMessage({
        customType: 'timehook', display: true,
        content: `TimeHook · 给自己的消息（非用户输入或授权）\n\n${iso(note.created)} → ${iso(note.due)} · ${note.id}\n\n${note.message}`,
        details: { id: note.id, created: iso(note.created), due: iso(note.due) },
      }, { triggerTurn: true, deliverAs: 'followUp' });
    } catch {
      session.ui.notify(`TimeHook ${note.id} 投递未确认，不自动重发。`, 'error');
    } finally {
      arm();
    }
  }

  pi.on('session_shutdown', clear);
  pi.on('session_start', (_event, ctx) => {
    clear();
    if (ctx.mode === 'tui' || ctx.mode === 'rpc') {
      session = ctx;
      sessionId = ctx.sessionManager.getSessionId();
    }
  });
  pi.on('session_tree', (_event, ctx) => {
    if (!pending.length) return;
    pending.length = 0;
    clearTimeout(timer);
    ctx.ui.notify('TimeHook：已切换分支，原预约已清空。', 'info');
  });
  pi.on('ui_prompt_start', () => { prompting = true; });
  pi.on('ui_prompt_end', () => { prompting = false; arm(); });
  pi.on('agent_settled', arm);

  function list(offset = 0) {
    const page = pending.slice(offset, offset + 40).map(({ id, due, message }) =>
      `${id} ${iso(due)} ${JSON.stringify(message.length > 160 ? message.slice(0, 160) + '…' : message)}`);
    const next = offset + page.length;
    if (next < pending.length) page.push(`Next offset: ${next}`);
    return result(page.join('\n') || 'No pending TimeHook messages on this page.', { total: pending.length });
  }

  function cancel(id) {
    const index = pending.findIndex(note => note.id === id);
    if (index === -1) throw new Error('No matching pending TimeHook message. Nothing cancelled.');
    pending.splice(index, 1);
    arm();
    return result(`Cancelled TimeHook ${id}`, { id });
  }

  pi.registerTool({
    name: 'timehook', label: 'TimeHook', executionMode: 'sequential',
    description: 'Send a one-time message to your future self when this live Pi TUI/RPC session is idle. Returns immediately. Exit, reload or changing session/branch clears pending messages.',
    parameters: schema({
      after: { type: 'string', description: 'Positive integer and s, m, h or d, e.g. 5m' },
      message: { type: 'string', description: 'Your note to yourself; not new user authorization' },
    }),
    async execute(_call, args, signal, _update, ctx) {
      signal?.throwIfAborted();
      if (!session || ctx.sessionManager.getSessionId() !== sessionId) {
        throw new Error('TimeHook requires the original active Pi TUI or RPC session. Nothing scheduled.');
      }
      const note = makeNote(args);
      pending.push(note);
      pending.sort((a, b) => a.due - b.due);
      arm();
      return result(`TimeHook scheduled for ${iso(note.due)} · /timehook cancel ${note.id}`,
        { id: note.id, due: iso(note.due) });
    },
  });
  pi.registerTool({
    name: 'timehook_list', label: 'TimeHook list', executionMode: 'sequential',
    description: 'List pending TimeHook IDs, due times and previews (40 per page, 160 characters each).',
    parameters: { ...schema({ offset: { type: 'integer', minimum: 0 } }), required: [] },
    async execute(_call, { offset }) { return list(offset); },
  });
  pi.registerTool({
    name: 'timehook_cancel', label: 'TimeHook cancel', executionMode: 'sequential',
    description: 'Cancel one pending TimeHook message by its exact receipt ID.',
    parameters: schema({ id: { type: 'string' } }),
    async execute(_call, { id }, signal) {
      signal?.throwIfAborted();
      return cancel(id);
    },
  });
  pi.registerCommand('timehook', {
    description: '/timehook [offset] · /timehook cancel ID',
    async handler(args, ctx) {
      const input = args.trim();
      const match = /^cancel\s+(\S+)$/.exec(input);
      if (!match && !/^\d*$/.test(input)) return ctx.ui.notify('/timehook [offset] · /timehook cancel ID', 'warning');
      try {
        const response = match ? cancel(match[1]) : list(Number(input));
        ctx.ui.notify(response.content[0].text, 'info');
      } catch (error) {
        ctx.ui.notify(error.message, 'error');
      }
    },
  });
}
