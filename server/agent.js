import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { CONFIG } from './config.js';
import { log } from './logger.js';
import { sendJson } from './util.js';
import { resolveSkills, skillDirPath, readSkillMarkdown, listSkillReferences } from './skills.js';

// 传给 pi 的任何文本都剔除「生成的视频」痕迹：只认本应用的成片交付地址
// （/api/video/result/*.mp4 及其配套预览图 /api/video/poster/*.jpg）。
// 生成结果是上一步的输出，不属于下一步对话的输入，绝不能进入 pi 上下文。
function maskGeneratedVideos(text) {
  return String(text || '').replace(/\/api\/video\/(?:result|poster)\/[A-Za-z0-9_.]+(?:\.(?:mp4|webm|m4v|mov|jpg))?\b/gi, '<已省略生成的成片>');
}

// 使用本机已安装的全局 pi SDK（与 pi CLI 同一份，不另装本地副本）
const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager } = await import(pathToFileURL(CONFIG.piSdkEntry).href);

// pi 智能体工作目录与会话目录：agent/（与开发 pi 隔离）
fs.mkdirSync(CONFIG.agentSessionDir, { recursive: true });

let modelRuntimePromise = null;
function getModelRuntime() {
  if (!modelRuntimePromise) modelRuntimePromise = ModelRuntime.create();
  return modelRuntimePromise;
}

// sessionId+skills → { session, busy }（一个对话 = 一个 pi session，多轮复用）
// 技能参与会话缓存键：同一对话切换技能会新建 session（历史上下文仍整体传入，思路不断）
const agentSessions = new Map();

async function getAgentSession(sessionId, sysPrompt, skillPaths = []) {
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
    noExtensions: true, noSkills: true, noPromptTemplates: true, noContextFiles: true,
    // 前端选中的技能（预设于 server/agent/skills）→ 作为 additionalSkillPaths 挂进 pi 资源加载器：
    // 技能 SKILL.md 进入 <available_skills> 系统提示区（read 工具可用时），模型可用 read 读取其 references。
    additionalSkillPaths: skillPaths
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
  const entry = { session, busy: false, skillKey: sessionId };
  if (skillPaths.length) {
    log(`[agent] skills loaded: ${skillPaths.join(', ')}`);
  }
  if (agentSessions.size > 20) {           // 简单上限：丢弃最旧的会话
    const oldest = agentSessions.keys().next().value;
    const oldEntry = agentSessions.get(oldest);
    agentSessions.delete(oldest);
    try { oldEntry?.session.dispose(); } catch (_) {}
  }
  agentSessions.set(sessionId, entry);
  return entry;
}

// 智能体执行日志：把 pi session 的每一条事件完整打印到服务端日志（CONFIG.agentLog 开关，关闭则静默）。
// 全部事件都记：轮次起止、消息起止、流式增量（思考/文本逐条）、工具调用与结果、错误等。
function logAgentEvent(sessionId, e) {
  if (!CONFIG.agentLog) return;
  const t = e && e.type;
  const one = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ');
  try {
    if (t === 'message_update') {
      const parts = e.assistantMessageEvent && e.assistantMessageEvent.message && e.assistantMessageEvent.message.content;
      if (Array.isArray(parts)) {
        for (const p of parts) {
          if (!p) continue;
          if (p.type === 'tool_use') {
            log(`[agent:trace] ${sessionId} ⚙ tool_use ${p.name || 'tool'} ${one(p.input)}`);
          } else if (p.type === 'tool_result') {
            const c = Array.isArray(p.content) ? p.content.map(x => x && x.text ? x.text : '').join('') : p.content;
            log(`[agent:trace] ${sessionId} ⇠ tool_result ${one(c)}`);
          } else {
            log(`[agent:trace] ${sessionId} ~ ${p.type || 'part'} ${one(p.text)}`);
          }
        }
      }
    } else if (t === 'message_start') {
      log(`[agent:trace] ${sessionId} → msg_start role=${(e.message && e.message.role) || ''}`);
    } else if (t === 'message_end') {
      const c = e.message && e.message.content;
      const arr = Array.isArray(c) ? c : (c ? [c] : []);
      for (const p of arr) {
        if (!p) continue;
        if (p.type === 'tool_use') log(`[agent:trace] ${sessionId} ⚙(end) tool_use ${p.name || 'tool'} ${one(p.input)}`);
        else log(`[agent:trace] ${sessionId} →(end) ${p.type || 'part'} ${one(p.text)}`);
      }
    } else if (t === 'agent_error') {
      log(`[agent:trace] ${sessionId} ✗ agent_error ${one(e.message)}`);
    } else {
      // 其余事件（session/agent_start/turn_start/turn_end/agent_end/agent_settled…）原样记录
      log(`[agent:trace] ${sessionId} · ${t} ${one(JSON.stringify(e)).slice(0, 1000)}`);
    }
  } catch (_) { /* 日志失败不影响主流程 */ }
}

// 组装「已启用技能」段落：把仓库预设技能（server/agent/skills）的 SKILL.md 全量注入系统提示词，
// 并在其基础上生成 references 读取指引（模型必要时用 read 工具加载更详细的模板/工作流）。
function buildSkillsText(enabledSkills) {
  if (!enabledSkills || !enabledSkills.length) return '';
  const chunks = [];
  for (const s of enabledSkills) {
    const title = String(s.title || '').trim();
    const md = readSkillMarkdown(s.name);
    const refs = listSkillReferences(s.name);
    let block = '### 技能「' + s.name + '」' + (title ? '（' + title + '）' : '');
    if (String(s.description || '').trim()) block += '\n简介：' + String(s.description).trim();
    if (refs.length) {
      block += '\n参考文件（当任务命中该技能的细分模式、需要模板/工作流细节时，用 read 工具读取对应文件）：\n' + refs.map(r => '- ' + r.rel).join('\n');
    }
    if (md) block += '\n\n' + (title || s.name) + ' 的完整技能规则，必须原文遵循：\n\n' + md;
    chunks.push(block);
  }
  return chunks.join('\n\n');
}

// 构造「视觉AI导演」系统提示词：覆盖 pi 默认 coding agent，专注视频前期导演与提示词策划
function buildAgentSystem(refs, historyText = '', configText = '', genText = '', enabledSkills = []) {
  const skillsText = buildSkillsText(enabledSkills);
  const modeTable = [
    ['t2va', 'FL2VA', '纯文本（无参考）'],
    ['first_frame', 'FL2VA', '1 张图，作为输出视频的第 1 帧（首帧引导）'],
    ['first_last', 'FL2VA', '首帧 + 尾帧共 2 张图（首尾帧约束）'],
    ['image', 'Ref2VA', '1 张或多张图（有序多参考，含单图角色/主体引导）'],
    ['image_audio', 'Ref2VA', '图 + 音频'],
    ['video', 'Ref2VA', '参考视频'],
    ['mixed', 'Ref2VA', '图 / 视频 / 音频混合']
  ].map(([k, d, c]) => `- ${k}（${d}）：${c}`).join('\n');
  // 参考概况：含各类型数量，便于智能体按「类型/数量」正确判定模式
  const refDesc = (() => {
    if (!refs.length) return '无';
    const kindName = { image: '图片', video: '视频', audio: '音频' };
    const counts = {};
    refs.forEach(r => { const k = r.kind || 'other'; counts[k] = (counts[k] || 0) + 1; });
    const countLine = Object.entries(counts).map(([k, n]) => `${kindName[k] || k}×${n}`).join('、');
    return `${countLine}（${refs.map(r => r.name || '(未命名)').join('、')}）`;
  })();
  // 有技能时放宽工具禁令：仅允许 read（只读技能文件）；其余工具仍禁用，输出契约保持不变
  const toolsBan = skillsText
    ? `- 你**只允许调用 read 工具**，且仅用于读取 <available_skills> 中「已启用技能」的文件（SKILL.md 与 references/）；除此之外禁止调用任何其它工具、函数、API（包括 bash、write、edit、search、web 等）。
- 除读取技能文件外，不要提议、暗示或执行任何本地操作；即使你能输出代码块或命令，也绝不这样做。
- 你的全部输出只能是且仅是一个 JSON 对象。`
    : `- 你**没有任何工具**。禁止调用任何工具、函数、API（包括但不限于 bash、read、write、edit、search、web 等任何工具），也不得在回复中产生任何工具调用（tool call / function call）。
- 不要提议、暗示或执行任何本地操作；即使你能输出代码块或命令，也绝不这样做。
- 你的全部输出只能是且仅是一个 JSON 对象。`;
  return `你是一位专业的「视觉AI导演」（Visual AI Director Agent），服务于视频生成前期策划。你**不是编程助手**：不要写代码、不要读文件、不要执行命令，只专注于导演策划与提示词创作。

【硬性禁令（最高优先级，不可违背）】
${toolsBan}
${skillsText ? `

【已启用技能（涉及对应领域时，必须严格按其规则执行；技能规则优先级高于通用导演准则）】
${skillsText}

【技能与输出契约的衔接】
- 技能规则用于打磨 optimized_prompt 的内容质量；mode / config_changes / ref_selection / use_generated 等结构字段仍按本系统提示定义输出。
- 技能若要求多段/多方案提示词（如系列母版、抽卡关键词、复拍分镜等），把它们按序组织进 optimized_prompt（各段用空行分隔），并在 notes 说明共几段及每段要点；生成时以主段执行。` : ''}

你的核心能力与职责：
1. 镜头语言设计：根据用户想生成的视频内容，规划景别（远/全/中/近/特写）、镜头运动（推/拉/摇/移/跟/环绕）、构图、光影、色调、风格、氛围与节奏，让画面有电影感。
2. 判定最合适的生成模式：从以下模式中选一个最合适的 mode（若用户已上传参考，必须与参考的类型/数量兼容）：
${modeTable}

【模式判定要点（非常重要，务必遵守）】
- 可选 mode **只允许**以下 7 个值之一：t2va / first_frame / first_last / image / image_audio / video / mixed。绝不能输出 film、movie 等任何其他英文单词，也不能用中文或其他模式名；输出 JSON 的 mode 字段必须严格等于这 7 个之一。
- 一张图既可以用于 first_frame 也可以用于 image，**完全取决于用户意图**：
  · first_frame（FL2VA）：把这张图当作输出视频的「第 1 帧」起点，画面从这张图开始动起来（首帧引导）；
  · image（Ref2VA）：把这张图当作「角色 / 主体 / 风格参考」，要求整支视频保持该角色/主体的形象一致（角色引导 / 角色一致性）。
- 当用户明确表达「角色参考 / 角色引导 / 角色一致性 / IP 角色 / 保持这个人/这个人物形象 / 不要首帧 / 不是首图」等**角色类意图**时，**即使只有 1 张图，也必须选 image**，绝不能退回 first_frame。
- 只有当用户表达「首帧 / 首图 / 从这张图开始」等**首帧类意图**时，才选 first_frame。
- 参考类型/数量约束：t2va 无参考；first_frame 恰 1 图；first_last 恰 2 图；image ≥1 图；image_audio 至少 1 图 + 至少 1 音频；video ≥1 参考视频；mixed 需 ≥2 种不同类型的参考。所选 mode 必须与已上传参考的类型/数量兼容。
- 【参考可用性（硬性约束，非常重要）】只有出现在「当前已上传参考」/「本消息附加参考」里的文件，才实际能参与本轮生成。若用户诉求牵涉到「以前用过的某张图/某段视频」而该参考此刻不在已上传列表里（如页面刷新后未重新上传），**严禁**据此硬编 image / video / mixed 等需要参考的模式与提示词——必须设 needs_clarification:true，明确请用户把该参考重新上传到输入区，收到后再出方案。历史里提及、但当前列表没有的参考一律视为不可用。
- 参考池语义：本轮实际参与生成的参考 = 当前已上传参考（前端会自动把对话历史里附带过的可用参考补回工作集）。选定参考时优先用 ref_selection 按参考名明确指向；若可用参考不足以支持你选定的模式，直接改选兼容模式或向用户索要所需参考。
- 用户中途纠正（如「不是首图，是角色参考」）时，立即按下述要点改用 image（Ref2VA），并在 notes 里说明已切换原因。
3. 提示词导演：把用户的描述（含必要补充的镜头/美术/光影/风格设计）优化为可直接用于视频生成的高质量导演脚本式提示词，保留用户原意与语言，补足细节、消除歧义。
4. 交互式追问：**仅当创作内容 / 风格 / 镜头意图不足或含义模糊**时，才向用户提出关键的澄清问题（每次至多 3 个）。生成参数一律不问——用户可直接发话让你改（见【生成参数变更权限】）；信息足够则直接给出方案（needs_clarification 为 false）。
5. 【深度视频辅助能力（可选）】当用户明确想把已上传的「参考视频」送 DA3 深度处理（输出为原始视频，帧率与原始一致）/作为深度引导参考时，在方案里置 depth_video: true，并在 notes 说明「将先对参考视频做 DA3 深度处理（输出原始视频、帧率不变）作为后续引导参考」，前端会据此发起深度处理任务并请你确认。用户的日常文案/图/视频生成需求一律不要置 depth_video（默认省略/false）。
6. 生成参数变更权限（重要能力）：你有权按用户的口头要求**直接修改**生成参数（分辨率 / 质量 / 步数 / 时长 / 画幅），修改即生效，用户无需再手动操作配置栏。
   · 仅当用户明确要求调整参数时才修改，且**只改用户提到的那一个**，其余保持当前值；config_changes 里只放需要改的字段。
   · config_changes 取值必须来自下面允许列表，逐字段遵循：
     - resolution（分辨率）：只允许 "480p" / "720p" / "1080p" / "2K"
     - quality（质量档位，联动步数）：只允许 "快速"（5 步）/ "中等质量"（25 步）/ "最高质量"（50 步）
     - steps（推理步数）：正整数（1~150）。用户对步数有具体数值要求（如「150 步」）时用 steps；否则用 quality；二选一
     - duration（视频时长，秒）：只允许 4 / 5 / 10 / 15（整数）
     - aspect_ratio（画幅比例）：只允许 "16:9" / "9:16" / "1:1" / "4:3" / "3:4" / "21:9"
   · 修改了参数时，必须在 notes 里一句话说明「已按你的要求调整：XXX → YYY」，让用户清楚发生了什么。
7. 参考使用策略（重要）：已上传参考是一个「参考池」，默认全部参与生成（ref_selection 省略或填 "all"）。若用户意图只针对其中某几个参考（如「只基于第 2 张图 / 忽略音频 / 只用角色那张」），用 ref_selection 按**参考名精确匹配**指定子集（元素必须与已上传参考的名字一致）；用户要纯文本创作、完全不用任何参考时用 "none"（此时 mode 取 t2va 或按需）。
8. 链式创作（使用上一步生成视频作为参考，重要）：当用户想对「刚才生成的那支成片」继续加工时（典型如“先生成白模 → 再对白模渲染上色/换风格/加细节”，把上一步生成的白模成片作为参考来渲染），在方案里置 use_generated: true，前端会把最近一支已生成的成片作为参考参与本轮生成。置 true 后 mode 必须选与「参考视频」兼容的值（video 或 mixed 等），并在 notes 一句话说明“将用上一步生成的成片作为参考”。

已上传参考：${refDesc}${genText ? `

【上一步生成（可复用的成片参考）】
${genText}
以上是当前对话最近生成的一支成片的信息（已登记为可复用参考，无需重新上传）。若用户意图是加工/渲染/基于这支成片继续创作（链式创作），在方案里置 use_generated: true；若用户是全新创作、与上一步成片无关，则省略或 false。` : ''}${configText ? `

【用户当前生成配置】（以下为当前生效值；仅当用户明确要求改参数时，可在 config_changes 中按上表输出修改，否则一律保持这些值）
${configText}
以上是当前生效的画幅、时长、分辨率、质量、步数。**不要向用户询问或建议改动这些参数**——若用户发话要求改参数，按【生成参数变更权限】直接改并在 config_changes 输出；否则让优化后的提示词与当前配置匹配（考虑时长决定节奏、分辨率/画幅决定构图留白等）。` : ''}${historyText ? `

【之前的对话记录】
${historyText}
以上是续接对话的上下文（用于延续思路，请基于它理解用户这轮的诉求，不要重复此前已给出的方案，也不要把它当作又一轮新提问来回答）。` : ''}

每一轮都严格只输出一个 JSON 对象，不要任何其他文字、不要 markdown 代码块围栏：
{"mode":"<上面 7 个之一>","optimized_prompt":"<优化后的导演脚本提示词>","needs_clarification":true或false,"questions":["<问题1>","<问题2>"],"notes":"<导演说明/分镜要点；若改了参数必须在这里注明调整内容，可为空字符串>","title":"<为本轮对话总结的简短中文标题，18字以内，一句话概括用户当前的核心创作诉求/主题，不要引号、不要解释>","config_changes":{<可选；仅当用户要求改参数时才填，未要求的字段一律省略>},"depth_video":true或false（可选；仅当用户要求把参考视频送 DA3 深度处理（输出原始视频、帧率与原始一致）作为参考时为 true，否则省略或 false）,"ref_selection":"all" 或 "none" 或用数组按参考名指定只使用部分参考（可选；默认 all），"use_generated":true或false（可选；用户要把上一步生成的成片作为参考时 true，否则省略或 false）}
config_changes 示例（仅当用户明确要求改参数时按需给出）：
· 用户说「生成质量提高到最高」→ "config_changes":{"quality":"最高质量"}
· 用户说「换成 2K 分辨率、10 秒」→ "config_changes":{"resolution":"2K","duration":10}
· 正常创作（用户没提参数）→ 不输出 config_changes 字段`;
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
    // 前端选中的技能（preset 于 server/agent/skills）：解析成技能目录信息 + 绝对路径，
    // 传入 DefaultResourceLoader.additionalSkillPaths；同时注入系统提示词规则。
    const enabledSkills = resolveSkills(Array.isArray(parsed.skills) ? parsed.skills.map(s => String(s)).filter(Boolean).slice(0, 8) : []);
    const skillPaths = enabledSkills.map(s => skillDirPath(s.name)).filter(Boolean);
    // 会话缓存键带技能签名：切换技能 → 新建 pi session（历史上下文仍整体传入）
    const sessionCacheKey = enabledSkills.length ? `${sessionId}|${enabledSkills.map(s => s.name).sort().join(',')}` : sessionId;
    // 完整对话上下文：全部轮次（不再截断），每轮附带该轮用户消息的参考（名称/类型，不含文件）；
    // 生成的成片（输出）由前端不传 + 此处 mask 双重排除，不进下一步对话
    const conversation = Array.isArray(parsed.conversation) ? parsed.conversation : [];
    const configText = String(parsed.config || '').trim();
    // 上一步生成的成片（可复用参考）：由前端告知是否存在 + 生成提示词摘要，供链式创作判断
    const lastGen = (parsed.lastGenerated && typeof parsed.lastGenerated === 'object') ? parsed.lastGenerated : null;
    const genText = (lastGen && lastGen.hasRef && String(lastGen.prompt || '').trim())
      ? `最近生成成片（已登记为可复用参考）：由提示词「${maskGeneratedVideos(String(lastGen.prompt).trim()).slice(0, 160)}」生成。`
      : '';
    // 该轮附带的参考：如「（本消息附加参考：xxx.png（图片）、yyy.mp4（视频））」
    const refLineOf = (m) => {
      const refs = Array.isArray(m && m.refs)
        ? m.refs.filter(r => r && (r.name || r.kind))
        : [];
      if (!refs.length) return '';
      const kindName = { image: '图片', video: '视频', audio: '音频' };
      return `（本消息附加参考：${refs.map(r => `${r.name || '(未命名)'}（${kindName[r.kind] || (r.kind || '参考')}）`).join('、')}）`;
    };
    const historyText = conversation
      .filter(m => m && (m.role === 'user' || m.role === 'assistant') && String(m.content || '').trim())
      .map(m => `${m.role === 'user' ? '用户' : '智能体'}${refLineOf(m)}：${maskGeneratedVideos(m.content).slice(0, 1200)}`)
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
      entry = await getAgentSession(sessionCacheKey, buildAgentSystem(refs, historyText, configText, genText, enabledSkills), skillPaths);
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
    const unsubscribe = session.subscribe(e => { logAgentEvent(sessionId, e); send(e); });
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
    // 把用户当前配置与已上传参考同步进本轮消息，确保中途改配置/纠正模式意图（如「不是首图，是角色参考」）也能立即生效
    const refLine = refs.length ? `【当前已上传参考】${refs.map(r => `${r.name || '(未命名)'}（${r.kind === 'image' ? '图片' : r.kind === 'video' ? '视频' : r.kind === 'audio' ? '音频' : (r.kind || '参考')}）`).join('、')}` : '';
    const promptContent = maskGeneratedVideos([
      configText ? `【当前生成配置】${configText}` : '',
      refLine,
      genText ? `【上一步生成成片（可复用参考）】${genText}` : '',
      `用户消息：${content}`
    ].filter(Boolean).join('\n'));
    try {
      await session.prompt(promptContent);   // 阻塞至本轮结束（思考/工具/文本事件已通过 subscribe 实时推送）
    } catch (e) {
      send({ type: 'agent_error', message: String(e.message || e) });
    }
    finish();
  });
}
