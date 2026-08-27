# 构建画布组件指南

画布节点系统采用**按文件夹自动注册**:`registry.js` 用 `import.meta.glob` 扫描
`nodes/*/index.js`,自动收集元数据、端口、连线规则、默认数据、正文组件、属性面板。
**新增一个组件:只要新建一个文件夹 + 3 个文件,零注册代码、不用改任何现有文件。**

---

## 1. 目录结构

```
src/components/canvas/
  registry.js     # 自动注册表(别动)
  index.js        # 导出入口(别动)
  insp/           # 属性面板通用原语:InspSection / InspGrid / InspField / InspHint / InspLinks
  nodes/
    <你的节点文件夹>/        # 文件夹名随意,以 index.js 内 id 为准
      index.js             # ★ 节点定义(必写)
      NodeView.vue          # ★ 节点正文(画布里的外观/编辑)
      Inspector.vue         #  属性面板(可选,不写则面板只显示标题+删除)
```

---

## 2. 一个完整可复制的 index.js

```js
import { SparklesOutline } from '@vicons/ionicons5';   // 图标:从 @vicons/ionicons5 引入
import NodeView from './NodeView.vue';
import Inspector from './Inspector.vue';               // 无属性面板时删此行

export default {
  id: 'yourtype',            // ★ 类型唯一 id(持久化/连线/模板都用它,字母数字下划线)
  group: 'pro',              // 组件库系列:basic=基础组件 / pro=增强组件(默认 basic)
  order: 35,                 // 该系列内的排序

  meta: {
    label: '你的组件',         // 组件库/节点标题/属性面板标题
    icon: SparklesOutline,    // 组件库图标
    tag: '处理',              // 语义标签(暂只作展示)
    desc: '一句话说明',        // 组件库描述
    w: 260, h: 180            // ★ 默认尺寸(新建即带,之后右下角圆弧把手可调)
  },

  inputs:  [{ key: 'in',  label: '输入' }],   // 左端端口
  outputs: [{ key: 'out', label: '输出' }],   // 右端端口(留 [] 表示无)

  link: { 'yourtype.out': ['generate.image', 'othertype.xx'] },   // 出边允许连到哪些'目标id.目标端口'
  data: () => ({ text: '' }),      // ★ 该节点的初始数据(会被持久化,别放 File 这类不可序列化对象)

  view: NodeView,                  // 正文组件
  inspector: Inspector              // 属性面板组件(可选)
};
```

> 连线规则注意:一条有向边由「源节点声明自己输出能连谁」决定(target 只要求该类型存在且端口匹配)。
> 想接入「视频生成」图像输入,就在源节点 link 里写 `['generate.image']`。

---

## 3. NodeView.vue(节点正文)

- 通过 `props.node` **直接读写**节点数据,不要拷贝、不要 v-model 到临时量。
- 文件类操作(选文件/删文件):`emit('pick', files)` / `emit('remove', index)`,
  画布自动处理 blob 预览、上传 `/api/refs` 拿 id、持久化。
- 样式只用主题令牌(`var(--token)` / `color-mix(...)`),**禁止硬编码颜色**。

### 3a. 普通参数类节点模板(如尺寸/色彩调整)

```vue
<script setup>
import { NInputNumber } from 'naive-ui';

defineProps({ node: { type: Object, required: true } });
</script>

<template>
  <div class="x-body">
    <span class="x-row">
      <em>缩放</em>
      <n-input-number v-model:value="node.data.factor" :min="0.1" :max="4" :step="0.1" size="small" />
    </span>
  </div>
</template>

<style scoped>
.x-row { display: flex; align-items: center; gap: 6px; }
.x-row em { font-style: normal; font-size: 10.5px; color: var(--text5); }
</style>
```

### 3b. 文件参考类节点模板(image/video/audio 参考现有的 `input-image/NodeView.vue`)

```vue
<script setup>
import { NIcon } from 'naive-ui';
import { ImageOutline, AddOutline, CloseOutline } from '@vicons/ionicons5';

const emit = defineEmits(['pick', 'remove']);
defineProps({ node: { type: Object, required: true } });

function onPick(e) { emit('pick', e.target.files); e.target.value = ''; }
</script>

<template>
  <label class="x-drop">
    <input type="file" :accept="node.accept || 'image/*'" multiple class="x-input" @change="onPick" />
    <template v-if="node.data.files.length">
      <img v-if="node.data.files[0].url" :src="node.data.files[0].url" class="x-img" alt="" />
      <span class="x-del" @click.stop="emit('remove', 0)"><n-icon :size="9"><CloseOutline /></n-icon></span>
    </template>
    <span v-else class="x-empty"><n-icon :size="18"><ImageOutline /></n-icon> 点击添加</span>
  </label>
</template>

<style scoped>
.x-drop { position: relative; display: flex; ... cursor: pointer; }
.x-input { display: none; }
.x-img { width: 100%; object-fit: contain; background: var(--black); border-radius: 8px; }
.x-del { position: absolute; top: 4px; right: 4px; ... }
.x-empty { display: flex; align-items: center; gap: 7px; color: var(--text5); }
</style>
```

---

## 4. Inspector.vue(属性面板,可选)

用 `insp/` 原语拼装,接收 `{ node, ports, portOn }`,文件类还要 `emit('pick'/'remove')`。

```vue
<script setup>
import { NInputNumber } from 'naive-ui';
import InspSection from '../../insp/InspSection.vue';
import InspGrid from '../../insp/InspGrid.vue';
import InspField from '../../insp/InspField.vue';
import InspHint from '../../insp/InspHint.vue';
import InspLinks from '../../insp/InspLinks.vue';

defineProps({
  node:   { type: Object, required: true },
  ports:  { type: Object, required: true },
  portOn: { type: Function, required: true }
});
const emit = defineEmits(['pick', 'remove']);
</script>

<template>
  <InspSection title="参数">
    <InspGrid>
      <InspField label="缩放">
        <n-input-number v-model:value="node.data.factor" :min="0.1" :max="4" :step="0.1" size="small" />
      </InspField>
    </InspGrid>
    <InspHint>说明文字</InspHint>
  </InspSection>
  <InspSection title="接线">
    <InspLinks :node="node" :ports="ports" :port-on="portOn" />
  </InspSection>
</template>
```

> 面板顶部「标题 / 删除」由画布统一提供,不用重复;接线清单用 `InspLinks` 自动列出全部端口及连接状态。

---

## 5. 参与「运行工作流」

- **文件输入类**:`data.files` 数组由画布统一管理,上传/持久化全自动;从你的端口连到「视频生成」对应端口即可。
- **处理类(链式)**:运行时会沿输入端口**递归回溯**到源头文件节点(`gatherKindFiles`)——
  比如 图像参考 → 尺寸调整 → 视频生成 会自动取到源图。你只需声明好 `inputs`。
- **要给请求加参**:在 `CanvasView.runWorkflow` 的 `payload` / `extra_params` 中按你的 `node.data` 补一段(需要时找我带路)。

---

## 6. 系列分组

组件库按 `index.js` 的 `group` 分两系列显示:
- `basic` → **基础组件**(文本/图像·视频·音频参考/视频生成/输出)
- `pro` → **增强组件**(尺寸调整/色彩调整)

新增组件写 `group: 'pro'` 自动归入增强系列(不写默认 basic)。

---

## 7. 验收(交付前必跑)

```bash
npm run build

# 色彩规范第 6 节扫描:硬编码色值只允许出现在 src/styles/theme.js
grep -rniE "#[0-9a-f]{3,8}\b|rgba?\s*\(|hsl\s*\(" src \
  --include="*.vue" --include="*.js" --include="*.css" | grep -v "src/styles/theme.js"
```
- 以上扫描应为空(组件里只用 `var(--token)` / `color-mix`)。
- 若需新令牌 → 去 `src/styles/theme.js` 对应分组添加(禁在组件里硬编码)。

---

## 8. 现有节点参考清单

| 系列 | 类型 | 参考文件 |
|------|------|----------|
| 基础 | prompt(文本) | `nodes/input-text/` |
| 基础 | image / video / audio | `nodes/input-image/`(三者共用) |
| 基础 | generate(视频生成) | `nodes/process-generate/` |
| 基础 | output(输出) | `nodes/output/` |
| 增强 | resize(尺寸调整) | `nodes/process-resize/` |
| 增强 | color(色彩调整) | `nodes/process-color/` |
| 增强 | depth(深度视频) | `nodes/process-depth/` |

> **深度视频节点**（`process-depth`，增强系列）：参考视频 → **灰度深度视频**（速度优先）。
> 走后端异步工具接口 `/api/depth/*`（详见 `server/depthvideo.js` 与本地 DA3 服务 `server/DA3/`）。
> 节点正文「预处理」：先探 DA3 /health（2.5s 超时）——
> · **在线** → DA3 **快速深度模式**：只跑逐 chunk 前向 + 逐帧 depth 落盘（砍点对齐/回环/点云/位姿），
>    并把逐帧深度归一化为**灰度深度视频** output.mp4（帧率=抽帧帧率，时长与输入一致）；
> · **离线/失败** → 瞬时直通：直接把参考视频登记为结果，秒级完成、不阻塞工作流。
> 完成后用 xgplayer（与「视频参考」组件一致）在节点上直接播放查看；之后 `runWorkflow` 若节点已处理完成
> （`status=done` + 有效 `resultUrl` + 已登记参考）则直接复用缓存，不再重复等待。
> 输出视频自动写入节点 `data.files`（kind=video）；若再接「视频生成·视频」端口，即作为**引导参考**参与后续生成。
> 「视频参考→深度视频」连线由 `input-video` 节点的 link 放行。

照着最接近你需求的现有节点复制一份,改 `id/meta/ports/link/data` 与正文/面板,最快。
