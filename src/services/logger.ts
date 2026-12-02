import Constants from 'expo-constants';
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

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          logEntries = parsed.slice(0, MAX_LOG_ENTRIES);
        }
      }
    } catch {
      // Ignore storage access errors
    }
  }
}

function persistLogs(): void {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(logEntries.slice(0, MAX_LOG_ENTRIES)));
    } catch {
      // Ignore storage quota or private mode errors
    }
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
    id: `${Date.now()}-${seqCounter++}`,
    timestamp: formatTimestamp(),
    level,
    tag,
    message: safeMessage,
    ...(safeDetails ? { details: safeDetails } : {}),
  };

  logEntries = [entry, ...logEntries].slice(0, MAX_LOG_ENTRIES);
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
  return [...logEntries];
}

export function clearDiagnosticLogs(): void {
  ensureInitialized();
  logEntries = [];
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors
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
