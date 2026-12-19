// src/features/module-summary/ModuleSummary.js
// 模块汇总抽屉（iframe 页逻辑）：3 个 Tab —— 模块总览 / 按楼层浏览 / 原始数据。
// 由父窗口 contextBottomUI.js 通过 initModuleSummary(doc, options) 驱动，复用已有样式与分片渲染器。

import { buildStyledProcessResultAsync } from '../../core/context-ui/processResultBuilder.js';
import { getContextBottomUIFilteredModuleConfigs } from '../../core/context-ui/moduleFilters.js';
import {
    buildLazyNestedIndex,
    replaceNestedLazy,
    replaceNestedInDomLazy,
} from '../../core/context-ui/nestedModuleAnchors.js';
import { SMART_FOLD_SCRIPT } from '../../core/context-ui/smartFold.js';
import { TAB_GROUP_SCRIPT } from '../../core/context-ui/tabGroup.js';
import { groupProcessResultByMessageIndex } from '../../core/pipeline/groupByMessage.js';
import { readFloorModules } from '../../core/floorModuleStore.js';
import { yieldToMain } from '../../core/heavyTaskQueue.js';
import { getTheme, getNextTheme, applyTheme, saveTheme } from '../../shared/themeScheme.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';

const docStateMap = new WeakMap();

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function defaultBuildModuleSummaryHtml(moduleData) {
    const moduleConfig = moduleData?.moduleConfig;
    if (!moduleConfig) return '';
    if (moduleData.containerStyles) return moduleData.containerStyles;
    const moduleStrings = moduleData?.data?.map((item) => item.moduleString || JSON.stringify(item)).join('\n') || '';
    return `<div class="module-data-container"><details class="module-data"><summary>${escapeHtml(moduleConfig.displayName || moduleConfig.name)} (${moduleData.moduleCount || 0})</summary><div class="module-data-content" style="white-space: pre-wrap;max-height: 200px;">${escapeHtml(moduleStrings)}</div></details></div>`;
}

function getOrCreateState(doc) {
    let state = docStateMap.get(doc);
    if (!state) {
        state = {
            initialized: false,
            runtimeInjected: false,
            renderToken: 0,
            onClose: null,
            buildModuleSummaryHtml: defaultBuildModuleSummaryHtml,
            insertSummaryChunk: null,
            processResult: null,
            floorMap: {},
            selectedFloor: null,
            selectedModule: '',
            rawMode: 'json',
        };
        docStateMap.set(doc, state);
    }
    return state;
}

function injectIframeRuntime(doc, state) {
    if (state.runtimeInjected) return;
    const win = doc.defaultView;
    if (win) {
        win.toggleVariableDisplay = function (el) {
            const container = typeof el === 'string' ? doc.getElementById(el) : el;
            if (!container) return;
            const currentSpan = container.querySelector('.cc-variable-change-current');
            const lastSpan = container.querySelector('.cc-variable-change-last');
            if (!currentSpan || !lastSpan) return;
            if (currentSpan.style.display !== 'none') {
                currentSpan.style.display = 'none';
                lastSpan.style.display = 'inline';
                container.title = '点击显示旧值：' + lastSpan.textContent;
            } else {
                currentSpan.style.display = 'inline';
                lastSpan.style.display = 'none';
                container.title = '点击显示新值：' + currentSpan.textContent;
            }
        };
    }

    const headOrBody = doc.head || doc.body;
    if (headOrBody) {
        for (const code of [SMART_FOLD_SCRIPT, TAB_GROUP_SCRIPT]) {
            const script = doc.createElement('script');
            script.textContent = code;
            headOrBody.appendChild(script);
        }
    }
    state.runtimeInjected = true;
}

function setProgress(doc, visible, percent = 0) {
    const barWrap = doc.getElementById('ms-progress');
    const bar = doc.getElementById('ms-progress-bar');
    if (!barWrap || !bar) return;
    if (visible) {
        barWrap.classList.add('active');
        bar.style.width = `${Math.max(4, Math.min(100, Math.round(percent)))}%`;
    } else {
        bar.style.width = '100%';
        setTimeout(() => {
            barWrap.classList.remove('active');
            bar.style.width = '0%';
        }, 160);
    }
}

async function copyText(doc, text) {
    const str = String(text ?? '');
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(str);
            return true;
        }
    } catch { /* 回退 execCommand */ }
    try {
        const ta = doc.createElement('textarea');
        ta.value = str;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        doc.body.appendChild(ta);
        ta.select();
        const ok = doc.execCommand('copy');
        ta.remove();
        return ok;
    } catch {
        return false;
    }
}

export function syncModuleSummaryTheme(doc) {
    if (!doc) return;
    applyTheme(doc, getTheme());
}

function applyOverviewFilter(doc) {
    const host = doc.getElementById('ms-overview-host');
    const input = doc.getElementById('ms-overview-search');
    const countEl = doc.getElementById('ms-overview-count');
    if (!host) return;
    const kw = (input?.value || '').trim().toLowerCase();
    const blocks = [...host.querySelectorAll('.ms-summary-block')];
    let shown = 0;
    for (const block of blocks) {
        const hay = `${block.dataset.moduleName || ''} ${block.textContent || ''}`.toLowerCase();
        const match = !kw || hay.includes(kw);
        block.hidden = !match;
        if (match) shown++;
    }
    if (countEl) {
        countEl.textContent = kw ? `${shown}/${blocks.length} 模块` : `${blocks.length} 模块`;
    }
}

function toggleAllOverviewDetails(doc, open) {
    const host = doc.getElementById('ms-overview-host');
    if (!host) return;
    host.querySelectorAll('details').forEach((d) => {
        d.open = Boolean(open);
    });
}

function extractEntryRaw(entry) {
    if (!entry) return '';
    if (typeof entry.moduleData?.raw === 'string' && entry.moduleData.raw.trim()) return entry.moduleData.raw;
    if (typeof entry.raw === 'string' && entry.raw.trim()) return entry.raw;
    if (typeof entry.moduleString === 'string' && entry.moduleString.trim()) return entry.moduleString;
    try {
        return JSON.stringify(entry.moduleData ?? entry, null, 2);
    } catch {
        return String(entry);
    }
}

function renderFloorList(doc, state) {
    const listEl = doc.getElementById('ms-floor-list');
    const searchVal = (doc.getElementById('ms-floor-search')?.value || '').trim().toLowerCase();
    if (!listEl) return;

    const floorKeys = Object.keys(state.floorMap || {})
        .map((k) => Number(k))
        .filter((n) => Number.isFinite(n))
        .sort((a, b) => b - a);

    const filtered = floorKeys.filter((floorNum) => {
        if (!searchVal) return true;
        const entries = state.floorMap[floorNum] || [];
        const names = entries.map((e) => e.moduleName || e.moduleData?.moduleName || '').join(' ');
        return `#${floorNum} ${floorNum} ${names}`.toLowerCase().includes(searchVal);
    });

    if (filtered.length === 0) {
        listEl.innerHTML = `<div class="ms-empty">${floorKeys.length ? '无匹配楼层' : '暂无楼层模块记录'}</div>`;
        if (!floorKeys.length) {
            const detailEl = doc.getElementById('ms-floor-detail');
            if (detailEl) detailEl.innerHTML = `<div class="ms-empty">当前聊天暂无按楼层记录的模块更新</div>`;
        }
        return;
    }

    if (state.selectedFloor === null || !filtered.includes(state.selectedFloor)) {
        state.selectedFloor = filtered[0];
    }

    listEl.innerHTML = filtered.map((floorNum) => {
        const entries = state.floorMap[floorNum] || [];
        const modNames = [...new Set(entries.map((e) => e.moduleName || e.moduleData?.moduleName || '未知'))];
        const active = floorNum === state.selectedFloor ? ' active' : '';
        return `
            <button type="button" class="ms-list-item${active}" data-floor="${floorNum}">
                <span class="ms-list-item-title">
                    <span>#${floorNum}</span>
                    <span class="ms-count-badge">${entries.length}</span>
                </span>
                <span class="ms-list-item-sub" title="${escapeHtml(modNames.join('、'))}">${escapeHtml(modNames.join('、'))}</span>
            </button>
        `;
    }).join('');

    listEl.querySelectorAll('.ms-list-item').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.selectedFloor = Number(btn.dataset.floor);
            renderFloorList(doc, state);
            renderFloorDetail(doc, state);
        });
    });

    renderFloorDetail(doc, state);
}

function renderFloorDetail(doc, state) {
    const detailEl = doc.getElementById('ms-floor-detail');
    if (!detailEl) return;
    const floorNum = state.selectedFloor;
    if (floorNum === null || !state.floorMap?.[floorNum]) {
        detailEl.innerHTML = `<div class="ms-empty">请在左侧选择一个楼层</div>`;
        return;
    }
    const entries = state.floorMap[floorNum] || [];
    let asyncFloorText = '';
    try {
        asyncFloorText = String(readFloorModules(floorNum) || '').trim();
    } catch { /* 非聊天楼层或未就绪时忽略 */ }

    const cardsHtml = entries.map((entry) => {
        const name = entry.moduleName || entry.moduleData?.moduleName || '未命名模块';
        const raw = extractEntryRaw(entry);
        return `
            <div class="ms-card">
                <div class="ms-card-head">
                    <span>${escapeHtml(name)}</span>
                </div>
                <pre class="ms-pre">${escapeHtml(raw)}</pre>
            </div>
        `;
    }).join('');

    const asyncCardHtml = asyncFloorText ? `
        <div class="ms-card">
            <div class="ms-card-head"><span>异步楼层模块原文（floor.ccore）</span></div>
            <pre class="ms-pre">${escapeHtml(asyncFloorText)}</pre>
        </div>
    ` : '';

    detailEl.innerHTML = `
        <div class="ms-detail-header">
            <h3 class="ms-detail-title">楼层 #${floorNum}（${entries.length} 条记录）</h3>
            <div class="ms-detail-actions">
                <button type="button" class="btn-secondary" id="ms-floor-copy-btn">复制本层全部</button>
            </div>
        </div>
        ${asyncCardHtml}
        ${cardsHtml || '<div class="ms-empty">本层无模块变更条目</div>'}
        <div class="ms-floor-edit-mount" data-floor="${floorNum}">手动编辑楼层模块入口将在后续版本开放。</div>
    `;

    detailEl.querySelector('#ms-floor-copy-btn')?.addEventListener('click', async () => {
        const combined = [
            asyncFloorText ? `[异步模块原文]\n${asyncFloorText}` : '',
            ...entries.map((e) => extractEntryRaw(e)),
        ].filter(Boolean).join('\n\n');
        const ok = await copyText(doc, combined);
        showToast(ok ? `已复制楼层 #${floorNum} 模块数据` : '复制失败', ok ? 'success' : 'warning');
    });
}

function buildModuleRawText(moduleData) {
    const items = Array.isArray(moduleData?.data) ? moduleData.data : [];
    return items.map((item) => extractEntryRaw(item)).filter(Boolean).join('\n\n');
}

function buildModuleJsonText(moduleData) {
    const payload = {
        moduleName: moduleData?.moduleConfig?.name || '',
        displayName: moduleData?.moduleConfig?.displayName || '',
        moduleCount: moduleData?.moduleCount ?? (Array.isArray(moduleData?.data) ? moduleData.data.length : 0),
        variables: moduleData?.variables ?? undefined,
        entries: (Array.isArray(moduleData?.data) ? moduleData.data : []).map((item) => ({
            messageIndex: item?.moduleData?.messageIndex ?? item?.messageIndex,
            raw: item?.moduleData?.raw ?? item?.raw ?? item?.moduleString ?? '',
            variables: item?.moduleData?.variables ?? item?.variables ?? undefined,
        })),
    };
    try {
        return JSON.stringify(payload, null, 2);
    } catch (err) {
        return `// JSON 序列化失败: ${err?.message || err}`;
    }
}

function renderRawModuleList(doc, state) {
    const listEl = doc.getElementById('ms-raw-module-list');
    const searchVal = (doc.getElementById('ms-raw-search')?.value || '').trim().toLowerCase();
    if (!listEl) return;

    const content = state.processResult?.content || {};
    const names = Object.keys(content);
    const filtered = names.filter((name) => {
        if (!searchVal) return true;
        const display = content[name]?.moduleConfig?.displayName || '';
        return `${name} ${display}`.toLowerCase().includes(searchVal);
    });

    if (filtered.length === 0) {
        listEl.innerHTML = `<div class="ms-empty">${names.length ? '无匹配模块' : '暂无模块数据'}</div>`;
        if (!names.length) {
            const detailEl = doc.getElementById('ms-raw-detail');
            if (detailEl) detailEl.innerHTML = `<div class="ms-empty">当前聊天暂无可展示的模块原始数据</div>`;
        }
        return;
    }

    if (!state.selectedModule || !filtered.includes(state.selectedModule)) {
        state.selectedModule = filtered[0];
    }

    listEl.innerHTML = filtered.map((name) => {
        const md = content[name] || {};
        const display = md.moduleConfig?.displayName || name;
        const count = md.moduleCount ?? (Array.isArray(md.data) ? md.data.length : 0);
        const active = name === state.selectedModule ? ' active' : '';
        return `
            <button type="button" class="ms-list-item${active}" data-module="${escapeHtml(name)}">
                <span class="ms-list-item-title">
                    <span>${escapeHtml(display)}</span>
                    <span class="ms-count-badge">${count}</span>
                </span>
                <span class="ms-list-item-sub">${escapeHtml(name)}</span>
            </button>
        `;
    }).join('');

    listEl.querySelectorAll('.ms-list-item').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.selectedModule = btn.dataset.module || '';
            renderRawModuleList(doc, state);
            renderRawDetail(doc, state);
        });
    });

    renderRawDetail(doc, state);
}

function renderRawDetail(doc, state) {
    const detailEl = doc.getElementById('ms-raw-detail');
    if (!detailEl) return;
    const moduleData = state.processResult?.content?.[state.selectedModule];
    if (!moduleData) {
        detailEl.innerHTML = `<div class="ms-empty">请在左侧选择一个模块</div>`;
        return;
    }
    const display = moduleData.moduleConfig?.displayName || state.selectedModule;
    const outputText = state.rawMode === 'text'
        ? (buildModuleRawText(moduleData) || '（无原文条目）')
        : buildModuleJsonText(moduleData);

    detailEl.innerHTML = `
        <div class="ms-detail-header">
            <h3 class="ms-detail-title">${escapeHtml(display)}（${escapeHtml(state.selectedModule)}）</h3>
            <div class="ms-detail-actions">
                <button type="button" class="btn-secondary ms-mode-btn${state.rawMode === 'json' ? ' active' : ''}" data-mode="json">结构化变量 JSON</button>
                <button type="button" class="btn-secondary ms-mode-btn${state.rawMode === 'text' ? ' active' : ''}" data-mode="text">汇总原文</button>
                <button type="button" class="btn-secondary" id="ms-raw-copy-btn">复制</button>
            </div>
        </div>
        <pre class="ms-pre" id="ms-raw-pre">${escapeHtml(outputText)}</pre>
    `;

    detailEl.querySelectorAll('.ms-mode-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.rawMode = btn.dataset.mode === 'text' ? 'text' : 'json';
            renderRawDetail(doc, state);
        });
    });
    detailEl.querySelector('#ms-raw-copy-btn')?.addEventListener('click', async () => {
        const ok = await copyText(doc, outputText);
        showToast(ok ? '已复制到剪贴板' : '复制失败', ok ? 'success' : 'warning');
    });
}

export async function refreshModuleSummary(doc) {
    if (!doc) return;
    const state = getOrCreateState(doc);
    injectIframeRuntime(doc, state);
    syncModuleSummaryTheme(doc);

    const token = ++state.renderToken;
    const host = doc.getElementById('ms-overview-host');
    const countEl = doc.getElementById('ms-overview-count');
    if (host) host.innerHTML = `<div class="ms-empty">正在提取并渲染模块数据…</div>`;
    if (countEl) countEl.textContent = '加载中…';
    setProgress(doc, true, 10);

    try {
        const extractParams = {
            startIndex: 0,
            endIndex: null,
            moduleFilters: getContextBottomUIFilteredModuleConfigs(),
        };
        const shouldCancel = () => token !== state.renderToken;
        const processResult = await buildStyledProcessResultAsync(extractParams, {
            onModule: (_name, idx, total) => {
                if (shouldCancel()) return;
                setProgress(doc, true, 15 + (idx / Math.max(1, total)) * 45);
            },
            shouldCancel,
        });
        if (!processResult || shouldCancel()) return;

        state.processResult = processResult;
        state.floorMap = groupProcessResultByMessageIndex(processResult) || {};

        // Tab 1: 模块总览（分片插入）
        if (host) {
            host.innerHTML = '';
            const nestedIndex = buildLazyNestedIndex(processResult);
            const moduleNames = Object.keys(processResult.content || {});
            if (moduleNames.length === 0) {
                host.innerHTML = `<div class="ms-empty">当前聊天暂无可汇总的模块数据</div>`;
            } else {
                for (let i = 0; i < moduleNames.length; i++) {
                    if (shouldCancel()) return;
                    const name = moduleNames[i];
                    const mod = processResult.content[name];
                    let chunk = state.buildModuleSummaryHtml(mod);
                    if (chunk) {
                        chunk = replaceNestedLazy(chunk, nestedIndex);
                        const wrap = doc.createElement('div');
                        wrap.className = 'ms-summary-block';
                        wrap.dataset.moduleName = `${name} ${mod?.moduleConfig?.displayName || ''}`.trim();
                        const holder = doc.createElement('div');
                        wrap.appendChild(holder);
                        host.appendChild(wrap);
                        if (typeof state.insertSummaryChunk === 'function') {
                            state.insertSummaryChunk(holder, chunk);
                        } else {
                            wrap.innerHTML = chunk;
                        }
                        holder.remove();
                    }
                    setProgress(doc, true, 60 + ((i + 1) / Math.max(1, moduleNames.length)) * 35);
                    await yieldToMain();
                }
                replaceNestedInDomLazy(host, nestedIndex);
            }
            applyOverviewFilter(doc);
        }

        // Tab 2 & Tab 3
        renderFloorList(doc, state);
        renderRawModuleList(doc, state);
        setProgress(doc, false);
    } catch (err) {
        errorLog('[ModuleSummary] 刷新失败:', err);
        if (host && token === state.renderToken) {
            host.innerHTML = `<div class="ms-empty">模块汇总渲染失败：${escapeHtml(err?.message || err)}</div>`;
        }
        setProgress(doc, false);
    }
}

export function initModuleSummary(doc, options = {}) {
    if (!doc) return;
    const state = getOrCreateState(doc);
    if (typeof options.onClose === 'function') state.onClose = options.onClose;
    if (typeof options.buildModuleSummaryHtml === 'function') state.buildModuleSummaryHtml = options.buildModuleSummaryHtml;
    if (typeof options.insertSummaryChunk === 'function') state.insertSummaryChunk = options.insertSummaryChunk;

    syncModuleSummaryTheme(doc);
    injectIframeRuntime(doc, state);

    if (state.initialized) return;
    state.initialized = true;

    // 顶栏：主题切换 / 刷新 / 关闭
    doc.getElementById('ms-theme-toggle')?.addEventListener('click', () => {
        const next = getNextTheme(getTheme());
        saveTheme(next);
        applyTheme(doc, next);
        try {
            window.dispatchEvent(new CustomEvent('ccore-theme-changed', { detail: { theme: next } }));
        } catch { /* 忽略 */ }
    });
    doc.getElementById('ms-refresh-btn')?.addEventListener('click', () => {
        refreshModuleSummary(doc);
    });
    doc.getElementById('close-btn')?.addEventListener('click', () => {
        state.onClose?.();
    });

    // 左侧导航切换
    const navItems = [...doc.querySelectorAll('#ms-nav .nav-item')];
    const sections = [...doc.querySelectorAll('.content-area .view-section')];
    navItems.forEach((item) => {
        item.addEventListener('click', () => {
            const targetId = item.dataset.target;
            navItems.forEach((n) => n.classList.toggle('active', n === item));
            sections.forEach((s) => s.classList.toggle('active', s.id === targetId));
        });
    });

    // Tab 1 工具栏
    doc.getElementById('ms-overview-search')?.addEventListener('input', () => applyOverviewFilter(doc));
    doc.getElementById('ms-expand-all')?.addEventListener('click', () => toggleAllOverviewDetails(doc, true));
    doc.getElementById('ms-collapse-all')?.addEventListener('click', () => toggleAllOverviewDetails(doc, false));

    // Tab 2 & Tab 3 搜索
    doc.getElementById('ms-floor-search')?.addEventListener('input', () => renderFloorList(doc, state));
    doc.getElementById('ms-raw-search')?.addEventListener('input', () => renderRawModuleList(doc, state));
}
