import JSZip from 'jszip';
import type {
  CloneEditOperation,
  CourtPaperSize,
  PageMarginsInches,
  TemplateArchiveFormat,
  TemplateBlockFormatting,
  TemplateBlueprint,
  TemplateBlueprintNode,
  TemplateFormattingDetailProfile,
  TemplateIndentProfile,
  TemplateNodeLockMode,
  TemplateProceedingFamily,
  TemplateProceedingSignalReport,
  TemplateSlotCategory,
  TemplateSlotRole,
  TemplateSpacingProfile,
  TemplateStructuralClass,
  TemplateTablePurpose,
} from '../src/types/legal';

interface XmlSpan {
  tag: string;
  start: number;
  openTagEnd: number;
  closeTagStart: number;
  end: number;
  attrs: string;
}

interface ScannedBlock {
  nodeId: string;
  xmlPart: string;
  kind: 'paragraph' | 'heading' | 'table_row';
  start: number;
  end: number;
  rawXml: string;
  text: string;
  cells?: string[];
  cellHasNumPr?: boolean[];
  hasTableBorders?: boolean;
  styleName?: string;
  isListItem: boolean;
  listItemStart?: number;
  listItemEnd?: number;
  numberingPrefix?: string;
  numberingSeparator?: '\t' | ' ';
  trailingSpacerStart?: number;
  trailingSpacerEnd?: number;
  trailingSpacerXml?: string;
  spacing?: TemplateSpacingProfile;
  formatting?: TemplateBlockFormatting;
  indent?: TemplateIndentProfile;
}

interface IndexedArchiveData {
  archiveFormat: TemplateArchiveFormat;
  xmlParts: Map<string, string>;
  blocks: ScannedBlock[];
  spansByNodeId: Map<string, ScannedBlock>;
  defaultSpacing: TemplateSpacingProfile;
  defaultTypography: {
    fontFamily?: string;
    fontSizePt?: number;
    marginsIn?: PageMarginsInches;
    paperSize?: CourtPaperSize;
  };
  formattingProfile: TemplateFormattingDetailProfile;
}

export function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function unescapeXml(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Balanced XML tag scanner that preserves exact character offsets in the source XML
 * while cleanly ignoring comments, CDATA, processing instructions, and '>' inside quoted attributes.
 */
function scanBalancedElements(xml: string, targetTags: Set<string>): XmlSpan[] {
  const results: XmlSpan[] = [];
  const stack: Array<{ tag: string; start: number; openTagEnd: number; attrs: string }> = [];
  const len = xml.length;
  let i = 0;

  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) break;

    if (xml.startsWith('<!--', lt)) {
      const endComment = xml.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    if (xml.startsWith('<![CDATA[', lt)) {
      const endCdata = xml.indexOf(']]>', lt + 9);
      i = endCdata === -1 ? len : endCdata + 3;
      continue;
    }

    if (xml.startsWith('<?', lt)) {
      const endPi = xml.indexOf('?>', lt + 2);
      i = endPi === -1 ? len : endPi + 2;
      continue;
    }

    if (xml.startsWith('<!', lt)) {
      const endDecl = xml.indexOf('>', lt + 2);
      i = endDecl === -1 ? len : endDecl + 1;
      continue;
    }

    let j = lt + 1;
    let quote: '"' | "'" | null = null;
    while (j < len) {
      const ch = xml[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else {
        if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '>') {
          break;
        }
      }
      j++;
    }
    if (j >= len) break;

    const tagContent = xml.slice(lt + 1, j);
    const isClosing = tagContent.startsWith('/');
    const isSelfClosing = !isClosing && tagContent.endsWith('/');

    if (isClosing) {
      const closeName = tagContent.slice(1).trim().split(/[\s/]/)[0];
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s].tag === closeName) {
          const popped = stack[s];
          stack.length = s;
          if (targetTags.has(closeName)) {
            results.push({
              tag: closeName,
              start: popped.start,
              openTagEnd: popped.openTagEnd,
              closeTagStart: lt,
              end: j + 1,
              attrs: popped.attrs,
            });
          }
          break;
        }
      }
    } else {
      const cleaned = isSelfClosing ? tagContent.slice(0, -1) : tagContent;
      const spaceIdx = cleaned.search(/\s/);
      const openName = spaceIdx === -1 ? cleaned : cleaned.slice(0, spaceIdx);
      const attrs = spaceIdx === -1 ? '' : cleaned.slice(spaceIdx);

      if (isSelfClosing) {
        if (targetTags.has(openName)) {
          results.push({
            tag: openName,
            start: lt,
            openTagEnd: j + 1,
            closeTagStart: j + 1,
            end: j + 1,
            attrs,
          });
        }
      } else {
        stack.push({
          tag: openName,
          start: lt,
          openTagEnd: j + 1,
          attrs,
        });
      }
    }

    i = j + 1;
  }

  results.sort((a, b) => a.start - b.start);
  return results;
}

function extractDocxParagraphText(pXml: string): string {
  const parts: string[] = [];
  const tokenRegex =
    /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br(?:\s[^>]*)?\/>|<w:cr(?:\s[^>]*)?\/>/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(pXml)) !== null) {
    if (match[1] !== undefined) {
      parts.push(unescapeXml(match[1]));
    } else if (match[0].startsWith('<w:tab')) {
      parts.push('\t');
    } else {
      parts.push('\n');
    }
  }
  return parts.join('').replace(/\r/g, '');
}

function extractOdtParagraphText(pXml: string): string {
  const normalized = pXml
    .replace(/<text:line-break\s*\/>/g, '\n')
    .replace(/<text:tab\s*\/>/g, '\t')
    .replace(/<text:s\s+text:c="(\d+)"\s*\/>/g, (_m, c) => ' '.repeat(Math.min(20, Number(c) || 1)))
    .replace(/<text:s\s*\/>/g, ' ')
    .replace(/<[^>]+>/g, '');
  return unescapeXml(normalized).replace(/\r/g, '');
}

function extractNumberingMeta(
  text: string
): { prefix: string; separator: '\t' | ' ' } | undefined {
  const trimmed = text.trimStart();
  const match = trimmed.match(
    /^(\([ivxIVX]{1,6}\)|[ivxIVX]{1,6}[\.\)]|\(\d{1,3}\)|\d{1,2}\.\d{1,2}\.?|\d{1,3}[\.\)]|\([a-zA-Z]{1,3}\)|[a-zA-Z][\.\)])([ \t\u00A0]+)/
  );
  if (!match) return undefined;
  return {
    prefix: match[1],
    separator: match[2].includes('\t') ? '\t' : ' ',
  };
}

function isRangeInside(innerStart: number, innerEnd: number, outerSpans: XmlSpan[]): XmlSpan | undefined {
  return outerSpans.find((o) => innerStart >= o.start && innerEnd <= o.end);
}

interface DocxStyleProps {
  basedOn?: string;
  spacing: TemplateSpacingProfile;
  formatting: TemplateBlockFormatting;
}

function parseDocxSpacingTag(xml: string, bodyFontSizePt = 12): TemplateSpacingProfile {
  const spMatch = xml.match(/<w:spacing\b([^>]*)\/?>/);
  if (!spMatch) return {};
  const attrs = spMatch[1];
  const res: TemplateSpacingProfile = {};
  const beforeM = attrs.match(/w:before="(-?\d+)"/);
  if (beforeM) res.beforePt = Math.round((Number(beforeM[1]) / 20) * 10) / 10;
  const afterM = attrs.match(/w:after="(-?\d+)"/);
  if (afterM) res.afterPt = Math.round((Number(afterM[1]) / 20) * 10) / 10;
  const lineM = attrs.match(/w:line="(\d+)"/);
  const ruleM = attrs.match(/w:lineRule="([^"]+)"/);
  if (lineM) {
    const val = Number(lineM[1]);
    const rule = ruleM?.[1] || 'auto';
    if (rule === 'auto') {
      res.lineSpacing = Math.round((val / 240) * 100) / 100;
    } else {
      const pt = val / 20;
      res.lineSpacing = Math.round((pt / Math.max(8, bodyFontSizePt)) * 100) / 100;
    }
  }
  return res;
}

function parseDocxRPrProps(rPrXml: string): {
  formatting: TemplateBlockFormatting;
  letterSpacingPt?: number;
} {
  const formatting: TemplateBlockFormatting = {};
  let letterSpacingPt: number | undefined;
  if (!rPrXml) return { formatting };

  const fontM = rPrXml.match(/w:ascii="([^"]+)"/) || rPrXml.match(/w:cs="([^"]+)"/);
  if (fontM) formatting.fontFamily = fontM[1];
  const szM = rPrXml.match(/<w:sz\s+w:val="(\d+)"/);
  if (szM) formatting.fontSizePt = Math.round((Number(szM[1]) / 2) * 10) / 10;

  if (/<w:b(?:\s+w:val="(?:1|true|on)")?\s*\/>/.test(rPrXml)) {
    formatting.bold = true;
  } else if (/<w:b\s+w:val="(?:0|false|off)"\s*\/>/.test(rPrXml)) {
    formatting.bold = false;
  }

  if (/<w:i(?:\s+w:val="(?:1|true|on)")?\s*\/>/.test(rPrXml)) {
    formatting.italic = true;
  } else if (/<w:i\s+w:val="(?:0|false|off)"\s*\/>/.test(rPrXml)) {
    formatting.italic = false;
  }

  const uMatch = rPrXml.match(/<w:u\b([^>]*)\/?>/);
  if (uMatch) {
    const valM = uMatch[1].match(/w:val="([^"]+)"/);
    formatting.underline = !valM || valM[1] !== 'none';
  }

  const kernSp = rPrXml.match(/<w:spacing\s+w:val="(-?\d+)"\s*\/?>/);
  if (kernSp) {
    letterSpacingPt = Math.round((Number(kernSp[1]) / 20) * 10) / 10;
  }

  return { formatting, letterSpacingPt };
}

function parseDocxStylesContext(stylesXml: string): {
  listStyleIds: Set<string>;
  docDefaultSpacing: TemplateSpacingProfile;
  docDefaultFormatting: TemplateBlockFormatting;
  resolvedStyles: Map<string, { spacing: TemplateSpacingProfile; formatting: TemplateBlockFormatting }>;
} {
  const listStyleIds = new Set<string>();
  const rawStyles = new Map<string, DocxStyleProps>();
  let docDefaultSpacing: TemplateSpacingProfile = {};
  let docDefaultFormatting: TemplateBlockFormatting = { fontFamily: 'Times New Roman', fontSizePt: 12 };

  if (!stylesXml) {
    return { listStyleIds, docDefaultSpacing, docDefaultFormatting, resolvedStyles: new Map() };
  }

  const docDefaultsSpan = scanBalancedElements(stylesXml, new Set(['w:docDefaults']))[0];
  if (docDefaultsSpan) {
    const ddXml = stylesXml.slice(docDefaultsSpan.start, docDefaultsSpan.end);
    const rPrDef = ddXml.match(/<w:rPrDefault>([\s\S]*?)<\/w:rPrDefault>/)?.[1] || '';
    const rPrInner = rPrDef.match(/<w:rPr\b[\s\S]*?<\/w:rPr>/)?.[0] || '';
    const parsedR = parseDocxRPrProps(rPrInner);
    docDefaultFormatting = { ...docDefaultFormatting, ...parsedR.formatting };
    if (parsedR.letterSpacingPt !== undefined) {
      docDefaultSpacing.letterSpacingPt = parsedR.letterSpacingPt;
    }
    const pPrDef = ddXml.match(/<w:pPrDefault>([\s\S]*?)<\/w:pPrDefault>/)?.[1] || '';
    docDefaultSpacing = {
      ...docDefaultSpacing,
      ...parseDocxSpacingTag(pPrDef, docDefaultFormatting.fontSizePt || 12),
    };
  }

  const styleSpans = scanBalancedElements(stylesXml, new Set(['w:style']));
  const basedOnMap = new Map<string, string>();
  for (const sp of styleSpans) {
    const slice = stylesXml.slice(sp.start, sp.end);
    const idMatch = sp.attrs.match(/w:styleId="([^"]+)"/);
    if (!idMatch) continue;
    const styleId = idMatch[1];
    if (/<w:numPr[\s>]/.test(slice) && !/<w:numId\s+w:val="0"/.test(slice)) {
      listStyleIds.add(styleId);
    }
    const baseMatch = slice.match(/<w:basedOn\s+w:val="([^"]+)"/);
    if (baseMatch) {
      basedOnMap.set(styleId, baseMatch[1]);
    }

    const rPrXml = slice.match(/<w:rPr\b[\s\S]*?<\/w:rPr>/)?.[0] || '';
    const pPrXml = slice.match(/<w:pPr\b[\s\S]*?<\/w:pPr>/)?.[0] || '';
    const parsedR = parseDocxRPrProps(rPrXml);
    const jcMatch = pPrXml.match(/<w:jc\s+w:val="([^"]+)"/);
    if (jcMatch) {
      const v = jcMatch[1].toLowerCase();
      parsedR.formatting.align =
        v === 'both' ? 'justify' : v === 'center' || v === 'right' || v === 'left' ? v : undefined;
    }
    const spacing = parseDocxSpacingTag(
      pPrXml,
      parsedR.formatting.fontSizePt || docDefaultFormatting.fontSizePt || 12
    );
    if (parsedR.letterSpacingPt !== undefined) spacing.letterSpacingPt = parsedR.letterSpacingPt;

    rawStyles.set(styleId, {
      basedOn: baseMatch?.[1],
      spacing,
      formatting: parsedR.formatting,
    });
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const [styleId, parentId] of basedOnMap.entries()) {
      if (!listStyleIds.has(styleId) && listStyleIds.has(parentId)) {
        listStyleIds.add(styleId);
        changed = true;
      }
    }
  }

  const resolvedStyles = new Map<
    string,
    { spacing: TemplateSpacingProfile; formatting: TemplateBlockFormatting }
  >();
  const resolveStyle = (
    id: string,
    seen = new Set<string>()
  ): { spacing: TemplateSpacingProfile; formatting: TemplateBlockFormatting } => {
    if (resolvedStyles.has(id)) return resolvedStyles.get(id)!;
    if (seen.has(id)) return { spacing: { ...docDefaultSpacing }, formatting: { ...docDefaultFormatting } };
    seen.add(id);
    const raw = rawStyles.get(id);
    if (!raw) return { spacing: { ...docDefaultSpacing }, formatting: { ...docDefaultFormatting } };
    const parent = raw.basedOn
      ? resolveStyle(raw.basedOn, seen)
      : { spacing: { ...docDefaultSpacing }, formatting: { ...docDefaultFormatting } };
    const merged = {
      spacing: { ...parent.spacing, ...raw.spacing },
      formatting: { ...parent.formatting, ...raw.formatting },
    };
    resolvedStyles.set(id, merged);
    return merged;
  };
  for (const id of rawStyles.keys()) {
    resolveStyle(id);
  }

  const normalStyle = resolvedStyles.get('Normal');
  if (normalStyle) {
    docDefaultSpacing = { ...docDefaultSpacing, ...normalStyle.spacing };
    docDefaultFormatting = { ...docDefaultFormatting, ...normalStyle.formatting };
  }

  return { listStyleIds, docDefaultSpacing, docDefaultFormatting, resolvedStyles };
}

function parseDocxIndentAndTabs(pPrXml: string): TemplateIndentProfile | undefined {
  if (!pPrXml) return undefined;
  const indent: TemplateIndentProfile = {};
  const indMatch = pPrXml.match(/<w:ind\b([^>]*)\/?>/);
  if (indMatch) {
    const attrs = indMatch[1];
    const toPt = (name: string) => {
      const m = attrs.match(new RegExp(`w:${name}="(-?\\d+)"`));
      return m ? Math.round((Number(m[1]) / 20) * 10) / 10 : undefined;
    };
    const leftPt = toPt('left') ?? toPt('start');
    const rightPt = toPt('right') ?? toPt('end');
    const firstLinePt = toPt('firstLine');
    const hangingPt = toPt('hanging');
    if (leftPt !== undefined) indent.leftPt = leftPt;
    if (rightPt !== undefined) indent.rightPt = rightPt;
    if (firstLinePt !== undefined) indent.firstLinePt = firstLinePt;
    if (hangingPt !== undefined) indent.hangingPt = hangingPt;
  }
  const tabMatches = Array.from(pPrXml.matchAll(/<w:tab\b[^>]*w:pos="(-?\d+)"[^>]*\/?>/g));
  if (tabMatches.length > 0) {
    indent.tabStopsPt = tabMatches
      .map((m) => Math.round((Number(m[1]) / 20) * 10) / 10)
      .filter((v) => !Number.isNaN(v));
  }
  return Object.keys(indent).length > 0 ? indent : undefined;
}

function extractDocxParagraphStyleAndSpacing(
  pXml: string,
  stylesCtx: ReturnType<typeof parseDocxStylesContext>
): { spacing: TemplateSpacingProfile; formatting: TemplateBlockFormatting; indent?: TemplateIndentProfile } {
  const pStyleMatch = pXml.match(/<w:pStyle\s+w:val="([^"]+)"/);
  const styleId = pStyleMatch?.[1] || 'Normal';
  const base = stylesCtx.resolvedStyles.get(styleId) || {
    spacing: { ...stylesCtx.docDefaultSpacing },
    formatting: { ...stylesCtx.docDefaultFormatting },
  };
  const pPrXml = pXml.match(/<w:pPr\b[\s\S]*?<\/w:pPr>|<w:pPr\b[^>]*\/>/)?.[0] || '';
  const jcMatch = pPrXml.match(/<w:jc\s+w:val="([^"]+)"/);
  const alignRaw = jcMatch?.[1]?.toLowerCase();
  const inlineAlign: TemplateBlockFormatting['align'] | undefined =
    alignRaw === 'both'
      ? 'justify'
      : alignRaw === 'center' || alignRaw === 'right' || alignRaw === 'left'
        ? alignRaw
        : undefined;

  // Grab dominant/first non-empty run's rPr for formatting & letter spacing
  const firstRunRPr = pXml.match(/<w:r\b[^>]*>[\s\S]*?(<w:rPr\b[\s\S]*?<\/w:rPr>)/)?.[1] || '';
  const pPrRPr = pPrXml.match(/<w:rPr\b[\s\S]*?<\/w:rPr>/)?.[0] || '';
  const rParsed = parseDocxRPrProps(firstRunRPr || pPrRPr);

  const fontSizePt = rParsed.formatting.fontSizePt ?? base.formatting.fontSizePt ?? 12;
  const pSpacing = parseDocxSpacingTag(pPrXml, fontSizePt);
  const indent = parseDocxIndentAndTabs(pPrXml);

  const spacing: TemplateSpacingProfile = {
    ...base.spacing,
    ...pSpacing,
    ...(rParsed.letterSpacingPt !== undefined ? { letterSpacingPt: rParsed.letterSpacingPt } : {}),
  };

  const formatting: TemplateBlockFormatting = {
    ...base.formatting,
    ...rParsed.formatting,
    ...(inlineAlign ? { align: inlineAlign } : {}),
  };

  return { spacing, formatting, indent };
}

function parseOdtLengthToPt(raw: string | undefined): number | undefined {
  if (!raw || raw === 'normal') return undefined;
  const m = raw.trim().match(/^(-?[\d.]+)\s*(pt|in|cm|mm|px)?$/i);
  if (!m) return undefined;
  const val = Number(m[1]);
  const unit = (m[2] || 'pt').toLowerCase();
  if (unit === 'pt') return Math.round(val * 10) / 10;
  if (unit === 'in') return Math.round(val * 72 * 10) / 10;
  if (unit === 'cm') return Math.round(val * 28.3465 * 10) / 10;
  if (unit === 'mm') return Math.round(val * 2.83465 * 10) / 10;
  if (unit === 'px') return Math.round(val * 0.75 * 10) / 10;
  return undefined;
}

function parseOdtStylesContext(stylesXml: string, contentXml: string): {
  defaultSpacing: TemplateSpacingProfile;
  defaultFormatting: TemplateBlockFormatting;
  resolvedStyles: Map<string, { spacing: TemplateSpacingProfile; formatting: TemplateBlockFormatting }>;
  marginsIn?: PageMarginsInches;
  paperSize?: CourtPaperSize;
} {
  type RawOdtStyle = {
    parent?: string;
    spacing: TemplateSpacingProfile;
    formatting: TemplateBlockFormatting;
  };
  const rawStyles = new Map<string, RawOdtStyle>();
  let defaultSpacing: TemplateSpacingProfile = {};
  let defaultFormatting: TemplateBlockFormatting = { fontFamily: 'Liberation Serif', fontSizePt: 12 };
  let marginsIn: PageMarginsInches | undefined;
  let paperSize: CourtPaperSize | undefined;

  const ingestXmlStyles = (xml: string) => {
    if (!xml) return;
    const defSpans = scanBalancedElements(xml, new Set(['style:default-style']));
    for (const sp of defSpans) {
      if (!/style:family="paragraph"/.test(sp.attrs)) continue;
      const slice = xml.slice(sp.start, sp.end);
      const pProps = slice.match(/<style:paragraph-properties\b([^>]*)/)?.[1] || '';
      const tProps = slice.match(/<style:text-properties\b([^>]*)/)?.[1] || '';
      const fontPt = parseOdtLengthToPt(tProps.match(/fo:font-size="([^"]+)"/)?.[1]);
      if (fontPt) defaultFormatting.fontSizePt = fontPt;
      const fontFamily =
        tProps.match(/style:font-name="([^"]+)"/)?.[1] ||
        tProps.match(/fo:font-family="([^"]+)"/)?.[1]?.replace(/['"]/g, '');
      if (fontFamily) defaultFormatting.fontFamily = fontFamily;
      const lhRaw = pProps.match(/fo:line-height="([^"]+)"/)?.[1];
      if (lhRaw) {
        if (lhRaw.endsWith('%')) {
          defaultSpacing.lineSpacing = Math.round((parseFloat(lhRaw) / 100) * 100) / 100;
        } else {
          const lhPt = parseOdtLengthToPt(lhRaw);
          if (lhPt) {
            defaultSpacing.lineSpacing =
              Math.round((lhPt / Math.max(8, defaultFormatting.fontSizePt || 12)) * 100) / 100;
          }
        }
      }
      const beforePt = parseOdtLengthToPt(pProps.match(/fo:margin-top="([^"]+)"/)?.[1]);
      if (beforePt !== undefined) defaultSpacing.beforePt = beforePt;
      const afterPt = parseOdtLengthToPt(pProps.match(/fo:margin-bottom="([^"]+)"/)?.[1]);
      if (afterPt !== undefined) defaultSpacing.afterPt = afterPt;
      const letterPt = parseOdtLengthToPt(tProps.match(/fo:letter-spacing="([^"]+)"/)?.[1]);
      if (letterPt !== undefined) defaultSpacing.letterSpacingPt = letterPt;
    }

    const stSpans = scanBalancedElements(xml, new Set(['style:style']));
    for (const sp of stSpans) {
      const name = sp.attrs.match(/style:name="([^"]+)"/)?.[1];
      if (!name) continue;
      const parent = sp.attrs.match(/style:parent-style-name="([^"]+)"/)?.[1];
      const slice = xml.slice(sp.start, sp.end);
      const pProps = slice.match(/<style:paragraph-properties\b([^>]*)/)?.[1] || '';
      const tProps = slice.match(/<style:text-properties\b([^>]*)/)?.[1] || '';

      const spacing: TemplateSpacingProfile = {};
      const formatting: TemplateBlockFormatting = {};
      const fontPt = parseOdtLengthToPt(tProps.match(/fo:font-size="([^"]+)"/)?.[1]);
      if (fontPt) formatting.fontSizePt = fontPt;
      const fontFamily =
        tProps.match(/style:font-name="([^"]+)"/)?.[1] ||
        tProps.match(/fo:font-family="([^"]+)"/)?.[1]?.replace(/['"]/g, '');
      if (fontFamily) formatting.fontFamily = fontFamily;
      if (/fo:font-weight="bold"/.test(tProps)) formatting.bold = true;
      if (/fo:font-weight="normal"/.test(tProps)) formatting.bold = false;
      if (/fo:font-style="italic"/.test(tProps)) formatting.italic = true;
      if (/fo:font-style="normal"/.test(tProps)) formatting.italic = false;
      const ulM = tProps.match(/style:text-underline-style="([^"]+)"/);
      if (ulM) formatting.underline = ulM[1] !== 'none';

      const alignM = pProps.match(/fo:text-align="([^"]+)"/)?.[1];
      if (alignM) {
        formatting.align =
          alignM === 'start' ? 'left' : alignM === 'end' ? 'right' : (alignM as TemplateBlockFormatting['align']);
      }
      const lhRaw = pProps.match(/fo:line-height="([^"]+)"/)?.[1];
      if (lhRaw) {
        if (lhRaw.endsWith('%')) {
          spacing.lineSpacing = Math.round((parseFloat(lhRaw) / 100) * 100) / 100;
        } else if (/^[\d.]+$/.test(lhRaw.trim())) {
          spacing.lineSpacing = Number(lhRaw.trim());
        } else {
          const lhPt = parseOdtLengthToPt(lhRaw);
          if (lhPt) {
            spacing.lineSpacing =
              Math.round((lhPt / Math.max(8, fontPt || defaultFormatting.fontSizePt || 12)) * 100) / 100;
          }
        }
      }
      const beforePt = parseOdtLengthToPt(pProps.match(/fo:margin-top="([^"]+)"/)?.[1]);
      if (beforePt !== undefined) spacing.beforePt = beforePt;
      const afterPt = parseOdtLengthToPt(pProps.match(/fo:margin-bottom="([^"]+)"/)?.[1]);
      if (afterPt !== undefined) spacing.afterPt = afterPt;
      const letterPt = parseOdtLengthToPt(tProps.match(/fo:letter-spacing="([^"]+)"/)?.[1]);
      if (letterPt !== undefined) spacing.letterSpacingPt = letterPt;

      rawStyles.set(name, { parent, spacing, formatting });
    }

    const pgLayoutProps = xml.match(/<style:page-layout-properties\b([^>]*)/)?.[1];
    if (pgLayoutProps && !marginsIn) {
      const toIn = (raw?: string) => {
        const pt = parseOdtLengthToPt(raw);
        return pt !== undefined ? Math.round((pt / 72) * 100) / 100 : undefined;
      };
      const top = toIn(pgLayoutProps.match(/fo:margin-top="([^"]+)"/)?.[1]);
      const bottom = toIn(pgLayoutProps.match(/fo:margin-bottom="([^"]+)"/)?.[1]);
      const left = toIn(pgLayoutProps.match(/fo:margin-left="([^"]+)"/)?.[1]);
      const right = toIn(pgLayoutProps.match(/fo:margin-right="([^"]+)"/)?.[1]);
      if (top !== undefined || left !== undefined) {
        marginsIn = {
          top: top ?? 0.98,
          bottom: bottom ?? 0.98,
          left: left ?? 1.38,
          right: right ?? 0.98,
        };
      }
      const pgH = toIn(pgLayoutProps.match(/fo:page-height="([^"]+)"/)?.[1]);
      if (pgH && pgH > 12.5) paperSize = 'LEGAL';
      else if (pgH) paperSize = 'A4';
    }
  };

  ingestXmlStyles(stylesXml);
  ingestXmlStyles(contentXml);

  const resolvedStyles = new Map<
    string,
    { spacing: TemplateSpacingProfile; formatting: TemplateBlockFormatting }
  >();
  const resolveOdt = (
    name: string,
    seen = new Set<string>()
  ): { spacing: TemplateSpacingProfile; formatting: TemplateBlockFormatting } => {
    if (resolvedStyles.has(name)) return resolvedStyles.get(name)!;
    if (seen.has(name)) return { spacing: { ...defaultSpacing }, formatting: { ...defaultFormatting } };
    seen.add(name);
    const raw = rawStyles.get(name);
    if (!raw) return { spacing: { ...defaultSpacing }, formatting: { ...defaultFormatting } };
    const parent = raw.parent
      ? resolveOdt(raw.parent, seen)
      : { spacing: { ...defaultSpacing }, formatting: { ...defaultFormatting } };
    const merged = {
      spacing: { ...parent.spacing, ...raw.spacing },
      formatting: { ...parent.formatting, ...raw.formatting },
    };
    resolvedStyles.set(name, merged);
    return merged;
  };
  for (const name of rawStyles.keys()) {
    resolveOdt(name);
  }

  const standard = resolvedStyles.get('Standard');
  if (standard) {
    defaultSpacing = { ...defaultSpacing, ...standard.spacing };
    defaultFormatting = { ...defaultFormatting, ...standard.formatting };
  }

  return { defaultSpacing, defaultFormatting, resolvedStyles, marginsIn, paperSize };
}

function scanDocxXmlPart(
  xmlPart: string,
  xml: string,
  stylesCtx: ReturnType<typeof parseDocxStylesContext>
): ScannedBlock[] {
  const targetTags = new Set(['w:tbl', 'w:tr', 'w:tc', 'w:p']);
  const spans = scanBalancedElements(xml, targetTags);

  const tables = spans.filter((s) => s.tag === 'w:tbl');
  const rows = spans.filter((s) => s.tag === 'w:tr');
  const cells = spans.filter((s) => s.tag === 'w:tc');
  const paras = spans.filter((s) => s.tag === 'w:p');

  const topTables = tables.filter(
    (t) => !tables.some((o) => o !== t && t.start > o.start && t.end < o.end)
  );

  // Build ordered list of standalone top-level elements (non-table paragraphs + top tables) so we can attach spacer <w:p> accurately
  const standaloneParas = paras.filter((p) => {
    if (isRangeInside(p.start, p.end, topTables)) return false;
    // Skip outer wrapper <w:p> if it contains a nested <w:p> (e.g. inside <w:txbxContent>)
    const hasNestedPara = paras.some((o) => o !== p && o.start > p.start && o.end < p.end);
    return !hasNestedPara;
  });

  const timeline: Array<
    | { kind: 'p'; span: XmlSpan; text: string; rawXml: string; hasBreakOrDrawing: boolean }
    | { kind: 'tbl'; span: XmlSpan; tblIdx: number }
  > = [];

  for (const p of standaloneParas) {
    const rawXml = xml.slice(p.start, p.end);
    const text = extractDocxParagraphText(rawXml).trim();
    const hasBreakOrDrawing = /<w:(br\s+w:type="page"|sectPr|drawing|pict)[\s/>]/.test(rawXml);
    timeline.push({ kind: 'p', span: p, text, rawXml, hasBreakOrDrawing });
  }
  topTables.forEach((tbl, tblIdx) => {
    timeline.push({ kind: 'tbl', span: tbl, tblIdx });
  });
  timeline.sort((a, b) => a.span.start - b.span.start);

  const items: Array<{ sortPos: number; block: ScannedBlock }> = [];
  let pCounter = 0;

  const hasActiveDocxNumPr = (pXml: string, styleName?: string): boolean => {
    const numPrMatch = pXml.match(/<w:numPr\b[\s\S]*?<\/w:numPr>/);
    if (numPrMatch) {
      if (/<w:numId\s+w:val="0"/.test(numPrMatch[0])) return false;
      return true;
    }
    if (/<w:numPr\b[^>]*\/>/.test(pXml)) return true;
    return Boolean(styleName && stylesCtx.listStyleIds.has(styleName));
  };

  for (let ti = 0; ti < timeline.length; ti++) {
    const entry = timeline[ti];
    if (entry.kind === 'p') {
      if (!entry.text) continue;
      const p = entry.span;
      const rawXml = entry.rawXml;
      const pStyleMatch = rawXml.match(/<w:pStyle\s+w:val="([^"]+)"/);
      const styleName = pStyleMatch?.[1];
      const isListItem = hasActiveDocxNumPr(rawXml, styleName);
      const isHeading = Boolean(styleName && /heading|title/i.test(styleName));
      const nodeId = `${xmlPart}:p:${pCounter++}`;
      const { spacing, formatting, indent } = extractDocxParagraphStyleAndSpacing(rawXml, stylesCtx);

      // Look ahead for consecutive empty spacer paragraph(s) without page breaks/drawings
      let spacerStart: number | undefined;
      let spacerEnd: number | undefined;
      let spacerXml: string | undefined;
      let look = ti + 1;
      while (look < timeline.length) {
        const nextEntry = timeline[look];
        if (nextEntry.kind === 'p' && !nextEntry.text && !nextEntry.hasBreakOrDrawing) {
          if (spacerStart === undefined) spacerStart = nextEntry.span.start;
          spacerEnd = nextEntry.span.end;
          spacerXml = (spacerXml || '') + nextEntry.rawXml;
          look++;
        } else {
          break;
        }
      }

      const numMeta = extractNumberingMeta(entry.text);
      items.push({
        sortPos: p.start,
        block: {
          nodeId,
          xmlPart,
          kind: isHeading ? 'heading' : 'paragraph',
          start: p.start,
          end: p.end,
          rawXml,
          text: entry.text,
          styleName,
          isListItem,
          numberingPrefix: numMeta?.prefix,
          numberingSeparator: numMeta?.separator,
          trailingSpacerStart: spacerStart,
          trailingSpacerEnd: spacerEnd,
          trailingSpacerXml: spacerXml,
          spacing,
          formatting,
          indent,
        },
      });
    } else {
      const tbl = entry.span;
      const tblIdx = entry.tblIdx;
      const tblRows = rows.filter(
        (r) =>
          r.start > tbl.start &&
          r.end < tbl.end &&
          !rows.some(
            (other) =>
              other !== r &&
              other.start > tbl.start &&
              r.start > other.start &&
              r.end < other.end
          )
      );
      tblRows.forEach((tr, rowIdx) => {
        const rowCellSpans = cells.filter(
          (c) =>
            c.start > tr.start &&
            c.end < tr.end &&
            !cells.some(
              (other) =>
                other !== c &&
                other.start > tr.start &&
                c.start > other.start &&
                c.end < other.end
            )
        );
        let rowSpacing: TemplateSpacingProfile | undefined;
        let rowFormatting: TemplateBlockFormatting | undefined;
        const cellHasNumPr: boolean[] = [];
        const rowCells = rowCellSpans.map((c) => {
          const cellParas = paras.filter(
            (p) =>
              p.start > c.start &&
              p.end < c.end &&
              !paras.some((o) => o !== p && p.start > o.start && p.end < o.end)
          );
          let hasNum = false;
          for (const cp of cellParas) {
            const cpXml = xml.slice(cp.start, cp.end);
            const cpStyle = cpXml.match(/<w:pStyle\s+w:val="([^"]+)"/)?.[1];
            if (hasActiveDocxNumPr(cpXml, cpStyle)) {
              hasNum = true;
              break;
            }
          }
          cellHasNumPr.push(hasNum);
          if (!rowSpacing && cellParas[0]) {
            const extracted = extractDocxParagraphStyleAndSpacing(
              xml.slice(cellParas[0].start, cellParas[0].end),
              stylesCtx
            );
            rowSpacing = extracted.spacing;
            rowFormatting = extracted.formatting;
          }
          return cellParas
            .map((p) => extractDocxParagraphText(xml.slice(p.start, p.end)).trim())
            .filter(Boolean)
            .join('\n');
        });
        const combined = rowCells.filter(Boolean).join(' | ').trim();
        if (!combined) return;
        const tblRawXml = xml.slice(tbl.start, tbl.end);
        const hasTableBorders =
          /<w:tblBorders\b/.test(tblRawXml) && !/w:val="none"[\s\S]*w:val="none"[\s\S]*w:val="none"/.test(tblRawXml);
        const nodeId = `${xmlPart}:tbl:${tblIdx}:r:${rowIdx}`;
        items.push({
          sortPos: tr.start,
          block: {
            nodeId,
            xmlPart,
            kind: 'table_row',
            start: tr.start,
            end: tr.end,
            rawXml: xml.slice(tr.start, tr.end),
            text: combined,
            cells: rowCells,
            cellHasNumPr: cellHasNumPr.some(Boolean) ? cellHasNumPr : undefined,
            hasTableBorders,
            isListItem: false,
            spacing: rowSpacing,
            formatting: rowFormatting,
          },
        });
      });
    }
  }

  items.sort((a, b) => a.sortPos - b.sortPos);
  return items.map((i) => i.block);
}

function scanOdtXmlPart(
  xmlPart: string,
  xml: string,
  odtCtx: ReturnType<typeof parseOdtStylesContext>
): ScannedBlock[] {
  const targetTags = new Set([
    'table:table',
    'table:table-row',
    'table:table-cell',
    'text:list-item',
    'text:p',
    'text:h',
  ]);
  const spans = scanBalancedElements(xml, targetTags);

  const tables = spans.filter((s) => s.tag === 'table:table');
  const rows = spans.filter((s) => s.tag === 'table:table-row');
  const cells = spans.filter((s) => s.tag === 'table:table-cell');
  const listItems = spans.filter((s) => s.tag === 'text:list-item');
  const paras = spans.filter((s) => s.tag === 'text:p' || s.tag === 'text:h');

  const topTables = tables.filter(
    (t) => !tables.some((o) => o !== t && t.start > o.start && t.end < o.end)
  );
  const standaloneParas = paras.filter((p) => !isRangeInside(p.start, p.end, topTables));

  const timeline: Array<
    | { kind: 'p'; span: XmlSpan; text: string; rawXml: string }
    | { kind: 'tbl'; span: XmlSpan; tblIdx: number }
  > = [];

  for (const p of standaloneParas) {
    const rawXml = xml.slice(p.start, p.end);
    const text = extractOdtParagraphText(rawXml).trim();
    timeline.push({ kind: 'p', span: p, text, rawXml });
  }
  topTables.forEach((tbl, tblIdx) => {
    timeline.push({ kind: 'tbl', span: tbl, tblIdx });
  });
  timeline.sort((a, b) => a.span.start - b.span.start);

  const items: Array<{ sortPos: number; block: ScannedBlock }> = [];
  let pCounter = 0;

  const resolveOdtParaStyle = (styleName?: string, rawXml?: string) => {
    const base = (styleName && odtCtx.resolvedStyles.get(styleName)) || {
      spacing: { ...odtCtx.defaultSpacing },
      formatting: { ...odtCtx.defaultFormatting },
    };
    const spanMatch = rawXml?.match(/<text:span\s+text:style-name="([^"]+)"/);
    const spanStyle = spanMatch?.[1] ? odtCtx.resolvedStyles.get(spanMatch[1]) : undefined;
    return {
      spacing: { ...base.spacing, ...(spanStyle?.spacing || {}) },
      formatting: { ...base.formatting, ...(spanStyle?.formatting || {}) },
    };
  };

  for (let ti = 0; ti < timeline.length; ti++) {
    const entry = timeline[ti];
    if (entry.kind === 'p') {
      if (!entry.text) continue;
      const p = entry.span;
      const rawXml = entry.rawXml;
      const styleMatch = p.attrs.match(/text:style-name="([^"]+)"/);
      const styleName = styleMatch?.[1];
      const { spacing, formatting } = resolveOdtParaStyle(styleName, rawXml);
      const enclosingListItems = listItems.filter((li) => p.start > li.start && p.end < li.end);
      const innerLi = enclosingListItems[enclosingListItems.length - 1];
      const siblingParasInLi = innerLi
        ? paras.filter(
            (sp) =>
              sp.start > innerLi.start &&
              sp.end < innerLi.end &&
              !listItems.some(
                (subLi) => subLi.start > innerLi.start && sp.start > subLi.start && sp.end < subLi.end
              )
          )
        : [];

      let spacerStart: number | undefined;
      let spacerEnd: number | undefined;
      let spacerXml: string | undefined;
      if (!innerLi) {
        let look = ti + 1;
        while (look < timeline.length) {
          const nextEntry = timeline[look];
          if (
            nextEntry.kind === 'p' &&
            !nextEntry.text &&
            !listItems.some((li) => nextEntry.span.start > li.start && nextEntry.span.end < li.end)
          ) {
            if (spacerStart === undefined) spacerStart = nextEntry.span.start;
            spacerEnd = nextEntry.span.end;
            spacerXml = (spacerXml || '') + nextEntry.rawXml;
            look++;
          } else {
            break;
          }
        }
      }

      const nodeId = `${xmlPart}:p:${pCounter++}`;
      const numMeta = extractNumberingMeta(entry.text);
      items.push({
        sortPos: p.start,
        block: {
          nodeId,
          xmlPart,
          kind: p.tag === 'text:h' ? 'heading' : 'paragraph',
          start: p.start,
          end: p.end,
          rawXml,
          text: entry.text,
          styleName,
          isListItem: Boolean(innerLi),
          listItemStart: innerLi && siblingParasInLi.length === 1 ? innerLi.start : undefined,
          listItemEnd: innerLi && siblingParasInLi.length === 1 ? innerLi.end : undefined,
          numberingPrefix: numMeta?.prefix,
          numberingSeparator: numMeta?.separator,
          trailingSpacerStart: spacerStart,
          trailingSpacerEnd: spacerEnd,
          trailingSpacerXml: spacerXml,
          spacing,
          formatting,
        },
      });
    } else {
      const tbl = entry.span;
      const tblIdx = entry.tblIdx;
      const tblRows = rows.filter(
        (r) =>
          r.start > tbl.start &&
          r.end < tbl.end &&
          !rows.some(
            (other) =>
              other !== r &&
              other.start > tbl.start &&
              r.start > other.start &&
              r.end < other.end
          )
      );
      tblRows.forEach((tr, rowIdx) => {
        let rowSpacing: TemplateSpacingProfile | undefined;
        let rowFormatting: TemplateBlockFormatting | undefined;
        const rowCells = cells
          .filter(
            (c) =>
              c.start > tr.start &&
              c.end < tr.end &&
              !cells.some(
                (other) =>
                  other !== c &&
                  other.start > tr.start &&
                  c.start > other.start &&
                  c.end < other.end
              )
          )
          .map((c) => {
            const cellParas = paras.filter((p) => p.start > c.start && p.end < c.end);
            if (!rowSpacing && cellParas[0]) {
              const stM = cellParas[0].attrs.match(/text:style-name="([^"]+)"/);
              const resolved = resolveOdtParaStyle(
                stM?.[1],
                xml.slice(cellParas[0].start, cellParas[0].end)
              );
              rowSpacing = resolved.spacing;
              rowFormatting = resolved.formatting;
            }
            return cellParas
              .map((p) => extractOdtParagraphText(xml.slice(p.start, p.end)).trim())
              .filter(Boolean)
              .join('\n');
          });
        const combined = rowCells.filter(Boolean).join(' | ').trim();
        if (!combined) return;
        const nodeId = `${xmlPart}:tbl:${tblIdx}:r:${rowIdx}`;
        items.push({
          sortPos: tr.start,
          block: {
            nodeId,
            xmlPart,
            kind: 'table_row',
            start: tr.start,
            end: tr.end,
            rawXml: xml.slice(tr.start, tr.end),
            text: combined,
            cells: rowCells,
            isListItem: false,
            spacing: rowSpacing,
            formatting: rowFormatting,
          },
        });
      });
    }
  }

  items.sort((a, b) => a.sortPos - b.sortPos);
  return items.map((i) => i.block);
}

async function loadAndScanArchive(
  buffer: Uint8Array | Buffer,
  fileName: string
): Promise<IndexedArchiveData> {
  const isOdt = fileName.toLowerCase().endsWith('.odt');
  const archiveFormat: TemplateArchiveFormat = isOdt ? 'odt' : 'docx';
  const zip = await JSZip.loadAsync(buffer);
  const xmlParts = new Map<string, string>();
  const blocks: ScannedBlock[] = [];
  let defaultSpacing: TemplateSpacingProfile = {};
  let defaultTypography: IndexedArchiveData['defaultTypography'] = {};
  let formattingProfile: TemplateFormattingDetailProfile = {
    paperSize: 'A4',
    orientation: 'portrait',
    pageWidthIn: 8.27,
    pageHeightIn: 11.69,
    marginsIn: { top: 0.98, bottom: 0.98, left: 1.38, right: 0.98 },
    fontFamily: isOdt ? 'Liberation Serif' : 'Times New Roman',
    fontSizePt: 12,
    hasHeader: false,
    hasFooter: false,
    hasPageNumbering: false,
    hasNumberingXml: false,
  };

  if (isOdt) {
    const contentXml = await zip.file('content.xml')?.async('string');
    if (!contentXml) {
      throw new Error('Invalid .odt archive: missing content.xml.');
    }
    const stylesXml = (await zip.file('styles.xml')?.async('string')) || '';
    const odtCtx = parseOdtStylesContext(stylesXml, contentXml);
    defaultSpacing = odtCtx.defaultSpacing;
    defaultTypography = {
      fontFamily: odtCtx.defaultFormatting.fontFamily,
      fontSizePt: odtCtx.defaultFormatting.fontSizePt,
      marginsIn: odtCtx.marginsIn,
      paperSize: odtCtx.paperSize,
    };
    const pgLayout = (stylesXml + contentXml).match(/<style:page-layout-properties\b([^>]*)/)?.[1] || '';
    const orient: 'portrait' | 'landscape' = /style:print-orientation="landscape"/i.test(pgLayout)
      ? 'landscape'
      : 'portrait';
    const hasHeader = /<style:header\b/.test(stylesXml);
    const hasFooter = /<style:footer\b/.test(stylesXml);
    const hasPageNumbering = /<text:page-number\b/.test(stylesXml + contentXml);

    formattingProfile = {
      paperSize: odtCtx.paperSize || 'A4',
      orientation: orient,
      pageWidthIn: odtCtx.paperSize === 'LEGAL' ? 8.5 : 8.27,
      pageHeightIn: odtCtx.paperSize === 'LEGAL' ? 14.0 : 11.69,
      marginsIn: odtCtx.marginsIn || { top: 0.98, bottom: 0.98, left: 1.38, right: 0.98 },
      fontFamily: odtCtx.defaultFormatting.fontFamily || 'Liberation Serif',
      fontSizePt: odtCtx.defaultFormatting.fontSizePt || 12,
      lineSpacing: defaultSpacing.lineSpacing,
      paragraphBeforePt: defaultSpacing.beforePt,
      paragraphAfterPt: defaultSpacing.afterPt,
      letterSpacingPt: defaultSpacing.letterSpacingPt,
      hasHeader,
      hasFooter,
      hasPageNumbering,
      hasNumberingXml: /<text:list-style\b/.test(stylesXml + contentXml),
    };

    xmlParts.set('content.xml', contentXml);
    if (stylesXml) xmlParts.set('styles.xml', stylesXml);
    blocks.push(...scanOdtXmlPart('content.xml', contentXml, odtCtx));
  } else {
    const docXml = await zip.file('word/document.xml')?.async('string');
    if (!docXml) {
      throw new Error('Invalid .docx archive: missing word/document.xml.');
    }
    const stylesXml = (await zip.file('word/styles.xml')?.async('string')) || '';
    const stylesCtx = parseDocxStylesContext(stylesXml);
    defaultSpacing = { ...stylesCtx.docDefaultSpacing };

    let marginsIn: PageMarginsInches | undefined;
    const pgMarMatch = docXml.match(/<w:pgMar[^>]*>/);
    if (pgMarMatch) {
      const getIn = (attr: string) => {
        const m = pgMarMatch[0].match(new RegExp(`w:${attr}="(\\d+)"`));
        return m ? Math.round((Number(m[1]) / 1440) * 100) / 100 : undefined;
      };
      marginsIn = {
        top: getIn('top') ?? 0.98,
        bottom: getIn('bottom') ?? 0.98,
        left: getIn('left') ?? 1.38,
        right: getIn('right') ?? 0.98,
      };
    }

    let paperSize: CourtPaperSize | undefined = 'A4';
    let pageWidthIn = 8.27;
    let pageHeightIn = 11.69;
    let orientation: 'portrait' | 'landscape' = 'portrait';
    const pgSzMatch = docXml.match(/<w:pgSz[^>]*>/);
    if (pgSzMatch) {
      const wMatch = pgSzMatch[0].match(/w:w="(\d+)"/);
      const hMatch = pgSzMatch[0].match(/w:h="(\d+)"/);
      if (wMatch) pageWidthIn = Math.round((Number(wMatch[1]) / 1440) * 100) / 100;
      if (hMatch) pageHeightIn = Math.round((Number(hMatch[1]) / 1440) * 100) / 100;
      if (pageHeightIn > 12.5 || pageWidthIn > 12.5) paperSize = 'LEGAL';
      if (/w:orient="landscape"/i.test(pgSzMatch[0]) || pageWidthIn > pageHeightIn) {
        orientation = 'landscape';
      }
    }

    defaultTypography = {
      fontFamily: stylesCtx.docDefaultFormatting.fontFamily,
      fontSizePt: stylesCtx.docDefaultFormatting.fontSizePt,
      marginsIn,
      paperSize,
    };

    xmlParts.set('word/document.xml', docXml);
    if (stylesXml) xmlParts.set('word/styles.xml', stylesXml);
    blocks.push(...scanDocxXmlPart('word/document.xml', docXml, stylesCtx));

    const headerNames = Object.keys(zip.files)
      .filter((n) => /^word\/header\d*\.xml$/i.test(n))
      .sort();
    const footerNames = Object.keys(zip.files)
      .filter((n) => /^word\/footer\d*\.xml$/i.test(n))
      .sort();
    let hasPageNumbering = /\bPAGE\b|\bNUMPAGES\b/.test(docXml);

    for (const partName of [...headerNames, ...footerNames]) {
      const partXml = await zip.file(partName)?.async('string');
      if (partXml) {
        xmlParts.set(partName, partXml);
        if (/\bPAGE\b|\bNUMPAGES\b/.test(partXml)) hasPageNumbering = true;
        blocks.push(...scanDocxXmlPart(partName, partXml, stylesCtx));
      }
    }

    const hasNumberingXml = Boolean(zip.file('word/numbering.xml'));
    formattingProfile = {
      paperSize: paperSize || 'A4',
      orientation,
      pageWidthIn,
      pageHeightIn,
      marginsIn: marginsIn || { top: 0.98, bottom: 0.98, left: 1.38, right: 0.98 },
      fontFamily: stylesCtx.docDefaultFormatting.fontFamily || 'Times New Roman',
      fontSizePt: stylesCtx.docDefaultFormatting.fontSizePt || 12,
      lineSpacing: defaultSpacing.lineSpacing,
      paragraphBeforePt: defaultSpacing.beforePt,
      paragraphAfterPt: defaultSpacing.afterPt,
      letterSpacingPt: defaultSpacing.letterSpacingPt,
      hasHeader: headerNames.length > 0,
      hasFooter: footerNames.length > 0,
      hasPageNumbering,
      hasNumberingXml,
    };
  }

  // If document defaultSpacing missed values present on body blocks (common in Word files where each <w:p> carries spacing), derive mode from body paragraphs
  const bodyBlocks = blocks.filter((b) => b.kind === 'paragraph' && b.spacing);
  if (bodyBlocks.length > 0) {
    const firstWithLine = bodyBlocks.find((b) => b.spacing?.lineSpacing !== undefined);
    const firstWithAfter = bodyBlocks.find((b) => b.spacing?.afterPt !== undefined);
    const firstWithBefore = bodyBlocks.find((b) => b.spacing?.beforePt !== undefined);
    const firstWithLetter = bodyBlocks.find((b) => b.spacing?.letterSpacingPt !== undefined);
    if (defaultSpacing.lineSpacing === undefined && firstWithLine?.spacing?.lineSpacing !== undefined) {
      defaultSpacing.lineSpacing = firstWithLine.spacing.lineSpacing;
    }
    if (defaultSpacing.afterPt === undefined && firstWithAfter?.spacing?.afterPt !== undefined) {
      defaultSpacing.afterPt = firstWithAfter.spacing.afterPt;
    }
    if (defaultSpacing.beforePt === undefined && firstWithBefore?.spacing?.beforePt !== undefined) {
      defaultSpacing.beforePt = firstWithBefore.spacing.beforePt;
    }
    if (
      defaultSpacing.letterSpacingPt === undefined &&
      firstWithLetter?.spacing?.letterSpacingPt !== undefined
    ) {
      defaultSpacing.letterSpacingPt = firstWithLetter.spacing.letterSpacingPt;
    }
  }

  formattingProfile = {
    ...formattingProfile,
    lineSpacing: defaultSpacing.lineSpacing,
    paragraphBeforePt: defaultSpacing.beforePt,
    paragraphAfterPt: defaultSpacing.afterPt,
    letterSpacingPt: defaultSpacing.letterSpacingPt,
  };

  const spansByNodeId = new Map(blocks.map((b) => [b.nodeId, b]));
  return {
    archiveFormat,
    xmlParts,
    blocks,
    spansByNodeId,
    defaultSpacing,
    defaultTypography,
    formattingProfile,
  };
}

export function inferSlotCategory(
  role: TemplateSlotRole,
  lockMode: TemplateNodeLockMode
): TemplateSlotCategory {
  if (
    lockMode === 'keep_verbatim' ||
    role === 'keep_verbatim' ||
    role === 'facts_heading' ||
    role === 'grounds_heading' ||
    role === 'chronology_heading' ||
    role === 'brief_heading' ||
    role === 'affidavit_heading'
  ) {
    return 'constant';
  }
  if (
    role === 'fact_paragraph' ||
    role === 'ground_paragraph' ||
    role === 'brief_of_case' ||
    role === 'annexure_row' ||
    role === 'chronology_row' ||
    role === 'affidavit_para' ||
    role === 'placeholder_token'
  ) {
    return 'replaceable';
  }
  return 'changeable';
}

export function inferStructuralClass(
  role: TemplateSlotRole,
  lockMode: TemplateNodeLockMode,
  text = '',
  isLeadInIntro = false
): TemplateStructuralClass {
  if (role === 'court_heading') return 'layout_element';
  if (role === 'affidavit_heading' || role === 'affidavit_deponent' || role === 'affidavit_para' || role === 'affidavit_verification') {
    return 'affidavit_verification';
  }
  if (role === 'chronology_heading' || role === 'chronology_row' || role === 'brief_heading' || role === 'brief_of_case' || role === 'interim_relief' || role === 'optional_deletable') {
    return 'optional_section';
  }
  if (role === 'facts_heading' || role === 'grounds_heading' || isLeadInIntro) {
    return 'reusable_structure';
  }
  if (role === 'keep_verbatim' || lockMode === 'keep_verbatim') {
    const upper = text.toUpperCase();
    if (/^(VERSUS|VS\.?|BETWEEN|IN\s+THE\s+MATTER\s+OF|DEPONENT)\b/.test(upper.trim())) {
      return 'layout_element';
    }
    if (
      /\b(ARTICLE\s+226|ARTICLE\s+227|WRIT\s+RULES|REMEDIES\s+EXHAUSTED|A\s+DECLARATION\s+THAT|NO\s+SIMILAR\s+BAIL|CAVEAT\s+NOTICE|DELAY,?\s+IF\s+ANY|VALUATION)\b/i.test(
        upper
      )
    ) {
      return 'proceeding_boilerplate';
    }
    return 'reusable_structure';
  }
  return 'case_variable';
}

export function detectTemplateProceedingSignals(
  nodes: Pick<TemplateBlueprintNode, 'text' | 'role'>[]
): TemplateProceedingSignalReport {
  const fullUpper = nodes.map((n) => n.text).join('\n').toUpperCase();
  const matchedKeywords: string[] = [];

  const recordIf = (regex: RegExp, label: string) => {
    if (regex.test(fullUpper)) {
      matchedKeywords.push(label);
      return true;
    }
    return false;
  };

  const hasArt226 = recordIf(/\bARTICLE\s+226\b|\bART\.?\s*226\b|\bW\.?\s*P\.?\s*(?:NO|NUMBER|\()|WRIT\s+PETITION/i, 'Article 226 / Writ Petition');
  const hasWritRules = recordIf(/\bM\.?P\.?\s*HIGH\s+COURT\s+RULES|A\s+DECLARATION\s+THAT|DETAILS\s+OF\s+REMEDIES|CAVEAT\s+NOTICE/i, 'MP Writ Rules Declarations');
  const hasArt227 = recordIf(/\bARTICLE\s+227\b|\bMISCELLANEOUS\s+PETITION\b|\bM\.?\s*P\.?\s*NO\b/i, 'Article 227 / Misc Petition');
  const hasRegularBail = recordIf(/\b(?:483\s+(?:OF\s+)?BNSS|439\s+(?:OF\s+)?CR\.?P\.?C|REGULAR\s+BAIL|IN\s+CUSTODY\s+SINCE|IN\s+JAIL\s+SINCE)\b/i, 'Regular Bail (483 BNSS / 439 CrPC)');
  const hasAnticipatoryBail = recordIf(/\b(?:482\s+(?:OF\s+)?BNSS|438\s+(?:OF\s+)?CR\.?P\.?C|ANTICIPATORY\s+BAIL|APPREHENSION\s+OF\s+ARREST)\b/i, 'Anticipatory Bail (482 BNSS / 438 CrPC)');
  const hasBailDecl = recordIf(/\bNO\s+SIMILAR\s+BAIL\s+APPLICATION|FIRST\s+BAIL\s+APPLICATION|SECOND\s+BAIL\s+APPLICATION\b/i, 'Bail Non-Pendency Declaration');
  const hasSuspension = recordIf(/\b(?:430\s+(?:OF\s+)?BNSS|389\s+(?:OF\s+)?CR\.?P\.?C|SUSPENSION\s+OF\s+SENTENCE)\b/i, 'Suspension of Sentence');
  const hasCondonation = recordIf(/\bSECTION\s+5\s+OF\s+(?:THE\s+)?LIMITATION\s+ACT|CONDONATION\s+OF\s+DELAY\b/i, 'Condonation of Delay (Sec. 5 Limitation Act)');
  const hasCriminalAppeal = recordIf(/\b(?:415\s+(?:OF\s+)?BNSS|374\s+(?:OF\s+)?CR\.?P\.?C|CRIMINAL\s+APPEAL|CR\.?\s*A\.?\s*NO|JUDGMENT\s+OF\s+CONVICTION)\b/i, 'Criminal Appeal (415 BNSS / 374 CrPC)');
  const hasCriminalRevision = recordIf(/\b(?:438\s+(?:OF\s+)?BNSS|442\s+(?:OF\s+)?BNSS|397\s*[\/&]\s*401|CRIMINAL\s+REVISION|CR\.?\s*R\.?\s*NO)\b/i, 'Criminal Revision (397/401 CrPC)');
  const hasMcrcQuashing = recordIf(/\b(?:528\s+(?:OF\s+)?BNSS|482\s+(?:OF\s+)?CR\.?P\.?C|QUASH(?:ING)?\s+(?:OF\s+)?(?:THE\s+)?F\.?I\.?R|M\.?\s*CR\.?\s*C\.?\s*NO)\b/i, 'MCRC Quashing (528 BNSS / 482 CrPC)');
  const hasIa = recordIf(/\bINTERLOCUTORY\s+APPLICATION|I\.?\s*A\.?\s*NO\.?\b/i, 'Interlocutory Application (I.A.)');

  let detectedFamily: TemplateProceedingFamily = 'other';
  let confidence: 'high' | 'medium' | 'low' = 'low';

  if (hasAnticipatoryBail) {
    detectedFamily = 'anticipatory_bail';
    confidence = 'high';
  } else if (hasRegularBail) {
    detectedFamily = 'regular_bail';
    confidence = 'high';
  } else if (hasSuspension && !hasCriminalAppeal) {
    detectedFamily = 'suspension_of_sentence';
    confidence = 'high';
  } else if (hasCondonation && hasIa) {
    detectedFamily = 'condonation_of_delay';
    confidence = 'high';
  } else if (hasCriminalAppeal) {
    detectedFamily = 'criminal_appeal';
    confidence = 'high';
  } else if (hasCriminalRevision) {
    detectedFamily = 'criminal_revision';
    confidence = 'high';
  } else if (hasMcrcQuashing) {
    detectedFamily = 'mcrc_quashing';
    confidence = 'high';
  } else if (hasArt226 || hasArt227 || hasWritRules) {
    detectedFamily = 'writ';
    confidence = hasArt226 || hasWritRules ? 'high' : 'medium';
  } else if (hasIa) {
    detectedFamily = 'interlocutory_application';
    confidence = 'medium';
  } else if (hasBailDecl) {
    detectedFamily = 'regular_bail';
    confidence = 'medium';
  }

  return {
    detectedFamily,
    confidence,
    matchedKeywords,
    hasArticle226Boilerplate: hasArt226 || hasWritRules,
    hasBailDeclarations: hasBailDecl || hasRegularBail || hasAnticipatoryBail,
  };
}

function detectTablesPurposeMap(blocks: ScannedBlock[]): {
  tablePurposes: Map<string, TemplateTablePurpose>;
  tablesMeta: Array<{
    tableKey: string;
    purpose: TemplateTablePurpose;
    rowCount: number;
    colCount: number;
    headerCells?: string[];
    hasBorders?: boolean;
  }>;
} {
  const rowsByTable = new Map<string, ScannedBlock[]>();
  for (const b of blocks) {
    if (b.kind !== 'table_row' || !b.nodeId.includes(':tbl:')) continue;
    const tblKey = b.nodeId.replace(/:r:\d+$/, '');
    const list = rowsByTable.get(tblKey) || [];
    list.push(b);
    rowsByTable.set(tblKey, list);
  }

  const tablePurposes = new Map<string, TemplateTablePurpose>();
  const tablesMeta: Array<{
    tableKey: string;
    purpose: TemplateTablePurpose;
    rowCount: number;
    colCount: number;
    headerCells?: string[];
    hasBorders?: boolean;
  }> = [];

  for (const [tblKey, rows] of rowsByTable.entries()) {
    const firstCells = rows[0]?.cells || [];
    const headerUpper = firstCells.join(' | ').toUpperCase();
    const allUpper = rows.map((r) => r.text).join('\n').toUpperCase();

    let purpose: TemplateTablePurpose = 'generic';
    if (
      /\bVERSUS\b|^V\/S\.?$|\.{2,}\s*(PETITIONERS?|APPLICANTS?|APPELLANTS?|REVISIONISTS?|RESPONDENTS?|NON[-\s]?APPLICANTS?)/i.test(
        allUpper
      ) ||
      (/\b(PETITIONERS?|APPLICANTS?|APPELLANTS?|REVISIONISTS?)\b/i.test(allUpper) &&
        /\b(RESPONDENTS?|NON[-\s]?APPLICANTS?)\b/i.test(allUpper) &&
        !/\b(S\.?\s*NO|PAGE\s*NO|ANNEXURES?)\b/.test(headerUpper))
    ) {
      purpose = 'cause_title';
    } else if (
      /\b(CRIME\s*NO|POLICE\s*STATION|DATE\s+OF\s+ARREST|IN\s+CUSTODY|IN\s+JAIL|TRIAL\s+COURT|IMPUGNED\s+CONVICTION|SENTENCE\s+AWARDED)\b/i.test(
        allUpper
      )
    ) {
      purpose = 'crime_particulars';
    } else if (
      /\bDATE\b/.test(headerUpper) &&
      /\b(EVENT|PARTICULAR|DESCRIPTION)\b/.test(headerUpper) &&
      !/\bANNEXURES?\b/.test(headerUpper)
    ) {
      purpose = 'chronology';
    } else if (
      (/\b(S\.?\s*NO|SR\.?\s*NO)\b/.test(headerUpper) && /\bPAGE\b/.test(headerUpper) && /\b(VAKALATNAMA|MEMO\s+OF\s+PETITION|MEMO\s+OF\s+APPEARANCE|COURT\s*FEE)\b/.test(allUpper)) ||
      /\b(MEMO\s+OF\s+PETITION|VAKALATNAMA|COURT\s*FEE)\b/.test(allUpper)
    ) {
      purpose = 'index';
    } else if (
      /\bANNEXURES?\b|\bDOC\.?\s*NO\b/.test(headerUpper) ||
      (/\b(P\/\d+|A\/\d+|R\/\d+)\b/i.test(allUpper) && !/\bVAKALATNAMA\b|\bCOURT\s*FEE\b/.test(allUpper))
    ) {
      purpose = 'list_of_documents';
    } else if (
      (/\b(S\.?\s*NO|SR\.?\s*NO)\b/.test(headerUpper) && /\bPAGE\b/.test(headerUpper)) ||
      /\b(AFFIDAVIT|LIST\s+OF\s+DATES)\b/.test(allUpper)
    ) {
      purpose = 'index';
    } else if (
      /\b(COUNSEL\s+FOR|ADVOCATE\s+FOR|IDENTIFIED\s+BY|OATH\s+COMMISSIONER)\b/.test(allUpper) &&
      rows.length <= 3
    ) {
      purpose = 'counsel_signoff';
    }

    tablePurposes.set(tblKey, purpose);
    tablesMeta.push({
      tableKey: tblKey,
      purpose,
      rowCount: rows.length,
      colCount: rows.reduce((max, r) => Math.max(max, r.cells?.length || 0), 0),
      headerCells: firstCells.length > 0 ? firstCells : undefined,
      hasBorders: rows[0]?.hasTableBorders,
    });
  }

  return { tablePurposes, tablesMeta };
}

function isLikelyLeadInIntroParagraph(text: string, isListItem: boolean, numberingPrefix?: string): boolean {
  if (isListItem || numberingPrefix) return false;
  const t = text.trim();
  if (!t || t.length > 260) return false;
  if (
    /^(?:the\s+(?:petitioner|applicant|appellant|revisionist)\s+(?:most\s+)?(?:respectfully\s+)?submits?|most\s+respectfully\s+showeth|brief\s+facts\s+giving\s+rise|facts\s+giving\s+rise|the\s+facts\s+leading\s+to|that\s+the\s+(?:petitioner|applicant|appellant|revisionist)\s+begs?\s+to\s+(?:submit|urge)|(?:petitioner|applicant|appellant|revisionist)\s+urges?\s+the\s+following|grounds\s+(?:for|urged|taken)\s+are\s+as\s+under|following\s+grounds\s+are)/i.test(
      t
    )
  ) {
    return true;
  }
  return /(?:as\s+under|follows|stated\s+below)\s*[:.\-–—]*$/i.test(t) && t.length < 180;
}

/**
 * Deterministic structural classifier for Indian High Court & Subordinate Court petitions.
 * Recognizes headings, standard/elaborate cause titles, bail/crime particulars, numbered facts,
 * lettered/numbered grounds, implicit prayers, signoffs, affidavits, and annexure/index tables.
 */
export function classifyTemplateNodesDeterministic(
  blocks: ScannedBlock[],
  archiveFormat: TemplateArchiveFormat,
  defaultSpacing?: TemplateSpacingProfile,
  defaultTypography?: IndexedArchiveData['defaultTypography'],
  formattingProfile?: TemplateFormattingDetailProfile
): TemplateBlueprint {
  type SectionZone =
    | 'header'
    | 'index'
    | 'chronology'
    | 'memo_header'
    | 'particulars'
    | 'brief'
    | 'facts'
    | 'grounds'
    | 'interim'
    | 'prayer'
    | 'other_boiler'
    | 'affidavit'
    | 'list_of_docs';

  let zone: SectionZone = 'header';
  let sawVersusInZone = false;
  let sawVerificationHeadingInAffidavit = false;
  const { tablePurposes, tablesMeta } = detectTablesPurposeMap(blocks);

  // Precompute whether each cause_title table contains detailed party rows (S/o, R/o, Aged about, Institutional)
  // so tables in header/memo with full party specs use elaborate_* while summary tables stay cause_title_repeat / standard_cause_title_*.
  const elaborateCauseTables = new Set<string>();
  const rowsByTbl = new Map<string, ScannedBlock[]>();
  for (const blk of blocks) {
    if (blk.kind === 'table_row' && blk.nodeId.includes(':tbl:')) {
      const tk = blk.nodeId.replace(/:r:\d+$/, '');
      const arr = rowsByTbl.get(tk) || [];
      arr.push(blk);
      rowsByTbl.set(tk, arr);
    }
  }

  const isSideDesignation = (txt: string, side: 'pet' | 'resp') => {
    const clean = txt.replace(/[.\s…_-]+/g, ' ').trim().toUpperCase();
    if (side === 'pet') {
      return /^(PETITIONER|PETITIONERS|PETITIONER\(S\)|APPLICANT|APPLICANTS|APPLICANT\(S\)|APPELLANT|APPELLANTS|REVISIONIST|REVISIONISTS|COMPLAINANT|PLAINTIFF)$/.test(
        clean
      );
    }
    return /^(RESPONDENT|RESPONDENTS|RESPONDENT\(S\)|NON APPLICANT|NON APPLICANTS|NON-APPLICANT|NON-APPLICANTS|ACCUSED|DEFENDANT)$/.test(
      clean
    );
  };

  const hasTabbedSideDesignation = (txt: string, side: 'pet' | 'resp') => {
    const tabSplit = txt.split(/\t+/);
    if (tabSplit.length < 2) return false;
    return isSideDesignation(tabSplit[tabSplit.length - 1], side);
  };

  const stripSectionPrefix = (upperTxt: string) =>
    upperTxt
      .replace(/^(?:(?:\d{1,2}|[IVX]{1,5}|[A-Z])[\.\)]\s*|\(\d{1,2}\)\s*)/, '')
      .trim();

  const isStructuralIndexRow = (rowUpper: string) => {
    if (/\b(P\/\d+|A\/\d+|R\/\d+|ANNEXURE\s+[A-Z0-9\/-]+)\b/i.test(rowUpper)) return false;
    if (/\bCOPY\s+OF\b/i.test(rowUpper)) return false;
    return /\b(INDEX|CHRONOLOGY|LIST\s+OF\s+DATES|DATES\s*(AND|&)\s*EVENTS|SYNOPSIS|WRIT\s+PETITION|MEMO\s+OF\s+PETITION|MEMORANDUM|PETITION\s+UNDER|BAIL\s+APPLICATION|APPLICATION\s+UNDER|AFFIDAVIT|VAKALATNAMA|MEMO\s+OF\s+APPEARANCE|COURT\s*FEE|COVER\s+PAGE|LIST\s+OF\s+DOCUMENTS)\b/i.test(
      rowUpper
    );
  };

  const isPartyDetailLine = (txt: string) =>
    /\b(S\/O|D\/O|W\/O|R\/O|C\/O|AGED\s+ABOUT|OCCUPATION|RESIDENT\s+OF|THROUGH|DISTT?\.|DISTRICT|TAHSIL|TEHSIL|M\.?P\.?\))\b/i.test(
      txt
    );

  const isInstitutionalPartyLine = (txt: string) =>
    /\b(STATE\s+OF|UNION\s+OF\s+INDIA|COLLECTOR|COMMISSIONER|SECRETARY|SUPERINTENDENT|DIRECTOR|TEHSILDAR|TAHSILDAR|SUB[\-\s]DIVISIONAL|S\.?D\.?O\.?|AUTHORITY|CORPORATION|MUNICIPAL|REGISTRAR|PRINCIPAL|INSPECTOR|STATION\s+HOUSE\s+OFFICER|S\.?H\.?O\.?|POLICE\s+STATION|P\.?\s*S\.?|BOARD|UNIVERSITY|BANK|TRIBAL|REVENUE|HOME\s+DEPARTMENT)\b/i.test(
      txt
    );

  const isRepeatPartySummaryLine = (txt: string) => {
    const clean = txt.trim();
    if (!clean || clean.length > 240) return false;
    return /^(?:PETITIONERS?|APPLICANTS?|APPELLANTS?|REVISIONISTS?|RESPONDENTS?|NON[-\s]?APPLICANTS?)\s*[-–—:]\s*.+/i.test(
      clean
    );
  };

  const isStaticParticularsBoilerplate = (upperTxt: string, upperNoPfx: string) =>
    /^(?:PARTICULARS\s+OF\s+THE\s+(?:CAUSE|ORDER|IMPUGNED)|PARTICULARS\s+OF\s+CAUSE|DETAILS\s+OF\s+(?:REMEDIES|IMPUGNED)|A\s+DECLARATION\s+THAT|NO\s+SIMILAR\s+BAIL|DELAY,?\s+IF\s+ANY|VALUATION|CAVEAT)/i.test(
      upperNoPfx
    ) ||
    /^(?:THERE\s+IS\s+NO\s+DELAY\b|NO\s+DELAY\s+IN\s+FILING\b|THAT\s+NO\s+(?:OTHER|SIMILAR)\s+(?:WRIT|BAIL|PETITION|APPEAL|PROCEEDING)\b|THAT\s+THE\s+PETITIONER\s+HAS\s+NO\s+OTHER\s+EFFICACIOUS)/i.test(
      upperTxt
    );

  for (const [tk, tblRows] of rowsByTbl.entries()) {
    if (tablePurposes.get(tk) !== 'cause_title') continue;
    const hasDetails = tblRows.some((r) => isPartyDetailLine(r.text));
    if (hasDetails) elaborateCauseTables.add(tk);
  }

  const rawNodes: Array<TemplateBlueprintNode & { _zone: SectionZone }> = blocks.map((b, idx) => {
    const t = b.text.trim();
    const upper = t.toUpperCase().replace(/\s+/g, ' ');
    const upperNoPrefix = stripSectionPrefix(upper);
    const tokens = Array.from(new Set(t.match(/\{\{[A-Z0-9_]+\}\}/g) || []));
    const nextText = blocks[idx + 1]?.text.trim() || '';
    const prevText = blocks[idx - 1]?.text.trim() || '';

    let role: TemplateSlotRole = 'keep_verbatim';
    let lockMode: TemplateBlueprintNode['lockMode'] = 'auto';
    let tablePurpose: TemplateTablePurpose | undefined;
    let isLeadInIntro = false;

    if (tokens.length > 0) {
      role = 'placeholder_token';
    } else if (/^(?:IN\s+THE\s+)?HIGH\s+COURT\s+OF\b|^IN\s+THE\s+COURT\s+OF\b/i.test(t) && t.length < 180) {
      role = 'court_heading';
      sawVersusInZone = false;
    } else if (
      /^(AT\s+(JABALPUR|INDORE|GWALIOR)|PRINCIPAL\s+SEAT|BENCH\s+AT\s+(INDORE|GWALIOR))/i.test(upper) &&
      t.length < 100
    ) {
      role = 'court_heading';
    } else if (
      /^(W\.?\s*P\.?|M\.?\s*P\.?|W\.?\s*A\.?|M\.?\s*CR\.?\s*C\.?|CR\.?\s*A\.?|CR\.?\s*R\.?|F\.?\s*A\.?|S\.?\s*A\.?|M\.?\s*A\.?|C\.?\s*R\.?|I\.?\s*A\.?|B\.?\s*A\.?|WRIT\s+PETITION|BAIL\s+APPLICATION|CASE|MISC\.?\s*CRIMINAL\s*CASE)\s*(NO\.?|NUMBER)?\s*(?:[\d_\/\-]+|OF\s+\d{4})/i.test(
        t
      ) &&
      t.length < 160
    ) {
      role = 'case_number';
    } else if (
      /^(?:\(?\s*(?:UNDER\s+SECTION|UNDER\s+ARTICLE|U\/S|U\/A)|(?:WRIT\s+PETITION|MISCELLANEOUS\s+PETITION|CRIMINAL\s+APPEAL|CRIMINAL\s+REVISION|CIVIL\s+REVISION|BAIL\s+APPLICATION|APPLICATION|INTERLOCUTORY\s+APPLICATION)\s+(?:UNDER\s+SECTION|UNDER\s+ARTICLE|U\/S|U\/A))/i.test(
        upper
      ) &&
      t.length < 220
    ) {
      role = 'statutory_provisions';
    } else if (/^INDEX[:\-\s]*$/i.test(upper) && t.length < 45) {
      zone = 'index';
      sawVersusInZone = false;
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (
      /^(CHRONOLOGY(\s+OF\s+EVENTS)?|LIST\s+OF\s+DATES(\s*(AND|&)\s*EVENTS)?|DATES\s*(AND|&)\s*EVENTS|SYNOPSIS(\s*(AND|&)\s*DATES)?|BRIEF\s+SYNOPSIS)[:\-\s]*$/i.test(
        upperNoPrefix
      ) &&
      t.length < 110
    ) {
      zone = 'chronology';
      role = 'chronology_heading';
    } else if (/^(MEMO\s+OF\s+|MEMORANDUM\s+OF\s+|APPLICATION\s+FOR\s+)/i.test(upperNoPrefix) && t.length < 180) {
      zone = 'memo_header';
      sawVersusInZone = false;
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (
      /^(SUBJECT\s+MATTER(?:\s+IN\s+BRIEF)?|BRIEF\s+OF\s+(?:THE\s+)?CASE|BRIEF\s+BACKGROUND|CASE\s+SUMMARY)[:\-\s]*$/i.test(
        upperNoPrefix
      ) &&
      t.length < 110
    ) {
      zone = 'brief';
      role = 'brief_heading';
      lockMode = 'keep_verbatim';
    } else if (
      /^(PARTICULARS\s+OF\s+(?:THE\s+)?(?:CAUSE|ORDER|IMPUGNED)|DETAILS\s+OF\s+(?:REMEDIES|IMPUGNED)|A\s+DECLARATION\s+THAT|DECLARATION\s*:|DELAY,?\s+IF\s+ANY)/i.test(
        upperNoPrefix
      ) &&
      zone !== 'facts' &&
      zone !== 'grounds'
    ) {
      zone = 'particulars';
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (
      /^(FACTS(\s+OF\s+THE\s+CASE|\s+IN\s+BRIEF)?|BRIEF\s+FACTS(\s+OF\s+THE\s+CASE)?|STATEMENT\s+OF\s+FACTS|PARTICULARS\s+OF\s+THE\s+CASE|FACTUAL\s+MATRIX|BRIEF\s+FACTS\s+AND\s+CIRCUMSTANCES)[:\-\s]*$/i.test(
        upperNoPrefix
      ) &&
      t.length < 110
    ) {
      zone = 'facts';
      role = 'facts_heading';
      lockMode = 'keep_verbatim';
    } else if (
      /^(GROUNDS(\s+FOR\s+.*|\s+OF\s+.*|\s+URGED)?|LEGAL\s+GROUNDS)[:\-\s]*$/i.test(upperNoPrefix) &&
      t.length < 100
    ) {
      zone = 'grounds';
      role = 'grounds_heading';
      lockMode = 'keep_verbatim';
    } else if (
      /^(DETAILS\s+OF\s+DOCUMENTS\s+RELIED\s+UPON|CAVEAT(\s+NOTICE)?|VALUATION|COURT\s+FEE\s+PAID)[:\-\s]*$/i.test(
        upperNoPrefix
      ) ||
      /^(?:7|9|10|11)\.\s+(DETAILS\s+OF\s+DOCUMENTS|CAVEAT)/i.test(upper)
    ) {
      zone = 'other_boiler';
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (
      /^(?:INTERIM\s+(?:RELIEF|ORDER|PRAYER|DIRECTION|STAY)|AD[\-\s]INTERIM\s+(?:RELIEF|ORDER|WRIT|STAY))(?:\s*,?\s*(?:IF\s+(?:PRAYED\s+FOR|ANY)))?[:\-\s]*$/i.test(
        upperNoPrefix
      ) &&
      t.length < 110
    ) {
      zone = 'interim';
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (
      /^(PRAYER|RELIEFS?\s+SOUGHT|RELIEFS?\s+CLAIMED|RELIEFS?\s+PRAYED\s+FOR|RELIEF\s+CLAUSE)[:\-\s]*$/i.test(
        upperNoPrefix
      ) &&
      t.length < 85
    ) {
      zone = 'prayer';
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (
      /^(IT\s+IS,?\s*THEREFORE,?\s*MOST\s+(HUMBLY|RESPECTFULLY)\s+PRAYED|WHEREFORE,?\s*IT\s+IS\s+(MOST\s+HUMBLY\s+)?PRAYED)/i.test(
        upper
      )
    ) {
      zone = 'prayer';
      role = 'prayer';
    } else if (
      /^AFFIDAVIT(?:\s+(?:IN\s+SUPPORT(?:\s+OF\s+.*)?|OF\s+.*))?[:\-\s]*$/i.test(upper) &&
      t.length < 95
    ) {
      zone = 'affidavit';
      sawVersusInZone = false;
      sawVerificationHeadingInAffidavit = false;
      role = 'affidavit_heading';
      lockMode = 'keep_verbatim';
    } else if (/^VERIFICATION[:\-\s]*$/i.test(upper) && t.length < 40) {
      sawVerificationHeadingInAffidavit = true;
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (
      /^(LIST\s+OF\s+DOCUMENTS|DOCUMENTS\s+RELIED\s+UPON|LIST\s+OF\s+ANNEXURES|ANNEXURES\s+LIST)[:\-\s]*$/i.test(
        upperNoPrefix
      ) &&
      t.length < 110
    ) {
      zone = 'list_of_docs';
      sawVersusInZone = false;
      sawVerificationHeadingInAffidavit = false;
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (/^[\-\s]*V\s*E\s*R\s*S\s*U\s*S[\-\s]*$|^V\/S\.?$|^VS\.?$/i.test(upper)) {
      sawVersusInZone = true;
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (/^(BETWEEN|IN\s+THE\s+MATTER\s+OF)\s*:?$/i.test(upper)) {
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (
      /(COUNSEL\s+FOR|ADVOCATE\s+FOR|THROUGH\s+COUNSEL|FILED\s+BY)/i.test(upper) &&
      t.length < 140 &&
      zone !== 'facts' &&
      zone !== 'grounds'
    ) {
      role = 'counsel_signoff';
    } else if (
      /^(PLACE\s*:|DATE\s*:|DATED\s*:)/i.test(upper) &&
      t.length < 120
    ) {
      role = 'counsel_signoff';
    } else if (
      (zone === 'prayer' || zone === 'other_boiler' || zone === 'affidavit' || zone === 'chronology') &&
      (/^\([A-Z.\s]{3,45}\)$/.test(upper) || /^SH\.?\s+[A-Z.\s]+ADVOCATE\b/i.test(upper)) &&
      /(COUNSEL\s+FOR|ADVOCATE\s+FOR|THROUGH\s+COUNSEL)/i.test(nextText)
    ) {
      role = 'counsel_signoff';
    } else if (
      (/^\s*(?:I[,\s]+.*\bdo\s+hereby\s+(?:declare\s+and\s+)?verify|I[,\s]+.*above[\s-]+named\s+deponent\b.*\bverify|Verified\s+(?:at|on)\b|Sworn\s+(?:and\s+verified\s+)?(?:at|on|before)\b)/i.test(
        t
      ) ||
        /\bdo\s+hereby\s+(?:declare\s+and\s+)?verify\b/i.test(t)) &&
      (zone === 'affidavit' || zone === 'prayer' || zone === 'other_boiler')
    ) {
      role = 'affidavit_verification';
    } else if (b.kind === 'table_row') {
      const tblKey = b.nodeId.includes(':tbl:') ? b.nodeId.replace(/:r:\d+$/, '') : b.xmlPart;
      tablePurpose = tablePurposes.get(tblKey) || 'generic';
      const firstCell = (b.cells?.[0] || '').trim().toUpperCase();
      const rowTextUpper = upper;
      const isTableHeader =
        /^(S\.?\s*NO\.?|SR\.?\s*NO\.?|DATE|PARTICULARS|DESCRIPTION|ANNEXURES?|PAGE|CRIME)/i.test(
          firstCell
        ) && /(PARTICULARS|DESCRIPTION|EVENT|DATE|PAGE|ANNEXURES?|REMARK|CASE)/i.test(rowTextUpper);
      const isVersusRow = /^[\-\s]*V\s*E\s*R\s*S\s*U\s*S[\-\s]*$|^VS\.?$|^V\/S\.?$/i.test(rowTextUpper);

      if (isTableHeader || isVersusRow) {
        role = 'keep_verbatim';
        lockMode = 'keep_verbatim';
        if (isVersusRow) sawVersusInZone = true;
      } else if (tablePurpose === 'crime_particulars') {
        role = 'police_crime_particulars';
      } else if (tablePurpose === 'counsel_signoff') {
        role = 'counsel_signoff';
      } else if (tablePurpose === 'cause_title') {
        const isEmbeddedSubjectMatter = /\bSUBJECT\s+MATTER(?:\s+IN\s+BRIEF)?\b/i.test(rowTextUpper);
        const isEmbeddedParticulars = /\b(PARTICULARS\s+OF\s+(?:THE\s+)?(?:CAUSE|ORDER|IMPUGNED)|DATE\s+OF\s+(?:THE\s+)?ORDER|MEMO\s*NO|IMPUGNED\s+ORDER)\b/i.test(
          rowTextUpper
        );
        const isEmbeddedCrime = /\b(CRIME\s*NO|POLICE\s*STATION|DATE\s+OF\s+ARREST)\b/i.test(rowTextUpper);
        const isEmbeddedDecl = /\b(REMEDIES\s+EXHAUSTED|DELAY,?\s+IF\s+ANY|A\s+DECLARATION\s+THAT|NO\s+SIMILAR\s+BAIL)\b/i.test(
          rowTextUpper
        );

        if (isEmbeddedSubjectMatter) {
          role = (b.cells?.filter(Boolean).length || 0) >= 2 ? 'brief_of_case' : 'brief_heading';
          if (role === 'brief_heading') lockMode = 'keep_verbatim';
        } else if (isEmbeddedCrime) {
          role = 'police_crime_particulars';
        } else if (isEmbeddedParticulars) {
          role = 'particulars_of_cause';
        } else if (isEmbeddedDecl) {
          role = 'keep_verbatim';
          lockMode = 'keep_verbatim';
        } else if (zone === 'index' || zone === 'list_of_docs' || zone === 'chronology' || zone === 'affidavit') {
          role = 'cause_title_repeat';
          if (/\b(RESPONDENTS?|NON[-\s]?APPLICANTS?)\b/i.test(rowTextUpper)) sawVersusInZone = true;
        } else {
          const isElabTable = zone === 'memo_header' || elaborateCauseTables.has(tblKey);
          const isRespCell =
            /\b(RESPONDENTS?|NON[-\s]?APPLICANTS?)\b/i.test(rowTextUpper) ||
            (sawVersusInZone &&
              (isInstitutionalPartyLine(t) || isPartyDetailLine(t) || (b.cells?.length || 0) >= 2));
          if (isRespCell) {
            sawVersusInZone = true;
            role = isElabTable ? 'elaborate_respondent' : 'standard_cause_title_respondent';
          } else {
            role = isElabTable ? 'elaborate_petitioner' : 'standard_cause_title_petitioner';
          }
        }
      } else if (tablePurpose === 'chronology' || zone === 'chronology') {
        role = 'chronology_row';
      } else if (tablePurpose === 'index' || tablePurpose === 'list_of_documents' || zone === 'index' || zone === 'list_of_docs') {
        if (
          isStructuralIndexRow(rowTextUpper) &&
          (tablePurpose === 'index' ||
            zone === 'index' ||
            /\b(VAKALATNAMA|MEMO\s+OF\s+APPEARANCE|COURT\s*FEE)\b/i.test(rowTextUpper))
        ) {
          role = 'keep_verbatim';
          lockMode = 'keep_verbatim';
        } else {
          role = 'annexure_row';
        }
      } else {
        role = 'keep_verbatim';
        lockMode = 'keep_verbatim';
      }
    } else {
      // Paragraph classifications inside active zone
      // Guard: plain paragraphs can NEVER be chronology_row or annexure_row!
      if (isRepeatPartySummaryLine(t)) {
        if (/^(?:RESPONDENTS?|NON[-\s]?APPLICANTS?)\b/i.test(t)) sawVersusInZone = true;
        role = 'cause_title_repeat';
      } else if (zone === 'brief') {
        role = 'brief_of_case';
      } else if (zone === 'facts') {
        if (isLikelyLeadInIntroParagraph(t, b.isListItem, b.numberingPrefix)) {
          role = 'keep_verbatim';
          isLeadInIntro = true;
        } else {
          role = 'fact_paragraph';
        }
      } else if (zone === 'grounds') {
        if (isLikelyLeadInIntroParagraph(t, b.isListItem, b.numberingPrefix)) {
          role = 'keep_verbatim';
          isLeadInIntro = true;
        } else {
          role = 'ground_paragraph';
        }
      } else if (zone === 'interim') {
        role = 'interim_relief';
      } else if (zone === 'prayer') {
        if (/^(PLACE|DATE|DATED|JABALPUR|INDORE|GWALIOR|COUNSEL|ADVOCATE)/i.test(upper) && t.length < 110) {
          role = 'counsel_signoff';
        } else if (/^DEPONENT\b/i.test(upper) && t.length < 40) {
          role = 'keep_verbatim';
          lockMode = 'keep_verbatim';
        } else if (/^AND\s+FOR\s+THIS\s+ACT\s+OF\s+KINDNESS/i.test(upper)) {
          role = 'keep_verbatim';
          lockMode = 'keep_verbatim';
        } else {
          role = 'prayer';
        }
      } else if (zone === 'particulars') {
        if (/^(PLACE|DATE|DATED|COUNSEL|ADVOCATE)/i.test(upper) && t.length < 110) {
          role = 'counsel_signoff';
        } else if (isStaticParticularsBoilerplate(upper, upperNoPrefix)) {
          role = 'keep_verbatim';
          lockMode = 'keep_verbatim';
        } else {
          role = 'particulars_of_cause';
        }
      } else if (zone === 'other_boiler') {
        if (/^(PLACE|DATE|DATED|COUNSEL|ADVOCATE)/i.test(upper) && t.length < 110) {
          role = 'counsel_signoff';
        } else {
          role = 'keep_verbatim';
          lockMode = 'keep_verbatim';
        }
      } else if (zone === 'affidavit') {
        if (
          /^I[,\s]+/i.test(t) &&
          /(solemnly\s+affirm|state\s+on\s+oath|S\/o|D\/o|W\/o|aged\s+about)/i.test(t)
        ) {
          role = 'affidavit_deponent';
        } else if (
          /^VERIF/i.test(upper) && t.length >= 40
        ) {
          role = 'affidavit_verification';
        } else if (
          sawVerificationHeadingInAffidavit &&
          !/^(?:DEPONENT|IDENTIFIED\s+BY|OATH\s+COMMISSIONER|NOTARY|SOLEMNLY\s+AFFIRMED|PLACE|DATE|DATED|COUNSEL|ADVOCATE)\b/i.test(
            upper
          ) &&
          /\b(?:verify|verified|true\s+and\s+correct|personal\s+knowledge|record|nothing\s+material|concealed)\b/i.test(
            t
          )
        ) {
          role = 'affidavit_verification';
        } else if (hasTabbedSideDesignation(t, 'pet')) {
          role = 'standard_cause_title_petitioner';
        } else if (hasTabbedSideDesignation(t, 'resp')) {
          sawVersusInZone = true;
          role = 'standard_cause_title_respondent';
        } else if (isSideDesignation(t, 'pet')) {
          role = 'keep_verbatim';
          lockMode = 'keep_verbatim';
        } else if (isSideDesignation(t, 'resp')) {
          sawVersusInZone = true;
          role = 'keep_verbatim';
          lockMode = 'keep_verbatim';
        } else if (nextText && isSideDesignation(nextText, 'pet')) {
          role = 'standard_cause_title_petitioner';
        } else if (nextText && isSideDesignation(nextText, 'resp')) {
          role = 'standard_cause_title_respondent';
        } else if (/^\d{1,2}[\.\)]\s+/.test(t) || /\bThat\s+I\s+am\b/i.test(t)) {
          role = 'affidavit_para';
        } else if (/^DEPONENT\b/i.test(upper) && t.length < 30) {
          role = 'keep_verbatim';
          lockMode = 'keep_verbatim';
        } else if (/^(PLACE|DATE|DATED)/i.test(upper) && t.length < 90) {
          role = 'counsel_signoff';
        }
      } else if (
        zone === 'memo_header' ||
        zone === 'header' ||
        zone === 'index' ||
        zone === 'list_of_docs' ||
        zone === 'chronology'
      ) {
        if (
          /\b(CRIME\s*NO\.?\s*[:\-]|P\.?\s*S\.?\s*[:\-]|POLICE\s+STATION\s*[:\-])/i.test(upper) &&
          t.length < 160
        ) {
          role = 'police_crime_particulars';
        } else if (hasTabbedSideDesignation(t, 'pet')) {
          role =
            zone === 'index' || zone === 'list_of_docs' || zone === 'chronology'
              ? 'cause_title_repeat'
              : zone === 'memo_header'
                ? 'elaborate_petitioner'
                : 'standard_cause_title_petitioner';
        } else if (hasTabbedSideDesignation(t, 'resp')) {
          sawVersusInZone = true;
          role =
            zone === 'index' || zone === 'list_of_docs' || zone === 'chronology'
              ? 'cause_title_repeat'
              : zone === 'memo_header'
                ? 'elaborate_respondent'
                : 'standard_cause_title_respondent';
        } else if (isSideDesignation(t, 'pet')) {
          role = 'keep_verbatim';
          lockMode = 'keep_verbatim';
        } else if (isSideDesignation(t, 'resp')) {
          sawVersusInZone = true;
          role = 'keep_verbatim';
          lockMode = 'keep_verbatim';
        } else if (isPartyDetailLine(t)) {
          role = sawVersusInZone ? 'elaborate_respondent' : 'elaborate_petitioner';
        } else if (nextText && isSideDesignation(nextText, 'pet')) {
          role =
            zone === 'index' || zone === 'list_of_docs' || zone === 'chronology'
              ? 'cause_title_repeat'
              : zone === 'memo_header'
                ? 'elaborate_petitioner'
                : 'standard_cause_title_petitioner';
        } else if (nextText && isSideDesignation(nextText, 'resp')) {
          role =
            zone === 'index' || zone === 'list_of_docs' || zone === 'chronology'
              ? 'cause_title_repeat'
              : zone === 'memo_header'
                ? 'elaborate_respondent'
                : 'standard_cause_title_respondent';
        } else if (
          zone === 'memo_header' &&
          sawVersusInZone &&
          (isInstitutionalPartyLine(t) || /^\d{1,2}[\.\)]\s+/.test(t) || isPartyDetailLine(nextText))
        ) {
          role = 'elaborate_respondent';
        } else if (
          zone === 'memo_header' &&
          !sawVersusInZone &&
          (isPartyDetailLine(nextText) || /^\d{1,2}[\.\)]\s+/.test(t) || /^BETWEEN\b/i.test(prevText))
        ) {
          role = 'elaborate_petitioner';
        } else if (/\b(PETITIONERS?|APPLICANTS?|APPELLANTS?|REVISIONISTS?)\b/i.test(upper) && t.length < 180) {
          role =
            zone === 'index' || zone === 'list_of_docs' || zone === 'chronology'
              ? 'cause_title_repeat'
              : zone === 'header'
                ? 'standard_cause_title_petitioner'
                : 'elaborate_petitioner';
        } else if (/\b(RESPONDENTS?|NON[-\s]?APPLICANTS?)\b/i.test(upper) && t.length < 180) {
          sawVersusInZone = true;
          role =
            zone === 'index' || zone === 'list_of_docs' || zone === 'chronology'
              ? 'cause_title_repeat'
              : zone === 'header'
                ? 'standard_cause_title_respondent'
                : 'elaborate_respondent';
        } else if (zone === 'memo_header' && /^1\.\s+That\b/i.test(t)) {
          zone = 'facts';
          role = 'fact_paragraph';
        }
      }
    }

    return {
      nodeId: b.nodeId,
      xmlPart: b.xmlPart,
      kind: b.kind,
      text: b.text,
      cells: b.cells,
      cellHasNumPr: b.cellHasNumPr,
      styleName: b.styleName,
      isListItem: b.isListItem,
      numberingPrefix: b.numberingPrefix,
      numberingSeparator: b.numberingSeparator,
      role,
      tablePurpose,
      isLeadInIntro: isLeadInIntro || undefined,
      category: inferSlotCategory(role, lockMode),
      structuralClass: inferStructuralClass(role, lockMode, b.text, isLeadInIntro),
      lockMode,
      detectedTokens: tokens.length > 0 ? tokens : undefined,
      spacing: b.spacing,
      formatting: b.formatting,
      indent: b.indent,
      _zone: zone,
    };
  });

  // Second pass: inside `facts` and `grounds`, guarantee unnumbered lead-in prose BEFORE the first genuine
  // numbered / native-list item is NEVER chosen as fact_paragraph / ground_paragraph prototype!
  const demotePreListIntro = (targetZone: SectionZone, targetRole: 'fact_paragraph' | 'ground_paragraph') => {
    const firstNumberedIdx = rawNodes.findIndex(
      (n) =>
        n._zone === targetZone &&
        n.role === targetRole &&
        (Boolean(n.isListItem) || Boolean(n.numberingPrefix))
    );
    if (firstNumberedIdx <= 0) return;
    for (let i = 0; i < firstNumberedIdx; i++) {
      const n = rawNodes[i];
      if (n._zone === targetZone && n.role === targetRole && !n.isListItem && !n.numberingPrefix) {
        n.role = 'keep_verbatim';
        n.isLeadInIntro = true;
        n.category = 'constant';
        n.structuralClass = 'reusable_structure';
      }
    }
  };
  demotePreListIntro('facts', 'fact_paragraph');
  demotePreListIntro('grounds', 'ground_paragraph');

  const nodes: TemplateBlueprintNode[] = rawNodes.map(({ _zone: _z, ...rest }) => rest);

  return buildBlueprintSummary(
    nodes,
    archiveFormat,
    'Deterministic Offline',
    defaultSpacing,
    defaultTypography,
    formattingProfile,
    tablesMeta
  );
}

export function buildBlueprintSummary(
  nodes: TemplateBlueprintNode[],
  archiveFormat: TemplateArchiveFormat,
  inspectionSource: TemplateBlueprint['inspectionSource'],
  defaultSpacing?: TemplateSpacingProfile,
  defaultTypography?: TemplateBlueprint['defaultTypography'],
  formattingProfile?: TemplateFormattingDetailProfile,
  tablesMeta?: TemplateBlueprint['tablesMeta']
): TemplateBlueprint {
  const normalizedNodes = nodes.map((n) => ({
    ...n,
    category: n.category || inferSlotCategory(n.role, n.lockMode),
    structuralClass:
      n.structuralClass || inferStructuralClass(n.role, n.lockMode, n.text, Boolean(n.isLeadInIntro)),
  }));

  const proceedingSignals = detectTemplateProceedingSignals(normalizedNodes);

  const headingHierarchy = normalizedNodes
    .filter(
      (n) =>
        n.kind === 'heading' ||
        n.role === 'court_heading' ||
        n.role === 'facts_heading' ||
        n.role === 'grounds_heading' ||
        n.role === 'chronology_heading' ||
        n.role === 'brief_heading' ||
        n.role === 'affidavit_heading'
    )
    .map((n) => ({
      nodeId: n.nodeId,
      text: n.text.slice(0, 140),
      level: n.role === 'court_heading' ? 1 : 2,
      role: n.role,
    }));

  const sectionSet: string[] = [];
  const pushSec = (label: string) => {
    if (!sectionSet.includes(label)) sectionSet.push(label);
  };
  for (const n of normalizedNodes) {
    if (n.role === 'court_heading') pushSec('Court Heading');
    if (n.role === 'standard_cause_title_petitioner' || n.role === 'elaborate_petitioner' || n.role === 'cause_title_repeat') pushSec('Cause Title');
    if (n.role === 'police_crime_particulars') pushSec('Crime & Custody Particulars');
    if (n.role === 'particulars_of_cause') pushSec('Particulars of Cause');
    if (n.role === 'chronology_heading' || n.role === 'chronology_row') pushSec('Chronology');
    if (n.role === 'brief_heading' || n.role === 'brief_of_case') pushSec('Brief of Case');
    if (n.role === 'facts_heading' || n.role === 'fact_paragraph') pushSec('Facts');
    if (n.role === 'grounds_heading' || n.role === 'ground_paragraph') pushSec('Grounds');
    if (n.role === 'interim_relief') pushSec('Interim Relief');
    if (n.role === 'prayer') pushSec('Prayer');
    if (n.role === 'counsel_signoff') pushSec('Counsel Sign-off');
    if (n.role === 'affidavit_heading' || n.role === 'affidavit_deponent') pushSec('Affidavit & Verification');
    if (n.role === 'annexure_row') pushSec('Index / List of Documents');
  }

  const repeatRoles: TemplateSlotRole[] = [
    'fact_paragraph',
    'ground_paragraph',
    'elaborate_petitioner',
    'elaborate_respondent',
    'prayer',
    'chronology_row',
    'annexure_row',
    'affidavit_para',
  ];
  const repeatedGroups = repeatRoles
    .map((role) => {
      const matching = normalizedNodes.filter((n) => n.role === role && !n.isLeadInIntro);
      if (matching.length === 0) return null;
      const proto = matching[0];
      return {
        role,
        count: matching.length,
        prototypeNodeId: proto.nodeId,
        hasLeadInIntro: normalizedNodes.some((n) => Boolean(n.isLeadInIntro)),
        numberingSample: proto.numberingPrefix,
        isNativeList: Boolean(proto.isListItem),
      };
    })
    .filter((g): g is NonNullable<typeof g> => g !== null);

  const firstFact = normalizedNodes.find((n) => n.role === 'fact_paragraph' && !n.isLeadInIntro);
  const firstGround = normalizedNodes.find((n) => n.role === 'ground_paragraph' && !n.isLeadInIntro);
  const firstPrayer = normalizedNodes.find((n) => n.role === 'prayer');

  const petSlots = normalizedNodes.filter(
    (n) => n.role === 'standard_cause_title_petitioner' || n.role === 'elaborate_petitioner'
  );
  const respSlots = normalizedNodes.filter(
    (n) => n.role === 'standard_cause_title_respondent' || n.role === 'elaborate_respondent'
  );
  const hasTableCause = normalizedNodes.some(
    (n) =>
      (n.role === 'standard_cause_title_petitioner' || n.role === 'elaborate_petitioner') &&
      n.kind === 'table_row'
  );
  const hasTabCause = normalizedNodes.some(
    (n) =>
      (n.role === 'standard_cause_title_petitioner' || n.role === 'elaborate_petitioner') &&
      n.kind !== 'table_row' &&
      n.text.includes('\t')
  );

  const optionalSections = ['Chronology', 'Brief of Case', 'Interim Relief'].filter((s) =>
    sectionSet.includes(s)
  );
  const requiredSections = sectionSet.filter((s) => !optionalSections.includes(s));

  return {
    schemaVersion: 6,
    archiveFormat,
    inspectedAt: new Date().toISOString(),
    inspectionSource,
    defaultSpacing,
    defaultTypography,
    formattingProfile,
    proceedingSignals,
    sectionSequence: sectionSet,
    headingHierarchy,
    repeatedGroups,
    numberingRules: {
      factsStyle: firstFact?.isListItem ? 'native_list' : firstFact?.numberingPrefix || 'plain',
      groundsStyle: firstGround?.isListItem ? 'native_list' : firstGround?.numberingPrefix || 'plain',
      prayerStyle: firstPrayer?.isListItem ? 'native_list' : firstPrayer?.numberingPrefix || 'plain',
      usesNativeWordNumbering: Boolean(
        formattingProfile?.hasNumberingXml || firstFact?.isListItem || firstGround?.isListItem
      ),
    },
    partyStructure: {
      layout: hasTableCause && hasTabCause ? 'mixed' : hasTableCause ? 'table' : hasTabCause ? 'tabbed_paragraphs' : 'stacked_paragraphs',
      hasStandardCauseTitle: normalizedNodes.some(
        (n) => n.role === 'standard_cause_title_petitioner' || n.role === 'standard_cause_title_respondent'
      ),
      hasElaborateCauseTitle: normalizedNodes.some(
        (n) => n.role === 'elaborate_petitioner' || n.role === 'elaborate_respondent'
      ),
      petitionerSlotCount: petSlots.length,
      respondentSlotCount: respSlots.length,
      hasInstitutionalRespondent: respSlots.some((r) =>
        /\b(STATE\s+OF|UNION\s+OF|COLLECTOR|COMMISSIONER|S\.?H\.?O|POLICE\s+STATION)\b/i.test(r.text)
      ),
    },
    tablesMeta,
    optionalSections,
    requiredSections,
    affidavitStructure: {
      present: normalizedNodes.some((n) => n.structuralClass === 'affidavit_verification'),
      hasHeading: normalizedNodes.some((n) => n.role === 'affidavit_heading'),
      hasDeponentLine: normalizedNodes.some((n) => n.role === 'affidavit_deponent'),
      hasVerification: normalizedNodes.some((n) => n.role === 'affidavit_verification'),
      paragraphCount: normalizedNodes.filter((n) => n.role === 'affidavit_para').length,
    },
    nodes: normalizedNodes,
    summary: {
      totalNodes: normalizedNodes.length,
      factsCount: normalizedNodes.filter((n) => n.role === 'fact_paragraph' && !n.isLeadInIntro).length,
      groundsCount: normalizedNodes.filter((n) => n.role === 'ground_paragraph' && !n.isLeadInIntro).length,
      chronologyRowsCount: normalizedNodes.filter((n) => n.role === 'chronology_row').length,
      annexureRowsCount: normalizedNodes.filter((n) => n.role === 'annexure_row').length,
      hasTokens: normalizedNodes.some((n) => (n.detectedTokens?.length || 0) > 0),
      constantCount: normalizedNodes.filter((n) => n.category === 'constant').length,
      changeableCount: normalizedNodes.filter((n) => n.category === 'changeable').length,
      replaceableCount: normalizedNodes.filter((n) => n.category === 'replaceable').length,
    },
  };
}

export async function inspectTemplateArchive(
  buffer: Uint8Array | Buffer,
  fileName: string
): Promise<{
  archiveFormat: TemplateArchiveFormat;
  blueprint: TemplateBlueprint;
  extractedText: string;
}> {
  const indexed = await loadAndScanArchive(buffer, fileName);
  const blueprint = classifyTemplateNodesDeterministic(
    indexed.blocks,
    indexed.archiveFormat,
    indexed.defaultSpacing,
    indexed.defaultTypography,
    indexed.formattingProfile
  );
  const extractedText = indexed.blocks.map((b) => b.text).join('\n\n');
  return {
    archiveFormat: indexed.archiveFormat,
    blueprint,
    extractedText,
  };
}

// =========================================================================
// FORMAT-PRESERVING XML NODE MUTATION (REPLACE / CLONE_REPEAT / DELETE)
// =========================================================================

function stripDocxBookmarks(xml: string): string {
  return xml
    .replace(/<w:bookmarkStart\b[^>]*\/>/g, '')
    .replace(/<w:bookmarkEnd\b[^>]*\/>/g, '');
}

function buildDocxRunsXml(
  text: string,
  primaryRPr: string,
  prefixRPr?: string,
  rightTabRPr?: string
): string {
  const encodeSegment = (segText: string, rPr: string) => {
    const lines = segText.split('\n');
    const chunks: string[] = [];
    lines.forEach((line, lineIdx) => {
      if (lineIdx > 0) chunks.push('<w:br/>');
      const tabParts = line.split('\t');
      tabParts.forEach((tp, tabIdx) => {
        if (tabIdx > 0) chunks.push('<w:tab/>');
        if (tp.length > 0) {
          chunks.push(`<w:t xml:space="preserve">${escapeXml(tp)}</w:t>`);
        }
      });
    });
    if (chunks.length === 0) chunks.push('<w:t xml:space="preserve"></w:t>');
    return `<w:r>${rPr}${chunks.join('')}</w:r>`;
  };

  // Preserve left/right styling across tab stops (e.g. "Place: Jabalpur\t\t(Advocate)" or "SONU YADAV\t\t...PETITIONER")
  if (rightTabRPr && rightTabRPr !== primaryRPr && text.includes('\t')) {
    const firstTabIdx = text.indexOf('\t');
    const afterTabsIdx = text.slice(firstTabIdx).search(/[^\t]/);
    if (afterTabsIdx > 0) {
      const tabsStr = text.slice(firstTabIdx, firstTabIdx + afterTabsIdx);
      const leftStr = text.slice(0, firstTabIdx);
      const rightStr = text.slice(firstTabIdx + afterTabsIdx);
      return `${leftStr ? encodeSegment(leftStr, primaryRPr) : ''}${encodeSegment(tabsStr, '')}${encodeSegment(rightStr, rightTabRPr)}`;
    }
  }

  if (prefixRPr && prefixRPr !== primaryRPr) {
    const prefixMatch = text.match(
      /^(\([ivxIVX]{1,6}\)|[ivxIVX]{1,6}[\.\)]|\(\d{1,3}\)|\d{1,2}\.\d{1,2}\.?|\d{1,3}[\.\)]|\([A-Za-z]{1,3}\)|[A-Za-z][\.\)])([ \t\u00A0]+)/
    );
    if (prefixMatch) {
      const prefix = prefixMatch[1];
      const sep = prefixMatch[2];
      const rest = text.slice(prefix.length + sep.length);
      return `${encodeSegment(prefix, prefixRPr)}${encodeSegment(sep + rest, primaryRPr)}`;
    }
    const colonLabelMatch = text.match(/^([^:\n]{2,40}:)([ \t]*)/);
    if (colonLabelMatch) {
      const label = colonLabelMatch[1];
      const sep = colonLabelMatch[2];
      const rest = text.slice(label.length + sep.length);
      return `${encodeSegment(label, prefixRPr)}${rest || sep ? encodeSegment(sep + rest, primaryRPr) : ''}`;
    }
  }
  return encodeSegment(text, primaryRPr);
}

function replaceDocxParagraphText(
  pXml: string,
  newText: string,
  stripBookmarks = false
): string {
  const openTagEnd = pXml.indexOf('>');
  if (openTagEnd === -1) return pXml;
  const openTag = pXml.slice(0, openTagEnd + 1);
  const closeTagIdx = pXml.lastIndexOf('</w:p>');
  if (closeTagIdx === -1) return pXml;

  const pPrMatch = pXml.match(/<w:pPr\b[\s\S]*?<\/w:pPr>|<w:pPr\b[^>]*\/>/);
  const pPr = pPrMatch ? pPrMatch[0] : '';

  const runMatches = Array.from(pXml.matchAll(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g));
  let longestRunLen = -1;
  let primaryRPr = '';
  let prefixRPr: string | undefined;
  let rightTabRPr: string | undefined;
  let sawTextRun = false;
  let sawTabRun = false;
  let longestLeftLen = -1;
  let longestRightLen = -1;
  const leadingPageBreaks: string[] = [];
  const trailingPageBreaks: string[] = [];

  runMatches.forEach((rm, idx) => {
    const fullRun = rm[0];
    const inner = rm[1];
    const hasPageBreak = /<w:br\b[^>]*w:type="page"|<w:br\b[^>]*w:type="column"/.test(inner);
    const hasText = /<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/.test(inner);
    const hasTab = /<w:tab\b/.test(inner);

    if (hasPageBreak && !hasText) {
      if (!sawTextRun) leadingPageBreaks.push(fullRun);
      else trailingPageBreaks.push(fullRun);
      return;
    }

    const rPrMatch = inner.match(/<w:rPr\b[\s\S]*?<\/w:rPr>/);
    const rPr = rPrMatch ? rPrMatch[0] : '';
    const tText = Array.from(inner.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g))
      .map((m) => m[1])
      .join('');
    if (tText.trim().length > 0) sawTextRun = true;

    if (idx === 0 && tText.trim().length > 0 && tText.trim().length <= 36 && rPr) {
      prefixRPr = rPr;
    }
    if (!sawTabRun && tText.trim().length > longestLeftLen) {
      longestLeftLen = tText.trim().length;
      primaryRPr = rPr;
    } else if (sawTabRun && tText.trim().length > longestRightLen) {
      longestRightLen = tText.trim().length;
      rightTabRPr = rPr;
    }
    if (!sawTabRun && tText.length > longestRunLen) {
      longestRunLen = tText.length;
      primaryRPr = rPr;
    }
    if (hasTab) sawTabRun = true;
  });

  if (!primaryRPr) {
    const pPrRPr = pPr.match(/<w:rPr\b[\s\S]*?<\/w:rPr>/);
    if (pPrRPr) primaryRPr = pPrRPr[0];
  }

  const runsXml = buildDocxRunsXml(newText, primaryRPr, prefixRPr, rightTabRPr);
  const out = `${openTag}${pPr}${leadingPageBreaks.join('')}${runsXml}${trailingPageBreaks.join('')}</w:p>`;
  return stripBookmarks ? stripDocxBookmarks(out) : out;
}

function replaceDocxTableRowCells(
  trXml: string,
  newCells: string[],
  stripBookmarks = false
): string {
  const cellSpans = scanBalancedElements(trXml, new Set(['w:tc']));
  const topCells = cellSpans.filter(
    (c) => !cellSpans.some((other) => other !== c && c.start > other.start && c.end < other.end)
  );
  if (topCells.length === 0) return trXml;

  let patched = trXml;
  for (let idx = topCells.length - 1; idx >= 0; idx--) {
    if (idx >= newCells.length) continue;
    const cellSpan = topCells[idx];
    const cellXml = patched.slice(cellSpan.start, cellSpan.end);
    const allCellPs = scanBalancedElements(cellXml, new Set(['w:p']));
    const pSpans = allCellPs.filter(
      (p) => !allCellPs.some((o) => o !== p && p.start > o.start && p.end < o.end)
    );
    if (pSpans.length === 0) continue;

    const lines = newCells[idx].split('\n');
    let nextCellXml = cellXml;

    const sanitizeCellNumPr = (pXml: string, textForCell: string) => {
      if (/^\s*\d+[.)]?\s*$/.test(textForCell)) {
        return pXml.replace(/<w:numPr\b[\s\S]*?<\/w:numPr>/g, '');
      }
      return pXml;
    };

    if (pSpans.length >= 2 && lines.length >= 2) {
      // Preserve distinct paragraph styles inside multi-paragraph cells (e.g. Line 1 bold name, Line 2 normal details)
      const firstReplaced = replaceDocxParagraphText(
        sanitizeCellNumPr(cellXml.slice(pSpans[0].start, pSpans[0].end), lines[0]),
        lines[0],
        stripBookmarks
      );
      const secondProtoXml = sanitizeCellNumPr(
        cellXml.slice(pSpans[1].start, pSpans[1].end),
        lines.slice(1).join('\n')
      );
      const restReplaced = lines
        .slice(1)
        .map((ln, li) => replaceDocxParagraphText(secondProtoXml, ln, stripBookmarks || li > 0))
        .join('');

      for (let pi = pSpans.length - 1; pi >= 2; pi--) {
        nextCellXml =
          nextCellXml.slice(0, pSpans[pi].start) + nextCellXml.slice(pSpans[pi].end);
      }
      nextCellXml =
        nextCellXml.slice(0, pSpans[0].start) +
        firstReplaced +
        nextCellXml.slice(pSpans[0].end, pSpans[1].start) +
        restReplaced +
        nextCellXml.slice(pSpans[1].end);
    } else {
      const firstP = pSpans[0];
      const replacedFirst = replaceDocxParagraphText(
        sanitizeCellNumPr(cellXml.slice(firstP.start, firstP.end), newCells[idx]),
        newCells[idx],
        stripBookmarks
      );
      for (let pi = pSpans.length - 1; pi >= 1; pi--) {
        nextCellXml =
          nextCellXml.slice(0, pSpans[pi].start) + nextCellXml.slice(pSpans[pi].end);
      }
      nextCellXml =
        nextCellXml.slice(0, firstP.start) + replacedFirst + nextCellXml.slice(firstP.end);
    }

    patched = patched.slice(0, cellSpan.start) + nextCellXml + patched.slice(cellSpan.end);
  }
  return stripBookmarks ? stripDocxBookmarks(patched) : patched;
}

function encodeOdtTextBody(text: string): string {
  const lines = text.split('\n');
  return lines
    .map((line) => {
      const tabParts = line.split('\t');
      return tabParts
        .map((tp) => {
          return escapeXml(tp).replace(
            /  +/g,
            (spaces) => ` <text:s text:c="${spaces.length - 1}"/>`
          );
        })
        .join('<text:tab/>');
    })
    .join('<text:line-break/>');
}

function replaceOdtParagraphText(pXml: string, newText: string): string {
  const openTagEnd = pXml.indexOf('>');
  if (openTagEnd === -1) return pXml;
  const openTag = pXml.slice(0, openTagEnd + 1);
  const tagNameMatch = openTag.match(/^<(text:[ph])\b/);
  const tagName = tagNameMatch ? tagNameMatch[1] : 'text:p';
  const closeTagIdx = pXml.lastIndexOf(`</${tagName}>`);
  if (closeTagIdx === -1) return pXml;

  // Aggregate lengths per <text:span text:style-name="..."> so fragmented LibreOffice spans preserve styling!
  const spanMatches = Array.from(
    pXml.matchAll(/(<text:span\b[^>]*>)([\s\S]*?)<\/text:span>/g)
  );
  const styleLengths = new Map<string, number>();
  for (const sm of spanMatches) {
    const innerLen = sm[2].replace(/<[^>]+>/g, '').trim().length;
    styleLengths.set(sm[1], (styleLengths.get(sm[1]) || 0) + innerLen);
  }

  let dominantSpanOpen: string | null = null;
  let dominantLen = 0;
  for (const [spanOpen, totalLen] of styleLengths.entries()) {
    if (totalLen > dominantLen) {
      dominantLen = totalLen;
      dominantSpanOpen = spanOpen;
    }
  }

  const totalPlainLen = extractOdtParagraphText(pXml).trim().length;
  const encoded = encodeOdtTextBody(newText);
  const body =
    dominantSpanOpen && totalPlainLen > 0 && dominantLen >= totalPlainLen * 0.5
      ? `${dominantSpanOpen}${encoded}</text:span>`
      : encoded;

  return `${openTag}${body}</${tagName}>`;
}

function replaceOdtTableRowCells(trXml: string, newCells: string[]): string {
  const cellSpans = scanBalancedElements(trXml, new Set(['table:table-cell']));
  const topCells = cellSpans.filter(
    (c) => !cellSpans.some((other) => other !== c && c.start > other.start && c.end < other.end)
  );
  if (topCells.length === 0) return trXml;

  let patched = trXml;
  for (let idx = topCells.length - 1; idx >= 0; idx--) {
    if (idx >= newCells.length) continue;
    const cellSpan = topCells[idx];
    const cellXml = patched.slice(cellSpan.start, cellSpan.end);
    const pSpans = scanBalancedElements(cellXml, new Set(['text:p', 'text:h']));
    if (pSpans.length === 0) continue;

    const lines = newCells[idx].split('\n');
    let nextCellXml = cellXml;

    if (pSpans.length >= 2 && lines.length >= 2) {
      const firstReplaced = replaceOdtParagraphText(
        cellXml.slice(pSpans[0].start, pSpans[0].end),
        lines[0]
      );
      const secondProtoXml = cellXml.slice(pSpans[1].start, pSpans[1].end);
      const restReplaced = lines
        .slice(1)
        .map((ln) => replaceOdtParagraphText(secondProtoXml, ln))
        .join('');
      for (let pi = pSpans.length - 1; pi >= 2; pi--) {
        nextCellXml =
          nextCellXml.slice(0, pSpans[pi].start) + nextCellXml.slice(pSpans[pi].end);
      }
      nextCellXml =
        nextCellXml.slice(0, pSpans[0].start) +
        firstReplaced +
        nextCellXml.slice(pSpans[0].end, pSpans[1].start) +
        restReplaced +
        nextCellXml.slice(pSpans[1].end);
    } else {
      const firstP = pSpans[0];
      const replacedFirst = replaceOdtParagraphText(
        cellXml.slice(firstP.start, firstP.end),
        newCells[idx]
      );
      for (let pi = pSpans.length - 1; pi >= 1; pi--) {
        nextCellXml =
          nextCellXml.slice(0, pSpans[pi].start) + nextCellXml.slice(pSpans[pi].end);
      }
      nextCellXml =
        nextCellXml.slice(0, firstP.start) + replacedFirst + nextCellXml.slice(firstP.end);
    }

    patched = patched.slice(0, cellSpan.start) + nextCellXml + patched.slice(cellSpan.end);
  }
  return patched;
}

function toRomanLower(num: number): string {
  const vals: Array<[number, string]> = [
    [10, 'x'],
    [9, 'ix'],
    [5, 'v'],
    [4, 'iv'],
    [1, 'i'],
  ];
  let n = Math.max(1, num);
  let res = '';
  for (const [v, s] of vals) {
    while (n >= v) {
      res += s;
      n -= v;
    }
  }
  return res;
}

function formatRepeatedItemText(
  rawText: string,
  index: number,
  numberingMode: CloneEditOperation['numberingMode'],
  isNativeList: boolean,
  prototypePrefix?: string,
  prototypeSeparator?: '\t' | ' '
): string {
  const cleaned = rawText
    .trim()
    .replace(
      /^(\([ivxIVX]{1,6}\)|[ivxIVX]{1,6}[\.\)]|\(\d{1,3}\)|\d{1,2}\.\d{1,2}\.?|\d{1,3}[\.\)]|\([a-zA-Z]{1,3}\)|[a-zA-Z][\.\)])\s+/,
      ''
    )
    .trim();
  const body = cleaned || rawText.trim();
  const sep = prototypeSeparator === '\t' ? '\t' : ' ';

  if (isNativeList || numberingMode === 'keep_native_list' || numberingMode === 'none') {
    return body;
  }

  // Respect exact numbering style & tab/space separator of the prototype paragraph from the uploaded sample file!
  if (prototypePrefix) {
    const decMatch = prototypePrefix.match(/^(\d{1,2})\.\d{1,2}(\.?)$/);
    if (decMatch) {
      return `${decMatch[1]}.${index + 1}${decMatch[2]}${sep}${body}`;
    }
    if (/^\([ivx]+\)$/i.test(prototypePrefix) && !/^\([a-z]\)$/i.test(prototypePrefix) || prototypePrefix === '(i)') {
      const roman = toRomanLower(index + 1);
      return `(${prototypePrefix === prototypePrefix.toUpperCase() ? roman.toUpperCase() : roman})${sep}${body}`;
    }
    if (/^\([A-Z]\)$/.test(prototypePrefix)) {
      return `(${String.fromCharCode(65 + (index % 26))})${sep}${body}`;
    }
    if (/^\([a-z]\)$/.test(prototypePrefix)) {
      return `(${String.fromCharCode(97 + (index % 26))})${sep}${body}`;
    }
    if (/^[A-Z]\.$/.test(prototypePrefix)) {
      return `${String.fromCharCode(65 + (index % 26))}.${sep}${body}`;
    }
    if (/^[a-z]\.$/.test(prototypePrefix)) {
      return `${String.fromCharCode(97 + (index % 26))}.${sep}${body}`;
    }
    if (/^[a-z]\)$/.test(prototypePrefix)) {
      return `${String.fromCharCode(97 + (index % 26))})${sep}${body}`;
    }
    if (/^\(\d+\)$/.test(prototypePrefix)) {
      return `(${index + 1})${sep}${body}`;
    }
    if (/^\d+\)$/.test(prototypePrefix)) {
      return `${index + 1})${sep}${body}`;
    }
    if (/^\d+\.$/.test(prototypePrefix)) {
      return `${index + 1}.${sep}${body}`;
    }
  }

  if (numberingMode === 'manual_alpha') {
    const letter = String.fromCharCode(65 + (index % 26));
    return `(${letter})${sep}${body}`;
  }
  if (numberingMode === 'manual_number') {
    return `${index + 1}.${sep}${body}`;
  }
  return rawText.trim();
}

function buildDeletedBlockFallbackXml(sourceXml: string, isOdt: boolean): string {
  if (isOdt) return '';
  // Never discard Word section properties (<w:sectPr>) embedded inside a paragraph's <w:pPr>
  const sectMatch = sourceXml.match(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/);
  if (sectMatch) {
    return `<w:p><w:pPr>${sectMatch[0]}</w:pPr></w:p>`;
  }
  return '';
}

function reconcileDocxBookmarks(xml: string): { xml: string; cleanedCount: number } {
  const startIds = new Set<string>();
  const endIds = new Set<string>();
  for (const m of xml.matchAll(/<w:bookmarkStart\b[^>]*w:id="([^"]+)"[^>]*\/?>/g)) {
    startIds.add(m[1]);
  }
  for (const m of xml.matchAll(/<w:bookmarkEnd\b[^>]*w:id="([^"]+)"[^>]*\/?>/g)) {
    endIds.add(m[1]);
  }
  let cleanedCount = 0;
  let out = xml.replace(/<w:bookmarkStart\b[^>]*w:id="([^"]+)"[^>]*\/?>/g, (full, id) => {
    if (!endIds.has(id)) {
      cleanedCount++;
      return '';
    }
    return full;
  });
  out = out.replace(/<w:bookmarkEnd\b[^>]*w:id="([^"]+)"[^>]*\/?>/g, (full, id) => {
    if (!startIds.has(id)) {
      cleanedCount++;
      return '';
    }
    return full;
  });
  return { xml: out, cleanedCount };
}

export async function validateClonedDocumentArchive(
  buffer: Uint8Array | Buffer,
  fileName: string
): Promise<{ valid: boolean; issues: string[]; hasSectPr: boolean; hasNumberingXml: boolean }> {
  const isOdt = fileName.toLowerCase().endsWith('.odt');
  const issues: string[] = [];
  const zip = await JSZip.loadAsync(buffer);

  const checkBalanced = (xml: string, tags: string[], partLabel: string) => {
    for (const tag of tags) {
      const opens = (xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>`, 'g')) || []).filter(
        (m) => !m.endsWith('/>')
      ).length;
      const closes = (xml.match(new RegExp(`</${tag}>`, 'g')) || []).length;
      if (opens !== closes) {
        issues.push(`${partLabel}: unbalanced <${tag}> tags (${opens} open vs ${closes} close).`);
      }
    }
  };

  if (isOdt) {
    const contentXml = await zip.file('content.xml')?.async('string');
    if (!contentXml) {
      issues.push('Missing content.xml in ODT archive.');
    } else {
      checkBalanced(contentXml, ['office:document-content', 'office:body', 'text:p', 'table:table', 'table:table-row', 'table:table-cell'], 'content.xml');
    }
    return {
      valid: issues.length === 0,
      issues,
      hasSectPr: true,
      hasNumberingXml: true,
    };
  }

  const docXml = await zip.file('word/document.xml')?.async('string');
  if (!docXml) {
    issues.push('Missing word/document.xml in DOCX archive.');
  }
  if (!zip.file('[Content_Types].xml')) {
    issues.push('Missing [Content_Types].xml in DOCX archive.');
  }
  if (!zip.file('_rels/.rels')) {
    issues.push('Missing _rels/.rels in DOCX archive.');
  }

  const hasSectPr = docXml ? /<w:sectPr\b[\s\S]*?<\/w:sectPr>/.test(docXml) : false;
  const hasNumberingXml = Boolean(zip.file('word/numbering.xml'));
  if (docXml) {
    checkBalanced(docXml, ['w:document', 'w:body', 'w:p', 'w:tbl', 'w:tr', 'w:tc', 'w:r'], 'word/document.xml');
    if (/<w:numPr\b/.test(docXml) && !hasNumberingXml) {
      issues.push('Document references native numbering (<w:numPr>) but word/numbering.xml is missing.');
    }
    if (!hasSectPr) {
      issues.push('Document is missing <w:sectPr> page size/margin section properties.');
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    hasSectPr,
    hasNumberingXml,
  };
}

function isCourtTitleStartText(rawText: string): boolean {
  const clean = (rawText || '').replace(/\s+/g, ' ').trim();
  if (!clean || clean.length > 160) return false;
  if (
    /\b(?:held|observed|filed|preferred|granted|dismissed|submitted|rejected|ordered|decided|directed)\b/i.test(
      clean
    )
  ) {
    return false;
  }
  return /^(?:IN\s+THE\s+)?(?:HON['’]?BLE\s+)?(?:HIGH\s+COURT|SUPREME\s+COURT)(?:\s+(?:OF|AT)\b|$)|^HIGH\s+COURT(?:\s+(?:OF|AT|JUDICATURE)\b)?|^IN\s+THE\s+(?:COURT\s+OF|FAMILY\s+COURT|COMMERCIAL\s+COURT|SESSIONS\s+COURT|PRINCIPAL\s+BENCH)\b|^BEFORE\s+THE\s+(?:HON['’]?BLE\s+)?(?:HIGH\s+COURT|SUPREME\s+COURT|COURT\s+OF|TRIBUNAL|MOTOR\s+ACCIDENT)\b/i.test(
    clean
  );
}

function ensureDocxParagraphPageBreakBefore(pXml: string): string {
  // Already explicitly enabled
  if (/<w:pageBreakBefore\s*\/>|<w:pageBreakBefore\b[^>]*w:val="(?:1|true|on)"[^>]*\/?>/i.test(pXml)) {
    return pXml;
  }
  // If explicitly disabled (<w:pageBreakBefore w:val="0"/>), flip it on
  if (/<w:pageBreakBefore\b[^>]*\/?>/i.test(pXml)) {
    return pXml.replace(/<w:pageBreakBefore\b[^>]*\/?>/i, '<w:pageBreakBefore/>');
  }
  // If <w:pPr/> self-closing
  if (/<w:pPr\s*\/>/.test(pXml)) {
    return pXml.replace(/<w:pPr\s*\/>/, '<w:pPr><w:pageBreakBefore/></w:pPr>');
  }
  // Insert inside existing <w:pPr> in schema-valid order (after keepLines / keepNext / pStyle if present)
  const pPrMatch = pXml.match(/<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/);
  if (pPrMatch) {
    let pPr = pPrMatch[0];
    if (/<\/w:keepLines>|<w:keepLines\s*\/>/.test(pPr)) {
      pPr = pPr.replace(/(<\/w:keepLines>|<w:keepLines\s*\/>)/, '$1<w:pageBreakBefore/>');
    } else if (/<\/w:keepNext>|<w:keepNext\s*\/>/.test(pPr)) {
      pPr = pPr.replace(/(<\/w:keepNext>|<w:keepNext\s*\/>)/, '$1<w:pageBreakBefore/>');
    } else if (/<w:pStyle\b[^>]*\/>|<\/w:pStyle>/.test(pPr)) {
      pPr = pPr.replace(/(<w:pStyle\b[^>]*\/>|<\/w:pStyle>)/, '$1<w:pageBreakBefore/>');
    } else {
      pPr = pPr.replace(/<w:pPr\b[^>]*>/, '$&<w:pageBreakBefore/>');
    }
    return pXml.replace(pPrMatch[0], pPr);
  }
  // Create <w:pPr> right after <w:p ...>
  return pXml.replace(/^(<w:p\b[^>]*>)/, '$1<w:pPr><w:pageBreakBefore/></w:pPr>');
}

function stripDocxParagraphPageBreakBefore(pXml: string): string {
  return pXml.replace(
    /<w:pageBreakBefore\b[^>]*\/>|<w:pageBreakBefore\b[^>]*>[\s\S]*?<\/w:pageBreakBefore>/gi,
    ''
  );
}

export async function cloneAndPatchTemplateArchive(
  buffer: Uint8Array | Buffer,
  fileName: string,
  operations: CloneEditOperation[],
  options?: {
    skipCourtTitlePageBreaks?: boolean;
    enforceLineSpacing?: number;
    counselAnchorNodeId?: string;
    minBlankLinesBeforeCounsel?: number;
  }
): Promise<{
  clonedBytes: Uint8Array;
  archiveFormat: TemplateArchiveFormat;
  mimeType: string;
  stats: {
    replacedCount: number;
    repeatedEmittedCount: number;
    deletedCount: number;
  };
  integrity: {
    valid: boolean;
    issues: string[];
    bookmarkCleanupCount: number;
  };
}> {
  const indexed = await loadAndScanArchive(buffer, fileName);
  const zip = await JSZip.loadAsync(buffer);
  const isOdt = indexed.archiveFormat === 'odt';

  let replacedCount = 0;
  let repeatedEmittedCount = 0;
  let deletedCount = 0;
  let bookmarkCleanupCount = 0;

  const editsByPart = new Map<
    string,
    Array<{ start: number; end: number; replacement: string }>
  >();

  const pushEdit = (xmlPart: string, start: number, end: number, replacement: string) => {
    const list = editsByPart.get(xmlPart) || [];
    list.push({ start, end, replacement });
    editsByPart.set(xmlPart, list);
  };

  // Pre-compute surviving court-title blocks (other than the first surviving block in the document body)
  // so every court heading ("IN THE HIGH COURT OF...", etc.) starts cleanly on a fresh page.
  const opByNodeId = new Map<string, CloneEditOperation>();
  const deletedNodeIds = new Set<string>();
  for (const op of operations) {
    opByNodeId.set(op.nodeId, op);
    if (op.action === 'delete') {
      deletedNodeIds.add(op.nodeId);
    } else if (op.action === 'clone_repeat') {
      for (const sid of op.surplusNodeIdsToDelete || []) {
        if (sid !== op.nodeId) deletedNodeIds.add(sid);
      }
      const isEmptyRepeat = op.repeatedRows
        ? op.repeatedRows.length === 0
        : !op.repeatedItems || op.repeatedItems.length === 0;
      if (isEmptyRepeat) {
        deletedNodeIds.add(op.nodeId);
      }
    }
  }

  const courtTitleBreakNodeIds = new Set<string>();
  const skipCourtTitlePageBreaks = Boolean(options?.skipCourtTitlePageBreaks);
  const bodyPartName = isOdt ? 'content.xml' : 'word/document.xml';
  const bodyXml = indexed.xmlParts.get(bodyPartName) || '';
  const bodyBlocks = indexed.blocks.filter((b) => b.xmlPart === bodyPartName);
  let survivingBodyCount = 0;
  let prevSurvivingEnd = 0;
  let prevSurvivingBlockXml = '';
  let prevSurvivingWasCourtHeading: boolean = false;

  if (!skipCourtTitlePageBreaks) {
    for (const block of bodyBlocks) {
      if (deletedNodeIds.has(block.nodeId)) continue;
      const op = opByNodeId.get(block.nodeId);
      const effectiveText =
        op?.action === 'replace' && op.newText !== undefined ? op.newText : block.text;
      const isPara = block.kind !== 'table_row';
      const isHeadingStart: boolean =
        isPara &&
        (isCourtTitleStartText(effectiveText) ||
          (op?.role === 'court_heading' &&
            !prevSurvivingWasCourtHeading &&
            !/^(?:AT\s+|BENCH\b)/i.test(effectiveText.trim())));

      if (isHeadingStart && survivingBodyCount > 0) {
        // Check if an undeleted explicit page break already precedes this block
        const gapXml = bodyXml.slice(prevSurvivingEnd, block.start);
        const hasExistingPageBreak = isOdt
          ? /fo:break-before="page"/i.test(block.rawXml) || /fo:break-before="page"/i.test(gapXml)
          : /<w:br\b[^>]*w:type="page"/i.test(prevSurvivingBlockXml) ||
            /<w:br\b[^>]*w:type="page"/i.test(gapXml) ||
            /<w:pageBreakBefore\s*\/>|<w:pageBreakBefore\b[^>]*w:val="(?:1|true|on)"/i.test(
              block.rawXml
            );

        if (!hasExistingPageBreak) {
          courtTitleBreakNodeIds.add(block.nodeId);
        }
      }

      if ((effectiveText || '').trim().length > 0 || block.kind === 'table_row') {
        survivingBodyCount++;
      }
      prevSurvivingEnd = block.trailingSpacerEnd ?? block.listItemEnd ?? block.end;
      prevSurvivingBlockXml = block.rawXml;
      prevSurvivingWasCourtHeading = isHeadingStart || op?.role === 'court_heading';
    }
  }

  // Ensure at least N blank lines above counsel signature block if requested (e.g., 3 lines for signature space in Mention Memo)
  if (options?.counselAnchorNodeId && (options.minBlankLinesBeforeCounsel ?? 0) > 0) {
    const minLines = options.minBlankLinesBeforeCounsel!;
    const anchorBlock = indexed.spansByNodeId.get(options.counselAnchorNodeId);
    if (anchorBlock && anchorBlock.xmlPart === bodyPartName) {
      const anchorIdx = bodyBlocks.findIndex((b) => b.nodeId === anchorBlock.nodeId);
      if (anchorIdx > 0) {
        let existingEmptyCount = 0;
        let prevContentBlock: (typeof bodyBlocks)[number] | undefined;
        for (let k = anchorIdx - 1; k >= 0; k--) {
          const b = bodyBlocks[k];
          if (deletedNodeIds.has(b.nodeId)) continue;
          const bOp = opByNodeId.get(b.nodeId);
          const effText =
            bOp?.action === 'replace' && bOp.newText !== undefined ? bOp.newText : b.text;
          if (b.kind !== 'table_row' && (effText || '').trim().length === 0) {
            existingEmptyCount++;
            continue;
          }
          prevContentBlock = b;
          break;
        }

        const anchorBeforeLines = Math.floor((anchorBlock.spacing?.beforePt || 0) / 18);
        const totalBeforeLines = existingEmptyCount + anchorBeforeLines;
        const neededLines = Math.max(0, minLines - totalBeforeLines);

        if (neededLines > 0) {
          const sameTableAsPrev =
            anchorBlock.kind === 'table_row' &&
            prevContentBlock?.kind === 'table_row' &&
            anchorBlock.nodeId.includes(':tbl:') &&
            prevContentBlock.nodeId.includes(':tbl:') &&
            anchorBlock.nodeId.replace(/:r:\d+$/, '') ===
              prevContentBlock.nodeId.replace(/:r:\d+$/, '');

          if (sameTableAsPrev) {
            // Inside the same table: push cell content down by leading newlines
            const anchorOp = opByNodeId.get(anchorBlock.nodeId);
            const baseCells =
              anchorOp?.action === 'replace' && anchorOp.repeatedRows?.[0]
                ? anchorOp.repeatedRows[0]
                : anchorBlock.cells || [anchorBlock.text];
            const minLeadingInCells = baseCells.reduce((maxLead, c) => {
              const m = c.match(/^(\n+)/);
              return Math.max(maxLead, m ? m[1].length : 0);
            }, 0);
            const cellPadNeeded = Math.max(0, minLines - minLeadingInCells);
            if (cellPadNeeded > 0) {
              const padStr = '\n'.repeat(cellPadNeeded);
              const paddedCells = baseCells.map((c) => (c.trim() ? `${padStr}${c.replace(/^\n+/, '')}` : c));
              if (anchorOp) {
                anchorOp.action = 'replace';
                anchorOp.repeatedRows = [paddedCells];
              } else {
                operations.push({
                  id: `mm-pad-${anchorBlock.nodeId}`,
                  nodeId: anchorBlock.nodeId,
                  xmlPart: anchorBlock.xmlPart,
                  kind: anchorBlock.kind,
                  role: 'counsel_signoff',
                  action: 'replace',
                  originalText: anchorBlock.text,
                  repeatedRows: [paddedCells],
                });
              }
            }
          } else {
            const blankParaXml = isOdt
              ? '<text:p/>'
              : '<w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto" w:before="0" w:after="0"/></w:pPr></w:p>';
            const spacerXml = blankParaXml.repeat(neededLines);

            let insertAt = anchorBlock.start;
            if (anchorBlock.kind === 'table_row') {
              const tblTagName = isOdt ? 'table:table' : 'w:tbl';
              const tblSpans = scanBalancedElements(bodyXml, new Set([tblTagName]));
              const enclosingTbl = tblSpans.find(
                (ts) => ts.start <= anchorBlock.start && ts.end >= anchorBlock.end
              );
              if (enclosingTbl) {
                insertAt = enclosingTbl.start;
              }
            }
            pushEdit(anchorBlock.xmlPart, insertAt, insertAt, spacerXml);
          }
        }
      }
    }
  }

  const odtPageBreakAutoStyles: string[] = [];
  const applyOdtPageBreakStyle = (pXml: string, nodeId: string, styleName?: string): string => {
    const autoName = `ChamberCourtBreak_${nodeId.replace(/[^a-zA-Z0-9]/g, '_')}`;
    const parentAttr = styleName ? ` style:parent-style-name="${escapeXml(styleName)}"` : '';
    odtPageBreakAutoStyles.push(
      `<style:style style:name="${autoName}" style:family="paragraph"${parentAttr}><style:paragraph-properties fo:break-before="page"/></style:style>`
    );
    return pXml.replace(/^<(text:[ph])\b([^>]*)>/, (_m, tag, attrs) => {
      const cleaned = attrs.replace(/\s*text:style-name="[^"]*"/g, '');
      return `<${tag}${cleaned} text:style-name="${autoName}">`;
    });
  };

  for (const op of operations) {
    const targetBlock = indexed.spansByNodeId.get(op.nodeId);
    if (!targetBlock) continue;

    if (op.action === 'keep') {
      if (skipCourtTitlePageBreaks && !isOdt && targetBlock.kind !== 'table_row') {
        if (
          isCourtTitleStartText(targetBlock.text) &&
          /<w:pageBreakBefore\b/i.test(targetBlock.rawXml)
        ) {
          pushEdit(
            targetBlock.xmlPart,
            targetBlock.start,
            targetBlock.end,
            stripDocxParagraphPageBreakBefore(targetBlock.rawXml)
          );
        }
      } else if (courtTitleBreakNodeIds.has(op.nodeId)) {
        const brokenXml = isOdt
          ? applyOdtPageBreakStyle(targetBlock.rawXml, targetBlock.nodeId, targetBlock.styleName)
          : ensureDocxParagraphPageBreakBefore(targetBlock.rawXml);
        pushEdit(targetBlock.xmlPart, targetBlock.start, targetBlock.end, brokenXml);
      }
      continue;
    }

    if (op.action === 'insert_before') {
      const anchorStart = targetBlock.listItemStart ?? targetBlock.start;
      const bodyParas =
        op.repeatedItems && op.repeatedItems.length > 0
          ? op.repeatedItems
          : op.newText
            ? [op.newText]
            : [];
      if (bodyParas.length === 0 && !op.insertHeadingText?.trim()) {
        continue;
      }

      const styleBlock =
        (op.styleReferenceNodeId && indexed.spansByNodeId.get(op.styleReferenceNodeId)) ||
        targetBlock;
      const stripDocxNumPr = (xml: string) =>
        xml.replace(/<w:numPr\b[\s\S]*?<\/w:numPr>/g, '');

      let insertedXml = '';
      if (op.insertHeadingText?.trim()) {
        const headingXml = isOdt
          ? replaceOdtParagraphText(targetBlock.rawXml, op.insertHeadingText.trim())
          : replaceDocxParagraphText(stripDocxNumPr(targetBlock.rawXml), op.insertHeadingText.trim(), true);
        insertedXml += headingXml;
      }

      const cleanStyleXml = isOdt ? styleBlock.rawXml : stripDocxNumPr(styleBlock.rawXml);
      const bodyXml = bodyParas
        .map((paraText) => {
          const textToEmit = paraText.trim();
          return isOdt
            ? replaceOdtParagraphText(cleanStyleXml, textToEmit)
            : replaceDocxParagraphText(cleanStyleXml, textToEmit, true);
        })
        .join('');
      insertedXml += bodyXml;

      if (styleBlock.trailingSpacerXml) {
        insertedXml += stripDocxBookmarks(styleBlock.trailingSpacerXml);
      }

      pushEdit(targetBlock.xmlPart, anchorStart, anchorStart, insertedXml);
      replacedCount += bodyParas.length;
      continue;
    }

    if (op.action === 'delete') {
      const delStart = targetBlock.listItemStart ?? targetBlock.start;
      const delEnd =
        targetBlock.trailingSpacerEnd ?? targetBlock.listItemEnd ?? targetBlock.end;
      const partXml = indexed.xmlParts.get(targetBlock.xmlPart) || '';
      const deletedFallback = buildDeletedBlockFallbackXml(partXml.slice(delStart, delEnd), isOdt);
      pushEdit(targetBlock.xmlPart, delStart, delEnd, deletedFallback);
      deletedCount++;
      continue;
    }

    if (op.action === 'replace') {
      let replacement = targetBlock.rawXml;
      if (targetBlock.kind === 'table_row') {
        const rowCells = op.repeatedRows?.[0] || (op.newText !== undefined ? [op.newText] : []);
        replacement = isOdt
          ? replaceOdtTableRowCells(targetBlock.rawXml, rowCells)
          : replaceDocxTableRowCells(targetBlock.rawXml, rowCells);
      } else {
        const textVal = op.newText ?? targetBlock.text;
        replacement = isOdt
          ? replaceOdtParagraphText(targetBlock.rawXml, textVal)
          : replaceDocxParagraphText(targetBlock.rawXml, textVal);
        if (skipCourtTitlePageBreaks && !isOdt && isCourtTitleStartText(textVal)) {
          replacement = stripDocxParagraphPageBreakBefore(replacement);
        } else if (courtTitleBreakNodeIds.has(op.nodeId)) {
          replacement = isOdt
            ? applyOdtPageBreakStyle(replacement, targetBlock.nodeId, targetBlock.styleName)
            : ensureDocxParagraphPageBreakBefore(replacement);
        }
      }
      pushEdit(targetBlock.xmlPart, targetBlock.start, targetBlock.end, replacement);
      replacedCount++;
      continue;
    }

    if (op.action === 'clone_repeat') {
      for (const surplusId of op.surplusNodeIdsToDelete || []) {
        if (surplusId === targetBlock.nodeId) continue;
        const surplusBlock = indexed.spansByNodeId.get(surplusId);
        if (!surplusBlock) continue;
        const delStart = surplusBlock.listItemStart ?? surplusBlock.start;
        const delEnd =
          surplusBlock.trailingSpacerEnd ??
          surplusBlock.listItemEnd ??
          surplusBlock.end;
        const partXml = indexed.xmlParts.get(surplusBlock.xmlPart) || '';
        const deletedFallback = buildDeletedBlockFallbackXml(partXml.slice(delStart, delEnd), isOdt);
        pushEdit(surplusBlock.xmlPart, delStart, delEnd, deletedFallback);
        deletedCount++;
      }

      if (targetBlock.kind === 'table_row') {
        const rows = op.repeatedRows || [];
        if (rows.length === 0) {
          pushEdit(targetBlock.xmlPart, targetBlock.start, targetBlock.end, '');
          deletedCount++;
        } else {
          const emitted = rows
            .map((cells, idx) =>
              isOdt
                ? replaceOdtTableRowCells(targetBlock.rawXml, cells)
                : replaceDocxTableRowCells(targetBlock.rawXml, cells, idx > 0)
            )
            .join('');
          pushEdit(targetBlock.xmlPart, targetBlock.start, targetBlock.end, emitted);
          repeatedEmittedCount += rows.length;
        }
      } else {
        const items = op.repeatedItems || [];
        const protoStart = targetBlock.listItemStart ?? targetBlock.start;
        const protoEnd = targetBlock.listItemEnd ?? targetBlock.end;
        const spacerBetween =
          !targetBlock.isListItem && targetBlock.trailingSpacerXml
            ? targetBlock.trailingSpacerXml
            : '';

        if (items.length === 0) {
          const fullDelEnd = targetBlock.trailingSpacerEnd ?? protoEnd;
          const partXml = indexed.xmlParts.get(targetBlock.xmlPart) || '';
          const deletedFallback = buildDeletedBlockFallbackXml(partXml.slice(protoStart, fullDelEnd), isOdt);
          pushEdit(targetBlock.xmlPart, protoStart, fullDelEnd, deletedFallback);
          deletedCount++;
        } else if (
          isOdt &&
          targetBlock.listItemStart !== undefined &&
          targetBlock.listItemEnd !== undefined
        ) {
          const rawXml = indexed.xmlParts.get(targetBlock.xmlPart) || '';
          const liXml = rawXml.slice(targetBlock.listItemStart, targetBlock.listItemEnd);
          const relPStart = targetBlock.start - targetBlock.listItemStart;
          const relPEnd = targetBlock.end - targetBlock.listItemStart;
          const emitted = items
            .map((itemText, idx) => {
              const formatted = formatRepeatedItemText(
                itemText,
                idx,
                op.numberingMode,
                true,
                targetBlock.numberingPrefix,
                targetBlock.numberingSeparator
              );
              const replacedP = replaceOdtParagraphText(targetBlock.rawXml, formatted);
              return liXml.slice(0, relPStart) + replacedP + liXml.slice(relPEnd);
            })
            .join('');
          pushEdit(targetBlock.xmlPart, protoStart, protoEnd, emitted);
          repeatedEmittedCount += items.length;
        } else {
          const emitted = items
            .map((itemText, idx) => {
              const formatted = formatRepeatedItemText(
                itemText,
                idx,
                op.numberingMode,
                targetBlock.isListItem,
                targetBlock.numberingPrefix,
                targetBlock.numberingSeparator
              );
              return isOdt
                ? replaceOdtParagraphText(targetBlock.rawXml, formatted)
                : replaceDocxParagraphText(targetBlock.rawXml, formatted, idx > 0);
            })
            .join(spacerBetween);
          pushEdit(targetBlock.xmlPart, protoStart, protoEnd, emitted);
          repeatedEmittedCount += items.length;
        }
      }
    }
  }

  for (const [xmlPart, rawEdits] of editsByPart.entries()) {
    const originalXml = indexed.xmlParts.get(xmlPart);
    if (!originalXml) continue;

    const dedupMap = new Map<string, { start: number; end: number; replacement: string }>();
    for (const ed of rawEdits) {
      dedupMap.set(`${ed.start}:${ed.end}`, ed);
    }
    const sortedEdits = Array.from(dedupMap.values()).sort(
      (a, b) => b.start - a.start || b.end - a.end
    );

    let patchedXml = originalXml;
    let lastStart = patchedXml.length + 1;
    for (const ed of sortedEdits) {
      if (ed.end > lastStart) continue;
      patchedXml = patchedXml.slice(0, ed.start) + ed.replacement + patchedXml.slice(ed.end);
      lastStart = ed.start;
    }

    const tblTag = isOdt ? 'table:table' : 'w:tbl';
    const trTag = isOdt ? 'table:table-row' : 'w:tr';
    const tblSpans = scanBalancedElements(patchedXml, new Set([tblTag]));
    for (let ti = tblSpans.length - 1; ti >= 0; ti--) {
      const ts = tblSpans[ti];
      const tblSlice = patchedXml.slice(ts.start, ts.end);
      if (!new RegExp(`<${trTag}[\\s>]`).test(tblSlice)) {
        patchedXml = patchedXml.slice(0, ts.start) + patchedXml.slice(ts.end);
      }
    }

    if (!isOdt) {
      const reconciled = reconcileDocxBookmarks(patchedXml);
      patchedXml = reconciled.xml;
      bookmarkCleanupCount += reconciled.cleanedCount;

      if (options?.enforceLineSpacing && xmlPart === 'word/document.xml') {
        const lineSpacingVal = options.enforceLineSpacing;
        const allP = scanBalancedElements(patchedXml, new Set(['w:p']));
        const leafP = allP.filter(
          (p) => !allP.some((o) => o !== p && p.start > o.start && p.end < o.end)
        );
        for (let pi = leafP.length - 1; pi >= 0; pi--) {
          const sp = leafP[pi];
          const pSlice = patchedXml.slice(sp.start, sp.end);
          const nextP = patchDocxParagraphFormat(pSlice, undefined, {
            lineSpacing: lineSpacingVal,
          });
          patchedXml = patchedXml.slice(0, sp.start) + nextP + patchedXml.slice(sp.end);
        }
      }
    } else if (xmlPart === 'content.xml') {
      if (odtPageBreakAutoStyles.length > 0) {
        if (/<\/office:automatic-styles>/.test(patchedXml)) {
          patchedXml = patchedXml.replace(
            '</office:automatic-styles>',
            `${odtPageBreakAutoStyles.join('')}</office:automatic-styles>`
          );
        } else {
          patchedXml = patchedXml.replace(
            '<office:body>',
            `<office:automatic-styles>${odtPageBreakAutoStyles.join('')}</office:automatic-styles><office:body>`
          );
        }
      }
      if (options?.enforceLineSpacing) {
        const linePct = `${Math.round(options.enforceLineSpacing * 100)}%`;
        const stSpans = scanBalancedElements(patchedXml, new Set(['style:style']));
        for (let si = stSpans.length - 1; si >= 0; si--) {
          const sp = stSpans[si];
          if (!/style:family="paragraph"/.test(sp.attrs)) continue;
          const patched = patchOdtStylePropertiesXml(
            patchedXml.slice(sp.start, sp.end),
            { lineSpacing: options.enforceLineSpacing }
          );
          patchedXml = patchedXml.slice(0, sp.start) + patched + patchedXml.slice(sp.end);
        }
        const stylesFileXml = await zip.file('styles.xml')?.async('string');
        if (stylesFileXml) {
          let nextStyles = stylesFileXml;
          const defSpans = scanBalancedElements(nextStyles, new Set(['style:default-style']));
          for (let di = defSpans.length - 1; di >= 0; di--) {
            const sp = defSpans[di];
            if (!/style:family="paragraph"/.test(sp.attrs)) continue;
            const patched = patchOdtStylePropertiesXml(
              nextStyles.slice(sp.start, sp.end),
              { lineSpacing: options.enforceLineSpacing }
            );
            nextStyles = nextStyles.slice(0, sp.start) + patched + nextStyles.slice(sp.end);
          }
          const st2Spans = scanBalancedElements(nextStyles, new Set(['style:style']));
          for (let si = st2Spans.length - 1; si >= 0; si--) {
            const sp = st2Spans[si];
            if (!/style:family="paragraph"/.test(sp.attrs)) continue;
            const patched = patchOdtStylePropertiesXml(
              nextStyles.slice(sp.start, sp.end),
              { lineSpacing: options.enforceLineSpacing }
            );
            nextStyles = nextStyles.slice(0, sp.start) + patched + nextStyles.slice(sp.end);
          }
          void linePct;
          zip.file('styles.xml', nextStyles);
        }
      }
    }

    zip.file(xmlPart, patchedXml);
  }

  const clonedBytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  const pkgCheck = await validateClonedDocumentArchive(clonedBytes, fileName);

  const mimeType = isOdt
    ? 'application/vnd.oasis.opendocument.text'
    : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  return {
    clonedBytes,
    archiveFormat: indexed.archiveFormat,
    mimeType,
    stats: {
      replacedCount,
      repeatedEmittedCount,
      deletedCount,
    },
    integrity: {
      valid: pkgCheck.valid,
      issues: pkgCheck.issues,
      bookmarkCleanupCount,
    },
  };
}

export interface TemplateFormatEditPayload {
  textEdits?: Record<string, { text?: string; cells?: string[] }>;
  styleEdits?: Record<string, TemplateBlockFormatting>;
  globalSpacing?: TemplateSpacingProfile;
  blockSpacingEdits?: Record<string, TemplateSpacingProfile>;
  globalTypography?: {
    fontFamily?: string;
    fontSizePt?: number;
  };
  nodeOverrides?: Record<
    string,
    {
      role?: TemplateSlotRole;
      category?: TemplateSlotCategory;
      lockMode?: TemplateNodeLockMode;
      wordSpacingPt?: number;
    }
  >;
}

function patchXmlTagAttributes(
  tagXml: string,
  updates: Record<string, string | undefined>
): string {
  let out = tagXml;
  for (const [attr, val] of Object.entries(updates)) {
    if (val === undefined) continue;
    const escAttr = attr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const attrRe = new RegExp(`\\s${escAttr}="[^"]*"`);
    if (attrRe.test(out)) {
      out = out.replace(attrRe, ` ${attr}="${escapeXml(val)}"`);
    } else {
      out = out.replace(/\s*(\/?>)$/, ` ${attr}="${escapeXml(val)}"$1`);
    }
  }
  return out;
}

function upsertDocxPPrSpacingAndAlign(
  pPrXml: string,
  spacing?: TemplateSpacingProfile,
  align?: TemplateBlockFormatting['align']
): string {
  let inner = pPrXml;
  if (!inner || /<w:pPr\b[^>]*\/>/.test(inner)) {
    inner = '<w:pPr></w:pPr>';
  }

  if (
    spacing &&
    (spacing.beforePt !== undefined ||
      spacing.afterPt !== undefined ||
      spacing.lineSpacing !== undefined)
  ) {
    const attrUpdates: Record<string, string | undefined> = {};
    if (spacing.beforePt !== undefined) {
      attrUpdates['w:before'] = String(Math.max(0, Math.round(spacing.beforePt * 20)));
    }
    if (spacing.afterPt !== undefined) {
      attrUpdates['w:after'] = String(Math.max(0, Math.round(spacing.afterPt * 20)));
    }
    if (spacing.lineSpacing !== undefined) {
      attrUpdates['w:line'] = String(Math.max(120, Math.round(spacing.lineSpacing * 240)));
      attrUpdates['w:lineRule'] = 'auto';
    }

    if (/<w:spacing\b[^>]*\/?>/.test(inner)) {
      inner = inner.replace(/<w:spacing\b[^>]*\/?>/, (tag) =>
        patchXmlTagAttributes(tag, attrUpdates)
      );
    } else {
      const spTag = patchXmlTagAttributes('<w:spacing/>', attrUpdates);
      const insertBeforeMatch = inner.match(
        /<w:(?:ind|jc|textAlignment|rPr|sectPr)\b|<\/w:pPr>/
      );
      if (insertBeforeMatch && insertBeforeMatch.index !== undefined) {
        inner =
          inner.slice(0, insertBeforeMatch.index) +
          spTag +
          inner.slice(insertBeforeMatch.index);
      }
    }
  }

  if (align) {
    const jcVal = align === 'justify' ? 'both' : align;
    if (/<w:jc\b[^>]*\/?>/.test(inner)) {
      inner = inner.replace(/<w:jc\b[^>]*\/?>/, `<w:jc w:val="${jcVal}"/>`);
    } else {
      const insertBeforeMatch = inner.match(/<w:(?:textAlignment|rPr|sectPr)\b|<\/w:pPr>/);
      if (insertBeforeMatch && insertBeforeMatch.index !== undefined) {
        inner =
          inner.slice(0, insertBeforeMatch.index) +
          `<w:jc w:val="${jcVal}"/>` +
          inner.slice(insertBeforeMatch.index);
      }
    }
  }

  return inner;
}

function upsertDocxRPr(
  rPrXml: string,
  fmt?: TemplateBlockFormatting,
  letterSpacingPt?: number
): string {
  let inner = rPrXml && !/<w:rPr\b[^>]*\/>/.test(rPrXml) ? rPrXml : '<w:rPr></w:rPr>';

  const setToggleTag = (tag: string, enabled: boolean | undefined) => {
    if (enabled === undefined) return;
    const re = new RegExp(`<${tag}\\b[^>]*\\/>|<${tag}\\b[\\s\\S]*?<\\/${tag}>`, 'g');
    inner = inner.replace(re, '');
    const insertTag = enabled ? `<${tag}/>` : `<${tag} w:val="0"/>`;
    const anchor = inner.match(/<w:(?:u|spacing|sz|szCs)\b|<\/w:rPr>/);
    if (anchor && anchor.index !== undefined) {
      inner = inner.slice(0, anchor.index) + insertTag + inner.slice(anchor.index);
    }
  };

  if (fmt?.fontFamily) {
    const esc = escapeXml(fmt.fontFamily);
    if (/<w:rFonts\b[^>]*\/?>/.test(inner)) {
      inner = inner.replace(/<w:rFonts\b[^>]*\/?>/, (tag) =>
        patchXmlTagAttributes(tag, {
          'w:ascii': fmt.fontFamily,
          'w:hAnsi': fmt.fontFamily,
          'w:cs': fmt.fontFamily,
        })
      );
    } else {
      const tag = `<w:rFonts w:ascii="${esc}" w:hAnsi="${esc}" w:cs="${esc}"/>`;
      const pos = inner.indexOf('<w:rPr>') + 7;
      inner = inner.slice(0, pos) + tag + inner.slice(pos);
    }
  }

  setToggleTag('w:b', fmt?.bold);
  setToggleTag('w:i', fmt?.italic);

  if (fmt?.underline !== undefined) {
    inner = inner.replace(/<w:u\b[^>]*\/?>/g, '');
    const uTag = fmt.underline ? '<w:u w:val="single"/>' : '<w:u w:val="none"/>';
    const anchor = inner.match(/<w:(?:spacing|sz|szCs)\b|<\/w:rPr>/);
    if (anchor && anchor.index !== undefined) {
      inner = inner.slice(0, anchor.index) + uTag + inner.slice(anchor.index);
    }
  }

  if (letterSpacingPt !== undefined) {
    const val = String(Math.round(letterSpacingPt * 20));
    if (/<w:spacing\b[^>]*\/?>/.test(inner)) {
      inner = inner.replace(/<w:spacing\b[^>]*\/?>/, `<w:spacing w:val="${val}"/>`);
    } else {
      const anchor = inner.match(/<w:(?:sz|szCs)\b|<\/w:rPr>/);
      if (anchor && anchor.index !== undefined) {
        inner = inner.slice(0, anchor.index) + `<w:spacing w:val="${val}"/>` + inner.slice(anchor.index);
      }
    }
  }

  if (fmt?.fontSizePt !== undefined) {
    const halfPts = String(Math.max(12, Math.round(fmt.fontSizePt * 2)));
    if (/<w:sz\b[^>]*\/?>/.test(inner)) {
      inner = inner.replace(/<w:sz\b[^>]*\/?>/, `<w:sz w:val="${halfPts}"/>`);
    } else {
      inner = inner.replace('</w:rPr>', `<w:sz w:val="${halfPts}"/></w:rPr>`);
    }
    if (/<w:szCs\b[^>]*\/?>/.test(inner)) {
      inner = inner.replace(/<w:szCs\b[^>]*\/?>/, `<w:szCs w:val="${halfPts}"/>`);
    } else {
      inner = inner.replace('</w:rPr>', `<w:szCs w:val="${halfPts}"/></w:rPr>`);
    }
  }

  return inner;
}

function patchDocxParagraphFormat(
  pXml: string,
  fmt?: TemplateBlockFormatting,
  spacing?: TemplateSpacingProfile
): string {
  let out = pXml;
  const needPPr = Boolean(
    fmt?.align ||
      spacing?.beforePt !== undefined ||
      spacing?.afterPt !== undefined ||
      spacing?.lineSpacing !== undefined
  );
  if (needPPr) {
    const pPrMatch = out.match(/<w:pPr\b[\s\S]*?<\/w:pPr>|<w:pPr\b[^>]*\/>/);
    if (pPrMatch && pPrMatch.index !== undefined) {
      const nextPPr = upsertDocxPPrSpacingAndAlign(pPrMatch[0], spacing, fmt?.align);
      out =
        out.slice(0, pPrMatch.index) +
        nextPPr +
        out.slice(pPrMatch.index + pPrMatch[0].length);
    } else {
      const openEnd = out.indexOf('>');
      if (openEnd !== -1) {
        const nextPPr = upsertDocxPPrSpacingAndAlign('<w:pPr></w:pPr>', spacing, fmt?.align);
        out = out.slice(0, openEnd + 1) + nextPPr + out.slice(openEnd + 1);
      }
    }
  }

  const needRPr = Boolean(
    fmt?.bold !== undefined ||
      fmt?.italic !== undefined ||
      fmt?.underline !== undefined ||
      fmt?.fontFamily ||
      fmt?.fontSizePt !== undefined ||
      spacing?.letterSpacingPt !== undefined
  );
  if (needRPr) {
    out = out.replace(/<w:r\b([^>]*)>([\s\S]*?)<\/w:r>/g, (_m, rAttrs, inner) => {
      const rPrMatch = inner.match(/<w:rPr\b[\s\S]*?<\/w:rPr>|<w:rPr\b[^>]*\/>/);
      const nextRPr = upsertDocxRPr(rPrMatch ? rPrMatch[0] : '', fmt, spacing?.letterSpacingPt);
      const nextInner = rPrMatch
        ? inner.replace(rPrMatch[0], nextRPr)
        : `${nextRPr}${inner}`;
      return `<w:r${rAttrs}>${nextInner}</w:r>`;
    });
  }

  return out;
}

function patchOdtStylePropertiesXml(
  styleSlice: string,
  spacing?: TemplateSpacingProfile,
  fmt?: TemplateBlockFormatting
): string {
  let out = styleSlice;
  const pUpdates: Record<string, string | undefined> = {};
  if (spacing?.lineSpacing !== undefined) {
    pUpdates['fo:line-height'] = `${Math.round(spacing.lineSpacing * 100)}%`;
  }
  if (spacing?.beforePt !== undefined) {
    pUpdates['fo:margin-top'] = `${spacing.beforePt}pt`;
  }
  if (spacing?.afterPt !== undefined) {
    pUpdates['fo:margin-bottom'] = `${spacing.afterPt}pt`;
  }
  if (fmt?.align) {
    pUpdates['fo:text-align'] = fmt.align;
  }

  if (Object.keys(pUpdates).length > 0) {
    if (/<style:paragraph-properties\b[^>]*\/?>/.test(out)) {
      out = out.replace(/<style:paragraph-properties\b[^>]*\/?>/, (tag) =>
        patchXmlTagAttributes(tag, pUpdates)
      );
    } else {
      const tag = patchXmlTagAttributes('<style:paragraph-properties/>', pUpdates);
      out = out.replace(/<\/style:(?:style|default-style)>/, (end) => `${tag}${end}`);
    }
  }

  const tUpdates: Record<string, string | undefined> = {};
  if (fmt?.fontFamily) {
    tUpdates['style:font-name'] = fmt.fontFamily;
    tUpdates['fo:font-family'] = fmt.fontFamily;
  }
  if (fmt?.fontSizePt !== undefined) {
    tUpdates['fo:font-size'] = `${fmt.fontSizePt}pt`;
  }
  if (fmt?.bold !== undefined) {
    tUpdates['fo:font-weight'] = fmt.bold ? 'bold' : 'normal';
  }
  if (fmt?.italic !== undefined) {
    tUpdates['fo:font-style'] = fmt.italic ? 'italic' : 'normal';
  }
  if (fmt?.underline !== undefined) {
    tUpdates['style:text-underline-style'] = fmt.underline ? 'solid' : 'none';
  }
  if (spacing?.letterSpacingPt !== undefined) {
    tUpdates['fo:letter-spacing'] =
      spacing.letterSpacingPt === 0 ? 'normal' : `${spacing.letterSpacingPt}pt`;
  }

  if (Object.keys(tUpdates).length > 0) {
    if (/<style:text-properties\b[^>]*\/?>/.test(out)) {
      out = out.replace(/<style:text-properties\b[^>]*\/?>/, (tag) =>
        patchXmlTagAttributes(tag, tUpdates)
      );
    } else {
      const tag = patchXmlTagAttributes('<style:text-properties/>', tUpdates);
      out = out.replace(/<\/style:(?:style|default-style)>/, (end) => `${tag}${end}`);
    }
  }

  return out;
}

export async function applyFormatEditsToArchive(
  buffer: Uint8Array | Buffer,
  fileName: string,
  payload: TemplateFormatEditPayload
): Promise<{
  updatedBytes: Uint8Array;
  archiveFormat: TemplateArchiveFormat;
  blueprint: TemplateBlueprint;
  extractedText: string;
}> {
  const indexed = await loadAndScanArchive(buffer, fileName);
  const zip = await JSZip.loadAsync(buffer);
  const isOdt = indexed.archiveFormat === 'odt';

  const textEdits = payload.textEdits || {};
  const styleEdits = payload.styleEdits || {};
  const blockSpacingEdits = payload.blockSpacingEdits || {};
  const globalSpacing = payload.globalSpacing;
  const globalTypography = payload.globalTypography;

  if (isOdt) {
    let contentXml = indexed.xmlParts.get('content.xml') || '';
    let stylesXml = indexed.xmlParts.get('styles.xml') || '';

    // 1. Apply global spacing/typography on ODT default-style & Standard
    if (globalSpacing || globalTypography) {
      const patchOdtDefaults = (xml: string) => {
        let next = xml;
        const defSpans = scanBalancedElements(next, new Set(['style:default-style']));
        for (let i = defSpans.length - 1; i >= 0; i--) {
          const sp = defSpans[i];
          if (!/style:family="paragraph"/.test(sp.attrs)) continue;
          const patched = patchOdtStylePropertiesXml(
            next.slice(sp.start, sp.end),
            globalSpacing,
            globalTypography
          );
          next = next.slice(0, sp.start) + patched + next.slice(sp.end);
        }
        const stSpans = scanBalancedElements(next, new Set(['style:style']));
        for (let i = stSpans.length - 1; i >= 0; i--) {
          const sp = stSpans[i];
          const name = sp.attrs.match(/style:name="([^"]+)"/)?.[1];
          if (name === 'Standard' || name === 'Text_20_body') {
            const patched = patchOdtStylePropertiesXml(
              next.slice(sp.start, sp.end),
              globalSpacing,
              globalTypography
            );
            next = next.slice(0, sp.start) + patched + next.slice(sp.end);
          }
        }
        return next;
      };
      if (stylesXml) {
        stylesXml = patchOdtDefaults(stylesXml);
        zip.file('styles.xml', stylesXml);
      }
    }

    // 2. Apply per-block text, spacing & formatting edits in content.xml
    const extraAutoStyles: string[] = [];
    const blockRepls: Array<{ start: number; end: number; replacement: string }> = [];

    for (const block of indexed.blocks) {
      if (block.xmlPart !== 'content.xml') continue;
      const tEdit = textEdits[block.nodeId];
      const fEdit = styleEdits[block.nodeId];
      const sEdit = blockSpacingEdits[block.nodeId] ?? (globalSpacing && !block.spacing ? globalSpacing : undefined);

      if (!tEdit && !fEdit && !sEdit) continue;

      let nextRaw = block.rawXml;
      if (tEdit) {
        if (block.kind === 'table_row' && tEdit.cells) {
          nextRaw = replaceOdtTableRowCells(nextRaw, tEdit.cells);
        } else if (tEdit.text !== undefined) {
          nextRaw = replaceOdtParagraphText(nextRaw, tEdit.text);
        }
      }

      if (fEdit || sEdit) {
        const autoName = `ChamberAuto_${block.nodeId.replace(/[^a-zA-Z0-9]/g, '_')}`;
        const parentAttr = block.styleName
          ? ` style:parent-style-name="${escapeXml(block.styleName)}"`
          : '';
        const baseStyleXml = `<style:style style:name="${autoName}" style:family="paragraph"${parentAttr}></style:style>`;
        const builtStyle = patchOdtStylePropertiesXml(baseStyleXml, sEdit, fEdit);
        extraAutoStyles.push(builtStyle);

        if (block.kind === 'table_row') {
          nextRaw = nextRaw.replace(/<(text:[ph])\b([^>]*)>/g, (_m, tag, attrs) => {
            const cleanedAttrs = attrs.replace(/\s*text:style-name="[^"]*"/g, '');
            return `<${tag}${cleanedAttrs} text:style-name="${autoName}">`;
          });
        } else {
          nextRaw = nextRaw.replace(/^<(text:[ph])\b([^>]*)>/, (_m, tag, attrs) => {
            const cleanedAttrs = attrs.replace(/\s*text:style-name="[^"]*"/g, '');
            return `<${tag}${cleanedAttrs} text:style-name="${autoName}">`;
          });
        }
      }

      blockRepls.push({ start: block.start, end: block.end, replacement: nextRaw });
    }

    blockRepls.sort((a, b) => b.start - a.start);
    let lastStart = contentXml.length + 1;
    for (const ed of blockRepls) {
      if (ed.end > lastStart) continue;
      contentXml = contentXml.slice(0, ed.start) + ed.replacement + contentXml.slice(ed.end);
      lastStart = ed.start;
    }

    if (extraAutoStyles.length > 0) {
      if (/<\/office:automatic-styles>/.test(contentXml)) {
        contentXml = contentXml.replace(
          '</office:automatic-styles>',
          `${extraAutoStyles.join('')}</office:automatic-styles>`
        );
      } else {
        contentXml = contentXml.replace(
          '<office:body>',
          `<office:automatic-styles>${extraAutoStyles.join('')}</office:automatic-styles><office:body>`
        );
      }
    }
    zip.file('content.xml', contentXml);
  } else {
    // DOCX updates
    if (globalSpacing || globalTypography) {
      let stylesXml = indexed.xmlParts.get('word/styles.xml') || '';
      if (stylesXml) {
        const ddSpan = scanBalancedElements(stylesXml, new Set(['w:docDefaults']))[0];
        if (ddSpan) {
          let ddSlice = stylesXml.slice(ddSpan.start, ddSpan.end);
          if (globalSpacing) {
            const pPrDefM = ddSlice.match(/<w:pPrDefault>([\s\S]*?)<\/w:pPrDefault>/);
            if (pPrDefM) {
              const pPrM = pPrDefM[1].match(/<w:pPr\b[\s\S]*?<\/w:pPr>|<w:pPr\b[^>]*\/>/);
              const nextPPr = upsertDocxPPrSpacingAndAlign(pPrM?.[0] || '<w:pPr></w:pPr>', globalSpacing);
              const nextPPrDef = pPrM
                ? pPrDefM[0].replace(pPrM[0], nextPPr)
                : `<w:pPrDefault>${nextPPr}</w:pPrDefault>`;
              ddSlice = ddSlice.replace(pPrDefM[0], nextPPrDef);
            }
          }
          if (globalTypography || globalSpacing?.letterSpacingPt !== undefined) {
            const rPrDefM = ddSlice.match(/<w:rPrDefault>([\s\S]*?)<\/w:rPrDefault>/);
            if (rPrDefM) {
              const rPrM = rPrDefM[1].match(/<w:rPr\b[\s\S]*?<\/w:rPr>|<w:rPr\b[^>]*\/>/);
              const nextRPr = upsertDocxRPr(
                rPrM?.[0] || '<w:rPr></w:rPr>',
                globalTypography,
                globalSpacing?.letterSpacingPt
              );
              const nextRPrDef = rPrM
                ? rPrDefM[0].replace(rPrM[0], nextRPr)
                : `<w:rPrDefault>${nextRPr}</w:rPrDefault>`;
              ddSlice = ddSlice.replace(rPrDefM[0], nextRPrDef);
            }
          }
          stylesXml = stylesXml.slice(0, ddSpan.start) + ddSlice + stylesXml.slice(ddSpan.end);
        }

        // Also update Normal style in word/styles.xml so paragraphs inheriting Normal pick up global spacing/typography
        const styleSpans = scanBalancedElements(stylesXml, new Set(['w:style']));
        for (let si = styleSpans.length - 1; si >= 0; si--) {
          const sp = styleSpans[si];
          if (!/w:styleId="Normal"/.test(sp.attrs)) continue;
          let stSlice = stylesXml.slice(sp.start, sp.end);
          if (globalSpacing) {
            const pPrM = stSlice.match(/<w:pPr\b[\s\S]*?<\/w:pPr>|<w:pPr\b[^>]*\/>/);
            const nextPPr = upsertDocxPPrSpacingAndAlign(pPrM?.[0] || '<w:pPr></w:pPr>', globalSpacing);
            stSlice = pPrM
              ? stSlice.replace(pPrM[0], nextPPr)
              : stSlice.replace('</w:style>', `${nextPPr}</w:style>`);
          }
          if (globalTypography || globalSpacing?.letterSpacingPt !== undefined) {
            const rPrM = stSlice.match(/<w:rPr\b[\s\S]*?<\/w:rPr>|<w:rPr\b[^>]*\/>/);
            const nextRPr = upsertDocxRPr(
              rPrM?.[0] || '<w:rPr></w:rPr>',
              globalTypography,
              globalSpacing?.letterSpacingPt
            );
            stSlice = rPrM
              ? stSlice.replace(rPrM[0], nextRPr)
              : stSlice.replace('</w:style>', `${nextRPr}</w:style>`);
          }
          stylesXml = stylesXml.slice(0, sp.start) + stSlice + stylesXml.slice(sp.end);
        }

        zip.file('word/styles.xml', stylesXml);
      }
    }

    const editsByPart = new Map<string, Array<{ start: number; end: number; replacement: string }>>();
    for (const block of indexed.blocks) {
      const tEdit = textEdits[block.nodeId];
      const fEdit = styleEdits[block.nodeId];
      const bSpacing = blockSpacingEdits[block.nodeId];
      // When globalSpacing / globalTypography is explicitly applied, also propagate to blocks in word/document.xml that had explicit <w:spacing> or inline <w:rPr> overrides (unless this block has its own specific override)
      const effectiveSpacing =
        bSpacing || (block.xmlPart === 'word/document.xml' && globalSpacing ? globalSpacing : undefined);
      const effectiveFmt =
        fEdit || (block.xmlPart === 'word/document.xml' && globalTypography ? globalTypography : undefined);

      if (!tEdit && !effectiveFmt && !effectiveSpacing) continue;

      let nextRaw = block.rawXml;
      if (tEdit) {
        if (block.kind === 'table_row' && tEdit.cells) {
          nextRaw = replaceDocxTableRowCells(nextRaw, tEdit.cells);
        } else if (tEdit.text !== undefined) {
          nextRaw = replaceDocxParagraphText(nextRaw, tEdit.text);
        }
      }

      if (effectiveFmt || effectiveSpacing) {
        if (block.kind === 'table_row') {
          const pSpans = scanBalancedElements(nextRaw, new Set(['w:p']));
          for (let pi = pSpans.length - 1; pi >= 0; pi--) {
            const pSpan = pSpans[pi];
            const patchedP = patchDocxParagraphFormat(
              nextRaw.slice(pSpan.start, pSpan.end),
              effectiveFmt,
              effectiveSpacing
            );
            nextRaw = nextRaw.slice(0, pSpan.start) + patchedP + nextRaw.slice(pSpan.end);
          }
        } else {
          nextRaw = patchDocxParagraphFormat(nextRaw, effectiveFmt, effectiveSpacing);
        }
      }

      const list = editsByPart.get(block.xmlPart) || [];
      list.push({ start: block.start, end: block.end, replacement: nextRaw });
      editsByPart.set(block.xmlPart, list);
    }

    for (const [xmlPart, rawEdits] of editsByPart.entries()) {
      let patchedXml = indexed.xmlParts.get(xmlPart) || '';
      rawEdits.sort((a, b) => b.start - a.start);
      let lastStart = patchedXml.length + 1;
      for (const ed of rawEdits) {
        if (ed.end > lastStart) continue;
        patchedXml = patchedXml.slice(0, ed.start) + ed.replacement + patchedXml.slice(ed.end);
        lastStart = ed.start;
      }
      zip.file(xmlPart, patchedXml);
    }
  }

  const updatedBytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  const reinspected = await inspectTemplateArchive(updatedBytes, fileName);
  const overrides = payload.nodeOverrides || {};
  const mergedNodes = reinspected.blueprint.nodes.map((node) => {
    const ov = overrides[node.nodeId];
    const bSp = blockSpacingEdits[node.nodeId];
    const wordSpacingPt =
      ov?.wordSpacingPt ??
      bSp?.wordSpacingPt ??
      globalSpacing?.wordSpacingPt ??
      node.spacing?.wordSpacingPt;
    const role = ov?.role || node.role;
    const lockMode = ov?.lockMode || node.lockMode;
    const category = ov?.category || inferSlotCategory(role, lockMode);
    return {
      ...node,
      role,
      lockMode,
      category,
      spacing:
        wordSpacingPt !== undefined
          ? { ...(node.spacing || {}), wordSpacingPt }
          : node.spacing,
    };
  });

  const mergedDefaultSpacing: TemplateSpacingProfile = {
    ...(reinspected.blueprint.defaultSpacing || {}),
    ...(globalSpacing?.wordSpacingPt !== undefined
      ? { wordSpacingPt: globalSpacing.wordSpacingPt }
      : {}),
  };

  const finalBlueprint = buildBlueprintSummary(
    mergedNodes,
    reinspected.archiveFormat,
    reinspected.blueprint.inspectionSource,
    mergedDefaultSpacing,
    reinspected.blueprint.defaultTypography
  );

  return {
    updatedBytes,
    archiveFormat: reinspected.archiveFormat,
    blueprint: finalBlueprint,
    extractedText: reinspected.extractedText,
  };
}

