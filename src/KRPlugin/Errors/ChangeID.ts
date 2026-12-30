export class ChangeID extends Error {
	public readonly filePath: string;
	public readonly oldId: string;
	public readonly newId: string;

	constructor(filePath: string, oldId: string, newId: string) {
		super(
			`ChangeID: file "${filePath}" changed id from "${oldId}" to "${newId}"`,
		);
		this.name = 'ChangeID';
		this.filePath = filePath;
		this.oldId = oldId;
		this.newId = newId;
		Object.setPrototypeOf(this, new.target.prototype);
	}
}
