// 手机模式渲染器
// 职责：把已解析好的 App 皮肤视图（会话列表 + 聊天窗口，由 apps/ 注册表皮肤产出）装进手机壳，
// 并产出含「设置 App」的手机外壳（桌面 / 导航 / 状态栏）。
//
// 架构（2026-08-27 起）：桌面图标 = 注册表里的 App 皮肤（aggregate 其下 scene 的会话），
// App 内两级导航：会话列表 ↔ 聊天窗口。皮肤只负责「会话列表 HTML + 聊天窗口 HTML」
// （见 apps/index.js 契约），外壳层负责切换与返回链。
//
// ⚠️ 弃用说明：早期方案的 containerStyles 整块气泡渲染（buildStyledProcessResult +
// styleCombiner 的 content[moduleName].containerStyles）已不再用于手机渲染 —— 手机改为
// 逐条消息 + 字段映射自绘（见 phoneMode.buildConversations）。containerStyles 链路在
// contextBottomUI / inlineMessageRenderer 等处仍正常使用，此处仅手机模式弃用。
//
// 设计要点：
// - 全程只读、纯字符串拼接；所有动态文本经 escapeHtml 防止 XSS / 破坏结构。
// - 设置面板内置于同一 iframe，由桌面「设置」App 打开，保存时通过 postMessage 通知父窗口持久化（见 phoneMode.js）。
// - moduleConfig 仅用于场景标签，不参与消息渲染。
import { skinIcon } from './apps/icons.js';
import { STATUS_ICONS } from './apps/status-icons.js';

/**
 * HTML 转义（防 XSS / 破坏结构）
 */
function escapeHtml(str) {
    if (str == null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * 构建设置面板（由桌面「设置」App 打开）的覆盖层 HTML + 内联脚本。
 * iOS 风格：分组列表导航（主列表 → 各设置子页）。当前子页：消息模块（字段映射）。
 * 预留：壁纸等后续设置项（通用组）。
 * @param {Object} settings { scenes, modules }
 */
function buildSettingsOverlay(settings) {
    const modules = settings.modules || [];
    const scenes = settings.scenes || [];
    const first = scenes[0] || { moduleName: '', enabled: true, fieldMap: {} };
    const sel = first.moduleName || '';
    // 模块下拉：display 名 (模块本身 name)，同 module-editor 惯例；相同时只显示一个
    const moduleLabel = (m) => (m.displayName && m.displayName !== m.name) ? `${m.displayName} (${m.name})` : m.name;
    let moduleOptions = modules
        .map((m) => `<option value="${escapeHtml(m.name)}"${m.name === sel ? ' selected' : ''}>${escapeHtml(moduleLabel(m))}</option>`)
        .join('');
    if (first.moduleName && !modules.some((m) => m.name === first.moduleName)) {
        moduleOptions = `<option value="${escapeHtml(first.moduleName)}" class="ps-invalid-opt" selected>已失效：${escapeHtml(first.moduleName)}</option>` + moduleOptions;
    }

    // JSON 数据（转义 < 避免提前闭合 script 标签）
    const json = JSON.stringify(settings).replace(/</g, '\\u003c');

    return `<div class="phone-settings-overlay" id="phoneSettings" hidden>
  <div class="phone-settings-panel">
    <div class="ps-nav">
      <button class="ps-nav-back" id="psNavBack" type="button" hidden aria-label="返回">‹</button>
      <span class="ps-nav-title" id="psNavTitle">设置</span>
    </div>

    <!-- 主列表页 -->
    <div class="ps-page" id="psPageList">
      <div class="ps-section">
        <div class="ps-section-title">消息</div>
        <div class="ps-group">
          <button class="ps-item" id="psOpenModule" type="button">
            <span class="ps-item-icon" style="background:#0a84ff">
              <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path fill="#fff" d="M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1 -1 1H9l-4 4v-4H4a1 1 0 0 1 -1 -1V6a1 1 0 0 1 1 -1z"/></svg>
            </span>
            <span class="ps-item-label">消息模块</span>
            <span class="ps-item-value" id="psModuleSummary">未选择</span>
            <span class="ps-item-chevron">›</span>
          </button>
        </div>
      </div>
      <div class="ps-section">
        <div class="ps-section-title">通用</div>
        <div class="ps-group">
          <button class="ps-item" id="psOpenWallpaper" type="button" disabled>
            <span class="ps-item-icon" style="background:#8e8e93">
              <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="#fff" stroke-width="1.8"/><circle cx="9" cy="10" r="1.6" fill="#fff"/><path d="M5 18l5-5 3 3 3-4 3 4v1H5z" fill="#fff"/></svg>
            </span>
            <span class="ps-item-label">壁纸</span>
            <span class="ps-item-value">敬请期待</span>
          </button>
        </div>
      </div>
    </div>

    <!-- 消息模块子页：模块选择 + 字段映射 + 启用 -->
    <div class="ps-page" id="psPageModule" hidden>
      <div class="ps-section">
        <div class="ps-section-title">模块</div>
        <div class="ps-group">
          <div class="ps-row"><label>模块</label><select id="psModule">${moduleOptions}</select></div>
          <div class="ps-row"><label class="ps-check"><input type="checkbox" id="psEnabled"> 启用此模块（在手机中显示）</label></div>
        </div>
      </div>
      <div class="ps-section">
        <div class="ps-section-title">字段映射</div>
        <div class="ps-group">
          <div class="ps-row"><label>发送者</label><select id="psFmsender"></select></div>
          <div class="ps-row"><label>内容</label><select id="psFmcontent"></select></div>
          <div class="ps-row"><label>时间</label><select id="psFmtime"></select></div>
          <div class="ps-row"><label>类型</label><select id="psFmtype"></select></div>
          <div class="ps-row"><label>平台</label><select id="psFmplat"></select></div>
          <div class="ps-row"><label>私聊</label><select id="psFmdm"></select></div>
          <div class="ps-row"><label>群组</label><select id="psFmgrp"></select></div>
          <div class="ps-row"><label>成员</label><select id="psFmmems"></select></div>
        </div>
      </div>
      <div id="psMismatch" class="ps-mismatch"></div>
      <div class="ps-hint">会话分组：私聊（dm 有值）= 发送者+接收方双方组成一窗（A↔B 无论谁发同一会话）；群聊（grp 有值）→ 归群组；都没有 → 按发送者兜底；「我」（ST 用户名）的消息只作右侧气泡；「平台」值路由到对应 App</div>
      <div class="ps-footer"><span id="psResult" class="ps-result"></span><button id="psSave" class="ps-save" type="button">保存</button></div>
    </div>
  </div>
</div>
<script id="phoneSettingsData" type="application/json">${json}</script>
<script>${SETTINGS_SCRIPT}</script>`;
}

// 设置面板交互脚本（纯静态，无外部数据注入，安全）。
// 职责：iOS 风格两级导航（主列表 ↔ 子页）、模块选择 + 失配提示、字段映射下拉（raw / 模块变量）、保存。
const SETTINGS_SCRIPT = `
(function () {
  var data = JSON.parse(document.getElementById('phoneSettingsData').textContent);
  var settingsApp = document.querySelector('.app-icon[data-app="settings"]');
  var overlay = document.getElementById('phoneSettings');
  var pageList = document.getElementById('psPageList');
  var pageModule = document.getElementById('psPageModule');
  var navBack = document.getElementById('psNavBack');
  var navTitle = document.getElementById('psNavTitle');
  var moduleSum = document.getElementById('psModuleSummary');
  var saveBtn = document.getElementById('psSave');
  var moduleSel = document.getElementById('psModule');
  var enabledChk = document.getElementById('psEnabled');
  var mismatchBox = document.getElementById('psMismatch');

  // 主列表 → 子页导航
  function showPage(which) {
    var isModule = which === 'module';
    pageList.hidden = isModule;
    pageModule.hidden = !isModule;
    navBack.hidden = !isModule;
    navTitle.textContent = isModule ? '消息模块' : '设置';
  }
  document.getElementById('psOpenModule').addEventListener('click', function () {
    var sc = currentScene() || data.scenes[0] || { moduleName: '', enabled: true, fieldMap: {} };
    moduleSel.value = sc.moduleName || '';
    enabledChk.checked = sc.enabled !== false;
    renderFieldMap(sc.fieldMap || {});
    checkMismatch();
    showPage('module');
  });
  navBack.addEventListener('click', function () { showPage('list'); });
  // 关闭：主列表显示时点击遮罩外关闭；子页则先回主列表（iOS 交互习惯）
  overlay.addEventListener('click', function (e) {
    if (e.target !== overlay) return;
    if (!pageModule.hidden) { showPage('list'); return; }
    closeSettings();
  });

  // 字段映射常量（与 apps/index.js 的 MESSAGE_FIELDS 一一对应）
  var FM_FIELDS = ['sender', 'content', 'time', 'type', 'plat', 'dm', 'grp', 'mems'];
  var esc = function (s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };

  function moduleVariables() {
    var mod = (data.modules || []).find(function (m) { return m.name === moduleSel.value; });
    return mod && Array.isArray(mod.variables) ? mod.variables : [];
  }

  // 渲染字段标签：display 名 (变量名)，同模块下拉惯例
  function fieldLabel(v) {
    return (v.displayName && v.displayName !== v.name) ? v.displayName + ' (' + v.name + ')' : v.name;
  }

  // 重建字段映射下拉：raw + 当前模块的变量名
  function renderFieldMap(fieldMap) {
    FM_FIELDS.forEach(function (f) {
      var sel = document.getElementById('psFm' + f);
      if (!sel) return;
      var cur = (fieldMap && fieldMap[f] && fieldMap[f].source === 'variable') ? fieldMap[f].variable : '';
      var opts = '<option value="">raw</option>';
      moduleVariables().forEach(function (v) {
        opts += '<option value="' + esc(v.name) + '"' + (v.name === cur ? ' selected' : '') + '>' + esc(fieldLabel(v)) + '</option>';
      });
      sel.innerHTML = opts;
    });
  }

  function updateModuleSummary() {
    var sc = currentScene() || (data.scenes || []).find(function (s) {
      return s.moduleName && (data.modules || []).some(function (m) { return m.name === s.moduleName; });
    });
    if (moduleSum) moduleSum.textContent = sc ? sc.moduleName : (moduleSel.value || '未选择');
  }
  function openSettings() {
    // 打开默认停主列表；模块/映射预载当前场景（进子页时已回显）
    var sc = data.scenes[0] || { moduleName: '', enabled: true, fieldMap: {} };
    moduleSel.value = sc.moduleName || '';
    enabledChk.checked = sc.enabled !== false;
    renderFieldMap(sc.fieldMap || {});
    checkMismatch();
    updateModuleSummary();
    showPage('list');
    overlay.hidden = false;
  }
  function closeSettings() { overlay.hidden = true; }

  if (settingsApp) settingsApp.addEventListener('click', openSettings);

  // 当前选中的模块对应已有场景（用于回显已保存的字段映射，避免每次重设）
  function currentScene() {
    return (data.scenes || []).find(function (s) { return s.moduleName === moduleSel.value; }) || null;
  }

  function checkMismatch() {
    mismatchBox.innerHTML = '';
    var mod = moduleSel.value;
    var exists = data.modules.some(function (m) { return m.name === mod; });
    if (!exists) {
      var d = document.createElement('div');
      d.className = 'ps-mismatch-err';
      d.textContent = '当前模块「' + mod + '」已不存在，请重新选择';
      mismatchBox.appendChild(d);
    }
  }

  moduleSel.addEventListener('change', function () {
    var sc = currentScene();
    renderFieldMap(sc ? (sc.fieldMap || {}) : {});
    checkMismatch();
    updateModuleSummary();
  });

  saveBtn.addEventListener('click', function () {
    var name = moduleSel.value;
    var exists = data.modules.some(function (m) { return m.name === name; });
    if (!exists) { window.alert('请选择一个有效模块'); return; }
    var fieldMap = {};
    FM_FIELDS.forEach(function (f) {
      var sel = document.getElementById('psFm' + f);
      if (sel && sel.value) fieldMap[f] = { source: 'variable', variable: sel.value };
    });
    var scene = {
      moduleName: name,
      enabled: enabledChk.checked,
      fieldMap: fieldMap,
    };
    window.parent.postMessage({ type: 'SAVE_PHONE_CONFIG', scene: scene }, '*');
    updateModuleSummary();
    showPage('list');   // 保存成功回主列表（iOS 保存后自动返回上页）
  });

  // 保存回执（父窗口 POST 回）：成功显示「已保存 ✓」，失败显示「保存失败 ✗」
  window.addEventListener('message', function (ev) {
    if (!ev.data || ev.data.type !== 'PHONE_CONFIG_SAVED') return;
    var el = document.getElementById('psResult');
    if (!el) return;
    el.textContent = ev.data.ok ? '已保存 ✓' : '保存失败 ✗';
    el.className = 'ps-result ' + (ev.data.ok ? 'ok' : 'err');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.textContent = ''; }, 2500);
  });
})();
`;

/**
 * 组装完整手机外壳 HTML（用于 IframeModal srcdoc）
 * 结构：状态栏（时间 + 返回/退出）+ 屏幕容器（桌面网格 + 各 App 视图）+ 设置面板。
 * @param {Object} opts
 * @param {Array} opts.cssUrls 样式 URL 列表（外壳 + 各皮肤 css）
 * @param {Array} opts.apps 桌面 App 列表 [{ key, label, icon, html }]；html 为皮肤产出的 App 内视图（会话列表+聊天窗口）
 * @param {Object|null} opts.settings 设置面板数据；为空则不渲染「设置」App 与面板
 * @param {boolean} [opts.fullscreen=false] 是否已铺满页面（顶栏中间按钮切换的外框状态）
 */
export function buildPhoneHtml({ cssUrls = [], apps = [], settings = null, initView = 'home', fullscreen = false }) {
    const now = currentClock();
    const links = cssUrls.map((u) => `<link rel="stylesheet" href="${escapeHtml(u)}">`).join('\n');

    // 「设置」App（固定在桌面；图标用 SVG 齿轮）
    const settingsApp = settings
        ? `<button class="app-icon" type="button" data-app="settings">
             <span class="app-icon-img" style="background:#8e8e93">${skinIcon('settings')}</span>
             <span class="app-icon-label">设置</span>
           </button>`
        : '';

    // 桌面（首页）：App 图标网格（图标 = 各皮肤品牌 SVG + 品牌色底）
    const emptyHtml = apps.length
        ? ''
        : `<div class="phone-empty">暂无应用，请在手机设置中添加模块</div>`;
    const homeApps = emptyHtml + apps.map((a) => `
            <button class="app-icon" type="button" data-app="${escapeHtml(a.key)}">
                <span class="app-icon-img" style="background:${escapeHtml(a.iconBg || '#4f8cff')}">${skinIcon(a.iconKey || 'generic')}</span>
                <span class="app-icon-label">${escapeHtml(a.label)}</span>
            </button>`).join('') + settingsApp;
    const homeView = `<div class="phone-home" id="phoneHome"><div class="phone-home-grid">${homeApps}</div></div>`;

    // 每个 App 的视图（皮肤已产出会话列表 + 聊天窗口），默认隐藏
    const appViews = apps.map((a) => `
        <div class="phone-app" id="app-${escapeHtml(a.key)}" hidden>
            ${a.html}
        </div>`).join('');

    // 设置面板：「设置」App 打开
    const overlay = settings ? buildSettingsOverlay(settings) : '';
    const navScript = settings ? NAV_SCRIPT : '';

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${links}
</head>
<body${fullscreen ? ' class="phone-expanded"' : ''}>
<div class="phone-frame">
  <div class="phone">
    <!-- 真实手机状态栏：时间左 + 信号/WiFi/电池右（纯 CSS + 微型内联 SVG，零网络依赖） -->
    <div class="phone-statusbar">
      <span class="ps-time">${now}</span>
      <button class="ps-fullscreen" id="psFullscreen" type="button" title="点击铺满 / 退回手机壳" aria-label="切换全屏"></button>
      <span class="ps-notch" aria-hidden="true"></span>
      <div class="ps-icons">
        ${STATUS_ICONS.signal}
        ${STATUS_ICONS.wifi}
        ${STATUS_ICONS.battery}
      </div>
    </div>
    <div class="phone-screen-host" id="phoneScreenHost">
      ${homeView}
      ${appViews}
    </div>
    ${overlay}
    <!-- 悬浮 home 指示条（拟真 iPhone：单击回桌面，长按退出手机模式） -->
    <span class="pd-homebar" title="单击回桌面 · 长按退出手机"></span>
    <script>window.__PHONE_INIT_VIEW = ${JSON.stringify(initView || 'home')}; window.__PHONE_FULLSCREEN = ${fullscreen ? 'true' : 'false'};</script>
    ${navScript}
  </div>
</div>
</body>
</html>`;
}

// 桌面 ↔ App（会话列表）↔ 会话（聊天窗口）导航脚本（纯静态）。
// 交互：桌面点 App → 会话列表 → 点会话 → 聊天窗口；聊天页内返回键回会话列表，
// 底部 home 手势条单击回桌面、双击关闭手机。
// 每次切换界面都上报父窗口，便于重开时恢复；初始按 __PHONE_INIT_VIEW 恢复（仅恢复到 App 级）。
// 皮肤只提供视图内容；本脚本按皮肤容器的 data-conv 属性切换（list 容器 .phone-conv-list-host，
// chats 容器 .phone-chat-views的直接子元素带 data-conv）。
const NAV_SCRIPT = `
<script>
(function () {
  var home = document.getElementById('phoneHome');
  var apps = Array.prototype.slice.call(document.querySelectorAll('.phone-app'));
  var overlay = document.getElementById('phoneSettings');
  var state = { view: 'home', appId: '' };           // view: home | app | chat

  function reportView(v) {
    try { window.parent.postMessage({ type: 'PHONE_VIEW_CHANGED', view: v }, '*'); } catch (e) {}
  }
  function resetAppToConvList(appEl) {
    var listHost = appEl.querySelector('.phone-conv-list-host');
    if (listHost) listHost.hidden = false;
    var views = appEl.querySelector('.phone-chat-views');
    if (views) {
      // 会话列表视图：整个聊天视图容器隐藏（空态无会话时也占满整屏，避免两个 flex:1 各占半屏）
      views.hidden = true;
      Array.prototype.forEach.call(views.children, function (v) {
        if (v.hasAttribute('data-conv')) v.hidden = true;
      });
    }
  }

  function openApp(key) {
    home.hidden = true;
    apps.forEach(function (el) { el.hidden = (el.id !== 'app-' + key); });
    var appEl = document.getElementById('app-' + key);
    if (appEl) {
      resetAppToConvList(appEl);
      var list = appEl.querySelector('.phone-conv-list-host .g-conv-list, .phone-conv-list-host ul');
      if (list) list.scrollTop = 0;
    }
    state.view = 'app';
    state.appId = key;
    reportView(key);
  }
  function openChat(key, idx) {
    var appEl = document.getElementById('app-' + key);
    if (!appEl) return;
    var listHost = appEl.querySelector('.phone-conv-list-host');
    if (listHost) listHost.hidden = true;
    var views = appEl.querySelector('.phone-chat-views');
    var shown = null;
    if (views) {
      views.hidden = false;
      Array.prototype.forEach.call(views.children, function (v) {
        if (v.hasAttribute('data-conv')) {
          var isTarget = v.getAttribute('data-conv') === String(idx);
          v.hidden = !isTarget;
          if (isTarget) shown = v;
        }
      });
    }
    // 打开会话自动定位到最新消息（消息流滚动到底部）
    if (shown) {
      var stream = shown.querySelector('[class$="-msgs"]');
      if (stream) stream.scrollTop = stream.scrollHeight;
    }
    state.view = 'chat';
    state.appId = key;
    reportView(key);
  }
  function goHome() {
    state.view = 'home';
    state.appId = '';
    apps.forEach(function (el) { el.hidden = true; });
    home.hidden = false;
    if (overlay) overlay.hidden = true;
    reportView('home');
  }
  document.querySelectorAll('.app-icon').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var key = btn.getAttribute('data-app');
      if (key === 'settings') return; // 设置由 SETTINGS_SCRIPT 处理
      openApp(key);
    });
  });

  // 会话列表 → 会话：事件委托，避免皮肤容器结构差异
  apps.forEach(function (appEl) {
    var listHost = appEl.querySelector('.phone-conv-list-host');
    if (!listHost) return;
    listHost.addEventListener('click', function (e) {
      var item = e.target.closest ? e.target.closest('[data-conv]') : null;
      if (!item || !appEl.id) return;
      var idx = item.getAttribute('data-conv');
      if (idx == null) return;
      openChat(appEl.id.replace(/^app-/, ''), idx);
    });
  });

  // 聊天页内返回（拟真 App：皮肤顶栏自带返回按钮，点击回到该 App 会话列表）
  apps.forEach(function (appEl) {
    var views = appEl.querySelector('.phone-chat-views');
    if (!views) return;
    views.addEventListener('click', function (e) {
      var back = e.target.closest ? e.target.closest('.js-chat-back') : null;
      if (!back || !appEl.id) return;
      var appId = appEl.id.replace(/^app-/, '');
      var target = document.getElementById('app-' + appId);
      if (target) { resetAppToConvList(target); state.view = 'app'; state.appId = appId; reportView(appId); }
    });
  });

  // 底部 homebar（拟真 iPhone 手势条）：单击回桌面；长按 600ms 退出手机模式。
  // 长按期间用 user-select/touch-callout + selectstart 拦截，避免变成选中页面内容。
  var pdHomebar = document.querySelector('.pd-homebar');
  if (pdHomebar) {
    pdHomebar.setAttribute('title', '单击回桌面 · 长按退出手机');
    var homePressTimer = null;
    var homePressStart = null;
    var homeLongPressed = false;
    var cancelHomePress = function () {
      clearTimeout(homePressTimer);
      homePressTimer = null;
      homePressStart = null;
      document.body.classList.remove('pm-pressing');
    };
    pdHomebar.addEventListener('pointerdown', function (e) {
      homeLongPressed = false;
      cancelHomePress();
      // 按压期间全局禁选：长按偏移一点也不会开始选中页面内容
      document.body.classList.add('pm-pressing');
      homePressStart = { x: e.clientX, y: e.clientY };
      homePressTimer = setTimeout(function () {
        homeLongPressed = true;
        document.body.classList.remove('pm-pressing');
        closePhone();
      }, 600);
    });
    // 轻微滑动视为误触（拖动/滑动），取消长按
    pdHomebar.addEventListener('pointermove', function (e) {
      if (!homePressStart) return;
      if (Math.abs(e.clientX - homePressStart.x) > 8 || Math.abs(e.clientY - homePressStart.y) > 8) {
        cancelHomePress();
      }
    });
    pdHomebar.addEventListener('pointerup', cancelHomePress);
    pdHomebar.addEventListener('pointerleave', cancelHomePress);
    pdHomebar.addEventListener('pointercancel', cancelHomePress);
    pdHomebar.addEventListener('click', function () {
      if (homeLongPressed) { homeLongPressed = false; return; }
      goHome();
    });
    // 长按不弹出系统菜单、不触发文本选择
    pdHomebar.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    pdHomebar.addEventListener('selectstart', function (e) { e.preventDefault(); });
  }

  // 译文展开/收起：气泡外侧「译」按钮（事件委托，覆盖全部 App 视图；译文默认收起）
  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('.pm-trans-btn') : null;
    if (!btn) return;
    e.stopPropagation();
    var msgEl = btn.closest('.pm-msg');
    var transEl = msgEl && msgEl.querySelector('.pm-trans');
    if (!transEl) return;
    var willShow = transEl.hasAttribute('hidden');
    if (willShow) transEl.removeAttribute('hidden');
    else transEl.setAttribute('hidden', '');
    btn.classList.toggle('active', willShow);
    btn.setAttribute('title', willShow ? '隐藏译文' : '显示译文');
  });

  // ===== 悬浮滚动条：自绘滑块（原生滚动条显隐无法过渡，这里用真实 DOM + opacity 淡入淡出）=====
  var phoneEl = document.querySelector('.phone');
  var scrollBar = document.createElement('div');
  scrollBar.className = 'pm-scrollbar';
  if (phoneEl) phoneEl.appendChild(scrollBar);
  var scrollEl = null;
  var hoverEl = null;
  var scrollHideTimer = null;
  var scrollDrag = null;

  function isScrollable(el) {
    if (!el || el === phoneEl || !el.getBoundingClientRect) return false;
    var oy = getComputedStyle(el).overflowY;
    return (oy === 'auto' || oy === 'scroll' || oy === 'overlay')
      && el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 0;
  }
  function findScrollable(node) {
    while (node && node !== phoneEl) {
      if (isScrollable(node)) return node;
      node = node.parentElement;
    }
    return null;
  }
  function barMetrics(el) {
    var track = el.clientHeight;
    var h = Math.max(22, Math.round(track * (track / el.scrollHeight)));
    var maxTop = Math.max(1, track - h);
    return {
      h: h,
      top: (el.scrollTop / Math.max(1, el.scrollHeight - track)) * maxTop,
      scale: (el.scrollHeight - track) / maxTop,
    };
  }
  function layoutBar(el) {
    if (!el || !phoneEl) return false;
    var pr = phoneEl.getBoundingClientRect();
    var er = el.getBoundingClientRect();
    if (er.width < 1 || er.height < 1) return false;
    var m = barMetrics(el);
    scrollBar.style.top = (er.top - pr.top + m.top) + 'px';
    scrollBar.style.height = m.h + 'px';
    scrollBar.style.right = (pr.right - er.right + 2) + 'px';
    return true;
  }
  function showBar(el) {
    if (!el || !layoutBar(el)) return;
    scrollEl = el;
    scrollBar.classList.add('visible');
  }
  function hideBar() {
    scrollBar.classList.remove('visible');
    scrollEl = null;
  }

  // PC：指针进入可滚动区域显示，离开该区域淡出
  document.addEventListener('pointerover', function (e) {
    if (e.target === scrollBar) return;
    var sc = findScrollable(e.target);
    hoverEl = sc;
    if (sc) showBar(sc);
    else if (!scrollDrag) hideBar();
  }, true);
  document.addEventListener('pointerout', function (e) {
    if (scrollDrag || !scrollEl) return;
    var to = e.relatedTarget;
    if (to === scrollBar || (to && scrollEl.contains(to))) return;
    hoverEl = null;
    hideBar();
  }, true);
  // 滚轮/触屏：滚动期间跟随位置，停止 0.7s 后淡出（指针仍悬停在该区域则不淡出）
  document.addEventListener('scroll', function (e) {
    if (!isScrollable(e.target)) return;
    showBar(e.target);
    clearTimeout(scrollHideTimer);
    scrollHideTimer = setTimeout(function () {
      if (!scrollDrag && hoverEl !== e.target) hideBar();
    }, 700);
  }, true);
  // 视图切换后原容器可能已隐藏：点击后校正一次，避免滑块停在旧位置
  document.addEventListener('click', function () {
    setTimeout(function () {
      if (scrollEl && !layoutBar(scrollEl)) { hoverEl = null; hideBar(); }
    }, 0);
  }, true);

  // 拖动滑块
  scrollBar.addEventListener('pointerdown', function (e) {
    if (!scrollEl) return;
    e.preventDefault();
    try { scrollBar.setPointerCapture(e.pointerId); } catch (err) {}
    scrollDrag = {
      el: scrollEl,
      startY: e.clientY,
      startTop: scrollEl.scrollTop,
      scale: barMetrics(scrollEl).scale,
    };
    scrollBar.classList.add('dragging');
    clearTimeout(scrollHideTimer);
  });
  scrollBar.addEventListener('pointermove', function (e) {
    if (!scrollDrag) return;
    scrollDrag.el.scrollTop = scrollDrag.startTop + (e.clientY - scrollDrag.startY) * scrollDrag.scale;
    layoutBar(scrollDrag.el);
  });
  function endScrollDrag() {
    if (!scrollDrag) return;
    layoutBar(scrollDrag.el);
    scrollDrag = null;
    scrollBar.classList.remove('dragging');
    clearTimeout(scrollHideTimer);
    scrollHideTimer = setTimeout(hideBar, 700);
  }
  scrollBar.addEventListener('pointerup', endScrollDrag);
  scrollBar.addEventListener('pointercancel', endScrollDrag);

  // 退出手机模式：Esc 随时可退；铺满时另有「双击底部横条」手势（见 homebar）
  function closePhone() {
    try { window.parent.postMessage({ type: 'PHONE_CLOSE' }, '*'); } catch (e) {}
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closePhone();
  });

  // 进入铺满模式时短暂提示退出方式（淡入淡出，不常驻按钮）
  function showFullscreenTip() {
    var tip = document.getElementById('pmFsTip');
    if (!tip) {
      tip = document.createElement('div');
      tip.id = 'pmFsTip';
      tip.className = 'pm-fs-tip';
      tip.textContent = '已铺满 · 按 Esc 或长按底部横条退出手机';
      if (phoneEl) phoneEl.appendChild(tip);
    }
    tip.classList.add('show');
    clearTimeout(tip._t);
    tip._t = setTimeout(function () { tip.classList.remove('show'); }, 2800);
  }

  // 顶栏中间（听筒/摄像头位置）：切换「铺满页面 / 圆角手机壳」；
  // 父窗口负责改 iframe 尺寸与外框，本页只切 body 类（去黑边/圆角）。
  var fullscreenState = !!window.__PHONE_FULLSCREEN;
  var fullscreenBtn = document.getElementById('psFullscreen');
  if (fullscreenBtn) {
    fullscreenBtn.addEventListener('click', function () {
      fullscreenState = !fullscreenState;
      document.body.classList.toggle('phone-expanded', fullscreenState);
      hideBar();
      if (fullscreenState) showFullscreenTip();
      try {
        window.parent.postMessage({ type: 'PHONE_TOGGLE_FULLSCREEN', fullscreen: fullscreenState }, '*');
      } catch (e) {}
    });
  }

  // 初始界面：恢复到退出时所在的 App（会话列表级）
  var initView = (window.__PHONE_INIT_VIEW || 'home');
  if (initView !== 'home' && document.getElementById('app-' + initView)) {
    openApp(initView);
  } else {
    reportView('home');
  }
})();
</script>`;

/**
 * 当前时钟 HH:MM（状态栏用）
 */
function currentClock() {
    const d = new Date();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
}