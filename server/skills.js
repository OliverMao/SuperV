import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// ===== 智能体技能（Agent Skills）目录 =====
// 预设技能统一放在 server/agent/skills/<folder>/SKILL.md（符合 Agent Skills 规范：
// 目录含 SKILL.md 即视为一个技能根）。本模块负责：
//   · 扫描目录生成技能目录（供前端「选中智能体可调用哪些 skill」的 UI 使用） → GET /api/agent/skills
//   · 按名称解析技能目录绝对路径（agent.js 组装 DefaultResourceLoader additionalSkillPaths 用）
//   · 读取技能 SKILL.md 正文与 references 清单（agent.js 向系统提示词注入技能规则用）
// 新增技能 = 往 server/agent/skills 下新增一个含 SKILL.md 的子目录即可，无需改代码。

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SKILLS_DIR = path.join(__dirname, 'agent', 'skills');

// 前端传进来的技能名只允许 [a-z0-9-]（Agent Skills 规范）；目录名遵循同规范
const NAME_RE = /^[a-z0-9-]+$/;

// 极简 frontmatter 解析（只取本模块需要的字段；值支持单行与折叠多行）
function parseFrontmatter(text) {
  const out = { description: '', license: '', metadata: {} };
  const raw = String(text || '');
  if (!/^---\r?\n/.test(raw)) return null;
  const end = raw.indexOf('\n---', 3);
  if (end < 0) return null;
  const block = raw.slice(3, end);
  const lines = block.split(/\r?\n/);
  let currentKey = '';
  const pending = {};
  const flush = () => {
    if (!currentKey) return;
    let v = pending[currentKey] || '';
    if (Array.isArray(v)) v = v.join(' ').trim();
    v = String(v).trim();
    if (currentKey === 'description') out.description = v;
    else if (currentKey === 'license') out.license = v;
    else if (currentKey.startsWith('metadata.')) out.metadata[currentKey.slice('metadata.'.length)] = v;
    else out[currentKey] = v;
  };
  for (const line of lines) {
    if (/^\s*#/.test(line) || line.trim() === '') continue;   // 注释 / 空行
    const m = line.match(/^([\w.-]+):\s*(.*)$/);
    if (m) {
      flush();
      currentKey = m[1].trim();
      pending[currentKey] = m[2] === '' ? [] : [m[2]];
    } else if (currentKey) {
      (pending[currentKey] = pending[currentKey] || []).push(line.trim());
    }
  }
  flush();
  return out;
}

// 单个技能目录 → 目录信息（folder 为子目录名；name 取 SKILL.md frontmatter 的 name，缺失回退目录名）
function scanSkill(folder) {
  const skillFile = path.join(SKILLS_DIR, folder, 'SKILL.md');
  if (!folder || folder === 'node_modules' || folder.startsWith('.') || !NAME_RE.test(folder)) return null;
  if (!fs.existsSync(skillFile)) return null;
  let fm = null;
  try { fm = parseFrontmatter(fs.readFileSync(skillFile, 'utf8')); } catch (_) { fm = null; }
  const name = (fm && fm.name) || folder;
  if (!fm || !NAME_RE.test(name)) return null;   // 无 frontmatter / 非法名 → 不对外暴露
  return {
    name,                       // 技能标识（前端选中 & 传给 /api/agent/chat 的 skills 用）
    folder,                     // 仓库内目录名（additionalSkillPaths 指向它）
    title: (fm && fm.title) || '',
    description: (fm && fm.description) || '',
    license: (fm && fm.license) || '',
    version: (fm && fm.metadata && fm.metadata.version) || '',
    homepage: (fm && fm.metadata && fm.metadata.homepage) || '',
    source: (fm && fm.metadata && fm.metadata.source) || ''
  };
}

// 列出全部可用技能（目录 → 目录信息）
export function listSkills() {
  let folders = [];
  try { folders = fs.readdirSync(SKILLS_DIR, { withFileTypes: true }).map(d => d.name); } catch (_) { folders = []; }
  return folders.map(scanSkill).filter(Boolean);
}

// 名称校验/解析：接受「技能 name（frontmatter）」或「目录 folder」，返回目录信息；非法返回 null
export function resolveSkill(name) {
  const n = String(name || '').trim();
  if (!n || !NAME_RE.test(n)) return null;
  // 1) 目录名命中（folder === n）
  const byFolder = scanSkill(n);
  if (byFolder) return byFolder;
  // 2) frontmatter name 命中（文件夹名 ≠ name 时，如 folder=xiezhen-video / name=kagnet-xiezhen-video）
  for (const s of listSkills()) if (s.name === n) return s;
  return null;
}

// 过滤一批输入名 → 返回有效技能目录信息数组（去重、按给定顺序、仅仓库内存在的）
export function resolveSkills(names) {
  const seen = new Set();
  const out = [];
  for (const n of Array.isArray(names) ? names : []) {
    const s = resolveSkill(n);
    if (s && !seen.has(s.name)) { seen.add(s.name); out.push(s); }
  }
  return out;
}

// 技能目录绝对路径（供 DefaultResourceLoader.additionalSkillPaths；不存在返回 null）
export function skillDirPath(name) {
  const s = resolveSkill(name);
  if (!s) return null;
  const dir = path.join(SKILLS_DIR, s.folder);
  return fs.existsSync(path.join(dir, 'SKILL.md')) ? dir : null;
}

// 读取技能 SKILL.md 全量正文（注入系统提示词；返回 '' 表示读取失败）
export function readSkillMarkdown(name) {
  const s = resolveSkill(name);
  if (!s) return '';
  try { return fs.readFileSync(path.join(SKILLS_DIR, s.folder, 'SKILL.md'), 'utf8'); }
  catch (_) { return ''; }
}

// 列出技能可随需读取的参考文件（{ file, rel }，foot 供系统提示词生成「用 read 工具加载」指引）
export function listSkillReferences(name) {
  const s = resolveSkill(name);
  if (!s) return [];
  const dir = path.join(SKILLS_DIR, s.folder, 'references');
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.md')); } catch (_) { files = []; }
  return files.map(f => ({ file: f, rel: 'references/' + f }));
}
