// Duplicate candidates and manual merge. Candidates come with evidence (same
// name, same email, ...) and are never merged automatically. A merge moves
// everything to the surviving profile in one transaction and archives the
// other one with a pointer to the survivor.
import {
  normalizeEdge,
  type RelationshipKind,
} from "~/lib/people/relationships";
import type { Prisma } from "@prisma/client";
import { prisma } from "~/server/db";
import { PeopleInputError } from "./errors";

export type DuplicateCandidate = {
  id: string;
  displayName: string;
  evidence: string[];
};

/** People who might be the same as `personId`, with why. */
export async function findDuplicates(
  personId: string,
): Promise<DuplicateCandidate[]> {
  const person = await prisma.person.findUnique({
    where: { id: personId },
    include: { contacts: true },
  });
  if (!person)
    throw new PeopleInputError(`Person not found: ${personId}`, "not_found");
  const contactOr = person.contacts.map((c) => ({
    kind: c.kind,
    matchValue: c.matchValue,
  }));
  const names = [person.displayName, ...person.aliases];
  const rows = await prisma.person.findMany({
    where: {
      id: { not: personId },
      archivedAt: null,
      OR: [
        ...names.map((n) => ({
          displayName: { equals: n, mode: "insensitive" as const },
        })),
        { aliases: { hasSome: names } },
        ...(contactOr.length
          ? [{ contacts: { some: { OR: contactOr } } }]
          : []),
      ],
    },
    include: { contacts: true },
    take: 20,
  });
  const lowerNames = new Set(names.map((n) => n.toLowerCase()));
  return rows.map((r) => {
    const evidence: string[] = [];
    if (lowerNames.has(r.displayName.toLowerCase())) evidence.push("same name");
    else if (r.aliases.some((a) => lowerNames.has(a.toLowerCase())))
      evidence.push("name matches an alias");
    for (const c of r.contacts) {
      if (
        contactOr.some(
          (o) => o.kind === c.kind && o.matchValue === c.matchValue,
        )
      ) {
        evidence.push(`same ${c.kind} ${c.value}`);
      }
    }
    return { id: r.id, displayName: r.displayName, evidence };
  });
}

/** Groups of active people who share a name or a contact value. */
export async function listDuplicateGroups(limit = 50) {
  const byName = await prisma.$queryRaw<{ key: string; ids: string[] }[]>`
    SELECT lower("displayName") AS key, array_agg(id ORDER BY "createdAt") AS ids
    FROM "Person" WHERE "archivedAt" IS NULL
    GROUP BY lower("displayName") HAVING count(*) > 1
    ORDER BY key LIMIT ${limit}`;
  const byContact = await prisma.$queryRaw<{ key: string; ids: string[] }[]>`
    SELECT c.kind || ' ' || c."matchValue" AS key, array_agg(DISTINCT c."personId") AS ids
    FROM "PersonContact" c JOIN "Person" p ON p.id = c."personId"
    WHERE p."archivedAt" IS NULL
    GROUP BY c.kind, c."matchValue" HAVING count(DISTINCT c."personId") > 1
    ORDER BY key LIMIT ${limit}`;
  const ids = [...new Set([...byName, ...byContact].flatMap((g) => g.ids))];
  const people = await prisma.person.findMany({
    where: { id: { in: ids } },
    select: { id: true, displayName: true, createdAt: true },
  });
  const ref = new Map(
    people.map((p) => [p.id, { id: p.id, displayName: p.displayName }]),
  );
  const group =
    (reason: (key: string) => string) =>
    (g: { key: string; ids: string[] }) => ({
      reason: reason(g.key),
      people: g.ids.map((id) => ref.get(id)!).filter(Boolean),
    });
  return [
    ...byName.map(group(() => "Same name")),
    ...byContact.map(group((key) => `Same ${key}`)),
  ];
}

export const MERGE_FIELDS = [
  "displayName",
  "summary",
  "location",
  "howKnown",
] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];

type Tx = Prisma.TransactionClient;
type MergeSide = Prisma.PersonGetPayload<{
  include: { contacts: true; affiliations: true };
}>;

/** The survivor's profile after the merge. */
const mergedProfile = (
  a: MergeSide,
  b: MergeSide,
  take: Set<MergeField>,
): Prisma.PersonUpdateInput => {
  const pick = (f: MergeField) => (take.has(f) ? b[f] ?? a[f] : a[f] ?? b[f]);
  const displayName = pick("displayName") ?? a.displayName;
  const aliases = [
    ...new Map(
      [...a.aliases, ...b.aliases, a.displayName, b.displayName]
        .filter((n) => n.toLowerCase() !== displayName.toLowerCase())
        .map((n) => [n.toLowerCase(), n]),
    ).values(),
  ];
  const contexts = [
    ...new Map(
      [...a.contexts, ...b.contexts].map((c) => [c.toLowerCase(), c]),
    ).values(),
  ];
  const fields = {
    ...(b.customFields as Record<string, string>),
    ...(a.customFields as Record<string, string>),
  };
  return {
    displayName,
    summary: pick("summary"),
    location: pick("location"),
    howKnown: pick("howKnown"),
    aliases,
    contexts,
    customFields: fields,
    // "This is me" moves with the merge, so paths still start there.
    ...(b.isSelf ? { isSelf: true } : {}),
    // The survivor keeps its own cadence; it takes the other one's if
    // it had none.
    ...(a.reconnectEveryDays == null && b.reconnectEveryDays != null
      ? {
          reconnectEveryDays: b.reconnectEveryDays,
          reconnectSince: b.reconnectSince,
        }
      : {}),
  };
};

/** Moves contacts the survivor lacks and deletes the rest. Returns the moved count. */
async function moveContacts(tx: Tx, a: MergeSide, b: MergeSide) {
  let moved = 0;
  for (const c of b.contacts) {
    const dup = a.contacts.some(
      (x) => x.kind === c.kind && x.matchValue === c.matchValue,
    );
    if (dup) await tx.personContact.delete({ where: { id: c.id } });
    else {
      await tx.personContact.update({
        where: { id: c.id },
        data: { personId: a.id },
      });
      moved++;
    }
  }
  return moved;
}

/** Moves roles the survivor lacks and deletes the rest. Returns the moved count. */
async function moveRoles(tx: Tx, a: MergeSide, b: MergeSide) {
  let moved = 0;
  for (const r of b.affiliations) {
    // The same role only when the dates match too: "Engineer, Acme"
    // 2020–2022 and "Engineer, Acme" since 2025 are two roles.
    const same = a.affiliations.find(
      (x) =>
        x.organizationId === r.organizationId &&
        x.kind === r.kind &&
        (x.role ?? "") === (r.role ?? "") &&
        (x.startOn ?? "") === (r.startOn ?? "") &&
        (x.endOn ?? "") === (r.endOn ?? ""),
    );
    if (!same) {
      await tx.personAffiliation.update({
        where: { id: r.id },
        data: { personId: a.id },
      });
      moved++;
      continue;
    }
    await tx.personAffiliation.delete({ where: { id: r.id } });
    // Keep the import key so a repeat import finds the kept role.
    if (r.sourceKey && !same.sourceKey) {
      await tx.personAffiliation.update({
        where: { id: same.id },
        data: { sourceKey: r.sourceKey },
      });
    }
  }
  return moved;
}

/**
 * One participant per person per encounter; contact wins over mention.
 * Returns how many encounters the duplicate was in.
 */
async function moveEncounters(tx: Tx, aId: string, bId: string) {
  const parts = await tx.interactionParticipant.findMany({
    where: { personId: bId },
  });
  for (const p of parts) {
    const keyFor = (personId: string) => ({
      interactionId_personId: { interactionId: p.interactionId, personId },
    });
    const mine = await tx.interactionParticipant.findUnique({
      where: keyFor(aId),
    });
    await tx.interactionParticipant.delete({ where: keyFor(bId) });
    if (!mine) {
      await tx.interactionParticipant.create({
        data: {
          interactionId: p.interactionId,
          personId: aId,
          countsAsContact: p.countsAsContact,
        },
      });
    } else if (p.countsAsContact && !mine.countsAsContact) {
      await tx.interactionParticipant.update({
        where: keyFor(aId),
        data: { countsAsContact: true },
      });
    }
  }
  return parts.length;
}

/**
 * Relationships move to the survivor; an edge between the two people
 * disappears, and a repeat of an existing edge is dropped.
 */
async function moveRelationships(tx: Tx, aId: string, bId: string) {
  const edges = await tx.personRelationship.findMany({
    where: { OR: [{ fromPersonId: bId }, { toPersonId: bId }] },
  });
  for (const e of edges) {
    const from = e.fromPersonId === bId ? aId : e.fromPersonId;
    const to = e.toPersonId === bId ? aId : e.toPersonId;
    if (from === to) {
      await tx.personRelationship.delete({ where: { id: e.id } });
      continue;
    }
    const edge = normalizeEdge(e.type as RelationshipKind, from, to);
    const clash = await tx.personRelationship.findUnique({
      where: {
        fromPersonId_toPersonId_type: {
          fromPersonId: edge.from,
          toPersonId: edge.to,
          type: e.type,
        },
      },
    });
    if (!clash || clash.id === e.id) {
      await tx.personRelationship.update({
        where: { id: e.id },
        data: { fromPersonId: edge.from, toPersonId: edge.to },
      });
      continue;
    }
    // Keep one edge; if the survivor's copy was archived but this one
    // is active, the connection is still current, so restore it.
    if (clash.archivedAt && !e.archivedAt) {
      await tx.personRelationship.update({
        where: { id: clash.id },
        data: { archivedAt: null },
      });
    }
    await tx.personRelationship.delete({ where: { id: e.id } });
  }
}

/**
 * Reconnect prompts follow the person. Elapsed-time states are keyed by
 * person, so re-key them to the survivor (a collision keeps the survivor's
 * own state); then a dismissed suggestion stays dismissed.
 */
async function movePrompts(tx: Tx, aId: string, bId: string) {
  const prompts = await tx.peopleReconnect.findMany({
    where: { personId: bId },
  });
  const prefix = `elapsed:${bId}:`;
  for (const r of prompts) {
    const key = r.key.startsWith(prefix)
      ? `elapsed:${aId}:${r.key.slice(prefix.length)}`
      : r.key;
    const clash =
      key !== r.key &&
      (await tx.peopleReconnect.findUnique({ where: { key } }));
    if (clash) await tx.peopleReconnect.delete({ where: { id: r.id } });
    else {
      await tx.peopleReconnect.update({
        where: { id: r.id },
        data: { personId: aId, key },
      });
    }
  }
}

/**
 * Moves the duplicate's facts, contacts, roles, linked notes, encounters, and
 * import identities to the survivor, then archives the duplicate. `take`
 * lists profile fields to copy from the duplicate; other fields keep the
 * survivor's value, or the duplicate's when the survivor's is empty.
 */
export async function mergePeople(input: {
  survivorId: string;
  duplicateId: string;
  take?: MergeField[];
}) {
  const { survivorId, duplicateId } = input;
  if (survivorId === duplicateId)
    throw new PeopleInputError("Pick two different people");
  const take = new Set(input.take ?? []);
  const result = await prisma.$transaction(async (tx) => {
    const [a, b] = await Promise.all([
      tx.person.findUnique({
        where: { id: survivorId },
        include: { contacts: true, affiliations: true },
      }),
      tx.person.findUnique({
        where: { id: duplicateId },
        include: { contacts: true, affiliations: true },
      }),
    ]);
    if (!a || !b) throw new PeopleInputError("Person not found", "not_found");
    if (a.mergedIntoId || b.mergedIntoId) {
      throw new PeopleInputError("One of these people was already merged");
    }

    const facts = await tx.personFact.updateMany({
      where: { personId: b.id },
      data: { personId: a.id },
    });
    const contacts = await moveContacts(tx, a, b);
    const roles = await moveRoles(tx, a, b);

    const links = await tx.personDocLink.findMany({
      where: { personId: b.id },
    });
    await tx.personDocLink.createMany({
      data: links.map((l) => ({ personId: a.id, docId: l.docId })),
      skipDuplicates: true,
    });
    await tx.personDocLink.deleteMany({ where: { personId: b.id } });

    const encounters = await moveEncounters(tx, a.id, b.id);
    await tx.personExternalIdentity.updateMany({
      where: { personId: b.id },
      data: { personId: a.id },
    });
    await moveRelationships(tx, a.id, b.id);
    await movePrompts(tx, a.id, b.id);

    await tx.person.update({
      where: { id: a.id },
      data: mergedProfile(a, b, take),
    });
    await tx.person.update({
      where: { id: b.id },
      data: {
        archivedAt: b.archivedAt ?? new Date(),
        mergedIntoId: a.id,
        isSelf: false,
      },
    });
    return {
      facts: facts.count,
      contacts,
      roles,
      notes: links.length,
      encounters,
    };
  });
  console.info(
    `[people] merged person`,
    duplicateId,
    "into",
    survivorId,
    result,
  );
  return { survivorId, duplicateId, moved: result };
}
