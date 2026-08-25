<script setup>
import { ref, reactive, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import {
  NButton, NInput, NIcon, NTabs, NTabPane
} from 'naive-ui';
import {
  PersonOutline, LockClosedOutline, LogInOutline, SparklesOutline,
  MailOpenOutline, CodeSlashOutline, CloseOutline
} from '@vicons/ionicons5';
import { actions } from '../store.js';
import { message } from '../naive.js';
import leftArt from '../assets/login-left.jpg';

const router = useRouter();
const tab = ref('login');
const loading = ref(false);

const form = reactive({ username: '', nickname: '', password: '', confirm: '' });

async function submit() {
  const u = form.username.trim();
  const p = form.password;
  if (!u || !p) { message.warning('请输入用户名和密码'); return; }

  loading.value = true;
  try {
    if (tab.value === 'login') {
      await actions.login(u, p);
      message.success('登录成功，欢迎回来！');
    } else {
      if (p !== form.confirm) { message.warning('两次输入的密码不一致'); return; }
      if (form.nickname.trim() && form.nickname.trim().length > 20) { message.warning('昵称最多 20 个字符'); return; }
      await actions.register(u, form.nickname.trim(), p);
      message.success('注册成功，已自动登录！');
    }
    router.push('/');
  } catch (err) {
    message.error(err.message);
  } finally {
    loading.value = false;
  }
}

function showPolicy(name) {
  message.info(`《${name}》为平台通用协议（演示样式）`);
}

function goBack() {
  if (window.history.length > 1) router.back();
  else router.push('/');
}

// ---- 左侧背景视频：从后端取压缩版清单，多段顺序循环播放 ----
const bgVideos = ref([]);
const curIdx = ref(0);
const curBg = computed(() => bgVideos.value[curIdx.value] || '');
const hasBg = computed(() => Boolean(curBg.value));
let bgRetries = 0;                 // 列表为空时自动重试，防无限轮询
const BG_MAX_RETRIES = 10;

async function loadBgVideos() {
  if (bgVideos.value.length) return;
  try {
    const r = await fetch('/api/login/videos');
    if (!r.ok) return;
    const d = await r.json();
    bgVideos.value = Array.isArray(d.videos) ? d.videos : [];
    if (bgVideos.value.length === 0) {
      // 后端仍在后台压缩新视频 → 稍后再拉（上限内）
      if (bgRetries++ < BG_MAX_RETRIES) setTimeout(loadBgVideos, 3000);
    } else {
      bgRetries = 0;
    }
  } catch (e) {
    bgVideos.value = [];
    if (bgRetries++ < BG_MAX_RETRIES) setTimeout(loadBgVideos, 5000);
  }
}
function bgSrc(name) {
  return '/api/login/video/' + encodeURIComponent(name);
}
// 一段播完 → 播下一段；播完末尾回到开头（循环）
function nextBg() {
  if (bgVideos.value.length > 1) {
    curIdx.value = (curIdx.value + 1) % bgVideos.value.length;
  }
}

onMounted(loadBgVideos);
</script>

<template>
  <div class="login-page">
    <!-- 左：背景视频视觉区（循环播放压缩版片段；叠加主题色染色层，随山峰主题换肤） -->
    <div class="left-art" :style="{ backgroundImage: hasBg ? 'none' : `url(${leftArt})` }">
      <video
        v-if="hasBg"
        :key="curBg"
        :src="bgSrc(curBg)"
        class="art-video"
        autoplay muted :loop="bgVideos.length <= 1" playsinline preload="auto"
        @ended="nextBg"
      ></video>
      <div class="art-tint"></div>

      <!-- 品牌落款：底部居中版权小字（低调不喧宾夺主） -->
      <div class="art-brand" title="Powered by 棱镜 Agent">
        © 2026 棱镜
      </div>
    </div>

    <!-- 右：深色登录表单区 -->
    <div class="right-panel">
      <button class="close-btn" title="关闭" @click="goBack">
        <n-icon :size="22"><CloseOutline /></n-icon>
      </button>

      <div class="form-wrap">
        <h1 class="title">欢迎登录</h1>

        <n-tabs v-model:value="tab" type="line" animated class="auth-tabs">
          <n-tab-pane name="login" tab="登录">
            <div class="auth-form" @keydown.enter.prevent="submit">
              <n-input v-model:value="form.username" placeholder="请输入用户名" size="large">
                <template #prefix><n-icon><PersonOutline /></n-icon></template>
              </n-input>
              <n-input
                v-model:value="form.password" type="password" show-password-on="click"
                placeholder="请输入密码" size="large"
              >
                <template #prefix><n-icon><LockClosedOutline /></n-icon></template>
              </n-input>
            </div>
          </n-tab-pane>

          <n-tab-pane name="register" tab="注册">
            <div class="auth-form" @keydown.enter.prevent="submit">
              <n-input v-model:value="form.username" placeholder="用户名（3-20 位字母、数字或下划线）" size="large">
                <template #prefix><n-icon><PersonOutline /></n-icon></template>
              </n-input>
              <n-input v-model:value="form.nickname" placeholder="昵称（可选，默认同用户名）" size="large">
                <template #prefix><n-icon><MailOpenOutline /></n-icon></template>
              </n-input>
              <n-input
                v-model:value="form.password" type="password" show-password-on="click"
                placeholder="密码（至少 6 位）" size="large"
              >
                <template #prefix><n-icon><LockClosedOutline /></n-icon></template>
              </n-input>
              <n-input
                v-model:value="form.confirm" type="password" show-password-on="click"
                placeholder="确认密码" size="large"
              >
                <template #prefix><n-icon><CodeSlashOutline /></n-icon></template>
              </n-input>
            </div>
          </n-tab-pane>
        </n-tabs>

        <!-- 协议行 -->
        <p class="agreement">
          登录即代表同意
          <a @click="showPolicy('用户协议')">《用户协议》</a>
          和<a @click="showPolicy('隐私政策')">《隐私政策》</a>
        </p>

        <!-- 主操作按钮 -->
        <n-button class="submit-btn" block :loading="loading" @click="submit">
          <template #icon>
            <n-icon v-if="tab === 'login'"><LogInOutline /></n-icon>
            <n-icon v-else><SparklesOutline /></n-icon>
          </template>
          {{ tab === 'login' ? '登 录' : '注 册' }}
        </n-button>

        <p class="hint">内置账户：admin / admin123</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.login-page {
  display: flex;
  height: 100vh;
  overflow: hidden;
  background: var(--bg);
}

/* ===== 左：背景视频视觉区 ===== */
.left-art {
  position: relative;
  width: 50%;
  height: 100%;
  flex: none;
  overflow: hidden;
  background-size: cover;
  background-position: center;
}
.art-video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  background: #000;
}
/* 主题色染色层：用 --accent-from / --accent-to 以 color 混合取色相，
   使同一张插画自动带上当前山峰主题的色调（Everest 保持蓝调、Fuji 泛粉、K2 暖金/青/紫同理） */
.art-tint {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  mix-blend-mode: color;
  background:
    radial-gradient(120% 90% at 28% 22%, color-mix(in srgb, var(--accent-from) 26%, transparent), transparent 55%),
    radial-gradient(130% 95% at 78% 88%, color-mix(in srgb, var(--accent-to) 24%, transparent), transparent 60%);
}
/* 右侧边缘平滑过渡到深色面板，避免硬切割 */
.left-art::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 2;
  background: linear-gradient(to right, color-mix(in srgb, var(--bg) 0%, transparent) 82%, color-mix(in srgb, var(--bg) 35%, transparent) 96%, var(--bg) 100%);
}
/* 品牌落款：底部居中版权小字（低调不喧宾夺主） */
.art-brand {
  position: absolute;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  z-index: 3;
  font-size: 11px;
  letter-spacing: 0.5px;
  color: var(--text0);
  user-select: none;
  white-space: nowrap;
}

/* ===== 右：登录表单区 ===== */
.right-panel {
  position: relative;
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px 24px;
}

.close-btn {
  position: absolute;
  top: 22px;
  right: 26px;
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid color-mix(in srgb, var(--white) 8%, transparent);
  border-radius: 50%;
  background: color-mix(in srgb, var(--white) 3%, transparent);
  color: var(--text4);
  cursor: pointer;
  transition: all .2s;
}
.close-btn:hover { color: var(--text1); background: color-mix(in srgb, var(--white) 8%, transparent); }

.form-wrap { width: 340px; max-width: 100%; }

.title {
  font-size: 26px;
  font-weight: 700;
  color: var(--text1);
  text-align: center;
  letter-spacing: 1px;
  margin-bottom: 8px;
}

/* 选项卡：选中态白色下划线、白色文字（贴近参考图） */
.auth-tabs :deep(.n-tabs-nav) { justify-content: center; }
.auth-tabs :deep(.n-tabs-nav .n-tabs-nav-scroll-content) { justify-content: center; }
.auth-tabs :deep(.n-tabs-tab) {
  font-size: 15px;
  color: var(--text4);
  padding: 6px 6px;
}
.auth-tabs :deep(.n-tabs-tab.n-tabs-tab--active) { color: var(--text0); }
.auth-tabs :deep(.n-tabs-rail) { margin-top: 10px; }
.auth-tabs :deep(.n-tabs-bar) { background-color: var(--text0); height: 2px; }
.auth-tabs :deep(.n-tabs-pane) { padding-top: 22px; }

.auth-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* 输入框：深灰填充、圆角（参考图输入框样式，主题默认 inputColor 已接近）
   高度/字号由 naive.js Input 主题覆盖的 heightLarge/fontSizeLarge 驱动（内层 --n-height 同步，文本垂直居中），这里只保留圆角 */
.auth-form :deep(.n-input) {
  border-radius: 10px;
}
.auth-form :deep(.n-input .n-input__prefix) {
  margin-right: 6px;
  color: var(--text5);
}

/* 协议行 */
.agreement {
  margin-top: 18px;
  font-size: 12px;
  color: var(--text4);
  text-align: center;
}
.agreement a {
  color: var(--accent);
  text-decoration: none;
  margin: 0 2px;
  cursor: pointer;
}
.agreement a:hover { color: var(--accent-hover); text-decoration: underline; }

/* 主按钮：宽幅深灰圆角、浅灰白文字（参考图底部按钮） */
.submit-btn {
  margin-top: 16px;
}
.submit-btn :deep(.n-button) {
  height: 46px;
  border-radius: 10px;
  background: var(--control);
  color: var(--text1);
  border: 1px solid color-mix(in srgb, var(--white) 6%, transparent);
  font-size: 15px;
  letter-spacing: 4px;
  transition: background .2s;
}
.submit-btn :deep(.n-button:hover) { background: var(--control-hover); }
.submit-btn :deep(.n-button:active) { background: var(--control-pressed); }
.submit-btn :deep(.n-button .n-button__icon) { margin-right: 2px; }

.hint {
  margin-top: 20px;
  font-size: 11.5px;
  color: var(--text5);
  text-align: center;
}

/* 窄屏：隐藏左侧插画，整屏深色居中表单 */
@media (max-width: 860px) {
  .left-art { display: none; }
}
</style>
