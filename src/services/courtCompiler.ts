import {
  AnnexureItem,
  CaseMatter,
  ChronologyEventItem,
  CompilationPartRole,
  CompiledAnnexurePageEntry,
  CompiledIndexEntry,
  DraftPartOutput,
  MasterTemplate,
  PartyMember,
  SecuritySettings,
} from '../types/legal';

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function defaultChronologyEnabledForProceeding(
  proceedingTypeId: string,
  proceedingName: string
): boolean {
  const lower = `${proceedingTypeId} ${proceedingName}`.toLowerCase();
  if (lower.includes('regular-bail') || lower.includes('regular bail')) return false;
  if (lower.includes('anticipatory-bail') || lower.includes('anticipatory bail')) return false;
  if (lower.includes('magistrate')) return false;
  return true;
}

export function inferCaseCodePrefix(matter: CaseMatter): string {
  const lower = `${matter.proceedingTypeId} ${matter.proceedingName}`.toLowerCase();
  if (lower.includes('writ') || lower.includes('226')) return 'W.P.';
  if (lower.includes('misc-writ') || lower.includes('227')) return 'M.P.';
  if (lower.includes('bail') || lower.includes('528') || lower.includes('misc-criminal'))
    return 'M.Cr.C.';
  if (lower.includes('criminal-revision') || lower.includes('criminal revision')) return 'Cr.R.';
  if (lower.includes('criminal-appeal') || lower.includes('criminal appeal')) return 'Cr.A.';
  if (lower.includes('civil-revision') || lower.includes('civil revision')) return 'C.R.';
  if (lower.includes('civil-appeal') || lower.includes('173')) return 'M.A.';
  if (lower.includes('misc-civil')) return 'M.C.C.';
  return 'CASE';
}

export function inferSideLabels(matter: CaseMatter): {
  petitionerSingular: string;
  petitionerPlural: string;
  respondentSingular: string;
  respondentPlural: string;
} {
  const petOverride = matter.partySideLabelPetitioner;
  const respOverride = matter.partySideLabelRespondent;
  const lower = `${matter.proceedingTypeId} ${matter.proceedingName}`.toLowerCase();

  let pSing = petOverride || 'PETITIONER';
  if (!petOverride) {
    if (lower.includes('bail') || lower.includes('misc') || lower.includes('injunction')) {
      pSing = 'APPLICANT';
    } else if (lower.includes('appeal')) {
      pSing = 'APPELLANT';
    } else if (lower.includes('revision')) {
      pSing = 'REVISIONIST';
    } else {
      pSing = 'PETITIONER';
    }
  }

  let rSing = respOverride || 'RESPONDENT';
  if (!respOverride) {
    rSing = lower.includes('bail') || lower.includes('misc-criminal') ? 'NON-APPLICANT' : 'RESPONDENT';
  }

  return {
    petitionerSingular: pSing,
    petitionerPlural: `${pSing}S`,
    respondentSingular: rSing,
    respondentPlural: `${rSing}S`,
  };
}

function parseLegacyPartyLines(rawText: string, defaultFallbackName: string): PartyMember[] {
  const cleaned = rawText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (cleaned.length === 0) {
    return [
      {
        id: `party-legacy-0`,
        name: defaultFallbackName,
        isInstitutional: /state of|union of india/i.test(defaultFallbackName),
      },
    ];
  }

  return cleaned.map((line, idx) => {
    const stripped = line.replace(/^\d+[\.)]\s*/, '');
    const isInstitutional =
      /\b(state of|union of india|collector|superintendent of police|station house officer|thana|police station|department|commissioner|municipal|authority|university|board|bank|court)\b/i.test(
        stripped
      );
    const parts = stripped.split(',').map((s) => s.trim());
    const name = parts[0] || stripped;
    const rest = parts.slice(1).join(', ');
    const relMatch = rest.match(/\b(S\/o|D\/o|W\/o|C\/o)\s+([^,]+)/i);
    const ageMatch = rest.match(/aged\s*(?:about)?\s*(\d{1,3})\s*(?:yrs?|years?)?/i);
    const occMatch = rest.match(/occupation[:\s-]+([^,]+)/i);
    const addrMatch = rest.match(/\b(?:R\/o|Resident of|Address[:\s]+)(.+)$/i);

    return {
      id: `party-legacy-${idx}`,
      name,
      relationType: (relMatch?.[1] as PartyMember['relationType']) || '',
      relationName: relMatch?.[2]?.trim() || '',
      age: ageMatch?.[1] || '',
      occupation: occMatch?.[1]?.trim() || '',
      address: addrMatch?.[1]?.trim() || (!relMatch && !ageMatch ? rest : ''),
      isInstitutional,
    };
  });
}

export function getNormalizedParties(matter: CaseMatter): {
  petitioners: PartyMember[];
  respondents: PartyMember[];
} {
  const petitioners =
    matter.petitioners && matter.petitioners.length > 0
      ? matter.petitioners
      : parseLegacyPartyLines(matter.applicantDetails, '[PETITIONER NAME REQUIRED]');

  const respondents =
    matter.respondents && matter.respondents.length > 0
      ? matter.respondents
      : parseLegacyPartyLines(
          matter.respondentDetails,
          'STATE OF MADHYA PRADESH'
        );

  return { petitioners, respondents };
}

export function parseDateTimestamp(rawDate: string): number | null {
  const trimmed = rawDate.trim();
  if (!trimmed) return null;

  // DD.MM.YYYY or DD/MM/YYYY or DD-MM-YYYY
  const dmy = trimmed.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]) - 1;
    let year = Number(dmy[3]);
    if (year < 100) year += 2000;
    const ms = Date.UTC(year, month, day);
    return Number.isNaN(ms) ? null : ms;
  }

  // YYYY-MM-DD
  const ymd = trimmed.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/);
  if (ymd) {
    const ms = Date.UTC(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
    return Number.isNaN(ms) ? null : ms;
  }

  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

export function getNormalizedChronologyEvents(matter: CaseMatter): ChronologyEventItem[] {
  let events: ChronologyEventItem[] = [];
  if (matter.chronologyEvents && matter.chronologyEvents.length > 0) {
    events = matter.chronologyEvents.filter((e) => e.date.trim() || e.particulars.trim());
  } else if (matter.relevantDates.trim()) {
    const rawLines = matter.relevantDates
      .split(/\n|\|/)
      .map((s) => s.trim())
      .filter(Boolean);
    events = rawLines.map((line, idx) => {
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0 && colonIdx < 40) {
        return {
          id: `chron-parsed-${idx}`,
          date: line.slice(0, colonIdx).trim(),
          particulars: line.slice(colonIdx + 1).trim() || line,
        };
      }
      return {
        id: `chron-parsed-${idx}`,
        date: '—',
        particulars: line,
      };
    });
  }

  // Chronological sort (earliest event first), keeping unparseable dates in original sequence after dated ones
  return [...events].sort((a, b) => {
    const ta = parseDateTimestamp(a.date);
    const tb = parseDateTimestamp(b.date);
    if (ta !== null && tb !== null) return ta - tb;
    if (ta !== null) return -1;
    if (tb !== null) return 1;
    return 0;
  });
}

export function extractAnnexuresAndChronologyFromFacts(
  factsText: string,
  existingAnnexures: AnnexureItem[] = [],
  existingEvents: ChronologyEventItem[] = []
): {
  annexures: AnnexureItem[];
  chronologyEvents: ChronologyEventItem[];
  addedAnnexuresCount: number;
  addedEventsCount: number;
} {
  const nextAnnexures = [...existingAnnexures];
  const nextEvents = [...existingEvents];
  let addedAnnexuresCount = 0;
  let addedEventsCount = 0;

  const normalizeAnxCode = (raw: string) =>
    raw.replace(/^ANNEXURE\s*[-:]?\s*/i, '').trim().toUpperCase();

  const seenAnxCodes = new Set(
    existingAnnexures.map((a) => normalizeAnxCode(a.label)).filter(Boolean)
  );
  const seenEventKeys = new Set(
    existingEvents.map(
      (e) => `${e.date.trim().toLowerCase()}|${e.particulars.trim().toLowerCase().slice(0, 48)}`
    )
  );

  const lines = factsText
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const rawSegments: string[] = [];
  for (const line of lines) {
    const cleanLine = line.replace(/^\d{1,2}(?:\.\d{1,2})?[.)]?\s+/, '').trim();
    // Only split into sub-sentences on a full stop followed by space + uppercase letter
    // when NOT preceded by common legal abbreviations (No., M.P., P.S., W.P., Sec., Art., Dt., S.No., etc.)
    const parts = cleanLine.split(
      /(?<!\b(?:No|Nos|Dt|Sec|Art|Dist|Shri|Smt|Kum|Dr|Adv|P\.S|W\.P|M\.P|S\.No|Cr|C\.P|I\.P|B\.N|i\.e|e\.g|etc|vs))\.\s+(?=[A-Z])/
    );
    for (const p of parts) {
      const trimmed = p.trim();
      if (trimmed) rawSegments.push(trimmed);
    }
  }

  for (const seg of rawSegments) {
    const cleanSeg = seg.replace(/^\d{1,2}(?:\.\d{1,2})?[.)]?\s+/, '').trim();
    const datesInSeg = cleanSeg.match(/\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b/g) || [];
    const primaryDate = datesInSeg[0] || '';

    const anxRegex = /ANNEXURE\s*[-:]?\s*([A-Z]+\/\d+)/gi;
    let m: RegExpExecArray | null;
    while ((m = anxRegex.exec(cleanSeg)) !== null) {
      const code = m[1].toUpperCase();
      if (!seenAnxCodes.has(code)) {
        seenAnxCodes.add(code);
        // Derive concise document description near the annexure mention
        const beforeText = cleanSeg.slice(Math.max(0, m.index - 110), m.index).trim();
        const copyPhrase = beforeText.match(
          /(?:copy\s+of\s+(?:the\s+)?|certified\s+copy\s+of\s+(?:the\s+)?|true\s+copy\s+of\s+(?:the\s+)?)([^,;]+?)(?:\s+(?:is\s+)?(?:filed|annexed|marked|enclosed|herewith).*)?$/i
        );
        let desc = copyPhrase?.[0]
          ? copyPhrase[0]
              .replace(/\s+(?:is\s+)?(?:filed|annexed|marked|enclosed|herewith|as).*$/i, '')
              .trim()
          : beforeText
              .replace(/^.*[,;]\s*/, '')
              .replace(/\s+(?:is\s+)?(?:filed|annexed|marked|enclosed|herewith|as).*$/i, '')
              .trim();
        if (!desc || desc.length < 4) {
          desc = `Document marked as Annexure ${code}`;
        } else {
          desc = desc.charAt(0).toUpperCase() + desc.slice(1);
        }

        const dateBeforeMatch = beforeText.match(/\b(\d{1,2}[./-]\d{1,2}[./-]\d{2,4})\b/g);
        const anxDate =
          (dateBeforeMatch && dateBeforeMatch[dateBeforeMatch.length - 1]) || primaryDate;

        nextAnnexures.push({
          id: `anx-auto-${code.replace(/[^A-Z0-9]/g, '')}-${nextAnnexures.length + 1}`,
          label: `Annexure ${code}`,
          description: desc.slice(0, 140),
          date: anxDate,
          pages: '',
          isOriginal: /\boriginal\b/i.test(cleanSeg),
          includeSeparatorSheet: true,
        });
        addedAnnexuresCount++;
      }
    }

    if (primaryDate) {
      const evSummary = cleanSeg.slice(0, 220);
      const evKey = `${primaryDate.toLowerCase()}|${evSummary.toLowerCase().slice(0, 48)}`;
      if (!seenEventKeys.has(evKey)) {
        seenEventKeys.add(evKey);
        nextEvents.push({
          id: `ev-auto-${nextEvents.length + 1}-${primaryDate.replace(/[^0-9]/g, '')}`,
          date: primaryDate,
          particulars: evSummary,
        });
        addedEventsCount++;
      }
    }
  }

  nextEvents.sort((a, b) => {
    const ta = parseDateTimestamp(a.date);
    const tb = parseDateTimestamp(b.date);
    if (ta !== null && tb !== null) return ta - tb;
    if (ta !== null) return -1;
    if (tb !== null) return 1;
    return 0;
  });

  return {
    annexures: nextAnnexures,
    chronologyEvents: nextEvents,
    addedAnnexuresCount,
    addedEventsCount,
  };
}

export function isCourtTitleHeadingText(rawText: string): boolean {
  const clean = (rawText || '').replace(/\s+/g, ' ').trim();
  if (!clean || clean.length > 160) return false;
  if (/\b(?:held|observed|filed|preferred|granted|dismissed|submitted|rejected|ordered|decided|directed)\b/i.test(clean)) {
    return false;
  }
  return /^(?:IN\s+THE\s+)?(?:HON['’]?BLE\s+)?(?:HIGH\s+COURT|SUPREME\s+COURT)(?:\s+(?:OF|AT)\b|$)|^HIGH\s+COURT(?:\s+(?:OF|AT|JUDICATURE)\b)?|^IN\s+THE\s+(?:COURT\s+OF|FAMILY\s+COURT|COMMERCIAL\s+COURT|SESSIONS\s+COURT|PRINCIPAL\s+BENCH)\b|^BEFORE\s+THE\s+(?:HON['’]?BLE\s+)?(?:HIGH\s+COURT|SUPREME\s+COURT|COURT\s+OF|TRIBUNAL|MOTOR\s+ACCIDENT)\b/i.test(
    clean
  );
}

export function parseCourtHeadingLines(courtName: string): {
  mainCourt: string;
  benchLine: string;
} {
  const trimmed = (courtName || '').trim();
  if (/high court of madhya pradesh/i.test(trimmed)) {
    let bench = 'AT JABALPUR';
    if (/indore/i.test(trimmed)) bench = 'AT INDORE';
    else if (/gwalior/i.test(trimmed)) bench = 'AT GWALIOR';
    return {
      mainCourt: 'IN THE HIGH COURT OF MADHYA PRADESH',
      benchLine: bench,
    };
  }
  return {
    mainCourt: `IN THE ${trimmed.toUpperCase() || 'HON\'BLE COURT'}`,
    benchLine: '',
  };
}

export function buildCommonCourtHeadingHtml(matter: CaseMatter): string {
  const { mainCourt, benchLine } = parseCourtHeadingLines(matter.court);
  const caseCode = inferCaseCodePrefix(matter);
  const caseLine = matter.caseNumber.trim()
    ? escapeHtml(matter.caseNumber.trim().toUpperCase())
    : `${escapeHtml(caseCode)} NO. ________ OF ${new Date().getFullYear()}`;

  if (matter.draftingMode === 'pending_application') {
    const iaLine =
      matter.pendingAppConfig?.iaNumber?.trim().toUpperCase() ||
      `I.A. NO. ________ OF ${new Date().getFullYear()}`;
    return [
      `<p data-court-title="true" style="text-align: center; margin-bottom: 2pt;"><b>${escapeHtml(mainCourt)}</b></p>`,
      benchLine
        ? `<p style="text-align: center; margin-bottom: 4pt;"><b>${escapeHtml(benchLine)}</b></p>`
        : '',
      `<p style="text-align: center; margin-bottom: 2pt;"><b>${escapeHtml(iaLine)}</b></p>`,
      `<p style="text-align: center; margin-bottom: 2pt;"><b>IN</b></p>`,
      `<p style="text-align: center; margin-bottom: 8pt;"><b>${caseLine}</b></p>`,
    ]
      .filter(Boolean)
      .join('');
  }

  return [
    `<p data-court-title="true" style="text-align: center; margin-bottom: 2pt;"><b>${escapeHtml(mainCourt)}</b></p>`,
    benchLine
      ? `<p style="text-align: center; margin-bottom: 4pt;"><b>${escapeHtml(benchLine)}</b></p>`
      : '',
    `<p style="text-align: center; margin-bottom: 8pt;"><b>${caseLine}</b></p>`,
  ]
    .filter(Boolean)
    .join('');
}

function formatCollectiveSideLine(members: PartyMember[]): string {
  const first = (members[0]?.name || '[PARTY NAME REQUIRED]').trim().toUpperCase();
  if (members.length <= 1) return first;
  if (members.length === 2) return `${first} AND ANOTHER`;
  return `${first} AND OTHERS`;
}

export function buildStandardCauseTitleHtml(matter: CaseMatter): string {
  const { petitioners, respondents } = getNormalizedParties(matter);
  const labels = inferSideLabels(matter);

  const petLine = formatCollectiveSideLine(petitioners);
  const petDesignation =
    petitioners.length > 1 ? labels.petitionerPlural : labels.petitionerSingular;

  const respLine = formatCollectiveSideLine(respondents);
  const respDesignation =
    respondents.length > 1 ? labels.respondentPlural : labels.respondentSingular;

  return `
<table data-border="none" style="width: 100%; border-collapse: collapse; border-style: none; margin: 6pt 0 10pt 0;">
  <tbody>
    <tr>
      <td style="width: 68%; padding: 3pt 4pt 3pt 0; vertical-align: top; text-align: left;"><b>${escapeHtml(petLine)}</b></td>
      <td style="width: 32%; padding: 3pt 0 3pt 4pt; vertical-align: bottom; text-align: right;"><b>...${escapeHtml(petDesignation)}</b></td>
    </tr>
    <tr>
      <td colspan="2" style="padding: 6pt 0; text-align: center;"><b>VERSUS</b></td>
    </tr>
    <tr>
      <td style="width: 68%; padding: 3pt 4pt 3pt 0; vertical-align: top; text-align: left;"><b>${escapeHtml(respLine)}</b></td>
      <td style="width: 32%; padding: 3pt 0 3pt 4pt; vertical-align: bottom; text-align: right;"><b>...${escapeHtml(respDesignation)}</b></td>
    </tr>
  </tbody>
</table>`.trim();
}

function formatDetailedPartyMemberText(
  member: PartyMember,
  index: number,
  totalCount: number,
  side: 'petitioner' | 'respondent'
): string {
  const prefix = totalCount > 1 ? `${index + 1}. ` : '';
  const name = (member.name || `[${side.toUpperCase()} NAME REQUIRED]`).trim().toUpperCase();

  if (member.isInstitutional) {
    const parts: string[] = [name];
    if (member.designation?.trim()) {
      parts.push(`THROUGH ${member.designation.trim().toUpperCase()}`);
    }
    if (member.address?.trim()) {
      parts.push(member.address.trim().toUpperCase());
    } else if (!member.designation?.trim()) {
      parts.push('[INSTITUTIONAL / OFFICIAL ADDRESS]');
    }
    return `${prefix}${parts.join(', ')}.`;
  }

  const segments: string[] = [name];
  if (member.relationName?.trim()) {
    segments.push(`${member.relationType || 'S/o'} ${member.relationName.trim().toUpperCase()}`);
  } else if (side === 'petitioner') {
    segments.push(`${member.relationType || 'S/o'} [FATHER'S / HUSBAND'S NAME]`);
  }

  if (member.age?.trim()) {
    segments.push(`AGED ABOUT ${member.age.trim().toUpperCase()} YEARS`);
  } else if (side === 'petitioner') {
    segments.push('AGED ABOUT [AGE] YEARS');
  }

  if (member.occupation?.trim()) {
    segments.push(`OCCUPATION ${member.occupation.trim().toUpperCase()}`);
  } else if (side === 'petitioner') {
    segments.push('OCCUPATION [OCCUPATION]');
  }

  if (member.address?.trim()) {
    segments.push(`R/O ${member.address.trim().toUpperCase()}`);
  } else {
    segments.push('R/O [COMPLETE RESIDENTIAL ADDRESS]');
  }

  if (member.custodyOrStatus?.trim()) {
    segments.push(`(${member.custodyOrStatus.trim().toUpperCase()})`);
  }

  return `${prefix}${segments.join(', ')}.`;
}

export function buildElaborateCauseTitleHtml(matter: CaseMatter): string {
  const { petitioners, respondents } = getNormalizedParties(matter);
  const labels = inferSideLabels(matter);

  const petDesignation =
    petitioners.length > 1 ? labels.petitionerPlural : labels.petitionerSingular;
  const respDesignation =
    respondents.length > 1 ? labels.respondentPlural : labels.respondentSingular;

  const petBlocks = petitioners
    .map((p, idx) =>
      `<p style="text-align: justify; margin-bottom: 4pt;">${escapeHtml(
        formatDetailedPartyMemberText(p, idx, petitioners.length, 'petitioner')
      )}</p>`
    )
    .join('');

  const respBlocks = respondents
    .map((r, idx) =>
      `<p style="text-align: justify; margin-bottom: 4pt;">${escapeHtml(
        formatDetailedPartyMemberText(r, idx, respondents.length, 'respondent')
      )}</p>`
    )
    .join('');

  return `
<p style="text-align: left; margin-bottom: 4pt;"><b>BETWEEN:</b></p>
<table data-border="none" style="width: 100%; border-collapse: collapse; border-style: none; margin: 4pt 0 10pt 0;">
  <tbody>
    <tr>
      <td style="width: 72%; padding: 3pt 6pt 3pt 0; vertical-align: top; text-align: justify;">${petBlocks}</td>
      <td style="width: 28%; padding: 3pt 0 3pt 6pt; vertical-align: bottom; text-align: right;"><b>...${escapeHtml(petDesignation)}</b></td>
    </tr>
    <tr>
      <td colspan="2" style="padding: 8pt 0; text-align: center;"><b>VERSUS</b></td>
    </tr>
    <tr>
      <td style="width: 72%; padding: 3pt 6pt 3pt 0; vertical-align: top; text-align: justify;">${respBlocks}</td>
      <td style="width: 28%; padding: 3pt 0 3pt 6pt; vertical-align: bottom; text-align: right;"><b>...${escapeHtml(respDesignation)}</b></td>
    </tr>
  </tbody>
</table>`.trim();
}

export function buildIndexHtml(
  matter: CaseMatter,
  entries: CompiledIndexEntry[]
): string {
  const heading = buildCommonCourtHeadingHtml(matter);
  const cause = buildStandardCauseTitleHtml(matter);

  const rowsHtml =
    entries.length > 0
      ? entries
          .map(
            (e) => `
    <tr>
      <td style="padding: 5pt 6pt; text-align: center;">${e.sNo}.</td>
      <td style="padding: 5pt 6pt; text-align: left;">${escapeHtml(e.particulars)}</td>
      <td style="padding: 5pt 6pt; text-align: center;">${escapeHtml(e.pageLabel)}</td>
    </tr>`
          )
          .join('')
      : `
    <tr>
      <td style="padding: 5pt 6pt; text-align: center;">1.</td>
      <td style="padding: 5pt 6pt; text-align: left;">Memo of Petition</td>
      <td style="padding: 5pt 6pt; text-align: center;">—</td>
    </tr>`;

  return `
${heading}
${cause}
<p style="text-align: center; margin: 10pt 0 8pt 0;"><b><u>INDEX</u></b></p>
<table border="1" style="width: 100%; border-collapse: collapse; margin: 6pt 0 12pt 0;">
  <thead>
    <tr>
      <th style="width: 12%; padding: 6pt; text-align: center;">S. No.</th>
      <th style="width: 66%; padding: 6pt; text-align: left;">Particulars</th>
      <th style="width: 22%; padding: 6pt; text-align: center;">Page No.</th>
    </tr>
  </thead>
  <tbody>
    ${rowsHtml}
  </tbody>
</table>`.trim();
}

export function buildChronologyHtml(matter: CaseMatter): string {
  const heading = buildCommonCourtHeadingHtml(matter);
  const cause = buildStandardCauseTitleHtml(matter);
  const events = getNormalizedChronologyEvents(matter);

  const rowsHtml =
    events.length > 0
      ? events
          .map(
            (ev) => `
    <tr>
      <td style="padding: 5pt 6pt; text-align: left; vertical-align: top;"><b>${escapeHtml(
        ev.date || '[DATE]'
      )}</b></td>
      <td style="padding: 5pt 6pt; text-align: justify; vertical-align: top;">${escapeHtml(
        ev.particulars || '[EVENT DETAILS REQUIRED]'
      )}</td>
    </tr>`
          )
          .join('')
      : `
    <tr>
      <td style="padding: 5pt 6pt; text-align: left;">[DATE]</td>
      <td style="padding: 5pt 6pt; text-align: left;">[ENTER CHRONOLOGICAL EVENTS AND DATES IN DRAFTING STUDIO]</td>
    </tr>`;

  return `
${heading}
${cause}
<p style="text-align: center; margin: 10pt 0 8pt 0;"><b><u>CHRONOLOGY OF EVENTS / LIST OF DATES AND EVENTS</u></b></p>
<table border="1" style="width: 100%; border-collapse: collapse; margin: 6pt 0 12pt 0;">
  <thead>
    <tr>
      <th style="width: 26%; padding: 6pt; text-align: left;">Date</th>
      <th style="width: 74%; padding: 6pt; text-align: left;">Particulars / Events</th>
    </tr>
  </thead>
  <tbody>
    ${rowsHtml}
  </tbody>
</table>`.trim();
}

function getSignoffPlace(matter: CaseMatter, settings: SecuritySettings): string {
  if (matter.court.includes('Jabalpur')) return 'Jabalpur';
  if (matter.court.includes('Indore')) return 'Indore';
  if (matter.court.includes('Gwalior')) return 'Gwalior';
  return settings.chamberLocation || 'Madhya Pradesh';
}

export function buildMemoOfPetitionHtml(
  matter: CaseMatter,
  settings: SecuritySettings,
  aiSections?: {
    briefOfCaseSection?: string;
    factsSection?: string;
    groundsSection?: string;
    interimReliefSection?: string;
    prayerSection?: string;
  }
): string {
  const heading = buildCommonCourtHeadingHtml(matter);
  const elaborateCause = buildElaborateCauseTitleHtml(matter);
  const labels = inferSideLabels(matter);
  const { petitioners } = getNormalizedParties(matter);
  const petLabel = petitioners.length > 1 ? labels.petitionerPlural : labels.petitionerSingular;
  const lowerProc = `${matter.proceedingTypeId} ${matter.proceedingName}`.toLowerCase();
  const isBail = lowerProc.includes('bail');
  const isWrit = lowerProc.includes('writ') || lowerProc.includes('226') || lowerProc.includes('227');

  const petitionTitle = `${matter.proceedingName.toUpperCase()} UNDER ${
    matter.statutoryProvisions.trim()
      ? matter.statutoryProvisions.trim().toUpperCase()
      : '[STATUTORY PROVISION REQUIRED]'
  }`;

  const briefRaw = matter.includeBriefOfCase
    ? (aiSections?.briefOfCaseSection ?? matter.briefOfCase ?? '').trim()
    : '';
  const briefParas = briefRaw
    ? briefRaw.split('\n').map((l) => l.trim()).filter(Boolean)
    : [];
  const briefBlock =
    briefParas.length > 0
      ? `<p style="text-align: left; margin-top: 8pt;"><b><u>BRIEF OF THE CASE:</u></b></p>${briefParas
          .map((p) => `<p style="text-align: justify; text-indent: 24pt;">${escapeHtml(p)}</p>`)
          .join('')}`
      : '';

  const factsRaw = (aiSections?.factsSection ?? matter.facts).trim();
  const groundsRaw = (aiSections?.groundsSection ?? matter.grounds).trim();
  const interimRaw = (aiSections?.interimReliefSection ?? matter.interimRelief ?? '').trim();
  const prayerRaw = (aiSections?.prayerSection ?? matter.prayer).trim();

  const factLines = factsRaw ? factsRaw.split('\n').map((l) => l.trim()).filter(Boolean) : [];
  const factsHtml =
    factLines.length > 0
      ? factLines
          .map((line, i) => {
            const clean = line.replace(/^\d+[\.)]\s*/, '');
            return `<p style="text-align: justify; text-indent: 24pt;">${i + 1}. ${escapeHtml(clean)}</p>`;
          })
          .join('')
      : `<p style="text-align: justify;">1. [FACTS OF THE CASE REQUIRED — ENTER BRIEF FACTS]</p>`;

  const groundLines = groundsRaw ? groundsRaw.split('\n').map((l) => l.trim()).filter(Boolean) : [];
  const groundsHtml =
    groundLines.length > 0
      ? groundLines
          .map((line, i) => {
            const clean = line.replace(/^(\(?[A-Z]\)|[A-Z]\.|\d+\.)\s*/, '');
            const letter = String.fromCharCode(65 + (i % 26));
            return `<p style="text-align: justify; text-indent: 24pt;"><b>(${letter})</b> ${escapeHtml(clean)}</p>`;
          })
          .join('')
      : `<p style="text-align: justify;">(A) [LEGAL GROUNDS REQUIRED]</p>`;

  const crimeBlock =
    isBail || matter.policeStationCrimeNo.trim()
      ? `<p style="text-align: center; margin: 4pt 0 8pt 0;">(Arising out of Crime / FIR No. ${escapeHtml(
          matter.policeStationCrimeNo.trim() || '[POLICE STATION & CRIME NO. REQUIRED]'
        )})</p>`
      : '';

  const interimBlock =
    interimRaw || isWrit
      ? `<p style="text-align: left; margin-top: 10pt;"><b><u>INTERIM RELIEF SOUGHT:</u></b></p>
         <p style="text-align: justify; text-indent: 24pt;">${escapeHtml(
           interimRaw || '[SPECIFY INTERIM RELIEF SOUGHT, IF ANY]'
         )}</p>`
      : '';

  const bailDeclarationBlock = isBail
    ? `<p style="text-align: justify; text-indent: 24pt;">That the ${petLabel.toLowerCase()} submits that no similar bail application on identical facts is pending before the Hon'ble Supreme Court of India, unless expressly stated herein.</p>`
    : '';

  const prayerHtml = prayerRaw
    ? prayerRaw
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => `<p style="text-align: justify; text-indent: 24pt;">${escapeHtml(l)}</p>`)
        .join('')
    : `<p style="text-align: justify; text-indent: 24pt;">It is, therefore, most humbly prayed that this Hon'ble Court may be pleased to allow this petition and grant such relief as may be deemed fit and proper in the interest of justice.</p>`;

  const place = getSignoffPlace(matter, settings);
  const todayStr = new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

  return `
${heading}
${elaborateCause}
<p style="text-align: center; margin: 8pt 0 4pt 0;"><b><u>${escapeHtml(petitionTitle)}</u></b></p>
${crimeBlock}
<p style="text-align: justify;">MOST RESPECTFULLY SHOWETH:</p>
${briefBlock}
<p style="text-align: left; margin-top: 8pt;"><b><u>BRIEF FACTS OF THE CASE:</u></b></p>
${factsHtml}
<p style="text-align: left; margin-top: 10pt;"><b><u>GROUNDS:</u></b></p>
${groundsHtml}
${bailDeclarationBlock}
${interimBlock}
<p style="text-align: left; margin-top: 10pt;"><b><u>PRAYER:</u></b></p>
${prayerHtml}
<table data-border="none" style="width: 100%; border-collapse: collapse; border-style: none; margin-top: 20pt;">
  <tbody>
    <tr>
      <td style="width: 55%; vertical-align: bottom; text-align: left;">
        Place: ${escapeHtml(place)}<br>
        Date: ${escapeHtml(todayStr)}
      </td>
      <td style="width: 45%; vertical-align: bottom; text-align: right;">
        <b>COUNSEL FOR THE ${escapeHtml(petLabel)}</b><br>
        (${escapeHtml(settings.advocateName)})
      </td>
    </tr>
  </tbody>
</table>`.trim();
}

export function buildPendingApplicationHtml(
  matter: CaseMatter,
  settings: SecuritySettings,
  aiSections?: {
    briefOfCaseSection?: string;
    factsSection?: string;
    groundsSection?: string;
    interimReliefSection?: string;
    prayerSection?: string;
  }
): string {
  const heading = buildCommonCourtHeadingHtml(matter);
  const standardCause = buildStandardCauseTitleHtml(matter);
  const labels = inferSideLabels(matter);
  const { petitioners, respondents } = getNormalizedParties(matter);
  const cfg = matter.pendingAppConfig;
  const onRespondentSide = cfg?.applicantOnSide === 'respondent';
  const sideLabel = onRespondentSide
    ? respondents.length > 1
      ? labels.respondentPlural
      : labels.respondentSingular
    : petitioners.length > 1
      ? labels.petitionerPlural
      : labels.petitionerSingular;

  const appTitle =
    cfg?.applicationTitle?.trim().toUpperCase() ||
    'APPLICATION FOR APPROPRIATE DIRECTIONS';
  const appProvision = cfg?.applicationProvision?.trim()
    ? `(${cfg.applicationProvision.trim().toUpperCase()})`
    : '';

  const briefRaw = matter.includeBriefOfCase
    ? (aiSections?.briefOfCaseSection ?? matter.briefOfCase ?? '').trim()
    : '';
  const briefParas = briefRaw
    ? briefRaw.split('\n').map((l) => l.trim()).filter(Boolean)
    : [];
  const briefBlock =
    briefParas.length > 0
      ? `<p style="text-align: left; margin-top: 8pt;"><b><u>BRIEF OF THE CASE:</u></b></p>${briefParas
          .map((p) => `<p style="text-align: justify; text-indent: 24pt;">${escapeHtml(p)}</p>`)
          .join('')}`
      : '';

  const factsRaw = (aiSections?.factsSection ?? matter.facts).trim();
  const groundsRaw = (aiSections?.groundsSection ?? matter.grounds).trim();
  const prayerRaw = (aiSections?.prayerSection ?? matter.prayer).trim();

  const factLines = factsRaw ? factsRaw.split('\n').map((l) => l.trim()).filter(Boolean) : [];
  const factsHtml =
    factLines.length > 0
      ? factLines
          .map((line, i) => {
            const clean = line.replace(/^\d+[\.)]\s*/, '');
            return `<p style="text-align: justify; text-indent: 24pt;">${i + 1}. ${escapeHtml(clean)}</p>`;
          })
          .join('')
      : `<p style="text-align: justify; text-indent: 24pt;">1. That the accompanying main case is pending consideration before this Hon'ble Court.</p><p style="text-align: justify; text-indent: 24pt;">2. [ENTER SPECIFIC REASONS / FACTS NECESSITATING THIS APPLICATION]</p>`;

  const groundLines = groundsRaw ? groundsRaw.split('\n').map((l) => l.trim()).filter(Boolean) : [];
  const groundsHtml =
    groundLines.length > 0
      ? `<p style="text-align: left; margin-top: 8pt;"><b><u>GROUNDS:</u></b></p>${groundLines
          .map((line, i) => {
            const clean = line.replace(/^(\(?[A-Z]\)|[A-Z]\.|\d+\.)\s*/, '');
            const letter = String.fromCharCode(65 + (i % 26));
            return `<p style="text-align: justify; text-indent: 24pt;"><b>(${letter})</b> ${escapeHtml(clean)}</p>`;
          })
          .join('')}`
      : '';

  const prayerHtml = prayerRaw
    ? prayerRaw
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => `<p style="text-align: justify; text-indent: 24pt;">${escapeHtml(l)}</p>`)
        .join('')
    : `<p style="text-align: justify; text-indent: 24pt;">It is, therefore, most humbly prayed that this Hon'ble Court may be pleased to allow this application and grant the relief sought hereinabove, in the interest of justice.</p>`;

  const place = getSignoffPlace(matter, settings);
  const todayStr = new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

  return `
${heading}
<p style="text-align: left; margin-bottom: 2pt;"><b>IN THE MATTER OF:</b></p>
${standardCause}
<p style="text-align: center; margin: 10pt 0 2pt 0;"><b><u>${escapeHtml(appTitle)}</u></b></p>
${
  appProvision
    ? `<p style="text-align: center; margin: 0 0 8pt 0;"><b>${escapeHtml(appProvision)}</b></p>`
    : '<p style="margin-bottom: 6pt;"></p>'
}
<p style="text-align: justify;">MOST RESPECTFULLY SHOWETH:</p>
${briefBlock}
${factsHtml}
${groundsHtml}
<p style="text-align: left; margin-top: 10pt;"><b><u>PRAYER:</u></b></p>
${prayerHtml}
<table data-border="none" style="width: 100%; border-collapse: collapse; border-style: none; margin-top: 20pt;">
  <tbody>
    <tr>
      <td style="width: 55%; vertical-align: bottom; text-align: left;">
        Place: ${escapeHtml(place)}<br>
        Date: ${escapeHtml(todayStr)}
      </td>
      <td style="width: 45%; vertical-align: bottom; text-align: right;">
        <b>COUNSEL FOR THE ${escapeHtml(sideLabel)} / APPLICANT</b><br>
        (${escapeHtml(settings.advocateName)})
      </td>
    </tr>
  </tbody>
</table>`.trim();
}

export function buildStandaloneAffidavitHtml(
  matter: CaseMatter,
  settings: SecuritySettings
): string {
  const cfg = matter.standaloneAffidavitConfig;
  const { petitioners, respondents } = getNormalizedParties(matter);
  const includeHeading = cfg?.includeCourtHeading !== false;
  const heading = includeHeading ? buildCommonCourtHeadingHtml(matter) : '';
  const cause = includeHeading ? buildStandardCauseTitleHtml(matter) : '';

  let deponent: PartyMember | undefined;
  if (cfg?.deponentSide === 'custom' && cfg.customDeponent) {
    deponent = cfg.customDeponent;
  } else if (cfg?.deponentSide === 'respondent') {
    deponent = respondents[cfg.deponentIndex || 0] || respondents[0];
  } else {
    deponent = petitioners[cfg?.deponentIndex || 0] || petitioners[0];
  }

  const depName = deponent?.name?.trim() || '[DEPONENT FULL NAME]';
  const depRel = deponent?.relationName?.trim()
    ? `${deponent.relationType || 'S/o'} ${deponent.relationName.trim()}`
    : `${deponent?.relationType || 'S/o'} [FATHER'S / HUSBAND'S NAME]`;
  const depAge = deponent?.age?.trim() || '[AGE]';
  const depOcc = deponent?.occupation?.trim() || '[OCCUPATION]';
  const depAddr = deponent?.address?.trim() || '[COMPLETE RESIDENTIAL ADDRESS]';

  const affidavitTitle = cfg?.affidavitTitle?.trim().toUpperCase() || 'AFFIDAVIT';

  const customParas = (cfg?.paragraphs || []).map((p) => p.trim()).filter(Boolean);
  const fallbackFactParas = matter.facts
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const effectiveParas = customParas.length > 0 ? customParas : fallbackFactParas;

  const bodyParasHtml =
    effectiveParas.length > 0
      ? effectiveParas
          .map((line, idx) => {
            const clean = line.replace(/^\d+[\.)]\s*/, '');
            return `<p style="text-align: justify; text-indent: 24pt;">${idx + 1}. ${escapeHtml(clean)}</p>`;
          })
          .join('')
      : `<p style="text-align: justify; text-indent: 24pt;">1. That I am the deponent named above and am well conversant with the facts and circumstances deposed herein, hence competent to swear this affidavit.</p>
         <p style="text-align: justify; text-indent: 24pt;">2. [ENTER SPECIFIC STATEMENTS ON OATH IN AFFIDAVIT PARAGRAPHS]</p>`;

  const totalParas = Math.max(1, effectiveParas.length);
  const personalRange = cfg?.personalKnowledgeParas?.trim() || `1 to ${totalParas}`;
  const recordRange = cfg?.recordKnowledgeParas?.trim();
  const legalRange = cfg?.legalAdviceParas?.trim();

  const verificationParts: string[] = [
    `paragraphs ${personalRange} of this affidavit are true and correct to my personal knowledge and belief`,
  ];
  if (recordRange) {
    verificationParts.push(
      `paragraphs ${recordRange} are true on the basis of official/court records believed to be true`
    );
  }
  if (legalRange) {
    verificationParts.push(
      `paragraphs ${legalRange} are legal submissions made on legal advice believed to be true`
    );
  }

  const place = getSignoffPlace(matter, settings);
  const todayStr = new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

  return `
${heading}
${cause}
<p style="text-align: center; margin: 10pt 0 8pt 0;"><b><u>${escapeHtml(affidavitTitle)}</u></b></p>
<p style="text-align: justify; text-indent: 24pt;">I, <b>${escapeHtml(depName)}</b>, ${escapeHtml(
    depRel
  )}, aged about ${escapeHtml(depAge)} years, Occupation ${escapeHtml(
    depOcc
  )}, R/o ${escapeHtml(depAddr)}, do hereby solemnly affirm and state on oath as under:-</p>
${bodyParasHtml}
<p style="text-align: right; margin: 16pt 0 12pt 0;"><b>DEPONENT</b></p>
<p style="text-align: center; margin: 8pt 0 6pt 0;"><b><u>VERIFICATION</u></b></p>
<p style="text-align: justify; text-indent: 24pt;">I, <b>${escapeHtml(
    depName
  )}</b>, the above named deponent, do hereby verify that the contents of ${escapeHtml(
    verificationParts.join('; ')
  )}, and nothing material has been concealed therefrom.</p>
<p style="text-align: justify;">Verified at ${escapeHtml(place)} on this ___ day of __________, ${new Date().getFullYear()}.</p>
<table data-border="none" style="width: 100%; border-collapse: collapse; border-style: none; margin-top: 20pt;">
  <tbody>
    <tr>
      <td style="width: 55%; vertical-align: bottom; text-align: left;">
        Place: ${escapeHtml(place)}<br>
        Date: ${escapeHtml(todayStr)}<br><br>
        <b>Identified by:</b><br>
        (${escapeHtml(settings.advocateName)}, Advocate)
      </td>
      <td style="width: 45%; vertical-align: bottom; text-align: right;">
        <b>DEPONENT</b><br><br>
        <b>Solemnly affirmed before me</b><br>
        OATH COMMISSIONER / NOTARY
      </td>
    </tr>
  </tbody>
</table>`.trim();
}

export function buildAffidavitHtml(
  matter: CaseMatter,
  settings: SecuritySettings
): string {
  if (matter.draftingMode === 'standalone_affidavit') {
    return buildStandaloneAffidavitHtml(matter, settings);
  }

  const heading = buildCommonCourtHeadingHtml(matter);
  const cause = buildStandardCauseTitleHtml(matter);
  const { petitioners, respondents } = getNormalizedParties(matter);
  const isPendingResp =
    matter.draftingMode === 'pending_application' &&
    matter.pendingAppConfig?.applicantOnSide === 'respondent';
  const deponent = isPendingResp
    ? respondents.find((r) => !r.isInstitutional) || respondents[0]
    : petitioners[0];
  const labels = inferSideLabels(matter);

  const depName = deponent?.name?.trim() || '[DEPONENT FULL NAME]';
  const depRel = deponent?.relationName?.trim()
    ? `${deponent.relationType || 'S/o'} ${deponent.relationName.trim()}`
    : `${deponent?.relationType || 'S/o'} [FATHER'S / HUSBAND'S NAME]`;
  const depAge = deponent?.age?.trim() || '[AGE]';
  const depOcc = deponent?.occupation?.trim() || '[OCCUPATION]';
  const depAddr = deponent?.address?.trim() || '[COMPLETE RESIDENTIAL ADDRESS]';

  const factLines = matter.facts.split('\n').map((l) => l.trim()).filter(Boolean);
  const groundLines = matter.grounds.split('\n').map((l) => l.trim()).filter(Boolean);
  const factCount = Math.max(1, factLines.length);

  const proceedingRef =
    matter.draftingMode === 'pending_application'
      ? `accompanying ${matter.pendingAppConfig?.applicationTitle || 'Interlocutory Application'} (${
          matter.pendingAppConfig?.iaNumber || 'I.A.'
        })`
      : `accompanying ${matter.proceedingName}`;

  const personalFactClause =
    factLines.length > 0
      ? `That the statements of fact contained in paragraphs 1 to ${factCount} of the ${proceedingRef} have been read over and explained to me in my vernacular language, and the same are true and correct to my personal knowledge and belief, and partly derived from the case records which I believe to be true.`
      : `That the factual statements set out in the ${proceedingRef} are true to my personal knowledge and belief, and matters of record are derived from official documents believed to be true.`;

  const legalDistinctionClause =
    groundLines.length > 0
      ? `That the legal grounds and submissions urged in Grounds (A) onwards of the ${proceedingRef} are legal submissions advised by my counsel and believed by me to be true and legally tenable.`
      : `That any legal submissions stated in the ${proceedingRef} are made on legal advice believed to be true.`;

  const annexureClause =
    matter.annexures.length > 0
      ? `That the documents annexed with the ${
          matter.draftingMode === 'pending_application' ? 'application' : 'petition'
        } as ${matter.annexures
          .map((a) => a.label)
          .join(', ')} are true/photocopy/certified copies of their respective originals.`
      : `That no document annexed hereto is fabricated or suppressed.`;

  const place = getSignoffPlace(matter, settings);
  const todayStr = new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

  const deponentRoleDesc = isPendingResp
    ? labels.respondentSingular.toLowerCase()
    : labels.petitionerSingular.toLowerCase();

  return `
${heading}
${cause}
<p style="text-align: center; margin: 10pt 0 8pt 0;"><b><u>AFFIDAVIT</u></b></p>
<p style="text-align: justify; text-indent: 24pt;">I, <b>${escapeHtml(depName)}</b>, ${escapeHtml(
    depRel
  )}, aged about ${escapeHtml(depAge)} years, Occupation ${escapeHtml(
    depOcc
  )}, R/o ${escapeHtml(depAddr)}, do hereby solemnly affirm and state on oath as under:-</p>
<p style="text-align: justify; text-indent: 24pt;">1. That I am the ${escapeHtml(
    deponentRoleDesc
  )} in the ${escapeHtml(
    proceedingRef
  )} and am well conversant with the facts and circumstances of the present case, hence competent to swear this affidavit.</p>
<p style="text-align: justify; text-indent: 24pt;">2. ${escapeHtml(personalFactClause)}</p>
<p style="text-align: justify; text-indent: 24pt;">3. ${escapeHtml(legalDistinctionClause)}</p>
<p style="text-align: justify; text-indent: 24pt;">4. ${escapeHtml(annexureClause)}</p>
<p style="text-align: right; margin: 16pt 0 12pt 0;"><b>DEPONENT</b></p>
<p style="text-align: center; margin: 8pt 0 6pt 0;"><b><u>VERIFICATION</u></b></p>
<p style="text-align: justify; text-indent: 24pt;">I, <b>${escapeHtml(
    depName
  )}</b>, the above named deponent, do hereby verify that the contents of paragraphs 1 to 4 of this affidavit are true and correct to my personal knowledge and record-based information, and nothing material has been concealed therefrom.</p>
<p style="text-align: justify;">Verified at ${escapeHtml(place)} on this ___ day of __________, ${new Date().getFullYear()}.</p>
<table data-border="none" style="width: 100%; border-collapse: collapse; border-style: none; margin-top: 20pt;">
  <tbody>
    <tr>
      <td style="width: 55%; vertical-align: bottom; text-align: left;">
        Place: ${escapeHtml(place)}<br>
        Date: ${escapeHtml(todayStr)}<br><br>
        <b>Identified by:</b><br>
        (${escapeHtml(settings.advocateName)}, Advocate)
      </td>
      <td style="width: 45%; vertical-align: bottom; text-align: right;">
        <b>DEPONENT</b><br><br>
        <b>Solemnly affirmed before me</b><br>
        OATH COMMISSIONER / NOTARY
      </td>
    </tr>
  </tbody>
</table>`.trim();
}

export function buildListOfDocumentsHtml(
  matter: CaseMatter,
  entries: CompiledAnnexurePageEntry[]
): string {
  const heading = buildCommonCourtHeadingHtml(matter);
  const cause = buildStandardCauseTitleHtml(matter);

  const rowsHtml =
    entries.length > 0
      ? entries
          .map(
            (e) => `
    <tr>
      <td style="padding: 5pt 6pt; text-align: center;">${e.sNo}.</td>
      <td style="padding: 5pt 6pt; text-align: center;"><b>${escapeHtml(e.annexureNo)}</b></td>
      <td style="padding: 5pt 6pt; text-align: left;">${escapeHtml(e.description)}</td>
      <td style="padding: 5pt 6pt; text-align: center;">${escapeHtml(e.date || '—')}</td>
      <td style="padding: 5pt 6pt; text-align: center;">${escapeHtml(e.pageLabel)}</td>
    </tr>`
          )
          .join('')
      : `
    <tr>
      <td colspan="5" style="padding: 6pt; text-align: center;">[NO ANNEXURES ATTACHED — ADD ANNEXURES IN DRAFTING STUDIO]</td>
    </tr>`;

  return `
${heading}
${cause}
<p style="text-align: center; margin: 10pt 0 8pt 0;"><b><u>LIST OF DOCUMENTS / ANNEXURES</u></b></p>
<table border="1" style="width: 100%; border-collapse: collapse; margin: 6pt 0 12pt 0;">
  <thead>
    <tr>
      <th style="width: 9%; padding: 6pt; text-align: center;">S. No.</th>
      <th style="width: 19%; padding: 6pt; text-align: center;">Annexure No.</th>
      <th style="width: 42%; padding: 6pt; text-align: left;">Particulars of Document</th>
      <th style="width: 15%; padding: 6pt; text-align: center;">Date</th>
      <th style="width: 15%; padding: 6pt; text-align: center;">Page No.</th>
    </tr>
  </thead>
  <tbody>
    ${rowsHtml}
  </tbody>
</table>`.trim();
}

export function buildAnnexureSeparatorHtml(annexure: AnnexureItem): string {
  return `
<p style="text-align: center; margin-top: 90pt; margin-bottom: 12pt;"><b><u>${escapeHtml(
    annexure.label.toUpperCase()
  )}</u></b></p>
<p style="text-align: center; margin-bottom: 8pt;">${escapeHtml(
    annexure.description || '[DOCUMENT DESCRIPTION]'
  )}</p>
${
  annexure.date?.trim()
    ? `<p style="text-align: center; margin-bottom: 8pt;">Dated: ${escapeHtml(annexure.date.trim())}</p>`
    : ''
}
${
  annexure.attachmentFileName
    ? `<p style="text-align: center; font-size: 11pt; color: #475569;">Attached File: ${escapeHtml(
        annexure.attachmentFileName
      )} (${annexure.attachmentPageCount || 1} page${
        (annexure.attachmentPageCount || 1) > 1 ? 's' : ''
      })</p>`
    : `<p style="text-align: center; font-size: 11pt; color: #9A7020;">[Attach PDF or Image document in Studio Annexures section]</p>`
}`.trim();
}

export function createStandardHighCourtStructure(
  matter?: CaseMatter,
  settings?: SecuritySettings
): DraftPartOutput[] {
  const m = matter;

  // Mode A: Standalone Affidavit (single self-contained component)
  if (m?.draftingMode === 'standalone_affidavit' && settings) {
    return [
      {
        id: 'part-affidavit',
        title: '1. Standalone Affidavit',
        role: 'affidavit',
        isOptional: false,
        enabled: true,
        startOnNewPage: false,
        htmlContent: buildStandaloneAffidavitHtml(m, settings),
      },
    ];
  }

  // Mode B: Additional / Interlocutory Application in Already Pending Case
  if (m?.draftingMode === 'pending_application' && settings) {
    const includeIdx = m.pendingAppConfig?.includeIndex ?? m.annexures.length > 0;
    const hasDocs = m.annexures.length > 0;
    const provisionalList: CompiledAnnexurePageEntry[] = m.annexures.map((a, idx) => ({
      sNo: idx + 1,
      annexureId: a.id,
      annexureNo: a.label,
      description: a.description || 'Supporting Document',
      date: a.date || '—',
      pageLabel: a.pages || 'TBD',
      startPage: 0,
      endPage: 0,
      hasAttachment: Boolean(a.attachmentBase64),
      attachmentFileName: a.attachmentFileName,
    }));
    const provisionalIndex: CompiledIndexEntry[] = [
      ...(includeIdx
        ? [{ sNo: 1, particulars: 'Index', pageLabel: '1', startPage: 1, endPage: 1, role: 'index' as const }]
        : []),
      {
        sNo: includeIdx ? 2 : 1,
        particulars: m.pendingAppConfig?.applicationTitle || 'Interlocutory Application',
        pageLabel: 'TBD',
        startPage: includeIdx ? 2 : 1,
        endPage: includeIdx ? 2 : 1,
        role: 'memo' as const,
      },
      {
        sNo: includeIdx ? 3 : 2,
        particulars: 'Affidavit in Support',
        pageLabel: 'TBD',
        startPage: 0,
        endPage: 0,
        role: 'affidavit' as const,
      },
      ...(hasDocs
        ? [
            {
              sNo: includeIdx ? 4 : 3,
              particulars: 'List of Documents / Annexures',
              pageLabel: 'TBD',
              startPage: 0,
              endPage: 0,
              role: 'list_of_documents' as const,
            },
          ]
        : []),
    ];

    return [
      {
        id: 'part-index',
        title: '1. Index',
        role: 'index',
        isOptional: true,
        enabled: includeIdx,
        startOnNewPage: false,
        htmlContent: buildIndexHtml(m, provisionalIndex),
      },
      {
        id: 'part-memo',
        title: '2. Interlocutory Application',
        role: 'memo',
        isOptional: false,
        enabled: true,
        startOnNewPage: includeIdx,
        htmlContent: buildPendingApplicationHtml(m, settings),
      },
      {
        id: 'part-affidavit',
        title: '3. Affidavit in Support',
        role: 'affidavit',
        isOptional: false,
        enabled: true,
        startOnNewPage: true,
        htmlContent: buildAffidavitHtml(m, settings),
      },
      {
        id: 'part-list-docs',
        title: '4. List of Documents',
        role: 'list_of_documents',
        isOptional: true,
        enabled: hasDocs,
        startOnNewPage: true,
        htmlContent: buildListOfDocumentsHtml(m, provisionalList),
      },
    ];
  }

  // Mode C: Standard Full New Case Petition Structure
  const includeChronology =
    m?.includeChronology ??
    (m
      ? defaultChronologyEnabledForProceeding(m.proceedingTypeId, m.proceedingName)
      : true);

  if (m && settings) {
    const provisionalList: CompiledAnnexurePageEntry[] = m.annexures.map((a, idx) => ({
      sNo: idx + 1,
      annexureId: a.id,
      annexureNo: a.label,
      description: a.description || 'Supporting Document',
      date: a.date || '—',
      pageLabel: a.pages || 'TBD',
      startPage: 0,
      endPage: 0,
      hasAttachment: Boolean(a.attachmentBase64),
      attachmentFileName: a.attachmentFileName,
    }));

    const provisionalIndex: CompiledIndexEntry[] = [
      { sNo: 1, particulars: 'Index', pageLabel: '1', startPage: 1, endPage: 1, role: 'index' },
      ...(includeChronology
        ? [
            {
              sNo: 2,
              particulars: 'Chronology of Events',
              pageLabel: 'TBD',
              startPage: 2,
              endPage: 2,
              role: 'chronology' as CompilationPartRole,
            },
          ]
        : []),
      {
        sNo: includeChronology ? 3 : 2,
        particulars: 'Memo of Petition',
        pageLabel: 'TBD',
        startPage: 3,
        endPage: 3,
        role: 'memo',
      },
      {
        sNo: includeChronology ? 4 : 3,
        particulars: 'Affidavit',
        pageLabel: 'TBD',
        startPage: 4,
        endPage: 4,
        role: 'affidavit',
      },
      {
        sNo: includeChronology ? 5 : 4,
        particulars: 'List of Documents / Annexures',
        pageLabel: 'TBD',
        startPage: 5,
        endPage: 5,
        role: 'list_of_documents',
      },
      ...provisionalList.map((a, i) => ({
        sNo: (includeChronology ? 6 : 5) + i,
        particulars: `${a.annexureNo} — ${a.description}`,
        pageLabel: 'TBD',
        startPage: 0,
        endPage: 0,
        role: 'annexure_item' as const,
        annexureId: a.annexureId,
      })),
    ];

    return [
      {
        id: 'part-index',
        title: '1. Index',
        role: 'index',
        isOptional: false,
        enabled: true,
        startOnNewPage: false,
        htmlContent: buildIndexHtml(m, provisionalIndex),
      },
      {
        id: 'part-chronology',
        title: '2. Chronology of Events',
        role: 'chronology',
        isOptional: true,
        enabled: includeChronology,
        startOnNewPage: true,
        htmlContent: buildChronologyHtml(m),
      },
      {
        id: 'part-memo',
        title: '3. Memo of Petition',
        role: 'memo',
        isOptional: false,
        enabled: true,
        startOnNewPage: true,
        htmlContent: buildMemoOfPetitionHtml(m, settings),
      },
      {
        id: 'part-affidavit',
        title: '4. Affidavit',
        role: 'affidavit',
        isOptional: false,
        enabled: true,
        startOnNewPage: true,
        htmlContent: buildAffidavitHtml(m, settings),
      },
      {
        id: 'part-list-docs',
        title: '5. List of Documents',
        role: 'list_of_documents',
        isOptional: false,
        enabled: true,
        startOnNewPage: true,
        htmlContent: buildListOfDocumentsHtml(m, provisionalList),
      },
    ];
  }

  return [
    {
      id: 'part-index',
      title: '1. Index',
      role: 'index',
      isOptional: false,
      enabled: true,
      startOnNewPage: false,
      htmlContent:
        '<p style="text-align: center;"><b>IN THE HIGH COURT OF MADHYA PRADESH</b></p><p style="text-align: center;"><b>AT JABALPUR</b></p><p style="text-align: center;"><b><u>INDEX</u></b></p><p><br></p>',
    },
    {
      id: 'part-chronology',
      title: '2. Chronology of Events',
      role: 'chronology',
      isOptional: true,
      enabled: true,
      startOnNewPage: true,
      htmlContent:
        '<p style="text-align: center;"><b><u>CHRONOLOGY OF EVENTS</u></b></p><p><br></p>',
    },
    {
      id: 'part-memo',
      title: '3. Memo of Petition',
      role: 'memo',
      isOptional: false,
      enabled: true,
      startOnNewPage: true,
      htmlContent:
        '<p style="text-align: center;"><b><u>MEMO OF PETITION</u></b></p><p><br></p>',
    },
    {
      id: 'part-affidavit',
      title: '4. Affidavit',
      role: 'affidavit',
      isOptional: false,
      enabled: true,
      startOnNewPage: true,
      htmlContent:
        '<p style="text-align: center;"><b><u>AFFIDAVIT</u></b></p><p><br></p>',
    },
    {
      id: 'part-list-docs',
      title: '5. List of Documents',
      role: 'list_of_documents',
      isOptional: false,
      enabled: true,
      startOnNewPage: true,
      htmlContent:
        '<p style="text-align: center;"><b><u>LIST OF DOCUMENTS / ANNEXURES</u></b></p><p><br></p>',
    },
  ];
}

export function buildCompilationMissingChecklist(matter: CaseMatter): string[] {
  const missing: string[] = [];
  if (matter.draftingMode === 'standalone_affidavit') {
    const cfg = matter.standaloneAffidavitConfig;
    const { petitioners, respondents } = getNormalizedParties(matter);
    const dep =
      cfg?.deponentSide === 'custom'
        ? cfg.customDeponent
        : cfg?.deponentSide === 'respondent'
          ? respondents[cfg.deponentIndex || 0]
          : petitioners[cfg?.deponentIndex || 0];
    if (!dep?.name?.trim() || dep.name.includes('[')) {
      missing.push('Deponent Full Name');
    } else if (!dep.isInstitutional && (!dep.relationName?.trim() || !dep.age?.trim() || !dep.address?.trim())) {
      missing.push('Deponent complete particulars (Father/Husband Name, Age, Address)');
    }
    const paras = (cfg?.paragraphs || []).filter((p) => p.trim());
    if (paras.length === 0 && !matter.facts.trim()) {
      missing.push('Affidavit Statement Paragraphs');
    }
    return missing;
  }

  if (matter.draftingMode === 'pending_application') {
    if (!matter.caseNumber.trim()) missing.push('Pending Main Case Number & Year');
    if (!matter.pendingAppConfig?.applicationTitle?.trim()) missing.push('Application Title');
    if (!matter.facts.trim()) missing.push('Application Facts / Reasons');
    if (!matter.prayer.trim()) missing.push('Application Prayer');
    return missing;
  }

  if (!matter.caseNumber.trim()) missing.push('Case Number / Registration Year');
  const { petitioners, respondents } = getNormalizedParties(matter);
  petitioners.forEach((p, idx) => {
    if (!p.name.trim() || p.name.includes('[')) {
      missing.push(`Petitioner ${idx + 1} Full Name`);
    } else if (!p.isInstitutional && (!p.relationName?.trim() || !p.age?.trim() || !p.address?.trim())) {
      missing.push(`Petitioner ${idx + 1} complete particulars (Father/Husband Name, Age, Address)`);
    }
  });
  respondents.forEach((r, idx) => {
    if (!r.name.trim() || r.name.includes('[')) {
      missing.push(`Respondent ${idx + 1} Name / Authority`);
    }
  });
  if (!matter.statutoryProvisions.trim()) missing.push('Applicable Statutory Provisions');
  if (!matter.facts.trim()) missing.push('Facts of the Case');
  if (!matter.grounds.trim()) missing.push('Grounds');
  if (!matter.prayer.trim()) missing.push('Prayer');
  return missing;
}

export function applyCustomTemplateIfPresent(
  standardParts: DraftPartOutput[],
  template?: MasterTemplate,
  draftingMode?: CaseMatter['draftingMode']
): DraftPartOutput[] {
  if (
    !template ||
    !template.parts ||
    template.parts.length === 0 ||
    draftingMode === 'standalone_affidavit' ||
    draftingMode === 'pending_application'
  ) {
    return standardParts;
  }
  const byRole = new Map(standardParts.map((p) => [p.role, p]));
  const result: DraftPartOutput[] = [];
  for (const tp of template.parts) {
    const std = byRole.get(tp.role);
    if (std) {
      result.push({
        ...std,
        title: tp.title || std.title,
        isOptional: tp.isOptional,
        enabled: tp.role === 'chronology' ? std.enabled : tp.enabled,
        startOnNewPage: tp.startOnNewPage,
      });
      byRole.delete(tp.role);
    } else {
      result.push({
        id: tp.id,
        title: tp.title,
        role: tp.role,
        isOptional: tp.isOptional,
        enabled: tp.enabled,
        startOnNewPage: tp.startOnNewPage,
        htmlContent: tp.htmlContent,
      });
    }
  }
  for (const rem of standardParts) {
    if (byRole.has(rem.role)) {
      result.push(rem);
    }
  }
  return result;
}
