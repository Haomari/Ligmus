import { Grade, GradeKind } from '@/types/librus';
import { decodeHtmlEntities } from './html';

/**
 * Parses standard Polish numeric grades (0-6, with optional leading/trailing + or -).
 * Returns null for non-numeric symbols (+, -, np, bz, nb) and descriptive text grades (T).
 */
export function parseNumericGradeValue(rawValue: string): number | null {
  const clean = (rawValue || '').trim();
  if (!clean) return null;

  const trailingMod = clean.match(/^([0-6])([+-])?$/);
  if (trailingMod) {
    const base = Number(trailingMod[1]);
    const mod = trailingMod[2];
    if (mod === '+') return base + 0.5;
    if (mod === '-') return Math.max(0, base - 0.25);
    return base;
  }

  const leadingMod = clean.match(/^([+-])([1-6])$/);
  if (leadingMod) {
    const mod = leadingMod[1];
    const base = Number(leadingMod[2]);
    return mod === '+' ? base + 0.5 : Math.max(0, base - 0.25);
  }

  return null;
}

/**
 * Classifies a Librus grade into the 3-way model:
 * - 'numeric': standard 0-6 grades (with optional +/- modifiers)
 * - 'text': Librus descriptive text grades ('T' badge or text content)
 * - 'symbol': non-numeric activity/status marks (+, -, np, bz, nb, zw, etc.)
 */
export function classifyGrade(
  rawValue: string,
  options?: { detailPath?: string; textValue?: string }
): { gradeKind: GradeKind; numericValue: number } {
  const clean = (rawValue || '').trim();
  const hasText = Boolean(options?.textValue && options.textValue.trim().length > 0);
  const isDescriptivePath = Boolean(
    options?.detailPath && /opisow/i.test(options.detailPath)
  );

  const isInlineDescriptiveText = clean.length > 4 && /\s/.test(clean);

  if (clean === 'T' || hasText || isDescriptivePath || isInlineDescriptiveText) {
    return { gradeKind: 'text', numericValue: 0 };
  }

  const num = parseNumericGradeValue(clean);
  if (num !== null) {
    return { gradeKind: 'numeric', numericValue: num };
  }

  return { gradeKind: 'symbol', numericValue: 0 };
}

/**
 * Backward-compatible resolver for cached or freshly parsed Grade objects.
 */
export function resolveGradeKind(
  grade: Pick<Grade, 'value' | 'gradeKind' | 'textValue' | 'detailPath'>
): GradeKind {
  if (
    grade.gradeKind === 'numeric' ||
    grade.gradeKind === 'text' ||
    grade.gradeKind === 'symbol'
  ) {
    return grade.gradeKind;
  }
  return classifyGrade(grade.value, {
    detailPath: grade.detailPath,
    textValue: grade.textValue,
  }).gradeKind;
}

/**
 * Returns true only when Librus explicitly provided a numeric weight.
 */
export function hasRealWeight(weight?: number | null): weight is number {
  return typeof weight === 'number' && Number.isFinite(weight) && weight >= 0;
}

/**
 * Extracts the descriptive text value from a Librus `/przegladaj_oceny/szczegoly/{id}` HTML page.
 * Handles the standard table layout:
 *   <tr><th>Ocena</th><td>próbna matura pp 22p/44%</td></tr>
 *   (or <td>Ocena</td><td>...</td>)
 */
export function parseTextGradeDetailFromHtml(html: string): string | null {
  if (!html) return null;

  const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let match: RegExpExecArray | null;
  while ((match = rowRegex.exec(html)) !== null) {
    const rowHtml = match[1];
    const cells = [...rowHtml.matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) =>
      decodeHtmlEntities(c[1] || '', { stripTags: true, preserveNewlines: true })
        .replace(/[ \t]+/g, ' ')
        .trim()
    );
    if (cells.length < 2) continue;

    const label = cells[0].replace(/:+$/, '').trim().toLowerCase();
    if (label === 'ocena' || label === 'treść oceny' || label === 'tresc oceny') {
      const candidate = cells[1].trim();
      if (candidate && candidate !== 'T' && candidate !== '-') {
        return candidate;
      }
    }
  }

  return null;
}
