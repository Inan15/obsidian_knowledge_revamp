import { K_File } from "../ObsidianFileHandler";

export class MissingRuleId extends Error {
    constructor(file: K_File){
        super("Missing RuleId Error at file" + file);
    }
}