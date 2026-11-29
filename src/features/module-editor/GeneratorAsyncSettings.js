// 番外 > 异步：左侧生成内容列表 + 右侧异步配置（与番外 > 配置同构）
// 生成内容没有独立异步开关，是否出现在小 Cc 中沿用 generator.enabled。

import { translate } from '../../../../../../i18n.js';
import { errorLog } from '../../utils/logger.js';
import { showToast } from '../../shared/Toast.js';
import configManager from '../../singleton/configManager.js';
import { renderAsyncSettings } from './AsyncSettings.js';

let _doc = null;
let _listEl = null;
let _formEl = null;
let _saveBtn = null;
let _workingConfig = null;
let _workingName = '';
let _dirty = false;

/**
 * 初始化「番外 > 异步」页（只执行一次）
 * @param {Document} doc iframe 文档
 */
export function initGeneratorAsyncSettings(doc) {
    _doc = doc;
    _listEl = doc.getElementById('gen-async-list');
    _formEl = doc.getElementById('view-generator-async-form');
    _saveBtn = doc.getElementById('header-gen-async-save-btn');
    if (!_listEl || !_formEl) return;

    _workingConfig = JSON.parse(JSON.stringify(configManager.getGeneratorConfig()));
    _saveBtn?.addEventListener('click', () => saveCurrent(false));

    renderList();
}

/**
 * 重新读取配置并刷新（进入该视图时调用）
 */
export function refreshGeneratorAsyncSettings() {
    if (!_doc) return;
    if (_dirty) saveCurrent(true);
    _workingConfig = JSON.parse(JSON.stringify(configManager.getGeneratorConfig()));
    const generators = _workingConfig.generators || [];
    if (!generators.some(g => g.name === _workingName)) {
        _workingName = generators[0]?.name || '';
    }
    renderList();
}

function renderList() {
    if (!_listEl || !_workingConfig) return;
    const generators = _workingConfig.generators || [];
    _listEl.innerHTML = '';

    if (generators.length === 0) {
        _listEl.innerHTML = `<div style="padding:10px;text-align:center;color:var(--text-secondary);font-size:12px;">${translate('ccore_gen_async_empty')}</div>`;
        renderForm();
        return;
    }

    if (!_workingName) _workingName = generators[0].name;

    generators.forEach(gen => {
        const item = _doc.createElement('div');
        item.className = 'module-list-item gen-list-item';
        if (gen.name === _workingName) item.classList.add('active');
        if (gen.enabled === false) item.classList.add('disabled');
        item.dataset.genName = gen.name;
        item.innerHTML = `
            <div class="module-item-content">
                <div class="module-item-header">
                    <span class="module-item-name">${escapeHtml(gen.displayName || gen.name || '')}</span>
                    <small style="opacity:0.5;font-size:0.8em;">#${escapeHtml(gen.name || '')}</small>
                </div>
            </div>
        `;
        item.addEventListener('click', () => {
            if (_dirty) saveCurrent(true);
            _workingName = gen.name;
            renderList();
            if (window.innerWidth <= 768) {
                _doc.body.classList.add('mobile-view-detail-module');
            }
        });
        _listEl.appendChild(item);
    });

    renderForm();
}

function renderForm() {
    if (!_formEl) return;
    const gen = _workingConfig?.generators?.find(g => g.name === _workingName);
    if (!gen) {
        _formEl.innerHTML = `<p class="async-group-hint">${translate('ccore_gen_async_empty')}</p>`;
        updateSaveButton();
        return;
    }
    if (!gen.async) gen.async = {};
    renderAsyncSettings(_doc, {
        containerId: 'view-generator-async-form',
        prefix: 'genasync',
        mode: 'generator',
        config: gen.async,
        onChange: () => { _dirty = true; updateSaveButton(); },
    });
    updateSaveButton();
}

function updateSaveButton() {
    if (!_saveBtn) return;
    _saveBtn.disabled = !_dirty;
    _saveBtn.style.opacity = _dirty ? '1' : '0.5';
}

function saveCurrent(silent = false) {
    if (!_workingConfig || !_workingName) return;
    try {
        configManager.setGeneratorConfig(_workingConfig);
        configManager.saveGeneratorConfigNow();
        _dirty = false;
        updateSaveButton();
        if (!silent) showToast(translate('ccore_gen_async_saved'), 'success');
    } catch (err) {
        errorLog('[GeneratorAsyncSettings] 保存失败:', err);
        showToast(translate('ccore_gen_async_save_failed'), 'error');
    }
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
