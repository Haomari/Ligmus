import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, AppStateStatus } from 'react-native';
import {
  ActivityFeedItem,
  AttendanceMark,
  AttendanceStats,
  DaySchedule,
  HiddenTerminarzRule,
  HiddenTerminarzStore,
  LessonRealization,
  LibrusMessageSummary,
  MessageFolder,
  SchoolAnnouncement,
  StudentInfo,
  SubjectGrades,
  TerminarzEvent,
  WeekSchedule,
} from '@/types/librus';
import { AuthInvalidState, librusClient } from '@/services/librusClient';
import { logInfo } from '@/services/logger';
import {
  applyAnnouncementReadState,
  applyInboxReadState,
  clearDataCachesOnly,
  ensureSchoolYearCacheValid,
  formatYearMonthKey,
  getActivityFeedStore,
  getAllCachedTerminarzEvents,
  getAllCachedWeeks,
  getCachedAnnouncements,
  getCachedAttendanceMarks,
  getCachedMessages,
  getCachedRealizations,
  getCachedTerminarzMonth,
  getHiddenTerminarzStore,
  isValidAttendanceStats,
  markAnnouncementIdsRead,
  markInboxMessageIdsRead,
  recordSeenInboxMessages,
  saveCachedAttendanceStats,
  saveCachedMessages,
  saveCachedWeek,
  saveHiddenTerminarzStore,
  weekHasLessons,
} from '@/services/fileCache';
import { reconcileActivityFeed } from '@/services/activityFeed';
import {
  clearOhnePixelGradeState,
  getActiveUnrevealedGradeIds,
  getOhnePixelSettings,
  markGradeRevealed as markGradeRevealedStore,
  OhnePixelSettings,
  reconcileOhnePixelGrades,
  saveOhnePixelSettings,
  subscribeOhnePixelChange,
} from '@/services/ohnePixelMod';
import {
  computeDetailedAttendance,
  computeStats,
  getFirstSchoolYearLessonDate,
  mergeAttendanceAndTopics,
} from '@/services/timetableMapper';
import {
  attachTerminarzToWeek,
  buildTerminarzRuleId,
  filterVisibleTerminarzEvents,
} from '@/utils/terminarzMatcher';
import {
  addDays,
   getInitialSchoolDate,
  getMonday,
  parseISODate,
  POLISH_DAY_NAMES,
  POLISH_DAY_SHORT,
  toISODate,
} from '@/utils/dates';

interface LibrusContextType {
  student: StudentInfo | null;
  grades: SubjectGrades[];
  timetable: DaySchedule[];
  weeks: Record<string, WeekSchedule>;
  attendanceStats: AttendanceStats | null;
  attendanceMarks: AttendanceMark[];
  realizations: LessonRealization[];
  inboxMessages: LibrusMessageSummary[];
  sentMessages: LibrusMessageSummary[];
  announcements: SchoolAnnouncement[];
  terminarzEvents: TerminarzEvent[];
  hiddenTerminarzStore: HiddenTerminarzStore;
  activityFeed: ActivityFeedItem[];
  ohnePixelSettings: OhnePixelSettings;
  unrevealedGradeIds: Set<string>;
  updateOhnePixelSettings: (next: Partial<OhnePixelSettings>) => OhnePixelSettings;
  markGradeRevealed: (gradeId: string) => void;
  unreadMessagesCount: number;
  unreadAnnouncementsCount: number;
  hasLowSubjectAttendance: boolean;
  subjectAttendanceAlert: 'danger' | 'warning' | null;
  loadWeek: (weekStartIso: string, forceNetwork?: boolean) => Promise<WeekSchedule | null>;
  loadMessages: (folder: MessageFolder) => Promise<LibrusMessageSummary[]>;
  loadAnnouncements: () => Promise<SchoolAnnouncement[]>;
  markMessageAsReadLocal: (messageId: string) => void;
  markAllMessagesReadLocal: () => void;
  markAnnouncementAsReadLocal: (announcementId: string) => void;
  markAllAnnouncementsReadLocal: () => void;
  hideTerminarzSingleEvent: (event: TerminarzEvent) => void;
  hideTerminarzRule: (event: TerminarzEvent) => void;
  restoreHiddenTerminarzEvent: (eventId: string) => void;
  restoreHiddenTerminarzRule: (ruleId: string) => void;
  clearAllHiddenTerminarz: () => void;
  clearLocalCacheAndRefresh: () => Promise<void>;
  authInvalidState: AuthInvalidState | null;
  savedLogin: string | null;
  credentialsModalVisible: boolean;
  openCredentialsModal: () => void;
  dismissCredentialsModal: () => void;
  updateCredentials: (
    login: string,
    pass: string
  ) => Promise<{ success: boolean; error?: string }>;
  isAuthenticated: boolean;
  isLoading: boolean;
  isRefreshing: boolean;
  refreshData: () => Promise<void>;
  login: (login: string, pass: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  enterDemoPreviewMode: () => void;
}

const LibrusContext = createContext<LibrusContextType | undefined>(undefined);

export const LibrusProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [student, setStudent] = useState<StudentInfo | null>(null);
  const [grades, setGrades] = useState<SubjectGrades[]>([]);
  const [timetable, setTimetable] = useState<DaySchedule[]>([]);
  const [weeks, setWeeks] = useState<Record<string, WeekSchedule>>({});
  const [attendanceStats, setAttendanceStats] = useState<AttendanceStats | null>(null);
  const [attendanceMarks, setAttendanceMarks] = useState<AttendanceMark[]>([]);
  const [realizations, setRealizations] = useState<LessonRealization[]>([]);
  const [inboxMessages, setInboxMessages] = useState<LibrusMessageSummary[]>([]);
  const [sentMessages, setSentMessages] = useState<LibrusMessageSummary[]>([]);
  const [announcements, setAnnouncements] = useState<SchoolAnnouncement[]>([]);
  const [terminarzEvents, setTerminarzEvents] = useState<TerminarzEvent[]>([]);
  const [hiddenTerminarzStore, setHiddenTerminarzStore] = useState<HiddenTerminarzStore>(() =>
    getHiddenTerminarzStore()
  );
  const [activityFeed, setActivityFeed] = useState<ActivityFeedItem[]>([]);
  const [ohnePixelSettings, setOhnePixelSettings] = useState<OhnePixelSettings>(() =>
    getOhnePixelSettings()
  );
  const [unrevealedGradeIds, setUnrevealedGradeIds] = useState<Set<string>>(() =>
    getActiveUnrevealedGradeIds()
  );
  const [authInvalidState, setAuthInvalidState] = useState<AuthInvalidState | null>(() =>
    librusClient.getAuthInvalidState()
  );
  const [savedLogin, setSavedLogin] = useState<string | null>(() =>
    librusClient.getSavedLoginSync()
  );
  const [credentialsModalVisible, setCredentialsModalVisible] = useState<boolean>(false);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  const appState = useRef<AppStateStatus>(AppState.currentState);
  const marksRef = useRef<AttendanceMark[]>([]);
  const realizationsRef = useRef<LessonRealization[]>([]);
  const terminarzRef = useRef<TerminarzEvent[]>([]);
  const hiddenTerminarzRef = useRef<HiddenTerminarzStore>(hiddenTerminarzStore);
  const fetchedTerminarzMonthsRef = useRef<Map<string, number>>(new Map());
  const isSyncingRef = useRef<boolean>(false);
  const lastAutoOpenedDetectedAtRef = useRef<number>(0);
  const isDemoModeRef = useRef<boolean>(false);
  const demoWeeksRef = useRef<Record<string, WeekSchedule>>({});
  const demoInboxRef = useRef<LibrusMessageSummary[]>([]);
  const demoSentRef = useRef<LibrusMessageSummary[]>([]);
  const demoAnnouncementsRef = useRef<SchoolAnnouncement[]>([]);

  useEffect(() => {
    const applyInvalidState = (next: AuthInvalidState | null) => {
      setAuthInvalidState(next);
      if (next?.login) {
        setSavedLogin(next.login);
      }
      if (next && next.detectedAt !== lastAutoOpenedDetectedAtRef.current) {
        lastAutoOpenedDetectedAtRef.current = next.detectedAt;
        setCredentialsModalVisible(true);
      } else if (!next) {
        lastAutoOpenedDetectedAtRef.current = 0;
      }
    };

    applyInvalidState(librusClient.getAuthInvalidState());
    return librusClient.onAuthInvalidChange(applyInvalidState);
  }, []);

  useEffect(() => {
    return subscribeOhnePixelChange(() => {
      setOhnePixelSettings(getOhnePixelSettings());
      setUnrevealedGradeIds(getActiveUnrevealedGradeIds());
    });
  }, []);

  const updateOhnePixelSettings = useCallback((next: Partial<OhnePixelSettings>) => {
    return saveOhnePixelSettings(next);
  }, []);

  const markGradeRevealed = useCallback((gradeId: string) => {
    markGradeRevealedStore(gradeId);
  }, []);

  const openCredentialsModal = useCallback(() => {
    void librusClient.getSavedLogin().then((foundLogin) => {
      if (foundLogin) {
        setSavedLogin(foundLogin);
      }
    });
    setCredentialsModalVisible(true);
  }, []);

  const dismissCredentialsModal = useCallback(() => {
    setCredentialsModalVisible(false);
  }, []);

  const visibleTerminarzEvents = useMemo(
    () => filterVisibleTerminarzEvents(terminarzEvents, hiddenTerminarzStore),
    [terminarzEvents, hiddenTerminarzStore]
  );

  const unreadMessagesCount = useMemo(
    () => inboxMessages.filter((m) => m.isUnread).length,
    [inboxMessages]
  );

  const unreadAnnouncementsCount = useMemo(
    () => announcements.filter((a) => a.isUnread).length,
    [announcements]
  );

  const detailedYearAttendance = useMemo(() => {
    if (attendanceMarks.length === 0 && Object.keys(weeks).length === 0) {
      return null;
    }
    return computeDetailedAttendance(
      attendanceMarks,
      realizations,
      weeks,
      'year',
      null,
      attendanceStats
    );
  }, [attendanceMarks, realizations, weeks, attendanceStats]);

  const effectiveAttendanceStats = useMemo<AttendanceStats | null>(() => {
    if (detailedYearAttendance && detailedYearAttendance.overall.total > 0) {
      return detailedYearAttendance.overall;
    }
    return attendanceStats;
  }, [detailedYearAttendance, attendanceStats]);

  useEffect(() => {
    if (isDemoModeRef.current) return;
    if (effectiveAttendanceStats && isValidAttendanceStats(effectiveAttendanceStats)) {
      saveCachedAttendanceStats(effectiveAttendanceStats);
    }
  }, [effectiveAttendanceStats]);

  const subjectAttendanceAlert = useMemo<'danger' | 'warning' | null>(() => {
    const low = detailedYearAttendance?.lowAttendanceSubjects ?? [];
    if (low.some((s) => s.status === 'danger')) return 'danger';
    if (low.some((s) => s.status === 'warning')) return 'warning';
    return null;
  }, [detailedYearAttendance]);

  const hasLowSubjectAttendance = subjectAttendanceAlert !== null;

  const replaceMonthTerminarzEvents = useCallback(
    (ymKey: string, incoming: TerminarzEvent[]) => {
      const filtered = terminarzRef.current.filter((ev) => ev.date.slice(0, 7) !== ymKey);
      const next = [...filtered, ...incoming];
      terminarzRef.current = next;
      setTerminarzEvents(next);
      return next;
    },
    []
  );

  const getWeekMonthPairs = useCallback((weekStartIso: string): { year: number; month: number; ymKey: string }[] => {
    const mon = parseISODate(weekStartIso);
    const fri = addDays(mon, 4);
    const candidates = [mon, fri];
    const seen = new Set<string>();
    const pairs: { year: number; month: number; ymKey: string }[] = [];
    for (const d of candidates) {
      const year = d.getFullYear();
      const month = d.getMonth() + 1;
      const ymKey = formatYearMonthKey(year, month);
      if (!seen.has(ymKey)) {
        seen.add(ymKey);
        pairs.push({ year, month, ymKey });
      }
    }
    return pairs;
  }, []);

  const ensureTerminarzForWeek = useCallback(
    async (weekStartIso: string, forceNetwork: boolean = false): Promise<TerminarzEvent[]> => {
      const pairs = getWeekMonthPairs(weekStartIso);

      // Hydrate from disk cache first if not yet in memory
      for (const { ymKey } of pairs) {
        const hasMonthInMem = terminarzRef.current.some((ev) => ev.date.slice(0, 7) === ymKey);
        if (!hasMonthInMem) {
          const cachedMonth = getCachedTerminarzMonth(ymKey);
          if (cachedMonth && cachedMonth.length > 0) {
            replaceMonthTerminarzEvents(ymKey, cachedMonth);
          }
        }
      }

      const toFetch = pairs.filter(({ ymKey }) => {
        if (forceNetwork) return true;
        const lastFetched = fetchedTerminarzMonthsRef.current.get(ymKey) ?? 0;
        return Date.now() - lastFetched > 5 * 60 * 1000;
      });

      if (toFetch.length > 0) {
        const fetchedResults = await Promise.all(
          toFetch.map(async ({ year, month, ymKey }) => {
            const list = await librusClient.getTerminarzMonth(year, month);
            fetchedTerminarzMonthsRef.current.set(ymKey, Date.now());
            return { ymKey, list };
          })
        );
        for (const { ymKey, list } of fetchedResults) {
          replaceMonthTerminarzEvents(ymKey, list);
        }
      }

      return terminarzRef.current;
    },
    [getWeekMonthPairs, replaceMonthTerminarzEvents]
  );

  const loadWeek = useCallback(
    async (weekStartIso: string, forceNetwork: boolean = false): Promise<WeekSchedule | null> => {
      if (isDemoModeRef.current) {
        return (
          demoWeeksRef.current[weekStartIso] ??
          Object.values(demoWeeksRef.current)[0] ??
          null
        );
      }

      // Pre-hydrate any cached Terminarz months for this week from disk first
      for (const { ymKey } of getWeekMonthPairs(weekStartIso)) {
        const hasMonthInMem = terminarzRef.current.some(
          (ev) => ev.date.slice(0, 7) === ymKey
        );
        if (!hasMonthInMem) {
          const cachedMonth = getCachedTerminarzMonth(ymKey);
          if (cachedMonth && cachedMonth.length > 0) {
            replaceMonthTerminarzEvents(ymKey, cachedMonth);
          }
        }
      }

      const cached = librusClient.getCachedWeekSchedule(weekStartIso);
      if (cached && weekHasLessons(cached)) {
        const mergedCached = attachTerminarzToWeek(
          mergeAttendanceAndTopics(cached, marksRef.current, realizationsRef.current),
          filterVisibleTerminarzEvents(terminarzRef.current, hiddenTerminarzRef.current)
        );
        setWeeks((prev) => ({ ...prev, [weekStartIso]: mergedCached }));

        const hasFreeDayMissingReason = mergedCached.days.some(
          (d) =>
            d.isFreeDay &&
            !terminarzRef.current.some(
              (ev) => ev.date === d.date && ev.category === 'free_day'
            )
        );

        if (!forceNetwork && Date.now() - cached.fetchedAt < 5 * 60 * 1000) {
          const updatedEvents = await ensureTerminarzForWeek(
            weekStartIso,
            hasFreeDayMissingReason
          );
          const withTerminarz = attachTerminarzToWeek(
            mergedCached,
            filterVisibleTerminarzEvents(updatedEvents, hiddenTerminarzRef.current)
          );
          setWeeks((prev) => ({ ...prev, [weekStartIso]: withTerminarz }));
          return withTerminarz;
        }
      }

      const [fresh, updatedEvents] = await Promise.all([
        librusClient.getWeek(weekStartIso),
        ensureTerminarzForWeek(weekStartIso, true),
      ]);
      const visibleUpdated = filterVisibleTerminarzEvents(
        updatedEvents,
        hiddenTerminarzRef.current
      );

      if (fresh && weekHasLessons(fresh)) {
        const mergedBase = mergeAttendanceAndTopics(
          fresh,
          marksRef.current,
          realizationsRef.current
        );
        const mergedFresh = attachTerminarzToWeek(mergedBase, visibleUpdated);
        saveCachedWeek(mergedBase);
        setWeeks((prev) => {
          const nextWeeks = { ...prev, [weekStartIso]: mergedFresh };
          const updatedFeed = reconcileActivityFeed({
            weeks: nextWeeks,
            terminarzEvents: visibleUpdated,
          });
          setActivityFeed(updatedFeed);
          return nextWeeks;
        });

        setAttendanceStats((prevStats) => {
          const allWk = { ...getAllCachedWeeks(), [weekStartIso]: mergedBase };
          const recomputed = computeDetailedAttendance(
            marksRef.current,
            realizationsRef.current,
            allWk,
            'year',
            null,
            prevStats
          ).overall;
          if (isValidAttendanceStats(recomputed)) {
            saveCachedAttendanceStats(recomputed);
            return recomputed;
          }
          return prevStats;
        });

        return mergedFresh;
      }

      if (cached && weekHasLessons(cached)) {
        const fallbackMerged = attachTerminarzToWeek(
          mergeAttendanceAndTopics(cached, marksRef.current, realizationsRef.current),
          visibleUpdated
        );
        setWeeks((prev) => ({ ...prev, [weekStartIso]: fallbackMerged }));
        return fallbackMerged;
      }

      return null;
    },
    [ensureTerminarzForWeek, getWeekMonthPairs, replaceMonthTerminarzEvents]
  );

  const loadMessages = useCallback(async (folder: MessageFolder): Promise<LibrusMessageSummary[]> => {
    if (isDemoModeRef.current) {
      return folder === 'inbox' ? demoInboxRef.current : demoSentRef.current;
    }

    const cached = getCachedMessages(folder);
    if (cached && cached.length > 0) {
      if (folder === 'inbox') setInboxMessages(cached);
      else setSentMessages(cached);
    }

    const fresh = await librusClient.getMessages(folder);
    if (fresh) {
      if (folder === 'inbox') {
        const hydrated = applyInboxReadState(fresh);
        setInboxMessages(hydrated);
        recordSeenInboxMessages(hydrated);
        setActivityFeed(reconcileActivityFeed({ inboxMessages: hydrated }));
        return hydrated;
      } else {
        setSentMessages(fresh);
      }
      return fresh;
    }
    return cached ?? [];
  }, []);

  const loadAnnouncements = useCallback(async (): Promise<SchoolAnnouncement[]> => {
    if (isDemoModeRef.current) {
      return demoAnnouncementsRef.current;
    }

    const todayIso = toISODate(new Date());
    const cached = getCachedAnnouncements();
    if (cached.length > 0) {
      setAnnouncements(applyAnnouncementReadState(cached, todayIso));
    }

    const fresh = await librusClient.getAnnouncements();
    const hydrated = applyAnnouncementReadState(fresh, todayIso);
    setAnnouncements(hydrated);
    setActivityFeed(reconcileActivityFeed({ announcements: hydrated }));
    return hydrated;
  }, []);

  const markMessageAsReadLocal = useCallback((messageId: string) => {
    if (!isDemoModeRef.current) {
      markInboxMessageIdsRead([messageId]);
    }
    setInboxMessages((prev) => {
      const updated = prev.map((m) => (m.id === messageId ? { ...m, isUnread: false } : m));
      if (isDemoModeRef.current) {
        demoInboxRef.current = updated;
      } else {
        saveCachedMessages('inbox', updated);
      }
      return updated;
    });
  }, []);

  const markAllMessagesReadLocal = useCallback(() => {
    setInboxMessages((prev) => {
      if (!isDemoModeRef.current) {
        markInboxMessageIdsRead(prev.map((m) => m.id));
      }
      const updated = prev.map((m) => ({ ...m, isUnread: false }));
      if (isDemoModeRef.current) {
        demoInboxRef.current = updated;
      } else {
        saveCachedMessages('inbox', updated);
      }
      return updated;
    });
  }, []);

  const markAnnouncementAsReadLocal = useCallback((announcementId: string) => {
    if (!isDemoModeRef.current) {
      markAnnouncementIdsRead([announcementId]);
    }
    setAnnouncements((prev) => {
      const updated = prev.map((a) =>
        a.id === announcementId ? { ...a, isUnread: false } : a
      );
      if (isDemoModeRef.current) {
        demoAnnouncementsRef.current = updated;
      }
      return updated;
    });
  }, []);

  const markAllAnnouncementsReadLocal = useCallback(() => {
    setAnnouncements((prev) => {
      if (!isDemoModeRef.current) {
        markAnnouncementIdsRead(prev.map((a) => a.id));
      }
      const updated = prev.map((a) => ({ ...a, isUnread: false }));
      if (isDemoModeRef.current) {
        demoAnnouncementsRef.current = updated;
      }
      return updated;
    });
  }, []);

  const applyNewHiddenStore = useCallback((nextStore: HiddenTerminarzStore) => {
    if (!isDemoModeRef.current) {
      saveHiddenTerminarzStore(nextStore);
    }
    hiddenTerminarzRef.current = nextStore;
    setHiddenTerminarzStore(nextStore);

    const visibleNow = filterVisibleTerminarzEvents(terminarzRef.current, nextStore);
    setWeeks((prevWeeks) => {
      const updated: Record<string, WeekSchedule> = {};
      for (const [ws, wk] of Object.entries(prevWeeks)) {
        updated[ws] = attachTerminarzToWeek(wk, visibleNow);
      }
      if (isDemoModeRef.current) {
        demoWeeksRef.current = updated;
      }
      return updated;
    });
    setTimetable((prevDays) => {
      if (!prevDays || prevDays.length === 0) return prevDays;
      const tempWeek: WeekSchedule = {
        weekStart: prevDays[0]?.date || '',
        days: prevDays,
        fetchedAt: Date.now(),
      };
      return attachTerminarzToWeek(tempWeek, visibleNow).days;
    });
  }, []);

  const hideTerminarzSingleEvent = useCallback(
    (event: TerminarzEvent) => {
      const curr = hiddenTerminarzRef.current;
      if (curr.hiddenEventIds.includes(event.id)) return;
      const nextStore: HiddenTerminarzStore = {
        ...curr,
        hiddenEventIds: [event.id, ...curr.hiddenEventIds],
        hiddenEventsMeta: [
          {
            id: event.id,
            date: event.date,
            displayType: event.displayType,
            teacher: event.teacher,
            subject: event.subject,
          },
          ...curr.hiddenEventsMeta.filter((m) => m.id !== event.id),
        ],
      };
      applyNewHiddenStore(nextStore);
    },
    [applyNewHiddenStore]
  );

  const hideTerminarzRule = useCallback(
    (event: TerminarzEvent) => {
      const curr = hiddenTerminarzRef.current;
      const ruleId = buildTerminarzRuleId(event);
      if (curr.rules.some((r) => r.id === ruleId)) return;
      const newRule: HiddenTerminarzRule = {
        id: ruleId,
        teacher: event.teacher,
        category: event.category,
        displayType: event.displayType,
        subjectLabel: event.subject,
        createdAt: Date.now(),
      };
      const nextStore: HiddenTerminarzStore = {
        ...curr,
        rules: [newRule, ...curr.rules],
      };
      applyNewHiddenStore(nextStore);
    },
    [applyNewHiddenStore]
  );

  const restoreHiddenTerminarzEvent = useCallback(
    (eventId: string) => {
      const curr = hiddenTerminarzRef.current;
      const nextStore: HiddenTerminarzStore = {
        ...curr,
        hiddenEventIds: curr.hiddenEventIds.filter((id) => id !== eventId),
        hiddenEventsMeta: curr.hiddenEventsMeta.filter((m) => m.id !== eventId),
      };
      applyNewHiddenStore(nextStore);
    },
    [applyNewHiddenStore]
  );

  const restoreHiddenTerminarzRule = useCallback(
    (ruleId: string) => {
      const curr = hiddenTerminarzRef.current;
      const nextStore: HiddenTerminarzStore = {
        ...curr,
        rules: curr.rules.filter((r) => r.id !== ruleId),
      };
      applyNewHiddenStore(nextStore);
    },
    [applyNewHiddenStore]
  );

  const clearAllHiddenTerminarz = useCallback(() => {
    applyNewHiddenStore({
      hiddenEventIds: [],
      hiddenEventsMeta: [],
      rules: [],
    });
  }, [applyNewHiddenStore]);

  const loadAllData = async (forceSpinner: boolean = false) => {
    if (isDemoModeRef.current) {
      setIsLoading(false);
      setIsRefreshing(false);
      return;
    }
    if (isSyncingRef.current) return;
    isSyncingRef.current = true;

    if (forceSpinner) {
      setIsLoading(true);
    } else {
      setIsRefreshing(true);
    }

    try {
      // Check automatic school-year rollover (wipes prior year's cached data on Sep 1)
      const rolledOver = ensureSchoolYearCacheValid();
      if (rolledOver) {
        await librusClient.clearGradesCache();
      }

      const hasSession = await librusClient.checkSavedSession();
      setIsAuthenticated(hasSession);
      setSavedLogin(librusClient.getSavedLoginSync());

      if (!hasSession) {
        setStudent(null);
        setGrades([]);
        setTimetable([]);
        setWeeks({});
        setAttendanceStats(null);
        setAttendanceMarks([]);
        setRealizations([]);
        setInboxMessages([]);
        setSentMessages([]);
        setAnnouncements([]);
        setTerminarzEvents([]);
        setActivityFeed([]);
        marksRef.current = [];
        realizationsRef.current = [];
        terminarzRef.current = [];
        fetchedTerminarzMonthsRef.current.clear();
        return;
      }

      const now = new Date();
      const todayIso = toISODate(now);
      const initialWeekStart = toISODate(getMonday(getInitialSchoolDate()));
      const currentWeekStart = toISODate(getMonday(now));

      // 1. Immediately display cached data if available (zero blank wait time)
      const cachedStu = librusClient.getCachedStudent();
      const cachedGrd = librusClient.getCachedGrades();
      const cachedWeeks = librusClient.getCachedWeeksMap();
      const cachedStats = librusClient.getCachedAttendanceStatsSync();
      const cachedMarks = getCachedAttendanceMarks() ?? [];
      const cachedReal = getCachedRealizations() ?? [];
      const cachedInbox = getCachedMessages('inbox') ?? [];
      const cachedSent = getCachedMessages('sent') ?? [];
      const cachedAnn = getCachedAnnouncements();
      const cachedTerm = getAllCachedTerminarzEvents();
      const cachedFeedStore = getActivityFeedStore();

      if (cachedMarks.length > 0) {
        marksRef.current = cachedMarks;
        setAttendanceMarks(cachedMarks);
      }
      if (cachedReal.length > 0) {
        realizationsRef.current = cachedReal;
        setRealizations(cachedReal);
      }
      if (cachedInbox.length > 0) setInboxMessages(cachedInbox);
      if (cachedSent.length > 0) setSentMessages(cachedSent);
      if (cachedAnn.length > 0) {
        setAnnouncements(applyAnnouncementReadState(cachedAnn, todayIso));
      }
      if (cachedTerm.length > 0) {
        terminarzRef.current = cachedTerm;
        setTerminarzEvents(cachedTerm);
      }
      if (cachedStu) setStudent(cachedStu);
      if (cachedGrd && cachedGrd.length > 0) {
        reconcileOhnePixelGrades(cachedGrd);
        setGrades(cachedGrd);
      }
      const visibleCachedTerm = filterVisibleTerminarzEvents(
        cachedTerm,
        hiddenTerminarzRef.current
      );
      const hydratedCachedWeeks: Record<string, WeekSchedule> = {};
      if (Object.keys(cachedWeeks).length > 0) {
        for (const [ws, wk] of Object.entries(cachedWeeks)) {
          hydratedCachedWeeks[ws] = attachTerminarzToWeek(wk, visibleCachedTerm);
        }
        setWeeks((prev) => ({ ...prev, ...hydratedCachedWeeks }));
        const initWeek =
          hydratedCachedWeeks[initialWeekStart] ?? Object.values(hydratedCachedWeeks)[0];
        if (initWeek && weekHasLessons(initWeek)) {
          setTimetable(initWeek.days);
        }
      }
      if (cachedFeedStore.items.length > 0) {
        const cleanedInitialFeed = reconcileActivityFeed({
          grades: cachedGrd ?? [],
          inboxMessages: cachedInbox,
          announcements: cachedAnn,
          attendanceMarks: cachedMarks,
          weeks: hydratedCachedWeeks,
          terminarzEvents: visibleCachedTerm,
          now,
        });
        setActivityFeed(cleanedInitialFeed);
      }
      if (cachedStats && isValidAttendanceStats(cachedStats)) {
        setAttendanceStats(cachedStats);
      }

      // If we had cache, we can turn off the blocking spinner immediately
      if (
        cachedStu ||
        (cachedGrd && cachedGrd.length > 0) ||
        Object.keys(cachedWeeks).length > 0
      ) {
        setIsLoading(false);
      }

      // If stored credentials are already flagged as invalid, keep offline cache intact and skip network calls
      if (librusClient.getAuthInvalidState()) {
        setIsLoading(false);
        return;
      }

      // Collect unique calendar months needed for initialWeekStart, currentWeekStart, and any cached upcoming free days missing Terminarz holiday names
      const monthPairsMap = new Map<string, { year: number; month: number; ymKey: string }>();
      for (const p of [
        ...getWeekMonthPairs(initialWeekStart),
        ...getWeekMonthPairs(currentWeekStart),
      ]) {
        monthPairsMap.set(p.ymKey, p);
      }
      for (const wk of Object.values(cachedWeeks)) {
        if (monthPairsMap.size >= 5) break;
        const hasUpcomingMissingFreeDay = (wk.days ?? []).some(
          (d) =>
            d.date >= todayIso &&
            d.isFreeDay &&
            !cachedTerm.some((ev) => ev.date === d.date && ev.category === 'free_day')
        );
        if (hasUpcomingMissingFreeDay && wk.weekStart) {
          for (const p of getWeekMonthPairs(wk.weekStart)) {
            if (monthPairsMap.size < 5) {
              monthPairsMap.set(p.ymKey, p);
            }
          }
        }
      }
      const neededMonths = Array.from(monthPairsMap.values());

      // 2. Fetch fresh live data from Synergia in parallel
      const [
        stu,
        grd,
        attData,
        freshWeek,
        currentCalendarWeek,
        freshInbox,
        freshSent,
        freshAnn,
        fetchedTerminarzGroups,
      ] = await Promise.all([
        librusClient.getStudentInfo(),
        librusClient.getGrades(),
        librusClient.getAttendanceAndRealizations(),
        librusClient.getWeek(initialWeekStart),
        currentWeekStart !== initialWeekStart
          ? librusClient.getWeek(currentWeekStart)
          : Promise.resolve(null),
        librusClient.getMessages('inbox'),
        librusClient.getMessages('sent'),
        librusClient.getAnnouncements(),
        Promise.all(
          neededMonths.map(async ({ year, month, ymKey }) => {
            const list = await librusClient.getTerminarzMonth(year, month);
            fetchedTerminarzMonthsRef.current.set(ymKey, Date.now());
            return { ymKey, list };
          })
        ),
      ]);

      for (const { ymKey, list } of fetchedTerminarzGroups) {
        replaceMonthTerminarzEvents(ymKey, list);
      }

      if (stu) setStudent(stu);
      if (grd && grd.length > 0) {
        reconcileOhnePixelGrades(grd);
        setGrades(grd);
      }
      const hydratedInbox = freshInbox ? applyInboxReadState(freshInbox) : cachedInbox;
      if (freshInbox) {
        setInboxMessages(hydratedInbox);
        recordSeenInboxMessages(hydratedInbox);
      }
      if (freshSent) setSentMessages(freshSent);

      const hydratedAnn = applyAnnouncementReadState(freshAnn ?? cachedAnn, todayIso);
      setAnnouncements(hydratedAnn);

      if (attData) {
        if (attData.marks.length > 0) {
          marksRef.current = attData.marks;
          setAttendanceMarks(attData.marks);
        }
        if (attData.realizations.length > 0) {
          realizationsRef.current = attData.realizations;
          setRealizations(attData.realizations);
        }
      }

      const visibleLiveTerm = filterVisibleTerminarzEvents(
        terminarzRef.current,
        hiddenTerminarzRef.current
      );
      const rawCachedWeeks = getAllCachedWeeks();
      const newWeeksMap: Record<string, WeekSchedule> = {};
      for (const [ws, wk] of Object.entries(rawCachedWeeks)) {
        newWeeksMap[ws] = attachTerminarzToWeek(wk, visibleLiveTerm);
      }

      if (currentCalendarWeek && weekHasLessons(currentCalendarWeek)) {
        const baseCurrentWeek = mergeAttendanceAndTopics(
          currentCalendarWeek,
          marksRef.current,
          realizationsRef.current
        );
        saveCachedWeek(baseCurrentWeek);
        newWeeksMap[currentWeekStart] = attachTerminarzToWeek(baseCurrentWeek, visibleLiveTerm);
      }

      if (freshWeek && weekHasLessons(freshWeek)) {
        const baseFreshWeek = mergeAttendanceAndTopics(
          freshWeek,
          marksRef.current,
          realizationsRef.current
        );
        saveCachedWeek(baseFreshWeek);
        const mergedWeek = attachTerminarzToWeek(baseFreshWeek, visibleLiveTerm);
        newWeeksMap[initialWeekStart] = mergedWeek;
        setTimetable(mergedWeek.days);
      } else {
        const fallbackWeek =
          newWeeksMap[initialWeekStart] && weekHasLessons(newWeeksMap[initialWeekStart])
            ? newWeeksMap[initialWeekStart]
            : Object.values(newWeeksMap).find((w) => weekHasLessons(w));
        if (fallbackWeek && weekHasLessons(fallbackWeek)) {
          setTimetable(fallbackWeek.days);
        }
      }

      if (Object.keys(newWeeksMap).length > 0) {
        setWeeks((prev) => ({ ...prev, ...newWeeksMap }));
      }

      if (attData) {
        let finalStats = attData.stats;
        if (Object.keys(newWeeksMap).length > 0) {
          finalStats = computeStats(
            marksRef.current,
            realizationsRef.current,
            null,
            {
              present: 0,
              absent: attData.stats.absent,
              excused: attData.stats.excused,
              late: attData.stats.late,
              exempt: attData.stats.exempt,
            },
            newWeeksMap
          );
          if (isValidAttendanceStats(finalStats)) {
            saveCachedAttendanceStats(finalStats);
          }
        }
        if (isValidAttendanceStats(finalStats)) {
          setAttendanceStats(finalStats);
        }
      }

      // Reconcile persistent "Ostatnia aktywność" feed
      const reconciledFeed = reconcileActivityFeed({
        grades: grd && grd.length > 0 ? grd : cachedGrd ?? [],
        inboxMessages: hydratedInbox,
        announcements: hydratedAnn,
        attendanceMarks: marksRef.current,
        weeks: newWeeksMap,
        terminarzEvents: visibleLiveTerm,
        now,
      });
      setActivityFeed(reconciledFeed);

      // 3. Background-synchronize all past school-year timetable weeks from September 1st
      // so per-subject attendance counts have every historical week cached on disk
      const schoolYearMondays: string[] = [];
      let mondayCursor = getMonday(getFirstSchoolYearLessonDate(new Date()));
      while (toISODate(mondayCursor) <= currentWeekStart) {
        schoolYearMondays.push(toISODate(mondayCursor));
        mondayCursor = addDays(mondayCursor, 7);
      }

      void librusClient.syncWeeksBatch(schoolYearMondays, (syncedWeek) => {
        const baseHistorical = mergeAttendanceAndTopics(
          syncedWeek,
          marksRef.current,
          realizationsRef.current
        );
        saveCachedWeek(baseHistorical);
        const mergedHistorical = attachTerminarzToWeek(
          baseHistorical,
          filterVisibleTerminarzEvents(terminarzRef.current, hiddenTerminarzRef.current)
        );
        setWeeks((prev) => ({
          ...prev,
          [mergedHistorical.weekStart]: mergedHistorical,
        }));
      });
    } catch (err) {
      console.error('Failed to load Librus data', err);
    } finally {
      isSyncingRef.current = false;
      setIsLoading(false);
      setIsRefreshing(false);
    }
  };

  const clearLocalCacheAndRefresh = async () => {
    if (isDemoModeRef.current) {
      enterDemoPreviewMode();
      return;
    }
    if (librusClient.getAuthInvalidState()) {
      setCredentialsModalVisible(true);
      return;
    }
    clearDataCachesOnly();
    clearOhnePixelGradeState();
    await librusClient.clearGradesCache();
    marksRef.current = [];
    realizationsRef.current = [];
    terminarzRef.current = [];
    fetchedTerminarzMonthsRef.current.clear();
    setGrades([]);
    setTimetable([]);
    setWeeks({});
    setAttendanceStats(null);
    setAttendanceMarks([]);
    setRealizations([]);
    setInboxMessages([]);
    setSentMessages([]);
    setAnnouncements([]);
    setTerminarzEvents([]);
    setActivityFeed([]);
    isSyncingRef.current = false;
    await loadAllData(true);
  };

  const handleManualRefresh = async () => {
    if (librusClient.getAuthInvalidState()) {
      setCredentialsModalVisible(true);
      return;
    }
    await loadAllData(false);
  };

  const updateCredentials = async (userLogin: string, pass: string) => {
    const cleanLogin = userLogin.trim();
    const prevLogin = (savedLogin || librusClient.getSavedLoginSync() || '')
      .trim()
      .toLowerCase();

    const res = await librusClient.login(cleanLogin, pass);
    if (res.success) {
      setSavedLogin(cleanLogin);
      setAuthInvalidState(null);
      setCredentialsModalVisible(false);
      setIsAuthenticated(true);

      // Only wipe local data caches if switching to a completely different Librus account
      if (prevLogin && prevLogin !== cleanLogin.toLowerCase()) {
        clearDataCachesOnly();
        await librusClient.clearGradesCache();
        marksRef.current = [];
        realizationsRef.current = [];
        terminarzRef.current = [];
        fetchedTerminarzMonthsRef.current.clear();
        setGrades([]);
        setTimetable([]);
        setWeeks({});
        setAttendanceStats(null);
        setAttendanceMarks([]);
        setRealizations([]);
        setInboxMessages([]);
        setSentMessages([]);
        setAnnouncements([]);
        setTerminarzEvents([]);
        setActivityFeed([]);
      }

      isSyncingRef.current = false;
      void loadAllData(false);
    }
    return res;
  };

  useEffect(() => {
    Promise.resolve().then(() => {
      loadAllData(true);
    });

    // Auto-resync when returning from background
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (appState.current.match(/inactive|background/) && nextAppState === 'active') {
        void loadAllData(false).catch((err) => {
          console.warn('[LibrusContext] Resume resync warning:', err);
        });
      }
      appState.current = nextAppState;
    });

    return () => {
      subscription.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const login = async (userLogin: string, pass: string) => {
    isDemoModeRef.current = false;
    setIsLoading(true);
    const cleanLogin = userLogin.trim();
    const res = await librusClient.login(cleanLogin, pass);
    if (res.success) {
      setSavedLogin(cleanLogin);
      setAuthInvalidState(null);
      setCredentialsModalVisible(false);
      setIsAuthenticated(true);
      await loadAllData(true);
    }
    setIsLoading(false);
    return res;
  };

  const logout = async () => {
    isDemoModeRef.current = false;
    demoWeeksRef.current = {};
    demoInboxRef.current = [];
    demoSentRef.current = [];
    demoAnnouncementsRef.current = [];
    setIsLoading(true);
    await librusClient.logout();
    setStudent(null);
    setGrades([]);
    setTimetable([]);
    setWeeks({});
    setAttendanceStats(null);
    setAttendanceMarks([]);
    setRealizations([]);
    setInboxMessages([]);
    setSentMessages([]);
    setAnnouncements([]);
    setTerminarzEvents([]);
    setActivityFeed([]);
    marksRef.current = [];
    realizationsRef.current = [];
    terminarzRef.current = [];
    fetchedTerminarzMonthsRef.current.clear();
    setSavedLogin(null);
    setAuthInvalidState(null);
    setCredentialsModalVisible(false);
    setIsAuthenticated(false);
    setIsLoading(false);
  };

  const enterDemoPreviewMode = useCallback(() => {
    isDemoModeRef.current = true;
    isSyncingRef.current = false;
    logInfo('DemoPreview', 'Aktywowano tryb podglądu UI (dane testowe)');

    const now = new Date();
    const todayIso = toISODate(now);
    const initialSchoolDate = getInitialSchoolDate(now);
    const initialWeekMonday = getMonday(initialSchoolDate);
    const initialWeekStart = toISODate(initialWeekMonday);
    const currentWeekStart = toISODate(getMonday(now));

    const dayDates = Array.from({ length: 5 }, (_, idx) =>
      toISODate(addDays(initialWeekMonday, idx))
    );
    const [monIso, tueIso, wedIso, thuIso, friIso] = dayDates;

    const demoStudent: StudentInfo = {
      name: 'Kacper Kowalski',
      classGroup: '3A (mat-fiz-inf)',
      indexNumber: '14',
      educator: 'Znamirowska Ewa',
      luckyNumber: 14,
      studentNumber: 14,
    };

    const demoGrades: SubjectGrades[] = [
      {
        id: 'subj-matematyka',
        subjectName: 'Matematyka',
        averageSem1: 4.38,
        averageSem2: null,
        yearAverage: 4.38,
        predictedGrade: '4+',
        grades: [
          {
            id: 'grd-mat-1',
            value: '5',
            numericValue: 5,
            weight: 3,
            category: 'Sprawdzian',
            date: todayIso,
            teacher: 'Znamirowska Ewa',
            comment: 'Rachunek różniczkowy — pochodna funkcji i ekstrema lokalne',
            semester: 1,
            countsToAverage: true,
          },
          {
            id: 'grd-mat-2',
            value: '4+',
            numericValue: 4.5,
            weight: 2,
            category: 'Kartkówka',
            date: tueIso,
            teacher: 'Znamirowska Ewa',
            comment: 'Wzory redukcyjne i tożsamości trygonometryczne',
            semester: 1,
            countsToAverage: true,
          },
          {
            id: 'grd-mat-3',
            value: '4',
            numericValue: 4,
            weight: 3,
            category: 'Praca klasowa',
            date: monIso,
            teacher: 'Znamirowska Ewa',
            comment: 'Poprawa sprawdzianu z wielomianów i funkcji wymiernych',
            semester: 1,
            countsToAverage: true,
            correction: {
              originalValue: '2',
              originalDate: '2026-10-14',
              originalTeacher: 'Znamirowska Ewa',
              attempts: [
                {
                  value: '2',
                  date: '2026-10-14',
                  teacher: 'Znamirowska Ewa',
                  gradeId: 'grd-mat-3-orig',
                },
                {
                  value: '4',
                  date: monIso,
                  teacher: 'Znamirowska Ewa',
                  gradeId: 'grd-mat-3',
                },
              ],
            },
          },
          {
            id: 'grd-mat-4',
            value: '5-',
            numericValue: 4.75,
            weight: 2,
            category: 'Odpowiedź ustna',
            date: '2026-10-28',
            teacher: 'Znamirowska Ewa',
            comment: 'Granice ciągów liczbowych — twierdzenie o trzech ciągach',
            semester: 1,
            countsToAverage: true,
          },
          {
            id: 'grd-mat-5',
            value: '3+',
            numericValue: 3.5,
            weight: 2,
            category: 'Kartkówka',
            date: '2026-10-21',
            teacher: 'Znamirowska Ewa',
            comment: 'Ciąg arytmetyczny i geometryczny — suma wyrazów',
            semester: 1,
            countsToAverage: true,
          },
          {
            id: 'grd-mat-6',
            value: '6',
            numericValue: 6,
            weight: 1,
            category: 'Aktywność',
            date: '2026-10-16',
            teacher: 'Znamirowska Ewa',
            comment: 'Rozwiązanie zadania konkursowego przy tablicy',
            semester: 1,
            countsToAverage: true,
          },
          {
            id: 'grd-mat-7',
            value: '4-',
            numericValue: 3.75,
            weight: 3,
            category: 'Sprawdzian',
            date: '2026-10-09',
            teacher: 'Znamirowska Ewa',
            comment: 'Geometria analityczna na płaszczyźnie kartezjańskiej',
            semester: 1,
            countsToAverage: true,
          },
          {
            id: 'grd-mat-8',
            value: '3',
            numericValue: 3,
            weight: 2,
            category: 'Kartkówka',
            date: '2026-10-02',
            teacher: 'Znamirowska Ewa',
            comment: 'Równania i nierówności z parametrem oraz wartością bezwzględną',
            semester: 1,
            countsToAverage: true,
            correction: {
              originalValue: '1',
              originalDate: '2026-09-24',
              originalTeacher: 'Znamirowska Ewa',
              attempts: [
                {
                  value: '1',
                  date: '2026-09-24',
                  teacher: 'Znamirowska Ewa',
                  gradeId: 'grd-mat-8-orig',
                },
                {
                  value: '3',
                  date: '2026-10-02',
                  teacher: 'Znamirowska Ewa',
                  gradeId: 'grd-mat-8',
                },
              ],
            },
          },
          {
            id: 'grd-mat-9',
            value: '5',
            numericValue: 5,
            weight: 1,
            category: 'Zadanie domowe',
            date: '2026-09-18',
            teacher: 'Znamirowska Ewa',
            comment: 'Zestaw zadań maturalnych — poziom rozszerzony',
            semester: 1,
            countsToAverage: true,
          },
          {
            id: 'grd-mat-10',
            value: '4+',
            numericValue: 4.5,
            weight: 2,
            category: 'Projekt',
            date: '2026-09-11',
            teacher: 'Znamirowska Ewa',
            comment: 'Prezentacja: Zastosowania pochodnych w optymalizacji',
            semester: 1,
            countsToAverage: true,
          },
        ],
      },
      {
        id: 'subj-fizyka',
        subjectName: 'Fizyka',
        averageSem1: 4.5,
        averageSem2: null,
        yearAverage: 4.5,
        grades: [
          {
            id: 'grd-fiz-1',
            value: '5-',
            numericValue: 4.75,
            weight: 3,
            category: 'Sprawdzian',
            date: '2026-10-29',
            teacher: 'Krawczyk Piotr',
            comment: 'Dynamika bryły sztywnej i moment bezwładności',
            semester: 1,
            countsToAverage: true,
          },
          {
            id: 'grd-fiz-2',
            value: '4',
            numericValue: 4,
            weight: 2,
            category: 'Kartkówka',
            date: '2026-10-15',
            teacher: 'Krawczyk Piotr',
            comment: 'Ruch harmoniczny i wahadło matematyczne',
            semester: 1,
            countsToAverage: true,
          },
          {
            id: 'grd-fiz-3',
            value: '5',
            numericValue: 5,
            weight: 1,
            category: 'Doświadczenie',
            date: '2026-09-28',
            teacher: 'Krawczyk Piotr',
            comment: 'Sprawozdanie z laboratorium: Wyznaczanie przyspieszenia ziemskiego',
            semester: 1,
            countsToAverage: true,
          },
        ],
      },
      {
        id: 'subj-polski',
        subjectName: 'Język polski',
        averageSem1: 4.12,
        averageSem2: null,
        yearAverage: 4.12,
        grades: [
          {
            id: 'grd-pol-1',
            value: '4+',
            numericValue: 4.5,
            weight: 3,
            category: 'Rozprawka',
            date: '2026-10-25',
            teacher: 'Nowakowski Marek',
            comment: 'Motyw buntu w literaturze romantyzmu — „Dziady” cz. III',
            semester: 1,
            countsToAverage: true,
          },
          {
            id: 'grd-pol-2',
            value: '4-',
            numericValue: 3.75,
            weight: 2,
            category: 'Kartkówka',
            date: '2026-10-12',
            teacher: 'Nowakowski Marek',
            comment: 'Znajomość lektury: „Lalka” Bolesława Prusa',
            semester: 1,
            countsToAverage: true,
          },
        ],
      },
      {
        id: 'subj-angielski',
        subjectName: 'Język angielski',
        averageSem1: 4.85,
        averageSem2: null,
        yearAverage: 4.85,
        grades: [
          {
            id: 'grd-ang-1',
            value: '5',
            numericValue: 5,
            weight: 3,
            category: 'Sprawdzian',
            date: '2026-10-27',
            teacher: 'Wiśniewska Anna',
            comment: 'Unit 3 Test: Advanced Passive Voice & Conditionals',
            semester: 1,
            countsToAverage: true,
          },
          {
            id: 'grd-ang-2',
            value: '5-',
            numericValue: 4.75,
            weight: 2,
            category: 'Odpowiedź ustna',
            date: '2026-10-10',
            teacher: 'Wiśniewska Anna',
            comment: 'Debata oksfordzka — technologia we współczesnej edukacji',
            semester: 1,
            countsToAverage: true,
          },
        ],
      },
      {
        id: 'subj-informatyka',
        subjectName: 'Informatyka',
        averageSem1: 5.5,
        averageSem2: null,
        yearAverage: 5.5,
        grades: [
          {
            id: 'grd-inf-1',
            value: '6',
            numericValue: 6,
            weight: 3,
            category: 'Projekt',
            date: '2026-10-22',
            teacher: 'Zieliński Tomasz',
            comment: 'Algorytmy grafowe — implementacja Dijkstry i BFS w C++',
            semester: 1,
            countsToAverage: true,
          },
          {
            id: 'grd-inf-2',
            value: '5',
            numericValue: 5,
            weight: 2,
            category: 'Sprawdzian',
            date: '2026-10-05',
            teacher: 'Zieliński Tomasz',
            comment: 'Relacyjne bazy danych i zapytania SQL JOIN',
            semester: 1,
            countsToAverage: true,
          },
        ],
      },
    ];

    const demoTerminarz: TerminarzEvent[] = [
      {
        id: 'term-demo-1',
        date: todayIso >= monIso && todayIso <= friIso ? todayIso : wedIso,
        lessonNumber: 2,
        rawType: 'sprawdzian',
        displayType: 'Sprawdzian',
        shortLabel: 'Spr.',
        category: 'exam',
        subject: 'Matematyka',
        teacher: 'Znamirowska Ewa',
        classroom: '108',
        description: 'Zastosowania pochodnej funkcji — badanie przebiegu zmienności',
        addedAt: `${monIso} 09:15:00`,
      },
      {
        id: 'term-demo-2',
        date: todayIso >= monIso && todayIso <= friIso ? todayIso : wedIso,
        lessonNumber: 4,
        rawType: 'kartkówka',
        displayType: 'Kartkówka',
        shortLabel: 'Kartk.',
        category: 'quiz',
        subject: 'Fizyka',
        teacher: 'Krawczyk Piotr',
        classroom: '212',
        description: 'Pole grawitacyjne i pierwsza prędkość kosmiczna',
        addedAt: `${monIso} 11:30:00`,
      },
      {
        id: 'term-demo-3',
        date: thuIso,
        lessonNumber: 0,
        hasExplicitLessonZero: true,
        startTime: '07:10',
        endTime: '07:55',
        rawType: 'konsultacje',
        displayType: 'Konsultacje',
        shortLabel: 'Kons.',
        category: 'consultation',
        subject: 'Matematyka',
        teacher: 'Znamirowska Ewa',
        classroom: '108',
        description: 'Konsultacje maturalne — arkusze CKE',
        addedAt: `${monIso} 08:00:00`,
      },
      {
        id: 'term-demo-4',
        date: friIso,
        lessonNumber: 3,
        rawType: 'odpowiedź',
        displayType: 'Odpowiedź',
        shortLabel: 'Odp.',
        category: 'oral',
        subject: 'Język polski',
        teacher: 'Nowakowski Marek',
        classroom: '204',
        description: 'Poezja Młodej Polski — symbolizm i impresjonizm',
        addedAt: `${tueIso} 14:10:00`,
      },
      {
        id: 'term-demo-5',
        date: todayIso >= monIso && todayIso <= friIso ? todayIso : wedIso,
        lessonNumber: -1,
        startTime: '18:30',
        endTime: '19:00',
        rawType: 'Spotkanie z rodzicami',
        displayType: 'Spotkanie z rodzicami',
        shortLabel: 'Zebr.',
        category: 'consultation',
        subject: 'Przygotowanie do pracy zawodowej INF',
        teacher: 'Mażul Anna',
        classroom: '08',
        description: 'Omówienie praktyk zawodowych i ocen przed klasyfikacją',
        addedAt: `${monIso} 10:20:00`,
      },
    ];

    const buildDemoDayLessons = (dateIso: string, dayIdx: number) => {
      const isTargetDay =
        dateIso === (todayIso >= monIso && todayIso <= friIso ? todayIso : wedIso);

      return [
        {
          id: `les-${dateIso}-1`,
          hourNumber: 1,
          startTime: '08:00',
          endTime: '08:45',
          timeSpan: '08:00 - 08:45',
          subject: dayIdx % 2 === 0 ? 'Język angielski' : 'Informatyka',
          teacher: dayIdx % 2 === 0 ? 'Wiśniewska Anna' : 'Zieliński Tomasz',
          classroom: dayIdx % 2 === 0 ? '305' : 'Lab 2',
          topic:
            dayIdx % 2 === 0
              ? 'Inverted conditionals and formal register'
              : 'Złożoność obliczeniowa algorytmów sortowania',
          attendance: {
            id: `att-${dateIso}-1`,
            date: dateIso,
            hourNumber: 1,
            subject: dayIdx % 2 === 0 ? 'Język angielski' : 'Informatyka',
            teacher: dayIdx % 2 === 0 ? 'Wiśniewska Anna' : 'Zieliński Tomasz',
            kind: 'present' as const,
            symbol: 'ob',
            name: 'Obecność',
            semester: 1 as const,
          },
        },
        {
          id: `les-${dateIso}-2`,
          hourNumber: 2,
          startTime: '08:55',
          endTime: '09:40',
          timeSpan: '08:55 - 09:40',
          subject: 'Matematyka',
          teacher: 'Znamirowska Ewa',
          classroom: '108',
          topic: 'Badanie monotoniczności i ekstremów funkcji wymiernych',
          attendance: {
            id: `att-${dateIso}-2`,
            date: dateIso,
            hourNumber: 2,
            subject: 'Matematyka',
            teacher: 'Znamirowska Ewa',
            kind: 'present' as const,
            symbol: 'ob',
            name: 'Obecność',
            semester: 1 as const,
          },
        },
        {
          id: `les-${dateIso}-3`,
          hourNumber: 3,
          startTime: '09:50',
          endTime: '10:35',
          timeSpan: '09:50 - 10:35',
          subject: isTargetDay ? 'Zajęcia z wychowawcą' : 'Język polski',
          teacher: isTargetDay ? 'Mażul Anna' : 'Nowakowski Marek',
          classroom: isTargetDay ? 'Biblioteka' : '204',
          isSubstitution: isTargetDay,
          changeType: isTargetDay ? ('substitution' as const) : null,
          original: isTargetDay
            ? {
                subject: 'Przygotowanie do pracy zawodowej INF',
                teacher: 'Śledź Piotr',
                classroom: '03',
                classGroup: '5F gr_2',
              }
            : undefined,
          substitutionMeta: isTargetDay
            ? {
                classGroupFrom: '5F gr_2',
                classGroupTo: '[Z] 5F gr_2',
                addedAt: `${monIso} czw.`,
              }
            : undefined,
          topic: isTargetDay
            ? undefined
            : 'Analiza porównawcza tekstów kultury epoki pozytywizmu',
        },
        {
          id: `les-${dateIso}-4`,
          hourNumber: 4,
          startTime: '10:45',
          endTime: '11:30',
          timeSpan: '10:45 - 11:30',
          subject: 'Fizyka',
          teacher: 'Krawczyk Piotr',
          classroom: '212',
          topic: 'Natężenie i potencjał pola grawitacyjnego',
        },
        {
          id: `les-${dateIso}-5`,
          hourNumber: 5,
          startTime: '11:40',
          endTime: '12:25',
          timeSpan: '11:40 - 12:25',
          subject: 'Chemia',
          teacher: 'Kamińska Magdalena',
          classroom: '215',
          isCancelled: isTargetDay,
          note: isTargetDay ? 'Odwołane — nieobecność nauczyciela' : undefined,
          topic: !isTargetDay ? 'Estry i tłuszcze — budowa oraz właściwości' : undefined,
        },
        {
          id: `les-${dateIso}-6`,
          hourNumber: 6,
          startTime: '12:40',
          endTime: '13:25',
          timeSpan: '12:40 - 13:25',
          subject: 'Wychowanie fizyczne',
          teacher: 'Dąbrowski Łukasz',
          classroom: 'Sala gimn.',
          topic: 'Piłka siatkowa — doskonalenie gry w obronie i wystawy',
        },
        ...(isTargetDay
          ? [
              {
                id: `les-${dateIso}-7`,
                hourNumber: 7,
                startTime: '13:35',
                endTime: '15:05',
                timeSpan: '13:35 - 15:05',
                subject: 'Warsztaty projektowe INF',
                teacher: 'Zieliński Tomasz',
                classroom: 'Lab 2',
                topic: 'Architektura aplikacji mobilnych i testy integracyjne',
              },
            ]
          : []),
      ];
    };

    const rawDays: DaySchedule[] = dayDates.map((dateIso, idx) => ({
      dayId: idx + 1,
      dayName: POLISH_DAY_NAMES[idx],
      shortName: POLISH_DAY_SHORT[idx],
      date: dateIso,
      lessons: buildDemoDayLessons(dateIso, idx),
    }));

    const baseWeek: WeekSchedule = attachTerminarzToWeek(
      {
        weekStart: initialWeekStart,
        days: rawDays,
        fetchedAt: Date.now(),
      },
      demoTerminarz
    );

    const demoWeeksMap: Record<string, WeekSchedule> = {
      [initialWeekStart]: baseWeek,
      ...(currentWeekStart !== initialWeekStart ? { [currentWeekStart]: baseWeek } : {}),
    };

    const demoMarks: AttendanceMark[] = [
      {
        id: 'att-m-1',
        date: todayIso,
        hourNumber: 1,
        subject: 'Język angielski',
        teacher: 'Wiśniewska Anna',
        kind: 'present',
        symbol: 'ob',
        name: 'Obecność',
        semester: 1,
      },
      {
        id: 'att-m-2',
        date: todayIso,
        hourNumber: 2,
        subject: 'Matematyka',
        teacher: 'Znamirowska Ewa',
        kind: 'present',
        symbol: 'ob',
        name: 'Obecność',
        semester: 1,
      },
      {
        id: 'att-m-3',
        date: tueIso,
        hourNumber: 1,
        subject: 'Informatyka',
        teacher: 'Zieliński Tomasz',
        kind: 'late',
        symbol: 'sp',
        name: 'Spóźnienie',
        semester: 1,
      },
      {
        id: 'att-m-4',
        date: monIso,
        hourNumber: 4,
        subject: 'Fizyka',
        teacher: 'Krawczyk Piotr',
        kind: 'absent',
        symbol: 'nb',
        name: 'Nieobecność nieusprawiedliwiona',
        semester: 1,
      },
      {
        id: 'att-m-5',
        date: '2026-10-23',
        hourNumber: 2,
        subject: 'Matematyka',
        teacher: 'Znamirowska Ewa',
        kind: 'excused',
        symbol: 'u',
        name: 'Nieobecność usprawiedliwiona',
        semester: 1,
      },
    ];

    const demoStats: AttendanceStats = {
      percent: 93.6,
      present: 158,
      absent: 3,
      excused: 8,
      late: 3,
      exempt: 0,
      total: 172,
    };

    const demoInbox: LibrusMessageSummary[] = [
      {
        id: 'msg-demo-1',
        folderId: 5,
        sender: 'Znamirowska Ewa (Znamirowska Ewa)',
        senderOrRecipient: 'Znamirowska Ewa',
        subject: 'Zakres materiału na sprawdzian z rachunku różniczkowego',
        date: todayIso,
        sentAt: `${todayIso} 08:30`,
        isUnread: true,
        hasAttachment: true,
      },
      {
        id: 'msg-demo-2',
        folderId: 5,
        sender: 'Krawczyk Piotr (Krawczyk Piotr)',
        senderOrRecipient: 'Krawczyk Piotr',
        subject: 'Wyniki doświadczeń laboratoryjnych — Fizyka 3A',
        date: tueIso,
        sentAt: `${tueIso} 15:12`,
        isUnread: false,
      },
      {
        id: 'msg-demo-3',
        folderId: 5,
        sender: 'Sekretariat Szkoły',
        senderOrRecipient: 'Sekretariat Szkoły',
        subject: 'Harmonogram próbnych egzaminów maturalnych',
        date: monIso,
        sentAt: `${monIso} 10:05`,
        isUnread: false,
        hasAttachment: true,
      },
    ];

    const demoAnnouncements: SchoolAnnouncement[] = [
      {
        id: 'ann-demo-1',
        title: 'Zmiana organizacji zajęć w piątek — apel z okazji Święta Niepodległości',
        author: 'Dyrekcja Liceum',
        date: todayIso,
        content:
          'W najbliższy piątek na 4. godzinie lekcyjnej odbędzie się uroczysty apel dla klas III i IV w auli szkolnej. Obowiązuje strój galowy.',
        isUnread: true,
      },
      {
        id: 'ann-demo-2',
        title: 'Zapisy na koło olimpijskie z matematyki i informatyki',
        author: 'Znamirowska Ewa',
        date: monIso,
        content:
          'Zapraszam uczniów zainteresowanych przygotowaniem do Olimpiady Matematycznej oraz Olimpiady Informatycznej w czwartki o godz. 15:15 w sali 108.',
        isUnread: false,
      },
    ];

    const demoFeed: ActivityFeedItem[] = [
      {
        id: 'feed-demo-1',
        kind: 'grade',
        title: 'Nowa ocena: Matematyka',
        subtitle: 'Sprawdzian (waga 3) · Rachunek różniczkowy — pochodna funkcji',
        badgeText: '5',
        accentColor: '#10b981',
        date: todayIso,
        timestamp: Date.now() - 15 * 60 * 1000,
        targetRoute: '/grades',
        targetParams: { subjectId: 'subj-matematyka', gradeId: 'grd-mat-1' },
      },
      {
        id: 'feed-demo-2',
        kind: 'timetable',
        title: 'Zastępstwo i odwołana lekcja',
        subtitle: 'Lekcja 3: Historia i teraźniejszość · Lekcja 5: Chemia (Odwołane)',
        badgeText: 'Plan',
        accentColor: '#f59e0b',
        date: todayIso,
        timestamp: Date.now() - 45 * 60 * 1000,
        targetRoute: '/timetable',
        targetParams: { date: todayIso },
      },
      {
        id: 'feed-demo-3',
        kind: 'terminarz',
        title: 'Sprawdzian · Matematyka',
        subtitle: 'Lekcja 2 · Zastosowania pochodnej funkcji',
        badgeText: 'Spr.',
        accentColor: '#10b981',
        date: todayIso,
        timestamp: Date.now() - 90 * 60 * 1000,
        targetRoute: '/timetable',
        targetParams: { date: todayIso },
      },
      {
        id: 'feed-demo-4',
        kind: 'message',
        title: 'Znamirowska Ewa',
        subtitle: 'Zakres materiału na sprawdzian z rachunku różniczkowego',
        badgeText: 'Nowa',
        accentColor: '#38bdf8',
        date: todayIso,
        timestamp: Date.now() - 2 * 3600 * 1000,
        targetRoute: '/messages',
      },
    ];

    const demoSent: LibrusMessageSummary[] = [
      {
        id: 'msg-demo-sent-1',
        folderId: 6,
        sender: 'Znamirowska Ewa',
        senderOrRecipient: 'Znamirowska Ewa',
        subject: 'Usprawiedliwienie nieobecności (2026-10-23)',
        date: '2026-10-24',
        sentAt: '2026-10-24 09:10',
        isUnread: false,
        readByRecipient: true,
        readAt: '2026-10-24 10:02',
      },
    ];

    marksRef.current = demoMarks;
    realizationsRef.current = [];
    terminarzRef.current = demoTerminarz;
    demoWeeksRef.current = demoWeeksMap;
    demoInboxRef.current = demoInbox;
    demoSentRef.current = demoSent;
    demoAnnouncementsRef.current = demoAnnouncements;

    setStudent(demoStudent);
    setGrades(demoGrades);
    setTerminarzEvents(demoTerminarz);
    setWeeks(demoWeeksMap);
    setTimetable(baseWeek.days);
    setAttendanceMarks(demoMarks);
    setRealizations([]);
    setAttendanceStats(demoStats);
    setInboxMessages(demoInbox);
    setSentMessages(demoSent);
    setAnnouncements(demoAnnouncements);
    setActivityFeed(demoFeed);
    setSavedLogin('demo_uczen');
    setAuthInvalidState(null);
    setCredentialsModalVisible(false);
    setIsAuthenticated(true);
    setIsLoading(false);
    setIsRefreshing(false);
  }, []);

  return (
    <LibrusContext.Provider
      value={{
        student,
        grades,
        timetable,
        weeks,
        attendanceStats: effectiveAttendanceStats,
        attendanceMarks,
        realizations,
        inboxMessages,
        sentMessages,
        announcements,
        terminarzEvents: visibleTerminarzEvents,
        hiddenTerminarzStore,
        activityFeed,
        ohnePixelSettings,
        unrevealedGradeIds,
        updateOhnePixelSettings,
        markGradeRevealed,
        unreadMessagesCount,
        unreadAnnouncementsCount,
        hasLowSubjectAttendance,
        subjectAttendanceAlert,
        loadWeek,
        loadMessages,
        loadAnnouncements,
        markMessageAsReadLocal,
        markAllMessagesReadLocal,
        markAnnouncementAsReadLocal,
        markAllAnnouncementsReadLocal,
        hideTerminarzSingleEvent,
        hideTerminarzRule,
        restoreHiddenTerminarzEvent,
        restoreHiddenTerminarzRule,
        clearAllHiddenTerminarz,
        clearLocalCacheAndRefresh,
        authInvalidState,
        savedLogin,
        credentialsModalVisible,
        openCredentialsModal,
        dismissCredentialsModal,
        updateCredentials,
        isAuthenticated,
        isLoading,
        isRefreshing,
        refreshData: handleManualRefresh,
        login,
        logout,
        enterDemoPreviewMode,
      }}>
      {children}
    </LibrusContext.Provider>
  );
};

export const useLibrus = () => {
  const context = useContext(LibrusContext);
  if (!context) {
    throw new Error('useLibrus must be used within a LibrusProvider');
  }
  return context;
};
