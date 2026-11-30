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
import { ChamberStorageManager } from './storage.ts';
import { ChamberDatabase } from './db.ts';
import { ChamberServerController } from './networkManager.ts';
import { mountCentralRoutes } from './centralRoutes.ts';
import type {
  CloneEditOperation,
  MentionMemoFieldKey,
  MentionMemoSlotMapping,
  TemplateSlotRole,
} from '../src/types/legal';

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
  explicitKey?: string,
  dbFallbackKey?: string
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

  const dbKey = typeof dbFallbackKey === 'string' ? dbFallbackKey.trim() : '';
  if (dbKey && dbKey !== 'MY_GEMINI_API_KEY') {
    return { apiKey: dbKey, source: 'chamber_app' };
  }

  const envKey = process.env.GEMINI_API_KEY?.trim();
  if (envKey && envKey !== 'MY_GEMINI_API_KEY') {
    return { apiKey: envKey, source: 'server_env' };
  }

  return { source: 'none' };
}

function createGeminiClient(
  req?: express.Request,
  explicitKey?: string,
  dbFallbackKey?: string
): GoogleGenAI | null {
  const { apiKey } = resolveApiKeySource(req, explicitKey, dbFallbackKey);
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

export interface CreateApiAppOptions {
  dataDir?: string;
  defaultPort?: number;
}

export function createApiApp(options?: CreateApiAppOptions): express.Express {
  const app = express();
  app.use(express.json({ limit: '30mb' }));

  const resolvedDataDir =
    options?.dataDir ||
    process.env.CHAMBER_DATA_DIR ||
    (process.env.VERCEL ? '/tmp/Chamber Draft' : undefined);
  const storage = new ChamberStorageManager(resolvedDataDir);
  const db = new ChamberDatabase(storage);
  const defaultPort = options?.defaultPort || Number(process.env.PORT) || 3000;
  const serverController = new ChamberServerController(storage, db, defaultPort);

  app.locals.chamberRuntime = {
    storage,
    db,
    serverController,
  };

  const { requireAuth, requireAdmin } = mountCentralRoutes(app, {
    db,
    storage,
    serverController,
  });

  const getServerFallbackGeminiKey = () => db.getSettings().customGeminiApiKey;

  app.get('/api/health', (req, res) => {
    const { apiKey, source } = resolveApiKeySource(req, undefined, getServerFallbackGeminiKey());
    const aiConfigured = Boolean(apiKey);
    const config = serverController.getConfig();
    res.json({
      status: 'ok',
      aiConfigured,
      keySource: source,
      mode: process.env.NODE_ENV === 'production' ? 'production' : 'development',
      networkHostingEnabled: config.networkHostingEnabled,
      serverRunning: serverController.isLanAccessAllowedOnPrimaryPort(),
    });
  });

  app.post('/api/ai/verify-key', requireAdmin, async (req, res) => {
    const candidateKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : undefined;
    const { apiKey, source } = resolveApiKeySource(req, candidateKey, getServerFallbackGeminiKey());
    if (!apiKey) {
      res.status(400).json({
        ok: false,
        keySource: 'none',
        error: 'Enter a Gemini API key in Chamber Setup or configure GEMINI_API_KEY on the server.',
      });
      return;
    }

    const ai = createGeminiClient(req, candidateKey, getServerFallbackGeminiKey());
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

  app.post('/api/ai/draft', requireAuth, async (req, res) => {
    const ai = createGeminiClient(req, undefined, getServerFallbackGeminiKey());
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

  app.post('/api/ai/refine-rough', requireAuth, async (req, res) => {
    const ai = createGeminiClient(req, undefined, getServerFallbackGeminiKey());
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

  app.post('/api/ai/brief', requireAuth, async (req, res) => {
    const ai = createGeminiClient(req, undefined, getServerFallbackGeminiKey());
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

  app.post('/api/template/inspect', requireAuth, async (req, res) => {
    const { archiveBase64, fileName, useAI } = req.body || {};
    if (!archiveBase64 || !fileName) {
      res.status(400).json({ error: 'archiveBase64 and fileName are required.' });
      return;
    }

    try {
      const buffer = Buffer.from(archiveBase64, 'base64');
      const inspected = await inspectTemplateArchive(buffer, String(fileName));
      let blueprint = inspected.blueprint;

      const ai = useAI !== false ? createGeminiClient(req, undefined, getServerFallbackGeminiKey()) : null;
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

  app.post('/api/template/fit-content', requireAuth, async (req, res) => {
    const ai = createGeminiClient(req, undefined, getServerFallbackGeminiKey());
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

  app.post('/api/template/ai-selective-plan', requireAuth, async (req, res) => {
    const ai = createGeminiClient(req, undefined, getServerFallbackGeminiKey());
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

  app.post('/api/template/clone-export', requireAuth, async (req, res) => {
    const {
      archiveBase64,
      fileName,
      operations,
      skipCourtTitlePageBreaks,
      enforceLineSpacing,
      counselAnchorNodeId,
      minBlankLinesBeforeCounsel,
    } = req.body || {};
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
        operations as CloneEditOperation[],
        {
          skipCourtTitlePageBreaks: Boolean(skipCourtTitlePageBreaks),
          enforceLineSpacing:
            typeof enforceLineSpacing === 'number' && enforceLineSpacing > 0
              ? enforceLineSpacing
              : undefined,
          counselAnchorNodeId:
            typeof counselAnchorNodeId === 'string' ? counselAnchorNodeId : undefined,
          minBlankLinesBeforeCounsel:
            typeof minBlankLinesBeforeCounsel === 'number' ? minBlankLinesBeforeCounsel : undefined,
        }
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

  app.post('/api/template/apply-format-edits', requireAdmin, async (req, res) => {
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

  app.post('/api/mention-memo/inspect', requireAuth, async (req, res) => {
    const { archiveBase64, fileName, useAI } = req.body || {};
    if (!archiveBase64 || !fileName) {
      res.status(400).json({ error: 'archiveBase64 and fileName are required.' });
      return;
    }

    try {
      const buffer = Buffer.from(archiveBase64, 'base64');
      const inspected = await inspectTemplateArchive(buffer, String(fileName));
      const blueprint = inspected.blueprint;
      const nodes = blueprint.nodes || [];

      const detectMentionMemoFieldFromLabel = (
        raw: string
      ): MentionMemoFieldKey | undefined => {
        const s = raw.toLowerCase();
        if (/\{\{\s*court|\{\{\s*bench_name/i.test(s)) return 'court_bench';
        if (/\{\{\s*(?:institution_no|instituition_no|filing_no)/i.test(s)) return 'institution_no';
        if (/\{\{\s*(?:case_no|case_number)/i.test(s)) return 'case_number';
        if (/\{\{\s*(?:proceeding|case_type)/i.test(s)) return 'proceeding_type';
        if (/\{\{\s*(?:petitioner|applicant|appellant)/i.test(s)) return 'petitioner_name';
        if (/\{\{\s*(?:respondent|non_applicant)/i.test(s)) return 'respondent_name';
        if (/\{\{\s*cause_title/i.test(s)) return 'cause_title';
        if (/\{\{\s*(?:office_default|default)/i.test(s)) return 'office_defaults';
        if (/\{\{\s*(?:reason_for_posting|posting_reason)/i.test(s)) return 'reason_for_posting';
        if (/\{\{\s*(?:prayed_posting_date|posting_date|prayed_date)/i.test(s)) return 'prayed_posting_date';
        if (/\{\{\s*(?:court_room|court_no|bench)/i.test(s)) return 'bench_court_no';
        if (/\{\{\s*(?:list|item_no|serial)/i.test(s)) return 'list_item_no';
        if (/\{\{\s*(?:mention_date|today_date|date)/i.test(s)) return 'mention_date';
        if (/\{\{\s*(?:urgency|reason|ground|purpose|subject)/i.test(s)) return 'urgency_reason';
        if (/\{\{\s*counsel_block/i.test(s)) return 'counsel_block';
        if (/\{\{\s*(?:advocate|counsel_name)/i.test(s)) return 'counsel_name';
        if (/\{\{\s*(?:counsel_side|appearing_for|party_represented)/i.test(s)) return 'counsel_side';
        if (/\{\{\s*(?:enrollment|mobile|phone|contact)/i.test(s)) return 'counsel_contact';
        if (/\{\{\s*place/i.test(s)) return 'place';

        // Exact user Mention Memo labels first (order matters!)
        if (/\b(?:institui?tion\s*(?:no\.?|number)|filing\s*(?:no\.?|number))\b/i.test(s)) {
          return 'institution_no';
        }
        if (/\b(?:office\s+pointed\s+out|any\s+default|office\s+default|defaults?\s*[:\-?])/i.test(s)) {
          return 'office_defaults';
        }
        if (/\b(?:date\s+for\s+which\s+(?:the\s+)?posting\s+is\s+prayed|posting\s+(?:is\s+)?prayed|prayed\s+(?:posting\s+)?date|date\s+prayed)\b/i.test(s)) {
          return 'prayed_posting_date';
        }
        if (/\b(?:reason\s+for\s+posting|purpose\s+of\s+posting|posting\s+reason)\b/i.test(s)) {
          return 'reason_for_posting';
        }
        if (/\b(?:urgency|reason\s+for\s+mention|grounds?\s+for\s+mention|brief\s+reason|why\s+urgent)\b/i.test(s)) {
          return 'urgency_reason';
        }
        if (/\b(?:court\s*(?:room|no\.?)|before\s+hon|hon'?ble\s+bench|bench\s*(?:no\.?)?)\b/i.test(s)) {
          return 'bench_court_no';
        }
        if (/\b(?:item\s*no\.?|sl\.?\s*no\.?|serial\s*no\.?|cause\s*list|motion\s*list|list\s*type|listed\s*(?:at|on|in))\b/i.test(s)) {
          return 'list_item_no';
        }
        if (/\b(?:case\s*no\.?|case\s*number|w\.?p\.?\s*no|m\.?cr\.?c\.?\s*no|cr\.?a\.?\s*no|cr\.?r\.?\s*no|c\.?r\.?\s*no|f\.?a\.?\s*no|s\.?a\.?\s*no|m\.?a\.?\s*no)\b/i.test(s)) {
          return 'case_number';
        }
        if (/\b(?:nature\s+of\s+case|case\s+type|proceeding)\b/i.test(s)) {
          return 'proceeding_type';
        }
        if (/\b(?:cause\s*title|parties|title\s+of\s+case)\b/i.test(s)) {
          return 'cause_title';
        }
        if (/\b(?:petitioner|applicant|appellant|revisionist|plaintiff|complainant)\b/i.test(s) && !/\bcounsel\s+for\b/i.test(s)) {
          return 'petitioner_name';
        }
        if (/\b(?:respondent|non[-\s]?applicant|defendant|opposite\s+party)\b/i.test(s) && !/\bcounsel\s+for\b/i.test(s)) {
          return 'respondent_name';
        }
        if (/\b(?:mention(?:ing)?\s*date|dated|date\s+of\s+(?:mention|filing))\b|^date\s*[:\-–]?/i.test(s.trim())) {
          return 'mention_date';
        }
        if (/(?:adv\.?\s*|advocate\s*)?shalom\s+benjamin\b/i.test(s)) {
          return /\bcounsel\s+for\b/i.test(s) ? 'counsel_block' : 'counsel_name';
        }
        if (/\b(?:counsel\s+for|advocate\s+for|appearing\s+for)\b/i.test(s)) {
          return 'counsel_side';
        }
        if (/\b(?:enrollment|enrol|bar\s+no|mobile|mob\.?|phone|contact|chamber)\b/i.test(s)) {
          return 'counsel_contact';
        }
        if (/\b(?:counsel|advocate|name\s+of\s+counsel)\b/i.test(s)) {
          return 'counsel_name';
        }
        if (/^place\b|\bplace\s*[:\-–]/i.test(s.trim())) {
          return 'place';
        }
        return undefined;
      };

      const versusIdx = nodes.findIndex((n) =>
        /^\s*(?:VERSUS|VS\.?|V\/S\.?)\s*$/i.test(n.text.trim())
      );

      let expectUrgencyBodyNext = false;

      const slotMappings: MentionMemoSlotMapping[] = nodes.map((node, idx) => {
        const trimmed = node.text.trim();
        const base: MentionMemoSlotMapping = {
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          originalText: node.text,
          cells: node.cells,
          action: 'keep',
        };

        if (!trimmed) return base;

        // Constant static headings & 4th line ("Special Request by the Petitioner for urgently listing the case")
        if (
          /^\s*(?:MENTION\s+MEMO|MEMO\s+FOR\s+URGENT\s+HEARING|URGENT\s+MENTION\s+(?:MEMO|SLIP)|MEMO\s+OF\s+MENTIONING|VERSUS|VS\.?|V\/S\.?)\s*$/i.test(
            trimmed
          ) ||
          /special\s+request\s+by\s+the\s+(?:petitioner|applicant|appellant).*urgently\s+listing/i.test(
            trimmed
          )
        ) {
          return { ...base, action: 'keep' };
        }

        // Table rows
        if (node.kind === 'table_row' && node.cells && node.cells.length >= 2) {
          const cells = node.cells;
          const nonEmptyCols = cells
            .map((c, ci) => ({ text: c.trim(), ci }))
            .filter((c) => c.text.length > 0);

          // Check for multi-cell footer / cause row (e.g. Left: "Date: ____" | Right: "Shalom Benjamin\nCounsel for ...")
          const rightCellText = cells[cells.length - 1];
          const hasCounselInRight = /\b(?:counsel\s+for|advocate|shalom\s+benjamin)\b/i.test(
            rightCellText
          );
          const hasDateOrPlaceInLeft = /\b(?:date|place)\b/i.test(cells[0]);
          if (hasCounselInRight && hasDateOrPlaceInLeft && cells.length >= 2) {
            const rightHasBoth =
              /\bcounsel\s+for\b/i.test(rightCellText) &&
              (rightCellText.includes('\n') || /shalom\s+benjamin/i.test(rightCellText));
            const rightField: MentionMemoFieldKey = rightHasBoth
              ? 'counsel_block'
              : /shalom\s+benjamin/i.test(rightCellText)
                ? 'counsel_name'
                : 'counsel_side';
            const leftColon = cells[0].match(/^([A-Za-z\s]+[:\-–]\s*)/);
            return {
              ...base,
              action: 'replace',
              fieldKey: rightField,
              targetCellIndex: cells.length - 1,
              cellMappings: [
                {
                  cellIndex: 0,
                  fieldKey: /^\s*place\b/i.test(cells[0]) ? 'place' : 'mention_date',
                  prefixLabel: leftColon ? leftColon[1] : undefined,
                },
                {
                  cellIndex: cells.length - 1,
                  fieldKey: rightField,
                },
              ],
            };
          }

          // Any cell explicitly containing sample counsel name "Shalom Benjamin"
          const shalomCellIdx = cells.findIndex((c) => /shalom\s+benjamin/i.test(c));
          if (shalomCellIdx !== -1) {
            const cText = cells[shalomCellIdx];
            return {
              ...base,
              action: 'replace',
              fieldKey: /\bcounsel\s+for\b/i.test(cText) ? 'counsel_block' : 'counsel_name',
              targetCellIndex: shalomCellIdx,
            };
          }

          // Cause title row: [Petitioner Name, "...PETITIONER"]
          if (
            nonEmptyCols.length >= 2 &&
            /\.{2,}\s*(?:PETITIONER|APPLICANT|APPELLANT|REVISIONIST)/i.test(
              cells[cells.length - 1]
            )
          ) {
            return {
              ...base,
              action: 'replace',
              fieldKey: 'petitioner_name',
              targetCellIndex: 0,
            };
          }
          if (
            nonEmptyCols.length >= 2 &&
            /\.{2,}\s*(?:RESPONDENT|NON[-\s]?APPLICANT)/i.test(cells[cells.length - 1])
          ) {
            return {
              ...base,
              action: 'replace',
              fieldKey: 'respondent_name',
              targetCellIndex: 0,
            };
          }

          // Label | Value (or S.No | Label | : | Value)
          const valueIdx = cells.length - 1;
          const labelCandidate = cells.slice(0, valueIdx).join(' ').trim();
          const detectedKey =
            detectMentionMemoFieldFromLabel(labelCandidate) ||
            detectMentionMemoFieldFromLabel(cells[valueIdx]);

          // Skip table header rows like "Particulars | Details"
          if (
            /^\s*(?:s\.?\s*no\.?|sl\.?\s*no\.?|particulars)\s*$/i.test(cells[0].trim()) &&
            /^\s*(?:details|description|particulars|remarks)\s*$/i.test(cells[valueIdx].trim())
          ) {
            return { ...base, action: 'keep' };
          }

          if (detectedKey) {
            return {
              ...base,
              action: 'replace',
              fieldKey: detectedKey,
              targetCellIndex: valueIdx,
            };
          }

          // Blank/placeholder cell in table row
          if (/^[\s_.\-\[\]]+$/.test(cells[valueIdx].trim()) || /\{\{/.test(cells[valueIdx])) {
            return {
              ...base,
              action: 'replace',
              fieldKey: 'custom',
              targetCellIndex: valueIdx,
              customLabel: labelCandidate.replace(/[:\-–]+$/, '').trim() || `Field ${idx + 1}`,
            };
          }

          return base;
        }

        // Paragraph / Heading handling
        if (expectUrgencyBodyNext) {
          expectUrgencyBodyNext = false;
          if (!/^(?:Place|Date|Counsel|Advocate|Dated)/i.test(trimmed)) {
            return {
              ...base,
              action: 'replace',
              fieldKey: 'urgency_reason',
            };
          }
        }

        // Court heading
        if (
          /IN\s+THE\s+HIGH\s+COURT\s+OF|IN\s+THE\s+COURT\s+OF/i.test(trimmed) ||
          /^\s*(?:AT\s+(?:JABALPUR|INDORE|GWALIOR)|PRINCIPAL\s+SEAT|BENCH\s+AT)\b/i.test(trimmed)
        ) {
          if (/\bAT\s+(?:JABALPUR|INDORE|GWALIOR)\b/i.test(trimmed) || /IN\s+THE\s+COURT\s+OF/i.test(trimmed)) {
            return { ...base, action: 'replace', fieldKey: 'court_bench' };
          }
          return { ...base, action: 'keep' };
        }

        // Pure heading for Urgency Reason followed by body paragraph
        if (
          /^(?:\d+\.?\s*)?(?:REASON|URGENCY|GROUNDS?\s+FOR\s+MENTION(?:ING)?|BRIEF\s+REASON|SUBJECT\s+MATTER)\s*:?\s*$/i.test(
            trimmed
          )
        ) {
          expectUrgencyBodyNext = true;
          return { ...base, action: 'keep' };
        }

        // Cause title lines adjacent to VERSUS
        if (versusIdx !== -1) {
          if (idx === versusIdx - 1 || (idx === versusIdx - 2 && /^\.{2,}/.test(nodes[versusIdx - 1]?.text.trim() || ''))) {
            return { ...base, action: 'replace', fieldKey: 'petitioner_name' };
          }
          if (idx === versusIdx + 1) {
            return { ...base, action: 'replace', fieldKey: 'respondent_name' };
          }
        }

        // Single-line "Petitioner Vs. Respondent"
        if (/\s+(?:vs\.?|versus|v\/s\.?)\s+/i.test(trimmed) && trimmed.length < 180) {
          return { ...base, action: 'replace', fieldKey: 'cause_title' };
        }

        // Tokenized line
        if (/\{\{[A-Z0-9_]+\}\}/.test(trimmed)) {
          const k = detectMentionMemoFieldFromLabel(trimmed) || 'custom';
          return {
            ...base,
            action: 'replace',
            fieldKey: k,
            customLabel: k === 'custom' ? trimmed.slice(0, 40) : undefined,
          };
        }

        // Label : Value inline pattern (handle both colon and question mark e.g. "Whether office pointed out any default(s):")
        const labelMatch = trimmed.match(/^([A-Za-z0-9\s./()'&?,-]{2,64}?\s*[:\-–?])\s*(.*)$/);
        if (labelMatch) {
          const prefix = labelMatch[1];
          const detected = detectMentionMemoFieldFromLabel(prefix) || detectMentionMemoFieldFromLabel(trimmed);
          if (detected) {
            return {
              ...base,
              action: 'replace',
              fieldKey: detected,
              prefixLabel: `${prefix} `,
            };
          }
          if (/^[\s_.\-\[\]]+$/.test(labelMatch[2])) {
            return {
              ...base,
              action: 'replace',
              fieldKey: 'custom',
              prefixLabel: `${prefix} `,
              customLabel: prefix.replace(/[:\-–?]+$/, '').trim(),
            };
          }
        }

        // Combined Advocate Name + Counsel for ... in one paragraph
        if (trimmed.includes('\n') && /\bcounsel\s+for\b/i.test(trimmed)) {
          return { ...base, action: 'replace', fieldKey: 'counsel_block' };
        }

        // Direct role/keyword match without colon
        if (/^\s*\.{0,6}\s*(?:COUNSEL|ADVOCATE)\s+FOR\b/i.test(trimmed)) {
          return { ...base, action: 'replace', fieldKey: 'counsel_side' };
        }

        // Line immediately preceding "Counsel for ..." is the Advocate Name
        const nextTrimmed = nodes[idx + 1]?.text.trim() || '';
        if (/^\s*\.{0,6}\s*(?:COUNSEL|ADVOCATE)\s+FOR\b/i.test(nextTrimmed)) {
          return { ...base, action: 'replace', fieldKey: 'counsel_name' };
        }

        const directKey = detectMentionMemoFieldFromLabel(trimmed);
        if (directKey) {
          return { ...base, action: 'replace', fieldKey: directKey };
        }

        return base;
      });

      // Optional Cloud AI refinement for tricky custom Mention Memo layouts
      const ai = useAI !== false ? createGeminiClient(req, undefined, getServerFallbackGeminiKey()) : null;
      if (ai && nodes.length > 0 && nodes.length <= 120) {
        try {
          const validKeys: MentionMemoFieldKey[] = [
            'court_bench',
            'proceeding_type',
            'institution_no',
            'case_number',
            'petitioner_name',
            'respondent_name',
            'cause_title',
            'office_defaults',
            'reason_for_posting',
            'urgency_reason',
            'prayed_posting_date',
            'bench_court_no',
            'list_item_no',
            'mention_date',
            'counsel_name',
            'counsel_side',
            'counsel_block',
            'counsel_contact',
            'place',
            'custom',
          ];
          const validKeySet = new Set<string>(validKeys);
          const outline = slotMappings.map((m) => ({
            nodeId: m.nodeId,
            kind: m.kind,
            text: m.originalText.slice(0, 220),
            cells: m.cells,
            currentAction: m.action,
            currentFieldKey: m.fieldKey || null,
          }));

          const aiResp = await ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: `Analyze this uploaded single-page Mention Memo (.docx/.odt) structure and map each block to whether it should stay "keep" verbatim (static titles/headings/boilerplate such as "MENTION MEMO", "Special Request by the Petitioner for urgently listing the case", "VERSUS") or "replace" with a dynamic Mention Memo field.\n\nBLOCKS:\n${JSON.stringify(outline)}`,
            config: {
              systemInstruction:
                'You are inspecting an Indian High Court / District Court single-page Mention Memo template. Keep static headings ("MENTION MEMO", "Special Request by the Petitioner for urgently listing the case", "VERSUS") as action "keep". Map variable slots accurately: Institution No. -> institution_no; Whether office pointed out any default(s) -> office_defaults; Reason for Posting -> reason_for_posting; Urgency -> urgency_reason; Date for which posting is prayed -> prayed_posting_date; Today Date -> mention_date; Advocate name (including "Shalom Benjamin" in any casing) -> counsel_name; Counsel for Applicant/Appellant/Respondent -> counsel_side (or counsel_block if both advocate name and counsel line are in the same block/cell). For label:value paragraphs, set prefixLabel to exact label plus space. For table rows, set targetCellIndex.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    nodeId: { type: Type.STRING },
                    action: { type: Type.STRING, enum: ['keep', 'replace'] },
                    fieldKey: { type: Type.STRING, enum: validKeys },
                    targetCellIndex: { type: Type.INTEGER },
                    prefixLabel: { type: Type.STRING },
                  },
                  required: ['nodeId', 'action'],
                },
              },
            },
          });

          const parsed = JSON.parse((aiResp.text ?? '[]').trim()) as Array<{
            nodeId?: string;
            action?: 'keep' | 'replace';
            fieldKey?: string;
            targetCellIndex?: number;
            prefixLabel?: string;
          }>;
          const aiMap = new Map(parsed.filter((p) => p.nodeId).map((p) => [p.nodeId!, p]));
          for (let i = 0; i < slotMappings.length; i++) {
            const m = slotMappings[i];
            const aiItem = aiMap.get(m.nodeId);
            if (!aiItem) continue;
            // Preserve deterministic multi-cell footer mapping if already detected
            if (m.cellMappings && m.cellMappings.length > 1) continue;
            if (aiItem.action === 'keep') {
              slotMappings[i] = {
                nodeId: m.nodeId,
                xmlPart: m.xmlPart,
                kind: m.kind,
                originalText: m.originalText,
                cells: m.cells,
                action: 'keep',
              };
            } else if (aiItem.action === 'replace' && aiItem.fieldKey && validKeySet.has(aiItem.fieldKey)) {
              const safeCellIdx =
                m.kind === 'table_row' && m.cells && m.cells.length > 0
                  ? Math.max(
                      0,
                      Math.min(
                        m.cells.length - 1,
                        typeof aiItem.targetCellIndex === 'number'
                          ? aiItem.targetCellIndex
                          : m.targetCellIndex ?? m.cells.length - 1
                      )
                    )
                  : undefined;
              slotMappings[i] = {
                ...m,
                action: 'replace',
                fieldKey: aiItem.fieldKey as MentionMemoFieldKey,
                targetCellIndex: safeCellIdx,
                prefixLabel:
                  typeof aiItem.prefixLabel === 'string' && aiItem.prefixLabel.trim()
                    ? aiItem.prefixLabel
                    : m.prefixLabel,
              };
            }
          }
        } catch (aiErr) {
          console.warn('AI mention memo mapping fallback to deterministic:', aiErr);
        }
      }

      res.json({
        archiveFormat: inspected.archiveFormat,
        blueprint,
        extractedText: inspected.extractedText,
        slotMappings,
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unable to inspect Mention Memo template archive.';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/mention-memo/polish-urgency', requireAuth, async (req, res) => {
    const ai = createGeminiClient(req, undefined, getServerFallbackGeminiKey());
    if (!ai) {
      res.status(503).json({
        error:
          'Cloud AI key is not configured. Add your Gemini API key in Customize Chamber → AI Engine & API Setup, or edit the urgency note directly.',
      });
      return;
    }

    const payload = req.body || {};
    const rawReason = String(payload.urgencyReason || '').trim();
    if (!rawReason) {
      res.status(400).json({ error: 'Enter a brief urgency reason first to polish it.' });
      return;
    }

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Rewrite the following Mention Memo urgency reason into crisp, respectful, 2-4 line High Court of Madhya Pradesh mentioning prose suitable for a single-page Mention Memo.\n\nCourt: ${payload.court || 'High Court of Madhya Pradesh'}\nCase Type & No.: ${payload.proceedingType || 'Petition'} ${payload.caseNumber || ''}\nRaw Urgency Note: ${rawReason}\n\nSTRICT RULES: Preserve every supplied date, custody period, or fact verbatim. Do NOT invent any new facts, dates, or citations. Keep it concise so the Mention Memo fits on ONE page.`,
        config: {
          systemInstruction: PERMANENT_AI_DRAFTING_RULES,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              polishedUrgency: { type: Type.STRING },
            },
            required: ['polishedUrgency'],
          },
        },
      });
      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json({
        polishedUrgency: String(parsed.polishedUrgency || rawReason).trim(),
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unable to polish Mention Memo urgency reason.';
      res.status(502).json({ error: message });
    }
  });

  return app;
}
