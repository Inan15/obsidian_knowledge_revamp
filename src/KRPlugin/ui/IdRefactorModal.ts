import { App, Modal, Notice, Setting, TFile, normalizePath } from 'obsidian';
import type KnowledgeRevampPlugin from '../../main';
import { K_File } from '../ObsidianFileHandler';
import { MetaDataParser } from '../Parser';
import { KR_FOLDERS } from '../constants';
import {
	listFolderFiles,
	resolveLinkToTFile,
	sanitizeFileNameSegment,
} from './treeHelpers';

export type KRFolderName = (typeof KR_FOLDERS)[keyof typeof KR_FOLDERS];

export interface PlannedRename {
	file: TFile;
	oldPath: string;
	newPath: string;
	isRoot: boolean;
}

export interface IdRefactorResult {
	updatedCount: number;
	renamedCount: number;
	failedPaths: string[];
}

/**
 * Returns `rootFile` plus all descendants reachable strictly via `parents[0]`
 * (primary lineage, cycle-safe BFS). Secondary abstraction parents (`parents[1..]`)
 * are intentionally ignored so unrelated lineages are never renamed.
 */
export function collectPrimaryLineageFiles(
	app: App,
	parser: MetaDataParser,
	rootFile: TFile,
	folder: KRFolderName,
): TFile[] {
	const primaryChildren = new Map<string, TFile[]>();
	const folderFiles = listFolderFiles(app, folder);

	for (const file of folderFiles) {
		let parents: string[] = [];
		try {
			const md = parser.getRuleFileMetaData(new K_File(file));
			parents = md?.parents ?? [];
		} catch {
			continue;
		}

		// Multi-parent convention: parents[0] owns the ID namespace. Never sort parents.
		const primaryParentRef = parents[0];
		if (!primaryParentRef) {
			continue;
		}

		const parentTFile = resolveLinkToTFile(app, primaryParentRef, file.path);
		if (!parentTFile) {
			continue;
		}

		const children = primaryChildren.get(parentTFile.path) ?? [];
		if (!children.some((c) => c.path === file.path)) {
			children.push(file);
		}
		primaryChildren.set(parentTFile.path, children);
	}

	const result: TFile[] = [];
	const visited = new Set<string>();
	const queue: TFile[] = [rootFile];

	while (queue.length > 0) {
		const current = queue.shift();
		if (!current || visited.has(current.path)) {
			continue;
		}
		visited.add(current.path);
		result.push(current);

		for (const child of primaryChildren.get(current.path) ?? []) {
			if (!visited.has(child.path)) {
				queue.push(child);
			}
		}
	}

	return result;
}

/**
 * Computes the new vault path for a file when its ID prefix changes from `oldId` to `newId`.
 * - `oldId.Title.md` -> `newId.Title.md`
 * - `oldId.md` -> `newId.md`
 * - `Title.md` (legacy file without prefix) -> `newId.Title.md`
 */
export function computeRenamedPath(file: TFile, oldId: string, newId: string): string {
	const cleanOld = sanitizeFileNameSegment(oldId);
	const cleanNew = sanitizeFileNameSegment(newId);
	const base = file.basename;

	let newBase: string;
	if (cleanOld.length > 0 && base.startsWith(`${cleanOld}.`)) {
		newBase = `${cleanNew}.${base.slice(cleanOld.length + 1)}`;
	} else if (cleanOld.length > 0 && base === cleanOld) {
		newBase = cleanNew;
	} else if (base.startsWith(`${cleanNew}.`) || base === cleanNew) {
		newBase = base;
	} else {
		newBase = `${cleanNew}.${base}`;
	}

	const parentPath = file.parent && !file.parent.isRoot() ? `${file.parent.path}/` : '';
	return normalizePath(`${parentPath}${newBase}.${file.extension}`);
}

export function planIdRefactor(
	app: App,
	parser: MetaDataParser,
	rootFile: TFile,
	oldId: string,
	newId: string,
	folder: KRFolderName,
): PlannedRename[] {
	const lineage = collectPrimaryLineageFiles(app, parser, rootFile, folder);
	return lineage.map((file) => ({
		file,
		oldPath: file.path,
		newPath: computeRenamedPath(file, oldId, newId),
		isRoot: file.path === rootFile.path,
	}));
}

/**
 * Executes a full root-split ID refactor:
 * - Clears `parents` on `rootFile` (it becomes a new root).
 * - Updates `id` and `path` on `rootFile` and all `parents[0]` descendants.
 * - Renames each affected file via `fileManager.renameFile` so Obsidian updates `[[wikilinks]]`.
 * - Propagates plain-path `rulesId` references if refactoring inside `rules/`.
 */
async function waitForFrontmatterId(
	app: App,
	file: TFile,
	expectedId: string,
	timeoutMs = 1000,
): Promise<void> {
	const current: unknown = app.metadataCache.getFileCache(file)?.frontmatter?.['id'];
	if (typeof current === 'string' && current.trim() === expectedId) {
		return;
	}

	await new Promise<void>((resolve) => {
		let done = false;
		const finish = () => {
			if (done) return;
			done = true;
			app.metadataCache.offref(ref);
			window.clearTimeout(timer);
			resolve();
		};

		const ref = app.metadataCache.on('changed', (changedFile) => {
			if (changedFile.path !== file.path) return;
			const updatedId: unknown = app.metadataCache.getFileCache(changedFile)?.frontmatter?.['id'];
			if (typeof updatedId === 'string' && updatedId.trim() === expectedId) {
				finish();
			}
		});

		const timer = window.setTimeout(finish, timeoutMs);
	});
}

export async function executeIdRefactor(
	plugin: KnowledgeRevampPlugin,
	plans: PlannedRename[],
	newId: string,
	folder: KRFolderName,
): Promise<IdRefactorResult> {
	let updatedCount = 0;
	let renamedCount = 0;
	const failedPaths: string[] = [];

	await plugin.runWithRefactorGuard(async () => {
		for (const plan of plans) {
			try {
				await plugin.app.fileManager.processFrontMatter(
					plan.file,
					(fm: Record<string, unknown>) => {
						fm['id'] = newId;
						if (plan.isRoot) {
							fm['parents'] = [];
						}
						fm['path'] = plan.newPath;
					},
				);
				updatedCount++;
			} catch (err) {
				console.error(`KR refactor frontmatter failed for ${plan.oldPath}:`, err);
				failedPaths.push(plan.oldPath);
			}
		}

		for (const plan of plans) {
			if (plan.newPath === plan.oldPath) {
				continue;
			}
			try {
				await plugin.app.fileManager.renameFile(plan.file, plan.newPath);
				renamedCount++;

				if (folder === KR_FOLDERS.rules) {
					await plugin.ruleIdEngine.handleRuleRenamed(
						plan.oldPath,
						new K_File(plan.file),
					);
				} else if (folder === KR_FOLDERS.objective) {
					const migrated = plugin.abstractionEngine.renameObjectiveInDismissed(
						plan.oldPath,
						plan.newPath,
					);
					if (migrated.changed) {
						plugin.settings.dismissedAbstractions = migrated.keys;
						await plugin.saveSettings();
					}
				}
			} catch (err) {
				console.error(`KR refactor rename failed for ${plan.oldPath}:`, err);
				if (!failedPaths.includes(plan.oldPath)) {
					failedPaths.push(plan.oldPath);
				}
			}
		}

		// Ensure MetadataCache reflects the updated IDs before releasing the refactor guard
		for (const plan of plans) {
			if (!failedPaths.includes(plan.oldPath)) {
				await waitForFrontmatterId(plugin.app, plan.file, newId);
			}
		}
	});

	return { updatedCount, renamedCount, failedPaths };
}

export interface IdRefactorModalOptions {
	file: K_File;
	folder: KRFolderName;
	oldId: string;
	/** Set when triggered automatically by a manual ID edit (`ChangeID`). */
	detectedNewId?: string;
	/** Called when the modal closes (e.g. to clear a pending prompt flag). */
	onFinish?: () => void;
}

/**
 * Prompts the user before changing an ID:
 * - Warns that changing ID makes this note a new root and removes its `parents`.
 * - Previews all primary-lineage (`parents[0]`) files and title renames that will happen.
 * - When triggered by `ChangeID`, also offers a one-click **Revert ID** button.
 */
export class IdRefactorModal extends Modal {
	private readonly plugin: KnowledgeRevampPlugin;
	private readonly file: K_File;
	private readonly folder: KRFolderName;
	private readonly oldId: string;
	private readonly isChangeIdPrompt: boolean;
	private readonly onFinish?: () => void;

	private newId: string;
	private errorMessage = '';
	private plans: PlannedRename[] = [];

	constructor(app: App, plugin: KnowledgeRevampPlugin, options: IdRefactorModalOptions) {
		super(app);
		this.plugin = plugin;
		this.file = options.file;
		this.folder = options.folder;
		this.oldId = options.oldId;
		this.isChangeIdPrompt = options.detectedNewId !== undefined;
		this.newId = options.detectedNewId ?? '';
		this.onFinish = options.onFinish;
	}

	onOpen(): void {
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();

		this.setTitle(
			this.isChangeIdPrompt ? 'ID change detected' : 'Refactor ID (make root)',
		);

		const warning = contentEl.createDiv({ cls: 'kr-refactor-warning' });
		warning.createDiv({
			text: 'Changing an ID post-creation turns this note into a new root and removes its parents.',
		});
		warning.createDiv({
			text: 'This file and all primary-lineage children (parents[0]) will have their IDs and title prefixes updated. Secondary abstraction links (parents[1..]) are left intact.',
		});

		contentEl.createEl('p', {
			text: `File: ${this.file.getPath()} (current ID: "${this.oldId}")`,
			cls: 'setting-item-description',
		});

		new Setting(contentEl)
			.setName('New ID')
			.setDesc('Must be unique across root notes.')
			.addText((text) => {
				text
					.setPlaceholder('Enter new root ID')
					.setValue(this.newId)
					.onChange((v) => {
						this.newId = v.trim();
						this.errorMessage = '';
						this.updatePreview(previewEl, errorEl);
					});
			});

		const errorEl = contentEl.createDiv({ cls: 'kr-refactor-error' });
		const previewEl = contentEl.createDiv();
		this.updatePreview(previewEl, errorEl);

		const btnSetting = new Setting(contentEl);
		if (this.isChangeIdPrompt) {
			btnSetting.addButton((btn) =>
				btn.setButtonText('Revert ID').onClick(() => {
					void this.revertId();
				}),
			);
		} else {
			btnSetting.addButton((btn) =>
				btn.setButtonText('Cancel').onClick(() => {
					this.close();
				}),
			);
		}

		btnSetting.addButton((btn) =>
			btn
				.setButtonText('Refactor ID')
				.setWarning()
				.onClick(() => {
					void this.confirmRefactor(errorEl);
				}),
		);
	}

	private updatePreview(previewEl: HTMLElement, errorEl: HTMLElement): void {
		previewEl.empty();
		errorEl.setText(this.errorMessage);

		const candidate = this.newId.trim();
		if (!candidate) {
			this.plans = [];
			previewEl.createEl('p', {
				text: 'Enter a new ID to preview affected files and renamed titles.',
				cls: 'setting-item-description',
			});
			return;
		}

		this.plans = planIdRefactor(
			this.app,
			this.plugin.parser,
			this.file.getfileObj(),
			this.oldId,
			candidate,
			this.folder,
		);

		previewEl.createEl('p', {
			text: `Files to update (${this.plans.length}):`,
			cls: 'setting-item-description',
		});

		const ul = previewEl.createEl('ul', { cls: 'kr-refactor-list' });
		for (const plan of this.plans) {
			const label = plan.isRoot ? ' (new root, parents cleared)' : '';
			const renameText =
				plan.oldPath === plan.newPath
					? `${plan.oldPath}${label}`
					: `${plan.oldPath} → ${plan.newPath}${label}`;
			ul.createEl('li', { text: renameText });
		}
	}

	private validate(candidate: string): string | null {
		if (!candidate) {
			return 'Please enter a new ID.';
		}
		if (candidate === this.oldId) {
			return 'New ID must be different from the current ID.';
		}

		const existingRoot = this.plugin.idEngine.getRootPath(candidate);
		if (existingRoot !== undefined && existingRoot !== this.file.getPath()) {
			return `ID "${candidate}" is already used by root file "${existingRoot}".`;
		}

		// Ensure no target rename path collides with an unrelated existing file
		const movingPaths = new Set(this.plans.map((p) => p.oldPath));
		const seenTargets = new Set<string>();
		for (const plan of this.plans) {
			if (seenTargets.has(plan.newPath)) {
				return `Two files would rename to the same path: "${plan.newPath}".`;
			}
			seenTargets.add(plan.newPath);

			if (plan.newPath !== plan.oldPath && !movingPaths.has(plan.newPath)) {
				if (this.app.vault.getAbstractFileByPath(plan.newPath) !== null) {
					return `Target path already exists: "${plan.newPath}".`;
				}
			}
		}

		return null;
	}

	private async confirmRefactor(errorEl: HTMLElement): Promise<void> {
		const candidate = this.newId.trim();
		this.plans = planIdRefactor(
			this.app,
			this.plugin.parser,
			this.file.getfileObj(),
			this.oldId,
			candidate,
			this.folder,
		);

		const validationError = this.validate(candidate);
		if (validationError) {
			this.errorMessage = validationError;
			errorEl.setText(validationError);
			return;
		}

		const result = await executeIdRefactor(
			this.plugin,
			this.plans,
			candidate,
			this.folder,
		);

		if (result.failedPaths.length > 0) {
			new Notice(
				`Refactored ${result.updatedCount} file(s), renamed ${result.renamedCount}, failed: ${result.failedPaths.length}. Check console.`,
				7000,
			);
		} else {
			new Notice(
				`Refactored ID "${this.oldId}" → "${candidate}" (${result.updatedCount} updated, ${result.renamedCount} renamed).`,
				6000,
			);
		}

		this.close();
	}

	private async revertId(): Promise<void> {
		await this.plugin.runWithRefactorGuard(async () => {
			await this.app.fileManager.processFrontMatter(
				this.file.getfileObj(),
				(fm: Record<string, unknown>) => {
					fm['id'] = this.oldId;
				},
			);
			await waitForFrontmatterId(this.app, this.file.getfileObj(), this.oldId);
		});
		new Notice(`Reverted ID back to "${this.oldId}".`);
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
		this.onFinish?.();
	}
}
