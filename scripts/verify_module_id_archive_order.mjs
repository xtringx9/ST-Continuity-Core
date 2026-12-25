// scripts/verify_module_id_archive_order.mjs
// 模块稳定 ID、归档收纳（archived）、活跃优先解析与双轨排序（promptOrder / displayOrder）单测（零 ST 依赖）

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

import {
    ensureModuleIds,
    isModuleArchived,
    getModulePromptOrder,
    getModuleDisplayOrder,
    sortModulesByPromptOrder,
    sortModulesByDisplayOrder,
    resolveActiveModuleByName,
    resolveRenderableModules,
    findModuleConfigForName,
    getNextOrdersForNewModule,
} from '../src/config/moduleIdentityCore.js';
import { validateConfig, normalizeConfig } from '../src/config/moduleConfigTemplate.js';
import { getBuiltinModules, mergeBuiltinModules } from '../src/builtins/modules/index.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

test('ensureModuleIds backfills unique IDs, uses deterministic builtin IDs, and deduplicates collisions', () => {
    const list = [
        { name: 'env', builtinKey: 'env' },
        { name: 'custom_a', id: 'mod_keep_me' },
        { name: 'custom_dup', id: 'mod_keep_me' },
        { name: 'custom_b' },
    ];
    const r1 = ensureModuleIds(list);
    assert.equal(r1.changed, true);
    assert.equal(list[0].id, 'mod_builtin_env');
    assert.equal(list[1].id, 'mod_keep_me');
    assert.ok(list[2].id && list[2].id !== 'mod_keep_me');
    assert.ok(list[3].id && list[3].id.startsWith('mod_'));
    assert.equal(new Set(list.map(m => m.id)).size, 4);

    // 幂等
    const r2 = ensureModuleIds(list);
    assert.equal(r2.changed, false);
});

test('normalizeConfig preserves id, archived, promptOrder, displayOrder and falls back cleanly', () => {
    const cfg = normalizeConfig({
        modules: [
            { name: 'a', displayName: 'A', order: 5, enabled: true },
            { name: 'b', displayName: 'B', id: 'mod_b', order: 1, promptOrder: 10, displayOrder: 2, archived: true },
        ],
    });
    assert.ok(cfg.modules[0].id);
    assert.equal(cfg.modules[0].archived, false);
    assert.equal(cfg.modules[0].promptOrder, 5);
    assert.equal(cfg.modules[0].displayOrder, 5);

    assert.equal(cfg.modules[1].id, 'mod_b');
    assert.equal(cfg.modules[1].archived, true);
    assert.equal(cfg.modules[1].promptOrder, 10);
    assert.equal(cfg.modules[1].displayOrder, 2);

    const v = validateConfig(cfg);
    assert.equal(v.isValid, true);
    assert.deepEqual(v.warnings, []);
});

test('validateConfig warns on invalid archived / promptOrder / displayOrder types', () => {
    const v = validateConfig({
        modules: [
            { name: 'x', displayName: 'X', archived: 'yes', promptOrder: '1', displayOrder: null },
        ],
    });
    assert.equal(v.isValid, true);
    assert.ok(v.warnings.some(w => w.includes('archived')));
    assert.ok(v.warnings.some(w => w.includes('promptOrder')));
    assert.ok(v.warnings.some(w => w.includes('displayOrder')));
});

test('promptOrder and displayOrder sort independently and fall back to order', () => {
    const mods = [
        { name: 'm1', order: 0, promptOrder: 2, displayOrder: 0 },
        { name: 'm2', order: 1, promptOrder: 0, displayOrder: 2 },
        { name: 'm3', order: 2, promptOrder: 1, displayOrder: 1 },
        { name: 'm4', order: 3 },
    ];
    assert.deepEqual(sortModulesByPromptOrder(mods).map(m => m.name), ['m2', 'm3', 'm1', 'm4']);
    assert.deepEqual(sortModulesByDisplayOrder(mods).map(m => m.name), ['m1', 'm3', 'm2', 'm4']);
    assert.equal(getModulePromptOrder(mods[3], 99), 3);
    assert.equal(getModuleDisplayOrder(mods[3], 99), 3);
    assert.deepEqual(getNextOrdersForNewModule(mods), { promptOrder: 4, displayOrder: 4 });
});

test('resolveRenderableModules and findModuleConfigForName keep archived styles and prefer active on name collision', () => {
    const all = [
        { id: 'mod_old_state', name: 'state', displayName: '旧状态', archived: true, enabled: true, variables: [{ name: 'v1', enabled: true }, { name: 'v2', enabled: false }] },
        { id: 'mod_new_state', name: 'state', displayName: '新状态', archived: false, enabled: true, variables: [{ name: 'v1', enabled: true }] },
        { id: 'mod_old_only', name: 'legacy_log', displayName: '旧日志', archived: true, enabled: true, compatibleModuleNames: ['oldlog'], variables: [{ name: 't', enabled: true }] },
        { id: 'mod_active_other', name: 'env', displayName: '环境', archived: false, enabled: true, variables: [] },
    ];

    assert.equal(isModuleArchived(all[0]), true);
    assert.equal(resolveActiveModuleByName(all, 'state')?.id, 'mod_new_state');
    assert.equal(resolveActiveModuleByName(all, 'legacy_log'), null);

    const renderable = resolveRenderableModules(all);
    assert.deepEqual(renderable.map(m => m.id), ['mod_new_state', 'mod_active_other', 'mod_old_only']);
    assert.equal(renderable.find(m => m.id === 'mod_old_only').variables.length, 1);

    // 同名冲突时活跃模块永远胜出
    assert.equal(findModuleConfigForName(all, 'state')?.id, 'mod_new_state');
    // 无同名活跃替代时仍能命中归档模块（含兼容别名）
    assert.equal(findModuleConfigForName(all, 'legacy_log')?.id, 'mod_old_only');
    assert.equal(findModuleConfigForName(all, 'other', 'oldlog')?.id, 'mod_old_only');
});

test('builtin modules have deterministic IDs and mergeBuiltinModules does not overwrite archived custom same-name backup', () => {
    const builtins = getBuiltinModules();
    assert.deepEqual(
        builtins.map(m => m.id),
        ['mod_builtin_sum', 'mod_builtin_item', 'mod_builtin_msg', 'mod_builtin_world', 'mod_builtin_env', 'mod_builtin_task', 'mod_builtin_event', 'mod_builtin_fog'],
    );

    const existing = [
        { id: 'mod_old_env', name: 'env', displayName: '归档旧环境', archived: true, order: 0, promptOrder: 0, displayOrder: 0, variables: [] },
    ];
    const merged = mergeBuiltinModules(existing, { overwriteExisting: true });
    assert.equal(merged.addedCount, 8);
    assert.equal(merged.updatedCount, 0);
    assert.equal(merged.modules[0].id, 'mod_old_env');
    assert.equal(merged.modules[0].archived, true);
    assert.equal(merged.modules.find(m => m.id === 'mod_builtin_env').archived, false);
    assert.equal(merged.modules.find(m => m.id === 'mod_builtin_env').promptOrder, 5);
});

test('promptGenerator has no const reassignment to sortModulesByPromptOrder and ModuleOrderDialog avoids min-width overflow', () => {
    const pgSource = fs.readFileSync(path.join(repoRoot, 'src/modules/promptGenerator.js'), 'utf8');
    const activeLines = pgSource.split(/\r?\n/).filter(l => !l.trimStart().startsWith('//'));
    assert.ok(
        !activeLines.some(l => /\b(?:embeddableModules|bodyModules|bodySurroundModules|specificPositionModules|bodyDynamicModules|afterBodyModules)\s*=\s*sortModulesByPromptOrder/.test(l)),
        'generateModuleOrderPrompt must not reassign const bucket arrays',
    );
    assert.ok(
        pgSource.includes('sortModulesByPromptOrder(filterModulesByMode(modulesData.filter(module => module.enabled !== false), effectiveMode))'),
        'generateModuleOrderPrompt must sort enabledModules before bucketing',
    );
    assert.ok(
        pgSource.includes('bodyStartModules.length > 0 || bodyEndModules.length > 0'),
        'generateModuleOrderPrompt must include bodyStartModules and bodyEndModules in its render guard',
    );

    const dlgSource = fs.readFileSync(path.join(repoRoot, 'src/features/module-editor/ModuleOrderDialog.js'), 'utf8');
    assert.ok(!dlgSource.includes('min-width:min(520px'), 'ModuleOrderDialog must not force min-width overflowing parent');
    assert.ok(dlgSource.includes('overflow-x:hidden'), 'ModuleOrderDialog list must prevent horizontal scroll');
    assert.ok(dlgSource.includes("addEventListener('pointerdown'"), 'ModuleOrderDialog should use pointer-based live drag reorder');
});

console.log(`\nALL ${passed} MODULE ID/ARCHIVE/ORDER TESTS PASSED`);
