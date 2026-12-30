export class RuleFileNotFoundError extends Error {
	public readonly rulesId: string;
	public readonly objectivePath?: string;

	constructor(rulesId: string, objectivePath?: string) {
		const context = objectivePath ? ` referenced by "${objectivePath}"` : '';
		super(`RuleFileNotFoundError: rule file "${rulesId}" does not exist${context}`);
		this.name = 'RuleFileNotFoundError';
		this.rulesId = rulesId;
		this.objectivePath = objectivePath;
		Object.setPrototypeOf(this, new.target.prototype);
	}
}
