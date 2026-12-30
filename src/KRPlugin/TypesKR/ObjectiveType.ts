export interface ObjectiveType {
    id: string,
    parents: string[] | null,
    composes: string[] | null,
    rulesId: string,
    guidingQuestion: string[] | null;
    objective: string, 
    concept_alias: string[] | null,
    systemDecomposition: string[] | null,
    parameters: string[] | null,
    appendGuidingQuestions: boolean,
    appendRuleChecklist: boolean,
    path: string | null
}

export interface RuleFile {
  id: string;
  parents: string[] | null; // null or empty array if this is a root rule set
  rule_list: string[];
  path: string | null;
}

export interface GuidingQuestionFile {
  id: string;
  parents: string[] | null; // null or empty array if this is a root guiding question set
  questions: string[];
  path: string | null;
}