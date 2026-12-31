import { App, normalizePath, TFile } from 'obsidian';
import { K_File } from './ObsidianFileHandler';
import { MetaDataParser } from './Parser';

export type IncompleteReason =
	| 'marked-incomplete'
	| 'unanswered'
	| 'missing-from-note';

export interface IncompleteQuestionItem {
	question: string;
	reason: IncompleteReason;
	/** Heading text to jump to inside the file (`null` if not appended to the note yet) */
	heading: string | null;
	/** Component name from `systemDecomposition` (`null` for flat notes) */
	component: string | null;
}

export interface FileIncompleteEntry {
	filePath: string;
	count: number;
	questions: IncompleteQuestionItem[];
}

export interface IncompleteIndexError {
	path: string;
	error: unknown;
}

export interface IncompleteIndexResult {
	/** filePath -> { filePath, count, questions } (only files with count > 0) */
	byFile: Map<string, FileIncompleteEntry>;
	/** Total incomplete questions across all indexed files */
	totalCount: number;
	errors: IncompleteIndexError[];
}

export class IncompleteEngine {
	/** filePath -> incomplete entry (only stores files with at least 1 incomplete question) */
	private incompleteByFileMap: Map<string, FileIncompleteEntry> = new Map();

	private readonly app: App;
	private readonly mdp: MetaDataParser;

	constructor(app: App, mdp: MetaDataParser = new MetaDataParser(app)) {
		this.app = app;
		this.mdp = mdp;
	}

	/**
	 * Scans a single Objective file for incomplete guiding questions (both flat `###`
	 * and per-component `### <component>` → `#### <question>` layouts):
	 * - Questions marked `- [x] Incomplete` (`reason: 'marked-incomplete'`)
	 * - Questions where none of Skip / Incomplete / Answer is checked (`reason: 'unanswered'`)
	 * - (When `includeMissingFromNote` is true) questions from the Objective's `guidingQuestion`
	 *   ancestry that have not been appended yet (per component if `systemDecomposition` is non-empty).
	 */
	async mapObjectiveByFile(
		file: K_File,
		includeMissingFromNote = true,
	): Promise<FileIncompleteEntry | null> {
		const objMd = this.mdp.getObjectiveFileMetaData(file);
		const filePath = file.getPath();

		if (objMd === null) {
			this.incompleteByFileMap.delete(filePath);
			return null;
		}

		const content = await this.app.vault.cachedRead(file.getfileObj());
		const {
			incompleteItems,
			presentFlatQuestions,
			presentByComponent,
			archivedQuestions,
		} = scanNoteForIncompleteQuestions(content);

		if (includeMissingFromNote && objMd.appendGuidingQuestions) {
			const startingPaths = objMd.guidingQuestion ?? [];
			if (startingPaths.length > 0) {
				const ancestryQuestions = this.collectAncestryQuestions(startingPaths, filePath);
				const components = (objMd.systemDecomposition ?? [])
					.map((c) => c.trim())
					.filter((c) => c.length > 0);

				if (components.length > 0) {
					for (const component of components) {
						const presentForComp = presentByComponent.get(component) ?? new Set<string>();
						for (const question of ancestryQuestions) {
							if (!presentForComp.has(question) && !archivedQuestions.has(question)) {
								incompleteItems.push({
									question,
									reason: 'missing-from-note',
									heading: null,
									component,
								});
							}
						}
					}
				} else {
					for (const question of ancestryQuestions) {
						if (!presentFlatQuestions.has(question) && !archivedQuestions.has(question)) {
							incompleteItems.push({
								question,
								reason: 'missing-from-note',
								heading: null,
								component: null,
							});
						}
					}
				}
			}
		}

		if (incompleteItems.length === 0) {
			this.incompleteByFileMap.delete(filePath);
			return null;
		}

		const entry: FileIncompleteEntry = {
			filePath,
			count: incompleteItems.length,
			questions: incompleteItems,
		};

		this.incompleteByFileMap.set(filePath, entry);
		return cloneEntry(entry);
	}

	/** Rebuilds the incomplete questions index across vault markdown files. */
	async mapAllObjectives(
		folderPrefixes?: string[],
		includeMissingFromNote = true,
	): Promise<IncompleteIndexResult> {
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

		const errors: IncompleteIndexError[] = [];

		for (const tfile of files) {
			try {
				await this.mapObjectiveByFile(new K_File(tfile), includeMissingFromNote);
			} catch (error) {
				errors.push({ path: tfile.path, error });
			}
		}

		return {
			byFile: this.getIncompleteMap(),
			totalCount: this.getTotalIncompleteCount(),
			errors,
		};
	}

	/** Removes a file from the index (e.g. on `vault.on('delete')`). */
	removeFile(filePath: string): void {
		this.incompleteByFileMap.delete(normalizePath(filePath));
	}

	/** Returns a cloned `Map<filePath, FileIncompleteEntry>` for sidebar rendering. */
	getIncompleteMap(): Map<string, FileIncompleteEntry> {
		const copy = new Map<string, FileIncompleteEntry>();
		for (const [path, entry] of this.incompleteByFileMap.entries()) {
			copy.set(path, cloneEntry(entry));
		}
		return copy;
	}

	/** Returns a sorted list of files with incomplete questions (highest count first). */
	getIncompleteList(): FileIncompleteEntry[] {
		return [...this.incompleteByFileMap.values()]
			.map(cloneEntry)
			.sort((a, b) => b.count - a.count || a.filePath.localeCompare(b.filePath));
	}

	/** Returns the incomplete question count for a single file (0 if none). */
	getIncompleteCountForFile(filePath: string): number {
		return this.incompleteByFileMap.get(normalizePath(filePath))?.count ?? 0;
	}

	/** Returns the total number of incomplete questions across all indexed files. */
	getTotalIncompleteCount(): number {
		let total = 0;
		for (const entry of this.incompleteByFileMap.values()) {
			total += entry.count;
		}
		return total;
	}

	clear(): void {
		this.incompleteByFileMap.clear();
	}

	private collectAncestryQuestions(startingPaths: string[], sourcePath: string): string[] {
		const queue: string[] = [...startingPaths];
		const visitedPaths = new Set<string>();
		const uniqueQuestions = new Set<string>();

		while (queue.length > 0) {
			const rawRef = queue.shift();
			if (rawRef === undefined) {
				continue;
			}

			const resolved = this.resolveVaultFile(rawRef, sourcePath);
			if (resolved === null) {
				continue;
			}

			const resolvedPath = resolved.getPath();
			if (visitedPaths.has(resolvedPath)) {
				continue;
			}
			visitedPaths.add(resolvedPath);

			const gqMd = this.mdp.getGuidingQuestionFileMetaData(resolved);
			if (gqMd === null) {
				continue;
			}

			for (const question of gqMd.questions) {
				const trimmed = question.trim();
				if (trimmed.length > 0) {
					uniqueQuestions.add(trimmed);
				}
			}

			for (const parentRef of gqMd.parents ?? []) {
				queue.push(parentRef);
			}
		}

		return [...uniqueQuestions];
	}

	private resolveVaultFile(rawRef: string, sourcePath: string): K_File | null {
		const trimmed = rawRef.trim();
		if (trimmed.length === 0) {
			return null;
		}

		const wikiMatch = /^\[\[([^\]]+)\]\]$/.exec(trimmed);
		const inner = wikiMatch?.[1] ?? trimmed;
		const target = ((inner.split('|')[0] ?? '').split('#')[0] ?? '').trim();
		if (target.length === 0) {
			return null;
		}

		const normalized = normalizePath(target);
		const directMatch = this.app.vault.getAbstractFileByPath(normalized);
		if (directMatch instanceof TFile) {
			return new K_File(directMatch);
		}

		if (!normalized.toLowerCase().endsWith('.md')) {
			const withExt = this.app.vault.getAbstractFileByPath(`${normalized}.md`);
			if (withExt instanceof TFile) {
				return new K_File(withExt);
			}
		}

		const linked = this.app.metadataCache.getFirstLinkpathDest(target, sourcePath);
		if (linked instanceof TFile) {
			return new K_File(linked);
		}

		return null;
	}
}

/**
 * Scans Markdown content for `### <question>` (flat) and `#### <question>` (under `### <component>`)
 * blocks that contain Skip / Incomplete / Answer checkboxes.
 */
function scanNoteForIncompleteQuestions(content: string): {
	incompleteItems: IncompleteQuestionItem[];
	presentFlatQuestions: Set<string>;
	presentByComponent: Map<string, Set<string>>;
	archivedQuestions: Set<string>;
} {
	// Extract skipped questions stored inside `<details class="kr-skipped-archive">`
	// so they aren't falsely flagged as "Not appended" even without their `### component` header.
	const archiveRegex =
		/\n*<details class="kr-skipped-archive">\s*<summary>[^<]*<\/summary>\s*([\s\S]*?)<\/details>\s*$/i;
	const archiveMatch = archiveRegex.exec(content);
	const archivedQuestions = new Set<string>();
	if (archiveMatch?.[1]) {
		const archivedHeadingRegex = /^#{3,4}\s+(.+?)\s*$/gm;
		let ah: RegExpExecArray | null = archivedHeadingRegex.exec(archiveMatch[1]);
		while (ah !== null) {
			if (ah[1] !== undefined) {
				archivedQuestions.add(stripStrikethrough(ah[1].trim()));
			}
			ah = archivedHeadingRegex.exec(archiveMatch[1]);
		}
	}

	const bodyContent = archiveMatch ? content.slice(0, archiveMatch.index) : content;
	const lines = bodyContent.split('\n');
	const incompleteItems: IncompleteQuestionItem[] = [];
	const presentFlatQuestions = new Set<string>();
	const presentByComponent = new Map<string, Set<string>>();

	let currentComponent: string | null = null;
	let i = 0;

	while (i < lines.length) {
		const line = lines[i] ?? '';

		if (/^#{1,2}\s+/.test(line)) {
			currentComponent = null;
			i++;
			continue;
		}

		const headingMatch = /^(#{3,4})\s+(.+?)\s*$/.exec(line);
		if (!headingMatch || headingMatch[1] === undefined || headingMatch[2] === undefined) {
			i++;
			continue;
		}

		const level = headingMatch[1].length;
		const rawHeading = headingMatch[2].trim();
		const question = stripStrikethrough(rawHeading);
		// Always stop at level 1-4 so a `### <component>` heading never swallows its `####` children
		const stopRegex = /^#{1,4}\s+/;

		let endIdx = lines.length;
		for (let j = i + 1; j < lines.length; j++) {
			const nextLine = lines[j] ?? '';
			if (stopRegex.test(nextLine)) {
				endIdx = j;
				break;
			}
		}

		let hasOptionLine = false;
		let skipChecked = false;
		let incompleteChecked = false;
		let answerChecked = false;

		for (let j = i + 1; j < endIdx; j++) {
			const blockLine = lines[j] ?? '';
			const skipMatch = /^-\s*\[([ xX])\]\s*Skip\s*$/.exec(blockLine);
			const incompleteMatch = /^-\s*\[([ xX])\]\s*Incomplete\s*$/.exec(blockLine);
			const answerMatch = /^-\s*\[([ xX])\]\s*Answer\s*$/.exec(blockLine);

			if (skipMatch) {
				hasOptionLine = true;
				skipChecked = (skipMatch[1] ?? '').toLowerCase() === 'x';
			} else if (incompleteMatch) {
				hasOptionLine = true;
				incompleteChecked = (incompleteMatch[1] ?? '').toLowerCase() === 'x';
			} else if (answerMatch) {
				hasOptionLine = true;
				answerChecked = (answerMatch[1] ?? '').toLowerCase() === 'x';
			}
		}

		if (level === 3 && !hasOptionLine) {
			// A `###` heading without its own checkboxes is a component section heading
			currentComponent = question;
			i = endIdx;
			continue;
		}

		if (hasOptionLine) {
			const ownerComponent = level === 4 ? currentComponent : null;
			if (ownerComponent !== null) {
				const set = presentByComponent.get(ownerComponent) ?? new Set<string>();
				set.add(question);
				presentByComponent.set(ownerComponent, set);
			} else {
				presentFlatQuestions.add(question);
			}

			if (incompleteChecked) {
				incompleteItems.push({
					question,
					reason: 'marked-incomplete',
					heading: rawHeading,
					component: ownerComponent,
				});
			} else if (!skipChecked && !answerChecked) {
				incompleteItems.push({
					question,
					reason: 'unanswered',
					heading: rawHeading,
					component: ownerComponent,
				});
			}
		}

		i = endIdx;
	}

	return {
		incompleteItems,
		presentFlatQuestions,
		presentByComponent,
		archivedQuestions,
	};
}

function stripStrikethrough(text: string): string {
	const match = /^~~(.+)~~$/.exec(text);
	return match?.[1]?.trim() ?? text;
}

function cloneEntry(entry: FileIncompleteEntry): FileIncompleteEntry {
	return {
		...entry,
		questions: entry.questions.map((q) => ({ ...q })),
	};
}
