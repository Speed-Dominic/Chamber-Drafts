import {
  AlignmentType,
  BorderStyle,
  Document,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import {
  CaseMatter,
  CloneEditOperation,
  MentionMemoFieldKey,
  MentionMemoFormat,
  MentionMemoPartyRepresented,
  MentionMemoSlotMapping,
  SecuritySettings,
  TemplateArchiveFormat,
  TemplateBlueprint,
} from '../types/legal';
import { buildAiRequestHeaders } from './aiClient';
import { getNormalizedParties, inferSideLabels } from './courtCompiler';
import { base64ToUint8Array, htmlToPlainText } from './documentEngine';
import { renderClonedArchivePreviewHtml } from './templateCloneClient';

export const PARTY_REPRESENTED_OPTIONS: MentionMemoPartyRepresented[] = [
  'Applicant',
  'Appellant',
  'Respondent',
  'Petitioner',
  'Revisionist',
  'Non-Applicant',
];

export interface MentionMemoFormValues {
  matterId?: string;
  court: string;
  proceedingType: string;
  institutionNo: string;
  caseNumber: string;
  petitionerName: string;
  respondentName: string;
  officeDefaults: string;
  reasonForPosting: string;
  urgencyReason: string;
  prayedPostingDate: string;
  benchOrCourtRoom: string;
  listTypeAndItemNo: string;
  mentionDate: string;
  counselName: string;
  partyRepresented: MentionMemoPartyRepresented;
  counselSide: string;
  counselContact: string;
  place: string;
  customFieldValues: Record<string, string>;
}

export const MENTION_MEMO_FIELD_LABELS: Record<MentionMemoFieldKey, string> = {
  court_bench: 'Court / Bench Heading',
  proceeding_type: 'Case Type / Proceeding',
  institution_no: 'Institution No. of the Case',
  case_number: 'Case Number & Year',
  petitioner_name: 'Petitioner Name (Single)',
  respondent_name: 'Respondent Name (Single)',
  cause_title: 'Cause Title (Pet. vs Resp.)',
  office_defaults: 'Whether Office Pointed Out Default(s)',
  reason_for_posting: 'Reason for Posting',
  urgency_reason: 'Urgency',
  prayed_posting_date: 'Date for Which Posting is Prayed',
  bench_court_no: 'Hon’ble Bench / Court Room No.',
  list_item_no: 'Cause List Type & Item No.',
  mention_date: 'Date (Today — Automatic)',
  counsel_name: 'Advocate Name',
  counsel_side: 'Counsel for Party (Constant Line)',
  counsel_block: 'Advocate Name + Counsel Line',
  counsel_contact: 'Enrollment / Mobile / Contact',
  place: 'Place',
  custom: 'Custom Field',
};

export const OFFICE_DEFAULT_PRESETS: string[] = [
  'No',
  'Yes — Default(s) Cured',
  'Yes — Pending (Time Prayed)',
];

export const POSTING_REASON_PRESETS: string[] = [
  'For Admission',
  'For Orders on Bail Application',
  'For Orders on Pending I.A.',
  'For Extension of Interim Relief / Stay',
  'For Final Hearing / Disposal',
];

export const URGENCY_PRESETS: Array<{ label: string; text: string }> = [
  {
    label: 'Accused in Custody (Bail)',
    text: 'The Applicant/Accused is in judicial custody and personal liberty is at stake. Kindly take up the matter urgently for hearing on bail.',
  },
  {
    label: 'Stay / Interim Relief Expiring',
    text: 'Ad-interim protection / stay order requires urgent extension and coercive action is imminent unless the matter is taken up urgently.',
  },
  {
    label: 'Demolition / Coercive Recovery',
    text: 'Impugned demolition / coercive recovery notice is slated for immediate execution, which would render the case infructuous if not listed urgently.',
  },
  {
    label: 'Connected Matter Listed',
    text: 'An identical / connected matter involving the same issue is listed shortly; kindly direct urgent listing of the present case.',
  },
  {
    label: 'Default Cured / Fresh Admission',
    text: 'Office defaults have been cured and grave urgency is involved; kindly list the matter on the prayed date.',
  },
];

export function formatIndianDate(date = new Date()): string {
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

export function getRelativeWorkingDate(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  // Skip Sunday cleanly for court working-day helpers
  if (d.getDay() === 0) {
    d.setDate(d.getDate() + 1);
  }
  return formatIndianDate(d);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveDefaultPlace(court: string, settings: SecuritySettings): string {
  if (court.includes('Jabalpur')) return 'Jabalpur (M.P.)';
  if (court.includes('Indore')) return 'Indore (M.P.)';
  if (court.includes('Gwalior')) return 'Gwalior (M.P.)';
  return settings.chamberLocation || 'Jabalpur (M.P.)';
}

export function buildCounselSideLine(partyRepresented: MentionMemoPartyRepresented): string {
  return `Counsel for the ${partyRepresented}`;
}

export function createInitialMentionMemoValues(
  settings: SecuritySettings,
  court = 'High Court of Madhya Pradesh at Jabalpur'
): MentionMemoFormValues {
  const defaultParty: MentionMemoPartyRepresented = 'Petitioner';
  return {
    court,
    proceedingType: 'Writ Petition / Bail / Criminal / Civil',
    institutionNo: '',
    caseNumber: '',
    petitionerName: '',
    respondentName: '',
    officeDefaults: 'No',
    reasonForPosting: 'For Admission',
    urgencyReason: '',
    prayedPostingDate: getRelativeWorkingDate(1),
    benchOrCourtRoom: '',
    listTypeAndItemNo: '',
    mentionDate: formatIndianDate(new Date()),
    counselName: settings.advocateName || '',
    partyRepresented: defaultParty,
    counselSide: buildCounselSideLine(defaultParty),
    counselContact: settings.enrollmentNo || '',
    place: resolveDefaultPlace(court, settings),
    customFieldValues: {},
  };
}

export function populateMentionMemoFromMatter(
  matter: CaseMatter,
  settings: SecuritySettings,
  current: MentionMemoFormValues
): MentionMemoFormValues {
  const { petitioners, respondents } = getNormalizedParties(matter);
  const sideLabels = inferSideLabels(matter);

  // Requirement: Petitioner and Respondent name (one of both)
  const petitionerName =
    (petitioners[0]?.name || '').trim() ||
    matter.applicantDetails.split('\n')[0]?.trim() ||
    '';

  const respondentName =
    (respondents[0]?.name || '').trim() ||
    matter.respondentDetails.split('\n')[0]?.trim() ||
    '';

  const mappedParty: MentionMemoPartyRepresented =
    sideLabels.petitionerSingular === 'APPELLANT'
      ? 'Appellant'
      : sideLabels.petitionerSingular === 'APPLICANT'
        ? 'Applicant'
        : sideLabels.petitionerSingular === 'REVISIONIST'
          ? 'Revisionist'
          : 'Petitioner';

  return {
    ...current,
    matterId: matter.id,
    court: matter.court || current.court,
    proceedingType: matter.proceedingName || current.proceedingType,
    institutionNo: matter.caseNumber || current.institutionNo,
    caseNumber: matter.caseNumber || current.caseNumber,
    petitionerName,
    respondentName,
    counselName: settings.advocateName || current.counselName,
    partyRepresented: mappedParty,
    counselSide: buildCounselSideLine(mappedParty),
    counselContact: settings.enrollmentNo || current.counselContact,
    place: resolveDefaultPlace(matter.court || current.court, settings),
  };
}

export async function inspectMentionMemoArchiveOnServer(
  archiveBase64: string,
  fileName: string,
  useAI = true
): Promise<{
  archiveFormat: TemplateArchiveFormat;
  blueprint: TemplateBlueprint;
  extractedText: string;
  slotMappings: MentionMemoSlotMapping[];
}> {
  const resp = await fetch('/api/mention-memo/inspect', {
    method: 'POST',
    credentials: 'include',
    headers: buildAiRequestHeaders(),
    body: JSON.stringify({ archiveBase64, fileName, useAI }),
  });
  const json = await resp.json();
  if (!resp.ok) {
    throw new Error(json.error || 'Unable to inspect uploaded Mention Memo format.');
  }
  return json;
}

export async function polishMentionMemoUrgencyOnServer(
  values: MentionMemoFormValues
): Promise<string> {
  const resp = await fetch('/api/mention-memo/polish-urgency', {
    method: 'POST',
    credentials: 'include',
    headers: buildAiRequestHeaders(),
    body: JSON.stringify({
      court: values.court,
      proceedingType: values.proceedingType,
      caseNumber: values.institutionNo || values.caseNumber,
      urgencyReason: values.urgencyReason,
    }),
  });
  const json = await resp.json();
  if (!resp.ok) {
    throw new Error(json.error || 'Unable to polish Mention Memo urgency reason.');
  }
  return String(json.polishedUrgency || values.urgencyReason);
}

export function resolveFieldKeyValue(
  fieldKey: MentionMemoFieldKey | undefined,
  values: MentionMemoFormValues,
  nodeId?: string,
  staticReplacement?: string
): string {
  const resolvedCounselSide =
    values.counselSide.trim() || buildCounselSideLine(values.partyRepresented);
  const resolvedCounselName = values.counselName.trim() || '[ADVOCATE NAME]';

  switch (fieldKey) {
    case 'court_bench':
      return values.court.toUpperCase();
    case 'proceeding_type':
      return values.proceedingType.trim() || '[CASE TYPE]';
    case 'institution_no':
      return values.institutionNo.trim() || values.caseNumber.trim() || '[INSTITUTION NO.]';
    case 'case_number':
      return values.caseNumber.trim() || values.institutionNo.trim() || '[CASE NO. / YEAR]';
    case 'petitioner_name':
      return values.petitionerName.trim() || '[PETITIONER NAME]';
    case 'respondent_name':
      return values.respondentName.trim() || '[RESPONDENT NAME]';
    case 'cause_title':
      return `${values.petitionerName.trim() || '[PETITIONER]'}   VERSUS   ${values.respondentName.trim() || '[RESPONDENT]'}`;
    case 'office_defaults':
      return values.officeDefaults.trim() || 'No';
    case 'reason_for_posting':
      return values.reasonForPosting.trim() || '[REASON FOR POSTING]';
    case 'urgency_reason':
      return values.urgencyReason.trim() || '[URGENCY]';
    case 'prayed_posting_date':
      return values.prayedPostingDate.trim() || '[DATE FOR POSTING]';
    case 'bench_court_no':
      return values.benchOrCourtRoom.trim() || '[HON’BLE BENCH / COURT ROOM]';
    case 'list_item_no':
      return values.listTypeAndItemNo.trim() || '[LIST / ITEM NO.]';
    case 'mention_date':
      return values.mentionDate.trim() || formatIndianDate(new Date());
    case 'counsel_name':
      return resolvedCounselName;
    case 'counsel_side':
      return resolvedCounselSide;
    case 'counsel_block':
      return `${resolvedCounselName}\n${resolvedCounselSide}`;
    case 'counsel_contact':
      return values.counselContact.trim() || '[ENROLLMENT / CONTACT]';
    case 'place':
      return values.place.trim() || 'Jabalpur (M.P.)';
    case 'custom':
      return (
        (nodeId ? values.customFieldValues[nodeId] : undefined) ??
        staticReplacement ??
        ''
      ).trim();
    default:
      return staticReplacement ?? '';
  }
}

export function resolveFieldValueForMapping(
  mapping: MentionMemoSlotMapping,
  values: MentionMemoFormValues
): string {
  return resolveFieldKeyValue(
    mapping.fieldKey,
    values,
    mapping.nodeId,
    mapping.staticReplacement
  );
}

function substituteMentionTokens(raw: string, values: MentionMemoFormValues): string {
  const inst = values.institutionNo.trim() || values.caseNumber.trim() || '[INSTITUTION NO.]';
  const caseNo = values.caseNumber.trim() || values.institutionNo.trim() || '[CASE NO.]';
  const counselSide =
    values.counselSide.trim() || buildCounselSideLine(values.partyRepresented);
  const counselName = values.counselName.trim() || '[ADVOCATE NAME]';

  const tokenPairs: Array<[RegExp, string]> = [
    [/\{\{\s*COURT_NAME\s*\}\}/gi, values.court.toUpperCase()],
    [/\{\{\s*(?:PROCEEDING_NAME|CASE_TYPE|PROCEEDING_TYPE)\s*\}\}/gi, values.proceedingType],
    [/\{\{\s*(?:INSTITUTION_NO|INSTITUITION_NO|FILING_NO)\s*\}\}/gi, inst],
    [/\{\{\s*(?:CASE_NUMBER|CASE_NO)\s*\}\}/gi, caseNo],
    [
      /\{\{\s*(?:PETITIONER|APPLICANT|PETITIONER_NAME|APPLICANT_DETAILS)\s*\}\}/gi,
      values.petitionerName.trim() || '[PETITIONER]',
    ],
    [
      /\{\{\s*(?:RESPONDENT|NON_APPLICANT|RESPONDENT_NAME|RESPONDENT_DETAILS)\s*\}\}/gi,
      values.respondentName.trim() || '[RESPONDENT]',
    ],
    [
      /\{\{\s*CAUSE_TITLE\s*\}\}/gi,
      `${values.petitionerName.trim() || '[PETITIONER]'}   VERSUS   ${values.respondentName.trim() || '[RESPONDENT]'}`,
    ],
    [/\{\{\s*(?:OFFICE_DEFAULTS|OFFICE_DEFAULT|DEFAULTS)\s*\}\}/gi, values.officeDefaults.trim() || 'No'],
    [
      /\{\{\s*(?:REASON_FOR_POSTING|POSTING_REASON)\s*\}\}/gi,
      values.reasonForPosting.trim() || '[REASON FOR POSTING]',
    ],
    [/\{\{\s*(?:URGENCY|URGENCY_REASON)\s*\}\}/gi, values.urgencyReason.trim() || '[URGENCY]'],
    [
      /\{\{\s*(?:PRAYED_POSTING_DATE|POSTING_DATE|PRAYED_DATE)\s*\}\}/gi,
      values.prayedPostingDate.trim() || '[DATE PRAYED]',
    ],
    [/\{\{\s*(?:BENCH|COURT_ROOM|COURT_NO)\s*\}\}/gi, values.benchOrCourtRoom || '[BENCH / COURT NO.]'],
    [/\{\{\s*(?:LIST_ITEM|ITEM_NO|LIST_TYPE)\s*\}\}/gi, values.listTypeAndItemNo || '[LIST / ITEM NO.]'],
    [/\{\{\s*(?:DATE|MENTION_DATE|TODAY_DATE)\s*\}\}/gi, values.mentionDate || formatIndianDate()],
    [/\{\{\s*COUNSEL_BLOCK\s*\}\}/gi, `${counselName}\n${counselSide}`],
    [/\{\{\s*(?:ADVOCATE_NAME|COUNSEL_NAME)\s*\}\}/gi, counselName],
    [/\{\{\s*PARTY_REPRESENTED\s*\}\}/gi, values.partyRepresented],
    [/\{\{\s*COUNSEL_SIDE\s*\}\}/gi, counselSide],
    [/\{\{\s*(?:ENROLLMENT_NO|CONTACT|COUNSEL_CONTACT)\s*\}\}/gi, values.counselContact],
    [/\{\{\s*PLACE\s*\}\}/gi, values.place],
  ];
  let out = raw;
  for (const [re, val] of tokenPairs) {
    out = out.replace(re, val);
  }
  return out;
}

const SHALOM_BENJAMIN_RE = /(?:adv\.?\s+|advocate\s+)?shalom\s+benjamin\b/gi;

function replaceShalomBenjaminInText(raw: string, values: MentionMemoFormValues): string {
  const counselName = values.counselName.trim() || '[ADVOCATE NAME]';
  const counselSide =
    values.counselSide.trim() || buildCounselSideLine(values.partyRepresented);
  const mentionDate = values.mentionDate.trim() || formatIndianDate(new Date());

  let out = raw;
  // If line has both "Date: ..." on the left and Shalom Benjamin after tab(s) on the right
  if (/\bdate\s*[:\-–]/i.test(out) && /\t/.test(out)) {
    out = out.replace(/(\bdate\s*[:\-–]\s*)([^\t]*)/i, `$1${mentionDate}`);
  }
  out = out.replace(SHALOM_BENJAMIN_RE, counselName);
  if (/\bcounsel\s+for\b/i.test(out)) {
    out = out.replace(/\bcounsel\s+for\b[^\n]*/i, counselSide);
  }
  return out;
}

function findCounselAnchorNodeId(format: MentionMemoFormat): string | undefined {
  const nodes = format.blueprint.nodes || [];
  const mappingById = new Map(format.slotMappings.map((m) => [m.nodeId, m]));

  for (const node of nodes) {
    const m = mappingById.get(node.nodeId);
    if (
      m?.action === 'replace' &&
      (m.fieldKey === 'counsel_name' ||
        m.fieldKey === 'counsel_block' ||
        m.cellMappings?.some(
          (cm) => cm.fieldKey === 'counsel_name' || cm.fieldKey === 'counsel_block'
        ))
    ) {
      return node.nodeId;
    }
    if (/shalom\s+benjamin/i.test(node.text)) {
      return node.nodeId;
    }
  }

  for (const node of nodes) {
    const m = mappingById.get(node.nodeId);
    if (
      m?.action === 'replace' &&
      (m.fieldKey === 'counsel_side' ||
        m.cellMappings?.some((cm) => cm.fieldKey === 'counsel_side'))
    ) {
      return node.nodeId;
    }
  }
  return undefined;
}

export function buildMentionMemoCloneOperations(
  format: MentionMemoFormat,
  values: MentionMemoFormValues
): CloneEditOperation[] {
  const nodes = format.blueprint.nodes || [];
  const mappingById = new Map(format.slotMappings.map((m) => [m.nodeId, m]));

  return nodes.map((node) => {
    const mapping = mappingById.get(node.nodeId);
    const hasShalomSample = /shalom\s+benjamin/i.test(node.text);

    // Even if an earlier saved format had "Shalom Benjamin" marked as keep, replace it as counsel name
    if (!mapping || (mapping.action === 'keep' && !hasShalomSample)) {
      return {
        id: `mm-op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: node.role,
        action: 'keep' as const,
        originalText: node.text,
      };
    }

    if (mapping.action === 'keep' && hasShalomSample) {
      if (node.kind === 'table_row' && node.cells && node.cells.length > 0) {
        const nextCells = node.cells.map((cell) =>
          /shalom\s+benjamin/i.test(cell) ? replaceShalomBenjaminInText(cell, values) : cell
        );
        return {
          id: `mm-op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace' as const,
          originalText: node.text,
          repeatedRows: [nextCells],
        };
      }
      return {
        id: `mm-op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: node.role,
        action: 'replace' as const,
        originalText: node.text,
        newText: replaceShalomBenjaminInText(node.text, values),
      };
    }

    if (node.kind === 'table_row' && node.cells && node.cells.length > 0) {
      const hasMultiCells = mapping.cellMappings && mapping.cellMappings.length > 0;
      const fallbackIdx = Math.max(
        0,
        Math.min(node.cells.length - 1, mapping.targetCellIndex ?? node.cells.length - 1)
      );

      const nextCells = node.cells.map((cell, ci) => {
        const cellMapping = hasMultiCells
          ? mapping.cellMappings!.find((cm) => cm.cellIndex === ci)
          : ci === fallbackIdx
            ? { cellIndex: ci, fieldKey: mapping.fieldKey || 'custom', prefixLabel: mapping.prefixLabel }
            : undefined;

        if (!cellMapping) {
          return /shalom\s+benjamin/i.test(cell)
            ? replaceShalomBenjaminInText(cell, values)
            : cell;
        }

        if (/\{\{[A-Z0-9_]+\}\}/.test(cell)) {
          return substituteMentionTokens(cell, values);
        }

        if (
          /shalom\s+benjamin/i.test(cell) &&
          (cellMapping.fieldKey === 'counsel_name' || cellMapping.fieldKey === 'counsel_block')
        ) {
          return replaceShalomBenjaminInText(cell, values);
        }

        const cellVal = resolveFieldKeyValue(
          cellMapping.fieldKey,
          values,
          mapping.nodeId,
          mapping.staticReplacement
        );

        if (cellMapping.prefixLabel) {
          return `${cellMapping.prefixLabel}${cellVal}`;
        }

        const cellBlankMatch = cell.match(/^([^_\n]{1,40}[:\-–]\s*)_{3,}.*$/);
        if (cellBlankMatch) {
          return `${cellBlankMatch[1]}${cellVal}`;
        }

        return cellVal || cell;
      });

      return {
        id: `mm-op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: node.role,
        action: 'replace' as const,
        originalText: node.text,
        repeatedRows: [nextCells],
      };
    }

    const val = resolveFieldValueForMapping(mapping, values);
    let nextText = val;

    if (/\{\{[A-Z0-9_]+\}\}/.test(node.text)) {
      nextText = substituteMentionTokens(node.text, values);
    } else if (
      hasShalomSample &&
      (mapping.fieldKey === 'counsel_name' ||
        mapping.fieldKey === 'counsel_block' ||
        mapping.fieldKey === 'custom')
    ) {
      nextText = replaceShalomBenjaminInText(node.text, values);
    } else if (mapping.fieldKey === 'court_bench' && /\bAT\s+(?:JABALPUR|INDORE|GWALIOR)\b/i.test(node.text)) {
      const benchSuffix = values.court.includes('Indore')
        ? 'AT INDORE'
        : values.court.includes('Gwalior')
          ? 'AT GWALIOR'
          : values.court.includes('Jabalpur')
            ? 'AT JABALPUR'
            : '';
      nextText = benchSuffix
        ? node.text.replace(/\bAT\s+(?:JABALPUR|INDORE|GWALIOR)\b/i, benchSuffix)
        : values.court.toUpperCase();
    } else if (mapping.prefixLabel) {
      nextText = `${mapping.prefixLabel}${val}`;
    } else if (mapping.fieldKey === 'petitioner_name') {
      const tabSuffix = node.text.match(/(\t+\.{0,6}\s*(?:PETITIONER|APPLICANT|APPELLANT|REVISIONIST)[^\n]*)$/i);
      nextText = tabSuffix ? `${val}${tabSuffix[1]}` : val;
    } else if (mapping.fieldKey === 'respondent_name') {
      const tabSuffix = node.text.match(/(\t+\.{0,6}\s*(?:RESPONDENT|NON[-\s]?APPLICANT)[^\n]*)$/i);
      nextText = tabSuffix ? `${val}${tabSuffix[1]}` : val;
    } else if (/_{3,}|\.{5,}/.test(node.text) && !/^\s*\.{2,}\s*(?:PETITIONER|RESPONDENT|APPLICANT)/i.test(node.text)) {
      nextText = node.text.replace(/_{3,}|\.{5,}/, val);
    }

    return {
      id: `mm-op-${node.nodeId}`,
      nodeId: node.nodeId,
      xmlPart: node.xmlPart,
      kind: node.kind,
      role: node.role,
      action: 'replace' as const,
      originalText: node.text,
      newText: nextText,
    };
  });
}

export async function exportMentionMemoFromUploadedFormat(
  format: MentionMemoFormat,
  values: MentionMemoFormValues
): Promise<{
  bytes: Uint8Array;
  archiveFormat: TemplateArchiveFormat;
  mimeType: string;
  htmlPreview: string;
  plainText: string;
}> {
  const operations = buildMentionMemoCloneOperations(format, values);
  const counselAnchorNodeId = findCounselAnchorNodeId(format);

  const resp = await fetch('/api/template/clone-export', {
    method: 'POST',
    credentials: 'include',
    headers: buildAiRequestHeaders(),
    body: JSON.stringify({
      archiveBase64: format.archiveBase64,
      fileName: format.fileName,
      operations,
      skipCourtTitlePageBreaks: true,
      enforceLineSpacing: 1.5,
      counselAnchorNodeId,
      minBlankLinesBeforeCounsel: 3,
    }),
  });

  const json = await resp.json();
  if (!resp.ok) {
    throw new Error(json.error || 'Failed to generate Mention Memo from uploaded format.');
  }

  const bytes = base64ToUint8Array(json.clonedBase64);
  const htmlPreview = await renderClonedArchivePreviewHtml(bytes, format.fileName);
  const plainText = htmlToPlainText(htmlPreview);

  return {
    bytes,
    archiveFormat: json.archiveFormat,
    mimeType: json.mimeType,
    htmlPreview,
    plainText,
  };
}

export function buildStandardMentionMemoHtml(values: MentionMemoFormValues): string {
  const courtUpper = escapeHtml(
    (values.court || 'HIGH COURT OF MADHYA PRADESH AT JABALPUR').toUpperCase()
  );
  const pet = escapeHtml(values.petitionerName.trim() || '[PETITIONER NAME]');
  const resp = escapeHtml(values.respondentName.trim() || '[RESPONDENT NAME]');
  const institutionNo = escapeHtml(
    values.institutionNo.trim() || values.caseNumber.trim() || '[INSTITUTION NO. OF THE CASE]'
  );
  const officeDefaults = escapeHtml(values.officeDefaults.trim() || 'No');
  const reasonForPosting = escapeHtml(
    values.reasonForPosting.trim() || '[REASON FOR POSTING]'
  );
  const urgency = escapeHtml(
    values.urgencyReason.trim() || '[STATE URGENCY FOR LISTING THE CASE]'
  ).replace(/\n/g, '<br>');
  const prayedDate = escapeHtml(
    values.prayedPostingDate.trim() || '[DATE FOR WHICH POSTING IS PRAYED]'
  );
  const mentionDate = escapeHtml(values.mentionDate.trim() || formatIndianDate(new Date()));
  const counselName = escapeHtml(values.counselName.trim() || '[ADVOCATE NAME]');
  const counselSide = escapeHtml(
    values.counselSide.trim() || buildCounselSideLine(values.partyRepresented)
  );

  return `
<div style="line-height: 1.5;">
<p style="text-align: center; line-height: 1.5;"><b><u>IN THE ${courtUpper.replace(/^IN THE\s+/i, '')}</u></b></p>
<p style="text-align: center; line-height: 1.5;"><b><u>MENTION MEMO</u></b></p>
<p style="text-align: center; line-height: 1.5; margin: 6pt 0;"><b>${pet}</b> &nbsp;&nbsp; <b>VERSUS</b> &nbsp;&nbsp; <b>${resp}</b></p>
<p style="text-align: center; line-height: 1.5; margin-bottom: 10pt;"><b>Special Request by the Petitioner for urgently listing the case</b></p>
<table border="1" style="width: 100%; border-collapse: collapse; margin: 8pt 0;">
  <tbody>
    <tr>
      <td style="width: 42%; font-weight: bold; line-height: 1.5;">Institution No. of the Case</td>
      <td style="width: 58%; line-height: 1.5;">${institutionNo}</td>
    </tr>
    <tr>
      <td style="width: 42%; font-weight: bold; line-height: 1.5;">Whether office pointed out any default(s):</td>
      <td style="width: 58%; line-height: 1.5;">${officeDefaults}</td>
    </tr>
    <tr>
      <td style="width: 42%; font-weight: bold; line-height: 1.5;">Reason for Posting</td>
      <td style="width: 58%; line-height: 1.5;">${reasonForPosting}</td>
    </tr>
    <tr>
      <td style="width: 42%; font-weight: bold; vertical-align: top; line-height: 1.5;">Urgency</td>
      <td style="width: 58%; text-align: justify; line-height: 1.5;">${urgency}</td>
    </tr>
    <tr>
      <td style="width: 42%; font-weight: bold; line-height: 1.5;">Date for which the posting is prayed</td>
      <td style="width: 58%; line-height: 1.5;"><b>${prayedDate}</b></td>
    </tr>
  </tbody>
</table>
<p style="line-height: 1.5; margin: 0;">&nbsp;</p>
<p style="line-height: 1.5; margin: 0;">&nbsp;</p>
<p style="line-height: 1.5; margin: 0;">&nbsp;</p>
<table data-border="none" style="width: 100%; border-collapse: collapse; border-style: none;">
  <tbody>
    <tr>
      <td style="width: 48%; vertical-align: bottom; line-height: 1.5;"><b>Date:</b> ${mentionDate}</td>
      <td style="width: 52%; text-align: right; vertical-align: bottom; line-height: 1.5;"><b>${counselName}</b><br>${counselSide}</td>
    </tr>
  </tbody>
</table>
</div>
`.trim();
}

export async function generateStarterMentionMemoDocx(
  settings: SecuritySettings
): Promise<Uint8Array> {
  const solidBorder = { style: BorderStyle.SINGLE, size: 4, color: '1E293B' };
  const noneBorder = { style: BorderStyle.NONE, size: 0, color: 'auto' };

  const makeRow = (label: string, valueToken: string) =>
    new TableRow({
      cantSplit: true,
      children: [
        new TableCell({
          width: { size: 42, type: WidthType.PERCENTAGE },
          borders: { top: solidBorder, bottom: solidBorder, left: solidBorder, right: solidBorder },
          margins: { top: 90, bottom: 90, left: 110, right: 110 },
          children: [
            new Paragraph({
              spacing: { line: 360, after: 40 },
              children: [new TextRun({ text: label, bold: true, font: 'Times New Roman', size: 24 })],
            }),
          ],
        }),
        new TableCell({
          width: { size: 58, type: WidthType.PERCENTAGE },
          borders: { top: solidBorder, bottom: solidBorder, left: solidBorder, right: solidBorder },
          margins: { top: 90, bottom: 90, left: 110, right: 110 },
          children: [
            new Paragraph({
              spacing: { line: 360, after: 40 },
              children: [new TextRun({ text: valueToken, font: 'Times New Roman', size: 24 })],
            }),
          ],
        }),
      ],
    });

  const makeBlankLine = () =>
    new Paragraph({
      spacing: { line: 360, after: 0 },
      children: [new TextRun({ text: '', font: 'Times New Roman', size: 24 })],
    });

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 1080, bottom: 1080, left: 1440, right: 1080 },
          },
        },
        children: [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { line: 360, after: 80 },
            children: [
              new TextRun({
                text: 'IN THE {{COURT_NAME}}',
                bold: true,
                underline: {},
                font: 'Times New Roman',
                size: 28,
              }),
            ],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { line: 360, after: 120 },
            children: [
              new TextRun({
                text: 'MENTION MEMO',
                bold: true,
                underline: {},
                font: 'Times New Roman',
                size: 28,
              }),
            ],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { line: 360, after: 120 },
            children: [
              new TextRun({
                text: '{{CAUSE_TITLE}}',
                bold: true,
                font: 'Times New Roman',
                size: 24,
              }),
            ],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { line: 360, after: 180 },
            children: [
              new TextRun({
                text: 'Special Request by the Petitioner for urgently listing the case',
                bold: true,
                font: 'Times New Roman',
                size: 24,
              }),
            ],
          }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              makeRow('Institution No. of the Case', '{{INSTITUTION_NO}}'),
              makeRow('Whether office pointed out any default(s):', '{{OFFICE_DEFAULTS}}'),
              makeRow('Reason for Posting', '{{REASON_FOR_POSTING}}'),
              makeRow('Urgency', '{{URGENCY_REASON}}'),
              makeRow('Date for which the posting is prayed', '{{PRAYED_POSTING_DATE}}'),
            ],
          }),
          makeBlankLine(),
          makeBlankLine(),
          makeBlankLine(),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            borders: {
              top: noneBorder,
              bottom: noneBorder,
              left: noneBorder,
              right: noneBorder,
              insideHorizontal: noneBorder,
              insideVertical: noneBorder,
            },
            rows: [
              new TableRow({
                children: [
                  new TableCell({
                    width: { size: 48, type: WidthType.PERCENTAGE },
                    borders: { top: noneBorder, bottom: noneBorder, left: noneBorder, right: noneBorder },
                    children: [
                      new Paragraph({
                        spacing: { line: 360, after: 0 },
                        children: [
                          new TextRun({
                            text: 'Date: {{MENTION_DATE}}',
                            bold: true,
                            font: 'Times New Roman',
                            size: 24,
                          }),
                        ],
                      }),
                    ],
                  }),
                  new TableCell({
                    width: { size: 52, type: WidthType.PERCENTAGE },
                    borders: { top: noneBorder, bottom: noneBorder, left: noneBorder, right: noneBorder },
                    children: [
                      new Paragraph({
                        alignment: AlignmentType.RIGHT,
                        spacing: { line: 360, after: 40 },
                        children: [
                          new TextRun({
                            text: settings.advocateName ? '{{ADVOCATE_NAME}}' : '{{ADVOCATE_NAME}}',
                            bold: true,
                            font: 'Times New Roman',
                            size: 24,
                          }),
                        ],
                      }),
                      new Paragraph({
                        alignment: AlignmentType.RIGHT,
                        spacing: { line: 360, after: 0 },
                        children: [
                          new TextRun({
                            text: '{{COUNSEL_SIDE}}',
                            font: 'Times New Roman',
                            size: 24,
                          }),
                        ],
                      }),
                    ],
                  }),
                ],
              }),
            ],
          }),
        ],
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  return new Uint8Array(await blob.arrayBuffer());
}
