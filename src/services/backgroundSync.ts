import { AppState, Platform } from 'react-native';
import Constants, { AppOwnership, ExecutionEnvironment } from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import type * as NotificationsType from 'expo-notifications';
import type * as BackgroundTaskType from 'expo-background-task';
import type * as TaskManagerType from 'expo-task-manager';
import {
  AttendanceMark,
  Grade,
  LibrusMessageSummary,
  SubjectGrades,
  TimetableLesson,
  WeekSchedule,
} from '@/types/librus';
import { addDays, getMonday, toISODate } from '@/utils/dates';
import { hasRealWeight, resolveGradeKind } from '@/utils/grades';
import {
  getAllCachedTerminarzEvents,
  getAllCachedWeeks,
  getCachedAnnouncements,
  getCachedAttendanceMarks,
  getCachedMessages,
  getCachedWeek,
  getHiddenTerminarzStore,
  getNotifiedSyncState,
  saveNotifiedSyncState,
} from './fileCache';
import { reconcileActivityFeed } from './activityFeed';
import { getOhnePixelSettings, reconcileOhnePixelGrades } from './ohnePixelMod';
import { filterVisibleTerminarzEvents } from '@/utils/terminarzMatcher';
import { librusClient } from './librusClient';
import { logError, logInfo, logWarn } from './logger';

export const BACKGROUND_SYNC_TASK = 'LIGMUS_BACKGROUND_SYNC_TASK_V2';
const LEGACY_BACKGROUND_SYNC_TASK = 'LIGMUS_BACKGROUND_SYNC_TASK';
const SETTINGS_KEY = 'ligmus_sync_settings';
const LAST_REGISTERED_INTERVAL_KEY = 'ligmus_sync_registered_interval_v2';
const LAST_REGISTERED_REVISION_KEY = 'ligmus_sync_registered_revision';
const GRADES_CACHE_KEY = 'ligmus_grades_cache';
const CURRENT_REGISTRATION_REVISION = `v4-${Constants.expoConfig?.version ?? '1.1.3-beta.1'}`;

export const MIN_SYNC_INTERVAL_MINUTES = 15;
export const MAX_SYNC_INTERVAL_MINUTES = 1440;

/**
 * Flag determining if the runtime is standard Expo Go (which lacks background task execution).
 */
export const isExpoGo: boolean =
  Constants.appOwnership === AppOwnership.Expo ||
  Constants.executionEnvironment === ExecutionEnvironment.StoreClient ||
  Boolean(Constants.expoVersion);

export interface SyncCategoryPrefs {
  messages: boolean;
  grades: boolean;
  timetable: boolean;
  attendance: boolean;
}

export interface SyncSettings {
  enabled: boolean;
  intervalMinutes: number; // Custom integer >= 15 (OS WorkManager / BGTaskScheduler minimum)
  quietHoursEnabled: boolean;
  quietStartHour: number; // 0..23
  quietStartMinute: number; // 0..59
  quietEndHour: number; // 0..23
  quietEndMinute: number; // 0..59
  pauseWeekends: boolean;
  categories: SyncCategoryPrefs;
}

export const DEFAULT_SYNC_SETTINGS: SyncSettings = {
  enabled: true,
  intervalMinutes: 30,
  quietHoursEnabled: true,
  quietStartHour: 22,
  quietStartMinute: 0,
  quietEndHour: 7,
  quietEndMinute: 0,
  pauseWeekends: false,
  categories: {
    messages: true,
    grades: true,
    timetable: true,
    attendance: true,
  },
};

export type NotificationPermissionStatus =
  | 'granted'
  | 'denied'
  | 'undetermined'
  | 'unavailable';

/**
 * Mirrors expo-background-task BackgroundTaskResult enum values (Success = 1, Failed = 2).
 */
export enum BackgroundSyncResult {
  Success = 1,
  Failed = 2,
}

export interface ExecuteSmartSyncOptions {
  bypassQuietHours?: boolean;
  isManualTest?: boolean;
}

let isSmartSyncRunning = false;
let isBackgroundSyncInitialized = false;
const handledNotificationIds = new Set<string>();
const webSettingsMemory = new Map<string, string>();
let didPromptStartupPermission = false;

async function getSettingItem(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const v = window.localStorage.getItem(key);
        if (v !== null) return v;
      }
    } catch {
      // Ignore web storage errors
    }
    return webSettingsMemory.get(key) ?? null;
  }
  try {
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

async function setSettingItem(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') {
    webSettingsMemory.set(key, value);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(key, value);
      }
    } catch {
      // Ignore web storage errors
    }
    return;
  }
  try {
    await SecureStore.setItemAsync(key, value);
  } catch {
    // Ignore SecureStore write errors
  }
}

async function deleteSettingItem(key: string): Promise<void> {
  if (Platform.OS === 'web') {
    webSettingsMemory.delete(key);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem(key);
      }
    } catch {
      // Ignore web storage errors
    }
    return;
  }
  try {
    await SecureStore.deleteItemAsync(key);
  } catch {
    // Ignore SecureStore delete errors
  }
}

// Lazy native module loaders to prevent crashes in Expo Go / Web
function getNotifications(): typeof NotificationsType | null {
  if (isExpoGo || Platform.OS === 'web') return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-notifications');
  } catch (err) {
    console.warn('[SmartSync] expo-notifications unavailable in current runtime:', err);
    return null;
  }
}

function getTaskManager(): typeof TaskManagerType | null {
  if (isExpoGo || Platform.OS === 'web') return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-task-manager');
  } catch (err) {
    console.warn('[SmartSync] expo-task-manager unavailable in current runtime:', err);
    return null;
  }
}

function getBackgroundTask(): typeof BackgroundTaskType | null {
  if (isExpoGo || Platform.OS === 'web') return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-background-task');
  } catch (err) {
    console.warn('[SmartSync] expo-background-task unavailable in current runtime:', err);
    return null;
  }
}

export function clampSyncInterval(minutes: number): number {
  if (!Number.isFinite(minutes)) return DEFAULT_SYNC_SETTINGS.intervalMinutes;
  return Math.min(
    Math.max(Math.round(minutes), MIN_SYNC_INTERVAL_MINUTES),
    MAX_SYNC_INTERVAL_MINUTES
  );
}

export function formatClockTime(hour: number, minute: number): string {
  const h = Math.min(Math.max(Math.floor(hour), 0), 23);
  const m = Math.min(Math.max(Math.floor(minute), 0), 59);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function clampHour(val: unknown, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? Math.min(Math.max(Math.floor(n), 0), 23) : fallback;
}

function clampMinute(val: unknown, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? Math.min(Math.max(Math.floor(n), 0), 59) : fallback;
}

export function normalizeSyncSettings(raw: Partial<SyncSettings> | null | undefined): SyncSettings {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_SYNC_SETTINGS,
      categories: { ...DEFAULT_SYNC_SETTINGS.categories },
    };
  }
  const cats = raw.categories;
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_SYNC_SETTINGS.enabled,
    intervalMinutes: clampSyncInterval(
      typeof raw.intervalMinutes === 'number'
        ? raw.intervalMinutes
        : DEFAULT_SYNC_SETTINGS.intervalMinutes
    ),
    quietHoursEnabled:
      typeof raw.quietHoursEnabled === 'boolean'
        ? raw.quietHoursEnabled
        : DEFAULT_SYNC_SETTINGS.quietHoursEnabled,
    quietStartHour: clampHour(raw.quietStartHour, DEFAULT_SYNC_SETTINGS.quietStartHour),
    quietStartMinute: clampMinute(raw.quietStartMinute, DEFAULT_SYNC_SETTINGS.quietStartMinute),
    quietEndHour: clampHour(raw.quietEndHour, DEFAULT_SYNC_SETTINGS.quietEndHour),
    quietEndMinute: clampMinute(raw.quietEndMinute, DEFAULT_SYNC_SETTINGS.quietEndMinute),
    pauseWeekends:
      typeof raw.pauseWeekends === 'boolean'
        ? raw.pauseWeekends
        : DEFAULT_SYNC_SETTINGS.pauseWeekends,
    categories: {
      messages:
        typeof cats?.messages === 'boolean'
          ? cats.messages
          : DEFAULT_SYNC_SETTINGS.categories.messages,
      grades:
        typeof cats?.grades === 'boolean'
          ? cats.grades
          : DEFAULT_SYNC_SETTINGS.categories.grades,
      timetable:
        typeof cats?.timetable === 'boolean'
          ? cats.timetable
          : DEFAULT_SYNC_SETTINGS.categories.timetable,
      attendance:
        typeof cats?.attendance === 'boolean'
          ? cats.attendance
          : DEFAULT_SYNC_SETTINGS.categories.attendance,
    },
  };
}

/**
 * Returns true if background sync should currently stay quiet (weekend pause or Quiet Hours window).
 * Supports both overnight spans (e.g. 22:00 -> 07:00) and same-day spans (e.g. 08:00 -> 15:00).
 */
export function isWithinQuietHours(settings: SyncSettings, now: Date = new Date()): boolean {
  const day = now.getDay(); // 0 = Sunday, 6 = Saturday
  if (settings.pauseWeekends && (day === 0 || day === 6)) {
    return true;
  }
  if (!settings.quietHoursEnabled) {
    return false;
  }
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const startMinutes = settings.quietStartHour * 60 + settings.quietStartMinute;
  const endMinutes = settings.quietEndHour * 60 + settings.quietEndMinute;
  if (startMinutes === endMinutes) {
    return false;
  }
  if (startMinutes < endMinutes) {
    return nowMinutes >= startMinutes && nowMinutes < endMinutes;
  }
  // Overnight quiet window (e.g. 22:00 -> 07:00)
  return nowMinutes >= startMinutes || nowMinutes < endMinutes;
}

/**
 * Configure Android notification channels with high priority and sound
 */
export async function setupNotificationChannelAsync(): Promise<void> {
  if (isExpoGo || Platform.OS !== 'android') return;
  try {
    const Notifications = getNotifications();
    if (!Notifications) return;
    await Notifications.setNotificationChannelAsync('librus-grades', {
      name: 'Oceny Librus',
      importance: 7, // AndroidImportance.MAX
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#38bdf8',
      sound: 'default',
      showBadge: true,
    });
    await Notifications.setNotificationChannelAsync('librus-timetable', {
      name: 'Plan lekcji i frekwencja',
      importance: 7, // AndroidImportance.MAX
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#f59e0b',
      sound: 'default',
      showBadge: true,
    });
    await Notifications.setNotificationChannelAsync('librus-messages', {
      name: 'Wiadomości Librus',
      importance: 7, // AndroidImportance.MAX
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#60a5fa',
      sound: 'default',
      showBadge: true,
    });
    await Notifications.setNotificationChannelAsync('librus-account', {
      name: 'Konto i autoryzacja',
      importance: 7, // AndroidImportance.MAX
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#f59e0b',
      sound: 'default',
      showBadge: true,
    });
  } catch (e) {
    console.warn('[SmartSync] Failed to setup notification channel:', e);
    logWarn('SmartSync', 'Nie udało się skonfigurować kanałów powiadomień Android', String(e));
  }
}

/**
 * Load user sync settings from storage (migrates older schema cleanly)
 */
export async function getSyncSettings(): Promise<SyncSettings> {
  try {
    const raw = await getSettingItem(SETTINGS_KEY);
    if (!raw) {
      return normalizeSyncSettings(null);
    }
    return normalizeSyncSettings(JSON.parse(raw));
  } catch {
    return normalizeSyncSettings(null);
  }
}

/**
 * Save user sync settings and update BackgroundTask WorkManager/BGTaskScheduler registration
 */
export async function saveSyncSettings(settings: SyncSettings): Promise<SyncSettings> {
  const normalized = normalizeSyncSettings(settings);
  try {
    await setSettingItem(SETTINGS_KEY, JSON.stringify(normalized));
    if (normalized.enabled) {
      await registerBackgroundSyncAsync(normalized.intervalMinutes, true);
    } else {
      await unregisterBackgroundSyncAsync();
    }
  } catch (err) {
    console.error('[SmartSync] Failed to save sync settings:', err);
    logError('SmartSync', 'Błąd zapisu ustawień powiadomień', String(err));
  }
  return normalized;
}

async function cleanupLegacyBackgroundFetchTask(): Promise<void> {
  const TaskManager = getTaskManager();
  if (!TaskManager) return;
  try {
    const legacyRegistered = await TaskManager.isTaskRegisteredAsync(LEGACY_BACKGROUND_SYNC_TASK);
    if (legacyRegistered) {
      await TaskManager.unregisterTaskAsync(LEGACY_BACKGROUND_SYNC_TASK);
      logInfo('SmartSync', 'Wyrejestrowano starsze zadanie background-fetch (v1)');
    }
  } catch {
    // Legacy task already removed or unavailable
  }
}

/**
 * Register periodic background sync task using expo-background-task (WorkManager / BGTaskScheduler).
 * Note: minimumInterval is in MINUTES (clamped >= 15 by Android WorkManager & iOS BGTaskScheduler).
 */
export async function registerBackgroundSyncAsync(
  intervalMinutes: number = 30,
  forceReplace: boolean = false
): Promise<boolean> {
  if (isExpoGo || Platform.OS === 'web') {
    return false;
  }
  try {
    const TaskManager = getTaskManager();
    const BackgroundTask = getBackgroundTask();
    if (!TaskManager || !BackgroundTask) return false;

    await cleanupLegacyBackgroundFetchTask();

    const clampedMinutes = clampSyncInterval(intervalMinutes);
    const isRegistered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_SYNC_TASK);
    const prevIntervalRaw = await getSettingItem(LAST_REGISTERED_INTERVAL_KEY);
    const prevInterval = prevIntervalRaw ? Number(prevIntervalRaw) : null;
    const prevRevision = await getSettingItem(LAST_REGISTERED_REVISION_KEY);
    const needsRevisionHeal = prevRevision !== CURRENT_REGISTRATION_REVISION;

    if (
      isRegistered &&
      !forceReplace &&
      !needsRevisionHeal &&
      prevInterval === clampedMinutes
    ) {
      return true;
    }

    if (isRegistered) {
      await BackgroundTask.unregisterTaskAsync(BACKGROUND_SYNC_TASK);
    }

    await BackgroundTask.registerTaskAsync(BACKGROUND_SYNC_TASK, {
      minimumInterval: clampedMinutes,
    });
    await setSettingItem(LAST_REGISTERED_INTERVAL_KEY, String(clampedMinutes));
    await setSettingItem(LAST_REGISTERED_REVISION_KEY, CURRENT_REGISTRATION_REVISION);
    logInfo(
      'SmartSync',
      `Zarejestrowano synchronizację w tle (WorkManager/BGTask)`,
      `interval=${clampedMinutes}min, forceReplace=${forceReplace}, rev=${CURRENT_REGISTRATION_REVISION}`
    );
    return true;
  } catch (error) {
    console.warn('[SmartSync] BackgroundTask registration warning:', error);
    logWarn('SmartSync', 'Ostrzeżenie rejestracji zadania w tle', String(error));
    return false;
  }
}

/**
 * Synchronize OS BackgroundTask registration with the user's saved SyncSettings on app launch.
 */
export async function syncBackgroundRegistrationWithSettings(): Promise<void> {
  if (isExpoGo || Platform.OS === 'web') return;
  try {
    await setupNotificationChannelAsync();
    const settings = await getSyncSettings();
    if (!settings.enabled) {
      await unregisterBackgroundSyncAsync();
      return;
    }
    await registerBackgroundSyncAsync(settings.intervalMinutes, false);
  } catch (err) {
    console.warn('[SmartSync] syncBackgroundRegistrationWithSettings warning:', err);
    logWarn('SmartSync', 'Błąd inicjalizacji harmonogramu w tle', String(err));
  }
}

/**
 * Unregister background sync task
 */
export async function unregisterBackgroundSyncAsync(): Promise<void> {
  if (isExpoGo || Platform.OS === 'web') return;
  try {
    const TaskManager = getTaskManager();
    const BackgroundTask = getBackgroundTask();
    if (!TaskManager || !BackgroundTask) return;

    await cleanupLegacyBackgroundFetchTask();

    const isRegistered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_SYNC_TASK);
    if (isRegistered) {
      await BackgroundTask.unregisterTaskAsync(BACKGROUND_SYNC_TASK);
      logInfo('SmartSync', 'Wyłączono synchronizację w tle');
    }
    await deleteSettingItem(LAST_REGISTERED_INTERVAL_KEY);
    await deleteSettingItem(LAST_REGISTERED_REVISION_KEY);
  } catch {
    // Ignore unregister errors
  }
}

/**
 * Read current OS notification permission status without triggering a system prompt.
 */
export async function getNotificationPermissionStatus(): Promise<NotificationPermissionStatus> {
  if (isExpoGo || Platform.OS === 'web') {
    return 'unavailable';
  }
  try {
    const Notifications = getNotifications();
    if (!Notifications) return 'unavailable';
    const { status } = await Notifications.getPermissionsAsync();
    if (status === 'granted') return 'granted';
    if (status === 'denied') return 'denied';
    return 'undetermined';
  } catch {
    return 'unavailable';
  }
}

/**
 * Request notification permissions from the user
 */
export async function requestNotificationPermissions(): Promise<boolean> {
  if (isExpoGo || Platform.OS === 'web') {
    return false;
  }
  try {
    const Notifications = getNotifications();
    if (!Notifications) return false;

    await setupNotificationChannelAsync();
    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;
    if (existingStatus !== 'granted') {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }
    logInfo('SmartSync', `Status uprawnień powiadomień: ${finalStatus}`);
    return finalStatus === 'granted';
  } catch (err) {
    logWarn('SmartSync', 'Błąd podczas sprawdzania uprawnień powiadomień', String(err));
    return false;
  }
}

/**
 * Automatically prompts once after sign-in when notifications are enabled by default
 * and Android 13+/iOS permission has not been asked yet.
 */
export async function ensureNotificationPermissionsOnStartup(): Promise<boolean> {
  if (isExpoGo || Platform.OS === 'web' || didPromptStartupPermission) {
    return false;
  }
  try {
    const settings = await getSyncSettings();
    if (!settings.enabled) return false;
    const status = await getNotificationPermissionStatus();
    if (status === 'granted') {
      didPromptStartupPermission = true;
      return true;
    }
    if (status === 'undetermined') {
      didPromptStartupPermission = true;
      return await requestNotificationPermissions();
    }
    didPromptStartupPermission = true;
    logWarn('SmartSync', 'Powiadomienia systemowe są zablokowane (status=denied)');
    return false;
  } catch {
    return false;
  }
}

/**
 * Fires an immediate test notification through the real Android/iOS channel so the user
 * can verify OS permissions and notification delivery without waiting for WorkManager.
 */
export async function sendTestNotificationAsync(): Promise<{ ok: boolean; error?: string }> {
  if (Platform.OS === 'web') {
    logInfo('SmartSync', 'Test powiadomienia (tryb web — brak natywnych powiadomień)');
    return {
      ok: false,
      error: 'Powiadomienia natywne są dostępne wyłącznie w aplikacji Android / iOS.',
    };
  }
  if (isExpoGo) {
    return {
      ok: false,
      error: 'Test natywnych powiadomień wymaga zainstalowanego pliku APK / IPA.',
    };
  }
  try {
    const Notifications = getNotifications();
    if (!Notifications) {
      return { ok: false, error: 'Moduł powiadomień jest niedostępny.' };
    }
    const granted = await requestNotificationPermissions();
    if (!granted) {
      return {
        ok: false,
        error: 'Brak zgody systemu na powiadomienia. Włącz je w ustawieniach telefonu.',
      };
    }
    await setupNotificationChannelAsync();
    await Notifications.scheduleNotificationAsync({
      content: {
        title: 'Ligmus — test powiadomień',
        body: 'Powiadomienia działają poprawnie. Nowe wiadomości i oceny będą dostarczane w tle.',
        data: { url: '/messages', forceForeground: true },
        sound: 'default',
      },
      trigger: Platform.OS === 'android' ? { channelId: 'librus-messages' } : null,
    });
    logInfo('SmartSync', 'Wysłano testowe powiadomienie lokalne (kanał librus-messages)');
    return { ok: true };
  } catch (err: any) {
    const msg = err?.message || String(err);
    logError('SmartSync', 'Błąd wysyłania testowego powiadomienia', msg);
    return { ok: false, error: msg };
  }
}

/**
 * Check if the app was launched from a killed state by tapping a notification.
 */
export async function getInitialNotificationUrlAsync(): Promise<string | null> {
  if (isExpoGo || Platform.OS === 'web') return null;
  try {
    const Notifications = getNotifications();
    if (!Notifications) return null;

    const response = await Notifications.getLastNotificationResponseAsync();
    if (!response) return null;

    const id = response.notification.request.identifier;
    if (id && handledNotificationIds.has(id)) {
      return null;
    }
    if (id) {
      handledNotificationIds.add(id);
    }

    const url = response.notification.request.content.data?.url;
    if (typeof Notifications.clearLastNotificationResponseAsync === 'function') {
      await Notifications.clearLastNotificationResponseAsync().catch(() => {});
    }
    return typeof url === 'string' && url ? url : null;
  } catch {
    return null;
  }
}

/**
 * Add listener for when a user clicks on a notification while app is in memory
 */
export function addNotificationResponseListener(
  callback: (url: string) => void
): (() => void) | null {
  if (isExpoGo || Platform.OS === 'web') return null;
  try {
    const Notifications = getNotifications();
    if (!Notifications) return null;

    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      const id = response.notification.request.identifier;
      if (id) {
        handledNotificationIds.add(id);
      }
      const url = response.notification.request.content.data?.url;
      if (url && typeof url === 'string') {
        callback(url);
      }
    });

    return () => {
      try {
        subscription.remove();
      } catch {
        // Ignore remove errors
      }
    };
  } catch (e) {
    console.warn('[SmartSync] addNotificationResponseListener warning:', e);
    return null;
  }
}

async function handleBackgroundInvalidAuthIfNeeded(
  Notifications: typeof NotificationsType | null,
  shouldNotifyUser: boolean
): Promise<boolean> {
  const invalidState = librusClient.getAuthInvalidState();
  if (!invalidState) {
    return false;
  }

  if (!invalidState.notifiedInBackground && shouldNotifyUser && Notifications) {
    try {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: 'Wymagana aktualizacja hasła Librus',
          body: 'Zapisane hasło przestało działać. Dotknij, aby wpisać nowe hasło i wznowić synchronizację.',
          data: { url: '/?reauth=1' },
          sound: 'default',
        },
        trigger: Platform.OS === 'android' ? { channelId: 'librus-account' } : null,
      });
      await librusClient.markAuthInvalidBackgroundNotified();
    } catch (err) {
      console.warn('[SmartSync] Failed to send invalid-credentials notification:', err);
    }
  }

  return true;
}

/**
 * Core background synchronization function (messages + grades + timetable changes + attendance)
 */
export async function executeSmartSync(options: ExecuteSmartSyncOptions = {}): Promise<number> {
  if ((isExpoGo && !options.isManualTest) || isSmartSyncRunning) {
    return BackgroundSyncResult.Success;
  }

  isSmartSyncRunning = true;
  const startedAt = Date.now();
  const triggerSource = options.isManualTest ? 'manual' : 'background-worker';
  logInfo(
    'SmartSync',
    `Start synchronizacji (${triggerSource})`,
    `appState=${AppState.currentState}`
  );
  try {
    const settings = await getSyncSettings();
    if (!settings.enabled && !options.isManualTest) {
      return BackgroundSyncResult.Success;
    }

    if (!options.bypassQuietHours && isWithinQuietHours(settings)) {
      logInfo(
        'SmartSync',
        'Pominięto synchronizację w tle (aktywna cisza / weekend)',
        `${formatClockTime(settings.quietStartHour, settings.quietStartMinute)}–${formatClockTime(settings.quietEndHour, settings.quietEndMinute)}`
      );
      return BackgroundSyncResult.Success;
    }

    const hasSession = await librusClient.checkSavedSession();
    if (!hasSession) {
      logInfo('SmartSync', 'Pominięto synchronizację w tle — brak zapisanej sesji');
      return BackgroundSyncResult.Success;
    }

    const Notifications = getNotifications();
    const shouldNotifyUser =
      Boolean(Notifications) &&
      (AppState.currentState !== 'active' || Boolean(options.isManualTest));
    if (shouldNotifyUser) {
      await setupNotificationChannelAsync();
    }

    // Pause background sync if stored password was already rejected by Librus (prevents account rate-limiting)
    if (await handleBackgroundInvalidAuthIfNeeded(Notifications, shouldNotifyUser)) {
      logWarn('SmartSync', 'Przerwano synchronizację — wymagana aktualizacja hasła');
      return BackgroundSyncResult.Success;
    }

    // Snapshot existing caches and persistent deduplication state BEFORE scraping live pages
    const syncState = getNotifiedSyncState();
    const notifiedMessageSet = new Set<string>(syncState.notifiedMessageIds);
    const notifiedGradeSet = new Set<string>(syncState.notifiedGradeIds);
    const notifiedAttendanceSet = new Set<string>(syncState.notifiedAttendanceIds);
    const notifiedTimetableSet = new Set<string>(syncState.notifiedTimetableKeys);

    const oldInbox: LibrusMessageSummary[] = getCachedMessages('inbox') ?? [];

    let cachedGrades: SubjectGrades[] = [];
    const cachedRaw = await getSettingItem(GRADES_CACHE_KEY);
    if (cachedRaw) {
      try {
        cachedGrades = JSON.parse(cachedRaw);
      } catch {
        // Ignore malformed grades cache
      }
    }
    const existingGradeIds = new Set<string>();
    for (const sub of cachedGrades) {
      for (const g of sub.grades) {
        existingGradeIds.add(g.id);
      }
    }

    const oldMarks: AttendanceMark[] = getCachedAttendanceMarks() ?? [];
    const oldMarkIds = new Set<string>(oldMarks.map((m) => m.id));

    const now = new Date();
    const todayIso = toISODate(now);
    const tomorrowIso = toISODate(addDays(now, 1));
    const todayWeekStart = toISODate(getMonday(now));
    const tomorrowWeekStart = toISODate(getMonday(addDays(now, 1)));

    const oldTodayWeek: WeekSchedule | null = getCachedWeek(todayWeekStart);
    const oldTomorrowWeek: WeekSchedule | null =
      tomorrowWeekStart === todayWeekStart ? oldTodayWeek : getCachedWeek(tomorrowWeekStart);

    const oldLessonsById = new Map<string, TimetableLesson>();
    const collectOldLessons = (wk: WeekSchedule | null, dateIso: string) => {
      const day = wk?.days.find((d) => d.date === dateIso);
      if (!day) return;
      for (const l of day.lessons) {
        oldLessonsById.set(`${dateIso}:${l.id}`, l);
      }
    };
    collectOldLessons(oldTodayWeek, todayIso);
    collectOldLessons(oldTomorrowWeek, tomorrowIso);

    let notificationsSent = 0;
    let syncedInbox: LibrusMessageSummary[] = oldInbox;
    const { categories } = settings;

    // --- 1. MESSAGES DIFF (Top priority + warms/refreshes Librus session once before parallel calls) ---
    try {
      if (!syncState.seededMessages && oldInbox.length > 0) {
        for (const m of oldInbox) {
          notifiedMessageSet.add(m.id);
          const numId = Number(m.id);
          if (Number.isFinite(numId) && numId > syncState.maxSeenMessageId) {
            syncState.maxSeenMessageId = numId;
          }
        }
        syncState.seededMessages = true;
      }

      const freshInbox = await librusClient.getMessages('inbox');

      // If warming the session detected changed/invalid credentials, notify once & abort remaining fetches
      if (await handleBackgroundInvalidAuthIfNeeded(Notifications, shouldNotifyUser)) {
        return BackgroundSyncResult.Success;
      }

      if (freshInbox && freshInbox.length > 0) {
        syncedInbox = freshInbox;
        if (!syncState.seededMessages) {
          // Very first run with empty cache: seed silently without spamming old unread messages
          for (const m of freshInbox) {
            notifiedMessageSet.add(m.id);
            const numId = Number(m.id);
            if (Number.isFinite(numId) && numId > syncState.maxSeenMessageId) {
              syncState.maxSeenMessageId = numId;
            }
          }
          syncState.seededMessages = true;
        } else {
          const prevMaxId = syncState.maxSeenMessageId;
          const newUnread = freshInbox.filter((m) => {
            if (!m.isUnread || !m.id || notifiedMessageSet.has(m.id)) {
              return false;
            }
            const numId = Number(m.id);
            // Guard against older unread messages shifting onto Page 1 when messages are deleted
            if (Number.isFinite(numId) && prevMaxId > 0 && numId <= prevMaxId) {
              return false;
            }
            return true;
          });

          for (const m of freshInbox) {
            notifiedMessageSet.add(m.id);
            const numId = Number(m.id);
            if (Number.isFinite(numId) && numId > syncState.maxSeenMessageId) {
              syncState.maxSeenMessageId = numId;
            }
          }

          const forceForeground = Boolean(options.isManualTest);
          if (newUnread.length > 0 && categories.messages && shouldNotifyUser && Notifications) {
            if (newUnread.length <= 2) {
              for (const msg of newUnread) {
                await Notifications.scheduleNotificationAsync({
                  content: {
                    title: `Nowa wiadomość: ${msg.sender}`,
                    body: msg.subject,
                    data: { url: '/messages', forceForeground },
                    sound: 'default',
                  },
                  trigger: Platform.OS === 'android' ? { channelId: 'librus-messages' } : null,
                });
                notificationsSent += 1;
              }
            } else {
              const senders = newUnread
                .slice(0, 3)
                .map((m) => m.sender)
                .join(', ');
              const extra = newUnread.length > 3 ? ` i ${newUnread.length - 3} więcej` : '';
              await Notifications.scheduleNotificationAsync({
                content: {
                  title: `Nowe wiadomości (${newUnread.length})`,
                  body: `Od: ${senders}${extra}`,
                  data: { url: '/messages', forceForeground },
                  sound: 'default',
                },
                trigger: Platform.OS === 'android' ? { channelId: 'librus-messages' } : null,
              });
              notificationsSent += 1;
            }
          }
        }
      }
    } catch (msgErr) {
      console.warn('[SmartSync] Messages check warning:', msgErr);
      logWarn('SmartSync', 'Ostrzeżenie podczas sprawdzania wiadomości', String(msgErr));
    }

    // --- 2. PARALLEL GRADES + LIGHTWEIGHT ATTENDANCE + TIMETABLE + SILENT FEED DIFF ---
    const [
      gradesSettled,
      attSettled,
      todayWeekSettled,
      tomorrowWeekSettled,
      annSettled,
    ] = await Promise.allSettled([
      categories.grades ? librusClient.getGrades() : Promise.resolve<SubjectGrades[]>([]),
      categories.attendance
        ? librusClient.getAttendanceAndRealizations({ includeRealizations: false })
        : Promise.resolve(null),
      categories.timetable ? librusClient.getWeek(todayWeekStart) : Promise.resolve<WeekSchedule | null>(null),
      categories.timetable && tomorrowWeekStart !== todayWeekStart
        ? librusClient.getWeek(tomorrowWeekStart)
        : Promise.resolve<WeekSchedule | null>(null),
      librusClient.getAnnouncements(),
      categories.timetable
        ? librusClient.getTerminarzMonth(now.getFullYear(), now.getMonth() + 1)
        : Promise.resolve([]),
    ]);

    // 2A. Grades diff
    if (gradesSettled.status === 'fulfilled' && gradesSettled.value.length > 0) {
      const freshSubjects = gradesSettled.value;
      const ohnePixelSettings = getOhnePixelSettings();
      const { newlyLockedIds } = reconcileOhnePixelGrades(freshSubjects);
      const newlyLockedSet = new Set(newlyLockedIds);

      if (!syncState.seededGrades && existingGradeIds.size > 0) {
        existingGradeIds.forEach((id) => notifiedGradeSet.add(id));
        syncState.seededGrades = true;
      }

      if (!syncState.seededGrades) {
        for (const sub of freshSubjects) {
          for (const g of sub.grades) {
            notifiedGradeSet.add(g.id);
          }
        }
        syncState.seededGrades = true;
      } else {
        const newGrades: { subjectId: string; subjectName: string; grade: Grade }[] = [];
        for (const sub of freshSubjects) {
          for (const g of sub.grades) {
            const isBrandNew = !existingGradeIds.has(g.id) && !notifiedGradeSet.has(g.id);
            const isNewLockedCorrection =
              ohnePixelSettings.enabled && newlyLockedSet.has(g.id) && Boolean(g.correction);
            if (isBrandNew || isNewLockedCorrection) {
              newGrades.push({ subjectId: sub.id, subjectName: sub.subjectName, grade: g });
            }
            notifiedGradeSet.add(g.id);
          }
        }

        const forceForeground = Boolean(options.isManualTest);
        if (newGrades.length > 0 && categories.grades && shouldNotifyUser && Notifications) {
          if (newGrades.length === 1) {
            const { subjectId, subjectName, grade } = newGrades[0];
            const kind = resolveGradeKind(grade);
            const hideForCase = ohnePixelSettings.enabled && kind === 'numeric';
            const isText = kind === 'text';
            const displayVal = isText && grade.textValue ? grade.textValue : grade.value;
            const weightPart = hasRealWeight(grade.weight) ? ` (waga ${grade.weight})` : '';
            const title = hideForCase
              ? `Nowa ocena: ${subjectName}`
              : `Nowa ocena: ${subjectName} - ${displayVal}`;
            const body = hideForCase
              ? `${grade.category}${weightPart}`
              : `${grade.category}${weightPart}${grade.comment ? ' • ' + grade.comment : ''}`;
            const url = hideForCase
              ? `/grades?subjectId=${encodeURIComponent(subjectId)}&gradeId=${encodeURIComponent(grade.id)}&openCase=1`
              : '/grades';

            await Notifications.scheduleNotificationAsync({
              content: {
                title,
                body,
                data: { url, forceForeground },
                sound: 'default',
              },
              trigger: Platform.OS === 'android' ? { channelId: 'librus-grades' } : null,
            });
            notificationsSent += 1;
          } else {
            const firstNumeric = ohnePixelSettings.enabled
              ? newGrades.find((n) => resolveGradeKind(n.grade) === 'numeric')
              : undefined;
            const summaryParts = newGrades.slice(0, 3).map((n) => {
              const hideVal =
                ohnePixelSettings.enabled && resolveGradeKind(n.grade) === 'numeric';
              return hideVal ? n.subjectName : `${n.subjectName}: ${n.grade.value}`;
            });
            const summary = summaryParts.join(', ');
            const extra = newGrades.length > 3 ? ` i ${newGrades.length - 3} więcej` : '';
            const url = firstNumeric
              ? `/grades?subjectId=${encodeURIComponent(firstNumeric.subjectId)}&gradeId=${encodeURIComponent(firstNumeric.grade.id)}&openCase=1`
              : '/grades';

            await Notifications.scheduleNotificationAsync({
              content: {
                title: `Nowe oceny (${newGrades.length})`,
                body: `${summary}${extra}`,
                data: { url, forceForeground },
                sound: 'default',
              },
              trigger: Platform.OS === 'android' ? { channelId: 'librus-grades' } : null,
            });
            notificationsSent += 1;
          }
        }
      }
    }

    // 2B. Attendance diff
    if (attSettled.status === 'fulfilled' && attSettled.value && attSettled.value.marks.length > 0) {
      const freshMarks = attSettled.value.marks;
      if (!syncState.seededAttendance && oldMarkIds.size > 0) {
        oldMarkIds.forEach((id) => notifiedAttendanceSet.add(id));
        syncState.seededAttendance = true;
      }

      if (!syncState.seededAttendance) {
        for (const m of freshMarks) {
          notifiedAttendanceSet.add(m.id);
        }
        syncState.seededAttendance = true;
      } else {
        const newAlertMarks = freshMarks.filter(
          (m) =>
            !oldMarkIds.has(m.id) &&
            !notifiedAttendanceSet.has(m.id) &&
            (m.kind === 'absent' || m.kind === 'late')
        );
        for (const m of freshMarks) {
          notifiedAttendanceSet.add(m.id);
        }

        const forceForeground = Boolean(options.isManualTest);
        if (newAlertMarks.length > 0 && categories.attendance && shouldNotifyUser && Notifications) {
          for (const mark of newAlertMarks.slice(0, 3)) {
            const label = mark.kind === 'late' ? 'Spóźnienie' : 'Nieobecność';
            const subj = mark.subject || 'Zajęcia lekcyjne';
            const lessonLabel = mark.hourNumber ? `${mark.hourNumber}. lekcja` : '';
            await Notifications.scheduleNotificationAsync({
              content: {
                title: `${label}: ${subj}${lessonLabel ? ` (${lessonLabel})` : ''}`,
                body: `${mark.name}${mark.date ? ' • ' + mark.date : ''}`,
                data: { url: '/timetable', forceForeground },
                sound: 'default',
              },
              trigger: Platform.OS === 'android' ? { channelId: 'librus-timetable' } : null,
            });
            notificationsSent += 1;
          }
        }
      }
    }

    // 2C. Timetable cancellations & substitutions diff
    const freshTodayWeek = todayWeekSettled.status === 'fulfilled' ? todayWeekSettled.value : null;
    const freshTomorrowWeek =
      tomorrowWeekStart === todayWeekStart
        ? freshTodayWeek
        : tomorrowWeekSettled.status === 'fulfilled'
          ? tomorrowWeekSettled.value
          : null;

    if (categories.timetable && oldLessonsById.size > 0) {
      const checkDayDiffs = async (
        wk: WeekSchedule | null,
        dateIso: string,
        dayWord: string
      ) => {
        const day = wk?.days.find((d) => d.date === dateIso);
        if (!day || day.isFreeDay) return;
        for (const lesson of day.lessons) {
          if (lesson.isFreeDay) continue;
          const prev = oldLessonsById.get(`${dateIso}:${lesson.id}`);
          if (!prev) continue;

          if (!prev.isCancelled && lesson.isCancelled) {
            const diffKey = `${dateIso}:${lesson.id}:cancelled`;
            if (notifiedTimetableSet.has(diffKey)) continue;
            notifiedTimetableSet.add(diffKey);
            if (shouldNotifyUser && Notifications) {
              await Notifications.scheduleNotificationAsync({
                content: {
                  title: `Odwołana lekcja: ${lesson.subject} (${dayWord}, ${lesson.hourNumber}. lekcja)`,
                  body: `${lesson.startTime}–${lesson.endTime}${lesson.teacher ? ' • ' + lesson.teacher : ''}`,
                  data: { url: '/timetable', forceForeground: Boolean(options.isManualTest) },
                  sound: 'default',
                },
                trigger: Platform.OS === 'android' ? { channelId: 'librus-timetable' } : null,
              });
              notificationsSent += 1;
            }
          } else if (!prev.isSubstitution && lesson.isSubstitution && !lesson.isCancelled) {
            const diffKey = `${dateIso}:${lesson.id}:sub:${lesson.changeType || 'sub'}`;
            if (notifiedTimetableSet.has(diffKey)) continue;
            notifiedTimetableSet.add(diffKey);
            if (shouldNotifyUser && Notifications) {
              const kindTitle = lesson.changeType === 'room' ? 'Zmiana sali' : 'Zastępstwo';
              await Notifications.scheduleNotificationAsync({
                content: {
                  title: `${kindTitle}: ${lesson.subject} (${dayWord}, ${lesson.hourNumber}. lekcja)`,
                  body: `${lesson.startTime}–${lesson.endTime}${lesson.classroom ? ' • s. ' + lesson.classroom : ''}${lesson.teacher ? ' • ' + lesson.teacher : ''}`,
                  data: { url: '/timetable', forceForeground: Boolean(options.isManualTest) },
                  sound: 'default',
                },
                trigger: Platform.OS === 'android' ? { channelId: 'librus-timetable' } : null,
              });
              notificationsSent += 1;
            }
          }
        }
      };

      await checkDayDiffs(freshTodayWeek, todayIso, 'dziś');
      await checkDayDiffs(freshTomorrowWeek, tomorrowIso, 'jutro');
    }

    saveNotifiedSyncState({
      ...syncState,
      notifiedMessageIds: Array.from(notifiedMessageSet),
      notifiedGradeIds: Array.from(notifiedGradeSet),
      notifiedAttendanceIds: Array.from(notifiedAttendanceSet),
      notifiedTimetableKeys: Array.from(notifiedTimetableSet),
    });

    try {
      reconcileActivityFeed({
        grades:
          gradesSettled.status === 'fulfilled' && gradesSettled.value.length > 0
            ? gradesSettled.value
            : cachedGrades,
        inboxMessages: syncedInbox,
        announcements:
          annSettled.status === 'fulfilled' ? annSettled.value : getCachedAnnouncements(),
        attendanceMarks:
          attSettled.status === 'fulfilled' && attSettled.value && attSettled.value.marks.length > 0
            ? attSettled.value.marks
            : oldMarks,
        weeks: getAllCachedWeeks(),
        terminarzEvents: filterVisibleTerminarzEvents(
          getAllCachedTerminarzEvents(),
          getHiddenTerminarzStore()
        ),
        now,
      });
    } catch (feedErr) {
      console.warn('[SmartSync] Activity feed reconciliation warning:', feedErr);
    }

    const elapsedMs = Date.now() - startedAt;
    logInfo(
      'SmartSync',
      `Synchronizacja zakończona (${elapsedMs} ms, ${triggerSource})`,
      `powiadomienia=${notificationsSent}, stan=${AppState.currentState}`
    );

    return BackgroundSyncResult.Success;
  } catch (error) {
    console.error('[SmartSync] Error during background smart sync:', error);
    logError('SmartSync', 'Błąd synchronizacji w tle', String(error));
    return BackgroundSyncResult.Failed;
  } finally {
    isSmartSyncRunning = false;
  }
}

export async function runManualBackgroundSyncTestAsync(): Promise<{
  ok: boolean;
  message: string;
}> {
  const res = await executeSmartSync({ bypassQuietHours: true, isManualTest: true });
  if (res === BackgroundSyncResult.Success) {
    return {
      ok: true,
      message: 'Synchronizacja zakończona — szczegóły w Logach diagnostycznych',
    };
  }
  return {
    ok: false,
    message: 'Synchronizacja nie powiodła się — sprawdź Logi diagnostyczne',
  };
}

export const executeGradesSync = executeSmartSync;

/**
 * Initialize foreground notification handler and background task definition at module scope
 */
export function initBackgroundSync(): void {
  if (isExpoGo || Platform.OS === 'web' || isBackgroundSyncInitialized) return;
  isBackgroundSyncInitialized = true;
  try {
    const Notifications = getNotifications();
    if (Notifications) {
      Notifications.setNotificationHandler({
        handleNotification: async (notification) => {
          const forceForeground = Boolean(
            notification.request.content.data?.forceForeground
          );
          const shouldPresent = forceForeground || AppState.currentState !== 'active';
          return {
            shouldShowAlert: shouldPresent,
            shouldPlaySound: shouldPresent,
            shouldSetBadge: shouldPresent,
            shouldShowBanner: shouldPresent,
            shouldShowList: shouldPresent,
          };
        },
      });
    }

    const TaskManager = getTaskManager();
    if (TaskManager) {
      TaskManager.defineTask(BACKGROUND_SYNC_TASK, async () => {
        return await executeSmartSync();
      });
      if (AppState.currentState !== 'active') {
        logInfo(
          'SmartSync',
          'Zainicjalizowano zadanie w tle (headless entry)',
          `appState=${AppState.currentState}`
        );
      }
    }
  } catch (e) {
    isBackgroundSyncInitialized = false;
    console.warn('[SmartSync] initBackgroundSync warning:', e);
    logWarn('SmartSync', 'Błąd inicjalizacji zadania w tle', String(e));
  }
}

// Automatically initialize in custom dev builds / standalone environments
if (!isExpoGo && Platform.OS !== 'web') {
  initBackgroundSync();
}
