import { App, normalizePath, TFile } from 'obsidian';
import { K_File } from './ObsidianFileHandler';
import { MetaDataParser } from './Parser';
import { RuleFileNotFoundError } from './Errors/RuleFileNotFoundError';


// ANOTHER AI Generated. 


export interface RuleIndexError {
	path: string;
	error: unknown;
}

export interface RuleIndexResult {
	indexedCount: number;
	skippedCount: number;
	errors: RuleIndexError[];
}

export interface RuleRenameResult {
	updatedPaths: string[];
	failedUpdates: RuleIndexError[];
}

interface ObjectiveRuleRef {
	rawRulesId: string;
	resolvedRulePath: string;
}

export class RuleIdEngine {
	/** resolvedRulePath -> objective file paths referencing that rule */
	private rulePathToObjectivesMap: Map<string, string[]> = new Map();
	/** objectivePath -> { rawRulesId, resolvedRulePath } (reverse index for O(1) cleanup and renames) */
	private objectivePathToRuleRefMap: Map<string, ObjectiveRuleRef> = new Map();

	private readonly app: App;
	private readonly mdp: MetaDataParser;

	constructor(app: App, mdp: MetaDataParser = new MetaDataParser(app)) {
		this.app = app;
		this.mdp = mdp;
	}

	/**
	 * Resolves a `rulesId` string to a `K_File` in the vault, or `null` if it does not exist.
	 * Supports both plain vault paths (e.g. `rules/safety.md` or `rules/safety`)
	 * and Obsidian wikilinks (e.g. `[[safety]]` or `[[rules/safety]]`).
	 */
	resolveRuleFile(rulesId: string, sourcePath = ''): K_File | null {
		const trimmed = rulesId.trim();
		if (trimmed.length === 0) {
			return null;
		}

		const target = extractLinkTarget(trimmed);
		if (target.length === 0) {
			return null;
		}

		// 1. Direct vault path lookup (with and without .md extension)
		const normalized = normalizePath(target);
		const directMatch = this.app.vault.getAbstractFileByPath(normalized);
		if (directMatch instanceof TFile) {
			return new K_File(directMatch);
		}

		if (!normalized.toLowerCase().endsWith('.md')) {
			const withExtension = this.app.vault.getAbstractFileByPath(`${normalized}.md`);
			if (withExtension instanceof TFile) {
				return new K_File(withExtension);
			}
		}

		// 2. Fallback to Obsidian's link resolver (handles bare note names like `[[safety]]`)
		const linkedFile = this.app.metadataCache.getFirstLinkpathDest(target, sourcePath);
		if (linkedFile instanceof TFile) {
			return new K_File(linkedFile);
		}

		return null;
	}

	/** Returns `true` if the rule file referenced by `rulesId` currently exists in the vault. */
	ruleExists(rulesId: string, sourcePath = ''): boolean {
		return this.resolveRuleFile(rulesId, sourcePath) !== null;
	}

	/**
	 * Validates that `rulesId` points to an existing rule file and returns it.
	 * Throws `RuleFileNotFoundError` if it does not exist.
	 */
	assertRuleExists(rulesId: string, sourcePath = ''): K_File {
		const ruleFile = this.resolveRuleFile(rulesId, sourcePath);
		if (ruleFile === null) {
			throw new RuleFileNotFoundError(rulesId, sourcePath || undefined);
		}
		return ruleFile;
	}

	/**
	 * Indexes a single Objective file's `rulesId` reference.
	 * - Returns `false` if the file has no frontmatter (silently skipped).
	 * - Throws `MissingId`, `MissingRuleId`, or `MissingObjective` from MetaDataParser if fields are missing.
	 * - Throws `RuleFileNotFoundError` if the referenced rule file does not exist.
	 */
	mapObjectiveByFile(file: K_File): boolean {
		const md = this.mdp.getObjectiveFileMetaData(file);
		if (md === null) {
			return false;
		}

		const objectivePath = file.getPath();
		const ruleFile = this.resolveRuleFile(md.rulesId, objectivePath);
		if (ruleFile === null) {
			// Remove any stale link so old valid references don't linger
			this.removeObjective(objectivePath);
			throw new RuleFileNotFoundError(md.rulesId, objectivePath);
		}

		const resolvedRulePath = ruleFile.getPath();
		this.removeObjective(objectivePath);

		const objectives = this.rulePathToObjectivesMap.get(resolvedRulePath) ?? [];
		if (!objectives.includes(objectivePath)) {
			objectives.push(objectivePath);
		}
		this.rulePathToObjectivesMap.set(resolvedRulePath, objectives);
		this.objectivePathToRuleRefMap.set(objectivePath, {
			rawRulesId: md.rulesId,
			resolvedRulePath,
		});

		return true;
	}

	/**
	 * Rebuilds the rule -> objectives index from vault markdown files.
	 * Pass `folderPrefixes` (e.g. `['objective']`) to scan only Objective notes.
	 * Files with no frontmatter are skipped.
	 * Per-file try/catch ensures one broken reference does not halt indexing.
	 */
	mapAllObjectives(folderPrefixes?: string[]): RuleIndexResult {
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
		const errors: RuleIndexError[] = [];

		for (const tfile of files) {
			try {
				const indexed = this.mapObjectiveByFile(new K_File(tfile));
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

	/**
	 * Call this when a rule file is renamed (e.g. from `vault.on('rename', ...)`).
	 * Updates `rulesId` in every Objective file referencing `oldPath` and updates internal maps.
	 * Preserves wikilink syntax (`[[...]]`) if the Objective used a wikilink; otherwise writes the new vault path.
	 */
	async handleRuleRenamed(oldPath: string, newFile: K_File): Promise<RuleRenameResult> {
		const normalizedOldPath = normalizePath(oldPath);
		const newPath = newFile.getPath();

		if (normalizedOldPath === newPath) {
			return { updatedPaths: [], failedUpdates: [] };
		}

		// Snapshot the list before mutating maps inside the loop
		const objectivePaths = [...(this.rulePathToObjectivesMap.get(normalizedOldPath) ?? [])];
		if (objectivePaths.length === 0) {
			return { updatedPaths: [], failedUpdates: [] };
		}

		const updatedPaths: string[] = [];
		const failedUpdates: RuleIndexError[] = [];

		for (const objectivePath of objectivePaths) {
			try {
				const abstractFile = this.app.vault.getAbstractFileByPath(objectivePath);
				if (!(abstractFile instanceof TFile)) {
					this.removeObjective(objectivePath);
					continue;
				}

				const ref = this.objectivePathToRuleRefMap.get(objectivePath);
				const updatedRulesId = formatUpdatedRulesId(ref?.rawRulesId ?? '', newFile);

				await this.app.fileManager.processFrontMatter(abstractFile, (fm: Record<string, unknown>) => {
					fm['rulesId'] = updatedRulesId;
				});

				// Update in-memory maps for this objective immediately after the write succeeds
				this.removeObjective(objectivePath);
				const nextObjectives = this.rulePathToObjectivesMap.get(newPath) ?? [];
				if (!nextObjectives.includes(objectivePath)) {
					nextObjectives.push(objectivePath);
				}
				this.rulePathToObjectivesMap.set(newPath, nextObjectives);
				this.objectivePathToRuleRefMap.set(objectivePath, {
					rawRulesId: updatedRulesId,
					resolvedRulePath: newPath,
				});

				updatedPaths.push(objectivePath);
			} catch (error) {
				failedUpdates.push({ path: objectivePath, error });
			}
		}

		return { updatedPaths, failedUpdates };
	}

	/** Removes an Objective file from the internal maps (safe to call if not present). */
	removeObjective(objectivePath: string): void {
		const previousRef = this.objectivePathToRuleRefMap.get(objectivePath);
		if (previousRef === undefined) {
			return;
		}

		const objectives = this.rulePathToObjectivesMap.get(previousRef.resolvedRulePath);
		if (objectives !== undefined) {
			const remaining = objectives.filter((p) => p !== objectivePath);
			if (remaining.length === 0) {
				this.rulePathToObjectivesMap.delete(previousRef.resolvedRulePath);
			} else {
				this.rulePathToObjectivesMap.set(previousRef.resolvedRulePath, remaining);
			}
		}

		this.objectivePathToRuleRefMap.delete(objectivePath);
	}

	/** Returns a copy of all Objective file paths currently referencing `rulePath`. */
	getObjectivesForRule(rulePath: string): string[] {
		const objectives = this.rulePathToObjectivesMap.get(normalizePath(rulePath));
		return objectives ? [...objectives] : [];
	}

	/** Returns the resolved rule file path for an indexed Objective file. */
	getRulePathForObjective(objectivePath: string): string | undefined {
		return this.objectivePathToRuleRefMap.get(normalizePath(objectivePath))?.resolvedRulePath;
	}

	clear(): void {
		this.rulePathToObjectivesMap.clear();
		this.objectivePathToRuleRefMap.clear();
	}
}

/** Extracts the target path from either `[[path#heading|alias]]` or a plain path string. */
function extractLinkTarget(raw: string): string {
	const wikiMatch = /^\[\[([^\]]+)\]\]$/.exec(raw);
	const inner = wikiMatch?.[1] ?? raw;
	const withoutAlias = inner.split('|')[0] ?? '';
	const withoutHeading = withoutAlias.split('#')[0] ?? '';
	return withoutHeading.trim();
}

/**
 * Keeps the Objective's existing `rulesId` style when updating after a rename:
 * - Plain path -> new vault path (`rules/new-name.md`)
 * - Wikilink -> updated `[[...]]`, preserving `#heading` / `|alias` and whether a folder or `.md` was included
 */
function formatUpdatedRulesId(previousRaw: string, newFile: K_File): string {
	const wikiMatch = /^\[\[([^\]]+)\]\]$/.exec(previousRaw.trim());
	if (!wikiMatch) {
		return newFile.getPath();
	}

	const inner = wikiMatch[1] ?? '';
	const pipeIndex = inner.indexOf('|');
	const aliasSuffix = pipeIndex >= 0 ? inner.slice(pipeIndex) : '';
	const targetAndHeading = pipeIndex >= 0 ? inner.slice(0, pipeIndex) : inner;

	const hashIndex = targetAndHeading.indexOf('#');
	const headingSuffix = hashIndex >= 0 ? targetAndHeading.slice(hashIndex) : '';
	const oldTarget = (hashIndex >= 0 ? targetAndHeading.slice(0, hashIndex) : targetAndHeading).trim();

	const hadFolder = oldTarget.includes('/');
	const hadExtension = oldTarget.toLowerCase().endsWith('.md');

	let newTarget: string;
	if (hadFolder) {
		newTarget = hadExtension
			? newFile.getPath()
			: newFile.getPath().replace(/\.md$/i, '');
	} else {
		newTarget = hadExtension ? newFile.getName() : newFile.getBaseName();
	}

	return `[[${newTarget}${headingSuffix}${aliasSuffix}]]`;
}
