import { App, normalizePath } from 'obsidian';
import { K_File } from './ObsidianFileHandler';
import { MetaDataParser } from './Parser';
import { IDCollisionError } from './Errors/IDCollisionError';
import { ChangeID } from './Errors/ChangeID';





// ALL OF THIS WAS MADE WITH AI -> PLEASE READ

export interface IdIndexError {
	path: string;
	error: unknown;
}

export interface IdIndexResult {
	indexedCount: number;
	skippedCount: number;
	errors: IdIndexError[];
}

export class IdEngine {
	/** id -> all file paths (root + children) sharing that id */
	private idToAllFilesMap: Map<string, string[]> = new Map();
	/** id -> root file path (enforces unique root ids) */
	private idToRootMap: Map<string, string> = new Map();
	/** filePath -> id (reverse index for clean re-indexing, removal, and ChangeID detection) */
	private fileToIdMap: Map<string, string> = new Map();

	private readonly app: App;
	private readonly mdp: MetaDataParser;

	constructor(app: App, mdp: MetaDataParser = new MetaDataParser(app)) {
		this.app = app;
		this.mdp = mdp;
	}

	/**
	 * Indexes a single file's id into the engine.
	 * - Returns `false` if the file has no frontmatter (silently skipped).
	 * - Throws `MissingId` (from MetaDataParser) if frontmatter exists without a valid string id.
	 * - Throws `ChangeID` if an already-indexed file's id changed (unless `allowIdChange` is true).
	 * - Throws `IDCollisionError` if a root file (no parents) duplicates another root file's id.
	 * - Child files are allowed to share their parent's id and are added to idToAllFilesMap.
	 */
	mapIdByFile(file: K_File, allowIdChange = false): boolean {
		const md = this.mdp.getRuleFileMetaData(file);
		if (md === null) {
			return false;
		}

		const filePath = file.getPath();
		const id = md.id;
		const isRoot = md.parents === null || md.parents.length === 0;

		const previousId = this.fileToIdMap.get(filePath);
		if (!allowIdChange && previousId !== undefined && previousId !== id) {
			throw new ChangeID(filePath, previousId, id);
		}

		const existingRoot = this.idToRootMap.get(id);
		if (isRoot && existingRoot !== undefined && existingRoot !== filePath) {
			throw new IDCollisionError(id, [existingRoot, filePath]);
		}

		// Clean up stale entries if this file was previously indexed
		this.removeFile(filePath);

		const existingFiles = this.idToAllFilesMap.get(id) ?? [];
		if (!existingFiles.includes(filePath)) {
			existingFiles.push(filePath);
		}
		this.idToAllFilesMap.set(id, existingFiles);

		if (isRoot) {
			this.idToRootMap.set(id, filePath);
		}

		this.fileToIdMap.set(filePath, id);
		return true;
	}

	/**
	 * Rebuilds the entire id index from vault markdown files.
	 * Optionally pass folder prefixes (e.g. ["objective", "rules"]) to restrict scanning.
	 * Files with no frontmatter are skipped.
	 * Per-file try/catch ensures one invalid or colliding file does not stop the scan.
	 */
	mapIdAllFiles(folderPrefixes?: string[]): IdIndexResult {
		this.clear();

		const normalizedPrefixes = folderPrefixes?.map((folder) => {
			const clean = normalizePath(folder).replace(/\/+$/, '');
			return `${clean}/`;
		});

		const files = this.app.vault.getMarkdownFiles().filter((tfile) => {
			if (!normalizedPrefixes || normalizedPrefixes.length === 0) {
				return true;
			}
			return normalizedPrefixes.some((prefix) => tfile.path.startsWith(prefix));
		});

		let indexedCount = 0;
		let skippedCount = 0;
		const errors: IdIndexError[] = [];

		for (const tfile of files) {
			try {
				const indexed = this.mapIdByFile(new K_File(tfile));
				if (indexed) {
					indexedCount++;
				} else {
					skippedCount++;
				}
			} catch (error) {
				errors.push({ path: tfile.path, error });
			}
		}

		return { indexedCount, skippedCount, errors };
	}

	/** Removes a file path from all internal maps (safe to call if not present). */
	removeFile(filePath: string): void {
		const previousId = this.fileToIdMap.get(filePath);
		if (previousId === undefined) {
			return;
		}

		const filesForId = this.idToAllFilesMap.get(previousId);
		if (filesForId !== undefined) {
			const remaining = filesForId.filter((p) => p !== filePath);
			if (remaining.length === 0) {
				this.idToAllFilesMap.delete(previousId);
			} else {
				this.idToAllFilesMap.set(previousId, remaining);
			}
		}

		if (this.idToRootMap.get(previousId) === filePath) {
			this.idToRootMap.delete(previousId);
		}

		this.fileToIdMap.delete(filePath);
	}

	getRootPath(id: string): string | undefined {
		return this.idToRootMap.get(id);
	}

	getFilesById(id: string): string[] {
		const files = this.idToAllFilesMap.get(id);
		return files ? [...files] : [];
	}

	getIdByFilePath(filePath: string): string | undefined {
		return this.fileToIdMap.get(filePath);
	}

	hasId(id: string): boolean {
		return this.idToAllFilesMap.has(id);
	}

	clear(): void {
		this.idToAllFilesMap.clear();
		this.idToRootMap.clear();
		this.fileToIdMap.clear();
	}
}
