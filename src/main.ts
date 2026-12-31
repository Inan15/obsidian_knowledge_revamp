import { Notice, Plugin, TAbstractFile, TFile, setIcon } from 'obsidian';
import { DEFAULT_SETTINGS, KnowledgeRevampSettings } from './settings';
import { MissingId } from './KRPlugin/Errors/MissingId';
import { MissingRuleId } from './KRPlugin/Errors/MissingRuleId';
import { MissingObjective } from './KRPlugin/Errors/MissingObjective';
import { IDCollisionError } from './KRPlugin/Errors/IDCollisionError';
import { ChangeID } from './KRPlugin/Errors/ChangeID';
import { RuleFileNotFoundError } from './KRPlugin/Errors/RuleFileNotFoundError';
import { K_File, K_ObsidianFileHandler } from './KRPlugin/ObsidianFileHandler';
import { MetaDataParser } from './KRPlugin/Parser';
import { IdEngine, IdIndexError } from './KRPlugin/IdEngine';
import { RuleIdEngine, RuleIndexError } from './KRPlugin/RuleIdEngine';
import { AbstractionEngine } from './KRPlugin/AbstractionEngine';
import { AppendEngine } from './KRPlugin/AppendEngine';
import { IncompleteEngine } from './KRPlugin/IncompleteEngine';
import {
	ID_ENGINE_FOLDERS,
	KR_FOLDERS,
	OBJECTIVE_FOLDERS,
	isInFolder,
} from './KRPlugin/constants';
import {
	CreateGuidingQuestionModal,
	CreateObjectiveModal,
	CreateRuleModal,
} from './KRPlugin/ui/CreateModals';
import { ChangeObjectiveLinksModal } from './KRPlugin/ui/ChangeLinksModal';
import { NewNoteChooserModal } from './KRPlugin/ui/NewNoteChooserModal';
import { KR_SIDEBAR_VIEW_TYPE, KRSidebarView } from './KRPlugin/ui/KRSidebarView';
import {
	createLivePreviewRadioExtension,
	registerGuidingQuestionRadios,
} from './KRPlugin/ui/radioHandler';
import { IdRefactorModal, KRFolderName } from './KRPlugin/ui/IdRefactorModal';
import { attachGraphToolbars } from './KRPlugin/ui/graphToolbar';

/**
 * The plugin's entry point. Obsidian creates one instance of this class
 * when the plugin is enabled and calls {@link KnowledgeRevampPlugin.onload}.
 */
export default class KnowledgeRevampPlugin extends Plugin {
	settings!: KnowledgeRevampSettings;
	parser!: MetaDataParser;
	ofh!: K_ObsidianFileHandler;
	idEngine!: IdEngine;
	ruleIdEngine!: RuleIdEngine;
	abstractionEngine!: AbstractionEngine;
	appendEngine!: AppendEngine;
	incompleteEngine!: IncompleteEngine;

	/** Latest per-file metadata/index errors (for the sidebar & diagnostics). */
	fileErrors: Map<string, unknown> = new Map();
	private skipStatusBarEl!: HTMLElement;
	private viewToggleStatusBarEl!: HTMLElement;
	private isRefactoringIds = false;
	private pendingChangeIdPaths: Set<string> = new Set();

	async onload() {
		await this.loadSettings();

		this.parser = new MetaDataParser(this.app);
		this.ofh = new K_ObsidianFileHandler(this.app);
		this.idEngine = new IdEngine(this.app, this.parser);
		this.ruleIdEngine = new RuleIdEngine(this.app, this.parser);
		this.abstractionEngine = new AbstractionEngine(this.app, this.parser, this.ruleIdEngine);
		this.abstractionEngine.setDismissedPairs(this.settings.dismissedAbstractions);
		this.appendEngine = new AppendEngine(this.app, this.parser);
		this.incompleteEngine = new IncompleteEngine(this.app, this.parser);

		this.registerView(
			KR_SIDEBAR_VIEW_TYPE,
			(leaf) => new KRSidebarView(leaf, this),
		);

		this.addRibbonIcon('layers', 'Open KR overview', () => {
			void this.activateSidebarView();
		});

		registerGuidingQuestionRadios(this);
		this.registerEditorExtension(createLivePreviewRadioExtension(this));

		this.viewToggleStatusBarEl = this.addStatusBarItem();
		this.viewToggleStatusBarEl.addClass('kr-status-bar-view-toggle');
		this.applySimplifiedViewClass();

		this.skipStatusBarEl = this.addStatusBarItem();
		this.skipStatusBarEl.addClass('kr-status-bar-skipped');

		// Wait until Obsidian finishes populating MetadataCache before scanning the vault
		this.app.workspace.onLayoutReady(() => {
			void this.rebuildAllIndexes();
			this.attachFileExplorerButton();
			this.attachNewTabButtons();
			attachGraphToolbars(this);
			void this.updateSkippedStatusBar();
		});

		this.registerEvent(
			this.app.workspace.on('layout-change', () => {
				this.attachFileExplorerButton();
				this.attachNewTabButtons();
				attachGraphToolbars(this);
			}),
		);

		this.registerEvent(
			this.app.workspace.on('active-leaf-change', () => {
				this.refreshSidebar();
				void this.updateSkippedStatusBar();
			}),
		);

		this.register(() => {
			document.querySelectorAll('.kr-new-note-btn').forEach((el) => el.remove());
			document.querySelectorAll('.kr-new-tab-btn').forEach((el) => el.remove());
			document.querySelectorAll('.kr-graph-toolbar').forEach((el) => el.remove());
			document.body.classList.remove('kr-simplified-view');
		});

		this.registerEvent(
			this.app.metadataCache.on('changed', (file) => {
				void this.handleFileChanged(file);
			}),
		);

		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				void this.handleFileRenamed(file, oldPath);
			}),
		);

		this.registerEvent(
			this.app.vault.on('delete', (file) => {
				this.handleFileDeleted(file);
			}),
		);

		this.addCommand({
			id: 'kr-toggle-simplified-view',
			name: 'Toggle simplified view',
			callback: () => {
				void this.toggleSimplifiedView();
			},
		});

		this.addCommand({
			id: 'kr-refactor-id',
			name: 'Refactor ID (make root)',
			checkCallback: (checking) => {
				const match = this.getActiveKRFile();
				if (!match) return false;
				let currentId: string | undefined;
				try {
					currentId = this.parser.getRuleFileMetaData(match.file)?.id;
				} catch {
					return false;
				}
				if (!currentId) return false;
				if (!checking) {
					new IdRefactorModal(this.app, this, {
						file: match.file,
						folder: match.folder,
						oldId: currentId,
					}).open();
				}
				return true;
			},
		});

		this.addCommand({
			id: 'kr-open-sidebar',
			name: 'Open KR sidebar',
			callback: () => {
				void this.activateSidebarView();
			},
		});

		this.addCommand({
			id: 'kr-rebuild-indexes',
			name: 'Rebuild KR indexes',
			callback: () => {
				void this.rebuildAllIndexes(true);
			},
		});

		this.addCommand({
			id: 'kr-create-rule',
			name: 'Create new rule',
			callback: () => {
				new CreateRuleModal(this.app, this, null).open();
			},
		});

		this.addCommand({
			id: 'kr-extend-rule',
			name: 'Extend current rule',
			checkCallback: (checking) => {
				const activeFile = this.getActiveFileInFolder(KR_FOLDERS.rules);
				if (!activeFile) return false;
				if (!checking) {
					new CreateRuleModal(this.app, this, activeFile).open();
				}
				return true;
			},
		});

		this.addCommand({
			id: 'kr-create-guiding-question',
			name: 'Create new guiding question set',
			callback: () => {
				new CreateGuidingQuestionModal(this.app, this, null).open();
			},
		});

		this.addCommand({
			id: 'kr-extend-guiding-question',
			name: 'Extend current guiding question set',
			checkCallback: (checking) => {
				const activeFile = this.getActiveFileInFolder(KR_FOLDERS.guidingQuestions);
				if (!activeFile) return false;
				if (!checking) {
					new CreateGuidingQuestionModal(this.app, this, activeFile).open();
				}
				return true;
			},
		});

		this.addCommand({
			id: 'kr-create-objective',
			name: 'Create new objective',
			callback: () => {
				new CreateObjectiveModal(this.app, this, null).open();
			},
		});

		this.addCommand({
			id: 'kr-extend-objective',
			name: 'Extend current objective',
			checkCallback: (checking) => {
				const activeFile = this.getActiveFileInFolder(KR_FOLDERS.objective);
				if (!activeFile) return false;
				if (!checking) {
					new CreateObjectiveModal(this.app, this, activeFile).open();
				}
				return true;
			},
		});

		this.addCommand({
			id: 'kr-change-objective-links',
			name: 'Change objective rule and guiding questions',
			checkCallback: (checking) => {
				const activeFile = this.getActiveFileInFolder(KR_FOLDERS.objective);
				if (!activeFile) return false;
				if (!checking) {
					new ChangeObjectiveLinksModal(this.app, this, activeFile).open();
				}
				return true;
			},
		});

		this.addCommand({
			id: 'kr-reload-objective-page',
			name: 'Reload current objective page',
			checkCallback: (checking) => {
				const activeFile = this.getActiveFileInFolder(KR_FOLDERS.objective);
				if (!activeFile) return false;
				if (!checking) {
					void this.reloadObjectivePageWithNotice(activeFile);
				}
				return true;
			},
		});

		this.addCommand({
			id: 'test-welcome-parser',
			name: 'Test: Parse welcome.test.md',
			callback: () => this.testWelcomeFile(),
		});
	}

	getActiveFileInFolder(folder: string): K_File | null {
		const active = this.app.workspace.getActiveFile();
		if (!active || active.extension !== 'md' || !isInFolder(active.path, folder)) {
			return null;
		}
		return new K_File(active);
	}

	private getActiveKRFile(): { file: K_File; folder: KRFolderName } | null {
		const folders: KRFolderName[] = [
			KR_FOLDERS.objective,
			KR_FOLDERS.rules,
			KR_FOLDERS.guidingQuestions,
		];
		for (const folder of folders) {
			const file = this.getActiveFileInFolder(folder);
			if (file) {
				return { file, folder };
			}
		}
		return null;
	}

	/** Runs an ID refactor or revert while suppressing intermediate change/rename prompts, then rebuilds indexes. */
	async runWithRefactorGuard(task: () => Promise<void>): Promise<void> {
		this.isRefactoringIds = true;
		try {
			await task();
		} finally {
			this.isRefactoringIds = false;
			await this.rebuildAllIndexes();
			await this.updateSkippedStatusBar();
		}
	}

	private promptForIdChange(file: K_File, folder: KRFolderName, err: ChangeID): void {
		const filePath = file.getPath();
		if (this.pendingChangeIdPaths.has(filePath)) {
			return;
		}
		this.pendingChangeIdPaths.add(filePath);

		new IdRefactorModal(this.app, this, {
			file,
			folder,
			oldId: err.oldId,
			detectedNewId: err.newId,
			onFinish: () => {
				this.pendingChangeIdPaths.delete(filePath);
			},
		}).open();
	}

	async toggleSimplifiedView(): Promise<void> {
		this.settings.simplifiedView = !this.settings.simplifiedView;
		this.applySimplifiedViewClass();
		await this.saveSettings();
		new Notice(
			this.settings.simplifiedView
				? 'Simplified view enabled.'
				: 'Full properties view enabled.',
		);
	}

	private applySimplifiedViewClass(): void {
		document.body.classList.toggle('kr-simplified-view', this.settings.simplifiedView);
		this.updateViewToggleStatusBar();
	}

	private updateViewToggleStatusBar(): void {
		if (!this.viewToggleStatusBarEl) {
			return;
		}
		this.viewToggleStatusBarEl.empty();
		const btn = this.viewToggleStatusBarEl.createSpan({
			text: this.settings.simplifiedView ? 'Simple view' : 'Full view',
			cls: 'kr-status-bar-action',
			attr: {
				'aria-label': 'Toggle simplified Objective properties view',
			},
		});
		btn.addEventListener('click', () => {
			void this.toggleSimplifiedView();
		});
	}

	/** Places a "Create or extend note" button in the File Explorer header toolbar. */
	private attachFileExplorerButton(): void {
		const leaves = this.app.workspace.getLeavesOfType('file-explorer');
		for (const leaf of leaves) {
			const container = leaf.view.containerEl.querySelector('.nav-buttons-container');
			if (!container || container.querySelector('.kr-new-note-btn')) {
				continue;
			}

			const btn = container.createDiv({
				cls: 'clickable-icon nav-action-button kr-new-note-btn',
				attr: { 'aria-label': 'Create or extend note' },
			});
			setIcon(btn, 'file-plus');
			const newNoteBtn = container.querySelector(
				'.nav-action-button[aria-label="New note"]',
			);
			if (newNoteBtn) {
				newNoteBtn.after(btn);
			} else {
				container.prepend(btn);
			}

			this.registerDomEvent(btn, 'click', () => {
				new NewNoteChooserModal(this.app, this).open();
			});
		}
	}

	/** Places a "Create KR file" button inside Obsidian's New tab empty-state action list. */
	private attachNewTabButtons(): void {
		const emptyLeaves = this.app.workspace.getLeavesOfType('empty');
		for (const leaf of emptyLeaves) {
			const actionList = leaf.view.containerEl.querySelector('.empty-state-action-list');
			if (!actionList || actionList.querySelector('.kr-new-tab-btn')) {
				continue;
			}

			const action = actionList.createDiv({
				cls: 'empty-state-action kr-new-tab-btn',
			});
			const iconEl = action.createSpan({ cls: 'kr-new-tab-btn-icon' });
			setIcon(iconEl, 'file-plus');
			action.createSpan({ text: 'Create KR file' });

			this.registerDomEvent(action, 'click', () => {
				new NewNoteChooserModal(this.app, this).open();
			});
		}
	}

	/** Opens or reveals the KR sidebar in the right workspace dock. */
	async activateSidebarView(): Promise<void> {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(KR_SIDEBAR_VIEW_TYPE)[0];
		if (!leaf) {
			const rightLeaf = workspace.getRightLeaf(false);
			if (rightLeaf) {
				await rightLeaf.setViewState({
					type: KR_SIDEBAR_VIEW_TYPE,
					active: true,
				});
				leaf = rightLeaf;
			}
		}

		if (leaf) {
			await workspace.revealLeaf(leaf);
			this.refreshSidebar();
		}
	}

	/** Triggers a re-render on any open KR sidebar view. */
	refreshSidebar(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(KR_SIDEBAR_VIEW_TYPE)) {
			if (leaf.view instanceof KRSidebarView) {
				leaf.view.render();
			}
		}
	}

	/** Dismisses an abstraction recommendation and persists the choice in `data.json`. */
	async dismissAbstraction(normalizedAlias: string): Promise<void> {
		this.settings.dismissedAbstractions =
			this.abstractionEngine.dismissCandidate(normalizedAlias);
		await this.saveSettings();
		this.refreshSidebar();
		new Notice(`Dismissed abstraction "${normalizedAlias}".`);
	}

	/** Restores all previously dismissed abstraction recommendations. */
	async restoreDismissedAbstractions(): Promise<void> {
		this.settings.dismissedAbstractions = [];
		this.abstractionEngine.clearDismissed();
		await this.saveSettings();
		this.refreshSidebar();
		new Notice('Restored dismissed abstractions.');
	}

	/** Updates the bottom status bar with Hide / Restore skipped controls for the active Objective. */
	async updateSkippedStatusBar(): Promise<void> {
		if (!this.skipStatusBarEl) {
			return;
		}
		this.skipStatusBarEl.empty();

		const activeObjective = this.getActiveFileInFolder(KR_FOLDERS.objective);
		if (!activeObjective) {
			this.skipStatusBarEl.addClass('is-hidden');
			return;
		}

		const { visibleSkipped, hiddenSkipped } =
			await this.appendEngine.getSkippedCounts(activeObjective);

		this.skipStatusBarEl.removeClass('is-hidden');

		const reloadEl = this.skipStatusBarEl.createSpan({
			text: 'Reload page',
			cls: 'kr-status-bar-action',
			attr: {
				'aria-label': 'Reload guiding questions, components, and rule checklist for this note',
			},
		});
		reloadEl.addEventListener('click', () => {
			void this.reloadObjectivePageWithNotice(activeObjective);
		});

		if (visibleSkipped > 0) {
			const hideEl = this.skipStatusBarEl.createSpan({
				text: `Hide skipped (${visibleSkipped})`,
				cls: 'kr-status-bar-action',
			});
			hideEl.addEventListener('click', () => {
				void (async () => {
					const count = await this.appendEngine.archiveSkippedQuestions(
						activeObjective,
					);
					new Notice(`Hidden ${count} skipped question(s).`);
					await this.incompleteEngine.mapObjectiveByFile(activeObjective);
					this.refreshSidebar();
					await this.updateSkippedStatusBar();
				})();
			});
		}

		if (hiddenSkipped > 0) {
			const restoreEl = this.skipStatusBarEl.createSpan({
				text: `Restore skipped (${hiddenSkipped})`,
				cls: 'kr-status-bar-action',
			});
			restoreEl.addEventListener('click', () => {
				void (async () => {
					const count = await this.appendEngine.restoreSkippedQuestions(
						activeObjective,
					);
					new Notice(`Restored ${count} skipped question(s).`);
					await this.incompleteEngine.mapObjectiveByFile(activeObjective);
					this.refreshSidebar();
					await this.updateSkippedStatusBar();
				})();
			});
		}
	}

	/** Rebuilds all backend indexes cleanly from the vault. */
	async rebuildAllIndexes(showNotice = false): Promise<void> {
		this.fileErrors.clear();

		const idResult = this.idEngine.mapIdAllFiles(ID_ENGINE_FOLDERS);
		const ruleResult = this.ruleIdEngine.mapAllObjectives(OBJECTIVE_FOLDERS);
		const abstractionResult = this.abstractionEngine.mapAllObjectives(OBJECTIVE_FOLDERS);
		const incompleteResult = await this.incompleteEngine.mapAllObjectives(OBJECTIVE_FOLDERS);

		this.recordErrors(idResult.errors);
		this.recordErrors(ruleResult.errors);
		this.recordErrors(abstractionResult.errors);
		this.recordErrors(incompleteResult.errors);

		if (showNotice) {
			new Notice(
				`KR indexed: ${idResult.indexedCount} IDs, ${abstractionResult.abstractions.length} abstractions, ${incompleteResult.totalCount} incomplete questions, ${this.fileErrors.size} errors.`,
			);
		}

		this.refreshSidebar();
	}

	private async handleFileChanged(file: TFile): Promise<void> {
		if (this.isRefactoringIds || file.extension !== 'md') {
			return;
		}

		const isRule = isInFolder(file.path, KR_FOLDERS.rules);
		const isObjective = isInFolder(file.path, KR_FOLDERS.objective);
		if (!isRule && !isObjective) {
			return;
		}

		const kFile = new K_File(file);
		this.fileErrors.delete(file.path);

		try {
			this.idEngine.mapIdByFile(kFile);
		} catch (err) {
			this.fileErrors.set(file.path, err);
			if (err instanceof ChangeID) {
				this.promptForIdChange(kFile, isRule ? KR_FOLDERS.rules : KR_FOLDERS.objective, err);
			} else {
				this.notifyIndexError(err);
			}
		}

		if (isRule) {
			// Connecting/disconnecting rules can fulfill or unfulfill abstractions across Objectives
			this.abstractionEngine.mapAllObjectives(OBJECTIVE_FOLDERS);
		}

		if (isObjective) {
			try {
				this.ruleIdEngine.mapObjectiveByFile(kFile);
			} catch (err) {
				this.fileErrors.set(file.path, err);
			}

			try {
				this.abstractionEngine.mapObjectiveByFile(kFile);
			} catch (err) {
				this.fileErrors.set(file.path, err);
			}

			try {
				await this.incompleteEngine.mapObjectiveByFile(kFile);
			} catch (err) {
				this.fileErrors.set(file.path, err);
			}
		}

		this.refreshSidebar();
		void this.updateSkippedStatusBar();
	}

	/** Reloads a single Objective's guiding questions, components, and rule checklist. */
	async reloadObjectivePageWithNotice(objectiveFile: K_File): Promise<void> {
		try {
			const res = await this.appendEngine.reloadObjectivePage(objectiveFile);
			await this.incompleteEngine.mapObjectiveByFile(objectiveFile);
			this.refreshSidebar();
			await this.updateSkippedStatusBar();

			const parts: string[] = [];
			if (res.addedQuestions.length > 0) parts.push(`+${res.addedQuestions.length} question(s)`);
			if (res.removedQuestions.length > 0) parts.push(`-${res.removedQuestions.length} removed`);
			if (res.addedRules.length > 0) parts.push(`+${res.addedRules.length} rule(s)`);
			if (res.keptAnnotatedQuestions.length > 0) {
				parts.push(`${res.keptAnnotatedQuestions.length} answered kept`);
			}
			if (res.unresolvedPaths.length > 0) {
				parts.push(`${res.unresolvedPaths.length} missing link(s)`);
			}
			if (res.skippedSections.includes('guidingQuestions')) {
				parts.push('guiding questions off');
			}
			if (res.skippedSections.includes('ruleChecklist')) {
				parts.push('rule checklist off');
			}

			new Notice(
				parts.length > 0
					? `Reloaded page: ${parts.join(', ')}.`
					: 'Reloaded page: already up to date.',
				5000,
			);
		} catch (err) {
			console.error('Failed to reload objective page:', err);
			new Notice(
				err instanceof Error ? err.message : 'Failed to reload objective page.',
				6000,
			);
		}
	}

	private async handleFileRenamed(file: TAbstractFile, oldPath: string): Promise<void> {
		if (this.isRefactoringIds || !(file instanceof TFile) || file.extension !== 'md') {
			return;
		}

		this.fileErrors.delete(oldPath);
		this.idEngine.removeFile(oldPath);
		this.ruleIdEngine.removeObjective(oldPath);
		this.abstractionEngine.removeObjective(oldPath);
		this.incompleteEngine.removeFile(oldPath);

		// Keep dismissed abstraction keys synced with the moved/renamed file path
		const migrated = this.abstractionEngine.renameObjectiveInDismissed(oldPath, file.path);
		if (migrated.changed) {
			this.settings.dismissedAbstractions = migrated.keys;
			await this.saveSettings();
		}

		// Keep the YAML `path` property synced when moving/renaming KR notes
		const isKRNote =
			isInFolder(file.path, KR_FOLDERS.objective) ||
			isInFolder(file.path, KR_FOLDERS.rules) ||
			isInFolder(file.path, KR_FOLDERS.guidingQuestions);
		if (isKRNote) {
			const cachedPath: unknown =
				this.app.metadataCache.getFileCache(file)?.frontmatter?.['path'];
			if (cachedPath !== file.path) {
				await this.app.fileManager.processFrontMatter(
					file,
					(fm: Record<string, unknown>) => {
						fm['path'] = file.path;
					},
				);
			}
		}

		// Propagate rule file rename to every Objective referencing `oldPath`
		const renameResult = await this.ruleIdEngine.handleRuleRenamed(oldPath, new K_File(file));
		this.recordErrors(renameResult.failedUpdates);

		await this.handleFileChanged(file);
	}

	private handleFileDeleted(file: TAbstractFile): void {
		if (!(file instanceof TFile) || file.extension !== 'md') {
			return;
		}

		this.fileErrors.delete(file.path);
		this.idEngine.removeFile(file.path);
		this.ruleIdEngine.removeObjective(file.path);
		this.abstractionEngine.removeObjective(file.path);
		this.incompleteEngine.removeFile(file.path);
		this.refreshSidebar();
	}

	private recordErrors(errors: (IdIndexError | RuleIndexError)[]): void {
		for (const item of errors) {
			this.fileErrors.set(item.path, item.error);
		}
	}

	private notifyIndexError(err: unknown): void {
		if (err instanceof IDCollisionError) {
			new Notice(err.message, 6000);
		} else if (err instanceof ChangeID) {
			new Notice(err.message, 6000);
		} else if (err instanceof RuleFileNotFoundError) {
			new Notice(err.message, 6000);
		}
	}

	private testWelcomeFile(): void {
		const rawFile = this.app.vault.getAbstractFileByPath('welcome.test.md');
		if (!(rawFile instanceof TFile)) {
			new Notice('Could not find welcome.test.md at vault root.');
			return;
		}

		const kFile = new K_File(rawFile);

		try {
			const result = this.parser.getObjectiveFileMetaData(kFile);
			if (result === null) {
				new Notice('Welcome test note has no frontmatter metadata.');
				return;
			}

			new Notice(`Success! Parsed objective: ${result.objective}`);
		} catch (err) {
			if (err instanceof MissingId) {
				new Notice(`Error: Missing "id" in ${rawFile.path}`, 6000);
			} else if (err instanceof MissingRuleId) {
				new Notice(`Error: Missing "rulesId" in ${rawFile.path}`, 6000);
			} else if (err instanceof MissingObjective) {
				new Notice(`Error: Missing "objective" in ${rawFile.path}`, 6000);
			} else {
				console.error('Unexpected parser error:', err);
				new Notice('Unexpected error — check DevTools console (Ctrl+Shift+I).', 6000);
			}
		}
	}

	onunload() {}

	async loadSettings() {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			(await this.loadData()) as Partial<KnowledgeRevampSettings>,
		);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}
