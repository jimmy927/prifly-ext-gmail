/** The `names` and `not_names` arguments of the mail tools: their schema and reading them. */

import { tokenise } from "./name-words";
import type { Args } from "./tool-kit";

/** Where a name was written down, other than in dictation. */
export type NameSource =
  | { kind: "mail"; id: string }
  | { kind: "other"; where: string }
  | { kind: "reader" };

export type NameEntry = { name: string; source: NameSource };

const NAME_SOURCES = `{ kind: "mail", id } (a thread or message id of this mailbox, which the tool opens and checks), { kind: "other", where } (a written source outside the mailbox: say exactly which HubSpot record, calendar event, LinkedIn profile or web page), or { kind: "reader" } (the reader picked or typed this spelling in answer to a question about it, never a dictated message)`;

export const NAMES_PROPERTY = {
  type: "array",
  description: `Every first name and surname in the mail (greeting, body, subject, recipients), each with its written source; [] when the mail has no names. Dictation is never a source. A source is ${NAME_SOURCES}.`,
  items: {
    type: "object",
    properties: {
      name: { type: "string", description: 'The name as written, e.g. "Anna Svensson".' },
      source: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["mail", "other", "reader"] },
          id: { type: "string", description: 'For kind "mail": the thread or message id.' },
          where: {
            type: "string",
            description: 'For kind "other": exactly which record, event, profile or page.',
          },
        },
        required: ["kind"],
        additionalProperties: false,
      },
    },
    required: ["name", "source"],
    additionalProperties: false,
  },
};

export const NOT_NAMES_PROPERTY = {
  type: "array",
  items: { type: "string" },
  description:
    "Capitalised words in the mail that are not people's names: companies, products, places, German nouns. Never a person's name.",
};

export type NameArgs = { entries: NameEntry[]; notNames: string[] };

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const filled = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

/** One entry of `names`, or what is wrong with it. */
function parseEntry(each: unknown, at: number): NameEntry | string {
  const label = `names[${at}]`;
  const entry = asRecord(each);
  if (entry === null) return `${label} is not an object { name, source }`;
  const name = entry["name"];
  if (!filled(name) || tokenise(name).length === 0) return `${label} has no name`;
  const source = asRecord(entry["source"]);
  if (source === null) return `${label} (${name}) has no source`;
  const kind = source["kind"];
  const id = source["id"];
  const where = source["where"];
  if (kind === "mail" && filled(id)) return { name: name.trim(), source: { kind, id: id.trim() } };
  if (kind === "other" && filled(where)) {
    return { name: name.trim(), source: { kind, where: where.trim() } };
  }
  if (kind === "reader") return { name: name.trim(), source: { kind } };
  if (kind === "mail") return `${label} (${name}): a mail source needs the thread or message id`;
  if (kind === "other") {
    return `${label} (${name}): an "other" source needs \`where\`, saying exactly which record, event, profile or page`;
  }
  return `${label} (${name}): source.kind must be "mail", "other" or "reader"`;
}

/** Reads `names` and `not_names`, or says every way they are malformed. */
export function parseNameArgs(args: Args): NameArgs | string {
  const problems: string[] = [];
  const entries: NameEntry[] = [];
  const given = args["names"];
  if (!Array.isArray(given)) {
    problems.push(
      "`names` is required: an array of { name, source }, [] when the mail has no names",
    );
  } else {
    given.forEach((each, at) => {
      const parsed = parseEntry(each, at);
      if (typeof parsed === "string") problems.push(parsed);
      else entries.push(parsed);
    });
  }
  const notGiven = args["not_names"] ?? [];
  const valid = Array.isArray(notGiven) && notGiven.every((each) => typeof each === "string");
  if (!valid) problems.push("`not_names` must be an array of strings");
  if (problems.length > 0) return `Not done: ${problems.join("; ")}.`;
  return { entries, notNames: notGiven as string[] };
}
