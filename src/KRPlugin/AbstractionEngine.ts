import { App, normalizePath, TFile } from 'obsidian';
import { K_File } from './ObsidianFileHandler';
import { MetaDataParser } from './Parser';
import { RuleIdEngine } from './RuleIdEngine';

export interface AbstractionIndexError {
	path: string;
	error: unknown;
}

export interface AbstractionObjectiveRef {
	objectivePath: string;
	rulesId: string;
}

export interface AbstractionCandidate {
	/** Normalized alias key used for matching (trimmed, lowercase, single spaces) */
	normalizedAlias: string;
	/** Display alias preserving original casing from the first matching Objective */
	conceptAlias: string;
	/** Objective files participating in unresolved cross-rule pairs for this alias */
	objectives: AbstractionObjectiveRef[];
	/** Distinct canonical rule IDs across those unresolved Objectives */
	ruleIds: string[];
	/** Active pair keys that will be persisted if the user dismisses this recommendation */
	pairKeys: string[];
}

export interface AbstractionIndexResult {
	indexedCount: number;
	skippedCount: number;
	errors: AbstractionIndexError[];
	abstractions: AbstractionCandidate[];
}

interface ObjectiveAliasEntry {
	objectivePath: string;
	rulesId: string;
	canonicalRuleId: string;
	conceptAliases: string[];
	normalizedAliases: string[];
}

export function makeAbstractionPairKey(
	normalizedAlias: string,
	objectivePathA: string,
	objectivePathB: string,
): string {
	const [first, second] = [objectivePathA, objectivePathB].sort((a, b) => a.localeCompare(b));
	return `${normalizedAlias}::${first ?? ''}||${second ?? ''}`;
}

export class AbstractionEngine {
	/** normalizedAlias -> objective file paths sharing that alias */
	private aliasToObjectivesMap: Map<string, string[]> = new Map();
	/** objectivePath -> parsed alias & rule metadata (reverse index for O(1) cleanup) */
	private objectiveToEntryMap: Map<string, ObjectiveAliasEntry> = new Map();
	/** normalizedAlias -> AbstractionCandidate (only unresolved pairs with disjoint rule ancestries) */
	private abstractionsMap: Map<string, AbstractionCandidate> = new Map();
	/** Persisted pair keys dismissed by the user (loaded/saved via plugin data.json) */
	private dismissedPairs: Set<string> = new Set();

	private readonly app: App;
	private readonly mdp: MetaDataParser;
	private readonly ruleIdEngine?: RuleIdEngine;

	constructor(
		app: App,
		mdp: MetaDataParser = new MetaDataParser(app),
		ruleIdEngine?: RuleIdEngine,
	) {
		this.app = app;
		this.mdp = mdp;
		this.ruleIdEngine = ruleIdEngine;
	}

	/** Loads persisted dismissed pair keys (e.g. from `settings.dismissedAbstractions`). */
	setDismissedPairs(keys: string[]): void {
		this.dismissedPairs = new Set(keys);
		for (const normalizedAlias of this.aliasToObjectivesMap.keys()) {
			this.recomputeAbstraction(normalizedAlias);
		}
	}

	/** Returns the current dismissed pair keys for persistence in `data.json`. */
	getDismissedPairs(): string[] {
		return [...this.dismissedPairs];
	}

	/**
	 * Dismisses all currently active pairs for `normalizedAlias` and removes it from recommendations.
	 * If a brand-new unrelated Objective later adds this alias, its new pair key will still surface.
	 */
	dismissCandidate(normalizedAlias: string): string[] {
		const candidate = this.abstractionsMap.get(normalizedAlias);
		if (candidate) {
			for (const key of candidate.pairKeys) {
				this.dismissedPairs.add(key);
			}
			this.abstractionsMap.delete(normalizedAlias);
		}
		return this.getDismissedPairs();
	}

	/** Clears all dismissed pair keys and recomputes recommendations. */
	clearDismissed(): void {
		this.dismissedPairs.clear();
		for (const normalizedAlias of this.aliasToObjectivesMap.keys()) {
			this.recomputeAbstraction(normalizedAlias);
		}
	}

	/**
	 * Updates any persisted dismissed pair keys that reference `oldPath` to use `newPath`.
	 * Prevents previously dismissed abstractions from resurfacing when a file is moved or renamed.
	 * Returns `{ changed, keys }`.
	 */
	renameObjectiveInDismissed(
		oldPath: string,
		newPath: string,
	): { changed: boolean; keys: string[] } {
		const normOld = normalizePath(oldPath);
		const normNew = normalizePath(newPath);
		if (normOld === normNew || this.dismissedPairs.size === 0) {
			return { changed: false, keys: this.getDismissedPairs() };
		}

		let changed = false;
		const nextKeys = new Set<string>();

		for (const key of this.dismissedPairs) {
			const sepIdx = key.indexOf('::');
			if (sepIdx === -1) {
				nextKeys.add(key);
				continue;
			}

			const aliasPart = key.slice(0, sepIdx);
			const pairPart = key.slice(sepIdx + 2);
			const pipeIdx = pairPart.indexOf('||');
			if (pipeIdx === -1) {
				nextKeys.add(key);
				continue;
			}

			let pathA = pairPart.slice(0, pipeIdx);
			let pathB = pairPart.slice(pipeIdx + 2);
			let pairChanged = false;

			if (pathA === normOld) {
				pathA = normNew;
				pairChanged = true;
			}
			if (pathB === normOld) {
				pathB = normNew;
				pairChanged = true;
			}

			if (pairChanged) {
				changed = true;
				nextKeys.add(makeAbstractionPairKey(aliasPart, pathA, pathB));
			} else {
				nextKeys.add(key);
			}
		}

		if (changed) {
			this.dismissedPairs = nextKeys;
		}

		return { changed, keys: [...this.dismissedPairs] };
	}

	/**
	 * Indexes a single Objective file's `concept_alias` entries and updates abstraction flags.
	 * - Returns `false` if the file has no frontmatter (silently skipped).
	 * - Throws `MissingId`, `MissingRuleId`, or `MissingObjective` from MetaDataParser if fields are missing.
	 * - Marks an alias for abstraction only when a pair of Objectives shares it, their rule sets
	 *   do NOT share a common ancestor in the Rules tree, and the pair has not been dismissed.
	 */
	mapObjectiveByFile(file: K_File): boolean {
		const md = this.mdp.getObjectiveFileMetaData(file);
		if (md === null) {
			return false;
		}

		const objectivePath = file.getPath();

		// Clean up old aliases first (also recomputes any previously affected abstractions)
		this.removeObjective(objectivePath);

		const rawAliases = (md.concept_alias ?? []).map((a) => a.trim()).filter((a) => a.length > 0);
		if (rawAliases.length === 0) {
			return true;
		}

		// Deduplicate normalized aliases within the same Objective
		const seen = new Set<string>();
		const conceptAliases: string[] = [];
		const normalizedAliases: string[] = [];

		for (const raw of rawAliases) {
			const normalized = normalizeAlias(raw);
			if (!seen.has(normalized)) {
				seen.add(normalized);
				conceptAliases.push(raw);
				normalizedAliases.push(normalized);
			}
		}

		const canonicalRuleId = this.getCanonicalRuleId(md.rulesId, objectivePath);

		this.objectiveToEntryMap.set(objectivePath, {
			objectivePath,
			rulesId: md.rulesId,
			canonicalRuleId,
			conceptAliases,
			normalizedAliases,
		});

		for (const normalizedAlias of normalizedAliases) {
			const objectives = this.aliasToObjectivesMap.get(normalizedAlias) ?? [];
			if (!objectives.includes(objectivePath)) {
				objectives.push(objectivePath);
			}
			this.aliasToObjectivesMap.set(normalizedAlias, objectives);
			this.recomputeAbstraction(normalizedAlias);
		}

		return true;
	}

	/**
	 * Rebuilds the alias & abstraction index from vault markdown files.
	 * Preserves `dismissedPairs` across rebuilds.
	 */
	mapAllObjectives(folderPrefixes?: string[]): AbstractionIndexResult {
		this.clearIndex();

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
		const errors: AbstractionIndexError[] = [];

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

		return {
			indexedCount,
			skippedCount,
			errors,
			abstractions: this.getAbstractions(),
		};
	}

	/** Removes an Objective file from all maps and unmarks abstractions that are no longer unresolved. */
	removeObjective(objectivePath: string): void {
		const previousEntry = this.objectiveToEntryMap.get(objectivePath);
		if (previousEntry === undefined) {
			return;
		}

		this.objectiveToEntryMap.delete(objectivePath);

		for (const normalizedAlias of previousEntry.normalizedAliases) {
			const objectives = this.aliasToObjectivesMap.get(normalizedAlias);
			if (objectives !== undefined) {
				const remaining = objectives.filter((p) => p !== objectivePath);
				if (remaining.length === 0) {
					this.aliasToObjectivesMap.delete(normalizedAlias);
				} else {
					this.aliasToObjectivesMap.set(normalizedAlias, remaining);
				}
			}
			this.recomputeAbstraction(normalizedAlias);
		}
	}

	/** Returns all aliases currently marked for abstraction (for the sidebar view). */
	getAbstractions(): AbstractionCandidate[] {
		return [...this.abstractionsMap.values()].map((candidate) => ({
			...candidate,
			objectives: [...candidate.objectives],
			ruleIds: [...candidate.ruleIds],
			pairKeys: [...candidate.pairKeys],
		}));
	}

	/** Returns the abstraction entry for a given alias, if marked. */
	getAbstractionByAlias(conceptAlias: string): AbstractionCandidate | undefined {
		const candidate = this.abstractionsMap.get(normalizeAlias(conceptAlias));
		if (!candidate) {
			return undefined;
		}
		return {
			...candidate,
			objectives: [...candidate.objectives],
			ruleIds: [...candidate.ruleIds],
			pairKeys: [...candidate.pairKeys],
		};
	}

	/** Returns `true` if the alias has any unresolved, non-dismissed cross-rule pair. */
	isMarkedForAbstraction(conceptAlias: string): boolean {
		return this.abstractionsMap.has(normalizeAlias(conceptAlias));
	}

	/** Clears indexed maps while keeping persisted `dismissedPairs`. */
	clearIndex(): void {
		this.aliasToObjectivesMap.clear();
		this.objectiveToEntryMap.clear();
		this.abstractionsMap.clear();
	}

	clear(): void {
		this.clearIndex();
		this.dismissedPairs.clear();
	}

	/**
	 * Marks `normalizedAlias` for abstraction iff there exists at least one pair of Objectives:
	 * 1. With different canonical rule IDs
	 * 2. Whose rule files do NOT share a common ancestor (including one being an ancestor of the other)
	 * 3. That has NOT been dismissed by the user
	 */
	private recomputeAbstraction(normalizedAlias: string): void {
		const objectivePaths = this.aliasToObjectivesMap.get(normalizedAlias);
		if (!objectivePaths || objectivePaths.length < 2) {
			this.abstractionsMap.delete(normalizedAlias);
			return;
		}

		const entries: ObjectiveAliasEntry[] = [];
		for (const path of objectivePaths) {
			const entry = this.objectiveToEntryMap.get(path);
			if (entry) {
				entries.push(entry);
			}
		}

		if (entries.length < 2) {
			this.abstractionsMap.delete(normalizedAlias);
			return;
		}

		// Cache rule ancestor sets for this alias computation
		const ancestorCache = new Map<string, Set<string>>();
		const getAncestors = (canonicalRuleId: string): Set<string> => {
			let set = ancestorCache.get(canonicalRuleId);
			if (!set) {
				set = this.collectRuleAncestors(canonicalRuleId);
				ancestorCache.set(canonicalRuleId, set);
			}
			return set;
		};

		const activePairKeys: string[] = [];
		const activeObjectivePaths = new Set<string>();
		const activeRuleIds = new Set<string>();

		for (let i = 0; i < entries.length; i++) {
			const entryA = entries[i];
			if (!entryA) continue;
			const ancestorsA = getAncestors(entryA.canonicalRuleId);

			for (let j = i + 1; j < entries.length; j++) {
				const entryB = entries[j];
				if (!entryB) continue;

				if (entryA.canonicalRuleId === entryB.canonicalRuleId) {
					continue;
				}

				const pairKey = makeAbstractionPairKey(
					normalizedAlias,
					entryA.objectivePath,
					entryB.objectivePath,
				);
				if (this.dismissedPairs.has(pairKey)) {
					continue;
				}

				const ancestorsB = getAncestors(entryB.canonicalRuleId);
				if (hasCommonElement(ancestorsA, ancestorsB)) {
					// Condition 1 fulfilled: both rules already share a common ancestor
					continue;
				}

				activePairKeys.push(pairKey);
				activeObjectivePaths.add(entryA.objectivePath);
				activeObjectivePaths.add(entryB.objectivePath);
				activeRuleIds.add(entryA.canonicalRuleId);
				activeRuleIds.add(entryB.canonicalRuleId);
			}
		}

		if (activePairKeys.length === 0) {
			this.abstractionsMap.delete(normalizedAlias);
			return;
		}

		const objectives: AbstractionObjectiveRef[] = [];
		let displayAlias = normalizedAlias;
		let pickedDisplay = false;

		for (const entry of entries) {
			if (!activeObjectivePaths.has(entry.objectivePath)) {
				continue;
			}
			objectives.push({
				objectivePath: entry.objectivePath,
				rulesId: entry.rulesId,
			});

			if (!pickedDisplay) {
				const idx = entry.normalizedAliases.indexOf(normalizedAlias);
				const original = idx >= 0 ? entry.conceptAliases[idx] : undefined;
				if (original !== undefined) {
					displayAlias = original;
					pickedDisplay = true;
				}
			}
		}

		this.abstractionsMap.set(normalizedAlias, {
			normalizedAlias,
			conceptAlias: displayAlias,
			objectives,
			ruleIds: [...activeRuleIds],
			pairKeys: activePairKeys,
		});
	}

	/**
	 * Cycle-safe BFS upward from a rule file through its `parents` links.
	 * Includes `canonicalRuleId` itself so parent-child rule pairs count as sharing an ancestor.
	 */
	private collectRuleAncestors(canonicalRuleId: string): Set<string> {
		const ancestors = new Set<string>();
		const queue: string[] = [canonicalRuleId];

		while (queue.length > 0) {
			const current = queue.shift();
			if (!current || ancestors.has(current)) {
				continue;
			}
			ancestors.add(current);

			const tfile = this.app.vault.getAbstractFileByPath(current);
			if (!(tfile instanceof TFile)) {
				continue;
			}

			try {
				const ruleMd = this.mdp.getRuleFileMetaData(new K_File(tfile));
				for (const parentRef of ruleMd?.parents ?? []) {
					const parentCanonical = this.getCanonicalRuleId(parentRef, current);
					if (!ancestors.has(parentCanonical)) {
						queue.push(parentCanonical);
					}
				}
			} catch {
				continue;
			}
		}

		return ancestors;
	}

	/**
	 * Resolves a canonical rule key for comparison so `rules/physics.md` and `[[physics]]`
	 * are recognized as the same rule when a `RuleIdEngine` is provided.
	 */
	private getCanonicalRuleId(rulesId: string, sourcePath: string): string {
		if (this.ruleIdEngine) {
			const resolved = this.ruleIdEngine.resolveRuleFile(rulesId, sourcePath);
			if (resolved !== null) {
				return resolved.getPath();
			}
		}

		const wikiMatch = /^\[\[([^\]]+)\]\]$/.exec(rulesId.trim());
		const inner = wikiMatch?.[1] ?? rulesId.trim();
		const target = (inner.split('|')[0] ?? '').split('#')[0] ?? '';
		return normalizePath(target.trim()).replace(/\.md$/i, '').toLowerCase();
	}
}

function hasCommonElement(a: Set<string>, b: Set<string>): boolean {
	for (const item of a) {
		if (b.has(item)) {
			return true;
		}
	}
	return false;
}

function normalizeAlias(raw: string): string {
	return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}
