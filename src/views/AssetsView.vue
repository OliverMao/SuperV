<script setup>
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { useRouter } from 'vue-router';
import { NButton, NIcon, NInput, NTag, NSpin, NEmpty } from 'naive-ui';
import { RefreshOutline, SearchOutline, PlayOutline, CloseOutline, ReturnUpBackOutline, TrashOutline } from '@vicons/ionicons5';
import { actions } from '../store.js';
import { message } from '../naive.js';
import VideoThumb from '../components/VideoThumb.vue';

const router = useRouter();

const assets = ref([]);      // GET /api/assets → { total, items }
const loading = ref(false);
const errMsg = ref('');
const keyword = ref('');
const detailAsset = ref(null);   // 详情弹窗当前资产
const videoEl = ref(null);

// ---- 数据拉取：后端返回用户生成的全部视频资产（含每条视频的提示词与配置）----
async function load() {
  loading.value = true;
  errMsg.value = '';
  try {
    const resp = await fetch('/api/assets', { method: 'GET' });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    assets.value = (data && Array.isArray(data.items)) ? data.items : [];
  } catch (e) {
    errMsg.value = e.message || '加载失败';
    assets.value = [];
  } finally {
    loading.value = false;
  }
}

// ---- 搜索过滤（标题 / 提示词 / 模式 / 配置 meta）----
const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) return assets.value;
  return assets.value.filter(a =>
    String(a.conversationTitle || '').toLowerCase().includes(kw) ||
    String(a.prompt || '').toLowerCase().includes(kw) ||
    String(a.modeLabel || '').toLowerCase().includes(kw) ||
    String(a.meta || '').toLowerCase().includes(kw) ||
    String((a.config && a.config.resolution) || '').toLowerCase().includes(kw)
  );
});

const MODE_COLOR = {
  'FL2VA': 'info',
  'Ref2VA': 'success'
};
function modeTagColor(a) {
  const dit = String(a.modeLabel || '').startsWith('Ref2VA') ? 'Ref2VA' : 'FL2VA';
  return MODE_COLOR[dit];
}
function sizeOf(a) {
  const c = a.config || {};
  if (c.width && c.height) return `${c.width}×${c.height}`;
  return '';
}
function timeAgo(ts) {
  if (!ts) return '';
  const d = Date.now() - ts;
  const m = Math.floor(d / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return m + ' 分钟前';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' 小时前';
  const day = Math.floor(h / 24);
  if (day < 30) return day + ' 天前';
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}
function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---- 详情弹窗 ----
function openDetail(a) {
  detailAsset.value = a;
  nextTick(() => { if (videoEl.value) videoEl.value.play().catch(() => {}); });
}
function closeDetail() {
  const v = videoEl.value;
  if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
  detailAsset.value = null;
}
function onKey(e) { if (e.key === 'Escape' && detailAsset.value) closeDetail(); }
watch(() => detailAsset.value, (v) => {
  if (v) nextTick(() => { if (videoEl.value) videoEl.value.play().catch(() => {}); });
});

// ---- 删除资产：只删资产记录，保留 mp4 文件，不影响对话内视频播放 ----
function removeAsset(a) {
  if (!a || !a.id) return;
  if (!window.confirm(`删除资产「${a.name || a.conversationTitle || a.id}」？\n只从资产库移除，不影响对应对话内的视频播放。`)) return;
  fetch('/api/assets/' + encodeURIComponent(a.id), { method: 'DELETE' })
    .then(resp => {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      assets.value = assets.value.filter(x => x.id !== a.id);
      if (detailAsset.value && detailAsset.value.id === a.id) closeDetail();
      message.success('已删除资产（对话内视频不受影响）');
    })
    .catch(e => message.error('删除失败: ' + e.message));
}

// ---- 跳回创作页并打开该资产所属对话 ----
function openInCreate(a) {
  if (!a || !a.conversationId) { router.push('/'); return; }
  closeDetail();
  router.push('/');
  actions.openConversation(a.conversationId);
}

onMounted(() => {
  load();
  window.addEventListener('keydown', onKey);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  closeDetail();
});

// 配置展示辅助
const configRows = (a) => {
  const c = a.config || {};
  return [
    { k: '模式', v: a.modeLabel },
    { k: '分辨率', v: sizeOf(a) || (c.resolution || '—') },
    { k: '画幅比例', v: c.aspectRatio || '—' },
    { k: '生成质量', v: c.quality || '—' },
    { k: '推理步数', v: (c.steps != null ? c.steps : '—') + ' 步' },
    { k: '时长', v: (c.duration != null ? c.duration : '—') + ' 秒' },
    { k: '随机种子', v: (c.seed != null && c.seed >= 0) ? c.seed : '随机' },
    { k: 'Flow Shift', v: c.flowShift != null ? c.flowShift : '—' },
    { k: 'Audio Flow Shift', v: c.audioFlowShift != null ? c.audioFlowShift : '—' }
  ].filter(r => r.v && r.v !== '—');
};
</script>

<template>
  <div class="assets">
    <!-- 头部 -->
    <div class="assets-head">
      <div class="ah-left">
        <h2 class="ah-title">我的资产</h2>
        <span class="ah-count">共 {{ assets.length }} 条生成</span>
      </div>
      <div class="ah-right">
        <n-input
          v-model:value="keyword" size="small" round clearable
          placeholder="搜索标题 / 提示词 / 模式…"
          class="ah-search"
        >
          <template #prefix><n-icon :size="14" color="var(--text5)"><SearchOutline /></n-icon></template>
        </n-input>
        <n-button size="small" quaternary round class="ah-refresh" @click="load()" :loading="loading" title="刷新">
          <template #icon><n-icon :size="15"><RefreshOutline /></n-icon></template>
          刷新
        </n-button>
      </div>
    </div>

    <!-- 加载 / 错误 -->
    <div v-if="loading" class="assets-state">
      <n-spin size="large" />
      <div class="st-text">正在加载资产…</div>
    </div>
    <div v-else-if="errMsg" class="assets-state">
      <div class="st-err">⚠️ 加载失败：{{ errMsg }}</div>
      <n-button size="small" type="primary" @click="load()">重试</n-button>
    </div>
    <div v-else-if="!filtered.length" class="assets-state">
      <n-empty v-if="!assets.length" description="还没有生成任何视频，去「开始创作」生成第一条吧" />
      <n-empty v-else description="没有匹配的资产" />
      <n-button v-if="!assets.length" size="small" type="primary" class="st-btn" @click="router.push('/')">
        <template #icon><n-icon><ReturnUpBackOutline /></n-icon></template>
        去创作
      </n-button>
    </div>

    <!-- 资产网格 -->
    <div v-else class="assets-grid">
      <div
        v-for="a in filtered"
        :key="a.id || a.url"
        class="asset-card"
        @click="openDetail(a)"
      >
        <div class="ac-preview">
          <VideoThumb :url="a.url" />
          <span class="ac-play"><n-icon :size="22"><PlayOutline /></n-icon></span>
          <span class="ac-tag"><n-tag size="tiny" round :bordered="false" :type="modeTagColor(a)">{{ a.modeLabel }}</n-tag></span>
          <span class="ac-time">{{ timeAgo(a.createdAt) }}</span>
          <button class="ac-del" title="删除资产（不影响对话内视频）" @click.stop="removeAsset(a)">
            <n-icon :size="13"><TrashOutline /></n-icon>
          </button>
        </div>
        <div class="ac-body">
          <div class="ac-title" :title="a.conversationTitle">{{ a.conversationTitle }}</div>
          <!-- 重点：卡片上即展示该视频的提示词（两行截断，点击弹窗看全文） -->
          <div class="ac-prompt" :title="a.prompt || '暂无提示词'">{{ a.prompt || '（无提示词）' }}</div>
          <div class="ac-chips">
            <n-tag v-if="sizeOf(a)" size="tiny" round :bordered="false" type="default">{{ sizeOf(a) }}</n-tag>
            <n-tag v-if="a.config && a.config.aspectRatio" size="tiny" round :bordered="false" type="default">{{ a.config.aspectRatio }}</n-tag>
            <n-tag v-if="a.config && a.config.steps" size="tiny" round :bordered="false" type="default">{{ a.config.steps }}步</n-tag>
            <n-tag v-if="a.config && a.config.duration" size="tiny" round :bordered="false" type="default">{{ a.config.duration }}s</n-tag>
            <n-tag v-if="a.refs && a.refs.length" size="tiny" round :bordered="false" type="warning">参考×{{ a.refs.length }}</n-tag>
          </div>
        </div>
      </div>
    </div>

    <!-- 详情弹窗：视频 + 完整提示词 + 完整配置 -->
    <div v-if="detailAsset" class="detail-modal" @click.self="closeDetail">
      <div class="detail-box">
        <button class="detail-close" title="关闭 (Esc)" @click="closeDetail">✕</button>
        <div class="detail-cols">
          <!-- 左：播放器 -->
          <div class="dc-media">
            <video ref="videoEl" :src="detailAsset.url" controls playsinline class="dc-video"></video>
            <div class="dc-vmeta">{{ detailAsset.meta }}</div>
          </div>
          <!-- 右：信息 -->
          <div class="dc-info">
            <div class="dc-head">
              <n-tag size="small" round :bordered="false" :type="modeTagColor(detailAsset)">{{ detailAsset.modeLabel }}</n-tag>
              <span class="dc-title">{{ detailAsset.conversationTitle }}</span>
              <span class="dc-date">{{ fmtDate(detailAsset.createdAt) }}</span>
            </div>

            <div class="dc-sec">
              <div class="dc-sec-title">提示词</div>
              <div class="dc-prompt">{{ detailAsset.prompt || '（未记录提示词）' }}</div>
            </div>

            <div class="dc-sec">
              <div class="dc-sec-title">生成配置</div>
              <div class="dc-config">
                <div v-for="r in configRows(detailAsset)" :key="r.k" class="dc-cfg-row">
                  <span class="dc-cfg-k">{{ r.k }}</span>
                  <span class="dc-cfg-v">{{ r.v }}</span>
                </div>
              </div>
            </div>

            <template v-if="detailAsset.refs && detailAsset.refs.length">
              <div class="dc-sec">
                <div class="dc-sec-title">参考资产（{{ detailAsset.refs.length }}）</div>
                <div class="dc-refs">
                  <span v-for="(r, i) in detailAsset.refs" :key="i" class="dc-ref">
                    <n-tag size="tiny" round :bordered="false" type="default">{{ r.kind === 'video' ? '视频' : r.kind === 'audio' ? '音频' : '图像' }}</n-tag>
                    <span class="dc-ref-name" :title="r.name">{{ r.name || '未命名' }}</span>
                  </span>
                </div>
              </div>
            </template>

            <div class="dc-actions">
              <n-button size="small" quaternary round class="dc-del" @click="removeAsset(detailAsset)">
                <template #icon><n-icon><TrashOutline /></n-icon></template>
                删除资产
              </n-button>
              <n-button size="small" quaternary round @click="closeDetail">
                <template #icon><n-icon><CloseOutline /></n-icon></template>
                关闭
              </n-button>
              <n-button size="small" type="primary" round @click="openInCreate(detailAsset)">
                <template #icon><n-icon><ReturnUpBackOutline /></n-icon></template>
                打开到创作页
              </n-button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.assets {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 4px 28px 28px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--scrollbar) transparent;
  max-width: 1200px;
  width: 100%;
  margin: 0 auto;
}

/* 头部 */
.assets-head {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 6px 0 16px;
}
.ah-left { display: flex; align-items: baseline; gap: 10px; }
.ah-title { font-size: 22px; font-weight: 700; color: var(--text1); margin: 0; }
.ah-count { font-size: 12px; color: var(--text5); }
.ah-right { display: flex; align-items: center; gap: 4px; }
.ah-search { width: 220px; }

/* 状态区 */
.assets-state {
  flex: 1;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 14px; padding: 60px 0; min-height: 300px;
}
.st-text { font-size: 13px; color: var(--text4); }
.st-err { font-size: 13px; color: var(--danger); }
.st-btn { margin-top: 4px; }

/* 网格 */
.assets-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(248px, 1fr));
  gap: 14px;
  padding-bottom: 8px;
}
.asset-card {
  background: var(--surface3);
  border: 1px solid var(--border-soft);
  border-radius: 14px;
  overflow: hidden;
  cursor: pointer;
  transition: transform .15s, border-color .15s, box-shadow .15s;
}
.asset-card:hover {
  transform: translateY(-2px);
  border-color: var(--accent);
  box-shadow: 0 10px 26px color-mix(in srgb, var(--black) 45%, transparent);
}

.ac-preview {
  position: relative;
  aspect-ratio: 16 / 9;
  background: var(--black);
}
.ac-preview video {
  width: 100%; height: 100%;
  object-fit: cover; display: block;
}
.ac-preview :deep(.vthumb) { width: 100%; height: 100%; object-fit: cover; }
.ac-play {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  width: 42px; height: 42px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 50%;
  background: color-mix(in srgb, var(--black) 55%, transparent); color: var(--white);
  border: 1px solid color-mix(in srgb, var(--white) 25%, transparent);
  opacity: 0; transition: opacity .15s;
}
.asset-card:hover .ac-play { opacity: 1; }
.ac-tag { position: absolute; left: 8px; top: 8px; }
.ac-time {
  position: absolute; right: 8px; bottom: 8px;
  font-size: 10px; color: var(--text2);
  background: color-mix(in srgb, var(--black) 50%, transparent);
  padding: 2px 7px; border-radius: 99px;
}
.ac-del {
  position: absolute; top: 6px; right: 6px;
  width: 24px; height: 24px;
  display: flex; align-items: center; justify-content: center;
  border: none; border-radius: 7px;
  background: color-mix(in srgb, var(--black) 55%, transparent); color: var(--text1);
  cursor: pointer; opacity: 0; transition: opacity .15s, background .15s;
}
.asset-card:hover .ac-del { opacity: 1; }
.ac-del:hover { background: var(--danger-strong); }

.ac-body { padding: 10px 12px 12px; display: flex; flex-direction: column; gap: 7px; }
.ac-title {
  font-size: 13px; font-weight: 600; color: var(--text1);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.ac-prompt {
  font-size: 11px; line-height: 1.55; color: var(--text4);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 34px;
}
.ac-chips {
  display: flex; flex-wrap: wrap; gap: 5px;
  padding-top: 2px; border-top: 1px solid var(--border-inner);
}
.ac-chips :deep(.n-tag) { --n-font-size: 10px; }

/* 详情弹窗 */
.detail-modal {
  position: fixed; inset: 0; z-index: 1000;
  background: color-mix(in srgb, var(--black) 80%, transparent);
  display: flex; align-items: center; justify-content: center;
  padding: 24px;
}
.detail-box {
  position: relative;
  width: min(1080px, 96vw);
  max-height: 90vh;
  background: var(--surface3);
  border: 1px solid var(--border);
  border-radius: 16px;
  overflow: hidden;
}
.detail-close {
  position: absolute; top: 12px; right: 12px; z-index: 5;
  width: 30px; height: 30px;
  border: none; border-radius: 8px;
  background: color-mix(in srgb, var(--white) 12%, transparent); color: var(--white);
  font-size: 14px; cursor: pointer;
}
.detail-close:hover { background: color-mix(in srgb, var(--white) 26%, transparent); }
.detail-cols {
  display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
  max-height: 90vh;
}
.dc-media {
  min-height: 0;
  display: flex; flex-direction: column;
  background: var(--black);
}
.dc-video {
  width: 100%;
  max-height: 100%;
  flex: 1;
  min-height: 0;
  object-fit: contain;
  background: var(--black);
  display: block;
}
.dc-vmeta {
  flex: 0 0 auto;
  padding: 8px 12px;
  font-size: 11px; color: var(--text4);
  border-top: 1px solid var(--border-inner);
}
.dc-info {
  min-height: 0; overflow-y: auto;
  padding: 18px 18px 16px;
  display: flex; flex-direction: column; gap: 16px;
  scrollbar-width: thin; scrollbar-color: var(--scrollbar) transparent;
}
.dc-head { display: flex; flex-direction: column; gap: 6px; }
.dc-title { font-size: 16px; font-weight: 700; color: var(--text1); word-break: break-word; }
.dc-date { font-size: 11px; color: var(--text5); }

.dc-sec { display: flex; flex-direction: column; gap: 8px; }
.dc-sec-title {
  font-size: 12px; font-weight: 600; color: var(--text4);
  padding-bottom: 6px; border-bottom: 1px solid var(--border-inner);
}
.dc-prompt {
  font-size: 13px; line-height: 1.65; color: var(--text2);
  max-height: 140px; overflow-y: auto;
  background: var(--bg-deep);
  border: 1px solid var(--border-soft); border-radius: 10px;
  padding: 10px 12px;
  word-break: break-word;
  scrollbar-width: thin;
}
.dc-config {
  background: var(--bg-deep);
  border: 1px solid var(--border-soft); border-radius: 10px;
  overflow: hidden;
}
.dc-cfg-row {
  display: flex; align-items: center; gap: 10px;
  padding: 7px 12px; font-size: 12px;
  border-bottom: 1px solid var(--surface-hover);
}
.dc-cfg-row:last-child { border-bottom: none; }
.dc-cfg-k { flex: 0 0 92px; color: var(--text4); }
.dc-cfg-v { color: var(--text2); font-variant-numeric: tabular-nums; }

.dc-refs { display: flex; flex-direction: column; gap: 6px; }
.dc-ref { display: flex; align-items: center; gap: 8px; }
.dc-ref-name {
  font-size: 12px; color: var(--text3);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 200px;
}

.dc-actions {
  display: flex; align-items: center; gap: 10px;
  padding-top: 4px;
}
.dc-del { color: var(--danger) !important; }
.dc-del:hover { background: var(--danger-bg) !important; }
.dc-actions .n-button:first-child { margin-left: 0; }
.dc-del { margin-left: auto; }

@media (max-width: 760px) {
  .detail-cols { grid-template-columns: 1fr; }
  .assets { padding: 4px 16px 20px; }
  .assets-head { flex-direction: column; align-items: flex-start; }
  .ah-right { width: 100%; }
  .ah-search { flex: 1; }
}
</style>
