import { App, normalizePath, TFile } from 'obsidian';
import { K_File } from './ObsidianFileHandler';
import { MetaDataParser } from './Parser';

export type QuestionState = 'skip' | 'incomplete' | 'answer';

export interface AppendGuidingQuestionsResult {
	appendedQuestions: string[];
	skippedDuplicates: number;
	unresolvedPaths: string[];
}

export interface AppendRuleCheckListResult {
	appendedRules: string[];
	skippedDuplicates: number;
	unresolvedPaths: string[];
}

export interface PruneGuidingQuestionsResult {
	removedEmptyQuestions: string[];
	keptAnnotatedQuestions: string[];
}

export interface ReloadObjectivePageResult {
	removedQuestions: string[];
	keptAnnotatedQuestions: string[];
	addedQuestions: string[];
	addedRules: string[];
	unresolvedPaths: string[];
	skippedSections: ('guidingQuestions' | 'ruleChecklist')[];
}

const GUIDING_QUESTIONS_HEADING = '## Guiding Questions';
const RULE_CHECKLIST_HEADING = '## Rule Checklist';
const EXPLANATION_BLOCK = '---\nExplanation\n---';
const SKIP_LABEL = 'Skip';
const INCOMPLETE_LABEL = 'Incomplete';
const ANSWER_LABEL = 'Answer';

const SKIPPED_ARCHIVE_REGEX =
	/\n*<details class="kr-skipped-archive">\s*<summary>[^<]*<\/summary>\s*([\s\S]*?)<\/details>\s*$/i;

export class AppendEngine {
	private readonly app: App;
	private readonly mdp: MetaDataParser;

	constructor(app: App, mdp: MetaDataParser = new MetaDataParser(app)) {
		this.app = app;
		this.mdp = mdp;
	}

	/**
	 * Reads all guiding question file paths referenced by `objectiveFile`,
	 * walks each file's `parents` ancestry until hitting no parents (cycle-safe),
	 * deduplicates exact question strings, and appends question headings
	 * with 3 radio-style checkbox options (Skip / Incomplete [default] / Answer).
	 *
	 * - If the Objective has `systemDecomposition` entries, appends the question loop
	 *   under a `### <component>` heading for each component (using `#### <question>`).
	 * - If `systemDecomposition` is empty, appends flat `### <question>` headings.
	 */
	async appendGuidingQuestions(
		objectiveFile: K_File,
		overrideStartingPaths?: string[],
		overrideSystemDecomposition?: string[],
	): Promise<AppendGuidingQuestionsResult> {
		const objMd =
			overrideStartingPaths === undefined || overrideSystemDecomposition === undefined
				? this.mdp.getObjectiveFileMetaData(objectiveFile)
				: null;

		const startingPaths = overrideStartingPaths ?? objMd?.guidingQuestion ?? [];
		const rawComponents = overrideSystemDecomposition ?? objMd?.systemDecomposition ?? [];
		const components = deduplicateStrings(rawComponents);

		if (startingPaths.length === 0) {
			return { appendedQuestions: [], skippedDuplicates: 0, unresolvedPaths: [] };
		}

		const { questions, unresolvedPaths } = this.collectAncestryQuestions(
			startingPaths,
			objectiveFile.getPath(),
		);

		if (questions.length === 0) {
			return { appendedQuestions: [], skippedDuplicates: 0, unresolvedPaths };
		}

		const appendedQuestions: string[] = [];
		let skippedDuplicates = 0;

		await this.app.vault.process(objectiveFile.getfileObj(), (content) => {
			// Mode A: No system decomposition -> flat `### <question>` layout
			if (components.length === 0) {
				const existingHeadings = extractExistingFlatQuestions(content);
				const newQuestions: string[] = [];

				for (const question of questions) {
					if (existingHeadings.has(question)) {
						skippedDuplicates++;
					} else {
						newQuestions.push(question);
					}
				}

				if (newQuestions.length === 0) {
					return content;
				}

				appendedQuestions.push(...newQuestions);
				const formattedBlocks = newQuestions
					.map((q) => formatQuestionBlock(q, 3))
					.join('\n\n');

				return insertUnderGuidingQuestions(content, formattedBlocks);
			}

			// Mode B: Per-component loop -> `### <component>` with `#### <question>` blocks
			const existingByComponent = extractExistingComponentQuestions(content);
			let updatedContent = content;

			for (const component of components) {
				const existingForComponent = existingByComponent.get(component) ?? new Set<string>();
				const missingForComponent: string[] = [];

				for (const question of questions) {
					if (existingForComponent.has(question)) {
						skippedDuplicates++;
					} else {
						missingForComponent.push(question);
					}
				}

				if (missingForComponent.length === 0) {
					continue;
				}

				appendedQuestions.push(...missingForComponent.map((q) => `[${component}] ${q}`));
				const formattedQuestions = missingForComponent
					.map((q) => formatQuestionBlock(q, 4))
					.join('\n\n');

				if (hasComponentHeading(updatedContent, component)) {
					updatedContent = insertUnderComponentHeading(
						updatedContent,
						component,
						formattedQuestions,
					);
				} else {
					const componentSection = `### ${component}\n\n${formattedQuestions}`;
					updatedContent = insertUnderGuidingQuestions(updatedContent, componentSection);
				}
			}

			return updatedContent;
		});

		return { appendedQuestions, skippedDuplicates, unresolvedPaths };
	}

	/**
	 * Walks the Objective's `rulesId` file and its full `parents` ancestry (cycle-safe),
	 * deduplicates exact rules, and appends them as checkboxes under `## Rule Checklist`
	 * followed by a `---\nExplanation\n---` section.
	 */
	async appendRuleCheckList(
		objectiveFile: K_File,
		overrideRuleId?: string,
	): Promise<AppendRuleCheckListResult> {
		const startingRule =
			overrideRuleId ??
			this.mdp.getObjectiveFileMetaData(objectiveFile)?.rulesId;

		if (!startingRule) {
			return { appendedRules: [], skippedDuplicates: 0, unresolvedPaths: [] };
		}

		const { rules, unresolvedPaths } = this.collectAncestryRules(
			[startingRule],
			objectiveFile.getPath(),
		);

		if (rules.length === 0) {
			return { appendedRules: [], skippedDuplicates: 0, unresolvedPaths };
		}

		const appendedRules: string[] = [];
		let skippedDuplicates = 0;

		await this.app.vault.process(objectiveFile.getfileObj(), (content) => {
			const existingRules = extractExistingRuleItems(content);
			const newRules: string[] = [];

			for (const rule of rules) {
				if (existingRules.has(rule)) {
					skippedDuplicates++;
				} else {
					newRules.push(rule);
				}
			}

			if (newRules.length === 0) {
				return content;
			}

			appendedRules.push(...newRules);
			const formattedRules = newRules.map((rule) => `- [ ] ${rule}`).join('\n');

			const trimmedEnd = content.trimEnd();
			const hasSectionHeading = /^## Rule Checklist\s*$/m.test(trimmedEnd);

			if (hasSectionHeading) {
				const explanationRegex = /^---\r?\nExplanation\r?\n---/m;
				const explanationMatch = explanationRegex.exec(trimmedEnd);
				if (explanationMatch && explanationMatch.index !== undefined) {
					const before = trimmedEnd.slice(0, explanationMatch.index).trimEnd();
					const after = trimmedEnd.slice(explanationMatch.index);
					return `${before}\n${formattedRules}\n\n${after}\n`;
				}
				return `${trimmedEnd}\n${formattedRules}\n\n${EXPLANATION_BLOCK}\n`;
			}

			const separator = trimmedEnd.length > 0 ? '\n\n' : '';
			return `${trimmedEnd}${separator}${RULE_CHECKLIST_HEADING}\n\n${formattedRules}\n\n${EXPLANATION_BLOCK}\n`;
		});

		return { appendedRules, skippedDuplicates, unresolvedPaths };
	}

	/**
	 * Applies radio-button state to a single question block inside `objectiveFile`:
	 * - Supports both flat (`### <question>`) and per-component (`### <component>` → `#### <question>`).
	 * - Passing `component` ensures only that component's copy of the question is updated.
	 * - `skip`: strikes through the heading and moves the block to the end of its section (or file).
	 * - `incomplete` / `answer`: unstrikes the heading and checks only that option.
	 */
	async applyQuestionState(
		objectiveFile: K_File,
		question: string,
		state: QuestionState,
		component: string | null = null,
	): Promise<boolean> {
		const targetQuestion = stripStrikethrough(question.trim());
		const targetComponent = component?.trim() || null;
		let updated = false;

		await this.app.vault.process(objectiveFile.getfileObj(), (content) => {
			const lines = content.split('\n');
			let currentComponent: string | null = null;
			let startIdx = -1;
			let headingLevel = 3;

			for (let i = 0; i < lines.length; i++) {
				const line = lines[i] ?? '';

				if (/^#{1,2}\s+/.test(line)) {
					currentComponent = null;
					continue;
				}

				const h3Match = /^###\s+(.+?)\s*$/.exec(line);
				if (h3Match && h3Match[1] !== undefined) {
					const h3Text = stripStrikethrough(h3Match[1].trim());
					if (targetComponent === null && h3Text === targetQuestion) {
						startIdx = i;
						headingLevel = 3;
						break;
					}
					currentComponent = h3Text;
					continue;
				}

				const h4Match = /^####\s+(.+?)\s*$/.exec(line);
				if (h4Match && h4Match[1] !== undefined) {
					const h4Text = stripStrikethrough(h4Match[1].trim());
					const componentMatches =
						targetComponent === null || currentComponent === targetComponent;
					if (componentMatches && h4Text === targetQuestion) {
						startIdx = i;
						headingLevel = 4;
						break;
					}
				}
			}

			if (startIdx === -1) {
				return content;
			}

			// Find end of this question block (next heading at same or higher level, or archive tag)
			let endIdx = lines.length;
			const stopRegex = headingLevel === 4 ? /^#{1,4}\s+/ : /^#{1,3}\s+/;
			for (let i = startIdx + 1; i < lines.length; i++) {
				const line = lines[i] ?? '';
				if (stopRegex.test(line) || /^<details class="kr-skipped-archive">/i.test(line)) {
					endIdx = i;
					break;
				}
			}

			const blockLines = lines.slice(startIdx, endIdx);
			const hashes = '#'.repeat(headingLevel);

			blockLines[0] =
				state === 'skip'
					? `${hashes} ~~${targetQuestion}~~`
					: `${hashes} ${targetQuestion}`;

			for (let i = 1; i < blockLines.length; i++) {
				const line = blockLines[i] ?? '';
				if (/^-\s*\[[ xX]\]\s*Skip\s*$/.test(line)) {
					blockLines[i] = `- [${state === 'skip' ? 'x' : ' '}] ${SKIP_LABEL}`;
				} else if (/^-\s*\[[ xX]\]\s*Incomplete\s*$/.test(line)) {
					blockLines[i] = `- [${state === 'incomplete' ? 'x' : ' '}] ${INCOMPLETE_LABEL}`;
				} else if (/^-\s*\[[ xX]\]\s*Answer\s*$/.test(line)) {
					blockLines[i] = `- [${state === 'answer' ? 'x' : ' '}] ${ANSWER_LABEL}`;
				}
			}

			updated = true;

			if (state === 'skip') {
				const remaining = [...lines.slice(0, startIdx), ...lines.slice(endIdx)];
				const blockText = blockLines.join('\n').trimEnd();

				// For component-scoped `####` blocks, move to the end of its own `### <component>` section
				if (headingLevel === 4) {
					let sectionEndIdx = remaining.length;
					for (let i = startIdx; i < remaining.length; i++) {
						const line = remaining[i] ?? '';
						if (/^#{1,3}\s+/.test(line) || /^<details class="kr-skipped-archive">/i.test(line)) {
							sectionEndIdx = i;
							break;
						}
					}

					const before = remaining.slice(0, sectionEndIdx).join('\n').trimEnd();
					const after = remaining.slice(sectionEndIdx).join('\n').trimStart();
					return after.length > 0
						? `${before}\n\n${blockText}\n\n${after}`
						: `${before}\n\n${blockText}\n`;
				}

				const trimmedRemaining = remaining.join('\n').trimEnd();
				return `${trimmedRemaining}\n\n${blockText}\n`;
			}

			const nextLines = [...lines.slice(0, startIdx), ...blockLines, ...lines.slice(endIdx)];
			return nextLines.join('\n');
		});

		return updated;
	}

	/** Counts how many questions in `objectiveFile` are currently marked `[x] Incomplete`. */
	async countIncompleteQuestions(objectiveFile: K_File): Promise<number> {
		const content = await this.app.vault.cachedRead(objectiveFile.getfileObj());
		const matches = content.match(/^-\s*\[[xX]\]\s*Incomplete\s*$/gm);
		return matches ? matches.length : 0;
	}

	/**
	 * Moves all `### ~~...~~` or `#### ~~...~~` skipped question blocks into a collapsed
	 * `<details class="kr-skipped-archive">` block at the end of the file so the note stays clean
	 * while remaining 100% reversible (pure File over App).
	 */
	async archiveSkippedQuestions(objectiveFile: K_File): Promise<number> {
		let archivedCount = 0;

		await this.app.vault.process(objectiveFile.getfileObj(), (content) => {
			const existingArchiveMatch = SKIPPED_ARCHIVE_REGEX.exec(content);
			const bodyWithoutArchive = existingArchiveMatch
				? content.slice(0, existingArchiveMatch.index)
				: content;
			const existingArchivedText = existingArchiveMatch?.[1]?.trim() ?? '';

			const lines = bodyWithoutArchive.split('\n');
			const keptLines: string[] = [];
			const newlySkippedBlocks: string[] = [];

			let i = 0;
			while (i < lines.length) {
				const line = lines[i] ?? '';
				const headingMatch = /^(#{3,4})\s+~~(.+?)~~\s*$/.exec(line);
				if (!headingMatch || headingMatch[1] === undefined) {
					keptLines.push(line);
					i++;
					continue;
				}

				const level = headingMatch[1].length;
				const stopRegex = level === 4 ? /^#{1,4}\s+/ : /^#{1,3}\s+/;
				let endIdx = lines.length;
				for (let j = i + 1; j < lines.length; j++) {
					const nextLine = lines[j] ?? '';
					if (stopRegex.test(nextLine)) {
						endIdx = j;
						break;
					}
				}

				const blockLines = lines.slice(i, endIdx);
				const isSkippedBlock = blockLines.some((l) => /^-\s*\[[xX]\]\s*Skip\s*$/.test(l));

				if (isSkippedBlock) {
					newlySkippedBlocks.push(blockLines.join('\n').trimEnd());
					archivedCount++;
					while (keptLines.length > 0 && (keptLines[keptLines.length - 1] ?? '').trim() === '') {
						keptLines.pop();
					}
				} else {
					keptLines.push(...blockLines);
				}

				i = endIdx;
			}

			if (newlySkippedBlocks.length === 0) {
				return content;
			}

			const combinedArchived = [existingArchivedText, ...newlySkippedBlocks]
				.filter((s) => s.length > 0)
				.join('\n\n');
			const totalSkipped = (combinedArchived.match(/^#{3,4}\s+~~/gm) ?? []).length;
			const archiveBlock = `<details class="kr-skipped-archive">\n<summary>Skipped questions (${totalSkipped})</summary>\n\n${combinedArchived}\n\n</details>`;

			return `${keptLines.join('\n').trimEnd()}\n\n${archiveBlock}\n`;
		});

		return archivedCount;
	}

	/** Counts visible skipped blocks vs hidden skipped blocks archived in `<details>`. */
	async getSkippedCounts(
		objectiveFile: K_File,
	): Promise<{ visibleSkipped: number; hiddenSkipped: number }> {
		const content = await this.app.vault.cachedRead(objectiveFile.getfileObj());
		const match = SKIPPED_ARCHIVE_REGEX.exec(content);
		const bodyWithoutArchive = match ? content.slice(0, match.index) : content;
		const archivedText = match?.[1] ?? '';

		const visibleSkipped = (bodyWithoutArchive.match(/^#{3,4}\s+~~.+?~~\s*$/gm) ?? []).length;
		const hiddenSkipped = (archivedText.match(/^#{3,4}\s+~~.+?~~\s*$/gm) ?? []).length;

		return { visibleSkipped, hiddenSkipped };
	}

	/**
	 * Restores any skipped question blocks previously hidden inside
	 * `<details class="kr-skipped-archive">` back into the end of the note.
	 */
	async restoreSkippedQuestions(objectiveFile: K_File): Promise<number> {
		let restoredCount = 0;

		await this.app.vault.process(objectiveFile.getfileObj(), (content) => {
			const match = SKIPPED_ARCHIVE_REGEX.exec(content);
			if (!match || match[1] === undefined) {
				return content;
			}

			const archivedBody = match[1].trim();
			restoredCount = (archivedBody.match(/^#{3,4}\s+~~.+?~~\s*$/gm) ?? []).length;
			const before = content.slice(0, match.index).trimEnd();

			if (archivedBody.length === 0) {
				return `${before}\n`;
			}

			return `${before}\n\n${archivedBody}\n`;
		});

		return restoredCount;
	}

	/**
	 * Collects unique questions across `startingPaths` and their full `parents` ancestry.
	 * Exposed so UI modals can preview or prune orphaned questions safely.
	 */
	getAncestryQuestions(startingPaths: string[], sourcePath: string): string[] {
		return this.collectAncestryQuestions(startingPaths, sourcePath).questions;
	}

	/**
	 * Inspects question blocks (`###` or `####`) inside `objectiveFile` that are no longer in `allowedQuestions`.
	 * - Empty & unanswered blocks (no text beyond Skip/Incomplete/Answer checkboxes, not marked Answer)
	 *   are removed when `dryRun` is `false`.
	 * - Blocks with user notes/answers or marked `[x] Answer` are always preserved.
	 */
	async pruneGuidingQuestions(
		objectiveFile: K_File,
		allowedQuestions: Set<string>,
		dryRun = false,
	): Promise<PruneGuidingQuestionsResult> {
		const removedEmptyQuestions: string[] = [];
		const keptAnnotatedQuestions: string[] = [];

		const analyze = (content: string): string => {
			const lines = content.split('\n');
			const outLines: string[] = [];

			let i = 0;
			while (i < lines.length) {
				const line = lines[i] ?? '';
				const headingMatch = /^(#{3,4})\s+(.+?)\s*$/.exec(line);
				if (!headingMatch || headingMatch[1] === undefined || headingMatch[2] === undefined) {
					outLines.push(line);
					i++;
					continue;
				}

				const question = stripStrikethrough(headingMatch[2].trim());
				// Stop at level 1-4 so a `### <component>` heading never swallows its `####` children
				const stopRegex = /^#{1,4}\s+/;

				let endIdx = lines.length;
				for (let j = i + 1; j < lines.length; j++) {
					const nextLine = lines[j] ?? '';
					if (stopRegex.test(nextLine)) {
						endIdx = j;
						break;
					}
				}

				const blockLines = lines.slice(i, endIdx);
				let hasOptionLine = false;
				let isAnswered = false;
				let hasExtraContent = false;

				for (let j = 1; j < blockLines.length; j++) {
					const blockLine = blockLines[j] ?? '';
					if (/^-\s*\[[ xX]\]\s*Answer\s*$/.test(blockLine)) {
						hasOptionLine = true;
						if (/^-\s*\[[xX]\]/.test(blockLine)) {
							isAnswered = true;
						}
					} else if (/^-\s*\[[ xX]\]\s*(Skip|Incomplete)\s*$/.test(blockLine)) {
						hasOptionLine = true;
					} else if (blockLine.trim().length > 0) {
						hasExtraContent = true;
					}
				}

				if (hasOptionLine && !allowedQuestions.has(question)) {
					if (!isAnswered && !hasExtraContent) {
						removedEmptyQuestions.push(question);
						while (outLines.length > 0 && (outLines[outLines.length - 1] ?? '').trim() === '') {
							outLines.pop();
						}
						i = endIdx;
						continue;
					} else {
						keptAnnotatedQuestions.push(question);
					}
				}

				outLines.push(...blockLines);
				i = endIdx;
			}

			return `${outLines.join('\n').trimEnd()}\n`;
		};

		if (dryRun) {
			const content = await this.app.vault.cachedRead(objectiveFile.getfileObj());
			analyze(content);
		} else {
			await this.app.vault.process(objectiveFile.getfileObj(), (content) => {
				const next = analyze(content);
				return removedEmptyQuestions.length > 0 ? next : content;
			});
		}

		return { removedEmptyQuestions, keptAnnotatedQuestions };
	}

	/**
	 * Reloads a single Objective page's Guiding Questions and Rule Checklist:
	 * 1. Keeps all existing content, answers, and notes intact.
	 * 2. Removes empty/unanswered (including empty `[x] Incomplete`) question blocks
	 *    that are no longer present in the linked Guiding Question ancestry.
	 * 3. Appends any newly added guiding questions and newly added `systemDecomposition` components.
	 * 4. Appends any newly added rules to `## Rule Checklist` above the Explanation block.
	 */
	async reloadObjectivePage(objectiveFile: K_File): Promise<ReloadObjectivePageResult> {
		const objMd = this.mdp.getObjectiveFileMetaData(objectiveFile);
		if (objMd === null) {
			return {
				removedQuestions: [],
				keptAnnotatedQuestions: [],
				addedQuestions: [],
				addedRules: [],
				unresolvedPaths: [],
				skippedSections: [],
			};
		}

		const skippedSections: ('guidingQuestions' | 'ruleChecklist')[] = [];
		let removedQuestions: string[] = [];
		let keptAnnotatedQuestions: string[] = [];
		let addedQuestions: string[] = [];
		let addedRules: string[] = [];
		const unresolvedPaths: string[] = [];

		if (objMd.appendGuidingQuestions) {
			const gqPaths = objMd.guidingQuestion ?? [];
			const components = objMd.systemDecomposition ?? [];

			const allowedQuestions = new Set<string>(
				gqPaths.length > 0
					? this.getAncestryQuestions(gqPaths, objectiveFile.getPath())
					: [],
			);

			const pruned = await this.pruneGuidingQuestions(
				objectiveFile,
				allowedQuestions,
				false,
			);
			removedQuestions = pruned.removedEmptyQuestions;
			keptAnnotatedQuestions = pruned.keptAnnotatedQuestions;

			const gqResult = await this.appendGuidingQuestions(
				objectiveFile,
				gqPaths,
				components,
			);
			addedQuestions = gqResult.appendedQuestions;
			unresolvedPaths.push(...gqResult.unresolvedPaths);
		} else {
			skippedSections.push('guidingQuestions');
		}

		if (objMd.appendRuleChecklist) {
			const ruleResult = await this.appendRuleCheckList(
				objectiveFile,
				objMd.rulesId,
			);
			addedRules = ruleResult.appendedRules;
			unresolvedPaths.push(...ruleResult.unresolvedPaths);
		} else {
			skippedSections.push('ruleChecklist');
		}

		return {
			removedQuestions,
			keptAnnotatedQuestions,
			addedQuestions,
			addedRules,
			unresolvedPaths: [...new Set(unresolvedPaths)],
			skippedSections,
		};
	}

	/** Cycle-safe BFS over guiding question files and their `parents` chains. */
	private collectAncestryQuestions(
		startingPaths: string[],
		sourcePath: string,
	): { questions: string[]; unresolvedPaths: string[] } {
		const queue: string[] = [...startingPaths];
		const visitedPaths = new Set<string>();
		const uniqueQuestions = new Set<string>();
		const unresolvedPaths: string[] = [];

		while (queue.length > 0) {
			const rawRef = queue.shift();
			if (rawRef === undefined) {
				continue;
			}

			const resolved = this.resolveVaultFile(rawRef, sourcePath);
			if (resolved === null) {
				unresolvedPaths.push(rawRef);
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

		return {
			questions: [...uniqueQuestions],
			unresolvedPaths,
		};
	}

	/** Cycle-safe BFS over rule files and their `parents` chains. */
	private collectAncestryRules(
		startingPaths: string[],
		sourcePath: string,
	): { rules: string[]; unresolvedPaths: string[] } {
		const queue: string[] = [...startingPaths];
		const visitedPaths = new Set<string>();
		const uniqueRules = new Set<string>();
		const unresolvedPaths: string[] = [];

		while (queue.length > 0) {
			const rawRef = queue.shift();
			if (rawRef === undefined) {
				continue;
			}

			const resolved = this.resolveVaultFile(rawRef, sourcePath);
			if (resolved === null) {
				unresolvedPaths.push(rawRef);
				continue;
			}

			const resolvedPath = resolved.getPath();
			if (visitedPaths.has(resolvedPath)) {
				continue;
			}
			visitedPaths.add(resolvedPath);

			const ruleMd = this.mdp.getRuleFileMetaData(resolved);
			if (ruleMd === null) {
				continue;
			}

			for (const rule of ruleMd.rule_list) {
				const trimmed = rule.trim();
				if (trimmed.length > 0) {
					uniqueRules.add(trimmed);
				}
			}

			for (const parentRef of ruleMd.parents ?? []) {
				queue.push(parentRef);
			}
		}

		return {
			rules: [...uniqueRules],
			unresolvedPaths,
		};
	}

	/** Resolves either a plain vault path or an Obsidian `[[wikilink]]` to a `K_File`. */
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

function deduplicateStrings(items: string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const raw of items) {
		const trimmed = raw.trim();
		if (trimmed.length > 0 && !seen.has(trimmed)) {
			seen.add(trimmed);
			result.push(trimmed);
		}
	}
	return result;
}

function formatQuestionBlock(question: string, headingLevel: 3 | 4): string {
	const hashes = '#'.repeat(headingLevel);
	return [
		`${hashes} ${question}`,
		`- [ ] ${SKIP_LABEL}`,
		`- [x] ${INCOMPLETE_LABEL}`,
		`- [ ] ${ANSWER_LABEL}`,
	].join('\n');
}

function insertUnderGuidingQuestions(content: string, blockToInsert: string): string {
	const trimmedEnd = content.trimEnd();
	const hasSectionHeading = /^## Guiding Questions\s*$/m.test(trimmedEnd);

	if (hasSectionHeading) {
		// Insert before `## Rule Checklist` if it already comes after Guiding Questions
		const ruleMatch = /^## Rule Checklist\s*$/m.exec(trimmedEnd);
		const gqMatch = /^## Guiding Questions\s*$/m.exec(trimmedEnd);
		if (
			ruleMatch &&
			gqMatch &&
			ruleMatch.index !== undefined &&
			gqMatch.index !== undefined &&
			ruleMatch.index > gqMatch.index
		) {
			const before = trimmedEnd.slice(0, ruleMatch.index).trimEnd();
			const after = trimmedEnd.slice(ruleMatch.index);
			return `${before}\n\n${blockToInsert}\n\n${after}\n`;
		}
		return `${trimmedEnd}\n\n${blockToInsert}\n`;
	}

	const separator = trimmedEnd.length > 0 ? '\n\n' : '';
	return `${trimmedEnd}${separator}${GUIDING_QUESTIONS_HEADING}\n\n${blockToInsert}\n`;
}

function hasComponentHeading(content: string, component: string): boolean {
	const lines = content.split('\n');
	return lines.some((line) => {
		const m = /^###\s+(.+?)\s*$/.exec(line);
		return m?.[1]?.trim() === component;
	});
}

function insertUnderComponentHeading(
	content: string,
	component: string,
	formattedQuestions: string,
): string {
	const lines = content.split('\n');
	const startIdx = lines.findIndex((line) => {
		const m = /^###\s+(.+?)\s*$/.exec(line);
		return m?.[1]?.trim() === component;
	});

	if (startIdx === -1) {
		return insertUnderGuidingQuestions(content, `### ${component}\n\n${formattedQuestions}`);
	}

	let endIdx = lines.length;
	for (let i = startIdx + 1; i < lines.length; i++) {
		const line = lines[i] ?? '';
		if (/^#{1,3}\s+/.test(line) || /^<details class="kr-skipped-archive">/i.test(line)) {
			endIdx = i;
			break;
		}
	}

	const before = lines.slice(0, endIdx).join('\n').trimEnd();
	const after = lines.slice(endIdx).join('\n').trimStart();
	return after.length > 0
		? `${before}\n\n${formattedQuestions}\n\n${after}`
		: `${before}\n\n${formattedQuestions}\n`;
}

function extractExistingFlatQuestions(content: string): Set<string> {
	const headings = new Set<string>();
	const regex = /^###\s+(.+?)\s*$/gm;
	let match: RegExpExecArray | null = regex.exec(content);

	while (match !== null) {
		const text = match[1];
		if (text !== undefined) {
			headings.add(stripStrikethrough(text.trim()));
		}
		match = regex.exec(content);
	}

	return headings;
}

function extractExistingComponentQuestions(content: string): Map<string, Set<string>> {
	const map = new Map<string, Set<string>>();
	const lines = content.split('\n');
	let currentComponent: string | null = null;

	for (const line of lines) {
		if (/^#{1,2}\s+/.test(line)) {
			currentComponent = null;
			continue;
		}

		const h3Match = /^###\s+(.+?)\s*$/.exec(line);
		if (h3Match && h3Match[1] !== undefined) {
			currentComponent = stripStrikethrough(h3Match[1].trim());
			if (!map.has(currentComponent)) {
				map.set(currentComponent, new Set<string>());
			}
			continue;
		}

		const h4Match = /^####\s+(.+?)\s*$/.exec(line);
		if (h4Match && h4Match[1] !== undefined && currentComponent !== null) {
			map.get(currentComponent)?.add(stripStrikethrough(h4Match[1].trim()));
		}
	}

	return map;
}

function stripStrikethrough(text: string): string {
	const match = /^~~(.+)~~$/.exec(text);
	return match?.[1]?.trim() ?? text;
}

function extractExistingRuleItems(content: string): Set<string> {
	const rules = new Set<string>();
	const sectionMatch = /^## Rule Checklist\s*$/m.exec(content);
	if (!sectionMatch || sectionMatch.index === undefined) {
		return rules;
	}

	const afterHeading = content.slice(sectionMatch.index + sectionMatch[0].length);
	const stopMatch = /^(?:#{1,2}\s+|---\r?\nExplanation\r?\n---)/m.exec(afterHeading);
	const sectionBody =
		stopMatch && stopMatch.index !== undefined
			? afterHeading.slice(0, stopMatch.index)
			: afterHeading;

	const checkboxRegex = /^-\s*\[[ xX]\]\s+(.+?)\s*$/gm;
	let match: RegExpExecArray | null = checkboxRegex.exec(sectionBody);

	while (match !== null) {
		const text = match[1];
		if (text !== undefined) {
			rules.add(text.trim());
		}
		match = checkboxRegex.exec(sectionBody);
	}

	return rules;
}
