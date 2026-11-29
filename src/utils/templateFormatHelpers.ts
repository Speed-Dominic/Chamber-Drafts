import type { MasterTemplate } from '../types/legal';

export type SavedFormatSourceFilter = 'all' | 'uploaded' | 'builder';

export function filterSavedTemplates(
  templates: MasterTemplate[],
  searchQuery: string,
  sourceFilter: SavedFormatSourceFilter
): MasterTemplate[] {
  const q = searchQuery.trim().toLowerCase();

  return templates.filter((tpl) => {
    const isBinary = Boolean(tpl.docxBinaryBase64) || tpl.builderMode === 'uploaded-file';
    if (sourceFilter === 'uploaded' && !isBinary) return false;
    if (sourceFilter === 'builder' && isBinary) return false;

    if (!q) return true;

    const haystack = [
      tpl.name,
      tpl.proceedingName,
      tpl.court,
      tpl.language,
      tpl.fileName,
      tpl.statutoryRegime,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    return haystack.includes(q);
  });
}

export function formatMarginSummary(tpl: MasterTemplate): string {
  const m = tpl.pageSetup?.margins;
  if (m) {
    return `L ${m.left.toFixed(2)}" · R ${m.right.toFixed(2)}" · T ${m.top.toFixed(2)}" · B ${m.bottom.toFixed(2)}"`;
  }
  const raw = tpl.formattingMeta?.margins;
  if (!raw) return 'Standard A4 Margins';
  return raw
    .replace(/Left\s+/gi, 'L ')
    .replace(/Right\s+/gi, 'R ')
    .replace(/Top\s+/gi, 'T ')
    .replace(/Bottom\s+/gi, 'B ');
}

export function formatBlueprintSummary(tpl: MasterTemplate): {
  primary: string;
  detail: string;
} {
  const bp = tpl.blueprint;
  if (bp && bp.summary) {
    const total = bp.summary.totalNodes ?? bp.nodes.length;
    const c1 = bp.summary.constantCount ?? 0;
    const c2 = bp.summary.changeableCount ?? 0;
    const c3 = bp.summary.replaceableCount ?? 0;
    return {
      primary: `${total} XML blocks`,
      detail: `${c1} Const · ${c2} Change · ${c3} Replace`,
    };
  }

  const partsCount = tpl.parts?.length || tpl.formattingMeta?.paragraphCount || 0;
  const enabledCount = tpl.parts ? tpl.parts.filter((p) => p.enabled).length : partsCount;
  return {
    primary: `${partsCount} ${partsCount === 1 ? 'part' : 'parts'}`,
    detail: tpl.parts ? `${enabledCount} active by default` : 'Multi-part layout',
  };
}
