import { ItemView, WorkspaceLeaf, setIcon } from 'obsidian';
import type KnowledgeRevampPlugin from '../../main';
import type { IncompleteReason } from '../IncompleteEngine';

export const KR_SIDEBAR_VIEW_TYPE = 'kr-sidebar-view';

type SidebarTab = 'incomplete' | 'abstractions' | 'errors';

export class KRSidebarView extends ItemView {
	private readonly plugin: KnowledgeRevampPlugin;
	private activeTab: SidebarTab = 'incomplete';
	private expandedFiles: Set<string> = new Set();

	constructor(leaf: WorkspaceLeaf, plugin: KnowledgeRevampPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return KR_SIDEBAR_VIEW_TYPE;
	}

	getDisplayText(): string {
		return 'KR overview';
	}

	getIcon(): string {
		return 'layers';
	}

	async onOpen(): Promise<void> {
		this.render();
		await Promise.resolve();
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
		await Promise.resolve();
	}

	/** Re-renders the sidebar from current engine state. */
	render(): void {
		const container = this.contentEl;
		container.empty();
		container.addClass('kr-sidebar');

		// Header + Refresh button
		const header = container.createDiv({ cls: 'kr-sidebar-header' });
		header.createSpan({ text: 'KR overview', cls: 'kr-sidebar-title' });

		const refreshBtn = header.createEl('button', {
			cls: 'clickable-icon kr-sidebar-refresh',
			attr: { 'aria-label': 'Refresh KR overview' },
		});
		setIcon(refreshBtn, 'refresh-cw');
		refreshBtn.addEventListener('click', () => {
			void this.plugin.rebuildAllIndexes(true);
		});

		// Tabs with live counts
		const incompleteCount = this.plugin.incompleteEngine.getTotalIncompleteCount();
		const abstractionCount = this.plugin.abstractionEngine.getAbstractions().length;
		const errorCount = this.plugin.fileErrors.size;

		const tabs = container.createDiv({ cls: 'kr-sidebar-tabs' });
		this.createTabButton(tabs, 'incomplete', `Incomplete (${incompleteCount})`);
		this.createTabButton(tabs, 'abstractions', `Abstractions (${abstractionCount})`);
		this.createTabButton(tabs, 'errors', `Errors (${errorCount})`);

		// Body
		const body = container.createDiv({ cls: 'kr-sidebar-body' });
		if (this.activeTab === 'incomplete') {
			this.renderIncompleteTab(body);
		} else if (this.activeTab === 'abstractions') {
			this.renderAbstractionsTab(body);
		} else {
			this.renderErrorsTab(body);
		}
	}

	private createTabButton(parent: HTMLElement, tab: SidebarTab, label: string): void {
		const btn = parent.createEl('button', {
			text: label,
			cls: `kr-sidebar-tab${this.activeTab === tab ? ' is-active' : ''}`,
		});
		btn.addEventListener('click', () => {
			this.activeTab = tab;
			this.render();
		});
	}

	private renderIncompleteTab(body: HTMLElement): void {
		const entries = this.plugin.incompleteEngine.getIncompleteList();
		if (entries.length === 0) {
			body.createDiv({
				text: 'No incomplete guiding questions.',
				cls: 'kr-sidebar-empty',
			});
			return;
		}

		for (const entry of entries) {
			const card = body.createDiv({ cls: 'kr-sidebar-card' });
			const row = card.createDiv({ cls: 'kr-sidebar-card-header' });

			const isExpanded = this.expandedFiles.has(entry.filePath);
			const titleEl = row.createSpan({
				text: entry.filePath,
				cls: 'kr-sidebar-link',
			});
			titleEl.addEventListener('click', () => {
				if (this.expandedFiles.has(entry.filePath)) {
					this.expandedFiles.delete(entry.filePath);
				} else {
					this.expandedFiles.add(entry.filePath);
				}
				this.render();
			});

			row.createSpan({
				text: String(entry.count),
				cls: 'kr-sidebar-badge',
			});

			if (isExpanded) {
				const list = card.createDiv({ cls: 'kr-sidebar-list' });
				for (const item of entry.questions) {
					const qRow = list.createDiv({ cls: 'kr-sidebar-question-row' });
					const label = item.component
						? `[${item.component}] ${item.question}`
						: item.question;
					const qLink = qRow.createSpan({
						text: label,
						cls: 'kr-sidebar-question-link',
					});
					qLink.addEventListener('click', () => {
						const target = item.heading
							? `${entry.filePath}#${item.heading}`
							: entry.filePath;
						void this.app.workspace.openLinkText(target, '', false);
					});

					qRow.createSpan({
						text: formatReasonLabel(item.reason),
						cls: 'kr-sidebar-reason',
					});
				}
			}
		}
	}

	private renderAbstractionsTab(body: HTMLElement): void {
		const abstractions = this.plugin.abstractionEngine.getAbstractions();
		const dismissedCount = this.plugin.settings.dismissedAbstractions.length;

		if (abstractions.length === 0) {
			body.createDiv({
				text: 'No cross-rule abstraction matches yet.',
				cls: 'kr-sidebar-empty',
			});
		} else {
			for (const candidate of abstractions) {
				const card = body.createDiv({ cls: 'kr-sidebar-card' });
				const row = card.createDiv({ cls: 'kr-sidebar-card-header' });
				row.createSpan({ text: candidate.conceptAlias, cls: 'kr-sidebar-card-title' });

				const rightGroup = row.createDiv({ cls: 'kr-sidebar-btn-row' });
				rightGroup.createSpan({
					text: `${candidate.ruleIds.length} rules`,
					cls: 'kr-sidebar-badge',
				});

				const dismissBtn = rightGroup.createEl('button', {
					cls: 'clickable-icon',
					attr: { 'aria-label': 'Dismiss abstraction recommendation' },
				});
				setIcon(dismissBtn, 'x');
				dismissBtn.addEventListener('click', () => {
					void this.plugin.dismissAbstraction(candidate.normalizedAlias);
				});

				const list = card.createDiv({ cls: 'kr-sidebar-list' });
				for (const obj of candidate.objectives) {
					const item = list.createDiv({ cls: 'kr-sidebar-abstraction-item' });
					const link = item.createSpan({
						text: obj.objectivePath,
						cls: 'kr-sidebar-link',
					});
					link.addEventListener('click', () => {
						void this.app.workspace.openLinkText(obj.objectivePath, '', false);
					});
					item.createSpan({
						text: `Rule: ${obj.rulesId}`,
						cls: 'kr-sidebar-meta',
					});
				}
			}
		}

		if (dismissedCount > 0) {
			const footer = body.createDiv({ cls: 'kr-sidebar-empty' });
			const restoreBtn = footer.createEl('button', {
				text: `Restore ${dismissedCount} dismissed`,
			});
			restoreBtn.addEventListener('click', () => {
				void this.plugin.restoreDismissedAbstractions();
			});
		}
	}

	private renderErrorsTab(body: HTMLElement): void {
		if (this.plugin.fileErrors.size === 0) {
			body.createDiv({
				text: 'No metadata or ID errors.',
				cls: 'kr-sidebar-empty',
			});
			return;
		}

		for (const [path, err] of this.plugin.fileErrors.entries()) {
			const card = body.createDiv({ cls: 'kr-sidebar-card is-error' });
			const link = card.createDiv({ text: path, cls: 'kr-sidebar-link' });
			link.addEventListener('click', () => {
				void this.app.workspace.openLinkText(path, '', false);
			});
			const message = err instanceof Error ? err.message : String(err);
			card.createDiv({ text: message, cls: 'kr-sidebar-error-msg' });
		}
	}
}

function formatReasonLabel(reason: IncompleteReason): string {
	switch (reason) {
		case 'marked-incomplete':
			return 'Incomplete';
		case 'unanswered':
			return 'Unanswered';
		case 'missing-from-note':
			return 'Not appended';
	}
}
