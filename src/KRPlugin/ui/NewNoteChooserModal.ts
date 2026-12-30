import { App, Modal, Setting } from 'obsidian';
import type KnowledgeRevampPlugin from '../../main';
import { KR_FOLDERS } from '../constants';
import {
	CreateGuidingQuestionModal,
	CreateObjectiveModal,
	CreateRuleModal,
} from './CreateModals';
import { ChangeObjectiveLinksModal } from './ChangeLinksModal';
import { KRFileSuggestModal } from './FileSuggestModal';
import { listFolderFiles } from './treeHelpers';

/**
 * Launcher modal opened from the left ribbon button.
 * Lets the user choose whether to create a new Objective/Rule/Guiding Question set
 * or extend/update the currently active note.
 */
export class NewNoteChooserModal extends Modal {
	private readonly plugin: KnowledgeRevampPlugin;

	constructor(app: App, plugin: KnowledgeRevampPlugin) {
		super(app);
		this.plugin = plugin;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		this.setTitle('Create or extend note');

		const activeObjective = this.plugin.getActiveFileInFolder(KR_FOLDERS.objective);
		const activeRule = this.plugin.getActiveFileInFolder(KR_FOLDERS.rules);
		const activeGq = this.plugin.getActiveFileInFolder(KR_FOLDERS.guidingQuestions);

		if (activeObjective || activeRule || activeGq) {
			contentEl.createEl('h4', { text: 'Active note' });

			if (activeObjective) {
				new Setting(contentEl)
					.setName('Extend current objective')
					.setDesc(activeObjective.getPath())
					.addButton((btn) =>
						btn
							.setButtonText('Extend')
							.setCta()
							.onClick(() => {
								this.close();
								new CreateObjectiveModal(this.app, this.plugin, activeObjective).open();
							}),
					);

				new Setting(contentEl)
					.setName('Change rule set and guiding questions')
					.setDesc(activeObjective.getPath())
					.addButton((btn) =>
						btn.setButtonText('Change').onClick(() => {
							this.close();
							new ChangeObjectiveLinksModal(
								this.app,
								this.plugin,
								activeObjective,
							).open();
						}),
					);
			}

			if (activeRule) {
				new Setting(contentEl)
					.setName('Extend current rule')
					.setDesc(activeRule.getPath())
					.addButton((btn) =>
						btn
							.setButtonText('Extend')
							.setCta()
							.onClick(() => {
								this.close();
								new CreateRuleModal(this.app, this.plugin, activeRule).open();
							}),
					);
			}

			if (activeGq) {
				new Setting(contentEl)
					.setName('Extend current guiding question set')
					.setDesc(activeGq.getPath())
					.addButton((btn) =>
						btn
							.setButtonText('Extend')
							.setCta()
							.onClick(() => {
								this.close();
								new CreateGuidingQuestionModal(
									this.app,
									this.plugin,
									activeGq,
								).open();
							}),
					);
			}
		}

		contentEl.createEl('h4', { text: 'Extend any existing note' });

		const hasObjectives = listFolderFiles(this.app, KR_FOLDERS.objective).length > 0;
		const hasRules = listFolderFiles(this.app, KR_FOLDERS.rules).length > 0;
		const hasGqs = listFolderFiles(this.app, KR_FOLDERS.guidingQuestions).length > 0;

		new Setting(contentEl)
			.setName('Extend an objective…')
			.setDesc(hasObjectives ? 'Pick any objective to create a child under.' : 'No objectives yet.')
			.addButton((btn) =>
				btn
					.setButtonText('Choose')
					.setDisabled(!hasObjectives)
					.onClick(() => {
						this.close();
						new KRFileSuggestModal(
							this.app,
							KR_FOLDERS.objective,
							'Select parent objective…',
							(selected) => {
								new CreateObjectiveModal(this.app, this.plugin, selected).open();
							},
						).open();
					}),
			);

		new Setting(contentEl)
			.setName('Extend a rule…')
			.setDesc(hasRules ? 'Pick any rule set to create a child under.' : 'No rule sets yet.')
			.addButton((btn) =>
				btn
					.setButtonText('Choose')
					.setDisabled(!hasRules)
					.onClick(() => {
						this.close();
						new KRFileSuggestModal(
							this.app,
							KR_FOLDERS.rules,
							'Select parent rule…',
							(selected) => {
								new CreateRuleModal(this.app, this.plugin, selected).open();
							},
						).open();
					}),
			);

		new Setting(contentEl)
			.setName('Extend a guiding question set…')
			.setDesc(hasGqs ? 'Pick any guiding question set to create a child under.' : 'No guiding question sets yet.')
			.addButton((btn) =>
				btn
					.setButtonText('Choose')
					.setDisabled(!hasGqs)
					.onClick(() => {
						this.close();
						new KRFileSuggestModal(
							this.app,
							KR_FOLDERS.guidingQuestions,
							'Select parent guiding question set…',
							(selected) => {
								new CreateGuidingQuestionModal(this.app, this.plugin, selected).open();
							},
						).open();
					}),
			);

		contentEl.createEl('h4', { text: 'New root note' });

		new Setting(contentEl)
			.setName('New objective')
			.setDesc(`Create a root note inside ${KR_FOLDERS.objective}/`)
			.addButton((btn) =>
				btn.setButtonText('Create').onClick(() => {
					this.close();
					new CreateObjectiveModal(this.app, this.plugin, null).open();
				}),
			);

		new Setting(contentEl)
			.setName('New rule')
			.setDesc(`Create a root note inside ${KR_FOLDERS.rules}/`)
			.addButton((btn) =>
				btn.setButtonText('Create').onClick(() => {
					this.close();
					new CreateRuleModal(this.app, this.plugin, null).open();
				}),
			);

		new Setting(contentEl)
			.setName('New guiding question set')
			.setDesc(`Create a root note inside ${KR_FOLDERS.guidingQuestions}/`)
			.addButton((btn) =>
				btn.setButtonText('Create').onClick(() => {
					this.close();
					new CreateGuidingQuestionModal(this.app, this.plugin, null).open();
				}),
			);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
