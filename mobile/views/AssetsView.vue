<script setup>
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { useRouter } from 'vue-router';
import { NButton, NIcon, NInput, NTag, NSpin, NEmpty } from 'naive-ui';
import { RefreshOutline, SearchOutline, PlayOutline, CloseOutline, ReturnUpBackOutline, TrashOutline } from '@vicons/ionicons5';
import { actions, state } from '../../src/store.js';
import { message } from '../../src/naive.js';
import VideoThumb from '../../src/components/VideoThumb.vue';

const router = useRouter();

const assets = ref([]);       // GET /api/assets → { total, items }
const loading = ref(false);
const errMsg = ref('');
const keyword = ref('');
const detailAsset = ref(null);
const videoEl = ref(null);

// ---- 数据拉取：后端返回当前登录用户的全部视频资产 ----
async function load() {
  loading.value = true;
  errMsg.value = '';
  try {
    const resp = await fetch('/api/assets', {
      method: 'GET',
      headers: { authorization: 'Bearer ' + state.token }
    });
    if (resp.status === 401) { router.replace('/login'); throw new Error('未登录'); }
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
const matchKw = (a, kw) =>
  String(a.conversationTitle || '').toLowerCase().includes(kw) ||
  String(a.prompt || '').toLowerCase().includes(kw) ||
  String(a.modeLabel || '').toLowerCase().includes(kw) ||
  String(a.meta || '').toLowerCase().includes(kw) ||
  String((a.config && a.config.resolution) || '').toLowerCase().includes(kw);

const list = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  const arr = kw ? assets.value.filter(a => matchKw(a, kw)) : assets.value.slice();
  arr.sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0));   // 最新在前
  return arr;
});

const MODE_COLOR = { 'FL2VA': 'info', 'Ref2VA': 'success' };
function modeTagColor(a) {
  return MODE_COLOR[String(a.modeLabel || '').startsWith('Ref2VA') ? 'Ref2VA' : 'FL2VA'] || 'default';
}
function sizeOf(a) {
  const c = a.config || {};
  return (c.width && c.height) ? `${c.width}×${c.height}` : '';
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

// ---- 详情：打开 / 关闭 ----
function openDetail(a) {
  detailAsset.value = a;
  nextTick(() => { if (videoEl.value) videoEl.value.play().catch(() => {}); });
}
function closeDetail() {
  const v = videoEl.value;
  if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
  detailAsset.value = null;
}
watch(() => detailAsset.value, (v) => {
  if (v) nextTick(() => { if (videoEl.value) videoEl.value.play().catch(() => {}); });
});

// ---- 删除资产：只删资产记录，保留 mp4 文件 ----
function removeAsset(a) {
  if (!a || !a.id) return;
  if (!window.confirm(`删除资产「${a.name || a.conversationTitle || a.id}」？\n只从资产库移除，不影响对应对话内的视频播放。`)) return;
  fetch('/api/assets/' + encodeURIComponent(a.id), {
    method: 'DELETE',
    headers: { authorization: 'Bearer ' + state.token }
  })
    .then(resp => {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      assets.value = assets.value.filter(x => x.id !== a.id);
      if (detailAsset.value && detailAsset.value.id === a.id) closeDetail();
      message.success('已删除资产');
    })
    .catch(e => message.error('删除失败: ' + e.message));
}

// ---- 打开到对话页并复原该资产所属对话 ----
function openInCreate(a) {
  if (!a || !a.conversationId) { router.push('/'); return; }
  closeDetail();
  router.push('/');
  actions.openConversation(a.conversationId);
}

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

onMounted(() => { load(); });
onBeforeUnmount(() => { closeDetail(); });
</script>

<template>
  <div class="assets">
    <!-- 搜索 + 刷新（标题在 mobile/Shell.vue 顶栏） -->
    <div class="as-search">
      <n-input v-model:value="keyword" size="small" round clearable placeholder="搜索标题 / 提示词 / 模式…">
        <template #prefix><n-icon :size="14" color="var(--text5)"><SearchOutline /></n-icon></template>
      </n-input>
      <n-button quaternary circle size="small" class="as-refresh" @click="load()" :loading="loading" title="刷新">
        <template #icon><n-icon :size="16"><RefreshOutline /></n-icon></template>
      </n-button>
    </div>

    <!-- 加载 / 错误 / 空 -->
    <div v-if="loading" class="as-state">
      <n-spin size="large" />
      <span class="st-text">正在加载资产…</span>
    </div>
    <div v-else-if="errMsg" class="as-state">
      <span class="st-err">⚠️ {{ errMsg }}</span>
      <n-button size="small" type="primary" @click="load()">重试</n-button>
    </div>
    <div v-else-if="!list.length" class="as-state">
      <n-empty :description="assets.length ? '没有匹配的资产' : '还没有生成任何视频，去「对话」页生成第一条吧'" />
      <n-button v-if="!assets.length" size="small" type="primary" @click="router.push('/')">去对话创作</n-button>
    </div>

    <!-- 资产网格 -->
    <div v-else class="as-grid">
      <div
        v-for="(a, i) in list"
        :key="a.id || a.url"
        class="asset-card"
        :style="{ animationDelay: (i * 30) + 'ms' }"
        @click="openDetail(a)"
      >
        <div class="ac-preview">
          <VideoThumb :url="a.url" />
          <span class="ac-play"><n-icon :size="18"><PlayOutline /></n-icon></span>
          <span class="ac-time">{{ timeAgo(a.createdAt) }}</span>
          <button class="ac-del" title="删除资产" @click.stop="removeAsset(a)">
            <n-icon :size="12"><TrashOutline /></n-icon>
          </button>
          <span v-if="sizeOf(a)" class="ac-size">{{ sizeOf(a) }}</span>
        </div>
        <div class="ac-body">
          <div class="ac-title" :title="a.conversationTitle">{{ a.conversationTitle || '未分类' }}</div>
          <div class="ac-prompt" :title="a.prompt || '暂无提示词'">{{ a.prompt || '（无提示词）' }}</div>
          <div class="ac-chips">
            <n-tag v-if="a.modeLabel" size="tiny" round :bordered="false" :type="modeTagColor(a)">{{ a.modeLabel }}</n-tag>
            <n-tag v-if="a.config && a.config.duration" size="tiny" round :bordered="false" type="default">{{ a.config.duration }}s</n-tag>
          </div>
        </div>
      </div>
    </div>

    <!-- 详情（底部弹出） -->
    <div v-if="detailAsset" class="detail-mask" @click.self="closeDetail">
      <div class="detail-sheet">
        <div class="ds-grip"></div>
        <div class="ds-media">
          <video ref="videoEl" :src="detailAsset.url" controls playsinline class="ds-video"></video>
          <div class="ds-vmeta">{{ detailAsset.meta }}</div>
        </div>
        <div class="ds-info">
          <div class="ds-head">
            <n-tag size="small" round :bordered="false" :type="modeTagColor(detailAsset)">{{ detailAsset.modeLabel }}</n-tag>
            <span class="ds-title">{{ detailAsset.conversationTitle }}</span>
            <span class="ds-date">{{ fmtDate(detailAsset.createdAt) }}</span>
          </div>

          <div class="ds-sec">
            <div class="ds-sec-title">提示词</div>
            <div class="ds-prompt">{{ detailAsset.prompt || '（未记录提示词）' }}</div>
          </div>

          <div class="ds-sec">
            <div class="ds-sec-title">生成配置</div>
            <div class="ds-config">
              <div v-for="r in configRows(detailAsset)" :key="r.k" class="ds-cfg-row">
                <span class="ds-cfg-k">{{ r.k }}</span>
                <span class="ds-cfg-v">{{ r.v }}</span>
              </div>
            </div>
          </div>

          <template v-if="detailAsset.refs && detailAsset.refs.length">
            <div class="ds-sec">
              <div class="ds-sec-title">参考资产（{{ detailAsset.refs.length }}）</div>
              <div class="ds-refs">
                <span v-for="(r, i) in detailAsset.refs" :key="i" class="ds-ref">
                  <n-tag size="tiny" round :bordered="false" type="default">{{ r.kind === 'video' ? '视频' : r.kind === 'audio' ? '音频' : '图像' }}</n-tag>
                  <span class="ds-ref-name">{{ r.name || '未命名' }}</span>
                </span>
              </div>
            </div>
          </template>

          <div class="ds-actions">
            <n-button size="tiny" quaternary class="ds-del" @click="removeAsset(detailAsset)">
              <template #icon><n-icon :size="14"><TrashOutline /></n-icon></template>
              删除
            </n-button>
          <div class="ds-opts">
            <n-button size="tiny" quaternary @click="closeDetail">
              <template #icon><n-icon :size="14"><CloseOutline /></n-icon></template>
              关闭
            </n-button>
            <n-button size="tiny" type="primary" round @click="openInCreate(detailAsset)">
              <template #icon><n-icon :size="14"><ReturnUpBackOutline /></n-icon></template>
              打开到对话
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
  flex: 1; min-height: 0;
  display: flex; flex-direction: column;
  background: var(--bg);
  overflow-y: auto;
}
/* 搜索 + 刷新 */
.as-search {
  flex: 0 0 auto;
  display: flex; align-items: center; gap: 4px;
  padding: 10px 14px 4px;
}

/* 状态 */
.as-state {
  flex: 1; min-height: 240px;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 14px;
}
.st-text { font-size: 12.5px; color: var(--text4); }
.st-err { font-size: 12.5px; color: var(--danger); }

/* 网格 */
.as-grid {
  flex: 1; min-height: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding: 12px 12px calc(14px + env(safe-area-inset-bottom, 0px));
  align-content: start;
}
.asset-card {
  background: var(--surface3);
  border: 1px solid var(--border-soft);
  border-radius: 12px;
  overflow: hidden;
  cursor: pointer;
  display: flex; flex-direction: column;
  animation: cardIn .35s cubic-bezier(.2,.7,.3,1) both;
}
@keyframes cardIn {
  from { opacity: 0; transform: translateY(8px); }
  to   { opacity: 1; transform: translateY(0); }
}
.ac-preview {
  position: relative;
  aspect-ratio: 16 / 9;
  background: var(--black);
  flex: none;
}
.ac-preview :deep(.vthumb) { width: 100%; height: 100%; object-fit: cover; }
.ac-play {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  width: 34px; height: 34px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 50%;
  background: color-mix(in srgb, var(--black) 50%, transparent); color: var(--white);
  border: 1px solid color-mix(in srgb, var(--white) 22%, transparent);
}
.ac-time {
  position: absolute; right: 6px; bottom: 6px;
  font-size: 10px; color: var(--text2);
  background: color-mix(in srgb, var(--black) 50%, transparent);
  padding: 2px 6px; border-radius: 99px;
}
.ac-size {
  position: absolute; left: 6px; top: 6px;
  font-size: 9.5px; font-weight: 600; color: var(--text2);
  background: color-mix(in srgb, var(--black) 50%, transparent);
  padding: 2px 6px; border-radius: 99px;
}
.ac-del {
  position: absolute; top: 6px; right: 6px;
  width: 24px; height: 24px;
  display: flex; align-items: center; justify-content: center;
  border: none; border-radius: 7px;
  background: color-mix(in srgb, var(--black) 55%, transparent); color: var(--text1);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.ac-del:hover { background: var(--danger-strong); }
.ac-body { padding: 8px 9px 9px; display: flex; flex-direction: column; gap: 5px; }
.ac-title {
  font-size: 12px; font-weight: 600; color: var(--text1);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.ac-prompt {
  font-size: 10.5px; line-height: 1.5; color: var(--text4);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 31px;
}
.ac-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.ac-chips :deep(.n-tag) { --n-font-size: 10px; }

/* 详情底部弹出 */
.detail-mask {
  position: fixed; inset: 0; z-index: 1000;
  background: color-mix(in srgb, var(--black) 78%, transparent);
  display: flex; align-items: flex-end;
}
.detail-sheet {
  width: 100%;
  max-height: 92vh;
  background: var(--surface3);
  border-top: 1px solid var(--border);
  border-radius: 16px 16px 0 0;
  overflow-y: auto;
  padding-bottom: env(safe-area-inset-bottom, 0px);
}
.ds-grip {
  width: 40px; height: 4px; margin: 8px auto 2px;
  background: var(--border); border-radius: 99px;
}
.ds-media { background: var(--black); }
.ds-video { width: 100%; max-height: 46vh; object-fit: contain; display: block; background: var(--black); }
.ds-vmeta {
  padding: 7px 12px; font-size: 10.5px; color: var(--text4);
  border-top: 1px solid var(--border-inner);
}
.ds-info { padding: 12px 14px 18px; display: flex; flex-direction: column; gap: 14px; }
.ds-head { display: flex; flex-direction: column; align-items: flex-start; gap: 5px; }
.ds-title { font-size: 15px; font-weight: 700; color: var(--text1); word-break: break-word; }
.ds-date { font-size: 10.5px; color: var(--text5); }
.ds-sec { display: flex; flex-direction: column; gap: 7px; }
.ds-sec-title { font-size: 11.5px; font-weight: 600; color: var(--text4); padding-bottom: 5px; border-bottom: 1px solid var(--border-inner); }
.ds-prompt {
  font-size: 12.5px; line-height: 1.65; color: var(--text2);
  max-height: 120px; overflow-y: auto;
  background: var(--bg-deep); border: 1px solid var(--border-soft); border-radius: 10px;
  padding: 9px 11px; word-break: break-word;
}
.ds-config { background: var(--bg-deep); border: 1px solid var(--border-soft); border-radius: 10px; overflow: hidden; }
.ds-cfg-row {
  display: flex; align-items: center; gap: 10px;
  padding: 6px 11px; font-size: 12px;
  border-bottom: 1px solid var(--surface-hover);
}
.ds-cfg-row:last-child { border-bottom: none; }
.ds-cfg-k { flex: 0 0 92px; color: var(--text4); }
.ds-cfg-v { color: var(--text2); font-variant-numeric: tabular-nums; }
.ds-refs { display: flex; flex-wrap: wrap; gap: 6px; }
.ds-ref {
  display: inline-flex; align-items: center; gap: 6px;
  background: var(--surface2); border: 1px solid var(--border-soft); border-radius: 8px;
  padding: 4px 8px;
}
.ds-ref-name { font-size: 11.5px; color: var(--text3); max-width: 120px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ds-actions { display: flex; align-items: center; gap: 8px; padding-top: 2px; }
.ds-opts { flex: 1; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ds-del { color: var(--danger) !important; }
.ds-del:hover { background: var(--danger-bg) !important; }
</style>
