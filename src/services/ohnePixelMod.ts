import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { Grade, SubjectGrades } from '@/types/librus';
import { APP_VERSION } from '@/services/updateService';
import { hasRealWeight, parseNumericGradeValue, resolveGradeKind } from '@/utils/grades';

export type GradeSoundTier = 1 | 2 | 3 | 4 | 5 | 6;

export interface CustomGradeSound {
  uri: string;
  name: string;
}

export interface OhnePixelSettings {
  enabled: boolean;
  soundEnabled: boolean;
  hapticsEnabled: boolean;
  customSounds: Partial<Record<GradeSoundTier, CustomGradeSound>>;
}

export interface OhnePixelGradesStore {
  seeded: boolean;
  knownFingerprints: Record<string, string>;
  unrevealedIds: string[];
}

export interface GradeCaseTierMeta {
  tier: GradeSoundTier;
  accent: string;
  accentGlow: string;
  bgTint: string;
  rarityLabel: string;
  isGoldJackpot: boolean;
}

export interface PendingGradeCase {
  subjectId: string;
  subjectName: string;
  grade: Grade;
  isPreview?: boolean;
}

const CACHE_SUBDIR = 'ligmus_cache';
const SETTINGS_FILE = 'ohnepixel_settings.json';
const GRADES_FILE = 'ohnepixel_grades.json';
const WEB_PREFIX = 'ligmus_cache_';
const webMem = new Map<string, string>();

const listeners = new Set<() => void>();

function notifyListeners(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore subscriber errors
    }
  });
}

export function subscribeOhnePixelChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isBetaOrDevOhnePixelBuild(): boolean {
  return Boolean(__DEV__ || APP_VERSION.includes('-'));
}

export function getDefaultOhnePixelSettings(): OhnePixelSettings {
  return {
    enabled: isBetaOrDevOhnePixelBuild(),
    soundEnabled: true,
    hapticsEnabled: true,
    customSounds: {},
  };
}

function getCacheDir(): Directory {
  const dir = new Directory(Paths.document, CACHE_SUBDIR);
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

function readJson<T>(fileName: string): T | null {
  if (Platform.OS === 'web') {
    const key = `${WEB_PREFIX}${fileName}`;
    try {
      const raw =
        (typeof window !== 'undefined' && window.localStorage
          ? window.localStorage.getItem(key)
          : null) ??
        webMem.get(key) ??
        null;
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      const fallback = webMem.get(key);
      if (!fallback) return null;
      try {
        return JSON.parse(fallback) as T;
      } catch {
        return null;
      }
    }
  }
  try {
    const file = new File(getCacheDir(), fileName);
    if (!file.exists) return null;
    const raw = file.textSync();
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson<T>(fileName: string, data: T): void {
  if (Platform.OS === 'web') {
    const key = `${WEB_PREFIX}${fileName}`;
    try {
      const raw = JSON.stringify(data);
      webMem.set(key, raw);
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(key, raw);
      }
    } catch {
      // Ignore web storage errors
    }
    return;
  }
  try {
    const file = new File(getCacheDir(), fileName);
    file.write(JSON.stringify(data));
  } catch {
    // Ignore disk write errors
  }
}

export function getOhnePixelSettings(): OhnePixelSettings {
  const defaults = getDefaultOhnePixelSettings();
  const saved = readJson<Partial<OhnePixelSettings>>(SETTINGS_FILE);
  if (!saved || typeof saved !== 'object') {
    return defaults;
  }
  return {
    enabled: typeof saved.enabled === 'boolean' ? saved.enabled : defaults.enabled,
    soundEnabled:
      typeof saved.soundEnabled === 'boolean' ? saved.soundEnabled : defaults.soundEnabled,
    hapticsEnabled:
      typeof saved.hapticsEnabled === 'boolean'
        ? saved.hapticsEnabled
        : defaults.hapticsEnabled,
    customSounds:
      saved.customSounds && typeof saved.customSounds === 'object'
        ? saved.customSounds
        : {},
  };
}

export function saveOhnePixelSettings(
  next: Partial<OhnePixelSettings>
): OhnePixelSettings {
  const current = getOhnePixelSettings();
  const merged: OhnePixelSettings = {
    ...current,
    ...next,
    customSounds: next.customSounds !== undefined ? next.customSounds : current.customSounds,
  };
  writeJson(SETTINGS_FILE, merged);

  // If user disables ohnePixel mod, reveal any currently waiting crates so turning it
  // back on later never re-hides grades they already read.
  if (current.enabled && !merged.enabled) {
    const store = getOhnePixelGradesStore();
    if (store.unrevealedIds.length > 0) {
      writeJson(GRADES_FILE, {
        ...store,
        unrevealedIds: [],
      });
    }
  }

  notifyListeners();
  return merged;
}

export function getOhnePixelGradesStore(): OhnePixelGradesStore {
  const saved = readJson<Partial<OhnePixelGradesStore>>(GRADES_FILE);
  if (!saved || typeof saved !== 'object') {
    return {
      seeded: false,
      knownFingerprints: {},
      unrevealedIds: [],
    };
  }
  return {
    seeded: Boolean(saved.seeded),
    knownFingerprints:
      saved.knownFingerprints && typeof saved.knownFingerprints === 'object'
        ? saved.knownFingerprints
        : {},
    unrevealedIds: Array.isArray(saved.unrevealedIds) ? saved.unrevealedIds : [],
  };
}

function buildGradeFingerprint(grade: Grade): string {
  const val = (grade.value || '').trim();
  const corrOrig = grade.correction?.originalValue
    ? grade.correction.originalValue.trim()
    : '';
  return `${val}|${corrOrig}`;
}

/**
 * Reconciles live grades with the persistent ohnePixel crate store.
 * - First run (unseeded): records all existing grades as known without creating crates.
 * - Subsequent runs while ohnePixel mod is ON: newly added numeric grades and newly
 *   posted numeric corrections (poprawki) are queued in `unrevealedIds`.
 * - Subsequent runs while ohnePixel mod is OFF: updates `knownFingerprints` silently
 *   so enabling the mod later won't retroactively wrap older grades.
 */
export function reconcileOhnePixelGrades(
  subjects: SubjectGrades[]
): { newlyLockedIds: string[]; unrevealedIds: string[] } {
  if (!subjects || subjects.length === 0) {
    const current = getOhnePixelGradesStore();
    return { newlyLockedIds: [], unrevealedIds: current.unrevealedIds };
  }

  const settings = getOhnePixelSettings();
  const store = getOhnePixelGradesStore();
  const nextFingerprints: Record<string, string> = { ...store.knownFingerprints };
  const unrevealedSet = new Set<string>(store.unrevealedIds);
  const newlyLockedIds: string[] = [];
  let changed = false;

  const activeGradeIds = new Set<string>();

  for (const subj of subjects) {
    for (const g of subj.grades ?? []) {
      if (!g.id) continue;
      activeGradeIds.add(g.id);
      const fp = buildGradeFingerprint(g);
      const prevFp = nextFingerprints[g.id];
      const isNumeric = resolveGradeKind(g) === 'numeric';

      if (!store.seeded) {
        if (prevFp !== fp) {
          nextFingerprints[g.id] = fp;
          changed = true;
        }
        continue;
      }

      const isBrandNew = prevFp === undefined;
      const isNewCorrection =
        prevFp !== undefined && prevFp !== fp && Boolean(g.correction);

      if (prevFp !== fp) {
        nextFingerprints[g.id] = fp;
        changed = true;
      }

      if (settings.enabled && isNumeric && (isBrandNew || isNewCorrection)) {
        if (!unrevealedSet.has(g.id)) {
          unrevealedSet.add(g.id);
          newlyLockedIds.push(g.id);
          changed = true;
        }
      }
    }
  }

  // Prune any unrevealed IDs that no longer exist in live grades
  for (const id of Array.from(unrevealedSet)) {
    if (!activeGradeIds.has(id)) {
      unrevealedSet.delete(id);
      changed = true;
    }
  }

  if (!store.seeded) {
    changed = true;
  }

  const nextUnrevealed = Array.from(unrevealedSet);
  if (changed) {
    writeJson<OhnePixelGradesStore>(GRADES_FILE, {
      seeded: true,
      knownFingerprints: nextFingerprints,
      unrevealedIds: nextUnrevealed,
    });
    notifyListeners();
  }

  return { newlyLockedIds, unrevealedIds: nextUnrevealed };
}

export function getActiveUnrevealedGradeIds(): Set<string> {
  const settings = getOhnePixelSettings();
  if (!settings.enabled) {
    return new Set<string>();
  }
  const store = getOhnePixelGradesStore();
  return new Set<string>(store.unrevealedIds);
}

export function isGradeUnrevealed(gradeId: string | undefined | null): boolean {
  if (!gradeId) return false;
  return getActiveUnrevealedGradeIds().has(gradeId);
}

export function markGradeRevealed(gradeId: string): void {
  if (!gradeId) return;
  const store = getOhnePixelGradesStore();
  if (!store.unrevealedIds.includes(gradeId)) return;
  const nextUnrevealed = store.unrevealedIds.filter((id) => id !== gradeId);
  writeJson<OhnePixelGradesStore>(GRADES_FILE, {
    ...store,
    unrevealedIds: nextUnrevealed,
  });
  notifyListeners();
}

export function clearOhnePixelGradeState(): void {
  writeJson<OhnePixelGradesStore>(GRADES_FILE, {
    seeded: false,
    knownFingerprints: {},
    unrevealedIds: [],
  });
  notifyListeners();
}

export function getGradeSoundTier(rawValue: string): GradeSoundTier {
  const clean = (rawValue || '').trim();
  const baseDigit = clean.replace(/^[+-]/, '').charAt(0);
  if (baseDigit === '6') return 6;
  if (baseDigit === '5') return 5;
  if (baseDigit === '4') return 4;
  if (baseDigit === '3') return 3;
  if (baseDigit === '2') return 2;
  return 1;
}

/**
 * Ligmus Grade Colors + CS:GO Gold ★ Jackpot styling for grade tiers 1–6.
 */
export function getGradeCaseTierMeta(rawValue: string): GradeCaseTierMeta {
  const tier = getGradeSoundTier(rawValue);
  switch (tier) {
    case 6:
      return {
        tier: 6,
        accent: '#fbbf24',
        accentGlow: 'rgba(251, 191, 36, 0.35)',
        bgTint: 'rgba(245, 158, 11, 0.22)',
        rarityLabel: '★ ZŁOTO · RZADKI PRZEDMIOT',
        isGoldJackpot: true,
      };
    case 5:
      return {
        tier: 5,
        accent: '#10b981',
        accentGlow: 'rgba(16, 185, 129, 0.3)',
        bgTint: 'rgba(16, 185, 129, 0.2)',
        rarityLabel: 'POUFNY · BARDZO DOBRY',
        isGoldJackpot: false,
      };
    case 4:
      return {
        tier: 4,
        accent: '#3b82f6',
        accentGlow: 'rgba(59, 130, 246, 0.3)',
        bgTint: 'rgba(59, 130, 246, 0.2)',
        rarityLabel: 'OGRANICZONY · DOBRY',
        isGoldJackpot: false,
      };
    case 3:
      return {
        tier: 3,
        accent: '#eab308',
        accentGlow: 'rgba(234, 179, 8, 0.26)',
        bgTint: 'rgba(234, 179, 8, 0.18)',
        rarityLabel: 'WOJSKOWY · DOSTATECZNY',
        isGoldJackpot: false,
      };
    case 2:
      return {
        tier: 2,
        accent: '#f97316',
        accentGlow: 'rgba(249, 115, 22, 0.28)',
        bgTint: 'rgba(249, 115, 22, 0.18)',
        rarityLabel: 'PRZEMYSŁOWY · DOPUSZCZAJĄCY',
        isGoldJackpot: false,
      };
    default:
      return {
        tier: 1,
        accent: '#ef4444',
        accentGlow: 'rgba(239, 68, 68, 0.3)',
        bgTint: 'rgba(239, 68, 68, 0.2)',
        rarityLabel: 'KONSUMENCKI · NIEDOSTATECZNY',
        isGoldJackpot: false,
      };
  }
}

/**
 * Computes a spoiler-free subject average when any grade in the semester is still unrevealed.
 * Returns the exact Librus server average untouched when all grades in that semester are revealed.
 */
export function computeSpoilerFreeSubjectAverage(
  subject: SubjectGrades,
  semester: 1 | 2,
  unrevealedIds: Set<string>
): number | null {
  const serverAvg = semester === 1 ? subject.averageSem1 : subject.averageSem2;
  if (unrevealedIds.size === 0) {
    return serverAvg;
  }

  const semGrades = subject.grades.filter((g) => g.semester === semester);
  const hasHiddenInSemester = semGrades.some((g) => unrevealedIds.has(g.id));
  if (!hasHiddenInSemester) {
    return serverAvg;
  }

  let weightedSum = 0;
  let totalWeight = 0;

  for (const g of semGrades) {
    if (unrevealedIds.has(g.id)) continue;
    if (resolveGradeKind(g) !== 'numeric') continue;
    if (g.countsToAverage === false) continue;

    const numVal =
      typeof g.numericValue === 'number' && g.numericValue > 0
        ? g.numericValue
        : parseNumericGradeValue(g.value) ?? 0;
    if (numVal <= 0) continue;

    const w = hasRealWeight(g.weight) ? g.weight : 1;
    if (w <= 0) continue;

    weightedSum += numVal * w;
    totalWeight += w;
  }

  if (totalWeight <= 0) {
    return null;
  }
  return Math.round((weightedSum / totalWeight) * 100) / 100;
}

export function createMockPreviewGradeCase(forcedTier?: GradeSoundTier): PendingGradeCase {
  const poolByTier: Record<GradeSoundTier, string[]> = {
    1: ['1', '1+'],
    2: ['2-', '2', '2+'],
    3: ['3-', '3', '3+'],
    4: ['4-', '4', '4+'],
    5: ['5-', '5', '5+'],
    6: ['6-', '6'],
  };
  const tier: GradeSoundTier =
    forcedTier ?? (([1, 2, 3, 4, 5, 6] as GradeSoundTier[])[Math.floor(Math.random() * 6)]);
  const variants = poolByTier[tier];
  const value = variants[Math.floor(Math.random() * variants.length)];
  const subjects = [
    'Matematyka',
    'Fizyka',
    'Język angielski',
    'Informatyka',
    'Język polski',
  ];
  const categories = ['sprawdzian', 'kartkówka', 'odpowiedź ustna', 'praca klasowa'];
  const subjectName = subjects[Math.floor(Math.random() * subjects.length)];
  const category = categories[Math.floor(Math.random() * categories.length)];
  const weight = category === 'sprawdzian' || category === 'praca klasowa' ? 3 : 2;

  return {
    subjectId: 'preview-subject',
    subjectName,
    isPreview: true,
    grade: {
      id: `preview-${Date.now()}-${tier}`,
      value,
      numericValue: parseNumericGradeValue(value) ?? tier,
      gradeKind: 'numeric',
      weight,
      countsToAverage: true,
      category,
      date: new Date().toISOString().slice(0, 10),
      teacher: 'Test ohnePixel mod',
      semester: 1,
      comment: 'Podgląd testowy animacji skrzynki CS:GO',
    },
  };
}
