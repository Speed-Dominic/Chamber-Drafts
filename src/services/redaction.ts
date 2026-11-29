import { CaseMatter, RedactionReport, StructuredDraftContent } from '../types/legal';

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractFirstLineName(block: string): string {
  const firstLine = block.split('\n')[0]?.trim() || '';
  const beforeComma = firstLine.split(',')[0]?.trim() || '';
  return beforeComma.length >= 3 ? beforeComma : '';
}

export function redactMatterForCloudAI(matter: CaseMatter): RedactionReport {
  const tokenMap: Array<{ token: string; original: string; fieldLabel: string }> = [];

  const registerToken = (token: string, original: string, fieldLabel: string) => {
    const clean = original.trim();
    if (!clean || clean.length < 2) return;
    if (!tokenMap.some((entry) => entry.original.toLowerCase() === clean.toLowerCase())) {
      tokenMap.push({ token, original: clean, fieldLabel });
    }
  };

  const applicantName = extractFirstLineName(matter.applicantDetails);
  if (applicantName) {
    registerToken('[APPLICANT_NAME_1]', applicantName, 'Applicant Name');
  }
  (matter.petitioners || []).forEach((p, idx) => {
    if (p.name.trim()) registerToken(`[PETITIONER_${idx + 1}_NAME]`, p.name, `Petitioner ${idx + 1} Name`);
    if (p.relationName?.trim()) registerToken(`[PETITIONER_${idx + 1}_REL]`, p.relationName, `Petitioner ${idx + 1} Guardian`);
    if (p.address?.trim()) registerToken(`[PETITIONER_${idx + 1}_ADDR]`, p.address, `Petitioner ${idx + 1} Address`);
  });

  const respondentFirstLine = extractFirstLineName(matter.respondentDetails);
  if (
    respondentFirstLine &&
    !/^state of madhya pradesh/i.test(respondentFirstLine) &&
    !/^union of india/i.test(respondentFirstLine)
  ) {
    registerToken('[RESPONDENT_NAME_1]', respondentFirstLine, 'Respondent Name');
  }
  (matter.respondents || []).forEach((r, idx) => {
    if (
      r.name.trim() &&
      !r.isInstitutional &&
      !/^state of madhya pradesh/i.test(r.name) &&
      !/^union of india/i.test(r.name)
    ) {
      registerToken(`[RESPONDENT_${idx + 1}_NAME]`, r.name, `Respondent ${idx + 1} Name`);
    }
    if (!r.isInstitutional && r.address?.trim()) {
      registerToken(`[RESPONDENT_${idx + 1}_ADDR]`, r.address, `Respondent ${idx + 1} Address`);
    }
  });

  if (matter.policeStationCrimeNo.trim()) {
    registerToken('[CRIME_AND_PS_REDACTED]', matter.policeStationCrimeNo.trim(), 'Police Station & Crime No.');
  }

  if (matter.caseNumber.trim()) {
    registerToken('[CASE_NO_REDACTED]', matter.caseNumber.trim(), 'Case Number');
  }

  // Detect Aadhaar-like 12-digit numbers, 10-digit mobile numbers, and PAN patterns
  const combinedSource = [
    matter.applicantDetails,
    matter.respondentDetails,
    matter.briefOfCase || '',
    matter.facts,
    matter.grounds,
    matter.interimRelief || '',
    matter.prayer,
  ].join('\n');

  const phoneMatches = combinedSource.match(/\b[6-9]\d{9}\b/g) || [];
  phoneMatches.forEach((phone, idx) => registerToken(`[MOBILE_${idx + 1}]`, phone, 'Mobile Number'));

  const aadhaarMatches = combinedSource.match(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g) || [];
  aadhaarMatches.forEach((aadhaar, idx) => registerToken(`[ID_NUM_${idx + 1}]`, aadhaar, 'Identity Number'));

  const applyMask = (input: string): string => {
    let output = input;
    const sorted = [...tokenMap].sort((a, b) => b.original.length - a.original.length);
    for (const entry of sorted) {
      const regex = new RegExp(escapeRegExp(entry.original), 'gi');
      output = output.replace(regex, entry.token);
    }
    return output;
  };

  const applicantMasked = matter.applicantDetails.trim()
    ? `[APPLICANT_PARTICULARS_REDACTED — Resident particulars masked locally]\n${applyMask(matter.applicantDetails)}`
    : '';

  const respondentMasked = applyMask(matter.respondentDetails);

  const annexuresText = matter.annexures
    .map((a) => `${a.label}: ${applyMask(a.description)} (Pages ${a.pages || 'TBD'})`)
    .join('\n');

  return {
    redactedPayload: {
      caseNumber: applyMask(matter.caseNumber),
      applicantDetails: applicantMasked,
      respondentDetails: respondentMasked,
      policeStationCrimeNo: applyMask(matter.policeStationCrimeNo),
      relevantDates: applyMask(matter.relevantDates),
      briefOfCase: matter.briefOfCase ? applyMask(matter.briefOfCase) : '',
      facts: applyMask(matter.facts),
      grounds: applyMask(matter.grounds),
      prayer: applyMask(matter.prayer),
      annexuresText,
    },
    tokenMap,
  };
}

export function restoreRedactedDraft(
  draft: StructuredDraftContent,
  tokenMap: Array<{ token: string; original: string; fieldLabel: string }>
): StructuredDraftContent {
  const restore = (text: string): string => {
    let output = text;
    for (const entry of tokenMap) {
      output = output.split(entry.token).join(entry.original);
    }
    return output;
  };

  return {
    causeTitle: restore(draft.causeTitle),
    synopsisAndDates: restore(draft.synopsisAndDates),
    briefOfCaseSection: draft.briefOfCaseSection ? restore(draft.briefOfCaseSection) : undefined,
    factsSection: restore(draft.factsSection),
    groundsSection: restore(draft.groundsSection),
    interimReliefSection: draft.interimReliefSection ? restore(draft.interimReliefSection) : '',
    prayerSection: restore(draft.prayerSection),
    verificationAndAffidavit: restore(draft.verificationAndAffidavit),
  };
}

export function maskRoughInputsForCloudAI(
  matter: CaseMatter,
  items: Array<{ text: string; note?: string }>,
  discussionNotes: string
): {
  maskedItems: Array<{ text: string; note?: string }>;
  maskedNotes: string;
  tokenMap: Array<{ token: string; original: string; fieldLabel: string }>;
} {
  const { tokenMap } = redactMatterForCloudAI(matter);
  const sorted = [...tokenMap].sort((a, b) => b.original.length - a.original.length);

  const maskOne = (input: string): string => {
    let out = input;
    for (const entry of sorted) {
      const regex = new RegExp(escapeRegExp(entry.original), 'gi');
      out = out.replace(regex, entry.token);
    }
    return out;
  };

  return {
    maskedItems: items.map((it) => ({
      text: maskOne(it.text),
      note: it.note ? maskOne(it.note) : undefined,
    })),
    maskedNotes: maskOne(discussionNotes),
    tokenMap,
  };
}

export function restoreStringsWithTokenMap(
  lines: string[],
  tokenMap: Array<{ token: string; original: string; fieldLabel: string }>
): string[] {
  return lines.map((line) => {
    let out = line;
    for (const entry of tokenMap) {
      out = out.split(entry.token).join(entry.original);
    }
    return out;
  });
}
