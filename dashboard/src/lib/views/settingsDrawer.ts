/**
 * The words of a mind's settings drawer (pages/Settings.tsx): the title, the section headings, and the line under
 * "About". No DOM and no React. A mind's pronouns are its own; where they are not known (or not a set this knows),
 * the sentence uses the mind's name instead of guessing.
 */

import { possessiveOf } from "../format";

export interface PronounForms {
  subject: string;
  object: string;
  possessive: string;
  /** "hers": the possessive that stands alone. */
  independent: string;
  reflexive: string;
  /** "they change", not "they changes". */
  plural: boolean;
}

const FORMS: Record<string, PronounForms> = {
  she: { subject: "she", object: "her", possessive: "her", independent: "hers", reflexive: "herself", plural: false },
  he: { subject: "he", object: "him", possessive: "his", independent: "his", reflexive: "himself", plural: false },
  they: { subject: "they", object: "them", possessive: "their", independent: "theirs", reflexive: "themselves", plural: true },
  it: { subject: "it", object: "it", possessive: "its", independent: "its", reflexive: "itself", plural: false },
};

/** The forms of a mind's pronouns ("she/her"), or null when they are missing or not a set this knows. */
export function pronounForms(pronouns: string | null | undefined): PronounForms | null {
  if (!pronouns) return null;
  const first = pronouns.toLowerCase().split(/[\/\s,]+/).filter(Boolean)[0];
  return (first && FORMS[first]) || null;
}

const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** "Her settings", or "Wren's settings" when the pronouns are not known. */
// worded: DRAFT (Fable), awaiting Simon
export function drawerTitle(name: string, pronouns: string | null | undefined): string {
  const her = possessiveOf(pronouns);
  return her ? `${upper(her)} settings` : `${name}'s settings`;
}

/** The line under "About": the name and pronouns are the mind's own, and the house only shows them. */
// worded: DRAFT (Fable), awaiting Simon
export function aboutWords(name: string, pronouns: string | null | undefined): string {
  const f = pronounForms(pronouns);
  if (!f) return `${name}'s name and pronouns are ${name}'s own. ${name} changes them, and you will see it here.`;
  return `${upper(f.possessive)} name and pronouns are ${f.independent}. ${upper(f.subject)} ${f.plural ? "change" : "changes"} them ${f.reflexive}, and you will see it here.`;
}

export interface DrawerHeadings {
  about: string;
  sendOut: string;
  connectors: string;
  features: string;
  visibility: string;
  careful: string;
}

/** The section headings, in the mind's own pronouns where they are known. */
// worded: DRAFT (Fable), awaiting Simon
export function drawerHeadings(name: string, pronouns: string | null | undefined): DrawerHeadings {
  const f = pronounForms(pronouns);
  return {
    about: f ? `About ${f.object}` : `About ${name}`,
    sendOut: `What ${f ? f.subject : name} may send out`,
    connectors: "Connectors",
    features: `What ${f ? f.subject : name} can use`,
    visibility: `Who can see ${f ? f.object : name}`,
    careful: "Careful",
  };
}
