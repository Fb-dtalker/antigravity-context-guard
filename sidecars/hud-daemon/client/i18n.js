// Lightweight zero-dependency ZH/EN HUD locale detection, translation helper, and preset defaults.

const HUD_LANG_PREFS = new Set(['auto', 'zh', 'en']);

export function normalizeHudLanguage(v) {
  const s = String(v || '').trim().toLowerCase();
  return HUD_LANG_PREFS.has(s) ? s : null;
}

export function probeUiChromeLocale(doc, box, ed) {
  const attr = ed?.getAttribute?.('placeholder') || ed?.getAttribute?.('aria-placeholder') || ed?.getAttribute?.('data-placeholder') || '';
  if (/[\u4e00-\u9fff]/.test(attr)) return 'zh';
  if (/[a-zA-Z]{4,}/.test(attr)) return 'en';

  const walkText = (node, out) => {
    if (!node || node === ed) return;
    if (node.getAttribute?.('data-ag-ctx-guard') === '1' || node.getAttribute?.('data-testid') === 'queued-messages-card') return;
    const kids = node.childNodes?.length ? node.childNodes : node.children;
    if (kids && kids.length > 0) {
      for (const c of kids) {
        if (c.nodeType === 3) {
          const t = String(c.textContent || '').trim();
          if (t) out.push(t);
        } else walkText(c, out);
      }
    } else {
      const txt = String(node.textContent || '').trim();
      if (txt) out.push(txt);
    }
  };

  if (box) {
    const boxParts = [];
    walkText(box, boxParts);
    const boxTxt = boxParts.join(' ');
    if (/[\u4e00-\u9fff]/.test(boxTxt)) return 'zh';
    if (/\b(?:describe a task|ask anything|ask a question|message|send a message)\b/i.test(boxTxt)) return 'en';
  }
  if (doc?.querySelectorAll) {
    for (const el of doc.querySelectorAll('aside button, nav button, header button, [role="tab"]')) {
      if (el.closest?.('[data-ag-ctx-guard="1"], [data-testid="conversation-row-sidebar"], [data-testid="conversation-view"]')) continue;
      if (/[\u4e00-\u9fff]/.test(String(el.textContent || ''))) return 'zh';
    }
  }
  return '';
}

export function detectHudLocale(preferred = 'auto', { htmlLang = '', navLang = '', composerPlaceholder = '', chromeLocale = '' } = {}) {
  const pref = normalizeHudLanguage(preferred) || 'auto';
  if (pref === 'zh' || pref === 'en') return pref;
  if (chromeLocale === 'zh' || chromeLocale === 'en') return chromeLocale;
  const ph = String(composerPlaceholder || '').trim();
  if (/[\u4e00-\u9fff]/.test(ph)) return 'zh';
  if (/[a-zA-Z]{4,}/.test(ph)) return 'en';
  const lang = String(htmlLang || navLang || '').trim();
  if (/^zh\b/i.test(lang)) return 'zh';
  if (lang) return 'en';
  return 'zh';
}

export function L(lang, zh, en) {
  return lang === 'en' ? en : zh;
}

export const DEFAULT_CMP_PRESETS_ZH = [
  { id: 'bare', label: '裸 /compact（压完即停）', instruction: '' },
  {
    id: 'task-focus',
    label: '聚焦：未完成任务与关键文件',
    instruction: '请压缩上下文并重点保留：当前目标、硬约束、已修改文件路径、已验证与未验证边界、下一步待办；丢弃冗长日志与废弃试错。压缩完成后先停住等我确认，不要自动继续执行。',
  },
  {
    id: 'arch-focus',
    label: '聚焦：架构决策与接口契约',
    instruction: '请压缩上下文并重点保留：最终架构决策、模块边界、关键接口契约与配置路径；压缩全部中间排查过程。压缩完成后先停住等我指示。',
  },
];

export const DEFAULT_CMP_PRESETS_EN = [
  { id: 'bare', label: 'Bare /compact (stop after)', instruction: '' },
  {
    id: 'task-focus',
    label: 'Focus: Pending tasks & key files',
    instruction: 'Compact the context and preserve: current goal, hard constraints, modified file paths, verified vs. unverified scope, and next action items; drop verbose logs and failed trials. Stop and wait for confirmation after compacting.',
  },
  {
    id: 'arch-focus',
    label: 'Focus: Architecture & contracts',
    instruction: 'Compact the context and preserve: final architecture decisions, module boundaries, key interface contracts, and config paths; drop intermediate debugging traces. Stop and wait for further instruction after compacting.',
  },
];

const BUILTIN_PRESET_MAP_EN = new Map(DEFAULT_CMP_PRESETS_EN.map((p) => [p.id, p]));

export function resolveLocalizedPresets(snapPresets, lang = 'zh') {
  const base = Array.isArray(snapPresets) && snapPresets.length > 0 ? snapPresets : (lang === 'en' ? DEFAULT_CMP_PRESETS_EN : DEFAULT_CMP_PRESETS_ZH);
  if (lang !== 'en') return base;
  return base.map((p) => {
    const enDef = BUILTIN_PRESET_MAP_EN.get(p?.id);
    if (!enDef) return p;
    const isDefaultZhLabel = DEFAULT_CMP_PRESETS_ZH.some((z) => z.id === p.id && z.label === p.label);
    return isDefaultZhLabel ? enDef : p;
  });
}
