import { MarkdownPostProcessorContext } from 'obsidian';
import type KnowledgeRevampPlugin from '../../main';
import { KR_FOLDERS } from '../constants';
import type { QuestionState } from '../AppendEngine';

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

interface RadioContext {
	state: QuestionState;
	question: string;
	component: string | null;
}

/**
 * Finds the `QuestionState`, owning question heading (`###` flat or `####` per-component),
 * and owning `### <component>` heading (when inside a system decomposition block).
 */
function findRadioContext(checkbox: HTMLInputElement): RadioContext | null {
	// Case 1: Reading View (`li.task-list-item`)
	const li = checkbox.closest('li.task-list-item');
	if (li) {
		const state = parseOptionState(li.textContent ?? '');
		if (!state) {
			return null;
		}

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

	// Case 2: Live Preview / Source Mode (`.HyperMD-task-line.cm-line`)
	const cmLine = checkbox.closest('.cm-line');
	if (cmLine && cmLine.classList.contains('HyperMD-task-line')) {
		const rawLineText = (cmLine.textContent ?? '').replace(/^-\s*\[[ xX]\]\s*/, '');
		const state = parseOptionState(rawLineText);
		if (!state) {
			return null;
		}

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

/**
 * Registers:
 * 1. A capture-phase click handler so clicking `Skip`, `Incomplete`, or `Answer`
 *    inside any Objective note behaves like a true radio button (Reading View & Live Preview).
 * 2. A Markdown post-processor tagging those 3 items with `.kr-radio-option` in Reading View.
 */
export function registerGuidingQuestionRadios(plugin: KnowledgeRevampPlugin): void {
	plugin.registerDomEvent(
		document,
		'click',
		(evt: MouseEvent) => {
			const target = evt.target;
			if (!(target instanceof HTMLInputElement)) {
				return;
			}
			if (target.type !== 'checkbox' || !target.classList.contains('task-list-item-checkbox')) {
				return;
			}

			const activeObjective = plugin.getActiveFileInFolder(KR_FOLDERS.objective);
			if (!activeObjective) {
				return;
			}

			const ctx = findRadioContext(target);
			if (!ctx) {
				return;
			}

			evt.preventDefault();
			evt.stopPropagation();

			void (async () => {
				const updated = await plugin.appendEngine.applyQuestionState(
					activeObjective,
					ctx.question,
					ctx.state,
					ctx.component,
				);
				if (updated) {
					await plugin.incompleteEngine.mapObjectiveByFile(activeObjective);
					plugin.refreshSidebar();
					await plugin.updateSkippedStatusBar();
				}
			})();
		},
		{ capture: true },
	);

	plugin.registerMarkdownPostProcessor(
		(el: HTMLElement, _ctx: MarkdownPostProcessorContext) => {
			const items = el.querySelectorAll('li.task-list-item');
			items.forEach((item) => {
				const state = parseOptionState(item.textContent ?? '');
				if (state) {
					item.classList.add('kr-radio-option');
				}
			});
		},
	);
}
