import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";

export const RESUME_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/plain": "txt",
};

/** Extracts plain text from an uploaded CV so it can be matched against jobs. */
export async function extractResumeText(data: Buffer, mimeType: string): Promise<string> {
  const kind = RESUME_TYPES[mimeType];
  let text = "";
  if (kind === "pdf") {
    const parser = new PDFParse({ data: new Uint8Array(data) });
    try {
      text = (await parser.getText()).text;
    } finally {
      await parser.destroy();
    }
  } else if (kind === "docx") {
    text = (await mammoth.extractRawText({ buffer: data })).value;
  } else if (kind === "txt") {
    text = data.toString("utf8");
  }
  return text
    .replaceAll("\u0000", "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 50_000);
}

/** Checks the file's magic bytes so a renamed file can't pass as a PDF or DOCX. */
export function sniffMime(data: Buffer, declared: string): string | null {
  if (data.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (data[0] === 0x50 && data[1] === 0x4b && declared.includes("wordprocessingml")) return declared;
  if (declared === "text/plain" && !data.subarray(0, 2048).includes(0)) return "text/plain";
  return null;
}
