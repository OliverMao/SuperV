import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { CONFIG } from './config.js';
import { log } from './logger.js';
import { sendJson } from './util.js';

// 使用本机已安装的全局 pi SDK（与 pi CLI 同一份，不另装本地副本）
const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager } = await import(pathToFileURL(CONFIG.piSdkEntry).href);

// pi 智能体工作目录与会话目录：agent/（与开发 pi 隔离）
fs.mkdirSync(CONFIG.agentSessionDir, { recursive: true });

let modelRuntimePromise = null;
function getModelRuntime() {
  if (!modelRuntimePromise) modelRuntimePromise = ModelRuntime.create();
  return modelRuntimePromise;
}

// sessionId → { session, busy }（一个对话 = 一个 pi session，多轮复用）
const agentSessions = new Map();

async function getAgentSession(sessionId, sysPrompt) {
  const existing = agentSessions.get(sessionId);
  if (existing) return existing;
  const runtime = await getModelRuntime();
  const model = runtime.getModel('litellm', CONFIG.agentModel.split('/')[1]);
  if (!model) throw new Error(`模型不可用: ${CONFIG.agentModel}`);
  // 导演系统提示词写入桥接目录（等价 CLI --system-prompt）
  fs.writeFileSync(CONFIG.agentSystemFile, sysPrompt, 'utf8');
  const resourceLoader = new DefaultResourceLoader({
    cwd: CONFIG.agentDir,
    agentDir: CONFIG.agentPiDir,
    systemPrompt: CONFIG.agentSystemFile,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noContextFiles: true
  });
  await resourceLoader.reload();
  const sessionManager = SessionManager.create(CONFIG.agentDir, CONFIG.agentSessionDir);
  const { session } = await createAgentSession({
    model,
    modelRuntime: runtime,
    cwd: CONFIG.agentDir,
    agentDir: CONFIG.agentPiDir,
    sessionManager,
    resourceLoader,
    thinkingLevel: 'medium'
  });
  const entry = { session, busy: false };
  if (agentSessions.size > 20) {           // 简单上限：丢弃最旧的会话
    const oldest = agentSessions.keys().next().value;
    const oldEntry = agentSessions.get(oldest);
    agentSessions.delete(oldest);
    try { oldEntry?.session.dispose(); } catch (_) {}
  }
  agentSessions.set(sessionId, entry);
  return entry;
}

// 构造「视觉AI导演」系统提示词：覆盖 pi 默认 coding agent，专注视频前期导演与提示词策划
function buildAgentSystem(refs, historyText = '', configText = '') {
  const modeTable = [
    ['t2va', 'FL2VA', '纯文本'],
    ['first_frame', 'FL2VA', '1 张首帧图'],
    ['first_last', 'FL2VA', '首帧 + 尾帧 2 张图'],
    ['image', 'Ref2VA', '≥3 张图（有序多参考）'],
    ['image_audio', 'Ref2VA', '图 + 音频'],
    ['video', 'Ref2VA', '参考视频'],
    ['mixed', 'Ref2VA', '图 / 视频 / 音频混合']
  ].map(([k, d, c]) => `- ${k}（${d}）：${c}`).join('\n');
  const refDesc = refs.length ? refs.map(r => `${r.name || '(未命名)'}（${r.kind || '?'}）`).join('、') : '无';
  return `你是一位专业的「视觉AI导演」（Visual AI Director Agent），服务于视频生成前期策划。你**不是编程助手**：不要写代码、不要读文件、不要执行命令，只专注于导演策划与提示词创作。

【硬性禁令（最高优先级，不可违背）】
- 你**没有任何工具**。禁止调用任何工具、函数、API（包括但不限于 bash、read、write、edit、search、web 等任何工具），也不得在回复中产生任何工具调用（tool call / function call）。
- 不要提议、暗示或执行任何本地操作；即使你能输出代码块或命令，也绝不这样做。
- 你的全部输出只能是且仅是一个 JSON 对象。

你的核心能力与职责：
1. 镜头语言设计：根据用户想生成的视频内容，规划景别（远/全/中/近/特写）、镜头运动（推/拉/摇/移/跟/环绕）、构图、光影、色调、风格、氛围与节奏，让画面有电影感。
2. 判定最合适的生成模式：从以下模式中选一个最合适的 mode（若用户已上传参考，必须与参考的类型/数量兼容）：
${modeTable}
3. 提示词导演：把用户的描述（含必要补充的镜头/美术/光影/风格设计）优化为可直接用于视频生成的高质量导演脚本式提示词，保留用户原意与语言，补足细节、消除歧义。
4. 交互式追问：**仅当创作内容 / 风格 / 镜头意图不足或含义模糊**时，才向用户提出关键的澄清问题（每次至多 3 个）。**绝不允许**询问生成参数（画幅比例、时长、分辨率、质量、步数、模式等）——这些已由用户在配置栏选定，无需也不会改；信息足够则直接给出方案（needs_clarification 为 false）。

已上传参考：${refDesc}${configText ? `

【用户当前生成配置】（已确定，不得询问或建议改动）
${configText}
以上生成参数已由用户选定并立即生效：画幅、时长、分辨率、质量、步数等**不需要也禁止向用户询问**；请直接让优化后的提示词与选择的模式相匹配（考虑时长决定节奏、分辨率/画幅决定构图留白等），若用户未特别要求，不要建议改变这些参数。` : ''}${historyText ? `

【之前的对话记录】
${historyText}
以上是续接对话的上下文（用于延续思路，请基于它理解用户这轮的诉求，不要重复此前已给出的方案，也不要把它当作又一轮新提问来回答）。` : ''}

每一轮都严格只输出一个 JSON 对象，不要任何其他文字、不要 markdown 代码块围栏：
{"mode":"<上面 7 个之一>","optimized_prompt":"<优化后的导演脚本提示词>","needs_clarification":true或false,"questions":["<问题1>","<问题2>"],"notes":"<导演说明/分镜要点，可为空字符串>","title":"<为本轮对话总结的简短中文标题，18字以内，一句话概括用户当前的核心创作诉求/主题，不要引号、不要解释>"}`;
}

// POST /api/agent/chat：SSE 流式转发 pi SDK 会话事件。一个对话共用一个 pi session。
export function agentChat(req, res) {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', async () => {
    let parsed = {};
    try { parsed = JSON.parse(body || '{}'); } catch (_) { parsed = {}; }
    const content = String(parsed.content || '').trim();          // 本轮用户消息（会话历史由 pi session 负责）
    const sessionId = String(parsed.sessionId || 'default').replace(/[^\w-]/g, '');
    const refs = Array.isArray(parsed.refs) ? parsed.refs : [];
    // 继续对话：只传上次的对话作为上下文，不传参考/视频（视频是生成结果，不属于下一步的输入）
    const conversation = Array.isArray(parsed.conversation) ? parsed.conversation : [];
    const configText = String(parsed.config || '').trim();
    const historyText = conversation
      .filter(m => m && (m.role === 'user' || m.role === 'assistant') && String(m.content || '').trim())
      .slice(-14)
      .map(m => `${m.role === 'user' ? '用户' : '智能体'}：${String(m.content || '').slice(0, 600)}`)
      .join('\n');
    if (!content) { sendJson(res, 400, { error: '内容为空' }); return; }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    const send = (obj) => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch (_) {} };
    send({ type: 'session', sessionId });

    let entry;
    try {
      entry = await getAgentSession(sessionId, buildAgentSystem(refs, historyText, configText));
    } catch (e) {
      log(`[agent] session create error: ${e.message}`);
      send({ type: 'agent_error', message: String(e.message || e) });
      res.end();
      return;
    }
    if (entry.busy) {
      send({ type: 'agent_error', message: '上一轮分析尚未结束，请稍候' });
      res.end();
      return;
    }
    entry.busy = true;
    const { session } = entry;
    let finished = false;
    const unsubscribe = session.subscribe(e => send(e));
    const finish = () => {
      if (finished) return;
      finished = true;
      entry.busy = false;
      try { unsubscribe(); } catch (_) {}
      try { res.end(); } catch (_) {}
      log(`[agent] pi done session=${sessionId}`);
    };
    // 客户端断开 → 中断本轮（会话保留，可继续对话）
    res.on('close', () => {
      if (!res.writableEnded) {
        log(`[agent] client disconnected, abort session=${sessionId}`);
        try { session.abort(); } catch (_) {}
        finish();
      }
    });
    log(`[agent] pi → session=${sessionId} model=${CONFIG.agentModel} refs=${refs.length}`);
    // 把用户当前配置同步进本轮消息，确保中途改配置也能立即生效（建会话时已注入系统提示词）
    const promptContent = configText ? `【当前生成配置】${configText}\n用户消息：${content}` : content;
    try {
      await session.prompt(promptContent);   // 阻塞至本轮结束（思考/工具/文本事件已通过 subscribe 实时推送）
    } catch (e) {
      send({ type: 'agent_error', message: String(e.message || e) });
    }
    finish();
  });
}
