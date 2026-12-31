import {
	MarkdownPostProcessorContext,
	TFile,
	editorInfoField,
	editorLivePreviewField,
} from 'obsidian';
import { EditorState, RangeSetBuilder, StateField } from '@codemirror/state';
import {
	Decoration,
	DecorationSet,
	EditorView,
	WidgetType,
} from '@codemirror/view';
import type KnowledgeRevampPlugin from '../../main';
import { K_File } from '../ObsidianFileHandler';
import { KR_FOLDERS, isInFolder } from '../constants';
import type { QuestionState } from '../AppendEngine';

type RadioGroupStatus = 'incomplete' | 'answered' | 'skipped' | 'unanswered';

const SKIP_LINE_RE = /^-\s*\[([ xX])\]\s*Skip\s*$/;
const INCOMPLETE_LINE_RE = /^-\s*\[([ xX])\]\s*Incomplete\s*$/;
const ANSWER_LINE_RE = /^-\s*\[([ xX])\]\s*Answer\s*$/;

function parseOptionState(rawText: string): QuestionState | null {
	const cleaned = rawText.replace(/\u200B/g, '').trim().toLowerCase();
	if (cleaned === 'skip') return 'skip';
	if (cleaned === 'incomplete') return 'incomplete';
	if (cleaned === 'answer') return 'answer';
	return null;
}

function cleanHeadingText(raw: string): string {
	return raw
		.replace(/^#{1,6}\s+/, '')
		.replace(/^~~(.+)~~$/, '$1')
		.trim();
}

function getGroupStatus(
	skipChecked: boolean,
	incompleteChecked: boolean,
	answerChecked: boolean,
): RadioGroupStatus {
	if (skipChecked) return 'skipped';
	if (answerChecked) return 'answered';
	if (incompleteChecked) return 'incomplete';
	return 'unanswered';
}

function getActiveState(status: RadioGroupStatus): QuestionState | null {
	if (status === 'skipped') return 'skip';
	if (status === 'answered') return 'answer';
	if (status === 'incomplete') return 'incomplete';
	return null;
}

interface RadioContext {
	state: QuestionState;
	question: string;
	component: string | null;
}

/** Finds owning heading & optional component for a clicked checkbox in Reading View / Source Mode. */
function findRadioContext(checkbox: HTMLInputElement): RadioContext | null {
	const li = checkbox.closest('li.task-list-item');
	if (li) {
		const state = parseOptionState(li.textContent ?? '');
		if (!state) return null;

		const listEl = li.closest('ul');
		let sibling = listEl?.previousElementSibling ?? null;
		let question: string | null = null;
		let component: string | null = null;
		let foundLevel = 0;

		while (sibling) {
			const h4 = sibling.tagName === 'H4' ? sibling : sibling.querySelector('h4');
			const h3 = sibling.tagName === 'H3' ? sibling : sibling.querySelector('h3');

			if (question === null && h4) {
				question = cleanHeadingText(h4.textContent ?? '');
				foundLevel = 4;
			} else if (h3) {
				const h3Text = cleanHeadingText(h3.textContent ?? '');
				if (question === null) {
					return h3Text ? { state, question: h3Text, component: null } : null;
				}
				if (foundLevel === 4) {
					component = h3Text || null;
					break;
				}
			} else if (sibling.tagName === 'H1' || sibling.tagName === 'H2') {
				break;
			}

			sibling = sibling.previousElementSibling;
		}

		return question ? { state, question, component } : null;
	}

	// Fallback for Source Mode (`.HyperMD-task-line`)
	const cmLine = checkbox.closest('.cm-line');
	if (cmLine && cmLine.classList.contains('HyperMD-task-line')) {
		const rawLineText = (cmLine.textContent ?? '').replace(/^-\s*\[[ xX]\]\s*/, '');
		const state = parseOptionState(rawLineText);
		if (!state) return null;

		let prev = cmLine.previousElementSibling;
		let question: string | null = null;
		let component: string | null = null;
		let foundLevel = 0;

		while (prev) {
			if (question === null && prev.classList.contains('HyperMD-header-4')) {
				question = cleanHeadingText(prev.textContent ?? '');
				foundLevel = 4;
			} else if (prev.classList.contains('HyperMD-header-3')) {
				const h3Text = cleanHeadingText(prev.textContent ?? '');
				if (question === null) {
					return h3Text ? { state, question: h3Text, component: null } : null;
				}
				if (foundLevel === 4) {
					component = h3Text || null;
					break;
				}
			} else if (
				prev.classList.contains('HyperMD-header-1') ||
				prev.classList.contains('HyperMD-header-2')
			) {
				break;
			}
			prev = prev.previousElementSibling;
		}

		return question ? { state, question, component } : null;
	}

	return null;
}

async function applyRadioSelection(
	plugin: KnowledgeRevampPlugin,
	file: TFile,
	question: string,
	state: QuestionState,
	component: string | null,
	groupEl?: HTMLElement | null,
): Promise<void> {
	// Play smooth fade transition before rewriting the file when hiding in Simple view
	const willFadeAway =
		document.body.classList.contains('kr-simplified-view') &&
		(state === 'answer' || state === 'skip');

	if (groupEl) {
		groupEl.classList.remove('is-incomplete', 'is-answered', 'is-skipped', 'is-unanswered');
		if (state === 'answer') groupEl.classList.add('is-answered');
		else if (state === 'skip') groupEl.classList.add('is-skipped');
		else groupEl.classList.add('is-incomplete');

		if (willFadeAway) {
			groupEl.classList.add('is-fading-out');
			await new Promise<void>((resolve) => window.setTimeout(resolve, 420));
		}
	}

	const kFile = new K_File(file);
	const updated = await plugin.appendEngine.applyQuestionState(
		kFile,
		question,
		state,
		component,
	);
	if (updated) {
		await plugin.incompleteEngine.mapObjectiveByFile(kFile);
		plugin.refreshSidebar();
		await plugin.updateSkippedStatusBar();
	}
}

/**
 * Registers:
 * 1. Capture-phase click handler for Reading View & Source Mode checkboxes.
 * 2. Markdown post-processor turning the 3 `Skip / Incomplete / Answer` items into
 *    a compact horizontal pill row (`.kr-radio-group`) with status classes in Reading View.
 */
export function registerGuidingQuestionRadios(plugin: KnowledgeRevampPlugin): void {
	plugin.registerDomEvent(
		document,
		'click',
		(evt: MouseEvent) => {
			const target = evt.target;
			if (!(target instanceof HTMLInputElement)) return;
			if (target.type !== 'checkbox' || !target.classList.contains('task-list-item-checkbox')) {
				return;
			}

			const activeObjective = plugin.getActiveFileInFolder(KR_FOLDERS.objective);
			if (!activeObjective) return;

			const ctx = findRadioContext(target);
			if (!ctx) return;

			evt.preventDefault();
			evt.stopPropagation();

			const groupEl = target.closest<HTMLElement>('ul.kr-radio-group');
			void applyRadioSelection(
				plugin,
				activeObjective.getfileObj(),
				ctx.question,
				ctx.state,
				ctx.component,
				groupEl,
			);
		},
		{ capture: true },
	);

	plugin.registerMarkdownPostProcessor(
		(el: HTMLElement, _ctx: MarkdownPostProcessorContext) => {
			const lists = el.querySelectorAll('ul');
			lists.forEach((ul) => {
				const items = Array.from(ul.querySelectorAll(':scope > li.task-list-item'));
				if (items.length !== 3) return;

				let hasSkip = false;
				let hasIncomplete = false;
				let hasAnswer = false;
				let skipChecked = false;
				let incompleteChecked = false;
				let answerChecked = false;

				for (const item of items) {
					const state = parseOptionState(item.textContent ?? '');
					const checkbox = item.querySelector<HTMLInputElement>('input[type="checkbox"]');
					const isChecked = Boolean(checkbox?.checked);

					if (state === 'skip') {
						hasSkip = true;
						skipChecked = isChecked;
					} else if (state === 'incomplete') {
						hasIncomplete = true;
						incompleteChecked = isChecked;
					} else if (state === 'answer') {
						hasAnswer = true;
						answerChecked = isChecked;
					}
				}

				if (!hasSkip || !hasIncomplete || !hasAnswer) return;

				const status = getGroupStatus(skipChecked, incompleteChecked, answerChecked);
				ul.classList.add('kr-radio-group', `is-${status}`);
				for (const item of items) {
					item.classList.add('kr-radio-option');
				}
			});
		},
	);
}

/* -------------------------------------------------------------------------- */
/* CodeMirror 6 Live Preview horizontal radio row widget                       */
/* -------------------------------------------------------------------------- */

class GuidingQuestionRadioWidget extends WidgetType {
	constructor(
		private readonly plugin: KnowledgeRevampPlugin,
		private readonly file: TFile,
		private readonly question: string,
		private readonly component: string | null,
		private readonly status: RadioGroupStatus,
	) {
		super();
	}

	eq(other: GuidingQuestionRadioWidget): boolean {
		return (
			this.file.path === other.file.path &&
			this.question === other.question &&
			this.component === other.component &&
			this.status === other.status
		);
	}

	toDOM(_view: EditorView): HTMLElement {
		const row = createDiv({
			cls: `kr-radio-group kr-radio-widget is-${this.status}`,
		});

		const activeState = getActiveState(this.status);
		const options: { state: QuestionState; label: string }[] = [
			{ state: 'skip', label: 'Skip' },
			{ state: 'incomplete', label: 'Incomplete' },
			{ state: 'answer', label: 'Answer' },
		];

		for (const opt of options) {
			const pill = row.createEl('button', {
				type: 'button',
				cls: `kr-radio-pill is-opt-${opt.state}${activeState === opt.state ? ' is-selected' : ''}`,
			});
			pill.createSpan({ cls: 'kr-radio-dot' });
			pill.createSpan({ text: opt.label });

			pill.addEventListener('mousedown', (evt) => {
				evt.preventDefault();
				evt.stopPropagation();
			});

			pill.addEventListener('click', (evt) => {
				evt.preventDefault();
				evt.stopPropagation();

				// Update pill selection immediately for snappy feedback
				row.querySelectorAll('.kr-radio-pill').forEach((el) => {
					el.classList.remove('is-selected');
				});
				pill.classList.add('is-selected');

				void applyRadioSelection(
					this.plugin,
					this.file,
					this.question,
					opt.state,
					this.component,
					row,
				);
			});
		}

		return row;
	}

	ignoreEvent(): boolean {
		return true;
	}
}

function buildLivePreviewDecorations(
	plugin: KnowledgeRevampPlugin,
	state: EditorState,
): DecorationSet {
	const isLivePreview = state.field(editorLivePreviewField, false);
	if (!isLivePreview) {
		return Decoration.none;
	}

	const info = state.field(editorInfoField, false);
	const file = info?.file;
	if (!file || !isInFolder(file.path, KR_FOLDERS.objective)) {
		return Decoration.none;
	}

	const doc = state.doc;
	const builder = new RangeSetBuilder<Decoration>();

	let lineNum = 1;
	while (lineNum <= doc.lines - 2) {
		const l1 = doc.line(lineNum);
		const l2 = doc.line(lineNum + 1);
		const l3 = doc.line(lineNum + 2);

		const mSkip = SKIP_LINE_RE.exec(l1.text);
		const mInc = INCOMPLETE_LINE_RE.exec(l2.text);
		const mAns = ANSWER_LINE_RE.exec(l3.text);

		if (mSkip && mInc && mAns) {
			const skipChecked = (mSkip[1] ?? '').toLowerCase() === 'x';
			const incChecked = (mInc[1] ?? '').toLowerCase() === 'x';
			const ansChecked = (mAns[1] ?? '').toLowerCase() === 'x';
			const status = getGroupStatus(skipChecked, incChecked, ansChecked);

			// Scan backward for owning question (`###` or `####`) and component (`###`)
			let question = '';
			let component: string | null = null;
			let foundLevel = 0;

			for (let back = lineNum - 1; back >= 1; back--) {
				const text = doc.line(back).text;
				const h4 = /^####\s+(.+?)\s*$/.exec(text);
				const h3 = /^###\s+(.+?)\s*$/.exec(text);

				if (question === '' && h4?.[1]) {
					question = cleanHeadingText(h4[1]);
					foundLevel = 4;
				} else if (h3?.[1]) {
					const h3Text = cleanHeadingText(h3[1]);
					if (question === '') {
						question = h3Text;
						break;
					}
					if (foundLevel === 4) {
						component = h3Text || null;
						break;
					}
				} else if (/^#{1,2}\s+/.test(text)) {
					break;
				}
			}

			if (question.length > 0) {
				builder.add(
					l1.from,
					l3.to,
					Decoration.replace({
						widget: new GuidingQuestionRadioWidget(
							plugin,
							file,
							question,
							component,
							status,
						),
						block: true,
					}),
				);
				lineNum += 3;
				continue;
			}
		}

		lineNum++;
	}

	return builder.finish();
}

/**
 * CodeMirror 6 extension that collapses the 3 stacked `Skip / Incomplete / Answer` lines
 * into one sleek horizontal pill row inside Live Preview on Objective notes.
 * Source Mode stays 100% untouched.
 */
export function createLivePreviewRadioExtension(
	plugin: KnowledgeRevampPlugin,
): StateField<DecorationSet> {
	return StateField.define<DecorationSet>({
		create(state) {
			return buildLivePreviewDecorations(plugin, state);
		},
		update(decorations, tr) {
			const liveChanged =
				tr.startState.field(editorLivePreviewField, false) !==
				tr.state.field(editorLivePreviewField, false);
			if (tr.docChanged || liveChanged) {
				return buildLivePreviewDecorations(plugin, tr.state);
			}
			return decorations;
		},
		provide(field) {
			return EditorView.decorations.from(field);
		},
	});
}
