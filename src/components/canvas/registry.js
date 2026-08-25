/**
 * 画布节点「自动注册表」：通过 import.meta.glob 扫描 nodes 目录下各 index.js 自动收集全部节点定义。
 * 每个 index.js 默认导出：{ id, order, meta, inputs, outputs, link, data, view, inspector }
 */
const modules = import.meta.glob('./nodes/*/index.js', { eager: true });

const defs = [];
for (const key in modules) {
  const m = modules[key].default;
  if (Array.isArray(m)) defs.push(...m);
  else if (m) defs.push(m);
}
defs.sort((a, b) => (a.order || 0) - (b.order || 0));

export const NODES = Object.fromEntries(defs.map(d => [d.id, d]));
export const ORDER = defs.map(d => d.id);
export const METAS = Object.fromEntries(defs.map(d => [d.id, d.meta]));
export const PORTS = Object.fromEntries(defs.map(d => [d.id, { inputs: d.inputs || [], outputs: d.outputs || [] }]));
export const LINKS = defs.reduce((acc, d) => ({ ...acc, ...(d.link || {}) }), {});
export const NODE_VIEWS = Object.fromEntries(defs.map(d => [d.id, d.view]));
export const INSPECTORS = Object.fromEntries(defs.map(d => [d.id, d.inspector || null]));

// 组件库系列分组：每个节点声明 group（basic 基础 / pro 增强），默认 basic
export const SERIES_LABEL = { basic: '基础组件', pro: '增强组件' };
export const SERIES = ['basic', 'pro']
  .map(key => ({ key, title: SERIES_LABEL[key], items: defs.filter(d => (d.group || 'basic') === key).map(d => d.id) }))
  .filter(g => g.items.length);
export const GROUP_OF = Object.fromEntries(defs.map(d => [d.id, d.group || 'basic']));

export function defaultData(id) {
  const d = NODES[id];
  if (!d) return {};
  return typeof d.data === 'function' ? d.data() : (d.data || {});
}
