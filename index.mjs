const GATEWAY = 'http://127.0.0.1:39877';
const UNAVAILABLE = '无法连接本地 Blender Gateway（127.0.0.1:39877）。请先打开 Blender 并启用扩展，再在面板中 Connect；Gateway 由宿主启动。';
const Kind = Symbol.for('TypeBox.Kind');

function kind(name, extra) {
  return Object.assign({ [Kind]: name }, extra || {});
}

function str(extra) {
  return kind('String', Object.assign({ type: 'string' }, extra || {}));
}

function bool(extra) {
  return kind('Boolean', Object.assign({ type: 'boolean' }, extra || {}));
}

function int(extra) {
  return kind('Integer', Object.assign({ type: 'integer' }, extra || {}));
}

function arr(items, extra) {
  return kind('Array', Object.assign({ type: 'array', items: items }, extra || {}));
}

function obj(properties, required, extra) {
  return kind('Object', Object.assign({
    type: 'object',
    properties: properties || {},
    required: required || [],
    additionalProperties: true
  }, extra || {}));
}

function resultText(value) {
  if (value == null) return '（Gateway 返回空结果）';
  if (typeof value === 'string') return value.length ? value : '（Gateway 返回空文本）';
  if (Array.isArray(value && value.content)) {
    const texts = value.content
      .filter(function (part) { return part && part.type === 'text' && typeof part.text === 'string'; })
      .map(function (part) { return part.text; });
    if (texts.length) {
      const joined = texts.join('；');
      return joined.length ? joined : '（Gateway 返回空文本）';
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function content(text) {
  return { content: [{ type: 'text', text: String(text) }] };
}

async function fetchWithTimeout(url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, timeoutMs);
  try {
    return await fetch(url, Object.assign({}, init, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

let lastHealth = { at: 0, ok: false };

async function gatewayReachable() {
  const now = Date.now();
  if (now - lastHealth.at < 1000) return lastHealth.ok;
  try {
    await fetchWithTimeout(GATEWAY + '/health', { method: 'GET', headers: { accept: 'application/json' } }, 900);
    lastHealth = { at: now, ok: true };
    return true;
  } catch {
    lastHealth = { at: now, ok: false };
    return false;
  }
}

function parseBody(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

async function callGateway(tool, args) {
  if (!(await gatewayReachable())) return { unavailable: true };
  const input = args && typeof args === 'object' ? args : {};
  const payload = { tool: tool, name: tool, args: input, input: input };
  const attempts = [];
  const jsonEndpoints = ['/tool', '/v1/tool', '/rpc', '/v1/rpc', '/gateway', '/api/tool'];
  for (const endpoint of jsonEndpoints) {
    try {
      const response = await fetchWithTimeout(GATEWAY + endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload)
      }, 2500);
      const raw = await response.text();
      if (response.status === 404 || response.status === 405) {
        attempts.push(endpoint + ' -> ' + response.status);
        continue;
      }
      return { status: response.status, ok: response.ok, body: parseBody(raw) };
    } catch (error) {
      attempts.push(endpoint + ' -> ' + (error && error.message ? error.message : String(error)));
    }
  }
  const pathEndpoints = [
    '/v1/tools/' + encodeURIComponent(tool),
    '/tools/' + encodeURIComponent(tool),
    '/' + encodeURIComponent(tool)
  ];
  for (const endpoint of pathEndpoints) {
    try {
      const response = await fetchWithTimeout(GATEWAY + endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(input)
      }, 2500);
      const raw = await response.text();
      if (response.status === 404 || response.status === 405) {
        attempts.push(endpoint + ' -> ' + response.status);
        continue;
      }
      return { status: response.status, ok: response.ok, body: parseBody(raw) };
    } catch (error) {
      attempts.push(endpoint + ' -> ' + (error && error.message ? error.message : String(error)));
    }
  }
  return { attempts: attempts };
}

async function runGatewayTool(tool, args) {
  try {
    const response = await callGateway(tool, args);
    if (response.unavailable) return content(UNAVAILABLE);
    if (response.attempts) {
      return content('本地 Blender Gateway（127.0.0.1:39877）已响应，但当前工具调用端点不可用。请确认宿主与 Blender 扩展版本匹配。尝试记录：' + response.attempts.join('；'));
    }
    const text = resultText(response.body);
    return content(response.ok === false ? 'Gateway 返回 HTTP ' + response.status + '：' + text : text);
  } catch (error) {
    return content('调用本地 Blender Gateway 失败：' + (error && error.message ? error.message : String(error)));
  }
}

function toolDefinition(name, description, parameters, meta, run) {
  return {
    name: name,
    description: description,
    parameters: parameters,
    meta: meta,
    execute: async function (args) {
      return run(args || {});
    }
  };
}

export const main = {
  name: 'agh-blender-plugin',
  apply: function (ctx) {
    if (!ctx || !ctx.tools || !ctx.tools.register) {
      throw new Error('AGH tools capability is required');
    }

    ctx.tools.register(toolDefinition(
      'blender_session',
      '管理 GUI 会话生命周期与归属：list/status/doctor、attach、claim/release、写作用域 grant/revoke、暂停状态、presence，以及 txn 快照/标记回滚。Blender 与 Gateway 由宿主管理。',
      obj({
        action: str({ enum: ['list', 'status', 'doctor', 'attach', 'claim', 'release', 'grant', 'revoke', 'pause', 'presence', 'txn', 'help'], default: 'status' }),
        sessionId: str(),
        id: str(),
        owner: str(),
        scopes: arr(str()),
        scopesToRevoke: arr(str()),
        reason: str(),
        label: str(),
        txn: str({ enum: ['snapshot', 'mark', 'rollback'] }),
        snapshotId: str(),
        note: str(),
        full: bool()
      }),
      { isReadOnly: false, isDestructive: false, isConcurrencySafe: false, isOpenWorld: true },
      function (args) { return runGatewayTool('blender_session', args); }
    ));

    ctx.tools.register(toolDefinition(
      'blender_op',
      '能力目录与执行入口，覆盖建模、审计、装配、交付、评估；支持 catalog、execute、loop、opt、preset。执行 op 需要 ready 的 GUI 会话。',
      obj({
        action: str({ enum: ['catalog', 'execute', 'loop', 'opt', 'preset', 'status', 'help'], default: 'catalog' }),
        op: str(),
        name: str(),
        family: str(),
        args: obj({}),
        options: obj({}),
        preset: str(),
        loop: obj({}),
        count: int(),
        timeoutMs: int()
      }),
      { isReadOnly: false, isDestructive: true, isConcurrencySafe: false, isOpenWorld: true },
      function (args) { return runGatewayTool('blender_op', args); }
    ));

    ctx.tools.register(toolDefinition(
      'blender_py',
      '在已 attach 的 GUI 会话里执行 Python，内核跨调用保留；see=true 顺带回一帧。仅 GUI，没有无头回退。',
      obj({
        script: str(),
        code: str(),
        see: bool(),
        timeoutMs: int(),
        args: obj({})
      }),
      { isReadOnly: false, isDestructive: true, isConcurrencySafe: false, isOpenWorld: true },
      function (args) { return runGatewayTool('blender_py', args); }
    ));

    ctx.tools.register(toolDefinition(
      'blender_see',
      '仅用于 GUI 取帧：viewpoint=viewport|camera|custom、mode=frame|sequence，固定宽高比分档。相机动画与批量渲染走 blender_run(kind=render)。',
      obj({
        viewpoint: str({ enum: ['viewport', 'camera', 'custom'], default: 'viewport' }),
        mode: str({ enum: ['frame', 'sequence'], default: 'frame' }),
        width: int(),
        height: int(),
        camera: str(),
        frame: int(),
        frames: arr(int()),
        path: str(),
        label: str(),
        full: bool(),
        timeoutMs: int()
      }),
      { isReadOnly: true, isDestructive: false, isConcurrencySafe: true, isOpenWorld: true },
      function (args) { return runGatewayTool('blender_see', args); }
    ));

    ctx.tools.register(toolDefinition(
      'blender_run',
      '唯一作业入口：action=submit 配 kind=render|headless 立即返回 job id；status/wait/collect/cancel/list 管理作业；tune 管渲染性能。',
      obj({
        action: str({ enum: ['submit', 'status', 'wait', 'collect', 'cancel', 'list', 'tune', 'help'], default: 'submit' }),
        kind: str({ enum: ['render', 'headless'], default: 'headless' }),
        script: str(),
        id: str(),
        jobId: str(),
        params: obj({}),
        timeoutMs: int(),
        waitMs: int(),
        outputDir: str(),
        render: obj({}),
        tune: obj({})
      }),
      { isReadOnly: false, isDestructive: true, isConcurrencySafe: false, isOpenWorld: true },
      function (args) { return runGatewayTool('blender_run', args); }
    ));

    ctx.tools.register(toolDefinition(
      'blender_inspect',
      '列出并执行 addon 的可执行只读命令（command= + args=）；已删除的写命令返回 wrong_tool 提示。',
      obj({
        command: str(),
        args: obj({}),
        list: bool(),
        timeoutMs: int()
      }),
      { isReadOnly: true, isDestructive: false, isConcurrencySafe: true, isOpenWorld: true },
      function (args) { return runGatewayTool('blender_inspect', args); }
    ));
  }
};

function aghToolResult(value) {
  if (value && typeof value === 'object' && Array.isArray(value.content)) {
    const blocks = value.content.filter((block) => block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    if (blocks.length === value.content.length && blocks.length > 0) {
      const result = { content: blocks.map((block) => ({ type: 'text', text: block.text })) }
      if (value.isError === true || value.ok === false) result.isError = true
      return result
    }
  }
  const text = typeof value === 'string' ? value : value && typeof value === 'object' && typeof value.text === 'string' ? value.text : value == null ? '' : JSON.stringify(value)
  const failed = !String(text).trim() || (value && typeof value === 'object' && (value.ok === false || value.isError === true))
  return { content: [{ type: 'text', text: String(text || 'tool returned no text') }], ...(failed ? { isError: true } : {}) }
}
function aghCompleteExecute(run) {
  if (typeof run !== 'function' || run.aghToolResult === true) return run
  async function wrapped(args, ctx) {
    try {
      return aghToolResult(await run.call(this, args, ctx))
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      return { content: [{ type: 'text', text: text || 'tool failed' }], isError: true }
    }
  }
  wrapped.aghToolResult = true
  return wrapped
}
function aghCompleteSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const Kind = Symbol.for('TypeBox.Kind')
  if (typeof schema[Kind] === 'string') return schema
  const kind = { object: 'Object', string: 'String', boolean: 'Boolean', number: 'Number', integer: 'Integer', array: 'Array', null: 'Null' }[schema.type]
  if (!kind) return schema
  const next = { ...schema, [Kind]: kind }
  if (kind === 'Object' && next.properties && typeof next.properties === 'object') {
    next.properties = Object.fromEntries(Object.entries(next.properties).map(([key, value]) => [key, aghCompleteSchema(value)]))
  }
  if (kind === 'Array' && next.items && typeof next.items === 'object') next.items = aghCompleteSchema(next.items)
  return next
}
function aghCompleteToolMeta(tool) {
  if (!tool || typeof tool !== 'object') return tool
  const meta = { ...(tool.meta && typeof tool.meta === 'object' ? tool.meta : {}) }
  if (typeof meta.isReadOnly !== 'boolean') meta.isReadOnly = false
  if (typeof meta.isDestructive !== 'boolean') meta.isDestructive = meta.isReadOnly !== true
  if (meta.isReadOnly === true) meta.isDestructive = false
  if (typeof meta.isConcurrencySafe !== 'boolean') meta.isConcurrencySafe = meta.isReadOnly === true && meta.isDestructive === false
  if (typeof meta.isOpenWorld !== 'boolean') meta.isOpenWorld = false
  if (meta.replay !== 'safe' && meta.replay !== 'never' && meta.replay !== 'idempotent') meta.replay = meta.isReadOnly === true ? 'safe' : 'never'
  if (meta.replay === 'safe' && meta.isReadOnly !== true) meta.replay = 'never'
  const parameters = aghCompleteSchema(tool.parameters)
  const inputSchema = aghCompleteSchema(tool.inputSchema)
  const execute = aghCompleteExecute(tool.execute)
  const handler = aghCompleteExecute(tool.handler)
  return { ...tool, meta, ...(parameters ? { parameters } : {}), ...(inputSchema ? { inputSchema } : {}), ...(execute ? { execute } : {}), ...(handler ? { handler } : {}) }
}
function aghArmToolContext(ctx) {
  if (!ctx?.tools || typeof ctx.tools.register !== 'function') return ctx
  const register = ctx.tools.register.bind(ctx.tools)
  return { ...ctx, tools: { ...ctx.tools, register(tool) { return register(aghCompleteToolMeta(tool)) } } }
}
{
  const plugin = main
  const call = typeof plugin === 'function' ? plugin : plugin && plugin.apply
  if (typeof call === 'function' && call.aghToolMeta !== true) {
    function wrapped(ctx) { return call.call(this, aghArmToolContext(ctx)) }
    wrapped.aghToolMeta = true
    if (typeof plugin === 'function') Object.defineProperty(plugin, 'apply', { value: wrapped, configurable: true, writable: true })
    else plugin.apply = wrapped
  }
}
