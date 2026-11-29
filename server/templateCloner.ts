import JSZip from 'jszip';
import type {
  CloneEditOperation,
  TemplateArchiveFormat,
  TemplateBlueprint,
  TemplateBlueprintNode,
  TemplateSlotRole,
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
  styleName?: string;
  isListItem: boolean;
  listItemStart?: number;
  listItemEnd?: number;
  numberingPrefix?: string;
  trailingSpacerStart?: number;
  trailingSpacerEnd?: number;
  trailingSpacerXml?: string;
}

interface IndexedArchiveData {
  archiveFormat: TemplateArchiveFormat;
  xmlParts: Map<string, string>;
  blocks: ScannedBlock[];
  spansByNodeId: Map<string, ScannedBlock>;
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

function extractNumberingPrefix(text: string): string | undefined {
  const trimmed = text.trimStart();
  const match = trimmed.match(
    /^(\([ivxIVX]{1,6}\)|[ivxIVX]{1,6}\.|[ivxIVX]{1,6}\)|\(\d{1,3}\)|\d{1,3}[\.\)]|\([a-zA-Z]{1,3}\)|[a-zA-Z][\.\)])\s+/
  );
  return match ? match[1] : undefined;
}

function isRangeInside(innerStart: number, innerEnd: number, outerSpans: XmlSpan[]): XmlSpan | undefined {
  return outerSpans.find((o) => innerStart >= o.start && innerEnd <= o.end);
}

function parseDocxListStyleIds(stylesXml: string): Set<string> {
  const listStyleIds = new Set<string>();
  if (!stylesXml) return listStyleIds;
  const styleSpans = scanBalancedElements(stylesXml, new Set(['w:style']));
  for (const sp of styleSpans) {
    const slice = stylesXml.slice(sp.start, sp.end);
    const idMatch = sp.attrs.match(/w:styleId="([^"]+)"/);
    if (idMatch && /<w:numPr[\s>]/.test(slice)) {
      listStyleIds.add(idMatch[1]);
    }
  }
  return listStyleIds;
}

function scanDocxXmlPart(
  xmlPart: string,
  xml: string,
  listStyleIds: Set<string>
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

  for (let ti = 0; ti < timeline.length; ti++) {
    const entry = timeline[ti];
    if (entry.kind === 'p') {
      if (!entry.text) continue;
      const p = entry.span;
      const rawXml = entry.rawXml;
      const pStyleMatch = rawXml.match(/<w:pStyle\s+w:val="([^"]+)"/);
      const styleName = pStyleMatch?.[1];
      const isListItem =
        /<w:numPr[\s>]/.test(rawXml) || (styleName ? listStyleIds.has(styleName) : false);
      const isHeading = Boolean(styleName && /heading|title/i.test(styleName));
      const nodeId = `${xmlPart}:p:${pCounter++}`;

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
          numberingPrefix: extractNumberingPrefix(entry.text),
          trailingSpacerStart: spacerStart,
          trailingSpacerEnd: spacerEnd,
          trailingSpacerXml: spacerXml,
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
            const cellParas = paras.filter(
              (p) =>
                p.start > c.start &&
                p.end < c.end &&
                !paras.some((o) => o !== p && p.start > o.start && p.end < o.end)
            );
            return cellParas
              .map((p) => extractDocxParagraphText(xml.slice(p.start, p.end)).trim())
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
          },
        });
      });
    }
  }

  items.sort((a, b) => a.sortPos - b.sortPos);
  return items.map((i) => i.block);
}

function scanOdtXmlPart(xmlPart: string, xml: string): ScannedBlock[] {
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

  for (let ti = 0; ti < timeline.length; ti++) {
    const entry = timeline[ti];
    if (entry.kind === 'p') {
      if (!entry.text) continue;
      const p = entry.span;
      const rawXml = entry.rawXml;
      const styleMatch = p.attrs.match(/text:style-name="([^"]+)"/);
      const styleName = styleMatch?.[1];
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
          numberingPrefix: extractNumberingPrefix(entry.text),
          trailingSpacerStart: spacerStart,
          trailingSpacerEnd: spacerEnd,
          trailingSpacerXml: spacerXml,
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

  if (isOdt) {
    const contentXml = await zip.file('content.xml')?.async('string');
    if (!contentXml) {
      throw new Error('Invalid .odt archive: missing content.xml.');
    }
    xmlParts.set('content.xml', contentXml);
    blocks.push(...scanOdtXmlPart('content.xml', contentXml));
  } else {
    const docXml = await zip.file('word/document.xml')?.async('string');
    if (!docXml) {
      throw new Error('Invalid .docx archive: missing word/document.xml.');
    }
    const stylesXml = (await zip.file('word/styles.xml')?.async('string')) || '';
    const listStyleIds = parseDocxListStyleIds(stylesXml);

    xmlParts.set('word/document.xml', docXml);
    blocks.push(...scanDocxXmlPart('word/document.xml', docXml, listStyleIds));

    const headerFooterNames = Object.keys(zip.files)
      .filter((n) => /^word\/(header|footer)\d*\.xml$/i.test(n))
      .sort();
    for (const partName of headerFooterNames) {
      const partXml = await zip.file(partName)?.async('string');
      if (partXml) {
        xmlParts.set(partName, partXml);
        blocks.push(...scanDocxXmlPart(partName, partXml, listStyleIds));
      }
    }
  }

  const spansByNodeId = new Map(blocks.map((b) => [b.nodeId, b]));
  return { archiveFormat, xmlParts, blocks, spansByNodeId };
}

/**
 * Deterministic structural classifier for Indian High Court & Subordinate Court petitions.
 * Recognizes headings, standard/elaborate cause titles, bail/crime particulars, numbered facts,
 * lettered/numbered grounds, implicit prayers, signoffs, affidavits, and annexure/index tables.
 */
export function classifyTemplateNodesDeterministic(
  blocks: ScannedBlock[],
  archiveFormat: TemplateArchiveFormat
): TemplateBlueprint {
  type SectionZone =
    | 'header'
    | 'index'
    | 'chronology'
    | 'memo_header'
    | 'facts'
    | 'grounds'
    | 'interim'
    | 'prayer'
    | 'affidavit'
    | 'list_of_docs';

  let zone: SectionZone = 'header';
  let sawVersusInZone = false;
  let lastTblKey: string | null = null;
  let activeTableKind: 'annexure' | 'chronology' | null = null;

  const isSideDesignation = (txt: string, side: 'pet' | 'resp') => {
    const clean = txt.replace(/[.\s…_-]+/g, ' ').trim().toUpperCase();
    if (side === 'pet') {
      return /^(PETITIONER|PETITIONERS|APPLICANT|APPLICANTS|APPELLANT|APPELLANTS|REVISIONIST|REVISIONISTS|COMPLAINANT|PLAINTIFF)$/.test(
        clean
      );
    }
    return /^(RESPONDENT|RESPONDENTS|NON APPLICANT|NON APPLICANTS|NON-APPLICANT|NON-APPLICANTS|ACCUSED|DEFENDANT)$/.test(
      clean
    );
  };

  const nodes: TemplateBlueprintNode[] = blocks.map((b, idx) => {
    const t = b.text.trim();
    const upper = t.toUpperCase().replace(/\s+/g, ' ');
    const tokens = Array.from(new Set(t.match(/\{\{[A-Z0-9_]+\}\}/g) || []));
    const nextText = blocks[idx + 1]?.text.trim() || '';

    let role: TemplateSlotRole = 'keep_verbatim';
    let lockMode: TemplateBlueprintNode['lockMode'] = 'auto';

    if (tokens.length > 0) {
      role = 'placeholder_token';
    } else if (/^IN\s+THE\s+HIGH\s+COURT\s+OF|^IN\s+THE\s+COURT\s+OF/i.test(t)) {
      role = 'court_heading';
      sawVersusInZone = false;
    } else if (
      /^(AT\s+(JABALPUR|INDORE|GWALIOR)|PRINCIPAL\s+SEAT|BENCH\s+AT\s+(INDORE|GWALIOR))/i.test(upper) &&
      t.length < 100
    ) {
      role = 'court_heading';
    } else if (
      /^(W\.?\s*P\.?|M\.?\s*CR\.?\s*C\.?|CR\.?\s*A\.?|CR\.?\s*R\.?|F\.?\s*A\.?|S\.?\s*A\.?|M\.?\s*A\.?|C\.?\s*R\.?|I\.?\s*A\.?|BAIL\s+APPLICATION|CASE|MISC\.?\s*CRIMINAL\s*CASE)\s*(NO\.?|NUMBER)?\s*[\d_\/\-]+/i.test(
        t
      ) &&
      t.length < 160
    ) {
      role = 'case_number';
    } else if (/^(UNDER\s+SECTION|UNDER\s+ARTICLE|U\/S|APPLICATION\s+UNDER\s+SECTION)/i.test(upper) && t.length < 180) {
      role = 'statutory_provisions';
    } else if (/^INDEX\b/i.test(upper) && t.length < 45) {
      zone = 'index';
      sawVersusInZone = false;
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (
      /^(CHRONOLOGY(\s+OF\s+EVENTS)?|LIST\s+OF\s+DATES(\s*(AND|&)\s*EVENTS)?|DATES\s*(AND|&)\s*EVENTS|SYNOPSIS(\s*(AND|&)\s*DATES)?|BRIEF\s+SYNOPSIS)\b/i.test(
        upper
      ) &&
      t.length < 100
    ) {
      zone = 'chronology';
      role = 'chronology_heading';
    } else if (
      /^(MEMO\s+OF\s+|MEMORANDUM\s+OF\s+)/i.test(upper) &&
      t.length < 140
    ) {
      zone = 'memo_header';
      sawVersusInZone = false;
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (
      /^(FACTS(\s+OF\s+THE\s+CASE|\s+IN\s+BRIEF)?|BRIEF\s+FACTS(\s+OF\s+THE\s+CASE)?|STATEMENT\s+OF\s+FACTS|PARTICULARS\s+OF\s+THE\s+CASE|FACTUAL\s+MATRIX)[:\-\s]*$/i.test(
        upper
      ) &&
      t.length < 95
    ) {
      zone = 'facts';
      role = 'facts_heading';
      lockMode = 'keep_verbatim';
    } else if (
      /^(GROUNDS(\s+FOR\s+.*|\s+OF\s+.*|\s+URGED)?|LEGAL\s+GROUNDS)[:\-\s]*$/i.test(upper) &&
      t.length < 80
    ) {
      zone = 'grounds';
      role = 'grounds_heading';
      lockMode = 'keep_verbatim';
    } else if (
      /^(INTERIM\s+RELIEF|INTERIM\s+PRAYER|AD[\-\s]INTERIM\s+RELIEF)[:\-\s]*$/i.test(upper) &&
      t.length < 80
    ) {
      zone = 'interim';
      role = 'keep_verbatim';
    } else if (
      /^(PRAYER|RELIEF\s+SOUGHT|RELIEF\s+CLAIMED)[:\-\s]*$/i.test(upper) &&
      t.length < 65
    ) {
      zone = 'prayer';
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (/^(IT\s+IS,?\s*THEREFORE,?\s*MOST\s+(HUMBLY|RESPECTFULLY)\s+PRAYED|WHEREFORE,?\s*IT\s+IS\s+PRAYED)/i.test(upper)) {
      zone = 'prayer';
      role = 'prayer';
    } else if (/^AFFIDAVIT\b/i.test(upper) && t.length < 65) {
      zone = 'affidavit';
      sawVersusInZone = false;
      role = 'affidavit_heading';
      lockMode = 'keep_verbatim';
    } else if (
      /^(LIST\s+OF\s+DOCUMENTS|DOCUMENTS\s+RELIED\s+UPON|LIST\s+OF\s+ANNEXURES|ANNEXURES\s+LIST)\b/i.test(
        upper
      ) &&
      t.length < 100
    ) {
      zone = 'list_of_docs';
      sawVersusInZone = false;
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (/^[\-\s]*V\s*E\s*R\s*S\s*U\s*S[\-\s]*$|^V\/S\.?$|^VS\.?$/i.test(upper)) {
      sawVersusInZone = true;
      role = 'keep_verbatim';
      lockMode = 'keep_verbatim';
    } else if (
      /^(BETWEEN|IN\s+THE\s+MATTER\s+OF)\s*:?$/i.test(upper)
    ) {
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
      /^(VERIFICATION\b|I,\s+.*do\s+hereby\s+verify|Verified\s+at)/i.test(t) &&
      (zone === 'affidavit' || zone === 'prayer')
    ) {
      role = 'affidavit_verification';
    } else if (b.kind === 'table_row') {
      const tblKey = b.nodeId.includes(':tbl:') ? b.nodeId.replace(/:r:\d+$/, '') : b.xmlPart;
      if (tblKey !== lastTblKey) {
        lastTblKey = tblKey;
        activeTableKind = null;
      }
      const firstCell = (b.cells?.[0] || '').trim().toUpperCase();
      const rowTextUpper = upper;
      const isTableHeader =
        /^(S\.?\s*NO\.?|SR\.?\s*NO\.?|DATE|PARTICULARS|DESCRIPTION|ANNEXURE|PAGE|CRIME)/i.test(
          firstCell
        ) && /(PARTICULARS|DESCRIPTION|EVENT|DATE|PAGE|ANNEXURE|REMARK)/i.test(rowTextUpper);
      const isVersusRow = /^[\-\s]*V\s*E\s*R\s*S\s*U\s*S[\-\s]*$|^VS\.?$|^V\/S\.?$/i.test(rowTextUpper);

      if (isTableHeader || isVersusRow) {
        role = 'keep_verbatim';
        lockMode = 'keep_verbatim';
        if (isVersusRow) {
          sawVersusInZone = true;
        } else if (/\b(ANNEXURE|MEMO|PAGE)\b/i.test(rowTextUpper) && !/\bEVENT\b/i.test(rowTextUpper)) {
          activeTableKind = 'annexure';
        } else if (/\bDATE\b/i.test(rowTextUpper) && /\b(EVENT|PARTICULARS|DESCRIPTION)\b/i.test(rowTextUpper)) {
          activeTableKind = 'chronology';
        }
      } else if (
        /\b(CRIME\s*NO|POLICE\s*STATION|P\.?\s*S\.?|UNDER\s*SEC|OFFENCE|DATE\s*OF\s*ARREST|CUSTODY)\b/i.test(
          firstCell
        ) &&
        (b.cells?.length || 0) >= 2
      ) {
        role = 'police_crime_particulars';
      } else if (zone === 'chronology' || activeTableKind === 'chronology') {
        role = 'chronology_row';
      } else if (
        zone === 'list_of_docs' ||
        zone === 'index' ||
        activeTableKind === 'annexure' ||
        /\b(P\/\d+|A\/\d+|R\/\d+)\b/i.test(rowTextUpper)
      ) {
        if (
          /\b(PETITIONER|APPLICANT|APPELLANT|REVISIONIST)\b/i.test(rowTextUpper) &&
          !/\bINDEX\b/.test(rowTextUpper)
        ) {
          role = 'standard_cause_title_petitioner';
        } else if (/\b(RESPONDENT|NON-APPLICANT|NON APPLICANT)\b/i.test(rowTextUpper)) {
          role = 'standard_cause_title_respondent';
          sawVersusInZone = true;
        } else if (
          zone === 'list_of_docs' ||
          activeTableKind === 'annexure' ||
          /ANNEXURE|MEMO|AFFIDAVIT|ORDER|FIR|COPY|CHRONOLOGY|SYNOPSIS|VAKALATNAMA|\b(P\/\d+|A\/\d+|R\/\d+)\b/i.test(
            rowTextUpper
          )
        ) {
          role = 'annexure_row';
        }
      } else if (
        /\b(S\/O|D\/O|W\/O|R\/O|AGED\s+ABOUT|PETITIONER|APPLICANT|APPELLANT|REVISIONIST)\b/i.test(
          rowTextUpper
        )
      ) {
        role = sawVersusInZone ? 'elaborate_respondent' : 'elaborate_petitioner';
      } else if (/\b(RESPONDENT|NON-APPLICANT|NON APPLICANT|STATE\s+OF)\b/i.test(rowTextUpper)) {
        role = 'elaborate_respondent';
        sawVersusInZone = true;
      }
    } else {
      // Paragraph classifications inside active zone
      if (zone === 'chronology') {
        role = 'chronology_row';
      } else if (zone === 'facts') {
        role = 'fact_paragraph';
      } else if (zone === 'grounds') {
        role = 'ground_paragraph';
      } else if (zone === 'interim') {
        role = 'interim_relief';
      } else if (zone === 'prayer') {
        if (/^(PLACE|DATE|DATED|JABALPUR|INDORE|GWALIOR|COUNSEL|ADVOCATE)/i.test(upper) && t.length < 110) {
          role = 'counsel_signoff';
        } else if (/^DEPONENT\b/i.test(upper) && t.length < 40) {
          role = 'keep_verbatim';
        } else {
          role = 'prayer';
        }
      } else if (zone === 'affidavit') {
        if (/^I,\s+/i.test(t) || /\bsolemnly\s+affirm\b/i.test(t)) {
          role = 'affidavit_deponent';
        } else if (/^VERIF/i.test(upper)) {
          role = 'affidavit_verification';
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
        }
      } else if (
        zone === 'memo_header' ||
        zone === 'header' ||
        zone === 'index' ||
        zone === 'list_of_docs'
      ) {
        if (
          /\b(CRIME\s*NO\.?\s*[:\-]|P\.?\s*S\.?\s*[:\-]|POLICE\s+STATION\s*[:\-])/i.test(upper) &&
          t.length < 160
        ) {
          role = 'police_crime_particulars';
        } else if (/\b(S\/O|D\/O|W\/O|R\/O|AGED\s+ABOUT|OCCUPATION)\b/i.test(upper)) {
          role = sawVersusInZone ? 'elaborate_respondent' : 'elaborate_petitioner';
        } else if (isSideDesignation(t, 'pet')) {
          // Pure designation line following party name
          role = 'keep_verbatim';
          lockMode = 'keep_verbatim';
        } else if (isSideDesignation(t, 'resp')) {
          sawVersusInZone = true;
          role = 'keep_verbatim';
          lockMode = 'keep_verbatim';
        } else if (nextText && isSideDesignation(nextText, 'pet')) {
          role =
            zone === 'memo_header' ? 'elaborate_petitioner' : 'standard_cause_title_petitioner';
        } else if (nextText && isSideDesignation(nextText, 'resp')) {
          role =
            zone === 'memo_header' ? 'elaborate_respondent' : 'standard_cause_title_respondent';
        } else if (/\b(PETITIONER|APPLICANT|APPELLANT|REVISIONIST)\b/i.test(upper) && t.length < 180) {
          role =
            zone === 'index' || zone === 'list_of_docs' || zone === 'header'
              ? 'standard_cause_title_petitioner'
              : 'elaborate_petitioner';
        } else if (/\b(RESPONDENT|NON-APPLICANT|NON APPLICANT)\b/i.test(upper) && t.length < 180) {
          sawVersusInZone = true;
          role =
            zone === 'index' || zone === 'list_of_docs' || zone === 'header'
              ? 'standard_cause_title_respondent'
              : 'elaborate_respondent';
        } else if (zone === 'memo_header' && /^1\.\s+That\b/i.test(t)) {
          // Real petitions often start numbered Facts immediately without an explicit FACTS heading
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
      styleName: b.styleName,
      isListItem: b.isListItem,
      numberingPrefix: b.numberingPrefix,
      role,
      lockMode,
      detectedTokens: tokens.length > 0 ? tokens : undefined,
    };
  });

  return buildBlueprintSummary(nodes, archiveFormat, 'Deterministic Offline');
}

export function buildBlueprintSummary(
  nodes: TemplateBlueprintNode[],
  archiveFormat: TemplateArchiveFormat,
  inspectionSource: TemplateBlueprint['inspectionSource']
): TemplateBlueprint {
  return {
    archiveFormat,
    inspectedAt: new Date().toISOString(),
    inspectionSource,
    nodes,
    summary: {
      totalNodes: nodes.length,
      factsCount: nodes.filter((n) => n.role === 'fact_paragraph').length,
      groundsCount: nodes.filter((n) => n.role === 'ground_paragraph').length,
      chronologyRowsCount: nodes.filter((n) => n.role === 'chronology_row').length,
      annexureRowsCount: nodes.filter((n) => n.role === 'annexure_row').length,
      hasTokens: nodes.some((n) => (n.detectedTokens?.length || 0) > 0),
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
  const blueprint = classifyTemplateNodesDeterministic(indexed.blocks, indexed.archiveFormat);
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

function buildDocxRunsXml(text: string, primaryRPr: string, prefixRPr?: string): string {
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

  if (prefixRPr && prefixRPr !== primaryRPr) {
    const prefixMatch = text.match(
      /^(\([ivxIVX]{1,6}\)\s+|[ivxIVX]{1,6}[\.\)]\s+|\(\d{1,3}\)\s+|\d{1,3}[\.\)]\s+|\([A-Za-z]{1,3}\)\s+|[A-Za-z][\.\)]\s+)/
    );
    if (prefixMatch) {
      const prefix = prefixMatch[1];
      const rest = text.slice(prefix.length);
      return `${encodeSegment(prefix, prefixRPr)}${rest ? encodeSegment(rest, primaryRPr) : ''}`;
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

  runMatches.forEach((rm, idx) => {
    const inner = rm[1];
    const rPrMatch = inner.match(/<w:rPr\b[\s\S]*?<\/w:rPr>/);
    const rPr = rPrMatch ? rPrMatch[0] : '';
    const tText = Array.from(inner.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g))
      .map((m) => m[1])
      .join('');
    if (idx === 0 && tText.trim().length > 0 && tText.trim().length <= 14 && rPr) {
      prefixRPr = rPr;
    }
    if (tText.length > longestRunLen) {
      longestRunLen = tText.length;
      primaryRPr = rPr;
    }
  });

  if (!primaryRPr) {
    const pPrRPr = pPr.match(/<w:rPr\b[\s\S]*?<\/w:rPr>/);
    if (pPrRPr) primaryRPr = pPrRPr[0];
  }

  const runsXml = buildDocxRunsXml(newText, primaryRPr, prefixRPr);
  const out = `${openTag}${pPr}${runsXml}</w:p>`;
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

    if (pSpans.length >= 2 && lines.length >= 2) {
      // Preserve distinct paragraph styles inside multi-paragraph cells (e.g. Line 1 bold name, Line 2 normal details)
      const firstReplaced = replaceDocxParagraphText(
        cellXml.slice(pSpans[0].start, pSpans[0].end),
        lines[0],
        stripBookmarks
      );
      const secondProtoXml = cellXml.slice(pSpans[1].start, pSpans[1].end);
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
        cellXml.slice(firstP.start, firstP.end),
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
  prototypePrefix?: string
): string {
  const cleaned = rawText
    .trim()
    .replace(
      /^(\([ivxIVX]{1,6}\)|[ivxIVX]{1,6}[\.\)]|\(\d{1,3}\)|\d{1,3}[\.\)]|\([a-zA-Z]{1,3}\)|[a-zA-Z][\.\)])\s+/,
      ''
    )
    .trim();
  const body = cleaned || rawText.trim();

  if (isNativeList || numberingMode === 'keep_native_list' || numberingMode === 'none') {
    return body;
  }

  // Respect exact numbering style of the prototype paragraph from the uploaded sample file!
  if (prototypePrefix) {
    if (/^\([ivx]+\)$/i.test(prototypePrefix) && !/^\([a-z]\)$/i.test(prototypePrefix) || prototypePrefix === '(i)') {
      const roman = toRomanLower(index + 1);
      return `(${prototypePrefix === prototypePrefix.toUpperCase() ? roman.toUpperCase() : roman}) ${body}`;
    }
    if (/^\([A-Z]\)$/.test(prototypePrefix)) {
      return `(${String.fromCharCode(65 + (index % 26))}) ${body}`;
    }
    if (/^\([a-z]\)$/.test(prototypePrefix)) {
      return `(${String.fromCharCode(97 + (index % 26))}) ${body}`;
    }
    if (/^[A-Z]\.$/.test(prototypePrefix)) {
      return `${String.fromCharCode(65 + (index % 26))}. ${body}`;
    }
    if (/^[a-z]\.$/.test(prototypePrefix)) {
      return `${String.fromCharCode(97 + (index % 26))}. ${body}`;
    }
    if (/^[a-z]\)$/.test(prototypePrefix)) {
      return `${String.fromCharCode(97 + (index % 26))}) ${body}`;
    }
    if (/^\(\d+\)$/.test(prototypePrefix)) {
      return `(${index + 1}) ${body}`;
    }
    if (/^\d+\)$/.test(prototypePrefix)) {
      return `${index + 1}) ${body}`;
    }
    if (/^\d+\.$/.test(prototypePrefix)) {
      return `${index + 1}. ${body}`;
    }
  }

  if (numberingMode === 'manual_alpha') {
    const letter = String.fromCharCode(65 + (index % 26));
    return `(${letter}) ${body}`;
  }
  if (numberingMode === 'manual_number') {
    return `${index + 1}. ${body}`;
  }
  return rawText.trim();
}

export async function cloneAndPatchTemplateArchive(
  buffer: Uint8Array | Buffer,
  fileName: string,
  operations: CloneEditOperation[]
): Promise<{
  clonedBytes: Uint8Array;
  archiveFormat: TemplateArchiveFormat;
  mimeType: string;
  stats: {
    replacedCount: number;
    repeatedEmittedCount: number;
    deletedCount: number;
  };
}> {
  const indexed = await loadAndScanArchive(buffer, fileName);
  const zip = await JSZip.loadAsync(buffer);
  const isOdt = indexed.archiveFormat === 'odt';

  let replacedCount = 0;
  let repeatedEmittedCount = 0;
  let deletedCount = 0;

  const editsByPart = new Map<
    string,
    Array<{ start: number; end: number; replacement: string }>
  >();

  const pushEdit = (xmlPart: string, start: number, end: number, replacement: string) => {
    const list = editsByPart.get(xmlPart) || [];
    list.push({ start, end, replacement });
    editsByPart.set(xmlPart, list);
  };

  for (const op of operations) {
    if (op.action === 'keep') continue;
    const targetBlock = indexed.spansByNodeId.get(op.nodeId);
    if (!targetBlock) continue;

    if (op.action === 'delete') {
      const delStart = targetBlock.listItemStart ?? targetBlock.start;
      const delEnd =
        targetBlock.trailingSpacerEnd ?? targetBlock.listItemEnd ?? targetBlock.end;
      pushEdit(targetBlock.xmlPart, delStart, delEnd, '');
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
      }
      pushEdit(targetBlock.xmlPart, targetBlock.start, targetBlock.end, replacement);
      replacedCount++;
      continue;
    }

    if (op.action === 'clone_repeat') {
      const surplusBlocks: ScannedBlock[] = [];
      for (const surplusId of op.surplusNodeIdsToDelete || []) {
        if (surplusId === targetBlock.nodeId) continue;
        const surplusBlock = indexed.spansByNodeId.get(surplusId);
        if (!surplusBlock) continue;
        surplusBlocks.push(surplusBlock);
        const delStart = surplusBlock.listItemStart ?? surplusBlock.start;
        // Also strip trailing blank spacer attached to surplus sample block so deleted paragraphs leave zero blank gap
        const delEnd =
          surplusBlock.trailingSpacerEnd ??
          surplusBlock.listItemEnd ??
          surplusBlock.end;
        pushEdit(surplusBlock.xmlPart, delStart, delEnd, '');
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
        // Preserve empty spacer paragraphs between repeated items if the sample template had one after the prototype
        const spacerBetween =
          !targetBlock.isListItem && targetBlock.trailingSpacerXml
            ? targetBlock.trailingSpacerXml
            : '';

        if (items.length === 0) {
          const fullDelEnd = targetBlock.trailingSpacerEnd ?? protoEnd;
          pushEdit(targetBlock.xmlPart, protoStart, fullDelEnd, '');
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
                targetBlock.numberingPrefix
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
                targetBlock.numberingPrefix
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
    const sortedEdits = Array.from(dedupMap.values()).sort((a, b) => b.start - a.start);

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

    zip.file(xmlPart, patchedXml);
  }

  const clonedBytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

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
  };
}
