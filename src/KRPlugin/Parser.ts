import { App } from "obsidian";
import { K_File, K_ObsidianFileHandler } from "./ObsidianFileHandler";
import { GuidingQuestionFile, ObjectiveType, RuleFile } from "./TypesKR/ObjectiveType";
import { MissingObjective } from "./Errors/MissingObjective";
import { MissingId } from "./Errors/MissingId";
import { MissingRuleId } from "./Errors/MissingRuleId";


/* Parses the MetaData in all the files, the YAML contents on top of every obsidian 
file */
export class MetaDataParser {
    private app: App
    constructor(app:App){
        this.app = app;
    }   

    getRuleFileMetaData(file: K_File): RuleFile | null {
        const ofh = new K_ObsidianFileHandler(this.app);
        const fmh = ofh.getMetaDataOf(file);
        if (fmh == null) return null;
        const id = requiredAsString(fmh["id"]);
        if (id == null) throw new MissingId(file);

        const parents = requiredAsStringArr(fmh["parents"]);
        const rule_list = requiredAsStringArr(fmh["rule_list"]) ?? [];
        const path = requiredAsString(fmh["path"]);


        return {
            id,
            parents,
            rule_list,
            path
        };
    }

    getObjectiveFileMetaData(file: K_File): ObjectiveType | null{
       const ofh = new K_ObsidianFileHandler(this.app);
       const fmh = ofh.getMetaDataOf(file);
       if(fmh == null) return null;
       
        const id = requiredAsString(fmh["id"]);
        if(id == null) throw new MissingId(file);

        const parents = requiredAsStringArr(fmh["parents"]);
        const composes = requiredAsStringArr(fmh["composes"]);

        const rulesId =  requiredAsString(fmh["rulesId"]);
        if(rulesId == null) throw new MissingRuleId(file);

        const guidingQuestion = requiredAsStringArr(fmh["guidingQuestion"]);

        const objective = requiredAsString(fmh["objective"]); 
        if(objective == null) throw new MissingObjective(file); 
        
        const concept_alias = requiredAsStringArr (fmh["concept_alias"]);
        const systemDecomposition = requiredAsStringArr(fmh["systemDecomposition"]);
        const parameters = requiredAsStringArr(fmh["parameters"]);
        const appendGuidingQuestions = optionalAsBoolean(fmh["appendGuidingQuestions"], true);
        const appendRuleChecklist = optionalAsBoolean(fmh["appendRuleChecklist"], true);
        const path = requiredAsString(fmh["path"]); 

        return {
            id,
            parents,
            composes,
            rulesId,
            guidingQuestion,
            objective,
            concept_alias,
            systemDecomposition,
            parameters,
            appendGuidingQuestions,
            appendRuleChecklist,
            path
        }
       
    }

    getGuidingQuestionFileMetaData(file: K_File): GuidingQuestionFile | null {
        const ofh = new K_ObsidianFileHandler(this.app);
        const fmh = ofh.getMetaDataOf(file);
        if (fmh == null) return null;

        const id = requiredAsString(fmh["id"]);
        if (id == null) throw new MissingId(file);

        const parents = requiredAsStringArr(fmh["parents"]);
        const questions = requiredAsStringArr(fmh["questions"]) ?? [];
        const path = requiredAsString(fmh["path"]);

        return {
            id,
            parents,
            questions,
            path,
        };
    }
}


function optionalAsBoolean(val: unknown, defaultValue: boolean): boolean {
    return typeof val === 'boolean' ? val : defaultValue;
}

function requiredAsString(str: unknown) : string | null {
    if (typeof str !== 'string') return null;
    const strTrim = str.trim(); 
    return strTrim.length > 0? strTrim : null;
}

function requiredAsStringArr(strArr: unknown) : string[] | null {
    if(!Array.isArray(strArr)) {
         if (typeof strArr === 'string' && strArr.trim().length > 0) {
            return [strArr.trim()];
        }
        return [];
    }
    
    return strArr.filter((str: string): str is string => typeof str === 'string')
    .map(str => str.trim()).filter(Boolean);
}