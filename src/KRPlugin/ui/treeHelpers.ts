import { App, normalizePath, TFile } from 'obsidian';
import { K_File } from '../ObsidianFileHandler';
import { MetaDataParser } from '../Parser';
import { isInFolder } from '../constants';

/** Converts a vault file path into a quoted-ready Obsidian wikilink (e.g. `[[rules/core]]`). */
export function toWikiLink(filePath: string): string {
	const withoutExt = normalizePath(filePath).replace(/\.md$/i, '');
	return `[[${withoutExt}]]`;
}

/** Sanitizes a filename segment (removes characters invalid on Windows/macOS/Linux). */
export function sanitizeFileNameSegment(raw: string): string {
	return raw
		.trim()
		.replace(/[\\/:*?"<>|]/g, '-')
		.replace(/\s+/g, ' ');
}

/** Formats a note filename (without `.md`) as `id.title`. */
export function formatIdTitleFilename(id: string, title: string): string {
	const cleanId = sanitizeFileNameSegment(id);
	const cleanTitle = sanitizeFileNameSegment(title);
	return cleanTitle.length > 0 ? `${cleanId}.${cleanTitle}` : cleanId;
}

/** Parses a comma-separated input string into a clean `string[]`. */
export function parseCsvList(raw: string): string[] {
	return raw
		.split(',')
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

/** Lists all Markdown files inside a vault folder. */
export function listFolderFiles(app: App, folder: string): TFile[] {
	return app.vault
		.getMarkdownFiles()
		.filter((f) => isInFolder(f.path, folder))
		.sort((a, b) => a.path.localeCompare(b.path));
}

/** Resolves a plain path or `[[wikilink]]` to a `TFile`, or `null`. */
export function resolveLinkToTFile(app: App, rawRef: string, sourcePath = ''): TFile | null {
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
	const direct = app.vault.getAbstractFileByPath(normalized);
	if (direct instanceof TFile) {
		return direct;
	}

	if (!normalized.toLowerCase().endsWith('.md')) {
		const withExt = app.vault.getAbstractFileByPath(`${normalized}.md`);
		if (withExt instanceof TFile) {
			return withExt;
		}
	}

	const linked = app.metadataCache.getFirstLinkpathDest(target, sourcePath);
	return linked instanceof TFile ? linked : null;
}

/**
 * Builds a `parentPath -> childPaths[]` adjacency map for either `rules` or `guidingQuestions`.
 * Used to restrict Objective extensions to descendants of the parent's Rule / Guiding Question.
 */
export function buildChildAdjacencyMap(
	app: App,
	parser: MetaDataParser,
	folder: string,
): Map<string, string[]> {
	const childMap = new Map<string, string[]>();
	const files = listFolderFiles(app, folder);

	for (const file of files) {
		const kFile = new K_File(file);
		let parents: string[] = [];

		try {
			const md = parser.getRuleFileMetaData(kFile);
			parents = md?.parents ?? [];
		} catch {
			// Skip malformed files when building hierarchy choices
			continue;
		}

		for (const parentRef of parents) {
			const parentFile = resolveLinkToTFile(app, parentRef, file.path);
			if (!parentFile) {
				continue;
			}
			const children = childMap.get(parentFile.path) ?? [];
			if (!children.includes(file.path)) {
				children.push(file.path);
			}
			childMap.set(parentFile.path, children);
		}
	}

	return childMap;
}

/**
 * Given one or more starting file paths, returns all of those files plus every descendant
 * reachable through `childMap` (cycle-safe BFS), sorted by path.
 */
export function getAllowedDescendants(
	rootPaths: string[],
	childMap: Map<string, string[]>,
): string[] {
	const visited = new Set<string>();
	const queue = [...rootPaths];

	while (queue.length > 0) {
		const current = queue.shift();
		if (current === undefined || visited.has(current)) {
			continue;
		}
		visited.add(current);

		for (const child of childMap.get(current) ?? []) {
			if (!visited.has(child)) {
				queue.push(child);
			}
		}
	}

	return [...visited].sort((a, b) => a.localeCompare(b));
}

/** Extracts an optional subfolder relative to a top-level KR folder (e.g. `rules/sub/a.md` -> `sub`). */
export function getRelativeSubfolder(filePath: string, topFolder: string): string | null {
	const prefix = `${topFolder.replace(/\/+$/, '')}/`;
	if (!filePath.startsWith(prefix)) {
		return null;
	}
	const rest = filePath.slice(prefix.length);
	const slashIndex = rest.lastIndexOf('/');
	return slashIndex > 0 ? rest.slice(0, slashIndex) : null;
}

/** Checks whether a file already exists at the target path inside `topFolder`. */
export function targetPathExists(
	app: App,
	topFolder: string,
	subfolder: string | null,
	nameWithoutExt: string,
): boolean {
	const rawPath = subfolder
		? `${topFolder}/${subfolder}/${nameWithoutExt}.md`
		: `${topFolder}/${nameWithoutExt}.md`;
	return app.vault.getAbstractFileByPath(normalizePath(rawPath)) !== null;
}
