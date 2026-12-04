import Constants from 'expo-constants';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

export type LogLevel = 'info' | 'warn' | 'error';

export interface DiagnosticLogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  tag: string;
  message: string;
  details?: string;
}

const MAX_LOG_ENTRIES = 250;
const STORAGE_KEY = 'ligmus_diag_logs';
const NATIVE_CACHE_SUBDIR = 'ligmus_cache';
const NATIVE_LOGS_FILE = 'diag_logs.json';

let logEntries: DiagnosticLogEntry[] = [];
let initialized = false;
let seqCounter = 1;
const listeners = new Set<() => void>();

function redactSensitiveText(input: string): string {
  if (!input) return input;
  return input
    .replace(/((?:pass|password|haslo)\s*=\s*)([^&\s"']+)/gi, '$1[REDACTED]')
    .replace(/("(?:pass|password|haslo)"\s*:\s*")([^"]*)(")/gi, '$1[REDACTED]$3');
}

function getNativeLogFile(): File | null {
  if (Platform.OS === 'web') return null;
  try {
    const dir = new Directory(Paths.document, NATIVE_CACHE_SUBDIR);
    if (!dir.exists) {
      dir.create({ idempotent: true, intermediates: true });
    }
    return new File(dir, NATIVE_LOGS_FILE);
  } catch {
    return null;
  }
}

function readPersistedLogs(): DiagnosticLogEntry[] | null {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            return parsed.slice(0, MAX_LOG_ENTRIES);
          }
        }
      } catch {
        // Ignore storage access errors
      }
    }
    return null;
  }

  try {
    const file = getNativeLogFile();
    if (!file || !file.exists) return null;
    const raw = file.textSync();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.slice(0, MAX_LOG_ENTRIES);
    }
  } catch {
    // Ignore native file read errors
  }
  return null;
}

function mergeLogsNewestFirst(
  primary: DiagnosticLogEntry[],
  secondary: DiagnosticLogEntry[]
): DiagnosticLogEntry[] {
  const byId = new Map<string, DiagnosticLogEntry>();
  for (const item of [...primary, ...secondary]) {
    if (item && item.id && !byId.has(item.id)) {
      byId.set(item.id, item);
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
    .slice(0, MAX_LOG_ENTRIES);
}

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  const persisted = readPersistedLogs();
  if (persisted) {
    logEntries = mergeLogsNewestFirst(logEntries, persisted);
  }
}

function persistLogs(): void {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify(logEntries.slice(0, MAX_LOG_ENTRIES))
        );
      } catch {
        // Ignore storage quota or private mode errors
      }
    }
    return;
  }

  try {
    const file = getNativeLogFile();
    if (!file) return;
    file.write(JSON.stringify(logEntries.slice(0, MAX_LOG_ENTRIES)));
  } catch {
    // Ignore native file write errors
  }
}

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore listener errors
    }
  }
}

function formatTimestamp(now: Date = new Date()): string {
  return now.toISOString().replace('T', ' ').slice(0, 23);
}

function appendLog(level: LogLevel, tag: string, message: string, details?: string): void {
  ensureInitialized();
  const safeMessage = redactSensitiveText(message);
  const safeDetails = details !== undefined ? redactSensitiveText(details) : undefined;
  const entry: DiagnosticLogEntry = {
    id: `${Date.now()}-${seqCounter++}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: formatTimestamp(),
    level,
    tag,
    message: safeMessage,
    ...(safeDetails ? { details: safeDetails } : {}),
  };

  // Merge with disk on native so headless WorkManager runs and foreground UI runs never overwrite each other
  if (Platform.OS !== 'web') {
    const onDisk = readPersistedLogs();
    if (onDisk && onDisk.length > 0) {
      logEntries = mergeLogsNewestFirst([entry, ...logEntries], onDisk);
    } else {
      logEntries = [entry, ...logEntries].slice(0, MAX_LOG_ENTRIES);
    }
  } else {
    logEntries = [entry, ...logEntries].slice(0, MAX_LOG_ENTRIES);
  }
  persistLogs();
  notifyListeners();
}

export function logInfo(tag: string, message: string, details?: string): void {
  appendLog('info', tag, message, details);
}

export function logWarn(tag: string, message: string, details?: string): void {
  appendLog('warn', tag, message, details);
}

export function logError(tag: string, message: string, details?: string): void {
  appendLog('error', tag, message, details);
}

export function getDiagnosticLogs(): DiagnosticLogEntry[] {
  ensureInitialized();
  // Always refresh from disk on native so logs recorded by headless background workers appear immediately
  if (Platform.OS !== 'web') {
    const onDisk = readPersistedLogs();
    if (onDisk && onDisk.length > 0) {
      logEntries = mergeLogsNewestFirst(logEntries, onDisk);
    }
  }
  return [...logEntries];
}

export function clearDiagnosticLogs(): void {
  ensureInitialized();
  logEntries = [];
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.removeItem(STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    }
  } else {
    try {
      const file = getNativeLogFile();
      if (file && file.exists) {
        file.delete();
      }
    } catch {
      // Ignore native file delete errors
    }
  }
  notifyListeners();
}

export function subscribeDiagnosticLogs(listener: () => void): () => void {
  ensureInitialized();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function formatDiagnosticLogsText(): string {
  ensureInitialized();
  const appVersion = Constants.expoConfig?.version ?? '1.1.0';
  const headerLines = [
    '=== Ligmus Diagnostic Logs ===',
    `Version: v${appVersion}`,
    `Platform: ${Platform.OS} (${String(Platform.Version ?? 'unknown')})`,
    `Exported: ${new Date().toISOString()}`,
    `Entries: ${logEntries.length}`,
    '==============================',
  ];

  if (logEntries.length === 0) {
    return `${headerLines.join('\n')}\n(Brak wpisów w dzienniku diagnostycznym)`;
  }

  const bodyLines = logEntries.map((entry) => {
    const base = `[${entry.timestamp}] [${entry.level.toUpperCase()}] [${entry.tag}] ${entry.message}`;
    return entry.details ? `${base}\n  Details: ${entry.details}` : base;
  });

  return `${headerLines.join('\n')}\n${bodyLines.join('\n')}`;
}
