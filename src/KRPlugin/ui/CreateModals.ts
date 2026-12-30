import { App, Modal, Notice, Setting } from 'obsidian';
import type KnowledgeRevampPlugin from '../../main';
import { K_File } from '../ObsidianFileHandler';
import { KR_FOLDERS } from '../constants';
import {
	buildChildAdjacencyMap,
	formatIdTitleFilename,
	getAllowedDescendants,
	getRelativeSubfolder,
	listFolderFiles,
	parseCsvList,
	resolveLinkToTFile,
	targetPathExists,
	toWikiLink,
} from './treeHelpers';
import { KRFileSuggestModal } from './FileSuggestModal';

function parseLines(raw: string): string[] {
	return raw
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

export class CreateRuleModal extends Modal {
	private readonly plugin: KnowledgeRevampPlugin;
	private readonly parentFile: K_File | null;

	private id = '';
	private title = '';
	private subfolder = '';
	private rulesText = '';

	constructor(app: App, plugin: KnowledgeRevampPlugin, parentFile: K_File | null = null) {
		super(app);
		this.plugin = plugin;
		this.parentFile = parentFile;

		if (parentFile) {
			const md = plugin.parser.getRuleFileMetaData(parentFile);
			this.id = md?.id ?? '';
			this.subfolder = getRelativeSubfolder(parentFile.getPath(), KR_FOLDERS.rules) ?? '';
		}
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		const isExtend = this.parentFile !== null;
		this.setTitle(isExtend ? 'Extend rule' : 'Create new rule');

		if (this.parentFile) {
			contentEl.createEl('p', {
				text: `Parent: ${toWikiLink(this.parentFile.getPath())}`,
				cls: 'setting-item-description',
			});
		}

		new Setting(contentEl)
			.setName('Rule ID')
			.setDesc(isExtend ? 'Inherited from parent lineage.' : 'Unique human-readable ID.')
			.addText((text) => {
				text
					.setPlaceholder('e.g. physics.core')
					.setValue(this.id)
					.setDisabled(isExtend)
					.onChange((v) => {
						this.id = v.trim();
					});
			});

		new Setting(contentEl)
			.setName('Title')
			.setDesc('File will be saved as id.title.md.')
			.addText((text) => {
				text.setPlaceholder('e.g. Thermodynamics').onChange((v) => {
					this.title = v.trim();
				});
			});

		new Setting(contentEl)
			.setName('Subfolder (optional)')
			.setDesc(`Inside ${KR_FOLDERS.rules}/`)
			.addText((text) => {
				text
					.setPlaceholder('e.g. science')
					.setValue(this.subfolder)
					.onChange((v) => {
						this.subfolder = v.trim();
					});
			});

		new Setting(contentEl)
			.setName('Rules (one per line)')
			.setDesc('Pass/fail invariants for this rule set.')
			.addTextArea((area) => {
				area.inputEl.rows = 5;
				area.setPlaceholder('Energy must be conserved\nUnits must balance').onChange((v) => {
					this.rulesText = v;
				});
			});

		new Setting(contentEl).addButton((btn) =>
			btn
				.setButtonText(isExtend ? 'Create child rule' : 'Create rule')
				.setCta()
				.onClick(() => {
					void this.submit();
				}),
		);
	}

	private async submit(): Promise<void> {
		if (!this.id) {
			new Notice('Please enter a rule ID.');
			return;
		}
		if (!this.title) {
			new Notice('Please enter a title.');
			return;
		}

		const isExtend = this.parentFile !== null;
		if (!isExtend && this.plugin.idEngine.getRootPath(this.id) !== undefined) {
			new Notice(`A root file with ID "${this.id}" already exists.`);
			return;
		}

		const filename = formatIdTitleFilename(this.id, this.title);
		const sub = this.subfolder.length > 0 ? this.subfolder : null;
		if (targetPathExists(this.app, KR_FOLDERS.rules, sub, filename)) {
			new Notice(`File "${filename}.md" already exists in that folder.`);
			return;
		}

		const parents = this.parentFile ? [toWikiLink(this.parentFile.getPath())] : [];
		const ruleList = parseLines(this.rulesText);

		const created = await this.plugin.ofh.createRuleFile(filename, this.id, sub, parents, ruleList);
		await this.app.workspace.getLeaf(false).openFile(created.getfileObj());
		new Notice(`Created ${created.getPath()}`);
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class CreateGuidingQuestionModal extends Modal {
	private readonly plugin: KnowledgeRevampPlugin;
	private readonly parentFile: K_File | null;

	private id = '';
	private title = '';
	private subfolder = '';
	private questionsText = '';

	constructor(app: App, plugin: KnowledgeRevampPlugin, parentFile: K_File | null = null) {
		super(app);
		this.plugin = plugin;
		this.parentFile = parentFile;

		if (parentFile) {
			const md = plugin.parser.getGuidingQuestionFileMetaData(parentFile);
			this.id = md?.id ?? '';
			this.subfolder =
				getRelativeSubfolder(parentFile.getPath(), KR_FOLDERS.guidingQuestions) ?? '';
		}
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		const isExtend = this.parentFile !== null;
		this.setTitle(isExtend ? 'Extend guiding question set' : 'Create new guiding question set');

		if (this.parentFile) {
			contentEl.createEl('p', {
				text: `Parent: ${toWikiLink(this.parentFile.getPath())}`,
				cls: 'setting-item-description',
			});
		}

		new Setting(contentEl)
			.setName('ID')
			.setDesc(isExtend ? 'Inherited from parent lineage.' : 'Unique human-readable ID.')
			.addText((text) => {
				text
					.setPlaceholder('e.g. design.review')
					.setValue(this.id)
					.setDisabled(isExtend)
					.onChange((v) => {
						this.id = v.trim();
					});
			});

		new Setting(contentEl)
			.setName('Title')
			.setDesc('File will be saved as id.title.md.')
			.addText((text) => {
				text.setPlaceholder('e.g. Tradeoffs').onChange((v) => {
					this.title = v.trim();
				});
			});

		new Setting(contentEl)
			.setName('Subfolder (optional)')
			.setDesc(`Inside ${KR_FOLDERS.guidingQuestions}/`)
			.addText((text) => {
				text
					.setPlaceholder('e.g. engineering')
					.setValue(this.subfolder)
					.onChange((v) => {
						this.subfolder = v.trim();
					});
			});

		new Setting(contentEl)
			.setName('Questions (one per line)')
			.setDesc('Each question becomes a heading when appended to an objective.')
			.addTextArea((area) => {
				area.inputEl.rows = 5;
				area
					.setPlaceholder('What assumptions are we making?\nWhat breaks first under load?')
					.onChange((v) => {
						this.questionsText = v;
					});
			});

		new Setting(contentEl).addButton((btn) =>
			btn
				.setButtonText(isExtend ? 'Create child set' : 'Create set')
				.setCta()
				.onClick(() => {
					void this.submit();
				}),
		);
	}

	private async submit(): Promise<void> {
		if (!this.id) {
			new Notice('Please enter an ID.');
			return;
		}
		if (!this.title) {
			new Notice('Please enter a title.');
			return;
		}

		const filename = formatIdTitleFilename(this.id, this.title);
		const sub = this.subfolder.length > 0 ? this.subfolder : null;
		if (targetPathExists(this.app, KR_FOLDERS.guidingQuestions, sub, filename)) {
			new Notice(`File "${filename}.md" already exists in that folder.`);
			return;
		}

		const parents = this.parentFile ? [toWikiLink(this.parentFile.getPath())] : [];
		const questions = parseLines(this.questionsText);

		const created = await this.plugin.ofh.createGuidingQuestionFile(
			filename,
			this.id,
			questions,
			sub,
			parents,
		);
		await this.app.workspace.getLeaf(false).openFile(created.getfileObj());
		new Notice(`Created ${created.getPath()}`);
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class CreateObjectiveModal extends Modal {
	private readonly plugin: KnowledgeRevampPlugin;
	private readonly parentFile: K_File | null;

	private id = '';
	private title = '';
	private subfolder = '';
	private objectiveText = '';
	private systemDecompositionCsv = '';
	private conceptAliasCsv = '';
	private parametersCsv = '';

	private allowedRulePaths: string[] = [];
	private selectedRulePath = '';

	private allowedGqPaths: string[] = [];
	private selectedGqPaths: Set<string> = new Set();

	private shouldAppendGuidingQuestions = true;
	private shouldAppendRules = true;

	constructor(app: App, plugin: KnowledgeRevampPlugin, parentFile: K_File | null = null) {
		super(app);
		this.plugin = plugin;
		this.parentFile = parentFile;

		this.initHierarchyChoices();
	}

	private initHierarchyChoices(): void {
		const allRuleFiles = listFolderFiles(this.app, KR_FOLDERS.rules).map((f) => f.path);
		const allGqFiles = listFolderFiles(this.app, KR_FOLDERS.guidingQuestions).map((f) => f.path);

		if (!this.parentFile) {
			this.allowedRulePaths = allRuleFiles;
			this.selectedRulePath = allRuleFiles[0] ?? '';
			this.allowedGqPaths = allGqFiles;
			return;
		}

		const parentMd = this.plugin.parser.getObjectiveFileMetaData(this.parentFile);
		const parentPath = this.parentFile.getPath();

		this.id = parentMd?.id ?? '';
		this.subfolder = getRelativeSubfolder(parentPath, KR_FOLDERS.objective) ?? '';

		// Restrict rule choices to parent's rule + its descendants
		if (parentMd?.rulesId) {
			const parentRuleFile = resolveLinkToTFile(this.app, parentMd.rulesId, parentPath);
			if (parentRuleFile) {
				const ruleChildMap = buildChildAdjacencyMap(
					this.app,
					this.plugin.parser,
					KR_FOLDERS.rules,
				);
				this.allowedRulePaths = getAllowedDescendants([parentRuleFile.path], ruleChildMap);
				this.selectedRulePath = parentRuleFile.path;
			} else {
				this.allowedRulePaths = allRuleFiles;
				this.selectedRulePath = allRuleFiles[0] ?? '';
			}
		} else {
			this.allowedRulePaths = allRuleFiles;
			this.selectedRulePath = allRuleFiles[0] ?? '';
		}

		// Restrict guiding question choices to parent's GQ sets + descendants (or all if parent has none)
		const parentGqRefs = parentMd?.guidingQuestion ?? [];
		const resolvedParentGqPaths: string[] = [];
		for (const ref of parentGqRefs) {
			const gqFile = resolveLinkToTFile(this.app, ref, parentPath);
			if (gqFile && !resolvedParentGqPaths.includes(gqFile.path)) {
				resolvedParentGqPaths.push(gqFile.path);
			}
		}

		if (resolvedParentGqPaths.length > 0) {
			const gqChildMap = buildChildAdjacencyMap(
				this.app,
				this.plugin.parser,
				KR_FOLDERS.guidingQuestions,
			);
			this.allowedGqPaths = getAllowedDescendants(resolvedParentGqPaths, gqChildMap);
			for (const p of resolvedParentGqPaths) {
				this.selectedGqPaths.add(p);
			}
		} else {
			this.allowedGqPaths = allGqFiles;
		}
	}

	onOpen(): void {
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();

		const isExtend = this.parentFile !== null;
		this.setTitle(isExtend ? 'Extend objective' : 'Create new objective');

		if (this.parentFile) {
			contentEl.createEl('p', {
				text: `Primary parent (parents[0]): ${toWikiLink(this.parentFile.getPath())}`,
				cls: 'setting-item-description',
			});
		}

		new Setting(contentEl)
			.setName('ID')
			.setDesc(
				isExtend
					? 'Inherited from primary parent lineage (parents[0]).'
					: 'Unique root ID for this objective tree.',
			)
			.addText((text) => {
				text
					.setPlaceholder('e.g. chess.opening')
					.setValue(this.id)
					.setDisabled(isExtend)
					.onChange((v) => {
						this.id = v.trim();
					});
			});

		new Setting(contentEl)
			.setName('Title')
			.setDesc('File will be saved as id.title.md.')
			.addText((text) => {
				text
					.setPlaceholder('e.g. Sicilian defense')
					.setValue(this.title)
					.onChange((v) => {
						this.title = v.trim();
					});
			});

		new Setting(contentEl)
			.setName('Subfolder (optional)')
			.setDesc(`Inside ${KR_FOLDERS.objective}/`)
			.addText((text) => {
				text
					.setPlaceholder('e.g. games')
					.setValue(this.subfolder)
					.onChange((v) => {
						this.subfolder = v.trim();
					});
			});

		new Setting(contentEl)
			.setName('Objective')
			.addTextArea((area) => {
				area.inputEl.rows = 3;
				area
					.setPlaceholder('What question or goal does this note solve?')
					.setValue(this.objectiveText)
					.onChange((v) => {
						this.objectiveText = v.trim();
					});
			});

		// Searchable Rule selector (filtered to parent rule + descendants when extending)
		const ruleSetting = new Setting(contentEl)
			.setName('Rule set')
			.setDesc(
				this.allowedRulePaths.length === 0
					? `No rule files found in ${KR_FOLDERS.rules}/. Create a rule first.`
					: this.selectedRulePath
						? `Selected: ${this.selectedRulePath}`
						: isExtend
							? 'Search parent rule set or its descendants.'
							: `Search rule files in ${KR_FOLDERS.rules}/.`,
			);

		if (this.allowedRulePaths.length > 0) {
			ruleSetting.addButton((btn) =>
				btn.setButtonText('Choose…').onClick(() => {
					new KRFileSuggestModal(
						this.app,
						KR_FOLDERS.rules,
						isExtend
							? 'Search allowed rule sets…'
							: 'Search rule sets…',
						(selected) => {
							this.selectedRulePath = selected.getPath();
							this.render();
						},
						this.allowedRulePaths,
					).open();
				}),
			);
		}

		// Searchable Guiding Question multi-selector
		const remainingGqPaths = this.allowedGqPaths.filter((p) => !this.selectedGqPaths.has(p));

		new Setting(contentEl)
			.setName('Guiding questions')
			.setDesc(
				this.allowedGqPaths.length === 0
					? `No guiding question files found in ${KR_FOLDERS.guidingQuestions}/.`
					: isExtend
						? 'Filtered to parent guiding question set(s) and descendants.'
						: 'Search and add one or more guiding question sets.',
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
			.setName('System decomposition (optional)')
			.setDesc('Comma-separated list.')
			.addText((text) => {
				text
					.setPlaceholder('subsystem A, subsystem B')
					.setValue(this.systemDecompositionCsv)
					.onChange((v) => {
						this.systemDecompositionCsv = v;
					});
			});

		new Setting(contentEl)
			.setName('Concept alias (optional)')
			.setDesc('Comma-separated aliases for cross-rule abstraction matching.')
			.addText((text) => {
				text
					.setPlaceholder('feedback loop, regulation')
					.setValue(this.conceptAliasCsv)
					.onChange((v) => {
						this.conceptAliasCsv = v;
					});
			});

		new Setting(contentEl)
			.setName('Parameters (optional)')
			.setDesc('Comma-separated optimization parameters.')
			.addText((text) => {
				text
					.setPlaceholder('latency, cost')
					.setValue(this.parametersCsv)
					.onChange((v) => {
						this.parametersCsv = v;
					});
			});

		new Setting(contentEl)
			.setName('Append guiding questions')
			.setDesc('Insert selected guiding questions (plus ancestry) as headings.')
			.addToggle((toggle) => {
				toggle.setValue(this.shouldAppendGuidingQuestions).onChange((v) => {
					this.shouldAppendGuidingQuestions = v;
				});
			});

		new Setting(contentEl)
			.setName('Append rule checklist')
			.setDesc('Insert the rule checklist and explanation section.')
			.addToggle((toggle) => {
				toggle.setValue(this.shouldAppendRules).onChange((v) => {
					this.shouldAppendRules = v;
				});
			});

		new Setting(contentEl).addButton((btn) =>
			btn
				.setButtonText(isExtend ? 'Create child objective' : 'Create objective')
				.setCta()
				.onClick(() => {
					void this.submit();
				}),
		);
	}

	private async submit(): Promise<void> {
		if (!this.id) {
			new Notice('Please enter an ID.');
			return;
		}
		if (!this.title) {
			new Notice('Please enter a title.');
			return;
		}
		if (!this.selectedRulePath) {
			new Notice('Please create and select a rule file first.');
			return;
		}

		const isExtend = this.parentFile !== null;
		if (!isExtend && this.plugin.idEngine.getRootPath(this.id) !== undefined) {
			new Notice(`A root file with ID "${this.id}" already exists.`);
			return;
		}

		const filename = formatIdTitleFilename(this.id, this.title);
		const sub = this.subfolder.length > 0 ? this.subfolder : null;
		if (targetPathExists(this.app, KR_FOLDERS.objective, sub, filename)) {
			new Notice(`File "${filename}.md" already exists in that folder.`);
			return;
		}

		const rulesLink = toWikiLink(this.selectedRulePath);
		const gqLinks = [...this.selectedGqPaths].map((p) => toWikiLink(p));
		const objective = this.objectiveText.length > 0 ? this.objectiveText : 'Type your objective here';
		const systemDecomposition = parseCsvList(this.systemDecompositionCsv);
		const conceptAlias = parseCsvList(this.conceptAliasCsv);
		const parameters = parseCsvList(this.parametersCsv);

		let created: K_File;
		if (this.parentFile) {
			const parents = [toWikiLink(this.parentFile.getPath())];
			created = await this.plugin.ofh.createExtensionOfObjectiveFile(
				filename,
				this.id,
				rulesLink,
				parents,
				sub,
				objective,
				systemDecomposition,
				conceptAlias,
				parameters,
				gqLinks,
				this.shouldAppendGuidingQuestions,
				this.shouldAppendRules,
			);
		} else {
			created = await this.plugin.ofh.createNewObjectiveFile(
				filename,
				this.id,
				rulesLink,
				sub,
				objective,
				systemDecomposition,
				conceptAlias,
				parameters,
				this.shouldAppendGuidingQuestions,
				this.shouldAppendRules,
			);

			if (gqLinks.length > 0) {
				await this.app.fileManager.processFrontMatter(
					created.getfileObj(),
					(fm: Record<string, unknown>) => {
						fm['guidingQuestion'] = gqLinks;
					},
				);
			}
		}

		if (this.shouldAppendGuidingQuestions && gqLinks.length > 0) {
			await this.plugin.appendEngine.appendGuidingQuestions(
				created,
				gqLinks,
				systemDecomposition,
			);
		}

		if (this.shouldAppendRules) {
			await this.plugin.appendEngine.appendRuleCheckList(created, rulesLink);
		}

		await this.app.workspace.getLeaf(false).openFile(created.getfileObj());
		new Notice(`Created ${created.getPath()}`);
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
