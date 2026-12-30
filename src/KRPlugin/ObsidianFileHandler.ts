import {App, FrontMatterCache, normalizePath, TFile} from 'obsidian'

/* Objective: Be an interface between 
the Obsidian API and my own plugins API*/

export class K_ObsidianFileHandler {
    private app: App;

    constructor(app: App){
        this.app = app;
    }   

    //Put a file in and extract its meta data
    //Returns null if either file is not loaded, or if metadata does not exist. 
     getMetaDataOf(file: K_File) : null | FrontMatterCache {
        const cmd = this.app.metadataCache.getFileCache(file.getfileObj());
        if(cmd === null) return null;

        const metaData = cmd?.frontmatter;
        if(!metaData) return null;
        return metaData;
    } 
    
    /** 
    *getK_File method to be created that takes in a path/file name 
    *(and spits out what K_File so that we can use it later. 
    *@param path: Must have .md at the end
    */
    getK_File(path: string): K_File | null {
        const file = this.app.vault.getAbstractFileByPath(path);
        if(file === null || !(file instanceof TFile) ) return null;
        return new K_File(file);
    } 

    /** Creation of blank file
     * @param path: Must have .md at the end
     */
    async createFile(path: string) {
        const createdFile = await this.app.vault.create(path, ' ');
        return new K_File(createdFile);
    }

    private async internalForcePath(name: string, subfolder: string | null, location: "objective" | "rules" | "guidingQuestions") {
         //Does the folder exist? 
        if (this.app.vault.getFolderByPath(`${location}`) == null) await this.app.vault.createFolder(`${location}`);
        let path: string;
        if(subfolder == null) path = normalizePath(`${location}/${name}.md`);
        else {
            //Does subfolder exist?
            if(this.app.vault.getFolderByPath(normalizePath(`${location}/${subfolder}`)) == null) 
                await this.app.vault.createFolder(normalizePath(`${location}/${subfolder}`));
            
            path = normalizePath(`${location}/${subfolder}/${name}.md`);
        }

        return path;
    }
    private async internalCreateFile(name: string, id: string, rulesId: string | null, subfolder:string | null,  path: string){
        
        const createdFile = await this.app.vault.create(path, '');
        return createdFile;
    }

    /**
     * Automatically appends all necessary things to make a valid .objective file. 
     * @param name Just the name of the file, DO NOT ADD .md.
     * @param id: A unique string id
     * @param rulesId: The path of the rules file
     * @param subfolder: (Optional) if in case the file exists in subfolders
     * @param objective: (Optional) if there needs to be an objective
     * @param systemDecomposition: (Optional) A system decomposition list. 
     * @param concept_alias: (Optional) If in case u want to give a term to the concept
     * @param parameters: (Optional) If there are certain parameters u are optimizing for
     */
    async createNewObjectiveFile(name: string, id: string, rulesId: string, subfolder:string | null = null, 
        objective:string = "Type your objective here", systemDecomposition: string[] = [], concept_alias: string[] = [], 
        parameters:string[] = [], appendGuidingQuestions = true, appendRuleChecklist = true): Promise<K_File> {
        
        const path = await this.internalForcePath(name, subfolder, "objective");
        const createdFile = await this.internalCreateFile(name, id, rulesId, subfolder, path);

        await this.app.fileManager.processFrontMatter(createdFile, (fm: Record<string, unknown>) => {
            fm['id'] = id;
            fm['parents'] = [];
            fm['composes'] = null;
            fm['rulesId'] = rulesId;
            fm['guidingQuestion'] = [];
            fm['objective'] = objective;
            fm['concept_alias'] = concept_alias;
            fm['systemDecomposition'] = systemDecomposition;
            fm['parameters'] = parameters;
            fm['appendGuidingQuestions'] = appendGuidingQuestions;
            fm['appendRuleChecklist'] = appendRuleChecklist;
            fm['path'] = path;
        });

        return new K_File(createdFile);
    }
    
    /**
     * This is to relate it with other objective files as sub objective files
     * @param name : name of file
     * @param id : Id assigned
     * @param rulesId : Path to the rules folder
     * @param parents : Parents of this file, logical parents
     * @param subfolder : (Optional) directory except name
     * @param objective : (Optional)
     * @param systemDecomposition (Optional)
     * @param concept_alias (Optional)
     * @param parameters (Optional)
     * @param guidingQuestion (Optional)
     * @returns 
     */
    async createExtensionOfObjectiveFile(name: string, id: string, rulesId: string, parents:string[], subfolder:string | null = null, 
        objective:string = "Type your objective here", systemDecomposition: string[] = [], concept_alias: string[] = [], parameters:string[] = [], 
        guidingQuestion: string[] = [], appendGuidingQuestions = true, appendRuleChecklist = true): Promise<K_File> {
        
        const path = await this.internalForcePath(name, subfolder, "objective");
        const createdFile = await this.internalCreateFile(name, id, rulesId, subfolder, path);

        await this.app.fileManager.processFrontMatter(createdFile, (fm: Record<string, unknown>) => {
            fm['id'] = id;
            fm['parents'] = parents;
            fm['composes'] = null;
            fm['rulesId'] = rulesId;
            fm['guidingQuestion'] = guidingQuestion;
            fm['objective'] = objective;
            fm['concept_alias'] = concept_alias;
            fm['systemDecomposition'] = systemDecomposition;
            fm['parameters'] = parameters;
            fm['appendGuidingQuestions'] = appendGuidingQuestions;
            fm['appendRuleChecklist'] = appendRuleChecklist;
            fm['path'] = path;
        });

        return new K_File(createdFile);
    }
    /**
     * Creates a Rule file with id, parents, rule_list, and path.
     * @param name name of file
     * @param id id of file
     * @param subfolder (Optional)
     * @param parents (Optional)
     * @param rule_list (Optional) list of hard rules / pass-fail invariants
     * @returns 
     */
    async createRuleFile(name: string, id: string, subfolder:string | null = null, parents:string[] = [], rule_list: string[] = []): Promise<K_File> {

        const path = await this.internalForcePath(name, subfolder, "rules");
        const createdFile = await this.internalCreateFile(name, id, null, subfolder, path);

        await this.app.fileManager.processFrontMatter(createdFile, (fm: Record<string, unknown>) => {
            fm['id'] = id;
            fm['parents'] = parents;
            fm['rule_list'] = rule_list;
            fm['path'] = path;
        });

        return new K_File(createdFile);
    }

    /**
     * Creates a Guiding Question file with id, parents, questions, and path.
     * @param name Just the name of the file, DO NOT ADD .md.
     * @param id Unique string id
     * @param questions List of guiding questions
     * @param subfolder (Optional) directory inside guidingQuestions
     * @param parents (Optional) parent guiding question file paths/wikilinks
     */
    async createGuidingQuestionFile(
        name: string,
        id: string,
        questions: string[] = [],
        subfolder: string | null = null,
        parents: string[] = [],
    ): Promise<K_File> {
        const path = await this.internalForcePath(name, subfolder, "guidingQuestions");
        const createdFile = await this.internalCreateFile(name, id, null, subfolder, path);

        await this.app.fileManager.processFrontMatter(createdFile, (fm: Record<string, unknown>) => {
            fm['id'] = id;
            fm['parents'] = parents;
            fm['questions'] = questions;
            fm['path'] = path;
        });

        return new K_File(createdFile);
    }
}


/* 
This is supposed to be a wrapper on the TFile class
just in case it changes in the near future I want a clean interface
*/
export class K_File {
    private fileObj: TFile;
    constructor(tfile: TFile){
        this.fileObj = tfile;
    }

    /* This is so that other interfaces can directly use TFile. 
    Not to be used as is for the main plugin or plugin extensions*/ 
    getfileObj() : TFile {
        return this.fileObj;
    }

    /** Full vault-relative path, including `.md` (e.g. `objective/test.md`). */
    getPath(): string {
        return this.fileObj.path;
    }

    /** File name including extension (e.g. `test.md`). */
    getName(): string {
        return this.fileObj.name;
    }

    /** File name without extension (e.g. `test`). */
    getBaseName(): string {
        return this.fileObj.basename;
    }

    /** File extension without leading dot (e.g. `md`). */
    getExtension(): string {
        return this.fileObj.extension;
    }

    /** Vault-relative path of the containing folder, or `null` if none. */
    getParentFolderPath(): string | null {
        return this.fileObj.parent?.path ?? null;
    }

    /** Creation time as a Unix timestamp in milliseconds. */
    getCreatedTime(): number {
        return this.fileObj.stat.ctime;
    }

    /** Last modified time as a Unix timestamp in milliseconds. */
    getModifiedTime(): number {
        return this.fileObj.stat.mtime;
    }

    /** File size on disk in bytes. */
    getSize(): number {
        return this.fileObj.stat.size;
    }

    toString(): string {
        return this.fileObj.path;
    }
}