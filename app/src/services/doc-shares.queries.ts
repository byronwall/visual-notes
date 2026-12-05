import { query } from "@solidjs/router";
import { prisma } from "~/server/db";
import { buildNotePreviewText } from "./docs.queries";
import { toHtml, toMarkdown } from "~/lib/note-content/markdown";
import { resolveNoteReferences } from "~/server/notes/note-links";
import { readNoteContent } from "~/server/notes/note-store";

export type DocShareSummary = {
  id: string;
  slug: string;
  shareUrl: string;
  createdAt: string;
  updatedAt: string;
};

export type PublicSharedDoc = {
  id: string;
  title: string;
  html: string;
  markdown?: string | null;
  path?: string | null;
  updatedAt: string;
  share: DocShareSummary;
  previewText: string;
};

export const fetchDocShare = query(
  async (docId: string): Promise<DocShareSummary | null> => {
    "use server";
    const id = String(docId || "").trim();
    if (!id) return null;
    const share = await prisma.docShare.findUnique({
      where: { docId: id },
      select: {
        id: true,
        slug: true,
        shareUrl: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!share) return null;
    return {
      id: share.id,
      slug: share.slug,
      shareUrl: share.shareUrl,
      createdAt: share.createdAt.toISOString(),
      updatedAt: share.updatedAt.toISOString(),
    };
  },
  "doc-share-by-doc-id",
);

// Public: the middleware lets this run without a session (public-server-fns.ts).
export const getPublicSharedDoc = async (
  slug: string,
): Promise<PublicSharedDoc | null> => {
  "use server";
  const normalizedSlug = String(slug || "").trim();
  if (!normalizedSlug) return null;

  const share = await prisma.docShare.findUnique({
    where: { slug: normalizedSlug },
    select: {
      id: true,
      slug: true,
      shareUrl: true,
      createdAt: true,
      updatedAt: true,
      doc: {
        select: {
          id: true,
          title: true,
          content: true,
          html: true,
          markdown: true,
          path: true,
          updatedAt: true,
        },
      },
    },
  });

  if (!share?.doc) return null;

  const content = await resolveNoteReferences(readNoteContent(share.doc));
  const html = toHtml(content);

  return {
    id: share.doc.id,
    title: share.doc.title,
    html,
    markdown: toMarkdown(content),
    path: share.doc.path,
    updatedAt: share.doc.updatedAt.toISOString(),
    share: {
      id: share.id,
      slug: share.slug,
      shareUrl: share.shareUrl,
      createdAt: share.createdAt.toISOString(),
      updatedAt: share.updatedAt.toISOString(),
    },
    previewText: buildNotePreviewText(share.doc, 220),
  };
};

export const fetchPublicSharedDoc = query(
  getPublicSharedDoc,
  "doc-share-public",
);
