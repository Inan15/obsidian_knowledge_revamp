import { K_File } from "../ObsidianFileHandler";

export class MissingObjective extends Error {
    public readonly filePath: string;

    constructor(file: K_File) {
        const filePath = file.getPath();
        super(`Missing Objective Error at file "${filePath}"`);
        this.name = "MissingObjective";
        this.filePath = filePath;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}
