/**
 * Site-team decisions on ideas from the suggestions board, kept in the public
 * code so every decision is on the record. The hourly sweep applies each entry
 * once: it sets the status and note (or merges a duplicate into another idea)
 * and tells the idea's author. Match an idea by its id, or a site-team idea by
 * its exact title.
 */
export type IdeaStatus = "open" | "planned" | "done" | "declined";
export type Decision = {
  id?: string;
  title?: string;
  status?: IdeaStatus;
  note?: string;
  merge_into?: string;
};

export const DECISIONS: Decision[] = [];
