import { App, Modal, Notice, Setting } from 'obsidian';
import type KnowledgeRevampPlugin from '../../main';
import { K_File } from '../ObsidianFileHandler';
import { KR_FOLDERS } from '../constants';
import { listFolderFiles, resolveLinkToTFile, toWikiLink } from './treeHelpers';
import { KRFileSuggestModal } from './FileSuggestModal';

/**
 * Lets the user update an existing Objective's `rulesId` and `guidingQuestion` links later
 * (e.g. if a parent moved to a higher rule set).
 *
 * When guiding question sets are removed, runs a smart check:
 * - Empty, unanswered question blocks are deleted (after confirmation).
 * - Blocks with user notes or marked `[x] Answer` are preserved so no work is lost.
 */
export class ChangeObjectiveLinksModal extends Modal {
	private readonly plugin: KnowledgeRevampPlugin;
	private readonly objectiveFile: K_File;

	private allRulePaths: string[] = [];
	private selectedRulePath = '';

	private allGqPaths: string[] = [];
	private selectedGqPaths: Set<string> = new Set();

	private appendNewQuestions = true;
	private appendNewRules = true;

	constructor(app: App, plugin: KnowledgeRevampPlugin, objectiveFile: K_File) {
		super(app);
		this.plugin = plugin;
		this.objectiveFile = objectiveFile;

		this.allRulePaths = listFolderFiles(app, KR_FOLDERS.rules).map((f) => f.path);
		this.allGqPaths = listFolderFiles(app, KR_FOLDERS.guidingQuestions).map((f) => f.path);

		const md = plugin.parser.getObjectiveFileMetaData(objectiveFile);
		const filePath = objectiveFile.getPath();

		if (md?.rulesId) {
			const resolved = resolveLinkToTFile(app, md.rulesId, filePath);
			this.selectedRulePath = resolved?.path ?? this.allRulePaths[0] ?? '';
		} else {
			this.selectedRulePath = this.allRulePaths[0] ?? '';
		}

		for (const ref of md?.guidingQuestion ?? []) {
			const resolved = resolveLinkToTFile(app, ref, filePath);
			if (resolved) {
				this.selectedGqPaths.add(resolved.path);
			}
		}

		if (md) {
			this.appendNewQuestions = md.appendGuidingQuestions;
			this.appendNewRules = md.appendRuleChecklist;
		}
	}

	onOpen(): void {
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();

		this.setTitle('Change rule set and guiding questions');
		contentEl.createEl('p', {
			text: `Objective: ${this.objectiveFile.getPath()}`,
			cls: 'setting-item-description',
		});

		const ruleSetting = new Setting(contentEl)
			.setName('Rule set')
			.setDesc(
				this.allRulePaths.length === 0
					? `No rule files found in ${KR_FOLDERS.rules}/.`
					: this.selectedRulePath
						? `Selected: ${this.selectedRulePath}`
						: 'Choose a rule set.',
			);

		if (this.allRulePaths.length > 0) {
			ruleSetting.addButton((btn) =>
				btn.setButtonText('Choose…').onClick(() => {
					new KRFileSuggestModal(
						this.app,
						KR_FOLDERS.rules,
						'Search rule sets…',
						(selected) => {
							this.selectedRulePath = selected.getPath();
							this.render();
						},
					).open();
				}),
			);
		}

		const remainingGqPaths = this.allGqPaths.filter((p) => !this.selectedGqPaths.has(p));

		new Setting(contentEl)
			.setName('Guiding questions')
			.setDesc(
				this.allGqPaths.length === 0
					? `No guiding question files found in ${KR_FOLDERS.guidingQuestions}/.`
					: 'Search and add or remove guiding question sets.',
			)
			.addButton((btn) =>
				btn
					.setButtonText('Add…')
					.setDisabled(remainingGqPaths.length === 0)
					.onClick(() => {
						new KRFileSuggestModal(
							this.app,
							KR_FOLDERS.guidingQuestions,
							'Search guiding question sets…',
							(selected) => {
								this.selectedGqPaths.add(selected.getPath());
								this.render();
							},
							remainingGqPaths,
						).open();
					}),
			);

		for (const gqPath of this.selectedGqPaths) {
			new Setting(contentEl)
				.setName(gqPath)
				.addButton((btn) =>
					btn.setButtonText('Remove').onClick(() => {
						this.selectedGqPaths.delete(gqPath);
						this.render();
					}),
				);
		}

		new Setting(contentEl)
			.setName('Append newly added guiding questions')
			.addToggle((toggle) => {
				toggle.setValue(this.appendNewQuestions).onChange((v) => {
					this.appendNewQuestions = v;
				});
			});

		new Setting(contentEl)
			.setName('Append newly added rules')
			.addToggle((toggle) => {
				toggle.setValue(this.appendNewRules).onChange((v) => {
					this.appendNewRules = v;
				});
			});

		new Setting(contentEl).addButton((btn) =>
			btn
				.setButtonText('Review and apply')
				.setCta()
				.onClick(() => {
					void this.reviewChanges();
				}),
		);
	}

	private async reviewChanges(): Promise<void> {
		if (!this.selectedRulePath) {
			new Notice('Please select a rule set.');
			return;
		}

		const newRuleLink = toWikiLink(this.selectedRulePath);
		const newGqLinks = [...this.selectedGqPaths].map((p) => toWikiLink(p));
		const allowedQuestions = new Set(
			this.plugin.appendEngine.getAncestryQuestions(newGqLinks, this.objectiveFile.getPath()),
		);

		const preview = await this.plugin.appendEngine.pruneGuidingQuestions(
			this.objectiveFile,
			allowedQuestions,
			true,
		);

		if (
			preview.removedEmptyQuestions.length > 0 ||
			preview.keptAnnotatedQuestions.length > 0
		) {
			this.close();
			new ConfirmQuestionPruneModal(
				this.app,
				preview.removedEmptyQuestions,
				preview.keptAnnotatedQuestions,
				() => {
					void this.applyChanges(newRuleLink, newGqLinks, allowedQuestions);
				},
			).open();
			return;
		}

		await this.applyChanges(newRuleLink, newGqLinks, allowedQuestions);
		this.close();
	}

	private async applyChanges(
		newRuleLink: string,
		newGqLinks: string[],
		allowedQuestions: Set<string>,
	): Promise<void> {
		await this.app.fileManager.processFrontMatter(
			this.objectiveFile.getfileObj(),
			(fm: Record<string, unknown>) => {
				fm['rulesId'] = newRuleLink;
				fm['guidingQuestion'] = newGqLinks;
				fm['appendGuidingQuestions'] = this.appendNewQuestions;
				fm['appendRuleChecklist'] = this.appendNewRules;
			},
		);

		const pruned = await this.plugin.appendEngine.pruneGuidingQuestions(
			this.objectiveFile,
			allowedQuestions,
			false,
		);

		if (this.appendNewQuestions && newGqLinks.length > 0) {
			await this.plugin.appendEngine.appendGuidingQuestions(this.objectiveFile, newGqLinks);
		}

		if (this.appendNewRules) {
			await this.plugin.appendEngine.appendRuleCheckList(this.objectiveFile, newRuleLink);
		}

		new Notice(
			`Updated links. Removed ${pruned.removedEmptyQuestions.length} empty questions; kept ${pruned.keptAnnotatedQuestions.length} answered/annotated questions.`,
			6000,
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class ConfirmQuestionPruneModal extends Modal {
	private readonly removedEmpty: string[];
	private readonly keptAnnotated: string[];
	private readonly onConfirm: () => void;

	constructor(
		app: App,
		removedEmpty: string[],
		keptAnnotated: string[],
		onConfirm: () => void,
	) {
		super(app);
		this.removedEmpty = removedEmpty;
		this.keptAnnotated = keptAnnotated;
		this.onConfirm = onConfirm;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		this.setTitle('Confirm guiding question changes');

		contentEl.createEl('p', {
			text: 'Changing guiding question sets affects existing questions in this note. Answered or annotated questions will never be deleted.',
		});

		if (this.removedEmpty.length > 0) {
			contentEl.createEl('p', {
				text: `${this.removedEmpty.length} empty/unanswered question(s) will be deleted:`,
			});
			const ul = contentEl.createEl('ul');
			for (const q of this.removedEmpty) {
				ul.createEl('li', { text: q });
			}
		}

		if (this.keptAnnotated.length > 0) {
			contentEl.createEl('p', {
				text: `${this.keptAnnotated.length} answered or annotated question(s) will be kept:`,
			});
			const ul = contentEl.createEl('ul');
			for (const q of this.keptAnnotated) {
				ul.createEl('li', { text: q });
			}
		}

		new Setting(contentEl)
			.addButton((btn) =>
				btn.setButtonText('Cancel').onClick(() => {
					this.close();
				}),
			)
			.addButton((btn) =>
				btn
					.setButtonText('Apply changes')
					.setCta()
					.onClick(() => {
						this.onConfirm();
						this.close();
					}),
			);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
