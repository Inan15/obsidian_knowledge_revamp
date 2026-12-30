import { K_File } from "../ObsidianFileHandler";

export class MissingId extends Error {
    public readonly filePath: string;

    constructor(file: K_File) {
        const filePath = file.getPath();
        super(`MissingID Error at file "${filePath}"`);
        this.name = "MissingId";
        this.filePath = filePath;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}
