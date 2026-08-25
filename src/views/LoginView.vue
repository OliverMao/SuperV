<script setup>
import { ref, reactive } from 'vue';
import { useRouter } from 'vue-router';
import {
  NButton, NInput, NIcon, NForm, NFormItem, NTabs, NTabPane
} from 'naive-ui';
import {
  PersonOutline, LockClosedOutline, LogInOutline, SparklesOutline,
  MailOpenOutline, CodeSlashOutline
} from '@vicons/ionicons5';
import { actions } from '../store.js';
import { message } from '../naive.js';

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
</script>

<template>
  <div class="login-page">
    <!-- 氛围底图：径向光斑 + 网格 -->
    <div class="bg">
      <div class="bg-glow glow-1"></div>
      <div class="bg-glow glow-2"></div>
      <div class="bg-grid"></div>
    </div>

    <div class="login-card">
      <div class="brand">
        <div class="brand-logo">
          <n-icon :size="26" color="#38bdf8"><SparklesOutline /></n-icon>
        </div>
        <div class="brand-title">K-Agent · 开始创作</div>
        <div class="brand-sub">登录后开始视频创作</div>
      </div>

      <n-tabs v-model:value="tab" type="line" animated size="medium" class="auth-tabs">
        <n-tab-pane name="login" tab="登录">
          <n-form class="auth-form" @keydown.enter.prevent="submit">
            <n-form-item label="用户名">
              <n-input v-model:value="form.username" placeholder="用户名" size="large">
                <template #prefix><n-icon><PersonOutline /></n-icon></template>
              </n-input>
            </n-form-item>
            <n-form-item label="密码">
              <n-input v-model:value="form.password" type="password" show-password-on="click" placeholder="密码" size="large">
                <template #prefix><n-icon><LockClosedOutline /></n-icon></template>
              </n-input>
            </n-form-item>
            <n-button type="primary" block size="large" :loading="loading" @click="submit">
              <template #icon><n-icon><LogInOutline /></n-icon></template>
              登 录
            </n-button>
          </n-form>
        </n-tab-pane>

        <n-tab-pane name="register" tab="注册">
          <n-form class="auth-form" @keydown.enter.prevent="submit">
            <n-form-item label="用户名">
              <n-input v-model:value="form.username" placeholder="3-20 位字母、数字或下划线" size="large">
                <template #prefix><n-icon><PersonOutline /></n-icon></template>
              </n-input>
            </n-form-item>
            <n-form-item label="昵称（可选）">
              <n-input v-model:value="form.nickname" placeholder="展示昵称，默认同用户名" size="large">
                <template #prefix><n-icon><MailOpenOutline /></n-icon></template>
              </n-input>
            </n-form-item>
            <n-form-item label="密码">
              <n-input v-model:value="form.password" type="password" show-password-on="click" placeholder="至少 6 位" size="large">
                <template #prefix><n-icon><LockClosedOutline /></n-icon></template>
              </n-input>
            </n-form-item>
            <n-form-item label="确认密码">
              <n-input v-model:value="form.confirm" type="password" show-password-on="click" placeholder="再次输入密码" size="large">
                <template #prefix><n-icon><CodeSlashOutline /></n-icon></template>
              </n-input>
            </n-form-item>
            <n-button type="primary" block size="large" :loading="loading" @click="submit">
              <template #icon><n-icon><SparklesOutline /></n-icon></template>
              注 册
            </n-button>
          </n-form>
        </n-tab-pane>
      </n-tabs>

      <div class="login-hint">内置账户：admin / admin123</div>
    </div>
  </div>
</template>

<style scoped>
.login-page {
  position: relative;
  height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  overflow: hidden;
  background: #0a0b0e;
}

/* 氛围背景 */
.bg { position: absolute; inset: 0; overflow: hidden; }
.bg-glow {
  position: absolute; border-radius: 50%; filter: blur(80px); opacity: .5;
}
.glow-1 { width: 480px; height: 480px; top: -140px; left: -120px; background: radial-gradient(circle, rgba(56,189,248,.28), transparent 70%); }
.glow-2 { width: 520px; height: 520px; bottom: -180px; right: -140px; background: radial-gradient(circle, rgba(147,51,234,.22), transparent 70%); }
.bg-grid {
  position: absolute; inset: 0;
  background-image:
    linear-gradient(rgba(255,255,255,.025) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255,255,255,.025) 1px, transparent 1px);
  background-size: 48px 48px;
  mask-image: radial-gradient(70% 60% at 50% 40%, #000 30%, transparent 100%);
}

/* 卡片 */
.login-card {
  position: relative;
  z-index: 1;
  width: 380px;
  max-width: 100%;
  padding: 32px 36px 26px;
  border-radius: 16px;
  background: rgba(22,24,30,.82);
  border: 1px solid rgba(255,255,255,.07);
  box-shadow: 0 24px 64px rgba(0,0,0,.55), 0 4px 18px rgba(0,0,0,.35);
  backdrop-filter: blur(18px);
}

.brand { text-align: center; margin-bottom: 18px; }
.brand-logo {
  width: 52px; height: 52px; margin: 0 auto 12px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 14px;
  background: linear-gradient(135deg, rgba(56,189,248,.22), rgba(147,51,234,.18));
  border: 1px solid rgba(56,189,248,.35);
}
.brand-title { font-size: 17px; font-weight: 700; color: #f2f3f5; }
.brand-sub { font-size: 12px; color: #8a909c; margin-top: 5px; }

.auth-tabs :deep(.n-tabs-nav .n-tabs-tab) { font-size: 14px; }
.auth-form { margin-top: 6px; }
.auth-form :deep(.n-form-item) { margin-bottom: 16px; }

.login-hint {
  margin-top: 18px;
  padding: 9px 12px;
  border-radius: 8px;
  background: rgba(56,189,248,.07);
  border: 1px dashed rgba(56,189,248,.28);
  font-size: 11.5px;
  color: #7fb8d8;
  text-align: center;
}
</style>
