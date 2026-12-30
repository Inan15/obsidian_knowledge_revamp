export const KR_FOLDERS = {
	objective: 'objective',
	rules: 'rules',
	guidingQuestions: 'guidingQuestions',
} as const;

export const ID_ENGINE_FOLDERS: string[] = [
	KR_FOLDERS.objective,
	KR_FOLDERS.rules,
];

export const OBJECTIVE_FOLDERS: string[] = [KR_FOLDERS.objective];

export function isInFolder(filePath: string, folder: string): boolean {
	const prefix = `${folder.replace(/\/+$/, '')}/`;
	return filePath.startsWith(prefix);
}
