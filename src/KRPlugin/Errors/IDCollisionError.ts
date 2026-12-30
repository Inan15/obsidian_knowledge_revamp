export class IDCollisionError extends Error {
	public readonly id: string;
	public readonly conflictingPaths: string[];

	constructor(id: string, conflictingPaths: string[]) {
		super(
			`IDCollisionError: duplicate root id "${id}" in files: ${conflictingPaths.join(', ')}`,
		);
		this.name = 'IDCollisionError';
		this.id = id;
		this.conflictingPaths = conflictingPaths;
		Object.setPrototypeOf(this, new.target.prototype);
	}
}
