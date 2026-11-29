import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  UnderlineType,
  VerticalAlign,
  WidthType,
} from 'docx';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { jsPDF } from 'jspdf';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  AnnexureItem,
  CaseMatter,
  CompilationPaginationManifest,
  CompiledAnnexurePageEntry,
  CompiledIndexEntry,
  CourtFormattingProfile,
  DraftPartOutput,
  LegalDraft,
  MasterTemplate,
  SecuritySettings,
  StructuredDraftContent,
  TemplateFormattingMetadata,
  TemplatePart,
} from '../types/legal';
import {
  applyCustomTemplateIfPresent,
  buildAffidavitHtml,
  buildAnnexureSeparatorHtml,
  buildChronologyHtml,
  buildCompilationMissingChecklist,
  buildIndexHtml,
  buildListOfDocumentsHtml,
  buildMemoOfPetitionHtml,
  createStandardHighCourtStructure,
  inferCaseCodePrefix,
  isCourtTitleHeadingText,
} from './courtCompiler';

// Standardized MP High Court A4 Defaults:
// A4 (210mm x 297mm), Left 35mm (1.38"), Top/Right/Bottom 25mm (0.98"), Times New Roman 14pt, 1.5x line spacing
export const DEFAULT_PAGE_SETUP: CourtFormattingProfile = {
  paperSize: 'A4',
  fontFamily: 'Times New Roman',
  bodyFontSizePt: 14,
  headingFontSizePt: 14,
  lineSpacing: 1.5,
  paragraphAfterPt: 8,
  margins: {
    top: 0.98,
    bottom: 0.98,
    left: 1.38,
    right: 0.98,
  },
  includeRunningHeaderFooter: true,
};

export interface TemplateFieldToken {
  token: string;
  label: string;
  group: 'Court & Case' | 'Parties' | 'Pleading Sections' | 'Sign-off';
}

export const TEMPLATE_FIELD_TOKENS: TemplateFieldToken[] = [
  { token: '{{COURT_NAME}}', label: 'Court Name', group: 'Court & Case' },
  { token: '{{PROCEEDING_NAME}}', label: 'Proceeding Type', group: 'Court & Case' },
  { token: '{{CASE_NUMBER}}', label: 'Case Number & Year', group: 'Court & Case' },
  { token: '{{STATUTORY_PROVISIONS}}', label: 'Statutory Provisions', group: 'Court & Case' },
  { token: '{{POLICE_STATION_CRIME}}', label: 'Police Station & Crime No.', group: 'Court & Case' },
  { token: '{{APPLICANT_DETAILS}}', label: 'Applicant / Petitioner Details', group: 'Parties' },
  { token: '{{RESPONDENT_DETAILS}}', label: 'Respondent / Non-Applicant Details', group: 'Parties' },
  { token: '{{RELEVANT_DATES}}', label: 'Relevant Dates / Chronology', group: 'Pleading Sections' },
  { token: '{{FACTS}}', label: 'Facts of the Case', group: 'Pleading Sections' },
  { token: '{{GROUNDS}}', label: 'Grounds', group: 'Pleading Sections' },
  { token: '{{PRAYER}}', label: 'Prayer', group: 'Pleading Sections' },
  { token: '{{ANNEXURES_LIST}}', label: 'Annexures List', group: 'Pleading Sections' },
  { token: '{{PLACE}}', label: 'Place', group: 'Sign-off' },
  { token: '{{DATE}}', label: 'Filing Date', group: 'Sign-off' },
  { token: '{{ADVOCATE_NAME}}', label: 'Advocate Name', group: 'Sign-off' },
  { token: '{{ENROLLMENT_NO}}', label: 'Bar Enrollment No.', group: 'Sign-off' },
];

export function createBlankMultiPartStructure(): TemplatePart[] {
  return createStandardHighCourtStructure();
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function multilineToHtml(text: string, fallback: string): string {
  const val = text.trim() || fallback;
  return escapeHtml(val).replace(/\n/g, '<br>');
}

export function htmlToPlainText(html: string): string {
  if (typeof DOMParser === 'undefined') {
    return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const blocks: string[] = [];
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.textContent || '';
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (tag === 'br') return '\n';
      if (tag === 'table') {
        const rows = Array.from(el.querySelectorAll('tr')).map((tr) =>
          Array.from(tr.querySelectorAll('td, th'))
            .map((cell) => (cell.textContent || '').trim())
            .join('  |  ')
        );
        blocks.push(rows.join('\n'));
        return '';
      }
      let inner = '';
      el.childNodes.forEach((child) => {
        inner += walk(child);
      });
      if (['p', 'div', 'h1', 'h2', 'h3', 'h4', 'li'].includes(tag)) {
        const clean = inner.trim();
        if (clean) blocks.push(clean);
        return '';
      }
      return inner;
    }
    return '';
  };
  doc.body.childNodes.forEach((child) => {
    const res = walk(child);
    if (res && res.trim()) blocks.push(res.trim());
  });
  return blocks.join('\n\n');
}

export function formatDraftFullText(content: StructuredDraftContent): string {
  return [
    content.causeTitle.trim(),
    content.synopsisAndDates.trim(),
    content.factsSection.trim(),
    content.groundsSection.trim(),
    content.interimReliefSection?.trim() || '',
    content.prayerSection.trim(),
    content.verificationAndAffidavit.trim(),
  ]
    .filter(Boolean)
    .join('\n\n');
}

export async function detectAttachmentPageCount(
  base64: string,
  mimeType: string
): Promise<number> {
  if (!base64) return 1;
  if (mimeType === 'application/pdf') {
    try {
      const bytes = base64ToUint8Array(base64);
      const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
      return Math.max(1, pdf.getPageCount());
    } catch {
      return 1;
    }
  }
  return 1;
}

function formatPageRangeLabel(startPage: number, endPage: number): string {
  if (startPage <= 0) return '—';
  if (endPage <= startPage) return String(startPage);
  return `${startPage} - ${endPage}`;
}

export function compileMultiPartDraftFromMatter(
  templateParts: TemplatePart[],
  matter: CaseMatter,
  settings: SecuritySettings,
  masterTemplate?: MasterTemplate
): {
  compiledParts: DraftPartOutput[];
  renderedFullText: string;
  content: StructuredDraftContent;
  missingInformationChecklist: string[];
  unverifiedAuthoritiesAlert: string[];
  transitionalLawNote: string;
} {
  const missing = buildCompilationMissingChecklist(matter);

  const today = new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

  const place = matter.court.includes('Jabalpur')
    ? 'Jabalpur (M.P.)'
    : matter.court.includes('Indore')
      ? 'Indore (M.P.)'
      : matter.court.includes('Gwalior')
        ? 'Gwalior (M.P.)'
        : settings.chamberLocation || 'Madhya Pradesh';

  // Build standardized components using High Court compiler
  const standardParts = createStandardHighCourtStructure(matter, settings);

  // If custom uploaded/builder template uses {{TOKEN}} placeholders (only in new_case mode), substitute cleanly
  const isSpecialSingleDocMode =
    matter.draftingMode === 'standalone_affidavit' || matter.draftingMode === 'pending_application';
  const hasTokenizedCustom =
    !isSpecialSingleDocMode &&
    templateParts.some((tp) => /\{\{[A-Z0-9_]+\}\}/.test(tp.htmlContent || ''));

  let compiledParts: DraftPartOutput[];

  if (isSpecialSingleDocMode) {
    compiledParts = standardParts;
  } else if (hasTokenizedCustom) {
    const annexuresText =
      matter.annexures.length > 0
        ? matter.annexures
            .map((a, i) => `${i + 1}. ${a.description || 'Document'} — ${a.label} (Pages ${a.pages || '—'})`)
            .join('\n')
        : '[No annexures listed]';

    const tokenValues: Record<string, string> = {
      '{{COURT_NAME}}': escapeHtml(matter.court.toUpperCase()),
      '{{PROCEEDING_NAME}}': escapeHtml(matter.proceedingName.toUpperCase()),
      '{{CASE_NUMBER}}': escapeHtml(matter.caseNumber || `[${inferCaseCodePrefix(matter)} NO. / YEAR]`),
      '{{STATUTORY_PROVISIONS}}': escapeHtml(matter.statutoryProvisions || '[STATUTORY PROVISIONS]'),
      '{{POLICE_STATION_CRIME}}': escapeHtml(matter.policeStationCrimeNo || '[P.S. & CRIME NO.]'),
      '{{APPLICANT_DETAILS}}': multilineToHtml(matter.applicantDetails, '[APPLICANT PARTICULARS]'),
      '{{RESPONDENT_DETAILS}}': multilineToHtml(matter.respondentDetails, '[RESPONDENT PARTICULARS]'),
      '{{RELEVANT_DATES}}': multilineToHtml(matter.relevantDates, '[CHRONOLOGY / RELEVANT DATES]'),
      '{{FACTS}}': multilineToHtml(matter.facts, '[FACTS OF THE CASE]'),
      '{{GROUNDS}}': multilineToHtml(matter.grounds, '[GROUNDS]'),
      '{{PRAYER}}': multilineToHtml(matter.prayer, '[PRAYER]'),
      '{{ANNEXURES_LIST}}': multilineToHtml(annexuresText, '[ANNEXURES]'),
      '{{PLACE}}': escapeHtml(place),
      '{{DATE}}': escapeHtml(today),
      '{{ADVOCATE_NAME}}': escapeHtml(settings.advocateName),
      '{{ENROLLMENT_NO}}': escapeHtml(settings.enrollmentNo),
    };

    const tokenized = templateParts.map((part) => {
      let html = part.htmlContent || '';
      for (const [token, val] of Object.entries(tokenValues)) {
        html = html.split(token).join(val);
      }
      if (html.includes('{{ANNEXURES_ROWS}}')) {
        const rowHtml =
          matter.annexures.length > 0
            ? matter.annexures
                .map(
                  (anx, i) =>
                    `<tr><td>${i + 1}.</td><td>${escapeHtml(anx.description || 'Supporting Document')}</td><td>${escapeHtml(
                      anx.label
                    )}</td><td>${escapeHtml(anx.pages || '—')}</td></tr>`
                )
                .join('')
            : '<tr><td>1.</td><td>Memo of Petition</td><td>—</td><td>—</td></tr>';
        html = html.replace(/<tr>[\s\S]*?\{\{ANNEXURES_ROWS\}\}[\s\S]*?<\/tr>/gi, rowHtml);
        html = html.split('{{ANNEXURES_ROWS}}').join(rowHtml);
      }
      return {
        ...part,
        htmlContent: html,
      };
    });

    // Guarantee Affidavit and List of Documents exist even for legacy 3-part custom templates
    const byRole = new Map(standardParts.map((s) => [s.role, s]));
    const existingRoles = new Set(tokenized.map((t) => t.role));
    compiledParts = [...tokenized];
    for (const role of ['affidavit', 'list_of_documents'] as const) {
      if (!existingRoles.has(role)) {
        const fallback = byRole.get(role);
        if (fallback) compiledParts.push(fallback);
      }
    }
  } else {
    compiledParts = applyCustomTemplateIfPresent(standardParts, masterTemplate);
    // Respect explicit optional toggle from templateParts passed in
    compiledParts = compiledParts.map((cp) => {
      const override = templateParts.find((tp) => tp.id === cp.id || tp.role === cp.role);
      if (!override) return cp;
      return {
        ...cp,
        enabled: cp.role === 'chronology' ? (matter.includeChronology ?? override.enabled) : override.enabled,
        startOnNewPage: override.startOnNewPage,
      };
    });
  }

  const enabledPlain = compiledParts
    .filter((p) => p.enabled)
    .map((p) => `=== ${p.title.toUpperCase()} ===\n\n${htmlToPlainText(p.htmlContent)}`)
    .join('\n\n----------------------------------------\n\n');

  const unverifiedAuthoritiesAlert: string[] = [];
  const citationMatches = `${matter.facts}\n${matter.grounds}`.match(
    /\b\d{4}\s+(SCC|AIR|CrLJ|MPLJ|ILR)\b[^\n,]*/gi
  );
  if (citationMatches) {
    citationMatches.forEach((cit) =>
      unverifiedAuthoritiesAlert.push(
        `Verify citation against official reporter before filing: "${cit.trim()}"`
      )
    );
  }

  let transitionalLawNote = '';
  const combinedText = `${matter.statutoryProvisions} ${matter.relevantDates} ${matter.facts}`;
  const mentionsOld = /\b(IPC|CrPC|Cr\.P\.C|I\.P\.C|Evidence Act|439|438|482|397)\b/i.test(
    combinedText
  );
  const mentionsNew = /\b(BNS|BNSS|BSA|483|482 BNSS|528)\b/i.test(combinedText);
  if (mentionsOld || mentionsNew) {
    transitionalLawNote =
      'Transitional Savings Check (Sec. 531 BNSS, 2023): Confirm FIR / trial date aligns with the selected statutory regime without auto-converting IPC/CrPC into BNS/BNSS.';
  }

  return {
    compiledParts,
    renderedFullText: enabledPlain,
    content: {
      causeTitle: `${matter.court}\n${matter.proceedingName} ${matter.caseNumber}`,
      synopsisAndDates: matter.relevantDates,
      briefOfCaseSection: matter.includeBriefOfCase ? matter.briefOfCase || '' : '',
      factsSection: matter.facts,
      groundsSection: matter.grounds,
      interimReliefSection: matter.interimRelief,
      prayerSection: matter.prayer,
      verificationAndAffidavit: `${place} | ${today} | ${settings.advocateName}`,
    },
    missingInformationChecklist: missing,
    unverifiedAuthoritiesAlert,
    transitionalLawNote,
  };
}

export async function inspectDocxTemplate(
  arrayBuffer: ArrayBuffer,
  fileName = ''
): Promise<{
  extractedText: string;
  formattingMeta: TemplateFormattingMetadata;
}> {
  const isOdt = fileName.toLowerCase().endsWith('.odt');

  if (isOdt) {
    const zip = await JSZip.loadAsync(arrayBuffer);
    const contentXml = (await zip.file('content.xml')?.async('string')) || '';
    const stylesXml = (await zip.file('styles.xml')?.async('string')) || '';

    const plainText = contentXml
      .replace(/<text:p[^>]*>/g, '\n')
      .replace(/<text:h[^>]*>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    const fontMatch =
      stylesXml.match(/style:font-name="([^"]+)"/) ||
      contentXml.match(/style:font-name="([^"]+)"/);
    const szMatch =
      stylesXml.match(/fo:font-size="([^"]+)"/) || contentXml.match(/fo:font-size="([^"]+)"/);
    const marginLeft = stylesXml.match(/fo:margin-left="([^"]+)"/)?.[1] || '35mm';
    const marginTop = stylesXml.match(/fo:margin-top="([^"]+)"/)?.[1] || '25mm';
    const placeholderMatches = plainText.match(/\{\{[A-Z0-9_]+\}\}/g) || [];

    return {
      extractedText:
        plainText || 'LibreOffice .odt template uploaded (XML layout metadata preserved).',
      formattingMeta: {
        pageSize: 'A4 (210mm × 297mm)',
        margins: `Left ${marginLeft} · Top ${marginTop}`,
        primaryFont: fontMatch?.[1] || 'Times New Roman',
        fontSize: szMatch?.[1] || '14 pt',
        lineSpacing: '1.5x',
        detectedPlaceholders: Array.from(new Set(placeholderMatches)),
        paragraphCount: (contentXml.match(/<text:p[\s>]/g) || []).length,
      },
    };
  }

  let extractedText = '';
  try {
    const mammothRes = await mammoth.extractRawText({ arrayBuffer });
    extractedText = mammothRes.value.trim();
  } catch {
    extractedText = '';
  }

  const zip = await JSZip.loadAsync(arrayBuffer);
  const docXml = (await zip.file('word/document.xml')?.async('string')) || '';
  const stylesXml = (await zip.file('word/styles.xml')?.async('string')) || '';

  let margins = 'Left 35mm · Top/Right/Bottom 25mm';
  const pgMarMatch = docXml.match(/<w:pgMar[^>]*>/);
  if (pgMarMatch) {
    const tag = pgMarMatch[0];
    const getAttr = (name: string) => {
      const m = tag.match(new RegExp(`w:${name}="(\\d+)"`));
      return m ? (Number(m[1]) / 1440).toFixed(2) : null;
    };
    const top = getAttr('top');
    const bottom = getAttr('bottom');
    const left = getAttr('left');
    const right = getAttr('right');
    if (top && left) {
      margins = `Left ${left}" · Right ${right || '0.98'}" · Top ${top}" · Bottom ${bottom || '0.98'}"`;
    }
  }

  let pageSize = 'A4';
  const pgSzMatch = docXml.match(/<w:pgSz[^>]*>/);
  if (pgSzMatch) {
    const wMatch = pgSzMatch[0].match(/w:w="(\d+)"/);
    const hMatch = pgSzMatch[0].match(/w:h="(\d+)"/);
    if (wMatch && hMatch) {
      const wIn = (Number(wMatch[1]) / 1440).toFixed(2);
      const hIn = (Number(hMatch[1]) / 1440).toFixed(2);
      pageSize = `${wIn}" × ${hIn}"`;
    }
  }

  let primaryFont = 'Times New Roman';
  const fontMatch =
    docXml.match(/w:ascii="([^"]+)"/) || stylesXml.match(/w:ascii="([^"]+)"/);
  if (fontMatch) {
    primaryFont = fontMatch[1];
  }

  let fontSize = '14 pt';
  const szMatch = docXml.match(/<w:sz\s+w:val="(\d+)"/) || stylesXml.match(/<w:sz\s+w:val="(\d+)"/);
  if (szMatch) {
    fontSize = `${Number(szMatch[1]) / 2} pt`;
  }

  const placeholderMatches = extractedText.match(/\{\{[A-Z0-9_]+\}\}/g) || [];
  const detectedPlaceholders = Array.from(new Set(placeholderMatches));
  const paragraphCount = (docXml.match(/<w:p[\s>]/g) || []).length;

  return {
    extractedText:
      extractedText || 'Template uploaded (XML layout structure preserved).',
    formattingMeta: {
      pageSize,
      margins,
      primaryFont,
      fontSize,
      lineSpacing: '1.5x',
      detectedPlaceholders,
      paragraphCount,
    },
  };
}

// =========================================================================
// WORD (.DOCX) GENERATION ENGINE (A4, 35mm Left, 25mm T/R/B, Justified)
// =========================================================================

function getAlignmentFromElement(
  el: HTMLElement,
  defaultAlign: (typeof AlignmentType)[keyof typeof AlignmentType] = AlignmentType.JUSTIFIED
): (typeof AlignmentType)[keyof typeof AlignmentType] {
  const align = (el.style.textAlign || el.getAttribute('align') || '').toLowerCase();
  if (align === 'center') return AlignmentType.CENTER;
  if (align === 'right') return AlignmentType.RIGHT;
  if (align === 'left') return AlignmentType.LEFT;
  if (align === 'justify') return AlignmentType.JUSTIFIED;
  return defaultAlign;
}

interface InlineFormatState {
  bold?: boolean;
  italics?: boolean;
  underline?: boolean;
  fontFamily?: string;
  sizeHalfPts?: number;
}

function parseFontSizeToHalfPts(raw: string | undefined, fallbackHalfPts: number): number {
  if (!raw) return fallbackHalfPts;
  const ptMatch = raw.match(/([\d.]+)\s*pt/i);
  if (ptMatch) return Math.round(Number(ptMatch[1]) * 2);
  const pxMatch = raw.match(/([\d.]+)\s*px/i);
  if (pxMatch) return Math.round(Number(pxMatch[1]) * 1.5);
  return fallbackHalfPts;
}

function extractTextRuns(
  node: Node,
  inherited: InlineFormatState,
  defaultFont: string,
  defaultHalfPts: number
): TextRun[] {
  const runs: TextRun[] = [];

  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent || '';
    if (text.length > 0) {
      runs.push(
        new TextRun({
          text,
          bold: inherited.bold,
          italics: inherited.italics,
          underline: inherited.underline ? { type: UnderlineType.SINGLE } : undefined,
          font: inherited.fontFamily || defaultFont,
          size: inherited.sizeHalfPts || defaultHalfPts,
        })
      );
    }
    return runs;
  }

  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === 'br') {
      runs.push(new TextRun({ break: 1 }));
      return runs;
    }

    const nextState: InlineFormatState = { ...inherited };
    if (
      tag === 'b' ||
      tag === 'strong' ||
      el.style.fontWeight === 'bold' ||
      Number(el.style.fontWeight) >= 600
    ) {
      nextState.bold = true;
    }
    if (tag === 'i' || tag === 'em' || el.style.fontStyle === 'italic') {
      nextState.italics = true;
    }
    if (tag === 'u' || el.style.textDecoration.includes('underline')) {
      nextState.underline = true;
    }
    if (el.style.fontFamily) {
      nextState.fontFamily = el.style.fontFamily.replace(/['"]/g, '').split(',')[0].trim();
    }
    if (el.style.fontSize) {
      nextState.sizeHalfPts = parseFontSizeToHalfPts(el.style.fontSize, defaultHalfPts);
    }

    el.childNodes.forEach((child) => {
      runs.push(...extractTextRuns(child, nextState, defaultFont, defaultHalfPts));
    });
  }

  return runs;
}

function htmlTableToDocxTable(
  tableEl: HTMLTableElement,
  profile: CourtFormattingProfile
): Table {
  const isBorderless =
    tableEl.getAttribute('data-border') === 'none' || tableEl.style.borderStyle === 'none';
  const bodyHalfPts = profile.bodyFontSizePt * 2;
  const lineTwips = Math.round(profile.lineSpacing * 240);

  const solidBorder = { style: BorderStyle.SINGLE, size: 4, color: '1E293B' };
  const noneBorder = { style: BorderStyle.NONE, size: 0, color: 'auto' };

  const borders = isBorderless
    ? {
        top: noneBorder,
        bottom: noneBorder,
        left: noneBorder,
        right: noneBorder,
        insideHorizontal: noneBorder,
        insideVertical: noneBorder,
      }
    : {
        top: solidBorder,
        bottom: solidBorder,
        left: solidBorder,
        right: solidBorder,
        insideHorizontal: solidBorder,
        insideVertical: solidBorder,
      };

  const trElements = Array.from(tableEl.querySelectorAll('tr'));
  const rows = trElements.map((tr) => {
    const isHeaderRow = tr.querySelectorAll('th').length > 0;
    const cells = Array.from(tr.querySelectorAll('th, td')).map((cellEl) => {
      const htmlCell = cellEl as HTMLElement;
      const isHeader = cellEl.tagName.toLowerCase() === 'th';
      const runs = extractTextRuns(
        htmlCell,
        { bold: isHeader },
        profile.fontFamily,
        bodyHalfPts
      );
      const cellParagraph = new Paragraph({
        alignment: getAlignmentFromElement(htmlCell, AlignmentType.LEFT),
        spacing: { before: 60, after: 60, line: lineTwips },
        children: runs.length > 0 ? runs : [new TextRun({ text: '' })],
      });

      return new TableCell({
        borders: isBorderless
          ? { top: noneBorder, bottom: noneBorder, left: noneBorder, right: noneBorder }
          : { top: solidBorder, bottom: solidBorder, left: solidBorder, right: solidBorder },
        verticalAlign:
          htmlCell.style.verticalAlign === 'bottom' ? VerticalAlign.BOTTOM : VerticalAlign.CENTER,
        margins: isBorderless
          ? { top: 40, bottom: 40, left: 0, right: 60 }
          : { top: 80, bottom: 80, left: 100, right: 100 },
        children: [cellParagraph],
      });
    });

    return new TableRow({
      tableHeader: isHeaderRow,
      cantSplit: true,
      children: cells,
    });
  });

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders,
    rows,
  });
}

function htmlToDocxBlocks(
  html: string,
  profile: CourtFormattingProfile,
  opts?: {
    hasPrecedingContent?: boolean;
    justCrossedPageBreak?: boolean;
    disableCourtTitlePageBreaks?: boolean;
  }
): Array<Paragraph | Table> {
  const bodyHalfPts = profile.bodyFontSizePt * 2;
  const lineTwips = Math.round(profile.lineSpacing * 240);
  const afterTwips = profile.paragraphAfterPt * 20;
  const doc = new DOMParser().parseFromString(html || '<p></p>', 'text/html');
  const blocks: Array<Paragraph | Table> = [];
  let hasEmittedContent = Boolean(opts?.hasPrecedingContent);
  let justCrossedBreak = Boolean(opts?.justCrossedPageBreak);

  const processNode = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent || '').trim();
      if (text) {
        const shouldBreak =
          !opts?.disableCourtTitlePageBreaks &&
          !justCrossedBreak &&
          hasEmittedContent &&
          isCourtTitleHeadingText(text);
        blocks.push(
          new Paragraph({
            alignment: AlignmentType.JUSTIFIED,
            pageBreakBefore: shouldBreak ? true : undefined,
            spacing: { after: afterTwips, line: lineTwips },
            children: [
              new TextRun({
                text,
                font: profile.fontFamily,
                size: bodyHalfPts,
              }),
            ],
          })
        );
        hasEmittedContent = true;
        justCrossedBreak = false;
      }
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();

    if (tag === 'table') {
      blocks.push(htmlTableToDocxTable(el as HTMLTableElement, profile));
      blocks.push(new Paragraph({ text: '', spacing: { after: 80 } }));
      hasEmittedContent = true;
      justCrossedBreak = false;
      return;
    }

    if (tag === 'ul' || tag === 'ol') {
      const items = Array.from(el.querySelectorAll(':scope > li'));
      items.forEach((li, idx) => {
        const prefix = tag === 'ol' ? `${idx + 1}. ` : '• ';
        const runs = extractTextRuns(li, {}, profile.fontFamily, bodyHalfPts);
        blocks.push(
          new Paragraph({
            alignment: getAlignmentFromElement(li as HTMLElement, AlignmentType.JUSTIFIED),
            spacing: { after: afterTwips, line: lineTwips },
            indent: { left: 720, hanging: 360 },
            children: [
              new TextRun({ text: prefix, font: profile.fontFamily, size: bodyHalfPts }),
              ...runs,
            ],
          })
        );
      });
      if (items.length > 0) {
        hasEmittedContent = true;
        justCrossedBreak = false;
      }
      return;
    }

    if (['p', 'div', 'h1', 'h2', 'h3', 'h4', 'blockquote'].includes(tag)) {
      const hasBlockChildren = Array.from(el.children).some((c) =>
        ['p', 'div', 'table', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4'].includes(c.tagName.toLowerCase())
      );
      if (tag === 'div' && hasBlockChildren) {
        el.childNodes.forEach(processNode);
        return;
      }

      const rawText = (el.textContent || '').trim();
      const isCourtTitle =
        el.getAttribute('data-court-title') === 'true' || isCourtTitleHeadingText(rawText);
      const shouldPageBreak =
        !opts?.disableCourtTitlePageBreaks &&
        !justCrossedBreak &&
        hasEmittedContent &&
        isCourtTitle;

      const isHeadingTag =
        isCourtTitle ||
        ['h1', 'h2', 'h3', 'h4'].includes(tag) ||
        (el.querySelector('u') !== null && rawText.length < 90);
      const runs = extractTextRuns(
        el,
        { bold: ['h1', 'h2', 'h3', 'h4'].includes(tag) ? true : undefined },
        profile.fontFamily,
        bodyHalfPts
      );

      const indentPt = el.style.textIndent ? parseInt(el.style.textIndent, 10) || 0 : 0;
      const marginTopPt = el.style.marginTop ? parseInt(el.style.marginTop, 10) || 0 : 0;

      blocks.push(
        new Paragraph({
          alignment: getAlignmentFromElement(el, AlignmentType.JUSTIFIED),
          pageBreakBefore: shouldPageBreak ? true : undefined,
          keepNext: isHeadingTag,
          indent: indentPt > 0 ? { firstLine: indentPt * 20 } : undefined,
          spacing: {
            before: marginTopPt > 0 ? marginTopPt * 20 : undefined,
            after: afterTwips,
            line: lineTwips,
          },
          children: runs.length > 0 ? runs : [new TextRun({ text: '' })],
        })
      );
      if (rawText.length > 0) {
        hasEmittedContent = true;
        justCrossedBreak = false;
      }
      return;
    }

    const runs = extractTextRuns(el, {}, profile.fontFamily, bodyHalfPts);
    if (runs.length > 0) {
      blocks.push(
        new Paragraph({
          alignment: AlignmentType.JUSTIFIED,
          spacing: { after: afterTwips, line: lineTwips },
          children: runs,
        })
      );
      if ((el.textContent || '').trim().length > 0) {
        hasEmittedContent = true;
        justCrossedBreak = false;
      }
    }
  };

  doc.body.childNodes.forEach(processNode);
  return blocks;
}

export async function generateDocxFromDraft(
  draft: LegalDraft,
  masterTemplate?: MasterTemplate,
  matter?: CaseMatter,
  profileOverride?: CourtFormattingProfile
): Promise<Uint8Array> {
  const profile =
    profileOverride || draft.formattingProfile || masterTemplate?.pageSetup || DEFAULT_PAGE_SETUP;
  const bodyHalfPts = profile.bodyFontSizePt * 2;
  const lineTwips = Math.round(profile.lineSpacing * 240);
  const afterTwips = profile.paragraphAfterPt * 20;

  const margins = {
    top: Math.round((profile.margins?.top ?? 0.98) * 1440),
    bottom: Math.round((profile.margins?.bottom ?? 0.98) * 1440),
    left: Math.round((profile.margins?.left ?? 1.38) * 1440),
    right: Math.round((profile.margins?.right ?? 0.98) * 1440),
  };

  const pageSz =
    profile.paperSize === 'LEGAL'
      ? { width: 12240, height: 20160 }
      : { width: 11906, height: 16838 }; // Exact A4 210mm x 297mm

  // Compute exact dynamic pagination first so DOCX Index & List of Documents match exact A4 pages!
  let partsToRender = (draft.parts || []).filter((p) => p.enabled);
  if (matter && partsToRender.length > 0) {
    try {
      const compiled = await compileCompleteCaseFile(draft.parts, matter, profile);
      partsToRender = compiled.resolvedParts.filter((p) => p.enabled);
    } catch {
      // Fallback safely to existing parts
    }
  }

  const children: Array<Paragraph | Table> = [];

  const isMentionMemoDraft =
    draft.proceedingName === 'Mention Memo' ||
    (partsToRender.length > 0 && partsToRender.every((p) => p.role === 'memo'));

  if (partsToRender.length > 0) {
    partsToRender.forEach((part, idx) => {
      const insertedBreak = idx > 0 && part.startOnNewPage;
      if (insertedBreak) {
        children.push(new Paragraph({ children: [new PageBreak()] }));
      }
      children.push(
        ...htmlToDocxBlocks(part.htmlContent, profile, {
          hasPrecedingContent: idx > 0,
          justCrossedPageBreak: insertedBreak,
          disableCourtTitlePageBreaks: isMentionMemoDraft,
        })
      );
    });

    // Append Annexure Separator sheets into editable DOCX if annexures exist (omitted for standalone affidavits)
    if (matter && matter.draftingMode !== 'standalone_affidavit' && matter.annexures.length > 0) {
      matter.annexures.forEach((anx) => {
        children.push(new Paragraph({ children: [new PageBreak()] }));
        children.push(...htmlToDocxBlocks(buildAnnexureSeparatorHtml(anx), profile));
      });
    }
  } else {
    const lines = draft.renderedFullText.split('\n');
    for (const line of lines) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.JUSTIFIED,
          spacing: { after: afterTwips, line: lineTwips },
          children: [
            new TextRun({
              text: line,
              font: profile.fontFamily,
              size: bodyHalfPts,
            }),
          ],
        })
      );
    }
  }

  const runningHeader = profile.includeRunningHeaderFooter
    ? new Header({
        children: [
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            children: [
              new TextRun({
                text: `${draft.proceedingName} · ${draft.matterTitle}`,
                italics: true,
                color: '475569',
                size: 18,
                font: profile.fontFamily,
              }),
            ],
          }),
        ],
      })
    : undefined;

  const runningFooter = profile.includeRunningHeaderFooter
    ? new Footer({
        children: [
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            children: [
              new TextRun({ text: 'Page ', size: 20, font: profile.fontFamily, color: '475569' }),
              new TextRun({
                children: [PageNumber.CURRENT],
                size: 20,
                font: profile.fontFamily,
                color: '475569',
              }),
              new TextRun({ text: ' of ', size: 20, font: profile.fontFamily, color: '475569' }),
              new TextRun({
                children: [PageNumber.TOTAL_PAGES],
                size: 20,
                font: profile.fontFamily,
                color: '475569',
              }),
            ],
          }),
        ],
      })
    : undefined;

  const doc = new Document({
    styles: {
      default: {
        document: {
          run: {
            font: profile.fontFamily,
            size: bodyHalfPts,
          },
          paragraph: {
            spacing: { line: lineTwips, after: afterTwips },
          },
        },
      },
    },
    sections: [
      {
        properties: {
          titlePage: profile.includeRunningHeaderFooter,
          page: {
            margin: margins,
            size: pageSz,
          },
        },
        headers: runningHeader ? { default: runningHeader } : undefined,
        footers: runningFooter ? { default: runningFooter } : undefined,
        children,
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  const buffer = await blob.arrayBuffer();
  return new Uint8Array(buffer);
}

// =========================================================================
// HIGH COURT A4 MULTI-PASS PDF ENGINE + PDF/IMAGE ANNEXURE MERGER
// =========================================================================

interface TextSegment {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

function extractInlineSegments(
  node: Node,
  state: { bold: boolean; italic: boolean; underline: boolean }
): TextSegment[] {
  const out: TextSegment[] = [];
  if (node.nodeType === Node.TEXT_NODE) {
    const txt = node.textContent || '';
    if (txt) out.push({ text: txt, ...state });
    return out;
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === 'br') {
      out.push({ text: '\n', ...state });
      return out;
    }
    const next = {
      bold:
        state.bold ||
        tag === 'b' ||
        tag === 'strong' ||
        el.style.fontWeight === 'bold' ||
        Number(el.style.fontWeight) >= 600,
      italic: state.italic || tag === 'i' || tag === 'em' || el.style.fontStyle === 'italic',
      underline: state.underline || tag === 'u' || el.style.textDecoration.includes('underline'),
    };
    el.childNodes.forEach((c) => out.push(...extractInlineSegments(c, next)));
  }
  return out;
}

function getJsPdfFontName(fontFamily: string): 'times' | 'helvetica' {
  if (/arial|sans/i.test(fontFamily)) return 'helvetica';
  return 'times';
}

function getJsPdfFontStyle(bold: boolean, italic: boolean): 'normal' | 'bold' | 'italic' | 'bolditalic' {
  if (bold && italic) return 'bolditalic';
  if (bold) return 'bold';
  if (italic) return 'italic';
  return 'normal';
}

interface PositionedWord {
  word: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  widthMm: number;
}

function tokenizeSegmentsToLines(
  doc: jsPDF,
  segments: TextSegment[],
  maxWidthMm: number,
  fontName: 'times' | 'helvetica',
  fontSizePt: number,
  firstLineIndentMm: number
): Array<{ words: PositionedWord[]; isLastLineOfParagraph: boolean }> {
  // Split into explicit newline chunks first (<br>)
  const hardParagraphs: TextSegment[][] = [[]];
  for (const seg of segments) {
    const parts = seg.text.split('\n');
    parts.forEach((p, idx) => {
      if (idx > 0) hardParagraphs.push([]);
      if (p.length > 0) {
        hardParagraphs[hardParagraphs.length - 1].push({
          text: p,
          bold: seg.bold,
          italic: seg.italic,
          underline: seg.underline,
        });
      }
    });
  }

  const allLines: Array<{ words: PositionedWord[]; isLastLineOfParagraph: boolean }> = [];

  hardParagraphs.forEach((paraSegs) => {
    const tokens: PositionedWord[] = [];
    for (const seg of paraSegs) {
      const rawWords = seg.text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
      doc.setFont(fontName, getJsPdfFontStyle(seg.bold, seg.italic));
      doc.setFontSize(fontSizePt);
      for (const w of rawWords) {
        tokens.push({
          word: w,
          bold: seg.bold,
          italic: seg.italic,
          underline: seg.underline,
          widthMm: doc.getTextWidth(w),
        });
      }
    }

    if (tokens.length === 0) {
      allLines.push({ words: [], isLastLineOfParagraph: true });
      return;
    }

    doc.setFont(fontName, 'normal');
    doc.setFontSize(fontSizePt);
    const spaceWidthMm = doc.getTextWidth(' ');

    let currentLine: PositionedWord[] = [];
    let currentWidth = 0;
    let isFirstLine = true;

    for (const tok of tokens) {
      const limit = isFirstLine ? maxWidthMm - firstLineIndentMm : maxWidthMm;
      const needed = currentLine.length === 0 ? tok.widthMm : currentWidth + spaceWidthMm + tok.widthMm;
      if (currentLine.length > 0 && needed > limit) {
        allLines.push({ words: currentLine, isLastLineOfParagraph: false });
        currentLine = [tok];
        currentWidth = tok.widthMm;
        isFirstLine = false;
      } else {
        currentLine.push(tok);
        currentWidth = needed;
      }
    }
    if (currentLine.length > 0) {
      allLines.push({ words: currentLine, isLastLineOfParagraph: true });
    }
  });

  return allLines;
}

function renderHtmlFragmentToJsPdf(
  html: string,
  profile: CourtFormattingProfile,
  opts?: { disableCourtTitlePageBreaks?: boolean }
): { bytes: Uint8Array; pageCount: number } {
  const isLegal = profile.paperSize === 'LEGAL';
  const pageWidthMm = isLegal ? 215.9 : 210;
  const pageHeightMm = isLegal ? 355.6 : 297;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: isLegal ? [215.9, 355.6] : 'a4',
  });

  const leftMarginMm = (profile.margins?.left ?? 1.38) * 25.4;
  const rightMarginMm = (profile.margins?.right ?? 0.98) * 25.4;
  const topMarginMm = (profile.margins?.top ?? 0.98) * 25.4;
  const bottomMarginMm = (profile.margins?.bottom ?? 0.98) * 25.4;
  const usableWidthMm = Math.max(40, pageWidthMm - leftMarginMm - rightMarginMm);

  const fontName = getJsPdfFontName(profile.fontFamily);
  const bodyPt = profile.bodyFontSizePt || 14;
  const lineHeightMm = bodyPt * 0.3528 * (profile.lineSpacing || 1.5);
  const paraAfterMm = (profile.paragraphAfterPt ?? 8) * 0.3528;

  // Add initial baseline offset so first line never touches top margin border
  let cursorY = topMarginMm + bodyPt * 0.3528;
  const maxCursorY = pageHeightMm - bottomMarginMm - 6; // leave 6mm room above footer
  let hasRenderedContent = false;

  const ensureSpace = (neededHeightMm: number) => {
    if (cursorY + neededHeightMm > maxCursorY) {
      doc.addPage();
      cursorY = topMarginMm + bodyPt * 0.3528;
    }
  };

  const drawWordsLine = (
    words: PositionedWord[],
    startX: number,
    availWidth: number,
    align: 'left' | 'center' | 'right' | 'justify',
    isLastLine: boolean,
    sizePt: number
  ) => {
    if (words.length === 0) return;

    doc.setFont(fontName, 'normal');
    doc.setFontSize(sizePt);
    const defaultSpaceMm = doc.getTextWidth(' ');
    const totalWordsWidth = words.reduce((acc, w) => acc + w.widthMm, 0);
    const naturalWidth = totalWordsWidth + Math.max(0, words.length - 1) * defaultSpaceMm;

    let x = startX;
    let gapMm = defaultSpaceMm;

    if (align === 'center') {
      x = startX + Math.max(0, (availWidth - naturalWidth) / 2);
    } else if (align === 'right') {
      x = startX + Math.max(0, availWidth - naturalWidth);
    } else if (align === 'justify' && !isLastLine && words.length > 1) {
      const extra = availWidth - totalWordsWidth;
      const computedGap = extra / (words.length - 1);
      // Avoid unsightly stretched gaps if single long word forced early wrap
      gapMm = computedGap <= defaultSpaceMm * 4.5 ? computedGap : defaultSpaceMm;
    }

    words.forEach((w, idx) => {
      doc.setFont(fontName, getJsPdfFontStyle(w.bold, w.italic));
      doc.setFontSize(sizePt);
      doc.text(w.word, x, cursorY);
      if (w.underline) {
        doc.setLineWidth(0.28);
        doc.setDrawColor(17, 24, 39);
        doc.line(x, cursorY + 0.9, x + w.widthMm, cursorY + 0.9);
      }
      x += w.widthMm + (idx < words.length - 1 ? gapMm : 0);
    });
  };

  const renderParagraphElement = (el: HTMLElement, defaultAlign: 'left' | 'center' | 'right' | 'justify') => {
    const rawAlign = (el.style.textAlign || el.getAttribute('align') || defaultAlign).toLowerCase();
    const align: 'left' | 'center' | 'right' | 'justify' =
      rawAlign === 'center' || rawAlign === 'right' || rawAlign === 'left' || rawAlign === 'justify'
        ? rawAlign
        : defaultAlign;

    const sizePt = el.style.fontSize
      ? Math.round((parseFontSizeToHalfPts(el.style.fontSize, bodyPt * 2) / 2) * 10) / 10
      : bodyPt;
    const stepMm = sizePt * 0.3528 * (profile.lineSpacing || 1.5);

    const rawText = (el.textContent || '').trim();
    const isCourtTitle =
      !opts?.disableCourtTitlePageBreaks &&
      (el.getAttribute('data-court-title') === 'true' || isCourtTitleHeadingText(rawText));
    if (isCourtTitle && hasRenderedContent) {
      if (cursorY > topMarginMm + sizePt * 0.3528 + 0.5) {
        doc.addPage();
        cursorY = topMarginMm + sizePt * 0.3528;
      }
    }

    const indentPt = el.style.textIndent ? parseInt(el.style.textIndent, 10) || 0 : 0;
    const firstIndentMm = align === 'left' || align === 'justify' ? indentPt * 0.3528 : 0;
    const marginTopPt = el.style.marginTop ? parseInt(el.style.marginTop, 10) || 0 : 0;
    if (marginTopPt > 0 && !(isCourtTitle && hasRenderedContent)) {
      const topGapMm = marginTopPt * 0.3528;
      if (cursorY + topGapMm < maxCursorY) {
        cursorY += topGapMm;
      }
    }

    const segments = extractInlineSegments(el, {
      bold: /^h[1-4]$/.test(el.tagName.toLowerCase()),
      italic: false,
      underline: false,
    });

    const lines = tokenizeSegmentsToLines(
      doc,
      segments,
      usableWidthMm,
      fontName,
      sizePt,
      firstIndentMm
    );

    const isLikelyHeading =
      isCourtTitle ||
      /^h[1-4]$/.test(el.tagName.toLowerCase()) ||
      (lines.length <= 2 && el.querySelector('u, b, strong') !== null && rawText.length < 95);

    // Prevent orphan heading at very bottom of page
    if (isLikelyHeading && cursorY + lines.length * stepMm + lineHeightMm * 1.8 > maxCursorY) {
      doc.addPage();
      cursorY = topMarginMm + sizePt * 0.3528;
    }

    lines.forEach((ln, idx) => {
      ensureSpace(stepMm * 0.5);
      const lineIndent = idx === 0 ? firstIndentMm : 0;
      drawWordsLine(
        ln.words,
        leftMarginMm + lineIndent,
        usableWidthMm - lineIndent,
        align,
        ln.isLastLineOfParagraph,
        sizePt
      );
      cursorY += stepMm;
    });

    if (rawText.length > 0) {
      hasRenderedContent = true;
    }
    cursorY += paraAfterMm * 0.7;
  };

  const renderTableElement = (tableEl: HTMLTableElement) => {
    hasRenderedContent = true;
    const isSolid = tableEl.getAttribute('data-border') !== 'none' && tableEl.style.borderStyle !== 'none';
    const allTrs = Array.from(tableEl.querySelectorAll<HTMLTableRowElement>('tr'));
    if (allTrs.length === 0) return;

    // Infer column count from first row
    const firstCells = Array.from(allTrs[0].querySelectorAll('th, td'));
    const colCount = Math.max(1, firstCells.length);
    const colWidthsMm: number[] = [];

    // Respect percentage widths if defined on first row cells
    let explicitSum = 0;
    const rawPercents = firstCells.map((c) => {
      const wStr = (c as HTMLElement).style.width || '';
      const m = wStr.match(/([\d.]+)%/);
      const val = m ? Number(m[1]) : 0;
      explicitSum += val;
      return val;
    });

    if (explicitSum >= 90 && explicitSum <= 105) {
      rawPercents.forEach((pct) => colWidthsMm.push((usableWidthMm * pct) / explicitSum));
    } else {
      for (let i = 0; i < colCount; i++) colWidthsMm.push(usableWidthMm / colCount);
    }

    const tableFontPt = isSolid ? Math.max(11, bodyPt - 1.5) : bodyPt;
    const cellStepMm = tableFontPt * 0.3528 * Math.min(1.4, profile.lineSpacing || 1.4);
    const cellPadX = isSolid ? 2.5 : 1;
    const cellPadY = isSolid ? 2.2 : 1.4;

    const headerTrs = Array.from(tableEl.querySelectorAll<HTMLTableRowElement>('thead > tr'));

    const measureAndPrepareRow = (tr: HTMLTableRowElement) => {
      const cells = Array.from(tr.querySelectorAll('th, td'));
      const totalSpanCols = cells.reduce((s, c) => s + (Number(c.getAttribute('colspan')) || 1), 0);
      let colCursor = 0;
      let maxLines = 1;

      const preparedCells = cells.map((cell) => {
        const htmlCell = cell as HTMLElement;
        const colspan = Number(cell.getAttribute('colspan')) || 1;
        let widthMm = 0;
        if (totalSpanCols === colCount) {
          for (let k = 0; k < colspan; k++) {
            widthMm += colWidthsMm[colCursor + k] || usableWidthMm / colCount;
          }
        } else {
          widthMm = usableWidthMm / Math.max(1, cells.length);
        }
        const xStart =
          totalSpanCols === colCount
            ? leftMarginMm + colWidthsMm.slice(0, colCursor).reduce((a, b) => a + b, 0)
            : leftMarginMm + colCursor * (usableWidthMm / Math.max(1, cells.length));
        colCursor += colspan;

        const isTh = cell.tagName.toLowerCase() === 'th';
        const segs = extractInlineSegments(htmlCell, {
          bold: isTh,
          italic: false,
          underline: false,
        });
        const lines = tokenizeSegmentsToLines(
          doc,
          segs,
          Math.max(12, widthMm - cellPadX * 2),
          fontName,
          tableFontPt,
          0
        );
        if (lines.length > maxLines) maxLines = lines.length;

        const rawAlign = (htmlCell.style.textAlign || (isTh ? 'center' : 'left')).toLowerCase();
        const align: 'left' | 'center' | 'right' | 'justify' =
          rawAlign === 'center' || rawAlign === 'right' || rawAlign === 'justify'
            ? rawAlign
            : 'left';

        return {
          xStart,
          widthMm,
          lines,
          align,
          isBottom: htmlCell.style.verticalAlign === 'bottom',
          isTh,
        };
      });

      const rowHeightMm = maxLines * cellStepMm + cellPadY * 2;
      return { preparedCells, rowHeightMm };
    };

    const drawPreparedRow = (
      prepared: ReturnType<typeof measureAndPrepareRow>,
      rowTopY: number
    ) => {
      if (isSolid) {
        doc.setDrawColor(100, 116, 139);
        doc.setLineWidth(0.25);
      }

      prepared.preparedCells.forEach((cell) => {
        if (isSolid) {
          doc.rect(cell.xStart, rowTopY, cell.widthMm, prepared.rowHeightMm);
        }
        const textBlockHeight = cell.lines.length * cellStepMm;
        const startOffsetY = cell.isBottom
          ? Math.max(cellPadY, prepared.rowHeightMm - cellPadY - textBlockHeight)
          : cellPadY;

        let localY = rowTopY + startOffsetY + tableFontPt * 0.3528 * 0.85;
        cell.lines.forEach((ln) => {
          const prevY = cursorY;
          cursorY = localY;
          drawWordsLine(
            ln.words,
            cell.xStart + cellPadX,
            Math.max(10, cell.widthMm - cellPadX * 2),
            cell.align,
            ln.isLastLineOfParagraph,
            tableFontPt
          );
          cursorY = prevY;
          localY += cellStepMm;
        });
      });
    };

    const preparedHeaderRows = headerTrs.map(measureAndPrepareRow);
    const bodyTrs = allTrs.filter((tr) => !headerTrs.includes(tr));

    let rowTopY = cursorY - bodyPt * 0.3528 * 0.7;

    const drawHeadersAtCurrentY = () => {
      preparedHeaderRows.forEach((hdr) => {
        if (rowTopY + hdr.rowHeightMm > maxCursorY) {
          doc.addPage();
          rowTopY = topMarginMm;
        }
        drawPreparedRow(hdr, rowTopY);
        rowTopY += hdr.rowHeightMm;
      });
    };

    drawHeadersAtCurrentY();

    bodyTrs.forEach((tr) => {
      const prepared = measureAndPrepareRow(tr);
      if (rowTopY + prepared.rowHeightMm > maxCursorY) {
        doc.addPage();
        rowTopY = topMarginMm;
        if (preparedHeaderRows.length > 0 && isSolid) {
          drawHeadersAtCurrentY();
        }
      }
      drawPreparedRow(prepared, rowTopY);
      rowTopY += prepared.rowHeightMm;
    });

    cursorY = rowTopY + bodyPt * 0.3528 + paraAfterMm * 0.8;
  };

  doc.setTextColor(17, 24, 39);

  if (typeof DOMParser !== 'undefined') {
    const parsed = new DOMParser().parseFromString(html || '<p></p>', 'text/html');
    const walkBody = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const txt = (node.textContent || '').trim();
        if (txt) {
          const span = document.createElement('p');
          span.textContent = txt;
          renderParagraphElement(span, 'justify');
        }
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node as HTMLElement;
      const tag = el.tagName.toLowerCase();

      if (tag === 'table') {
        renderTableElement(el as HTMLTableElement);
        return;
      }
      if (tag === 'ul' || tag === 'ol') {
        const items = Array.from(el.querySelectorAll(':scope > li'));
        items.forEach((li, i) => {
          const p = document.createElement('p');
          p.style.textAlign = 'justify';
          p.style.textIndent = '18pt';
          const prefix = tag === 'ol' ? `${i + 1}. ` : '• ';
          p.innerHTML = `${prefix}${(li as HTMLElement).innerHTML}`;
          renderParagraphElement(p, 'justify');
        });
        return;
      }
      if (tag === 'div') {
        const hasBlockChildren = Array.from(el.children).some((c) =>
          ['p', 'div', 'table', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4'].includes(
            c.tagName.toLowerCase()
          )
        );
        if (hasBlockChildren) {
          el.childNodes.forEach(walkBody);
          return;
        }
      }
      renderParagraphElement(el, 'justify');
    };
    parsed.body.childNodes.forEach(walkBody);
  }

  const out = new Uint8Array(doc.output('arraybuffer'));
  return {
    bytes: out,
    pageCount: doc.getNumberOfPages(),
  };
}

async function imageBytesToPngOrJpg(
  bytes: Uint8Array,
  mimeType: string
): Promise<{ bytes: Uint8Array; kind: 'png' | 'jpg' }> {
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') {
    return { bytes, kind: 'jpg' };
  }
  if (mimeType === 'image/png') {
    return { bytes, kind: 'png' };
  }
  // Convert WEBP / other browser-supported image into PNG via canvas
  if (typeof document !== 'undefined') {
    const safeBytes = new Uint8Array(bytes);
    const blob = new Blob([safeBytes], { type: mimeType || 'image/png' });
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || 1200;
      canvas.height = img.naturalHeight || 1600;
      const ctx = canvas.getContext('2d');
      ctx?.drawImage(img, 0, 0);
      const dataUrl = canvas.toDataURL('image/png');
      const b64 = dataUrl.split(',')[1] || '';
      return { bytes: base64ToUint8Array(b64), kind: 'png' };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return { bytes, kind: 'png' };
}

export interface CompiledCaseFileResult {
  resolvedParts: DraftPartOutput[];
  paginationManifest: CompilationPaginationManifest;
  pdfBytes: Uint8Array;
}

/**
 * Multi-pass A4 High Court Case-File Compilation Engine:
 * 1. Renders all body sections (Chronology, Memo, Affidavit, Custom) cleanly on A4.
 * 2. Inspects exact page count of every PDF/Image annexure attachment using pdf-lib.
 * 3. Fixed-point calculates exact start/end pages for Index & List of Documents.
 * 4. Merges all sections, separator sheets, actual PDF pages, and proportional images into a single A4 print-ready PDF.
 * 5. Stamps continuous "Page X of Y" cleanly across all pages.
 */
export async function compileCompleteCaseFile(
  rawParts: DraftPartOutput[],
  matter: CaseMatter,
  profile: CourtFormattingProfile = DEFAULT_PAGE_SETUP
): Promise<CompiledCaseFileResult> {
  const parts = rawParts.map((p) => ({ ...p }));
  const enabledParts = parts.filter((p) => p.enabled);

  const indexPart = enabledParts.find((p) => p.role === 'index');
  const listPart = enabledParts.find((p) => p.role === 'list_of_documents');
  const bodyParts = enabledParts.filter(
    (p) => p.role !== 'index' && p.role !== 'list_of_documents'
  );

  // Render body parts once to get exact actual page counts
  const renderedBodyMap = new Map<string, { bytes: Uint8Array; pageCount: number }>();
  for (const part of bodyParts) {
    const rendered = renderHtmlFragmentToJsPdf(part.htmlContent, profile);
    renderedBodyMap.set(part.id, rendered);
  }

  // Inspect actual annexure attachment page counts (skipped for standalone affidavits)
  const annexureCounts: Array<{
    annexure: AnnexureItem;
    hasSeparator: boolean;
    docPages: number;
    totalPages: number;
  }> = [];

  const activeAnnexures =
    matter.draftingMode === 'standalone_affidavit' ? [] : matter.annexures;

  for (const anx of activeAnnexures) {
    const hasSeparator =
      anx.includeSeparatorSheet !== undefined
        ? anx.includeSeparatorSheet
        : matter.includeAnnexureSeparators !== false;
    let docPages = 1;
    if (anx.attachmentBase64 && anx.attachmentMimeType === 'application/pdf') {
      docPages = await detectAttachmentPageCount(anx.attachmentBase64, anx.attachmentMimeType);
    }
    annexureCounts.push({
      annexure: anx,
      hasSeparator,
      docPages,
      totalPages: (hasSeparator ? 1 : 0) + docPages,
    });
  }

  // Fixed-point loop to resolve Index & List of Documents pagination accurately
  let indexPagesCount = 1;
  let listPagesCount = listPart ? 1 : 0;
  let finalIndexHtml = indexPart?.htmlContent || '';
  let finalListHtml = listPart?.htmlContent || '';
  let indexBytes: Uint8Array = new Uint8Array();
  let listBytes: Uint8Array = new Uint8Array();
  let indexEntries: CompiledIndexEntry[] = [];
  let docListEntries: CompiledAnnexurePageEntry[] = [];
  let totalPages = 0;

  for (let pass = 0; pass < 3; pass++) {
    let cursorPage = 1;
    const passIndexEntries: CompiledIndexEntry[] = [];
    const passDocListEntries: CompiledAnnexurePageEntry[] = [];

    if (indexPart) {
      const start = cursorPage;
      const end = start + indexPagesCount - 1;
      indexPart.startPage = start;
      indexPart.endPage = end;
      passIndexEntries.push({
        sNo: passIndexEntries.length + 1,
        particulars: 'Index',
        pageLabel: formatPageRangeLabel(start, end),
        startPage: start,
        endPage: end,
        role: 'index',
      });
      cursorPage = end + 1;
    }

    for (const bp of bodyParts) {
      const count = renderedBodyMap.get(bp.id)?.pageCount || 1;
      const start = cursorPage;
      const end = start + count - 1;
      bp.startPage = start;
      bp.endPage = end;
      const cleanTitle =
        bp.role === 'memo' && matter.draftingMode === 'pending_application'
          ? matter.pendingAppConfig?.applicationTitle || 'Interlocutory Application'
          : bp.title.replace(/^\d+\.\s*/, '');
      passIndexEntries.push({
        sNo: passIndexEntries.length + 1,
        particulars: cleanTitle,
        pageLabel: formatPageRangeLabel(start, end),
        startPage: start,
        endPage: end,
        role: bp.role,
      });
      cursorPage = end + 1;
    }

    if (listPart) {
      const start = cursorPage;
      const end = start + Math.max(1, listPagesCount) - 1;
      listPart.startPage = start;
      listPart.endPage = end;
      passIndexEntries.push({
        sNo: passIndexEntries.length + 1,
        particulars: 'List of Documents / Annexures',
        pageLabel: formatPageRangeLabel(start, end),
        startPage: start,
        endPage: end,
        role: 'list_of_documents',
      });
      cursorPage = end + 1;
    }

    // Calculate exact page ranges for every Annexure + attached PDF/image
    annexureCounts.forEach((item, idx) => {
      const start = cursorPage;
      const end = start + item.totalPages - 1;
      const label = formatPageRangeLabel(start, end);
      passDocListEntries.push({
        sNo: idx + 1,
        annexureId: item.annexure.id,
        annexureNo: item.annexure.label,
        description: item.annexure.description || 'Supporting Document',
        date: item.annexure.date || '—',
        pageLabel: label,
        startPage: start,
        endPage: end,
        hasAttachment: Boolean(item.annexure.attachmentBase64),
        attachmentFileName: item.annexure.attachmentFileName,
      });
      passIndexEntries.push({
        sNo: passIndexEntries.length + 1,
        particulars: `${item.annexure.label} — ${item.annexure.description || 'Document'}`,
        pageLabel: label,
        startPage: start,
        endPage: end,
        role: 'annexure_item',
        annexureId: item.annexure.id,
      });
      cursorPage = end + 1;
    });

    totalPages = cursorPage - 1;

    // Re-generate Index and List of Documents HTML with actual page numbers
    if (indexPart) {
      finalIndexHtml = buildIndexHtml(matter, passIndexEntries);
      const renderedIdx = renderHtmlFragmentToJsPdf(finalIndexHtml, profile);
      indexBytes = renderedIdx.bytes;
      const nextIdxCount = renderedIdx.pageCount;

      let nextListCount = listPagesCount;
      if (listPart) {
        finalListHtml = buildListOfDocumentsHtml(matter, passDocListEntries);
        const renderedLst = renderHtmlFragmentToJsPdf(finalListHtml, profile);
        listBytes = renderedLst.bytes;
        nextListCount = renderedLst.pageCount;
      }

      indexEntries = passIndexEntries;
      docListEntries = passDocListEntries;

      if (nextIdxCount === indexPagesCount && nextListCount === listPagesCount) {
        break;
      }
      indexPagesCount = nextIdxCount;
      listPagesCount = nextListCount;
    } else {
      indexEntries = passIndexEntries;
      docListEntries = passDocListEntries;
      break;
    }
  }

  // Update HTML content on resolved parts
  const resolvedParts = parts.map((p) => {
    if (p.role === 'index' && p.enabled) {
      return { ...p, htmlContent: finalIndexHtml };
    }
    if (p.role === 'list_of_documents' && p.enabled) {
      return { ...p, htmlContent: finalListHtml };
    }
    return p;
  });

  // Assemble unified print-ready A4 PDF with pdf-lib
  const mergedPdf = await PDFDocument.create();
  const isLegal = profile.paperSize === 'LEGAL';
  const a4WidthPts = (isLegal ? 215.9 : 210) * 2.83464567; // 595.28 pts for A4
  const a4HeightPts = (isLegal ? 355.6 : 297) * 2.83464567; // 841.89 pts for A4

  const appendPdfBytes = async (pdfBytes: Uint8Array) => {
    const srcDoc = await PDFDocument.load(pdfBytes);
    const copied = await mergedPdf.copyPages(srcDoc, srcDoc.getPageIndices());
    copied.forEach((p) => mergedPdf.addPage(p));
  };

  if (indexPart && indexBytes.byteLength > 0) {
    await appendPdfBytes(indexBytes);
  }
  for (const bp of bodyParts) {
    const rendered = renderedBodyMap.get(bp.id);
    if (rendered) {
      await appendPdfBytes(rendered.bytes);
    }
  }
  if (listPart && listBytes.byteLength > 0) {
    await appendPdfBytes(listBytes);
  }

  // Append each Annexure (Separator + Actual PDF / Image / Pending Sheet)
  for (const item of annexureCounts) {
    if (item.hasSeparator) {
      const sepHtml = buildAnnexureSeparatorHtml(item.annexure);
      const sepRendered = renderHtmlFragmentToJsPdf(sepHtml, profile);
      await appendPdfBytes(sepRendered.bytes);
    }

    const anx = item.annexure;
    if (anx.attachmentBase64 && anx.attachmentMimeType === 'application/pdf') {
      try {
        const attBytes = base64ToUint8Array(anx.attachmentBase64);
        const srcPdf = await PDFDocument.load(attBytes, { ignoreEncryption: true });
        const pageIndices = srcPdf.getPageIndices();
        for (const pIdx of pageIndices) {
          const srcPage = srcPdf.getPage(pIdx);
          const targetPage = mergedPdf.addPage([a4WidthPts, a4HeightPts]);
          try {
            if (srcPage.node.Contents()) {
              const embeddedPage = await mergedPdf.embedPage(srcPage);
              const marginPts = 28; // clean visual breathing margin so no annexure edge ever clips
              const availW = a4WidthPts - marginPts * 2;
              const availH = a4HeightPts - marginPts * 2 - 16; // leave footer space
              const scale = Math.min(availW / embeddedPage.width, availH / embeddedPage.height, 1.0);
              const drawW = embeddedPage.width * scale;
              const drawH = embeddedPage.height * scale;
              targetPage.drawPage(embeddedPage, {
                x: (a4WidthPts - drawW) / 2,
                y: marginPts + 16 + (availH - drawH) / 2,
                width: drawW,
                height: drawH,
              });
            }
          } catch {
            // Blank/contentless source page preserves page count on A4 cleanly
          }
        }
      } catch {
        const errSheet = renderHtmlFragmentToJsPdf(
          `<p style="text-align:center; margin-top:80pt;"><b>${escapeHtml(
            anx.label
          )}</b></p><p style="text-align:center;">Unable to decode attached PDF (${escapeHtml(
            anx.attachmentFileName || 'file.pdf'
          )}). Ensure the PDF is unencrypted.</p>`,
          profile
        );
        await appendPdfBytes(errSheet.bytes);
      }
    } else if (anx.attachmentBase64 && anx.attachmentMimeType?.startsWith('image/')) {
      try {
        const rawBytes = base64ToUint8Array(anx.attachmentBase64);
        const converted = await imageBytesToPngOrJpg(rawBytes, anx.attachmentMimeType);
        const img =
          converted.kind === 'jpg'
            ? await mergedPdf.embedJpg(converted.bytes)
            : await mergedPdf.embedPng(converted.bytes);
        const targetPage = mergedPdf.addPage([a4WidthPts, a4HeightPts]);
        const marginPts = 36;
        const availW = a4WidthPts - marginPts * 2;
        const availH = a4HeightPts - marginPts * 2 - 16;
        const dims = img.scaleToFit(availW, availH);
        targetPage.drawImage(img, {
          x: (a4WidthPts - dims.width) / 2,
          y: marginPts + 16 + (availH - dims.height) / 2,
          width: dims.width,
          height: dims.height,
        });
      } catch {
        const errSheet = renderHtmlFragmentToJsPdf(
          `<p style="text-align:center; margin-top:80pt;"><b>${escapeHtml(
            anx.label
          )}</b></p><p style="text-align:center;">Image attachment could not be rendered.</p>`,
          profile
        );
        await appendPdfBytes(errSheet.bytes);
      }
    } else {
      const placeholderSheet = renderHtmlFragmentToJsPdf(
        `<p style="text-align:center; margin-top:110pt;"><b><u>${escapeHtml(
          anx.label.toUpperCase()
        )} — DOCUMENT ATTACHMENT SLOT</u></b></p>
         <p style="text-align:center; margin-top:12pt;">${escapeHtml(
           anx.description || '[DOCUMENT DESCRIPTION]'
         )}</p>
         <p style="text-align:center; margin-top:16pt;"><i>Attach actual PDF or Image copy in Drafting Studio → Annexures to merge original pages here.</i></p>`,
        profile
      );
      await appendPdfBytes(placeholderSheet.bytes);
    }
  }

  // Stamp continuous Page X of Y cleanly across entire compilation
  const pages = mergedPdf.getPages();
  const actualTotalPages = pages.length;
  if (profile.includeRunningHeaderFooter && actualTotalPages > 0) {
    const helvetica = await mergedPdf.embedFont(StandardFonts.TimesRoman);
    const rightMarginPts = (profile.margins?.right ?? 0.98) * 72;
    pages.forEach((page, i) => {
      const label = `Page ${i + 1} of ${actualTotalPages}`;
      const textWidth = helvetica.widthOfTextAtSize(label, 9.5);
      const x = a4WidthPts - rightMarginPts - textWidth;
      const y = 18;
      // Crisp opaque backing behind page number so scanned annexure borders never clash
      page.drawRectangle({
        x: x - 4,
        y: y - 3,
        width: textWidth + 8,
        height: 13,
        color: rgb(1, 1, 1),
      });
      page.drawText(label, {
        x,
        y,
        size: 9.5,
        font: helvetica,
        color: rgb(0.25, 0.3, 0.38),
      });
    });
  }

  const finalPdfBytes = await mergedPdf.save();

  return {
    resolvedParts,
    paginationManifest: {
      totalPages: actualTotalPages || totalPages,
      indexEntries,
      documentListEntries: docListEntries,
      generatedAt: new Date().toISOString(),
    },
    pdfBytes: new Uint8Array(finalPdfBytes),
  };
}

export async function generatePdfFromDraft(
  draft: LegalDraft,
  profileOverride?: CourtFormattingProfile,
  matter?: CaseMatter
): Promise<Uint8Array> {
  const profile = profileOverride || draft.formattingProfile || DEFAULT_PAGE_SETUP;
  const enabledParts = (draft.parts || []).filter((p) => p.enabled);

  if (enabledParts.length > 0 && matter) {
    const compiled = await compileCompleteCaseFile(draft.parts, matter, profile);
    return compiled.pdfBytes;
  }

  if (enabledParts.length > 0) {
    const mergedPdf = await PDFDocument.create();
    for (const part of enabledParts) {
      const rendered = renderHtmlFragmentToJsPdf(part.htmlContent, profile);
      const src = await PDFDocument.load(rendered.bytes);
      const copied = await mergedPdf.copyPages(src, src.getPageIndices());
      copied.forEach((p) => mergedPdf.addPage(p));
    }
    const pages = mergedPdf.getPages();
    if (profile.includeRunningHeaderFooter && pages.length > 0) {
      const times = await mergedPdf.embedFont(StandardFonts.TimesRoman);
      const rightMarginPts = (profile.margins?.right ?? 0.98) * 72;
      pages.forEach((page, i) => {
        const label = `Page ${i + 1} of ${pages.length}`;
        const w = times.widthOfTextAtSize(label, 9.5);
        page.drawText(label, {
          x: page.getWidth() - rightMarginPts - w,
          y: 18,
          size: 9.5,
          font: times,
          color: rgb(0.25, 0.3, 0.38),
        });
      });
    }
    return new Uint8Array(await mergedPdf.save());
  }

  // Plain-text fallback
  const rendered = renderHtmlFragmentToJsPdf(
    `<p>${escapeHtml(draft.renderedFullText).replace(/\n/g, '<br>')}</p>`,
    profile
  );
  return rendered.bytes;
}

export async function generateSinglePageMentionMemoPdf(
  html: string,
  profileOverride?: Partial<CourtFormattingProfile>
): Promise<{ bytes: Uint8Array; pageCount: number; fittedFontPt: number }> {
  const baseProfile: CourtFormattingProfile = {
    paperSize: 'A4',
    fontFamily: profileOverride?.fontFamily || 'Times New Roman',
    bodyFontSizePt: profileOverride?.bodyFontSizePt || 12,
    headingFontSizePt: profileOverride?.headingFontSizePt || 13,
    lineSpacing: profileOverride?.lineSpacing || 1.5,
    paragraphAfterPt: profileOverride?.paragraphAfterPt ?? 4,
    margins: profileOverride?.margins || {
      top: 0.75,
      bottom: 0.7,
      left: 1.1,
      right: 0.75,
    },
    includeRunningHeaderFooter: false,
  };

  const candidates: Array<{ fontPt: number; lineSpacing: number; afterPt: number; marginScale: number }> = [
    { fontPt: baseProfile.bodyFontSizePt, lineSpacing: baseProfile.lineSpacing, afterPt: baseProfile.paragraphAfterPt, marginScale: 1 },
    { fontPt: 11, lineSpacing: 1.5, afterPt: 3, marginScale: 0.9 },
    { fontPt: 10.5, lineSpacing: 1.5, afterPt: 2, marginScale: 0.82 },
    { fontPt: 9.5, lineSpacing: 1.35, afterPt: 2, marginScale: 0.75 },
  ];

  let lastBytes: Uint8Array | null = null;
  let lastCount = 1;
  let usedFontPt = baseProfile.bodyFontSizePt;

  for (const c of candidates) {
    const attemptProfile: CourtFormattingProfile = {
      ...baseProfile,
      bodyFontSizePt: c.fontPt,
      lineSpacing: c.lineSpacing,
      paragraphAfterPt: c.afterPt,
      margins: {
        top: Math.max(0.55, baseProfile.margins.top * c.marginScale),
        bottom: Math.max(0.55, baseProfile.margins.bottom * c.marginScale),
        left: Math.max(0.85, baseProfile.margins.left * c.marginScale),
        right: Math.max(0.55, baseProfile.margins.right * c.marginScale),
      },
    };
    const rendered = renderHtmlFragmentToJsPdf(html, attemptProfile, {
      disableCourtTitlePageBreaks: true,
    });
    lastBytes = rendered.bytes;
    lastCount = rendered.pageCount;
    usedFontPt = c.fontPt;
    if (rendered.pageCount <= 1) {
      return { bytes: rendered.bytes, pageCount: 1, fittedFontPt: c.fontPt };
    }
  }

  // Hard guarantee single page: keep page 1 if extraordinarily long text overflowed
  const pdfDoc = await PDFDocument.load(lastBytes || new Uint8Array(0));
  while (pdfDoc.getPageCount() > 1) {
    pdfDoc.removePage(pdfDoc.getPageCount() - 1);
  }
  const singleBytes = new Uint8Array(await pdfDoc.save());
  return { bytes: singleBytes, pageCount: lastCount > 1 ? 1 : lastCount, fittedFontPt: usedFontPt };
}

export function triggerDownloadBytes(
  bytes: Uint8Array,
  fileName: string,
  mimeType: string
): void {
  const safeCopy = new Uint8Array(bytes);
  const blob = new Blob([safeCopy], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
