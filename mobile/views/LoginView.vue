<script setup>
import { ref, reactive } from 'vue';
import { useRouter } from 'vue-router';
import { NButton, NInput, NIcon } from 'naive-ui';
import { PersonOutline, LockClosedOutline, SparklesOutline } from '@vicons/ionicons5';
import { actions } from '../../src/store.js';
import { message } from '../../src/naive.js';

const router = useRouter();
const tab = ref('login');       // login | register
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
      message.success('登录成功');
    } else {
      if (p !== form.confirm) { message.warning('两次输入的密码不一致'); return; }
      await actions.register(u, form.nickname.trim(), p);
      message.success('注册成功，已自动登录');
    }
    router.push('/');
  } catch (err) {
    message.error(err && err.message ? err.message : '操作失败');
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="mlogin">
    <div class="mlogo">
      <n-icon :size="34" color="var(--accent)"><SparklesOutline /></n-icon>
      <b>棱镜 AI</b>
    </div>

    <div class="mtabs">
      <span :class="{ on: tab === 'login' }" @click="tab = 'login'">登录</span>
      <span :class="{ on: tab === 'register' }" @click="tab = 'register'">注册</span>
    </div>

    <div class="mform">
      <n-input v-model:value="form.username" size="large" placeholder="用户名" clearable>
        <template #prefix><n-icon :size="16" color="var(--text5)"><PersonOutline /></n-icon></template>
      </n-input>
      <n-input v-if="tab === 'register'" v-model:value="form.nickname" size="large" placeholder="昵称（可选）" clearable />
      <n-input v-model:value="form.password" size="large" type="password" placeholder="密码" show-password-on="click">
        <template #prefix><n-icon :size="16" color="var(--text5)"><LockClosedOutline /></n-icon></template>
      </n-input>
      <n-input v-if="tab === 'register'" v-model:value="form.confirm" size="large" type="password" placeholder="确认密码" show-password-on="click" />

      <n-button size="large" type="primary" block :loading="loading" @click="submit">
        {{ tab === 'login' ? '登 录' : '注 册' }}
      </n-button>
    </div>

    <p class="mfoot">手机版 · 支持「对话」与「资产」两个功能</p>
  </div>
</template>

<style scoped>
.mlogin {
  height: 100vh;
  height: 100dvh;   /* 动态视口：跟随移动端浏览器栏伸缩（旧浏览器回退 100vh） */
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 26px;
  padding: 0 28px 12vh;
  background: var(--bg);
}
.mlogo {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.mlogo b { font-size: 22px; font-weight: 800; color: var(--text1); letter-spacing: 1px; }
.mtabs {
  display: flex;
  gap: 8px;
  padding: 4px;
  background: var(--surface2);
  border: 1px solid var(--border);
  border-radius: 999px;
}
.mtabs span {
  padding: 7px 26px;
  border-radius: 999px;
  font-size: 13.5px;
  color: var(--text4);
  cursor: pointer;
  transition: background .18s, color .18s;
  -webkit-tap-highlight-color: transparent;
}
.mtabs span.on {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  color: var(--accent);
  font-weight: 600;
}
.mform {
  width: 100%;
  max-width: 380px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.mfoot { font-size: 11px; color: var(--text5); }
</style>
