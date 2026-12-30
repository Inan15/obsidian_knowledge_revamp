import { App, FuzzySuggestModal, TFile, WorkspaceLeaf } from 'obsidian';
import type KnowledgeRevampPlugin from '../../main';
import { K_File } from '../ObsidianFileHandler';
import { KR_FOLDERS, isInFolder } from '../constants';
import {
	buildChildAdjacencyMap,
	getAllowedDescendants,
	listFolderFiles,
	resolveLinkToTFile,
} from './treeHelpers';

interface GraphFilterState {
	showObjectives: boolean;
	showRules: boolean;
	showGuidingQuestions: boolean;
	focusRootPath: string | null;
	/** Remembers the user's original `showOrphans` setting so Reset restores it. */
	originalShowOrphans: boolean | null;
}

interface GraphDataEngineLike {
	getOptions?: () => { search?: string; showOrphans?: boolean; [key: string]: unknown };
	setOptions?: (options: Record<string, unknown>) => void;
	onOptionsChange?: () => void;
}

interface GraphViewLike {
	dataEngine?: GraphDataEngineLike;
}

const DEFAULT_FILTER: GraphFilterState = {
	showObjectives: true,
	showRules: true,
	showGuidingQuestions: true,
	focusRootPath: null,
	originalShowOrphans: null,
};

/** One filter state per Graph leaf, kept in memory for the session. */
const graphFilterByLeaf = new WeakMap<WorkspaceLeaf, GraphFilterState>();

function getFilterState(leaf: WorkspaceLeaf): GraphFilterState {
	let state = graphFilterByLeaf.get(leaf);
	if (!state) {
		state = { ...DEFAULT_FILTER };
		graphFilterByLeaf.set(leaf, state);
	}
	return state;
}

/** Fuzzy picker across all KR folders (Objectives, Rules, Guiding Questions) — searchable by ID or title. */
class AnyKRFileSuggestModal extends FuzzySuggestModal<TFile> {
	private readonly files: TFile[];
	private readonly onChoose: (file: TFile) => void;

	constructor(app: App, onChoose: (file: TFile) => void) {
		super(app);
		this.files = [
			...listFolderFiles(app, KR_FOLDERS.objective),
			...listFolderFiles(app, KR_FOLDERS.rules),
			...listFolderFiles(app, KR_FOLDERS.guidingQuestions),
		];
		this.onChoose = onChoose;
		this.setPlaceholder('Search root note by ID, title, or folder…');
	}

	getItems(): TFile[] {
		return this.files;
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	onChooseItem(file: TFile): void {
		this.onChoose(file);
	}
}

/** Collects a file plus its parent chain (for pulling in inherited Rules / Guiding Questions). */
function collectAncestors(
	app: App,
	plugin: KnowledgeRevampPlugin,
	startPaths: string[],
): Set<string> {
	const result = new Set<string>();
	const queue = [...startPaths];

	while (queue.length > 0) {
		const currentPath = queue.shift();
		if (!currentPath || result.has(currentPath)) {
			continue;
		}
		result.add(currentPath);

		const tfile = app.vault.getAbstractFileByPath(currentPath);
		if (!(tfile instanceof TFile)) {
			continue;
		}

		try {
			const md = plugin.parser.getRuleFileMetaData(new K_File(tfile));
			for (const parentRef of md?.parents ?? []) {
				const parentFile = resolveLinkToTFile(app, parentRef, currentPath);
				if (parentFile && !result.has(parentFile.path)) {
					queue.push(parentFile.path);
				}
			}
		} catch {
			continue;
		}
	}

	return result;
}

/** Computes the exact list of vault file paths that match the current graph filter state. */
function buildFocusedPaths(plugin: KnowledgeRevampPlugin, filter: GraphFilterState): string[] {
	const app = plugin.app;
	const focusPath = filter.focusRootPath;
	if (!focusPath) {
		return [];
	}

	const objectivePaths = new Set<string>();
	const rulePaths = new Set<string>();
	const gqPaths = new Set<string>();

	const objChildMap = buildChildAdjacencyMap(app, plugin.parser, KR_FOLDERS.objective);
	const ruleChildMap = buildChildAdjacencyMap(app, plugin.parser, KR_FOLDERS.rules);
	const gqChildMap = buildChildAdjacencyMap(app, plugin.parser, KR_FOLDERS.guidingQuestions);

	const addLinkedFromObjective = (objPath: string): void => {
		const tfile = app.vault.getAbstractFileByPath(objPath);
		if (!(tfile instanceof TFile)) {
			return;
		}

		try {
			const md = plugin.parser.getObjectiveFileMetaData(new K_File(tfile));
			if (!md) {
				return;
			}

			if (md.rulesId) {
				const ruleFile = resolveLinkToTFile(app, md.rulesId, objPath);
				if (ruleFile) {
					for (const ancestor of collectAncestors(app, plugin, [ruleFile.path])) {
						rulePaths.add(ancestor);
					}
				}
			}

			const gqStart: string[] = [];
			for (const ref of md.guidingQuestion ?? []) {
				const gqFile = resolveLinkToTFile(app, ref, objPath);
				if (gqFile) {
					gqStart.push(gqFile.path);
				}
			}
			if (gqStart.length > 0) {
				for (const ancestor of collectAncestors(app, plugin, gqStart)) {
					gqPaths.add(ancestor);
				}
			}
		} catch {
			// Skip malformed objectives gracefully
		}
	};

	if (isInFolder(focusPath, KR_FOLDERS.objective)) {
		for (const p of getAllowedDescendants([focusPath], objChildMap)) {
			objectivePaths.add(p);
			addLinkedFromObjective(p);
		}
	} else if (isInFolder(focusPath, KR_FOLDERS.rules)) {
		for (const p of getAllowedDescendants([focusPath], ruleChildMap)) {
			rulePaths.add(p);
		}

		for (const objFile of listFolderFiles(app, KR_FOLDERS.objective)) {
			try {
				const md = plugin.parser.getObjectiveFileMetaData(new K_File(objFile));
				if (!md?.rulesId) continue;
				const resolved = resolveLinkToTFile(app, md.rulesId, objFile.path);
				if (resolved && rulePaths.has(resolved.path)) {
					objectivePaths.add(objFile.path);
					addLinkedFromObjective(objFile.path);
				}
			} catch {
				continue;
			}
		}
	} else if (isInFolder(focusPath, KR_FOLDERS.guidingQuestions)) {
		for (const p of getAllowedDescendants([focusPath], gqChildMap)) {
			gqPaths.add(p);
		}

		for (const objFile of listFolderFiles(app, KR_FOLDERS.objective)) {
			try {
				const md = plugin.parser.getObjectiveFileMetaData(new K_File(objFile));
				const matches = (md?.guidingQuestion ?? []).some((ref) => {
					const resolved = resolveLinkToTFile(app, ref, objFile.path);
					return resolved !== null && gqPaths.has(resolved.path);
				});
				if (matches) {
					objectivePaths.add(objFile.path);
					addLinkedFromObjective(objFile.path);
				}
			} catch {
				continue;
			}
		}
	}

	const combined: string[] = [];
	if (filter.showObjectives) combined.push(...objectivePaths);
	if (filter.showRules) combined.push(...rulePaths);
	if (filter.showGuidingQuestions) combined.push(...gqPaths);
	return [...new Set(combined)];
}

/** Converts `GraphFilterState` into an Obsidian Graph View search query string. */
function buildGraphSearchQuery(plugin: KnowledgeRevampPlugin, filter: GraphFilterState): string {
	// Focus mode: restrict strictly to the chosen root's subtree (+ allowed linked layers)
	if (filter.focusRootPath) {
		const paths = buildFocusedPaths(plugin, filter);
		if (paths.length === 0) {
			return 'path:"__kr_none__"';
		}
		const terms = paths.map((p) => `path:"${p.replace(/"/g, '\\"')}"`);
		return terms.length === 1 ? (terms[0] ?? '') : `(${terms.join(' OR ')})`;
	}

	// Global folder filter mode
	const folderTerms: string[] = [];
	if (filter.showObjectives) folderTerms.push(`path:${KR_FOLDERS.objective}`);
	if (filter.showRules) folderTerms.push(`path:${KR_FOLDERS.rules}`);
	if (filter.showGuidingQuestions) folderTerms.push(`path:${KR_FOLDERS.guidingQuestions}`);

	if (folderTerms.length === 0) {
		return 'path:"__kr_none__"';
	}
	if (folderTerms.length === 3) {
		return '';
	}
	return folderTerms.length === 1
		? (folderTerms[0] ?? '')
		: `(${folderTerms.join(' OR ')})`;
}

/**
 * Applies the search query & orphan visibility directly to the live native Graph View.
 * Global Graph View ignores `setViewState({ state: { options: { search } } })`, so we drive
 * its live `Search files...` input and `dataEngine.setOptions(...)` directly.
 */
function applyGraphFilter(
	plugin: KnowledgeRevampPlugin,
	leaf: WorkspaceLeaf,
	filter: GraphFilterState,
): void {
	const query = buildGraphSearchQuery(plugin, filter);
	const isFiltered =
		!filter.showObjectives ||
		!filter.showRules ||
		!filter.showGuidingQuestions ||
		filter.focusRootPath !== null;

	const graphView = leaf.view as unknown as GraphViewLike;
	const dataEngine = graphView.dataEngine;

	// Save the user's original showOrphans setting before changing it for filtering
	if (isFiltered && filter.originalShowOrphans === null && dataEngine?.getOptions) {
		const opts = dataEngine.getOptions();
		filter.originalShowOrphans = Boolean(opts.showOrphans);
	}

	const desiredOrphans = isFiltered
		? true
		: (filter.originalShowOrphans ?? false);

	if (!isFiltered) {
		filter.originalShowOrphans = null;
	}

	// 1. Update Obsidian's native "Search files..." input so UI & engine stay in sync
	const searchInput = leaf.view.containerEl.querySelector<HTMLInputElement>(
		'.graph-controls input[type="search"], .graph-controls .search-input-container input, input[placeholder*="Search files"]',
	);
	if (searchInput) {
		searchInput.value = query;
		searchInput.dispatchEvent(new Event('input', { bubbles: true }));
		searchInput.dispatchEvent(new Event('change', { bubbles: true }));
	}

	// 2. Update the live graph dataEngine options directly (including showOrphans)
	if (dataEngine?.setOptions) {
		const currentOptions = dataEngine.getOptions ? dataEngine.getOptions() : {};
		dataEngine.setOptions({
			...currentOptions,
			search: query,
			showOrphans: desiredOrphans,
		});
		dataEngine.onOptionsChange?.();
	}

	// 3. Also sync the visual Orphans toggle switch inside the Graph controls panel
	syncOrphansToggle(leaf.view.containerEl, desiredOrphans, !dataEngine?.setOptions);
}

function syncOrphansToggle(
	containerEl: HTMLElement,
	desired: boolean,
	triggerClick: boolean,
): void {
	const settingItems = containerEl.querySelectorAll('.graph-controls .setting-item');
	settingItems.forEach((item) => {
		const nameEl = item.querySelector('.setting-item-name');
		if (nameEl?.textContent?.trim().toLowerCase() !== 'orphans') {
			return;
		}
		const toggleEl = item.querySelector<HTMLElement>('.checkbox-container');
		if (!toggleEl) {
			return;
		}
		const isEnabled = toggleEl.classList.contains('is-enabled');
		if (isEnabled !== desired) {
			if (triggerClick) {
				toggleEl.click();
			} else {
				toggleEl.classList.toggle('is-enabled', desired);
				const input = toggleEl.querySelector<HTMLInputElement>('input[type="checkbox"]');
				if (input) {
					input.checked = desired;
				}
			}
		}
	});
}

function renderToolbar(plugin: KnowledgeRevampPlugin, leaf: WorkspaceLeaf, toolbar: HTMLElement): void {
	toolbar.empty();
	const filter = getFilterState(leaf);

	const addChip = (
		label: string,
		active: boolean,
		onClick: () => void,
	): void => {
		const btn = toolbar.createEl('button', {
			text: label,
			cls: `kr-graph-chip${active ? ' is-active' : ''}`,
		});
		btn.addEventListener('click', (evt) => {
			evt.stopPropagation();
			onClick();
		});
	};

	addChip('Objectives', filter.showObjectives, () => {
		filter.showObjectives = !filter.showObjectives;
		renderToolbar(plugin, leaf, toolbar);
		applyGraphFilter(plugin, leaf, filter);
	});

	addChip('Rules', filter.showRules, () => {
		filter.showRules = !filter.showRules;
		renderToolbar(plugin, leaf, toolbar);
		applyGraphFilter(plugin, leaf, filter);
	});

	addChip('Guiding questions', filter.showGuidingQuestions, () => {
		filter.showGuidingQuestions = !filter.showGuidingQuestions;
		renderToolbar(plugin, leaf, toolbar);
		applyGraphFilter(plugin, leaf, filter);
	});

	const divider = toolbar.createSpan({ cls: 'kr-graph-divider' });
	divider.setText('|');

	if (filter.focusRootPath) {
		const shortName = filter.focusRootPath.split('/').pop()?.replace(/\.md$/i, '') ?? filter.focusRootPath;
		const clearBtn = toolbar.createEl('button', {
			text: `Root: ${shortName} ×`,
			cls: 'kr-graph-chip is-focus',
			attr: { 'aria-label': 'Clear root ancestry filter' },
		});
		clearBtn.addEventListener('click', (evt) => {
			evt.stopPropagation();
			filter.focusRootPath = null;
			renderToolbar(plugin, leaf, toolbar);
			applyGraphFilter(plugin, leaf, filter);
		});
	} else {
		const focusBtn = toolbar.createEl('button', {
			text: 'Focus root…',
			cls: 'kr-graph-chip',
		});
		focusBtn.addEventListener('click', (evt) => {
			evt.stopPropagation();
			new AnyKRFileSuggestModal(plugin.app, (selected) => {
				filter.focusRootPath = selected.path;
				renderToolbar(plugin, leaf, toolbar);
				applyGraphFilter(plugin, leaf, filter);
			}).open();
		});
	}

	const isDefault =
		filter.showObjectives &&
		filter.showRules &&
		filter.showGuidingQuestions &&
		filter.focusRootPath === null;

	if (!isDefault) {
		const resetBtn = toolbar.createEl('button', {
			text: 'Reset',
			cls: 'kr-graph-chip kr-graph-reset',
		});
		resetBtn.addEventListener('click', (evt) => {
			evt.stopPropagation();
			filter.showObjectives = true;
			filter.showRules = true;
			filter.showGuidingQuestions = true;
			filter.focusRootPath = null;
			renderToolbar(plugin, leaf, toolbar);
			applyGraphFilter(plugin, leaf, filter);
		});
	}
}

/** Attaches the compact KR filter toolbar to all open native Graph View leaves. */
export function attachGraphToolbars(plugin: KnowledgeRevampPlugin): void {
	const leaves = plugin.app.workspace.getLeavesOfType('graph');
	for (const leaf of leaves) {
		const viewContent = leaf.view.containerEl.querySelector('.view-content');
		if (!viewContent || viewContent.querySelector('.kr-graph-toolbar')) {
			continue;
		}

		const toolbar = viewContent.createDiv({ cls: 'kr-graph-toolbar' });
		renderToolbar(plugin, leaf, toolbar);
	}
}
