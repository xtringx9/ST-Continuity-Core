// src/services/pluginBackupService.js
// 全插件配置导出/导入服务层：对接 configManager 与 5 大独立资产库单例。

import configManager, { extensionFolderPath } from '../singleton/configManager.js';
import * as promptLibraryStore from '../singleton/promptLibraryStore.js';
import characterStore from '../singleton/characterStore.js';
import imageCharacterStore from '../singleton/imageCharacterStore.js';
import imageOutfitStore from '../singleton/imageOutfitStore.js';
import voiceProfileStore from '../singleton/voiceProfileStore.js';
import {
    PLUGIN_BACKUP_SECTION_DEFS,
    buildPluginBackupEnvelope,
    mergePluginBackupSection,
    computePluginBackupDiffSummary,
} from './pluginBackupCore.js';
import { normalizeCoreCharacterStore } from './character/coreCharacterModel.js';
import { normalizeImageOutfitStore } from './image/imageOutfitModel.js';

function deepClone(v) {
    try { return JSON.parse(JSON.stringify(v)); } catch { return v; }
}

async function readPluginVersion() {
    try {
        const res = await fetch(`${extensionFolderPath}/manifest.json`, { cache: 'no-store' });
        if (!res.ok) return '';
        const json = await res.json();
        return String(json?.version || '').trim();
    } catch {
        return '';
    }
}

/**
 * 异步收集当前本机全部 14 个配置与资产库分区快照
 * @returns {Promise<{ sections: Object, storeErrors: Array<{ id: string, error: string }> }>}
 */
export async function collectCurrentPluginSections() {
    await Promise.all([
        promptLibraryStore.ready().catch(() => {}),
        characterStore.ready().catch(() => {}),
        imageCharacterStore.ready().catch(() => {}),
        imageOutfitStore.ready().catch(() => {}),
        voiceProfileStore.ready().catch(() => {}),
    ]);

    const storeErrors = [];
    const sections = {
        extensionConfig: deepClone(configManager.getExtensionConfig() || {}),
        moduleConfig: deepClone(configManager.getModuleConfig() || {}),
        asyncConfig: deepClone(configManager.getGlobalAsyncConfig() || {}),
        generatorConfig: deepClone(configManager.getGeneratorConfig() || {}),
        imageConfig: deepClone(configManager.getImageConfig() || {}),
        voiceConfig: deepClone(configManager.getVoiceConfig() || {}),
        phoneConfig: deepClone(configManager.getPhoneConfig() || {}),
        chatToolsConfig: deepClone(configManager.getChatToolsConfig() || {}),
        characterBindings: deepClone(configManager.getCharacterBindingConfig() || {}),
    };

    const libChecks = [
        ['promptLibrary', promptLibraryStore.getPromptLibraryError, () => promptLibraryStore.getPromptLibrary()],
        ['characters', characterStore.getCharacterStoreError, () => characterStore.getCharacterStore()],
        ['imageCharacters', imageCharacterStore.getImageCharacterStoreError, () => imageCharacterStore.getImageCharacterStore()],
        ['imageOutfits', imageOutfitStore.getImageOutfitStoreError, () => imageOutfitStore.getImageOutfitStore()],
        ['voiceProfiles', voiceProfileStore.getVoiceProfileStoreError, () => voiceProfileStore.getVoiceProfileStore()],
    ];

    for (const [id, getErr, getDoc] of libChecks) {
        const err = getErr?.();
        if (err) {
            storeErrors.push({ id, error: String(err?.message || err) });
        } else {
            sections[id] = deepClone(getDoc());
        }
    }

    return { sections, storeErrors };
}

function buildDownloadStamp() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function triggerJsonDownload(doc, fileName, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = fileName;
    a.style.display = 'none';
    doc.body.appendChild(a);
    a.click();
    setTimeout(() => {
        try { a.remove(); } catch { /* ignore */ }
        URL.revokeObjectURL(url);
    }, 800);
}

/**
 * 打包并触发下载整插件备份 JSON
 */
export async function downloadPluginBackup(doc, { selectedSectionIds = null, includeSecrets = false } = {}) {
    const { sections, storeErrors } = await collectCurrentPluginSections();
    const pluginVersion = await readPluginVersion();
    const envelope = buildPluginBackupEnvelope(sections, {
        selectedSectionIds,
        includeSecrets,
        pluginVersion,
    });
    const stamp = buildDownloadStamp();
    const fileName = `[CCore]PluginBackup_${stamp}${includeSecrets ? '_WITH_SECRETS' : ''}.json`;
    triggerJsonDownload(doc || document, fileName, envelope);
    return { fileName, envelope, storeErrors };
}

/**
 * 生成导入前差异预览
 */
export async function previewPluginBackupImport(envelope, {
    selectedSectionIds = null,
    mode = 'merge',
    preserveLocalSecrets = true,
} = {}) {
    const { sections: currentSections, storeErrors } = await collectCurrentPluginSections();
    const diff = computePluginBackupDiffSummary(
        currentSections,
        envelope?.sections || {},
        selectedSectionIds,
        { mode, preserveLocalSecrets },
    );
    return { ...diff, storeErrors };
}

/**
 * 应用整插件备份导入
 */
export async function applyPluginBackupImport(envelope, {
    selectedSectionIds = null,
    mode = 'merge',
    preserveLocalSecrets = true,
} = {}) {
    const { sections: currentSections } = await collectCurrentPluginSections();
    const incomingSections = envelope?.sections || {};
    const wanted = new Set(
        Array.isArray(selectedSectionIds)
            ? selectedSectionIds
            : PLUGIN_BACKUP_SECTION_DEFS.map(d => d.id),
    );

    const applied = [];
    const failed = [];

    const configSetters = {
        extensionConfig: (v) => configManager.setExtensionConfig(v),
        moduleConfig: (v) => configManager.setModuleConfig(v),
        asyncConfig: (v) => configManager.setGlobalAsyncConfig(v),
        generatorConfig: (v) => configManager.setGeneratorConfig(v),
        imageConfig: (v) => configManager.setImageConfig(v),
        voiceConfig: (v) => configManager.setVoiceConfig(v),
        phoneConfig: (v) => configManager.setPhoneConfig(v),
        chatToolsConfig: (v) => configManager.setChatToolsConfig(v),
        characterBindings: (v) => configManager.setCharacterBindingConfig(v),
    };

    configManager.withBatchedSave(() => {
        for (const [id, setter] of Object.entries(configSetters)) {
            if (!wanted.has(id) || incomingSections[id] === undefined) continue;
            try {
                const nextVal = mergePluginBackupSection(id, currentSections[id], incomingSections[id], {
                    mode,
                    preserveLocalSecrets,
                });
                setter(nextVal);
                applied.push(id);
            } catch (err) {
                failed.push({ id, error: String(err?.message || err) });
            }
        }
    });

    // 独立库写入顺序：imageCharacters 先于 characters，避免镜像覆盖核心独有 NPC
    if (wanted.has('promptLibrary') && incomingSections.promptLibrary !== undefined) {
        try {
            const nextVal = mergePluginBackupSection('promptLibrary', currentSections.promptLibrary, incomingSections.promptLibrary, {
                mode,
                preserveLocalSecrets,
            });
            await promptLibraryStore.commitPromptLibraryDocument(nextVal);
            applied.push('promptLibrary');
        } catch (err) {
            failed.push({ id: 'promptLibrary', error: String(err?.message || err) });
        }
    }

    if (wanted.has('imageCharacters') && incomingSections.imageCharacters !== undefined) {
        try {
            const nextVal = mergePluginBackupSection('imageCharacters', currentSections.imageCharacters, incomingSections.imageCharacters, {
                mode,
                preserveLocalSecrets,
            });
            await imageCharacterStore.commitImageCharacterStoreDocument(nextVal);
            applied.push('imageCharacters');
        } catch (err) {
            failed.push({ id: 'imageCharacters', error: String(err?.message || err) });
        }
    }

    if (wanted.has('characters') && incomingSections.characters !== undefined) {
        try {
            const nextVal = normalizeCoreCharacterStore(
                mergePluginBackupSection('characters', currentSections.characters, incomingSections.characters, {
                    mode,
                    preserveLocalSecrets,
                }),
            );
            characterStore.mutateCharacterStore((doc) => {
                doc.schemaVersion = nextVal.schemaVersion;
                doc.characters = nextVal.characters;
                doc.bindings = nextVal.bindings;
            });
            await characterStore.saveCharacterStoreNow();
            applied.push('characters');
        } catch (err) {
            failed.push({ id: 'characters', error: String(err?.message || err) });
        }
    }

    if (wanted.has('imageOutfits') && incomingSections.imageOutfits !== undefined) {
        try {
            const nextVal = normalizeImageOutfitStore(
                mergePluginBackupSection('imageOutfits', currentSections.imageOutfits, incomingSections.imageOutfits, {
                    mode,
                    preserveLocalSecrets,
                }),
            );
            imageOutfitStore.mutateImageOutfitStore((doc) => {
                doc.schemaVersion = nextVal.schemaVersion;
                doc.outfits = nextVal.outfits;
                doc.bindings = nextVal.bindings;
            });
            await imageOutfitStore.saveImageOutfitStoreNow();
            applied.push('imageOutfits');
        } catch (err) {
            failed.push({ id: 'imageOutfits', error: String(err?.message || err) });
        }
    }

    if (wanted.has('voiceProfiles') && incomingSections.voiceProfiles !== undefined) {
        try {
            const nextVal = mergePluginBackupSection('voiceProfiles', currentSections.voiceProfiles, incomingSections.voiceProfiles, {
                mode,
                preserveLocalSecrets,
            });
            await voiceProfileStore.commitVoiceProfileStoreDocument(nextVal);
            applied.push('voiceProfiles');
        } catch (err) {
            failed.push({ id: 'voiceProfiles', error: String(err?.message || err) });
        }
    }

    return { applied, failed };
}
