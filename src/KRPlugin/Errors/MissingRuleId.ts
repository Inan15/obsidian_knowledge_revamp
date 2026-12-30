import { K_File } from "../ObsidianFileHandler";

export class MissingRuleId extends Error {
    public readonly filePath: string;

    constructor(file: K_File) {
        const filePath = file.getPath();
        super(`Missing RuleId Error at file "${filePath}"`);
        this.name = "MissingRuleId";
        this.filePath = filePath;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}
