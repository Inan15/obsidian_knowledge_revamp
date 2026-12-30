import { App, FuzzySuggestModal, TFile } from 'obsidian';
import { K_File } from '../ObsidianFileHandler';
import { listFolderFiles } from './treeHelpers';

/**
 * Searchable fuzzy picker (like Obsidian's Quick Switcher) restricted to one KR folder
 * (or an explicit list of allowed vault paths, e.g. descendants of a parent's Rule/GQ).
 */
export class KRFileSuggestModal extends FuzzySuggestModal<TFile> {
	private readonly files: TFile[];
	private readonly onChoose: (file: K_File) => void;

	constructor(
		app: App,
		folder: string,
		placeholder: string,
		onChoose: (file: K_File) => void,
		allowedPaths?: string[],
	) {
		super(app);
		const folderFiles = listFolderFiles(app, folder);
		if (allowedPaths) {
			const allowedSet = new Set(allowedPaths);
			this.files = folderFiles.filter((f) => allowedSet.has(f.path));
		} else {
			this.files = folderFiles;
		}
		this.onChoose = onChoose;
		this.setPlaceholder(placeholder);
	}

	getItems(): TFile[] {
		return this.files;
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	onChooseItem(file: TFile): void {
		this.onChoose(new K_File(file));
	}
}
