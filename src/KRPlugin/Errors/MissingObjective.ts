import { K_File } from "../ObsidianFileHandler";

export class MissingObjective extends Error {
    constructor(file: K_File){
        super("Missing Objective Error at file" + file);
    }
}