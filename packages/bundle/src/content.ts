import type { Context } from "@deepseek-ai/cordis";
import type { ImageMediaType } from "@deepseek-ai/dsh-attachment";
import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import type { ProviderContent } from "@getpaseo/plugin/server/provider";

export class UnsupportedContentError extends Error {
  readonly code = "UNSUPPORTED_CONTENT";
}

/** Text a person reads in the timeline for a prompt. */
export function promptText(content: readonly ProviderContent[]): string {
  return content
    .map((part) => {
      switch (part.type) {
        case "text":
          return part.text;
        case "image":
          return "[image]";
        case "uploaded_file":
          return `[file: ${part.fileName}]`;
        default:
          return `[${part.type.replace(/_/gu, " ")}${"title" in part && part.title ? `: ${part.title}` : ""}]`;
      }
    })
    .filter((text) => text !== "")
    .join("\n");
}

type Attachment = Exclude<ProviderContent, { type: "image" }>;

const isPlainText = (part: ProviderContent): part is { type: "text"; text: string } => part.type === "text" && !("mimeType" in part);

/** Describes a Paseo attachment as text the model can read. */
function attachmentText(part: Attachment): string {
  switch (part.type) {
    case "uploaded_file":
      return `The user attached a file: ${part.path} (${part.fileName}, ${part.mimeType}, ${part.size} bytes).`;
    case "text":
      // Paseo passes context such as a provider-switch chat history as a text attachment; its
      // text already carries any heading the provider added.
      return part.text;
    case "github_pr":
    case "forge_change_request":
      return [
        `Attached change request #${part.number}: ${part.title}`,
        part.url,
        "headRefName" in part && part.headRefName ? `Head: ${part.headRefName}` : "",
        "baseRefName" in part && part.baseRefName ? `Base: ${part.baseRefName}` : "",
        part.body ?? "",
      ]
        .filter(Boolean)
        .join("\n");
    case "github_issue":
    case "forge_issue":
      return [`Attached issue #${part.number}: ${part.title}`, part.url, part.body ?? ""].filter(Boolean).join("\n");
    case "review":
      return [
        `Review comments on ${part.cwd} (${part.mode}${part.baseRef ? ` against ${part.baseRef}` : ""}):`,
        ...part.comments.map(
          (comment) => `- ${comment.filePath}:${comment.lineNumber} (${comment.side}): ${comment.body}\n  ${comment.context.hunkHeader}`,
        ),
      ].join("\n");
  }
}

/**
 * Converts a Paseo prompt into dsh content blocks. Images are stored with dsh's attachment store
 * and rejected when the selected Route does not accept images.
 */
export async function toDshContent(
  ctx: Context,
  content: readonly ProviderContent[],
  options: { imagesSupported: boolean },
): Promise<ContentBlock[]> {
  const blocks: ContentBlock[] = [];
  const images = content.filter((part): part is Extract<ProviderContent, { type: "image" }> => part.type === "image");
  if (images.length > 0 && !options.imagesSupported)
    throw new UnsupportedContentError("The selected model does not accept images. Choose a model that does, or remove the image.");
  const allowed = new Set<string>(ctx.attachments.imageLimits.mediaTypes);
  for (const image of images)
    if (!allowed.has(image.mimeType)) throw new UnsupportedContentError(`dsh does not accept ${image.mimeType} images.`);
  const refs =
    images.length === 0
      ? []
      : await ctx.attachments.saveImages(
          images.map((image) => ({ data: Buffer.from(image.data, "base64"), mediaType: image.mimeType as ImageMediaType })),
        );
  let imageIndex = 0;
  for (const part of content) {
    if (isPlainText(part)) {
      if (part.text !== "") blocks.push({ type: "text", text: part.text });
    } else if (part.type === "image") {
      const ref = refs[imageIndex++];
      if (ref) blocks.push({ type: "image", attachment: ref } as ContentBlock);
    } else {
      blocks.push({ type: "text", text: attachmentText(part) });
    }
  }
  if (blocks.length === 0) blocks.push({ type: "text", text: "" });
  return blocks;
}
