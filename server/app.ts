import express from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import {
  applyFormatEditsToArchive,
  buildBlueprintSummary,
  cloneAndPatchTemplateArchive,
  inferSlotCategory,
  inspectTemplateArchive,
  type TemplateFormatEditPayload,
} from './templateCloner.ts';
import type { CloneEditOperation, TemplateSlotRole } from '../src/types/legal';

const PERMANENT_AI_DRAFTING_RULES = `
You are a senior legal drafting assistant in an Indian Advocate's Chamber practicing primarily before the High Court of Madhya Pradesh at Jabalpur (and Benches at Indore and Gwalior) and subordinate courts across Madhya Pradesh.

YOU MUST STRICTLY OBEY THESE 13 PERMANENT AI DRAFTING RULES:
1. NEVER invent facts, dates, names, crime numbers, police stations, or allegations not provided in the brief.
2. NEVER invent judgments, case citations, AIR/SCC/ILR MP/CrLJ references, or judicial dicta.
3. NEVER invent statutory provisions or sections not provided or manifestly applicable to the named proceeding.
4. IDENTIFY missing information explicitly instead of assuming or fabricating it. Place clear placeholders like [PARTICULARS REQUIRED: ...] in the draft AND list every gap in missingInformationChecklist.
5. STRICTLY DISTINGUISH facts (objective chronology and record) from legal arguments/grounds (submissions of law and equity).
6. PRESERVE the advocate's explicit instructions, framing, and strategic emphasis.
7. USE formal, elaborate, respectful, and diplomatic Indian court drafting language (or formal Vidhik Hindi in Devanagari when language is Hindi).
8. MAINTAIN strict separation between: Cause Title, Synopsis/Dates, Facts of the Case, Grounds, Prayer, and Verification/Affidavit.
9. FOLLOW the selected court's drafting format (e.g., High Court of Madhya Pradesh Rules, 2008 format vs. Sessions/Magistrate Court format).
10. IDENTIFY any unverified legal authorities mentioned in the input or notes and flag them in unverifiedAuthoritiesAlert so the advocate verifies them before filing.
11. NEVER automatically convert IPC/CrPC/IEA provisions into BNS/BNSS/BSA provisions (or vice versa). Preserve the exact statutory code specified by the advocate.
12. CONSIDER applicable transitional and savings provisions (e.g., Section 531 of BNSS 2023 / Section 358 of BNS 2023) whenever FIR/offence dates precede 01.07.2024 or when old/new codes intersect, and highlight this clearly in transitionalLawNote.
13. TREAT every output as an unapproved working draft requiring Advocate review and formal approval before finalization.

NOTE ON REDACTION: If the input contains redaction tokens such as [APPLICANT_1], [RESPONDENT_1], [CRIME_NO_REDACTED], [PS_REDACTED], or [ADDRESS_REDACTED], preserve those exact tokens verbatim in the generated pleading so the local chamber application can restore original client particulars offline.
`.trim();

type AiKeySource = 'chamber_app' | 'server_env' | 'none';

function resolveApiKeySource(
  req?: express.Request,
  explicitKey?: string
): { apiKey?: string; source: AiKeySource } {
  const cleanedExplicit = typeof explicitKey === 'string' ? explicitKey.trim() : '';
  if (cleanedExplicit && cleanedExplicit !== 'MY_GEMINI_API_KEY') {
    return { apiKey: cleanedExplicit, source: 'chamber_app' };
  }

  const headerRaw = req?.header('x-gemini-api-key');
  const cleanedHeader = typeof headerRaw === 'string' ? headerRaw.trim() : '';
  if (cleanedHeader && cleanedHeader !== 'MY_GEMINI_API_KEY') {
    return { apiKey: cleanedHeader, source: 'chamber_app' };
  }

  const envKey = process.env.GEMINI_API_KEY?.trim();
  if (envKey && envKey !== 'MY_GEMINI_API_KEY') {
    return { apiKey: envKey, source: 'server_env' };
  }

  return { source: 'none' };
}

function createGeminiClient(req?: express.Request, explicitKey?: string): GoogleGenAI | null {
  const { apiKey } = resolveApiKeySource(req, explicitKey);
  if (!apiKey) {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function createApiApp(): express.Express {
  const app = express();
  app.use(express.json({ limit: '30mb' }));

  app.get('/api/health', (req, res) => {
    const { apiKey, source } = resolveApiKeySource(req);
    const aiConfigured = Boolean(apiKey);
    res.json({
      status: 'ok',
      aiConfigured,
      keySource: source,
      mode: process.env.NODE_ENV === 'production' ? 'production' : 'development',
    });
  });

  app.post('/api/ai/verify-key', async (req, res) => {
    const candidateKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : undefined;
    const { apiKey, source } = resolveApiKeySource(req, candidateKey);
    if (!apiKey) {
      res.status(400).json({
        ok: false,
        keySource: 'none',
        error: 'Enter a Gemini API key in Chamber Setup or configure GEMINI_API_KEY on the server.',
      });
      return;
    }

    const ai = createGeminiClient(req, candidateKey);
    if (!ai) {
      res.status(400).json({
        ok: false,
        keySource: 'none',
        error: 'The supplied API key could not be initialized.',
      });
      return;
    }

    try {
      await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: 'Reply with OK',
      });
      res.json({
        ok: true,
        model: 'gemini-4-hydrogen',
        keySource: source,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unable to verify Gemini API key.';
      const status = /401|403|api[_ ]?key|unauthorized|permission/i.test(message) ? 401 : 502;
      res.status(status).json({
        ok: false,
        keySource: source,
        error: `Gemini API key verification failed: ${message}`,
      });
    }
  });

  app.post('/api/ai/draft', async (req, res) => {
    const ai = createGeminiClient(req);
    if (!ai) {
      res.status(503).json({
        error:
          'Cloud AI key is not configured. Open Customize Chamber → AI Engine & API Setup to enter your Gemini API key, or use the Offline Structured Draft Compiler.',
      });
      return;
    }

    const payload = req.body;
    if (!payload || !payload.proceedingName || !payload.court) {
      res.status(400).json({ error: 'Proceeding type and court are required to generate a draft.' });
      return;
    }

    const pendingAppNote =
      payload.draftingMode === 'pending_application' && payload.pendingAppConfig
        ? `\nPENDING CASE APPLICATION DETAILS:\n- Pending Case No.: ${payload.caseNumber || '[MAIN CASE NO. REQUIRED]'}\n- Interlocutory Application No.: ${payload.pendingAppConfig.iaNumber || 'I.A. No. ____ / 2026'}\n- Application Title: ${payload.pendingAppConfig.applicationTitle}\n- Governing Provision: ${payload.pendingAppConfig.applicationProvision || '[PROVISION REQUIRED]'}\n- Filed On Behalf Of: ${payload.pendingAppConfig.applicantOnSide === 'respondent' ? 'Respondent / Non-Applicant Side' : 'Petitioner / Applicant Side'}\nFrame facts & grounds respectfully as an interlocutory application in an already pending matter.`
        : '';

    const userPrompt = `
Generate a court-ready legal pleading draft strictly adhering to the 13 Permanent AI Drafting Rules using ONLY the advocate-supplied particulars below.

SELECTED JURISDICTION & FORMAT:
- Proceeding Category: ${payload.proceedingCategory || 'Criminal Proceedings'}
- Proceeding Type: ${payload.proceedingName}
- Court: ${payload.court}
- Language: ${payload.language === 'Hindi' ? 'Hindi (Devanagari script, formal Vidhik Hindi)' : 'English (Formal Indian Court Pleading)'}
- Drafting Style: ${payload.draftingStyle || 'Formal High Court Pleadings'}
- Statutory Regime Selected by Advocate: ${payload.statutoryRegime || 'As specified by advocate'}
- Master Template Formatting Instructions: ${payload.templateInstructions || 'Standard High Court of Madhya Pradesh at Jabalpur pleading structure with numbered paragraphs.'}${pendingAppNote}

CASE PARTICULARS (DO NOT INVENT ANY MISSING ITEMS):
- Case Number / Year: ${payload.caseNumber || '[NOT PROVIDED - FLAG AS MISSING]'}
- Applicant(s): ${payload.applicantDetails || '[NOT PROVIDED - FLAG AS MISSING]'}
- Respondent(s): ${payload.respondentDetails || '[NOT PROVIDED - FLAG AS MISSING]'}
- Police Station & Crime No.: ${payload.policeStationCrimeNo || 'Not applicable / Not provided'}
- Applicable Statutory Provisions: ${payload.statutoryProvisions || '[NOT PROVIDED - FLAG AS MISSING]'}
- Relevant Dates (FIR / Arrest / Impugned Order / Filing): ${payload.relevantDates || '[NOT PROVIDED - FLAG AS MISSING]'}

ADVOCATE'S SEPARATE INPUT SECTIONS:
1. FACTS OF THE CASE:
${payload.facts || '[NO FACTS SUPPLIED]'}

2. GROUNDS FOR THE APPLICATION:
${payload.grounds || '[NO GROUNDS SUPPLIED]'}

3. PRAYER SOUGHT:
${payload.prayer || '[NO PRAYER SUPPLIED]'}

4. ANNEXURES / SUPPORTING DOCUMENTS:
${payload.annexuresText || 'None listed'}

5. ADVOCATE'S SPECIAL INSTRUCTIONS:
${payload.advocateInstructions || 'None'}
`.trim();

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: userPrompt,
        config: {
          systemInstruction: PERMANENT_AI_DRAFTING_RULES,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              causeTitle: {
                type: Type.STRING,
                description: 'Formal court heading, case number line, and IN THE MATTER OF / Applicant vs Respondent block.',
              },
              synopsisAndDates: {
                type: Type.STRING,
                description: 'Brief synopsis and list of dates based strictly on supplied dates.',
              },
              factsSection: {
                type: Type.STRING,
                description: 'Numbered factual paragraphs (1, 2, 3...) strictly separating factual record from legal arguments.',
              },
              groundsSection: {
                type: Type.STRING,
                description: 'Formal legal grounds (A, B, C... or numbered submissions) preserving statutory code and advocate instructions.',
              },
              interimReliefSection: {
                type: Type.STRING,
                description: 'Interim relief clause if requested or applicable to the petition (empty string if not applicable).',
              },
              prayerSection: {
                type: Type.STRING,
                description: 'Respectful formal prayer clause seeking exact relief requested.',
              },
              verificationAndAffidavit: {
                type: Type.STRING,
                description: 'Formal place/date, Counsel for Applicant block, and Verification / Affidavit format.',
              },
              missingInformationChecklist: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Specific particulars missing from the brief that the advocate must supply before filing.',
              },
              unverifiedAuthoritiesAlert: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Any citations, sections, or authorities requiring manual verification by the advocate.',
              },
              transitionalLawNote: {
                type: Type.STRING,
                description: 'Note on IPC/CrPC vs BNS/BNSS transitional and savings applicability (e.g. Section 531 BNSS) without altering advocate-chosen provisions.',
              },
            },
            required: [
              'causeTitle',
              'synopsisAndDates',
              'factsSection',
              'groundsSection',
              'interimReliefSection',
              'prayerSection',
              'verificationAndAffidavit',
              'missingInformationChecklist',
              'unverifiedAuthoritiesAlert',
              'transitionalLawNote',
            ],
          },
        },
      });

      const rawText = (response.text ?? '{}').trim();
      const parsed = JSON.parse(rawText);
      res.json({
        draft: parsed,
        model: 'gemini-4-hydrogen',
        generatedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unexpected error calling Gemini API.';
      console.error('Gemini API drafting error:', message);
      res.status(502).json({
        error: `Cloud AI drafting failed: ${message}. You can continue offline using the Structured Petition Compiler.`,
      });
    }
  });

  app.post('/api/ai/refine-rough', async (req, res) => {
    const ai = createGeminiClient(req);
    if (!ai) {
      res.status(503).json({
        error:
          'Cloud AI key is not configured. Add your Gemini API key in Customize Chamber → AI Engine & API Setup, or use Offline Arrange & Clean.',
      });
      return;
    }

    const payload = req.body;
    if (!payload || !payload.target) {
      res.status(400).json({ error: 'Target (facts, grounds, or both) is required.' });
      return;
    }

    const operationLabels: Record<string, string> = {
      arrange:
        'Chronologically & logically arrange the points, merge duplicates where appropriate, and write each point in crisp formal Indian court language.',
      diplomatic:
        'Reiterate and elevate every point into highly diplomatic, deferential, respectful, and persuasive High Court of Madhya Pradesh pleading prose.',
      concise:
        'Trim repetition and tighten each paragraph into precise, crisp, punchy court language without losing any material fact or date.',
      elaborate:
        'Elaborate each point thoroughly with formal High Court transitional phrasing (e.g., "That the Petitioner respectfully submits...", "Because the impugned action...") strictly from supplied facts.',
      grammar_only:
        'Preserve the advocate’s sequence and phrasing while polishing grammar, legal terminology, and respectful court diction without altering substance.',
    };

    const rawFacts = Array.isArray(payload.roughFacts) ? payload.roughFacts : [];
    const rawGrounds = Array.isArray(payload.roughGrounds) ? payload.roughGrounds : [];
    if (rawFacts.length === 0 && rawGrounds.length === 0) {
      res.status(400).json({
        error: 'At least one rough fact or rough ground item must be provided.',
      });
      return;
    }

    const formatRawList = (items: Array<{ text?: string; note?: string }>, emptyLabel: string) =>
      items.length > 0
        ? items
            .map(
              (item, idx) =>
                `${idx + 1}. ${(item.text || '').trim()}${
                  item.note?.trim() ? ` [Advocate Discussion Note: ${item.note.trim()}]` : ''
                }`
            )
            .join('\n')
        : emptyLabel;

    const refinePrompt = `
You are assisting the Advocate during chamber conference / rough drafting to arrange, alter, or reiterate individual rough facts and rough grounds into formal, diplomatic, respectful court language.

JURISDICTION & MATTER CONTEXT:
- Court: ${payload.court || 'High Court of Madhya Pradesh'}
- Proceeding / Application: ${payload.proceedingName || 'Petition / Application'}
- Language: ${payload.language === 'Hindi' ? 'Formal Vidhik Hindi (Devanagari)' : 'Formal Indian High Court English'}
- Statutory Regime: ${payload.statutoryRegime || 'As entered by advocate'}
- Statutory Provisions: ${payload.statutoryProvisions || 'As specified'}
- Selected Operation Mode: ${operationLabels[payload.operation] || operationLabels.diplomatic}
- Target Section(s): ${payload.target === 'both' ? 'Arrange & refine BOTH Facts and Grounds cleanly keeping strict separation between factual narration and legal grounds' : payload.target === 'facts' ? 'Facts only' : 'Grounds only'}
- Advocate Custom Alteration / Arrangement Instruction: ${payload.customInstruction || 'None specified'}

CHAMBER DISCUSSION NOTES:
${payload.roughDiscussionNotes || 'None'}

INDIVIDUAL ROUGH FACTS SUPPLIED BY ADVOCATE:
${formatRawList(rawFacts, '[NONE SUPPLIED]')}

INDIVIDUAL ROUGH GROUNDS SUPPLIED BY ADVOCATE:
${formatRawList(rawGrounds, '[NONE SUPPLIED]')}

STRICT RULES:
- NEVER invent names, dates, FIR/crime numbers, orders, citations, or statutory sections not present in the rough items or discussion notes.
- Preserve any redaction tokens such as [PETITIONER_1_NAME], [CASE_NO_REDACTED], [CRIME_AND_PS_REDACTED] verbatim.
- Keep Facts objective and chronological (without argumentative advocacy), and keep Grounds persuasive, legal, respectful, and diplomatic (e.g., starting Grounds clearly without duplicating facts unnecessarily).
- Return clean paragraphs in arrays WITHOUT manual prefixes like "1." or "(A)" (the compiler numbers them cleanly, OR you may return plain paragraph sentences). Wait: DO NOT put "1." or "(A)" prefixes at the start of array items; return clean individual paragraph strings!
`.trim();

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: refinePrompt,
        config: {
          systemInstruction: PERMANENT_AI_DRAFTING_RULES,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              refinedFacts: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description:
                  'Chronologically arranged, polished factual paragraphs in formal, objective court language (no numbering prefix). Empty array if target was grounds only.',
              },
              refinedGrounds: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description:
                  'Logically arranged legal grounds reiterated in diplomatic, deferential Indian court language (no (A)/(B) prefix). Empty array if target was facts only.',
              },
              arrangedSummaryNote: {
                type: Type.STRING,
                description: 'Brief note explaining how the rough points were arranged, altered, or tightened.',
              },
              flaggedGaps: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Any missing dates, annexure references, or factual/statutory particulars noticed in the rough points.',
              },
            },
            required: ['refinedFacts', 'refinedGrounds', 'arrangedSummaryNote', 'flaggedGaps'],
          },
        },
      });

      const rawText = (response.text ?? '{}').trim();
      const parsed = JSON.parse(rawText);
      res.json({
        result: parsed,
        model: 'gemini-4-hydrogen',
        generatedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unexpected error calling Gemini API.';
      console.error('Gemini API rough-refine error:', message);
      res.status(502).json({
        error: `AI Rough-Lab refinement failed: ${message}.`,
      });
    }
  });

  app.post('/api/ai/brief', async (req, res) => {
    const ai = createGeminiClient(req);
    if (!ai) {
      res.status(503).json({
        error:
          'Cloud AI key is not configured. Enter the Brief of the Case manually or add your Gemini API key in Customize Chamber → AI Engine & API Setup.',
      });
      return;
    }

    const payload = req.body || {};
    if (!payload.proceedingName && !payload.facts && !payload.grounds) {
      res.status(400).json({
        error: 'Provide proceeding details, facts, or grounds to draft a Brief of the Case.',
      });
      return;
    }

    const briefPrompt = `
Draft a concise, courtroom-ready "BRIEF OF THE CASE" summary intended to appear immediately before the detailed "FACTS OF THE CASE" in an Indian court filing.

CASE CONTEXT:
- Court: ${payload.court || 'High Court of Madhya Pradesh'}
- Proceeding Type: ${payload.proceedingName || 'Petition / Application'}
- Language: ${payload.language === 'Hindi' ? 'Formal Vidhik Hindi (Devanagari)' : 'Formal Indian High Court English'}
- Statutory Regime: ${payload.statutoryRegime || 'As specified'}
- Statutory Provisions: ${payload.statutoryProvisions || '[NOT SPECIFIED]'}
- Crime No. / Police Station: ${payload.policeStationCrimeNo || 'Not applicable / Not provided'}
- Applicant / Petitioner(s): ${payload.applicantDetails || '[NOT PROVIDED]'}
- Respondent(s): ${payload.respondentDetails || '[NOT PROVIDED]'}
- Key Dates: ${payload.relevantDates || '[NOT PROVIDED]'}

FACTS ENTERED BY ADVOCATE:
${payload.facts || '[NONE PROVIDED]'}

LEGAL GROUNDS ENTERED BY ADVOCATE:
${payload.grounds || '[NONE PROVIDED]'}

PRAYER ENTERED BY ADVOCATE:
${payload.prayer || '[NONE PROVIDED]'}

EXISTING DRAFT BRIEF (if user already typed notes to refine):
${payload.briefOfCase || '[NONE]'}

ADVOCATE SPECIAL INSTRUCTIONS:
${payload.advocateInstructions || 'None'}

REQUIREMENTS:
1. Write 2 to 4 crisp, diplomatic paragraphs giving the Hon'ble Judge an immediate bird's-eye overview of: (a) who has invoked the Court's jurisdiction and under which provision; (b) the core impugned order/FIR/action and threshold chronology; and (c) the principal legal grievance justifying relief.
2. Separate individual paragraphs with blank lines (no numbering prefixes like "1." unless citing a paragraph number inside prose).
3. STRICTLY NEVER invent facts, dates, citations, or statutory sections. Preserve every redaction token like [PETITIONER_1_NAME] or [CASE_NO_REDACTED] verbatim.
`.trim();

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: briefPrompt,
        config: {
          systemInstruction: PERMANENT_AI_DRAFTING_RULES,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              briefOfCase: {
                type: Type.STRING,
                description:
                  'Concise 2-4 paragraph formal Brief of the Case summary separated by newlines.',
              },
              keyHighlights: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: '2-4 short points highlighting the core controversy for advocate review.',
              },
              missingInfoNote: {
                type: Type.STRING,
                description: 'Optional note if key details were missing while summarizing.',
              },
            },
            required: ['briefOfCase', 'keyHighlights', 'missingInfoNote'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json({
        briefOfCase: String(parsed.briefOfCase || '').trim(),
        keyHighlights: Array.isArray(parsed.keyHighlights) ? parsed.keyHighlights : [],
        missingInfoNote: String(parsed.missingInfoNote || ''),
        model: 'gemini-4-hydrogen',
        generatedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unexpected error generating Brief of the Case.';
      console.error('Gemini API brief error:', message);
      res.status(502).json({
        error: `Cloud AI Brief of the Case generation failed: ${message}`,
      });
    }
  });

  app.post('/api/template/inspect', async (req, res) => {
    const { archiveBase64, fileName, useAI } = req.body || {};
    if (!archiveBase64 || !fileName) {
      res.status(400).json({ error: 'archiveBase64 and fileName are required.' });
      return;
    }

    try {
      const buffer = Buffer.from(archiveBase64, 'base64');
      const inspected = await inspectTemplateArchive(buffer, String(fileName));
      let blueprint = inspected.blueprint;

      const ai = useAI !== false ? createGeminiClient(req) : null;
      if (ai && blueprint.nodes.length > 0) {
        try {
          const validRoles: TemplateSlotRole[] = [
            'court_heading',
            'case_number',
            'police_crime_particulars',
            'particulars_of_cause',
            'statutory_provisions',
            'standard_cause_title_petitioner',
            'standard_cause_title_respondent',
            'cause_title_repeat',
            'elaborate_petitioner',
            'elaborate_respondent',
            'chronology_heading',
            'chronology_row',
            'brief_heading',
            'brief_of_case',
            'facts_heading',
            'fact_paragraph',
            'grounds_heading',
            'ground_paragraph',
            'interim_relief',
            'prayer',
            'counsel_signoff',
            'affidavit_heading',
            'affidavit_deponent',
            'affidavit_para',
            'affidavit_verification',
            'annexure_row',
            'placeholder_token',
            'keep_verbatim',
            'optional_deletable',
          ];
          const validRoleSet = new Set<string>(validRoles);
          const roleMap = new Map<string, TemplateSlotRole>();
          const CHUNK_SIZE = 110;

          for (let offset = 0; offset < blueprint.nodes.length; offset += CHUNK_SIZE) {
            const chunk = blueprint.nodes.slice(offset, offset + CHUNK_SIZE);
            const outline = chunk.map((n) => ({
              nodeId: n.nodeId,
              kind: n.kind,
              isListItem: Boolean(n.isListItem),
              currentRole: n.role,
              preview: n.text.slice(0, 220),
            }));

            const aiResp = await ai.models.generateContent({
              model: 'gemini-4-hydrogen',
              contents: `Classify each structural block (chunk ${Math.floor(offset / CHUNK_SIZE) + 1}, indices ${offset + 1}..${offset + chunk.length} of ${blueprint.nodes.length}) of this real Indian High Court / Subordinate Court petition template into its exact legal slot role.\n\nTEMPLATE BLOCKS:\n${JSON.stringify(outline)}`,
              config: {
                systemInstruction:
                  'You are inspecting a real Indian court petition/application template (.docx/.odt). Return nodeId and role from the allowed enum. Keep static headings ("VERSUS", "FACTS OF THE CASE", "GROUNDS", "8. INTERIM ORDER...", "PRAYER", "VERIFICATION", table header rows like "S.No. | Date | Event") and fixed Index document rows ("Vakalatnama", "Court Fee", "Memo of Petition") as keep_verbatim (or brief_heading / facts_heading / grounds_heading / chronology_heading / affidavit_heading where appropriate). NEVER assign chronology_row or annexure_row to plain paragraphs (only table rows). Classify old-case variable blocks so they will be replaced/cloned cleanly: Crime No./Police Station/Arrest/Custody rows -> police_crime_particulars; Particulars of the cause/impugned order date/number/authority rows -> particulars_of_cause; Statutory section/article lines -> statutory_provisions; Cause title party lines/rows -> standard_cause_title_petitioner / standard_cause_title_respondent / elaborate_petitioner / elaborate_respondent; Repeated cause title lines on Index/Chronology/Affidavit/List of Documents pages -> cause_title_repeat; Subject Matter in Brief / Brief of the Case summary paragraphs -> brief_of_case; Narrative facts -> fact_paragraph; Legal grounds -> ground_paragraph; Interim stay clauses or NIL under Interim Order -> interim_relief; Final relief clauses -> prayer; Place/Date/Counsel/Advocate name lines -> counsel_signoff; "I, <Name>, S/o..." in Affidavit -> affidavit_deponent; "I, <Name>, do hereby verify..." / "Verified at..." -> affidavit_verification; Chronology table rows -> chronology_row; Index/Annexure table rows -> annexure_row.',
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      nodeId: { type: Type.STRING },
                      role: { type: Type.STRING, enum: validRoles },
                    },
                    required: ['nodeId', 'role'],
                  },
                },
              },
            });

            const parsed = JSON.parse((aiResp.text ?? '[]').trim()) as Array<{
              nodeId?: string;
              role?: string;
            }>;
            for (const item of parsed) {
              if (item.nodeId && item.role && validRoleSet.has(item.role)) {
                roleMap.set(item.nodeId, item.role as TemplateSlotRole);
              }
            }
          }

          if (roleMap.size > 0) {
            const updatedNodes = blueprint.nodes.map((n) => {
              if (n.lockMode === 'keep_verbatim' || n.isLeadInIntro) return n;
              if (n.detectedTokens && n.detectedTokens.length > 0) return n;
              const aiRole = roleMap.get(n.nodeId);
              if (!aiRole) return n;
              if (n.kind !== 'table_row' && (aiRole === 'chronology_row' || aiRole === 'annexure_row')) {
                return n;
              }
              if (n.role === 'particulars_of_cause' && aiRole === 'keep_verbatim') {
                return n;
              }
              return {
                ...n,
                role: aiRole,
                category: inferSlotCategory(aiRole, n.lockMode),
              };
            });
            blueprint = buildBlueprintSummary(
              updatedNodes,
              blueprint.archiveFormat,
              'AI + Structural',
              blueprint.defaultSpacing,
              blueprint.defaultTypography,
              blueprint.formattingProfile,
              blueprint.tablesMeta
            );
          }
        } catch (aiErr) {
          console.warn('AI blueprint classification fallback to deterministic:', aiErr);
        }
      }

      res.json({
        archiveFormat: inspected.archiveFormat,
        blueprint,
        extractedText: inspected.extractedText,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unable to inspect template archive.';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/template/fit-content', async (req, res) => {
    const ai = createGeminiClient(req);
    if (!ai) {
      res.status(503).json({
        error:
          'Cloud AI key is not configured. Add your Gemini API key in Customize Chamber → AI Engine & API Setup or continue with direct case text.',
      });
      return;
    }

    const payload = req.body || {};
    const factItems: string[] = Array.isArray(payload.factItems) ? payload.factItems : [];
    const groundItems: string[] = Array.isArray(payload.groundItems) ? payload.groundItems : [];
    const prayerText: string = String(payload.prayerText || '');
    const interimText: string = String(payload.interimText || '');

    const fitPrompt = `
Adapt, reiterate, and polish the advocate's new-case facts, grounds, interim relief, and prayer so each paragraph fits seamlessly into the cloned Master Template's exact sentence cadence, diplomatic register, and High Court pleading style.

COURT & PROCEEDING:
- Court: ${payload.court || 'High Court of Madhya Pradesh'}
- Proceeding: ${payload.proceedingName || 'Petition'}
- Language: ${payload.language === 'Hindi' ? 'Formal Vidhik Hindi (Devanagari)' : 'Formal Indian High Court English'}
- Statutory Regime: ${payload.statutoryRegime || 'As supplied'}
- Statutory Provisions: ${payload.statutoryProvisions || 'As supplied'}

STYLE SAMPLE FROM MASTER TEMPLATE (Match tone & phrasing style ONLY, do NOT copy old case facts/names):
- Fact Style Prototype: ${payload.templateFactSample || 'That the Petitioner respectfully submits...'}
- Ground Style Prototype: ${payload.templateGroundSample || 'Because the impugned action is arbitrary and contrary to settled law.'}
- Prayer Style Prototype: ${payload.templatePrayerSample || 'It is, therefore, most humbly prayed that this Hon’ble Court may graciously be pleased to...'}

NEW CASE INPUTS TO FIT (PRESERVE ALL FACTS, DATES, SECTIONS, AND ANY REDACTION TOKENS LIKE [PETITIONER_1_NAME] VERBATIM):
- Facts (${factItems.length} items):
${factItems.map((f, i) => `${i + 1}. ${f}`).join('\n') || '[NONE]'}

- Grounds (${groundItems.length} items):
${groundItems.map((g, i) => `${i + 1}. ${g}`).join('\n') || '[NONE]'}

- Interim Relief:
${interimText || '[NONE]'}

- Prayer:
${prayerText || '[NONE]'}

CRITICAL RULES:
1. Return clean individual paragraph strings WITHOUT manual numbering prefixes like "1." or "(A)" (the template cloner handles numbering cleanly).
2. Keep the exact number of facts (${factItems.length}) and grounds (${groundItems.length}) unless two points clearly must stay 1-to-1.
3. NEVER invent names, dates, FIR numbers, sections, or legal citations. Preserve every redaction token verbatim.
4. NEVER inject Writ Petition / Article 226 / remedies-exhausted / caveat language into Bail Applications, Appeals, Revisions, MCRC, or Interlocutory Applications (and never convert IPC/CrPC <-> BNS/BNSS). Keep legal phrasing strictly faithful to "${payload.proceedingName || 'Petition'}".
`.trim();

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: fitPrompt,
        config: {
          systemInstruction: PERMANENT_AI_DRAFTING_RULES,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              fittedFacts: { type: Type.ARRAY, items: { type: Type.STRING } },
              fittedGrounds: { type: Type.ARRAY, items: { type: Type.STRING } },
              fittedInterimRelief: { type: Type.STRING },
              fittedPrayer: { type: Type.STRING },
            },
            required: ['fittedFacts', 'fittedGrounds', 'fittedInterimRelief', 'fittedPrayer'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json({
        fitted: parsed,
        model: 'gemini-4-hydrogen',
        generatedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unexpected error fitting template content.';
      res.status(502).json({ error: `AI template content fitting failed: ${message}` });
    }
  });

  app.post('/api/template/ai-selective-plan', async (req, res) => {
    const ai = createGeminiClient(req);
    if (!ai) {
      res.status(503).json({
        error:
          'Cloud AI key is not configured. Add your Gemini API key in Customize Chamber → AI Engine & API Setup or use Offline Template Cloning.',
      });
      return;
    }

    const payload = req.body || {};
    const templateNodes = Array.isArray(payload.templateNodes) ? payload.templateNodes : [];
    if (templateNodes.length === 0) {
      res.status(400).json({ error: 'templateNodes array is required.' });
      return;
    }

    const caseContextSummary = {
      court: payload.court || 'High Court of Madhya Pradesh',
      proceedingName: payload.proceedingName || 'Petition',
      language: payload.language || 'English',
      statutoryRegime: payload.statutoryRegime || '',
      statutoryProvisions: payload.statutoryProvisions || '',
      caseNumber: payload.caseNumber || '',
      policeStationCrimeNo: payload.policeStationCrimeNo || '',
      standardPetitionerLine: payload.standardPetitionerLine || '',
      standardRespondentLine: payload.standardRespondentLine || '',
      elaboratePetitioners: Array.isArray(payload.elaboratePetitioners)
        ? payload.elaboratePetitioners
        : [],
      elaborateRespondents: Array.isArray(payload.elaborateRespondents)
        ? payload.elaborateRespondents
        : [],
      includeChronology: Boolean(payload.includeChronology),
      chronologyRows: Array.isArray(payload.chronologyRows) ? payload.chronologyRows : [],
      includeBriefOfCase: Boolean(payload.includeBriefOfCase),
      briefOfCase: String(payload.briefOfCase || ''),
      factItems: Array.isArray(payload.factItems) ? payload.factItems : [],
      groundItems: Array.isArray(payload.groundItems) ? payload.groundItems : [],
      interimRelief: String(payload.interimRelief || ''),
      prayer: String(payload.prayer || ''),
      annexures: Array.isArray(payload.annexures) ? payload.annexures : [],
      place: payload.place || '',
      todayDate: payload.todayDate || '',
      advocateName: payload.advocateName || '',
      deponentIntro: payload.deponentIntro || '',
      deponentVerification: payload.deponentVerification || '',
    };

    try {
      const CHUNK_SIZE = 90;
      const decisionMap = new Map<
        string,
        {
          nodeId: string;
          action: 'keep' | 'replace' | 'clone_repeat' | 'delete';
          newText?: string;
          repeatedItems?: string[];
          repeatedRows?: string[][];
          surplusNodeIdsToDelete?: string[];
        }
      >();

      for (let offset = 0; offset < templateNodes.length; offset += CHUNK_SIZE) {
        const chunk = templateNodes.slice(offset, offset + CHUNK_SIZE);
        const promptText = `
You are performing FORMAT-EXACT SELECTIVE CONTENT PICKING on an uploaded real-case court template (.docx/.odt).
CRITICAL OBJECTIVE:
Keep 100% of the template's basic format, layout headings, declarations, table column headers, and boilerplate untouched (action: "keep"), and ONLY pick & replace the blocks that actually contain old-case variable matter (names of parties, case no., crime/PS, statutory provision line, old facts, old grounds, old brief of case if present, old interim relief, old prayer, old annexure rows, old deponent/verification, old counsel/place/date).

RULES FOR EACH ACTION:
1. "keep" (1. CONSTANT): For all blocks marked category === "constant" or lockMode === "keep_verbatim", structural headings ("INDEX", "VERSUS", "MOST RESPECTFULLY SHOWETH:", "5. FACTS", "6. GROUNDS", "8. INTERIM RELIEF", "9. RELIEF PRAYED FOR", "AFFIDAVIT", "VERIFICATION", table headers), statutory declarations ("DECLARATION", "DELAY", "VALUATION", "CAVEAT", "DETAILS OF REMEDIES"), and fixed Index document rows ("Index", "Memo of Petition", "Affidavit", "Vakalatnama", "Court Fee"). NEVER rewrite fixed template boilerplate!
2. "replace" (2. CHANGEABLE single slots): For blocks updating single case-specific particulars (bench line, case number line/row, police/crime row, statutory provision line, single-line or table cause title party, deponent intro, verification, counsel signoff/place/date). For a table_row with cells, provide repeatedRows as [newCellsArray] preserving exact column count! If original text used tabs (\\t) separating left party name and "...PETITIONER" or Place/Counsel, preserve the tabs cleanly.
3. "clone_repeat" (2. CHANGEABLE multi-party or 3. REPLACEABLE body/table groups — sustain structure): On the FIRST block ONLY of a repeatable group:
   - Changeable repeatable: elaborate_petitioner, elaborate_respondent, interim_relief, prayer (parties/prayers added or removed to match petition count).
   - Entirely Replaceable while sustaining exact format & table geometry: fact_paragraph, ground_paragraph, brief_of_case (Subject Matter in Brief), chronology_row (Chronology table rows), annexure_row (List of Documents & Index table rows).
   Provide repeatedItems (clean individual paragraphs matching template register WITHOUT redundant manual number/letter prefixes for numbered/lettered facts or grounds — backend applies exact prototype numbering automatically) OR repeatedRows (for table_row), AND put all subsequent old-case blocks of that group in surplusNodeIdsToDelete.
4. "delete": For surplus old-case blocks after a clone_repeat block, old personal advocate names, disabled optional sections (chronology when includeChronology is false; brief_of_case when includeBriefOfCase is false; interim_relief when interimRelief is empty).
5. Preserve ALL redaction tokens such as [PETITIONER_1_NAME], [CASE_NO_REDACTED], [CRIME_AND_PS_REDACTED] VERBATIM. NEVER invent facts, citations, or names, and NEVER introduce Writ/Art. 226 boilerplate into non-writ proceedings or switch IPC/CrPC <-> BNS/BNSS.

NEW CASE INPUTS TO MAP:
${JSON.stringify(caseContextSummary)}

TEMPLATE BLOCKS (Chunk ${Math.floor(offset / CHUNK_SIZE) + 1}, items ${offset + 1}..${offset + chunk.length} of ${templateNodes.length}):
${JSON.stringify(chunk)}
`.trim();

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: promptText,
          config: {
            systemInstruction: PERMANENT_AI_DRAFTING_RULES,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  nodeId: { type: Type.STRING },
                  action: {
                    type: Type.STRING,
                    enum: ['keep', 'replace', 'clone_repeat', 'delete'],
                  },
                  newText: { type: Type.STRING },
                  repeatedItems: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  repeatedRows: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  surplusNodeIdsToDelete: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                },
                required: ['nodeId', 'action'],
              },
            },
          },
        });

        const parsed = JSON.parse((response.text ?? '[]').trim());
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && typeof item.nodeId === 'string' && item.action) {
              decisionMap.set(item.nodeId, item);
            }
          }
        }
      }

      res.json({
        decisions: Array.from(decisionMap.values()),
        model: 'gemini-4-hydrogen',
        generatedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unexpected error during AI selective template picking.';
      console.error('AI selective template plan error:', message);
      res.status(502).json({
        error: `AI selective template content picker failed: ${message}`,
      });
    }
  });

  app.post('/api/template/clone-export', async (req, res) => {
    const { archiveBase64, fileName, operations } = req.body || {};
    if (!archiveBase64 || !fileName || !Array.isArray(operations)) {
      res.status(400).json({
        error: 'archiveBase64, fileName, and operations array are required.',
      });
      return;
    }

    try {
      const buffer = Buffer.from(archiveBase64, 'base64');
      const result = await cloneAndPatchTemplateArchive(
        buffer,
        String(fileName),
        operations as CloneEditOperation[]
      );
      res.json({
        clonedBase64: Buffer.from(result.clonedBytes).toString('base64'),
        archiveFormat: result.archiveFormat,
        mimeType: result.mimeType,
        stats: result.stats,
        integrity: result.integrity,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unable to clone template archive.';
      console.error('Template clone export error:', message);
      res.status(500).json({ error: `Template cloning failed: ${message}` });
    }
  });

  app.post('/api/template/apply-format-edits', async (req, res) => {
    const { archiveBase64, fileName, edits } = req.body || {};
    if (!archiveBase64 || !fileName) {
      res.status(400).json({ error: 'archiveBase64 and fileName are required.' });
      return;
    }

    try {
      const buffer = Buffer.from(archiveBase64, 'base64');
      const result = await applyFormatEditsToArchive(
        buffer,
        String(fileName),
        (edits || {}) as TemplateFormatEditPayload
      );
      res.json({
        updatedBase64: Buffer.from(result.updatedBytes).toString('base64'),
        archiveFormat: result.archiveFormat,
        blueprint: result.blueprint,
        extractedText: result.extractedText,
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unable to apply format/spacing edits to template archive.';
      console.error('Template format edit error:', message);
      res.status(500).json({ error: `Applying format edits failed: ${message}` });
    }
  });

  return app;
}
