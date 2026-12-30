import { App, PluginSettingTab, Setting } from 'obsidian';
import KnowledgeRevampPlugin from './main';

/** The settings this plugin saves. */
export interface KnowledgeRevampSettings {
	/** An example text setting. */
	mySetting: string;
	/** Hide most Objective frontmatter properties except core view fields. */
	simplifiedView: boolean;
	/** Persisted pair keys for dismissed abstraction recommendations. */
	dismissedAbstractions: string[];
}

/** The value of each setting until the user changes it. */
export const DEFAULT_SETTINGS: KnowledgeRevampSettings = {
	mySetting: 'default',
	simplifiedView: false,
	dismissedAbstractions: [],
};

/** The plugin's tab in the Obsidian settings window. */
export class KnowledgeRevampSettingTab extends PluginSettingTab {
	plugin: KnowledgeRevampPlugin;

	constructor(app: App, plugin: KnowledgeRevampPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	/** Builds the tab's content each time the user opens it. */
	display(): void {
		const { containerEl } = this;

		containerEl.empty();

		new Setting(containerEl)
			.setName('Simplified view')
			.setDesc('Show only objective, system decomposition, concept alias, and rule link on objective notes.')
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.simplifiedView)
					.onChange(async (value) => {
						this.plugin.settings.simplifiedView = value;
						await this.plugin.saveSettings();
					}),
			);
	}
}
