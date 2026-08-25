<script setup>
import { NButton, NTag } from 'naive-ui';
import { TEMPLATES } from '../config.js';
import { actions } from '../store.js';
</script>

<template>
  <div class="tpl-grid">
    <div v-for="t in TEMPLATES" :key="t.mode" class="tpl-card" @click="actions.applyTemplate(t)">
      <div class="tpl-cover" :style="t.coverStyle">
        <n-tag size="small" round :bordered="false" class="tpl-tag">{{ t.tag }}</n-tag>
        <span v-if="t.glyph" class="tpl-glyph">{{ t.glyph }}</span>
        <div class="vignette"></div>
      </div>
      <div class="tpl-body">
        <div class="tpl-title">{{ t.title }}</div>
        <div class="tpl-desc">{{ t.desc }}</div>
        <n-button size="small" class="tpl-gen" @click.stop="actions.applyTemplate(t)">生成</n-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tpl-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 260px));
  gap: 18px;
  max-width: 900px;
  width: 100%;
}
@media (max-width: 960px) { .tpl-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 720px) { .tpl-grid { grid-template-columns: 1fr; } }

.tpl-card {
  background: var(--surface2);
  border: 1px solid var(--border-soft);
  border-radius: 14px;
  overflow: hidden;
  cursor: pointer;
  transition: transform .18s, border-color .18s, box-shadow .18s;
}
.tpl-card:hover {
  transform: translateY(-3px);
  border-color: var(--border);
  box-shadow: 0 14px 34px color-mix(in srgb, var(--black) 50%, transparent);
}

.tpl-cover {
  position: relative; height: 128px; overflow: hidden;
  display: flex; align-items: center; justify-content: center;
}
.tpl-tag { position: absolute; top: 10px; left: 10px; z-index: 3; --n-color: color-mix(in srgb, var(--black) 40%, transparent) !important; --n-text-color: color-mix(in srgb, var(--white) 92%, transparent) !important; }
.tpl-glyph { position: relative; z-index: 2; opacity: .9; filter: drop-shadow(0 6px 18px color-mix(in srgb, var(--black) 50%, transparent)); }
.vignette {
  position: absolute; inset: 0; z-index: 1;
  background:
    radial-gradient(120% 90% at 50% 0%, transparent 55%, color-mix(in srgb, var(--black) 42%, transparent) 100%),
    linear-gradient(transparent 60%, color-mix(in srgb, var(--black) 28%, transparent) 100%);
}

.tpl-body { padding: 12px 14px 14px; }
.tpl-title { font-size: 15px; font-weight: 700; color: var(--text1); }
.tpl-desc { margin-top: 6px; font-size: 12px; color: var(--text4); line-height: 1.6; min-height: 38px; }
.tpl-gen { float: right; margin-top: 10px; --n-color: var(--surface-hover) !important; --n-text-color: var(--text2) !important; --n-color-hover: var(--accent) !important; --n-text-color-hover: var(--white) !important; }
</style>
